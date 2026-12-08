import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import express, { type Response } from "express";
import { recordAuditLog } from "../db.ts";
import {
  type AuthedRequest,
  type ModuleDeps,
  addisDateNow,
  createSecurityAlertAndNotify,
  fromCents,
  nextDocNumber,
  toCents,
  toCsvString,
  utcNowIso,
} from "./common.ts";

function resolveSelfEmployee(db: DatabaseSync, user: NonNullable<AuthedRequest["currentUser"]>): { id: string; employee_code: string; full_name: string; department_id: string | null } {
  const existing = db
    .prepare("SELECT id, employee_code, full_name, department_id FROM employees WHERE user_id = ?")
    .get(user.id) as { id: string; employee_code: string; full_name: string; department_id: string | null } | undefined;
  if (existing) return existing;

  const id = crypto.randomUUID();
  const code = nextDocNumber(db, "employees", "employee_code", "EMP-", 4);
  const now = utcNowIso();
  const dept = user.department_id
    ? user.department_id
    : (db.prepare("SELECT id FROM departments WHERE is_active = 1 ORDER BY created_at ASC LIMIT 1").get() as { id: string } | undefined)?.id ?? null;

  db.prepare(
    `INSERT INTO employees (
      id, employee_code, user_id, full_name, phone_number, email, department_id,
      job_position, employment_type, date_of_employment, employment_status, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'full_time', ?, 'Active', ?, ?, ?)`
  ).run(
    id,
    code,
    user.id,
    user.full_name,
    user.phone_number || "Not Provided",
    user.email || null,
    dept,
    user.position || user.role_name || "Staff",
    addisDateNow(),
    user.id,
    now,
    now
  );
  return { id, employee_code: code, full_name: user.full_name, department_id: dept };
}

