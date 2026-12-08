export type MobilePlatform = "android" | "ios" | "mobile_web";

export interface AuthUser {
  id: string;
  full_name: string;
  username: string;
  email: string | null;
  phone_number: string | null;
  role_id: string;
  role_name: string;
  is_active: boolean;
  is_super_admin: boolean;
  must_change_password: boolean;
  permissions: string[];
  last_login_at: string | null;
  last_password_change_at?: string | null;
  created_at: string;
}

export interface BootstrapStatusResponse {
  super_admin_initialized: boolean;
  initial_setup_completed: boolean;
  setup_open: boolean;
  requires_invitation: boolean;
}

export interface LoginSuccessResponse {
  access_token: string;
  refresh_token: string;
  token_type?: string;
  expires_in?: number;
  user: AuthUser;
}

export interface MfaChallengeResponse {
  mfa_required: true;
  mfa_challenge_token: string;
  mfa_methods: string[];
  expires_in: number;
  username: string;
}

export interface SessionItem {
  session_id: string;
  device_id: string | null;
  device_name: string;
  platform: string;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
  last_active_at: string;
  expires_at: string;
  revoked_at: string | null;
  status: "active" | "revoked" | "expired" | string;
  is_current: boolean;
}

export interface SecurityAuditEntry {
  id: string;
  action: string;
  description: string;
  workstation: string | null;
  ip_address: string | null;
  user_agent: string | null;
  severity: string;
  created_at: string;
}

export interface SuperAdminSecurityOverview {
  account: {
    id: string;
    full_name: string;
    username: string;
    role_name: string;
    is_active: boolean;
    is_initial_super_admin: boolean;
    created_at: string;
    last_login_at: string | null;
    last_password_change_at: string | null;
  };
  mfa: {
    mfa_enabled: boolean;
    enrolled_at: string | null;
    last_verified_at: string | null;
    backup_codes_remaining: number;
  };
  password_policy: {
    rule_summary: string;
    max_login_attempts: number;
    lockout_minutes: number;
  };
  active_sessions: SessionItem[];
  recent_successful_logins: SecurityAuditEntry[];
  recent_failed_logins: SecurityAuditEntry[];
  password_change_history: SecurityAuditEntry[];
  security_alerts: SecurityAuditEntry[];
}
