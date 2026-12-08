import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type Response, type Router } from "express";
import { recordAuditLog } from "../db.ts";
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
  toCents,
  toMilliQty,
  utcNowIso,
} from "./common.ts";
import { applyInventoryDelta } from "./inventory_security.ts";

function formatPurchaseOrder(db: DatabaseSync, po: any) {
  const items = db
    .prepare(
      `SELECT poi.*, p.product_code, p.product_name, u.abbreviation as unit_abbreviation
       FROM purchase_order_items poi
       JOIN products p ON p.id = poi.product_id
       JOIN units_of_measure u ON u.id = poi.unit_id
       WHERE poi.purchase_order_id = ?`
    )
    .all(po.id);
  const amendments = db
    .prepare(
      `SELECT a.*, u.full_name as amended_by_name
       FROM po_amendments a LEFT JOIN users u ON u.id = a.amended_by
       WHERE a.purchase_order_id = ? ORDER BY a.version_number DESC`
    )
    .all(po.id);
  return { ...po, items, amendments };
}

export function mountPurchasingAndSecurityModule(router: Router, deps: ModuleDeps): void {
  const { getDatabase, requirePermissions } = deps;

  // =========================================================================
  // SUPPLIERS + BANK CHANGE SECURITY + CONFLICT OF INTEREST + RISK SCORE
  // =========================================================================
  router.get("/suppliers", requirePermissions("suppliers.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const search = String(req.query.search || "").trim().toLowerCase();
    const activeOnly = req.query.is_active === "true";
    const conds: string[] = [];
    const args: Array<string | number> = [];
    if (activeOnly) conds.push("is_active = 1");
    if (search) {
      const pat = `%${search}%`;
      conds.push("(LOWER(supplier_name) LIKE ? OR LOWER(supplier_code) LIKE ? OR LOWER(COALESCE(phone_number,'')) LIKE ?)");
      args.push(pat, pat, pat);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const rows = db.prepare(`SELECT * FROM suppliers ${where} ORDER BY supplier_name ASC`).all(...args) as Array<any>;

    const out = rows.map((s) => {
      const stats = db
        .prepare(
          `SELECT COUNT(*) as cnt, COALESCE(SUM(CAST(ROUND(CAST(total_amount AS REAL) * 100) AS INTEGER)), 0) as total_cents
           FROM purchase_orders WHERE supplier_id = ? AND status NOT IN ('draft', 'cancelled')`
        )
        .get(s.id) as { cnt: number; total_cents: number };
      const supplied = db
        .prepare(
          `SELECT sp.*, p.product_code, p.product_name
           FROM supplier_supplied_products sp JOIN products p ON p.id = sp.product_id
           WHERE sp.supplier_id = ?`
        )
        .all(s.id);
      return {
        ...s,
        is_active: Boolean(s.is_active),
        purchase_orders_count: stats.cnt || 0,
        total_purchased_amount: fromCents(stats.total_cents || 0),
        supplied_products: supplied.map((sp: any) => ({ ...sp, is_preferred: Boolean(sp.is_preferred) })),
      };
    });
    res.json(out);
  });

  router.post("/suppliers", requirePermissions("suppliers.create"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const name = String(b.supplier_name || "").trim();
    if (!name) {
      res.status(422).json({ detail: "Supplier name is required." });
      return;
    }
    const code = String(b.supplier_code || "").trim().toUpperCase() || nextDocNumber(db, "suppliers", "supplier_code", "SUP-", 4);
    if (db.prepare("SELECT id FROM suppliers WHERE LOWER(supplier_code) = LOWER(?)").get(code)) {
      res.status(409).json({ detail: `Supplier code '${code}' already exists.` });
      return;
    }

    const tin = b.tin_number?.trim() || null;
    const phone = b.phone_number?.trim() || null;
    if (tin) {
      const dupTin = db.prepare("SELECT supplier_name FROM suppliers WHERE tin_number = ? LIMIT 1").get(tin) as { supplier_name: string } | undefined;
      if (dupTin) {
        createSecurityAlertAndNotify(db, {
          category: "supplier_duplicate_tin",
          severity: "high",
          title: `Duplicate supplier TIN '${tin}' detected`,
          description: `New supplier '${name}' shares TIN '${tin}' with existing supplier '${dupTin.supplier_name}'.`,
          relatedUserId: req.currentUser!.id,
          moduleName: "purchasing",
        });
      }
    }

    const id = crypto.randomUUID();
    const now = utcNowIso();
    db.prepare(
      `INSERT INTO suppliers (
        id, supplier_code, supplier_name, supplier_name_am, contact_person, phone_number,
        alternative_phone, email, address, city, region, country, tin_number,
        business_license_number, bank_name, bank_account_number, payment_terms, notes,
        is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      id,
      code,
      name,
      b.supplier_name_am?.trim() || null,
      b.contact_person?.trim() || null,
      phone,
      b.alternative_phone?.trim() || null,
      b.email?.trim() || null,
      b.address?.trim() || null,
      b.city?.trim() || null,
      b.region?.trim() || null,
      b.country?.trim() || "Ethiopia",
      tin,
      b.business_license_number?.trim() || null,
      b.bank_name?.trim() || null,
      b.bank_account_number?.trim() || null,
      b.payment_terms?.trim() || null,
      b.notes?.trim() || null,
      now,
      now
    );
    res.status(201).json(db.prepare("SELECT * FROM suppliers WHERE id = ?").get(id));
  });

  router.patch("/suppliers/:id/status", requirePermissions("suppliers.deactivate"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const isActive = Boolean((req.body as { is_active?: boolean })?.is_active);
    db.prepare("UPDATE suppliers SET is_active = ?, updated_at = ? WHERE id = ?").run(isActive ? 1 : 0, utcNowIso(), req.params.id);
    res.json({ id: req.params.id, is_active: isActive });
  });

  // Bank Account Change Request + Independent Second-Person Verification + Payment Hold
  router.get("/suppliers/bank-changes", requirePermissions("suppliers.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT bc.*, s.supplier_name, u1.full_name as requested_by_name, u2.full_name as verified_by_name
           FROM supplier_bank_change_requests bc
           JOIN suppliers s ON s.id = bc.supplier_id
           LEFT JOIN users u1 ON u1.id = bc.requested_by
           LEFT JOIN users u2 ON u2.id = bc.verified_by
           ORDER BY bc.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/suppliers/:id/bank-change", requirePermissions("suppliers.bank.change_request"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const sup = db.prepare("SELECT * FROM suppliers WHERE id = ?").get(req.params.id) as any;
    if (!sup) {
      res.status(404).json({ detail: "Supplier not found." });
      return;
    }
    const b = (req.body || {}) as { new_bank_name?: string; new_bank_account_number?: string; reason?: string };
    if (!String(b.new_bank_name || "").trim() || !String(b.new_bank_account_number || "").trim() || !String(b.reason || "").trim()) {
      res.status(422).json({ detail: "New bank name, account number, and change reason are required." });
      return;
    }

    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "supplier_bank_change_requests", "request_number", "SBC-");
    const now = utcNowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO supplier_bank_change_requests (
          id, request_number, supplier_id, old_bank_name, old_bank_account_number,
          new_bank_name, new_bank_account_number, reason, status, requested_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_verification', ?, ?)`
      ).run(
        id,
        num,
        sup.id,
        sup.bank_name,
        sup.bank_account_number,
        String(b.new_bank_name).trim(),
        String(b.new_bank_account_number).trim(),
        String(b.reason).trim(),
        req.currentUser!.id,
        now
      );

      db.prepare("UPDATE suppliers SET payment_hold_status = 'ON_HOLD', updated_at = ? WHERE id = ?").run(now, sup.id);
      createSecurityAlertAndNotify(db, {
        category: "supplier_bank_change",
        severity: "high",
        title: `Supplier bank account change requested for ${sup.supplier_name}`,
        description: `Payment hold activated pending independent verification of new account at ${b.new_bank_name}.`,
        relatedUserId: req.currentUser!.id,
        moduleName: "purchasing",
      });
      db.exec("COMMIT");
      res.status(201).json(db.prepare("SELECT * FROM supplier_bank_change_requests WHERE id = ?").get(id));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Bank change request failed." });
    }
  });

  router.post("/suppliers/bank-changes/:id/verify", requirePermissions("suppliers.bank.verify"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const bc = db.prepare("SELECT * FROM supplier_bank_change_requests WHERE id = ?").get(req.params.id) as any;
    if (!bc || bc.status !== "pending_verification") {
      res.status(404).json({ detail: "Pending bank change request not found." });
      return;
    }
    const segErr = assertSegregation(req.currentUser!.id, bc.requested_by, "verify your own supplier bank change request");
    if (segErr && !req.currentUser!.is_super_admin) {
      res.status(403).json({ detail: segErr });
      return;
    }
    const approve = Boolean((req.body as { approve?: boolean })?.approve);
    const now = utcNowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE supplier_bank_change_requests SET status = ?, verified_by = ?, verification_notes = ?, verified_at = ? WHERE id = ?").run(
        approve ? "verified" : "rejected",
        req.currentUser!.id,
        (req.body as { notes?: string })?.notes || null,
        now,
        bc.id
      );
      if (approve) {
        db.prepare("UPDATE suppliers SET bank_name = ?, bank_account_number = ?, payment_hold_status = 'CLEAR', updated_at = ? WHERE id = ?").run(
          bc.new_bank_name,
          bc.new_bank_account_number,
          now,
          bc.supplier_id
        );
      } else {
        db.prepare("UPDATE suppliers SET payment_hold_status = 'CLEAR', updated_at = ? WHERE id = ?").run(now, bc.supplier_id);
      }
      db.exec("COMMIT");
      res.json(db.prepare("SELECT * FROM supplier_bank_change_requests WHERE id = ?").get(bc.id));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Verification failed." });
    }
  });

  router.get("/suppliers/conflicts", requirePermissions("suppliers.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare("SELECT c.*, s.supplier_name FROM supplier_conflicts c JOIN suppliers s ON s.id = c.supplier_id ORDER BY c.created_at DESC")
        .all()
    );
  });

  router.post("/suppliers/:id/conflicts", requirePermissions("suppliers.create"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { staff_name?: string; relationship_description?: string };
    if (!String(b.staff_name || "").trim() || !String(b.relationship_description || "").trim()) {
      res.status(422).json({ detail: "Staff name and relationship description are required." });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO supplier_conflicts (id, supplier_id, staff_name, relationship_description, status, declared_by, created_at) VALUES (?, ?, ?, ?, 'active_review', ?, ?)"
    ).run(id, req.params.id, String(b.staff_name).trim(), String(b.relationship_description).trim(), req.currentUser!.id, utcNowIso());
    res.status(201).json(db.prepare("SELECT * FROM supplier_conflicts WHERE id = ?").get(id));
  });

  router.get("/suppliers/risk-performance", requirePermissions("suppliers.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const suppliers = db.prepare("SELECT * FROM suppliers ORDER BY supplier_name ASC").all() as Array<any>;
    const scorecard = suppliers.map((s) => {
      const grStats = db
        .prepare(
          `SELECT COALESCE(SUM(CAST(gri.accepted_quantity AS REAL)), 0) as accepted,
                  COALESCE(SUM(CAST(gri.rejected_quantity AS REAL)), 0) as rejected
           FROM goods_receipt_items gri
           JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
           WHERE gr.supplier_id = ? AND gr.status = 'confirmed'`
        )
        .get(s.id) as { accepted: number; rejected: number };
      const mismatches = (
        db
          .prepare("SELECT COUNT(*) as c FROM supplier_invoices WHERE supplier_id = ? AND match_status = 'MISMATCH_HOLD'")
          .get(s.id) as { c: number }
      ).c;
      const totalQty = (grStats.accepted || 0) + (grStats.rejected || 0);
      const rejectionRatePct = totalQty > 0 ? Number(((grStats.rejected / totalQty) * 100).toFixed(1)) : 0;
      const riskScore = Math.min(
        100,
        (s.payment_hold_status === "ON_HOLD" ? 35 : 0) + Math.round(rejectionRatePct * 1.5) + mismatches * 20
      );
      return {
        supplier_id: s.id,
        supplier_code: s.supplier_code,
        supplier_name: s.supplier_name,
        payment_hold_status: s.payment_hold_status || "CLEAR",
        accepted_qty: (grStats.accepted || 0).toFixed(3),
        rejected_qty: (grStats.rejected || 0).toFixed(3),
        rejection_rate_pct: rejectionRatePct,
        invoice_mismatches: mismatches,
        risk_score: riskScore,
        risk_tier: riskScore >= 60 ? "HIGH" : riskScore >= 25 ? "MEDIUM" : "LOW",
      };
    });
    res.json(scorecard);
  });

  // =========================================================================
  // PURCHASE ORDERS & GOODS RECEIVING
  // =========================================================================
  router.get("/purchase-orders", requirePermissions("purchases.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const orders = db
      .prepare(
        `SELECT po.*, s.supplier_name
         FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
         ORDER BY po.created_at DESC LIMIT 120`
      )
      .all() as Array<any>;
    res.json(orders.map((po) => formatPurchaseOrder(db, po)));
  });

  router.post("/purchase-orders", requirePermissions("purchases.create"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const items = Array.isArray(b.items) ? b.items : [];
    if (!b.supplier_id || items.length === 0) {
      res.status(422).json({ detail: "Supplier and at least one order item are required." });
      return;
    }

    const id = crypto.randomUUID();
    const poNum = nextDocNumber(db, "purchase_orders", "purchase_order_number", "PO-");
    const now = utcNowIso();
    const taxRatePct = Math.max(0, Number(b.tax_rate_percent || 0));

    db.exec("BEGIN IMMEDIATE");
    try {
      let subtotalCents = 0;
      const computedLines: Array<any> = [];
      for (const it of items) {
        const qtyMilli = toMilliQty(it.ordered_quantity);
        const unitCostCents = toCents(it.unit_cost);
        if (qtyMilli <= 0 || unitCostCents < 0) throw new Error("Invalid quantity or unit cost.");
        const lineCents = Math.round((qtyMilli / 1000) * unitCostCents);
        const lineTaxCents = Math.round(lineCents * (taxRatePct / 100));
        subtotalCents += lineCents;
        const prod = db.prepare("SELECT product_name, purchase_price, unit_id FROM products WHERE id = ?").get(it.product_id) as any;

        // Price variance alert if PO unit cost jumps > 25% above reference purchase price
        const refCents = toCents(prod?.purchase_price || 0);
        if (refCents > 0 && unitCostCents > refCents * 1.25) {
          createSecurityAlertAndNotify(db, {
            category: "supplier_price_variance",
            severity: "high",
            title: `PO price variance on ${poNum}: ${prod?.product_name}`,
            description: `Ordered at ${fromCents(unitCostCents)} ETB vs catalog baseline ${fromCents(refCents)} ETB (+${Math.round(((unitCostCents - refCents) / refCents) * 100)}%).`,
            relatedUserId: req.currentUser!.id,
            amountEtb: fromCents(lineCents),
            moduleName: "purchasing",
          });
        }

        computedLines.push({
          product_id: it.product_id,
          qtyMilli,
          unitCostCents,
          lineTaxCents,
          lineTotalCents: lineCents + lineTaxCents,
          unit_id: it.unit_id || prod?.unit_id,
        });
      }

      const taxCents = Math.round(subtotalCents * (taxRatePct / 100));
      const totalCents = subtotalCents + taxCents;

      db.prepare(
        `INSERT INTO purchase_orders (
          id, purchase_order_number, supplier_id, order_date, expected_delivery_date,
          status, version_number, tax_rate_percent, tax_basis_note, subtotal, discount_amount,
          tax_amount, total_amount, notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'draft', 1, ?, ?, ?, '0.00', ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        poNum,
        b.supplier_id,
        b.order_date || addisDateNow(),
        b.expected_delivery_date || null,
        taxRatePct.toFixed(2),
        b.tax_basis_note?.trim() || null,
        fromCents(subtotalCents),
        fromCents(taxCents),
        fromCents(totalCents),
        b.notes?.trim() || null,
        req.currentUser!.id,
        now,
        now
      );

      const insLine = db.prepare(
        `INSERT INTO purchase_order_items (
          id, purchase_order_id, product_id, ordered_quantity, received_quantity, remaining_quantity,
          unit_cost, discount_amount, tax_amount, line_total, unit_id
        ) VALUES (?, ?, ?, ?, '0.000', ?, ?, '0.00', ?, ?, ?)`
      );
      for (const l of computedLines) {
        insLine.run(
          crypto.randomUUID(),
          id,
          l.product_id,
          fromMilliQty(l.qtyMilli),
          fromMilliQty(l.qtyMilli),
          fromCents(l.unitCostCents),
          fromCents(l.lineTaxCents),
          fromCents(l.lineTotalCents),
          l.unit_id
        );
      }
      db.exec("COMMIT");
      const created = db
        .prepare("SELECT po.*, s.supplier_name FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = ?")
        .get(id);
      res.status(201).json(formatPurchaseOrder(db, created));
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to create PO." });
    }
  });

  router.post("/purchase-orders/:id/:action", requirePermissions("purchases.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const po = db.prepare("SELECT * FROM purchase_orders WHERE id = ?").get(req.params.id) as any;
    if (!po) {
      res.status(404).json({ detail: "Purchase order not found." });
      return;
    }
    const action = req.params.action;
    const now = utcNowIso();

    if (action === "submit" && po.status === "draft") {
      if (!req.currentUser!.is_super_admin && !req.currentPermissions?.has("purchases.submit")) {
        res.status(403).json({ detail: "Permission 'purchases.submit' required." });
        return;
      }
      db.prepare("UPDATE purchase_orders SET status = 'submitted', updated_at = ? WHERE id = ?").run(now, po.id);
      res.json({ id: po.id, status: "submitted" });
      return;
    }
    if (action === "approve" && po.status === "submitted") {
      if (!req.currentUser!.is_super_admin && !req.currentPermissions?.has("purchases.approve")) {
        res.status(403).json({ detail: "Permission 'purchases.approve' required." });
        return;
      }
      db.prepare("UPDATE purchase_orders SET status = 'approved', approved_by = ?, updated_at = ? WHERE id = ?").run(req.currentUser!.id, now, po.id);
      res.json({ id: po.id, status: "approved" });
      return;
    }
    if (action === "cancel" && ["draft", "submitted"].includes(po.status)) {
      if (!req.currentUser!.is_super_admin && !req.currentPermissions?.has("purchases.cancel")) {
        res.status(403).json({ detail: "Permission 'purchases.cancel' required." });
        return;
      }
      db.prepare("UPDATE purchase_orders SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now, po.id);
      res.json({ id: po.id, status: "cancelled" });
      return;
    }
    res.status(400).json({ detail: `Cannot perform '${action}' on PO in status '${po.status}'.` });
  });

  // GOODS RECEIPTS
  router.get("/goods-receipts", requirePermissions("goods_receipts.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT gr.*, po.purchase_order_number, s.supplier_name, l.location_name
         FROM goods_receipts gr
         JOIN purchase_orders po ON po.id = gr.purchase_order_id
         JOIN suppliers s ON s.id = gr.supplier_id
         JOIN inventory_locations l ON l.id = gr.inventory_location_id
         ORDER BY gr.created_at DESC LIMIT 100`
      )
      .all() as Array<any>;

    const out = rows.map((gr) => {
      const items = db
        .prepare(
          `SELECT gri.*, p.product_code, p.product_name, u.abbreviation as unit_abbreviation
           FROM goods_receipt_items gri
           JOIN products p ON p.id = gri.product_id
           JOIN units_of_measure u ON u.id = gri.unit_id
           WHERE gri.goods_receipt_id = ?`
        )
        .all(gr.id);
      return { ...gr, items };
    });
    res.json(out);
  });

  router.post("/goods-receipts", requirePermissions("goods_receipts.create"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const po = db.prepare("SELECT * FROM purchase_orders WHERE id = ?").get(b.purchase_order_id) as any;
    if (!po || !["approved", "partially_received"].includes(po.status)) {
      res.status(400).json({ detail: "Goods receipt requires an approved or partially received purchase order." });
      return;
    }
    const items = Array.isArray(b.items) ? b.items : [];
    if (items.length === 0 || !b.inventory_location_id) {
      res.status(422).json({ detail: "Inventory location and received items are required." });
      return;
    }

    const id = crypto.randomUUID();
    const grNum = nextDocNumber(db, "goods_receipts", "goods_receipt_number", "GRN-");
    const now = utcNowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO goods_receipts (
          id, goods_receipt_number, purchase_order_id, supplier_id, inventory_location_id,
          status, received_date, delivery_note_number, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`
      ).run(id, grNum, po.id, po.supplier_id, b.inventory_location_id, b.received_date || addisDateNow(), b.delivery_note_number || null, b.notes || null, req.currentUser!.id, now);

      const ins = db.prepare(
        `INSERT INTO goods_receipt_items (
          id, goods_receipt_id, purchase_order_item_id, product_id, received_quantity,
          accepted_quantity, rejected_quantity, unit_cost, batch_number, expiry_date, unit_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const it of items) {
        const accMilli = Math.max(0, toMilliQty(it.accepted_quantity));
        const rejMilli = Math.max(0, toMilliQty(it.rejected_quantity || 0));
        const recMilli = accMilli + rejMilli;
        ins.run(
          crypto.randomUUID(),
          id,
          it.purchase_order_item_id || null,
          it.product_id,
          fromMilliQty(recMilli),
          fromMilliQty(accMilli),
          fromMilliQty(rejMilli),
          fromCents(toCents(it.unit_cost)),
          it.batch_number?.trim() || `${grNum}-B1`,
          it.expiry_date || null,
          it.unit_id
        );
      }
      db.exec("COMMIT");
      res.status(201).json({ id, goods_receipt_number: grNum, status: "draft" });
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to create goods receipt." });
    }
  });

  router.post("/goods-receipts/:id/confirm", requirePermissions("goods_receipts.confirm"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const gr = db.prepare("SELECT * FROM goods_receipts WHERE id = ?").get(req.params.id) as any;
    if (!gr || gr.status !== "draft") {
      res.status(404).json({ detail: "Draft goods receipt not found." });
      return;
    }
    const items = db.prepare("SELECT * FROM goods_receipt_items WHERE goods_receipt_id = ?").all(gr.id) as Array<any>;
    const now = utcNowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      for (const it of items) {
        const accMilli = toMilliQty(it.accepted_quantity);
        if (accMilli > 0) {
          db.prepare(
            `INSERT INTO inventory_batches (
              id, product_id, inventory_location_id, batch_number, quantity_received,
              quantity_remaining, unit_cost, expiry_date, quarantine_status, goods_receipt_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'clear', ?, ?)`
          ).run(
            crypto.randomUUID(),
            it.product_id,
            gr.inventory_location_id,
            it.batch_number || `${gr.goods_receipt_number}-B1`,
            fromMilliQty(accMilli),
            fromMilliQty(accMilli),
            it.unit_cost,
            it.expiry_date || null,
            gr.id,
            now
          );

          applyInventoryDelta(db, {
            productId: it.product_id,
            locationId: gr.inventory_location_id,
            deltaMilli: accMilli,
            transactionType: "Goods Receipt",
            unitCostCents: toCents(it.unit_cost),
            referenceType: "goods_receipt",
            referenceId: gr.id,
            notes: `Confirmed ${gr.goods_receipt_number}`,
            performedBy: req.currentUser!.id,
            useFefoBatch: false,
          });
        }

        if (it.purchase_order_item_id) {
          const poi = db.prepare("SELECT * FROM purchase_order_items WHERE id = ?").get(it.purchase_order_item_id) as any;
          if (poi) {
            const newRecMilli = toMilliQty(poi.received_quantity) + accMilli;
            const ordMilli = toMilliQty(poi.ordered_quantity);
            const remMilli = Math.max(0, ordMilli - newRecMilli);
            db.prepare("UPDATE purchase_order_items SET received_quantity = ?, remaining_quantity = ? WHERE id = ?").run(
              fromMilliQty(newRecMilli),
              fromMilliQty(remMilli),
              poi.id
            );
          }
        }
      }

      // Update PO status
      const poItems = db.prepare("SELECT remaining_quantity FROM purchase_order_items WHERE purchase_order_id = ?").all(gr.purchase_order_id) as Array<{ remaining_quantity: string }>;
      const allDone = poItems.every((x) => toMilliQty(x.remaining_quantity) <= 0);
      db.prepare("UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?").run(
        allDone ? "received" : "partially_received",
        now,
        gr.purchase_order_id
      );

      db.prepare("UPDATE goods_receipts SET status = 'confirmed', confirmed_by = ?, confirmed_at = ? WHERE id = ?").run(
        req.currentUser!.id,
        now,
        gr.id
      );
      db.exec("COMMIT");
      emitOwnerUpdate("goods_receipt_confirmed", { goods_receipt_id: gr.id });
      res.json({ id: gr.id, status: "confirmed" });
    } catch (err) {
      db.exec("ROLLBACK");
      res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to confirm goods receipt." });
    }
  });

  // =========================================================================
  // 3-WAY INVOICE MATCHING & SUPPLIER PAYMENTS
  // =========================================================================
  router.get("/procurement/invoices", requirePermissions("purchases.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT i.*, s.supplier_name, s.payment_hold_status, po.purchase_order_number, gr.goods_receipt_number
           FROM supplier_invoices i
           JOIN suppliers s ON s.id = i.supplier_id
           JOIN purchase_orders po ON po.id = i.purchase_order_id
           LEFT JOIN goods_receipts gr ON gr.id = i.goods_receipt_id
           ORDER BY i.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/procurement/invoices", requirePermissions("procurement.invoices.match"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const po = db.prepare("SELECT * FROM purchase_orders WHERE id = ?").get(b.purchase_order_id) as any;
    if (!po) {
      res.status(404).json({ detail: "Referenced purchase order not found." });
      return;
    }
    const billedCents = toCents(b.billed_amount);
    if (billedCents <= 0) {
      res.status(422).json({ detail: "Billed invoice amount must be positive." });
      return;
    }

    // Calculate confirmed goods received value for this PO
    const recCents = (
      db
        .prepare(
          `SELECT COALESCE(SUM(CAST(ROUND(CAST(gri.accepted_quantity AS REAL) * CAST(gri.unit_cost AS REAL) * 100) AS INTEGER)), 0) as s
           FROM goods_receipt_items gri
           JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
           WHERE gr.purchase_order_id = ? AND gr.status = 'confirmed'`
        )
        .get(po.id) as { s: number }
    ).s;

    const poCents = toCents(po.total_amount);
    const varianceCents = billedCents - recCents;
    const isMatched = Math.abs(varianceCents) <= 100 && recCents > 0 && billedCents <= poCents + 100;
    const matchStatus = isMatched ? "MATCHED" : "MISMATCH_HOLD";
    const mismatchNotes = isMatched
      ? "3-way match verified (PO, Goods Receipt, and Supplier Invoice align)."
      : `Variance detected: Invoice ${fromCents(billedCents)} ETB vs Confirmed Receipt Value ${fromCents(recCents)} ETB (PO ${fromCents(poCents)} ETB).`;

    const id = crypto.randomUUID();
    const invNum = String(b.invoice_number || "").trim() || nextDocNumber(db, "supplier_invoices", "invoice_number", "SINV-");

    db.prepare(
      `INSERT INTO supplier_invoices (
        id, invoice_number, supplier_id, purchase_order_id, goods_receipt_id,
        invoice_date, billed_amount, po_amount, received_amount, variance_amount,
        match_status, mismatch_notes, created_by, matched_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      invNum,
      po.supplier_id,
      po.id,
      b.goods_receipt_id || null,
      b.invoice_date || addisDateNow(),
      fromCents(billedCents),
      fromCents(poCents),
      fromCents(recCents),
      fromCents(varianceCents),
      matchStatus,
      mismatchNotes,
      req.currentUser!.id,
      req.currentUser!.id,
      utcNowIso()
    );

    if (!isMatched) {
      createSecurityAlertAndNotify(db, {
        category: "invoice_3way_mismatch",
        severity: "high",
        title: `3-Way Invoice Mismatch on ${invNum}`,
        description: mismatchNotes,
        relatedUserId: req.currentUser!.id,
        amountEtb: fromCents(Math.abs(varianceCents)),
        moduleName: "purchasing",
      });
    }

    res.status(201).json(db.prepare("SELECT * FROM supplier_invoices WHERE id = ?").get(id));
  });

  router.get("/procurement/payments", requirePermissions("purchases.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(
      db
        .prepare(
          `SELECT p.*, s.supplier_name, i.invoice_number
           FROM supplier_payments p
           JOIN suppliers s ON s.id = p.supplier_id
           JOIN supplier_invoices i ON i.id = p.invoice_id
           ORDER BY p.created_at DESC LIMIT 100`
        )
        .all()
    );
  });

  router.post("/procurement/payments", requirePermissions("procurement.payments.release"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as { invoice_id?: string; payment_method?: string; bank_reference?: string };
    const inv = db.prepare("SELECT * FROM supplier_invoices WHERE id = ?").get(String(b.invoice_id || "")) as any;
    if (!inv) {
      res.status(404).json({ detail: "Supplier invoice not found." });
      return;
    }
    const sup = db.prepare("SELECT * FROM suppliers WHERE id = ?").get(inv.supplier_id) as any;
    if (sup?.payment_hold_status === "ON_HOLD") {
      res.status(403).json({ detail: `Payment blocked: supplier '${sup.supplier_name}' is ON HOLD pending bank account verification.` });
      return;
    }
    if (inv.match_status !== "MATCHED") {
      res.status(403).json({ detail: `Payment blocked: invoice ${inv.invoice_number} has status '${inv.match_status}'. Resolve 3-way match variance first.` });
      return;
    }
    const id = crypto.randomUUID();
    const num = nextDocNumber(db, "supplier_payments", "payment_number", "SPAY-");
    db.prepare(
      `INSERT INTO supplier_payments (id, payment_number, supplier_id, invoice_id, amount_paid, payment_method, bank_reference, payment_date, status, released_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'released', ?, ?)`
    ).run(
      id,
      num,
      inv.supplier_id,
      inv.id,
      inv.billed_amount,
      b.payment_method || "bank_transfer",
      b.bank_reference?.trim() || null,
      addisDateNow(),
      req.currentUser!.id,
      utcNowIso()
    );
    db.prepare("UPDATE supplier_invoices SET match_status = 'PAID' WHERE id = ?").run(inv.id);
    res.status(201).json(db.prepare("SELECT * FROM supplier_payments WHERE id = ?").get(id));
  });
}
