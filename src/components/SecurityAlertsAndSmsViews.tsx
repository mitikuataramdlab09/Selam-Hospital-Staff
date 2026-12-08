import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  BellRing,
  CheckCircle2,
  CopyCheck,
  Download,
  FileUp,
  MessageSquare,
  Paperclip,
  RefreshCw,
  Send,
  ShieldAlert,
  Volume2,
} from "lucide-react";
import { apiRequest, downloadReportFile } from "../services/api";
import {
  AuthUser,
  DuplicateRevenueAlert,
  FinancialAlertRecord,
  NotificationRuleRecord,
  SmsGatewayRecord,
  SmsOutboxRecord,
} from "../types/api";
import { CalendarMode, formatDisplayDate, formatETB, LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";
import { playAlertTone, requestBrowserNotificationPermission, unlockAudioEngine } from "../utils/soundAlerts";

export const SecurityAlertsView: React.FC<{
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
}> = ({ lang, calendarMode, currentUser }) => {
  const t = translations[lang];
  const canInvestigate = currentUser.is_super_admin || currentUser.permissions.includes("security.alerts.investigate");

  const [alerts, setAlerts] = useState<FinancialAlertRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [selected, setSelected] = useState<FinancialAlertRecord | null>(null);
  const [actionType, setActionType] = useState<"under_review" | "escalated" | "resolved" | "note_added">("under_review");
  const [note, setNote] = useState("");
  const [outcome, setOutcome] = useState("");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAlerts = async () => {
    const qs = new URLSearchParams();
    if (statusFilter) qs.set("status", statusFilter);
    const data = await apiRequest<FinancialAlertRecord[]>(`/security/alerts?${qs.toString()}`);
    setAlerts(data);
    if (selected) {
      setSelected(data.find((a) => a.id === selected.id) || null);
    }
  };

  useEffect(() => {
    loadAlerts();
  }, [statusFilter]);

  const handleInvestigate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setMsg(null);
    try {
      const updated = await apiRequest<FinancialAlertRecord>(`/security/alerts/${selected.id}/investigate`, {
        method: "POST",
        body: JSON.stringify({ action: actionType, note, outcome: outcome.trim() || null }),
      });
      setSelected(updated);
      setNote("");
      setMsg({ type: "ok", text: `Updated ${updated.alert_number} (${updated.status}).` });
      loadAlerts();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to update alert." });
    }
  };

  const handleUploadEvidence = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !selected) return;
    setMsg(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      await apiRequest(`/security/alerts/${selected.id}/evidence`, {
        method: "POST",
        body: fd,
      });
      setMsg({ type: "ok", text: `Attached evidence '${file.name}'.` });
      await loadAlerts();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Evidence upload failed." });
    }
  };

  const sevStyle = (s: string) => {
    if (s === "critical") return "bg-red-50 text-[#DC2626] border-red-200";
    if (s === "high") return "bg-amber-50 text-[#D97706] border-amber-200";
    return "bg-slate-50 text-slate-700 border-slate-200";
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navSecurityAlerts}</h2>
          <p className="text-sm text-slate-500 mt-1">
            Non-deletable financial fraud alerts, unauthorized void attempts, discount violations, and investigation history.
          </p>
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
        >
          <option value="">All Alert Statuses</option>
          <option value="open">Open</option>
          <option value="under_review">Under Review</option>
          <option value="escalated">Escalated</option>
          <option value="resolved">Resolved</option>
        </select>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{msg.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {alerts.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {alerts.map((a) => (
                <button
                  key={a.id}
                  onClick={() => setSelected(a)}
                  className={`w-full text-left p-4 hover:bg-slate-50 transition-colors flex items-start justify-between gap-3 ${
                    selected?.id === a.id ? "bg-slate-50" : ""
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <ShieldAlert className={`w-4 h-4 shrink-0 ${a.severity === "critical" ? "text-[#DC2626]" : "text-[#D97706]"}`} />
                      <span className="text-xs font-mono font-semibold text-[#0F294A]">{a.alert_number}</span>
                      <span className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold uppercase ${sevStyle(a.severity)}`}>
                        {a.severity}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-slate-900 mt-1">{a.title}</p>
                    <p className="text-xs text-slate-500 mt-0.5 line-clamp-2">{a.description}</p>
                  </div>
                  <div className="text-right shrink-0 text-xs">
                    <span className="px-2 py-0.5 rounded-md border border-slate-200 bg-white font-medium uppercase text-[10px]">
                      {a.status}
                    </span>
                    {a.amount_etb && <p className="font-mono font-semibold text-slate-800 mt-1">{formatETB(a.amount_etb)}</p>}
                    <p className="text-[11px] text-slate-400 mt-0.5 font-mono">
                      {formatDisplayDate(a.created_at, calendarMode, lang, true)}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Alert Investigation Trail</h3>
          {!selected ? (
            <p className="text-xs text-slate-500">Select an alert on the left to review details and log investigation actions.</p>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                <p className="font-semibold text-slate-900">{selected.title}</p>
                <p className="text-slate-600">{selected.description}</p>
                {selected.outcome && <p className="text-[#16A34A] font-medium">Outcome: {selected.outcome}</p>}
              </div>

              <div className="space-y-2 max-h-48 overflow-y-auto">
                {selected.investigations.map((inv) => (
                  <div key={inv.id} className="p-2.5 border border-slate-100 rounded-lg">
                    <p className="font-semibold text-slate-800">
                      {inv.actor_name || "Admin"} · {inv.action}
                    </p>
                    <p className="text-slate-600 mt-0.5">{inv.note}</p>
                    <p className="text-[10px] text-slate-400 mt-0.5 font-mono">
                      {formatDisplayDate(inv.created_at, calendarMode, lang, true)}
                    </p>
                  </div>
                ))}
              </div>

              {canInvestigate && (
                <form onSubmit={handleInvestigate} className="space-y-3 border-t border-slate-200 pt-3">
                  <select
                    value={actionType}
                    onChange={(e) => setActionType(e.target.value as typeof actionType)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  >
                    <option value="under_review">Mark Under Review</option>
                    <option value="escalated">Escalate</option>
                    <option value="resolved">Resolve Alert</option>
                    <option value="note_added">Add Investigation Note</option>
                  </select>
                  <textarea
                    required
                    rows={2}
                    placeholder="Investigation note..."
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                  {actionType === "resolved" && (
                    <input
                      placeholder="Resolution outcome summary"
                      value={outcome}
                      onChange={(e) => setOutcome(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  )}
                  <button type="submit" className="w-full py-2 font-semibold text-white bg-[#0F294A] rounded-lg">
                    Save Investigation Update
                  </button>
                </form>
              )}

              <div className="border-t border-slate-200 pt-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <Paperclip className="w-3.5 h-3.5 text-slate-500" /> Evidence Files ({selected.evidence?.length || 0})
                  </span>
                  {canInvestigate && (
                    <label className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer">
                      <FileUp className="w-3 h-3" /> Attach
                      <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" onChange={handleUploadEvidence} className="hidden" />
                    </label>
                  )}
                </div>
                {selected.evidence && selected.evidence.length > 0 ? (
                  <div className="space-y-1.5">
                    {selected.evidence.map((ev) => (
                      <div key={ev.id} className="flex items-center justify-between p-2 rounded-lg bg-slate-50 border border-slate-100">
                        <div className="min-w-0">
                          <p className="font-medium text-slate-800 truncate">{ev.file_name}</p>
                          <p className="text-[10px] text-slate-400">{ev.uploaded_by_name || "Auditor"}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => downloadReportFile(ev.file_url.replace(/^\/api\/v1/, ""), ev.file_name)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0D9488] hover:underline shrink-0"
                        >
                          <Download className="w-3 h-3" /> Open
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-400">No evidence attached yet (PNG, JPG, WEBP, PDF).</p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const SmsMonitoringView: React.FC<{
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
}> = ({ lang, calendarMode, currentUser }) => {
  const t = translations[lang];
  const canManage = currentUser.is_super_admin || currentUser.permissions.includes("sms.manage");

  const [tab, setTab] = useState<"outbox" | "rules" | "gateways" | "sound">("outbox");
  const [outbox, setOutbox] = useState<SmsOutboxRecord[]>([]);
  const [rules, setRules] = useState<NotificationRuleRecord[]>([]);
  const [gateways, setGateways] = useState<SmsGatewayRecord[]>([]);
  const [soundPrefs, setSoundPrefs] = useState({
    sound_enabled: true,
    volume_pct: 75,
    desktop_notifications_enabled: false,
    min_sound_severity: "medium",
  });
  const [msg, setMsg] = useState<string | null>(null);

  const loadAll = async () => {
    const [ob, rl, gw, pref] = await Promise.all([
      apiRequest<SmsOutboxRecord[]>("/sms/outbox"),
      apiRequest<NotificationRuleRecord[]>("/sms/rules"),
      apiRequest<SmsGatewayRecord[]>("/sms/gateways"),
      apiRequest<typeof soundPrefs>("/notifications/preferences"),
    ]);
    setOutbox(ob);
    setRules(rl);
    setGateways(gw);
    if (pref) setSoundPrefs(pref);
  };

  useEffect(() => {
    loadAll();
  }, []);

  const saveSoundPrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest("/notifications/preferences", {
      method: "PUT",
      body: JSON.stringify(soundPrefs),
    });
    setMsg("Web sound & desktop notification preferences saved.");
  };

  const testChime = async () => {
    await unlockAudioEngine();
    await playAlertTone("critical", "urgent");
    setMsg("Played urgent Web Audio alert chime.");
  };

  const processQueue = async () => {
    const res = await apiRequest<{ processed: number; sent: number; retry_pending: number; failed: number }>(
      "/sms/outbox/process",
      { method: "POST" }
    );
    setMsg(`Processed ${res.processed}: ${res.sent} sent, ${res.retry_pending} retry_pending, ${res.failed} failed.`);
    loadAll();
  };

  const retryOne = async (id: string) => {
    await apiRequest(`/sms/outbox/${id}/retry`, { method: "POST" });
    loadAll();
  };

  const toggleRule = async (r: NotificationRuleRecord) => {
    await apiRequest(`/sms/rules/${r.category}`, {
      method: "PUT",
      body: JSON.stringify({ is_active: !r.is_active }),
    });
    loadAll();
  };

  const toggleGateway = async (g: SmsGatewayRecord) => {
    await apiRequest(`/sms/gateways/${g.provider_name}`, {
      method: "PUT",
      body: JSON.stringify({ is_active: !g.is_active, health_status: !g.is_active ? "healthy" : "down" }),
    });
    loadAll();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navSmsMonitoring}</h2>
          <p className="text-sm text-slate-500 mt-1">
            Transactional SMS outbox distinguishing provider submission (SENT) from confirmed handset receipt (DELIVERED).
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canManage && (
            <button
              onClick={processQueue}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] rounded-lg"
            >
              <Send className="w-3.5 h-3.5" />
              Process Outbox Now
            </button>
          )}
          <button
            onClick={loadAll}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {t.refresh}
          </button>
        </div>
      </div>

      {msg && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-[#16A34A]">{msg}</div>
      )}

      <div className="flex items-center gap-1 bg-slate-200/70 p-1 rounded-lg w-fit text-xs font-semibold">
        <button
          onClick={() => setTab("outbox")}
          className={`px-3 py-1.5 rounded-md ${tab === "outbox" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}
        >
          SMS Outbox ({outbox.length})
        </button>
        <button
          onClick={() => setTab("rules")}
          className={`px-3 py-1.5 rounded-md ${tab === "rules" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}
        >
          Alert Rules ({rules.length})
        </button>
        <button
          onClick={() => setTab("gateways")}
          className={`px-3 py-1.5 rounded-md ${tab === "gateways" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}
        >
          SMS Gateways ({gateways.length})
        </button>
        <button
          onClick={() => setTab("sound")}
          className={`px-3 py-1.5 rounded-md inline-flex items-center gap-1.5 ${tab === "sound" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}
        >
          <Volume2 className="w-3.5 h-3.5" /> Web Audio & Browser Alerts
        </button>
      </div>

      {tab === "outbox" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-4 py-3 font-medium">Outbox #</th>
                  <th className="text-left px-4 py-3 font-medium">Recipient</th>
                  <th className="text-left px-4 py-3 font-medium">Category</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-left px-4 py-3 font-medium">Delivery Receipt</th>
                  <th className="text-left px-4 py-3 font-medium">Message</th>
                  <th className="text-right px-4 py-3 font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {outbox.map((m) => (
                  <tr key={m.id}>
                    <td className="px-4 py-2.5 font-mono font-semibold text-[#0F294A] whitespace-nowrap">
                      {m.outbox_number}
                      <div className="text-[10px] font-normal text-slate-400">
                        {formatDisplayDate(m.created_at, calendarMode, lang, true)}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono">{m.recipient_phone}</td>
                    <td className="px-4 py-2.5">{m.category}</td>
                    <td className="px-4 py-2.5">
                      <span className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 font-semibold uppercase text-[10px]">
                        {m.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      {m.delivery_confirmed ? (
                        <span className="text-[#16A34A] font-semibold">Confirmed Delivered</span>
                      ) : (
                        <span className="text-slate-500">Unconfirmed ({m.retry_count}/{m.max_retries} retries)</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 max-w-md text-slate-700">{m.message_body}</td>
                    <td className="px-4 py-2.5 text-right">
                      {canManage && ["FAILED", "RETRY_PENDING", "QUEUED"].includes(m.status) && (
                        <button onClick={() => retryOne(m.id)} className="text-[#0D9488] font-semibold hover:underline">
                          Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "rules" && (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {rules.map((r) => (
            <div key={r.id} className="p-4 flex flex-wrap items-start justify-between gap-4 text-xs">
              <div className="space-y-1 max-w-2xl">
                <p className="font-semibold text-slate-900 flex items-center gap-2">
                  <MessageSquare className="w-3.5 h-3.5 text-[#0D9488]" />
                  <span className="font-mono">{r.category}</span>
                  <span className="uppercase text-[10px] px-2 py-0.5 bg-slate-100 rounded">{r.severity}</span>
                </p>
                <p className="text-slate-600">EN: {r.template_en}</p>
                <p className="text-slate-600">AM: {r.template_am}</p>
                <p className="text-slate-400 font-mono">Recipients: {r.recipient_phones.join(", ") || "None configured"}</p>
              </div>
              {canManage && (
                <button
                  onClick={() => toggleRule(r)}
                  className={`px-3 py-1.5 rounded-lg font-semibold ${r.is_active ? "bg-emerald-50 text-[#16A34A]" : "bg-slate-100 text-slate-600"}`}
                >
                  {r.is_active ? "Active" : "Disabled"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "gateways" && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {gateways.map((g) => (
            <div key={g.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">{g.provider_name}</span>
                <span className={`px-2 py-0.5 rounded-md border uppercase text-[10px] font-semibold ${g.health_status === "healthy" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
                  {g.health_status}
                </span>
              </div>
              <p className="text-slate-500">Sender ID: {g.sender_id} · Primary: {g.is_primary ? "Yes" : "Fallback"}</p>
              <p className="text-slate-500 tabular-nums">Consecutive Failures: {g.consecutive_failures}</p>
              {g.last_error && <p className="text-[#DC2626]">{g.last_error}</p>}
              {canManage && (
                <button
                  onClick={() => toggleGateway(g)}
                  className="mt-2 px-3 py-1.5 border border-slate-200 rounded-lg font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {g.is_active ? "Simulate Outage / Disable" : "Restore & Mark Healthy"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "sound" && (
        <form onSubmit={saveSoundPrefs} className="bg-white border border-slate-200 rounded-xl p-6 max-w-xl space-y-4 text-xs">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <BellRing className="w-4 h-4 text-[#0D9488]" /> Real-Time Web Audio & Browser Notification Settings
          </h3>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={soundPrefs.sound_enabled}
              onChange={(e) => setSoundPrefs({ ...soundPrefs, sound_enabled: e.target.checked })}
              className="rounded border-slate-300"
            />
            <span className="font-medium text-slate-800">Play distinct Web Audio chime on incoming security & critical alerts</span>
          </label>
          <div className="space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-600">Chime Volume</span>
              <span className="font-mono font-semibold">{soundPrefs.volume_pct}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={soundPrefs.volume_pct}
              onChange={(e) => setSoundPrefs({ ...soundPrefs, volume_pct: Number(e.target.value) })}
              className="w-full"
            />
          </div>
          <div>
            <label className="block text-slate-600 mb-1">Minimum Severity to Sound Alert</label>
            <select
              value={soundPrefs.min_sound_severity}
              onChange={(e) => setSoundPrefs({ ...soundPrefs, min_sound_severity: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg"
            >
              <option value="low">Low & Above</option>
              <option value="medium">Medium & Above</option>
              <option value="high">High & Critical Only</option>
              <option value="critical">Critical Only</option>
            </select>
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={soundPrefs.desktop_notifications_enabled}
              onChange={async (e) => {
                if (e.target.checked) {
                  await requestBrowserNotificationPermission();
                }
                setSoundPrefs({ ...soundPrefs, desktop_notifications_enabled: e.target.checked });
              }}
              className="rounded border-slate-300"
            />
            <span className="font-medium text-slate-800">Enable desktop browser notifications (when permitted by browser)</span>
          </label>
          <div className="flex items-center gap-2 pt-2">
            <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#0F294A] rounded-lg">
              Save Preferences
            </button>
            <button type="button" onClick={testChime} className="px-4 py-2 font-semibold text-[#0D9488] bg-teal-50 border border-teal-200 rounded-lg">
              Test Alert Chime
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

interface ManualIncomeRecord {
  id: string;
  entry_number: string;
  business_date: string;
  receipt_number: string | null;
  payment_reference: string | null;
  source_channel: string;
  payment_method: string;
  amount: string;
  description: string;
  status: string;
  recorded_by_name?: string | null;
  created_at: string;
}

export const DuplicateRevenueView: React.FC<{
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
}> = ({ lang, calendarMode, currentUser }) => {
  const t = translations[lang];
  const canInvestigate = currentUser.is_super_admin || currentUser.permissions.includes("duplicate_revenue.investigate");
  const canResolve = currentUser.is_super_admin || currentUser.permissions.includes("duplicate_revenue.resolve");
  const canCreateManual = currentUser.is_super_admin || currentUser.permissions.includes("finance.expenses.manage");

  const [alerts, setAlerts] = useState<DuplicateRevenueAlert[]>([]);
  const [manuals, setManuals] = useState<ManualIncomeRecord[]>([]);
  const [selected, setSelected] = useState<DuplicateRevenueAlert | null>(null);
  const [statusChoice, setStatusChoice] = useState<"UNDER_INVESTIGATION" | "FALSE_POSITIVE" | "CONFIRMED_DUPLICATE" | "NEEDS_CORRECTION">("CONFIRMED_DUPLICATE");
  const [reverseTarget, setReverseTarget] = useState<"none" | "a" | "b">("none");
  const [resNotes, setResNotes] = useState("");
  const [manualForm, setManualForm] = useState({
    receipt_number: "",
    payment_method: "cash",
    amount: "",
    description: "",
  });
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAll = async () => {
    const [aList, mList] = await Promise.all([
      apiRequest<DuplicateRevenueAlert[]>("/security/duplicate-revenue"),
      apiRequest<ManualIncomeRecord[]>("/finance/manual-income"),
    ]);
    setAlerts(aList);
    setManuals(mList);
    if (selected) {
      setSelected(aList.find((a) => a.id === selected.id) || null);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleResolve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setMsg(null);
    const payload: Record<string, unknown> = {
      status: statusChoice,
      resolution_type: statusChoice,
      resolution_notes: resNotes.trim() || null,
    };
    if (reverseTarget === "a") {
      payload.reverse_record_type = selected.record_a_type;
      payload.reverse_record_id = selected.record_a_id;
    } else if (reverseTarget === "b") {
      payload.reverse_record_type = selected.record_b_type;
      payload.reverse_record_id = selected.record_b_id;
    }
    try {
      const updated = await apiRequest<DuplicateRevenueAlert>(`/security/duplicate-revenue/${selected.id}/resolve`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setSelected(updated);
      setResNotes("");
      setReverseTarget("none");
      setMsg({ type: "ok", text: `Updated ${updated.alert_number} (${updated.status}).` });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Resolution failed." });
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest("/finance/manual-income", {
        method: "POST",
        body: JSON.stringify({
          receipt_number: manualForm.receipt_number.trim() || null,
          payment_method: manualForm.payment_method,
          amount: manualForm.amount,
          description: manualForm.description,
        }),
      });
      setManualForm({ receipt_number: "", payment_method: "cash", amount: "", description: "" });
      setMsg({ type: "ok", text: "Manual income entry recorded and checked against POS sales." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to save manual income." });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <CopyCheck className="w-6 h-6 text-[#D97706]" />
          {t.navDuplicateRevenue || "Duplicate Revenue Guard & Receipt Matching"}
        </h2>
        <p className="text-sm text-slate-500 mt-1">
          Detects exact duplicate receipt numbers (Rule A/D), rapid identical repeat sales (Rule B), and POS vs Manual Income overlaps (Rule C) with non-destructive reversal.
        </p>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{msg.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-semibold text-sm text-slate-900">
            Detected Duplicate Revenue Alerts ({alerts.length})
          </div>
          {alerts.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {alerts.map((a) => (
                <button
                  key={a.id}
                  onClick={() => setSelected(a)}
                  className={`w-full text-left p-4 hover:bg-slate-50 flex items-start justify-between gap-3 ${selected?.id === a.id ? "bg-slate-50" : ""}`}
                >
                  <div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-[#0F294A]">{a.alert_number}</span>
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200">{a.rule_code}</span>
                      <span className="font-mono text-[10px] font-semibold text-[#DC2626]">Risk {a.risk_score}/100</span>
                    </div>
                    <p className="text-sm font-semibold text-slate-900 mt-1">{a.title}</p>
                    <p className="text-xs text-slate-500 mt-0.5">{a.explanation}</p>
                  </div>
                  <div className="text-right shrink-0 text-xs">
                    <span className="px-2 py-0.5 rounded border border-slate-200 bg-white uppercase text-[10px] font-semibold">{a.status}</span>
                    <p className="font-mono font-semibold text-slate-900 mt-1 tabular-nums">{formatETB(a.record_a_amount)}</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 text-xs">
          <h3 className="text-sm font-semibold text-slate-900">Side-by-Side Comparison & Resolution</h3>
          {!selected ? (
            <p className="text-slate-500">Select an alert to compare Record A vs Record B side by side and resolve or reverse duplicates.</p>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                  <p className="text-[10px] font-semibold uppercase text-slate-500">Record A ({selected.record_a_type})</p>
                  <p className="font-mono font-semibold text-[#0F294A]">{selected.record_a_ref}</p>
                  <p className="font-mono font-bold tabular-nums">{formatETB(selected.record_a_amount)}</p>
                  <p className="text-slate-600">{selected.record_a_actor || "Staff"}</p>
                  <p className="text-[10px] text-slate-400 font-mono">{formatDisplayDate(selected.record_a_time, calendarMode, lang, true)}</p>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                  <p className="text-[10px] font-semibold uppercase text-slate-500">Record B ({selected.record_b_type})</p>
                  <p className="font-mono font-semibold text-[#0F294A]">{selected.record_b_ref}</p>
                  <p className="font-mono font-bold tabular-nums">{formatETB(selected.record_b_amount)}</p>
                  <p className="text-slate-600">{selected.record_b_actor || "Staff"}</p>
                  <p className="text-[10px] text-slate-400 font-mono">{formatDisplayDate(selected.record_b_time, calendarMode, lang, true)}</p>
                </div>
              </div>

              {(canInvestigate || canResolve) && (
                <form onSubmit={handleResolve} className="space-y-2.5 border-t border-slate-200 pt-3">
                  <select value={statusChoice} onChange={(e) => setStatusChoice(e.target.value as typeof statusChoice)} className="w-full px-3 py-2 border border-slate-300 rounded-lg">
                    <option value="UNDER_INVESTIGATION">Mark Under Investigation</option>
                    {canResolve && <option value="CONFIRMED_DUPLICATE">Confirm Duplicate</option>}
                    {canResolve && <option value="FALSE_POSITIVE">Mark False Positive (Legitimate Distinct Sale)</option>}
                    {canResolve && <option value="NEEDS_CORRECTION">Needs Manual Correction</option>}
                  </select>
                  {canResolve && statusChoice === "CONFIRMED_DUPLICATE" && (
                    <select value={reverseTarget} onChange={(e) => setReverseTarget(e.target.value as typeof reverseTarget)} className="w-full px-3 py-2 border border-slate-300 rounded-lg">
                      <option value="none">No automatic record reversal</option>
                      <option value="a">Non-destructively reverse Record A ({selected.record_a_ref})</option>
                      <option value="b">Non-destructively reverse Record B ({selected.record_b_ref})</option>
                    </select>
                  )}
                  <textarea required rows={2} value={resNotes} onChange={(e) => setResNotes(e.target.value)} placeholder="Resolution audit notes..." className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                  <button type="submit" className="w-full py-2 font-semibold text-white bg-[#0F294A] rounded-lg">
                    Save Duplicate Decision
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>

      {canCreateManual && (
        <form onSubmit={handleCreateManual} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Record Manual / External Cash-Sheet Income (Auto-Checked Against POS)</h3>
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <input placeholder="Receipt / Ref #" value={manualForm.receipt_number} onChange={(e) => setManualForm({ ...manualForm, receipt_number: e.target.value })} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            <select value={manualForm.payment_method} onChange={(e) => setManualForm({ ...manualForm, payment_method: e.target.value })} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
              <option value="cash">Cash</option>
              <option value="mobile_transfer">Mobile Transfer</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="card">Card</option>
            </select>
            <input required type="number" step="0.01" min="0.01" placeholder="Amount (ETB) *" value={manualForm.amount} onChange={(e) => setManualForm({ ...manualForm, amount: e.target.value })} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            <input required placeholder="Description *" value={manualForm.description} onChange={(e) => setManualForm({ ...manualForm, description: e.target.value })} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] rounded-lg">Save Manual Income</button>
          </div>
        </form>
      )}

      {manuals.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-900">Manual Income Ledger ({manuals.length})</div>
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Entry #</th>
                <th className="text-left px-4 py-2.5 font-medium">Receipt #</th>
                <th className="text-left px-4 py-2.5 font-medium">Description</th>
                <th className="text-left px-4 py-2.5 font-medium">Method</th>
                <th className="text-right px-4 py-2.5 font-medium">Amount</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {manuals.map((m) => (
                <tr key={m.id}>
                  <td className="px-4 py-2.5 font-mono font-semibold">{m.entry_number}</td>
                  <td className="px-4 py-2.5 font-mono">{m.receipt_number || "—"}</td>
                  <td className="px-4 py-2.5">{m.description}</td>
                  <td className="px-4 py-2.5 capitalize">{m.payment_method.replace("_", " ")}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">{formatETB(m.amount)}</td>
                  <td className="px-4 py-2.5 uppercase font-semibold">
                    <span className={m.status === "reversed" ? "text-[#DC2626]" : "text-[#16A34A]"}>{m.status}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

