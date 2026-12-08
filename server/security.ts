import crypto from "node:crypto";
import type { Request, Response } from "express";

export const REFRESH_COOKIE_NAME = "selam_refresh_token";
export const REFRESH_COOKIE_PATH = "/api/v1/auth";

// In-memory random fallback when JWT_SECRET_KEY is not configured in environment (never written to disk)
const EPHEMERAL_JWT_SECRET = crypto.randomBytes(48).toString("hex");

export function getJwtSecret(): string {
  const envSecret = (process.env.JWT_SECRET_KEY || "").trim();
  if (
    envSecret &&
    envSecret.length >= 24 &&
    !envSecret.toLowerCase().includes("change-this")
  ) {
    return envSecret;
  }
  return EPHEMERAL_JWT_SECRET;
}

export function getAccessExpireMinutes(): number {
  const raw = Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES || 60);
  return Number.isFinite(raw) && raw > 0 ? raw : 60;
}

export function getRefreshExpireDays(): number {
  const raw = Number(process.env.REFRESH_TOKEN_EXPIRE_DAYS || 7);
  return Number.isFinite(raw) && raw > 0 ? raw : 7;
}

export function getRateLimitConfig(): { maxAttempts: number; windowSeconds: number } {
  const maxAttempts = Number(process.env.AUTH_RATE_LIMIT_MAX_ATTEMPTS || 15);
  const windowSeconds = Number(process.env.AUTH_RATE_LIMIT_WINDOW_SECONDS || 300);
  return {
    maxAttempts: Number.isFinite(maxAttempts) && maxAttempts > 0 ? maxAttempts : 15,
    windowSeconds: Number.isFinite(windowSeconds) && windowSeconds > 0 ? windowSeconds : 300,
  };
}

export function getAccountLockoutConfig(): { maxAttempts: number; lockoutMinutes: number } {
  const maxAttempts = Number(process.env.ACCOUNT_LOCKOUT_MAX_ATTEMPTS || 5);
  const lockoutMinutes = Number(process.env.ACCOUNT_LOCKOUT_MINUTES || 15);
  return {
    maxAttempts: Number.isFinite(maxAttempts) && maxAttempts > 0 ? maxAttempts : 5,
    lockoutMinutes: Number.isFinite(lockoutMinutes) && lockoutMinutes > 0 ? lockoutMinutes : 15,
  };
}

