import {
  AuthUser,
  BootstrapStatusResponse,
  LoginSuccessResponse,
  MfaChallengeResponse,
  MobilePlatform,
  SessionItem,
  SuperAdminSecurityOverview,
} from "../types/auth";
import { SecureTokenStorage } from "../storage/secureTokenStorage";

export const STRICT_PASSWORD_REGEX = /^[a-z]{8,12}$/;
export const STRICT_PASSWORD_HINT =
  "Password must contain 8–12 lowercase English letters only (a–z), without spaces, numbers, uppercase letters or symbols.";
export const PASSWORD_TOO_SHORT_ERROR = "Password must contain at least 8 lowercase letters.";
export const PASSWORD_TOO_LONG_ERROR = "Password must not exceed 12 lowercase letters.";
export const PASSWORD_INVALID_CHARS_ERROR = "Use lowercase English letters (a–z) only.";

export function validateStrictLowercasePassword(pw: string): string | null {
  if (typeof pw !== "string" || pw.length === 0) {
    return PASSWORD_TOO_SHORT_ERROR;
  }
  if (/[^a-z]/.test(pw)) {
    return PASSWORD_INVALID_CHARS_ERROR;
  }
  if (pw.length < 8) {
    return PASSWORD_TOO_SHORT_ERROR;
  }
  if (pw.length > 12) {
    return PASSWORD_TOO_LONG_ERROR;
  }
  return null;
}

export function normalizeApiBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return "http://10.0.2.2:3000/api/v1";
  }
  return trimmed.endsWith("/api/v1") ? trimmed : `${trimmed}/api/v1`;
}

export class MobileApiError extends Error {
  status: number;
  kind: "network" | "timeout" | "auth" | "validation" | "server";

  constructor(
    message: string,
    status: number,
    kind: "network" | "timeout" | "auth" | "validation" | "server"
  ) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

export interface MobileAuthClientOptions {
  storage: SecureTokenStorage;
  defaultBaseUrl?: string;
  platform?: MobilePlatform;
  deviceName?: string;
  timeoutMs?: number;
  onSessionExpired?: () => void;
}

export class MobileAuthClient {
  private readonly storage: SecureTokenStorage;
  private baseUrl: string;
  private readonly platform: MobilePlatform;
  private readonly deviceName: string;
  private readonly timeoutMs: number;
  private readonly onSessionExpired?: () => void;
  private refreshPromise: Promise<LoginSuccessResponse | null> | null = null;

  constructor(options: MobileAuthClientOptions) {
    this.storage = options.storage;
    const envBase =
      typeof process !== "undefined" && process.env?.EXPO_PUBLIC_API_BASE_URL
        ? process.env.EXPO_PUBLIC_API_BASE_URL
        : "http://10.0.2.2:3000/api/v1";
    this.baseUrl = normalizeApiBaseUrl(options.defaultBaseUrl || envBase);
    this.platform = options.platform || "android";
    this.deviceName =
      options.deviceName ||
      (this.platform === "ios"
        ? "iOS Mobile App"
        : this.platform === "android"
        ? "Android Mobile App"
        : "Mobile Web Browser");
    this.timeoutMs = options.timeoutMs ?? 12000;
    this.onSessionExpired = options.onSessionExpired;
  }

  async init(): Promise<string> {
    const saved = await this.storage.getServerUrl();
    if (saved) {
      this.baseUrl = normalizeApiBaseUrl(saved);
    }
    return this.baseUrl;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  async setBaseUrl(rawUrl: string): Promise<string> {
    const normalized = normalizeApiBaseUrl(rawUrl);
    this.baseUrl = normalized;
    await this.storage.setServerUrl(normalized);
    return normalized;
  }

  async request<T>(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      retryOnAuth?: boolean;
      skipAuth?: boolean;
    } = {}
  ): Promise<T> {
    const {
      method = "GET",
      body,
      headers: customHeaders = {},
      retryOnAuth = true,
      skipAuth = false,
    } = options;

    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
      ...customHeaders,
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (!skipAuth) {
      const token = await this.storage.getAccessToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const isTimeout = err instanceof Error && err.name === "AbortError";
      throw new MobileApiError(
        isTimeout
          ? "Request timed out reaching the central server. Check network speed and tap Retry."
          : "Unable to reach the central server. Verify Server URL, Wi-Fi, or VPN and tap Retry.",
        0,
        isTimeout ? "timeout" : "network"
      );
    }
    clearTimeout(timer);

    if (res.status === 401 && retryOnAuth && !skipAuth && !path.startsWith("/auth/")) {
      const refreshed = await this.refreshSession();
      if (refreshed) {
        return this.request<T>(path, {
          method,
          body,
          headers: customHeaders,
          retryOnAuth: false,
          skipAuth: false,
        });
      }
    }

    if (res.status === 204) {
      return undefined as T;
    }

    const rawText = await res.text();
    let parsed: unknown = null;
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new MobileApiError(
          "Central server returned an unexpected response.",
          res.status || 502,
          "server"
        );
      }
    }

