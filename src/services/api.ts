import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import {
  AuthUser,
  LoginSuccessResponse,
  MfaChallengeResponse,
  MfaEnableResponse,
  MfaSetupResponse,
  MfaStatusResponse,
  PasskeyCredentialItem,
  PublicSystemInfo,
  SessionItem,
  SuperAdminSecurityOverview,
} from "../types/api";

export const STRICT_PASSWORD_REGEX = /^[a-z]{8,12}$/;
export const STRICT_PASSWORD_ERROR =
  "Password must contain 8–12 lowercase English letters only (a–z), without spaces, numbers, uppercase letters or symbols.";

export function isStrictLowercasePassword(pw: string): boolean {
  return STRICT_PASSWORD_REGEX.test(pw);
}

function resolveApiBase(): string {
  const raw = (import.meta.env?.VITE_API_BASE_URL || "").trim().replace(/\/+$/, "");
  if (!raw) return "/api/v1";
  const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(raw);
  if (typeof window !== "undefined" && isLoopback) {
    // Route browser loopback traffic through same-origin Vite/Nginx /api/v1 proxy to avoid localhost/127.0.0.1 CORS and cookie mismatches
    return "/api/v1";
  }
  return raw.endsWith("/api/v1") ? raw : `${raw}/api/v1`;
}

const API_BASE = resolveApiBase();
const REQUEST_CREDENTIALS: RequestCredentials = API_BASE.startsWith("http")
  ? "include"
  : "same-origin";

// Tokens remain strictly in JS memory (never localStorage or sessionStorage)
let accessToken: string | null = null;
let refreshToken: string | null = null;

export function setSessionTokens(access: string | null, refresh: string | null): void {
  accessToken = access;
  refreshToken = refresh;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function getRefreshToken(): string | null {
  return refreshToken;
}

export class ApiError extends Error {
  status: number;
  isDatabaseError: boolean;
  constructor(message: string, status: number, isDatabaseError = false) {
    super(message);
    this.status = status;
    this.isDatabaseError = isDatabaseError;
  }
}

async function tryRefreshAccessToken(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      credentials: REQUEST_CREDENTIALS,
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify(refreshToken ? { refresh_token: refreshToken } : {}),
    });
    if (!res.ok) {
      setSessionTokens(null, null);
      return false;
    }
    const text = await res.text();
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (!ct.includes("application/json") || text.trim().startsWith("<")) {
      setSessionTokens(null, null);
      return false;
    }
    const data = JSON.parse(text);
    setSessionTokens(data.access_token, data.refresh_token);
    return true;
  } catch {
    return false;
  }
}