export function utcNowIso(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export function verifyPassword(plainPassword: string, storedHash: string): boolean {
  if (!plainPassword || !storedHash) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(plainPassword, salt, 64, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export const STRICT_PASSWORD_REGEX = /^[a-z]{8,12}$/;
export const STRICT_PASSWORD_ERROR =
  "Password must contain 8–12 lowercase English letters only (a–z), without spaces, numbers, uppercase letters or symbols.";

export function validateStrictLowercasePassword(password: string): string | null {
  if (typeof password !== "string" || !STRICT_PASSWORD_REGEX.test(password)) {
    return STRICT_PASSWORD_ERROR;
  }
  return null;
}

export function validatePasswordStrength(password: string): string | null {
  return validateStrictLowercasePassword(password);
}

export function validateSuperAdminPin(password: string): string | null {
  return validateStrictLowercasePassword(password);
}

export function validateSuperAdminInitialPassword(password: string): string | null {
  return validateStrictLowercasePassword(password);
}

export const AUTH_POLICY_FLAGS = {
  SUPER_ADMIN_ONLY_ACCOUNT_CREATION: true,
  INACTIVITY_ACCOUNT_AUTO_LOCK: false,
  INACTIVITY_SESSION_AUTO_LOGOUT: false,
  INACTIVITY_ACCOUNT_DEACTIVATION: false,
  AUTOMATIC_ACCOUNT_EXPIRATION: false,
  AUTOMATIC_PASSWORD_EXPIRATION: false,
  REMEMBER_ME_FEATURE: false,
  AUTO_LOCK_AFTER_15_MINUTES: false,
  ACCOUNT_VALIDITY: "UNLIMITED",
  USERNAME_VALIDITY: "PERMANENT",
  PASSWORD_POLICY_REGEX: "^[a-z]{8,12}$",
} as const;

export function normalizeUsername(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase();
}

export function getRecoveryConfig(): { expiryMinutes: number; maxConfirmAttempts: number } {
  const expiryRaw = Number(process.env.PASSWORD_RECOVERY_EXPIRE_MINUTES || 15);
  const attemptsRaw = Number(process.env.PASSWORD_RECOVERY_MAX_ATTEMPTS || 5);
  return {
    expiryMinutes: Number.isFinite(expiryRaw) && expiryRaw >= 5 && expiryRaw <= 60 ? expiryRaw : 15,
    maxConfirmAttempts: Number.isFinite(attemptsRaw) && attemptsRaw >= 3 && attemptsRaw <= 20 ? attemptsRaw : 5,
  };
}

export function generateRecoveryCode(): string {
  return `REC-${crypto.randomBytes(9).toString("base64url")}`;
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const cleaned = String(input || "")
    .toUpperCase()
    .replace(/=+$/g, "")
    .replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error("Invalid Base32 character in TOTP secret.");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function buildOtpAuthUri(params: {
  secret: string;
  username: string;
  issuer?: string;
}): string {
  const issuer = params.issuer || "Selam Cafeteria";
  const label = encodeURIComponent(`${issuer}:${params.username}`);
  const qs = new URLSearchParams({
    secret: params.secret,
    issuer,
    algorithm: "SHA1",
    digits: "6",
    period: "30",
  });
  return `otpauth://totp/${label}?${qs.toString()}`;
}

export function computeTotpCode(
  secretBase32: string,
  timestampMs = Date.now(),
  stepSeconds = 30,
  digits = 6
): string {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(timestampMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const otp = binary % 10 ** digits;
  return String(otp).padStart(digits, "0");
}

export function verifyTotpCode(
  secretBase32: string,
  code: string,
  windowSteps = 1,
  timestampMs = Date.now()
): boolean {
  const normalized = String(code || "").replace(/\s+/g, "");
  if (!/^[0-9]{6}$/.test(normalized) || !secretBase32) {
    return false;
  }
  const providedBuf = Buffer.from(normalized, "utf8");
  for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
    const candidate = computeTotpCode(secretBase32, timestampMs + delta * 30_000);
    const candidateBuf = Buffer.from(candidate, "utf8");
    if (
      candidateBuf.length === providedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, providedBuf)
    ) {
      return true;
    }
  }
  return false;
}

export function generateMfaBackupCodes(count = 8): { codes: string[]; hashes: string[] } {
  const codes: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = crypto.randomBytes(4).toString("hex").toUpperCase();
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    codes.push(formatted);
    hashes.push(hashToken(formatted));
  }
  return { codes, hashes };
}

export function generateMfaChallengeToken(): string {
  return `MFA-${crypto.randomBytes(24).toString("base64url")}`;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export interface JwtClaims {
  sub: string;
  username?: string;
  is_super_admin?: boolean;
  role?: string | null;
  sid?: string;
  type: "access" | "refresh";
  jti: string;
  family?: string;
  iat: number;
  exp: number;
}

function signJwt(payload: JwtClaims): string {
  const headerPart = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadPart = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerPart}.${payloadPart}`;
  const sig = crypto
    .createHmac("sha256", getJwtSecret())
    .update(signingInput, "utf8")
    .digest("base64url");
  return `${signingInput}.${sig}`;
}

export function createAccessToken(params: {
  userId: string;
  username: string;
  isSuperAdmin: boolean;
  roleName: string | null;
  sessionId?: string;
  expiresSeconds?: number;
}): { token: string; jti: string; expiresAtIso: string } {
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSec = params.expiresSeconds ?? getAccessExpireMinutes() * 60;
  const expSec = nowSec + ttlSec;
  const jti = crypto.randomUUID();
  const token = signJwt({
    sub: params.userId,
    username: params.username,
    is_super_admin: params.isSuperAdmin,
    role: params.roleName,
    ...(params.sessionId ? { sid: params.sessionId } : {}),
    type: "access",
    jti,
    iat: nowSec,
    exp: expSec,
  });
  return { token, jti, expiresAtIso: new Date(expSec * 1000).toISOString() };
}

export function createRefreshToken(params: {
  userId: string;
  tokenFamily?: string;
  expiresDays?: number;
}): { token: string; jti: string; family: string; expiresAtIso: string; maxAgeSeconds: number } {
  const nowSec = Math.floor(Date.now() / 1000);
  const days = params.expiresDays ?? getRefreshExpireDays();
  const maxAgeSeconds = Math.max(60, Math.floor(days * 86400));
  const expSec = nowSec + maxAgeSeconds;
  const jti = crypto.randomUUID();
  const family = params.tokenFamily || crypto.randomUUID();
  const token = signJwt({
    sub: params.userId,
    type: "refresh",
    jti,
    family,
    iat: nowSec,
    exp: expSec,
  });
  return {
    token,
    jti,
    family,
    expiresAtIso: new Date(expSec * 1000).toISOString(),
    maxAgeSeconds,
  };
}

export function decodeToken(token: string, expectedType: "access" | "refresh"): JwtClaims {
  const parts = (token || "").split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid or expired authentication token.");
  }
  const [headerPart, payloadPart, sigPart] = parts;
  const signingInput = `${headerPart}.${payloadPart}`;
  const expectedSig = crypto
    .createHmac("sha256", getJwtSecret())
    .update(signingInput, "utf8")
    .digest();

  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(sigPart, "base64url");
  } catch {
    throw new Error("Invalid or expired authentication token.");
  }

  if (
    providedSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(providedSig, expectedSig)
  ) {
    throw new Error("Invalid or expired authentication token.");
  }

  let payload: JwtClaims;
  try {
    const header = JSON.parse(base64UrlDecode(headerPart)) as { alg?: string };
    if (header.alg !== "HS256") {
      throw new Error("Unsupported token algorithm.");
    }
    payload = JSON.parse(base64UrlDecode(payloadPart)) as JwtClaims;
  } catch {
    throw new Error("Invalid or expired authentication token.");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload || typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new Error("Invalid or expired authentication token.");
  }
  if (payload.type !== expectedType) {
    throw new Error("Unexpected token type.");
  }
  if (!payload.sub || !payload.jti) {
    throw new Error("Malformed token claims.");
  }
  return payload;
}

export class SlidingWindowRateLimiter {
  private attempts = new Map<string, number[]>();

  checkAndRecord(key: string, maxAttempts: number, windowSeconds: number): [boolean, number] {
    const nowSec = Date.now() / 1000;
    const cutoff = nowSec - windowSeconds;
    const bucket = (this.attempts.get(key) || []).filter((ts) => ts >= cutoff);
    if (bucket.length >= maxAttempts) {
      this.attempts.set(key, bucket);
      const retryAfter = Math.max(1, Math.ceil(bucket[0] + windowSeconds - nowSec));
      return [false, retryAfter];
    }
    bucket.push(nowSec);
    this.attempts.set(key, bucket);
    return [true, 0];
  }

  reset(key: string): void {
    this.attempts.delete(key);
  }

  clearAll(): void {
    this.attempts.clear();
  }
}

export const authRateLimiter = new SlidingWindowRateLimiter();

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function isHttpsRequest(req: Request): boolean {
  const forwarded = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  if (forwarded) return forwarded === "https";
  return req.protocol === "https" || req.secure;
}

export function setRefreshCookie(
  req: Request,
  res: Response,
  refreshToken: string,
  maxAgeSeconds: number
): void {
  const isHttps = isHttpsRequest(req);
  const parts = [
    `${REFRESH_COOKIE_NAME}=${encodeURIComponent(refreshToken)}`,
    `Path=${REFRESH_COOKIE_PATH}`,
    `Max-Age=${Math.max(60, Math.floor(maxAgeSeconds))}`,
    "HttpOnly",
  ];
  if (isHttps) {
    parts.push("Secure", "SameSite=None", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", parts.join("; "));
}

export function clearRefreshCookie(req: Request, res: Response): void {
  const isHttps = isHttpsRequest(req);
  const parts = [
    `${REFRESH_COOKIE_NAME}=`,
    `Path=${REFRESH_COOKIE_PATH}`,
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "HttpOnly",
  ];
  if (isHttps) {
    parts.push("Secure", "SameSite=None", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", parts.join("; "));
}

export function verifyCookieCsrf(req: Request): boolean {
  const xRequestedWith = String(req.headers["x-requested-with"] || "")
    .trim()
    .toLowerCase();
  if (xRequestedWith === "xmlhttprequest") {
    return true;
  }

  const origin = String(req.headers.origin || "").trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  if (origin && host) {
    try {
      const parsed = new URL(origin);
      if (parsed.host.toLowerCase() === host) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function getClientMeta(req: Request): { ipAddress: string; userAgent: string | null } {
  const forwardedFor = String(req.headers["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  const ipAddress = forwardedFor || req.ip || req.socket?.remoteAddress || "unknown";
  const userAgent = req.headers["user-agent"] ? String(req.headers["user-agent"]).slice(0, 500) : null;
  return { ipAddress, userAgent };
}

const ALLOWED_PLATFORMS = new Set([
  "desktop_web",
  "mobile_web",
  "tablet_web",
  "android",
  "ios",
  "api",
]);

export function resolveDeviceMeta(params: {
  deviceId?: string | null;
  deviceName?: string | null;
  platform?: string | null;
  userAgent?: string | null;
}): { deviceId: string | null; deviceName: string; platform: string } {
  const cleanId = params.deviceId ? String(params.deviceId).trim().slice(0, 120) || null : null;
  const ua = String(params.userAgent || "");
  const uaLower = ua.toLowerCase();

  let rawPlatform = params.platform ? String(params.platform).trim().toLowerCase().slice(0, 40) : "";
  if (!ALLOWED_PLATFORMS.has(rawPlatform)) {
    if (
      uaLower.includes("expo") ||
      uaLower.includes("reactnative") ||
      uaLower.includes("okhttp") ||
      uaLower.includes("selam-mobile-android")
    ) {
      rawPlatform = "android";
    } else if (uaLower.includes("cfnetwork") || uaLower.includes("selam-mobile-ios")) {
      rawPlatform = "ios";
    } else if (/ipad|tablet/.test(uaLower)) {
      rawPlatform = "tablet_web";
    } else if (/android|iphone|ipod|mobile/.test(uaLower)) {
      rawPlatform = "mobile_web";
    } else {
      rawPlatform = "desktop_web";
    }
  }

  let deviceName = params.deviceName ? String(params.deviceName).trim().slice(0, 160) : "";
  if (!deviceName) {
    if (rawPlatform === "android") {
      deviceName = "Android Mobile App";
    } else if (rawPlatform === "ios") {
      deviceName = "iOS Mobile App";
    } else {
      let browser = "Web Browser";
      if (uaLower.includes("edg/")) browser = "Edge";
      else if (uaLower.includes("chrome/") || uaLower.includes("crios/")) browser = "Chrome";
      else if (uaLower.includes("firefox/") || uaLower.includes("fxios/")) browser = "Firefox";
      else if (uaLower.includes("safari/")) browser = "Safari";

      let osLabel = rawPlatform === "mobile_web" ? "Mobile" : "Desktop";
      if (uaLower.includes("windows")) osLabel = "Windows";
      else if (uaLower.includes("android")) osLabel = "Android";
      else if (uaLower.includes("iphone") || uaLower.includes("ipad")) osLabel = "iOS";
      else if (uaLower.includes("mac os") || uaLower.includes("macintosh")) osLabel = "macOS";
      else if (uaLower.includes("linux")) osLabel = "Linux";

      deviceName = `${browser} on ${osLabel}`;
    }
  }

  return { deviceId: cleanId, deviceName, platform: rawPlatform };
}
