import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { NextFunction, Request, Response } from "express";
import { recordAuditLog, resolveUploadsDir } from "../db.ts";

export interface UserRow {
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

export interface AuthedRequest extends Request {
  currentUser?: UserRow;
  currentPermissions?: Set<string>;
}

export interface ModuleDeps {
  getDatabase: () => DatabaseSync;
  requireAuth: (req: AuthedRequest, res: Response, next: NextFunction) => void;
  requireSuperAdmin: (req: AuthedRequest, res: Response, next: NextFunction) => void;
  requireGeneralManager: (req: AuthedRequest, res: Response, next: NextFunction) => void;
  requirePermissions: (...required: string[]) => (req: AuthedRequest, res: Response, next: NextFunction) => void;
}

export function utcNowIso(): string {
  return new Date().toISOString();
}

export function addisDateNow(dateInput?: Date): string {
  const d = dateInput || new Date();
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Addis_Ababa",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(d);
}

export function addisHourNow(dateInput?: Date): number {
  const d = dateInput || new Date();
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Addis_Ababa",
    hour: "2-digit",
    hour12: false,
  });
  const parsed = Number.parseInt(fmt.format(d), 10);
  return Number.isFinite(parsed) ? parsed % 24 : d.getUTCHours();
}

export function toCents(val: unknown): number {
  if (typeof val === "number") {
    return Number.isFinite(val) ? Math.round(val * 100) : 0;
  }
  const n = Number.parseFloat(String(val ?? "0").trim());
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function fromCents(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function toMilliQty(val: unknown): number {
  if (typeof val === "number") {
    return Number.isFinite(val) ? Math.round(val * 1000) : 0;
  }
  const n = Number.parseFloat(String(val ?? "0").trim());
  return Number.isFinite(n) ? Math.round(n * 1000) : 0;
}

export function fromMilliQty(milli: number): string {
  return (milli / 1000).toFixed(3);
}

export function nextDocNumber(
  db: DatabaseSync,
  tableName: string,
  colName: string,
  prefix: string,
  padLen = 5
): string {
  const rows = db
    .prepare(`SELECT ${colName} as val FROM ${tableName} WHERE ${colName} LIKE ?`)
    .all(`${prefix}%`) as Array<{ val: string | null }>;
  let maxNum = 0;
  for (const r of rows) {
    if (!r.val) continue;
    const suffix = r.val.slice(prefix.length).replace(/[^0-9]/g, "");
    const n = Number.parseInt(suffix, 10);
    if (Number.isFinite(n) && n > maxNum) maxNum = n;
  }
  return `${prefix}${String(maxNum + 1).padStart(padLen, "0")}`;
}

export function detectImageExtension(data: Buffer): "png" | "jpg" | "webp" | null {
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

export function extractImageDimensions(data: Buffer, ext: "png" | "jpg" | "webp"): { width: number; height: number } | null {
  try {
    if (ext === "png" && data.length >= 24) {
      const width = data.readUInt32BE(16);
      const height = data.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (ext === "jpg") {
      let i = 2;
      while (i + 9 < data.length) {
        if (data[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = data[i + 1];
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        if (i + 3 >= data.length) break;
        const segLen = data.readUInt16BE(i + 2);
        if (
          marker === 0xc0 ||
          marker === 0xc1 ||
          marker === 0xc2 ||
          marker === 0xc3
        ) {
          if (i + 8 < data.length) {
            const height = data.readUInt16BE(i + 5);
            const width = data.readUInt16BE(i + 7);
            return width > 0 && height > 0 ? { width, height } : null;
          }
        }
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
    if (ext === "webp" && data.length >= 30) {
      const chunk = data.subarray(12, 16).toString("ascii");
      if (chunk === "VP8 " && data.length >= 30) {
        const width = data.readUInt16LE(26) & 0x3fff;
        const height = data.readUInt16LE(28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === "VP8L" && data.length >= 25) {
        const b0 = data[21];
        const b1 = data[22];
        const b2 = data[23];
        const b3 = data[24];
        const width = 1 + (((b1 & 0x3f) << 8) | b0);
        const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === "VP8X" && data.length >= 30) {
        const width = 1 + (data[24] | (data[25] << 8) | (data[26] << 16));
        const height = 1 + (data[27] | (data[28] << 8) | (data[29] << 16));
        return width > 0 && height > 0 ? { width, height } : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function parseMultipartSingleFile(contentType: string, body: Buffer): { filename: string; data: Buffer } | null {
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
    const contentEnd = nextBoundary - 2;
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

export function saveValidatedUploadFile(params: {
  subDir: string;
  prefix: string;
  buffer: Buffer;
  maxBytes?: number;
  allowNonImage?: boolean;
}): { filename: string; ext: string; byteSize: number; dimensions: { width: number; height: number } | null } {
  const maxBytes = params.maxBytes ?? 5 * 1024 * 1024;
  if (!params.buffer || params.buffer.length === 0) {
    throw new Error("Uploaded file is empty.");
  }
  if (params.buffer.length > maxBytes) {
    throw new Error(`Uploaded file exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`);
  }
  const imgExt = detectImageExtension(params.buffer);
  let ext = imgExt;
  let dimensions: { width: number; height: number } | null = null;
  if (imgExt) {
    dimensions = extractImageDimensions(params.buffer, imgExt);
    if (dimensions && (dimensions.width > 8192 || dimensions.height > 8192)) {
      throw new Error("Image dimensions exceed maximum supported resolution (8192px).");
    }
  } else if (params.allowNonImage) {
    // Allow PDF magic bytes for supporting evidence/documents
    if (params.buffer.length >= 4 && params.buffer.subarray(0, 4).toString("ascii") === "%PDF") {
      ext = "pdf" as never;
    }
  }
  if (!ext) {
    throw new Error("Unsupported file format. Allowed image formats: PNG, JPEG, WEBP.");
  }

  const baseDir = path.resolve(resolveUploadsDir(), params.subDir);
  fs.mkdirSync(baseDir, { recursive: true });
  const safeName = `${params.prefix}_${crypto.randomBytes(16).toString("hex")}.${ext}`;
  const targetPath = path.resolve(baseDir, safeName);
  if (!targetPath.startsWith(baseDir + path.sep)) {
    throw new Error("Invalid file storage path.");
  }
  fs.writeFileSync(targetPath, params.buffer);
  return { filename: safeName, ext, byteSize: params.buffer.length, dimensions };
}

export function decodeBase64DataUrl(dataUrl: string): Buffer | null {
  const m = /^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl.trim());
  if (!m) return null;
  return Buffer.from(m[1], "base64");
}

// SSE event broadcaster for unified live Owner & Security Dashboards
const sseClients = new Set<Response>();

export function registerSseClient(res: Response): void {
  sseClients.add(res);
  res.on("close", () => {
    sseClients.delete(res);
  });
}

export function emitOwnerUpdate(eventType: string, payload: Record<string, unknown>): void {
  const frame = `event: update\ndata: ${JSON.stringify({ type: eventType, timestamp_utc: utcNowIso(), ...payload })}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

export function queueSmsNotification(
  db: DatabaseSync,
  params: {
    category: string;
    messageEn: string;
    messageAm?: string;
    overridePhones?: string[];
  }
): number {
  const rule = db
    .prepare("SELECT * FROM notification_rules WHERE category = ?")
    .get(params.category) as
    | {
        id: string;
        is_active: number;
        recipient_phones: string;
        escalation_phone: string | null;
        max_retries: number;
        template_en: string;
      }
    | undefined;

  if (rule && !rule.is_active) return 0;

  let phones: string[] = [];
  if (params.overridePhones && params.overridePhones.length > 0) {
    phones = params.overridePhones;
  } else if (rule) {
    try {
      const parsed = JSON.parse(rule.recipient_phones || "[]");
      if (Array.isArray(parsed)) phones = parsed.map((p) => String(p).trim()).filter(Boolean);
    } catch {
      phones = [];
    }
    if (phones.length === 0 && rule.escalation_phone) {
      phones = [rule.escalation_phone];
    }
  }

  // Fallback to active Super Admin or General Manager phone if configured in users table
  if (phones.length === 0) {
    const adminPhones = db
      .prepare(
        `SELECT DISTINCT u.phone_number FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = 1 AND u.phone_number IS NOT NULL AND TRIM(u.phone_number) <> ''
           AND (u.is_super_admin = 1 OR r.role_name IN ('General Manager', 'General Administrator'))`
      )
      .all() as Array<{ phone_number: string }>;
    phones = adminPhones.map((r) => r.phone_number.trim()).filter(Boolean);
  }

  if (phones.length === 0) {
    phones = ["UNCONFIGURED_OWNER_PHONE"];
  }

  const gateway = db
    .prepare("SELECT * FROM sms_gateway_configs WHERE is_active = 1 ORDER BY is_primary DESC LIMIT 1")
    .get() as { provider_name: string; api_endpoint: string | null } | undefined;

  const hasExternalGateway = Boolean(gateway && gateway.provider_name !== "local_outbox_simulator" && gateway.api_endpoint);
  const now = utcNowIso();
  let queued = 0;

  for (const phone of phones) {
    const outboxNum = nextDocNumber(db, "sms_outbox", "outbox_number", "SMS-");
    db.prepare(
      `INSERT INTO sms_outbox (
        id, outbox_number, category, recipient_phone, language, message_body, status,
        delivery_confirmed, provider_name, retry_count, max_retries, last_error, created_at
      ) VALUES (?, ?, ?, ?, 'en', ?, ?, 0, ?, 0, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      outboxNum,
      params.category,
      phone,
      params.messageEn,
      phone === "UNCONFIGURED_OWNER_PHONE"
        ? "FAILED"
        : hasExternalGateway
        ? "QUEUED"
        : "QUEUED",
      gateway?.provider_name || "local_outbox_simulator",
      rule?.max_retries || 3,
      phone === "UNCONFIGURED_OWNER_PHONE"
        ? "No owner/recipient phone number configured for this notification rule."
        : hasExternalGateway
        ? null
        : "No external SMS telecom API configured; queued in local outbox (handset delivery unconfirmed).",
      now
    );
    queued++;
  }
  return queued;
}

export function createSecurityAlertAndNotify(
  db: DatabaseSync,
  params: {
    category: string;
    severity: "low" | "medium" | "high" | "critical";
    title: string;
    description: string;
    relatedSaleId?: string | null;
    relatedUserId?: string | null;
    amountEtb?: string | null;
    moduleName?: string;
    smsCategory?: string;
    actorId?: string | null;
  }
): string {
  const id = crypto.randomUUID();
  const alertNumber = nextDocNumber(db, "financial_alerts", "alert_number", "ALT-");
  const now = utcNowIso();

  db.prepare(
    `INSERT INTO financial_alerts (
      id, alert_number, category, severity, title, description, related_sale_id,
      related_user_id, amount_etb, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
  ).run(
    id,
    alertNumber,
    params.category,
    params.severity,
    params.title,
    params.description,
    params.relatedSaleId ?? null,
    params.relatedUserId ?? null,
    params.amountEtb ?? null,
    now,
    now
  );

  // Create real-time in-app notification for browser sound & notification bell
  db.prepare(
    `INSERT INTO app_notifications (
      id, notification_number, category, severity, title, message, related_type, related_id,
      is_read, play_sound, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'financial_alert', ?, 0, ?, ?)`
  ).run(
    crypto.randomUUID(),
    nextDocNumber(db, "app_notifications", "notification_number", "NTF-"),
    params.category,
    params.severity,
    params.title,
    params.description,
    id,
    params.severity === "high" || params.severity === "critical" ? 1 : 0,
    now
  );

  queueSmsNotification(db, {
    category: params.smsCategory || params.category,
    messageEn: `SELAM ALERT [${params.severity.toUpperCase()}]: ${params.title} — ${params.description}`,
  });

  recordAuditLog(db, {
    userId: params.actorId ?? params.relatedUserId ?? null,
    action: "SECURITY_ALERT_TRIGGERED",
    moduleName: params.moduleName || "security",
    recordType: "financial_alert",
    recordId: id,
    description: `[${alertNumber}] ${params.title}: ${params.description}`,
    severity: params.severity,
  });

  emitOwnerUpdate("security_alert", {
    alert_id: id,
    alert_number: alertNumber,
    category: params.category,
    severity: params.severity,
    title: params.title,
    play_sound: true,
  });

  return id;
}

export function assertSegregation(
  actorId: string,
  subjectUserId: string | null | undefined,
  actionLabel: string
): string | null {
  if (subjectUserId && actorId === subjectUserId) {
    return `Segregation of duties violation: you cannot ${actionLabel} your own submitted record.`;
  }
  return null;
}

export function toCsvString(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = String(v ?? "");
    if (s.includes(",") || s.includes('"') || s.includes("\n")) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  return [headers.join(","), ...rows.map((r) => headers.map((h) => esc(r[h])).join(","))].join("\r\n");
}
