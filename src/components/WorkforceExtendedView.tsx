import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Clock, ShieldAlert, UtensilsCrossed } from "lucide-react";
import { apiRequest } from "../services/api";
import { AuthUser } from "../types/api";
import { CalendarMode, formatDisplayDate, formatETB, LanguageCode } from "../utils/formatters";

export const WorkforceExtendedView: React.FC<{
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
}> = ({ lang, calendarMode, currentUser }) => {
  const canManageAttendance = currentUser.is_super_admin || currentUser.permissions.includes("attendance.manage");
  const canViewAlerts = currentUser.is_super_admin || currentUser.permissions.includes("security.alerts.view");
  const canManageAlerts = currentUser.is_super_admin || currentUser.permissions.includes("security.alerts.manage");

  const [tab, setTab] = useState<"handovers" | "leave" | "overtime" | "meals" | "analytics" | "fraud">("handovers");
  const [handovers, setHandovers] = useState<any[]>([]);
  const [leaves, setLeaves] = useState<any[]>([]);
  const [overtimes, setOvertimes] = useState<any[]>([]);
  const [meals, setMeals] = useState<any[]>([]);
  const [analytics, setAnalytics] = useState<any | null>(null);
  const [fraudAlerts, setFraudAlerts] = useState<any[]>([]);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Forms
  const [stationName, setStationName] = useState("Main Cafeteria Counter");
  const [cashNote, setCashNote] = useState("");
  const [stockNote, setStockNote] = useState("");
  const [leaveType, setLeaveType] = useState("annual");
  const [leaveStart, setLeaveStart] = useState(new Date().toISOString().slice(0, 10));
  const [leaveEnd, setLeaveEnd] = useState(new Date().toISOString().slice(0, 10));
  const [leaveReason, setLeaveReason] = useState("");
  const [otDate, setOtDate] = useState(new Date().toISOString().slice(0, 10));
  const [otMins, setOtMins] = useState("60");
  const [otReason, setOtReason] = useState("");

  const loadAll = async () => {
    try {
      const [h, l, o] = await Promise.all([
        apiRequest<any[]>("/workforce/handovers"),
        apiRequest<any[]>("/workforce/leave-requests"),
        apiRequest<any[]>("/workforce/overtime-requests"),
      ]);
      setHandovers(h);
      setLeaves(l);
      setOvertimes(o);
    } catch {
      // ignore
    }
    try {
      const [m, an] = await Promise.all([
        apiRequest<any[]>("/workforce/staff-meals"),
        apiRequest<any>("/workforce/labor-analytics"),
      ]);
      setMeals(m);
      setAnalytics(an);
    } catch {
      // ignore if user lacks employees.view
    }
    if (canViewAlerts) {
      try {
        setFraudAlerts(await apiRequest<any[]>("/workforce/fraud-alerts"));
      } catch {
        setFraudAlerts([]);
      }
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const submitHandover = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    await apiRequest("/workforce/handovers", {
      method: "POST",
      body: JSON.stringify({ station_name: stationName, cash_drawer_note: cashNote, stock_note: stockNote }),
    });
    setCashNote("");
    setStockNote("");
    setMsg({ type: "ok", text: "Shift handover submitted." });
    loadAll();
  };

  const submitLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    await apiRequest("/workforce/leave-requests", {
      method: "POST",
      body: JSON.stringify({ leave_type: leaveType, start_date: leaveStart, end_date: leaveEnd, reason: leaveReason }),
    });
    setLeaveReason("");
    setMsg({ type: "ok", text: "Leave request submitted." });
    loadAll();
  };

  const reviewLeave = async (id: string, decision: "approved" | "rejected") => {
    setMsg(null);
    try {
      await apiRequest(`/workforce/leave-requests/${id}/review`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      });
      setMsg({ type: "ok", text: `Leave request ${decision}.` });
      loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Review failed." });
    }
  };

  const submitOvertime = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    await apiRequest("/workforce/overtime-requests", {
      method: "POST",
      body: JSON.stringify({ work_date: otDate, requested_minutes: Number(otMins), reason: otReason }),
    });
    setOtReason("");
    setMsg({ type: "ok", text: "Overtime request submitted." });
    loadAll();
  };

  const reviewOvertime = async (id: string, decision: "approved" | "rejected") => {
    setMsg(null);
    try {
      await apiRequest(`/workforce/overtime-requests/${id}/review`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      });
      setMsg({ type: "ok", text: `Overtime request ${decision}.` });
      loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Review failed." });
    }
  };

  const resolveFraud = async (id: string, status: "resolved" | "dismissed") => {
    await apiRequest(`/workforce/fraud-alerts/${id}/investigate`, {
      method: "POST",
      body: JSON.stringify({ status, resolution_notes: `Marked ${status} by ${currentUser.full_name}` }),
    });
    loadAll();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Workforce Operations & Approvals</h2>
          <p className="text-sm text-slate-500 mt-1">
            Shift handovers, leave & overtime workflows (with segregation of duties), staff meal monitoring, and labor analytics.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 p-1 rounded-lg text-xs font-semibold">
          {[
            ["handovers", "Shift Handovers"],
            ["leave", `Leave (${leaves.filter((l) => l.status === "pending").length})`],
            ["overtime", `Overtime (${overtimes.filter((o) => o.status === "pending").length})`],
            ["meals", "Staff Meals"],
            ["analytics", "Labor Analytics"],
            ...(canViewAlerts ? [["fraud", `Workforce Alerts (${fraudAlerts.filter((a) => a.status === "open").length})`]] : []),
          ].map(([k, lbl]) => (
            <button
              key={k}
              onClick={() => setTab(k as typeof tab)}
              className={`px-3 py-1.5 rounded-md whitespace-nowrap ${tab === k ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      {tab === "handovers" && (
        <div className="space-y-4 text-xs">
          <form onSubmit={submitHandover} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3">
            <input required value={stationName} onChange={(e) => setStationName(e.target.value)} placeholder="Station" className="px-3 py-2 border border-slate-300 rounded-lg" />
            <input value={cashNote} onChange={(e) => setCashNote(e.target.value)} placeholder="Cash drawer note" className="px-3 py-2 border border-slate-300 rounded-lg" />
            <input value={stockNote} onChange={(e) => setStockNote(e.target.value)} placeholder="Stock / prep note" className="px-3 py-2 border border-slate-300 rounded-lg" />
            <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#0F294A] rounded-lg">Submit Handover</button>
          </form>
          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
            {handovers.map((h) => (
              <div key={h.id} className="p-4 flex justify-between gap-4">
                <div>
                  <p className="font-semibold text-slate-900">{h.handover_number} · {h.station_name} ({h.handover_date})</p>
                  <p className="text-slate-600 mt-0.5">Cash: {h.cash_drawer_note || "—"} · Stock: {h.stock_note || "—"}</p>
                </div>
                <span className="text-slate-500">{h.outgoing_name || "Staff"}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "leave" && (
        <div className="space-y-4 text-xs">
          <form onSubmit={submitLeave} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-5 gap-3">
            <select value={leaveType} onChange={(e) => setLeaveType(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg">
              <option value="annual">Annual Leave</option>
              <option value="sick">Sick Leave</option>
              <option value="emergency">Emergency Leave</option>
            </select>
            <input type="date" value={leaveStart} onChange={(e) => setLeaveStart(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg" />
            <input type="date" value={leaveEnd} onChange={(e) => setLeaveEnd(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg" />
            <input required placeholder="Reason *" value={leaveReason} onChange={(e) => setLeaveReason(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg" />
            <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#0F294A] rounded-lg">Request Leave</button>
          </form>
          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
            {leaves.map((l) => (
              <div key={l.id} className="p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="font-semibold text-slate-900">{l.request_number} · {l.employee_name} ({l.leave_type})</p>
                  <p className="text-slate-500">{l.start_date} to {l.end_date} ({l.days_count}d) · {l.reason}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="uppercase font-semibold">{l.status}</span>
                  {l.status === "pending" && canManageAttendance && (
                    <>
                      <button onClick={() => reviewLeave(l.id, "approved")} className="px-2.5 py-1 bg-[#16A34A] text-white rounded">Approve</button>
                      <button onClick={() => reviewLeave(l.id, "rejected")} className="px-2.5 py-1 bg-slate-200 text-slate-800 rounded">Reject</button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "overtime" && (
        <div className="space-y-4 text-xs">
          <form onSubmit={submitOvertime} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3">
            <input type="date" value={otDate} onChange={(e) => setOtDate(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg" />
            <input type="number" min="15" step="15" value={otMins} onChange={(e) => setOtMins(e.target.value)} placeholder="Minutes" className="px-3 py-2 font-mono border border-slate-300 rounded-lg" />
            <input required placeholder="Overtime Reason *" value={otReason} onChange={(e) => setOtReason(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg" />
            <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#0F294A] rounded-lg">Request Overtime</button>
          </form>
          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
            {overtimes.map((o) => (
              <div key={o.id} className="p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="font-semibold text-slate-900">{o.request_number} · {o.employee_name} ({o.requested_minutes} mins)</p>
                  <p className="text-slate-500">{o.work_date} · {o.reason}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="uppercase font-semibold">{o.status}</span>
                  {o.status === "pending" && canManageAttendance && (
                    <>
                      <button onClick={() => reviewOvertime(o.id, "approved")} className="px-2.5 py-1 bg-[#16A34A] text-white rounded">Approve</button>
                      <button onClick={() => reviewOvertime(o.id, "rejected")} className="px-2.5 py-1 bg-slate-200 text-slate-800 rounded">Reject</button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "meals" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden text-xs">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center gap-2 font-semibold text-slate-900">
            <UtensilsCrossed className="w-4 h-4 text-[#0D9488]" />
            Logged Staff Meals ({meals.length}) — Use POS Staff Meal Toggle to record new items with inventory deduction
          </div>
          <div className="divide-y divide-slate-100">
            {meals.map((m) => (
              <div key={m.id} className="px-5 py-3 flex items-center justify-between gap-4">
                <div>
                  <p className="font-semibold text-slate-900">{m.meal_number} · {m.staff_name || "Staff"}</p>
                  <p className="text-slate-500">{m.items_summary} · {formatDisplayDate(m.created_at, calendarMode, lang, true)}</p>
                </div>
                <span className="font-mono font-semibold tabular-nums">{formatETB(m.meal_value_etb)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "analytics" && analytics && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-slate-500 uppercase font-medium">Worked Hours (Month)</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums flex items-center gap-2">
              <Clock className="w-5 h-5 text-[#0D9488]" />
              {analytics.worked_hours}h
            </p>
            <p className="text-slate-500 mt-1">Overtime: {analytics.overtime_hours}h · Late: {analytics.late_minutes_total}m</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-slate-500 uppercase font-medium">Staff Meal Benefit Cost</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{formatETB(analytics.staff_meals_cost_etb)}</p>
            <p className="text-slate-500 mt-1">{analytics.staff_meals_count} logged staff meals</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-slate-500 uppercase font-medium">Monthly Cafeteria Sales</p>
            <p className="text-2xl font-bold text-[#16A34A] mt-1 tabular-nums">{formatETB(analytics.monthly_net_sales_etb)}</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-slate-500 uppercase font-medium">Payroll Cost (GM Only)</p>
            <p className="text-2xl font-bold text-[#0F294A] mt-1 tabular-nums">
              {analytics.payroll_cost_etb !== null ? formatETB(analytics.payroll_cost_etb) : "Restricted"}
            </p>
          </div>
        </div>
      )}

      {tab === "fraud" && (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 text-xs">
          {fraudAlerts.length === 0 ? (
            <p className="p-8 text-center text-slate-500">No workforce fraud alerts recorded.</p>
          ) : (
            fraudAlerts.map((a) => (
              <div key={a.id} className="p-4 flex items-start justify-between gap-4">
                <div>
                  <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-[#DC2626]" />
                    {a.alert_number} · {a.title} ({a.employee_name || "Staff"})
                  </p>
                  <p className="text-slate-600 mt-0.5">{a.explanation}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="uppercase font-semibold">{a.status}</span>
                  {a.status === "open" && canManageAlerts && (
                    <button onClick={() => resolveFraud(a.id, "resolved")} className="px-2.5 py-1 bg-[#0F294A] text-white rounded">
                      Resolve
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
