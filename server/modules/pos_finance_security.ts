import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import express, { type Response, type Router } from "express";
import { recordAuditLog, resolveUploadsDir } from "../db.ts";
import { verifyPassword } from "../security.ts";
import {
  addisDateNow,
  assertSegregation,
  type AuthedRequest,
  createSecurityAlertAndNotify,
  emitOwnerUpdate,
  fromCents,
  fromMilliQty,
  type ModuleDeps,
  nextDocNumber,
  parseMultipartSingleFile,
  saveValidatedUploadFile,
  toCents,
  toMilliQty,
  utcNowIso,
} from "./common.ts";
import { applyInventoryDelta } from "./inventory_security.ts";

const SAFE_EVIDENCE_RE = /^evd_[a-f0-9]{32}\.(png|jpg|webp|pdf)$/;

function checkDuplicateRevenueForPosSale(db: DatabaseSync, sale: any, cashierName: string): void {
  const now = utcNowIso();

  // Rule A: Exact same non-empty receipt_number or payment_reference
  if (sale.receipt_number && sale.receipt_number.trim()) {
    const dup = db
      .prepare(
        `SELECT id, transaction_reference, net_amount, created_at FROM pos_sales
         WHERE id <> ? AND status = 'completed' AND LOWER(receipt_number) = LOWER(?) LIMIT 1`
      )
      .get(sale.id, sale.receipt_number.trim()) as any;
    if (dup) {
      createDuplicateAlert(db, {
        ruleCode: "RULE_A_EXACT_RECEIPT",
        riskScore: 95,
        severity: "critical",
        title: `Duplicate receipt number '${sale.receipt_number}' detected`,
        explanation: `POS sale ${sale.transaction_reference} uses the exact receipt/payment reference already recorded on ${dup.transaction_reference}.`,
        a: { type: "pos_sale", id: sale.id, ref: sale.transaction_reference, amount: sale.net_amount, time: sale.created_at, actor: cashierName },
        b: { type: "pos_sale", id: dup.id, ref: dup.transaction_reference, amount: dup.net_amount, time: dup.created_at, actor: cashierName },
        now,
      });
      return;
    }
  }

  // Rule B & C: Check manual income entries with matching amount + date + method/reference
  const manuals = db
    .prepare(
      `SELECT m.*, u.full_name as actor_name
       FROM manual_income_entries m
       LEFT JOIN users u ON u.id = m.recorded_by
       WHERE m.status = 'active' AND m.business_date = ?`
    )
    .all(sale.business_date) as Array<any>;

  for (const m of manuals) {
    const sameRef =
      sale.receipt_number &&
      m.receipt_number &&
      sale.receipt_number.trim().toLowerCase() === m.receipt_number.trim().toLowerCase();
    const sameAmount = toCents(sale.net_amount) === toCents(m.amount);
    const sameMethod = sale.payment_method === m.payment_method;
    const withinMinutes = Math.abs(new Date(sale.created_at).getTime() - new Date(m.created_at).getTime()) <= 15 * 60 * 1000;

    if (sameRef || (sameAmount && sameMethod && withinMinutes)) {
      createDuplicateAlert(db, {
        ruleCode: sameRef ? "RULE_D_MANUAL_SYSTEM_REF" : "RULE_C_MANUAL_POS_OVERLAP",
        riskScore: sameRef ? 92 : 76,
        severity: sameRef ? "critical" : "high",
        title: `Possible POS vs Manual Income duplicate (${fromCents(toCents(sale.net_amount))} ETB)`,
        explanation: sameRef
          ? `POS sale ${sale.transaction_reference} and manual entry ${m.entry_number} share receipt reference '${sale.receipt_number}'.`
          : `POS sale ${sale.transaction_reference} and manual entry ${m.entry_number} match amount (${sale.net_amount} ETB), payment method (${sale.payment_method}), and time window (<15 min).`,
        a: { type: "pos_sale", id: sale.id, ref: sale.transaction_reference, amount: sale.net_amount, time: sale.created_at, actor: cashierName },
        b: { type: "manual_income", id: m.id, ref: m.entry_number, amount: m.amount, time: m.created_at, actor: m.actor_name },
        now,
      });
    }
  }

  // Rule B: Same cashier + same payment method + exact same amount + within 2 minutes + identical line count (never flag on amount alone)
  const nearSales = db
    .prepare(
      `SELECT s.*, (SELECT COUNT(*) FROM pos_sale_items i WHERE i.sale_id = s.id) as item_cnt
       FROM pos_sales s
       WHERE s.id <> ? AND s.cashier_id = ? AND s.business_date = ? AND s.status = 'completed'
         AND s.payment_method = ? AND s.net_amount = ?
       ORDER BY s.created_at DESC LIMIT 5`
    )
    .all(sale.id, sale.cashier_id, sale.business_date, sale.payment_method, sale.net_amount) as Array<any>;
  const saleItemCnt = (
    db.prepare("SELECT COUNT(*) as c FROM pos_sale_items WHERE sale_id = ?").get(sale.id) as { c: number }
  ).c;

  for (const prev of nearSales) {
    const diffMs = Math.abs(new Date(sale.created_at).getTime() - new Date(prev.created_at).getTime());
    if (diffMs <= 2 * 60 * 1000 && prev.item_cnt === saleItemCnt) {
      createDuplicateAlert(db, {
        ruleCode: "RULE_B_RAPID_REPEAT_SALE",
        riskScore: 68,
        severity: "medium",
        title: `Rapid identical repeat sale (${sale.net_amount} ETB) by ${cashierName}`,
        explanation: `Two ${sale.payment_method} sales (${prev.transaction_reference} and ${sale.transaction_reference}) with identical ${saleItemCnt} line(s) and total ${sale.net_amount} ETB occurred within ${Math.round(diffMs / 1000)}s.`,
        a: { type: "pos_sale", id: sale.id, ref: sale.transaction_reference, amount: sale.net_amount, time: sale.created_at, actor: cashierName },
        b: { type: "pos_sale", id: prev.id, ref: prev.transaction_reference, amount: prev.net_amount, time: prev.created_at, actor: cashierName },
        now,
      });
      break;
    }
  }
}

function createDuplicateAlert(
  db: DatabaseSync,
  params: {
    ruleCode: string;
    riskScore: number;
    severity: "low" | "medium" | "high" | "critical";
    title: string;
    explanation: string;
    a: { type: string; id: string; ref: string; amount: string; time: string; actor?: string | null };
    b: { type: string; id: string; ref: string; amount: string; time: string; actor?: string | null };
    now: string;
  }
): void {
  const id = crypto.randomUUID();
  const num = nextDocNumber(db, "duplicate_revenue_alerts", "alert_number", "DUP-");
  db.prepare(
    `INSERT INTO duplicate_revenue_alerts (
      id, alert_number, rule_code, risk_score, severity, title, explanation,
      record_a_type, record_a_id, record_a_ref, record_a_amount, record_a_time, record_a_actor,
      record_b_type, record_b_id, record_b_ref, record_b_amount, record_b_time, record_b_actor,
      status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NEW', ?, ?)`
  ).run(
    id,
    num,
    params.ruleCode,
    params.riskScore,
    params.severity,
    params.title,
    params.explanation,
    params.a.type,
    params.a.id,
    params.a.ref,
    params.a.amount,
    params.a.time,
    params.a.actor || null,
    params.b.type,
    params.b.id,
    params.b.ref,
    params.b.amount,
    params.b.time,
    params.b.actor || null,
    params.now,
    params.now
  );

  createSecurityAlertAndNotify(db, {
    category: "duplicate_revenue",
    severity: params.severity,
    title: `[${num}] ${params.title}`,
    description: params.explanation,
    relatedSaleId: params.a.id,
    amountEtb: params.a.amount,
    moduleName: "duplicate_revenue",
  });
}

