import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ShieldAlert,
  Thermometer,
} from "lucide-react";
import { apiRequest } from "../services/api";
import { AuthUser, EmployeeItem, InventoryBatchItem } from "../types/api";
import { CalendarMode, formatDisplayDate, formatQty, LanguageCode } from "../utils/formatters";

export const FoodSafetyView: React.FC<{
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
}> = ({ lang, calendarMode, currentUser }) => {
  const canManage = currentUser.is_super_admin || currentUser.permissions.includes("food_safety.manage");
  const canQuarantine = currentUser.is_super_admin || currentUser.permissions.includes("food_safety.quarantine");
  const canIncident = currentUser.is_super_admin || currentUser.permissions.includes("food_safety.incidents");

  const [tab, setTab] = useState<"cold_chain" | "quarantine" | "hygiene" | "incidents" | "policy">("cold_chain");
  const [equipment, setEquipment] = useState<any[]>([]);
  const [tempLogs, setTempLogs] = useState<any[]>([]);
  const [excursions, setExcursions] = useState<any[]>([]);
  const [quarantines, setQuarantines] = useState<any[]>([]);
  const [batches, setBatches] = useState<InventoryBatchItem[]>([]);
  const [hygiene, setHygiene] = useState<any[]>([]);
  const [cleaning, setCleaning] = useState<any[]>([]);
  const [training, setTraining] = useState<any[]>([]);
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [incidents, setIncidents] = useState<any[]>([]);
  const [policies, setPolicies] = useState<any[]>([]);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Form states
  const [selEqId, setSelEqId] = useState("");
  const [tempVal, setTempVal] = useState("2.5");
  const [tempNote, setTempNote] = useState("");
  const [selBatchId, setSelBatchId] = useState("");
  const [qReason, setQReason] = useState("");
  const [hygArea, setHygArea] = useState("Main Kitchen");
  const [hygScore, setHygScore] = useState("95");
  const [hygFindings, setHygFindings] = useState("");
  const [incTitle, setIncTitle] = useState("");
  const [incDesc, setIncDesc] = useState("");
  const [incType, setIncType] = useState("contamination_risk");
  const [trEmpId, setTrEmpId] = useState("");
  const [trCourse, setTrCourse] = useState("Food Handler Hygiene & HACCP");

  const loadAll = async () => {
    try {
      const [eq, tl, exc, qr, hy, cl, tr, inc, pol] = await Promise.all([
        apiRequest<any[]>("/food-safety/equipment"),
        apiRequest<any[]>("/food-safety/temperature-logs"),
        apiRequest<any[]>("/food-safety/excursions"),
        apiRequest<any[]>("/food-safety/quarantines"),
        apiRequest<any[]>("/food-safety/hygiene-inspections"),
        apiRequest<any[]>("/food-safety/cleaning-schedules"),
        apiRequest<any[]>("/food-safety/training"),
        apiRequest<any[]>("/food-safety/incidents"),
        apiRequest<any[]>("/food-safety/policies"),
      ]);
      setEquipment(eq);
      setTempLogs(tl);
      setExcursions(exc);
      setQuarantines(qr);
      setHygiene(hy);
      setCleaning(cl);
      setTraining(tr);
      setIncidents(inc);
      setPolicies(pol);
      if (!selEqId && eq.length > 0) setSelEqId(eq[0].id);
    } catch {
      // ignore partial permission limitations
    }
    try {
      const b = await apiRequest<InventoryBatchItem[]>("/inventory/batches");
      setBatches(b);
      if (!selBatchId && b.length > 0) setSelBatchId(b[0].id);
    } catch {
      setBatches([]);
    }
    try {
      const e = await apiRequest<{ items: EmployeeItem[] }>("/employees?limit=200");
      setEmployees(e.items || []);
      if (!trEmpId && e.items?.length > 0) setTrEmpId(e.items[0].id);
    } catch {
      setEmployees([]);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const submitTemp = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      const res = await apiRequest<any>("/food-safety/temperature-logs", {
        method: "POST",
        body: JSON.stringify({ equipment_id: selEqId, recorded_temp_c: tempVal, notes: tempNote, source: "manual" }),
      });
      setTempNote("");
      setMsg({
        type: res.status === "EXCURSION" ? "err" : "ok",
        text:
          res.status === "EXCURSION"
            ? `Temperature excursion flagged (${res.recorded_temp_c}°C)! Security & safety alert generated.`
            : `Temperature reading (${res.recorded_temp_c}°C) saved (${res.status}).`,
      });
      loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to record temperature." });
    }
  };

  const resolveExcursion = async (id: string) => {
    await apiRequest(`/food-safety/excursions/${id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ corrective_action: "Equipment inspected, temperature stabilized, stock verified safe." }),
    });
    loadAll();
  };

  const submitQuarantine = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest("/food-safety/quarantines", {
        method: "POST",
        body: JSON.stringify({ batch_id: selBatchId, reason: qReason }),
      });
      setQReason("");
      setMsg({ type: "ok", text: "Batch quarantined and blocked from kitchen issue / POS sale." });
      loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Quarantine failed." });
    }
  };

  const quarantineAction = async (id: string, action: "release" | "dispose") => {
    await apiRequest(`/food-safety/quarantines/${id}/${action}`, {
      method: "POST",
      body: JSON.stringify({ resolution_notes: action === "release" ? "Cleared by food safety inspection" : "Disposed per hospital protocol" }),
    });
    loadAll();
  };

  const submitHygiene = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest("/food-safety/hygiene-inspections", {
      method: "POST",
      body: JSON.stringify({ area_name: hygArea, score_pct: Number(hygScore), findings: hygFindings }),
    });
    setHygFindings("");
    setMsg({ type: "ok", text: "Hygiene inspection saved." });
    loadAll();
  };

  const completeCleaning = async (id: string) => {
    await apiRequest(`/food-safety/cleaning-schedules/${id}/complete`, { method: "POST" });
    loadAll();
  };

  const submitTraining = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trEmpId) return;
    await apiRequest("/food-safety/training", {
      method: "POST",
      body: JSON.stringify({ employee_id: trEmpId, course_name: trCourse }),
    });
    setMsg({ type: "ok", text: "Staff food safety training certificate logged." });
    loadAll();
  };

  const submitIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest("/food-safety/incidents", {
      method: "POST",
      body: JSON.stringify({ title: incTitle, description: incDesc, incident_type: incType, severity: "high" }),
    });
    setIncTitle("");
    setIncDesc("");
    setMsg({ type: "ok", text: "Food safety incident logged and escalated." });
    loadAll();
  };

  const resolveIncident = async (id: string) => {
    await apiRequest(`/food-safety/incidents/${id}/capa`, {
      method: "POST",
      body: JSON.stringify({ capa_plan: "Root cause addressed; staff retrained and preventive checks verified.", resolve: true }),
    });
    loadAll();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Food Safety, Cold Chain & Hygiene</h2>
          <p className="text-sm text-slate-500 mt-1">
            Cold chain temperature logs, excursion alerts, batch quarantine (blocks POS/FEFO issue), cleaning checklists, and CAPA incidents.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 p-1 rounded-lg text-xs font-semibold">
          {[
            ["cold_chain", "Cold Chain & Temps"],
            ["quarantine", `Quarantine (${quarantines.filter((q) => q.status === "quarantined").length})`],
            ["hygiene", "Hygiene & Training"],
            ["incidents", `Incidents (${incidents.filter((i) => i.status !== "resolved").length})`],
            ["policy", "Safety Policy"],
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
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      {tab === "cold_chain" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {equipment.map((eq) => (
              <div key={eq.id} className="bg-white border border-slate-200 rounded-xl p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                    <Thermometer className="w-4 h-4 text-[#0D9488]" />
                    {eq.equipment_name}
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">{eq.equipment_code}</span>
                </div>
                <p className="text-slate-500">
                  Safe Range: <strong className="tabular-nums">{eq.min_temp_c}°C to {eq.max_temp_c}°C</strong> · Sensor:{" "}
                  <span className="font-medium text-slate-700">
                    {eq.sensor_mode === "manual_only" ? "Manual Entry Only (IoT Not Configured)" : eq.sensor_status}
                  </span>
                </p>
                <p className="text-slate-700">
                  Latest Reading:{" "}
                  <strong className={eq.last_temp_status === "EXCURSION" ? "text-[#DC2626]" : "text-[#16A34A]"}>
                    {eq.last_temp_c ? `${eq.last_temp_c}°C (${eq.last_temp_status})` : "No logs yet"}
                  </strong>
                </p>
              </div>
            ))}
          </div>

          {canManage && equipment.length > 0 && (
            <form onSubmit={submitTemp} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <select value={selEqId} onChange={(e) => setSelEqId(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg">
                {equipment.map((eq) => (
                  <option key={eq.id} value={eq.id}>{eq.equipment_name}</option>
                ))}
              </select>
              <input
                type="number"
                step="0.1"
                required
                value={tempVal}
                onChange={(e) => setTempVal(e.target.value)}
                placeholder="Temperature (°C)"
                className="px-3 py-2 font-mono border border-slate-300 rounded-lg"
              />
              <input
                value={tempNote}
                onChange={(e) => setTempNote(e.target.value)}
                placeholder="Inspection note"
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#0F294A] rounded-lg">
                Log Temperature
              </button>
            </form>
          )}

          {excursions.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 font-semibold text-xs text-[#DC2626] flex items-center gap-2">
                <ShieldAlert className="w-4 h-4" />
                Temperature Excursions
              </div>
              <div className="divide-y divide-slate-100 text-xs">
                {excursions.map((x) => (
                  <div key={x.id} className="px-5 py-3 flex items-center justify-between gap-3">
                    <div>
                      <p className="font-semibold text-slate-900">
                        {x.excursion_number} · {x.equipment_name} · {x.recorded_temp_c}°C (Allowed: {x.allowed_range})
                      </p>
                      <p className="text-slate-500">{x.corrective_action || "Awaiting corrective action"}</p>
                    </div>
                    {x.status === "open" && canManage ? (
                      <button onClick={() => resolveExcursion(x.id)} className="px-3 py-1 bg-[#0D9488] text-white rounded font-semibold">
                        Resolve CAPA
                      </button>
                    ) : (
                      <span className="uppercase text-[10px] font-semibold text-[#16A34A]">{x.status}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-4 py-2.5 font-medium">Equipment</th>
                  <th className="text-right px-4 py-2.5 font-medium">Temp (°C)</th>
                  <th className="text-left px-4 py-2.5 font-medium">Status</th>
                  <th className="text-left px-4 py-2.5 font-medium">Recorded By</th>
                  <th className="text-left px-4 py-2.5 font-medium">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tempLogs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{l.equipment_name}</td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums">{l.recorded_temp_c}°C</td>
                    <td className={`px-4 py-2.5 font-semibold ${l.status === "EXCURSION" ? "text-[#DC2626]" : "text-[#16A34A]"}`}>{l.status}</td>
                    <td className="px-4 py-2.5 text-slate-600">{l.recorded_by_name || "—"}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-500">{formatDisplayDate(l.recorded_at, calendarMode, lang, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "quarantine" && (
        <div className="space-y-6">
          {canQuarantine && batches.length > 0 && (
            <form onSubmit={submitQuarantine} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <select value={selBatchId} onChange={(e) => setSelBatchId(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg md:col-span-2">
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.product_name} · Batch {b.batch_number} (Rem: {formatQty(b.quantity_remaining)}, {b.quarantine_status || "clear"})
                  </option>
                ))}
              </select>
              <input
                required
                placeholder="Quarantine reason *"
                value={qReason}
                onChange={(e) => setQReason(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#DC2626] rounded-lg">
                Quarantine Batch
              </button>
            </form>
          )}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-4 py-2.5 font-medium">Quarantine #</th>
                  <th className="text-left px-4 py-2.5 font-medium">Product / Batch</th>
                  <th className="text-left px-4 py-2.5 font-medium">Reason</th>
                  <th className="text-left px-4 py-2.5 font-medium">Status</th>
                  <th className="text-right px-4 py-2.5 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {quarantines.map((q) => (
                  <tr key={q.id}>
                    <td className="px-4 py-2.5 font-mono font-semibold text-[#0F294A]">{q.quarantine_number}</td>
                    <td className="px-4 py-2.5">{q.product_name} · <span className="font-mono">{q.batch_number}</span></td>
                    <td className="px-4 py-2.5 text-slate-600">{q.reason}</td>
                    <td className="px-4 py-2.5 uppercase font-semibold">{q.status}</td>
                    <td className="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
                      {q.status === "quarantined" && canQuarantine && (
                        <>
                          <button onClick={() => quarantineAction(q.id, "release")} className="text-[#16A34A] font-semibold hover:underline">Release</button>
                          <button onClick={() => quarantineAction(q.id, "dispose")} className="text-[#DC2626] font-semibold hover:underline">Dispose</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "hygiene" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          <div className="space-y-4">
            {canManage && (
              <form onSubmit={submitHygiene} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">Record Hygiene Inspection</h3>
                <div className="grid grid-cols-3 gap-2">
                  <input value={hygArea} onChange={(e) => setHygArea(e.target.value)} placeholder="Area" className="px-3 py-2 border border-slate-300 rounded-lg" />
                  <input type="number" min="0" max="100" value={hygScore} onChange={(e) => setHygScore(e.target.value)} placeholder="Score %" className="px-3 py-2 font-mono border border-slate-300 rounded-lg" />
                  <input value={hygFindings} onChange={(e) => setHygFindings(e.target.value)} placeholder="Findings" className="px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#0F294A] rounded-lg">Save Inspection</button>
              </form>
            )}
            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              <div className="px-4 py-3 font-semibold text-slate-900">Sanitation & Cleaning Schedules</div>
              {cleaning.map((c) => (
                <div key={c.id} className="px-4 py-3 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-medium text-slate-900">{c.task_name}</p>
                    <p className="text-slate-500">{c.area_name} · {c.frequency}</p>
                  </div>
                  {canManage && (
                    <button onClick={() => completeCleaning(c.id)} className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-50 text-[#16A34A] rounded font-semibold">
                      <ClipboardCheck className="w-3.5 h-3.5" />
                      Mark Done
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              <div className="px-4 py-3 font-semibold text-slate-900">Recent Hygiene Inspections ({hygiene.length})</div>
              {hygiene.slice(0, 6).map((h) => (
                <div key={h.id} className="px-4 py-2.5 flex justify-between">
                  <span>{h.inspection_number} · {h.area_name}</span>
                  <span className="font-mono font-semibold">{h.score_pct}% ({h.passed ? "PASS" : "FAIL"})</span>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-4">
            {canManage && employees.length > 0 && (
              <form onSubmit={submitTraining} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">Staff Food Handler Hygiene Certification</h3>
                <div className="grid grid-cols-2 gap-2">
                  <select value={trEmpId} onChange={(e) => setTrEmpId(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg">
                    {employees.map((e) => (
                      <option key={e.id} value={e.id}>{e.full_name}</option>
                    ))}
                  </select>
                  <input value={trCourse} onChange={(e) => setTrCourse(e.target.value)} placeholder="Course / Certificate" className="px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#0D9488] rounded-lg">Log Certificate</button>
              </form>
            )}
            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              <div className="px-4 py-3 font-semibold text-slate-900">Certified Staff ({training.length})</div>
              {training.map((tr) => (
                <div key={tr.id} className="px-4 py-2.5 flex justify-between">
                  <span>{tr.employee_name} · {tr.course_name}</span>
                  <span className="font-mono text-[#16A34A]">{tr.issued_date}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === "incidents" && (
        <div className="space-y-6 text-xs">
          {canIncident && (
            <form onSubmit={submitIncident} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3">
              <select value={incType} onChange={(e) => setIncType(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg">
                <option value="contamination_risk">Contamination Risk</option>
                <option value="spoilage">Spoilage / Cold Chain Loss</option>
                <option value="pest_control">Pest / Sanitation Issue</option>
                <option value="allergen_incident">Allergen Labeling Issue</option>
              </select>
              <input required placeholder="Incident Title *" value={incTitle} onChange={(e) => setIncTitle(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg" />
              <input required placeholder="Description *" value={incDesc} onChange={(e) => setIncDesc(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg" />
              <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#DC2626] rounded-lg">Report Incident</button>
            </form>
          )}
          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
            {incidents.map((inc) => (
              <div key={inc.id} className="p-4 flex items-start justify-between gap-4">
                <div>
                  <p className="font-semibold text-slate-900">{inc.incident_number} · {inc.title}</p>
                  <p className="text-slate-600 mt-0.5">{inc.description}</p>
                  {inc.capa_plan && <p className="text-[#16A34A] mt-1">CAPA: {inc.capa_plan}</p>}
                </div>
                {inc.status !== "resolved" && canIncident ? (
                  <button onClick={() => resolveIncident(inc.id)} className="px-3 py-1 bg-[#0D9488] text-white rounded font-semibold shrink-0">
                    Close CAPA
                  </button>
                ) : (
                  <span className="uppercase font-semibold text-[#16A34A] shrink-0">{inc.status}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "policy" && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
          {policies.map((p) => (
            <div key={p.id} className="border-b border-slate-100 pb-3 last:border-b-0">
              <p className="font-bold text-slate-900">{p.policy_code} · {p.title} (v{p.version})</p>
              <p className="text-slate-600 mt-1">
                Chilled Range: {p.chilled_min_c}°C – {p.chilled_max_c}°C · Frozen Max: {p.frozen_max_c}°C · Hot Holding Min: {p.hot_holding_min_c}°C · Near Expiry Alert: {p.near_expiry_days} days
              </p>
              {p.notes && <p className="text-slate-500 mt-1">{p.notes}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
