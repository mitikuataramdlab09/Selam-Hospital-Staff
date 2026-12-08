import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Fingerprint,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  Users,
} from "lucide-react";
import {
  apiRequest,
  disableSuperAdminMfa,
  enableSuperAdminMfa,
  getActiveSessions,
  getSuperAdminMfaStatus,
  isStrictLowercasePassword,
  isWebAuthnSupported,
  listSuperAdminPasskeys,
  registerSuperAdminPasskey,
  revokeAllOtherSessions,
  revokeSession,
  revokeSuperAdminPasskey,
  setupSuperAdminMfa,
  STRICT_PASSWORD_ERROR,
} from "../services/api";
import {
  AuthUser,
  MfaSetupResponse,
  MfaStatusResponse,
  PasskeyCredentialItem,
  SecurityPoliciesResponse,
  SessionItem,
  SuperAdminOverview,
} from "../types/api";
import { LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";

export const SuperAdminDashboardView: React.FC<{
  lang: LanguageCode;
  currentUser: AuthUser;
  onNavigate: (view: string) => void;
}> = ({ lang, currentUser, onNavigate }) => {
  const t = translations[lang];
  const [overview, setOverview] = useState<SuperAdminOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!currentUser.is_super_admin) {
      setError("Access denied. Super Admin privileges required.");
      setLoading(false);
      return;
    }
    setLoading(true);
    apiRequest<SuperAdminOverview>("/auth/super-admin/overview")
      .then(setOverview)
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load Super Admin overview."))
      .finally(() => setLoading(false));
  }, [currentUser.is_super_admin]);

  if (!currentUser.is_super_admin) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-sm text-[#DC2626] flex items-center gap-3">
        <ShieldAlert className="w-5 h-5 shrink-0" />
        <span>Access restricted strictly to the Super Administrator account.</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navSuperAdminConsole}</h2>
          <p className="text-sm text-slate-500 mt-1">
            {lang === "am"
              ? "የዋና ሱፐር አድሚን የሥርዓት ቁጥጥር፣ የመለያ ደህንነት እና የፋይናንስ ህጎች ማዕከል።"
              : "Dedicated institutional governance, account lockout monitoring, and security policy console."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => onNavigate("super_admin_pin")}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#173b69] rounded-lg"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {t.navSuperAdminPin}
          </button>
          <button
            onClick={() => onNavigate("owner_dashboard")}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
          >
            {t.navOwnerDashboard}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-[#DC2626]">{error}</div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">{t.loading}</div>
      ) : overview ? (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Total Accounts</p>
              <p className="text-2xl font-bold text-slate-900 mt-2 tabular-nums">{overview.total_users}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Locked Accounts</p>
              <p className={`text-2xl font-bold mt-2 tabular-nums ${overview.locked_users > 0 ? "text-[#DC2626]" : "text-slate-900"}`}>
                {overview.locked_users}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Open Fraud Alerts</p>
              <p className={`text-2xl font-bold mt-2 tabular-nums ${overview.open_security_alerts > 0 ? "text-[#D97706]" : "text-slate-900"}`}>
                {overview.open_security_alerts}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Failed SMS Outbox</p>
              <p className={`text-2xl font-bold mt-2 tabular-nums ${overview.failed_sms_count > 0 ? "text-[#DC2626]" : "text-slate-900"}`}>
                {overview.failed_sms_count}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">High/Critical Audits</p>
              <p className="text-2xl font-bold text-slate-900 mt-2 tabular-nums">
                {overview.high_severity_audit_events}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <button
              onClick={() => onNavigate("users")}
              className="text-left bg-white border border-slate-200 hover:border-[#0D9488] rounded-xl p-5 transition-colors"
            >
              <Users className="w-5 h-5 text-[#0D9488] mb-3" />
              <h3 className="text-sm font-semibold text-slate-900">{t.navUsers} & {t.navRoles}</h3>
              <p className="text-xs text-slate-500 mt-1">
                Provision staff, General Admin, Manager, Cashier, and Accountant roles with strict RBAC isolation.
              </p>
            </button>
            <button
              onClick={() => onNavigate("security_policies")}
              className="text-left bg-white border border-slate-200 hover:border-[#0D9488] rounded-xl p-5 transition-colors"
            >
              <Sliders className="w-5 h-5 text-[#0D9488] mb-3" />
              <h3 className="text-sm font-semibold text-slate-900">{t.navSecurityPolicies}</h3>
              <p className="text-xs text-slate-500 mt-1">
                Configure discount caps, refund approval rules, daily sales milestones, and cash shortage thresholds.
              </p>
            </button>
            <button
              onClick={() => onNavigate("super_admin_pin")}
              className="text-left bg-white border border-slate-200 hover:border-[#0D9488] rounded-xl p-5 transition-colors"
            >
              <ShieldCheck className="w-5 h-5 text-[#0D9488] mb-3" />
              <h3 className="text-sm font-semibold text-slate-900">{t.navSuperAdminPin}</h3>
              <p className="text-xs text-slate-500 mt-1">
                Update your Super Admin security password (8–12 lowercase letters a–z) and manage Two-Factor Authentication.
              </p>
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
};

