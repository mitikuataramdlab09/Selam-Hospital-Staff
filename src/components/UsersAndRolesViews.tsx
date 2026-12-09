import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  History,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from "lucide-react";
import {
  ApiError,
  apiRequest,
  isStrictLowercasePassword,
  STRICT_PASSWORD_ERROR,
} from "../services/api";
import {
  AuditLogItem,
  AuthUser,
  DepartmentItem,
  PermissionItem,
  RoleItem,
  UserItem,
} from "../types/api";
import { CalendarMode, formatDisplayDate, LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";

interface CommonProps {
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
}

function generateStrictTemporaryPassword(): string {
  const lower = "abcdefghijklmnopqrstuvwxyz";
  const length = 10;
  if (typeof window !== "undefined" && window.crypto?.getRandomValues) {
    const buf = new Uint32Array(length);
    window.crypto.getRandomValues(buf);
    return Array.from(buf, (n) => lower[n % lower.length]).join("");
  }
  return Array.from({ length }, () => lower[Math.floor(Math.random() * lower.length)]).join("");
}

export const UserManagementView: React.FC<CommonProps> = ({ lang, calendarMode, currentUser }) => {
  const t = translations[lang];

  const [users, setUsers] = useState<UserItem[]>([]);
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [sortBy, setSortBy] = useState<"newest" | "name_asc" | "username_asc" | "last_login">("newest");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [showCreate, setShowCreate] = useState(false);
  const [showCreateDept, setShowCreateDept] = useState(false);
  const [newDeptName, setNewDeptName] = useState("");
  const [newDeptNameAm, setNewDeptNameAm] = useState("");

  const [showTempPw, setShowTempPw] = useState(false);
  const [showResetPw, setShowResetPw] = useState(false);

  const [editingUser, setEditingUser] = useState<UserItem | null>(null);
  const [confirmToggle, setConfirmToggle] = useState<UserItem | null>(null);
  const [resetTarget, setResetTarget] = useState<UserItem | null>(null);
  const [resetForm, setResetForm] = useState({
    temporary_password: "",
    confirm_temporary_password: "",
    revoke_sessions: true,
  });

  const [issuedCredential, setIssuedCredential] = useState<{
    fullName: string;
    username: string;
    temporaryPassword: string;
    roleName: string;
  } | null>(null);

  const [historyUser, setHistoryUser] = useState<UserItem | null>(null);
  const [historyLogs, setHistoryLogs] = useState<AuditLogItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const defaultRoleId = useMemo(() => {
    const nonSuper = roles.filter((r) => r.role_name !== "Super Admin");
    return (nonSuper.find((r) => r.role_name === "Cashier") || nonSuper[0])?.id || "";
  }, [roles]);

  const defaultDepartmentId = useMemo(() => {
    return departments.find((d) => d.is_active)?.id || "";
  }, [departments]);

  const [form, setForm] = useState({
    full_name: "",
    username: "",
    department_id: "",
    position: "",
    role_id: "",
    password: "",
    confirm_password: "",
    phone_number: "",
    email: "",
    employee_code: "",
    is_active: true,
    must_change_password: true,
  });

  const clearCreateForm = () => {
    setForm({
      full_name: "",
      username: "",
      department_id: defaultDepartmentId,
      position: "",
      role_id: defaultRoleId,
      password: "",
      confirm_password: "",
      phone_number: "",
      email: "",
      employee_code: "",
      is_active: true,
      must_change_password: true,
    });
  };

  const loadAll = async () => {
    if (!currentUser.is_super_admin) return;
    setLoading(true);
    try {
      const [u, r, d] = await Promise.all([
        apiRequest<UserItem[]>("/users"),
        apiRequest<RoleItem[]>("/roles"),
        apiRequest<DepartmentItem[]>("/departments?include_inactive=true"),
      ]);
      setUsers(u);
      setRoles(r);
      setDepartments(d);
      setForm((prev) => ({
        ...prev,
        role_id:
          prev.role_id ||
          (r.find((x) => x.role_name === "Cashier") || r.find((x) => x.role_name !== "Super Admin"))?.id ||
          "",
        department_id: prev.department_id || d.find((x) => x.is_active)?.id || "",
      }));
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to load accounts." });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [currentUser.is_super_admin]);

  if (!currentUser.is_super_admin) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-sm text-[#DC2626] flex items-center gap-3">
        <ShieldAlert className="w-5 h-5 shrink-0" />
        <span>{t.accessDeniedPage}</span>
      </div>
    );
  }

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = users.filter((u) => {
      if (roleFilter && u.role_id !== roleFilter) return false;
      if (departmentFilter && u.department_id !== departmentFilter) return false;
      if (statusFilter === "active" && !u.is_active) return false;
      if (statusFilter === "inactive" && u.is_active) return false;
      if (!q) return true;
      return (
        u.full_name.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        u.role_name.toLowerCase().includes(q) ||
        (u.department_name || "").toLowerCase().includes(q) ||
        (u.position || "").toLowerCase().includes(q) ||
        (u.employee_code || "").toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === "name_asc") {
        return a.full_name.localeCompare(b.full_name);
      }
      if (sortBy === "username_asc") {
        return a.username.localeCompare(b.username);
      }
      if (sortBy === "last_login") {
        const aTime = a.last_login_at ? new Date(a.last_login_at).getTime() : 0;
        const bTime = b.last_login_at ? new Date(b.last_login_at).getTime() : 0;
        return bTime - aTime;
      }
      const aCreated = a.created_at ? new Date(a.created_at).getTime() : 0;
      const bCreated = b.created_at ? new Date(b.created_at).getTime() : 0;
      return bCreated - aCreated;
    });
  }, [users, searchQuery, roleFilter, departmentFilter, statusFilter, sortBy]);

  useEffect(() => {
    setPage(1);
  }, [searchQuery, roleFilter, departmentFilter, statusFilter, sortBy, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedUsers = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredUsers.slice(start, start + pageSize);
  }, [filteredUsers, safePage, pageSize]);

  const handleQuickCreateDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDeptName.trim()) return;
    setMsg(null);
    try {
      const created = await apiRequest<DepartmentItem>("/departments", {
        method: "POST",
        body: JSON.stringify({
          department_name: newDeptName.trim(),
          department_name_am: newDeptNameAm.trim() || null,
        }),
      });
      setDepartments((prev) => [...prev, created]);
      setForm((prev) => ({ ...prev, department_id: created.id }));
      setNewDeptName("");
      setNewDeptNameAm("");
      setShowCreateDept(false);
      setMsg({
        type: "ok",
        text: lang === "am" ? `ክፍል '${created.department_name}' ተፈጥሯል።` : `Department '${created.department_name}' added.`,
      });
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to create department." });
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setIssuedCredential(null);

    const cleanName = form.full_name.trim();
    const cleanUsername = form.username.trim().toLowerCase();
    const cleanPosition = form.position.trim();

    if (!cleanName || !cleanUsername || !form.department_id || !cleanPosition || !form.role_id) {
      setMsg({
        type: "err",
        text:
          lang === "am"
            ? "እባክዎ ሁሉንም አስፈላጊ መረጃዎች (ሙሉ ስም፣ የተጠቃሚ ስም፣ ክፍል፣ የሥራ መደብ እና ሚና) ይሙሉ።"
            : "Please complete all required fields: Full Name, Username, Department, Position, and Role.",
      });
      return;
    }
    if (!/^[a-z0-9._-]{3,80}$/.test(cleanUsername)) {
      setMsg({
        type: "err",
        text: "Username must be 3-80 characters using letters, numbers, '.', '_', or '-'.",
      });
      return;
    }
    if (form.password !== form.confirm_password) {
      setMsg({
        type: "err",
        text:
          lang === "am"
            ? "ጊዜያዊ የይለፍ ቃል እና ማረጋገጫው አይመሳሰሉም።"
            : "Temporary password and confirmation password do not match.",
      });
      return;
    }
    if (!isStrictLowercasePassword(form.password)) {
      setMsg({
        type: "err",
        text: STRICT_PASSWORD_ERROR,
      });
      return;
    }

    setSubmitting(true);
    try {
      const created = await apiRequest<UserItem>("/users", {
        method: "POST",
        body: JSON.stringify({
          full_name: cleanName,
          username: cleanUsername,
          department_id: form.department_id,
          position: cleanPosition,
          role_id: form.role_id,
          password: form.password,
          confirm_password: form.confirm_password,
          phone_number: form.phone_number.trim() || null,
          email: form.email.trim() || null,
          employee_code: form.employee_code.trim() || null,
          is_active: form.is_active,
          must_change_password: form.must_change_password,
        }),
      });
      setIssuedCredential({
        fullName: created.full_name,
        username: created.username,
        temporaryPassword: form.password,
        roleName: created.role_name,
      });
      setShowCreate(false);
      clearCreateForm();
      setMsg({ type: "ok", text: t.employeeAccountCreated });
      await loadAll();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.message.toLowerCase().includes("username")) {
        setMsg({ type: "err", text: t.duplicateUsername });
      } else {
        setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to create account." });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setMsg(null);
    setSubmitting(true);
    try {
      await apiRequest<UserItem>(`/users/${editingUser.id}`, {
        method: "PUT",
        body: JSON.stringify({
          full_name: editingUser.full_name.trim(),
          email: editingUser.email?.trim() || null,
          phone_number: editingUser.phone_number?.trim() || null,
          department_id: editingUser.department_id || null,
          position: editingUser.position?.trim() || null,
          role_id: editingUser.role_id,
        }),
      });
      setEditingUser(null);
      setMsg({
        type: "ok",
        text: lang === "am" ? "የሠራተኛ መለያ ተዘምኗል።" : "Employee account updated successfully.",
      });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to update account." });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmStatus = async () => {
    if (!confirmToggle) return;
    setMsg(null);
    const nextActive = !confirmToggle.is_active;
    try {
      await apiRequest<UserItem>(`/users/${confirmToggle.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: nextActive }),
      });
      setConfirmToggle(null);
      setMsg({
        type: "ok",
        text: nextActive
          ? lang === "am"
            ? "መለያው በተሳካ ሁኔታ ነቅቷል።"
            : "Account activated successfully."
          : t.accountDeactivatedSuccess,
      });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to update status." });
      setConfirmToggle(null);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setMsg(null);
    if (resetForm.temporary_password !== resetForm.confirm_temporary_password) {
      setMsg({ type: "err", text: "Temporary password and confirmation do not match." });
      return;
    }
    if (!isStrictLowercasePassword(resetForm.temporary_password)) {
      setMsg({
        type: "err",
        text: STRICT_PASSWORD_ERROR,
      });
      return;
    }
    setSubmitting(true);
    try {
      await apiRequest<UserItem>(`/users/${resetTarget.id}/reset-password`, {
        method: "POST",
        body: JSON.stringify(resetForm),
      });
      setIssuedCredential({
        fullName: resetTarget.full_name,
        username: resetTarget.username,
        temporaryPassword: resetForm.temporary_password,
        roleName: resetTarget.role_name,
      });
      setResetTarget(null);
      setResetForm({ temporary_password: "", confirm_temporary_password: "", revoke_sessions: true });
      setMsg({
        type: "ok",
        text:
          lang === "am"
            ? "ጊዜያዊ የይለፍ ቃል ዳግም ተጀምሯል። ተጠቃሚው በሚቀጥለው መግቢያ የይለፍ ቃሉን መቀየር አለበት።"
            : "Temporary password reset. User will be required to change it on next login.",
      });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to reset password." });
    } finally {
      setSubmitting(false);
    }
  };

  const openHistory = async (user: UserItem) => {
    setHistoryUser(user);
    setHistoryLogs([]);
    setHistoryLoading(true);
    try {
      const logs = await apiRequest<AuditLogItem[]>(`/users/${user.id}/history`);
      setHistoryLogs(logs);
    } catch {
      setHistoryLogs([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navUsers}</h2>
          <p className="text-sm text-slate-500 mt-1">
            {lang === "am"
              ? "በሱፐር አድሚን ብቻ የሚተዳደር የሠራተኞች እና የአስተዳዳሪዎች መለያ መፍጠሪያ እና ቁጥጥር (ያለ ደመወዝ መረጃ)።"
              : "Super Admin-only staff & employee account provisioning, temporary credentials, and lifecycle control."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setMsg(null);
            setShowCreate((v) => !v);
          }}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#173b69] rounded-lg whitespace-nowrap shrink-0"
        >
          <UserPlus className="w-4 h-4" />
          {t.createNewEmployeeBtn}
        </button>
      </div>

      {msg && (
        <div
          role={msg.type === "err" ? "alert" : "status"}
          className={`p-3.5 rounded-lg border text-sm flex items-center gap-2 ${
            msg.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
              : "bg-red-50 border-red-200 text-[#DC2626]"
          }`}
        >
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      {/* One-time credential handoff box (displayed only immediately after creation or reset) */}
      {issuedCredential && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-2">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold text-emerald-950 uppercase tracking-wide">
                {lang === "am" ? "ጊዜያዊ የመግቢያ መረጃ (አንድ ጊዜ ብቻ የሚታይ)" : "Temporary Login Credentials (One-Time Handoff)"}
              </p>
              <p className="text-xs text-emerald-800 mt-0.5">
                {issuedCredential.fullName} ({issuedCredential.roleName}) — share securely with the employee. They will be prompted to set a personal password on first sign-in.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIssuedCredential(null)}
              className="text-emerald-700 hover:text-emerald-950 p-1"
              aria-label="Dismiss credentials"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-3 bg-white border border-emerald-200 rounded-lg px-3.5 py-2.5 text-xs font-mono text-slate-900">
            <span>
              <strong className="text-slate-500 font-sans">Username:</strong> {issuedCredential.username}
            </span>
            <span className="text-slate-300">|</span>
            <span>
              <strong className="text-slate-500 font-sans">Temporary Password:</strong> {issuedCredential.temporaryPassword}
            </span>
            <button
              type="button"
              onClick={() =>
                navigator.clipboard?.writeText(
                  `Username: ${issuedCredential.username}\nTemporary Password: ${issuedCredential.temporaryPassword}`
                )
              }
              className="ml-auto inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-sans font-semibold bg-emerald-100 hover:bg-emerald-200 text-emerald-900 rounded"
            >
              <Copy className="w-3 h-3" />
              Copy
            </button>
          </div>
        </div>
      )}

      {/* Create New Employee Account Form */}
      {showCreate && (
        <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                {lang === "am" ? "አዲስ የሠራተኛ መለያ መፍጠሪያ" : "Create New Employee Account"}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {lang === "am"
                  ? "ሠራተኛው በጊዜያዊ የይለፍ ቃል ገብቶ በመጀመሪያ መግቢያ የራሱን የይለፍ ቃል እንዲቀይር ይገደዳል።"
                  : "Public sign-up is disabled. Assign a department, position, role, and temporary password."}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="text-slate-400 hover:text-slate-700 p-1"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Employee Full Name <span className="text-[#DC2626]">*</span>
              </label>
              <input
                required
                value={form.full_name}
                onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                placeholder="e.g. Tigist Bekele"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Username <span className="text-[#DC2626]">*</span>
              </label>
              <input
                required
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                placeholder="e.g. tigist.b"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-slate-700">
                  Department <span className="text-[#DC2626]">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => setShowCreateDept((v) => !v)}
                  className="text-[11px] font-semibold text-[#0D9488] hover:underline"
                >
                  + Add Department
                </button>
              </div>
              <select
                required
                value={form.department_id}
                onChange={(e) => setForm({ ...form, department_id: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              >
                <option value="">Select department...</option>
                {departments
                  .filter((d) => d.is_active)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.department_name}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Position <span className="text-[#DC2626]">*</span>
              </label>
              <input
                required
                value={form.position}
                onChange={(e) => setForm({ ...form, position: e.target.value })}
                placeholder="e.g. Senior Cashier, Cook, Barista"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Role <span className="text-[#DC2626]">*</span>
              </label>
              <select
                required
                value={form.role_id}
                onChange={(e) => setForm({ ...form, role_id: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              >
                {roles
                  .filter((r) => r.role_name !== "Super Admin")
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.role_name}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Employee ID <span className="text-slate-400">(optional)</span>
              </label>
              <input
                value={form.employee_code}
                onChange={(e) => setForm({ ...form, employee_code: e.target.value })}
                placeholder="Auto-generated if blank (EMP-0001)"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-slate-700">
                  Temporary Password <span className="text-[#DC2626]">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const generated = generateStrictTemporaryPassword();
                    setForm((prev) => ({
                      ...prev,
                      password: generated,
                      confirm_password: generated,
                    }));
                    setShowTempPw(true);
                  }}
                  className="text-[11px] font-semibold text-[#0D9488] hover:underline inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  Generate
                </button>
              </div>
              <div className="relative">
                <input
                  type={showTempPw ? "text" : "password"}
                  required
                  maxLength={128}
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  placeholder="8–12 lowercase letters (a–z)"
                  className="w-full pl-3 pr-9 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                />
                <button
                  type="button"
                  onClick={() => setShowTempPw((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  aria-label="Toggle password visibility"
                >
                  {showTempPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Confirm Temporary Password <span className="text-[#DC2626]">*</span>
              </label>
              <input
                type={showTempPw ? "text" : "password"}
                required
                value={form.confirm_password}
                onChange={(e) => setForm({ ...form, confirm_password: e.target.value })}
                placeholder="Re-enter temporary password"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Phone Number <span className="text-slate-400">(optional)</span>
              </label>
              <input
                value={form.phone_number}
                onChange={(e) => setForm({ ...form, phone_number: e.target.value })}
                placeholder="+251 9..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Email Address <span className="text-slate-400">(optional)</span>
              </label>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="name@selamhospital.org"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Account Status</label>
              <select
                value={form.is_active ? "active" : "inactive"}
                onChange={(e) => setForm({ ...form, is_active: e.target.value === "active" })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="active">{t.active}</option>
                <option value="inactive">{t.inactive}</option>
              </select>
            </div>
          </div>

          {showCreateDept && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">New Department Name</label>
                <input
                  value={newDeptName}
                  onChange={(e) => setNewDeptName(e.target.value)}
                  placeholder="e.g. Pastry & Bakery"
                  className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Amharic Name (Optional)</label>
                <input
                  value={newDeptNameAm}
                  onChange={(e) => setNewDeptNameAm(e.target.value)}
                  placeholder="ዳቦ እና ኬክ"
                  className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                />
              </div>
              <button
                type="button"
                onClick={handleQuickCreateDepartment}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0D9488] rounded-lg"
              >
                Save Department
              </button>
              <button
                type="button"
                onClick={() => setShowCreateDept(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-lg"
              >
                {t.cancel}
              </button>
            </div>
          )}

          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={form.must_change_password}
              onChange={(e) => setForm({ ...form, must_change_password: e.target.checked })}
              className="rounded border-slate-300 text-[#0D9488]"
            />
            Force user to change temporary password on first login (recommended)
          </label>

          <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={clearCreateForm}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
            >
              Clear Form
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0f766e] rounded-lg disabled:opacity-50"
            >
              {submitting ? "Creating..." : "Create Account"}
            </button>
          </div>
        </form>
      )}

      {/* Edit Account Panel */}
      {editingUser && (
        <form onSubmit={handleUpdateUser} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-sm font-bold text-slate-900">
              Edit Employee Account: <span className="font-mono text-[#0F294A]">{editingUser.username}</span>
            </h3>
            <button type="button" onClick={() => setEditingUser(null)} className="text-slate-400 hover:text-slate-700">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
              <input
                required
                value={editingUser.full_name}
                onChange={(e) => setEditingUser({ ...editingUser, full_name: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Department</label>
              <select
                value={editingUser.department_id || ""}
                onChange={(e) => setEditingUser({ ...editingUser, department_id: e.target.value || null })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Unassigned</option>
                {departments
                  .filter((d) => d.is_active)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.department_name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Position</label>
              <input
                value={editingUser.position || ""}
                onChange={(e) => setEditingUser({ ...editingUser, position: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Phone Number</label>
              <input
                value={editingUser.phone_number || ""}
                onChange={(e) => setEditingUser({ ...editingUser, phone_number: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Email Address</label>
              <input
                type="email"
                value={editingUser.email || ""}
                onChange={(e) => setEditingUser({ ...editingUser, email: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
              <select
                disabled={editingUser.is_super_admin}
                value={editingUser.role_id}
                onChange={(e) => setEditingUser({ ...editingUser, role_id: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
              >
                {roles
                  .filter((r) => editingUser.is_super_admin || r.role_name !== "Super Admin")
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.role_name}
                    </option>
                  ))}
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingUser(null)}
              className="px-4 py-2 text-xs font-medium bg-slate-100 rounded-lg"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] rounded-lg disabled:opacity-50"
            >
              {t.saveChanges}
            </button>
          </div>
        </form>
      )}

      {/* Reset Temporary Password Panel */}
      {resetTarget && (
        <form onSubmit={handleResetPassword} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Reset Temporary Password: <span className="font-mono text-[#0F294A]">{resetTarget.username}</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Forces a mandatory password change on next sign-in and optionally revokes active sessions.
              </p>
            </div>
            <button type="button" onClick={() => setResetTarget(null)} className="text-slate-400 hover:text-slate-700">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-slate-700">New Temporary Password</label>
                <button
                  type="button"
                  onClick={() => {
                    const pw = generateStrictTemporaryPassword();
                    setResetForm((prev) => ({
                      ...prev,
                      temporary_password: pw,
                      confirm_temporary_password: pw,
                    }));
                    setShowResetPw(true);
                  }}
                  className="text-[11px] font-semibold text-[#0D9488] hover:underline inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  Generate
                </button>
              </div>
              <div className="relative">
                <input
                  type={showResetPw ? "text" : "password"}
                  required
                  maxLength={128}
                  value={resetForm.temporary_password}
                  onChange={(e) => setResetForm({ ...resetForm, temporary_password: e.target.value })}
                  placeholder="8–12 lowercase letters (a–z)"
                  className="w-full pl-3 pr-9 py-2 text-sm border border-slate-300 rounded-lg"
                />
                <button
                  type="button"
                  onClick={() => setShowResetPw((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  {showResetPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Confirm Temporary Password</label>
              <input
                type={showResetPw ? "text" : "password"}
                required
                value={resetForm.confirm_temporary_password}
                onChange={(e) => setResetForm({ ...resetForm, confirm_temporary_password: e.target.value })}
                placeholder="Re-enter temporary password"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={resetForm.revoke_sessions}
              onChange={(e) => setResetForm({ ...resetForm, revoke_sessions: e.target.checked })}
            />
            Revoke all active login sessions for this employee immediately
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setResetTarget(null)}
              className="px-4 py-2 text-xs font-medium bg-slate-100 rounded-lg"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg disabled:opacity-50"
            >
              {submitting ? "Updating..." : "Reset Temporary Password"}
            </button>
          </div>
        </form>
      )}

      {/* Activate / Deactivate Confirmation */}
      {confirmToggle && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="text-sm text-amber-950">
            <p className="font-semibold">
              {confirmToggle.is_active ? "Deactivate" : "Activate"} account{" "}
              <span className="font-mono">{confirmToggle.username}</span>?
            </p>
            <p className="text-xs text-amber-800 mt-0.5">
              {confirmToggle.is_active
                ? "Active tokens will be revoked immediately. Employee history, attendance, and shift records are preserved."
                : "Restores sign-in access for this employee account."}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmToggle(null)}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg"
            >
              {t.cancel}
            </button>
            <button
              type="button"
              onClick={handleConfirmStatus}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F294A] rounded-lg"
            >
              {t.confirmAction}
            </button>
          </div>
        </div>
      )}

      {/* Staff Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <button
          type="button"
          onClick={() => {
            setStatusFilter("all");
            setPage(1);
          }}
          className={`text-left bg-white border rounded-xl p-4 shadow-sm transition-colors cursor-pointer ${
            statusFilter === "all" ? "border-[#0F294A] ring-1 ring-[#0F294A]/20" : "border-slate-200 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {t.totalStaffKpi}
            </span>
            <div className="w-8 h-8 rounded-lg bg-[#0F294A]/10 text-[#0F294A] flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-2">{users.length}</p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter("active");
            setPage(1);
          }}
          className={`text-left bg-white border rounded-xl p-4 shadow-sm transition-colors cursor-pointer ${
            statusFilter === "active" ? "border-[#0D9488] ring-1 ring-[#0D9488]/20" : "border-slate-200 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {t.activeStaffKpi}
            </span>
            <div className="w-8 h-8 rounded-lg bg-emerald-50 text-[#16A34A] flex items-center justify-center">
              <UserCheck className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-[#16A34A] mt-2">
            {users.filter((u) => u.is_active).length}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter("inactive");
            setPage(1);
          }}
          className={`text-left bg-white border rounded-xl p-4 shadow-sm transition-colors cursor-pointer ${
            statusFilter === "inactive" ? "border-amber-500 ring-1 ring-amber-500/20" : "border-slate-200 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {t.inactiveStaffKpi}
            </span>
            <div className="w-8 h-8 rounded-lg bg-amber-50 text-[#D97706] flex items-center justify-center">
              <UserX className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-[#D97706] mt-2">
            {users.filter((u) => !u.is_active).length}
          </p>
        </button>
      </div>

      {/* Search, Filter & Sort Toolbar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 flex-1 min-w-[240px] max-w-md">
          <Search className="w-4 h-4 text-slate-400" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name, username, role, department..."
            className="w-full text-sm focus:outline-none"
          />
        </div>
        <select
          value={departmentFilter}
          onChange={(e) => setDepartmentFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
        >
          <option value="">{t.allDepartments}</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.department_name}
            </option>
          ))}
        </select>
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
        >
          <option value="">All Roles</option>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.role_name}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as "all" | "active" | "inactive")}
          className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
        >
          <option value="all">All Statuses</option>
          <option value="active">{t.active}</option>
          <option value="inactive">{t.inactive}</option>
        </select>
        <select
          value={sortBy}
          onChange={(e) =>
            setSortBy(e.target.value as "newest" | "name_asc" | "username_asc" | "last_login")
          }
          className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
        >
          <option value="newest">{t.sortNewest}</option>
          <option value="name_asc">{t.sortNameAsc}</option>
          <option value="username_asc">{t.sortUsernameAsc}</option>
          <option value="last_login">{t.sortLastLogin}</option>
        </select>
      </div>

      {/* Employee Accounts Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-sm text-slate-500">{t.loading}</div>
        ) : filteredUsers.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-3 font-medium">Employee / Account</th>
                  <th className="text-left px-4 py-3 font-medium">Username</th>
                  <th className="text-left px-4 py-3 font-medium">Department & Position</th>
                  <th className="text-left px-4 py-3 font-medium">Role</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-left px-4 py-3 font-medium">Last Login</th>
                  <th className="text-right px-5 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedUsers.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <p className="font-medium text-slate-900">
                        {u.full_name}
                        {u.employee_code ? (
                          <span className="ml-2 font-mono text-[11px] text-slate-400">{u.employee_code}</span>
                        ) : null}
                      </p>
                      <p className="text-xs text-slate-500">{u.phone_number || u.email || "—"}</p>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{u.username}</td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      <p className="font-medium">{u.department_name || "—"}</p>
                      <p className="text-slate-500">{u.position || "—"}</p>
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-[#0F294A]">
                      {u.role_name}
                      {u.is_super_admin ? " · Root" : ""}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium space-y-0.5">
                      <span className={`block ${u.is_active ? "text-[#16A34A]" : "text-[#DC2626]"}`}>
                        {u.is_active ? t.active : t.inactive}
                      </span>
                      {u.must_change_password && (
                        <span className="inline-block text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                          Temp Password
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs font-mono tabular-nums text-slate-500">
                      {formatDisplayDate(u.last_login_at, calendarMode, lang, true)}
                    </td>
                    <td className="px-5 py-3 text-right space-x-2.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setEditingUser(u)}
                        className="text-xs font-medium text-[#0D9488] hover:underline"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setResetTarget(u);
                          setResetForm({ temporary_password: "", confirm_temporary_password: "", revoke_sessions: true });
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#0F294A] hover:underline"
                      >
                        <KeyRound className="w-3 h-3" />
                        Reset Password
                      </button>
                      <button
                        type="button"
                        onClick={() => openHistory(u)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                      >
                        <History className="w-3 h-3" />
                        History
                      </button>
                      {u.id !== currentUser.id && (
                        <button
                          type="button"
                          onClick={() => setConfirmToggle(u)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                        >
                          {u.is_active ? <UserX className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
                          {u.is_active ? "Deactivate" : "Activate"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 bg-slate-50 border-t border-slate-200 text-xs text-slate-600">
            <span>
              {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filteredUsers.length)} /{" "}
              {filteredUsers.length}
            </span>
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5">
                <span>{t.rowsPerPage}:</span>
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  className="px-2 py-1 bg-white border border-slate-200 rounded text-xs"
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                </select>
              </label>
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 bg-white border border-slate-200 rounded hover:bg-slate-100 disabled:opacity-40"
              >
                {t.previous}
              </button>
              <span className="font-mono">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 bg-white border border-slate-200 rounded hover:bg-slate-100 disabled:opacity-40"
              >
                {t.next}
              </button>
            </div>
          </div>
          </>
        )}
      </div>

      {/* Account Audit History Drawer / Card */}
      {historyUser && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h3 className="text-sm font-bold text-slate-900">
              Account Activity History: <span className="font-mono text-[#0F294A]">{historyUser.username}</span>
            </h3>
            <button type="button" onClick={() => setHistoryUser(null)} className="text-slate-400 hover:text-slate-700">
              <X className="w-4 h-4" />
            </button>
          </div>
          {historyLoading ? (
            <p className="text-xs text-slate-500">{t.loading}</p>
          ) : historyLogs.length === 0 ? (
            <p className="text-xs text-slate-500">No recorded account events yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto text-xs">
              {historyLogs.map((log) => (
                <div key={log.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-semibold text-[#0F294A] mr-2">{log.action}</span>
                    <span className="text-slate-700">{log.description}</span>
                  </div>
                  <span className="font-mono text-slate-400">
                    {formatDisplayDate(log.created_at, calendarMode, lang, true)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const RolesPermissionsView: React.FC<{ lang: LanguageCode; currentUser: AuthUser }> = ({
  lang,
  currentUser,
}) => {
  const t = translations[lang];
  const canManage = currentUser.is_super_admin || currentUser.permissions.includes("roles.manage");

  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [permissions, setPermissions] = useState<PermissionItem[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string>("");
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleDesc, setNewRoleDesc] = useState("");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const loadData = async (keepSelected?: string) => {
    try {
      const [r, p] = await Promise.all([
        apiRequest<RoleItem[]>("/roles"),
        apiRequest<PermissionItem[]>("/permissions"),
      ]);
      setRoles(r);
      setPermissions(p);
      const target = r.find((x) => x.id === (keepSelected || selectedRoleId)) || r[0];
      if (target) {
        setSelectedRoleId(target.id);
        setCheckedIds(new Set(target.permissions.map((perm) => perm.id)));
      }
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to load roles." });
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const selectedRole = roles.find((r) => r.id === selectedRoleId) || null;

  const handleSelectRole = (role: RoleItem) => {
    setSelectedRoleId(role.id);
    setCheckedIds(new Set(role.permissions.map((p) => p.id)));
    setMsg(null);
  };

  const handleTogglePerm = (permId: string) => {
    if (!canManage || selectedRole?.role_name === "Super Admin") return;
    const next = new Set(checkedIds);
    if (next.has(permId)) next.delete(permId);
    else next.add(permId);
    setCheckedIds(next);
  };

  const handleSavePermissions = async () => {
    if (!selectedRole) return;
    setSaving(true);
    setMsg(null);
    try {
      await apiRequest<RoleItem>(`/roles/${selectedRole.id}/permissions`, {
        method: "PUT",
        body: JSON.stringify({ permission_ids: Array.from(checkedIds) }),
      });
      setMsg({ type: "ok", text: `Updated permissions for '${selectedRole.role_name}'.` });
      await loadData(selectedRole.id);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to save permissions." });
    } finally {
      setSaving(false);
    }
  };

  const handleCreateRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRoleName.trim()) return;
    setMsg(null);
    try {
      const created = await apiRequest<RoleItem>("/roles", {
        method: "POST",
        body: JSON.stringify({ role_name: newRoleName.trim(), description: newRoleDesc.trim() || null }),
      });
      setNewRoleName("");
      setNewRoleDesc("");
      setMsg({ type: "ok", text: `Created role '${created.role_name}'.` });
      await loadData(created.id);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to create role." });
    }
  };

  const groupedPerms = permissions.reduce<Record<string, PermissionItem[]>>((acc, perm) => {
    if (!acc[perm.module_name]) acc[perm.module_name] = [];
    acc[perm.module_name].push(perm);
    return acc;
  }, {});

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navRoles}</h2>
        <p className="text-sm text-slate-500 mt-1">
          Configure backend-enforced RBAC permissions across all hospital cafeteria roles.
        </p>
      </div>

      {msg && (
        <div
          className={`p-3.5 rounded-lg border text-sm flex items-center gap-2 ${
            msg.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
              : "bg-red-50 border-red-200 text-[#DC2626]"
          }`}
        >
          <ShieldCheck className="w-4 h-4" />
          <span>{msg.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Role List + Create Custom Role */}
        <div className="lg:col-span-4 space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
            {roles.map((r) => (
              <button
                key={r.id}
                onClick={() => handleSelectRole(r)}
                className={`w-full text-left px-4 py-3 transition-colors ${
                  r.id === selectedRoleId ? "bg-[#0F294A] text-white" : "hover:bg-slate-50 text-slate-800"
                }`}
              >
                <p className="text-sm font-semibold">{r.role_name}</p>
                <p className={`text-xs mt-0.5 ${r.id === selectedRoleId ? "text-slate-200" : "text-slate-500"}`}>
                  {r.is_system_role ? "System Role" : "Custom Role"} · {r.permissions.length} permissions
                </p>
              </button>
            ))}
          </div>

          {canManage && (
            <form onSubmit={handleCreateRole} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <p className="text-xs font-semibold text-slate-900">Create Custom Role</p>
              <input
                required
                placeholder="Role name"
                value={newRoleName}
                onChange={(e) => setNewRoleName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <input
                placeholder="Description (optional)"
                value={newRoleDesc}
                onChange={(e) => setNewRoleDesc(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <button
                type="submit"
                className="w-full px-3 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg"
              >
                Add Role
              </button>
            </form>
          )}
        </div>

        {/* Permission Matrix */}
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          {selectedRole && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">{selectedRole.role_name}</h3>
                  <p className="text-xs text-slate-500 mt-0.5">{selectedRole.description}</p>
                </div>
                {canManage && selectedRole.role_name !== "Super Admin" && (
                  <button
                    onClick={handleSavePermissions}
                    disabled={saving}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0f766e] rounded-lg disabled:opacity-50"
                  >
                    {saving ? "Saving..." : t.saveChanges}
                  </button>
                )}
              </div>

              <div className="space-y-5">
                {Object.entries(groupedPerms).map(([moduleName, perms]) => (
                  <div key={moduleName} className="space-y-2">
                    <h4 className="text-xs font-semibold text-slate-500 capitalize border-b border-slate-100 pb-1">
                      {moduleName.replace("_", " ")}
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {perms.map((p) => (
                        <label
                          key={p.id}
                          className="flex items-start gap-2.5 p-2 rounded-lg hover:bg-slate-50 cursor-pointer text-xs"
                        >
                          <input
                            type="checkbox"
                            disabled={!canManage || selectedRole.role_name === "Super Admin"}
                            checked={checkedIds.has(p.id)}
                            onChange={() => handleTogglePerm(p.id)}
                            className="mt-0.5"
                          />
                          <div>
                            <p className="font-mono font-medium text-slate-800">{p.permission_name}</p>
                            <p className="text-slate-500">{p.description}</p>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
