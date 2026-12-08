import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type Response, type Router } from "express";
import { recordAuditLog } from "../db.ts";
import {
  addisDateNow,
  addisHourNow,
  assertSegregation,
  type AuthedRequest,
  createSecurityAlertAndNotify,
  emitOwnerUpdate,
  fromCents,
  fromMilliQty,
  type ModuleDeps,
  nextDocNumber,
  toCents,
  toMilliQty,
  utcNowIso,
} from "./common.ts";
import { syncProductAvailabilityFromStock } from "./catalog_images.ts";

export function computeBatchExpiryStatus(expiryDate: string | null, nearDays = 30): string {
  if (!expiryDate) return "no_expiry";
  const today = addisDateNow();
  if (expiryDate < today) return "expired";
  const expMs = new Date(`${expiryDate}T00:00:00Z`).getTime();
  const todayMs = new Date(`${today}T00:00:00Z`).getTime();
  const diffDays = Math.ceil((expMs - todayMs) / (1000 * 60 * 60 * 24));
  if (diffDays <= nearDays) return "near_expiry";
  return "valid";
}

export function applyInventoryDelta(
  db: DatabaseSync,
  params: {
    productId: string;
    locationId: string;
    deltaMilli: number;
    transactionType: string;
    unitCostCents?: number;
    referenceType?: string | null;
    referenceId?: string | null;
    notes?: string | null;
    performedBy: string;
    allowNegative?: boolean;
    useFefoBatch?: boolean;
  }
): { balanceAfterMilli: number; costCents: number } {
  const now = utcNowIso();
  const today = addisDateNow();

  const existingBal = db
    .prepare("SELECT * FROM inventory_balances WHERE product_id = ? AND inventory_location_id = ?")
    .get(params.productId, params.locationId) as
    | { id: string; quantity: string; weighted_avg_cost: string }
    | undefined;

  const prod = db.prepare("SELECT * FROM products WHERE id = ?").get(params.productId) as any;
  if (!prod) throw new Error("Product not found for inventory update.");

  const prevMilli = existingBal ? toMilliQty(existingBal.quantity) : 0;
  const prevWacCents = existingBal ? toCents(existingBal.weighted_avg_cost) : toCents(prod.weighted_avg_cost || prod.purchase_price);

  const allowNegSetting =
    (
      db.prepare("SELECT setting_value FROM system_settings WHERE setting_key = 'allow_negative_stock'").get() as
        | { setting_value: string }
        | undefined
    )?.setting_value === "true";

  const nextMilli = prevMilli + params.deltaMilli;
  if (params.deltaMilli < 0 && nextMilli < 0 && !params.allowNegative && !allowNegSetting) {
    throw new Error(
      `Insufficient stock for '${prod.product_name}' at selected location (Available: ${fromMilliQty(prevMilli)}, Requested: ${fromMilliQty(-params.deltaMilli)}).`
    );
  }

  let effectiveUnitCostCents = params.unitCostCents ?? prevWacCents;
  let newWacCents = prevWacCents;

  if (params.deltaMilli > 0 && params.unitCostCents !== undefined) {
    const oldVal = Math.max(0, prevMilli) * prevWacCents;
    const addVal = params.deltaMilli * params.unitCostCents;
    const denom = Math.max(1, Math.max(0, prevMilli) + params.deltaMilli);
    newWacCents = Math.round((oldVal + addVal) / denom);
    effectiveUnitCostCents = params.unitCostCents;
  }

  // FEFO batch deduction if negative delta and batches exist at location
  if (params.deltaMilli < 0 && params.useFefoBatch !== false) {
    const allBatches = db
      .prepare(
        `SELECT * FROM inventory_batches
         WHERE product_id = ? AND inventory_location_id = ? AND CAST(quantity_remaining AS REAL) > 0
         ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC, created_at ASC`
      )
      .all(params.productId, params.locationId) as Array<any>;

    if (allBatches.length > 0) {
      let remainingToDeduct = -params.deltaMilli;
      const eligibleBatches = allBatches.filter((b) => {
        if (b.quarantine_status && b.quarantine_status !== "clear") return false;
        if (b.expiry_date && b.expiry_date < today && params.transactionType !== "Expired Stock") return false;
        return true;
      });
      const eligibleTotal = eligibleBatches.reduce((sum, b) => sum + toMilliQty(b.quantity_remaining), 0);
      if (eligibleTotal < remainingToDeduct && params.transactionType !== "Expired Stock") {
        const hasExpiredOrQuarantined = allBatches.some(
          (b) => (b.quarantine_status && b.quarantine_status !== "clear") || (b.expiry_date && b.expiry_date < today)
        );
        if (hasExpiredOrQuarantined) {
          throw new Error(
            `Blocked: remaining stock batch(es) for '${prod.product_name}' are expired or quarantined and cannot be issued.`
          );
        }
      }
      const sourceList = eligibleBatches.length > 0 ? eligibleBatches : allBatches;
      for (const batch of sourceList) {
        if (remainingToDeduct <= 0) break;
        const avail = toMilliQty(batch.quantity_remaining);
        const take = Math.min(avail, remainingToDeduct);
        db.prepare("UPDATE inventory_batches SET quantity_remaining = ? WHERE id = ?").run(fromMilliQty(avail - take), batch.id);
        remainingToDeduct -= take;
      }
    }
  }

  if (existingBal) {
    db.prepare("UPDATE inventory_balances SET quantity = ?, weighted_avg_cost = ?, updated_at = ? WHERE id = ?").run(
      fromMilliQty(nextMilli),
      fromCents(newWacCents),
      now,
      existingBal.id
    );
  } else {
    db.prepare(
      "INSERT INTO inventory_balances (id, product_id, inventory_location_id, quantity, weighted_avg_cost, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(crypto.randomUUID(), params.productId, params.locationId, fromMilliQty(nextMilli), fromCents(newWacCents), now);
  }

  const totalCostCents = Math.round((Math.abs(params.deltaMilli) / 1000) * effectiveUnitCostCents);
  const txNumber = nextDocNumber(db, "inventory_transactions", "transaction_number", "INV-");
  db.prepare(
    `INSERT INTO inventory_transactions (
      id, transaction_number, product_id, inventory_location_id, transaction_type,
      quantity, unit_cost, total_cost, balance_after, reference_type, reference_id, notes, performed_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    txNumber,
    params.productId,
    params.locationId,
    params.transactionType,
    fromMilliQty(params.deltaMilli),
    fromCents(effectiveUnitCostCents),
    fromCents(totalCostCents),
    fromMilliQty(nextMilli),
    params.referenceType ?? null,
    params.referenceId ?? null,
    params.notes ?? null,
    params.performedBy,
    now
  );

  db.prepare("UPDATE products SET weighted_avg_cost = ?, updated_at = ? WHERE id = ?").run(
    fromCents(newWacCents),
    now,
    params.productId
  );

  syncProductAvailabilityFromStock(db, params.productId, params.performedBy);
  return { balanceAfterMilli: nextMilli, costCents: totalCostCents };
}

function createInventorySecurityAlert(
  db: DatabaseSync,
  params: {
    ruleCode: string;
    severity: "low" | "medium" | "high" | "critical";
    title: string;
    description: string;
    productId?: string | null;
    locationId?: string | null;
    actorUserId?: string | null;
    varianceQty?: string | null;
    estimatedLossEtb?: string | null;
  }
) {
  const id = crypto.randomUUID();
  const num = nextDocNumber(db, "inventory_security_alerts", "alert_number", "ISA-");
  const now = utcNowIso();
  db.prepare(
    `INSERT INTO inventory_security_alerts (
      id, alert_number, rule_code, severity, title, description, product_id, location_id,
      actor_user_id, variance_qty, estimated_loss_etb, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
  ).run(
    id,
    num,
    params.ruleCode,
    params.severity,
    params.title,
    params.description,
    params.productId ?? null,
    params.locationId ?? null,
    params.actorUserId ?? null,
    params.varianceQty ?? null,
    params.estimatedLossEtb ?? null,
    now,
    now
  );

  createSecurityAlertAndNotify(db, {
    category: "inventory_discrepancy",
    severity: params.severity,
    title: params.title,
    description: params.description,
    relatedUserId: params.actorUserId ?? null,
    amountEtb: params.estimatedLossEtb ?? null,
    moduleName: "inventory_security",
    actorId: params.actorUserId ?? null,
  });
}

export function mountInventoryAndSecurityModule(router: Router, deps: ModuleDeps): void {
  const { getDatabase, requirePermissions } = deps;

  router.get("/inventory/locations", requirePermissions("inventory.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db.prepare("SELECT * FROM inventory_locations ORDER BY location_name ASC").all() as Array<any>;
    res.json(rows.map((r) => ({ ...r, is_active: Boolean(r.is_active) })));
  });

  router.post("/inventory/locations", requirePermissions("categories.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const name = String(b.location_name || "").trim();
    if (!name) {
      res.status(422).json({ detail: "Location name is required." });
      return;
    }
    if (db.prepare("SELECT id FROM inventory_locations WHERE LOWER(location_name) = LOWER(?)").get(name)) {
      res.status(409).json({ detail: "Inventory location already exists." });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO inventory_locations (id, location_name, location_name_am, description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)"
    ).run(id, name, b.location_name_am?.trim() || null, b.description?.trim() || null, utcNowIso());
    const row = db.prepare("SELECT * FROM inventory_locations WHERE id = ?").get(id) as any;
    res.status(201).json({ ...row, is_active: Boolean(row.is_active) });
  });

  router.get("/inventory/balances", requirePermissions("inventory.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const locId = String(req.query.location_id || "").trim();
    const rows = db
      .prepare(
        `SELECT b.*, p.product_code, p.product_name, p.product_type, p.minimum_stock, p.thumbnail_url, p.image_url,
                u.abbreviation as unit_abbreviation, l.location_name
         FROM inventory_balances b
         JOIN products p ON p.id = b.product_id
         JOIN units_of_measure u ON u.id = p.unit_id
         JOIN inventory_locations l ON l.id = b.inventory_location_id
         ${locId ? "WHERE b.inventory_location_id = ?" : ""}
         ORDER BY p.product_name ASC`
      )
      .all(...(locId ? [locId] : [])) as Array<any>;

    res.json(
      rows.map((b) => {
        const qtyMilli = toMilliQty(b.quantity);
        const wacCents = toCents(b.weighted_avg_cost);
        const minMilli = toMilliQty(b.minimum_stock);
        return {
          product_id: b.product_id,
          product_code: b.product_code,
          product_name: b.product_name,
          product_type: b.product_type,
          unit_abbreviation: b.unit_abbreviation,
          inventory_location_id: b.inventory_location_id,
          location_name: b.location_name,
          quantity: b.quantity,
          weighted_avg_cost: b.weighted_avg_cost,
          total_value: fromCents(Math.round((qtyMilli / 1000) * wacCents)),
          minimum_stock: b.minimum_stock,
          is_low_stock: minMilli > 0 && qtyMilli <= minMilli,
          thumbnail_url: b.thumbnail_url || b.image_url || null,
          updated_at: b.updated_at,
        };
      })
    );
  });

  router.get("/inventory/batches", requirePermissions("inventory.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const locId = String(req.query.location_id || "").trim();
    const nearSetting = db.prepare("SELECT setting_value FROM system_settings WHERE setting_key = 'near_expiry_alert_days'").get() as
      | { setting_value: string }
      | undefined;
    const nearDays = Math.max(1, Number.parseInt(nearSetting?.setting_value || "30", 10));
    const rows = db
      .prepare(
        `SELECT bt.*, p.product_code, p.product_name, l.location_name
         FROM inventory_batches bt
         JOIN products p ON p.id = bt.product_id
         JOIN inventory_locations l ON l.id = bt.inventory_location_id
         ${locId ? "WHERE bt.inventory_location_id = ?" : ""}
         ORDER BY CASE WHEN bt.expiry_date IS NULL THEN 1 ELSE 0 END, bt.expiry_date ASC`
      )
      .all(...(locId ? [locId] : [])) as Array<any>;
    res.json(
      rows.map((r) => ({
        id: r.id,
        product_id: r.product_id,
        product_code: r.product_code,
        product_name: r.product_name,
        inventory_location_id: r.inventory_location_id,
        location_name: r.location_name,
        batch_number: r.batch_number,
        quantity_received: r.quantity_received,
        quantity_remaining: r.quantity_remaining,
        unit_cost: r.unit_cost,
        expiry_date: r.expiry_date,
        quarantine_status: r.quarantine_status || "clear",
        expiry_status: r.quarantine_status === "quarantined" ? "quarantined" : computeBatchExpiryStatus(r.expiry_date, nearDays),
      }))
    );
  });

  router.get("/inventory/transactions", requirePermissions("inventory.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT t.*, p.product_code, p.product_name, l.location_name, COALESCE(u.full_name, 'System') as performed_by_name
         FROM inventory_transactions t
         JOIN products p ON p.id = t.product_id
         JOIN inventory_locations l ON l.id = t.inventory_location_id
         LEFT JOIN users u ON u.id = t.performed_by
         ORDER BY t.created_at DESC LIMIT 200`
      )
      .all();
    res.json(rows);
  });

  router.post("/inventory/issues", requirePermissions("inventory.issue"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as {
      product_id?: string;
      inventory_location_id?: string;
      quantity?: string;
      notes?: string | null;
    };
    const qtyMilli = toMilliQty(b.quantity);
    if (!b.product_id || !b.inventory_location_id || qtyMilli <= 0) {
      res.status(422).json({ detail: "Product, location, and positive quantity are required." });
      return;
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      const result = applyInventoryDelta(db, {
        productId: b.product_id,
        locationId: b.inventory_location_id,
        deltaMilli: -qtyMilli,
        transactionType: "Stock Issue (FEFO)",
        referenceType: "manual_issue",
        notes: b.notes?.trim() || null,
        performedBy: req.currentUser!.id,
        useFefoBatch: true,
      });

      const hourEat = addisHourNow();
      if (hourEat < 5 || hourEat >= 23) {
        const prod = db.prepare("SELECT product_name FROM products WHERE id = ?").get(b.product_id) as { product_name: string };
        createInventorySecurityAlert(db, {
          ruleCode: "AFTER_HOURS_REMOVAL",
          severity: "high",
          title: `After-hours stock issue: ${prod.product_name}`,
          description: `${fromMilliQty(qtyMilli)} units issued at ${hourEat}:00 EAT by ${req.currentUser!.full_name}.`,
          productId: b.product_id,
          locationId: b.inventory_location_id,
          actorUserId: req.currentUser!.id,
          varianceQty: fromMilliQty(qtyMilli),
          estimatedLossEtb: fromCents(result.costCents),
        });
      }

      db.exec("COMMIT");
      emitOwnerUpdate("inventory_changed", { product_id: b.product_id });
      res.status(201).json({
        message: "Stock issued via FEFO.",
        balance_after: fromMilliQty(result.balanceAfterMilli),
      });
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Stock issue failed." });
    }
  });

  router.post("/inventory/adjustments", requirePermissions("inventory.adjust"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as {
      product_id?: string;
      inventory_location_id?: string;
      adjustment_type?: string;
      quantity?: string;
      unit_cost?: string | null;
      notes?: string;
    };
    const qtyMilli = toMilliQty(b.quantity);
    if (!b.product_id || !b.inventory_location_id || qtyMilli <= 0) {
      res.status(422).json({ detail: "Product, location, and positive quantity are required." });
      return;
    }
    const adjType = String(b.adjustment_type || "Stock Adjustment Decrease");
    const isIncrease = adjType === "Opening Balance" || adjType === "Stock Adjustment Increase";
    const deltaMilli = isIncrease ? qtyMilli : -qtyMilli;

    db.exec("BEGIN IMMEDIATE");
    try {
      const result = applyInventoryDelta(db, {
        productId: b.product_id,
        locationId: b.inventory_location_id,
        deltaMilli,
        transactionType: adjType,
        unitCostCents: b.unit_cost ? toCents(b.unit_cost) : undefined,
        referenceType: "adjustment",
        notes: b.notes?.trim() || adjType,
        performedBy: req.currentUser!.id,
        useFefoBatch: !isIncrease,
      });

      const rule = db
        .prepare("SELECT threshold_value FROM inventory_security_rules WHERE rule_code = 'LARGE_STOCK_ADJUSTMENT' AND is_active = 1")
        .get() as { threshold_value: string } | undefined;
      const thresholdMilli = toMilliQty(rule?.threshold_value || "5.000");

      if (!isIncrease && qtyMilli >= thresholdMilli) {
        const prod = db.prepare("SELECT product_name FROM products WHERE id = ?").get(b.product_id) as { product_name: string };
        createInventorySecurityAlert(db, {
          ruleCode: "LARGE_STOCK_ADJUSTMENT",
          severity: "high",
          title: `Large ${adjType}: ${prod.product_name}`,
          description: `${fromMilliQty(qtyMilli)} units recorded by ${req.currentUser!.full_name}. Notes: ${b.notes || "None"}`,
          productId: b.product_id,
          locationId: b.inventory_location_id,
          actorUserId: req.currentUser!.id,
          varianceQty: fromMilliQty(qtyMilli),
          estimatedLossEtb: fromCents(result.costCents),
        });
      }

      db.exec("COMMIT");
      emitOwnerUpdate("inventory_changed", { product_id: b.product_id });
      res.status(201).json({
        message: "Stock adjustment recorded.",
        balance_after: fromMilliQty(result.balanceAfterMilli),
      });
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Adjustment failed." });
    }
  });

  // =========================================================================
  // STOCK REQUISITIONS (Kitchen/Counter -> Storekeeper Issue -> Receiver Confirm)
  // =========================================================================
  router.get("/inventory/requisitions", requirePermissions("inventory.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT r.*, fl.location_name as from_location_name, tl.location_name as to_location_name,
                u1.full_name as requested_by_name, u2.full_name as approved_by_name,
                u3.full_name as issued_by_name, u4.full_name as received_by_name
         FROM stock_requisitions r
         JOIN inventory_locations fl ON fl.id = r.from_location_id
         JOIN inventory_locations tl ON tl.id = r.to_location_id
         LEFT JOIN users u1 ON u1.id = r.requested_by
         LEFT JOIN users u2 ON u2.id = r.approved_by
         LEFT JOIN users u3 ON u3.id = r.issued_by
         LEFT JOIN users u4 ON u4.id = r.received_by
         ORDER BY r.created_at DESC LIMIT 100`
      )
      .all() as Array<any>;

    const out = rows.map((r) => {
      const items = db
        .prepare(
          `SELECT ri.*, p.product_code, p.product_name, u.abbreviation as unit_abbreviation
           FROM stock_requisition_items ri
           JOIN products p ON p.id = ri.product_id
           JOIN units_of_measure u ON u.id = ri.unit_id
           WHERE ri.requisition_id = ?`
        )
        .all(r.id);
      return { ...r, items };
    });
    res.json(out);
  });

  router.post("/inventory/requisitions", requirePermissions("inventory.requisitions.create"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const items = Array.isArray(b.items) ? b.items : [];
    if (!b.from_location_id || !b.to_location_id || b.from_location_id === b.to_location_id || items.length === 0) {
      res.status(422).json({ detail: "Different source/destination locations and at least one item are required." });
      return;
    }
    const id = crypto.randomUUID();
    const reqNum = nextDocNumber(db, "stock_requisitions", "requisition_number", "SRQ-");
    const now = utcNowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO stock_requisitions (
          id, requisition_number, from_location_id, to_location_id, department_name, purpose,
          status, requested_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?)`
      ).run(id, reqNum, b.from_location_id, b.to_location_id, b.department_name || null, b.purpose || null, req.currentUser!.id, now, now);

      const ins = db.prepare(
        "INSERT INTO stock_requisition_items (id, requisition_id, product_id, requested_quantity, unit_id) VALUES (?, ?, ?, ?, ?)"
      );
      for (const it of items) {
        const prod = db.prepare("SELECT unit_id FROM products WHERE id = ?").get(it.product_id) as { unit_id: string } | undefined;
        ins.run(crypto.randomUUID(), id, it.product_id, fromMilliQty(Math.max(1, toMilliQty(it.requested_quantity || it.quantity))), it.unit_id || prod?.unit_id);
      }
      db.exec("COMMIT");
      res.status(201).json({ id, requisition_number: reqNum, status: "submitted" });
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Requisition failed." });
    }
  });

  router.post("/inventory/requisitions/:id/:action", requirePermissions("inventory.requisitions.approve"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const sr = db.prepare("SELECT * FROM stock_requisitions WHERE id = ?").get(req.params.id) as any;
    if (!sr) {
      res.status(404).json({ detail: "Stock requisition not found." });
      return;
    }
    const action = req.params.action;
    const now = utcNowIso();
    const items = db.prepare("SELECT * FROM stock_requisition_items WHERE requisition_id = ?").all(sr.id) as Array<any>;

    if (action === "approve" && sr.status === "submitted") {
      db.prepare("UPDATE stock_requisitions SET status = 'approved', approved_by = ?, updated_at = ? WHERE id = ?").run(req.currentUser!.id, now, sr.id);
      for (const it of items) {
        db.prepare("UPDATE stock_requisition_items SET approved_quantity = requested_quantity WHERE id = ?").run(it.id);
      }
      res.json({ id: sr.id, status: "approved" });
      return;
    }

    if (action === "issue" && (sr.status === "approved" || sr.status === "submitted")) {
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const it of items) {
          const qtyMilli = toMilliQty(it.approved_quantity || it.requested_quantity);
          applyInventoryDelta(db, {
            productId: it.product_id,
            locationId: sr.from_location_id,
            deltaMilli: -qtyMilli,
            transactionType: "Requisition Out",
            referenceType: "stock_requisition",
            referenceId: sr.id,
            notes: `Issued for ${sr.requisition_number}`,
            performedBy: req.currentUser!.id,
          });
          applyInventoryDelta(db, {
            productId: it.product_id,
            locationId: sr.to_location_id,
            deltaMilli: qtyMilli,
            transactionType: "Requisition In",
            referenceType: "stock_requisition",
            referenceId: sr.id,
            notes: `Received via ${sr.requisition_number}`,
            performedBy: req.currentUser!.id,
            useFefoBatch: false,
          });
          db.prepare("UPDATE stock_requisition_items SET issued_quantity = ?, received_quantity = ? WHERE id = ?").run(
            fromMilliQty(qtyMilli),
            fromMilliQty(qtyMilli),
            it.id
          );
        }
        db.prepare("UPDATE stock_requisitions SET status = 'issued', issued_by = ?, received_by = ?, updated_at = ? WHERE id = ?").run(
          req.currentUser!.id,
          req.currentUser!.id,
          now,
          sr.id
        );
        db.exec("COMMIT");
        emitOwnerUpdate("inventory_changed", { requisition_id: sr.id });
        res.json({ id: sr.id, status: "issued" });
      } catch (err) {
        db.exec("ROLLBACK");
        res.status(400).json({ detail: err instanceof Error ? err.message : "Issue failed." });
      }
      return;
    }

    res.status(400).json({ detail: `Invalid requisition transition from '${sr.status}' via '${action}'.` });
  });

  // =========================================================================
  // INTER-LOCATION TRANSFERS
  // =========================================================================
  router.get("/inventory/transfers", requirePermissions("inventory.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT t.*, sl.location_name as source_location_name, dl.location_name as destination_location_name
         FROM inventory_transfers t
         JOIN inventory_locations sl ON sl.id = t.source_location_id
         JOIN inventory_locations dl ON dl.id = t.destination_location_id
         ORDER BY t.created_at DESC LIMIT 100`
      )
      .all() as Array<any>;

    const out = rows.map((tr) => {
      const items = db
        .prepare(
          `SELECT ti.*, p.product_code, p.product_name, u.abbreviation as unit_abbreviation
           FROM inventory_transfer_items ti
           JOIN products p ON p.id = ti.product_id
           JOIN units_of_measure u ON u.id = ti.unit_id
           WHERE ti.transfer_id = ?`
        )
        .all(tr.id);
      return { ...tr, items };
    });
    res.json(out);
  });

  router.post("/inventory/transfers", requirePermissions("inventory.transfer"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const items = Array.isArray(b.items) ? b.items : [];
    if (!b.source_location_id || !b.destination_location_id || b.source_location_id === b.destination_location_id || items.length === 0) {
      res.status(422).json({ detail: "Distinct source & destination locations and at least one item are required." });
      return;
    }
    const id = crypto.randomUUID();
    const trNum = nextDocNumber(db, "inventory_transfers", "transfer_number", "TRF-");
    const now = utcNowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        "INSERT INTO inventory_transfers (id, transfer_number, source_location_id, destination_location_id, status, notes, requested_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'submitted', ?, ?, ?, ?)"
      ).run(id, trNum, b.source_location_id, b.destination_location_id, b.notes?.trim() || null, req.currentUser!.id, now, now);

      const ins = db.prepare(
        "INSERT INTO inventory_transfer_items (id, transfer_id, product_id, quantity, unit_id) VALUES (?, ?, ?, ?, ?)"
      );
      for (const it of items) {
        const prod = db.prepare("SELECT unit_id FROM products WHERE id = ?").get(it.product_id) as { unit_id: string } | undefined;
        ins.run(crypto.randomUUID(), id, it.product_id, fromMilliQty(Math.max(1, toMilliQty(it.quantity))), it.unit_id || prod?.unit_id);
      }
      db.exec("COMMIT");
      res.status(201).json({ id, transfer_number: trNum, status: "submitted" });
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Transfer request failed." });
    }
  });

  router.post("/inventory/transfers/:id/:action", requirePermissions("inventory.transfer"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const tr = db.prepare("SELECT * FROM inventory_transfers WHERE id = ?").get(req.params.id) as any;
    if (!tr) {
      res.status(404).json({ detail: "Transfer not found." });
      return;
    }
    const now = utcNowIso();
    if (req.params.action === "approve" && tr.status === "submitted") {
      db.prepare("UPDATE inventory_transfers SET status = 'approved', approved_by = ?, updated_at = ? WHERE id = ?").run(req.currentUser!.id, now, tr.id);
      res.json({ id: tr.id, status: "approved" });
      return;
    }
    if (req.params.action === "complete" && tr.status === "approved") {
      const items = db.prepare("SELECT * FROM inventory_transfer_items WHERE transfer_id = ?").all(tr.id) as Array<any>;
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const it of items) {
          const dispatchMilli = toMilliQty(it.quantity);
          const receivedMilli = req.body?.received_quantities?.[it.id] !== undefined
            ? toMilliQty(req.body.received_quantities[it.id])
            : dispatchMilli;
          applyInventoryDelta(db, {
            productId: it.product_id,
            locationId: tr.source_location_id,
            deltaMilli: -dispatchMilli,
            transactionType: "Transfer Out",
            referenceType: "inventory_transfer",
            referenceId: tr.id,
            notes: `Dispatched ${tr.transfer_number}`,
            performedBy: req.currentUser!.id,
          });
          applyInventoryDelta(db, {
            productId: it.product_id,
            locationId: tr.destination_location_id,
            deltaMilli: receivedMilli,
            transactionType: "Transfer In",
            referenceType: "inventory_transfer",
            referenceId: tr.id,
            notes: `Received ${tr.transfer_number}`,
            performedBy: req.currentUser!.id,
            useFefoBatch: false,
          });
          db.prepare("UPDATE inventory_transfer_items SET received_quantity = ? WHERE id = ?").run(fromMilliQty(receivedMilli), it.id);

          if (receivedMilli < dispatchMilli) {
            const diffMilli = dispatchMilli - receivedMilli;
            const prod = db.prepare("SELECT product_name, weighted_avg_cost FROM products WHERE id = ?").get(it.product_id) as any;
            const lossCents = Math.round((diffMilli / 1000) * toCents(prod?.weighted_avg_cost || 0));
            createInventorySecurityAlert(db, {
              ruleCode: "TRANSFER_RECEIPT_SHORTAGE",
              severity: "high",
              title: `Transfer shortage on ${tr.transfer_number}: ${prod?.product_name}`,
              description: `Dispatched ${fromMilliQty(dispatchMilli)} but destination confirmed ${fromMilliQty(receivedMilli)} (short ${fromMilliQty(diffMilli)}).`,
              productId: it.product_id,
              locationId: tr.destination_location_id,
              actorUserId: req.currentUser!.id,
              varianceQty: fromMilliQty(diffMilli),
              estimatedLossEtb: fromCents(lossCents),
            });
          }
        }
        db.prepare("UPDATE inventory_transfers SET status = 'completed', completed_by = ?, updated_at = ? WHERE id = ?").run(req.currentUser!.id, now, tr.id);
        db.exec("COMMIT");
        emitOwnerUpdate("inventory_changed", { transfer_id: tr.id });
        res.json({ id: tr.id, status: "completed" });
      } catch (err) {
        db.exec("ROLLBACK");
        res.status(400).json({ detail: err instanceof Error ? err.message : "Transfer completion failed." });
      }
      return;
    }
    res.status(400).json({ detail: `Cannot perform '${req.params.action}' on transfer in status '${tr.status}'.` });
  });

  // =========================================================================
  // PHYSICAL & BLIND STOCK COUNTS
  // =========================================================================
  router.get("/inventory/stock-counts", requirePermissions("inventory.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const canApprove = req.currentUser!.is_super_admin || req.currentPermissions?.has("inventory.approve_adjustments");
    const counts = db
      .prepare(
        `SELECT sc.*, l.location_name
         FROM stock_counts sc
         JOIN inventory_locations l ON l.id = sc.inventory_location_id
         ORDER BY sc.created_at DESC LIMIT 100`
      )
      .all() as Array<any>;

    const out = counts.map((sc) => {
      const items = db
        .prepare(
          `SELECT sci.*, p.product_code, p.product_name
           FROM stock_count_items sci
           JOIN products p ON p.id = sci.product_id
           WHERE sci.stock_count_id = ?`
        )
        .all(sc.id) as Array<any>;

      const hideSys = Boolean(sc.is_blind_count) && sc.status === "draft" && !canApprove;
      return {
        ...sc,
        is_blind_count: Boolean(sc.is_blind_count),
        items: items.map((it) => ({
          ...it,
          system_quantity: hideSys ? "BLIND" : it.system_quantity,
          variance_quantity: hideSys ? "BLIND" : it.variance_quantity,
        })),
      };
    });
    res.json(out);
  });

  router.post("/inventory/stock-counts", requirePermissions("inventory.count"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const items = Array.isArray(b.items) ? b.items : [];
    if (!b.inventory_location_id || items.length === 0) {
      res.status(422).json({ detail: "Inventory location and counted items are required." });
      return;
    }
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "stock_counts", "count_number", "CNT-");
    const now = utcNowIso();
    const isBlind = b.is_blind_count === false ? 0 : 1;

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO stock_counts (
          id, count_number, inventory_location_id, status, is_blind_count, count_date, notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`
      ).run(id, num, b.inventory_location_id, isBlind, b.count_date || addisDateNow(), b.notes?.trim() || null, req.currentUser!.id, now, now);

      const ins = db.prepare(
        "INSERT INTO stock_count_items (id, stock_count_id, product_id, system_quantity, counted_quantity, variance_quantity, notes) VALUES (?, ?, ?, ?, ?, ?, ?)"
      );
      for (const it of items) {
        const bal = db
          .prepare("SELECT quantity FROM inventory_balances WHERE product_id = ? AND inventory_location_id = ?")
          .get(it.product_id, b.inventory_location_id) as { quantity: string } | undefined;
        const sysMilli = bal ? toMilliQty(bal.quantity) : 0;
        const cntMilli = Math.max(0, toMilliQty(it.counted_quantity));
        const varMilli = cntMilli - sysMilli;
        ins.run(crypto.randomUUID(), id, it.product_id, fromMilliQty(sysMilli), fromMilliQty(cntMilli), fromMilliQty(varMilli), it.notes || null);
      }
      db.exec("COMMIT");
      res.status(201).json({ id, count_number: num, status: "draft" });
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Stock count creation failed." });
    }
  });

  router.post("/inventory/stock-counts/:id/:action", requirePermissions("inventory.count"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const sc = db.prepare("SELECT * FROM stock_counts WHERE id = ?").get(req.params.id) as any;
    if (!sc) {
      res.status(404).json({ detail: "Stock count not found." });
      return;
    }
    const action = req.params.action;
    const now = utcNowIso();

    if (action === "submit" && sc.status === "draft") {
      db.prepare("UPDATE stock_counts SET status = 'submitted', updated_at = ? WHERE id = ?").run(now, sc.id);
      const items = db.prepare("SELECT * FROM stock_count_items WHERE stock_count_id = ?").all(sc.id) as Array<any>;
      const rule = db
        .prepare("SELECT threshold_value FROM inventory_security_rules WHERE rule_code = 'HIGH_STOCK_COUNT_VARIANCE' AND is_active = 1")
        .get() as { threshold_value: string } | undefined;
      const threshMilli = toMilliQty(rule?.threshold_value || "2.000");

      for (const it of items) {
        const varMilli = toMilliQty(it.variance_quantity);
        if (varMilli < 0 && Math.abs(varMilli) >= threshMilli) {
          const prod = db.prepare("SELECT product_name, weighted_avg_cost FROM products WHERE id = ?").get(it.product_id) as any;
          const lossCents = Math.round((Math.abs(varMilli) / 1000) * toCents(prod?.weighted_avg_cost || 0));
          createInventorySecurityAlert(db, {
            ruleCode: "HIGH_STOCK_COUNT_VARIANCE",
            severity: "critical",
            title: `Missing stock variance on ${sc.count_number}: ${prod?.product_name}`,
            description: `System expected ${it.system_quantity} vs physical count ${it.counted_quantity} (Variance: ${it.variance_quantity}).`,
            productId: it.product_id,
            locationId: sc.inventory_location_id,
            actorUserId: sc.created_by,
            varianceQty: it.variance_quantity,
            estimatedLossEtb: fromCents(lossCents),
          });
        }
      }
      res.json({ id: sc.id, status: "submitted" });
      return;
    }

    if (action === "approve" && sc.status === "submitted") {
      if (!req.currentUser!.is_super_admin && !req.currentPermissions?.has("inventory.approve_adjustments")) {
        res.status(403).json({ detail: "Permission 'inventory.approve_adjustments' required." });
        return;
      }
      const segErr = assertSegregation(req.currentUser!.id, sc.created_by, "approve your own stock count");
      if (segErr && !req.currentUser!.is_super_admin) {
        res.status(403).json({ detail: segErr });
        return;
      }
      db.prepare("UPDATE stock_counts SET status = 'approved', approved_by = ?, updated_at = ? WHERE id = ?").run(req.currentUser!.id, now, sc.id);
      res.json({ id: sc.id, status: "approved" });
      return;
    }

    if (action === "complete" && sc.status === "approved") {
      if (!req.currentUser!.is_super_admin && !req.currentPermissions?.has("inventory.approve_adjustments")) {
        res.status(403).json({ detail: "Permission 'inventory.approve_adjustments' required." });
        return;
      }
      const items = db.prepare("SELECT * FROM stock_count_items WHERE stock_count_id = ?").all(sc.id) as Array<any>;
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const it of items) {
          const varMilli = toMilliQty(it.variance_quantity);
          if (varMilli !== 0) {
            applyInventoryDelta(db, {
              productId: it.product_id,
              locationId: sc.inventory_location_id,
              deltaMilli: varMilli,
              transactionType: varMilli > 0 ? "Stock Count Gain" : "Stock Count Shortage",
              referenceType: "stock_count",
              referenceId: sc.id,
              notes: `Posted variance from ${sc.count_number}`,
              performedBy: req.currentUser!.id,
              allowNegative: true,
              useFefoBatch: varMilli < 0,
            });
          }
        }
        db.prepare("UPDATE stock_counts SET status = 'completed', completed_by = ?, updated_at = ? WHERE id = ?").run(req.currentUser!.id, now, sc.id);
        db.exec("COMMIT");
        emitOwnerUpdate("inventory_changed", { stock_count_id: sc.id });
        res.json({ id: sc.id, status: "completed" });
      } catch (err) {
        db.exec("ROLLBACK");
        res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to post variances." });
      }
      return;
    }

    res.status(400).json({ detail: `Cannot perform '${action}' on stock count in status '${sc.status}'.` });
  });

  // =========================================================================
  // INVENTORY SECURITY RULES & DISCREPANCY ALERTS
  // =========================================================================
  router.get("/inventory/security/rules", requirePermissions("inventory.security.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(db.prepare("SELECT * FROM inventory_security_rules ORDER BY rule_code ASC").all());
  });

  router.put("/inventory/security/rules/:id", requirePermissions("inventory.security.investigate"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { threshold_value?: string; is_active?: boolean; severity?: string };
    db.prepare(
      "UPDATE inventory_security_rules SET threshold_value = COALESCE(?, threshold_value), is_active = COALESCE(?, is_active), severity = COALESCE(?, severity), updated_at = ? WHERE id = ?"
    ).run(
      b.threshold_value ? String(b.threshold_value) : null,
      b.is_active !== undefined ? (b.is_active ? 1 : 0) : null,
      b.severity || null,
      utcNowIso(),
      req.params.id
    );
    res.json(db.prepare("SELECT * FROM inventory_security_rules WHERE id = ?").get(req.params.id));
  });

  router.get("/inventory/security/alerts", requirePermissions("inventory.security.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT a.*, p.product_name, l.location_name, u.full_name as actor_name
         FROM inventory_security_alerts a
         LEFT JOIN products p ON p.id = a.product_id
         LEFT JOIN inventory_locations l ON l.id = a.location_id
         LEFT JOIN users u ON u.id = a.actor_user_id
         ORDER BY a.created_at DESC LIMIT 100`
      )
      .all();
    res.json(rows);
  });

  router.post("/inventory/security/alerts/:id/investigate", requirePermissions("inventory.security.investigate"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { status?: string; investigation_notes?: string; resolution_outcome?: string };
    const nextStatus = b.status || "under_review";
    const now = utcNowIso();
    db.prepare(
      `UPDATE inventory_security_alerts SET
        status = ?, investigation_notes = COALESCE(?, investigation_notes),
        resolution_outcome = COALESCE(?, resolution_outcome), investigated_by = ?,
        updated_at = ?, resolved_at = CASE WHEN ? IN ('resolved', 'false_positive') THEN ? ELSE resolved_at END
       WHERE id = ?`
    ).run(nextStatus, b.investigation_notes || null, b.resolution_outcome || null, req.currentUser!.id, now, nextStatus, now, req.params.id);
    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: req.currentUser!.role_name,
      action: "INVENTORY_SECURITY_ALERT_UPDATED",
      moduleName: "inventory_security",
      recordType: "inventory_security_alert",
      recordId: req.params.id,
      description: `Updated inventory security alert status to '${nextStatus}'.`,
    });
    res.json(db.prepare("SELECT * FROM inventory_security_alerts WHERE id = ?").get(req.params.id));
  });
}