export async function restoreSessionRequest(): Promise<AuthUser | null> {
  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      credentials: REQUEST_CREDENTIALS,
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      return null;
    }
    const text = await res.text();
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (!ct.includes("application/json") || text.trim().startsWith("<")) {
      return null;
    }
    const data = JSON.parse(text);
    if (!data?.access_token || !data?.user) {
      return null;
    }
    setSessionTokens(data.access_token, data.refresh_token || null);
    return data.user as AuthUser;
  } catch {
    return null;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  retryOnAuth = true
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (!headers.has("X-Requested-With")) {
    headers.set("X-Requested-With", "XMLHttpRequest");
  }
  if (accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...options,
      credentials: options.credentials ?? REQUEST_CREDENTIALS,
      headers,
    });
  } catch {
    throw new ApiError("Service is temporarily unavailable. Please try again.", 0);
  }

  if (res.status === 401 && retryOnAuth && refreshToken && !path.startsWith("/auth/")) {
    const refreshed = await tryRefreshAccessToken();
    if (refreshed) {
      return apiRequest<T>(path, options, false);
    }
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const rawText = await res.text();
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  const trimmed = rawText.trim();
  const isHtmlOrNonJson =
    trimmed.startsWith("<") ||
    trimmed.toLowerCase().startsWith("<!doctype") ||
    (trimmed.length > 0 && !contentType.includes("application/json"));

  let parsedBody: unknown = null;
  if (!isHtmlOrNonJson && trimmed.length > 0) {
    try {
      parsedBody = JSON.parse(trimmed);
    } catch {
      throw new ApiError("Service is temporarily unavailable. Please try again.", res.status || 503);
    }
  }

  if (!res.ok) {
    if (res.status >= 500 || isHtmlOrNonJson) {
      const serverDetail =
        parsedBody &&
        typeof parsedBody === "object" &&
        typeof (parsedBody as { detail?: unknown }).detail === "string"
          ? (parsedBody as { detail: string }).detail
          : "";
      if (serverDetail.toLowerCase().includes("database")) {
        throw new ApiError(
          "Database connection is temporarily unavailable. Please try again later.",
          res.status,
          true
        );
      }
      throw new ApiError("Service is temporarily unavailable. Please try again.", res.status);
    }
    let detail = `Request could not be completed (${res.status}).`;
    if (parsedBody && typeof parsedBody === "object") {
      const obj = parsedBody as { detail?: unknown };
      if (typeof obj.detail === "string") {
        detail = obj.detail;
      } else if (Array.isArray(obj.detail) && obj.detail[0]?.msg) {
        detail = obj.detail.map((e: { msg: string }) => e.msg).join("; ");
      }
    }
    throw new ApiError(detail, res.status);
  }

  if (isHtmlOrNonJson) {
    throw new ApiError("Service is temporarily unavailable. Please try again.", 503);
  }

  return (parsedBody ?? {}) as T;
}

