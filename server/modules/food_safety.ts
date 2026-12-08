import crypto from "node:crypto";
import { type Response, type Router } from "express";
import { recordAuditLog } from "../db.ts";
import {
  addisDateNow,
  type AuthedRequest,
  createSecurityAlertAndNotify,
  emitOwnerUpdate,
  type ModuleDeps,
  nextDocNumber,
  utcNowIso,
} from "./common.ts";
import { syncProductAvailabilityFromStock } from "./catalog_images.ts";

export function mountFoodSafetyModule(router: Router, deps: ModuleDeps): void {
  const { getDatabase, requirePermissions } = deps;

  router.get("/food-safety/policies", requirePermissions("food_safety.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(db.prepare("SELECT * FROM food_safety_policies ORDER BY version DESC").all());
  });

  router.post("/food-safety/policies", requirePermissions("food_safety.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const current = db.prepare("SELECT MAX(version) as v FROM food_safety_policies").get() as { v: number | null };
    const nextVer = (current?.v || 0) + 1;
    const id = crypto.randomUUID();
    const now = utcNowIso();
    db.prepare("UPDATE food_safety_policies SET is_active = 0").run();
    db.prepare(
      `INSERT INTO food_safety_policies (
        id, policy_code, title, version, chilled_min_c, chilled_max_c, frozen_max_c,
        hot_holding_min_c, near_expiry_days, notes, is_active, updated_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      id,
      `FSP-V${nextVer}`,
      String(b.title || "Selam Hospital Food Safety Policy"),
      nextVer,
      String(b.chilled_min_c ?? "0.0"),
      String(b.chilled_max_c ?? "4.0"),
      String(b.frozen_max_c ?? "-18.0"),
      String(b.hot_holding_min_c ?? "60.0"),
      Number(b.near_expiry_days ?? 14),
      b.notes?.trim() || null,
      req.currentUser!.id,
      now
    );
    res.status(201).json(db.prepare("SELECT * FROM food_safety_policies WHERE id = ?").get(id));
  });

  // Cold Chain Equipment & Temperature Monitoring
  router.get("/food-safety/equipment", requirePermissions("food_safety.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT e.*, l.location_name,
                  (SELECT recorded_temp_c FROM temperature_logs tl WHERE tl.equipment_id = e.id ORDER BY tl.recorded_at DESC LIMIT 1) as last_temp_c,
                  (SELECT status FROM temperature_logs tl WHERE tl.equipment_id = e.id ORDER BY tl.recorded_at DESC LIMIT 1) as last_temp_status,
                  (SELECT recorded_at FROM temperature_logs tl WHERE tl.equipment_id = e.id ORDER BY tl.recorded_at DESC LIMIT 1) as last_recorded_at
           FROM cold_chain_equipment e
           LEFT JOIN inventory_locations l ON l.id = e.location_id
           ORDER BY e.equipment_name ASC`
        )
        .all()
    );
  });

  router.post("/food-safety/equipment", requirePermissions("food_safety.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    if (!String(b.equipment_name || "").trim()) {
      res.status(422).json({ detail: "Equipment name is required." });
      return;
    }
    const id = crypto.randomUUID();
    const code = String(b.equipment_code || "").trim() || nextDocNumber(db, "cold_chain_equipment", "equipment_code", "CC-");
    db.prepare(
      `INSERT INTO cold_chain_equipment (
        id, equipment_code, equipment_name, equipment_type, location_id,
        min_temp_c, max_temp_c, sensor_mode, sensor_status, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      id,
      code,
      String(b.equipment_name).trim(),
      b.equipment_type || "refrigerator",
      b.location_id || null,
      String(b.min_temp_c ?? "0.0"),
      String(b.max_temp_c ?? "4.0"),
      b.sensor_mode || "manual_only",
      b.sensor_mode === "iot_sensor" ? "configured_awaiting_telemetry" : "not_configured",
      utcNowIso()
    );
    res.status(201).json(db.prepare("SELECT * FROM cold_chain_equipment WHERE id = ?").get(id));
  });

  router.get("/food-safety/temperature-logs", requirePermissions("food_safety.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT tl.*, e.equipment_name, e.equipment_code, e.min_temp_c, e.max_temp_c, u.full_name as recorded_by_name
           FROM temperature_logs tl
           JOIN cold_chain_equipment e ON e.id = tl.equipment_id
           LEFT JOIN users u ON u.id = tl.recorded_by
           ORDER BY tl.recorded_at DESC LIMIT 120`
        )
        .all()
    );
  });

  router.post("/food-safety/temperature-logs", requirePermissions("food_safety.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { equipment_id?: string; recorded_temp_c?: string; notes?: string; source?: string };
    const eq = db.prepare("SELECT * FROM cold_chain_equipment WHERE id = ?").get(String(b.equipment_id || "")) as any;
    if (!eq) {
      res.status(404).json({ detail: "Cold chain equipment not found." });
      return;
    }
    const temp = Number.parseFloat(String(b.recorded_temp_c ?? ""));
    if (!Number.isFinite(temp)) {
      res.status(422).json({ detail: "Valid numeric temperature (°C) is required." });
      return;
    }
    const minC = Number.parseFloat(eq.min_temp_c);
    const maxC = Number.parseFloat(eq.max_temp_c);
    const isExcursion = temp < minC || temp > maxC;
    const status = isExcursion ? "EXCURSION" : Math.abs(temp - maxC) <= 0.5 ? "WARNING" : "NORMAL";
    const id = crypto.randomUUID();
    const now = utcNowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        "INSERT INTO temperature_logs (id, equipment_id, recorded_temp_c, status, source, notes, recorded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(id, eq.id, temp.toFixed(1), status, b.source || "manual", b.notes?.trim() || null, req.currentUser!.id, now);

      if (isExcursion) {
        const excNum = nextDocNumber(db, "temperature_excursions", "excursion_number", "EXC-");
        db.prepare(
          `INSERT INTO temperature_excursions (
            id, excursion_number, equipment_id, temperature_log_id, recorded_temp_c,
            allowed_range, severity, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'critical', 'open', ?)`
        ).run(id.slice(0, 8) + crypto.randomUUID().slice(8), excNum, eq.id, id, temp.toFixed(1), `${eq.min_temp_c}°C to ${eq.max_temp_c}°C`, now);

        createSecurityAlertAndNotify(db, {
          category: "temperature_excursion",
          severity: "critical",
          title: `Cold Chain Excursion on ${eq.equipment_name}: ${temp.toFixed(1)}°C`,
          description: `Recorded ${temp.toFixed(1)}°C vs safe range ${eq.min_temp_c}°C–${eq.max_temp_c}°C. Inspect perishable batches immediately.`,
          relatedUserId: req.currentUser!.id,
          moduleName: "food_safety",
        });
      }
      db.exec("COMMIT");
      emitOwnerUpdate("food_safety_temp", { equipment_id: eq.id, status });
      res.status(201).json(db.prepare("SELECT * FROM temperature_logs WHERE id = ?").get(id));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Temperature log failed." });
    }
  });

  router.get("/food-safety/excursions", requirePermissions("food_safety.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT x.*, e.equipment_name, e.equipment_code
           FROM temperature_excursions x JOIN cold_chain_equipment e ON e.id = x.equipment_id
           ORDER BY x.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/food-safety/excursions/:id/resolve", requirePermissions("food_safety.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const action = String((req.body as { corrective_action?: string })?.corrective_action || "").trim();
    if (!action) {
      res.status(422).json({ detail: "Corrective action note is required." });
      return;
    }
    db.prepare("UPDATE temperature_excursions SET status = 'resolved', corrective_action = ?, resolved_by = ?, resolved_at = ? WHERE id = ?").run(
      action,
      req.currentUser!.id,
      utcNowIso(),
      req.params.id
    );
    res.json(db.prepare("SELECT * FROM temperature_excursions WHERE id = ?").get(req.params.id));
  });

  // Batch Quarantine / Release / Disposal (Blocks POS & Inventory Issues)
  router.get("/food-safety/quarantines", requirePermissions("food_safety.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT q.*, p.product_name, p.product_code, bt.batch_number, bt.expiry_date, l.location_name
           FROM food_quarantines q
           JOIN products p ON p.id = q.product_id
           JOIN inventory_batches bt ON bt.id = q.batch_id
           JOIN inventory_locations l ON l.id = bt.inventory_location_id
           ORDER BY q.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/food-safety/quarantines", requirePermissions("food_safety.quarantine"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { batch_id?: string; reason?: string };
    const batch = db.prepare("SELECT * FROM inventory_batches WHERE id = ?").get(String(b.batch_id || "")) as any;
    if (!batch) {
      res.status(404).json({ detail: "Inventory batch not found." });
      return;
    }
    if (!String(b.reason || "").trim()) {
      res.status(422).json({ detail: "Quarantine reason is required." });
      return;
    }
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "food_quarantines", "quarantine_number", "QRN-");
    const now = utcNowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE inventory_batches SET quarantine_status = 'quarantined' WHERE id = ?").run(batch.id);
      db.prepare(
        `INSERT INTO food_quarantines (id, quarantine_number, batch_id, product_id, quantity, reason, status, quarantined_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'quarantined', ?, ?)`
      ).run(id, num, batch.id, batch.product_id, batch.quantity_remaining, String(b.reason).trim(), req.currentUser!.id, now);
      recordAuditLog(db, {
        userId: req.currentUser!.id,
        userRole: req.currentUser!.role_name,
        action: "BATCH_QUARANTINED",
        moduleName: "food_safety",
        recordType: "food_quarantine",
        recordId: id,
        severity: "high",
        description: `Quarantined batch ${batch.batch_number}: ${b.reason}`,
      });
      db.exec("COMMIT");
      res.status(201).json(db.prepare("SELECT * FROM food_quarantines WHERE id = ?").get(id));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Quarantine failed." });
    }
  });

  router.post("/food-safety/quarantines/:id/:action", requirePermissions("food_safety.quarantine"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const q = db.prepare("SELECT * FROM food_quarantines WHERE id = ?").get(req.params.id) as any;
    if (!q || q.status !== "quarantined") {
      res.status(404).json({ detail: "Active quarantine record not found." });
      return;
    }
    const action = req.params.action;
    if (!["release", "dispose"].includes(action)) {
      res.status(400).json({ detail: "Action must be release or dispose." });
      return;
    }
    const notes = String((req.body as { resolution_notes?: string })?.resolution_notes || "").trim() || `Batch ${action}d`;
    const now = utcNowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (action === "release") {
        db.prepare("UPDATE inventory_batches SET quarantine_status = 'clear' WHERE id = ?").run(q.batch_id);
        db.prepare("UPDATE food_quarantines SET status = 'released', released_by = ?, resolution_notes = ?, resolved_at = ? WHERE id = ?").run(
          req.currentUser!.id,
          notes,
          now,
          q.id
        );
      } else {
        db.prepare("UPDATE inventory_batches SET quarantine_status = 'disposed', quantity_remaining = '0.000' WHERE id = ?").run(q.batch_id);
        db.prepare("UPDATE food_quarantines SET status = 'disposed', released_by = ?, resolution_notes = ?, resolved_at = ? WHERE id = ?").run(
          req.currentUser!.id,
          notes,
          now,
          q.id
        );
        syncProductAvailabilityFromStock(db, q.product_id, req.currentUser!.id);
      }
      db.exec("COMMIT");
      res.json(db.prepare("SELECT * FROM food_quarantines WHERE id = ?").get(q.id));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Quarantine action failed." });
    }
  });

  // Hygiene, Cleaning, Training & Incidents
  router.get("/food-safety/hygiene-inspections", requirePermissions("food_safety.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare("SELECT h.*, u.full_name as inspected_by_name FROM hygiene_inspections h LEFT JOIN users u ON u.id = h.inspected_by ORDER BY h.inspected_at DESC LIMIT 60")
      .all() as Array<any>;
    res.json(rows.map((r) => ({ ...r, passed: Boolean(r.passed), checklist_items: JSON.parse(r.checklist_items || "[]") })));
  });

  router.post("/food-safety/hygiene-inspections", requirePermissions("food_safety.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "hygiene_inspections", "inspection_number", "HYG-");
    const score = Math.min(100, Math.max(0, Number(b.score_pct ?? 100)));
    const passed = score >= 80 && b.passed !== false ? 1 : 0;
    db.prepare(
      "INSERT INTO hygiene_inspections (id, inspection_number, area_name, checklist_items, score_pct, passed, findings, inspected_by, inspected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(id, num, String(b.area_name || "Main Kitchen"), JSON.stringify(b.checklist_items || []), score, passed, b.findings?.trim() || null, req.currentUser!.id, utcNowIso());
    res.status(201).json(db.prepare("SELECT * FROM hygiene_inspections WHERE id = ?").get(id));
  });

  router.get("/food-safety/cleaning-schedules", requirePermissions("food_safety.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare("SELECT c.*, u.full_name as last_completed_by_name FROM cleaning_schedules c LEFT JOIN users u ON u.id = c.last_completed_by ORDER BY c.task_name ASC")
        .all()
    );
  });

  router.post("/food-safety/cleaning-schedules/:id/complete", requirePermissions("food_safety.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    db.prepare("UPDATE cleaning_schedules SET status = 'completed', last_completed_at = ?, last_completed_by = ? WHERE id = ?").run(
      utcNowIso(),
      req.currentUser!.id,
      req.params.id
    );
    res.json(db.prepare("SELECT * FROM cleaning_schedules WHERE id = ?").get(req.params.id));
  });

  router.get("/food-safety/training", requirePermissions("food_safety.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT t.*, e.full_name as employee_name, e.employee_code
           FROM staff_food_safety_training t JOIN employees e ON e.id = t.employee_id ORDER BY t.issued_date DESC`
        )
        .all()
    );
  });

  router.post("/food-safety/training", requirePermissions("food_safety.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    if (!b.employee_id || !String(b.course_name || "").trim()) {
      res.status(422).json({ detail: "Employee and course name are required." });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO staff_food_safety_training (id, employee_id, course_name, certificate_number, issued_date, expiry_date, status, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'valid', ?, ?)"
    ).run(id, b.employee_id, String(b.course_name).trim(), b.certificate_number || null, b.issued_date || addisDateNow(), b.expiry_date || null, req.currentUser!.id, utcNowIso());
    res.status(201).json(db.prepare("SELECT * FROM staff_food_safety_training WHERE id = ?").get(id));
  });

  router.get("/food-safety/incidents", requirePermissions("food_safety.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare("SELECT i.*, u.full_name as reported_by_name FROM food_safety_incidents i LEFT JOIN users u ON u.id = i.reported_by ORDER BY i.created_at DESC LIMIT 80")
        .all()
    );
  });

  router.post("/food-safety/incidents", requirePermissions("food_safety.incidents"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    if (!String(b.title || "").trim() || !String(b.description || "").trim()) {
      res.status(422).json({ detail: "Incident title and description are required." });
      return;
    }
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "food_safety_incidents", "incident_number", "FSI-");
    db.prepare(
      `INSERT INTO food_safety_incidents (id, incident_number, incident_type, severity, title, description, affected_batch_id, capa_plan, status, reported_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
    ).run(id, num, b.incident_type || "contamination_risk", b.severity || "high", String(b.title).trim(), String(b.description).trim(), b.affected_batch_id || null, b.capa_plan?.trim() || null, req.currentUser!.id, utcNowIso());

    createSecurityAlertAndNotify(db, {
      category: "food_safety_incident",
      severity: (b.severity as any) || "high",
      title: `Food Safety Incident ${num}: ${b.title}`,
      description: String(b.description).trim(),
      relatedUserId: req.currentUser!.id,
      moduleName: "food_safety",
    });
    res.status(201).json(db.prepare("SELECT * FROM food_safety_incidents WHERE id = ?").get(id));
  });

  router.post("/food-safety/incidents/:id/capa", requirePermissions("food_safety.incidents"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { capa_plan?: string; resolve?: boolean };
    const now = utcNowIso();
    db.prepare(
      "UPDATE food_safety_incidents SET capa_plan = COALESCE(?, capa_plan), status = ?, resolved_by = CASE WHEN ? THEN ? ELSE resolved_by END, resolved_at = CASE WHEN ? THEN ? ELSE resolved_at END WHERE id = ?"
    ).run(b.capa_plan || null, b.resolve ? "resolved" : "capa_in_progress", b.resolve ? 1 : 0, req.currentUser!.id, b.resolve ? 1 : 0, now, req.params.id);
    res.json(db.prepare("SELECT * FROM food_safety_incidents WHERE id = ?").get(req.params.id));
  });
}