export function mountPosFinanceSecurityModule(router: Router, deps: ModuleDeps): void {
  const { getDatabase, requireAuth, requirePermissions } = deps;

  // =========================================================================
  // CASHIER SHIFTS & CASH RECONCILIATION
  // =========================================================================
  router.get("/pos/shifts", requirePermissions("pos.sales.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT s.*, u.full_name as cashier_name
         FROM cashier_shifts s
         JOIN users u ON u.id = s.cashier_id
         ORDER BY s.opened_at DESC LIMIT 100`
      )
      .all();
    res.json(rows);
  });

  router.post("/pos/shifts/open", requirePermissions("pos.shifts.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { opening_cash?: string; device_id?: string | null };
    const existingOpen = db
      .prepare("SELECT id, shift_number FROM cashier_shifts WHERE cashier_id = ? AND status = 'open' LIMIT 1")
      .get(req.currentUser!.id) as { id: string; shift_number: string } | undefined;
    if (existingOpen) {
      res.status(409).json({ detail: `You already have an open shift (${existingOpen.shift_number}). Close and reconcile it first.` });
      return;
    }

    const id = crypto.randomUUID();
    const shiftNum = nextDocNumber(db, "cashier_shifts", "shift_number", "SHF-");
    const openCash = fromCents(Math.max(0, toCents(b.opening_cash || 0)));
    const now = utcNowIso();
    const bDate = addisDateNow();

    db.prepare(
      `INSERT INTO cashier_shifts (id, shift_number, cashier_id, device_id, business_date, opened_at, opening_cash, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open')`
    ).run(id, shiftNum, req.currentUser!.id, b.device_id || "WEB-POS-01", bDate, now, openCash);

    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: req.currentUser!.role_name,
      action: "CASHIER_SHIFT_OPENED",
      moduleName: "pos",
      recordType: "cashier_shift",
      recordId: id,
      description: `Opened cashier shift ${shiftNum} with opening float ${openCash} ETB.`,
    });
    emitOwnerUpdate("shift_opened", { shift_id: id, shift_number: shiftNum });
    res.status(201).json({
      id,
      shift_number: shiftNum,
      cashier_id: req.currentUser!.id,
      cashier_name: req.currentUser!.full_name,
      device_id: b.device_id || "WEB-POS-01",
      business_date: bDate,
      opened_at: now,
      closed_at: null,
      opening_cash: openCash,
      status: "open",
    });
  });

  router.get("/pos/shifts/:id/cash-movements", requirePermissions("pos.sales.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT m.*, u.full_name as performed_by_name
           FROM cash_movements m LEFT JOIN users u ON u.id = m.performed_by
           WHERE m.shift_id = ? ORDER BY m.created_at DESC`
        )
        .all(req.params.id)
    );
  });

  router.post("/pos/shifts/:id/cash-movements", requirePermissions("pos.shifts.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const shift = db.prepare("SELECT * FROM cashier_shifts WHERE id = ?").get(req.params.id) as any;
    if (!shift || shift.status !== "open") {
      res.status(400).json({ detail: "Cash movements can only be posted to an open shift." });
      return;
    }
    const b = (req.body || {}) as { movement_type?: string; amount?: string; reason?: string };
    const amtCents = toCents(b.amount);
    if (amtCents <= 0 || !String(b.reason || "").trim()) {
      res.status(422).json({ detail: "Positive amount and reason are required." });
      return;
    }
    const mType = b.movement_type || "cash_drop";
    if (!["cash_inflow", "cash_drop", "cash_payout"].includes(mType)) {
      res.status(422).json({ detail: "Movement type must be cash_inflow, cash_drop, or cash_payout." });
      return;
    }
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "cash_movements", "movement_number", "CM-");
    db.prepare(
      "INSERT INTO cash_movements (id, movement_number, shift_id, movement_type, amount, reason, performed_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(id, num, shift.id, mType, fromCents(amtCents), String(b.reason).trim(), req.currentUser!.id, utcNowIso());
    res.status(201).json(db.prepare("SELECT * FROM cash_movements WHERE id = ?").get(id));
  });

  router.post("/pos/shifts/:id/reconcile", requirePermissions("pos.shifts.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const shift = db.prepare("SELECT * FROM cashier_shifts WHERE id = ?").get(req.params.id) as any;
    if (!shift) {
      res.status(404).json({ detail: "Cashier shift not found." });
      return;
    }
    if (shift.status !== "open") {
      res.status(409).json({ detail: "Shift is already closed and reconciled." });
      return;
    }

    const b = (req.body || {}) as {
      actual_counted_cash?: string;
      denomination_breakdown?: Record<string, number>;
      notes?: string;
    };
    let countedCents = toCents(b.actual_counted_cash);
    if (b.denomination_breakdown && Object.keys(b.denomination_breakdown).length > 0 && countedCents <= 0) {
      countedCents = Object.entries(b.denomination_breakdown).reduce(
        (acc, [denom, qty]) => acc + Math.round(Number(denom) * 100) * Math.max(0, Number(qty || 0)),
        0
      );
    }
    if (countedCents < 0) {
      res.status(422).json({ detail: "Counted cash cannot be negative." });
      return;
    }

    // Expected Cash Engine (STRICTLY isolates cash; excludes card/digital/bank/staff_meal non-cash)
    const openCents = toCents(shift.opening_cash);
    const cashSalesCents = (
      db
        .prepare(
          `SELECT COALESCE(SUM(CAST(ROUND(CAST(net_amount AS REAL) * 100) AS INTEGER)), 0) as s
           FROM pos_sales WHERE shift_id = ? AND status = 'completed' AND payment_method = 'cash' AND transaction_kind = 'customer_sale'`
        )
        .get(shift.id) as { s: number }
    ).s;
    const cashRefundsCents = (
      db
        .prepare(
          `SELECT COALESCE(SUM(CAST(ROUND(CAST(refund_amount AS REAL) * 100) AS INTEGER)), 0) as s
           FROM sale_refunds WHERE shift_id = ? AND status = 'completed' AND payment_method = 'cash'`
        )
        .get(shift.id) as { s: number }
    ).s;
    const cashExpensesCents = (
      db
        .prepare(
          `SELECT COALESCE(SUM(CAST(ROUND(CAST(amount AS REAL) * 100) AS INTEGER)), 0) as s
           FROM expenses WHERE shift_id = ? AND status = 'approved' AND payment_method = 'cash'`
        )
        .get(shift.id) as { s: number }
    ).s;
    const transfersOutCents = (
      db
        .prepare(
          `SELECT COALESCE(SUM(CAST(ROUND(CAST(amount AS REAL) * 100) AS INTEGER)), 0) as s
           FROM cash_movements WHERE shift_id = ? AND movement_type IN ('cash_drop', 'cash_payout')`
        )
        .get(shift.id) as { s: number }
    ).s;
    const transfersInCents = (
      db
        .prepare(
          `SELECT COALESCE(SUM(CAST(ROUND(CAST(amount AS REAL) * 100) AS INTEGER)), 0) as s
           FROM cash_movements WHERE shift_id = ? AND movement_type = 'cash_inflow'`
        )
        .get(shift.id) as { s: number }
    ).s;

    const expectedCents = openCents + cashSalesCents + transfersInCents - cashRefundsCents - cashExpensesCents - transfersOutCents;
    const diffCents = countedCents - expectedCents;
    const shortageCents = diffCents < 0 ? -diffCents : 0;
    const overageCents = diffCents > 0 ? diffCents : 0;
    const status = shortageCents > 0 ? "CASH_SHORTAGE" : overageCents > 0 ? "CASH_OVERAGE" : "BALANCED";

    const recId = crypto.randomUUID();
    const recNum = nextDocNumber(db, "cash_reconciliations", "reconciliation_number", "REC-");
    const now = utcNowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE cashier_shifts SET status = 'closed', closed_at = ? WHERE id = ?").run(now, shift.id);
      db.prepare(
        `INSERT INTO cash_reconciliations (
          id, reconciliation_number, shift_id, cashier_id, opening_cash, total_cash_sales,
          cash_refunds, authorized_cash_expenses, cash_transfers_out, cash_transfers_in,
          expected_cash, actual_counted_cash, cash_shortage, cash_overage, discrepancy_amount,
          denomination_breakdown, status, notes, reconciled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        recId,
        recNum,
        shift.id,
        shift.cashier_id,
        fromCents(openCents),
        fromCents(cashSalesCents),
        fromCents(cashRefundsCents),
        fromCents(cashExpensesCents),
        fromCents(transfersOutCents),
        fromCents(transfersInCents),
        fromCents(expectedCents),
        fromCents(countedCents),
        fromCents(shortageCents),
        fromCents(overageCents),
        fromCents(Math.abs(diffCents)),
        b.denomination_breakdown ? JSON.stringify(b.denomination_breakdown) : null,
        status,
        b.notes?.trim() || null,
        now
      );

      const bdPolicy = db.prepare("SELECT cash_discrepancy_threshold_etb FROM business_day_settings LIMIT 1").get() as
        | { cash_discrepancy_threshold_etb: string }
        | undefined;
      const threshCents = toCents(bdPolicy?.cash_discrepancy_threshold_etb || "50.00");

      if (shortageCents > 0 || overageCents > 0) {
        const cashier = db.prepare("SELECT full_name FROM users WHERE id = ?").get(shift.cashier_id) as { full_name: string } | undefined;
        const sev = Math.abs(diffCents) >= threshCents ? "critical" : "high";
        createSecurityAlertAndNotify(db, {
          category: shortageCents > 0 ? "cash_shortage" : "cash_overage",
          severity: sev,
          title: `${shortageCents > 0 ? "Cash Shortage" : "Cash Overage"} on ${recNum} (${fromCents(Math.abs(diffCents))} ETB)`,
          description: `Shift ${shift.shift_number} (${cashier?.full_name || "Cashier"}): Expected ${fromCents(expectedCents)} ETB vs Counted ${fromCents(countedCents)} ETB.`,
          relatedUserId: shift.cashier_id,
          amountEtb: fromCents(Math.abs(diffCents)),
          moduleName: "finance",
        });
      }

      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Reconciliation failed." });
      return;
    }

    emitOwnerUpdate("shift_reconciled", { reconciliation_id: recId, status });
    const row = db
      .prepare(
        `SELECT r.*, u.full_name as cashier_name
         FROM cash_reconciliations r JOIN users u ON u.id = r.cashier_id WHERE r.id = ?`
      )
      .get(recId);
    res.status(201).json(row);
  });

  router.get("/finance/reconciliations", requirePermissions("pos.sales.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT r.*, u.full_name as cashier_name, vu.full_name as verified_by_name
         FROM cash_reconciliations r
         JOIN users u ON u.id = r.cashier_id
         LEFT JOIN users vu ON vu.id = r.verified_by
         ORDER BY r.reconciled_at DESC LIMIT 100`
      )
      .all();
    res.json(rows);
  });

  router.post("/finance/reconciliations/:id/verify", requirePermissions("finance.reconciliation.verify"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rec = db.prepare("SELECT * FROM cash_reconciliations WHERE id = ?").get(req.params.id) as any;
    if (!rec) {
      res.status(404).json({ detail: "Reconciliation record not found." });
      return;
    }
    const segErr = assertSegregation(req.currentUser!.id, rec.cashier_id, "verify your own cash reconciliation");
    if (segErr && !req.currentUser!.is_super_admin) {
      res.status(403).json({ detail: segErr });
      return;
    }
    const now = utcNowIso();
    db.prepare("UPDATE cash_reconciliations SET status = 'verified', verified_by = ?, verified_at = ? WHERE id = ?").run(
      req.currentUser!.id,
      now,
      rec.id
    );
    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: req.currentUser!.role_name,
      action: "CASH_RECONCILIATION_VERIFIED",
      moduleName: "finance",
      recordType: "cash_reconciliation",
      recordId: rec.id,
      description: `Independently verified cash reconciliation ${rec.reconciliation_number}.`,
    });
    res.json(db.prepare("SELECT * FROM cash_reconciliations WHERE id = ?").get(rec.id));
  });

  router.post("/finance/reconciliations/:id/reopen", requirePermissions("cash.reconcile.reopen"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rec = db.prepare("SELECT * FROM cash_reconciliations WHERE id = ?").get(req.params.id) as any;
    if (!rec) {
      res.status(404).json({ detail: "Reconciliation record not found." });
      return;
    }
    const reason = String((req.body as { reason?: string })?.reason || "").trim();
    if (reason.length < 5) {
      res.status(422).json({ detail: "A clear audit reason (min 5 characters) is required to reopen a reconciliation." });
      return;
    }
    db.prepare("UPDATE cash_reconciliations SET status = 'reopened', reopened_by = ?, reopen_reason = ? WHERE id = ?").run(
      req.currentUser!.id,
      reason,
      rec.id
    );
    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: req.currentUser!.role_name,
      action: "CASH_RECONCILIATION_REOPENED",
      moduleName: "finance",
      recordType: "cash_reconciliation",
      recordId: rec.id,
      reason,
      severity: "high",
      description: `Reopened cash reconciliation ${rec.reconciliation_number}: ${reason}`,
    });
    res.json(db.prepare("SELECT * FROM cash_reconciliations WHERE id = ?").get(rec.id));
  });

  router.get("/finance/expenses", requirePermissions("finance.expenses.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(db.prepare("SELECT * FROM expenses ORDER BY created_at DESC LIMIT 100").all());
  });

  router.post("/finance/expenses", requirePermissions("finance.expenses.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const amtCents = toCents(b.amount);
    if (!String(b.description || "").trim() || amtCents <= 0) {
      res.status(422).json({ detail: "Description and positive expense amount are required." });
      return;
    }
    const id = crypto.randomUUID();
    const expNum = nextDocNumber(db, "expenses", "expense_number", "EXP-");
    const now = utcNowIso();
    db.prepare(
      `INSERT INTO expenses (id, expense_number, category, description, amount, payment_method, shift_id, expense_date, status, recorded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?)`
    ).run(
      id,
      expNum,
      String(b.category || "Operations"),
      String(b.description).trim(),
      fromCents(amtCents),
      b.payment_method || "cash",
      b.shift_id || null,
      b.expense_date || addisDateNow(),
      req.currentUser!.id,
      now
    );
    emitOwnerUpdate("expense_recorded", { expense_id: id });
    res.status(201).json(db.prepare("SELECT * FROM expenses WHERE id = ?").get(id));
  });

  // =========================================================================
  // ATOMIC POS SALES, STOCK-OUT/EXPIRY BLOCKING, STAFF MEAL & DISCOUNTS
  // =========================================================================
  router.get("/pos/sales", requirePermissions("pos.sales.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const sales = db
      .prepare(
        `SELECT s.*, u.full_name as cashier_name
         FROM pos_sales s JOIN users u ON u.id = s.cashier_id
         ORDER BY s.created_at DESC LIMIT 150`
      )
      .all() as Array<any>;

    const out = sales.map((s) => ({
      ...s,
      idempotent_replay: false,
      items: db.prepare("SELECT * FROM pos_sale_items WHERE sale_id = ?").all(s.id),
    }));
    res.json(out);
  });

  router.post("/pos/sales", requirePermissions("pos.sales.create"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const idempKey = String(b.idempotency_key || "").trim() || `pos-${crypto.randomUUID()}`;

    // Idempotent replay check before mutating
    const replay = db
      .prepare("SELECT s.*, u.full_name as cashier_name FROM pos_sales s JOIN users u ON u.id = s.cashier_id WHERE s.idempotency_key = ?")
      .get(idempKey) as any;
    if (replay) {
      res.status(200).json({
        ...replay,
        idempotent_replay: true,
        items: db.prepare("SELECT * FROM pos_sale_items WHERE sale_id = ?").all(replay.id),
      });
      return;
    }

    const rawItems = Array.isArray(b.items) ? b.items : [];
    if (rawItems.length === 0) {
      res.status(422).json({ detail: "At least one item is required to complete a sale." });
      return;
    }

    const transactionKind = b.transaction_kind === "staff_meal" ? "staff_meal" : "customer_sale";
    const paymentMethod = transactionKind === "staff_meal" ? "staff_benefit" : String(b.payment_method || "cash");
    const overrideRequested = Boolean(b.override_availability);
    const overrideReason = String(b.override_reason || "").trim();

    if (overrideRequested) {
      const canOverride = req.currentUser!.is_super_admin || req.currentPermissions?.has("products.availability.override");
      if (!canOverride) {
        res.status(403).json({ detail: "You do not have permission ('products.availability.override') to sell blocked items." });
        return;
      }
      if (overrideReason.length < 4) {
        res.status(422).json({ detail: "A clear reason is required when overriding product availability." });
        return;
      }
    }

    const now = utcNowIso();
    const bDate = addisDateNow();
    const saleId = crypto.randomUUID();
    const txRef = nextDocNumber(db, "pos_sales", "transaction_reference", "POS-");

    db.exec("BEGIN IMMEDIATE");
    try {
      let grossCents = 0;
      const lineRecords: Array<{
        product: any;
        qtyMilli: number;
        unitPriceCents: number;
        unitCostCents: number;
        lineTotalCents: number;
      }> = [];

      const counterLoc =
        (db.prepare("SELECT id FROM inventory_locations WHERE location_name = 'Cafeteria Counter' LIMIT 1").get() as { id: string } | undefined) ||
        (db.prepare("SELECT id FROM inventory_locations LIMIT 1").get() as { id: string } | undefined);

      for (const reqItem of rawItems) {
        const qtyMilli = toMilliQty(reqItem.quantity);
        if (qtyMilli <= 0) throw new Error("Item quantity must be greater than zero.");
        const prod = db.prepare("SELECT * FROM products WHERE id = ?").get(reqItem.product_id) as any;
        if (!prod) throw new Error("One or more selected products no longer exist.");

        const blockedStatuses = new Set(["DISABLED", "ARCHIVED", "OUT_OF_STOCK", "TEMPORARILY_UNAVAILABLE", "PREPARATION_UNAVAILABLE"]);
        const isBlocked = !prod.is_active || !prod.is_available_for_service || blockedStatuses.has(prod.availability_status);

        if (isBlocked && !overrideRequested) {
          throw new Error(
            `Cannot sell '${prod.product_name}': status is ${prod.availability_status}${prod.unavailable_reason ? ` (${prod.unavailable_reason})` : ""}.`
          );
        }

        if (isBlocked && overrideRequested) {
          db.prepare(
            "INSERT INTO product_override_logs (id, product_id, sale_id, previous_status, override_reason, overridden_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
          ).run(crypto.randomUUID(), prod.id, saleId, prod.availability_status, overrideReason, req.currentUser!.id, now);
        }

        // Inventory / Recipe deduction (prevents oversell & blocks expired/quarantined batches)
        const recipe = db.prepare("SELECT * FROM recipes WHERE product_id = ? AND is_active = 1").get(prod.id) as any;
        if (recipe) {
          const ings = db.prepare("SELECT * FROM recipe_ingredients WHERE recipe_id = ?").all(recipe.id) as Array<any>;
          const yieldNum = Math.max(0.001, Number(recipe.yield_quantity || 1));
          for (const ing of ings) {
            const ingHasBal =
              (db.prepare("SELECT COUNT(*) as c FROM inventory_balances WHERE product_id = ?").get(ing.ingredient_product_id) as { c: number }).c > 0;
            if (!ingHasBal) continue;
            const reqPerUnit = Number(ing.quantity_required) * (1 + Number(ing.wastage_percentage || 0) / 100) / yieldNum;
            const deductMilli = Math.round((qtyMilli / 1000) * reqPerUnit * 1000);
            if (deductMilli > 0) {
              const balLoc = db
                .prepare("SELECT inventory_location_id FROM inventory_balances WHERE product_id = ? ORDER BY CAST(quantity AS REAL) DESC LIMIT 1")
                .get(ing.ingredient_product_id) as { inventory_location_id: string } | undefined;
              if (balLoc) {
                applyInventoryDelta(db, {
                  productId: ing.ingredient_product_id,
                  locationId: balLoc.inventory_location_id,
                  deltaMilli: -deductMilli,
                  transactionType: transactionKind === "staff_meal" ? "Staff Meal Recipe Sale" : "POS Recipe Deduction",
                  referenceType: "pos_sale",
                  referenceId: saleId,
                  notes: `POS ${txRef} (${prod.product_name})`,
                  performedBy: req.currentUser!.id,
                  allowNegative: overrideRequested,
                });
              }
            }
          }
        } else {
          const prodHasBal =
            (db.prepare("SELECT COUNT(*) as c FROM inventory_balances WHERE product_id = ?").get(prod.id) as { c: number }).c > 0;
          if (prodHasBal) {
            const balLoc =
              (counterLoc &&
              db.prepare("SELECT inventory_location_id FROM inventory_balances WHERE product_id = ? AND inventory_location_id = ?").get(prod.id, counterLoc.id)
                ? counterLoc
                : (db
                    .prepare("SELECT inventory_location_id as id FROM inventory_balances WHERE product_id = ? ORDER BY CAST(quantity AS REAL) DESC LIMIT 1")
                    .get(prod.id) as { id: string } | undefined));
            if (balLoc) {
              applyInventoryDelta(db, {
                productId: prod.id,
                locationId: balLoc.id,
                deltaMilli: -qtyMilli,
                transactionType: transactionKind === "staff_meal" ? "Staff Meal Issue" : "POS Sale",
                referenceType: "pos_sale",
                referenceId: saleId,
                notes: `POS ${txRef}`,
                performedBy: req.currentUser!.id,
                allowNegative: overrideRequested,
              });
            }
          }
        }

        const unitPriceCents = toCents(prod.selling_price);
        const unitCostCents = toCents(prod.weighted_avg_cost || prod.purchase_price);
        const lineTotalCents = Math.round((qtyMilli / 1000) * unitPriceCents);
        grossCents += lineTotalCents;
        lineRecords.push({
          product: prod,
          qtyMilli,
          unitPriceCents,
          unitCostCents,
          lineTotalCents,
        });
      }

      // Discount policy enforcement
      let discountCents = Math.min(grossCents, Math.max(0, toCents(b.discount_amount || 0)));
      if (transactionKind === "staff_meal") {
        discountCents = 0;
      }
      const discPct = grossCents > 0 ? (discountCents / grossCents) * 100 : 0;
      let supApprovedBy: string | null = null;

      if (discountCents > 0) {
        const dp = db.prepare("SELECT * FROM discount_policies LIMIT 1").get() as any;
        const maxAmtCents = toCents(dp?.max_discount_amount || "200.00");
        const maxPct = Number(dp?.max_discount_percent || "10.00");
        const needsSup = discountCents > maxAmtCents || discPct > maxPct;
        const canSelfOverride = req.currentUser!.is_super_admin || req.currentPermissions?.has("pos.discounts.override");

        if (needsSup && !canSelfOverride) {
          const supUser = String(b.supervisor_username || "").trim();
          const supPass = String(b.supervisor_password || "");
          if (!supUser || !supPass) {
            throw new Error(
              `Discount (${fromCents(discountCents)} ETB / ${discPct.toFixed(1)}%) exceeds policy limit (${dp.max_discount_amount} ETB / ${maxPct}%). Supervisor credentials required.`
            );
          }
          const supRow = db
            .prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND is_active = 1")
            .get(supUser) as any;
          if (!supRow || !verifyPassword(supPass, supRow.password_hash)) {
            throw new Error("Invalid supervisor approval credentials for discount override.");
          }
          supApprovedBy = supRow.id;
        }
      }

      const netCents = Math.max(0, grossCents - discountCents);

      db.prepare(
        `INSERT INTO pos_sales (
          id, transaction_reference, idempotency_key, shift_id, cashier_id, business_date,
          device_id, sale_channel, transaction_kind, receipt_number, payment_method, payment_status,
          status, gross_amount, discount_amount, discount_percent, net_amount, refunded_amount,
          discount_reason, supervisor_approved_by, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', 'completed', ?, ?, ?, ?, '0.00', ?, ?, ?, ?)`
      ).run(
        saleId,
        txRef,
        idempKey,
        b.shift_id || null,
        req.currentUser!.id,
        bDate,
        b.device_id || "WEB-POS-01",
        b.sale_channel || "pos",
        transactionKind,
        b.receipt_number?.trim() || null,
        paymentMethod,
        fromCents(grossCents),
        fromCents(discountCents),
        discPct.toFixed(2),
        fromCents(netCents),
        b.discount_reason?.trim() || null,
        supApprovedBy,
        b.notes?.trim() || null,
        now
      );

      const insLine = db.prepare(
        `INSERT INTO pos_sale_items (id, sale_id, product_id, product_name, quantity, unit_price, unit_cost, line_discount, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?, '0.00', ?)`
      );
      for (const lr of lineRecords) {
        insLine.run(
          crypto.randomUUID(),
          saleId,
          lr.product.id,
          lr.product.product_name,
          fromMilliQty(lr.qtyMilli),
          fromCents(lr.unitPriceCents),
          fromCents(lr.unitCostCents),
          fromCents(lr.lineTotalCents)
        );
      }

      if (transactionKind === "staff_meal") {
        const staffEmpId = b.staff_employee_id || null;
        const summary = lineRecords.map((l) => `${l.product.product_name} x${fromMilliQty(l.qtyMilli)}`).join(", ");
        db.prepare(
          `INSERT INTO staff_meals (id, meal_number, sale_id, employee_id, staff_user_id, meal_date, meal_value_etb, items_summary, recorded_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          nextDocNumber(db, "staff_meals", "meal_number", "SML-"),
          saleId,
          staffEmpId,
          b.staff_user_id || req.currentUser!.id,
          bDate,
          fromCents(netCents),
          summary,
          req.currentUser!.id,
          now
        );
      }

      // Check large transaction security threshold
      const bd = db.prepare("SELECT large_transaction_alert_etb FROM business_day_settings LIMIT 1").get() as
        | { large_transaction_alert_etb: string }
        | undefined;
      if (netCents >= toCents(bd?.large_transaction_alert_etb || "5000.00")) {
        createSecurityAlertAndNotify(db, {
          category: "large_transaction",
          severity: "medium",
          title: `Large POS transaction ${txRef} (${fromCents(netCents)} ETB)`,
          description: `Processed by ${req.currentUser!.full_name} via ${paymentMethod}.`,
          relatedSaleId: saleId,
          relatedUserId: req.currentUser!.id,
          amountEtb: fromCents(netCents),
          moduleName: "pos",
        });
      }

      const savedSale = db.prepare("SELECT * FROM pos_sales WHERE id = ?").get(saleId) as any;
      checkDuplicateRevenueForPosSale(db, savedSale, req.currentUser!.full_name);

      db.exec("COMMIT");
      emitOwnerUpdate("pos_sale_completed", { sale_id: saleId, net_amount: fromCents(netCents) });
      res.status(201).json({
        ...savedSale,
        cashier_name: req.currentUser!.full_name,
        idempotent_replay: false,
        items: db.prepare("SELECT * FROM pos_sale_items WHERE sale_id = ?").all(saleId),
      });
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "POS sale failed." });
    }
  });

  // =========================================================================
  // SALE CANCELLATIONS / VOIDS & REFUNDS (NON-DESTRUCTIVE + FRAUD DETECTION)
  // =========================================================================
  router.get("/pos/cancellations", requirePermissions("pos.sales.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT c.*, u.full_name as requester_name
           FROM sale_cancellations c LEFT JOIN users u ON u.id = c.requested_by
           ORDER BY c.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/pos/sales/:id/cancel", requirePermissions("pos.cancellations.request"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const sale = db.prepare("SELECT * FROM pos_sales WHERE id = ?").get(req.params.id) as any;
    if (!sale) {
      res.status(404).json({ detail: "POS sale not found." });
      return;
    }
    if (sale.status !== "completed") {
      res.status(400).json({ detail: `Cannot cancel sale in status '${sale.status}'.` });
      return;
    }
    const b = (req.body || {}) as { reason?: string; cancellation_type?: string; direct_execute?: boolean };
    const reason = String(b.reason || "").trim();
    if (reason.length < 3) {
      res.status(422).json({ detail: "Cancellation/void reason is required." });
      return;
    }

    const canApprove = req.currentUser!.is_super_admin || req.currentPermissions?.has("pos.cancellations.approve");
    const direct = Boolean(b.direct_execute && canApprove);
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "sale_cancellations", "cancellation_number", "VOID-");
    const now = utcNowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO sale_cancellations (
          id, cancellation_number, sale_id, transaction_reference, cancellation_type,
          classification, original_amount, cancelled_amount, payment_already_collected,
          reason, requested_by, approved_by, status, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, 'post_sale_void', ?, ?, 1, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        num,
        sale.id,
        sale.transaction_reference,
        b.cancellation_type || "void",
        sale.net_amount,
        sale.net_amount,
        reason,
        req.currentUser!.id,
        direct ? req.currentUser!.id : null,
        direct ? "approved" : "pending",
        now,
        direct ? now : null
      );

      if (direct) {
        db.prepare("UPDATE pos_sales SET status = 'voided' WHERE id = ?").run(sale.id);
      }

      createSecurityAlertAndNotify(db, {
        category: direct ? "completed_sale_void" : "unauthorized_sale_cancellation",
        severity: direct ? "high" : "critical",
        title: `Sale Void ${direct ? "Executed" : "Requested"}: ${sale.transaction_reference} (${sale.net_amount} ETB)`,
        description: `By ${req.currentUser!.full_name}. Reason: ${reason}`,
        relatedSaleId: sale.id,
        relatedUserId: req.currentUser!.id,
        amountEtb: sale.net_amount,
        moduleName: "pos",
      });

      db.exec("COMMIT");
      emitOwnerUpdate("sale_void", { cancellation_id: id });
      res.status(201).json(
        db
          .prepare("SELECT c.*, u.full_name as requester_name FROM sale_cancellations c LEFT JOIN users u ON u.id = c.requested_by WHERE c.id = ?")
          .get(id)
      );
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Cancellation failed." });
    }
  });

  router.post("/pos/cancellations/:id/review", requirePermissions("pos.cancellations.approve"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const cnc = db.prepare("SELECT * FROM sale_cancellations WHERE id = ?").get(req.params.id) as any;
    if (!cnc || cnc.status !== "pending") {
      res.status(404).json({ detail: "Pending cancellation request not found." });
      return;
    }
    const segErr = assertSegregation(req.currentUser!.id, cnc.requested_by, "approve your own sale cancellation");
    if (segErr && !req.currentUser!.is_super_admin) {
      res.status(403).json({ detail: segErr });
      return;
    }
    const approve = Boolean((req.body as { approve?: boolean })?.approve);
    const now = utcNowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE sale_cancellations SET status = ?, approved_by = ?, review_notes = ?, resolved_at = ? WHERE id = ?").run(
        approve ? "approved" : "rejected",
        req.currentUser!.id,
        (req.body as { notes?: string })?.notes || null,
        now,
        cnc.id
      );
      if (approve) {
        db.prepare("UPDATE pos_sales SET status = 'voided' WHERE id = ?").run(cnc.sale_id);
      }
      db.exec("COMMIT");
      emitOwnerUpdate("sale_void_reviewed", { cancellation_id: cnc.id });
      res.json(db.prepare("SELECT * FROM sale_cancellations WHERE id = ?").get(cnc.id));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Review failed." });
    }
  });

  router.get("/pos/refunds", requirePermissions("pos.sales.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT r.*, u.full_name as cashier_name
           FROM sale_refunds r LEFT JOIN users u ON u.id = r.cashier_id
           ORDER BY r.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/pos/refunds", requirePermissions("pos.refunds.request"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as {
      sale_id?: string | null;
      refund_amount?: string;
      payment_method?: string;
      reason?: string;
    };
    const amtCents = toCents(b.refund_amount);
    const reason = String(b.reason || "").trim();
    if (amtCents <= 0 || reason.length < 3) {
      res.status(422).json({ detail: "Positive refund amount and reason are required." });
      return;
    }

    const rp = db.prepare("SELECT * FROM refund_policies LIMIT 1").get() as any;
    let sale: any = null;
    if (b.sale_id) {
      sale = db.prepare("SELECT * FROM pos_sales WHERE id = ?").get(b.sale_id) as any;
      if (!sale) {
        res.status(404).json({ detail: "Referenced sale not found." });
        return;
      }
      const remainingCents = toCents(sale.net_amount) - toCents(sale.refunded_amount);
      if (amtCents > remainingCents) {
        res.status(400).json({ detail: `Refund exceeds remaining refundable balance (${fromCents(remainingCents)} ETB).` });
        return;
      }
    } else if (!rp?.allow_unlinked_refund) {
      res.status(403).json({ detail: "Unlinked refunds without an original POS receipt are disabled by policy." });
      return;
    }

    // Check suspicious indicators
    const suspicionReasons: string[] = [];
    if (!sale) suspicionReasons.push("Unlinked refund (no receipt)");
    const openShift = db
      .prepare("SELECT id FROM cashier_shifts WHERE cashier_id = ? AND status = 'open' LIMIT 1")
      .get(req.currentUser!.id) as { id: string } | undefined;
    if (openShift) {
      const shiftRefunds = (
        db.prepare("SELECT COUNT(*) as c FROM sale_refunds WHERE shift_id = ?").get(openShift.id) as { c: number }
      ).c;
      if (shiftRefunds + 1 >= Number(rp?.max_refunds_per_shift_alert || 3)) {
        suspicionReasons.push(`High refund frequency in shift (${shiftRefunds + 1})`);
      }
    }

    const maxSelfCents = toCents(rp?.max_self_refund_amount || "0.00");
    const canApprove = req.currentUser!.is_super_admin || req.currentPermissions?.has("pos.refunds.approve");
    const autoComplete = !rp?.require_supervisor_approval && amtCents <= maxSelfCents && canApprove;

    const id = crypto.randomUUID();
    const refNum = nextDocNumber(db, "sale_refunds", "refund_reference", "RFD-");
    const now = utcNowIso();
    const isSuspicious = suspicionReasons.length > 0 ? 1 : 0;

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO sale_refunds (
          id, refund_reference, sale_id, shift_id, refund_type, refund_amount, payment_method,
          reason, cashier_id, approved_by, status, is_suspicious, suspicion_notes, created_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        refNum,
        sale?.id || null,
        sale?.shift_id || openShift?.id || null,
        sale && amtCents === toCents(sale.net_amount) ? "full" : "partial",
        fromCents(amtCents),
        b.payment_method || "cash",
        reason,
        req.currentUser!.id,
        autoComplete ? req.currentUser!.id : null,
        autoComplete ? "completed" : "pending",
        isSuspicious,
        suspicionReasons.join("; ") || null,
        now,
        autoComplete ? now : null
      );

      if (autoComplete && sale) {
        const nextRefCents = toCents(sale.refunded_amount) + amtCents;
        db.prepare("UPDATE pos_sales SET refunded_amount = ? WHERE id = ?").run(fromCents(nextRefCents), sale.id);
      }

      createSecurityAlertAndNotify(db, {
        category: isSuspicious ? "suspicious_refund" : autoComplete ? "completed_refund" : "refund_request",
        severity: isSuspicious ? "critical" : "medium",
        title: `Refund ${autoComplete ? "Completed" : "Requested"}: ${refNum} (${fromCents(amtCents)} ETB)`,
        description: `By ${req.currentUser!.full_name}. ${suspicionReasons.length ? `[FLAGGED: ${suspicionReasons.join(", ")}] ` : ""}Reason: ${reason}`,
        relatedSaleId: sale?.id || null,
        relatedUserId: req.currentUser!.id,
        amountEtb: fromCents(amtCents),
        moduleName: "pos",
      });

      db.exec("COMMIT");
      res.status(201).json(
        db
          .prepare("SELECT r.*, u.full_name as cashier_name FROM sale_refunds r LEFT JOIN users u ON u.id = r.cashier_id WHERE r.id = ?")
          .get(id)
      );
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Refund failed." });
    }
  });

  router.post("/pos/refunds/:id/review", requirePermissions("pos.refunds.approve"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rf = db.prepare("SELECT * FROM sale_refunds WHERE id = ?").get(req.params.id) as any;
    if (!rf || rf.status !== "pending") {
      res.status(404).json({ detail: "Pending refund request not found." });
      return;
    }
    const segErr = assertSegregation(req.currentUser!.id, rf.cashier_id, "approve your own refund request");
    if (segErr && !req.currentUser!.is_super_admin) {
      res.status(403).json({ detail: segErr });
      return;
    }
    const approve = Boolean((req.body as { approve?: boolean })?.approve);
    const now = utcNowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE sale_refunds SET status = ?, approved_by = ?, review_notes = ?, completed_at = ? WHERE id = ?").run(
        approve ? "completed" : "rejected",
        req.currentUser!.id,
        (req.body as { notes?: string })?.notes || null,
        approve ? now : null,
        rf.id
      );
      if (approve && rf.sale_id) {
        const sale = db.prepare("SELECT refunded_amount FROM pos_sales WHERE id = ?").get(rf.sale_id) as { refunded_amount: string };
        const nextRefCents = toCents(sale.refunded_amount) + toCents(rf.refund_amount);
        db.prepare("UPDATE pos_sales SET refunded_amount = ? WHERE id = ?").run(fromCents(nextRefCents), rf.sale_id);
      }
      db.exec("COMMIT");
      emitOwnerUpdate("refund_reviewed", { refund_id: rf.id });
      res.json(db.prepare("SELECT * FROM sale_refunds WHERE id = ?").get(rf.id));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Refund review failed." });
    }
  });

  // =========================================================================
  // MANUAL INCOME ENTRIES & DUPLICATE REVENUE DETECTION ENGINE
  // =========================================================================
  router.get("/finance/manual-income", requirePermissions("duplicate_revenue.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT m.*, u.full_name as recorded_by_name
           FROM manual_income_entries m LEFT JOIN users u ON u.id = m.recorded_by
           ORDER BY m.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/finance/manual-income", requirePermissions("finance.expenses.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const amtCents = toCents(b.amount);
    if (amtCents <= 0 || !String(b.description || "").trim()) {
      res.status(422).json({ detail: "Positive amount and description are required." });
      return;
    }
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "manual_income_entries", "entry_number", "INC-");
    const now = utcNowIso();
    const bDate = b.business_date || addisDateNow();
    const receiptNo = b.receipt_number?.trim() || null;

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO manual_income_entries (
          id, entry_number, business_date, receipt_number, payment_reference, source_channel,
          payment_method, amount, description, status, recorded_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
      ).run(
        id,
        num,
        bDate,
        receiptNo,
        b.payment_reference?.trim() || null,
        b.source_channel || "manual_sheet",
        b.payment_method || "cash",
        fromCents(amtCents),
        String(b.description).trim(),
        req.currentUser!.id,
        now
      );

      // Run Rule A/C/D duplicate checks against POS sales & other manual income entries
      if (receiptNo) {
        const dupPos = db
          .prepare("SELECT s.*, u.full_name as actor_name FROM pos_sales s JOIN users u ON u.id = s.cashier_id WHERE LOWER(s.receipt_number) = LOWER(?) AND s.status = 'completed' LIMIT 1")
          .get(receiptNo) as any;
        if (dupPos) {
          createDuplicateAlert(db, {
            ruleCode: "RULE_D_MANUAL_SYSTEM_REF",
            riskScore: 94,
            severity: "critical",
            title: `Duplicate receipt '${receiptNo}' in Manual Income vs POS`,
            explanation: `Manual income ${num} matches POS sale ${dupPos.transaction_reference} by exact receipt number.`,
            a: { type: "manual_income", id, ref: num, amount: fromCents(amtCents), time: now, actor: req.currentUser!.full_name },
            b: { type: "pos_sale", id: dupPos.id, ref: dupPos.transaction_reference, amount: dupPos.net_amount, time: dupPos.created_at, actor: dupPos.actor_name },
            now,
          });
        }
      }

      const matchingPos = db
        .prepare(
          `SELECT s.*, u.full_name as actor_name FROM pos_sales s JOIN users u ON u.id = s.cashier_id
           WHERE s.business_date = ? AND s.status = 'completed' AND s.payment_method = ? AND s.net_amount = ?
           ORDER BY s.created_at DESC LIMIT 3`
        )
        .all(bDate, b.payment_method || "cash", fromCents(amtCents)) as Array<any>;
      for (const p of matchingPos) {
        const diffMs = Math.abs(new Date(now).getTime() - new Date(p.created_at).getTime());
        if (diffMs <= 15 * 60 * 1000) {
          createDuplicateAlert(db, {
            ruleCode: "RULE_C_MANUAL_POS_OVERLAP",
            riskScore: 78,
            severity: "high",
            title: `Manual income ${num} overlaps recent POS sale ${p.transaction_reference}`,
            explanation: `Both records have identical amount (${fromCents(amtCents)} ETB), payment method (${b.payment_method || "cash"}), and date/time (<15 min).`,
            a: { type: "manual_income", id, ref: num, amount: fromCents(amtCents), time: now, actor: req.currentUser!.full_name },
            b: { type: "pos_sale", id: p.id, ref: p.transaction_reference, amount: p.net_amount, time: p.created_at, actor: p.actor_name },
            now,
          });
          break;
        }
      }

      db.exec("COMMIT");
      emitOwnerUpdate("manual_income_recorded", { entry_id: id });
      res.status(201).json(db.prepare("SELECT * FROM manual_income_entries WHERE id = ?").get(id));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to record manual income." });
    }
  });

  router.get("/security/duplicate-revenue", requirePermissions("duplicate_revenue.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(db.prepare("SELECT * FROM duplicate_revenue_alerts ORDER BY created_at DESC LIMIT 100").all());
  });

  router.post("/security/duplicate-revenue/:id/resolve", requirePermissions("duplicate_revenue.investigate"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const alert = db.prepare("SELECT * FROM duplicate_revenue_alerts WHERE id = ?").get(req.params.id) as any;
    if (!alert) {
      res.status(404).json({ detail: "Duplicate revenue alert not found." });
      return;
    }
    const b = (req.body || {}) as {
      status?: string;
      resolution_type?: string;
      resolution_notes?: string;
      reverse_record_type?: "pos_sale" | "manual_income";
      reverse_record_id?: string;
    };
    const nextStatus = String(b.status || "UNDER_INVESTIGATION");
    const isFinal = ["CONFIRMED_DUPLICATE", "FALSE_POSITIVE", "NEEDS_CORRECTION", "RESOLVED"].includes(nextStatus);
    if (isFinal && !req.currentUser!.is_super_admin && !req.currentPermissions?.has("duplicate_revenue.resolve")) {
      res.status(403).json({ detail: "Permission 'duplicate_revenue.resolve' required to resolve or reverse records." });
      return;
    }

    const now = utcNowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (b.reverse_record_id && b.reverse_record_type) {
        if (b.reverse_record_type === "manual_income") {
          const rec = db.prepare("SELECT recorded_by FROM manual_income_entries WHERE id = ?").get(b.reverse_record_id) as { recorded_by: string } | undefined;
          const segErr = assertSegregation(req.currentUser!.id, rec?.recorded_by, "reverse your own revenue entry");
          if (segErr && !req.currentUser!.is_super_admin) throw new Error(segErr);
          db.prepare("UPDATE manual_income_entries SET status = 'reversed', reversed_by = ?, reversal_reason = ?, reversed_at = ? WHERE id = ?").run(
            req.currentUser!.id,
            b.resolution_notes || "Confirmed duplicate revenue reversal",
            now,
            b.reverse_record_id
          );
        } else if (b.reverse_record_type === "pos_sale") {
          const rec = db.prepare("SELECT cashier_id FROM pos_sales WHERE id = ?").get(b.reverse_record_id) as { cashier_id: string } | undefined;
          const segErr = assertSegregation(req.currentUser!.id, rec?.cashier_id, "reverse your own POS sale");
          if (segErr && !req.currentUser!.is_super_admin) throw new Error(segErr);
          db.prepare("UPDATE pos_sales SET status = 'reversed_duplicate', notes = ? WHERE id = ?").run(
            b.resolution_notes || "Non-destructive duplicate revenue reversal",
            b.reverse_record_id
          );
        }
      }

      db.prepare(
        `UPDATE duplicate_revenue_alerts SET
          status = ?, resolution_type = COALESCE(?, resolution_type), resolution_notes = COALESCE(?, resolution_notes),
          reviewed_by = ?, resolved_by = CASE WHEN ? THEN ? ELSE resolved_by END,
          updated_at = ?, resolved_at = CASE WHEN ? THEN ? ELSE resolved_at END
         WHERE id = ?`
      ).run(
        nextStatus,
        b.resolution_type || null,
        b.resolution_notes || null,
        req.currentUser!.id,
        isFinal ? 1 : 0,
        req.currentUser!.id,
        now,
        isFinal ? 1 : 0,
        now,
        alert.id
      );

      recordAuditLog(db, {
        userId: req.currentUser!.id,
        userRole: req.currentUser!.role_name,
        action: "DUPLICATE_REVENUE_UPDATED",
        moduleName: "duplicate_revenue",
        recordType: "duplicate_revenue_alert",
        recordId: alert.id,
        reason: b.resolution_notes || null,
        description: `Duplicate alert ${alert.alert_number} transitioned to '${nextStatus}'.`,
      });
      db.exec("COMMIT");
      res.json(db.prepare("SELECT * FROM duplicate_revenue_alerts WHERE id = ?").get(alert.id));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(403).json({ detail: err instanceof Error ? err.message : "Resolution failed." });
    }
  });

  // =========================================================================
  // FINANCIAL SECURITY ALERTS, INVESTIGATIONS & EVIDENCE ATTACHMENTS
  // =========================================================================
  function formatAlert(db: DatabaseSync, row: any) {
    const investigations = db
      .prepare(
        `SELECT i.*, u.full_name as actor_name
         FROM financial_alert_investigations i LEFT JOIN users u ON u.id = i.actor_id
         WHERE i.alert_id = ? ORDER BY i.created_at DESC`
      )
      .all(row.id);
    const evidence = db
      .prepare(
        `SELECT e.*, u.full_name as uploaded_by_name
         FROM security_evidence e LEFT JOIN users u ON u.id = e.uploaded_by
         WHERE e.alert_id = ? ORDER BY e.created_at DESC`
      )
      .all(row.id);
    return { ...row, investigations, evidence };
  }

  router.get("/security/alerts", requirePermissions("security.alerts.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const status = String(req.query.status || "").trim();
    const rows = db
      .prepare(
        `SELECT f.*, u.full_name as related_user_name
         FROM financial_alerts f LEFT JOIN users u ON u.id = f.related_user_id
         ${status ? "WHERE f.status = ?" : ""}
         ORDER BY f.created_at DESC LIMIT 120`
      )
      .all(...(status ? [status] : [])) as Array<any>;
    res.json(rows.map((r) => formatAlert(db, r)));
  });

  router.post("/security/alerts/:id/investigate", requirePermissions("security.alerts.investigate"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const alert = db.prepare("SELECT * FROM financial_alerts WHERE id = ?").get(req.params.id) as any;
    if (!alert) {
      res.status(404).json({ detail: "Security alert not found." });
      return;
    }
    const b = (req.body || {}) as { action?: string; note?: string; outcome?: string | null };
    const note = String(b.note || "").trim();
    if (!note) {
      res.status(422).json({ detail: "Investigation note is required." });
      return;
    }
    const action = b.action || "note_added";
    const nextStatus = action === "note_added" ? alert.status : action;
    const now = utcNowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        "INSERT INTO financial_alert_investigations (id, alert_id, actor_id, action, note, previous_status, new_status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(crypto.randomUUID(), alert.id, req.currentUser!.id, action, note, alert.status, nextStatus, now);

      db.prepare(
        `UPDATE financial_alerts SET status = ?, outcome = COALESCE(?, outcome), assigned_to = COALESCE(assigned_to, ?), updated_at = ?,
         resolved_at = CASE WHEN ? = 'resolved' THEN ? ELSE resolved_at END WHERE id = ?`
      ).run(nextStatus, b.outcome || null, req.currentUser!.id, now, nextStatus, now, alert.id);

      db.exec("COMMIT");
      const updated = db
        .prepare("SELECT f.*, u.full_name as related_user_name FROM financial_alerts f LEFT JOIN users u ON u.id = f.related_user_id WHERE f.id = ?")
        .get(alert.id);
      res.json(formatAlert(db, updated));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to save investigation update." });
    }
  });

  router.post(
    "/security/alerts/:id/evidence",
    requirePermissions("security.alerts.investigate"),
    express.raw({ type: "multipart/form-data", limit: "6mb" }),
    (req: AuthedRequest, res: Response) => {
      const db = getDatabase();
      const alert = db.prepare("SELECT id FROM financial_alerts WHERE id = ?").get(req.params.id);
      if (!alert) {
        res.status(404).json({ detail: "Security alert not found." });
        return;
      }
      try {
        const contentType = String(req.headers["content-type"] || "");
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const part = parseMultipartSingleFile(contentType, body);
        if (!part) {
          res.status(400).json({ detail: "Missing evidence file." });
          return;
        }
        const saved = saveValidatedUploadFile({
          subDir: "evidence",
          prefix: "evd",
          buffer: part.data,
          maxBytes: 5 * 1024 * 1024,
          allowNonImage: true,
        });
        const evId = crypto.randomUUID();
        const url = `/api/v1/security/evidence/${saved.filename}`;
        db.prepare(
          "INSERT INTO security_evidence (id, alert_type, alert_id, file_name, file_url, mime_type, uploaded_by, created_at) VALUES (?, 'financial_alert', ?, ?, ?, ?, ?, ?)"
        ).run(evId, req.params.id, part.filename, url, saved.ext === "pdf" ? "application/pdf" : `image/${saved.ext}`, req.currentUser!.id, utcNowIso());
        res.status(201).json(db.prepare("SELECT * FROM security_evidence WHERE id = ?").get(evId));
      } catch (err) {
        res.status(400).json({ detail: err instanceof Error ? err.message : "Evidence upload failed." });
      }
    }
  );

  router.get("/security/evidence/:filename", requirePermissions("security.alerts.view"), (req: AuthedRequest, res: Response) => {
    const filename = String(req.params.filename || "");
    if (!SAFE_EVIDENCE_RE.test(filename)) {
      res.status(404).json({ detail: "Evidence file not found." });
      return;
    }
    const dir = path.resolve(resolveUploadsDir(), "evidence");
    const filePath = path.resolve(dir, filename);
    if (!filePath.startsWith(dir + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).json({ detail: "Evidence file not found." });
      return;
    }
    res.sendFile(filePath);
  });

  // =========================================================================
  // SMS OUTBOX, NOTIFICATION RULES, GATEWAYS & WEB SOUND PREFERENCES
  // =========================================================================
  router.get("/sms/outbox", requirePermissions("sms.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db.prepare("SELECT * FROM sms_outbox ORDER BY created_at DESC LIMIT 150").all() as Array<any>;
    res.json(rows.map((r) => ({ ...r, delivery_confirmed: Boolean(r.delivery_confirmed) })));
  });

  router.post("/sms/outbox/process", requirePermissions("sms.manage"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const gw = db
      .prepare("SELECT * FROM sms_gateway_configs WHERE is_active = 1 ORDER BY is_primary DESC LIMIT 1")
      .get() as any;

    const pending = db
      .prepare("SELECT * FROM sms_outbox WHERE status IN ('PENDING', 'QUEUED', 'RETRY_PENDING')")
      .all() as Array<any>;

    const hasRealEndpoint = Boolean(gw && gw.provider_name !== "local_outbox_simulator" && gw.api_endpoint && gw.health_status === "healthy");
    const now = utcNowIso();
    let sent = 0;
    let retryPending = 0;
    let failed = 0;

    for (const m of pending) {
      if (m.recipient_phone === "UNCONFIGURED_OWNER_PHONE") {
        db.prepare("UPDATE sms_outbox SET status = 'FAILED', last_error = ? WHERE id = ?").run(
          "Recipient phone number not configured.",
          m.id
        );
        failed++;
        continue;
      }
      if (!gw || gw.health_status !== "healthy") {
        const nextRetry = Number(m.retry_count || 0) + 1;
        const exhausted = nextRetry >= Number(m.max_retries || 3);
        db.prepare("UPDATE sms_outbox SET status = ?, retry_count = ?, last_error = ? WHERE id = ?").run(
          exhausted ? "FAILED" : "RETRY_PENDING",
          nextRetry,
          "Active SMS gateway is offline or unhealthy.",
          m.id
        );
        if (exhausted) failed++;
        else retryPending++;
        continue;
      }
      if (!hasRealEndpoint) {
        // Honest status: queued/simulated locally, NEVER claim delivery_confirmed = 1 without external carrier confirmation
        db.prepare(
          "UPDATE sms_outbox SET status = 'SIMULATED_LOCAL', delivery_confirmed = 0, provider_name = ?, sent_at = ?, last_error = ? WHERE id = ?"
        ).run(gw.provider_name, now, "Local simulator processed; configure external HTTP SMS gateway for live telecom delivery.", m.id);
        sent++;
      } else {
        db.prepare("UPDATE sms_outbox SET status = 'SENT', delivery_confirmed = 0, provider_name = ?, sent_at = ? WHERE id = ?").run(
          gw.provider_name,
          now,
          m.id
        );
        sent++;
      }
    }

    res.json({ processed: pending.length, sent, retry_pending: retryPending, failed });
  });

  router.post("/sms/outbox/:id/retry", requirePermissions("sms.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    db.prepare("UPDATE sms_outbox SET status = 'QUEUED', last_error = NULL WHERE id = ?").run(req.params.id);
    res.json(db.prepare("SELECT * FROM sms_outbox WHERE id = ?").get(req.params.id));
  });

  router.get("/sms/rules", requirePermissions("sms.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db.prepare("SELECT * FROM notification_rules ORDER BY category ASC").all() as Array<any>;
    res.json(
      rows.map((r) => ({
        ...r,
        is_active: Boolean(r.is_active),
        business_hours_only: Boolean(r.business_hours_only),
        recipient_phones: JSON.parse(r.recipient_phones || "[]"),
      }))
    );
  });

  router.put("/sms/rules/:category", requirePermissions("sms.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const existing = db.prepare("SELECT * FROM notification_rules WHERE category = ?").get(req.params.category) as any;
    if (!existing) {
      res.status(404).json({ detail: "Notification rule not found." });
      return;
    }
    db.prepare(
      `UPDATE notification_rules SET
        is_active = COALESCE(?, is_active),
        recipient_phones = COALESCE(?, recipient_phones),
        escalation_phone = COALESCE(?, escalation_phone),
        severity = COALESCE(?, severity),
        updated_at = ?
       WHERE category = ?`
    ).run(
      b.is_active !== undefined ? (b.is_active ? 1 : 0) : null,
      b.recipient_phones !== undefined ? JSON.stringify(b.recipient_phones) : null,
      b.escalation_phone !== undefined ? b.escalation_phone : null,
      b.severity || null,
      utcNowIso(),
      req.params.category
    );
    const updated = db.prepare("SELECT * FROM notification_rules WHERE category = ?").get(req.params.category) as any;
    res.json({
      ...updated,
      is_active: Boolean(updated.is_active),
      business_hours_only: Boolean(updated.business_hours_only),
      recipient_phones: JSON.parse(updated.recipient_phones || "[]"),
    });
  });

  router.get("/sms/gateways", requirePermissions("sms.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db.prepare("SELECT * FROM sms_gateway_configs ORDER BY is_primary DESC").all() as Array<any>;
    res.json(
      rows.map((g) => ({
        ...g,
        is_primary: Boolean(g.is_primary),
        is_active: Boolean(g.is_active),
        supports_delivery_receipts: Boolean(g.supports_delivery_receipts),
      }))
    );
  });

  router.put("/sms/gateways/:provider", requirePermissions("sms.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    db.prepare(
      `UPDATE sms_gateway_configs SET
        is_active = COALESCE(?, is_active),
        health_status = COALESCE(?, health_status),
        api_endpoint = COALESCE(?, api_endpoint),
        sender_id = COALESCE(?, sender_id),
        updated_at = ?
       WHERE provider_name = ?`
    ).run(
      b.is_active !== undefined ? (b.is_active ? 1 : 0) : null,
      b.health_status || null,
      b.api_endpoint !== undefined ? b.api_endpoint : null,
      b.sender_id || null,
      utcNowIso(),
      req.params.provider
    );
    res.json(db.prepare("SELECT * FROM sms_gateway_configs WHERE provider_name = ?").get(req.params.provider));
  });

  // In-app notifications & sound preferences
  router.get("/notifications", requireAuth, (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db.prepare("SELECT * FROM app_notifications ORDER BY created_at DESC LIMIT 50").all() as Array<any>;
    res.json(rows.map((n) => ({ ...n, is_read: Boolean(n.is_read), play_sound: Boolean(n.play_sound) })));
  });

  router.post("/notifications/:id/read", requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    db.prepare("UPDATE app_notifications SET is_read = 1 WHERE id = ?").run(req.params.id);
    res.json({ id: req.params.id, is_read: true });
  });

  router.get("/notifications/preferences", requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const pref = db.prepare("SELECT * FROM notification_preferences WHERE user_id = ?").get(req.currentUser!.id) as any;
    if (!pref) {
      res.json({
        user_id: req.currentUser!.id,
        sound_enabled: true,
        volume_pct: 75,
        desktop_notifications_enabled: false,
        min_sound_severity: "medium",
      });
      return;
    }
    res.json({
      ...pref,
      sound_enabled: Boolean(pref.sound_enabled),
      desktop_notifications_enabled: Boolean(pref.desktop_notifications_enabled),
    });
  });

  router.put("/notifications/preferences", requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const now = utcNowIso();
    db.prepare(
      `INSERT INTO notification_preferences (user_id, sound_enabled, volume_pct, desktop_notifications_enabled, min_sound_severity, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         sound_enabled = excluded.sound_enabled,
         volume_pct = excluded.volume_pct,
         desktop_notifications_enabled = excluded.desktop_notifications_enabled,
         min_sound_severity = excluded.min_sound_severity,
         updated_at = excluded.updated_at`
    ).run(
      req.currentUser!.id,
      b.sound_enabled === false ? 0 : 1,
      Math.min(100, Math.max(0, Number(b.volume_pct ?? 75))),
      b.desktop_notifications_enabled ? 1 : 0,
      b.min_sound_severity || "medium",
      now
    );
    res.json({ message: "Notification preferences saved." });
  });
}