export async function downloadReportFile(path: string, filename: string): Promise<void> {
  const headers = new Headers();
  headers.set("X-Requested-With", "XMLHttpRequest");
  if (accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: REQUEST_CREDENTIALS,
    headers,
  });
  if (!res.ok) {
    throw new ApiError(`Export failed (${res.status})`, res.status);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const DEVICE_ID_STORAGE_KEY = "selam_device_id";

export function getWebDeviceMeta(): {
  device_id: string;
  device_name: string;
  platform: "desktop_web" | "mobile_web" | "tablet_web";
} {
  if (typeof window === "undefined") {
    return {
      device_id: "web-ssr-client",
      device_name: "Web Browser",
      platform: "desktop_web",
    };
  }
  let deviceId = "";
  try {
    deviceId = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY) || "";
    if (!deviceId || deviceId.length < 8) {
      deviceId =
        typeof window.crypto?.randomUUID === "function"
          ? `web-${window.crypto.randomUUID()}`
          : `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, deviceId);
    }
  } catch {
    deviceId = "web-browser-ephemeral";
  }

  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  const lower = ua.toLowerCase();
  const isTablet = /ipad|tablet|playbook|silk/i.test(lower);
  const isMobile = !isTablet && /iphone|ipod|android.*mobile|windows phone|blackberry|mobile/i.test(lower);
  const platform: "desktop_web" | "mobile_web" | "tablet_web" = isTablet
    ? "tablet_web"
    : isMobile
    ? "mobile_web"
    : "desktop_web";

  const browser = /edg/i.test(lower)
    ? "Edge"
    : /opr|opera/i.test(lower)
    ? "Opera"
    : /firefox|fxios/i.test(lower)
    ? "Firefox"
    : /chrome|crios/i.test(lower)
    ? "Chrome"
    : /safari/i.test(lower)
    ? "Safari"
    : "Web Browser";
  const os = /android/i.test(lower)
    ? "Android"
    : /iphone|ipad|ipod/i.test(lower)
    ? "iOS"
    : /windows/i.test(lower)
    ? "Windows"
    : /mac os x|macintosh/i.test(lower)
    ? "macOS"
    : /linux/i.test(lower)
    ? "Linux"
    : "Device";

  return {
    device_id: deviceId,
    device_name: `${browser} on ${os}`,
    platform,
  };
}

export async function loginRequest(
  username: string,
  password: string,
  portal: "staff" | "super_admin" = "staff"
): Promise<LoginSuccessResponse | MfaChallengeResponse> {
  const endpoint = portal === "super_admin" ? "/auth/super-admin/login" : "/auth/login";
  const devMeta = getWebDeviceMeta();
  const data = await apiRequest<LoginSuccessResponse | MfaChallengeResponse>(endpoint, {
    method: "POST",
    body: JSON.stringify({
      username,
      password,
      device_id: devMeta.device_id,
      device_name: devMeta.device_name,
      platform: devMeta.platform,
      portal,
    }),
  });
  if ("access_token" in data && data.access_token) {
    setSessionTokens(data.access_token, data.refresh_token);
  }
  return data;
}

export async function verifySuperAdminMfaRequest(
  mfaChallengeToken: string,
  code: string,
  useBackupCode = false
): Promise<LoginSuccessResponse> {
  const data = await apiRequest<LoginSuccessResponse>("/auth/super-admin/mfa/verify", {
    method: "POST",
    body: JSON.stringify({
      mfa_challenge_token: mfaChallengeToken,
      code,
      use_backup_code: useBackupCode,
    }),
  });
  setSessionTokens(data.access_token, data.refresh_token);
  return data;
}

export async function getSuperAdminMfaStatus(): Promise<MfaStatusResponse> {
  return apiRequest<MfaStatusResponse>("/auth/super-admin/mfa/status");
}

export async function setupSuperAdminMfa(): Promise<MfaSetupResponse> {
  return apiRequest<MfaSetupResponse>("/auth/super-admin/mfa/setup", {
    method: "POST",
  });
}

export async function enableSuperAdminMfa(totpCode: string): Promise<MfaEnableResponse> {
  return apiRequest<MfaEnableResponse>("/auth/super-admin/mfa/enable", {
    method: "POST",
    body: JSON.stringify({ totp_code: totpCode }),
  });
}

export async function disableSuperAdminMfa(
  currentPassword: string,
  code: string
): Promise<{ mfa_enabled: boolean; message: string }> {
  return apiRequest<{ mfa_enabled: boolean; message: string }>("/auth/super-admin/mfa/disable", {
    method: "POST",
    body: JSON.stringify({ current_password: currentPassword, code }),
  });
}

export async function superAdminSetupRequest(payload: {
  full_name: string;
  username: string;
  email?: string | null;
  phone_number?: string | null;
  password: string;
  confirm_password: string;
}): Promise<AuthUser> {
  return apiRequest<AuthUser>("/auth/super-admin/setup", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function registerSuperAdminWithInvitation(payload: {
  full_name: string;
  username: string;
  temporary_password: string;
  confirm_temporary_password: string;
  invitation_code: string;
}): Promise<AuthUser> {
  return apiRequest<AuthUser>("/auth/super-admin/register", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function requestPasswordRecovery(payload: {
  username: string;
  reason?: string;
}): Promise<{
  message: string;
  delivery_configured?: boolean;
  delivery_method?: string;
  request_status?: string;
}> {
  return apiRequest<{
    message: string;
    delivery_configured?: boolean;
    delivery_method?: string;
    request_status?: string;
  }>("/auth/password-recovery/request", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function confirmPasswordRecovery(payload: {
  username: string;
  recovery_code: string;
  new_password: string;
  confirm_password: string;
}): Promise<{ message: string }> {
  return apiRequest<{ message: string }>("/auth/password-recovery/confirm", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchPublicSystemInfo(): Promise<PublicSystemInfo | null> {
  try {
    return await apiRequest<PublicSystemInfo>("/organization/public-info", {}, false);
  } catch {
    return null;
  }
}

export async function getActiveSessions(): Promise<SessionItem[]> {
  return apiRequest<SessionItem[]>("/auth/sessions");
}

export async function revokeSession(
  sessionId: string
): Promise<{ message: string; revoked_session_id: string; is_current: boolean }> {
  return apiRequest<{ message: string; revoked_session_id: string; is_current: boolean }>(
    `/auth/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" }
  );
}

export async function revokeAllOtherSessions(): Promise<{
  message: string;
  revoked_count: number;
}> {
  return apiRequest<{ message: string; revoked_count: number }>("/auth/sessions/revoke-others", {
    method: "POST",
  });
}

export async function getSuperAdminSecurityOverview(): Promise<SuperAdminSecurityOverview> {
  return apiRequest<SuperAdminSecurityOverview>("/auth/super-admin/security-overview");
}

export function isWebAuthnSupported(): boolean {
  try {
    return typeof window !== "undefined" && browserSupportsWebAuthn();
  } catch {
    return false;
  }
}

export async function listSuperAdminPasskeys(): Promise<PasskeyCredentialItem[]> {
  return apiRequest<PasskeyCredentialItem[]>("/auth/webauthn/credentials");
}

export async function registerSuperAdminPasskey(deviceName?: string): Promise<PasskeyCredentialItem> {
  if (!isWebAuthnSupported()) {
    throw new Error("Passkeys / WebAuthn are not supported in this browser or context.");
  }
  const { options } = await apiRequest<{
    options: PublicKeyCredentialCreationOptionsJSON;
    rp_id: string;
  }>("/auth/webauthn/register/options", {
    method: "POST",
    body: JSON.stringify({}),
  });

  let credential;
  try {
    credential = await startRegistration({ optionsJSON: options });
  } catch (err) {
    if (err instanceof Error && err.name === "NotAllowedError") {
      throw new Error("Passkey setup was cancelled or timed out on your device.");
    }
    throw new Error(err instanceof Error ? err.message : "Could not complete device passkey setup.");
  }

  return apiRequest<PasskeyCredentialItem>("/auth/webauthn/register/verify", {
    method: "POST",
    body: JSON.stringify({
      credential,
      device_name: deviceName?.trim() || undefined,
    }),
  });
}

export async function revokeSuperAdminPasskey(
  credentialRecordId: string
): Promise<{ id: string; message: string }> {
  return apiRequest<{ id: string; message: string }>(
    `/auth/webauthn/credentials/${encodeURIComponent(credentialRecordId)}`,
    { method: "DELETE" }
  );
}

export async function loginWithSuperAdminPasskey(username: string): Promise<LoginSuccessResponse> {
  if (!isWebAuthnSupported()) {
    throw new Error("Passkey sign-in is not supported in this browser or context.");
  }
  const { options, username: canonicalUsername } = await apiRequest<{
    options: PublicKeyCredentialRequestOptionsJSON;
    username: string;
  }>(
    "/auth/webauthn/login/options",
    {
      method: "POST",
      body: JSON.stringify({ username }),
    },
    false
  );

  let credential;
  try {
    credential = await startAuthentication({ optionsJSON: options });
  } catch (err) {
    if (err instanceof Error && err.name === "NotAllowedError") {
      throw new Error("Passkey sign-in was cancelled or timed out on your device.");
    }
    throw new Error(err instanceof Error ? err.message : "Device passkey verification failed.");
  }

  const devMeta = getWebDeviceMeta();
  const data = await apiRequest<LoginSuccessResponse>(
    "/auth/webauthn/login/verify",
    {
      method: "POST",
      body: JSON.stringify({
        username: canonicalUsername || username,
        credential,
        device_id: devMeta.device_id,
        device_name: devMeta.device_name,
        platform: devMeta.platform,
      }),
    },
    false
  );
  setSessionTokens(data.access_token, data.refresh_token);
  return data;
}

export async function logoutRequest(allDevices = false): Promise<void> {
  await apiRequest<{ message?: string }>(
    "/auth/logout",
    {
      method: "POST",
      body: JSON.stringify({
        refresh_token: refreshToken,
        all_devices: allDevices,
      }),
    },
    false
  );
  setSessionTokens(null, null);
}


