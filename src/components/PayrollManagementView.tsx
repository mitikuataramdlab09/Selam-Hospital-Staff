import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  Download,
  FileText,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  ShieldAlert,
  X,
} from "lucide-react";
import {
  AuthUser,
  EmployeeItem,
  EmployeeSalaryItem,
  PayrollPaymentItem,
  PayrollPeriodItem,
  PayrollRecordItem,
  PayrollRuleItem,
  PayslipItem,
} from "../types/api";
import { apiRequest, downloadReportFile } from "../services/api";
import { LanguageCode, formatETB } from "../utils/formatters";

interface PayrollManagementViewProps {
  lang: LanguageCode;
  currentUser: AuthUser;
}

export const PayrollManagementView: React.FC<PayrollManagementViewProps> = ({ lang, currentUser }) => {
  // STRICT FRONTEND GATE: ONLY General Manager may access payroll/salary module
  if (currentUser.role_name !== "General Manager") {
    return (
      <div className="bg-white border border-red-200 rounded-2xl p-8 max-w-xl mx-auto text-center space-y-3">
        <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto">
          <ShieldAlert className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-slate-900">Confidential Access Restricted</h2>
        <p className="text-xs text-slate-600">
          Salary and payroll records are strictly restricted to the General Manager role. Your current role ({currentUser.role_name}) is not authorized to view or process payroll data.
        </p>
      </div>
    );
  }

  const [tab, setTab] = useState<"periods" | "salaries" | "payslips" | "payments" | "rules" | "reports">("periods");
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null);
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [salaries, setSalaries] = useState<EmployeeSalaryItem[]>([]);
  const [rules, setRules] = useState<PayrollRuleItem[]>([]);
  const [periods, setPeriods] = useState<PayrollPeriodItem[]>([]);
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>("");
  const [periodRecords, setPeriodRecords] = useState<PayrollRecordItem[]>([]);
  const [payslips, setPayslips] = useState<PayslipItem[]>([]);
  const [payments, setPayments] = useState<PayrollPaymentItem[]>([]);
  const [printablePayslip, setPrintablePayslip] = useState<PayslipItem | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Forms
  const [salForm, setSalForm] = useState({
    employee_id: "",
    salary_type: "monthly",
    basic_salary: "",
    default_allowance: "0.00",
    overtime_hourly_rate: "0.00",
    bank_name: "",
    bank_account_number: "",
    effective_date: new Date().toISOString().slice(0, 10),
    change_reason: "",
  });

  const [periodForm, setPeriodForm] = useState({
    period_code: `PAY-${new Date().toISOString().slice(0, 7)}`,
    period_name: "",
    start_date: new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10),
    end_date: new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).toISOString().slice(0, 10),
    payroll_rule_id: "",
  });

  const [adjRecordId, setAdjRecordId] = useState("");
  const [adjKind, setAdjKind] = useState<"earning" | "deduction">("earning");
  const [adjType, setAdjType] = useState("bonus");
  const [adjDesc, setAdjDesc] = useState("");
  const [adjAmount, setAdjAmount] = useState("");

  const [payForm, setPayForm] = useState({
    payroll_record_id: "",
    payment_date: new Date().toISOString().slice(0, 10),
    payment_method: "bank_transfer",
    transaction_reference: "",
    amount_paid: "",
    payment_status: "paid",
  });

  const [ruleForm, setRuleForm] = useState({
    rule_name: "Hospital Cafeteria Payroll Policy",
    effective_from: new Date().toISOString().slice(0, 10),
    tax_rate_pct: "0.0000",
    pension_employee_pct: "0.0000",
    pension_employer_pct: "0.0000",
    overtime_multiplier: "1.50",
    absence_deduction_enabled: false,
    standard_working_days_per_month: 26,
  });

  const [reportType, setReportType] = useState("monthly_summary");

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [dashRes, empRes, salRes, ruleRes, perRes, psRes, pmtRes] = await Promise.all([
        apiRequest<Record<string, unknown>>("/payroll/dashboard"),
        apiRequest<{ items: EmployeeItem[] }>("/employees?limit=200"),
        apiRequest<EmployeeSalaryItem[]>("/payroll/salaries"),
        apiRequest<PayrollRuleItem[]>("/payroll/rules"),
        apiRequest<PayrollPeriodItem[]>("/payroll/periods"),
        apiRequest<PayslipItem[]>("/payroll/payslips"),
        apiRequest<PayrollPaymentItem[]>("/payroll/payments"),
      ]);
      setDashboard(dashRes);
      setEmployees(empRes.items);
      setSalaries(salRes);
      setRules(ruleRes);
      setPeriods(perRes);
      setPayslips(psRes);
      setPayments(pmtRes);

      if (!salForm.employee_id && empRes.items.length > 0) {
        setSalForm((f) => ({ ...f, employee_id: empRes.items[0].id }));
      }
      if (!periodForm.payroll_rule_id && ruleRes.length > 0) {
        setPeriodForm((f) => ({ ...f, payroll_rule_id: ruleRes[0].id }));
      }
      const activePerId = selectedPeriodId || perRes[0]?.id || "";
      if (activePerId) {
        setSelectedPeriodId(activePerId);
        const recs = await apiRequest<PayrollRecordItem[]>(`/payroll/periods/${activePerId}/records`);
        setPeriodRecords(recs);
      } else {
        setPeriodRecords([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load confidential payroll data.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [selectedPeriodId]);

  const handleSaveSalary = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!salForm.employee_id) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/payroll/salaries/${salForm.employee_id}`, {
        method: "PUT",
        body: JSON.stringify({
          salary_type: salForm.salary_type,
          basic_salary: salForm.basic_salary,
          default_allowance: salForm.default_allowance || "0",
          overtime_hourly_rate: salForm.overtime_hourly_rate || "0",
          bank_name: salForm.bank_name.trim() || null,
          bank_account_number: salForm.bank_account_number.trim() || null,
          effective_date: salForm.effective_date,
          change_reason: salForm.change_reason.trim() || null,
        }),
      });
      setSuccess("Employee salary profile saved.");
      setSalForm((f) => ({ ...f, basic_salary: "", change_reason: "" }));
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save salary.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePeriod = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await apiRequest<PayrollPeriodItem>("/payroll/periods", {
        method: "POST",
        body: JSON.stringify({
          ...periodForm,
          payroll_rule_id: periodForm.payroll_rule_id || null,
        }),
      });
      setSelectedPeriodId(created.id);
      setSuccess(`Created payroll period ${created.period_code}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create period.");
    } finally {
      setBusy(false);
    }
  };

  const handlePeriodAction = async (
    action: "calculate" | "validate" | "finalize" | "generate-payslips" | "reopen"
  ) => {
    if (!selectedPeriodId) return;
    setBusy(true);
    setError(null);
    try {
      if (action === "reopen") {
        await apiRequest(`/payroll/periods/${selectedPeriodId}/reopen`, {
          method: "POST",
          body: JSON.stringify({ reason: "Reopened by General Manager for adjustment verification" }),
        });
      } else {
        await apiRequest(`/payroll/periods/${selectedPeriodId}/${action}`, { method: "POST" });
      }
      setSuccess(`Payroll action '${action}' completed.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Payroll action failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleAddAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjRecordId || !adjAmount) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/payroll/records/${adjRecordId}/adjustments`, {
        method: "POST",
        body: JSON.stringify({
          adjustment_kind: adjKind,
          item_type: adjType,
          description: adjDesc.trim(),
          amount: adjAmount,
        }),
      });
      setAdjDesc("");
      setAdjAmount("");
      setSuccess("Adjustment applied and totals recalculated.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Adjustment failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payForm.payroll_record_id) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/payroll/payments", {
        method: "POST",
        body: JSON.stringify({
          ...payForm,
          transaction_reference: payForm.transaction_reference.trim() || null,
        }),
      });
      setPayForm((f) => ({ ...f, transaction_reference: "", amount_paid: "" }));
      setSuccess("Payroll payment recorded.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record payment.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/payroll/rules", {
        method: "POST",
        body: JSON.stringify(ruleForm),
      });
      setSuccess("Payroll policy rule created.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create rule.");
    } finally {
      setBusy(false);
    }
  };

  const selectedPeriod = periods.find((p) => p.id === selectedPeriodId) || null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-[#0D9488]" />
            <h1 className="text-xl font-bold text-slate-900">
              {lang === "am" ? "የደመወዝ እና ክፍያ አስተዳደር" : "Confidential Payroll & Salary Management"}
            </h1>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Restricted strictly to General Manager · Currency: ETB · Audited Decimals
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
      {dashboard && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] text-slate-500 font-medium">Configured Salaries</p>
            <p className="text-2xl font-bold text-[#0F294A] tabular-nums mt-1">
              {String(dashboard.configured_salaries_count ?? 0)}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] text-slate-500 font-medium">Latest Period Gross</p>
            <p className="text-xl font-bold text-slate-900 tabular-nums mt-1">
              {selectedPeriod ? formatETB(selectedPeriod.total_gross, lang) : "—"}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] text-slate-500 font-medium">Latest Period Net</p>
            <p className="text-xl font-bold text-[#0D9488] tabular-nums mt-1">
              {selectedPeriod ? formatETB(selectedPeriod.total_net, lang) : "—"}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] text-slate-500 font-medium">Total Paid to Date</p>
            <p className="text-xl font-bold text-[#16A34A] tabular-nums mt-1">
              {formatETB(String(dashboard.total_paid_to_date ?? "0"), lang)}
            </p>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200">
        {(
          [
            { id: "periods", label: "Payroll Runs & Periods" },
            { id: "salaries", label: "Employee Salaries" },
            { id: "payslips", label: "Payslips & PDF" },
            { id: "payments", label: "Salary Payments" },
            { id: "rules", label: "Payroll Rules" },
            { id: "reports", label: "Confidential Reports" },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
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

      {/* TAB: PERIODS & RUNS */}
      {tab === "periods" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <form onSubmit={handleCreatePeriod} className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs">
              <h3 className="text-sm font-bold text-slate-900">Create Payroll Period</h3>
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  value={periodForm.period_code}
                  onChange={(e) => setPeriodForm({ ...periodForm, period_code: e.target.value })}
                  placeholder="PAY-2026-11"
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
                />
                <input
                  required
                  value={periodForm.period_name}
                  onChange={(e) => setPeriodForm({ ...periodForm, period_name: e.target.value })}
                  placeholder="November 2026"
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  value={periodForm.start_date}
                  onChange={(e) => setPeriodForm({ ...periodForm, start_date: e.target.value })}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
                <input
                  type="date"
                  value={periodForm.end_date}
                  onChange={(e) => setPeriodForm({ ...periodForm, end_date: e.target.value })}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <select
                value={periodForm.payroll_rule_id}
                onChange={(e) => setPeriodForm({ ...periodForm, payroll_rule_id: e.target.value })}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                {rules.map((r) => (
                  <option key={r.id} value={r.id}>{r.rule_code} · {r.rule_name}</option>
                ))}
              </select>
              <button type="submit" disabled={busy} className="w-full py-2 font-semibold bg-[#0F294A] text-white rounded-lg">
                Create Payroll Period
              </button>
            </form>

            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                  value={selectedPeriodId}
                  onChange={(e) => setSelectedPeriodId(e.target.value)}
                  className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select Payroll Period...</option>
                  {periods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.period_code} — {p.period_name} ({p.status.toUpperCase()})
                    </option>
                  ))}
                </select>
                {selectedPeriod && (
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    {selectedPeriod.status !== "finalized" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePeriodAction("calculate")}
                        className="px-3 py-1.5 font-semibold bg-[#0F294A] text-white rounded-lg"
                      >
                        Calculate Payroll
                      </button>
                    )}
                    {selectedPeriod.status === "calculated" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePeriodAction("validate")}
                        className="px-3 py-1.5 font-semibold bg-[#0D9488] text-white rounded-lg"
                      >
                        Validate
                      </button>
                    )}
                    {selectedPeriod.status === "validated" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePeriodAction("finalize")}
                        className="px-3 py-1.5 font-semibold bg-[#16A34A] text-white rounded-lg"
                      >
                        Finalize & Lock
                      </button>
                    )}
                    {(selectedPeriod.status === "validated" || selectedPeriod.status === "finalized") && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePeriodAction("generate-payslips")}
                        className="px-3 py-1.5 font-semibold border border-slate-300 rounded-lg hover:bg-slate-50"
                      >
                        Issue Payslips
                      </button>
                    )}
                    {selectedPeriod.status === "finalized" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePeriodAction("reopen")}
                        className="px-3 py-1.5 font-semibold text-amber-700 border border-amber-300 rounded-lg"
                      >
                        Reopen
                      </button>
                    )}
                  </div>
                )}
              </div>

              {selectedPeriod && (
                <div className="grid grid-cols-4 gap-2 text-xs bg-slate-50 p-3 rounded-lg border border-slate-200">
                  <div>
                    <span className="text-slate-500">Employees:</span>{" "}
                    <span className="font-bold tabular-nums">{selectedPeriod.total_employees}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Gross:</span>{" "}
                    <span className="font-bold tabular-nums">{formatETB(selectedPeriod.total_gross, lang)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Deductions:</span>{" "}
                    <span className="font-bold tabular-nums text-red-600">{formatETB(selectedPeriod.total_deductions, lang)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Net Payable:</span>{" "}
                    <span className="font-bold tabular-nums text-[#0D9488]">{formatETB(selectedPeriod.total_net, lang)}</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Employee</th>
                    <th className="px-4 py-2.5">Worked / Sched</th>
                    <th className="px-4 py-2.5 text-right">Basic</th>
                    <th className="px-4 py-2.5 text-right">Allow + OT</th>
                    <th className="px-4 py-2.5 text-right">Gross</th>
                    <th className="px-4 py-2.5 text-right">Deductions</th>
                    <th className="px-4 py-2.5 text-right">Net Salary</th>
                    <th className="px-4 py-2.5">Flags</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {periodRecords.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        Select a period and click Calculate Payroll to generate salary lines.
                      </td>
                    </tr>
                  ) : (
                    periodRecords.map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-2.5">
                          <span className="font-mono font-semibold text-[#0F294A] mr-1.5">{r.employee_code}</span>
                          {r.employee_name}
                        </td>
                        <td className="px-4 py-2.5 tabular-nums">{r.days_worked} / {r.scheduled_days}d</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{formatETB(r.basic_salary, lang)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">
                          {formatETB(String(Number(r.allowances_total) + Number(r.overtime_pay) + Number(r.bonuses_total)), lang)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{formatETB(r.gross_salary, lang)}</td>
                        <td className="px-4 py-2.5 text-right text-red-600 tabular-nums">{formatETB(r.total_deductions, lang)}</td>
                        <td className="px-4 py-2.5 text-right font-bold text-[#0D9488] tabular-nums">{formatETB(r.net_salary, lang)}</td>
                        <td className="px-4 py-2.5 text-[11px] text-amber-700">
                          {r.attendance_flags.length > 0 ? r.attendance_flags.join(", ") : "OK"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {selectedPeriod && selectedPeriod.status !== "finalized" && periodRecords.length > 0 && (
            <form onSubmit={handleAddAdjustment} className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center gap-2.5 text-xs">
              <span className="font-bold text-slate-800 mr-1">Add Line Adjustment:</span>
              <select
                required
                value={adjRecordId}
                onChange={(e) => setAdjRecordId(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Employee...</option>
                {periodRecords.map((r) => (
                  <option key={r.id} value={r.id}>{r.employee_code} · {r.employee_name}</option>
                ))}
              </select>
              <select
                value={adjKind}
                onChange={(e) => setAdjKind(e.target.value as "earning" | "deduction")}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="earning">Earning (+)</option>
                <option value="deduction">Deduction (-)</option>
              </select>
              <select
                value={adjType}
                onChange={(e) => setAdjType(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                {adjKind === "earning" ? (
                  <>
                    <option value="bonus">Bonus</option>
                    <option value="allowance">Allowance</option>
                    <option value="overtime">Overtime</option>
                    <option value="incentive">Incentive</option>
                  </>
                ) : (
                  <>
                    <option value="advance">Salary Advance</option>
                    <option value="absence">Absence</option>
                    <option value="tax">Tax</option>
                    <option value="other">Other Deduction</option>
                  </>
                )}
              </select>
              <input
                required
                value={adjDesc}
                onChange={(e) => setAdjDesc(e.target.value)}
                placeholder="Description..."
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
              <input
                required
                type="number"
                step="0.01"
                min="0.01"
                value={adjAmount}
                onChange={(e) => setAdjAmount(e.target.value)}
                placeholder="ETB Amount"
                className="w-28 px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
              <button type="submit" disabled={busy} className="px-3.5 py-1.5 font-semibold bg-[#0F294A] text-white rounded-lg">
                Apply
              </button>
            </form>
          )}
        </div>
      )}

      {/* TAB: EMPLOYEE SALARIES */}
      {tab === "salaries" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5 text-right">Basic Salary</th>
                  <th className="px-4 py-2.5 text-right">Allowance</th>
                  <th className="px-4 py-2.5 text-right">OT Rate/hr</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {salaries.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-2.5">
                      <span className="font-mono font-semibold text-[#0F294A] mr-1.5">{s.employee_code}</span>
                      {s.employee_name}
                    </td>
                    <td className="px-4 py-2.5 capitalize">{s.salary_type}</td>
                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{formatETB(s.basic_salary, lang)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatETB(s.default_allowance, lang)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatETB(s.overtime_hourly_rate, lang)}</td>
                    <td className="px-4 py-2.5 font-semibold text-[#16A34A] capitalize">{s.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form onSubmit={handleSaveSalary} className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs h-fit">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-[#0D9488]" /> Configure Salary Profile
            </h3>
            <select
              required
              value={salForm.employee_id}
              onChange={(e) => setSalForm({ ...salForm, employee_id: e.target.value })}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
            >
              {employees.map((e) => (
                <option key={e.id} value={e.id}>{e.employee_code} · {e.full_name}</option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={salForm.salary_type}
                onChange={(e) => setSalForm({ ...salForm, salary_type: e.target.value })}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="monthly">Monthly</option>
                <option value="daily">Daily Rate</option>
                <option value="hourly">Hourly Rate</option>
              </select>
              <input
                type="number"
                step="0.01"
                required
                value={salForm.basic_salary}
                onChange={(e) => setSalForm({ ...salForm, basic_salary: e.target.value })}
                placeholder="Basic ETB *"
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="0.01"
                value={salForm.default_allowance}
                onChange={(e) => setSalForm({ ...salForm, default_allowance: e.target.value })}
                placeholder="Allowance ETB"
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
              <input
                type="number"
                step="0.01"
                value={salForm.overtime_hourly_rate}
                onChange={(e) => setSalForm({ ...salForm, overtime_hourly_rate: e.target.value })}
                placeholder="OT Rate/hr ETB"
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                value={salForm.bank_name}
                onChange={(e) => setSalForm({ ...salForm, bank_name: e.target.value })}
                placeholder="Bank Name"
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
              <input
                value={salForm.bank_account_number}
                onChange={(e) => setSalForm({ ...salForm, bank_account_number: e.target.value })}
                placeholder="Account Number"
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
            </div>
            <input
              value={salForm.change_reason}
              onChange={(e) => setSalForm({ ...salForm, change_reason: e.target.value })}
              placeholder="Effective reason / note"
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
            <button type="submit" disabled={busy} className="w-full py-2 font-semibold bg-[#0F294A] text-white rounded-lg">
              Save Salary Profile
            </button>
          </form>
        </div>
      )}

      {/* TAB: PAYSLIPS */}
      {tab === "payslips" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Payslip #</th>
                <th className="px-4 py-2.5">Period</th>
                <th className="px-4 py-2.5">Employee</th>
                <th className="px-4 py-2.5 text-right">Gross</th>
                <th className="px-4 py-2.5 text-right">Net Salary</th>
                <th className="px-4 py-2.5">Payment Status</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payslips.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    Validate or finalize a payroll period, then click Issue Payslips.
                  </td>
                </tr>
              ) : (
                payslips.map((ps) => (
                  <tr key={ps.id}>
                    <td className="px-4 py-2.5 font-mono font-semibold text-[#0F294A]">{ps.payslip_number}</td>
                    <td className="px-4 py-2.5">{ps.period_name}</td>
                    <td className="px-4 py-2.5">{ps.employee_code} · {ps.employee_name}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatETB(ps.gross_salary, lang)}</td>
                    <td className="px-4 py-2.5 text-right font-bold text-[#0D9488] tabular-nums">{formatETB(ps.net_salary, lang)}</td>
                    <td className="px-4 py-2.5 font-semibold capitalize">{ps.payment_status}</td>
                    <td className="px-4 py-2.5 text-right space-x-2">
                      <button
                        type="button"
                        onClick={() => setPrintablePayslip(ps)}
                        className="text-[#0F294A] font-semibold hover:underline inline-flex items-center gap-1"
                      >
                        <FileText className="w-3.5 h-3.5" /> View
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void downloadReportFile(`/payroll/payslips/${ps.id}/pdf`, `${ps.payslip_number}.pdf`)
                        }
                        className="text-[#0D9488] font-semibold hover:underline inline-flex items-center gap-1"
                      >
                        <Download className="w-3.5 h-3.5" /> PDF
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB: PAYMENTS */}
      {tab === "payments" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Period</th>
                  <th className="px-4 py-2.5">Method</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2.5 font-mono">{p.payment_date}</td>
                    <td className="px-4 py-2.5">{p.employee_code} · {p.employee_name}</td>
                    <td className="px-4 py-2.5">{p.period_name}</td>
                    <td className="px-4 py-2.5 capitalize">{p.payment_method.replace(/_/g, " ")}</td>
                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{formatETB(p.amount_paid, lang)}</td>
                    <td className="px-4 py-2.5 font-semibold capitalize text-[#16A34A]">{p.payment_status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <form onSubmit={handleRecordPayment} className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs h-fit">
            <h3 className="text-sm font-bold text-slate-900">Record Salary Payment</h3>
            <select
              required
              value={payForm.payroll_record_id}
              onChange={(e) => setPayForm({ ...payForm, payroll_record_id: e.target.value })}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
            >
              <option value="">Select payroll record...</option>
              {periodRecords.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.employee_code} · {r.employee_name} (Net {r.net_salary} ETB)
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                value={payForm.payment_date}
                onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
              <select
                value={payForm.payment_method}
                onChange={(e) => setPayForm({ ...payForm, payment_method: e.target.value })}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="bank_transfer">Bank Transfer</option>
                <option value="cash">Cash</option>
                <option value="mobile_money">Mobile Money</option>
                <option value="cheque">Cheque</option>
              </select>
            </div>
            <input
              required
              type="number"
              step="0.01"
              value={payForm.amount_paid}
              onChange={(e) => setPayForm({ ...payForm, amount_paid: e.target.value })}
              placeholder="Amount Paid (ETB) *"
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
            <input
              value={payForm.transaction_reference}
              onChange={(e) => setPayForm({ ...payForm, transaction_reference: e.target.value })}
              placeholder="Bank / Receipt Reference"
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
            <button type="submit" disabled={busy} className="w-full py-2 font-semibold bg-[#0F294A] text-white rounded-lg">
              Save Payment Record
            </button>
          </form>
        </div>
      )}

      {/* TAB: RULES */}
      {tab === "rules" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <form onSubmit={handleCreateRule} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-slate-900">Create Configurable Payroll Rate Policy</h3>
            <p className="text-[11px] text-slate-500">
              All statutory tax, pension, and overtime percentages are explicitly configured by the General Manager.
            </p>
            <input
              required
              value={ruleForm.rule_name}
              onChange={(e) => setRuleForm({ ...ruleForm, rule_name: e.target.value })}
              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg"
            />
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-slate-600 mb-1">Tax %</label>
                <input
                  value={ruleForm.tax_rate_pct}
                  onChange={(e) => setRuleForm({ ...ruleForm, tax_rate_pct: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Emp Pension %</label>
                <input
                  value={ruleForm.pension_employee_pct}
                  onChange={(e) => setRuleForm({ ...ruleForm, pension_employee_pct: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Employer Pen %</label>
                <input
                  value={ruleForm.pension_employer_pct}
                  onChange={(e) => setRuleForm({ ...ruleForm, pension_employer_pct: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-600 mb-1">OT Multiplier</label>
                <input
                  value={ruleForm.overtime_multiplier}
                  onChange={(e) => setRuleForm({ ...ruleForm, overtime_multiplier: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex items-end pb-1">
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={ruleForm.absence_deduction_enabled}
                    onChange={(e) => setRuleForm({ ...ruleForm, absence_deduction_enabled: e.target.checked })}
                  />
                  <span>Deduct Unexcused Absences</span>
                </label>
              </div>
            </div>
            <button type="submit" disabled={busy} className="px-4 py-2 font-semibold bg-[#0F294A] text-white rounded-lg">
              Save Payroll Policy Rule
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2.5 text-xs">
            <h3 className="text-sm font-bold text-slate-900">Configured Rules</h3>
            {rules.map((r) => (
              <div key={r.id} className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="flex justify-between font-bold text-slate-900">
                  <span>{r.rule_name}</span>
                  <span className="font-mono text-[#0D9488]">{r.rule_code}</span>
                </div>
                <p className="text-slate-600 mt-1">
                  Tax: {r.tax_rate_pct}% · Emp Pension: {r.pension_employee_pct}% · Employer Pension: {r.pension_employer_pct}% · OT x{r.overtime_multiplier}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB: REPORTS */}
      {tab === "reports" && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">Confidential Payroll Reports (General Manager Only)</h3>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <select
              value={reportType}
              onChange={(e) => setReportType(e.target.value)}
              className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
            >
              <option value="monthly_summary">Monthly Payroll Summary</option>
              <option value="department_cost">Department Payroll Cost</option>
              <option value="employee_history">Employee Salary History</option>
              <option value="deductions">Deductions & Tax Report</option>
              <option value="overtime">Overtime & Allowances</option>
              <option value="payment_status">Payment Status Summary</option>
            </select>
            <button
              type="button"
              onClick={() =>
                void downloadReportFile(
                  `/payroll/reports/${reportType}?${selectedPeriodId ? `period_id=${selectedPeriodId}&` : ""}format=csv`,
                  `selam_payroll_${reportType}.csv`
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
                  `/payroll/reports/${reportType}?${selectedPeriodId ? `period_id=${selectedPeriodId}&` : ""}format=xlsx`,
                  `selam_payroll_${reportType}.xlsx`
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold bg-[#0F294A] text-white rounded-lg"
            >
              <Download className="w-3.5 h-3.5" /> Export Excel
            </button>
          </div>
        </div>
      )}

      {/* PRINTABLE PAYSLIP MODAL */}
      {printablePayslip && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <p className="text-xs font-bold text-[#0F294A] uppercase">{printablePayslip.organization_name}</p>
                <h2 className="text-base font-bold text-slate-900">Payslip {printablePayslip.payslip_number}</h2>
                <p className="text-xs text-slate-500">
                  {printablePayslip.period_name} ({printablePayslip.start_date} to {printablePayslip.end_date})
                </p>
              </div>
              <button onClick={() => setPrintablePayslip(null)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div className="text-xs space-y-1 bg-slate-50 p-3 rounded-lg border border-slate-200">
              <p><span className="text-slate-500">Employee:</span> <strong>{printablePayslip.employee_name}</strong> ({printablePayslip.employee_code})</p>
              <p><span className="text-slate-500">Department:</span> {printablePayslip.department_name} · {printablePayslip.job_position}</p>
            </div>
            <div className="grid grid-cols-2 gap-4 text-xs">
              <div className="space-y-1.5">
                <p className="font-bold text-slate-800 border-b pb-1">Earnings</p>
                <div className="flex justify-between"><span>Basic</span><span className="tabular-nums">{formatETB(printablePayslip.basic_salary, lang)}</span></div>
                <div className="flex justify-between"><span>Allowances</span><span className="tabular-nums">{formatETB(printablePayslip.allowances_total, lang)}</span></div>
                <div className="flex justify-between"><span>Overtime</span><span className="tabular-nums">{formatETB(printablePayslip.overtime_pay, lang)}</span></div>
                <div className="flex justify-between"><span>Bonuses</span><span className="tabular-nums">{formatETB(printablePayslip.bonuses_total, lang)}</span></div>
                <div className="flex justify-between font-bold border-t pt-1"><span>Gross</span><span className="tabular-nums">{formatETB(printablePayslip.gross_salary, lang)}</span></div>
              </div>
              <div className="space-y-1.5">
                <p className="font-bold text-slate-800 border-b pb-1">Deductions</p>
                <div className="flex justify-between"><span>Tax</span><span className="tabular-nums">{formatETB(printablePayslip.tax_deduction, lang)}</span></div>
                <div className="flex justify-between"><span>Pension</span><span className="tabular-nums">{formatETB(printablePayslip.pension_employee_deduction, lang)}</span></div>
                <div className="flex justify-between"><span>Absence</span><span className="tabular-nums">{formatETB(printablePayslip.absence_deduction, lang)}</span></div>
                <div className="flex justify-between"><span>Advance / Other</span><span className="tabular-nums">{formatETB(String(Number(printablePayslip.advance_deduction) + Number(printablePayslip.other_deductions)), lang)}</span></div>
                <div className="flex justify-between font-bold text-red-600 border-t pt-1"><span>Total Ded.</span><span className="tabular-nums">{formatETB(printablePayslip.total_deductions, lang)}</span></div>
              </div>
            </div>
            <div className="bg-[#0F294A] text-white rounded-xl p-3.5 flex items-center justify-between">
              <span className="text-xs font-semibold">NET SALARY PAYABLE</span>
              <span className="text-lg font-bold tabular-nums">{formatETB(printablePayslip.net_salary, lang)}</span>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-lg"
              >
                <Printer className="w-3.5 h-3.5" /> Print
              </button>
              <button
                type="button"
                onClick={() =>
                  void downloadReportFile(
                    `/payroll/payslips/${printablePayslip.id}/pdf`,
                    `${printablePayslip.payslip_number}.pdf`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#0D9488] text-white rounded-lg"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Download PDF
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
