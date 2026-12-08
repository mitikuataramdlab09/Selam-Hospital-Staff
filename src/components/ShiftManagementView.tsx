import React, { useEffect, useState } from "react";
import {
  Calendar,
  Download,
  Loader2,
  Moon,
  Plus,
  RefreshCw,
  Users,
  X,
} from "lucide-react";
import {
  AuthUser,
  DepartmentItem,
  EmployeeItem,
  ShiftAssignmentItem,
  ShiftChangeRequestItem,
  ShiftTemplateItem,
} from "../types/api";
import { apiRequest, downloadReportFile } from "../services/api";
import { LanguageCode } from "../utils/formatters";

interface ShiftManagementViewProps {
  lang: LanguageCode;
  currentUser: AuthUser;
}

const WEEKDAYS = [
  { id: 0, label: "Mon" },
  { id: 1, label: "Tue" },
  { id: 2, label: "Wed" },
  { id: 3, label: "Thu" },
  { id: 4, label: "Fri" },
  { id: 5, label: "Sat" },
  { id: 6, label: "Sun" },
];

export const ShiftManagementView: React.FC<ShiftManagementViewProps> = ({ lang, currentUser }) => {
  const canViewAll = currentUser.is_super_admin || currentUser.permissions.includes("shifts.view");
  const canManage = currentUser.is_super_admin || currentUser.permissions.includes("shifts.manage");

  const [tab, setTab] = useState<"calendar" | "assign" | "templates" | "coverage" | "requests" | "reports">(
    "calendar"
  );
  const [calendarMode, setCalendarMode] = useState<"daily" | "weekly" | "monthly">("weekly");
  const [anchorDate, setAnchorDate] = useState(new Date().toISOString().slice(0, 10));

  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null);
  const [templates, setTemplates] = useState<ShiftTemplateItem[]>([]);
  const [assignments, setAssignments] = useState<ShiftAssignmentItem[]>([]);
  const [requests, setRequests] = useState<ShiftChangeRequestItem[]>([]);
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [coverage, setCoverage] = useState<{
    date: string;
    by_shift: Array<{
      shift_template_id: string;
      shift_name: string;
      assigned_count: number;
      max_staff_capacity: number;
      coverage_pct: number;
      understaffed: boolean;
    }>;
    by_department: Array<{
      department_id: string;
      department_name: string;
      assigned_count: number;
      understaffed: boolean;
    }>;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Assignment Form
  const [selectedEmpIds, setSelectedEmpIds] = useState<string[]>([]);
  const [assignTemplateId, setAssignTemplateId] = useState("");
  const [assignDate, setAssignDate] = useState(new Date().toISOString().slice(0, 10));
  const [isRecurring, setIsRecurring] = useState(false);
  const [recurEndDate, setRecurEndDate] = useState(new Date().toISOString().slice(0, 10));
  const [recurWeekdays, setRecurWeekdays] = useState<number[]>([0, 1, 2, 3, 4]);
  const [overrideCapacity, setOverrideCapacity] = useState(false);

  // Template Form
  const [tmplForm, setTmplForm] = useState({
    shift_name: "",
    shift_type: "custom",
    start_time: "08:00",
    end_time: "16:00",
    break_duration_minutes: 30,
    grace_period_minutes: 15,
    max_staff_capacity: 10,
  });

  // Shift Change Request Form
  const [reqShiftId, setReqShiftId] = useState("");
  const [reqType, setReqType] = useState("change_date");
  const [reqTargetDate, setReqTargetDate] = useState("");
  const [reqTargetTmpl, setReqTargetTmpl] = useState("");
  const [reqReason, setReqReason] = useState("");

  // Reports
  const [reportType, setReportType] = useState("weekly");

  const computeDateRange = (): [string, string] => {
    const d = new Date(`${anchorDate}T00:00:00`);
    if (calendarMode === "daily") return [anchorDate, anchorDate];
    if (calendarMode === "weekly") {
      const start = new Date(d);
      const end = new Date(d);
      end.setDate(end.getDate() + 6);
      return [start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)];
    }
    const start = new Date(d.getFullYear(), d.getMonth(), 1);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    return [start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)];
  };

  const loadData = async () => {
    setLoading(true);
    setError(null);
    const [rangeStart, rangeEnd] = computeDateRange();
    try {
      const [tmplRes, assignRes, reqRes] = await Promise.all([
        apiRequest<ShiftTemplateItem[]>("/shifts/templates"),
        apiRequest<ShiftAssignmentItem[]>(`/shifts/assignments?start_date=${rangeStart}&end_date=${rangeEnd}`),
        apiRequest<ShiftChangeRequestItem[]>("/shifts/change-requests"),
      ]);
      setTemplates(tmplRes);
      setAssignments(assignRes);
      setRequests(reqRes);
      if (!assignTemplateId && tmplRes.length > 0) setAssignTemplateId(tmplRes[0].id);

      if (canViewAll) {
        const [dashRes, covRes, empRes, deptRes] = await Promise.all([
          apiRequest<Record<string, unknown>>(`/shifts/dashboard?target_date=${anchorDate}`),
          apiRequest<typeof coverage>(`/shifts/coverage?target_date=${anchorDate}`),
          apiRequest<{ items: EmployeeItem[] }>("/employees?status=Active&limit=200"),
          apiRequest<DepartmentItem[]>("/departments"),
        ]);
        setDashboard(dashRes);
        setCoverage(covRes);
        setEmployees(empRes.items);
        setDepartments(deptRes);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load shift schedule.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [anchorDate, calendarMode]);

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedEmpIds.length === 0 || !assignTemplateId) {
      setError("Select at least one employee and a shift template.");
      return;
    }
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      if (isRecurring) {
        const res = await apiRequest<{ created_count: number; skipped_count: number }>("/shifts/assignments/recurring", {
          method: "POST",
          body: JSON.stringify({
            employee_ids: selectedEmpIds,
            shift_template_id: assignTemplateId,
            weekdays: recurWeekdays,
            start_date: assignDate,
            end_date: recurEndDate,
            override_capacity: overrideCapacity,
          }),
        });
        setSuccess(`Recurring shifts created: ${res.created_count} scheduled, ${res.skipped_count} skipped.`);
      } else {
        await apiRequest("/shifts/assignments", {
          method: "POST",
          body: JSON.stringify({
            employee_ids: selectedEmpIds,
            shift_template_id: assignTemplateId,
            assignment_date: assignDate,
            override_capacity: overrideCapacity,
          }),
        });
        setSuccess(`Assigned ${selectedEmpIds.length} employee(s) successfully.`);
      }
      setSelectedEmpIds([]);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Shift assignment failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleCancelAssignment = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/shifts/assignments/${id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ cancellation_reason: "Cancelled by manager" }),
      });
      setSuccess("Shift assignment cancelled.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel assignment.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/shifts/templates", {
        method: "POST",
        body: JSON.stringify({
          ...tmplForm,
          start_time: `${tmplForm.start_time}:00`,
          end_time: `${tmplForm.end_time}:00`,
        }),
      });
      setTmplForm({ ...tmplForm, shift_name: "" });
      setSuccess("Shift template created.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create template.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reqShiftId || !reqReason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/shifts/change-requests", {
        method: "POST",
        body: JSON.stringify({
          shift_assignment_id: reqShiftId,
          request_type: reqType,
          target_date: reqTargetDate || null,
          target_shift_template_id: reqTargetTmpl || null,
          reason: reqReason.trim(),
        }),
      });
      setReqReason("");
      setSuccess("Shift change request submitted.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit shift change request.");
    } finally {
      setBusy(false);
    }
  };

  const handleReviewRequest = async (id: string, decision: "approved" | "rejected") => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/shifts/change-requests/${id}/review`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          review_notes: decision === "approved" ? "Approved by manager" : "Declined due to staffing needs",
        }),
      });
      setSuccess(`Shift request ${decision}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not process request.");
    } finally {
      setBusy(false);
    }
  };

  const [rangeStart, rangeEnd] = computeDateRange();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {lang === "am" ? "የፈረቃ መርሃ ግብር አስተዳደር" : "Shift Management & Scheduling"}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Morning, Afternoon, Overnight shifts · Overlap & capacity protection · Coverage & swap workflows
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {/* KPI Strip */}
      {canViewAll && dashboard && (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          {[
            { label: "Scheduled", val: dashboard.scheduled_today_count, color: "text-[#0F294A]" },
            { label: "Morning", val: dashboard.morning_shift_count, color: "text-[#0D9488]" },
            { label: "Afternoon", val: dashboard.afternoon_shift_count, color: "text-blue-700" },
            { label: "Night", val: dashboard.night_shift_count, color: "text-indigo-700" },
            { label: "Unassigned", val: dashboard.unassigned_employees_today, color: "text-amber-600" },
            { label: "Pending Requests", val: dashboard.pending_shift_requests, color: "text-slate-800" },
          ].map((k) => (
            <div key={k.label} className="bg-white border border-slate-200 rounded-xl p-3.5">
              <p className="text-[11px] text-slate-500 font-medium">{k.label}</p>
              <p className={`text-xl font-bold tabular-nums mt-0.5 ${k.color}`}>{String(k.val ?? 0)}</p>
            </div>
          ))}
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200">
        {[
          { id: "calendar", label: "Schedule Calendar" },
          ...(canManage ? [{ id: "assign", label: "Assign & Recurring" }] : []),
          { id: "templates", label: "Shift Templates" },
          ...(canViewAll ? [{ id: "coverage", label: "Staff Coverage" }] : []),
          { id: "requests", label: "Change Requests" },
          ...(canViewAll ? [{ id: "reports", label: "Shift Reports" }] : []),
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

      {/* TAB: CALENDAR */}
      {tab === "calendar" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs">
              <Calendar className="w-4 h-4 text-[#0D9488]" />
              <input
                type="date"
                value={anchorDate}
                onChange={(e) => setAnchorDate(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
              <span className="text-slate-500">
                Showing {rangeStart} to {rangeEnd}
              </span>
            </div>
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg text-xs">
              {(["daily", "weekly", "monthly"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setCalendarMode(m)}
                  className={`px-2.5 py-1 rounded-md capitalize font-medium ${
                    calendarMode === m ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Department</th>
                  <th className="px-4 py-2.5">Shift</th>
                  <th className="px-4 py-2.5">Window (EAT)</th>
                  <th className="px-4 py-2.5">Status</th>
                  {canManage && <th className="px-4 py-2.5 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {assignments.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      No shifts scheduled in this period.
                    </td>
                  </tr>
                ) : (
                  assignments.map((a) => (
                    <tr key={a.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono">{a.assignment_date}</td>
                      <td className="px-4 py-2.5">
                        <span className="font-mono font-semibold text-[#0F294A] mr-1.5">{a.employee_code}</span>
                        {a.employee_name}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">{a.department_name}</td>
                      <td className="px-4 py-2.5 font-medium">
                        {a.shift_name}
                        {a.crosses_midnight && (
                          <span className="ml-1.5 text-[10px] text-indigo-700 font-semibold inline-flex items-center gap-0.5">
                            <Moon className="w-3 h-3" /> Overnight
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono">
                        {a.scheduled_start_at.slice(11, 16)} – {a.scheduled_end_at.slice(11, 16)}
                      </td>
                      <td className="px-4 py-2.5 font-semibold capitalize">{a.status}</td>
                      {canManage && (
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleCancelAssignment(a.id)}
                            className="text-red-600 hover:underline font-medium"
                          >
                            Cancel
                          </button>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: ASSIGN & RECURRING */}
      {tab === "assign" && canManage && (
        <form onSubmit={handleAssignSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 text-xs">
          <h3 className="text-sm font-bold text-slate-900">Assign Employees to Shift</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2">
              <label className="block font-medium text-slate-700 mb-1.5">
                Active Employees ({selectedEmpIds.length} selected)
              </label>
              <div className="border border-slate-200 rounded-lg max-h-56 overflow-y-auto divide-y divide-slate-100">
                {employees.map((e) => {
                  const checked = selectedEmpIds.includes(e.id);
                  return (
                    <label key={e.id} className="flex items-center justify-between px-3 py-2 hover:bg-slate-50 cursor-pointer">
                      <span className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedEmpIds((prev) =>
                              checked ? prev.filter((id) => id !== e.id) : [...prev, e.id]
                            )
                          }
                        />
                        <span className="font-mono text-[#0F294A] font-semibold">{e.employee_code}</span>
                        <span>{e.full_name}</span>
                      </span>
                      <span className="text-slate-500">{e.department_name} · {e.job_position}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Shift Template *</label>
                <select
                  value={assignTemplateId}
                  onChange={(e) => setAssignTemplateId(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
                >
                  {templates.filter((t) => t.is_active).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.shift_name} ({t.start_time.slice(0, 5)}–{t.end_time.slice(0, 5)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  {isRecurring ? "Start Date *" : "Shift Date *"}
                </label>
                <input
                  type="date"
                  value={assignDate}
                  onChange={(e) => setAssignDate(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <label className="inline-flex items-center gap-2 font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={isRecurring}
                  onChange={(e) => setIsRecurring(e.target.checked)}
                />
                <span>Recurring Weekly Schedule</span>
              </label>
              {isRecurring && (
                <div className="space-y-2 p-3 bg-slate-50 rounded-lg border border-slate-200">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">End Date *</label>
                    <input
                      type="date"
                      value={recurEndDate}
                      onChange={(e) => setRecurEndDate(e.target.value)}
                      className="w-full px-2.5 py-1 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {WEEKDAYS.map((w) => {
                      const active = recurWeekdays.includes(w.id);
                      return (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() =>
                            setRecurWeekdays((prev) =>
                              active ? prev.filter((x) => x !== w.id) : [...prev, w.id]
                            )
                          }
                          className={`px-2 py-1 rounded text-[11px] font-semibold ${
                            active ? "bg-[#0F294A] text-white" : "bg-white border border-slate-300 text-slate-600"
                          }`}
                        >
                          {w.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <label className="inline-flex items-center gap-2 text-slate-600">
                <input
                  type="checkbox"
                  checked={overrideCapacity}
                  onChange={(e) => setOverrideCapacity(e.target.checked)}
                />
                <span>Allow capacity override</span>
              </label>
              <button
                type="submit"
                disabled={busy}
                className="w-full py-2 font-semibold bg-[#0F294A] hover:bg-[#0D9488] text-white rounded-lg"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin inline mr-1" /> : null}
                Save Shift Assignment
              </button>
            </div>
          </div>
        </form>
      )}

      {/* TAB: TEMPLATES */}
      {tab === "templates" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Code</th>
                  <th className="px-4 py-2.5">Shift Name</th>
                  <th className="px-4 py-2.5">Hours</th>
                  <th className="px-4 py-2.5">Break / Grace</th>
                  <th className="px-4 py-2.5">Capacity</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {templates.map((t) => (
                  <tr key={t.id}>
                    <td className="px-4 py-2.5 font-mono">{t.shift_code}</td>
                    <td className="px-4 py-2.5 font-semibold text-slate-900">
                      {t.shift_name} {t.crosses_midnight && <span className="text-indigo-600">(Overnight)</span>}
                    </td>
                    <td className="px-4 py-2.5 font-mono">{t.start_time.slice(0, 5)} – {t.end_time.slice(0, 5)}</td>
                    <td className="px-4 py-2.5">{t.break_duration_minutes}m · {t.grace_period_minutes}m</td>
                    <td className="px-4 py-2.5 tabular-nums">{t.max_staff_capacity}</td>
                    <td className="px-4 py-2.5 font-semibold">{t.is_active ? "Active" : "Inactive"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canManage && (
            <form onSubmit={handleCreateTemplate} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 h-fit text-xs">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-[#0D9488]" /> New Shift Template
              </h3>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Shift Name *</label>
                <input
                  required
                  value={tmplForm.shift_name}
                  onChange={(e) => setTmplForm({ ...tmplForm, shift_name: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
                  placeholder="e.g. Split Weekend Shift"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Start Time</label>
                  <input
                    type="time"
                    value={tmplForm.start_time}
                    onChange={(e) => setTmplForm({ ...tmplForm, start_time: e.target.value })}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">End Time</label>
                  <input
                    type="time"
                    value={tmplForm.end_time}
                    onChange={(e) => setTmplForm({ ...tmplForm, end_time: e.target.value })}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Type</label>
                  <select
                    value={tmplForm.shift_type}
                    onChange={(e) => setTmplForm({ ...tmplForm, shift_type: e.target.value })}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="morning">Morning</option>
                    <option value="afternoon">Afternoon</option>
                    <option value="night">Night</option>
                    <option value="custom">Custom</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Grace (m)</label>
                  <input
                    type="number"
                    value={tmplForm.grace_period_minutes}
                    onChange={(e) => setTmplForm({ ...tmplForm, grace_period_minutes: Number(e.target.value) })}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Capacity</label>
                  <input
                    type="number"
                    min={1}
                    value={tmplForm.max_staff_capacity}
                    onChange={(e) => setTmplForm({ ...tmplForm, max_staff_capacity: Number(e.target.value) })}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <button type="submit" disabled={busy} className="w-full py-2 font-semibold bg-[#0F294A] text-white rounded-lg">
                Create Template
              </button>
            </form>
          )}
        </div>
      )}

      {/* TAB: COVERAGE */}
      {tab === "coverage" && canViewAll && coverage && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h3 className="text-sm font-bold text-slate-900 mb-3">Shift Capacity Coverage ({coverage.date})</h3>
            <div className="space-y-3 text-xs">
              {coverage.by_shift.map((s) => (
                <div key={s.shift_template_id} className="space-y-1">
                  <div className="flex justify-between font-medium">
                    <span>{s.shift_name}</span>
                    <span className="tabular-nums">
                      {s.assigned_count} / {s.max_staff_capacity} ({s.coverage_pct}%)
                      {s.understaffed && <span className="text-red-600 ml-2">Understaffed</span>}
                    </span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full ${s.understaffed ? "bg-red-500" : "bg-[#0D9488]"}`}
                      style={{ width: `${Math.min(100, s.coverage_pct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h3 className="text-sm font-bold text-slate-900 mb-3 flex items-center gap-2">
              <Users className="w-4 h-4 text-[#0F294A]" /> Department Coverage ({coverage.date})
            </h3>
            <div className="divide-y divide-slate-100 text-xs">
              {coverage.by_department.map((d) => (
                <div key={d.department_id} className="py-2 flex justify-between">
                  <span className="font-medium text-slate-800">{d.department_name}</span>
                  <span className={d.understaffed ? "text-amber-600 font-semibold" : "text-[#16A34A] font-semibold"}>
                    {d.assigned_count} scheduled
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB: CHANGE REQUESTS */}
      {tab === "requests" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Current Shift</th>
                  <th className="px-4 py-2.5">Request Type</th>
                  <th className="px-4 py-2.5">Reason</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {requests.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      No shift change requests recorded.
                    </td>
                  </tr>
                ) : (
                  requests.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-2.5">{r.employee_code} · {r.employee_name}</td>
                      <td className="px-4 py-2.5">{r.current_assignment_date} · {r.current_shift_name}</td>
                      <td className="px-4 py-2.5">{r.request_type}</td>
                      <td className="px-4 py-2.5 text-slate-600">{r.reason}</td>
                      <td className="px-4 py-2.5 font-semibold capitalize">{r.status}</td>
                      <td className="px-4 py-2.5 text-right space-x-2">
                        {canManage && r.status === "pending" && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleReviewRequest(r.id, "approved")}
                              className="text-[#16A34A] font-semibold hover:underline"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleReviewRequest(r.id, "rejected")}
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
          <form onSubmit={handleCreateRequest} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 h-fit text-xs">
            <h3 className="text-sm font-bold text-slate-900">Submit Shift Change Request</h3>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Scheduled Shift *</label>
              <select
                required
                value={reqShiftId}
                onChange={(e) => setReqShiftId(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Select shift...</option>
                {assignments.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.assignment_date} · {a.employee_code} ({a.shift_name})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Request Type</label>
              <select
                value={reqType}
                onChange={(e) => setReqType(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="change_date">Change Date</option>
                <option value="change_time">Change Shift Template</option>
                <option value="day_off">Day Off</option>
                <option value="shift_swap">Swap Shift</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                value={reqTargetDate}
                onChange={(e) => setReqTargetDate(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
              <select
                value={reqTargetTmpl}
                onChange={(e) => setReqTargetTmpl(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Keep shift</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>{t.shift_name}</option>
                ))}
              </select>
            </div>
            <textarea
              required
              rows={2}
              value={reqReason}
              onChange={(e) => setReqReason(e.target.value)}
              placeholder="Reason for shift change..."
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
            <button type="submit" disabled={busy} className="w-full py-2 font-semibold bg-[#0F294A] text-white rounded-lg">
              Submit Request
            </button>
          </form>
        </div>
      )}

      {/* TAB: REPORTS */}
      {tab === "reports" && canViewAll && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">Operational Shift Reports</h3>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <select
              value={reportType}
              onChange={(e) => setReportType(e.target.value)}
              className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
            >
              <option value="daily">Daily Shift Schedule</option>
              <option value="weekly">Weekly Shift Schedule</option>
              <option value="monthly">Monthly Shift Schedule</option>
              <option value="missed">Missed Shifts</option>
              <option value="late">Late Arrivals by Shift</option>
              <option value="overtime">Overtime by Shift</option>
              <option value="swap_history">Shift Swap / Change History</option>
            </select>
            <button
              type="button"
              onClick={() =>
                void downloadReportFile(
                  `/shifts/reports?report_type=${reportType}&start_date=${rangeStart}&end_date=${rangeEnd}&format=csv`,
                  `selam_shifts_${reportType}.csv`
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold border border-slate-300 rounded-lg"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
            <button
              type="button"
              onClick={() =>
                void downloadReportFile(
                  `/shifts/reports?report_type=${reportType}&start_date=${rangeStart}&end_date=${rangeEnd}&format=xlsx`,
                  `selam_shifts_${reportType}.xlsx`
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold bg-[#0F294A] text-white rounded-lg"
            >
              <Download className="w-3.5 h-3.5" /> Export Excel
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
