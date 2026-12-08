import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, KeyRound, Search } from "lucide-react";
import { apiRequest, isStrictLowercasePassword, STRICT_PASSWORD_ERROR } from "../services/api";
import { AuditLogItem, AuthUser, SystemSettingItem } from "../types/api";
import { CalendarMode, formatDisplayDate, LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";

export const AuditLogsView: React.FC<{ lang: LanguageCode; calendarMode: CalendarMode }> = ({
  lang,
  calendarMode,
}) => {
  const t = translations[lang];
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [severityFilter, setSeverityFilter] = useState("");
  const [loading, setLoading] = useState(true);

  const loadLogs = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: "100" });
      if (search.trim()) qs.set("search", search.trim());
      if (moduleFilter) qs.set("module_name", moduleFilter);
      if (severityFilter) qs.set("severity", severityFilter);
      const res = await apiRequest<{ items: AuditLogItem[]; total: number }>(`/audit-logs?${qs.toString()}`);
      setLogs(res.items);
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLogs();
  }, [moduleFilter, severityFilter]);

  const severityStyle = (sev: string) => {
    if (sev === "critical") return "bg-red-50 text-[#DC2626] border-red-200";
    if (sev === "high") return "bg-amber-50 text-[#D97706] border-amber-200";
    if (sev === "medium") return "bg-slate-100 text-slate-800 border-slate-200";
    return "bg-slate-50 text-slate-600 border-slate-200";
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navAuditLogs}</h2>
        <p className="text-sm text-slate-500 mt-1">
          Immutable security, POS, financial, RBAC, purchasing, and inventory audit trail ({total} records).
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 flex-1 min-w-[240px] max-w-md">
          <Search className="w-4 h-4 text-slate-400" />
          <input
            placeholder="Search action, description, transaction, or record ID..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && loadLogs()}
            className="w-full text-sm focus:outline-none"
          />
          <button onClick={loadLogs} className="text-xs font-semibold text-[#0D9488]">Search</button>
        </div>
        <select
          value={moduleFilter}
          onChange={(e) => setModuleFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
        >
          <option value="">All Modules</option>
          <option value="auth">Authentication</option>
          <option value="pos">POS & Sales</option>
          <option value="finance">Finance & Reconciliation</option>
          <option value="security">Security & Policies</option>
          <option value="sms">SMS Outbox</option>
          <option value="rbac">RBAC / Security</option>
          <option value="users">Users</option>
          <option value="roles">Roles</option>
          <option value="organization">Organization</option>
          <option value="catalog">Catalog</option>
          <option value="recipes">Recipes</option>
          <option value="suppliers">Suppliers</option>
          <option value="purchasing">Purchasing</option>
          <option value="inventory">Inventory</option>
        </select>
        <select
          value={severityFilter}
          onChange={(e) => setSeverityFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
        >
          <option value="">All Severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="info">Info</option>
        </select>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-sm text-slate-500">{t.loading}</div>
        ) : logs.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-3 font-medium">Timestamp</th>
                  <th className="text-left px-4 py-3 font-medium">Severity</th>
                  <th className="text-left px-4 py-3 font-medium">User / Role</th>
                  <th className="text-left px-4 py-3 font-medium">Module</th>
                  <th className="text-left px-4 py-3 font-medium">Action</th>
                  <th className="text-left px-4 py-3 font-medium">Tx Ref</th>
                  <th className="text-left px-5 py-3 font-medium">Description</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatDisplayDate(l.created_at, calendarMode, lang, true)}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span className={`px-2 py-0.5 rounded-md border font-medium uppercase text-[10px] ${severityStyle(l.severity)}`}>
                        {l.severity}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                      {l.username || "system"}
                      {l.user_role ? <span className="text-slate-400 ml-1">({l.user_role})</span> : null}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{l.module_name}</td>
                    <td className="px-4 py-2.5 font-mono font-semibold text-[#0F294A] whitespace-nowrap">{l.action}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-500 whitespace-nowrap">{l.transaction_id || "—"}</td>
                    <td className="px-5 py-2.5 text-slate-700">{l.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export const SystemSettingsView: React.FC<{
  lang: LanguageCode;
  onChangeLang: (l: LanguageCode) => void;
  calendarMode: CalendarMode;
  onChangeCalendar: (c: CalendarMode) => void;
  currentUser: AuthUser;
  onPasswordChanged: () => void;
  onSettingUpdated?: () => void;
  onOpenLogout?: () => void;
}> = ({
  lang,
  onChangeLang,
  calendarMode,
  onChangeCalendar,
  currentUser,
  onPasswordChanged,
  onSettingUpdated,
  onOpenLogout,
}) => {
  const t = translations[lang];
  const canViewSettings = currentUser.is_super_admin || currentUser.permissions.includes("system.settings.view");
  const canManageSettings = currentUser.is_super_admin || currentUser.permissions.includes("system.settings.manage");

  const [settings, setSettings] = useState<SystemSettingItem[]>([]);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (canViewSettings && !currentUser.must_change_password) {
      apiRequest<SystemSettingItem[]>("/system-settings")
        .then(setSettings)
        .catch(() => setSettings([]));
    }
  }, [canViewSettings, currentUser.must_change_password]);

  const handleUpdateSetting = async (key: string, value: string) => {
    setMsg(null);
    try {
      await apiRequest(`/system-settings/${key}`, {
        method: "PUT",
        body: JSON.stringify({ setting_value: value }),
      });
      setSettings(await apiRequest<SystemSettingItem[]>("/system-settings"));
      setMsg({ type: "ok", text: `Updated '${key}'.` });
      onSettingUpdated?.();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to update setting." });
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (!isStrictLowercasePassword(newPassword)) {
      setMsg({ type: "err", text: STRICT_PASSWORD_ERROR });
      return;
    }
    if (newPassword !== confirmPassword) {
      setMsg({ type: "err", text: "New password and confirmation password do not match." });
      return;
    }
    setSubmitting(true);
    try {
      await apiRequest("/auth/change-password", {
        method: "POST",
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
          confirm_password: confirmPassword,
        }),
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setMsg({ type: "ok", text: t.passwordChangedSuccess });
      onPasswordChanged();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Password update failed." });
    } finally {
      setSubmitting(false);
    }
  };

  if (currentUser.must_change_password) {
    return (
      <div className="max-w-lg mx-auto py-4">
        <form onSubmit={handleChangePassword} className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-5">
          <div className="flex items-start gap-3 pb-4 border-b border-slate-100">
            <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-[#D97706] flex items-center justify-center shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">{t.mustChangePasswordTitle}</h2>
              <p className="text-xs text-slate-600 mt-1">{t.mustChangePasswordDesc}</p>
            </div>
          </div>

          {msg && (
            <div
              className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
                msg.type === "ok"
                  ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
                  : "bg-red-50 border-red-200 text-[#DC2626]"
              }`}
            >
              {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
              <span>{msg.text}</span>
            </div>
          )}

          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">
              {currentUser.full_name} (@{currentUser.username})
            </span>
            <button
              type="button"
              onClick={() => setShowPasswords((v) => !v)}
              className="text-xs text-[#0D9488] font-medium hover:underline"
            >
              {showPasswords ? "Hide passwords" : "Show passwords"}
            </button>
          </div>

          <div className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Current Password</label>
              <input
                type={showPasswords ? "text" : "password"}
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter temporary password"
                className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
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
                className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
              <p className="text-[11px] text-slate-500 mt-1">{t.pinRuleHint}</p>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Confirm New Password</label>
              <input
                type={showPasswords ? "text" : "password"}
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            {onOpenLogout && (
              <button
                type="button"
                onClick={onOpenLogout}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                {t.logout}
              </button>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="ml-auto px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#0D9488] rounded-lg disabled:opacity-50"
            >
              {submitting ? "Saving..." : "Save New Password"}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navSettings}</h2>
        <p className="text-sm text-slate-500 mt-1">
          Language, Ethiopian/Gregorian date format, inventory policy, and account security settings.
        </p>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{msg.text}</span>
        </div>
      )}

      {/* Localization Preferences */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <h3 className="text-sm font-semibold text-slate-900">Language & Calendar Preferences</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">Interface Language</label>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
              <button onClick={() => onChangeLang("en")} className={`px-3 py-1.5 text-xs font-medium rounded-md ${lang === "en" ? "bg-white shadow-sm" : "text-slate-600"}`}>
                English
              </button>
              <button onClick={() => onChangeLang("am")} className={`px-3 py-1.5 text-xs font-medium rounded-md ${lang === "am" ? "bg-white shadow-sm" : "text-slate-600"}`}>
                አማርኛ
              </button>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">Date Display Calendar</label>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
              <button onClick={() => onChangeCalendar("gregorian")} className={`px-3 py-1.5 text-xs font-medium rounded-md ${calendarMode === "gregorian" ? "bg-white shadow-sm" : "text-slate-600"}`}>
                Gregorian
              </button>
              <button onClick={() => onChangeCalendar("ethiopian")} className={`px-3 py-1.5 text-xs font-medium rounded-md ${calendarMode === "ethiopian" ? "bg-white shadow-sm" : "text-slate-600"}`}>
                Ethiopian (ዓ.ም)
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Configurable System Settings */}
      {canViewSettings && settings.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">System & Policy Settings</h3>
          <div className="divide-y divide-slate-100">
            {settings
              .filter((s) => currentUser.is_super_admin || !s.setting_key.startsWith("footer_"))
              .map((s) => (
              <div key={s.id} className="py-3 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="text-xs font-mono font-semibold text-slate-800">{s.setting_key}</p>
                  <p className="text-xs text-slate-500">{s.description}</p>
                </div>
                {canManageSettings && (!s.setting_key.startsWith("footer_") || currentUser.is_super_admin) ? (
                  <div className="flex items-center gap-2">
                    <input
                      defaultValue={s.setting_value}
                      onBlur={(e) => {
                        if (e.target.value !== s.setting_value) {
                          handleUpdateSetting(s.setting_key, e.target.value);
                        }
                      }}
                      className="px-2.5 py-1 text-xs font-mono border border-slate-300 rounded-lg w-56"
                    />
                  </div>
                ) : (
                  <span className="text-xs font-mono text-slate-700">{s.setting_value}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Password Change */}
      <form onSubmit={handleChangePassword} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#0D9488]" />
            <h3 className="text-sm font-semibold text-slate-900">Change Account Password</h3>
          </div>
          <button
            type="button"
            onClick={() => setShowPasswords((v) => !v)}
            className="text-xs text-[#0D9488] font-medium hover:underline"
          >
            {showPasswords ? "Hide passwords" : "Show passwords"}
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <input
            type={showPasswords ? "text" : "password"}
            required
            placeholder="Current Password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
          <input
            type={showPasswords ? "text" : "password"}
            required
            maxLength={128}
            placeholder="8–12 lowercase letters (a–z)"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
          <input
            type={showPasswords ? "text" : "password"}
            required
            placeholder="Confirm New Password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg disabled:opacity-50"
          >
            {submitting ? "Saving..." : "Save New Password"}
          </button>
          <button
            type="button"
            onClick={() => {
              setCurrentPassword("");
              setNewPassword("");
              setConfirmPassword("");
              setMsg(null);
            }}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg"
          >
            {t.cancel}
          </button>
        </div>
      </form>
    </div>
  );
};