export const SuperAdminPinChangeView: React.FC<{
  lang: LanguageCode;
  currentUser: AuthUser;
  onPasswordChanged: () => void;
  onCurrentSessionRevoked?: () => void;
  onCancel?: () => void;
}> = ({ lang, currentUser, onPasswordChanged, onCurrentSessionRevoked, onCancel }) => {
  const t = translations[lang];
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Two-Factor Authentication (TOTP MFA) state
  const [mfaStatus, setMfaStatus] = useState<MfaStatusResponse | null>(null);
  const [mfaLoading, setMfaLoading] = useState(true);
  const [mfaSetupData, setMfaSetupData] = useState<MfaSetupResponse | null>(null);
  const [mfaTotpCode, setMfaTotpCode] = useState("");
  const [mfaBackupCodes, setMfaBackupCodes] = useState<string[] | null>(null);
  const [mfaDisablePassword, setMfaDisablePassword] = useState("");
  const [mfaDisableCode, setMfaDisableCode] = useState("");
  const [mfaSaving, setMfaSaving] = useState(false);
  const [mfaMsg, setMfaMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // WebAuthn / Passkeys state
  const webAuthnSupported = isWebAuthnSupported();
  const [passkeys, setPasskeys] = useState<PasskeyCredentialItem[]>([]);
  const [passkeysLoading, setPasskeysLoading] = useState(true);
  const [passkeyDeviceName, setPasskeyDeviceName] = useState("");
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyMsg, setPasskeyMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Active device sessions state
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsBusy, setSessionsBusy] = useState(false);
  const [sessionsMsg, setSessionsMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadMfaStatus = async () => {
    setMfaLoading(true);
    try {
      setMfaStatus(await getSuperAdminMfaStatus());
    } catch {
      setMfaStatus(null);
    } finally {
      setMfaLoading(false);
    }
  };

  const loadPasskeys = async () => {
    setPasskeysLoading(true);
    try {
      setPasskeys(await listSuperAdminPasskeys());
    } catch {
      setPasskeys([]);
    } finally {
      setPasskeysLoading(false);
    }
  };

  const loadSessions = async () => {
    setSessionsLoading(true);
    try {
      setSessions(await getActiveSessions());
    } catch {
      setSessions([]);
    } finally {
      setSessionsLoading(false);
    }
  };

  useEffect(() => {
    if (currentUser.is_super_admin && !currentUser.must_change_password) {
      void loadMfaStatus();
      void loadPasskeys();
      void loadSessions();
    }
  }, [currentUser.is_super_admin, currentUser.must_change_password]);

  if (!currentUser.is_super_admin) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-sm text-[#DC2626]">
        Forbidden: Only the Super Admin can access this security password control.
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!isStrictLowercasePassword(newPassword)) {
      setError(STRICT_PASSWORD_ERROR);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation do not match.");
      return;
    }
    setSaving(true);
    try {
      await apiRequest("/auth/super-admin/change-password", {
        method: "POST",
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
          confirm_password: confirmPassword,
        }),
      });
      onPasswordChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update password.");
    } finally {
      setSaving(false);
    }
  };

  const handleStartMfaSetup = async () => {
    setMfaMsg(null);
    setMfaBackupCodes(null);
    setMfaSaving(true);
    try {
      const setup = await setupSuperAdminMfa();
      setMfaSetupData(setup);
      setMfaTotpCode("");
    } catch (err) {
      setMfaMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to initiate MFA setup." });
    } finally {
      setMfaSaving(false);
    }
  };

  const handleEnableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setMfaMsg(null);
    setMfaSaving(true);
    try {
      const res = await enableSuperAdminMfa(mfaTotpCode.trim());
      setMfaBackupCodes(res.backup_codes);
      setMfaSetupData(null);
      setMfaTotpCode("");
      setMfaMsg({ type: "ok", text: res.message });
      await loadMfaStatus();
    } catch (err) {
      setMfaMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to enable MFA." });
    } finally {
      setMfaSaving(false);
    }
  };

  const handleDisableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setMfaMsg(null);
    setMfaSaving(true);
    try {
      const res = await disableSuperAdminMfa(mfaDisablePassword, mfaDisableCode.trim());
      setMfaDisablePassword("");
      setMfaDisableCode("");
      setMfaBackupCodes(null);
      setMfaMsg({ type: "ok", text: res.message });
      await loadMfaStatus();
    } catch (err) {
      setMfaMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to disable MFA." });
    } finally {
      setMfaSaving(false);
    }
  };

  const handleRegisterPasskey = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasskeyMsg(null);
    setPasskeyBusy(true);
    try {
      const created = await registerSuperAdminPasskey(passkeyDeviceName);
      setPasskeyDeviceName("");
      setPasskeyMsg({
        type: "ok",
        text: `Passkey '${created.device_name}' registered cleanly.`,
      });
      await loadPasskeys();
    } catch (err) {
      setPasskeyMsg({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to register passkey.",
      });
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleRevokePasskey = async (id: string) => {
    setPasskeyMsg(null);
    setPasskeyBusy(true);
    try {
      const res = await revokeSuperAdminPasskey(id);
      setPasskeyMsg({ type: "ok", text: res.message });
      await loadPasskeys();
    } catch (err) {
      setPasskeyMsg({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to revoke passkey.",
      });
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setSessionsMsg(null);
    setSessionsBusy(true);
    try {
      const res = await revokeSession(sessionId);
      if (res.is_current) {
        onCurrentSessionRevoked?.();
        return;
      }
      setSessionsMsg({ type: "ok", text: res.message });
      await loadSessions();
    } catch (err) {
      setSessionsMsg({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to revoke session.",
      });
    } finally {
      setSessionsBusy(false);
    }
  };

  const handleRevokeOthers = async () => {
    setSessionsMsg(null);
    setSessionsBusy(true);
    try {
      const res = await revokeAllOtherSessions();
      setSessionsMsg({ type: "ok", text: res.message });
      await loadSessions();
    } catch (err) {
      setSessionsMsg({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to revoke other sessions.",
      });
    } finally {
      setSessionsBusy(false);
    }
  };

  return (
    <div className="max-w-xl space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navSuperAdminPin}</h2>
        <p className="text-sm text-slate-500 mt-1">
          {lang === "am"
            ? "የሱፐር አድሚን የይለፍ ቃልዎን (8–12 ንዑስ የእንግሊዝኛ ፊደላት a–z) ይቀይሩ። ከተቀየረ በኋላ የቀድሞ ክፍለ-ጊዜዎች ይዘጋሉ።"
            : "Update your Super Admin security password (8–12 lowercase English letters a–z only). Prior active sessions are revoked upon update."}
        </p>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-[#DC2626] flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-700">Security Credentials</span>
          <button
            type="button"
            onClick={() => setShowPasswords((v) => !v)}
            className="text-xs font-medium text-[#0D9488] hover:underline"
          >
            {showPasswords ? "Hide passwords" : "Show passwords"}
          </button>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Current Password</label>
          <input
            type={showPasswords ? "text" : "password"}
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">New Password</label>
          <input
            type={showPasswords ? "text" : "password"}
            required
            maxLength={128}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="8–12 lowercase letters (a–z)"
            className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
          />
          <p className="text-[11px] text-slate-500 mt-1">{t.pinRuleHint}</p>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">{t.confirmPassword}</label>
          <input
            type={showPasswords ? "text" : "password"}
            required
            maxLength={128}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Re-enter new password"
            className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#173b69] rounded-lg disabled:opacity-50"
          >
            <Lock className="w-3.5 h-3.5" />
            {saving ? "Saving..." : "Save New Password"}
          </button>
          {onCancel && !currentUser.must_change_password && (
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg"
            >
              {t.cancel}
            </button>
          )}
        </div>
      </form>

      {!currentUser.must_change_password && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Two-Factor Authentication (Authenticator App)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Require a 6-digit TOTP authenticator code when signing into the Super Admin portal.
              </p>
            </div>
            {!mfaLoading && mfaStatus && (
              <span
                className={`px-2.5 py-1 rounded-md text-xs font-semibold border ${
                  mfaStatus.mfa_enabled
                    ? "bg-emerald-50 text-[#16A34A] border-emerald-200"
                    : "bg-slate-50 text-slate-600 border-slate-200"
                }`}
              >
                {mfaStatus.mfa_enabled ? "Enabled" : "Disabled"}
              </span>
            )}
          </div>

          {mfaMsg && (
            <div
              className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
                mfaMsg.type === "ok"
                  ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
                  : "bg-red-50 border-red-200 text-[#DC2626]"
              }`}
            >
              {mfaMsg.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
              <span>{mfaMsg.text}</span>
            </div>
          )}

          {mfaBackupCodes && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold">
                  Single-Use Backup Codes (save these now — shown only once):
                </p>
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(mfaBackupCodes.join("\n"))}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold bg-white border border-amber-300 rounded"
                >
                  <Copy className="w-3 h-3" />
                  Copy All
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono font-semibold">
                {mfaBackupCodes.map((c) => (
                  <div key={c} className="bg-white border border-amber-200 rounded px-2 py-1 text-center select-all">
                    {c}
                  </div>
                ))}
              </div>
            </div>
          )}

          {mfaLoading ? (
            <p className="text-xs text-slate-500">{t.loading}</p>
          ) : !mfaStatus?.mfa_enabled ? (
            !mfaSetupData ? (
              <button
                type="button"
                disabled={mfaSaving}
                onClick={handleStartMfaSetup}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0f766e] rounded-lg disabled:opacity-50"
              >
                <ShieldCheck className="w-4 h-4" />
                {mfaSaving ? "Preparing..." : "Enable Authenticator MFA"}
              </button>
            ) : (
              <form onSubmit={handleEnableMfa} className="space-y-3 border-t border-slate-100 pt-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1.5">
                  <p className="font-semibold text-slate-800">
                    1. Add this setup key to Google Authenticator, Microsoft Authenticator, or Authy:
                  </p>
                  <div className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded px-3 py-1.5 font-mono text-xs select-all">
                    <span>{mfaSetupData.secret}</span>
                    <button
                      type="button"
                      onClick={() => navigator.clipboard?.writeText(mfaSetupData.secret)}
                      className="text-[#0D9488] hover:underline font-sans font-semibold shrink-0"
                    >
                      Copy Key
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500 break-all font-mono">
                    {mfaSetupData.otpauth_uri}
                  </p>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    2. Enter the 6-digit code from your authenticator app
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={mfaTotpCode}
                    onChange={(e) => setMfaTotpCode(e.target.value)}
                    placeholder="123456"
                    className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={mfaSaving}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg disabled:opacity-50"
                  >
                    {mfaSaving ? "Verifying..." : "Verify & Enable MFA"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMfaSetupData(null);
                      setMfaTotpCode("");
                    }}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg"
                  >
                    {t.cancel}
                  </button>
                </div>
              </form>
            )
          ) : (
            <form onSubmit={handleDisableMfa} className="space-y-3 border-t border-slate-100 pt-3">
              <p className="text-xs text-slate-600">
                Backup codes remaining: <strong className="tabular-nums">{mfaStatus.backup_codes_remaining}</strong>
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Current Password</label>
                  <input
                    type="password"
                    required
                    value={mfaDisablePassword}
                    onChange={(e) => setMfaDisablePassword(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">6-Digit Code or Backup Code</label>
                  <input
                    type="text"
                    required
                    value={mfaDisableCode}
                    onChange={(e) => setMfaDisableCode(e.target.value)}
                    placeholder="123456 or ABCD-1234"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={mfaSaving}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#DC2626] hover:bg-red-700 rounded-lg disabled:opacity-50"
              >
                {mfaSaving ? "Disabling..." : "Disable Two-Factor Authentication"}
              </button>
            </form>
          )}
        </div>
      )}

      {!currentUser.must_change_password && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Fingerprint className="w-4 h-4 text-[#0D9488]" />
                {t.passkeysSectionTitle}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">{t.passkeysSectionDesc}</p>
            </div>
            <span
              className={`px-2.5 py-1 rounded-md text-xs font-semibold border shrink-0 ${
                passkeys.some((p) => !p.is_revoked)
                  ? "bg-emerald-50 text-[#16A34A] border-emerald-200"
                  : "bg-slate-50 text-slate-600 border-slate-200"
              }`}
            >
              {passkeys.filter((p) => !p.is_revoked).length} Active
            </span>
          </div>

          {!webAuthnSupported && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#D97706]" />
              <span>{t.passkeyUnsupportedHint}</span>
            </div>
          )}

          {passkeyMsg && (
            <div
              className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
                passkeyMsg.type === "ok"
                  ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
                  : "bg-red-50 border-red-200 text-[#DC2626]"
              }`}
            >
              {passkeyMsg.type === "ok" ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{passkeyMsg.text}</span>
            </div>
          )}

          <form onSubmit={handleRegisterPasskey} className="flex flex-col sm:flex-row gap-2.5">
            <div className="flex-1">
              <label htmlFor="passkey-device-name" className="sr-only">
                {t.passkeyNicknameLabel}
              </label>
              <input
                id="passkey-device-name"
                type="text"
                maxLength={100}
                value={passkeyDeviceName}
                onChange={(e) => setPasskeyDeviceName(e.target.value)}
                placeholder={t.passkeyNicknamePlaceholder}
                className="w-full px-3.5 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
            </div>
            <button
              type="submit"
              disabled={!webAuthnSupported || passkeyBusy}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#0D9488] rounded-lg transition-colors cursor-pointer disabled:bg-slate-400 disabled:cursor-not-allowed shrink-0"
            >
              <Fingerprint className="w-4 h-4" />
              {passkeyBusy ? t.passkeyRegistering : t.passkeyRegisterBtn}
            </button>
          </form>

          {passkeysLoading ? (
            <p className="text-xs text-slate-500">{t.loading}</p>
          ) : passkeys.length === 0 ? (
            <p className="text-xs text-slate-500">{t.passkeyEmptyState}</p>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
              {passkeys.map((pk) => (
                <div key={pk.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-slate-900 truncate">{pk.device_name}</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                          pk.is_revoked
                            ? "bg-slate-100 text-slate-500 border-slate-200"
                            : "bg-emerald-50 text-[#16A34A] border-emerald-200"
                        }`}
                      >
                        {pk.is_revoked ? "Revoked" : pk.credential_device_type === "multiDevice" ? "Synced Passkey" : "Device Key"}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Registered {new Date(pk.created_at).toLocaleDateString()}
                      {pk.last_used_at ? ` · Last used ${new Date(pk.last_used_at).toLocaleString()}` : " · Not used yet"}
                    </p>
                  </div>
                  {!pk.is_revoked && (
                    <button
                      type="button"
                      disabled={passkeyBusy}
                      onClick={() => void handleRevokePasskey(pk.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-[#DC2626] bg-red-50 hover:bg-red-100 border border-red-200 rounded-md shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {t.passkeyRevokeBtn}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {!currentUser.must_change_password && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Laptop className="w-4 h-4 text-[#0D9488]" />
                {t.activeSessionsTitle}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">{t.activeSessionsDesc}</p>
            </div>
            {sessions.some((s) => s.status === "active" && !s.is_current) && (
              <button
                type="button"
                disabled={sessionsBusy}
                onClick={() => void handleRevokeOthers()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0F294A] bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5" />
                {t.revokeOtherSessionsBtn}
              </button>
            )}
          </div>

          {sessionsMsg && (
            <div
              className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
                sessionsMsg.type === "ok"
                  ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
                  : "bg-red-50 border-red-200 text-[#DC2626]"
              }`}
            >
              {sessionsMsg.type === "ok" ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{sessionsMsg.text}</span>
            </div>
          )}

          {sessionsLoading ? (
            <p className="text-xs text-slate-500">{t.loading}</p>
          ) : sessions.length === 0 ? (
            <p className="text-xs text-slate-500">{t.emptyState}</p>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
              {sessions.slice(0, 10).map((sess) => (
                <div key={sess.session_id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-slate-900 truncate">{sess.device_name}</span>
                      {sess.is_current && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-teal-50 text-[#0D9488] border border-teal-200">
                          {t.currentDeviceBadge}
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                          sess.status === "active"
                            ? "bg-emerald-50 text-[#16A34A] border-emerald-200"
                            : "bg-slate-100 text-slate-500 border-slate-200"
                        }`}
                      >
                        {sess.status}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {sess.platform} {sess.ip_address ? `· ${sess.ip_address}` : ""} · Last active{" "}
                      {new Date(sess.last_active_at).toLocaleString()}
                    </p>
                  </div>
                  {sess.status === "active" && (
                    <button
                      type="button"
                      disabled={sessionsBusy}
                      onClick={() => void handleRevokeSession(sess.session_id)}
                      className="px-2.5 py-1 text-xs font-semibold text-[#DC2626] bg-red-50 hover:bg-red-100 border border-red-200 rounded-md shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {t.revokeSessionBtn}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const SuperAdminInvitationsAndRecoveryView: React.FC<{
  lang: LanguageCode;
  currentUser: AuthUser;
}> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const [invitations, setInvitations] = useState<Array<{
    id: string;
    intended_username: string | null;
    intended_full_name: string | null;
    expires_at: string;
    used_at: string | null;
    is_revoked: boolean;
  }>>([]);
  const [recoveryRequests, setRecoveryRequests] = useState<Array<{
    id: string;
    requested_by_username: string;
    status: string;
    reason: string | null;
    created_at: string;
  }>>([]);
  const [intendedUsername, setIntendedUsername] = useState("");
  const [intendedFullName, setIntendedFullName] = useState("");
  const [expiresHours, setExpiresHours] = useState("24");
  const [createdCode, setCreatedCode] = useState<string | null>(null);
  const [authorizedRecoveryCode, setAuthorizedRecoveryCode] = useState<{
    username: string;
    code: string;
  } | null>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAll = async () => {
    try {
      const [inv, rec] = await Promise.all([
        apiRequest<typeof invitations>("/auth/super-admin/invitations"),
        apiRequest<typeof recoveryRequests>("/auth/password-recovery/requests"),
      ]);
      setInvitations(inv);
      setRecoveryRequests(rec);
    } catch {
      // ignore if restricted
    }
  };

  useEffect(() => {
    if (currentUser.is_super_admin) loadAll();
  }, [currentUser.is_super_admin]);

  if (!currentUser.is_super_admin) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-sm text-[#DC2626]">
        Forbidden: Super Admin privileges are required.
      </div>
    );
  }

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setCreatedCode(null);
    try {
      const res = await apiRequest<{ invitation_code: string }>("/auth/super-admin/invitations", {
        method: "POST",
        body: JSON.stringify({
          intended_username: intendedUsername || null,
          intended_full_name: intendedFullName || null,
          expires_in_hours: Number(expiresHours) || 24,
        }),
      });
      setCreatedCode(res.invitation_code);
      setIntendedUsername("");
      setIntendedFullName("");
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to create invitation." });
    }
  };

  const handleAuthorizeRecovery = async (id: string) => {
    setMsg(null);
    setAuthorizedRecoveryCode(null);
    try {
      const res = await apiRequest<{ username: string; recovery_code: string }>(
        `/auth/password-recovery/${id}/authorize`,
        { method: "POST" }
      );
      setAuthorizedRecoveryCode({ username: res.username, code: res.recovery_code });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to authorize recovery." });
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navSuperAdminInvitations}</h2>
        <p className="text-sm text-slate-500 mt-1">
          Generate authorized single-use Super Admin invitation codes and authorize account password recovery requests.
        </p>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-xs ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.text}
        </div>
      )}

      {createdCode && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 space-y-1">
          <p className="font-semibold">Single-Use Super Admin Invitation Code (copy now — shown only once):</p>
          <p className="font-mono text-sm font-bold select-all">{createdCode}</p>
        </div>
      )}

      {authorizedRecoveryCode && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1">
          <p className="font-semibold">
            One-Time Recovery Code for '{authorizedRecoveryCode.username}' (expires in 30 mins):
          </p>
          <p className="font-mono text-sm font-bold select-all">{authorizedRecoveryCode.code}</p>
        </div>
      )}

      <form onSubmit={handleCreateInvite} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <h3 className="text-sm font-semibold text-slate-900">Generate Super Admin Invitation</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <input
            placeholder="Intended Username (optional)"
            value={intendedUsername}
            onChange={(e) => setIntendedUsername(e.target.value)}
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
          />
          <input
            placeholder="Intended Full Name (optional)"
            value={intendedFullName}
            onChange={(e) => setIntendedFullName(e.target.value)}
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
          />
          <input
            type="number"
            min="1"
            max="168"
            value={expiresHours}
            onChange={(e) => setExpiresHours(e.target.value)}
            placeholder="Expires (hours)"
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
          />
        </div>
        <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">
          Create Single-Use Invitation
        </button>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-semibold text-sm text-slate-900">
            Recent Invitations
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {invitations.length === 0 ? (
              <div className="p-6 text-slate-500">{t.emptyState}</div>
            ) : (
              invitations.map((inv) => (
                <div key={inv.id} className="px-5 py-3 flex items-center justify-between">
                  <div>
                    <p className="font-medium text-slate-900">
                      {inv.intended_username || "Any authorized username"}
                    </p>
                    <p className="text-slate-500 font-mono">
                      Expires: {new Date(inv.expires_at).toLocaleString()}
                    </p>
                  </div>
                  <span className={inv.used_at ? "text-slate-500" : inv.is_revoked ? "text-[#DC2626]" : "text-[#16A34A] font-semibold"}>
                    {inv.used_at ? "Used" : inv.is_revoked ? "Revoked" : "Active"}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-semibold text-sm text-slate-900">
            Password Recovery Requests
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {recoveryRequests.length === 0 ? (
              <div className="p-6 text-slate-500">{t.emptyState}</div>
            ) : (
              recoveryRequests.map((r) => (
                <div key={r.id} className="px-5 py-3 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-medium text-slate-900">{r.requested_by_username}</p>
                    <p className="text-slate-500">
                      Status: {r.status} {r.reason ? `· ${r.reason}` : ""}
                    </p>
                  </div>
                  {r.status !== "used" && (
                    <button
                      onClick={() => handleAuthorizeRecovery(r.id)}
                      className="px-2.5 py-1 text-xs font-semibold text-white bg-[#0D9488] rounded-md shrink-0"
                    >
                      Authorize Code
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export const SecurityPoliciesView: React.FC<{
  lang: LanguageCode;
  currentUser: AuthUser;
}> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const canManage = currentUser.is_super_admin || currentUser.permissions.includes("security.policies.manage");
  const [policies, setPolicies] = useState<SecurityPoliciesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadPolicies = async () => {
    setLoading(true);
    try {
      setPolicies(await apiRequest<SecurityPoliciesResponse>("/security/policies"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPolicies();
  }, []);

  const saveBusinessDay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policies) return;
    setMsg(null);
    try {
      await apiRequest("/security/policies/business-day", {
        method: "PUT",
        body: JSON.stringify(policies.business_day),
      });
      setMsg({ type: "ok", text: "Business day & threshold settings saved." });
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Save failed." });
    }
  };

  const saveDiscount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policies) return;
    setMsg(null);
    try {
      await apiRequest("/security/policies/discount", {
        method: "PUT",
        body: JSON.stringify(policies.discount_policy),
      });
      setMsg({ type: "ok", text: "Discount policy saved." });
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Save failed." });
    }
  };

  const saveRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policies) return;
    setMsg(null);
    try {
      await apiRequest("/security/policies/refund", {
        method: "PUT",
        body: JSON.stringify(policies.refund_policy),
      });
      setMsg({ type: "ok", text: "Refund policy saved." });
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Save failed." });
    }
  };

  if (loading || !policies) {
    return <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">{t.loading}</div>;
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navSecurityPolicies}</h2>
        <p className="text-sm text-slate-500 mt-1">
          Configure daily sales milestones, cash drawer shortage thresholds, discount caps, and refund authorization rules.
        </p>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{msg.text}</span>
        </div>
      )}

      <form onSubmit={saveBusinessDay} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <h3 className="text-sm font-semibold text-slate-900">Business Day, Daily Sales Target & Threshold Alerts</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Business Day Start (Addis Ababa)</label>
            <input
              value={policies.business_day.business_day_start_time}
              onChange={(e) =>
                setPolicies({ ...policies, business_day: { ...policies.business_day, business_day_start_time: e.target.value } })
              }
              disabled={!canManage}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Daily Sales Target (ETB)</label>
            <input
              type="number"
              step="0.01"
              value={policies.business_day.daily_sales_target_etb}
              onChange={(e) =>
                setPolicies({ ...policies, business_day: { ...policies.business_day, daily_sales_target_etb: e.target.value } })
              }
              disabled={!canManage}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Target Metric</label>
            <select
              value={policies.business_day.target_metric}
              onChange={(e) =>
                setPolicies({
                  ...policies,
                  business_day: { ...policies.business_day, target_metric: e.target.value as "gross" | "net" },
                })
              }
              disabled={!canManage}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            >
              <option value="net">Net Sales</option>
              <option value="gross">Gross Sales</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Large Transaction Alert (ETB)</label>
            <input
              type="number"
              step="0.01"
              value={policies.business_day.large_transaction_alert_etb}
              onChange={(e) =>
                setPolicies({ ...policies, business_day: { ...policies.business_day, large_transaction_alert_etb: e.target.value } })
              }
              disabled={!canManage}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Cash Discrepancy Threshold (ETB)</label>
            <input
              type="number"
              step="0.01"
              value={policies.business_day.cash_discrepancy_threshold_etb}
              onChange={(e) =>
                setPolicies({ ...policies, business_day: { ...policies.business_day, cash_discrepancy_threshold_etb: e.target.value } })
              }
              disabled={!canManage}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Milestones (%)</label>
            <input
              value={policies.business_day.milestone_percentages.join(",")}
              onChange={(e) => {
                const arr = e.target.value
                  .split(",")
                  .map((x) => parseInt(x.trim(), 10))
                  .filter((n) => !Number.isNaN(n));
                setPolicies({ ...policies, business_day: { ...policies.business_day, milestone_percentages: arr } });
              }}
              disabled={!canManage}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
            />
          </div>
        </div>
        {canManage && (
          <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">
            Save Business Day Policy
          </button>
        )}
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form onSubmit={saveDiscount} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Discount & Anti-Split Policy</h3>
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Max Discount Percent (%)</label>
              <input
                type="number"
                step="0.01"
                value={policies.discount_policy.max_discount_percent}
                onChange={(e) =>
                  setPolicies({ ...policies, discount_policy: { ...policies.discount_policy, max_discount_percent: e.target.value } })
                }
                disabled={!canManage}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Max Discount Amount (ETB)</label>
              <input
                type="number"
                step="0.01"
                value={policies.discount_policy.max_discount_amount}
                onChange={(e) =>
                  setPolicies({ ...policies, discount_policy: { ...policies.discount_policy, max_discount_amount: e.target.value } })
                }
                disabled={!canManage}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Daily Cashier Discount Threshold (ETB)</label>
              <input
                type="number"
                step="0.01"
                value={policies.discount_policy.daily_discount_threshold}
                onChange={(e) =>
                  setPolicies({
                    ...policies,
                    discount_policy: { ...policies.discount_policy, daily_discount_threshold: e.target.value },
                  })
                }
                disabled={!canManage}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          {canManage && (
            <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">
              Save Discount Policy
            </button>
          )}
        </form>

        <form onSubmit={saveRefund} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Refund Authorization Policy</h3>
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Max Self-Approved Refund (ETB)</label>
              <input
                type="number"
                step="0.01"
                value={policies.refund_policy.max_self_refund_amount}
                onChange={(e) =>
                  setPolicies({ ...policies, refund_policy: { ...policies.refund_policy, max_self_refund_amount: e.target.value } })
                }
                disabled={!canManage}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Repeated Refunds Alert Count / Shift</label>
              <input
                type="number"
                value={policies.refund_policy.max_refunds_per_shift_alert}
                onChange={(e) =>
                  setPolicies({
                    ...policies,
                    refund_policy: { ...policies.refund_policy, max_refunds_per_shift_alert: Number(e.target.value) },
                  })
                }
                disabled={!canManage}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700 pt-1">
              <input
                type="checkbox"
                checked={policies.refund_policy.require_supervisor_approval}
                onChange={(e) =>
                  setPolicies({
                    ...policies,
                    refund_policy: { ...policies.refund_policy, require_supervisor_approval: e.target.checked },
                  })
                }
                disabled={!canManage}
              />
              <span>Require Supervisor Approval for Cashier Refunds</span>
            </label>
          </div>
          {canManage && (
            <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">
              Save Refund Policy
            </button>
          )}
        </form>
      </div>
    </div>
  );
};
