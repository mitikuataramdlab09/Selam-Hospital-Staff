import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Coffee,
  Download,
  Loader2,
  Play,
  RefreshCw,
  Square,
  UploadCloud,
  X,
} from "lucide-react";
import {
  AttendanceCorrectionItem,
  AttendanceRecordItem,
  AttendanceRuleItem,
  AuthUser,
  EmployeeItem,
} from "../types/api";
import { ApiError, apiRequest, downloadReportFile } from "../services/api";
import { CalendarMode, LanguageCode, formatDateTimeValue } from "../utils/formatters";

interface AttendanceManagementViewProps {
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
}

interface OfflineEvent {
  client_sync_id: string;
  action: "clock_in" | "clock_out" | "break_start" | "break_end";
  occurred_at: string;
  notes?: string;
}

const OFFLINE_QUEUE_KEY = "selam_offline_attendance_queue_v1";

export const AttendanceManagementView: React.FC<AttendanceManagementViewProps> = ({
  lang,
  calendarMode,
  currentUser,
}) => {
  const canViewAll = currentUser.is_super_admin || currentUser.permissions.includes("attendance.view");
  const canManage = currentUser.is_super_admin || currentUser.permissions.includes("attendance.manage");

  const [tab, setTab] = useState<"clock" | "records" | "corrections" | "reports" | "rules">(
    canViewAll ? "records" : "clock"
  );
  const [myRecords, setMyRecords] = useState<AttendanceRecordItem[]>([]);
  const [allRecords, setAllRecords] = useState<AttendanceRecordItem[]>([]);
  const [corrections, setCorrections] = useState<AttendanceCorrectionItem[]>([]);
  const [rule, setRule] = useState<AttendanceRuleItem | null>(null);
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null);

  const [offlineQueue, setOfflineQueue] = useState<OfflineEvent[]>(() => {
    try {
      const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
      return raw ? (JSON.parse(raw) as OfflineEvent[]) : [];
    } catch {
      return [];
    }
  });

  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Filters
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(new Date().toISOString().slice(0, 10));
  const [statusFilter, setStatusFilter] = useState("");
  const [reportType, setReportType] = useState("daily");

  // Manual Entry Form
  const [manualEmpId, setManualEmpId] = useState("");
  const [manualDate, setManualDate] = useState(new Date().toISOString().slice(0, 10));
  const [manualStatus, setManualStatus] = useState("Present");
  const [manualIn, setManualIn] = useState("08:00");
  const [manualOut, setManualOut] = useState("16:00");
  const [manualBreak, setManualBreak] = useState("30");
  const [manualNotes, setManualNotes] = useState("");

  // Correction Form
  const [corrRecordId, setCorrRecordId] = useState("");
  const [corrType, setCorrType] = useState("missing_clock_out");
  const [corrOutTime, setCorrOutTime] = useState("");
  const [corrReason, setCorrReason] = useState("");

  // Rules Form
  const [ruleForm, setRuleForm] = useState({
    grace_period_minutes: 15,
    standard_daily_hours: "8.00",
    default_shift_start_time: "08:00:00",
    default_shift_end_time: "16:00:00",
    overtime_enabled: false,
    overtime_min_minutes: 30,
    allow_offline_sync: true,
  });

  const persistQueue = (q: OfflineEvent[]) => {
    setOfflineQueue(q);
    try {
      localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(q));
    } catch {
      // ignore storage quota errors
    }
  };

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [myRes, corrRes, ruleRes] = await Promise.all([
        apiRequest<AttendanceRecordItem[]>("/attendance/my"),
        apiRequest<AttendanceCorrectionItem[]>("/attendance/corrections"),
        apiRequest<AttendanceRuleItem>("/attendance/rules"),
      ]);
      setMyRecords(myRes);
      setCorrections(corrRes);
      setRule(ruleRes);
      setRuleForm({
        grace_period_minutes: ruleRes.grace_period_minutes,
        standard_daily_hours: ruleRes.standard_daily_hours,
        default_shift_start_time: ruleRes.default_shift_start_time,
        default_shift_end_time: ruleRes.default_shift_end_time,
        overtime_enabled: ruleRes.overtime_enabled,
        overtime_min_minutes: ruleRes.overtime_min_minutes,
        allow_offline_sync: ruleRes.allow_offline_sync,
      });

      if (canViewAll) {
        const qs = new URLSearchParams({ start_date: startDate, end_date: endDate });
        if (statusFilter) qs.set("status", statusFilter);
        const [dashRes, recRes, empRes] = await Promise.all([
          apiRequest<Record<string, unknown>>("/attendance/dashboard"),
          apiRequest<AttendanceRecordItem[]>(`/attendance/records?${qs.toString()}`),
          apiRequest<{ items: EmployeeItem[] }>("/employees?limit=200"),
        ]);
        setDashboard(dashRes);
        setAllRecords(recRes);
        setEmployees(empRes.items);
        if (!manualEmpId && empRes.items.length > 0) {
          setManualEmpId(empRes.items[0].id);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load attendance data.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [startDate, endDate, statusFilter]);

  const handleSelfClock = async (action: "clock_in" | "clock_out" | "break_start" | "break_end") => {
    setActionBusy(true);
    setError(null);
    setSuccess(null);
    const endpointMap = {
      clock_in: "/attendance/clock-in",
      clock_out: "/attendance/clock-out",
      break_start: "/attendance/break-start",
      break_end: "/attendance/break-end",
    };
    const syncId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const nowIso = new Date().toISOString();
    try {
      await apiRequest(endpointMap[action], {
        method: "POST",
        body: JSON.stringify({ client_sync_id: syncId, recorded_at: nowIso }),
      });
      setSuccess(`Recorded ${action.replace("_", " ")} successfully.`);
      await loadData();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) {
        const queued: OfflineEvent = { client_sync_id: syncId, action, occurred_at: nowIso };
        persistQueue([...offlineQueue, queued]);
        setSuccess("Connection unavailable: event saved to local offline sync queue.");
      } else {
        setError(err instanceof Error ? err.message : "Attendance action rejected.");
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleSyncOfflineQueue = async () => {
    if (offlineQueue.length === 0) return;
    setActionBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{
        synced_count: number;
        duplicate_count: number;
        conflict_count: number;
        conflicts: Array<{ client_sync_id: string; reason: string }>;
      }>("/attendance/sync", {
        method: "POST",
        body: JSON.stringify({ items: offlineQueue }),
      });
      persistQueue([]);
      setSuccess(
        `Offline sync complete: ${res.synced_count} synced, ${res.duplicate_count} duplicates skipped, ${res.conflict_count} conflicts flagged.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Offline sync failed.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleManualEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualEmpId) return;
    setActionBusy(true);
    setError(null);
    try {
      await apiRequest("/attendance/manual", {
        method: "POST",
        body: JSON.stringify({
          employee_id: manualEmpId,
          attendance_date: manualDate,
          clock_in_at: manualIn ? `${manualDate}T${manualIn}:00+03:00` : null,
          clock_out_at: manualOut ? `${manualDate}T${manualOut}:00+03:00` : null,
          total_break_minutes: Number(manualBreak) || 0,
          status: manualStatus,
          notes: manualNotes.trim() || null,
        }),
      });
      setManualNotes("");
      setSuccess("Manual attendance record saved.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save manual attendance.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleSubmitCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!corrRecordId || !corrReason.trim()) return;
    setActionBusy(true);
    setError(null);
    try {
      const rec = [...myRecords, ...allRecords].find((r) => r.id === corrRecordId);
      await apiRequest("/attendance/corrections", {
        method: "POST",
        body: JSON.stringify({
          attendance_record_id: corrRecordId,
          request_type: corrType,
          requested_clock_out_at:
            corrOutTime && rec ? `${rec.attendance_date}T${corrOutTime}:00+03:00` : null,
          reason: corrReason.trim(),
        }),
      });
      setCorrReason("");
      setSuccess("Correction request submitted for manager review.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit correction.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleReviewCorrection = async (id: string, decision: "approved" | "rejected") => {
    setActionBusy(true);
    setError(null);
    try {
      await apiRequest(`/attendance/corrections/${id}/review`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          review_notes: decision === "approved" ? "Verified and approved" : "Rejected upon review",
        }),
      });
      setSuccess(`Correction request ${decision}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Review failed.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionBusy(true);
    setError(null);
    try {
      const updated = await apiRequest<AttendanceRuleItem>("/attendance/rules", {
        method: "PUT",
        body: JSON.stringify(ruleForm),
      });
      setRule(updated);
      setSuccess("Attendance rules updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update rules.");
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {lang === "am" ? "የሠራተኞች መገኘት ክትትል" : "Attendance Management"}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Africa/Addis_Ababa · Real-time clock in/out, breaks, overtime, corrections, and offline sync
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Offline Queue Banner */}
      {offlineQueue.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-amber-800">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{offlineQueue.length} offline attendance event(s) waiting to sync to PostgreSQL.</span>
          </div>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void handleSyncOfflineQueue()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-amber-700 text-white rounded-lg"
          >
            <UploadCloud className="w-3.5 h-3.5" /> Sync Now
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200">
        {[
          { id: "clock", label: "My Time Clock" },
          ...(canViewAll ? [{ id: "records", label: "Daily & Attendance Records" }] : []),
          { id: "corrections", label: "Correction Requests" },
          ...(canViewAll ? [{ id: "reports", label: "Attendance Reports" }] : []),
          ...(canManage ? [{ id: "rules", label: "Rules & Settings" }] : []),
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id as typeof tab)}
            className={`px-4 py-2 text-xs font-semibold border-b-2 transition-colors ${
              tab === item.id ? "border-[#0D9488] text-[#0F294A]" : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)}><X className="w-4 h-4" /></button>
        </div>
      )}
      {success && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 flex justify-between">
          <span>{success}</span>
          <button onClick={() => setSuccess(null)}><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* Manager Dashboard Strip */}
      {canViewAll && dashboard && (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          {[
            { label: "Active Staff", val: dashboard.total_active_employees, color: "text-[#0F294A]" },
            { label: "Present Today", val: dashboard.present_count, color: "text-[#16A34A]" },
            { label: "Late Today", val: dashboard.late_count, color: "text-amber-600" },
            { label: "Absent", val: dashboard.absent_count, color: "text-red-600" },
            { label: "Incomplete", val: dashboard.incomplete_count, color: "text-slate-700" },
            { label: "Pending Corrections", val: dashboard.pending_corrections_count, color: "text-[#0D9488]" },
          ].map((k) => (
            <div key={k.label} className="bg-white border border-slate-200 rounded-xl p-3.5">
              <p className="text-[11px] text-slate-500 font-medium">{k.label}</p>
              <p className={`text-xl font-bold tabular-nums mt-0.5 ${k.color}`}>{String(k.val ?? 0)}</p>
            </div>
          ))}
        </div>
      )}

      {/* TAB: TIME CLOCK */}
      {tab === "clock" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Clock className="w-5 h-5 text-[#0D9488]" />
              <div>
                <h2 className="text-sm font-bold text-slate-900">Self-Service Time Clock</h2>
                <p className="text-[11px] text-slate-500">
                  Grace: {rule?.grace_period_minutes ?? 15}m · Standard: {rule?.standard_daily_hours ?? "8.00"}h
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleSelfClock("clock_in")}
                className="flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold bg-[#0F294A] hover:bg-[#0D9488] text-white rounded-lg"
              >
                <Play className="w-3.5 h-3.5" /> Clock In
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleSelfClock("clock_out")}
                className="flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold bg-slate-800 hover:bg-slate-900 text-white rounded-lg"
              >
                <Square className="w-3.5 h-3.5" /> Clock Out
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleSelfClock("break_start")}
                className="flex items-center justify-center gap-1.5 py-2 text-xs font-semibold border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg"
              >
                <Coffee className="w-3.5 h-3.5" /> Start Break
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleSelfClock("break_end")}
                className="flex items-center justify-center gap-1.5 py-2 text-xs font-semibold border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> End Break
              </button>
            </div>
          </div>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 text-xs font-bold text-slate-900">
              My Recent Attendance
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2">Date</th>
                    <th className="px-4 py-2">Shift</th>
                    <th className="px-4 py-2">Clock In</th>
                    <th className="px-4 py-2">Clock Out</th>
                    <th className="px-4 py-2">Worked</th>
                    <th className="px-4 py-2">Late</th>
                    <th className="px-4 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {myRecords.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                        No attendance logs found for your linked employee profile.
                      </td>
                    </tr>
                  ) : (
                    myRecords.map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-2 font-medium">{r.attendance_date}</td>
                        <td className="px-4 py-2 text-slate-600">{r.shift_name || "Default"}</td>
                        <td className="px-4 py-2 font-mono">{r.clock_in_at ? formatDateTimeValue(r.clock_in_at, calendarMode, lang) : "—"}</td>
                        <td className="px-4 py-2 font-mono">{r.clock_out_at ? formatDateTimeValue(r.clock_out_at, calendarMode, lang) : "—"}</td>
                        <td className="px-4 py-2 tabular-nums">{r.total_worked_minutes}m</td>
                        <td className="px-4 py-2 tabular-nums text-amber-600">{r.late_minutes}m</td>
                        <td className="px-4 py-2 font-semibold">{r.status}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB: RECORDS & MANUAL ENTRY */}
      {tab === "records" && canViewAll && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center gap-2.5">
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
              <span className="text-xs text-slate-400">to</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">All Statuses</option>
                {["Present", "Late", "Absent", "Half Day", "On Leave", "Incomplete Attendance"].map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Employee</th>
                    <th className="px-4 py-2.5">Department</th>
                    <th className="px-4 py-2.5">In / Out</th>
                    <th className="px-4 py-2.5">Worked</th>
                    <th className="px-4 py-2.5">Late / OT</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {allRecords.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No attendance records in this date range.
                      </td>
                    </tr>
                  ) : (
                    allRecords.map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-2.5 font-mono">{r.attendance_date}</td>
                        <td className="px-4 py-2.5">
                          <span className="font-mono text-[#0F294A] font-semibold mr-1.5">{r.employee_code}</span>
                          {r.employee_name}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">{r.department_name}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px]">
                          {r.clock_in_at ? r.clock_in_at.slice(11, 16) : "—"} / {r.clock_out_at ? r.clock_out_at.slice(11, 16) : "—"}
                        </td>
                        <td className="px-4 py-2.5 tabular-nums">{r.total_worked_minutes}m</td>
                        <td className="px-4 py-2.5 tabular-nums">
                          {r.late_minutes}m · OT {r.overtime_minutes}m
                        </td>
                        <td className="px-4 py-2.5 font-semibold">
                          {r.status} {r.sync_conflict && <span className="text-red-600">(Conflict)</span>}
                        </td>
                        <td className="px-4 py-2.5 text-slate-500">{r.source}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {canManage && (
            <form onSubmit={handleManualEntry} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">Manual Attendance Entry</h3>
              <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5 text-xs">
                <select
                  value={manualEmpId}
                  onChange={(e) => setManualEmpId(e.target.value)}
                  className="md:col-span-2 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                >
                  {employees.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.employee_code} · {e.full_name}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  value={manualDate}
                  onChange={(e) => setManualDate(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
                <select
                  value={manualStatus}
                  onChange={(e) => setManualStatus(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                >
                  {["Present", "Late", "Absent", "Half Day", "On Leave", "Holiday", "Day Off"].map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <input
                  type="time"
                  value={manualIn}
                  onChange={(e) => setManualIn(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
                <input
                  type="time"
                  value={manualOut}
                  onChange={(e) => setManualOut(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex flex-wrap gap-2.5 text-xs">
                <input
                  type="number"
                  min={0}
                  value={manualBreak}
                  onChange={(e) => setManualBreak(e.target.value)}
                  placeholder="Break mins"
                  className="w-28 px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
                <input
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  placeholder="Manager note..."
                  className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
                <button
                  type="submit"
                  disabled={actionBusy}
                  className="px-4 py-1.5 font-semibold bg-[#0F294A] text-white rounded-lg"
                >
                  Save Manual Attendance
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB: CORRECTIONS */}
      {tab === "corrections" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5">Reason</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Review</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {corrections.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      No correction requests submitted.
                    </td>
                  </tr>
                ) : (
                  corrections.map((c) => (
                    <tr key={c.id}>
                      <td className="px-4 py-2.5 font-mono">{c.attendance_date}</td>
                      <td className="px-4 py-2.5">{c.employee_code} · {c.employee_name}</td>
                      <td className="px-4 py-2.5">{c.request_type}</td>
                      <td className="px-4 py-2.5 text-slate-600">{c.reason}</td>
                      <td className="px-4 py-2.5 font-semibold capitalize">{c.status}</td>
                      <td className="px-4 py-2.5 text-right space-x-2">
                        {canManage && c.status === "pending" && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleReviewCorrection(c.id, "approved")}
                              className="text-[#16A34A] font-semibold hover:underline"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleReviewCorrection(c.id, "rejected")}
                              className="text-red-600 font-semibold hover:underline"
                            >
                              Reject
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <form onSubmit={handleSubmitCorrection} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 h-fit text-xs">
            <h3 className="text-sm font-bold text-slate-900">Request Correction</h3>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Attendance Record</label>
              <select
                required
                value={corrRecordId}
                onChange={(e) => setCorrRecordId(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Select record...</option>
                {(myRecords.length > 0 ? myRecords : allRecords).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.attendance_date} · {r.employee_code} ({r.status})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Correction Type</label>
              <select
                value={corrType}
                onChange={(e) => setCorrType(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="missing_clock_in">Missing Clock In</option>
                <option value="missing_clock_out">Missing Clock Out</option>
                <option value="incorrect_time">Incorrect Time</option>
                <option value="incorrect_break">Incorrect Break</option>
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Requested Clock-Out Time (Optional)</label>
              <input
                type="time"
                value={corrOutTime}
                onChange={(e) => setCorrOutTime(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Reason *</label>
              <textarea
                required
                rows={2}
                value={corrReason}
                onChange={(e) => setCorrReason(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
            </div>
            <button
              type="submit"
              disabled={actionBusy}
              className="w-full py-2 font-semibold bg-[#0F294A] text-white rounded-lg"
            >
              Submit Correction Request
            </button>
          </form>
        </div>
      )}

      {/* TAB: REPORTS */}
      {tab === "reports" && canViewAll && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">Operational Attendance Reports</h3>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <select
              value={reportType}
              onChange={(e) => setReportType(e.target.value)}
              className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
            >
              <option value="daily">Daily Attendance</option>
              <option value="weekly">Weekly Summary</option>
              <option value="monthly">Monthly Summary</option>
              <option value="late">Late Arrivals</option>
              <option value="absence">Absences</option>
              <option value="early_departure">Early Departures</option>
              <option value="overtime">Overtime Summary</option>
              <option value="department">Department Breakdown</option>
              <option value="incomplete">Incomplete / Conflicts</option>
            </select>
            <button
              type="button"
              onClick={() =>
                void downloadReportFile(
                  `/attendance/reports?report_type=${reportType}&start_date=${startDate}&end_date=${endDate}&format=csv`,
                  `selam_attendance_${reportType}.csv`
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
            <button
              type="button"
              onClick={() =>
                void downloadReportFile(
                  `/attendance/reports?report_type=${reportType}&start_date=${startDate}&end_date=${endDate}&format=xlsx`,
                  `selam_attendance_${reportType}.xlsx`
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold bg-[#0F294A] text-white rounded-lg"
            >
              <Download className="w-3.5 h-3.5" /> Export Excel
            </button>
          </div>
        </div>
      )}

      {/* TAB: RULES */}
      {tab === "rules" && canManage && (
        <form onSubmit={handleSaveRules} className="bg-white border border-slate-200 rounded-xl p-5 max-w-xl space-y-3 text-xs">
          <h3 className="text-sm font-bold text-slate-900">Configurable Attendance Rules</h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-slate-700 mb-1">Grace Period (minutes)</label>
              <input
                type="number"
                min={0}
                value={ruleForm.grace_period_minutes}
                onChange={(e) => setRuleForm({ ...ruleForm, grace_period_minutes: Number(e.target.value) })}
                className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Standard Daily Hours</label>
              <input
                value={ruleForm.standard_daily_hours}
                onChange={(e) => setRuleForm({ ...ruleForm, standard_daily_hours: e.target.value })}
                className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Overtime Threshold (mins)</label>
              <input
                type="number"
                min={0}
                value={ruleForm.overtime_min_minutes}
                onChange={(e) => setRuleForm({ ...ruleForm, overtime_min_minutes: Number(e.target.value) })}
                className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex flex-col justify-end gap-2">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={ruleForm.overtime_enabled}
                  onChange={(e) => setRuleForm({ ...ruleForm, overtime_enabled: e.target.checked })}
                />
                <span>Enable Overtime Calculation</span>
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={ruleForm.allow_offline_sync}
                  onChange={(e) => setRuleForm({ ...ruleForm, allow_offline_sync: e.target.checked })}
                />
                <span>Allow Offline Sync</span>
              </label>
            </div>
          </div>
          <button type="submit" disabled={actionBusy} className="px-4 py-2 font-semibold bg-[#0F294A] text-white rounded-lg">
            {actionBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin inline mr-1" /> : null}
            Save Attendance Rules
          </button>
        </form>
      )}
    </div>
  );
};
