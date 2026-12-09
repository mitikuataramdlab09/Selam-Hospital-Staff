import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import {
  PAYROLL_PERMISSIONS,
  isInitialSetupCompleted,
  markInitialSetupCompleted,
  recordAuditLog,
  resolveUploadsDir,
} from "./db.ts";
import { mountCatalogAndImagesModule } from "./modules/catalog_images.ts";
import { mountInventoryAndSecurityModule } from "./modules/inventory_security.ts";
import { mountPosFinanceSecurityModule } from "./modules/pos_finance_security.ts";
import { mountPurchasingAndSecurityModule } from "./modules/purchasing_security.ts";
import { mountFoodSafetyModule } from "./modules/food_safety.ts";
import { mountWorkforceModule } from "./modules/workforce.ts";
import { mountDashboardsModule } from "./modules/dashboards.ts";
import {
  AUTH_POLICY_FLAGS,
  REFRESH_COOKIE_NAME,
  authRateLimiter,
  buildOtpAuthUri,
  clearRefreshCookie,
  createAccessToken,
  createRefreshToken,
  decodeToken,
  generateMfaBackupCodes,
  generateMfaChallengeToken,
  generateRecoveryCode,
  generateTotpSecret,
  getAccessExpireMinutes,
  getAccountLockoutConfig,
  getClientMeta,
  getRateLimitConfig,
  getRecoveryConfig,
  getRefreshExpireDays,
  hashPassword,
  hashToken,
  normalizeUsername,
  parseCookies,
  resolveDeviceMeta,
  setRefreshCookie,
  utcNowIso,
  validatePasswordStrength,
  validateStrictLowercasePassword,
  validateSuperAdminInitialPassword,
  validateSuperAdminPin,
  verifyCookieCsrf,
  verifyPassword,
  verifyTotpCode,
} from "./security.ts";
import {
  createPasskeyAuthenticationOptions,
  createPasskeyRegistrationOptions,
  generateChallengeSecret,
  parseStoredOrigins,
  resolveWebAuthnContext,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
} from "./webauthn.ts";

interface UserRow {
  id: string;
  full_name: string;
  username: string;
  email: string | null;
  phone_number: string | null;
  department_id: string | null;
  department_name?: string | null;
  position: string | null;
  password_hash: string;
  role_id: string;
  role_name?: string | null;
  is_active: number;
  is_super_admin: number;
  is_initial_super_admin: number;
  must_change_password: number;
  failed_login_attempts: number;
  locked_until: string | null;
  last_login_at: string | null;
  last_password_change_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface AuthedRequest extends Request {
  currentUser?: UserRow;
  currentPermissions?: Set<string>;
  sessionFamily?: string | null;
}

const DEFAULT_FOOTER_COMMITMENT = {
  footer_commitment_title_en: "OUR COMMITMENT TO QUALITY",
  footer_commitment_body_en:
    "We are dedicated to serving Selam Hospital and its community with fresh, hygienic, nutritious, and high-quality food and beverages. We strive to provide excellent customer service, a welcoming environment, and a satisfying experience for every customer.",
  footer_commitment_title_am: "የጥራት እና የአገልግሎት ቃል ኪዳናችን",
  footer_commitment_body_am:
    "ለሰላም ሆስፒታልና ለካፌተሪያችን ተጠቃሚዎች ትኩስ፣ ንጹህ፣ ገንቢና ጥራት ያለው ምግብና መጠጥ ለማቅረብ ቁርጠኞች ነን። እያንዳንዱ ተጠቃሚ የሚያረካ አገልግሎት፣ ምቹ አካባቢና አስደሳች ተሞክሮ እንዲያገኝ በጥራትና በኃላፊነት እንሰራለን።",
};

const SAFE_LOGO_FILENAME_RE = /^logo_[a-f0-9]{32}\.(png|jpg|webp)$/;

let lastSuccessfulHealthUtc: string | null = null;
let lastHealthError: string | null = null;

function isDbError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("sqlite") ||
    msg.includes("database") ||
    msg.includes("no such table") ||
    msg.includes("busy") ||
    msg.includes("readonly")
  );
}

function sendDbUnavailable(res: Response): void {
  res.status(503).json({ detail: "Database service is temporarily unavailable." });
}

function loadUserById(db: DatabaseSync, userId: string): UserRow | undefined {
  return db
    .prepare(
      `SELECT u.*, r.role_name, d.department_name
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN departments d ON d.id = u.department_id
       WHERE u.id = ?`
    )
    .get(userId) as UserRow | undefined;
}

function loadUserByUsername(db: DatabaseSync, username: string): UserRow | undefined {
  return db
    .prepare(
      `SELECT u.*, r.role_name, d.department_name
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN departments d ON d.id = u.department_id
       WHERE LOWER(u.username) = LOWER(?)`
    )
    .get(username.trim()) as UserRow | undefined;
}

function getUserPermissions(db: DatabaseSync, user: UserRow): Set<string> {
  const isGeneralManager = user.role_name === "General Manager";
  if (user.is_super_admin) {
    const rows = db.prepare("SELECT permission_name FROM permissions").all() as Array<{ permission_name: string }>;
    const perms = new Set(
      rows.map((r) => r.permission_name).filter((name) => !PAYROLL_PERMISSIONS.has(name))
    );
    if (isGeneralManager) {
      for (const p of PAYROLL_PERMISSIONS) perms.add(p);
    }
    return perms;
  }
  const rows = db
    .prepare(
      `SELECT p.permission_name
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = ?`
    )
    .all(user.role_id) as Array<{ permission_name: string }>;
  const perms = new Set(rows.map((r) => r.permission_name));
  if (!isGeneralManager) {
    for (const p of PAYROLL_PERMISSIONS) perms.delete(p);
  }
  return perms;
}

function buildAuthUserOut(db: DatabaseSync, user: UserRow) {
  return {
    id: user.id,
    full_name: user.full_name,
    username: user.username,
    email: user.email,
    phone_number: user.phone_number,
    department_id: user.department_id,
    department_name: user.department_name ?? null,
    position: user.position,
    role_id: user.role_id,
    role_name: user.role_name || "Unassigned",
    is_active: Boolean(user.is_active),
    is_super_admin: Boolean(user.is_super_admin),
    must_change_password: Boolean(user.must_change_password),
    permissions: Array.from(getUserPermissions(db, user)).sort(),
    last_login_at: user.last_login_at,
    last_password_change_at: user.last_password_change_at,
    created_at: user.created_at,
  };
}

function toUserOut(user: UserRow, employeeCode: string | null) {
  return {
    id: user.id,
    full_name: user.full_name,
    username: user.username,
    email: user.email,
    phone_number: user.phone_number,
    department_id: user.department_id,
    department_name: user.department_name ?? null,
    position: user.position,
    employee_code: employeeCode,
    role_id: user.role_id,
    role_name: user.role_name || "Unassigned",
    is_active: Boolean(user.is_active),
    is_super_admin: Boolean(user.is_super_admin),
    must_change_password: Boolean(user.must_change_password),
    last_login_at: user.last_login_at,
    last_password_change_at: user.last_password_change_at,
    created_by: user.created_by,
    created_at: user.created_at,
    updated_at: user.updated_at,
  };
}

function nextEmployeeCode(db: DatabaseSync): string {
  const rows = db.prepare("SELECT employee_code FROM employees").all() as Array<{ employee_code: string }>;
  let maxNum = 0;
  for (const r of rows) {
    if (r.employee_code?.startsWith("EMP-")) {
      const n = Number.parseInt(r.employee_code.slice(4), 10);
      if (Number.isFinite(n)) maxNum = Math.max(maxNum, n);
    }
  }
  return `EMP-${String(maxNum + 1).padStart(4, "0")}`;
}

function nextDepartmentCode(db: DatabaseSync): string {
  const rows = db.prepare("SELECT department_code FROM departments").all() as Array<{ department_code: string }>;
  let maxNum = 0;
  for (const r of rows) {
    if (r.department_code?.startsWith("DEPT-")) {
      const n = Number.parseInt(r.department_code.slice(5), 10);
      if (Number.isFinite(n)) maxNum = Math.max(maxNum, n);
    }
  }
  return `DEPT-${String(maxNum + 1).padStart(3, "0")}`;
}