    if (!res.ok) {
      const detail =
        parsed &&
        typeof parsed === "object" &&
        typeof (parsed as { detail?: unknown }).detail === "string"
          ? (parsed as { detail: string }).detail
          : `Request failed (${res.status}).`;
      const kind =
        res.status === 401 || res.status === 403
          ? "auth"
          : res.status >= 500
          ? "server"
          : "validation";
      throw new MobileApiError(detail, res.status, kind);
    }

    return (parsed ?? {}) as T;
  }

  async checkHealth(): Promise<{ status: string; database: string; super_admin_initialized?: boolean }> {
    return this.request("/health", { skipAuth: true, retryOnAuth: false });
  }

  async getBootstrapStatus(): Promise<BootstrapStatusResponse> {
    return this.request<BootstrapStatusResponse>("/auth/bootstrap-status", {
      skipAuth: true,
      retryOnAuth: false,
    });
  }

  async login(
    username: string,
    password: string,
    portal: "super_admin" | "staff" = "super_admin"
  ): Promise<LoginSuccessResponse | MfaChallengeResponse> {
    const endpoint = portal === "super_admin" ? "/auth/super-admin/login" : "/auth/login";
    const deviceId = await this.storage.getOrCreateDeviceId(this.platform);
    const data = await this.request<LoginSuccessResponse | MfaChallengeResponse>(endpoint, {
      method: "POST",
      skipAuth: true,
      retryOnAuth: false,
      body: {
        username,
        password,
        device_id: deviceId,
        device_name: this.deviceName,
        platform: this.platform,
        portal,
      },
    });
    if ("access_token" in data && data.access_token) {
      await this.storage.saveTokens(data.access_token, data.refresh_token);
    }
    return data;
  }

  async verifySuperAdminMfa(
    mfaChallengeToken: string,
    code: string,
    useBackupCode = false
  ): Promise<LoginSuccessResponse> {
    const data = await this.request<LoginSuccessResponse>("/auth/super-admin/mfa/verify", {
      method: "POST",
      skipAuth: true,
      retryOnAuth: false,
      body: {
        mfa_challenge_token: mfaChallengeToken,
        code,
        use_backup_code: useBackupCode,
      },
    });
    await this.storage.saveTokens(data.access_token, data.refresh_token);
    return data;
  }

  async refreshSession(): Promise<LoginSuccessResponse | null> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    this.refreshPromise = (async () => {
      const refreshToken = await this.storage.getRefreshToken();
      if (!refreshToken) {
        return null;
      }
      try {
        const data = await this.request<LoginSuccessResponse>("/auth/refresh", {
          method: "POST",
          skipAuth: true,
          retryOnAuth: false,
          body: { refresh_token: refreshToken },
        });
        if (data?.access_token && data?.refresh_token) {
          await this.storage.saveTokens(data.access_token, data.refresh_token);
          return data;
        }
        await this.storage.clearTokens();
        this.onSessionExpired?.();
        return null;
      } catch (err) {
        if (err instanceof MobileApiError && (err.status === 401 || err.status === 403)) {
          await this.storage.clearTokens();
          this.onSessionExpired?.();
          return null;
        }
        throw err;
      } finally {
        this.refreshPromise = null;
      }
    })();
    return this.refreshPromise;
  }

  async restoreLaunchSession(): Promise<{
    user: AuthUser | null;
    networkError: string | null;
  }> {
    const existingRefresh = await this.storage.getRefreshToken();
    const existingAccess = await this.storage.getAccessToken();
    if (!existingRefresh && !existingAccess) {
      return { user: null, networkError: null };
    }
    try {
      const refreshed = await this.refreshSession();
      if (refreshed?.user) {
        return { user: refreshed.user, networkError: null };
      }
      const user = await this.getMe();
      return { user, networkError: null };
    } catch (err) {
      if (err instanceof MobileApiError && (err.kind === "network" || err.kind === "timeout")) {
        return { user: null, networkError: err.message };
      }
      await this.storage.clearTokens();
      return { user: null, networkError: null };
    }
  }

  async getMe(): Promise<AuthUser> {
    return this.request<AuthUser>("/auth/me");
  }

  async getSessions(): Promise<SessionItem[]> {
    return this.request<SessionItem[]>("/auth/sessions");
  }

  async revokeSession(
    sessionId: string
  ): Promise<{ message: string; revoked_session_id: string; is_current: boolean }> {
    const res = await this.request<{
      message: string;
      revoked_session_id: string;
      is_current: boolean;
    }>(`/auth/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
    if (res.is_current) {
      await this.storage.clearTokens();
    }
    return res;
  }

  async revokeAllOtherSessions(): Promise<{ message: string; revoked_count: number }> {
    return this.request<{ message: string; revoked_count: number }>("/auth/sessions/revoke-others", {
      method: "POST",
    });
  }

  async getSuperAdminSecurityOverview(): Promise<SuperAdminSecurityOverview> {
    return this.request<SuperAdminSecurityOverview>("/auth/super-admin/security-overview");
  }

  async changePassword(payload: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
    isSuperAdmin?: boolean;
  }): Promise<{ message: string }> {
    const validationErr = validateStrictLowercasePassword(payload.newPassword);
    if (validationErr) {
      throw new MobileApiError(validationErr, 422, "validation");
    }
    if (payload.newPassword !== payload.confirmPassword) {
      throw new MobileApiError(
        "New password and confirmation password do not match.",
        400,
        "validation"
      );
    }
    const endpoint = payload.isSuperAdmin
      ? "/auth/super-admin/change-password"
      : "/auth/change-password";
    const res = await this.request<{ message: string }>(endpoint, {
      method: "POST",
      body: {
        current_password: payload.currentPassword,
        new_password: payload.newPassword,
        confirm_password: payload.confirmPassword,
      },
    });
    await this.storage.clearTokens();
    return res;
  }

  async requestPasswordRecovery(username: string, reason?: string): Promise<{ message: string }> {
    return this.request<{ message: string }>("/auth/password-recovery/request", {
      method: "POST",
      skipAuth: true,
      retryOnAuth: false,
      body: { username, reason },
    });
  }

  async confirmPasswordRecovery(payload: {
    username: string;
    recoveryCode: string;
    newPassword: string;
    confirmPassword: string;
  }): Promise<{ message: string }> {
    const validationErr = validateStrictLowercasePassword(payload.newPassword);
    if (validationErr) {
      throw new MobileApiError(validationErr, 422, "validation");
    }
    if (payload.newPassword !== payload.confirmPassword) {
      throw new MobileApiError(
        "New password and confirmation password do not match.",
        400,
        "validation"
      );
    }
    return this.request<{ message: string }>("/auth/password-recovery/confirm", {
      method: "POST",
      skipAuth: true,
      retryOnAuth: false,
      body: {
        username: payload.username,
        recovery_code: payload.recoveryCode,
        new_password: payload.newPassword,
        confirm_password: payload.confirmPassword,
      },
    });
  }

  async logout(allDevices = false): Promise<void> {
    const refreshToken = await this.storage.getRefreshToken();
    try {
      await this.request<{ message?: string }>("/auth/logout", {
        method: "POST",
        retryOnAuth: false,
        body: {
          refresh_token: refreshToken,
          all_devices: allDevices,
        },
      });
    } finally {
      await this.storage.clearTokens();
    }
  }
}
