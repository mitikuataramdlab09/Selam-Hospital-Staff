import React, { useEffect, useState } from "react";
import {
  Building2,
  Download,
  Edit3,
  FileText,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  TrendingUp,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import {
  AuthUser,
  DepartmentItem,
  EmployeeDashboardMetrics,
  EmployeeItem,
} from "../types/api";
import { apiRequest, downloadReportFile } from "../services/api";
import { CalendarMode, LanguageCode, formatDateValue } from "../utils/formatters";

interface EmployeeManagementViewProps {
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
}

const STATUS_OPTIONS = ["Active", "Inactive", "On Leave", "Suspended", "Resigned", "Terminated"];

export const EmployeeManagementView: React.FC<EmployeeManagementViewProps> = ({
  lang,
  calendarMode,
  currentUser,
}) => {
  const [tab, setTab] = useState<"overview" | "directory" | "departments">("directory");
  const [dashboard, setDashboard] = useState<EmployeeDashboardMetrics | null>(null);
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState("");
  const [deptFilter, setDeptFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");

  // Selected Profile Drawer
  const [selectedEmp, setSelectedEmp] = useState<EmployeeItem | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);

  // Add / Edit Employee Modal
  const [showEmpModal, setShowEmpModal] = useState(false);
  const [editingEmpId, setEditingEmpId] = useState<string | null>(null);
  const [empForm, setEmpForm] = useState({
    full_name: "",
    gender: "",
    phone_number: "",
    email: "",
    address: "",
    department_id: "",
    job_position: "",
    employment_type: "full_time",
    date_of_employment: new Date().toISOString().slice(0, 10),
    employment_status: "Active",
    emergency_contact_name: "",
    emergency_contact_phone: "",
    notes: "",
  });
  const [savingEmp, setSavingEmp] = useState(false);

  // Status / Promotion / Document actions inside profile
  const [statusUpdateVal, setStatusUpdateVal] = useState("Active");
  const [statusNotes, setStatusNotes] = useState("");
  const [promoPos, setPromoPos] = useState("");
  const [promoDeptId, setPromoDeptId] = useState("");
  const [promoNotes, setPromoNotes] = useState("");
  const [docType, setDocType] = useState("ID Card / Contract");
  const [docTitle, setDocTitle] = useState("");
  const [docNote, setDocNote] = useState("");

  // Department Modal
  const [deptName, setDeptName] = useState("");
  const [deptNameAm, setDeptNameAm] = useState("");
  const [deptDesc, setDeptDesc] = useState("");
  const [savingDept, setSavingDept] = useState(false);

  const canCreate = currentUser.is_super_admin || currentUser.permissions.includes("employees.create");
  const canUpdate = currentUser.is_super_admin || currentUser.permissions.includes("employees.update");
  const canStatus = currentUser.is_super_admin || currentUser.permissions.includes("employees.status");
  const canExport = currentUser.is_super_admin || currentUser.permissions.includes("employees.export");
  const canManageDepts = currentUser.is_super_admin || currentUser.permissions.includes("departments.manage");

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set("search", search.trim());
      if (deptFilter) qs.set("department_id", deptFilter);
      if (statusFilter) qs.set("status", statusFilter);
      qs.set("limit", "100");

      const [dashRes, deptRes, empRes] = await Promise.all([
        apiRequest<EmployeeDashboardMetrics>("/employees/dashboard"),
        apiRequest<DepartmentItem[]>("/departments?include_inactive=true"),
        apiRequest<{ items: EmployeeItem[]; total: number }>(`/employees?${qs.toString()}`),
      ]);
      setDashboard(dashRes);
      setDepartments(deptRes);
      setEmployees(empRes.items);
      setTotal(empRes.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load employees.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [deptFilter, statusFilter]);

  const openProfile = async (empId: string) => {
    setProfileLoading(true);
    try {
      const detail = await apiRequest<EmployeeItem>(`/employees/${empId}`);
      setSelectedEmp(detail);
      setStatusUpdateVal(detail.employment_status);
      setPromoPos(detail.job_position);
      setPromoDeptId(detail.department_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load profile.");
    } finally {
      setProfileLoading(false);
    }
  };

  const openAddEmployee = () => {
    setEditingEmpId(null);
    setEmpForm({
      full_name: "",
      gender: "",
      phone_number: "",
      email: "",
      address: "",
      department_id: departments.find((d) => d.is_active)?.id || "",
      job_position: "",
      employment_type: "full_time",
      date_of_employment: new Date().toISOString().slice(0, 10),
      employment_status: "Active",
      emergency_contact_name: "",
      emergency_contact_phone: "",
      notes: "",
    });
    setShowEmpModal(true);
  };

  const openEditEmployee = (emp: EmployeeItem) => {
    setEditingEmpId(emp.id);
    setEmpForm({
      full_name: emp.full_name,
      gender: emp.gender || "",
      phone_number: emp.phone_number,
      email: emp.email || "",
      address: emp.address || "",
      department_id: emp.department_id,
      job_position: emp.job_position,
      employment_type: emp.employment_type,
      date_of_employment: emp.date_of_employment,
      employment_status: emp.employment_status,
      emergency_contact_name: emp.emergency_contact_name || "",
      emergency_contact_phone: emp.emergency_contact_phone || "",
      notes: emp.notes || "",
    });
    setShowEmpModal(true);
  };

  const handleSaveEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEmp(true);
    setError(null);
    setSuccess(null);
    try {
      const payload: Record<string, unknown> = {
        full_name: empForm.full_name.trim(),
        gender: empForm.gender.trim() || null,
        phone_number: empForm.phone_number.trim(),
        email: empForm.email.trim() || null,
        address: empForm.address.trim() || null,
        department_id: empForm.department_id,
        job_position: empForm.job_position.trim(),
        employment_type: empForm.employment_type,
        date_of_employment: empForm.date_of_employment,
        emergency_contact_name: empForm.emergency_contact_name.trim() || null,
        emergency_contact_phone: empForm.emergency_contact_phone.trim() || null,
        notes: empForm.notes.trim() || null,
      };
      if (editingEmpId) {
        await apiRequest(`/employees/${editingEmpId}`, { method: "PUT", body: JSON.stringify(payload) });
        setSuccess(lang === "am" ? "የሠራተኛ መረጃ ተዘምኗል።" : "Employee profile updated.");
      } else {
        payload.employment_status = empForm.employment_status;
        await apiRequest("/employees", { method: "POST", body: JSON.stringify(payload) });
        setSuccess(lang === "am" ? "አዲስ ሠራተኛ ተመዝግቧል።" : "Employee registered successfully.");
      }
      setShowEmpModal(false);
      await loadData();
      if (selectedEmp && editingEmpId === selectedEmp.id) {
        await openProfile(editingEmpId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save employee.");
    } finally {
      setSavingEmp(false);
    }
  };

  const handleChangeStatus = async () => {
    if (!selectedEmp) return;
    setError(null);
    try {
      const updated = await apiRequest<EmployeeItem>(`/employees/${selectedEmp.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({
          employment_status: statusUpdateVal,
          notes: statusNotes.trim() || null,
        }),
      });
      setSelectedEmp(updated);
      setStatusNotes("");
      setSuccess("Employee status updated.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    }
  };

  const handlePromotion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEmp || !promoPos.trim()) return;
    setError(null);
    try {
      const updated = await apiRequest<EmployeeItem>(`/employees/${selectedEmp.id}/promotions`, {
        method: "POST",
        body: JSON.stringify({
          department_id: promoDeptId || null,
          new_position: promoPos.trim(),
          effective_date: new Date().toISOString().slice(0, 10),
          notes: promoNotes.trim() || null,
        }),
      });
      setSelectedEmp(updated);
      setPromoNotes("");
      setSuccess("Promotion / role transfer recorded.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record promotion.");
    }
  };

  const handleAddDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEmp || !docTitle.trim()) return;
    setError(null);
    try {
      const updated = await apiRequest<EmployeeItem>(`/employees/${selectedEmp.id}/documents`, {
        method: "POST",
        body: JSON.stringify({
          document_type: docType.trim(),
          title: docTitle.trim(),
          reference_note: docNote.trim() || null,
        }),
      });
      setSelectedEmp(updated);
      setDocTitle("");
      setDocNote("");
      setSuccess("Document reference added.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add document.");
    }
  };

  const handleCreateDept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptName.trim()) return;
    setSavingDept(true);
    setError(null);
    try {
      await apiRequest("/departments", {
        method: "POST",
        body: JSON.stringify({
          department_name: deptName.trim(),
          department_name_am: deptNameAm.trim() || null,
          description: deptDesc.trim() || null,
        }),
      });
      setDeptName("");
      setDeptNameAm("");
      setDeptDesc("");
      setSuccess("Department added.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add department.");
    } finally {
      setSavingDept(false);
    }
  };

  const handleToggleDeptStatus = async (dept: DepartmentItem) => {
    try {
      await apiRequest(`/departments/${dept.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: !dept.is_active }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update department.");
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {lang === "am" ? "የሠራተኞች ማውጫ እና መገለጫ" : "Employee Management"}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {lang === "am"
              ? "የክፍሎች፣ የሠራተኞች ታሪክ እና የሁኔታ አስተዳደር (ያለ ደመወዝ መረጃ)"
              : "Operational workforce profiles, departments, promotions, and status tracking"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            {lang === "am" ? "አድስ" : "Refresh"}
          </button>
          {canCreate && (
            <button
              type="button"
              onClick={openAddEmployee}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#0F294A] hover:bg-[#0D9488] text-white rounded-lg transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              {lang === "am" ? "አዲስ ሠራተኛ" : "Add Employee"}
            </button>
          )}
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200">
        {(
          [
            { id: "directory", label: lang === "am" ? "ማውጫ" : "Employee Directory" },
            { id: "overview", label: lang === "am" ? "አጠቃላይ እይታ" : "Overview & Breakdown" },
            { id: "departments", label: lang === "am" ? "ክፍሎች" : "Departments" },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`px-4 py-2 text-xs font-semibold border-b-2 transition-colors ${
              tab === item.id
                ? "border-[#0D9488] text-[#0F294A]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="text-red-500 hover:text-red-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {success && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 flex items-center justify-between">
          <span>{success}</span>
          <button onClick={() => setSuccess(null)} className="text-emerald-600">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      {dashboard && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500">Total Employees</p>
            <p className="text-2xl font-bold text-[#0F294A] tabular-nums mt-1">{dashboard.total_employees}</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500">Active Workforce</p>
            <p className="text-2xl font-bold text-[#0D9488] tabular-nums mt-1">{dashboard.active_employees}</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500">On Leave / Inactive</p>
            <p className="text-2xl font-bold text-amber-600 tabular-nums mt-1">
              {dashboard.on_leave_employees + dashboard.inactive_employees}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500">Active Departments</p>
            <p className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{dashboard.total_departments}</p>
          </div>
        </div>
      )}

      {/* TAB: OVERVIEW */}
      {tab === "overview" && dashboard && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="text-sm font-bold text-slate-900 mb-3 flex items-center gap-2">
              <Building2 className="w-4 h-4 text-[#0D9488]" />
              Staff by Department
            </h2>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 text-left">
                  <th className="py-2">Code</th>
                  <th className="py-2">Department</th>
                  <th className="py-2 text-right">Headcount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dashboard.department_breakdown.map((d) => (
                  <tr key={d.department_id}>
                    <td className="py-2 font-mono text-slate-500">{d.department_code}</td>
                    <td className="py-2 font-medium text-slate-800">{d.department_name}</td>
                    <td className="py-2 text-right font-semibold tabular-nums text-slate-900">{d.employee_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="text-sm font-bold text-slate-900 mb-3 flex items-center gap-2">
              <Users className="w-4 h-4 text-[#0F294A]" />
              Employment Status Breakdown
            </h2>
            <div className="space-y-2.5">
              {Object.entries(dashboard.status_breakdown).map(([st, count]) => (
                <div key={st} className="flex items-center justify-between text-xs border-b border-slate-100 pb-2">
                  <span className="font-medium text-slate-700">{st}</span>
                  <span className="font-bold tabular-nums text-slate-900">{count}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB: DIRECTORY */}
      {tab === "directory" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 flex-1">
              <div className="relative min-w-[220px] flex-1 max-w-xs">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void loadData()}
                  placeholder="Search ID, name, phone, position..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                />
              </div>
              <select
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">All Departments</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.department_name}
                  </option>
                ))}
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">All Statuses</option>
                {STATUS_OPTIONS.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void loadData()}
                className="px-3 py-1.5 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg"
              >
                Filter
              </button>
            </div>
            {canExport && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void downloadReportFile("/employees/export/report?format=csv", "selam_employees.csv")}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  <Download className="w-3.5 h-3.5" /> CSV
                </button>
                <button
                  type="button"
                  onClick={() => void downloadReportFile("/employees/export/report?format=xlsx", "selam_employees.xlsx")}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  <Download className="w-3.5 h-3.5" /> Excel
                </button>
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Employee ID</th>
                  <th className="px-4 py-2.5 font-semibold">Full Name</th>
                  <th className="px-4 py-2.5 font-semibold">Department</th>
                  <th className="px-4 py-2.5 font-semibold">Position</th>
                  <th className="px-4 py-2.5 font-semibold">Phone</th>
                  <th className="px-4 py-2.5 font-semibold">Hired Date</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                      <Loader2 className="w-4 h-4 animate-spin inline mr-2" /> Loading employees...
                    </td>
                  </tr>
                ) : employees.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                      No employee profiles recorded yet.
                    </td>
                  </tr>
                ) : (
                  employees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#0F294A]">{emp.employee_code}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{emp.full_name}</td>
                      <td className="px-4 py-2.5 text-slate-700">{emp.department_name}</td>
                      <td className="px-4 py-2.5 text-slate-700">{emp.job_position}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{emp.phone_number}</td>
                      <td className="px-4 py-2.5 text-slate-600">{formatDateValue(emp.date_of_employment, calendarMode, lang)}</td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`font-semibold ${
                            emp.employment_status === "Active"
                              ? "text-[#16A34A]"
                              : emp.employment_status === "On Leave"
                              ? "text-amber-600"
                              : "text-red-600"
                          }`}
                        >
                          {emp.employment_status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right space-x-2">
                        <button
                          type="button"
                          onClick={() => void openProfile(emp.id)}
                          className="text-[#0D9488] font-semibold hover:underline"
                        >
                          Profile
                        </button>
                        {canUpdate && (
                          <button
                            type="button"
                            onClick={() => openEditEmployee(emp)}
                            className="text-slate-600 hover:text-slate-900 inline-flex items-center gap-0.5"
                          >
                            <Edit3 className="w-3 h-3" /> Edit
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-500">
            Showing {employees.length} of {total} operational employee records
          </div>
        </div>
      )}

      {/* TAB: DEPARTMENTS */}
      {tab === "departments" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Code</th>
                  <th className="px-4 py-2.5">Department Name</th>
                  <th className="px-4 py-2.5">Amharic</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {departments.map((d) => (
                  <tr key={d.id}>
                    <td className="px-4 py-2.5 font-mono text-slate-600">{d.department_code}</td>
                    <td className="px-4 py-2.5 font-semibold text-slate-900">{d.department_name}</td>
                    <td className="px-4 py-2.5 text-slate-600">{d.department_name_am || "—"}</td>
                    <td className="px-4 py-2.5">
                      <span className={d.is_active ? "text-[#16A34A] font-semibold" : "text-slate-400"}>
                        {d.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {canManageDepts && (
                        <button
                          type="button"
                          onClick={() => void handleToggleDeptStatus(d)}
                          className="text-xs font-medium text-[#0F294A] hover:underline"
                        >
                          {d.is_active ? "Deactivate" : "Activate"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canManageDepts && (
            <form onSubmit={handleCreateDept} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 h-fit">
              <h3 className="text-sm font-bold text-slate-900">Add Department</h3>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Department Name</label>
                <input
                  required
                  value={deptName}
                  onChange={(e) => setDeptName(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                  placeholder="e.g. Beverage Counter"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Amharic Name (Optional)</label>
                <input
                  value={deptNameAm}
                  onChange={(e) => setDeptNameAm(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <textarea
                  rows={2}
                  value={deptDesc}
                  onChange={(e) => setDeptDesc(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <button
                type="submit"
                disabled={savingDept}
                className="w-full py-2 text-xs font-semibold bg-[#0F294A] hover:bg-[#0D9488] text-white rounded-lg"
              >
                {savingDept ? "Saving..." : "Create Department"}
              </button>
            </form>
          )}
        </div>
      )}

      {/* EMPLOYEE PROFILE DRAWER */}
      {selectedEmp && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-xl bg-white h-full overflow-y-auto p-6 space-y-5 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs font-mono font-bold text-[#0D9488]">{selectedEmp.employee_code}</p>
                <h2 className="text-lg font-bold text-slate-900">{selectedEmp.full_name}</h2>
                <p className="text-xs text-slate-500">
                  {selectedEmp.department_name} · {selectedEmp.job_position} · {selectedEmp.employment_status}
                </p>
              </div>
              <button onClick={() => setSelectedEmp(null)} className="p-1.5 text-slate-500 hover:text-slate-900">
                <X className="w-5 h-5" />
              </button>
            </div>

            {profileLoading ? (
              <div className="py-8 text-center text-xs text-slate-500">Loading details...</div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                  <div>
                    <span className="text-slate-500">Phone:</span>{" "}
                    <span className="font-mono font-medium">{selectedEmp.phone_number}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Email:</span>{" "}
                    <span className="font-medium">{selectedEmp.email || "—"}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Type:</span>{" "}
                    <span className="font-medium">{selectedEmp.employment_type}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Hired:</span>{" "}
                    <span className="font-medium">{selectedEmp.date_of_employment}</span>
                  </div>
                  <div className="col-span-2">
                    <span className="text-slate-500">Emergency Contact:</span>{" "}
                    <span className="font-medium">
                      {selectedEmp.emergency_contact_name || "—"} ({selectedEmp.emergency_contact_phone || "—"})
                    </span>
                  </div>
                </div>

                {canStatus && (
                  <div className="border border-slate-200 rounded-xl p-4 space-y-2.5">
                    <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <UserCheck className="w-3.5 h-3.5 text-[#0D9488]" /> Update Employment Status
                    </h3>
                    <div className="flex gap-2">
                      <select
                        value={statusUpdateVal}
                        onChange={(e) => setStatusUpdateVal(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      >
                        {STATUS_OPTIONS.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                      <input
                        value={statusNotes}
                        onChange={(e) => setStatusNotes(e.target.value)}
                        placeholder="Status note..."
                        className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                      />
                      <button
                        type="button"
                        onClick={() => void handleChangeStatus()}
                        className="px-3 py-1.5 text-xs font-semibold bg-[#0F294A] text-white rounded-lg"
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                )}

                {canUpdate && (
                  <form onSubmit={handlePromotion} className="border border-slate-200 rounded-xl p-4 space-y-2.5">
                    <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <TrendingUp className="w-3.5 h-3.5 text-[#0F294A]" /> Record Promotion / Transfer
                    </h3>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={promoDeptId}
                        onChange={(e) => setPromoDeptId(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      >
                        {departments.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.department_name}
                          </option>
                        ))}
                      </select>
                      <input
                        required
                        value={promoPos}
                        onChange={(e) => setPromoPos(e.target.value)}
                        placeholder="New job position"
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={promoNotes}
                        onChange={(e) => setPromoNotes(e.target.value)}
                        placeholder="Promotion notes..."
                        className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                      />
                      <button type="submit" className="px-3 py-1.5 text-xs font-semibold bg-[#0D9488] text-white rounded-lg">
                        Save
                      </button>
                    </div>
                  </form>
                )}

                {canUpdate && (
                  <form onSubmit={handleAddDocument} className="border border-slate-200 rounded-xl p-4 space-y-2.5">
                    <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-slate-600" /> Documents & Certifications
                    </h3>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        value={docType}
                        onChange={(e) => setDocType(e.target.value)}
                        placeholder="Document type"
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                      />
                      <input
                        required
                        value={docTitle}
                        onChange={(e) => setDocTitle(e.target.value)}
                        placeholder="Document title"
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={docNote}
                        onChange={(e) => setDocNote(e.target.value)}
                        placeholder="Reference note / file ID"
                        className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                      />
                      <button type="submit" className="px-3 py-1.5 text-xs font-semibold bg-slate-800 text-white rounded-lg">
                        Attach
                      </button>
                    </div>
                  </form>
                )}

                <div className="space-y-2">
                  <h3 className="text-xs font-bold text-slate-900">Employment History</h3>
                  {(selectedEmp.employment_history || []).length === 0 ? (
                    <p className="text-xs text-slate-500">No history entries yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {(selectedEmp.employment_history || []).map((h) => (
                        <div key={h.id} className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs">
                          <div className="flex justify-between font-semibold text-slate-800">
                            <span className="capitalize">{h.change_type.replace(/_/g, " ")}</span>
                            <span className="text-slate-500">{h.effective_date}</span>
                          </div>
                          <p className="text-slate-600 mt-0.5">
                            {h.new_department || ""} · {h.new_position || ""} · {h.new_status || ""}
                          </p>
                          {h.notes && <p className="text-slate-500 mt-0.5">{h.notes}</p>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ADD / EDIT EMPLOYEE MODAL */}
      {showEmpModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEmployee}
            className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-3.5 max-h-[90vh] overflow-y-auto shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="text-base font-bold text-slate-900">
                {editingEmpId ? "Edit Employee Profile" : "Register New Employee"}
              </h2>
              <button type="button" onClick={() => setShowEmpModal(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">Full Name *</label>
                <input
                  required
                  value={empForm.full_name}
                  onChange={(e) => setEmpForm({ ...empForm, full_name: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Phone Number *</label>
                <input
                  required
                  value={empForm.phone_number}
                  onChange={(e) => setEmpForm({ ...empForm, phone_number: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Gender</label>
                <select
                  value={empForm.gender}
                  onChange={(e) => setEmpForm({ ...empForm, gender: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select...</option>
                  <option value="Female">Female</option>
                  <option value="Male">Male</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Department *</label>
                <select
                  required
                  value={empForm.department_id}
                  onChange={(e) => setEmpForm({ ...empForm, department_id: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
                >
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.department_name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Job Position *</label>
                <input
                  required
                  value={empForm.job_position}
                  onChange={(e) => setEmpForm({ ...empForm, job_position: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Employment Type</label>
                <select
                  value={empForm.employment_type}
                  onChange={(e) => setEmpForm({ ...empForm, employment_type: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="full_time">Full Time</option>
                  <option value="part_time">Part Time</option>
                  <option value="contract">Contract</option>
                  <option value="temporary">Temporary</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Date of Employment *</label>
                <input
                  type="date"
                  required
                  value={empForm.date_of_employment}
                  onChange={(e) => setEmpForm({ ...empForm, date_of_employment: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  value={empForm.email}
                  onChange={(e) => setEmpForm({ ...empForm, email: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Emergency Contact Name</label>
                <input
                  value={empForm.emergency_contact_name}
                  onChange={(e) => setEmpForm({ ...empForm, emergency_contact_name: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Emergency Contact Phone</label>
                <input
                  value={empForm.emergency_contact_phone}
                  onChange={(e) => setEmpForm({ ...empForm, emergency_contact_phone: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">Address / Notes</label>
                <input
                  value={empForm.address}
                  onChange={(e) => setEmpForm({ ...empForm, address: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowEmpModal(false)}
                className="px-4 py-1.5 text-xs font-medium border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEmp}
                className="px-4 py-1.5 text-xs font-semibold bg-[#0F294A] hover:bg-[#0D9488] text-white rounded-lg"
              >
                {savingEmp ? "Saving..." : "Save Employee"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