function loadFooterCommitment(db: DatabaseSync): Record<string, string> {
  const keys = Object.keys(DEFAULT_FOOTER_COMMITMENT);
  const placeholders = keys.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN (${placeholders})`)
    .all(...keys) as Array<{ setting_key: string; setting_value: string }>;
  const values: Record<string, string> = { ...DEFAULT_FOOTER_COMMITMENT };
  for (const r of rows) {
    if (r.setting_value && r.setting_value.trim()) {
      values[r.setting_key] = r.setting_value.trim();
    }
  }
  return values;
}

function resolveLicensedName(
  cfg: { licensed_organization_name: string | null } | undefined,
  profile: { organization_name: string | null; cafeteria_name: string | null } | undefined
): string {
  if (cfg?.licensed_organization_name?.trim()) return cfg.licensed_organization_name.trim();
  if (profile?.organization_name?.trim()) return profile.organization_name.trim();
  if (profile?.cafeteria_name?.trim()) return profile.cafeteria_name.trim();
  return "SELAM HOSPITAL CAFETERIA";
}

function detectImageExtension(data: Buffer): "png" | "jpg" | "webp" | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "png";
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "jpg";
  }
  if (data.length >= 12 && data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP") {
    return "webp";
  }
  return null;
}

function parseMultipartSingleFile(contentType: string, body: Buffer): { filename: string; data: Buffer } | null {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!match) return null;
  const boundary = `--${match[1] || match[2]}`;
  const boundaryBuf = Buffer.from(boundary, "latin1");
  let start = body.indexOf(boundaryBuf);
  while (start !== -1) {
    const partStart = start + boundaryBuf.length;
    if (body.subarray(partStart, partStart + 2).toString("latin1") === "--") break;
    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), partStart);
    if (headerEnd === -1) break;
    const headersText = body.subarray(partStart, headerEnd).toString("utf8");
    const nextBoundary = body.indexOf(boundaryBuf, headerEnd + 4);
    if (nextBoundary === -1) break;
    const contentEnd = nextBoundary - 2; // strip trailing \r\n
    if (headersText.includes('name="file"') || headersText.includes("filename=")) {
      const fnMatch = /filename="([^"]*)"/i.exec(headersText);
      return {
        filename: fnMatch ? fnMatch[1] : "upload.bin",
        data: body.subarray(headerEnd + 4, Math.max(headerEnd + 4, contentEnd)),
      };
    }
    start = nextBoundary;
  }
  return null;
}

export function createApiRouter(getDatabase: () => DatabaseSync): Router {
  const router = express.Router();

  router.use((req: Request, res: Response, next: NextFunction) => {
    const reqOrigin = String(req.headers.origin || "").trim();
    const hostHeader = String(req.headers["x-forwarded-host"] || req.headers.host || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    if (reqOrigin) {
      let allowed = false;
      try {
        const parsed = new URL(reqOrigin);
        if (hostHeader && parsed.host.toLowerCase() === hostHeader) {
          allowed = true;
        }
      } catch {
        allowed = false;
      }
      const extraOrigins = (process.env.BACKEND_CORS_ORIGINS || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (extraOrigins.includes(reqOrigin)) {
        allowed = true;
      }
      if (allowed) {
        res.setHeader("Access-Control-Allow-Origin", reqOrigin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Requested-With");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
        res.setHeader("Vary", "Origin");
      }
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  // Skip JSON body parser for multipart file upload routes
  router.use((req: Request, res: Response, next: NextFunction) => {
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    if (contentType.includes("multipart/form-data")) {
      next();
      return;
    }
    express.json({ limit: "8mb" })(req, res, next);
  });

  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const authHeader = String(req.headers.authorization || "");
    if (!authHeader.toLowerCase().startsWith("bearer ")) {
      res.status(401).json({ detail: "Not authenticated." });
      return;
    }
    const token = authHeader.slice(7).trim();
    let claims;
    try {
      claims = decodeToken(token, "access");
    } catch {
      res.status(401).json({ detail: "Invalid or expired authentication token." });
      return;
    }
    let db: DatabaseSync;
    try {
      db = getDatabase();
    } catch {
      sendDbUnavailable(res);
      return;
    }
    const user = loadUserById(db, claims.sub);
    if (!user) {
      res.status(401).json({ detail: "Authenticated user account not found." });
      return;
    }
    if (!user.is_active) {
      res.status(403).json({ detail: "User account is deactivated." });
      return;
    }

    req.sessionFamily = claims.sid || null;
    if (claims.sid) {
      const nowIso = utcNowIso();
      const activeSess = db
        .prepare(
          `SELECT id, last_active_at FROM refresh_tokens
           WHERE user_id = ? AND token_family = ? AND revoked_at IS NULL AND expires_at > ?
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(user.id, claims.sid, nowIso) as { id: string; last_active_at: string | null } | undefined;

      if (!activeSess) {
        res.status(401).json({ detail: "Session has been revoked or expired. Please sign in again." });
        return;
      }
      const lastActiveMs = activeSess.last_active_at ? Date.parse(activeSess.last_active_at) : 0;
      if (!Number.isFinite(lastActiveMs) || Date.now() - lastActiveMs > 60_000) {
        db.prepare("UPDATE refresh_tokens SET last_active_at = ? WHERE id = ?").run(nowIso, activeSess.id);
      }
    }

    req.currentUser = user;
    req.currentPermissions = getUserPermissions(db, user);
    next();
  };

  const enforcePasswordUpdated = (req: AuthedRequest, res: Response): boolean => {
    if (req.currentUser?.must_change_password) {
      res.status(403).json({
        detail: "Temporary password change required before accessing protected resources.",
      });
      return false;
    }
    return true;
  };

  const requireSuperAdmin = (req: AuthedRequest, res: Response, next: NextFunction): void => {
    requireAuth(req, res, () => {
      if (!enforcePasswordUpdated(req, res)) return;
      const user = req.currentUser!;
      if (!user.is_super_admin) {
        try {
          const db = getDatabase();
          const { ipAddress, userAgent } = getClientMeta(req);
          recordAuditLog(db, {
            userId: user.id,
            action: "ACCESS_DENIED",
            moduleName: "rbac",
            recordType: "super_admin_endpoint",
            recordId: req.originalUrl,
            description: `Non-Super-Admin attempted privileged route ${req.method} ${req.originalUrl}`,
            ipAddress,
            userAgent,
            severity: "medium",
          });
        } catch {
          // ignore audit failure on deny
        }
        res.status(403).json({ detail: "Super Admin privileges are required for this operation." });
        return;
      }
      next();
    });
  };

  const requireGeneralManager = (req: AuthedRequest, res: Response, next: NextFunction): void => {
    requireAuth(req, res, () => {
      if (!enforcePasswordUpdated(req, res)) return;
      const user = req.currentUser!;
      if (user.role_name !== "General Manager") {
        try {
          const db = getDatabase();
          const { ipAddress, userAgent } = getClientMeta(req);
          recordAuditLog(db, {
            userId: user.id,
            userRole: user.role_name || "Unassigned",
            action: "PAYROLL_ACCESS_DENIED",
            moduleName: "payroll",
            recordType: "payroll_endpoint",
            recordId: req.originalUrl,
            description: `Unauthorized salary/payroll access attempt by role '${user.role_name || "Unassigned"}' (${user.username}) on ${req.method} ${req.originalUrl}.`,
            ipAddress,
            userAgent,
            severity: "high",
          });
        } catch {
          // ignore audit failure
        }
        res.status(403).json({
          detail: "Access denied. Only the General Manager is authorized to access salary and payroll information.",
        });
        return;
      }
      next();
    });
  };

  const requirePermissions = (...required: string[]) => {
    return (req: AuthedRequest, res: Response, next: NextFunction): void => {
      requireAuth(req, res, () => {
        if (!enforcePasswordUpdated(req, res)) return;
        const user = req.currentUser!;
        const requiresPayroll = required.some((p) => PAYROLL_PERMISSIONS.has(p));
        if (user.is_super_admin && !requiresPayroll) {
          next();
          return;
        }
        const granted = req.currentPermissions || new Set<string>();
        const missing = required.filter((p) => !granted.has(p));
        if (missing.length > 0) {
          try {
            const db = getDatabase();
            const { ipAddress, userAgent } = getClientMeta(req);
            recordAuditLog(db, {
              userId: user.id,
              userRole: user.role_name,
              action: requiresPayroll ? "PAYROLL_ACCESS_DENIED" : "ACCESS_DENIED",
              moduleName: requiresPayroll ? "payroll" : "rbac",
              recordType: "endpoint",
              recordId: req.originalUrl,
              description: `Denied access to ${req.method} ${req.originalUrl}. Missing permissions: ${missing.join(", ")}`,
              ipAddress,
              userAgent,
              severity: requiresPayroll ? "high" : "medium",
            });
          } catch {
            // ignore audit failure
          }
          res.status(403).json({
            detail: requiresPayroll
              ? "Access denied. Only the General Manager is authorized to access salary and payroll information."
              : `Insufficient permissions. Required: ${missing.join(", ")}`,
          });
          return;
        }
        next();
      });
    };
  };

  // =========================================================================
  // HEALTH & DIAGNOSTICS
  // =========================================================================
  router.get("/health", (_req: Request, res: Response) => {
    const nowIso = utcNowIso();
    let db: DatabaseSync;
    try {
      db = getDatabase();
      db.prepare("SELECT 1 as ok").get();
      lastSuccessfulHealthUtc = nowIso;
      lastHealthError = null;
    } catch (err) {
      const name = err instanceof Error ? err.name : "DatabaseError";
      lastHealthError = `${nowIso}: Database connectivity check failed (${name})`;
      sendDbUnavailable(res);
      return;
    }

    let superAdminInitialized = false;
    try {
      superAdminInitialized = isInitialSetupCompleted(db);
    } catch {
      superAdminInitialized = false;
    }

    res.json({
      status: "healthy",
      api: "online",
      service: process.env.APP_NAME || "SELAM CAFETERIA MANAGEMENT SYSTEM",
      environment: process.env.APP_ENV || "development",
      database: "connected",
      super_admin_initialized: superAdminInitialized,
      initial_setup_completed: superAdminInitialized,
      deployment_node_mode: process.env.DEPLOYMENT_NODE_MODE || "local",
      node_device_id: process.env.NODE_DEVICE_ID || "selam-primary-node",
      timezone: "Africa/Addis_Ababa",
      currency: "ETB",
      auth_policy: AUTH_POLICY_FLAGS,
      timestamp_utc: nowIso,
    });
  });

  router.get("/health/diagnostics", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const nowIso = utcNowIso();
    let dbConnected = false;
    let superAdminInitialized = false;
    let currentError: string | null = null;
    try {
      const db = getDatabase();
      db.prepare("SELECT 1").get();
      dbConnected = true;
      superAdminInitialized = isInitialSetupCompleted(db);
      lastSuccessfulHealthUtc = nowIso;
      lastHealthError = null;
    } catch (err) {
      const name = err instanceof Error ? err.name : "DatabaseError";
      currentError = `Database connectivity failed (${name})`;
      lastHealthError = `${nowIso}: ${currentError}`;
    }

    res.json({
      checked_by: req.currentUser!.username,
      application_status: "online",
      api_version: "3.1.0",
      database_status: dbConnected ? "connected" : "disconnected",
      database_query_verified: dbConnected,
      last_successful_health_check_utc: lastSuccessfulHealthUtc,
      last_connection_error: currentError || lastHealthError,
      environment: process.env.APP_ENV || "development",
      deployment_node_mode: process.env.DEPLOYMENT_NODE_MODE || "local",
      node_device_id: process.env.NODE_DEVICE_ID || "selam-primary-node",
      super_admin_initialized: superAdminInitialized,
      initial_setup_completed: superAdminInitialized,
      timezone: "Africa/Addis_Ababa",
      currency: "ETB",
      checked_at_utc: nowIso,
    });
  });

  // =========================================================================
  // AUTHENTICATION & SUPER ADMIN BOOTSTRAP / RECOVERY
  // =========================================================================
  router.get("/auth/bootstrap-status", (_req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const setupCompleted = isInitialSetupCompleted(db);
      res.json({
        super_admin_initialized: setupCompleted,
        initial_setup_completed: setupCompleted,
        setup_open: !setupCompleted,
        auth_policy: AUTH_POLICY_FLAGS,
      });
    } catch {
      sendDbUnavailable(res);
    }
  });

  router.post("/auth/super-admin/setup", (req: Request, res: Response) => {
    let db: DatabaseSync;
    try {
      db = getDatabase();
    } catch {
      sendDbUnavailable(res);
      return;
    }

    const { ipAddress, userAgent } = getClientMeta(req);
    const body = (req.body || {}) as {
      full_name?: string;
      username?: string;
      email?: string | null;
      phone_number?: string | null;
      password?: string;
      confirm_password?: string;
    };

    const fullName = String(body.full_name || "").trim();
    const normalizedUsername = String(body.username || "").trim().toLowerCase();
    const rawEmail = typeof body.email === "string" ? body.email.trim() : "";
    const normalizedEmail = rawEmail ? rawEmail.toLowerCase() : null;
    const rawPhone = typeof body.phone_number === "string" ? body.phone_number.trim() : "";
    const cleanedPhone = rawPhone ? rawPhone.slice(0, 40) : null;
    const password = String(body.password || "");
    const confirmPassword = String(body.confirm_password || "");

    if (fullName.length < 2) {
      res.status(422).json({ detail: "Full name is required." });
      return;
    }
    if (!/^[a-z0-9._-]{3,50}$/.test(normalizedUsername)) {
      res.status(422).json({
        detail: "Username must be 3-50 characters and contain only letters, numbers, '.', '_', or '-'.",
      });
      return;
    }
    if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      res.status(422).json({ detail: "Please enter a valid email address." });
      return;
    }

    try {
      db.exec("BEGIN IMMEDIATE");
      if (isInitialSetupCompleted(db)) {
        recordAuditLog(db, {
          userId: null,
          action: "SUPER_ADMIN_SETUP_BLOCKED",
          moduleName: "auth",
          recordType: "user",
          recordId: null,
          description: "Blocked attempt to register a second Super Admin via public setup endpoint.",
          ipAddress,
          userAgent,
          severity: "critical",
        });
        db.exec("COMMIT");
        res.status(403).json({
          detail: "Initial Super Admin setup is already completed and permanently locked.",
        });
        return;
      }

      if (password !== confirmPassword) {
        db.exec("ROLLBACK");
        res.status(400).json({ detail: "Password and confirmation password do not match." });
        return;
      }

      const pwError = validateStrictLowercasePassword(password);
      if (pwError) {
        db.exec("ROLLBACK");
        res.status(422).json({ detail: pwError });
        return;
      }

      const dupUser = db
        .prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)")
        .get(normalizedUsername);
      if (dupUser) {
        db.exec("ROLLBACK");
        res.status(409).json({ detail: "Username already exists." });
        return;
      }

      if (normalizedEmail) {
        const dupEmail = db
          .prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)")
          .get(normalizedEmail);
        if (dupEmail) {
          db.exec("ROLLBACK");
          res.status(409).json({ detail: "Email address is already registered." });
          return;
        }
      }

      const superRole = db
        .prepare("SELECT id FROM roles WHERE role_name = 'Super Admin'")
        .get() as { id: string } | undefined;
      if (!superRole) {
        db.exec("ROLLBACK");
        res.status(500).json({ detail: "Super Admin system role missing." });
        return;
      }

      const now = utcNowIso();
      const userId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO users (
          id, full_name, username, email, phone_number, password_hash, role_id, is_active, is_super_admin,
          is_initial_super_admin, must_change_password, failed_login_attempts, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 0, 0, ?, ?)`
      ).run(
        userId,
        fullName,
        normalizedUsername,
        normalizedEmail,
        cleanedPhone,
        hashPassword(password),
        superRole.id,
        now,
        now
      );

      markInitialSetupCompleted(db, {
        userId,
        username: normalizedUsername,
        lockSource: "web_setup",
      });

      recordAuditLog(db, {
        userId,
        userRole: "Super Admin",
        action: "SUPER_ADMIN_BOOTSTRAPPED",
        moduleName: "auth",
        recordType: "user",
        recordId: userId,
        description: `Initial Super Admin account '${normalizedUsername}' created via secure bootstrap.`,
        ipAddress,
        userAgent,
        severity: "high",
      });
      db.exec("COMMIT");

      const created = loadUserById(db, userId)!;
      res.status(201).json(buildAuthUserOut(db, created));
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      if (isDbError(err)) {
        const msg = err instanceof Error ? err.message.toLowerCase() : "";
        if (msg.includes("unique")) {
          if (isInitialSetupCompleted(db)) {
            res.status(403).json({
              detail: "Initial Super Admin setup is already completed and permanently locked.",
            });
            return;
          }
          res.status(409).json({ detail: "Username already exists." });
          return;
        }
        sendDbUnavailable(res);
        return;
      }
      res.status(500).json({ detail: "Failed to initialize Super Admin account." });
    }
  });

  router.post("/auth/register", (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const { ipAddress, userAgent } = getClientMeta(req);
      recordAuditLog(db, {
        userId: null,
        action: "PUBLIC_SIGNUP_BLOCKED",
        moduleName: "auth",
        recordType: "user",
        recordId: null,
        description: "Blocked public self-registration attempt on /auth/register.",
        ipAddress,
        userAgent,
        severity: "medium",
      });
    } catch {
      // still enforce 403
    }
    res.status(403).json({
      detail: "Public self-registration is disabled. Please contact your system administrator to create an account.",
    });
  });

  const issueLoginSession = (
    db: DatabaseSync,
    req: Request,
    res: Response,
    user: UserRow,
    opts: {
      deviceId?: string | null;
      deviceName?: string | null;
      platform?: string | null;
      auditAction?: string;
    }
  ) => {
    const { ipAddress, userAgent } = getClientMeta(req);
    const devMeta = resolveDeviceMeta({
      deviceId: opts.deviceId,
      deviceName: opts.deviceName,
      platform: opts.platform,
      userAgent,
    });
    const nowIso = utcNowIso();
    db.prepare(
      "UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?"
    ).run(nowIso, nowIso, user.id);

    const roleName = user.role_name || null;
    const refreshDays = getRefreshExpireDays();
    const refresh = createRefreshToken({
      userId: user.id,
      expiresDays: refreshDays,
    });
    const access = createAccessToken({
      userId: user.id,
      username: user.username,
      isSuperAdmin: Boolean(user.is_super_admin),
      roleName,
      sessionId: refresh.family,
    });

    db.prepare(
      `INSERT INTO refresh_tokens (
        id, user_id, token_jti, token_family, token_hash, expires_at,
        device_id, device_name, platform, last_active_at, ip_address, user_agent, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      user.id,
      refresh.jti,
      refresh.family,
      hashToken(refresh.token),
      refresh.expiresAtIso,
      devMeta.deviceId,
      devMeta.deviceName,
      devMeta.platform,
      nowIso,
      ipAddress,
      userAgent,
      nowIso
    );

    const deviceNote = ` (${devMeta.deviceName} [${devMeta.platform}])`;
    recordAuditLog(db, {
      userId: user.id,
      userRole: roleName,
      workstation: devMeta.deviceId || devMeta.deviceName,
      action: opts.auditAction || "LOGIN_SUCCESS",
      moduleName: "auth",
      recordType: "user",
      recordId: user.id,
      description: `User '${user.username}' signed in successfully${deviceNote}.`,
      ipAddress,
      userAgent,
      severity: "info",
    });

    setRefreshCookie(req, res, refresh.token, refresh.maxAgeSeconds);
    const freshUser = loadUserById(db, user.id)!;
    res.json({
      access_token: access.token,
      refresh_token: refresh.token,
      token_type: "bearer",
      expires_in: getAccessExpireMinutes() * 60,
      user: buildAuthUserOut(db, freshUser),
    });
  };

  const handleLogin = (requireSuperAdminPortal: boolean) => (req: Request, res: Response) => {
    let db: DatabaseSync;
    try {
      db = getDatabase();
    } catch {
      sendDbUnavailable(res);
      return;
    }

    const body = (req.body || {}) as {
      username?: string;
      password?: string;
      device_id?: string;
      device_name?: string;
      platform?: string;
      portal?: "staff" | "super_admin";
    };
    const normalizedUsername = normalizeUsername(body.username);
    const password = String(body.password ?? "");
    if (!normalizedUsername || !password) {
      res.status(422).json({ detail: "Username and password are required." });
      return;
    }

    const { ipAddress, userAgent } = getClientMeta(req);
    const rateKey = `${ipAddress}:${normalizedUsername}`;
    const rateCfg = getRateLimitConfig();
    const [allowed, retryAfter] = authRateLimiter.checkAndRecord(
      rateKey,
      rateCfg.maxAttempts,
      rateCfg.windowSeconds
    );
    if (!allowed) {
      recordAuditLog(db, {
        userId: null,
        action: "LOGIN_RATE_LIMITED",
        moduleName: "auth",
        recordType: "user",
        recordId: normalizedUsername,
        description: `Rate limit exceeded for login attempt from ${ipAddress}.`,
        ipAddress,
        userAgent,
        severity: "high",
      });
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({
        detail: `Too many login attempts. Try again in ${retryAfter} seconds.`,
      });
      return;
    }

    const user = loadUserByUsername(db, normalizedUsername);
    const nowIso = utcNowIso();

    if (user?.locked_until && user.locked_until > nowIso) {
      recordAuditLog(db, {
        userId: user.id,
        userRole: user.role_name,
        action: "LOGIN_BLOCKED_LOCKED",
        moduleName: "auth",
        recordType: "user",
        recordId: user.id,
        description: `Locked account '${user.username}' attempted sign in before lockout expiry.`,
        ipAddress,
        userAgent,
        severity: "high",
      });
      res.status(429).json({
        detail: "Too many failed login attempts. Account is temporarily locked.",
      });
      return;
    }

    if (!user || !verifyPassword(password, user.password_hash)) {
      const lockCfg = getAccountLockoutConfig();
      if (user) {
        const nextAttempts = (user.failed_login_attempts || 0) + 1;
        const lockedUntil =
          nextAttempts >= lockCfg.maxAttempts
            ? utcNowIso(lockCfg.lockoutMinutes * 60 * 1000)
            : null;
        db.prepare(
          "UPDATE users SET failed_login_attempts = ?, locked_until = COALESCE(?, locked_until), updated_at = ? WHERE id = ?"
        ).run(nextAttempts, lockedUntil, nowIso, user.id);

        if (lockedUntil) {
          recordAuditLog(db, {
            userId: user.id,
            userRole: user.role_name,
            action: "ACCOUNT_LOCKED",
            moduleName: "auth",
            recordType: "user",
            recordId: user.id,
            description: `Account '${user.username}' locked for ${lockCfg.lockoutMinutes} minutes after repeated failed logins.`,
            ipAddress,
            userAgent,
            severity: "critical",
          });
        }
      }
      recordAuditLog(db, {
        userId: user ? user.id : null,
        userRole: user ? user.role_name : null,
        action: "LOGIN_FAILED",
        moduleName: "auth",
        recordType: "user",
        recordId: user ? user.id : normalizedUsername,
        description: "Authentication failed with invalid credentials.",
        ipAddress,
        userAgent,
        severity: "medium",
      });
      res.status(401).json({ detail: "Invalid username or password." });
      return;
    }

    // Strict portal separation
    const isSuperAdminPortal = requireSuperAdminPortal || body.portal === "super_admin";
    if (isSuperAdminPortal) {
      if (!user.is_super_admin) {
        recordAuditLog(db, {
          userId: user.id,
          userRole: user.role_name,
          action: "SUPER_ADMIN_PORTAL_ACCESS_DENIED",
          moduleName: "auth",
          recordType: "user",
          recordId: user.id,
          description: `Non-Super-Admin '${user.username}' attempted Super Admin portal authentication.`,
          ipAddress,
          userAgent,
          severity: "critical",
        });
        res.status(403).json({
          detail: "Access denied. Super Admin privileges are required for this portal.",
        });
        return;
      }
    } else if (body.portal === "staff" && user.is_super_admin) {
      res.status(403).json({
        detail: "Super Admin accounts must sign in through the dedicated Super Admin Login portal.",
      });
      return;
    }

    if (!user.is_active) {
      recordAuditLog(db, {
        userId: user.id,
        userRole: user.role_name,
        action: "LOGIN_BLOCKED_INACTIVE",
        moduleName: "auth",
        recordType: "user",
        recordId: user.id,
        description: `Inactive account '${user.username}' attempted to sign in.`,
        ipAddress,
        userAgent,
        severity: "medium",
      });
      res.status(403).json({
        detail: "Account is deactivated. Contact the Super Administrator.",
      });
      return;
    }

    authRateLimiter.reset(rateKey);

    // Super Admin MFA enforcement when TOTP MFA is enabled
    const mfaRow = isSuperAdminPortal
      ? (db
          .prepare("SELECT mfa_enabled, totp_secret FROM user_mfa_settings WHERE user_id = ?")
          .get(user.id) as { mfa_enabled: number; totp_secret: string | null } | undefined)
      : undefined;

    const devMeta = resolveDeviceMeta({
      deviceId: body.device_id,
      deviceName: body.device_name,
      platform: body.platform,
      userAgent,
    });

    if (isSuperAdminPortal && mfaRow?.mfa_enabled === 1 && mfaRow.totp_secret) {
      db.prepare(
        "UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?"
      ).run(nowIso, user.id);

      const challengeToken = generateMfaChallengeToken();
      const challengeExpiresAt = utcNowIso(5 * 60 * 1000);
      db.prepare(
        `INSERT INTO mfa_challenges (
          id, user_id, token_hash, remember_me, device_id, device_name, platform, failed_attempts, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
        crypto.randomUUID(),
        user.id,
        hashToken(challengeToken),
        0,
        devMeta.deviceId,
        devMeta.deviceName,
        devMeta.platform,
        challengeExpiresAt,
        nowIso
      );

      recordAuditLog(db, {
        userId: user.id,
        userRole: user.role_name,
        workstation: devMeta.deviceId || devMeta.deviceName,
        action: "SUPER_ADMIN_MFA_CHALLENGE_ISSUED",
        moduleName: "auth",
        recordType: "user",
        recordId: user.id,
        description: `Issued MFA verification challenge for Super Admin '${user.username}' (${devMeta.deviceName}).`,
        ipAddress,
        userAgent,
        severity: "info",
      });

      res.json({
        mfa_required: true,
        mfa_challenge_token: challengeToken,
        mfa_methods: ["totp", "backup_code"],
        expires_in: 300,
        username: user.username,
      });
      return;
    }

    issueLoginSession(db, req, res, user, {
      deviceId: devMeta.deviceId,
      deviceName: devMeta.deviceName,
      platform: devMeta.platform,
    });
  };

  router.post("/auth/login", handleLogin(false));
  router.post("/auth/super-admin/login", handleLogin(true));

  router.post("/auth/super-admin/mfa/verify", (req: Request, res: Response) => {
    let db: DatabaseSync;
    try {
      db = getDatabase();
    } catch {
      sendDbUnavailable(res);
      return;
    }

    const { ipAddress, userAgent } = getClientMeta(req);
    const rateCfg = getRateLimitConfig();
    const mfaRateKey = `mfa_verify:${ipAddress}`;
    const [allowed, retryAfter] = authRateLimiter.checkAndRecord(
      mfaRateKey,
      rateCfg.maxAttempts,
      rateCfg.windowSeconds
    );
    if (!allowed) {
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({
        detail: `Too many MFA verification attempts. Try again in ${retryAfter} seconds.`,
      });
      return;
    }

    const body = (req.body || {}) as {
      mfa_challenge_token?: string;
      code?: string;
      use_backup_code?: boolean;
    };
    const rawChallenge = String(body.mfa_challenge_token || "").trim();
    const rawCode = String(body.code || "").trim();
    if (!rawChallenge || !rawCode) {
      res.status(422).json({ detail: "MFA challenge token and verification code are required." });
      return;
    }

    const nowIso = utcNowIso();
    const challenge = db
      .prepare("SELECT * FROM mfa_challenges WHERE token_hash = ?")
      .get(hashToken(rawChallenge)) as
      | {
          id: string;
          user_id: string;
          remember_me: number;
          device_id: string | null;
          device_name: string | null;
          platform: string | null;
          failed_attempts: number;
          expires_at: string;
          used_at: string | null;
        }
      | undefined;

    if (!challenge || challenge.used_at || challenge.expires_at <= nowIso || challenge.failed_attempts >= 5) {
      res.status(401).json({ detail: "Invalid or expired MFA verification session. Please sign in again." });
      return;
    }

    const user = loadUserById(db, challenge.user_id);
    if (!user || !user.is_active || !user.is_super_admin) {
      res.status(403).json({ detail: "Super Admin account is unavailable." });
      return;
    }

    const mfaSettings = db
      .prepare("SELECT * FROM user_mfa_settings WHERE user_id = ?")
      .get(user.id) as
      | {
          user_id: string;
          mfa_enabled: number;
          totp_secret: string | null;
          backup_codes_hashes: string;
        }
      | undefined;

    if (!mfaSettings || mfaSettings.mfa_enabled !== 1 || !mfaSettings.totp_secret) {
      res.status(400).json({ detail: "MFA is not active for this account." });
      return;
    }

    let verified = false;
    let usedBackupHash: string | null = null;
    if (body.use_backup_code || !/^[0-9]{6}$/.test(rawCode.replace(/\s+/g, ""))) {
      const cleaned = rawCode.toUpperCase().replace(/[^A-F0-9]/g, "");
      const candidateForms = Array.from(
        new Set([
          rawCode.toUpperCase(),
          cleaned.length === 8 ? `${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}` : "",
        ].filter(Boolean))
      );
      let hashes: string[] = [];
      try {
        hashes = JSON.parse(mfaSettings.backup_codes_hashes || "[]") as string[];
      } catch {
        hashes = [];
      }
      for (const candidate of candidateForms) {
        const h = hashToken(candidate);
        if (hashes.includes(h)) {
          verified = true;
          usedBackupHash = h;
          break;
        }
      }
    } else {
      verified = verifyTotpCode(mfaSettings.totp_secret, rawCode);
    }

    if (!verified) {
      const nextAttempts = challenge.failed_attempts + 1;
      const invalidate = nextAttempts >= 5 ? nowIso : null;
      db.prepare("UPDATE mfa_challenges SET failed_attempts = ?, used_at = COALESCE(?, used_at) WHERE id = ?").run(
        nextAttempts,
        invalidate,
        challenge.id
      );
      recordAuditLog(db, {
        userId: user.id,
        userRole: user.role_name,
        action: "SUPER_ADMIN_MFA_FAILED",
        moduleName: "auth",
        recordType: "user",
        recordId: user.id,
        description: `Invalid MFA verification code entered for '${user.username}'.`,
        ipAddress,
        userAgent,
        severity: "high",
      });
      res.status(401).json({ detail: "Invalid authentication code." });
      return;
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      const updateResult = db
        .prepare("UPDATE mfa_challenges SET used_at = ? WHERE id = ? AND used_at IS NULL")
        .run(nowIso, challenge.id);
      if ((updateResult as { changes?: number }).changes === 0) {
        db.exec("ROLLBACK");
        res.status(401).json({ detail: "MFA challenge has already been used." });
        return;
      }

      if (usedBackupHash) {
        let hashes: string[] = [];
        try {
          hashes = JSON.parse(mfaSettings.backup_codes_hashes || "[]") as string[];
        } catch {
          hashes = [];
        }
        const remaining = hashes.filter((h) => h !== usedBackupHash);
        db.prepare(
          "UPDATE user_mfa_settings SET backup_codes_hashes = ?, last_verified_at = ?, updated_at = ? WHERE user_id = ?"
        ).run(JSON.stringify(remaining), nowIso, nowIso, user.id);
      } else {
        db.prepare(
          "UPDATE user_mfa_settings SET last_verified_at = ?, updated_at = ? WHERE user_id = ?"
        ).run(nowIso, nowIso, user.id);
      }

      recordAuditLog(db, {
        userId: user.id,
        userRole: "Super Admin",
        action: usedBackupHash ? "SUPER_ADMIN_MFA_BACKUP_USED" : "SUPER_ADMIN_MFA_VERIFIED",
        moduleName: "auth",
        recordType: "user",
        recordId: user.id,
        description: `Super Admin '${user.username}' completed MFA verification${usedBackupHash ? " via single-use backup code" : ""}.`,
        ipAddress,
        userAgent,
        severity: usedBackupHash ? "high" : "info",
      });
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }

    authRateLimiter.reset(mfaRateKey);
    issueLoginSession(db, req, res, user, {
      deviceId: challenge.device_id,
      deviceName: challenge.device_name,
      platform: challenge.platform,
    });
  });

  router.get("/auth/super-admin/mfa/status", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const row = db
      .prepare("SELECT * FROM user_mfa_settings WHERE user_id = ?")
      .get(req.currentUser!.id) as
      | {
          mfa_enabled: number;
          backup_codes_hashes: string;
          enrolled_at: string | null;
          last_verified_at: string | null;
        }
      | undefined;

    let backupRemaining = 0;
    if (row?.backup_codes_hashes) {
      try {
        backupRemaining = (JSON.parse(row.backup_codes_hashes) as string[]).length;
      } catch {
        backupRemaining = 0;
      }
    }
    res.json({
      mfa_enabled: Boolean(row?.mfa_enabled === 1),
      enrolled_at: row?.enrolled_at || null,
      last_verified_at: row?.last_verified_at || null,
      backup_codes_remaining: backupRemaining,
    });
  });

  router.post("/auth/super-admin/mfa/setup", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = req.currentUser!;
    const existing = db
      .prepare("SELECT mfa_enabled FROM user_mfa_settings WHERE user_id = ?")
      .get(user.id) as { mfa_enabled: number } | undefined;

    if (existing?.mfa_enabled === 1) {
      res.status(400).json({
        detail: "Multi-factor authentication is already enabled. Disable MFA before re-configuring.",
      });
      return;
    }

    const secret = generateTotpSecret();
    const otpauthUri = buildOtpAuthUri({ secret, username: user.username });
    const nowIso = utcNowIso();
    db.prepare(
      `INSERT INTO user_mfa_settings (user_id, mfa_enabled, totp_secret, backup_codes_hashes, updated_at)
       VALUES (?, 0, ?, '[]', ?)
       ON CONFLICT(user_id) DO UPDATE SET
         mfa_enabled = 0,
         totp_secret = excluded.totp_secret,
         backup_codes_hashes = '[]',
         updated_at = excluded.updated_at`
    ).run(user.id, secret, nowIso);

    const { ipAddress, userAgent } = getClientMeta(req);
    recordAuditLog(db, {
      userId: user.id,
      userRole: "Super Admin",
      action: "SUPER_ADMIN_MFA_SETUP_INITIATED",
      moduleName: "auth",
      recordType: "user",
      recordId: user.id,
      description: `Super Admin '${user.username}' initiated TOTP MFA enrollment.`,
      ipAddress,
      userAgent,
      severity: "medium",
    });

    res.json({
      secret,
      otpauth_uri: otpauthUri,
      issuer: "Selam Cafeteria",
      account_name: user.username,
    });
  });

  router.post("/auth/super-admin/mfa/enable", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = req.currentUser!;
    const body = (req.body || {}) as { totp_code?: string };
    const code = String(body.totp_code || "").trim();

    const row = db
      .prepare("SELECT mfa_enabled, totp_secret FROM user_mfa_settings WHERE user_id = ?")
      .get(user.id) as { mfa_enabled: number; totp_secret: string | null } | undefined;

    if (!row?.totp_secret) {
      res.status(400).json({ detail: "Initialize MFA setup before enabling." });
      return;
    }
    if (row.mfa_enabled === 1) {
      res.status(400).json({ detail: "Multi-factor authentication is already enabled." });
      return;
    }
    if (!verifyTotpCode(row.totp_secret, code)) {
      res.status(400).json({ detail: "Invalid 6-digit verification code from authenticator app." });
      return;
    }

    const { codes, hashes } = generateMfaBackupCodes(8);
    const nowIso = utcNowIso();
    db.prepare(
      `UPDATE user_mfa_settings
       SET mfa_enabled = 1, backup_codes_hashes = ?, enrolled_at = ?, last_verified_at = ?, updated_at = ?
       WHERE user_id = ?`
    ).run(JSON.stringify(hashes), nowIso, nowIso, nowIso, user.id);

    const { ipAddress, userAgent } = getClientMeta(req);
    recordAuditLog(db, {
      userId: user.id,
      userRole: "Super Admin",
      action: "SUPER_ADMIN_MFA_ENABLED",
      moduleName: "auth",
      recordType: "user",
      recordId: user.id,
      description: `Super Admin '${user.username}' enabled TOTP multi-factor authentication.`,
      ipAddress,
      userAgent,
      severity: "high",
    });

    res.json({
      mfa_enabled: true,
      backup_codes: codes,
      message: "Multi-factor authentication enabled. Store these single-use backup codes safely.",
    });
  });

  router.post("/auth/super-admin/mfa/disable", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = req.currentUser!;
    const body = (req.body || {}) as { current_password?: string; code?: string };
    const currentPassword = String(body.current_password ?? "");
    const code = String(body.code || "").trim();

    if (!verifyPassword(currentPassword, user.password_hash)) {
      res.status(400).json({ detail: "Current password is incorrect." });
      return;
    }

    const row = db
      .prepare("SELECT mfa_enabled, totp_secret, backup_codes_hashes FROM user_mfa_settings WHERE user_id = ?")
      .get(user.id) as
      | { mfa_enabled: number; totp_secret: string | null; backup_codes_hashes: string }
      | undefined;

    if (!row || row.mfa_enabled !== 1 || !row.totp_secret) {
      res.status(400).json({ detail: "Multi-factor authentication is not enabled." });
      return;
    }

    let validCode = verifyTotpCode(row.totp_secret, code);
    if (!validCode) {
      const cleaned = code.toUpperCase().replace(/[^A-F0-9]/g, "");
      const candidateForms = Array.from(
        new Set([
          code.toUpperCase(),
          cleaned.length === 8 ? `${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}` : "",
        ].filter(Boolean))
      );
      let hashes: string[] = [];
      try {
        hashes = JSON.parse(row.backup_codes_hashes || "[]") as string[];
      } catch {
        hashes = [];
      }
      validCode = candidateForms.some((c) => hashes.includes(hashToken(c)));
    }

    if (!validCode) {
      res.status(400).json({ detail: "Valid 6-digit authenticator code or backup code is required." });
      return;
    }

    const nowIso = utcNowIso();
    db.prepare(
      `UPDATE user_mfa_settings
       SET mfa_enabled = 0, totp_secret = NULL, backup_codes_hashes = '[]', updated_at = ?
       WHERE user_id = ?`
    ).run(nowIso, user.id);

    const { ipAddress, userAgent } = getClientMeta(req);
    recordAuditLog(db, {
      userId: user.id,
      userRole: "Super Admin",
      action: "SUPER_ADMIN_MFA_DISABLED",
      moduleName: "auth",
      recordType: "user",
      recordId: user.id,
      description: `Super Admin '${user.username}' disabled multi-factor authentication.`,
      ipAddress,
      userAgent,
      severity: "high",
    });

    res.json({
      mfa_enabled: false,
      message: "Multi-factor authentication has been disabled.",
    });
  });

  // =========================================================================
  // SUPER ADMIN WEBAUTHN / FIDO2 PASSKEY AUTHENTICATION
  // =========================================================================
  const extractClientChallenge = (credential: unknown): string | null => {
    try {
      const resp = (credential as { response?: { clientDataJSON?: unknown } })?.response;
      if (!resp || typeof resp.clientDataJSON !== "string" || !resp.clientDataJSON) {
        return null;
      }
      const decoded = Buffer.from(resp.clientDataJSON, "base64url").toString("utf8");
      const parsed = JSON.parse(decoded) as { challenge?: unknown };
      return typeof parsed.challenge === "string" && parsed.challenge ? parsed.challenge : null;
    } catch {
      return null;
    }
  };

  router.get("/auth/webauthn/credentials", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT id, credential_id, device_name, credential_device_type, backed_up,
                transports, is_revoked, revoked_at, created_at, last_used_at
         FROM webauthn_credentials
         WHERE user_id = ?
         ORDER BY is_revoked ASC, created_at DESC`
      )
      .all(req.currentUser!.id) as Array<{
      id: string;
      credential_id: string;
      device_name: string;
      credential_device_type: string;
      backed_up: number;
      transports: string;
      is_revoked: number;
      revoked_at: string | null;
      created_at: string;
      last_used_at: string | null;
    }>;

    res.json(
      rows.map((r) => {
        let transports: string[] = [];
        try {
          const parsed = JSON.parse(r.transports || "[]");
          if (Array.isArray(parsed)) transports = parsed.map(String);
        } catch {
          transports = [];
        }
        return {
          id: r.id,
          credential_id: r.credential_id,
          device_name: r.device_name,
          credential_device_type: r.credential_device_type,
          backed_up: Boolean(r.backed_up),
          transports,
          is_revoked: Boolean(r.is_revoked),
          revoked_at: r.revoked_at,
          created_at: r.created_at,
          last_used_at: r.last_used_at,
        };
      })
    );
  });

  router.post(
    "/auth/webauthn/register/options",
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response, next: NextFunction) => {
      try {
        const db = getDatabase();
        const user = req.currentUser!;
        const ctx = resolveWebAuthnContext(req);
        const challenge = generateChallengeSecret();

        const existingCreds = db
          .prepare(
            "SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = ? AND is_revoked = 0"
          )
          .all(user.id) as Array<{ credential_id: string; transports: string }>;

        const excludeCredentials = existingCreds.map((c) => {
          let transports: string[] = [];
          try {
            const parsed = JSON.parse(c.transports || "[]");
            if (Array.isArray(parsed)) transports = parsed.map(String);
          } catch {
            transports = [];
          }
          return { id: c.credential_id, transports };
        });

        const options = await createPasskeyRegistrationOptions({
          ctx,
          userId: user.id,
          username: user.username,
          userDisplayName: user.full_name || user.username,
          challenge,
          excludeCredentials,
        });

        const nowIso = utcNowIso();
        db.prepare(
          `INSERT INTO webauthn_challenges (
            id, user_id, challenge, flow_type, expected_origin, expected_rp_id, expires_at, created_at
          ) VALUES (?, ?, ?, 'registration', ?, ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          user.id,
          options.challenge,
          JSON.stringify(ctx.expectedOrigins),
          ctx.rpID,
          utcNowIso(5 * 60 * 1000),
          nowIso
        );

        const { ipAddress, userAgent } = getClientMeta(req);
        recordAuditLog(db, {
          userId: user.id,
          userRole: "Super Admin",
          action: "SUPER_ADMIN_PASSKEY_REG_INIT",
          moduleName: "auth",
          recordType: "webauthn_credential",
          recordId: user.id,
          description: `Super Admin '${user.username}' initiated passkey registration.`,
          ipAddress,
          userAgent,
          severity: "medium",
        });

        res.json({ options, rp_id: ctx.rpID });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/auth/webauthn/register/verify",
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response, next: NextFunction) => {
      try {
        const db = getDatabase();
        const user = req.currentUser!;
        const { ipAddress, userAgent } = getClientMeta(req);
        const body = (req.body || {}) as {
          credential?: unknown;
          device_name?: unknown;
        };

        if (!body.credential || typeof body.credential !== "object") {
          res.status(422).json({ detail: "Passkey registration payload is required." });
          return;
        }

        const clientChallenge = extractClientChallenge(body.credential);
        if (!clientChallenge) {
          res.status(400).json({ detail: "Invalid WebAuthn credential payload." });
          return;
        }

        const nowIso = utcNowIso();
        const challengeRow = db
          .prepare(
            `SELECT * FROM webauthn_challenges
             WHERE challenge = ? AND user_id = ? AND flow_type = 'registration'`
          )
          .get(clientChallenge, user.id) as
          | {
              id: string;
              challenge: string;
              expected_origin: string;
              expected_rp_id: string;
              expires_at: string;
              used_at: string | null;
            }
          | undefined;

        if (!challengeRow || challengeRow.used_at !== null || challengeRow.expires_at <= nowIso) {
          res.status(400).json({
            detail: "Passkey registration challenge is invalid or expired. Please try again.",
          });
          return;
        }

        let verification;
        try {
          verification = await verifyPasskeyRegistration({
            response: body.credential as Parameters<typeof verifyPasskeyRegistration>[0]["response"],
            expectedChallenge: challengeRow.challenge,
            expectedOrigin: parseStoredOrigins(challengeRow.expected_origin),
            expectedRPID: challengeRow.expected_rp_id,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Passkey attestation verification failed.";
          recordAuditLog(db, {
            userId: user.id,
            userRole: "Super Admin",
            action: "SUPER_ADMIN_PASSKEY_REG_FAILED",
            moduleName: "auth",
            recordType: "webauthn_credential",
            recordId: user.id,
            description: `Super Admin '${user.username}' passkey registration failed: ${msg}`,
            ipAddress,
            userAgent,
            severity: "high",
          });
          res.status(400).json({ detail: msg });
          return;
        }

        if (!verification.verified || !verification.registrationInfo) {
          res.status(400).json({ detail: "Passkey verification could not be completed." });
          return;
        }

        const { credential, aaguid, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
        const rawDeviceName = typeof body.device_name === "string" ? body.device_name.trim() : "";
        const devMeta = resolveDeviceMeta({
          deviceName: rawDeviceName || null,
          userAgent,
        });
        const deviceName = (rawDeviceName || devMeta.deviceName || "Trusted Passkey Device").slice(0, 120);
        const publicKeyB64Url = Buffer.from(credential.publicKey).toString("base64url");
        const transportsJson = JSON.stringify(credential.transports || []);
        const newRecordId = crypto.randomUUID();

        const existingCred = db
          .prepare("SELECT id FROM webauthn_credentials WHERE credential_id = ?")
          .get(credential.id);
        if (existingCred) {
          res.status(409).json({ detail: "This passkey authenticator is already registered." });
          return;
        }

        db.exec("BEGIN IMMEDIATE");
        try {
          const consumeResult = db
            .prepare("UPDATE webauthn_challenges SET used_at = ? WHERE id = ? AND used_at IS NULL")
            .run(nowIso, challengeRow.id);
          if ((consumeResult as { changes?: number }).changes !== 1) {
            db.exec("ROLLBACK");
            res.status(400).json({ detail: "Passkey registration challenge has already been used." });
            return;
          }

          db.prepare(
            `INSERT INTO webauthn_credentials (
              id, user_id, credential_id, public_key, counter, transports,
              device_name, aaguid, credential_device_type, backed_up, is_revoked, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
          ).run(
            newRecordId,
            user.id,
            credential.id,
            publicKeyB64Url,
            credential.counter || 0,
            transportsJson,
            deviceName,
            aaguid || null,
            credentialDeviceType || "singleDevice",
            credentialBackedUp ? 1 : 0,
            nowIso
          );

          recordAuditLog(db, {
            userId: user.id,
            userRole: "Super Admin",
            workstation: deviceName,
            action: "SUPER_ADMIN_PASSKEY_REGISTERED",
            moduleName: "auth",
            recordType: "webauthn_credential",
            recordId: newRecordId,
            description: `Super Admin '${user.username}' registered passkey '${deviceName}'.`,
            ipAddress,
            userAgent,
            severity: "high",
          });
          db.exec("COMMIT");
        } catch (err) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // ignore rollback error
          }
          throw err;
        }

        res.status(201).json({
          id: newRecordId,
          credential_id: credential.id,
          device_name: deviceName,
          credential_device_type: credentialDeviceType || "singleDevice",
          backed_up: Boolean(credentialBackedUp),
          transports: credential.transports || [],
          is_revoked: false,
          revoked_at: null,
          created_at: nowIso,
          last_used_at: null,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete("/auth/webauthn/credentials/:credentialRecordId", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = req.currentUser!;
    const { credentialRecordId } = req.params;
    const { ipAddress, userAgent } = getClientMeta(req);

    const existing = db
      .prepare("SELECT id, device_name, is_revoked FROM webauthn_credentials WHERE id = ? AND user_id = ?")
      .get(credentialRecordId, user.id) as
      | { id: string; device_name: string; is_revoked: number }
      | undefined;

    if (!existing) {
      res.status(404).json({ detail: "Registered passkey not found." });
      return;
    }

    const nowIso = utcNowIso();
    if (!existing.is_revoked) {
      db.prepare("UPDATE webauthn_credentials SET is_revoked = 1, revoked_at = ? WHERE id = ? AND user_id = ?").run(
        nowIso,
        credentialRecordId,
        user.id
      );

      recordAuditLog(db, {
        userId: user.id,
        userRole: "Super Admin",
        workstation: existing.device_name,
        action: "SUPER_ADMIN_PASSKEY_REVOKED",
        moduleName: "auth",
        recordType: "webauthn_credential",
        recordId: credentialRecordId,
        description: `Super Admin '${user.username}' revoked passkey '${existing.device_name}'.`,
        ipAddress,
        userAgent,
        severity: "high",
      });
    }

    res.json({
      id: credentialRecordId,
      message: "Passkey revoked successfully.",
    });
  });

  router.post("/auth/webauthn/login/options", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getDatabase();
      const body = (req.body || {}) as { username?: unknown };
      const normalizedUsername = normalizeUsername(body.username);
      if (!normalizedUsername || /\s/.test(normalizedUsername)) {
        res.status(422).json({ detail: "Enter your Super Admin username to sign in with a passkey." });
        return;
      }

      const { ipAddress, userAgent } = getClientMeta(req);
      const rateCfg = getRateLimitConfig();
      const rateKey = `passkey_opts:${ipAddress}:${normalizedUsername}`;
      const [allowed, retryAfter] = authRateLimiter.checkAndRecord(
        rateKey,
        rateCfg.maxAttempts,
        rateCfg.windowSeconds
      );
      if (!allowed) {
        res.setHeader("Retry-After", String(retryAfter));
        res.status(429).json({
          detail: `Too many passkey sign-in attempts. Try again in ${retryAfter} seconds.`,
        });
        return;
      }

      const user = loadUserByUsername(db, normalizedUsername);
      const nowIso = utcNowIso();
      if (user?.locked_until && user.locked_until > nowIso) {
        res.status(429).json({
          detail: "Too many failed login attempts. Account is temporarily locked.",
        });
        return;
      }

      if (!user || !user.is_active || !user.is_super_admin) {
        res.status(400).json({
          detail: "No active passkeys are available for this Super Admin account.",
        });
        return;
      }

      const activeCreds = db
        .prepare(
          "SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = ? AND is_revoked = 0"
        )
        .all(user.id) as Array<{ credential_id: string; transports: string }>;

      if (activeCreds.length === 0) {
        res.status(400).json({
          detail: "No active passkeys are registered for this Super Admin account. Sign in with password first to register one.",
        });
        return;
      }

      const allowCredentials = activeCreds.map((c) => {
        let transports: string[] = [];
        try {
          const parsed = JSON.parse(c.transports || "[]");
          if (Array.isArray(parsed)) transports = parsed.map(String);
        } catch {
          transports = [];
        }
        return { id: c.credential_id, transports };
      });

      const ctx = resolveWebAuthnContext(req);
      const challenge = generateChallengeSecret();
      const options = await createPasskeyAuthenticationOptions({
        ctx,
        challenge,
        allowCredentials,
      });

      db.prepare(
        `INSERT INTO webauthn_challenges (
          id, user_id, challenge, flow_type, expected_origin, expected_rp_id, expires_at, created_at
        ) VALUES (?, ?, ?, 'authentication', ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        user.id,
        options.challenge,
        JSON.stringify(ctx.expectedOrigins),
        ctx.rpID,
        utcNowIso(5 * 60 * 1000),
        nowIso
      );

      recordAuditLog(db, {
        userId: user.id,
        userRole: user.role_name,
        action: "SUPER_ADMIN_PASSKEY_CHALLENGE_ISSUED",
        moduleName: "auth",
        recordType: "user",
        recordId: user.id,
        description: `Issued WebAuthn authentication challenge for Super Admin '${user.username}'.`,
        ipAddress,
        userAgent,
        severity: "info",
      });

      res.json({ options, username: user.username });
    } catch (err) {
      next(err);
    }
  });

  router.post("/auth/webauthn/login/verify", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getDatabase();
      const body = (req.body || {}) as {
        username?: unknown;
        credential?: unknown;
        device_id?: string;
        device_name?: string;
        platform?: string;
      };
      const normalizedUsername = normalizeUsername(body.username);
      if (!normalizedUsername || !body.credential || typeof body.credential !== "object") {
        res.status(422).json({ detail: "Username and passkey verification assertion are required." });
        return;
      }

      const { ipAddress, userAgent } = getClientMeta(req);
      const rateCfg = getRateLimitConfig();
      const verifyRateKey = `passkey_verify:${ipAddress}:${normalizedUsername}`;
      const [allowed, retryAfter] = authRateLimiter.checkAndRecord(
        verifyRateKey,
        rateCfg.maxAttempts,
        rateCfg.windowSeconds
      );
      if (!allowed) {
        res.setHeader("Retry-After", String(retryAfter));
        res.status(429).json({
          detail: `Too many passkey verification attempts. Try again in ${retryAfter} seconds.`,
        });
        return;
      }

      const user = loadUserByUsername(db, normalizedUsername);
      const nowIso = utcNowIso();
      if (user?.locked_until && user.locked_until > nowIso) {
        res.status(429).json({
          detail: "Too many failed login attempts. Account is temporarily locked.",
        });
        return;
      }

      if (!user || !user.is_active || !user.is_super_admin) {
        res.status(401).json({ detail: "Passkey authentication failed." });
        return;
      }

      const clientChallenge = extractClientChallenge(body.credential);
      const credentialId =
        typeof (body.credential as { id?: unknown }).id === "string"
          ? String((body.credential as { id: string }).id)
          : "";
      if (!clientChallenge || !credentialId) {
        res.status(400).json({ detail: "Invalid WebAuthn assertion payload." });
        return;
      }

      const challengeRow = db
        .prepare(
          `SELECT * FROM webauthn_challenges
           WHERE challenge = ? AND user_id = ? AND flow_type = 'authentication'`
        )
        .get(clientChallenge, user.id) as
        | {
            id: string;
            challenge: string;
            expected_origin: string;
            expected_rp_id: string;
            expires_at: string;
            used_at: string | null;
          }
        | undefined;

      if (!challengeRow || challengeRow.used_at !== null || challengeRow.expires_at <= nowIso) {
        res.status(401).json({
          detail: "Passkey authentication session is invalid or expired. Please try again.",
        });
        return;
      }

      const storedCred = db
        .prepare("SELECT * FROM webauthn_credentials WHERE credential_id = ? AND user_id = ?")
        .get(credentialId, user.id) as
        | {
            id: string;
            credential_id: string;
            public_key: string;
            counter: number;
            transports: string;
            device_name: string;
            is_revoked: number;
          }
        | undefined;

      if (!storedCred) {
        recordAuditLog(db, {
          userId: user.id,
          userRole: user.role_name,
          action: "SUPER_ADMIN_PASSKEY_LOGIN_FAILED",
          moduleName: "auth",
          recordType: "webauthn_credential",
          recordId: user.id,
          description: `Unknown passkey credential presented for Super Admin '${user.username}'.`,
          ipAddress,
          userAgent,
          severity: "high",
        });
        res.status(401).json({ detail: "Unrecognized passkey for this Super Admin account." });
        return;
      }

      if (storedCred.is_revoked === 1) {
        recordAuditLog(db, {
          userId: user.id,
          userRole: user.role_name,
          action: "SUPER_ADMIN_PASSKEY_LOGIN_REJECTED_REVOKED",
          moduleName: "auth",
          recordType: "webauthn_credential",
          recordId: storedCred.id,
          description: `Blocked passkey login attempt using revoked passkey '${storedCred.device_name}' for '${user.username}'.`,
          ipAddress,
          userAgent,
          severity: "critical",
        });
        res.status(401).json({
          detail: "This passkey has been revoked. Please sign in with your password or another active passkey.",
        });
        return;
      }

      let transports: string[] = [];
      try {
        const parsed = JSON.parse(storedCred.transports || "[]");
        if (Array.isArray(parsed)) transports = parsed.map(String);
      } catch {
        transports = [];
      }

      let verification;
      try {
        verification = await verifyPasskeyAuthentication({
          response: body.credential as Parameters<typeof verifyPasskeyAuthentication>[0]["response"],
          expectedChallenge: challengeRow.challenge,
          expectedOrigin: parseStoredOrigins(challengeRow.expected_origin),
          expectedRPID: challengeRow.expected_rp_id,
          credential: {
            id: storedCred.credential_id,
            publicKeyBase64Url: storedCred.public_key,
            counter: storedCred.counter,
            transports,
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Passkey signature verification failed.";
        recordAuditLog(db, {
          userId: user.id,
          userRole: user.role_name,
          action: "SUPER_ADMIN_PASSKEY_LOGIN_FAILED",
          moduleName: "auth",
          recordType: "webauthn_credential",
          recordId: storedCred.id,
          description: `Passkey login verification failed for '${user.username}': ${msg}`,
          ipAddress,
          userAgent,
          severity: "high",
        });
        res.status(401).json({ detail: msg });
        return;
      }

      if (!verification.verified || !verification.authenticationInfo.userVerified) {
        res.status(401).json({
          detail: "Passkey user verification could not be confirmed.",
        });
        return;
      }

      db.exec("BEGIN IMMEDIATE");
      try {
        const consumeResult = db
          .prepare("UPDATE webauthn_challenges SET used_at = ? WHERE id = ? AND used_at IS NULL")
          .run(nowIso, challengeRow.id);
        if ((consumeResult as { changes?: number }).changes !== 1) {
          db.exec("ROLLBACK");
          res.status(401).json({ detail: "Passkey authentication challenge has already been used." });
          return;
        }

        db.prepare(
          `UPDATE webauthn_credentials
           SET counter = ?, credential_device_type = ?, backed_up = ?, last_used_at = ?
           WHERE id = ?`
        ).run(
          verification.authenticationInfo.newCounter,
          verification.authenticationInfo.credentialDeviceType || "singleDevice",
          verification.authenticationInfo.credentialBackedUp ? 1 : 0,
          nowIso,
          storedCred.id
        );
        db.exec("COMMIT");
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw err;
      }

      authRateLimiter.reset(verifyRateKey);
      authRateLimiter.reset(`passkey_opts:${ipAddress}:${normalizedUsername}`);
      const devMeta = resolveDeviceMeta({
        deviceId: body.device_id,
        deviceName: body.device_name || storedCred.device_name,
        platform: body.platform,
        userAgent,
      });

      issueLoginSession(db, req, res, user, {
        deviceId: devMeta.deviceId,
        deviceName: devMeta.deviceName,
        platform: devMeta.platform,
        auditAction: "SUPER_ADMIN_PASSKEY_LOGIN",
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/auth/refresh", (req: Request, res: Response) => {
    let db: DatabaseSync;
    try {
      db = getDatabase();
    } catch {
      sendDbUnavailable(res);
      return;
    }

    const bodyToken =
      req.body && typeof (req.body as { refresh_token?: unknown }).refresh_token === "string"
        ? String((req.body as { refresh_token: string }).refresh_token).trim()
        : "";
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[REFRESH_COOKIE_NAME] || "";

    if (!bodyToken && cookieToken && !verifyCookieCsrf(req)) {
      res.status(403).json({
        detail: "Missing CSRF verification header for session refresh.",
      });
      return;
    }

    const rawToken = bodyToken || cookieToken;
    const unauthorizedAndClear = (detail: string) => {
      clearRefreshCookie(req, res);
      res.status(401).json({ detail });
    };

    if (!rawToken) {
      unauthorizedAndClear("Invalid or expired refresh token.");
      return;
    }

    let claims;
    try {
      claims = decodeToken(rawToken, "refresh");
    } catch {
      unauthorizedAndClear("Invalid or expired refresh token.");
      return;
    }

    const stored = db
      .prepare("SELECT * FROM refresh_tokens WHERE token_jti = ?")
      .get(claims.jti) as
      | {
          id: string;
          user_id: string;
          token_jti: string;
          token_family: string;
          token_hash: string;
          expires_at: string;
          revoked_at: string | null;
          device_id: string | null;
          device_name: string | null;
          platform: string | null;
          user_agent: string | null;
          created_at: string;
        }
      | undefined;

    if (!stored || stored.user_id !== claims.sub || stored.token_hash !== hashToken(rawToken)) {
      unauthorizedAndClear("Refresh token is unrecognized.");
      return;
    }

    const { ipAddress, userAgent } = getClientMeta(req);
    const nowIso = utcNowIso();

    if (stored.revoked_at !== null) {
      db.prepare(
        "UPDATE refresh_tokens SET revoked_at = ? WHERE token_family = ? AND revoked_at IS NULL"
      ).run(nowIso, stored.token_family);
      recordAuditLog(db, {
        userId: stored.user_id,
        action: "TOKEN_REUSE_DETECTED",
        moduleName: "auth",
        recordType: "refresh_token",
        recordId: stored.token_family,
        description: "Revoked refresh token reuse detected; invalidated token family.",
        ipAddress,
        userAgent,
        severity: "critical",
      });
      unauthorizedAndClear("Refresh token has been revoked.");
      return;
    }

    if (stored.expires_at <= nowIso) {
      unauthorizedAndClear("Refresh token has expired.");
      return;
    }

    const user = loadUserById(db, stored.user_id);
    if (!user || !user.is_active) {
      clearRefreshCookie(req, res);
      res.status(403).json({ detail: "User account is inactive or unavailable." });
      return;
    }

    const defaultRefreshDays = getRefreshExpireDays();

    const newRefresh = createRefreshToken({
      userId: user.id,
      tokenFamily: stored.token_family,
      expiresDays: defaultRefreshDays,
    });
    const newAccess = createAccessToken({
      userId: user.id,
      username: user.username,
      isSuperAdmin: Boolean(user.is_super_admin),
      roleName: user.role_name || null,
      sessionId: stored.token_family,
    });

    db.prepare(
      "UPDATE refresh_tokens SET revoked_at = ?, replaced_by_jti = ? WHERE id = ?"
    ).run(nowIso, newRefresh.jti, stored.id);

    const devMeta = resolveDeviceMeta({
      deviceId: stored.device_id,
      deviceName: stored.device_name,
      platform: stored.platform,
      userAgent: userAgent || stored.user_agent,
    });

    db.prepare(
      `INSERT INTO refresh_tokens (
        id, user_id, token_jti, token_family, token_hash, expires_at,
        device_id, device_name, platform, last_active_at, ip_address, user_agent, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      user.id,
      newRefresh.jti,
      newRefresh.family,
      hashToken(newRefresh.token),
      newRefresh.expiresAtIso,
      devMeta.deviceId,
      devMeta.deviceName,
      devMeta.platform,
      nowIso,
      ipAddress,
      userAgent,
      nowIso
    );

    setRefreshCookie(req, res, newRefresh.token, newRefresh.maxAgeSeconds);
    res.json({
      access_token: newAccess.token,
      refresh_token: newRefresh.token,
      token_type: "bearer",
      expires_in: getAccessExpireMinutes() * 60,
      user: buildAuthUserOut(db, user),
    });
  });

  router.post("/auth/logout", requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = req.currentUser!;
    const { ipAddress, userAgent } = getClientMeta(req);
    const nowIso = utcNowIso();

    const bodyObj = (req.body || {}) as { refresh_token?: unknown; all_devices?: unknown };
    const allDevices = Boolean(bodyObj.all_devices);
    const bodyToken =
      typeof bodyObj.refresh_token === "string" ? bodyObj.refresh_token.trim() : "";
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = bodyToken || cookies[REFRESH_COOKIE_NAME] || "";

    if (allDevices) {
      db.prepare(
        "UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL"
      ).run(nowIso, user.id);
    } else {
      let revokedSpecific = false;
      if (rawToken) {
        try {
          const claims = decodeToken(rawToken, "refresh");
          if (claims.family) {
            db.prepare(
              "UPDATE refresh_tokens SET revoked_at = ? WHERE token_family = ? AND user_id = ? AND revoked_at IS NULL"
            ).run(nowIso, claims.family, user.id);
          } else {
            db.prepare(
              "UPDATE refresh_tokens SET revoked_at = ? WHERE token_jti = ? AND user_id = ? AND revoked_at IS NULL"
            ).run(nowIso, claims.jti, user.id);
          }
          revokedSpecific = true;
        } catch {
          revokedSpecific = false;
        }
      }
      if (!revokedSpecific && req.sessionFamily) {
        db.prepare(
          "UPDATE refresh_tokens SET revoked_at = ? WHERE token_family = ? AND user_id = ? AND revoked_at IS NULL"
        ).run(nowIso, req.sessionFamily, user.id);
        revokedSpecific = true;
      }
      if (!revokedSpecific) {
        db.prepare(
          "UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL"
        ).run(nowIso, user.id);
      }
    }

    recordAuditLog(db, {
      userId: user.id,
      userRole: user.role_name,
      action: allDevices ? "LOGOUT_ALL_DEVICES" : "LOGOUT",
      moduleName: "auth",
      recordType: "user",
      recordId: user.id,
      description: allDevices
        ? `User '${user.username}' signed out of all devices.`
        : `User '${user.username}' signed out of current device session.`,
      ipAddress,
      userAgent,
      severity: "info",
    });

    clearRefreshCookie(req, res);
    res.json({
      message: allDevices ? "Signed out of all devices successfully." : "Signed out successfully.",
    });
  });

  router.get("/auth/me", requireAuth, (req: AuthedRequest, res: Response) => {
    res.json(buildAuthUserOut(getDatabase(), req.currentUser!));
  });

  const listUserSessions = (
    db: DatabaseSync,
    userId: string,
    currentFamily: string | null | undefined
  ) => {
    const nowIso = utcNowIso();
    const rows = db
      .prepare(
        `SELECT id, token_family, expires_at, revoked_at, device_id, device_name, platform,
                last_active_at, ip_address, user_agent, created_at
         FROM refresh_tokens
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 100`
      )
      .all(userId) as Array<{
      id: string;
      token_family: string;
      expires_at: string;
      revoked_at: string | null;
      device_id: string | null;
      device_name: string | null;
      platform: string | null;
      last_active_at: string | null;
      ip_address: string | null;
      user_agent: string | null;
      created_at: string;
    }>;

    const grouped = new Map<
      string,
      {
        latest: (typeof rows)[number];
        earliestCreatedAt: string;
        hasActive: boolean;
        activeRow: (typeof rows)[number] | null;
      }
    >();

    for (const row of rows) {
      const fam = row.token_family;
      const isActiveRow = row.revoked_at === null && row.expires_at > nowIso;
      const existing = grouped.get(fam);
      if (!existing) {
        grouped.set(fam, {
          latest: row,
          earliestCreatedAt: row.created_at,
          hasActive: isActiveRow,
          activeRow: isActiveRow ? row : null,
        });
      } else {
        if (row.created_at < existing.earliestCreatedAt) {
          existing.earliestCreatedAt = row.created_at;
        }
        if (isActiveRow) {
          existing.hasActive = true;
          existing.activeRow = row;
        }
      }
    }

    const sessions = Array.from(grouped.entries()).map(([fam, entry]) => {
      const ref = entry.activeRow || entry.latest;
      const status = entry.hasActive ? "active" : ref.revoked_at !== null ? "revoked" : "expired";
      const devMeta = resolveDeviceMeta({
        deviceId: ref.device_id,
        deviceName: ref.device_name,
        platform: ref.platform,
        userAgent: ref.user_agent,
      });
      return {
        session_id: fam,
        device_id: devMeta.deviceId,
        device_name: devMeta.deviceName,
        platform: devMeta.platform,
        ip_address: ref.ip_address,
        user_agent: ref.user_agent,
        created_at: entry.earliestCreatedAt,
        last_active_at: ref.last_active_at || ref.created_at,
        expires_at: ref.expires_at,
        revoked_at: entry.hasActive ? null : ref.revoked_at,
        status,
        is_current: Boolean(currentFamily && fam === currentFamily),
      };
    });

    sessions.sort((a, b) => {
      if ((a.status === "active") !== (b.status === "active")) {
        return a.status === "active" ? -1 : 1;
      }
      return b.last_active_at.localeCompare(a.last_active_at);
    });
    return sessions.slice(0, 25);
  };

  router.get("/auth/sessions", requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(listUserSessions(db, req.currentUser!.id, req.sessionFamily));
  });

  router.delete("/auth/sessions/:sessionId", requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = req.currentUser!;
    const { sessionId } = req.params;
    const { ipAddress, userAgent } = getClientMeta(req);

    const exists = db
      .prepare("SELECT id FROM refresh_tokens WHERE token_family = ? AND user_id = ? LIMIT 1")
      .get(sessionId, user.id);
    if (!exists) {
      res.status(404).json({ detail: "Session not found." });
      return;
    }

    const nowIso = utcNowIso();
    db.prepare(
      "UPDATE refresh_tokens SET revoked_at = ? WHERE token_family = ? AND user_id = ? AND revoked_at IS NULL"
    ).run(nowIso, sessionId, user.id);

    const isCurrent = Boolean(req.sessionFamily && req.sessionFamily === sessionId);
    recordAuditLog(db, {
      userId: user.id,
      userRole: user.role_name,
      action: "SESSION_REVOKED",
      moduleName: "auth",
      recordType: "refresh_token",
      recordId: sessionId,
      description: `User '${user.username}' revoked device session ${sessionId}.`,
      ipAddress,
      userAgent,
      severity: "medium",
    });
    if (isCurrent) {
      clearRefreshCookie(req, res);
    }
    res.json({
      message: "Device session revoked.",
      revoked_session_id: sessionId,
      is_current: isCurrent,
    });
  });

  router.post("/auth/sessions/revoke-others", requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = req.currentUser!;
    const { ipAddress, userAgent } = getClientMeta(req);
    const nowIso = utcNowIso();

    const result = req.sessionFamily
      ? db
          .prepare(
            "UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND token_family != ? AND revoked_at IS NULL"
          )
          .run(nowIso, user.id, req.sessionFamily)
      : db
          .prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
          .run(nowIso, user.id);

    const revokedCount = Number((result as { changes?: number }).changes || 0);
    recordAuditLog(db, {
      userId: user.id,
      userRole: user.role_name,
      action: "OTHER_SESSIONS_REVOKED",
      moduleName: "auth",
      recordType: "user",
      recordId: user.id,
      description: `User '${user.username}' revoked ${revokedCount} other device session(s).`,
      ipAddress,
      userAgent,
      severity: "high",
    });
    res.json({
      message: "All other device sessions have been logged out.",
      revoked_count: revokedCount,
    });
  });

  router.post("/auth/change-password", requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = req.currentUser!;
    const { ipAddress, userAgent } = getClientMeta(req);
    const body = (req.body || {}) as {
      current_password?: string;
      new_password?: string;
      confirm_password?: string;
    };

    const currentPassword = String(body.current_password || "");
    const newPassword = String(body.new_password || "");
    const confirmPassword = body.confirm_password;

    if (confirmPassword !== undefined && newPassword !== confirmPassword) {
      res.status(400).json({ detail: "New password and confirmation password do not match." });
      return;
    }
    if (!verifyPassword(currentPassword, user.password_hash)) {
      res.status(400).json({ detail: "Current password is incorrect." });
      return;
    }
    if (currentPassword === newPassword) {
      res.status(400).json({ detail: "New password must differ from the current password." });
      return;
    }

    const strengthError = validateStrictLowercasePassword(newPassword);
    if (strengthError) {
      res.status(422).json({ detail: strengthError });
      return;
    }

    const nowIso = utcNowIso();
    db.prepare(
      "UPDATE users SET password_hash = ?, must_change_password = 0, last_password_change_at = ?, updated_at = ? WHERE id = ?"
    ).run(hashPassword(newPassword), nowIso, nowIso, user.id);
    db.prepare(
      "UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL"
    ).run(nowIso, user.id);

    recordAuditLog(db, {
      userId: user.id,
      userRole: user.role_name,
      action: "PASSWORD_CHANGED",
      moduleName: "auth",
      recordType: "user",
      recordId: user.id,
      description: `User '${user.username}' changed password and revoked active sessions.`,
      ipAddress,
      userAgent,
      severity: "high",
    });

    clearRefreshCookie(req, res);
    res.json({ message: "Password updated successfully. Please sign in again." });
  });

  router.post("/auth/super-admin/change-password", requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = req.currentUser!;
    if (!user.is_super_admin) {
      res.status(403).json({ detail: "Super Admin privileges are required for this operation." });
      return;
    }
    const { ipAddress, userAgent } = getClientMeta(req);
    const body = (req.body || {}) as {
      current_password?: string;
      new_password?: string;
      confirm_password?: string;
    };

    const currentPassword = String(body.current_password || "");
    const newPassword = String(body.new_password || "");
    const confirmPassword = String(body.confirm_password || "");

    if (!verifyPassword(currentPassword, user.password_hash)) {
      res.status(400).json({ detail: "Current password is incorrect." });
      return;
    }
    if (newPassword !== confirmPassword) {
      res.status(400).json({ detail: "New password and confirmation password do not match." });
      return;
    }
    if (currentPassword === newPassword) {
      res.status(400).json({ detail: "New password must differ from the current password." });
      return;
    }
    const pinError = validateSuperAdminPin(newPassword);
    if (pinError) {
      res.status(422).json({ detail: pinError });
      return;
    }

    const nowIso = utcNowIso();
    db.prepare(
      "UPDATE users SET password_hash = ?, must_change_password = 0, last_password_change_at = ?, updated_at = ? WHERE id = ?"
    ).run(hashPassword(newPassword), nowIso, nowIso, user.id);
    db.prepare(
      "UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL"
    ).run(nowIso, user.id);

    recordAuditLog(db, {
      userId: user.id,
      userRole: "Super Admin",
      action: "SUPER_ADMIN_PASSWORD_CHANGED",
      moduleName: "auth",
      recordType: "user",
      recordId: user.id,
      description: `Super Admin '${user.username}' updated security password and revoked existing sessions.`,
      ipAddress,
      userAgent,
      severity: "high",
    });

    clearRefreshCookie(req, res);
    res.json({
      message: "Super Admin password updated successfully. All prior sessions have been revoked.",
    });
  });

  router.get("/auth/super-admin/overview", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const nowIso = utcNowIso();
    const totalUsers = (db.prepare("SELECT COUNT(*) as c FROM users").get() as { c: number }).c || 0;
    const lockedUsers =
      (
        db
          .prepare("SELECT COUNT(*) as c FROM users WHERE locked_until IS NOT NULL AND locked_until > ?")
          .get(nowIso) as { c: number }
      ).c || 0;
    const openAlerts =
      (
        db
          .prepare("SELECT COUNT(*) as c FROM financial_alerts WHERE status IN ('open', 'under_review', 'escalated')")
          .get() as { c: number }
      ).c || 0;
    const failedSms =
      (db.prepare("SELECT COUNT(*) as c FROM sms_outbox WHERE status = 'FAILED'").get() as { c: number }).c || 0;
    const highAudits =
      (
        db
          .prepare("SELECT COUNT(*) as c FROM audit_logs WHERE severity IN ('high', 'critical')")
          .get() as { c: number }
      ).c || 0;

    res.json({
      super_admin_username: req.currentUser!.username,
      total_users: totalUsers,
      locked_users: lockedUsers,
      open_security_alerts: openAlerts,
      failed_sms_count: failedSms,
      high_severity_audit_events: highAudits,
    });
  });

  router.get("/auth/super-admin/security-overview", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = req.currentUser!;
    const lockCfg = getAccountLockoutConfig();

    const mfaRow = db
      .prepare(
        "SELECT mfa_enabled, backup_codes_hashes, enrolled_at, last_verified_at FROM user_mfa_settings WHERE user_id = ?"
      )
      .get(user.id) as
      | {
          mfa_enabled: number;
          backup_codes_hashes: string;
          enrolled_at: string | null;
          last_verified_at: string | null;
        }
      | undefined;
    let backupRemaining = 0;
    if (mfaRow?.backup_codes_hashes) {
      try {
        backupRemaining = (JSON.parse(mfaRow.backup_codes_hashes) as string[]).length;
      } catch {
        backupRemaining = 0;
      }
    }

    const sessions = listUserSessions(db, user.id, req.sessionFamily);

    const recentSuccessfulLogins = db
      .prepare(
        `SELECT id, action, description, workstation, ip_address, user_agent, severity, created_at
         FROM audit_logs
         WHERE user_id = ? AND action IN ('LOGIN_SUCCESS', 'SUPER_ADMIN_MFA_VERIFIED', 'SUPER_ADMIN_MFA_BACKUP_USED')
         ORDER BY created_at DESC LIMIT 15`
      )
      .all(user.id);

    const recentFailedLogins = db
      .prepare(
        `SELECT id, action, description, workstation, ip_address, user_agent, severity, created_at
         FROM audit_logs
         WHERE action IN ('LOGIN_FAILED', 'LOGIN_BLOCKED_LOCKED', 'ACCOUNT_LOCKED', 'SUPER_ADMIN_MFA_FAILED', 'SUPER_ADMIN_PORTAL_ACCESS_DENIED')
         ORDER BY created_at DESC LIMIT 15`
      )
      .all();

    const passwordChangeHistory = db
      .prepare(
        `SELECT id, action, description, workstation, ip_address, user_agent, severity, created_at
         FROM audit_logs
         WHERE user_id = ? AND action IN ('SUPER_ADMIN_PASSWORD_CHANGED', 'PASSWORD_CHANGED', 'PASSWORD_RECOVERY_COMPLETED', 'CLI_SUPER_ADMIN_RECOVERED', 'SUPER_ADMIN_BOOTSTRAPPED')
         ORDER BY created_at DESC LIMIT 15`
      )
      .all(user.id);

    const securityAlerts = db
      .prepare(
        `SELECT id, action, description, workstation, ip_address, user_agent, severity, created_at
         FROM audit_logs
         WHERE severity IN ('high', 'critical')
         ORDER BY created_at DESC LIMIT 15`
      )
      .all();

    res.json({
      account: {
        id: user.id,
        full_name: user.full_name,
        username: user.username,
        role_name: user.role_name || "Super Admin",
        is_active: Boolean(user.is_active),
        is_initial_super_admin: Boolean(user.is_initial_super_admin),
        created_at: user.created_at,
        last_login_at: user.last_login_at,
        last_password_change_at: user.last_password_change_at,
      },
      mfa: {
        mfa_enabled: Boolean(mfaRow?.mfa_enabled === 1),
        enrolled_at: mfaRow?.enrolled_at || null,
        last_verified_at: mfaRow?.last_verified_at || null,
        backup_codes_remaining: backupRemaining,
      },
      password_policy: {
        rule_summary: "8–12 lowercase English letters only (a–z)",
        max_login_attempts: lockCfg.maxAttempts,
        lockout_minutes: lockCfg.lockoutMinutes,
      },
      auth_policy: AUTH_POLICY_FLAGS,
      active_sessions: sessions,
      recent_successful_logins: recentSuccessfulLogins,
      recent_failed_logins: recentFailedLogins,
      password_change_history: passwordChangeHistory,
      security_alerts: securityAlerts,
    });
  });

  router.post("/auth/super-admin/invitations", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { ipAddress, userAgent } = getClientMeta(req);
    const body = (req.body || {}) as {
      intended_username?: string;
      intended_full_name?: string;
      note?: string;
      expires_in_hours?: number;
    };
    const hours = Math.min(168, Math.max(1, Number(body.expires_in_hours || 24)));
    const rawCode = `SELAM-SA-${crypto.randomBytes(9).toString("base64url")}`;
    const nowIso = utcNowIso();
    const expiresAt = utcNowIso(hours * 3600 * 1000);
    const id = crypto.randomUUID();
    const intendedUsername = body.intended_username?.trim().toLowerCase() || null;
    const intendedFullName = body.intended_full_name?.trim() || null;
    const note = body.note?.trim() || null;

    db.prepare(
      `INSERT INTO super_admin_invitations (
        id, token_hash, intended_username, intended_full_name, note, expires_at, is_revoked, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(id, hashToken(rawCode), intendedUsername, intendedFullName, note, expiresAt, req.currentUser!.id, nowIso);

    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: "Super Admin",
      action: "SUPER_ADMIN_INVITATION_CREATED",
      moduleName: "auth",
      recordType: "super_admin_invitation",
      recordId: id,
      description: `Super Admin '${req.currentUser!.username}' created single-use Super Admin invitation.`,
      ipAddress,
      userAgent,
      severity: "high",
    });

    res.status(201).json({
      id,
      intended_username: intendedUsername,
      intended_full_name: intendedFullName,
      note,
      expires_at: expiresAt,
      used_at: null,
      is_revoked: false,
      created_at: nowIso,
      invitation_code: rawCode,
    });
  });

  router.get("/auth/super-admin/invitations", requireSuperAdmin, (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare("SELECT * FROM super_admin_invitations ORDER BY created_at DESC")
      .all() as Array<{
      id: string;
      intended_username: string | null;
      intended_full_name: string | null;
      note: string | null;
      expires_at: string;
      used_at: string | null;
      is_revoked: number;
      created_at: string;
    }>;
    res.json(
      rows.map((r) => ({
        id: r.id,
        intended_username: r.intended_username,
        intended_full_name: r.intended_full_name,
        note: r.note,
        expires_at: r.expires_at,
        used_at: r.used_at,
        is_revoked: Boolean(r.is_revoked),
        created_at: r.created_at,
        invitation_code: null,
      }))
    );
  });

  router.post("/auth/super-admin/register", (req: Request, res: Response) => {
    const db = getDatabase();
    const { ipAddress, userAgent } = getClientMeta(req);
    const nowIso = utcNowIso();
    const body = (req.body || {}) as {
      full_name?: string;
      username?: string;
      temporary_password?: string;
      confirm_temporary_password?: string;
      invitation_code?: string;
    };

    const tempPw = String(body.temporary_password || "");
    const confirmPw = String(body.confirm_temporary_password || "");
    if (tempPw !== confirmPw) {
      res.status(400).json({ detail: "Temporary password and confirmation do not match." });
      return;
    }
    const pwErr = validateSuperAdminInitialPassword(tempPw);
    if (pwErr) {
      res.status(422).json({ detail: pwErr });
      return;
    }

    const inv = db
      .prepare("SELECT * FROM super_admin_invitations WHERE token_hash = ?")
      .get(hashToken(String(body.invitation_code || "").trim())) as
      | {
          id: string;
          intended_username: string | null;
          expires_at: string;
          used_at: string | null;
          is_revoked: number;
          created_by: string | null;
        }
      | undefined;

    if (!inv || inv.is_revoked) {
      recordAuditLog(db, {
        userId: null,
        action: "SUPER_ADMIN_INVITE_REJECTED",
        moduleName: "auth",
        recordType: "super_admin_invitation",
        description: "Rejected Super Admin registration with invalid or revoked invitation code.",
        ipAddress,
        userAgent,
        severity: "high",
      });
      res.status(403).json({ detail: "Invalid or unauthorized invitation code." });
      return;
    }
    if (inv.used_at) {
      res.status(403).json({ detail: "Invitation code has already been used." });
      return;
    }
    if (inv.expires_at <= nowIso) {
      res.status(403).json({ detail: "Invitation code has expired." });
      return;
    }

    const normalizedUsername = String(body.username || "").trim().toLowerCase();
    if (inv.intended_username && inv.intended_username !== normalizedUsername) {
      res.status(403).json({ detail: "Invitation code is restricted to a different authorized username." });
      return;
    }

    if (loadUserByUsername(db, normalizedUsername)) {
      res.status(409).json({ detail: `Username '${normalizedUsername}' is already taken.` });
      return;
    }

    const superRole = db
      .prepare("SELECT id FROM roles WHERE role_name = 'Super Admin'")
      .get() as { id: string } | undefined;
    if (!superRole) {
      res.status(500).json({ detail: "Super Admin system role is not initialized." });
      return;
    }

    const newUserId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO users (
        id, full_name, username, password_hash, role_id, is_active, is_super_admin,
        is_initial_super_admin, must_change_password, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 1, 1, 0, 1, ?, ?, ?)`
    ).run(
      newUserId,
      String(body.full_name || "").trim(),
      normalizedUsername,
      hashPassword(tempPw),
      superRole.id,
      inv.created_by,
      nowIso,
      nowIso
    );

    db.prepare(
      "UPDATE super_admin_invitations SET used_at = ?, used_by = ?, is_revoked = 1 WHERE id = ?"
    ).run(nowIso, newUserId, inv.id);

    recordAuditLog(db, {
      userId: newUserId,
      userRole: "Super Admin",
      action: "SUPER_ADMIN_INVITED_REGISTERED",
      moduleName: "auth",
      recordType: "user",
      recordId: newUserId,
      description: `Registered Super Admin '${normalizedUsername}' via authorized invitation.`,
      ipAddress,
      userAgent,
      severity: "high",
    });

    res.status(201).json(buildAuthUserOut(db, loadUserById(db, newUserId)!));
  });

  router.post("/auth/password-recovery/request", (req: Request, res: Response) => {
    let db: DatabaseSync;
    try {
      db = getDatabase();
    } catch {
      sendDbUnavailable(res);
      return;
    }

    const { ipAddress, userAgent } = getClientMeta(req);
    const rateCfg = getRateLimitConfig();
    const [allowed, retryAfter] = authRateLimiter.checkAndRecord(
      `rec_req:${ipAddress}`,
      rateCfg.maxAttempts,
      rateCfg.windowSeconds
    );
    if (!allowed) {
      recordAuditLog(db, {
        userId: null,
        action: "PASSWORD_RECOVERY_RATE_LIMITED",
        moduleName: "auth",
        recordType: "password_recovery",
        description: `Password recovery request rate-limited from ${ipAddress}.`,
        ipAddress,
        userAgent,
        severity: "high",
      });
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({
        detail: `Too many recovery attempts. Please try again in ${retryAfter} seconds.`,
      });
      return;
    }

    const body = (req.body || {}) as { username?: string; reason?: string };
    const normalizedUsername = normalizeUsername(body.username);
    if (!normalizedUsername) {
      res.status(422).json({ detail: "Username is required." });
      return;
    }

    const user = loadUserByUsername(db, normalizedUsername);
    const nowIso = utcNowIso();
    if (user && user.is_active) {
      const id = crypto.randomUUID();
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(
          `UPDATE password_recovery_tokens
           SET status = 'revoked', revoked_at = ?
           WHERE user_id = ? AND status IN ('pending', 'authorized') AND used_at IS NULL AND revoked_at IS NULL`
        ).run(nowIso, user.id);

        db.prepare(
          `INSERT INTO password_recovery_tokens (
            id, user_id, requested_by_username, reason, requested_ip, status, delivery_channel, failed_attempts, created_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', 'admin_authorization', 0, ?)`
        ).run(id, user.id, user.username, body.reason?.trim() || null, ipAddress, nowIso);

        recordAuditLog(db, {
          userId: user.id,
          userRole: user.role_name,
          action: "PASSWORD_RECOVERY_REQUESTED",
          moduleName: "auth",
          recordType: "password_recovery",
          recordId: id,
          description: `Password recovery request recorded for account '${user.username}'.`,
          ipAddress,
          userAgent,
          severity: "medium",
        });
        db.exec("COMMIT");
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    }

    const externalSmsGateway = db
      .prepare(
        "SELECT id FROM sms_gateway_configs WHERE is_active = 1 AND provider_name != 'local_outbox_simulator' LIMIT 1"
      )
      .get();
    const deliveryConfigured = Boolean(externalSmsGateway);

    res.json({
      message: deliveryConfigured
        ? "If the account exists and is eligible, recovery authorization has been submitted."
        : "If the account exists and is eligible, your recovery request has been logged. Automatic SMS/email delivery is not configured—ask an authorized Super Administrator (or run the server CLI 'issue-recovery-code' command) to obtain your one-time REC-... code.",
      delivery_configured: deliveryConfigured,
      delivery_method: deliveryConfigured ? "sms_or_admin" : "admin_or_cli",
      request_status: "pending_authorization",
    });
  });

  router.get("/auth/password-recovery/requests", requireSuperAdmin, (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT id, user_id, requested_by_username, status, delivery_channel, reason, requested_ip,
                failed_attempts, authorized_by, authorized_at, expires_at, used_at, revoked_at, created_at
         FROM password_recovery_tokens
         ORDER BY created_at DESC
         LIMIT 50`
      )
      .all();
    res.json(rows);
  });

  router.post("/auth/password-recovery/:requestId/authorize", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { ipAddress, userAgent } = getClientMeta(req);
    const rec = db
      .prepare("SELECT * FROM password_recovery_tokens WHERE id = ?")
      .get(req.params.requestId) as
      | { id: string; user_id: string; requested_by_username: string; status: string; used_at: string | null; revoked_at: string | null }
      | undefined;
    if (!rec) {
      res.status(404).json({ detail: "Recovery request not found." });
      return;
    }
    if (rec.status === "used" || rec.used_at) {
      res.status(400).json({ detail: "Recovery request already used." });
      return;
    }
    if (rec.status === "revoked" || rec.revoked_at) {
      res.status(400).json({ detail: "Recovery request has been revoked. Submit a new request." });
      return;
    }

    const targetUser = loadUserById(db, rec.user_id);
    if (!targetUser || !targetUser.is_active) {
      res.status(400).json({ detail: "Target user account is inactive or unavailable." });
      return;
    }

    const recCfg = getRecoveryConfig();
    const nowIso = utcNowIso();
    const expiresAt = utcNowIso(recCfg.expiryMinutes * 60 * 1000);
    const rawCode = generateRecoveryCode();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `UPDATE password_recovery_tokens
         SET status = 'revoked', revoked_at = ?
         WHERE user_id = ? AND id != ? AND status IN ('pending', 'authorized') AND used_at IS NULL AND revoked_at IS NULL`
      ).run(nowIso, rec.user_id, rec.id);

      db.prepare(
        `UPDATE password_recovery_tokens
         SET token_hash = ?, status = 'authorized', delivery_channel = 'admin_console',
             failed_attempts = 0, revoked_at = NULL, authorized_by = ?, authorized_at = ?, expires_at = ?
         WHERE id = ?`
      ).run(hashToken(rawCode), req.currentUser!.id, nowIso, expiresAt, rec.id);

      recordAuditLog(db, {
        userId: req.currentUser!.id,
        userRole: "Super Admin",
        action: "PASSWORD_RECOVERY_AUTHORIZED",
        moduleName: "auth",
        recordType: "password_recovery",
        recordId: rec.id,
        description: `Super Admin '${req.currentUser!.username}' authorized password recovery for '${rec.requested_by_username}'.`,
        ipAddress,
        userAgent,
        severity: "high",
      });
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    res.json({
      request_id: rec.id,
      username: rec.requested_by_username,
      recovery_code: rawCode,
      expires_at: expiresAt,
    });
  });

  router.post("/auth/password-recovery/confirm", (req: Request, res: Response) => {
    let db: DatabaseSync;
    try {
      db = getDatabase();
    } catch {
      sendDbUnavailable(res);
      return;
    }

    const { ipAddress, userAgent } = getClientMeta(req);
    const nowIso = utcNowIso();
    const body = (req.body || {}) as {
      username?: string;
      recovery_code?: string;
      new_password?: string;
      confirm_password?: string;
    };

    const normalizedUsername = normalizeUsername(body.username);
    const rawCode = String(body.recovery_code || "").trim();
    const newPw = String(body.new_password || "");
    const confirmPw = String(body.confirm_password || "");

    const rateCfg = getRateLimitConfig();
    const confirmRateKey = `rec_confirm:${ipAddress}:${normalizedUsername || "unknown"}`;
    const [allowed, retryAfter] = authRateLimiter.checkAndRecord(
      confirmRateKey,
      rateCfg.maxAttempts,
      rateCfg.windowSeconds
    );
    if (!allowed) {
      recordAuditLog(db, {
        userId: null,
        action: "PASSWORD_RECOVERY_RATE_LIMITED",
        moduleName: "auth",
        recordType: "password_recovery",
        recordId: normalizedUsername || null,
        description: `Password recovery confirmation rate-limited from ${ipAddress}.`,
        ipAddress,
        userAgent,
        severity: "high",
      });
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({
        detail: `Too many recovery attempts. Please try again in ${retryAfter} seconds.`,
      });
      return;
    }

    if (!normalizedUsername || !rawCode) {
      res.status(400).json({ detail: "Username and authorized recovery code are required." });
      return;
    }

    if (newPw !== confirmPw) {
      res.status(400).json({ detail: "New password and confirmation password do not match." });
      return;
    }

    const rec = db
      .prepare(
        "SELECT * FROM password_recovery_tokens WHERE token_hash = ? AND LOWER(requested_by_username) = LOWER(?)"
      )
      .get(hashToken(rawCode), normalizedUsername) as
      | {
          id: string;
          user_id: string;
          status: string;
          used_at: string | null;
          revoked_at: string | null;
          expires_at: string | null;
          failed_attempts: number;
        }
      | undefined;

    if (
      !rec ||
      rec.status !== "authorized" ||
      rec.used_at ||
      rec.revoked_at ||
      !rec.expires_at ||
      rec.expires_at <= nowIso
    ) {
      const recCfg = getRecoveryConfig();
      const openAuth = db
        .prepare(
          `SELECT id, user_id, failed_attempts FROM password_recovery_tokens
           WHERE LOWER(requested_by_username) = LOWER(?) AND status = 'authorized' AND used_at IS NULL AND revoked_at IS NULL
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(normalizedUsername) as { id: string; user_id: string; failed_attempts: number } | undefined;

      if (openAuth) {
        const nextAttempts = (openAuth.failed_attempts || 0) + 1;
        const shouldRevoke = nextAttempts >= recCfg.maxConfirmAttempts;
        db.prepare(
          `UPDATE password_recovery_tokens
           SET failed_attempts = ?, status = CASE WHEN ? THEN 'revoked' ELSE status END,
               revoked_at = CASE WHEN ? THEN ? ELSE revoked_at END
           WHERE id = ?`
        ).run(nextAttempts, shouldRevoke ? 1 : 0, shouldRevoke ? 1 : 0, nowIso, openAuth.id);

        if (shouldRevoke) {
          recordAuditLog(db, {
            userId: openAuth.user_id,
            action: "PASSWORD_RECOVERY_BRUTEFORCE_REVOKED",
            moduleName: "auth",
            recordType: "password_recovery",
            recordId: openAuth.id,
            description: `Revoked active recovery code for '${normalizedUsername}' after ${nextAttempts} failed verification attempts.`,
            ipAddress,
            userAgent,
            severity: "critical",
          });
        }
      }

      recordAuditLog(db, {
        userId: null,
        action: "PASSWORD_RECOVERY_FAILED",
        moduleName: "auth",
        recordType: "password_recovery",
        recordId: normalizedUsername,
        description: `Rejected password recovery attempt for '${normalizedUsername}' (invalid, unauthorized, revoked, or expired code).`,
        ipAddress,
        userAgent,
        severity: "medium",
      });
      res.status(400).json({ detail: "Invalid, unauthorized, or expired recovery code." });
      return;
    }

    const user = loadUserById(db, rec.user_id);
    if (!user || !user.is_active) {
      res.status(400).json({ detail: "Invalid recovery request." });
      return;
    }

    const pwErr = validateStrictLowercasePassword(newPw);
    if (pwErr) {
      res.status(422).json({ detail: pwErr });
      return;
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        "UPDATE users SET password_hash = ?, must_change_password = 0, last_password_change_at = ?, failed_login_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?"
      ).run(hashPassword(newPw), nowIso, nowIso, user.id);

      db.prepare("UPDATE password_recovery_tokens SET status = 'used', used_at = ? WHERE id = ?").run(
        nowIso,
        rec.id
      );

      db.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(
        nowIso,
        user.id
      );

      recordAuditLog(db, {
        userId: user.id,
        userRole: user.role_name,
        action: "PASSWORD_RECOVERY_COMPLETED",
        moduleName: "auth",
        recordType: "user",
        recordId: user.id,
        description: `Account '${user.username}' completed password recovery and revoked active sessions.`,
        ipAddress,
        userAgent,
        severity: "high",
      });
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    authRateLimiter.reset(confirmRateKey);
    authRateLimiter.reset(`${ipAddress}:${user.username}`);

    res.json({ message: "Password reset successfully. You may now sign in with your new password." });
  });

  // =========================================================================
  // USER MANAGEMENT (SUPER ADMIN ONLY)
  // =========================================================================
  router.get("/users", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { search, role_id, department_id, is_active } = req.query as Record<string, string | undefined>;
    const conditions: string[] = [];
    const args: Array<string | number> = [];

    if (role_id) {
      conditions.push("u.role_id = ?");
      args.push(role_id);
    }
    if (department_id) {
      conditions.push("u.department_id = ?");
      args.push(department_id);
    }
    if (is_active === "true" || is_active === "false") {
      conditions.push("u.is_active = ?");
      args.push(is_active === "true" ? 1 : 0);
    }
    if (search?.trim()) {
      const pat = `%${search.trim().toLowerCase()}%`;
      conditions.push(
        "(LOWER(u.full_name) LIKE ? OR LOWER(u.username) LIKE ? OR LOWER(COALESCE(u.position,'')) LIKE ? OR LOWER(COALESCE(u.phone_number,'')) LIKE ? OR LOWER(COALESCE(u.email,'')) LIKE ?)"
      );
      args.push(pat, pat, pat, pat, pat);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const users = db
      .prepare(
        `SELECT u.*, r.role_name, d.department_name, e.employee_code
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN employees e ON e.user_id = u.id
         ${whereClause}
         ORDER BY u.created_at DESC`
      )
      .all(...args) as unknown as Array<UserRow & { employee_code: string | null }>;

    res.json(users.map((u) => toUserOut(u, u.employee_code || null)));
  });

  router.post("/users", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { ipAddress, userAgent } = getClientMeta(req);
    const body = (req.body || {}) as {
      full_name?: string;
      username?: string;
      email?: string | null;
      phone_number?: string | null;
      department_id?: string | null;
      position?: string | null;
      employee_code?: string | null;
      password?: string;
      confirm_password?: string;
      role_id?: string;
      is_active?: boolean;
      must_change_password?: boolean;
    };

    if (body.confirm_password !== undefined && body.password !== body.confirm_password) {
      res.status(400).json({ detail: "Temporary password and confirmation password do not match." });
      return;
    }

    const password = String(body.password || "");
    const strengthErr = validatePasswordStrength(password);
    if (strengthErr) {
      res.status(400).json({ detail: strengthErr });
      return;
    }

    const normalizedUsername = String(body.username || "").trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,50}$/.test(normalizedUsername)) {
      res.status(422).json({ detail: "Invalid username format." });
      return;
    }

    const role = db
      .prepare("SELECT id, role_name FROM roles WHERE id = ?")
      .get(String(body.role_id || "")) as { id: string; role_name: string } | undefined;
    if (!role) {
      res.status(404).json({ detail: "Selected role not found." });
      return;
    }
    if (role.role_name === "Super Admin") {
      res.status(403).json({
        detail: "Use Super Admin invitations to create additional Super Admin accounts.",
      });
      return;
    }

    let dept: { id: string; department_name: string; is_active: number } | undefined;
    if (body.department_id) {
      dept = db
        .prepare("SELECT id, department_name, is_active FROM departments WHERE id = ?")
        .get(body.department_id) as { id: string; department_name: string; is_active: number } | undefined;
      if (!dept || !dept.is_active) {
        res.status(404).json({ detail: "Selected department not found or inactive." });
        return;
      }
    }

    if (loadUserByUsername(db, normalizedUsername)) {
      res.status(409).json({ detail: "Username already exists." });
      return;
    }

    const cleanEmail = body.email?.trim() || null;
    if (cleanEmail && db.prepare("SELECT id FROM users WHERE email = ?").get(cleanEmail)) {
      res.status(409).json({ detail: `Email '${cleanEmail}' is already registered.` });
      return;
    }

    const cleanEmpCode = body.employee_code?.trim().toUpperCase() || null;
    if (cleanEmpCode && db.prepare("SELECT id FROM employees WHERE employee_code = ?").get(cleanEmpCode)) {
      res.status(409).json({ detail: `Employee ID '${cleanEmpCode}' is already assigned.` });
      return;
    }

    const nowIso = utcNowIso();
    const userId = crypto.randomUUID();
    const isActive = body.is_active !== false ? 1 : 0;
    const mustChange = body.must_change_password !== false ? 1 : 0;
    const position = body.position?.trim() || role.role_name;

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO users (
          id, full_name, username, email, phone_number, department_id, position,
          password_hash, role_id, is_active, is_super_admin, is_initial_super_admin,
          must_change_password, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`
      ).run(
        userId,
        String(body.full_name || "").trim(),
        normalizedUsername,
        cleanEmail,
        body.phone_number?.trim() || null,
        dept ? dept.id : null,
        position,
        hashPassword(password),
        role.id,
        isActive,
        mustChange,
        req.currentUser!.id,
        nowIso,
        nowIso
      );

      let linkedCode: string | null = null;
      if (dept) {
        linkedCode = cleanEmpCode || nextEmployeeCode(db);
        const empId = crypto.randomUUID();
        db.prepare(
          `INSERT INTO employees (
            id, employee_code, user_id, full_name, phone_number, email, department_id,
            job_position, employment_type, date_of_employment, employment_status, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'full_time', ?, ?, ?, ?, ?)`
        ).run(
          empId,
          linkedCode,
          userId,
          String(body.full_name || "").trim(),
          body.phone_number?.trim() || "Not Provided",
          cleanEmail,
          dept.id,
          position,
          nowIso.slice(0, 10),
          isActive ? "Active" : "Inactive",
          req.currentUser!.id,
          nowIso,
          nowIso
        );
        db.prepare(
          `INSERT INTO employee_employment_history (
            id, employee_id, change_type, new_department, new_position, new_status, effective_date, notes, changed_by, created_at
          ) VALUES (?, ?, 'Hired', ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          empId,
          dept.department_name,
          position,
          isActive ? "Active" : "Inactive",
          nowIso.slice(0, 10),
          `Account '${normalizedUsername}' provisioned by Super Admin.`,
          req.currentUser!.id,
          nowIso
        );
      }

      recordAuditLog(db, {
        userId: req.currentUser!.id,
        userRole: "Super Admin",
        action: "USER_CREATED",
        moduleName: "users",
        recordType: "user",
        recordId: userId,
        description: `Super Admin '${req.currentUser!.username}' created account '${normalizedUsername}' (role='${role.role_name}').`,
        ipAddress,
        userAgent,
        severity: "medium",
      });
      db.exec("COMMIT");

      const created = loadUserById(db, userId)!;
      res.status(201).json(toUserOut(created, linkedCode));
    } catch {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      res.status(409).json({ detail: "Username already exists." });
    }
  });

  router.get("/users/:userId", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = loadUserById(db, req.params.userId);
    if (!user) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const emp = db.prepare("SELECT employee_code FROM employees WHERE user_id = ?").get(user.id) as
      | { employee_code: string }
      | undefined;
    res.json(toUserOut(user, emp?.employee_code || null));
  });

  router.put("/users/:userId", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { ipAddress, userAgent } = getClientMeta(req);
    const user = loadUserById(db, req.params.userId);
    if (!user) {
      res.status(404).json({ detail: "User not found." });
      return;
    }

    const body = (req.body || {}) as {
      full_name?: string;
      email?: string | null;
      phone_number?: string | null;
      department_id?: string | null;
      position?: string | null;
      must_change_password?: boolean;
      role_id?: string;
    };

    const fullName = body.full_name !== undefined ? String(body.full_name).trim() : user.full_name;
    let email = user.email;
    if ("email" in body) {
      email = body.email ? String(body.email).trim() : null;
      if (email) {
        const dup = db.prepare("SELECT id FROM users WHERE email = ? AND id != ?").get(email, user.id);
        if (dup) {
          res.status(409).json({ detail: "Email is already in use." });
          return;
        }
      }
    }

    const phone =
      "phone_number" in body ? (body.phone_number ? String(body.phone_number).trim() : null) : user.phone_number;
    let departmentId = user.department_id;
    if ("department_id" in body) {
      if (body.department_id) {
        const dept = db.prepare("SELECT id, is_active FROM departments WHERE id = ?").get(body.department_id) as
          | { id: string; is_active: number }
          | undefined;
        if (!dept || !dept.is_active) {
          res.status(404).json({ detail: "Selected department not found or inactive." });
          return;
        }
        departmentId = dept.id;
      } else {
        departmentId = null;
      }
    }

    const position =
      "position" in body ? (body.position ? String(body.position).trim() : null) : user.position;
    const mustChange =
      body.must_change_password !== undefined
        ? body.must_change_password
          ? 1
          : 0
        : user.must_change_password;

    let roleId = user.role_id;
    if (body.role_id && body.role_id !== user.role_id) {
      const role = db.prepare("SELECT id, role_name FROM roles WHERE id = ?").get(body.role_id) as
        | { id: string; role_name: string }
        | undefined;
      if (!role) {
        res.status(404).json({ detail: "Role not found." });
        return;
      }
      if (role.role_name === "Super Admin" && !user.is_super_admin) {
        res.status(403).json({
          detail: "Use Super Admin invitations to grant Super Admin privileges.",
        });
        return;
      }
      if (user.is_super_admin && role.role_name !== "Super Admin") {
        res.status(400).json({ detail: "Cannot downgrade a Super Admin's primary role." });
        return;
      }
      roleId = role.id;
    }

    const nowIso = utcNowIso();
    db.prepare(
      `UPDATE users
       SET full_name = ?, email = ?, phone_number = ?, department_id = ?, position = ?,
           must_change_password = ?, role_id = ?, updated_at = ?
       WHERE id = ?`
    ).run(fullName, email, phone, departmentId, position, mustChange, roleId, nowIso, user.id);

    db.prepare(
      `UPDATE employees
       SET full_name = ?, email = ?, phone_number = COALESCE(?, phone_number),
           department_id = COALESCE(?, department_id), job_position = COALESCE(?, job_position), updated_at = ?
       WHERE user_id = ?`
    ).run(fullName, email, phone, departmentId, position, nowIso, user.id);

    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: "Super Admin",
      action: "USER_UPDATED",
      moduleName: "users",
      recordType: "user",
      recordId: user.id,
      description: `Updated user '${user.username}'.`,
      ipAddress,
      userAgent,
    });

    const updated = loadUserById(db, user.id)!;
    const emp = db.prepare("SELECT employee_code FROM employees WHERE user_id = ?").get(user.id) as
      | { employee_code: string }
      | undefined;
    res.json(toUserOut(updated, emp?.employee_code || null));
  });

  router.patch("/users/:userId/status", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { ipAddress, userAgent } = getClientMeta(req);
    const user = loadUserById(db, req.params.userId);
    if (!user) {
      res.status(404).json({ detail: "User not found." });
      return;
    }

    const isActive = Boolean((req.body as { is_active?: boolean })?.is_active);
    if (user.id === req.currentUser!.id && !isActive) {
      res.status(400).json({
        detail: "You cannot deactivate your own currently signed-in account.",
      });
      return;
    }
    if (user.is_super_admin && !isActive) {
      const otherActive =
        (
          db
            .prepare("SELECT COUNT(*) as c FROM users WHERE is_super_admin = 1 AND is_active = 1 AND id != ?")
            .get(user.id) as { c: number }
        ).c || 0;
      if (otherActive === 0) {
        res.status(400).json({ detail: "Cannot deactivate the only active Super Admin account." });
        return;
      }
    }

    const nowIso = utcNowIso();
    db.prepare("UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?").run(
      isActive ? 1 : 0,
      nowIso,
      user.id
    );
    if (!isActive) {
      db.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(
        nowIso,
        user.id
      );
    }

    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: "Super Admin",
      action: isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED",
      moduleName: "users",
      recordType: "user",
      recordId: user.id,
      description: `${isActive ? "Activated" : "Deactivated"} user '${user.username}'.`,
      ipAddress,
      userAgent,
      severity: "medium",
    });

    const updated = loadUserById(db, user.id)!;
    const emp = db.prepare("SELECT employee_code FROM employees WHERE user_id = ?").get(user.id) as
      | { employee_code: string }
      | undefined;
    res.json(toUserOut(updated, emp?.employee_code || null));
  });

  router.post("/users/:userId/reset-password", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { ipAddress, userAgent } = getClientMeta(req);
    const user = loadUserById(db, req.params.userId);
    if (!user) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const body = (req.body || {}) as {
      temporary_password?: string;
      confirm_temporary_password?: string;
      revoke_sessions?: boolean;
    };
    if (body.temporary_password !== body.confirm_temporary_password) {
      res.status(400).json({ detail: "Temporary password and confirmation password do not match." });
      return;
    }
    const tempPw = String(body.temporary_password || "");
    const strengthErr = validatePasswordStrength(tempPw);
    if (strengthErr) {
      res.status(400).json({ detail: strengthErr });
      return;
    }

    const nowIso = utcNowIso();
    db.prepare(
      "UPDATE users SET password_hash = ?, must_change_password = 1, failed_login_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?"
    ).run(hashPassword(tempPw), nowIso, user.id);

    if (body.revoke_sessions !== false) {
      db.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(
        nowIso,
        user.id
      );
    }

    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: "Super Admin",
      action: "USER_PASSWORD_RESET",
      moduleName: "users",
      recordType: "user",
      recordId: user.id,
      description: `Super Admin '${req.currentUser!.username}' issued a temporary password reset for '${user.username}'.`,
      ipAddress,
      userAgent,
      severity: "high",
    });

    const updated = loadUserById(db, user.id)!;
    const emp = db.prepare("SELECT employee_code FROM employees WHERE user_id = ?").get(user.id) as
      | { employee_code: string }
      | undefined;
    res.json(toUserOut(updated, emp?.employee_code || null));
  });

  router.get("/users/:userId/history", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const user = loadUserById(db, req.params.userId);
    if (!user) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const rows = db
      .prepare(
        `SELECT a.*, u.username, u.full_name as user_full_name
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
         WHERE a.record_id = ? OR a.user_id = ?
         ORDER BY a.created_at DESC LIMIT 40`
      )
      .all(user.id, user.id);
    res.json(rows);
  });

  // =========================================================================
  // ROLES & PERMISSIONS
  // =========================================================================
  function buildRoleOut(db: DatabaseSync, role: { id: string; role_name: string; description: string | null; is_system_role: number; created_at: string; updated_at: string }) {
    const perms = db
      .prepare(
        `SELECT p.id, p.permission_name, p.description, p.module_name, p.created_at
         FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role_id = ?
         ORDER BY p.module_name ASC, p.permission_name ASC`
      )
      .all(role.id);
    return {
      id: role.id,
      role_name: role.role_name,
      description: role.description,
      is_system_role: Boolean(role.is_system_role),
      permissions: perms,
      created_at: role.created_at,
      updated_at: role.updated_at,
    };
  }

  router.get("/roles", requirePermissions("roles.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const roles = db
      .prepare("SELECT * FROM roles ORDER BY is_system_role DESC, role_name ASC")
      .all() as Array<{ id: string; role_name: string; description: string | null; is_system_role: number; created_at: string; updated_at: string }>;
    res.json(roles.map((r) => buildRoleOut(db, r)));
  });

  router.post("/roles", requirePermissions("roles.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { ipAddress, userAgent } = getClientMeta(req);
    const body = (req.body || {}) as { role_name?: string; description?: string | null };
    const name = String(body.role_name || "").trim();
    if (!name) {
      res.status(422).json({ detail: "Role name is required." });
      return;
    }
    if (db.prepare("SELECT id FROM roles WHERE role_name = ?").get(name)) {
      res.status(409).json({ detail: `Role '${name}' already exists.` });
      return;
    }
    const id = crypto.randomUUID();
    const nowIso = utcNowIso();
    db.prepare(
      "INSERT INTO roles (id, role_name, description, is_system_role, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)"
    ).run(id, name, body.description?.trim() || null, nowIso, nowIso);

    recordAuditLog(db, {
      userId: req.currentUser!.id,
      action: "ROLE_CREATED",
      moduleName: "roles",
      recordType: "role",
      recordId: id,
      description: `Created custom role '${name}'.`,
      ipAddress,
      userAgent,
    });
    const created = db.prepare("SELECT * FROM roles WHERE id = ?").get(id) as any;
    res.status(201).json(buildRoleOut(db, created));
  });

  router.get("/permissions", requirePermissions("roles.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare("SELECT * FROM permissions ORDER BY module_name ASC, permission_name ASC")
        .all()
    );
  });

  router.put("/roles/:roleId/permissions", requirePermissions("roles.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { ipAddress, userAgent } = getClientMeta(req);
    const role = db.prepare("SELECT * FROM roles WHERE id = ?").get(req.params.roleId) as any;
    if (!role) {
      res.status(404).json({ detail: "Role not found." });
      return;
    }
    if (role.role_name === "Super Admin") {
      res.status(400).json({ detail: "Super Admin governance permissions cannot be restricted." });
      return;
    }
    const permissionIds = Array.from(
      new Set(((req.body as { permission_ids?: string[] })?.permission_ids || []).map(String))
    );
    const foundPerms: Array<{ id: string; permission_name: string }> = [];
    for (const pid of permissionIds) {
      const p = db.prepare("SELECT id, permission_name FROM permissions WHERE id = ?").get(pid) as
        | { id: string; permission_name: string }
        | undefined;
      if (!p) {
        res.status(400).json({ detail: "One or more permission IDs are invalid." });
        return;
      }
      foundPerms.push(p);
    }

    if (
      role.role_name !== "General Manager" &&
      foundPerms.some((p) => PAYROLL_PERMISSIONS.has(p.permission_name))
    ) {
      res.status(403).json({
        detail: "Confidential payroll permissions can only belong to the General Manager role.",
      });
      return;
    }

    db.prepare("DELETE FROM role_permissions WHERE role_id = ?").run(role.id);
    const ins = db.prepare("INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)");
    for (const p of foundPerms) {
      ins.run(role.id, p.id);
    }
    recordAuditLog(db, {
      userId: req.currentUser!.id,
      action: "ROLE_PERMISSIONS_UPDATED",
      moduleName: "roles",
      recordType: "role",
      recordId: role.id,
      description: `Updated permissions for role '${role.role_name}'.`,
      ipAddress,
      userAgent,
    });
    res.json(buildRoleOut(db, role));
  });

  // =========================================================================
  // DEPARTMENTS & EMPLOYEES
  // =========================================================================
  router.get("/departments", requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const includeInactive = req.query.include_inactive === "true";
    const rows = db
      .prepare(
        includeInactive
          ? "SELECT * FROM departments ORDER BY department_name ASC"
          : "SELECT * FROM departments WHERE is_active = 1 ORDER BY department_name ASC"
      )
      .all() as Array<Record<string, unknown>>;
    res.json(rows.map((d) => ({ ...d, is_active: Boolean(d.is_active) })));
  });

  router.post("/departments", requirePermissions("departments.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const body = (req.body || {}) as {
      department_name?: string;
      department_name_am?: string | null;
      description?: string | null;
    };
    const name = String(body.department_name || "").trim();
    if (!name) {
      res.status(422).json({ detail: "Department name is required." });
      return;
    }
    if (db.prepare("SELECT id FROM departments WHERE LOWER(department_name) = LOWER(?)").get(name)) {
      res.status(409).json({ detail: "Department already exists." });
      return;
    }
    const id = crypto.randomUUID();
    const code = nextDepartmentCode(db);
    const nowIso = utcNowIso();
    db.prepare(
      "INSERT INTO departments (id, department_code, department_name, department_name_am, description, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)"
    ).run(id, code, name, body.department_name_am?.trim() || null, body.description?.trim() || null, nowIso, nowIso);
    const row = db.prepare("SELECT * FROM departments WHERE id = ?").get(id) as Record<string, unknown>;
    res.status(201).json({ ...row, is_active: Boolean(row.is_active) });
  });

  router.patch("/departments/:id/status", requirePermissions("departments.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const isActive = Boolean((req.body as { is_active?: boolean })?.is_active);
    db.prepare("UPDATE departments SET is_active = ?, updated_at = ? WHERE id = ?").run(
      isActive ? 1 : 0,
      utcNowIso(),
      req.params.id
    );
    const row = db.prepare("SELECT * FROM departments WHERE id = ?").get(req.params.id) as Record<string, unknown> | undefined;
    if (!row) {
      res.status(404).json({ detail: "Department not found." });
      return;
    }
    res.json({ ...row, is_active: Boolean(row.is_active) });
  });

  // Employee & Workforce endpoints are mounted via mountWorkforceModule below.

  // =========================================================================
  // ORGANIZATION & LICENSING
  // =========================================================================
  router.get("/organization/public-info", (_req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const profile = db.prepare("SELECT * FROM organization_profile LIMIT 1").get() as any;
      const cfg = db.prepare("SELECT * FROM license_configurations LIMIT 1").get() as any;
      const commitment = loadFooterCommitment(db);
      res.json({
        app_name: process.env.APP_NAME || "SELAM CAFETERIA MANAGEMENT SYSTEM",
        app_version: "3.1.0",
        organization_name: profile?.organization_name || null,
        cafeteria_name: profile?.cafeteria_name || null,
        hospital_name: profile?.hospital_name || null,
        logo_url: profile?.logo_url || null,
        licensed_organization_name: resolveLicensedName(cfg, profile),
        license_status: cfg?.license_status || null,
        commitment_title_en: commitment.footer_commitment_title_en,
        commitment_body_en: commitment.footer_commitment_body_en,
        commitment_title_am: commitment.footer_commitment_title_am,
        commitment_body_am: commitment.footer_commitment_body_am,
      });
    } catch {
      sendDbUnavailable(res);
    }
  });

  router.get("/organization/license", requirePermissions("organization.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const profile = db.prepare("SELECT * FROM organization_profile LIMIT 1").get() as any;
    const cfg = db.prepare("SELECT * FROM license_configurations LIMIT 1").get() as any;
    const commitment = loadFooterCommitment(db);
    const licensedName = resolveLicensedName(cfg, profile);
    res.json({
      id: cfg.id,
      licensed_organization_name: licensedName,
      license_status: cfg.license_status || null,
      notes: cfg.notes || null,
      commitment_title_en: commitment.footer_commitment_title_en,
      commitment_body_en: commitment.footer_commitment_body_en,
      commitment_title_am: commitment.footer_commitment_title_am,
      commitment_body_am: commitment.footer_commitment_body_am,
      is_configured: Boolean(licensedName || cfg.license_status),
      updated_at: cfg.updated_at,
      updated_by: cfg.updated_by || null,
      updated_by_name: null,
    });
  });

  router.put("/organization/license", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const body = (req.body || {}) as Record<string, string | null | undefined>;
    const cfg = db.prepare("SELECT * FROM license_configurations LIMIT 1").get() as any;
    const profile = db.prepare("SELECT * FROM organization_profile LIMIT 1").get() as any;
    const nowIso = utcNowIso();
    db.prepare(
      "UPDATE license_configurations SET licensed_organization_name = ?, license_status = ?, notes = ?, updated_by = ?, updated_at = ? WHERE id = ?"
    ).run(
      body.licensed_organization_name?.trim() || null,
      body.license_status?.trim() || null,
      body.notes?.trim() || null,
      req.currentUser!.id,
      nowIso,
      cfg.id
    );

    const footerKeys: Record<string, string | null | undefined> = {
      footer_commitment_title_en: body.commitment_title_en,
      footer_commitment_body_en: body.commitment_body_en,
      footer_commitment_title_am: body.commitment_title_am,
      footer_commitment_body_am: body.commitment_body_am,
    };
    for (const [k, v] of Object.entries(footerKeys)) {
      if (v && v.trim()) {
        db.prepare(
          "UPDATE system_settings SET setting_value = ?, updated_by = ?, updated_at = ? WHERE setting_key = ?"
        ).run(v.trim(), req.currentUser!.id, nowIso, k);
      }
    }

    const updated = db.prepare("SELECT * FROM license_configurations LIMIT 1").get() as any;
    const commitment = loadFooterCommitment(db);
    const licensedName = resolveLicensedName(updated, profile);
    res.json({
      id: updated.id,
      licensed_organization_name: licensedName,
      license_status: updated.license_status,
      notes: updated.notes,
      commitment_title_en: commitment.footer_commitment_title_en,
      commitment_body_en: commitment.footer_commitment_body_en,
      commitment_title_am: commitment.footer_commitment_title_am,
      commitment_body_am: commitment.footer_commitment_body_am,
      is_configured: true,
      updated_at: updated.updated_at,
      updated_by: updated.updated_by,
      updated_by_name: req.currentUser!.full_name,
    });
  });

  function formatOrgProfile(profile: any) {
    const fields = [
      "organization_name", "cafeteria_name", "hospital_name", "logo_url",
      "address", "city", "region", "phone_number", "email",
      "cafeteria_manager_name", "tin_number", "business_license_number",
      "opening_hours", "closing_hours",
    ];
    const filled = fields.filter((f) => Boolean(profile[f])).length;
    return {
      ...profile,
      is_active: Boolean(profile.is_active),
      is_configured: Boolean(profile.organization_name && profile.cafeteria_name && profile.hospital_name),
      completion_percentage: Math.round((filled / fields.length) * 100),
      updated_by_name: null,
    };
  }

  router.get("/organization/profile", requirePermissions("organization.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const profile = db.prepare("SELECT * FROM organization_profile LIMIT 1").get();
    res.json(formatOrgProfile(profile));
  });

  router.put("/organization/profile", requirePermissions("organization.update"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const profile = db.prepare("SELECT * FROM organization_profile LIMIT 1").get() as any;
    const b = (req.body || {}) as Record<string, any>;
    const nowIso = utcNowIso();
    db.prepare(
      `UPDATE organization_profile SET
        organization_name = ?, cafeteria_name = ?, hospital_name = ?, address = ?, city = ?, region = ?,
        country = ?, phone_number = ?, alternative_phone = ?, email = ?, website = ?, cafeteria_manager_name = ?,
        tin_number = ?, business_license_number = ?, opening_hours = ?, closing_hours = ?, currency_code = ?,
        timezone = ?, default_language = ?, is_active = ?, updated_by = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      String(b.organization_name || "").trim(),
      String(b.cafeteria_name || "").trim(),
      String(b.hospital_name || "").trim(),
      b.address?.trim() || null,
      b.city?.trim() || null,
      b.region?.trim() || null,
      String(b.country || "Ethiopia").trim(),
      b.phone_number?.trim() || null,
      b.alternative_phone?.trim() || null,
      b.email?.trim() || null,
      b.website?.trim() || null,
      b.cafeteria_manager_name?.trim() || null,
      b.tin_number?.trim() || null,
      b.business_license_number?.trim() || null,
      b.opening_hours || null,
      b.closing_hours || null,
      String(b.currency_code || "ETB").trim().toUpperCase(),
      String(b.timezone || "Africa/Addis_Ababa").trim(),
      String(b.default_language || "English"),
      b.is_active === false ? 0 : 1,
      req.currentUser!.id,
      nowIso,
      profile.id
    );
    const updated = db.prepare("SELECT * FROM organization_profile LIMIT 1").get();
    res.json(formatOrgProfile(updated));
  });

  router.post(
    "/organization/logo",
    requirePermissions("organization.update"),
    express.raw({ type: "multipart/form-data", limit: "2mb" }),
    (req: AuthedRequest, res: Response) => {
      const contentType = String(req.headers["content-type"] || "");
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const filePart = parseMultipartSingleFile(contentType, body);
      if (!filePart || filePart.data.length === 0) {
        res.status(400).json({ detail: "Uploaded file is empty." });
        return;
      }
      const ext = detectImageExtension(filePart.data);
      if (!ext) {
        res.status(400).json({ detail: "Unsupported logo format. Allowed formats: PNG, JPEG, WEBP." });
        return;
      }

      const logosDir = path.resolve(resolveUploadsDir(), "logos");
      fs.mkdirSync(logosDir, { recursive: true });
      const safeName = `logo_${crypto.randomBytes(16).toString("hex")}.${ext}`;
      const targetPath = path.resolve(logosDir, safeName);
      if (!targetPath.startsWith(logosDir + path.sep)) {
        res.status(400).json({ detail: "Invalid upload path." });
        return;
      }
      fs.writeFileSync(targetPath, filePart.data);

      const db = getDatabase();
      const profile = db.prepare("SELECT * FROM organization_profile LIMIT 1").get() as any;
      db.prepare("UPDATE organization_profile SET logo_url = ?, updated_by = ?, updated_at = ? WHERE id = ?").run(
        `/api/v1/organization/logo/${safeName}`,
        req.currentUser!.id,
        utcNowIso(),
        profile.id
      );
      res.json(formatOrgProfile(db.prepare("SELECT * FROM organization_profile LIMIT 1").get()));
    }
  );

  router.get("/organization/logo/:filename", (req: Request, res: Response) => {
    const filename = String(req.params.filename || "");
    if (!SAFE_LOGO_FILENAME_RE.test(filename)) {
      res.status(404).json({ detail: "Logo not found." });
      return;
    }
    const logosDir = path.resolve(resolveUploadsDir(), "logos");
    const filePath = path.resolve(logosDir, filename);
    if (!filePath.startsWith(logosDir + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).json({ detail: "Logo not found." });
      return;
    }
    res.sendFile(filePath);
  });

  // =========================================================================
  // DASHBOARD, AUDIT LOGS & SYSTEM SETTINGS
  // =========================================================================
  router.get("/audit-logs", requirePermissions("audit_logs.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { module_name, action, severity, search } = req.query as Record<string, string | undefined>;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
    const offset = Math.max(0, Number(req.query.offset || 0));

    const conds: string[] = [];
    const args: Array<string | number> = [];
    if (module_name?.trim()) {
      conds.push("a.module_name = ?");
      args.push(module_name.trim());
    }
    if (action?.trim()) {
      conds.push("a.action = ?");
      args.push(action.trim());
    }
    if (severity?.trim()) {
      conds.push("a.severity = ?");
      args.push(severity.trim());
    }
    if (search?.trim()) {
      const pat = `%${search.trim().toLowerCase()}%`;
      conds.push(
        "(LOWER(a.description) LIKE ? OR LOWER(a.action) LIKE ? OR LOWER(a.record_type) LIKE ? OR LOWER(COALESCE(a.record_id,'')) LIKE ?)"
      );
      args.push(pat, pat, pat, pat);
    }

    const whereClause = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
    const total =
      (db.prepare(`SELECT COUNT(*) as c FROM audit_logs a ${whereClause}`).get(...args) as { c: number }).c || 0;
    const items = db
      .prepare(
        `SELECT a.*, u.username, u.full_name as user_full_name
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
         ${whereClause}
         ORDER BY a.created_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...args, limit, offset);
    res.json({ items, total, limit, offset });
  });

  router.get("/dashboard/summary", requirePermissions("dashboard.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    db.prepare("SELECT 1").get();
    const profile = db.prepare("SELECT * FROM organization_profile LIMIT 1").get() as any;
    const orgFormatted = formatOrgProfile(profile);
    const totalUsers = (db.prepare("SELECT COUNT(*) as c FROM users").get() as { c: number }).c || 0;
    const activeUsers = (db.prepare("SELECT COUNT(*) as c FROM users WHERE is_active = 1").get() as { c: number }).c || 0;
    const availableRoles = (db.prepare("SELECT COUNT(*) as c FROM roles").get() as { c: number }).c || 0;
    const totalPermissions = (db.prepare("SELECT COUNT(*) as c FROM permissions").get() as { c: number }).c || 0;

    const canSeeAudits = req.currentUser!.is_super_admin || req.currentPermissions?.has("audit_logs.view");
    const recentLogs = canSeeAudits
      ? db
          .prepare(
            `SELECT a.*, u.username, u.full_name as user_full_name
             FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
             ORDER BY a.created_at DESC LIMIT 10`
          )
          .all()
      : [];

    res.json({
      organization_configured: orgFormatted.is_configured,
      organization_completion_percentage: orgFormatted.completion_percentage,
      organization_name: profile?.organization_name || null,
      cafeteria_name: profile?.cafeteria_name || null,
      total_users: totalUsers,
      active_users: activeUsers,
      inactive_users: totalUsers - activeUsers,
      available_roles: availableRoles,
      total_permissions: totalPermissions,
      pending_sync_records: 0,
      recent_audit_logs: recentLogs,
      database_status: "connected",
      deployment_node_mode: process.env.DEPLOYMENT_NODE_MODE || "local",
      node_device_id: process.env.NODE_DEVICE_ID || "selam-primary-node",
      timezone: profile?.timezone || "Africa/Addis_Ababa",
      currency_code: profile?.currency_code || "ETB",
    });
  });

  router.get("/system-settings", requirePermissions("system.settings.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db.prepare("SELECT * FROM system_settings ORDER BY setting_key ASC").all() as Array<Record<string, unknown>>;
    res.json(rows.map((r) => ({ ...r, is_public: Boolean(r.is_public) })));
  });

  router.put("/system-settings/:settingKey", requirePermissions("system.settings.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const key = req.params.settingKey;
    if (key.startsWith("footer_") && !req.currentUser!.is_super_admin) {
      res.status(403).json({
        detail: "Only a Super Admin can modify footer branding and quality commitment settings.",
      });
      return;
    }
    const existing = db.prepare("SELECT * FROM system_settings WHERE setting_key = ?").get(key) as any;
    if (!existing) {
      res.status(404).json({ detail: "System setting not found." });
      return;
    }
    const body = (req.body || {}) as { setting_value?: string; description?: string };
    const newVal = String(body.setting_value ?? "").trim();
    db.prepare("UPDATE system_settings SET setting_value = ?, description = COALESCE(?, description), updated_by = ?, updated_at = ? WHERE setting_key = ?").run(
      newVal,
      body.description !== undefined ? body.description.trim() : null,
      req.currentUser!.id,
      utcNowIso(),
      key
    );
    const updated = db.prepare("SELECT * FROM system_settings WHERE setting_key = ?").get(key) as any;
    res.json({ ...updated, is_public: Boolean(updated.is_public) });
  });

  // =========================================================================
  // SECURITY POLICIES, SMS & OWNER OVERVIEW
  // =========================================================================
  router.get("/security/policies", requirePermissions("security.policies.manage"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const bd = db.prepare("SELECT * FROM business_day_settings LIMIT 1").get() as any;
    const dp = db.prepare("SELECT * FROM discount_policies LIMIT 1").get() as any;
    const rp = db.prepare("SELECT * FROM refund_policies LIMIT 1").get() as any;
    res.json({
      business_day: {
        business_day_start_time: bd.business_day_start_time,
        daily_sales_target_etb: bd.daily_sales_target_etb,
        target_metric: bd.target_metric,
        milestone_percentages: JSON.parse(bd.milestone_percentages || "[50,75,100]"),
        large_transaction_alert_etb: bd.large_transaction_alert_etb,
        cash_discrepancy_threshold_etb: bd.cash_discrepancy_threshold_etb,
        sms_outage_alert_minutes: bd.sms_outage_alert_minutes,
      },
      discount_policy: {
        max_discount_percent: dp.max_discount_percent,
        max_discount_amount: dp.max_discount_amount,
        daily_discount_threshold: dp.daily_discount_threshold,
        require_supervisor_approval: Boolean(dp.require_supervisor_approval),
        role_limits: JSON.parse(dp.role_limits || "{}"),
        cashier_limits: JSON.parse(dp.cashier_limits || "{}"),
        restricted_product_ids: JSON.parse(dp.restricted_product_ids || "[]"),
      },
      refund_policy: {
        max_self_refund_amount: rp.max_self_refund_amount,
        require_supervisor_approval: Boolean(rp.require_supervisor_approval),
        max_refunds_per_shift_alert: rp.max_refunds_per_shift_alert,
        allow_unlinked_refund: Boolean(rp.allow_unlinked_refund),
      },
    });
  });

  router.put("/security/policies/business-day", requirePermissions("security.policies.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const row = db.prepare("SELECT id FROM business_day_settings LIMIT 1").get() as { id: string };
    db.prepare(
      `UPDATE business_day_settings SET
        business_day_start_time = ?, daily_sales_target_etb = ?, target_metric = ?,
        milestone_percentages = ?, large_transaction_alert_etb = ?, cash_discrepancy_threshold_etb = ?,
        sms_outage_alert_minutes = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      String(b.business_day_start_time || "06:00"),
      String(b.daily_sales_target_etb || "0.00"),
      String(b.target_metric || "net"),
      JSON.stringify(b.milestone_percentages || [50, 75, 100]),
      String(b.large_transaction_alert_etb || "5000.00"),
      String(b.cash_discrepancy_threshold_etb || "50.00"),
      Number(b.sms_outage_alert_minutes || 15),
      utcNowIso(),
      row.id
    );
    res.json({ message: "Business day policy updated." });
  });

  router.put("/security/policies/discount", requirePermissions("security.policies.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const row = db.prepare("SELECT id FROM discount_policies LIMIT 1").get() as { id: string };
    db.prepare(
      `UPDATE discount_policies SET
        max_discount_percent = ?, max_discount_amount = ?, daily_discount_threshold = ?,
        require_supervisor_approval = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      String(b.max_discount_percent || "10.00"),
      String(b.max_discount_amount || "200.00"),
      String(b.daily_discount_threshold || "1000.00"),
      b.require_supervisor_approval === false ? 0 : 1,
      utcNowIso(),
      row.id
    );
    res.json({ message: "Discount policy updated." });
  });

  router.put("/security/policies/refund", requirePermissions("security.policies.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const row = db.prepare("SELECT id FROM refund_policies LIMIT 1").get() as { id: string };
    db.prepare(
      `UPDATE refund_policies SET
        max_self_refund_amount = ?, require_supervisor_approval = ?,
        max_refunds_per_shift_alert = ?, allow_unlinked_refund = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      String(b.max_self_refund_amount || "0.00"),
      b.require_supervisor_approval === false ? 0 : 1,
      Number(b.max_refunds_per_shift_alert || 3),
      b.allow_unlinked_refund ? 1 : 0,
      utcNowIso(),
      row.id
    );
    res.json({ message: "Refund policy updated." });
  });

  // =========================================================================
  // MOUNT INTEGRATED OPERATIONAL MODULES
  // =========================================================================
  const moduleDeps = {
    getDatabase,
    requireAuth,
    requireSuperAdmin,
    requireGeneralManager,
    requirePermissions,
  };
  mountCatalogAndImagesModule(router, moduleDeps);
  mountInventoryAndSecurityModule(router, moduleDeps);
  mountPosFinanceSecurityModule(router, moduleDeps);
  mountPurchasingAndSecurityModule(router, moduleDeps);
  mountFoodSafetyModule(router, moduleDeps);
  mountWorkforceModule(router, moduleDeps);
  mountDashboardsModule(router, moduleDeps);

  // Catch-all for unknown /api/v1 routes -> clean JSON 404 (never HTML)
  router.use((_req: Request, res: Response) => {
    res.status(404).json({ detail: "API endpoint not found." });
  });

  // Express 4-arg JSON error-handling middleware (prevents HTML 500 error pages on /api/v1/*)
  router.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    console.error(`[API Error] ${req.method} ${req.originalUrl}:`, err);
    if (isDbError(err)) {
      sendDbUnavailable(res);
      return;
    }
    const status =
      typeof (err as { status?: unknown })?.status === "number"
        ? Number((err as { status: number }).status)
        : 500;
    const safeStatus = status >= 400 && status < 600 ? status : 500;
    if (safeStatus < 500 && err instanceof Error && err.message) {
      res.status(safeStatus).json({ detail: err.message });
      return;
    }
    res.status(safeStatus).json({ detail: "Internal server error." });
  });

  return router;
}