function formatEmployeeProfile(db: DatabaseSync, row: Record<string, unknown>, includeHistory = false) {
  const base = {
    id: row.id,
    employee_code: row.employee_code,
    user_id: row.user_id || null,
    full_name: row.full_name,
    gender: row.gender || null,
    phone_number: row.phone_number,
    email: row.email || null,
    address: row.address || null,
    department_id: row.department_id || "",
    department_name: row.department_name || "Unassigned",
    job_position: row.job_position,
    employment_type: row.employment_type,
    date_of_employment: row.date_of_employment,
    employment_status: row.employment_status,
    emergency_contact_name: row.emergency_contact_name || null,
    emergency_contact_phone: row.emergency_contact_phone || null,
    profile_photo_url: row.profile_photo_url || null,
    notes: row.notes || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (!includeHistory) return base;
  const employment_history = db
    .prepare(
      `SELECT id, change_type, previous_department, new_department, previous_position, new_position,
              previous_status, new_status, effective_date, notes, created_at
       FROM employee_employment_history WHERE employee_id = ? ORDER BY created_at DESC`
    )
    .all(String(row.id));
  const documents = db
    .prepare(
      `SELECT id, document_type, title, reference_note, created_at
       FROM employee_documents WHERE employee_id = ? ORDER BY created_at DESC`
    )
    .all(String(row.id));
  return { ...base, employment_history, documents };
}

function hydrateAttendanceRecords(db: DatabaseSync, rows: Array<Record<string, unknown>>) {
  return rows.map((r) => {
    const breaks = db
      .prepare("SELECT id, break_start_at, break_end_at, duration_minutes, notes FROM attendance_breaks WHERE attendance_record_id = ? ORDER BY break_start_at ASC")
      .all(String(r.id));
    return {
      ...r,
      sync_conflict: Boolean(r.sync_conflict),
      is_finalized: Boolean(r.is_finalized),
      breaks,
    };
  });
}

function computeWorkedAndFlags(params: {
  clockInIso: string | null;
  clockOutIso: string | null;
  scheduledStartIso: string | null;
  scheduledEndIso: string | null;
  breakMinutes: number;
  graceMinutes: number;
  overtimeEnabled: boolean;
  overtimeMinMinutes: number;
}) {
  let late_minutes = 0;
  let early_departure_minutes = 0;
  let total_worked_minutes = 0;
  let overtime_minutes = 0;
  let status = "present";

  if (params.clockInIso && params.scheduledStartIso) {
    const inMs = Date.parse(params.clockInIso);
    const schedInMs = Date.parse(params.scheduledStartIso);
    if (Number.isFinite(inMs) && Number.isFinite(schedInMs)) {
      const diffMin = Math.floor((inMs - schedInMs) / 60000);
      if (diffMin > params.graceMinutes) {
        late_minutes = diffMin;
        status = "late";
      }
    }
  }

  if (params.clockInIso && params.clockOutIso) {
    const inMs = Date.parse(params.clockInIso);
    const outMs = Date.parse(params.clockOutIso);
    if (Number.isFinite(inMs) && Number.isFinite(outMs) && outMs > inMs) {
      total_worked_minutes = Math.max(0, Math.floor((outMs - inMs) / 60000) - params.breakMinutes);
    }
    if (params.scheduledEndIso) {
      const schedEndMs = Date.parse(params.scheduledEndIso);
      if (Number.isFinite(schedEndMs) && Number.isFinite(outMs)) {
        if (outMs < schedEndMs) {
          early_departure_minutes = Math.floor((schedEndMs - outMs) / 60000);
        } else if (params.overtimeEnabled) {
          const extra = Math.floor((outMs - schedEndMs) / 60000);
          if (extra >= params.overtimeMinMinutes) overtime_minutes = extra;
        }
      }
    }
  } else if (params.clockInIso && !params.clockOutIso) {
    status = late_minutes > 0 ? "late" : "present";
  }

  return { late_minutes, early_departure_minutes, total_worked_minutes, overtime_minutes, status };
}

function buildSimplePdfBuffer(lines: string[]): Buffer {
  const escPdf = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const contentOps: string[] = ["BT", "/F1 11 Tf", "50 760 Td", "15 TL"];
  lines.forEach((line, idx) => {
    const clean = escPdf(line.slice(0, 95));
    if (idx === 0) {
      contentOps.push(`(${clean}) Tj`);
    } else {
      contentOps.push(`T* (${clean}) Tj`);
    }
  });
  contentOps.push("ET");
  const streamStr = contentOps.join("\n");
  const objs: string[] = [];
  objs.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objs.push("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
  objs.push("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n");
  objs.push(`4 0 obj\n<< /Length ${Buffer.byteLength(streamStr, "utf8")} >>\nstream\n${streamStr}\nendstream\nendobj\n`);
  objs.push("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

function sendExportData(res: Response, filenameBase: string, format: string, rows: Array<Record<string, unknown>>) {
  if (format === "csv" || format === "xlsx") {
    const csv = "\uFEFF" + toCsvString(rows);
    res.setHeader("Content-Type", format === "xlsx" ? "application/vnd.ms-excel; charset=utf-8" : "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.${format === "xlsx" ? "csv" : "csv"}"`);
    res.send(csv);
    return;
  }
  res.json(rows);
}

export function mountWorkforceModule(router: express.Router, deps: ModuleDeps): void {
  const { getDatabase, requirePermissions, requireGeneralManager } = deps;

  // =========================================================================
  // 1. EMPLOYEES (OPERATIONAL PROFILE ONLY — ZERO SALARY LEAKAGE)
  // =========================================================================
  router.get("/employees/dashboard", requirePermissions("employees.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const employees = db.prepare("SELECT employment_status, department_id FROM employees").all() as Array<{
      employment_status: string;
      department_id: string | null;
    }>;
    const departments = db.prepare("SELECT * FROM departments ORDER BY department_name ASC").all() as Array<{
      id: string;
      department_code: string;
      department_name: string;
      is_active: number;
    }>;
    const statusBreakdown: Record<string, number> = {};
    for (const e of employees) {
      statusBreakdown[e.employment_status] = (statusBreakdown[e.employment_status] || 0) + 1;
    }
    res.json({
      total_employees: employees.length,
      active_employees: statusBreakdown["Active"] || 0,
      inactive_employees: statusBreakdown["Inactive"] || 0,
      on_leave_employees: statusBreakdown["On Leave"] || 0,
      suspended_employees: statusBreakdown["Suspended"] || 0,
      resigned_employees: statusBreakdown["Resigned"] || 0,
      terminated_employees: statusBreakdown["Terminated"] || 0,
      total_departments: departments.length,
      status_breakdown: statusBreakdown,
      department_breakdown: departments.map((d) => ({
        department_id: d.id,
        department_code: d.department_code,
        department_name: d.department_name,
        employee_count: employees.filter((e) => e.department_id === d.id).length,
        is_active: Boolean(d.is_active),
      })),
    });
  });

  router.get("/employees/export/report", requirePermissions("employees.export"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const format = String(req.query.format || "csv").toLowerCase();
    const rows = db
      .prepare(
        `SELECT e.employee_code, e.full_name, e.gender, e.phone_number, e.email,
                COALESCE(d.department_name, 'Unassigned') as department,
                e.job_position, e.employment_type, e.date_of_employment, e.employment_status
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         ORDER BY e.employee_code ASC`
      )
      .all() as Array<Record<string, unknown>>;
    sendExportData(res, `selam_employees_${addisDateNow()}`, format, rows);
  });

  router.get("/employees", requirePermissions("employees.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { search, department_id, status } = req.query as Record<string, string | undefined>;
    const limit = Math.min(300, Math.max(1, Number(req.query.limit || 100)));
    const offset = Math.max(0, Number(req.query.offset || 0));

    const conds: string[] = [];
    const args: Array<string | number> = [];
    if (department_id?.trim()) {
      conds.push("e.department_id = ?");
      args.push(department_id.trim());
    }
    if (status?.trim()) {
      conds.push("e.employment_status = ?");
      args.push(status.trim());
    }
    if (search?.trim()) {
      const p = `%${search.trim().toLowerCase()}%`;
      conds.push("(LOWER(e.full_name) LIKE ? OR LOWER(e.employee_code) LIKE ? OR LOWER(e.phone_number) LIKE ? OR LOWER(e.job_position) LIKE ?)");
      args.push(p, p, p, p);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const total = (db.prepare(`SELECT COUNT(*) as c FROM employees e ${where}`).get(...args) as { c: number }).c || 0;
    const rows = db
      .prepare(
        `SELECT e.*, COALESCE(d.department_name, 'Unassigned') as department_name
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         ${where}
         ORDER BY e.employee_code ASC
         LIMIT ? OFFSET ?`
      )
      .all(...args, limit, offset) as Array<Record<string, unknown>>;

    res.json({
      items: rows.map((r) => formatEmployeeProfile(db, r, false)),
      total,
    });
  });

  router.get("/employees/:id", requirePermissions("employees.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const row = db
      .prepare(
        `SELECT e.*, COALESCE(d.department_name, 'Unassigned') as department_name
         FROM employees e LEFT JOIN departments d ON d.id = e.department_id
         WHERE e.id = ?`
      )
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!row) {
      res.status(404).json({ detail: "Employee not found." });
      return;
    }
    res.json(formatEmployeeProfile(db, row, true));
  });

  router.post("/employees", requirePermissions("employees.create"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const fullName = String(b.full_name || "").trim();
    const phone = String(b.phone_number || "").trim();
    const jobPos = String(b.job_position || "").trim();
    if (!fullName || !phone || !jobPos) {
      res.status(400).json({ detail: "Full name, phone number, and job position are required." });
      return;
    }
    const id = crypto.randomUUID();
    const code = nextDocNumber(db, "employees", "employee_code", "EMP-", 4);
    const now = utcNowIso();
    const empStatus = String(b.employment_status || "Active").trim();
    const deptId = b.department_id ? String(b.department_id) : null;

    db.prepare(
      `INSERT INTO employees (
        id, employee_code, full_name, gender, phone_number, email, address, department_id,
        job_position, employment_type, date_of_employment, employment_status,
        emergency_contact_name, emergency_contact_phone, notes, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      code,
      fullName,
      b.gender ? String(b.gender) : null,
      phone,
      b.email ? String(b.email) : null,
      b.address ? String(b.address) : null,
      deptId,
      jobPos,
      String(b.employment_type || "full_time"),
      String(b.date_of_employment || addisDateNow()),
      empStatus,
      b.emergency_contact_name ? String(b.emergency_contact_name) : null,
      b.emergency_contact_phone ? String(b.emergency_contact_phone) : null,
      b.notes ? String(b.notes) : null,
      req.currentUser!.id,
      now,
      now
    );

    const deptRow = deptId ? (db.prepare("SELECT department_name FROM departments WHERE id = ?").get(deptId) as { department_name: string } | undefined) : undefined;
    db.prepare(
      `INSERT INTO employee_employment_history (
        id, employee_id, change_type, new_department, new_position, new_status, effective_date, notes, changed_by, created_at
      ) VALUES (?, ?, 'Hired', ?, ?, ?, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), id, deptRow?.department_name || null, jobPos, empStatus, String(b.date_of_employment || addisDateNow()), "Initial registration", req.currentUser!.id, now);

    recordAuditLog(db, {
      userId: req.currentUser!.id,
      action: "EMPLOYEE_CREATED",
      moduleName: "employees",
      recordType: "employee",
      recordId: id,
      description: `Registered employee ${code} (${fullName})`,
      severity: "info",
    });

    const created = db
      .prepare("SELECT e.*, COALESCE(d.department_name, 'Unassigned') as department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?")
      .get(id) as Record<string, unknown>;
    res.status(201).json(formatEmployeeProfile(db, created, true));
  });

  router.put("/employees/:id", requirePermissions("employees.update"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const existing = db.prepare("SELECT * FROM employees WHERE id = ?").get(req.params.id) as Record<string, any> | undefined;
    if (!existing) {
      res.status(404).json({ detail: "Employee not found." });
      return;
    }
    const b = (req.body || {}) as Record<string, unknown>;
    const now = utcNowIso();
    db.prepare(
      `UPDATE employees SET
        full_name = ?, gender = ?, phone_number = ?, email = ?, address = ?,
        department_id = ?, job_position = ?, employment_type = ?, date_of_employment = ?,
        emergency_contact_name = ?, emergency_contact_phone = ?, notes = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      String(b.full_name || existing.full_name).trim(),
      b.gender !== undefined ? (b.gender ? String(b.gender) : null) : existing.gender,
      String(b.phone_number || existing.phone_number).trim(),
      b.email !== undefined ? (b.email ? String(b.email) : null) : existing.email,
      b.address !== undefined ? (b.address ? String(b.address) : null) : existing.address,
      b.department_id !== undefined ? (b.department_id ? String(b.department_id) : null) : existing.department_id,
      String(b.job_position || existing.job_position).trim(),
      String(b.employment_type || existing.employment_type),
      String(b.date_of_employment || existing.date_of_employment),
      b.emergency_contact_name !== undefined ? (b.emergency_contact_name ? String(b.emergency_contact_name) : null) : existing.emergency_contact_name,
      b.emergency_contact_phone !== undefined ? (b.emergency_contact_phone ? String(b.emergency_contact_phone) : null) : existing.emergency_contact_phone,
      b.notes !== undefined ? (b.notes ? String(b.notes) : null) : existing.notes,
      now,
      req.params.id
    );
    const updated = db
      .prepare("SELECT e.*, COALESCE(d.department_name, 'Unassigned') as department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?")
      .get(req.params.id) as Record<string, unknown>;
    res.json(formatEmployeeProfile(db, updated, true));
  });

  router.patch("/employees/:id/status", requirePermissions("employees.status"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const existing = db.prepare("SELECT * FROM employees WHERE id = ?").get(req.params.id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ detail: "Employee not found." });
      return;
    }
    const b = (req.body || {}) as { employment_status?: string; notes?: string };
    const newStatus = String(b.employment_status || "").trim();
    if (!newStatus) {
      res.status(400).json({ detail: "employment_status is required." });
      return;
    }
    const now = utcNowIso();
    db.prepare("UPDATE employees SET employment_status = ?, updated_at = ? WHERE id = ?").run(newStatus, now, req.params.id);
    db.prepare(
      `INSERT INTO employee_employment_history (
        id, employee_id, change_type, previous_status, new_status, effective_date, notes, changed_by, created_at
      ) VALUES (?, ?, 'Status Change', ?, ?, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), req.params.id, String(existing.employment_status), newStatus, addisDateNow(), b.notes || null, req.currentUser!.id, now);

    const updated = db
      .prepare("SELECT e.*, COALESCE(d.department_name, 'Unassigned') as department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?")
      .get(req.params.id) as Record<string, unknown>;
    res.json(formatEmployeeProfile(db, updated, true));
  });

  router.post("/employees/:id/promotions", requirePermissions("employees.update"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const existing = db
      .prepare("SELECT e.*, d.department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?")
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ detail: "Employee not found." });
      return;
    }
    const b = (req.body || {}) as { department_id?: string | null; new_position?: string; effective_date?: string; notes?: string };
    const newPos = String(b.new_position || "").trim();
    if (!newPos) {
      res.status(400).json({ detail: "new_position is required." });
      return;
    }
    const newDeptId = b.department_id ? String(b.department_id) : (existing.department_id ? String(existing.department_id) : null);
    const newDeptName = newDeptId
      ? (db.prepare("SELECT department_name FROM departments WHERE id = ?").get(newDeptId) as { department_name: string } | undefined)?.department_name || null
      : null;
    const now = utcNowIso();

    db.prepare("UPDATE employees SET department_id = ?, job_position = ?, updated_at = ? WHERE id = ?").run(newDeptId, newPos, now, req.params.id);
    db.prepare(
      `INSERT INTO employee_employment_history (
        id, employee_id, change_type, previous_department, new_department, previous_position, new_position,
        effective_date, notes, changed_by, created_at
      ) VALUES (?, ?, 'Promotion / Transfer', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      req.params.id,
      existing.department_name ? String(existing.department_name) : null,
      newDeptName,
      String(existing.job_position),
      newPos,
      String(b.effective_date || addisDateNow()),
      b.notes || null,
      req.currentUser!.id,
      now
    );

    const updated = db
      .prepare("SELECT e.*, COALESCE(d.department_name, 'Unassigned') as department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?")
      .get(req.params.id) as Record<string, unknown>;
    res.json(formatEmployeeProfile(db, updated, true));
  });

  router.post("/employees/:id/documents", requirePermissions("employees.update"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const existing = db.prepare("SELECT id FROM employees WHERE id = ?").get(req.params.id);
    if (!existing) {
      res.status(404).json({ detail: "Employee not found." });
      return;
    }
    const b = (req.body || {}) as { document_type?: string; title?: string; reference_note?: string };
    if (!b.title?.trim()) {
      res.status(400).json({ detail: "Document title is required." });
      return;
    }
    db.prepare(
      `INSERT INTO employee_documents (id, employee_id, document_type, title, reference_note, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      req.params.id,
      String(b.document_type || "Reference").trim(),
      b.title.trim(),
      b.reference_note?.trim() || null,
      req.currentUser!.id,
      utcNowIso()
    );
    const updated = db
      .prepare("SELECT e.*, COALESCE(d.department_name, 'Unassigned') as department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?")
      .get(req.params.id) as Record<string, unknown>;
    res.status(201).json(formatEmployeeProfile(db, updated, true));
  });

  // =========================================================================
  // 2. ATTENDANCE MANAGEMENT
  // =========================================================================
  router.get("/attendance/rules", requirePermissions("attendance.self"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const r = db.prepare("SELECT * FROM attendance_rules LIMIT 1").get() as Record<string, unknown>;
    res.json({
      ...r,
      overtime_enabled: Boolean(r.overtime_enabled),
      allow_offline_sync: Boolean(r.allow_offline_sync),
      is_active: Boolean(r.is_active),
    });
  });

  router.put("/attendance/rules", requirePermissions("attendance.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const existing = db.prepare("SELECT id FROM attendance_rules LIMIT 1").get() as { id: string };
    const now = utcNowIso();
    db.prepare(
      `UPDATE attendance_rules SET
        grace_period_minutes = ?, standard_daily_hours = ?, default_shift_start_time = ?,
        default_shift_end_time = ?, overtime_enabled = ?, overtime_min_minutes = ?,
        allow_offline_sync = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      Number(b.grace_period_minutes ?? 15),
      String(b.standard_daily_hours || "8.00"),
      String(b.default_shift_start_time || "08:00:00"),
      String(b.default_shift_end_time || "16:00:00"),
      b.overtime_enabled ? 1 : 0,
      Number(b.overtime_min_minutes ?? 30),
      b.allow_offline_sync === false ? 0 : 1,
      now,
      existing.id
    );
    const updated = db.prepare("SELECT * FROM attendance_rules LIMIT 1").get() as Record<string, unknown>;
    res.json({
      ...updated,
      overtime_enabled: Boolean(updated.overtime_enabled),
      allow_offline_sync: Boolean(updated.allow_offline_sync),
      is_active: Boolean(updated.is_active),
    });
  });

  router.get("/attendance/my", requirePermissions("attendance.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const emp = resolveSelfEmployee(db, req.currentUser!);
    const rows = db
      .prepare(
        `SELECT ar.*, e.employee_code, e.full_name as employee_name, COALESCE(d.department_name, 'Unassigned') as department_name,
                st.shift_name
         FROM attendance_records ar
         JOIN employees e ON e.id = ar.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN shift_assignments sa ON sa.id = ar.shift_assignment_id
         LEFT JOIN shift_templates st ON st.id = sa.shift_template_id
         WHERE ar.employee_id = ?
         ORDER BY ar.attendance_date DESC LIMIT 60`
      )
      .all(emp.id) as Array<Record<string, unknown>>;
    res.json(hydrateAttendanceRecords(db, rows));
  });

  router.get("/attendance/dashboard", requirePermissions("attendance.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const today = addisDateNow();
    const activeEmployees = (db.prepare("SELECT COUNT(*) as c FROM employees WHERE employment_status = 'Active'").get() as { c: number }).c || 0;
    const todayRecs = db.prepare("SELECT status, clock_out_at FROM attendance_records WHERE attendance_date = ?").all(today) as Array<{
      status: string;
      clock_out_at: string | null;
    }>;
    const presentCount = todayRecs.filter((r) => r.status === "present" || r.status === "late").length;
    const lateCount = todayRecs.filter((r) => r.status === "late").length;
    const incompleteCount = todayRecs.filter((r) => !r.clock_out_at).length;
    const pendingCorr = (db.prepare("SELECT COUNT(*) as c FROM attendance_corrections WHERE status = 'pending'").get() as { c: number }).c || 0;
    res.json({
      date: today,
      total_active_employees: activeEmployees,
      present_count: presentCount,
      late_count: lateCount,
      absent_count: Math.max(0, activeEmployees - presentCount),
      incomplete_count: incompleteCount,
      pending_corrections_count: pendingCorr,
    });
  });

  router.get("/attendance/records", requirePermissions("attendance.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { start_date, end_date, status, employee_id } = req.query as Record<string, string | undefined>;
    const conds: string[] = [];
    const args: Array<string | number> = [];
    if (start_date) {
      conds.push("ar.attendance_date >= ?");
      args.push(start_date);
    }
    if (end_date) {
      conds.push("ar.attendance_date <= ?");
      args.push(end_date);
    }
    if (status) {
      conds.push("LOWER(ar.status) = LOWER(?)");
      args.push(status);
    }
    if (employee_id) {
      conds.push("ar.employee_id = ?");
      args.push(employee_id);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const rows = db
      .prepare(
        `SELECT ar.*, e.employee_code, e.full_name as employee_name, COALESCE(d.department_name, 'Unassigned') as department_name,
                st.shift_name
         FROM attendance_records ar
         JOIN employees e ON e.id = ar.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN shift_assignments sa ON sa.id = ar.shift_assignment_id
         LEFT JOIN shift_templates st ON st.id = sa.shift_template_id
         ${where}
         ORDER BY ar.attendance_date DESC, e.employee_code ASC LIMIT 250`
      )
      .all(...args) as Array<Record<string, unknown>>;
    res.json(hydrateAttendanceRecords(db, rows));
  });

  function executeAttendanceAction(
    db: DatabaseSync,
    empId: string,
    action: "clock_in" | "clock_out" | "break_start" | "break_end",
    recordedAtIso: string,
    source: string,
    notes?: string | null
  ) {
    const dateStr = addisDateNow(new Date(recordedAtIso));
    const rule = db.prepare("SELECT * FROM attendance_rules LIMIT 1").get() as Record<string, unknown>;
    const graceMinutes = Number(rule.grace_period_minutes ?? 15);
    const overtimeEnabled = Boolean(rule.overtime_enabled);
    const overtimeMin = Number(rule.overtime_min_minutes ?? 30);

    let rec = db
      .prepare("SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?")
      .get(empId, dateStr) as Record<string, unknown> | undefined;

    const shift = db
      .prepare(
        `SELECT sa.id, sa.scheduled_start_at, sa.scheduled_end_at
         FROM shift_assignments sa
         WHERE sa.employee_id = ? AND sa.assignment_date = ? AND sa.status = 'scheduled' LIMIT 1`
      )
      .get(empId, dateStr) as { id: string; scheduled_start_at: string; scheduled_end_at: string } | undefined;

    const schedStart = shift?.scheduled_start_at || `${dateStr}T${String(rule.default_shift_start_time || "08:00:00")}+03:00`;
    const schedEnd = shift?.scheduled_end_at || `${dateStr}T${String(rule.default_shift_end_time || "16:00:00")}+03:00`;

    if (action === "clock_in") {
      if (rec?.clock_in_at) {
        throw new Error("Already clocked in for today.");
      }
      const metrics = computeWorkedAndFlags({
        clockInIso: recordedAtIso,
        clockOutIso: null,
        scheduledStartIso: schedStart,
        scheduledEndIso: schedEnd,
        breakMinutes: 0,
        graceMinutes,
        overtimeEnabled,
        overtimeMinMinutes: overtimeMin,
      });
      if (!rec) {
        const id = crypto.randomUUID();
        db.prepare(
          `INSERT INTO attendance_records (
            id, employee_id, attendance_date, shift_assignment_id, clock_in_at, scheduled_start_at,
            scheduled_end_at, late_minutes, status, source, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, empId, dateStr, shift?.id || null, recordedAtIso, schedStart, schedEnd, metrics.late_minutes, metrics.status, source, notes || null, utcNowIso());
        rec = db.prepare("SELECT * FROM attendance_records WHERE id = ?").get(id) as Record<string, unknown>;
      } else {
        db.prepare("UPDATE attendance_records SET clock_in_at = ?, late_minutes = ?, status = ? WHERE id = ?").run(
          recordedAtIso,
          metrics.late_minutes,
          metrics.status,
          String(rec.id)
        );
      }
      return rec;
    }

    if (!rec || !rec.clock_in_at) {
      throw new Error("You must clock in first.");
    }

    if (action === "break_start") {
      const openBreak = db
        .prepare("SELECT id FROM attendance_breaks WHERE attendance_record_id = ? AND break_end_at IS NULL")
        .get(String(rec.id));
      if (openBreak) throw new Error("A break is already in progress.");
      db.prepare("INSERT INTO attendance_breaks (id, attendance_record_id, break_start_at, notes) VALUES (?, ?, ?, ?)").run(
        crypto.randomUUID(),
        String(rec.id),
        recordedAtIso,
        notes || null
      );
      return rec;
    }

    if (action === "break_end") {
      const openBreak = db
        .prepare("SELECT * FROM attendance_breaks WHERE attendance_record_id = ? AND break_end_at IS NULL ORDER BY break_start_at DESC LIMIT 1")
        .get(String(rec.id)) as { id: string; break_start_at: string } | undefined;
      if (!openBreak) throw new Error("No active break found.");
      const dur = Math.max(1, Math.round((Date.parse(recordedAtIso) - Date.parse(openBreak.break_start_at)) / 60000));
      db.prepare("UPDATE attendance_breaks SET break_end_at = ?, duration_minutes = ? WHERE id = ?").run(recordedAtIso, dur, openBreak.id);
      const sumRow = db
        .prepare("SELECT COALESCE(SUM(duration_minutes), 0) as total FROM attendance_breaks WHERE attendance_record_id = ?")
        .get(String(rec.id)) as { total: number };
      db.prepare("UPDATE attendance_records SET total_break_minutes = ? WHERE id = ?").run(sumRow.total, String(rec.id));
      return rec;
    }

    // clock_out
    if (rec.clock_out_at) throw new Error("Already clocked out for today.");
    const metrics = computeWorkedAndFlags({
      clockInIso: String(rec.clock_in_at),
      clockOutIso: recordedAtIso,
      scheduledStartIso: rec.scheduled_start_at ? String(rec.scheduled_start_at) : schedStart,
      scheduledEndIso: rec.scheduled_end_at ? String(rec.scheduled_end_at) : schedEnd,
      breakMinutes: Number(rec.total_break_minutes || 0),
      graceMinutes,
      overtimeEnabled,
      overtimeMinMinutes: overtimeMin,
    });
    db.prepare(
      `UPDATE attendance_records SET
        clock_out_at = ?, total_worked_minutes = ?, early_departure_minutes = ?,
        overtime_minutes = ?, status = ?
       WHERE id = ?`
    ).run(recordedAtIso, metrics.total_worked_minutes, metrics.early_departure_minutes, metrics.overtime_minutes, metrics.status, String(rec.id));

    return db.prepare("SELECT * FROM attendance_records WHERE id = ?").get(String(rec.id)) as Record<string, unknown>;
  }

  for (const [ep, act] of [
    ["/attendance/clock-in", "clock_in"],
    ["/attendance/clock-out", "clock_out"],
    ["/attendance/break-start", "break_start"],
    ["/attendance/break-end", "break_end"],
  ] as const) {
    router.post(ep, requirePermissions("attendance.self"), (req: AuthedRequest, res: Response) => {
      const db = getDatabase();
      const emp = resolveSelfEmployee(db, req.currentUser!);
      const b = (req.body || {}) as { recorded_at?: string; notes?: string };
      try {
        const rec = executeAttendanceAction(db, emp.id, act, b.recorded_at || utcNowIso(), "web_self_service", b.notes);
        res.json(rec);
      } catch (err) {
        res.status(400).json({ detail: err instanceof Error ? err.message : "Attendance action rejected." });
      }
    });
  }

  router.post("/attendance/sync", requirePermissions("attendance.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const emp = resolveSelfEmployee(db, req.currentUser!);
    const b = (req.body || {}) as { items?: Array<{ client_sync_id: string; action: "clock_in" | "clock_out" | "break_start" | "break_end"; occurred_at: string; notes?: string }> };
    const items = Array.isArray(b.items) ? b.items : [];
    let synced_count = 0;
    let duplicate_count = 0;
    let conflict_count = 0;
    const conflicts: Array<{ client_sync_id: string; reason: string }> = [];

    for (const item of items) {
      const alreadySynced = db
        .prepare("SELECT id FROM audit_logs WHERE action = 'ATTENDANCE_OFFLINE_SYNC' AND record_id = ? LIMIT 1")
        .get(item.client_sync_id);
      if (alreadySynced) {
        duplicate_count++;
        continue;
      }
      try {
        executeAttendanceAction(db, emp.id, item.action, item.occurred_at, "offline_sync", item.notes);
        recordAuditLog(db, {
          userId: req.currentUser!.id,
          action: "ATTENDANCE_OFFLINE_SYNC",
          moduleName: "attendance",
          recordType: "attendance_sync",
          recordId: item.client_sync_id,
          description: `Synced offline ${item.action} (${item.occurred_at})`,
          severity: "info",
        });
        synced_count++;
      } catch (err) {
        conflict_count++;
        conflicts.push({
          client_sync_id: item.client_sync_id,
          reason: err instanceof Error ? err.message : "Conflict",
        });
      }
    }
    res.json({ synced_count, duplicate_count, conflict_count, conflicts });
  });

  router.post("/attendance/manual", requirePermissions("attendance.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const empId = String(b.employee_id || "").trim();
    const dateStr = String(b.attendance_date || addisDateNow()).trim();
    if (!empId) {
      res.status(400).json({ detail: "employee_id is required." });
      return;
    }
    const clockIn = b.clock_in_at ? String(b.clock_in_at) : null;
    const clockOut = b.clock_out_at ? String(b.clock_out_at) : null;
    const breakMins = Number(b.total_break_minutes || 0);
    const rule = db.prepare("SELECT * FROM attendance_rules LIMIT 1").get() as Record<string, unknown>;
    const metrics = computeWorkedAndFlags({
      clockInIso: clockIn,
      clockOutIso: clockOut,
      scheduledStartIso: `${dateStr}T${String(rule.default_shift_start_time || "08:00:00")}+03:00`,
      scheduledEndIso: `${dateStr}T${String(rule.default_shift_end_time || "16:00:00")}+03:00`,
      breakMinutes: breakMins,
      graceMinutes: Number(rule.grace_period_minutes ?? 15),
      overtimeEnabled: Boolean(rule.overtime_enabled),
      overtimeMinMinutes: Number(rule.overtime_min_minutes ?? 30),
    });

    const finalStatus = String(b.status || metrics.status).toLowerCase();
    const existing = db.prepare("SELECT id FROM attendance_records WHERE employee_id = ? AND attendance_date = ?").get(empId, dateStr) as { id: string } | undefined;
    if (existing) {
      db.prepare(
        `UPDATE attendance_records SET
          clock_in_at = ?, clock_out_at = ?, total_break_minutes = ?, total_worked_minutes = ?,
          late_minutes = ?, overtime_minutes = ?, status = ?, source = 'manual_manager', notes = ?
         WHERE id = ?`
      ).run(clockIn, clockOut, breakMins, metrics.total_worked_minutes, metrics.late_minutes, metrics.overtime_minutes, finalStatus, b.notes ? String(b.notes) : null, existing.id);
    } else {
      db.prepare(
        `INSERT INTO attendance_records (
          id, employee_id, attendance_date, clock_in_at, clock_out_at, total_break_minutes,
          total_worked_minutes, late_minutes, overtime_minutes, status, source, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual_manager', ?, ?)`
      ).run(crypto.randomUUID(), empId, dateStr, clockIn, clockOut, breakMins, metrics.total_worked_minutes, metrics.late_minutes, metrics.overtime_minutes, finalStatus, b.notes ? String(b.notes) : null, utcNowIso());
    }
    res.status(201).json({ message: "Manual attendance saved." });
  });

  router.get("/attendance/corrections", requirePermissions("attendance.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const canViewAll = req.currentUser!.is_super_admin || req.currentPermissions?.has("attendance.view");
    const emp = canViewAll ? null : resolveSelfEmployee(db, req.currentUser!);
    const rows = db
      .prepare(
        `SELECT ac.*, e.employee_code, e.full_name as employee_name, ar.attendance_date
         FROM attendance_corrections ac
         JOIN employees e ON e.id = ac.employee_id
         JOIN attendance_records ar ON ar.id = ac.attendance_record_id
         ${emp ? "WHERE ac.employee_id = ?" : ""}
         ORDER BY ac.created_at DESC LIMIT 100`
      )
      .all(...(emp ? [emp.id] : []));
    res.json(rows);
  });

  router.post("/attendance/corrections", requirePermissions("attendance.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const recId = String(b.attendance_record_id || "").trim();
    const reason = String(b.reason || "").trim();
    if (!recId || !reason) {
      res.status(400).json({ detail: "Attendance record and reason are required." });
      return;
    }
    const rec = db.prepare("SELECT employee_id FROM attendance_records WHERE id = ?").get(recId) as { employee_id: string } | undefined;
    if (!rec) {
      res.status(404).json({ detail: "Attendance record not found." });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO attendance_corrections (
        id, attendance_record_id, employee_id, request_type, requested_clock_in_at,
        requested_clock_out_at, requested_break_minutes, reason, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).run(
      id,
      recId,
      rec.employee_id,
      String(b.request_type || "missing_clock_out"),
      b.requested_clock_in_at ? String(b.requested_clock_in_at) : null,
      b.requested_clock_out_at ? String(b.requested_clock_out_at) : null,
      b.requested_break_minutes !== undefined && b.requested_break_minutes !== null ? Number(b.requested_break_minutes) : null,
      reason,
      utcNowIso()
    );
    res.status(201).json({ id, status: "pending" });
  });

  router.post("/attendance/corrections/:id/review", requirePermissions("attendance.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const corr = db
      .prepare(
        `SELECT ac.*, e.user_id as emp_user_id
         FROM attendance_corrections ac JOIN employees e ON e.id = ac.employee_id
         WHERE ac.id = ?`
      )
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!corr) {
      res.status(404).json({ detail: "Correction request not found." });
      return;
    }
    if (corr.emp_user_id && String(corr.emp_user_id) === req.currentUser!.id) {
      res.status(403).json({ detail: "Segregation of duties: you cannot approve your own attendance correction." });
      return;
    }
    const b = (req.body || {}) as { decision?: string; review_notes?: string };
    const decision = b.decision === "approved" ? "approved" : "rejected";
    const now = utcNowIso();
    db.prepare("UPDATE attendance_corrections SET status = ?, review_notes = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?").run(
      decision,
      b.review_notes || null,
      req.currentUser!.id,
      now,
      req.params.id
    );
    if (decision === "approved") {
      const rec = db.prepare("SELECT * FROM attendance_records WHERE id = ?").get(String(corr.attendance_record_id)) as Record<string, unknown>;
      const newIn = corr.requested_clock_in_at ? String(corr.requested_clock_in_at) : (rec.clock_in_at ? String(rec.clock_in_at) : null);
      const newOut = corr.requested_clock_out_at ? String(corr.requested_clock_out_at) : (rec.clock_out_at ? String(rec.clock_out_at) : null);
      const newBrk = corr.requested_break_minutes !== null ? Number(corr.requested_break_minutes) : Number(rec.total_break_minutes || 0);
      const worked = newIn && newOut ? Math.max(0, Math.floor((Date.parse(newOut) - Date.parse(newIn)) / 60000) - newBrk) : Number(rec.total_worked_minutes || 0);
      db.prepare("UPDATE attendance_records SET clock_in_at = ?, clock_out_at = ?, total_break_minutes = ?, total_worked_minutes = ? WHERE id = ?").run(
        newIn,
        newOut,
        newBrk,
        worked,
        String(corr.attendance_record_id)
      );
    }
    res.json({ id: req.params.id, status: decision });
  });

  router.get("/attendance/reports", requirePermissions("attendance.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { start_date, end_date, format } = req.query as Record<string, string | undefined>;
    const rows = db
      .prepare(
        `SELECT ar.attendance_date, e.employee_code, e.full_name as employee_name,
                COALESCE(d.department_name, 'Unassigned') as department,
                ar.status, ar.clock_in_at, ar.clock_out_at, ar.total_break_minutes,
                ar.total_worked_minutes, ar.late_minutes, ar.overtime_minutes, ar.source
         FROM attendance_records ar
         JOIN employees e ON e.id = ar.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
         WHERE (? IS NULL OR ar.attendance_date >= ?) AND (? IS NULL OR ar.attendance_date <= ?)
         ORDER BY ar.attendance_date DESC, e.employee_code ASC`
      )
      .all(start_date || null, start_date || null, end_date || null, end_date || null) as Array<Record<string, unknown>>;
    sendExportData(res, `selam_attendance_${start_date || addisDateNow()}`, String(format || "json").toLowerCase(), rows);
  });

  // =========================================================================
  // 3. SHIFTS, HANDOVERS, LEAVE, OVERTIME, STAFF MEALS & WORKFORCE FRAUD
  // =========================================================================
  router.get("/shifts/templates", requirePermissions("shifts.self"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT st.*, d.department_name
         FROM shift_templates st LEFT JOIN departments d ON d.id = st.department_id
         ORDER BY st.start_time ASC`
      )
      .all() as Array<Record<string, unknown>>;
    res.json(rows.map((r) => ({ ...r, crosses_midnight: Boolean(r.crosses_midnight), is_active: Boolean(r.is_active) })));
  });

  router.post("/shifts/templates", requirePermissions("shifts.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const name = String(b.shift_name || "").trim();
    const startTime = String(b.start_time || "08:00:00").trim();
    const endTime = String(b.end_time || "16:00:00").trim();
    if (!name) {
      res.status(400).json({ detail: "shift_name is required." });
      return;
    }
    const id = crypto.randomUUID();
    const code = nextDocNumber(db, "shift_templates", "shift_code", "SHF-", 3);
    const crosses = endTime <= startTime ? 1 : 0;
    db.prepare(
      `INSERT INTO shift_templates (
        id, shift_code, shift_name, shift_type, start_time, end_time, crosses_midnight,
        break_duration_minutes, grace_period_minutes, max_staff_capacity, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      id,
      code,
      name,
      String(b.shift_type || "custom"),
      startTime,
      endTime,
      crosses,
      Number(b.break_duration_minutes ?? 30),
      Number(b.grace_period_minutes ?? 15),
      Number(b.max_staff_capacity ?? 10),
      utcNowIso()
    );
    res.status(201).json({ id, shift_code: code, shift_name: name, crosses_midnight: Boolean(crosses) });
  });

  router.get("/shifts/dashboard", requirePermissions("shifts.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const targetDate = String(req.query.target_date || addisDateNow());
    const scheduled = db
      .prepare(
        `SELECT sa.employee_id, st.shift_type
         FROM shift_assignments sa JOIN shift_templates st ON st.id = sa.shift_template_id
         WHERE sa.assignment_date = ? AND sa.status = 'scheduled'`
      )
      .all(targetDate) as Array<{ employee_id: string; shift_type: string }>;
    const activeEmployees = (db.prepare("SELECT COUNT(*) as c FROM employees WHERE employment_status = 'Active'").get() as { c: number }).c || 0;
    const assignedSet = new Set(scheduled.map((s) => s.employee_id));
    const pendingReq = (db.prepare("SELECT COUNT(*) as c FROM shift_change_requests WHERE status = 'pending'").get() as { c: number }).c || 0;
    res.json({
      date: targetDate,
      scheduled_today_count: scheduled.length,
      morning_shift_count: scheduled.filter((s) => s.shift_type === "morning").length,
      afternoon_shift_count: scheduled.filter((s) => s.shift_type === "afternoon").length,
      night_shift_count: scheduled.filter((s) => s.shift_type === "night").length,
      unassigned_employees_today: Math.max(0, activeEmployees - assignedSet.size),
      pending_shift_requests: pendingReq,
    });
  });

  router.get("/shifts/coverage", requirePermissions("shifts.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const targetDate = String(req.query.target_date || addisDateNow());
    const tmpls = db.prepare("SELECT id, shift_name, max_staff_capacity FROM shift_templates WHERE is_active = 1").all() as Array<{
      id: string;
      shift_name: string;
      max_staff_capacity: number;
    }>;
    const by_shift = tmpls.map((t) => {
      const cnt = (db.prepare("SELECT COUNT(*) as c FROM shift_assignments WHERE assignment_date = ? AND shift_template_id = ? AND status = 'scheduled'").get(targetDate, t.id) as { c: number }).c || 0;
      const cap = Math.max(1, Number(t.max_staff_capacity || 1));
      return {
        shift_template_id: t.id,
        shift_name: t.shift_name,
        assigned_count: cnt,
        max_staff_capacity: cap,
        coverage_pct: Math.round((cnt / cap) * 100),
        understaffed: cnt < Math.ceil(cap * 0.5),
      };
    });
    const depts = db.prepare("SELECT id, department_name FROM departments WHERE is_active = 1").all() as Array<{ id: string; department_name: string }>;
    const by_department = depts.map((d) => {
      const cnt = (db.prepare("SELECT COUNT(*) as c FROM shift_assignments WHERE assignment_date = ? AND department_id = ? AND status = 'scheduled'").get(targetDate, d.id) as { c: number }).c || 0;
      return {
        department_id: d.id,
        department_name: d.department_name,
        assigned_count: cnt,
        understaffed: cnt === 0,
      };
    });
    res.json({ date: targetDate, by_shift, by_department });
  });

  router.get("/shifts/assignments", requirePermissions("shifts.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { start_date, end_date } = req.query as Record<string, string | undefined>;
    const canViewAll = req.currentUser!.is_super_admin || req.currentPermissions?.has("shifts.view");
    const selfEmp = canViewAll ? null : resolveSelfEmployee(db, req.currentUser!);
    const conds: string[] = ["sa.status != 'cancelled'"];
    const args: Array<string> = [];
    if (start_date) {
      conds.push("sa.assignment_date >= ?");
      args.push(start_date);
    }
    if (end_date) {
      conds.push("sa.assignment_date <= ?");
      args.push(end_date);
    }
    if (selfEmp) {
      conds.push("sa.employee_id = ?");
      args.push(selfEmp.id);
    }
    const rows = db
      .prepare(
        `SELECT sa.*, e.employee_code, e.full_name as employee_name,
                COALESCE(d.department_name, 'Unassigned') as department_name,
                st.shift_name, st.shift_type
         FROM shift_assignments sa
         JOIN employees e ON e.id = sa.employee_id
         LEFT JOIN departments d ON d.id = COALESCE(sa.department_id, e.department_id)
         JOIN shift_templates st ON st.id = sa.shift_template_id
         WHERE ${conds.join(" AND ")}
         ORDER BY sa.assignment_date ASC, sa.scheduled_start_at ASC`
      )
      .all(...args) as Array<Record<string, unknown>>;
    res.json(rows.map((r) => ({ ...r, crosses_midnight: Boolean(r.crosses_midnight) })));
  });

  function assignShiftForDate(
    db: DatabaseSync,
    empId: string,
    tmpl: { id: string; start_time: string; end_time: string; crosses_midnight: number; max_staff_capacity: number },
    dateStr: string,
    overrideCapacity: boolean,
    actorId: string
  ): boolean {
    const dup = db
      .prepare("SELECT id FROM shift_assignments WHERE employee_id = ? AND assignment_date = ? AND status = 'scheduled'")
      .get(empId, dateStr);
    if (dup) return false;
    const currentCount = (db.prepare("SELECT COUNT(*) as c FROM shift_assignments WHERE assignment_date = ? AND shift_template_id = ? AND status = 'scheduled'").get(dateStr, tmpl.id) as { c: number }).c || 0;
    if (!overrideCapacity && currentCount >= tmpl.max_staff_capacity) {
      throw new Error(`Shift capacity (${tmpl.max_staff_capacity}) reached for ${dateStr}. Enable override to exceed.`);
    }
    const emp = db.prepare("SELECT department_id FROM employees WHERE id = ?").get(empId) as { department_id: string | null } | undefined;
    let endDateStr = dateStr;
    if (tmpl.crosses_midnight) {
      const d = new Date(`${dateStr}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      endDateStr = d.toISOString().slice(0, 10);
    }
    db.prepare(
      `INSERT INTO shift_assignments (
        id, employee_id, department_id, shift_template_id, assignment_date,
        scheduled_start_at, scheduled_end_at, crosses_midnight, status, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`
    ).run(
      crypto.randomUUID(),
      empId,
      emp?.department_id || null,
      tmpl.id,
      dateStr,
      `${dateStr}T${tmpl.start_time}+03:00`,
      `${endDateStr}T${tmpl.end_time}+03:00`,
      tmpl.crosses_midnight ? 1 : 0,
      actorId,
      utcNowIso()
    );
    return true;
  }

  router.post("/shifts/assignments", requirePermissions("shifts.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { employee_ids?: string[]; shift_template_id?: string; assignment_date?: string; override_capacity?: boolean };
    const tmpl = db.prepare("SELECT * FROM shift_templates WHERE id = ?").get(String(b.shift_template_id || "")) as any;
    if (!tmpl) {
      res.status(404).json({ detail: "Shift template not found." });
      return;
    }
    const dateStr = String(b.assignment_date || addisDateNow());
    let created = 0;
    try {
      for (const empId of b.employee_ids || []) {
        if (assignShiftForDate(db, empId, tmpl, dateStr, Boolean(b.override_capacity), req.currentUser!.id)) {
          created++;
        }
      }
      res.status(201).json({ created_count: created });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Assignment failed." });
    }
  });

  router.post("/shifts/assignments/recurring", requirePermissions("shifts.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as {
      employee_ids?: string[];
      shift_template_id?: string;
      weekdays?: number[];
      start_date?: string;
      end_date?: string;
      override_capacity?: boolean;
    };
    const tmpl = db.prepare("SELECT * FROM shift_templates WHERE id = ?").get(String(b.shift_template_id || "")) as any;
    if (!tmpl) {
      res.status(404).json({ detail: "Shift template not found." });
      return;
    }
    const start = new Date(`${String(b.start_date || addisDateNow())}T00:00:00Z`);
    const end = new Date(`${String(b.end_date || addisDateNow())}T00:00:00Z`);
    const daysSet = new Set(Array.isArray(b.weekdays) ? b.weekdays : [0, 1, 2, 3, 4]);
    let created_count = 0;
    let skipped_count = 0;

    try {
      for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
        const jsDay = (d.getUTCDay() + 6) % 7; // Mon=0..Sun=6 matching frontend WEEKDAYS
        if (!daysSet.has(jsDay)) continue;
        const dateStr = d.toISOString().slice(0, 10);
        for (const empId of b.employee_ids || []) {
          if (assignShiftForDate(db, empId, tmpl, dateStr, Boolean(b.override_capacity), req.currentUser!.id)) {
            created_count++;
          } else {
            skipped_count++;
          }
        }
      }
      res.status(201).json({ created_count, skipped_count });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Recurring assignment failed." });
    }
  });

  router.post("/shifts/assignments/:id/cancel", requirePermissions("shifts.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { cancellation_reason?: string };
    db.prepare("UPDATE shift_assignments SET status = 'cancelled', cancellation_reason = ? WHERE id = ?").run(
      b.cancellation_reason || "Cancelled by manager",
      req.params.id
    );
    res.json({ id: req.params.id, status: "cancelled" });
  });

  router.get("/shifts/change-requests", requirePermissions("shifts.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const canViewAll = req.currentUser!.is_super_admin || req.currentPermissions?.has("shifts.view");
    const selfEmp = canViewAll ? null : resolveSelfEmployee(db, req.currentUser!);
    const rows = db
      .prepare(
        `SELECT scr.*, e.employee_code, e.full_name as employee_name,
                sa.assignment_date as current_assignment_date, st.shift_name as current_shift_name
         FROM shift_change_requests scr
         JOIN employees e ON e.id = scr.employee_id
         JOIN shift_assignments sa ON sa.id = scr.shift_assignment_id
         JOIN shift_templates st ON st.id = sa.shift_template_id
         ${selfEmp ? "WHERE scr.employee_id = ?" : ""}
         ORDER BY scr.created_at DESC LIMIT 100`
      )
      .all(...(selfEmp ? [selfEmp.id] : []));
    res.json(rows);
  });

  router.post("/shifts/change-requests", requirePermissions("shifts.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const saId = String(b.shift_assignment_id || "").trim();
    const reason = String(b.reason || "").trim();
    if (!saId || !reason) {
      res.status(400).json({ detail: "Shift assignment and reason are required." });
      return;
    }
    const sa = db.prepare("SELECT employee_id FROM shift_assignments WHERE id = ?").get(saId) as { employee_id: string } | undefined;
    if (!sa) {
      res.status(404).json({ detail: "Shift assignment not found." });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO shift_change_requests (
        id, shift_assignment_id, employee_id, request_type, target_date,
        target_shift_template_id, reason, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).run(id, saId, sa.employee_id, String(b.request_type || "change_date"), b.target_date ? String(b.target_date) : null, b.target_shift_template_id ? String(b.target_shift_template_id) : null, reason, utcNowIso());
    res.status(201).json({ id, status: "pending" });
  });

  router.post("/shifts/change-requests/:id/review", requirePermissions("shifts.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const scr = db
      .prepare("SELECT scr.*, e.user_id as emp_user_id FROM shift_change_requests scr JOIN employees e ON e.id = scr.employee_id WHERE scr.id = ?")
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!scr) {
      res.status(404).json({ detail: "Shift change request not found." });
      return;
    }
    if (scr.emp_user_id && String(scr.emp_user_id) === req.currentUser!.id) {
      res.status(403).json({ detail: "Segregation of duties: you cannot approve your own shift change request." });
      return;
    }
    const b = (req.body || {}) as { decision?: string; review_notes?: string };
    const decision = b.decision === "approved" ? "approved" : "rejected";
    db.prepare("UPDATE shift_change_requests SET status = ?, review_notes = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?").run(
      decision,
      b.review_notes || null,
      req.currentUser!.id,
      utcNowIso(),
      req.params.id
    );
    if (decision === "approved" && (scr.target_date || scr.target_shift_template_id)) {
      const sa = db.prepare("SELECT * FROM shift_assignments WHERE id = ?").get(String(scr.shift_assignment_id)) as any;
      const newDate = scr.target_date ? String(scr.target_date) : sa.assignment_date;
      const newTmplId = scr.target_shift_template_id ? String(scr.target_shift_template_id) : sa.shift_template_id;
      const tmpl = db.prepare("SELECT * FROM shift_templates WHERE id = ?").get(newTmplId) as any;
      if (tmpl) {
        db.prepare(
          "UPDATE shift_assignments SET assignment_date = ?, shift_template_id = ?, scheduled_start_at = ?, scheduled_end_at = ? WHERE id = ?"
        ).run(newDate, newTmplId, `${newDate}T${tmpl.start_time}+03:00`, `${newDate}T${tmpl.end_time}+03:00`, sa.id);
      }
    }
    res.json({ id: req.params.id, status: decision });
  });

  router.get("/shifts/reports", requirePermissions("shifts.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const { start_date, end_date, format } = req.query as Record<string, string | undefined>;
    const rows = db
      .prepare(
        `SELECT sa.assignment_date, e.employee_code, e.full_name as employee_name,
                COALESCE(d.department_name, 'Unassigned') as department,
                st.shift_name, st.shift_type, sa.scheduled_start_at, sa.scheduled_end_at, sa.status
         FROM shift_assignments sa
         JOIN employees e ON e.id = sa.employee_id
         LEFT JOIN departments d ON d.id = COALESCE(sa.department_id, e.department_id)
         JOIN shift_templates st ON st.id = sa.shift_template_id
         WHERE (? IS NULL OR sa.assignment_date >= ?) AND (? IS NULL OR sa.assignment_date <= ?)
         ORDER BY sa.assignment_date ASC`
      )
      .all(start_date || null, start_date || null, end_date || null, end_date || null) as Array<Record<string, unknown>>;
    sendExportData(res, `selam_shifts_${start_date || addisDateNow()}`, String(format || "json").toLowerCase(), rows);
  });

  // Shift Handovers
  router.get("/workforce/handovers", requirePermissions("shifts.self"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT sh.*, eo.full_name as outgoing_name, ei.full_name as incoming_name
           FROM shift_handovers sh
           LEFT JOIN employees eo ON eo.id = sh.outgoing_employee_id
           LEFT JOIN employees ei ON ei.id = sh.incoming_employee_id
           ORDER BY sh.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/workforce/handovers", requirePermissions("shifts.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "shift_handovers", "handover_number", "HND-");
    const selfEmp = resolveSelfEmployee(db, req.currentUser!);
    db.prepare(
      `INSERT INTO shift_handovers (
        id, handover_number, outgoing_employee_id, incoming_employee_id, station_name,
        handover_date, cash_drawer_note, stock_note, equipment_note, status, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?)`
    ).run(
      id,
      num,
      b.outgoing_employee_id ? String(b.outgoing_employee_id) : selfEmp.id,
      b.incoming_employee_id ? String(b.incoming_employee_id) : null,
      String(b.station_name || "Main Counter"),
      String(b.handover_date || addisDateNow()),
      b.cash_drawer_note ? String(b.cash_drawer_note) : null,
      b.stock_note ? String(b.stock_note) : null,
      b.equipment_note ? String(b.equipment_note) : null,
      req.currentUser!.id,
      utcNowIso()
    );
    res.status(201).json({ id, handover_number: num });
  });

  // Leave & Overtime Requests
  router.get("/workforce/leave-requests", requirePermissions("attendance.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const canManage = req.currentUser!.is_super_admin || req.currentPermissions?.has("attendance.manage");
    const selfEmp = canManage ? null : resolveSelfEmployee(db, req.currentUser!);
    res.json(
      db
        .prepare(
          `SELECT lr.*, e.employee_code, e.full_name as employee_name
           FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id
           ${selfEmp ? "WHERE lr.employee_id = ?" : ""}
           ORDER BY lr.created_at DESC LIMIT 100`
        )
        .all(...(selfEmp ? [selfEmp.id] : []))
    );
  });

  router.post("/workforce/leave-requests", requirePermissions("attendance.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const selfEmp = resolveSelfEmployee(db, req.currentUser!);
    const empId = b.employee_id ? String(b.employee_id) : selfEmp.id;
    const startDate = String(b.start_date || addisDateNow());
    const endDate = String(b.end_date || startDate);
    const daysCount = Math.max(1, Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86400000) + 1);
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "leave_requests", "request_number", "LVE-");
    db.prepare(
      `INSERT INTO leave_requests (id, request_number, employee_id, leave_type, start_date, end_date, days_count, reason, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).run(id, num, empId, String(b.leave_type || "annual"), startDate, endDate, daysCount, String(b.reason || "Leave request"), utcNowIso());
    res.status(201).json({ id, request_number: num, status: "pending" });
  });

  router.post("/workforce/leave-requests/:id/review", requirePermissions("attendance.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const lr = db.prepare("SELECT lr.*, e.user_id as emp_user_id FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE lr.id = ?").get(req.params.id) as any;
    if (!lr) {
      res.status(404).json({ detail: "Leave request not found." });
      return;
    }
    if (lr.emp_user_id && lr.emp_user_id === req.currentUser!.id) {
      res.status(403).json({ detail: "Segregation of duties: you cannot approve your own leave request." });
      return;
    }
    const b = (req.body || {}) as { decision?: string; review_notes?: string };
    const decision = b.decision === "approved" ? "approved" : "rejected";
    db.prepare("UPDATE leave_requests SET status = ?, reviewed_by = ?, review_notes = ?, reviewed_at = ? WHERE id = ?").run(
      decision,
      req.currentUser!.id,
      b.review_notes || null,
      utcNowIso(),
      req.params.id
    );
    res.json({ id: req.params.id, status: decision });
  });

  router.get("/workforce/overtime-requests", requirePermissions("attendance.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const canManage = req.currentUser!.is_super_admin || req.currentPermissions?.has("attendance.manage");
    const selfEmp = canManage ? null : resolveSelfEmployee(db, req.currentUser!);
    res.json(
      db
        .prepare(
          `SELECT ot.*, e.employee_code, e.full_name as employee_name
           FROM overtime_requests ot JOIN employees e ON e.id = ot.employee_id
           ${selfEmp ? "WHERE ot.employee_id = ?" : ""}
           ORDER BY ot.created_at DESC LIMIT 100`
        )
        .all(...(selfEmp ? [selfEmp.id] : []))
    );
  });

  router.post("/workforce/overtime-requests", requirePermissions("attendance.self"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const selfEmp = resolveSelfEmployee(db, req.currentUser!);
    const empId = b.employee_id ? String(b.employee_id) : selfEmp.id;
    const mins = Math.max(15, Number(b.requested_minutes || 60));
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "overtime_requests", "request_number", "OTR-");
    db.prepare(
      `INSERT INTO overtime_requests (id, request_number, employee_id, work_date, requested_minutes, reason, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).run(id, num, empId, String(b.work_date || addisDateNow()), mins, String(b.reason || "Operational overtime"), utcNowIso());
    res.status(201).json({ id, request_number: num, status: "pending" });
  });

  router.post("/workforce/overtime-requests/:id/review", requirePermissions("attendance.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const ot = db.prepare("SELECT ot.*, e.user_id as emp_user_id FROM overtime_requests ot JOIN employees e ON e.id = ot.employee_id WHERE ot.id = ?").get(req.params.id) as any;
    if (!ot) {
      res.status(404).json({ detail: "Overtime request not found." });
      return;
    }
    if (ot.emp_user_id && ot.emp_user_id === req.currentUser!.id) {
      res.status(403).json({ detail: "Segregation of duties: you cannot approve your own overtime request." });
      return;
    }
    const b = (req.body || {}) as { decision?: string; review_notes?: string };
    const decision = b.decision === "approved" ? "approved" : "rejected";
    db.prepare("UPDATE overtime_requests SET status = ?, reviewed_by = ?, review_notes = ?, reviewed_at = ? WHERE id = ?").run(
      decision,
      req.currentUser!.id,
      b.review_notes || null,
      utcNowIso(),
      req.params.id
    );
    res.json({ id: req.params.id, status: decision });
  });

  // Staff Meals & Workforce Fraud Alerts
  router.get("/workforce/staff-meals", requirePermissions("employees.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT sm.*, e.employee_code, COALESCE(e.full_name, u.full_name) as staff_name
           FROM staff_meals sm
           LEFT JOIN employees e ON e.id = sm.employee_id
           LEFT JOIN users u ON u.id = sm.staff_user_id
           ORDER BY sm.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/workforce/staff-meals", deps.requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const granted = req.currentPermissions || new Set<string>();
    if (!req.currentUser!.is_super_admin && !granted.has("pos.sell") && !granted.has("employees.view")) {
      res.status(403).json({ detail: "Insufficient permissions to log staff meals." });
      return;
    }
    const b = (req.body || {}) as Record<string, unknown>;
    const empId = b.employee_id ? String(b.employee_id) : null;
    const valCents = toCents(b.meal_value_etb || "0");
    if (valCents <= 0) {
      res.status(400).json({ detail: "Valid meal_value_etb is required." });
      return;
    }
    const mealDate = String(b.meal_date || addisDateNow());
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "staff_meals", "meal_number", "SML-");
    db.prepare(
      `INSERT INTO staff_meals (id, meal_number, employee_id, staff_user_id, meal_date, meal_value_etb, items_summary, recorded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, num, empId, req.currentUser!.id, mealDate, fromCents(valCents), String(b.items_summary || "Staff Meal"), req.currentUser!.id, utcNowIso());

    if (empId) {
      const todayCount = (db.prepare("SELECT COUNT(*) as c FROM staff_meals WHERE employee_id = ? AND meal_date = ?").get(empId, mealDate) as { c: number }).c || 0;
      if (todayCount >= 3) {
        const alertNum = nextDocNumber(db, "workforce_fraud_alerts", "alert_number", "WFA-");
        db.prepare(
          `INSERT INTO workforce_fraud_alerts (id, alert_number, rule_code, severity, employee_id, title, explanation, status, created_at)
           VALUES (?, ?, 'EXCESSIVE_STAFF_MEALS', 'medium', ?, 'Excessive Daily Staff Meal Benefit', ?, 'open', ?)`
        ).run(crypto.randomUUID(), alertNum, empId, `Employee logged ${todayCount} staff meals on ${mealDate}.`, utcNowIso());
        createSecurityAlertAndNotify(db, {
          category: "workforce_staff_meal",
          severity: "medium",
          title: "Excessive Daily Staff Meal Benefit",
          description: `Employee ${empId} logged ${todayCount} staff meals on ${mealDate}.`,
          amountEtb: fromCents(valCents),
          moduleName: "workforce",
          actorId: req.currentUser!.id,
        });
      }
    }
    res.status(201).json({ id, meal_number: num });
  });

  router.get("/workforce/labor-analytics", requirePermissions("employees.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const today = addisDateNow();
    const monthStart = `${today.slice(0, 7)}-01`;
    const worked = db
      .prepare(
        `SELECT COUNT(*) as shift_count, COALESCE(SUM(total_worked_minutes), 0) as worked_mins,
                COALESCE(SUM(late_minutes), 0) as late_mins, COALESCE(SUM(overtime_minutes), 0) as ot_mins
         FROM attendance_records WHERE attendance_date >= ?`
      )
      .get(monthStart) as { shift_count: number; worked_mins: number; late_mins: number; ot_mins: number };
    const staffMeals = db
      .prepare("SELECT COUNT(*) as cnt, COALESCE(SUM(CAST(meal_value_etb AS REAL)), 0) as total_etb FROM staff_meals WHERE meal_date >= ?")
      .get(monthStart) as { cnt: number; total_etb: number };
    const sales = db
      .prepare("SELECT COALESCE(SUM(CAST(net_amount AS REAL)), 0) as total_sales FROM pos_sales WHERE business_date >= ? AND status = 'completed'")
      .get(monthStart) as { total_sales: number };

    // Only General Manager sees total payroll figure; others only see operational hours & staff meal cost
    let payrollCostEtb: string | null = null;
    if (req.currentUser!.role_name === "General Manager") {
      const pr = db
        .prepare("SELECT COALESCE(SUM(CAST(total_employer_cost AS REAL)), 0) as cost FROM payroll_periods WHERE start_date >= ?")
        .get(monthStart) as { cost: number };
      payrollCostEtb = pr.cost.toFixed(2);
    }

    res.json({
      period_start: monthStart,
      worked_hours: Number((worked.worked_mins / 60).toFixed(2)),
      overtime_hours: Number((worked.ot_mins / 60).toFixed(2)),
      late_minutes_total: worked.late_mins,
      attendance_records_count: worked.shift_count,
      staff_meals_count: staffMeals.cnt,
      staff_meals_cost_etb: staffMeals.total_etb.toFixed(2),
      monthly_net_sales_etb: sales.total_sales.toFixed(2),
      payroll_cost_etb: payrollCostEtb,
    });
  });

  router.get("/workforce/fraud-alerts", requirePermissions("security.alerts.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT wfa.*, e.employee_code, e.full_name as employee_name
           FROM workforce_fraud_alerts wfa LEFT JOIN employees e ON e.id = wfa.employee_id
           ORDER BY wfa.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/workforce/fraud-alerts/:id/investigate", requirePermissions("security.alerts.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { status?: string; resolution_notes?: string };
    const st = String(b.status || "resolved");
    db.prepare(
      "UPDATE workforce_fraud_alerts SET status = ?, resolution_notes = ?, reviewed_by = ?, resolved_at = ? WHERE id = ?"
    ).run(st, b.resolution_notes || null, req.currentUser!.id, st === "resolved" || st === "dismissed" ? utcNowIso() : null, req.params.id);
    res.json({ id: req.params.id, status: st });
  });

  // =========================================================================
  // 4. STRICT GENERAL MANAGER-ONLY PAYROLL (NO SUPER ADMIN BYPASS)
  // =========================================================================
  router.get("/payroll/dashboard", requireGeneralManager, (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const periods = db.prepare("SELECT * FROM payroll_periods ORDER BY start_date DESC").all() as Array<Record<string, unknown>>;
    const configuredSalaries = (db.prepare("SELECT COUNT(*) as c FROM employee_salaries WHERE status = 'active'").get() as { c: number }).c || 0;
    const paidSum = db
      .prepare("SELECT COALESCE(SUM(CAST(amount_paid AS REAL)), 0) as s FROM payroll_payments WHERE payment_status = 'paid'")
      .get() as { s: number };
    const activeEmp = (db.prepare("SELECT COUNT(*) as c FROM employees WHERE employment_status = 'Active'").get() as { c: number }).c || 0;
    res.json({
      total_periods: periods.length,
      total_employees: activeEmp,
      configured_salaries_count: configuredSalaries,
      total_paid_to_date: paidSum.s.toFixed(2),
      current_period: periods[0] || null,
    });
  });

  router.get("/payroll/rules", requireGeneralManager, (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db.prepare("SELECT * FROM payroll_rules ORDER BY created_at DESC").all() as Array<Record<string, unknown>>;
    res.json(
      rows.map((r) => ({
        ...r,
        absence_deduction_enabled: Boolean(r.absence_deduction_enabled),
        late_deduction_enabled: Boolean(r.late_deduction_enabled),
        is_active: Boolean(r.is_active),
      }))
    );
  });

  router.post("/payroll/rules", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const id = crypto.randomUUID();
    const code = nextDocNumber(db, "payroll_rules", "rule_code", "PRL-", 3);
    db.prepare(
      `INSERT INTO payroll_rules (
        id, rule_name, rule_code, effective_from, tax_rate_pct, pension_employee_pct,
        pension_employer_pct, overtime_multiplier, absence_deduction_enabled,
        standard_working_days_per_month, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      id,
      String(b.rule_name || "Cafeteria Payroll Policy"),
      code,
      String(b.effective_from || addisDateNow()),
      String(b.tax_rate_pct || "0.0000"),
      String(b.pension_employee_pct || "0.0000"),
      String(b.pension_employer_pct || "0.0000"),
      String(b.overtime_multiplier || "1.50"),
      b.absence_deduction_enabled ? 1 : 0,
      Number(b.standard_working_days_per_month || 26),
      utcNowIso()
    );
    res.status(201).json({ id, rule_code: code });
  });

  router.get("/payroll/salaries", requireGeneralManager, (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT es.*, e.employee_code, e.full_name as employee_name,
                  COALESCE(d.department_name, 'Unassigned') as department_name, e.job_position
           FROM employee_salaries es
           JOIN employees e ON e.id = es.employee_id
           LEFT JOIN departments d ON d.id = e.department_id
           ORDER BY e.employee_code ASC`
        )
        .all()
    );
  });

  router.put("/payroll/salaries/:empId", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const emp = db.prepare("SELECT id FROM employees WHERE id = ?").get(req.params.empId);
    if (!emp) {
      res.status(404).json({ detail: "Employee not found." });
      return;
    }
    const b = (req.body || {}) as Record<string, unknown>;
    const basicCents = toCents(b.basic_salary);
    if (basicCents < 0) {
      res.status(400).json({ detail: "Basic salary must be non-negative." });
      return;
    }
    const now = utcNowIso();
    const existing = db.prepare("SELECT id FROM employee_salaries WHERE employee_id = ?").get(req.params.empId) as { id: string } | undefined;
    if (existing) {
      db.prepare(
        `UPDATE employee_salaries SET
          salary_type = ?, basic_salary = ?, default_allowance = ?, overtime_hourly_rate = ?,
          bank_name = ?, bank_account_number = ?, effective_date = ?, updated_by = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        String(b.salary_type || "monthly"),
        fromCents(basicCents),
        fromCents(toCents(b.default_allowance)),
        fromCents(toCents(b.overtime_hourly_rate)),
        b.bank_name ? String(b.bank_name) : null,
        b.bank_account_number ? String(b.bank_account_number) : null,
        String(b.effective_date || addisDateNow()),
        req.currentUser!.id,
        now,
        existing.id
      );
    } else {
      db.prepare(
        `INSERT INTO employee_salaries (
          id, employee_id, salary_type, basic_salary, default_allowance, overtime_hourly_rate,
          bank_name, bank_account_number, effective_date, status, updated_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
      ).run(
        crypto.randomUUID(),
        req.params.empId,
        String(b.salary_type || "monthly"),
        fromCents(basicCents),
        fromCents(toCents(b.default_allowance)),
        fromCents(toCents(b.overtime_hourly_rate)),
        b.bank_name ? String(b.bank_name) : null,
        b.bank_account_number ? String(b.bank_account_number) : null,
        String(b.effective_date || addisDateNow()),
        req.currentUser!.id,
        now
      );
    }
    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: req.currentUser!.role_name || "General Manager",
      action: "SALARY_PROFILE_UPDATED",
      moduleName: "payroll",
      recordType: "employee_salary",
      recordId: req.params.empId,
      description: `General Manager updated confidential salary profile for employee ${req.params.empId}`,
      reason: b.change_reason ? String(b.change_reason) : undefined,
      severity: "high",
    });
    res.json({ message: "Salary profile saved." });
  });

  router.get("/payroll/periods", requireGeneralManager, (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(db.prepare("SELECT * FROM payroll_periods ORDER BY start_date DESC").all());
  });

  router.post("/payroll/periods", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const code = String(b.period_code || "").trim();
    const name = String(b.period_name || "").trim();
    if (!code || !name) {
      res.status(400).json({ detail: "Period code and name are required." });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO payroll_periods (id, period_code, period_name, start_date, end_date, status, payroll_rule_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)`
    ).run(id, code, name, String(b.start_date || addisDateNow()), String(b.end_date || addisDateNow()), b.payroll_rule_id ? String(b.payroll_rule_id) : null, req.currentUser!.id, utcNowIso());
    res.status(201).json(db.prepare("SELECT * FROM payroll_periods WHERE id = ?").get(id));
  });

  function hydratePayrollRecords(db: DatabaseSync, periodId: string) {
    const rows = db
      .prepare(
        `SELECT pr.*, e.employee_code, e.full_name as employee_name,
                COALESCE(d.department_name, 'Unassigned') as department_name, e.job_position
         FROM payroll_records pr
         JOIN employees e ON e.id = pr.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
         WHERE pr.payroll_period_id = ?
         ORDER BY e.employee_code ASC`
      )
      .all(periodId) as Array<Record<string, unknown>>;
    return rows.map((r) => {
      const items = db.prepare("SELECT * FROM payroll_line_items WHERE payroll_record_id = ?").all(String(r.id)) as Array<Record<string, unknown>>;
      return {
        ...r,
        attendance_flags: JSON.parse(String(r.attendance_flags || "[]")),
        earnings: items.filter((i) => i.kind === "earning"),
        deductions: items.filter((i) => i.kind === "deduction"),
      };
    });
  }

  function recomputePeriodTotals(db: DatabaseSync, periodId: string) {
    const recs = db.prepare("SELECT gross_salary, total_deductions, net_salary, total_employer_cost FROM payroll_records WHERE payroll_period_id = ?").all(periodId) as Array<{
      gross_salary: string;
      total_deductions: string;
      net_salary: string;
      total_employer_cost: string;
    }>;
    let grossCents = 0;
    let dedCents = 0;
    let netCents = 0;
    let empCostCents = 0;
    for (const r of recs) {
      grossCents += toCents(r.gross_salary);
      dedCents += toCents(r.total_deductions);
      netCents += toCents(r.net_salary);
      empCostCents += toCents(r.total_employer_cost);
    }
    db.prepare(
      `UPDATE payroll_periods SET
        total_employees = ?, total_gross = ?, total_deductions = ?, total_net = ?, total_employer_cost = ?
       WHERE id = ?`
    ).run(recs.length, fromCents(grossCents), fromCents(dedCents), fromCents(netCents), fromCents(empCostCents), periodId);
  }

  router.get("/payroll/periods/:id/records", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(hydratePayrollRecords(db, req.params.id));
  });

  router.post("/payroll/periods/:id/calculate", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const period = db.prepare("SELECT * FROM payroll_periods WHERE id = ?").get(req.params.id) as Record<string, unknown> | undefined;
    if (!period) {
      res.status(404).json({ detail: "Payroll period not found." });
      return;
    }
    if (period.status === "finalized") {
      res.status(400).json({ detail: "Finalized payroll period must be reopened before recalculation." });
      return;
    }
    const rule = (period.payroll_rule_id
      ? db.prepare("SELECT * FROM payroll_rules WHERE id = ?").get(String(period.payroll_rule_id))
      : db.prepare("SELECT * FROM payroll_rules WHERE is_active = 1 LIMIT 1").get()) as Record<string, unknown> | undefined;

    const taxRate = Number.parseFloat(String(rule?.tax_rate_pct || "0")) / 100;
    const empPensionRate = Number.parseFloat(String(rule?.pension_employee_pct || "0")) / 100;
    const emplrPensionRate = Number.parseFloat(String(rule?.pension_employer_pct || "0")) / 100;
    const otMultiplier = Number.parseFloat(String(rule?.overtime_multiplier || "1.5"));
    const workingDays = Math.max(1, Number(rule?.standard_working_days_per_month || 26));

    const salaries = db
      .prepare(
        `SELECT es.*, e.employment_status
         FROM employee_salaries es JOIN employees e ON e.id = es.employee_id
         WHERE es.status = 'active' AND e.employment_status IN ('Active', 'On Leave')`
      )
      .all() as Array<Record<string, unknown>>;

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM payroll_records WHERE payroll_period_id = ?").run(req.params.id);
      for (const s of salaries) {
        const empId = String(s.employee_id);
        const att = db
          .prepare(
            `SELECT COUNT(*) as days_worked, COALESCE(SUM(late_minutes), 0) as late_mins, COALESCE(SUM(overtime_minutes), 0) as att_ot
             FROM attendance_records WHERE employee_id = ? AND attendance_date >= ? AND attendance_date <= ?`
          )
          .get(empId, String(period.start_date), String(period.end_date)) as { days_worked: number; late_mins: number; att_ot: number };
        const sched = (db
          .prepare("SELECT COUNT(*) as c FROM shift_assignments WHERE employee_id = ? AND assignment_date >= ? AND assignment_date <= ? AND status = 'scheduled'")
          .get(empId, String(period.start_date), String(period.end_date)) as { c: number }).c || 0;
        const otReq = (db
          .prepare("SELECT COALESCE(SUM(requested_minutes), 0) as mins FROM overtime_requests WHERE employee_id = ? AND work_date >= ? AND work_date <= ? AND status = 'approved'")
          .get(empId, String(period.start_date), String(period.end_date)) as { mins: number }).mins || 0;

        const approvedOtMins = Math.max(att.att_ot, otReq);
        const basicCents = toCents(s.basic_salary);
        const allowanceCents = toCents(s.default_allowance);
        const otRateCents = toCents(s.overtime_hourly_rate) > 0
          ? toCents(s.overtime_hourly_rate)
          : Math.round((basicCents / (workingDays * 8)) * otMultiplier);
        const otPayCents = Math.round((approvedOtMins / 60) * otRateCents);
        const grossCents = basicCents + allowanceCents + otPayCents;
        const taxCents = Math.round(grossCents * taxRate);
        const empPenCents = Math.round(basicCents * empPensionRate);
        const emplrPenCents = Math.round(basicCents * emplrPensionRate);
        const totalDedCents = taxCents + empPenCents;
        const netCents = Math.max(0, grossCents - totalDedCents);
        const totalEmployerCostCents = grossCents + emplrPenCents;

        const flags: string[] = [];
        if (att.days_worked === 0) flags.push("NO_ATTENDANCE_LOGS");
        if (att.late_mins > 60) flags.push("HIGH_LATENESS");

        db.prepare(
          `INSERT INTO payroll_records (
            id, payroll_period_id, employee_id, salary_type, basic_salary, days_worked, scheduled_days,
            approved_absences, late_minutes, approved_overtime_minutes, overtime_pay, allowances_total,
            bonuses_total, gross_salary, tax_deduction, pension_employee_deduction, absence_deduction,
            advance_deduction, other_deductions, total_deductions, net_salary, employer_pension_contribution,
            total_employer_cost, attendance_flags, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, '0.00', ?, ?, ?, '0.00', '0.00', '0.00', ?, ?, ?, ?, ?, 'calculated')`
        ).run(
          crypto.randomUUID(),
          req.params.id,
          empId,
          String(s.salary_type),
          fromCents(basicCents),
          att.days_worked,
          sched,
          att.late_mins,
          approvedOtMins,
          fromCents(otPayCents),
          fromCents(allowanceCents),
          fromCents(grossCents),
          fromCents(taxCents),
          fromCents(empPenCents),
          fromCents(totalDedCents),
          fromCents(netCents),
          fromCents(emplrPenCents),
          fromCents(totalEmployerCostCents),
          JSON.stringify(flags)
        );
      }
      recomputePeriodTotals(db, req.params.id);
      db.prepare("UPDATE payroll_periods SET status = 'calculated', calculated_at = ? WHERE id = ?").run(utcNowIso(), req.params.id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    res.json({ message: "Payroll calculated.", records: hydratePayrollRecords(db, req.params.id) });
  });

  router.post("/payroll/periods/:id/validate", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    db.prepare("UPDATE payroll_periods SET status = 'validated' WHERE id = ?").run(req.params.id);
    res.json({ id: req.params.id, status: "validated" });
  });

  router.post("/payroll/periods/:id/finalize", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    db.prepare("UPDATE payroll_periods SET status = 'finalized', finalized_at = ? WHERE id = ?").run(utcNowIso(), req.params.id);
    res.json({ id: req.params.id, status: "finalized" });
  });

  router.post("/payroll/periods/:id/reopen", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { reason?: string };
    db.prepare("UPDATE payroll_periods SET status = 'draft', reopen_reason = ? WHERE id = ?").run(b.reason || "Reopened by General Manager", req.params.id);
    res.json({ id: req.params.id, status: "draft" });
  });

  router.post("/payroll/records/:id/adjustments", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rec = db
      .prepare("SELECT pr.*, pp.status as period_status FROM payroll_records pr JOIN payroll_periods pp ON pp.id = pr.payroll_period_id WHERE pr.id = ?")
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!rec) {
      res.status(404).json({ detail: "Payroll record not found." });
      return;
    }
    if (rec.period_status === "finalized") {
      res.status(400).json({ detail: "Cannot adjust a finalized payroll period." });
      return;
    }
    const b = (req.body || {}) as { adjustment_kind?: string; item_type?: string; description?: string; amount?: string };
    const amountCents = toCents(b.amount);
    if (amountCents <= 0) {
      res.status(400).json({ detail: "Adjustment amount must be positive." });
      return;
    }
    const kind = b.adjustment_kind === "deduction" ? "deduction" : "earning";
    db.prepare("INSERT INTO payroll_line_items (id, payroll_record_id, kind, item_type, description, amount) VALUES (?, ?, ?, ?, ?, ?)").run(
      crypto.randomUUID(),
      req.params.id,
      kind,
      String(b.item_type || "adjustment"),
      String(b.description || "Manual adjustment"),
      fromCents(amountCents)
    );

    let bonusCents = toCents(rec.bonuses_total);
    let otherDedCents = toCents(rec.other_deductions);
    if (kind === "earning") bonusCents += amountCents;
    else otherDedCents += amountCents;

    const grossCents = toCents(rec.basic_salary) + toCents(rec.overtime_pay) + toCents(rec.allowances_total) + bonusCents;
    const totalDedCents = toCents(rec.tax_deduction) + toCents(rec.pension_employee_deduction) + toCents(rec.absence_deduction) + toCents(rec.advance_deduction) + otherDedCents;
    const netCents = Math.max(0, grossCents - totalDedCents);
    const totalEmployerCostCents = grossCents + toCents(rec.employer_pension_contribution);

    db.prepare(
      `UPDATE payroll_records SET bonuses_total = ?, other_deductions = ?, gross_salary = ?, total_deductions = ?, net_salary = ?, total_employer_cost = ?
       WHERE id = ?`
    ).run(fromCents(bonusCents), fromCents(otherDedCents), fromCents(grossCents), fromCents(totalDedCents), fromCents(netCents), fromCents(totalEmployerCostCents), req.params.id);

    recomputePeriodTotals(db, String(rec.payroll_period_id));
    res.status(201).json({ message: "Adjustment applied." });
  });

  router.post("/payroll/periods/:id/generate-payslips", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const recs = db.prepare("SELECT id, employee_id FROM payroll_records WHERE payroll_period_id = ?").all(req.params.id) as Array<{ id: string; employee_id: string }>;
    let generated = 0;
    const now = utcNowIso();
    for (const r of recs) {
      const exists = db.prepare("SELECT id FROM payroll_payslips WHERE payroll_record_id = ?").get(r.id);
      if (exists) continue;
      db.prepare(
        "INSERT INTO payroll_payslips (id, payslip_number, payroll_record_id, payroll_period_id, employee_id, payment_status, issued_at) VALUES (?, ?, ?, ?, ?, 'unpaid', ?)"
      ).run(crypto.randomUUID(), nextDocNumber(db, "payroll_payslips", "payslip_number", "PSL-"), r.id, req.params.id, r.employee_id, now);
      generated++;
    }
    res.status(201).json({ generated_count: generated });
  });

  router.get("/payroll/payslips", requireGeneralManager, (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const org = db.prepare("SELECT organization_name FROM organization_profile LIMIT 1").get() as { organization_name: string | null } | undefined;
    const rows = db
      .prepare(
        `SELECT ps.id, ps.payslip_number, ps.payroll_record_id, ps.payroll_period_id, ps.employee_id,
                ps.payment_status, ps.issued_at,
                pp.period_name, pp.period_code, pp.start_date, pp.end_date,
                e.employee_code, e.full_name as employee_name, COALESCE(d.department_name, 'Unassigned') as department_name, e.job_position,
                pr.basic_salary, pr.overtime_pay, pr.allowances_total, pr.bonuses_total, pr.gross_salary,
                pr.tax_deduction, pr.pension_employee_deduction, pr.absence_deduction, pr.advance_deduction,
                pr.other_deductions, pr.total_deductions, pr.net_salary
         FROM payroll_payslips ps
         JOIN payroll_periods pp ON pp.id = ps.payroll_period_id
         JOIN payroll_records pr ON pr.id = ps.payroll_record_id
         JOIN employees e ON e.id = ps.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
         ORDER BY ps.issued_at DESC`
      )
      .all() as Array<Record<string, unknown>>;
    res.json(rows.map((r) => ({ ...r, organization_name: org?.organization_name || "Selam Hospital Cafeteria" })));
  });

  router.get("/payroll/payslips/:id/pdf", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const org = db.prepare("SELECT organization_name FROM organization_profile LIMIT 1").get() as { organization_name: string | null } | undefined;
    const ps = db
      .prepare(
        `SELECT ps.payslip_number, pp.period_name, pp.start_date, pp.end_date,
                e.employee_code, e.full_name as employee_name, e.job_position,
                pr.basic_salary, pr.overtime_pay, pr.allowances_total, pr.bonuses_total,
                pr.gross_salary, pr.total_deductions, pr.net_salary, ps.payment_status
         FROM payroll_payslips ps
         JOIN payroll_periods pp ON pp.id = ps.payroll_period_id
         JOIN payroll_records pr ON pr.id = ps.payroll_record_id
         JOIN employees e ON e.id = ps.employee_id
         WHERE ps.id = ?`
      )
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!ps) {
      res.status(404).json({ detail: "Payslip not found." });
      return;
    }
    const lines = [
      org?.organization_name || "SELAM CAFETERIA MANAGEMENT SYSTEM",
      `CONFIDENTIAL EMPLOYEE PAYSLIP - ${ps.payslip_number}`,
      "------------------------------------------------------------",
      `Period: ${ps.period_name} (${ps.start_date} to ${ps.end_date})`,
      `Employee: ${ps.employee_code} - ${ps.employee_name} (${ps.job_position})`,
      "------------------------------------------------------------",
      `Basic Salary:      ETB ${ps.basic_salary}`,
      `Allowances:        ETB ${ps.allowances_total}`,
      `Overtime Pay:      ETB ${ps.overtime_pay}`,
      `Bonuses:           ETB ${ps.bonuses_total}`,
      `Gross Salary:      ETB ${ps.gross_salary}`,
      `Total Deductions:  ETB ${ps.total_deductions}`,
      `NET PAY:           ETB ${ps.net_salary}`,
      `Payment Status:    ${String(ps.payment_status).toUpperCase()}`,
    ];
    const pdfBuf = buildSimplePdfBuffer(lines);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${ps.payslip_number}.pdf"`);
    res.send(pdfBuf);
  });

  router.get("/payroll/payments", requireGeneralManager, (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT pm.*, e.full_name as employee_name, e.employee_code, pp.period_name
           FROM payroll_payments pm
           JOIN payroll_records pr ON pr.id = pm.payroll_record_id
           JOIN payroll_periods pp ON pp.id = pr.payroll_period_id
           JOIN employees e ON e.id = pr.employee_id
           ORDER BY pm.created_at DESC LIMIT 150`
        )
        .all()
    );
  });

  router.post("/payroll/payments", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, unknown>;
    const recId = String(b.payroll_record_id || "").trim();
    const rec = db.prepare("SELECT id, net_salary FROM payroll_records WHERE id = ?").get(recId) as { id: string; net_salary: string } | undefined;
    if (!rec) {
      res.status(404).json({ detail: "Payroll record not found." });
      return;
    }
    const payslip = db.prepare("SELECT id FROM payroll_payslips WHERE payroll_record_id = ?").get(recId) as { id: string } | undefined;
    const amt = toCents(b.amount_paid) > 0 ? fromCents(toCents(b.amount_paid)) : rec.net_salary;
    const status = String(b.payment_status || "paid");
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO payroll_payments (
        id, payroll_record_id, payslip_id, payment_date, payment_method, transaction_reference,
        amount_paid, payment_status, notes, recorded_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      recId,
      payslip?.id || null,
      String(b.payment_date || addisDateNow()),
      String(b.payment_method || "bank_transfer"),
      b.transaction_reference ? String(b.transaction_reference) : null,
      amt,
      status,
      b.notes ? String(b.notes) : null,
      req.currentUser!.id,
      utcNowIso()
    );
    if (payslip) {
      db.prepare("UPDATE payroll_payslips SET payment_status = ? WHERE id = ?").run(status, payslip.id);
    }
    db.prepare("UPDATE payroll_records SET status = ? WHERE id = ?").run(status === "paid" ? "paid" : "calculated", recId);
    res.status(201).json({ id, payment_status: status });
  });

  router.get("/payroll/reports/:key", requireGeneralManager, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const periodId = req.query.period_id ? String(req.query.period_id) : null;
    const format = String(req.query.format || "csv").toLowerCase();
    const rows = db
      .prepare(
        `SELECT pp.period_code, pp.period_name, e.employee_code, e.full_name as employee_name,
                COALESCE(d.department_name, 'Unassigned') as department, e.job_position,
                pr.basic_salary, pr.overtime_pay, pr.allowances_total, pr.bonuses_total,
                pr.gross_salary, pr.total_deductions, pr.net_salary, pr.total_employer_cost, pr.status
         FROM payroll_records pr
         JOIN payroll_periods pp ON pp.id = pr.payroll_period_id
         JOIN employees e ON e.id = pr.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
         WHERE (? IS NULL OR pr.payroll_period_id = ?)
         ORDER BY pp.start_date DESC, e.employee_code ASC`
      )
      .all(periodId, periodId) as Array<Record<string, unknown>>;
    sendExportData(res, `selam_payroll_${req.params.key}`, format, rows);
  });
}
