import express, { type Response } from "express";
import {
  type AuthedRequest,
  type ModuleDeps,
  addisDateNow,
  fromCents,
  fromMilliQty,
  registerSseClient,
  toCents,
  toCsvString,
  toMilliQty,
  utcNowIso,
} from "./common.ts";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function resolvePeriodRange(query: Record<string, string | undefined>): { mode: string; start_date: string; end_date: string } {
  const mode = String(query.period || "today").toLowerCase();
  const today = addisDateNow();
  if (mode === "yesterday") {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const y = d.toISOString().slice(0, 10);
    return { mode, start_date: y, end_date: y };
  }
  if (mode === "week") {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 6);
    return { mode, start_date: d.toISOString().slice(0, 10), end_date: today };
  }
  if (mode === "month") {
    return { mode, start_date: `${today.slice(0, 7)}-01`, end_date: today };
  }
  if (mode === "custom" && query.start_date && query.end_date && ISO_DATE_RE.test(query.start_date) && ISO_DATE_RE.test(query.end_date)) {
    const start = query.start_date <= query.end_date ? query.start_date : query.end_date;
    const end = query.start_date <= query.end_date ? query.end_date : query.start_date;
    return { mode, start_date: start, end_date: end };
  }
  return { mode: "today", start_date: today, end_date: today };
}

function appendPaymentMethodCondition(conds: string[], args: string[], pmFilter: string): void {
  const pm = pmFilter.trim().toLowerCase();
  if (!pm || pm === "all") return;
  if (pm === "digital") {
    conds.push("LOWER(s.payment_method) IN ('digital','mobile_money','telebirr','cbe_birr')");
    return;
  }
  conds.push("LOWER(s.payment_method) = ?");
  args.push(pm);
}

export function mountDashboardsModule(router: express.Router, deps: ModuleDeps): void {
  const { getDatabase, requirePermissions, requireSuperAdmin } = deps;

  // =========================================================================
  // 1. INVENTORY & OPERATIONS REPORT DASHBOARD
  // =========================================================================
  router.get("/reports/dashboard", requirePermissions("dashboard.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const today = addisDateNow();
    const nearDate = new Date(`${today}T00:00:00Z`);
    nearDate.setUTCDate(nearDate.getUTCDate() + 14);
    const nearCutoff = nearDate.toISOString().slice(0, 10);

    const products = db
      .prepare("SELECT id, product_type, current_stock, minimum_stock, weighted_avg_cost, purchase_price, is_active FROM products")
      .all() as Array<{
      id: string;
      product_type: string;
      current_stock: string;
      minimum_stock: string;
      weighted_avg_cost: string;
      purchase_price: string;
      is_active: number;
    }>;

    const activeProducts = products.filter((p) => p.is_active === 1);
    let totalValCents = 0;
    let lowStockCount = 0;
    for (const p of activeProducts) {
      const stkMilli = toMilliQty(p.current_stock);
      const minMilli = toMilliQty(p.minimum_stock);
      const costCents = toCents(p.weighted_avg_cost) > 0 ? toCents(p.weighted_avg_cost) : toCents(p.purchase_price);
      totalValCents += Math.round((stkMilli / 1000) * costCents);
      if (minMilli > 0 && stkMilli <= minMilli) lowStockCount++;
    }

    const activeSuppliers = (db.prepare("SELECT COUNT(*) as c FROM suppliers WHERE is_active = 1").get() as { c: number }).c || 0;
    const expiredBatches = (
      db
        .prepare("SELECT COUNT(*) as c FROM inventory_batches WHERE CAST(quantity_remaining AS REAL) > 0 AND expiry_date IS NOT NULL AND expiry_date < ?")
        .get(today) as { c: number }
    ).c || 0;
    const nearBatches = (
      db
        .prepare(
          "SELECT COUNT(*) as c FROM inventory_batches WHERE CAST(quantity_remaining AS REAL) > 0 AND expiry_date IS NOT NULL AND expiry_date >= ? AND expiry_date <= ?"
        )
        .get(today, nearCutoff) as { c: number }
    ).c || 0;

    const recentGrns = db
      .prepare(
        `SELECT gr.id, gr.goods_receipt_number, gr.status, gr.received_date, s.supplier_name, il.location_name
         FROM goods_receipts gr
         JOIN suppliers s ON s.id = gr.supplier_id
         JOIN inventory_locations il ON il.id = gr.inventory_location_id
         ORDER BY gr.created_at DESC LIMIT 8`
      )
      .all();

    const recentTxs = db
      .prepare(
        `SELECT it.id, it.transaction_number, it.transaction_type, it.quantity, it.total_cost,
                it.created_at, p.product_name, il.location_name
         FROM inventory_transactions it
         JOIN products p ON p.id = it.product_id
         JOIN inventory_locations il ON il.id = it.inventory_location_id
         ORDER BY it.created_at DESC LIMIT 10`
      )
      .all();

    const locations = db.prepare("SELECT id, location_name FROM inventory_locations WHERE is_active = 1 ORDER BY location_name ASC").all() as Array<{
      id: string;
      location_name: string;
    }>;

    const stockByLocation = locations.map((loc) => {
      const rows = db
        .prepare(
          `SELECT ib.quantity, p.weighted_avg_cost, p.purchase_price
           FROM inventory_balances ib JOIN products p ON p.id = ib.product_id
           WHERE ib.inventory_location_id = ? AND CAST(ib.quantity AS REAL) > 0`
        )
        .all(loc.id) as Array<{ quantity: string; weighted_avg_cost: string; purchase_price: string }>;
      let qtyMilli = 0;
      let valCents = 0;
      for (const r of rows) {
        const q = toMilliQty(r.quantity);
        const c = toCents(r.weighted_avg_cost) > 0 ? toCents(r.weighted_avg_cost) : toCents(r.purchase_price);
        qtyMilli += q;
        valCents += Math.round((q / 1000) * c);
      }
      return {
        location_id: loc.id,
        location_name: loc.location_name,
        total_quantity: fromMilliQty(qtyMilli),
        total_value: fromCents(valCents),
        sku_count: rows.length,
      };
    });

    res.json({
      total_active_products: activeProducts.length,
      food_products_count: activeProducts.filter((p) => p.product_type === "food").length,
      drink_products_count: activeProducts.filter((p) => p.product_type === "drink" || p.product_type === "beverage").length,
      supply_products_count: activeProducts.filter((p) => p.product_type === "supply" || p.product_type === "ingredient").length,
      active_suppliers_count: activeSuppliers,
      total_inventory_value: fromCents(totalValCents),
      low_stock_products_count: lowStockCount,
      near_expiry_batches_count: nearBatches,
      expired_batches_count: expiredBatches,
      recent_goods_receipts: recentGrns,
      recent_inventory_transactions: recentTxs,
      stock_by_location: stockByLocation,
    });
  });

  // =========================================================================
  // 2. REPORT EXPORTS (/reports/:key)
  // =========================================================================
  router.get("/reports/:key", requirePermissions("reports.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const key = String(req.params.key || "").toLowerCase();
    const format = String(req.query.format || "json").toLowerCase();
    const today = addisDateNow();
    let rows: Array<Record<string, unknown>> = [];

    if (key === "inventory-valuation") {
      rows = db
        .prepare(
          `SELECT p.product_code, p.product_name, pc.category_name, il.location_name, ib.quantity,
                  p.weighted_avg_cost as unit_cost,
                  printf('%.2f', CAST(ib.quantity AS REAL) * CAST(CASE WHEN CAST(p.weighted_avg_cost AS REAL) > 0 THEN p.weighted_avg_cost ELSE p.purchase_price END AS REAL)) as total_value
           FROM inventory_balances ib
           JOIN products p ON p.id = ib.product_id
           JOIN product_categories pc ON pc.id = p.category_id
           JOIN inventory_locations il ON il.id = ib.inventory_location_id
           WHERE CAST(ib.quantity AS REAL) <> 0
           ORDER BY p.product_name ASC`
        )
        .all() as Array<Record<string, unknown>>;
    } else if (key === "low-stock") {
      rows = db
        .prepare(
          `SELECT p.product_code, p.product_name, pc.category_name, p.current_stock, p.minimum_stock, p.availability_status
           FROM products p JOIN product_categories pc ON pc.id = p.category_id
           WHERE p.is_active = 1 AND CAST(p.current_stock AS REAL) <= CAST(p.minimum_stock AS REAL)
           ORDER BY CAST(p.current_stock AS REAL) ASC`
        )
        .all() as Array<Record<string, unknown>>;
    } else if (key === "expiry") {
      rows = db
        .prepare(
          `SELECT p.product_code, p.product_name, il.location_name, b.batch_number, b.expiry_date,
                  b.quantity_remaining, b.quarantine_status,
                  CASE WHEN b.expiry_date IS NOT NULL AND b.expiry_date < ? THEN 'EXPIRED' ELSE 'NEAR_EXPIRY_OR_ACTIVE' END as expiry_flag
           FROM inventory_batches b
           JOIN products p ON p.id = b.product_id
           JOIN inventory_locations il ON il.id = b.inventory_location_id
           WHERE CAST(b.quantity_remaining AS REAL) > 0
           ORDER BY b.expiry_date ASC`
        )
        .all(today) as Array<Record<string, unknown>>;
    } else if (key === "stock-movements") {
      rows = db
        .prepare(
          `SELECT it.transaction_number, it.transaction_type, p.product_code, p.product_name,
                  il.location_name, it.quantity, it.balance_after, it.total_cost, it.notes, it.created_at
           FROM inventory_transactions it
           JOIN products p ON p.id = it.product_id
           JOIN inventory_locations il ON il.id = it.inventory_location_id
           ORDER BY it.created_at DESC LIMIT 300`
        )
        .all() as Array<Record<string, unknown>>;
    } else if (key === "stock-count-variance") {
      rows = db
        .prepare(
          `SELECT sc.count_number, sc.count_date, il.location_name, p.product_code, p.product_name,
                  sci.system_quantity, sci.counted_quantity, sci.variance_quantity, sc.status
           FROM stock_count_items sci
           JOIN stock_counts sc ON sc.id = sci.stock_count_id
           JOIN products p ON p.id = sci.product_id
           JOIN inventory_locations il ON il.id = sc.inventory_location_id
           ORDER BY sc.created_at DESC LIMIT 300`
        )
        .all() as Array<Record<string, unknown>>;
    } else if (key === "products") {
      rows = db
        .prepare(
          `SELECT p.product_code, p.product_name, pc.category_name, p.product_type, p.selling_price,
                  p.current_stock, p.availability_status, p.is_active
           FROM products p JOIN product_categories pc ON pc.id = p.category_id
           ORDER BY p.product_name ASC`
        )
        .all() as Array<Record<string, unknown>>;
    } else if (key === "suppliers") {
      rows = db
        .prepare("SELECT supplier_code, supplier_name, contact_person, phone_number, tin_number, is_active, payment_hold_status, risk_score FROM suppliers ORDER BY supplier_name ASC")
        .all() as Array<Record<string, unknown>>;
    } else if (key === "duplicate-revenue") {
      rows = db
        .prepare("SELECT alert_number, rule_code, risk_score, severity, title, status, explanation, created_at FROM duplicate_revenue_alerts ORDER BY created_at DESC LIMIT 200")
        .all() as Array<Record<string, unknown>>;
    } else if (key === "food-safety") {
      rows = db
        .prepare(
          `SELECT eq.equipment_code, eq.equipment_name, tl.recorded_temp_c, tl.status, tl.recorded_at, tl.notes
           FROM temperature_logs tl JOIN cold_chain_equipment eq ON eq.id = tl.equipment_id
           ORDER BY tl.recorded_at DESC LIMIT 200`
        )
        .all() as Array<Record<string, unknown>>;
    } else if (key === "workforce-meals") {
      rows = db
        .prepare("SELECT meal_number, meal_date, meal_value_etb, items_summary, created_at FROM staff_meals ORDER BY created_at DESC LIMIT 200")
        .all() as Array<Record<string, unknown>>;
    } else {
      res.status(404).json({ detail: `Unknown report key '${key}'.` });
      return;
    }

    if (format === "csv" || format === "xlsx") {
      const csv = "\uFEFF" + toCsvString(rows);
      res.setHeader("Content-Type", format === "xlsx" ? "application/vnd.ms-excel; charset=utf-8" : "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="selam_${key}_${today}.csv"`);
      res.send(csv);
      return;
    }
    res.json(rows);
  });

  // =========================================================================
  // 3. OWNER & GENERAL MANAGER REAL-TIME DASHBOARD + SSE STREAM
  // =========================================================================
  router.get("/owner/dashboard", requirePermissions("owner.dashboard.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const period = resolvePeriodRange(req.query as Record<string, string | undefined>);
    const rawPmFilter = req.query.payment_method ? String(req.query.payment_method).trim().toLowerCase() : "";
    const pmFilter = rawPmFilter === "all" ? "" : rawPmFilter;
    const cashierFilter = req.query.cashier_id ? String(req.query.cashier_id).trim() : "";

    const saleConds = ["s.business_date >= ?", "s.business_date <= ?"];
    const saleArgs: Array<string> = [period.start_date, period.end_date];
    appendPaymentMethodCondition(saleConds, saleArgs, pmFilter);
    if (cashierFilter) {
      saleConds.push("s.cashier_id = ?");
      saleArgs.push(cashierFilter);
    }

    const sales = db
      .prepare(
        `SELECT s.*, u.full_name as cashier_name
         FROM pos_sales s LEFT JOIN users u ON u.id = s.cashier_id
         WHERE ${saleConds.join(" AND ")}`
      )
      .all(...saleArgs) as Array<Record<string, unknown>>;

    let grossCents = 0;
    let netBeforeRefundsCents = 0;
    let discountCents = 0;
    let refundedCents = 0;
    let cancelledCents = 0;
    let voidedCents = 0;
    let cashCents = 0;
    let cardCents = 0;
    let digitalCents = 0;
    let otherCents = 0;
    let completedCount = 0;
    let totalCogsCents = 0;

    const hourBuckets = new Map<string, number>();
    const cashierMap = new Map<string, { cashier_id: string; cashier_name: string; tx_count: number; netCents: number; discCents: number; refCents: number; cancellations: number }>();

    const itemStmt = db.prepare("SELECT quantity, unit_cost FROM pos_sale_items WHERE sale_id = ?");

    for (const s of sales) {
      const status = String(s.status || "completed").toLowerCase();
      const gross = toCents(s.gross_amount);
      const disc = toCents(s.discount_amount);
      const net = toCents(s.net_amount);
      const ref = toCents(s.refunded_amount);
      const cid = String(s.cashier_id);
      const cname = String(s.cashier_name || "Cashier");

      if (!cashierMap.has(cid)) {
        cashierMap.set(cid, { cashier_id: cid, cashier_name: cname, tx_count: 0, netCents: 0, discCents: 0, refCents: 0, cancellations: 0 });
      }
      const cEntry = cashierMap.get(cid)!;

      if (status === "cancelled") {
        cancelledCents += net;
        cEntry.cancellations++;
        continue;
      }
      if (status === "voided") {
        voidedCents += net;
        cEntry.cancellations++;
        continue;
      }
      if (status === "reversed_duplicate") {
        continue;
      }

      completedCount++;
      grossCents += gross;
      discountCents += disc;
      netBeforeRefundsCents += net;
      refundedCents += ref;

      const netAfterRefund = Math.max(0, net - ref);
      cEntry.tx_count++;
      cEntry.netCents += netAfterRefund;
      cEntry.discCents += disc;
      cEntry.refCents += ref;

      const pm = String(s.payment_method || "cash").toLowerCase();
      if (pm === "cash") cashCents += netAfterRefund;
      else if (pm === "card") cardCents += netAfterRefund;
      else if (pm === "digital" || pm === "mobile_money" || pm === "telebirr" || pm === "cbe_birr") digitalCents += netAfterRefund;
      else otherCents += netAfterRefund;

      const hourStr = `${String(s.created_at || "").slice(11, 13) || "00"}:00`;
      hourBuckets.set(hourStr, (hourBuckets.get(hourStr) || 0) + netAfterRefund);

      const items = itemStmt.all(String(s.id)) as Array<{
        quantity: string;
        unit_cost: string;
      }>;
      for (const it of items) {
        totalCogsCents += Math.round((toMilliQty(it.quantity) / 1000) * toCents(it.unit_cost));
      }
    }

    // Include approved unlinked refunds (sale_id IS NULL) without double-counting linked refunds
    const unlinkedRefundConds = [
      "sale_id IS NULL",
      "status = 'completed'",
      "SUBSTR(COALESCE(completed_at, created_at), 1, 10) >= ?",
      "SUBSTR(COALESCE(completed_at, created_at), 1, 10) <= ?",
    ];
    const unlinkedRefundArgs: Array<string> = [period.start_date, period.end_date];
    if (pmFilter) {
      if (pmFilter === "digital") {
        unlinkedRefundConds.push("LOWER(payment_method) IN ('digital','mobile_money','telebirr','cbe_birr')");
      } else {
        unlinkedRefundConds.push("LOWER(payment_method) = ?");
        unlinkedRefundArgs.push(pmFilter);
      }
    }
    if (cashierFilter) {
      unlinkedRefundConds.push("cashier_id = ?");
      unlinkedRefundArgs.push(cashierFilter);
    }
    const unlinkedRefRow = db
      .prepare(`SELECT COALESCE(SUM(CAST(refund_amount AS REAL)), 0) as total FROM sale_refunds WHERE ${unlinkedRefundConds.join(" AND ")}`)
      .get(...unlinkedRefundArgs) as { total: number };
    refundedCents += Math.round((unlinkedRefRow.total || 0) * 100);

    const expRow = db
      .prepare("SELECT COALESCE(SUM(CAST(amount AS REAL)), 0) as total FROM expenses WHERE expense_date >= ? AND expense_date <= ? AND status = 'approved'")
      .get(period.start_date, period.end_date) as { total: number };
    const expensesCents = Math.round((expRow.total || 0) * 100);

    // Authoritative net sales = completed sales net of discounts minus refunds
    const netOperatingCents = netBeforeRefundsCents - refundedCents;
    const grossProfitCents = netOperatingCents - totalCogsCents;
    const estProfitCents = grossProfitCents - expensesCents;

    const reconRow = db
      .prepare(
        `SELECT COALESCE(SUM(CAST(cr.cash_shortage AS REAL)), 0) as shortage,
                COALESCE(SUM(CAST(cr.cash_overage AS REAL)), 0) as overage
         FROM cash_reconciliations cr
         JOIN cashier_shifts cs ON cs.id = cr.shift_id
         WHERE cs.business_date >= ? AND cs.business_date <= ?`
      )
      .get(period.start_date, period.end_date) as { shortage: number; overage: number };

    const bd = db.prepare("SELECT daily_sales_target_etb, target_metric FROM business_day_settings LIMIT 1").get() as
      | { daily_sales_target_etb: string; target_metric: string }
      | undefined;
    const targetCents = toCents(bd?.daily_sales_target_etb || "0");
    const metricVal = bd?.target_metric === "gross" ? grossCents : netOperatingCents;
    const targetPct = targetCents > 0 ? Math.min(200, Math.max(0, Math.round((metricVal / targetCents) * 100))) : 0;

    // Cashier shifts
    const shifts = db
      .prepare(
        `SELECT cs.id, cs.shift_number, u.full_name as cashier_name, cs.status, cs.opening_cash,
                cr.discrepancy_amount as discrepancy, COALESCE(cr.status, 'OPEN') as reconciliation_status
         FROM cashier_shifts cs
         JOIN users u ON u.id = cs.cashier_id
         LEFT JOIN cash_reconciliations cr ON cr.shift_id = cs.id
         WHERE cs.business_date >= ? AND cs.business_date <= ?
         ORDER BY cs.opened_at DESC LIMIT 30`
      )
      .all(period.start_date, period.end_date);

    // Inventory overview
    const products = db
      .prepare("SELECT id, current_stock, minimum_stock, weighted_avg_cost, purchase_price, availability_status, is_active FROM products WHERE is_active = 1")
      .all() as Array<Record<string, unknown>>;
    let invValCents = 0;
    let lowStock = 0;
    let outOfStock = 0;
    for (const p of products) {
      const stk = toMilliQty(p.current_stock);
      const min = toMilliQty(p.minimum_stock);
      const cost = toCents(p.weighted_avg_cost) > 0 ? toCents(p.weighted_avg_cost) : toCents(p.purchase_price);
      invValCents += Math.round((stk / 1000) * cost);
      if (stk <= 0 || p.availability_status === "OUT_OF_STOCK") outOfStock++;
      else if (min > 0 && stk <= min) lowStock++;
    }
    const nearDate = new Date(`${addisDateNow()}T00:00:00Z`);
    nearDate.setUTCDate(nearDate.getUTCDate() + 14);
    const expiringCount = (
      db
        .prepare("SELECT COUNT(*) as c FROM inventory_batches WHERE CAST(quantity_remaining AS REAL) > 0 AND expiry_date IS NOT NULL AND expiry_date <= ?")
        .get(nearDate.toISOString().slice(0, 10)) as { c: number }
    ).c || 0;

    const stockLossRow = db
      .prepare(
        `SELECT COALESCE(SUM(ABS(CAST(total_cost AS REAL))), 0) as loss
         FROM inventory_transactions
         WHERE LOWER(transaction_type) IN (
           'wastage', 'damage', 'expiry', 'expired_disposal', 'stock_count_loss',
           'stock adjustment decrease', 'stock count shortage'
         )
           AND SUBSTR(created_at, 1, 10) >= ? AND SUBSTR(created_at, 1, 10) <= ?`
      )
      .get(period.start_date, period.end_date) as { loss: number };

    // Procurement overview (invoiced spend + confirmed GRNs not yet invoiced in period, zero double counting)
    const invoicedSpendRow = db
      .prepare(
        `SELECT COALESCE(SUM(CAST(si.received_amount AS REAL)), 0) as spend
         FROM supplier_invoices si
         WHERE si.invoice_date >= ? AND si.invoice_date <= ? AND si.match_status <> 'REJECTED'`
      )
      .get(period.start_date, period.end_date) as { spend: number };
    const uninvoicedGrnRow = db
      .prepare(
        `SELECT COALESCE(SUM(CAST(gri.accepted_quantity AS REAL) * CAST(gri.unit_cost AS REAL)), 0) as spend
         FROM goods_receipt_items gri
         JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
         WHERE gr.status = 'confirmed'
           AND gr.received_date >= ? AND gr.received_date <= ?
           AND NOT EXISTS (
             SELECT 1 FROM supplier_invoices si WHERE si.goods_receipt_id = gr.id AND si.match_status <> 'REJECTED'
           )`
      )
      .get(period.start_date, period.end_date) as { spend: number };
    const receivedProcurementSpendCents = Math.round(((invoicedSpendRow.spend || 0) + (uninvoicedGrnRow.spend || 0)) * 100);

    const pendingPoApprovals = (db.prepare("SELECT COUNT(*) as c FROM purchase_orders WHERE status = 'submitted'").get() as { c: number }).c || 0;
    const totalPos = (
      db.prepare("SELECT COUNT(*) as c FROM purchase_orders WHERE order_date >= ? AND order_date <= ?").get(period.start_date, period.end_date) as {
        c: number;
      }
    ).c || 0;

    // Security & SMS overview
    const openAlerts =
      (
        db
          .prepare("SELECT COUNT(*) as c FROM financial_alerts WHERE status IN ('NEW','open','acknowledged','investigating','under_review','escalated')")
          .get() as { c: number }
      ).c || 0;
    const critAlerts =
      (
        db
          .prepare("SELECT COUNT(*) as c FROM financial_alerts WHERE severity = 'critical' AND status IN ('NEW','open','acknowledged','investigating','under_review','escalated')")
          .get() as { c: number }
      ).c || 0;
    const dupOpen =
      (
        db
          .prepare("SELECT COUNT(*) as c FROM duplicate_revenue_alerts WHERE status IN ('NEW','open','UNDER_INVESTIGATION','under_review')")
          .get() as { c: number }
      ).c || 0;
    const invSecOpen =
      (
        db
          .prepare("SELECT COUNT(*) as c FROM inventory_security_alerts WHERE status IN ('open','under_review')")
          .get() as { c: number }
      ).c || 0;
    const cancellationAttempts =
      (
        db
          .prepare(
            `SELECT COUNT(*) as c FROM sale_cancellations
             WHERE SUBSTR(created_at, 1, 10) >= ? AND SUBSTR(created_at, 1, 10) <= ?
               AND (classification = 'unauthorized_attempt' OR status IN ('pending', 'rejected'))`
          )
          .get(period.start_date, period.end_date) as { c: number }
      ).c || 0;
    const failedLogins = (
      db
        .prepare("SELECT COUNT(*) as c FROM audit_logs WHERE action = 'LOGIN_FAILED' AND SUBSTR(created_at, 1, 10) >= ? AND SUBSTR(created_at, 1, 10) <= ?")
        .get(period.start_date, period.end_date) as { c: number }
    ).c || 0;
    const recentAlerts = db
      .prepare("SELECT id, alert_number, category, severity, title, status, amount_etb, created_at FROM financial_alerts ORDER BY created_at DESC LIMIT 8")
      .all();

    const smsCountsRows = db.prepare("SELECT status, COUNT(*) as c FROM sms_outbox GROUP BY status").all() as Array<{ status: string; c: number }>;
    const smsCounts: Record<string, number> = {};
    let totalSms = 0;
    let deliveredSms = 0;
    for (const r of smsCountsRows) {
      smsCounts[r.status] = r.c;
      totalSms += r.c;
      if (r.status === "DELIVERED" || r.status === "SENT" || r.status === "SENT_UNCONFIRMED") deliveredSms += r.c;
    }
    const gw = db.prepare("SELECT provider_name, health_status FROM sms_gateway_configs WHERE is_active = 1 ORDER BY is_primary DESC LIMIT 1").get() as
      | { provider_name: string; health_status: string }
      | undefined;

    // Charts — respect active payment_method and cashier_id filters
    const chartConds = ["s.business_date >= ?", "s.business_date <= ?", "s.status = 'completed'"];
    const chartArgs: Array<string> = [period.start_date, period.end_date];
    appendPaymentMethodCondition(chartConds, chartArgs, pmFilter);
    if (cashierFilter) {
      chartConds.push("s.cashier_id = ?");
      chartArgs.push(cashierFilter);
    }

    const salesByProduct = db
      .prepare(
        `SELECT psi.product_name, printf('%.3f', SUM(CAST(psi.quantity AS REAL))) as quantity,
                printf('%.2f', SUM(CAST(psi.line_total AS REAL))) as revenue
         FROM pos_sale_items psi
         JOIN pos_sales s ON s.id = psi.sale_id
         WHERE ${chartConds.join(" AND ")}
         GROUP BY psi.product_id, psi.product_name
         ORDER BY SUM(CAST(psi.line_total AS REAL)) DESC LIMIT 8`
      )
      .all(...chartArgs);

    const salesByCategory = db
      .prepare(
        `SELECT pc.category_name as category, printf('%.2f', SUM(CAST(psi.line_total AS REAL))) as revenue
         FROM pos_sale_items psi
         JOIN pos_sales s ON s.id = psi.sale_id
         JOIN products p ON p.id = psi.product_id
         JOIN product_categories pc ON pc.id = p.category_id
         WHERE ${chartConds.join(" AND ")}
         GROUP BY pc.id, pc.category_name
         ORDER BY SUM(CAST(psi.line_total AS REAL)) DESC LIMIT 8`
      )
      .all(...chartArgs);

    const openExcursions = (db.prepare("SELECT COUNT(*) as c FROM temperature_excursions WHERE status = 'open'").get() as { c: number }).c || 0;
    const activeQuarantines = (db.prepare("SELECT COUNT(*) as c FROM food_quarantines WHERE status = 'quarantined'").get() as { c: number }).c || 0;

    res.json({
      period,
      financial_overview: {
        gross_sales: fromCents(grossCents),
        net_sales: fromCents(netOperatingCents),
        cogs_total: fromCents(totalCogsCents),
        gross_profit: fromCents(grossProfitCents),
        total_transactions: completedCount,
        cash_sales: fromCents(cashCents),
        card_sales: fromCents(cardCents),
        digital_sales: fromCents(digitalCents),
        other_sales: fromCents(otherCents),
        total_refunds: fromCents(refundedCents),
        total_cancelled_sales: fromCents(cancelledCents),
        total_voided_sales: fromCents(voidedCents),
        total_discounts: fromCents(discountCents),
        total_expenses: fromCents(expensesCents),
        net_operating_sales: fromCents(netOperatingCents),
        estimated_operating_profit: fromCents(estProfitCents),
        sales_target: fromCents(targetCents),
        sales_target_progress_pct: targetPct,
        cash_shortage: (reconRow.shortage || 0).toFixed(2),
        cash_overage: (reconRow.overage || 0).toFixed(2),
      },
      cashier_overview: {
        open_shifts_count: shifts.filter((s: any) => s.status === "open").length,
        reconciled_shifts_count: shifts.filter((s: any) => s.status !== "open").length,
        cashier_performance: Array.from(cashierMap.values()).map((c) => ({
          cashier_id: c.cashier_id,
          cashier_name: c.cashier_name,
          tx_count: c.tx_count,
          net_sales: fromCents(c.netCents),
          discounts: fromCents(c.discCents),
          refunds: fromCents(c.refCents),
          cancellations: c.cancellations,
          avg_ticket: c.tx_count > 0 ? fromCents(Math.round(c.netCents / c.tx_count)) : "0.00",
        })),
        shifts,
      },
      inventory_overview: {
        total_inventory_value: fromCents(invValCents),
        active_products_count: products.length,
        low_stock_count: lowStock,
        out_of_stock_count: outOfStock,
        expiring_batches_count: expiringCount,
        stock_loss_value_etb: (stockLossRow.loss || 0).toFixed(2),
        open_inventory_security_alerts: invSecOpen,
      },
      procurement_overview: {
        received_procurement_spend: fromCents(receivedProcurementSpendCents),
        pending_po_approvals: pendingPoApprovals,
        total_pos_in_period: totalPos,
      },
      security_overview: {
        open_alerts_count: openAlerts + invSecOpen,
        critical_alerts_count: critAlerts,
        unauthorized_cancellation_attempts: cancellationAttempts,
        duplicate_attempts: dupOpen,
        failed_logins: failedLogins,
        open_temperature_excursions: openExcursions,
        active_quarantines: activeQuarantines,
        recent_alerts: recentAlerts,
      },
      sms_overview: {
        gateway_name: gw?.provider_name || "local_outbox_simulator",
        gateway_health: gw?.health_status || "unconfigured",
        counts: smsCounts,
        delivery_success_rate_pct: totalSms > 0 ? Math.round((deliveredSms / totalSms) * 100) : 0,
        backlog_count: (smsCounts["QUEUED"] || 0) + (smsCounts["FAILED"] || 0),
      },
      charts: {
        sales_by_hour: Array.from(hourBuckets.entries())
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([hour, cents]) => ({ hour, amount: fromCents(cents) })),
        sales_by_product: salesByProduct,
        sales_by_category: salesByCategory,
        payment_distribution: [
          { method: "cash", amount: fromCents(cashCents) },
          { method: "card", amount: fromCents(cardCents) },
          { method: "digital", amount: fromCents(digitalCents) },
          { method: "other", amount: fromCents(otherCents) },
        ].filter((d) => toCents(d.amount) > 0),
      },
    });
  });

  router.get("/owner/events/stream", requirePermissions("owner.dashboard.view"), (req: AuthedRequest, res: Response) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ timestamp_utc: utcNowIso() })}\n\n`);
    registerSseClient(res);
    const timer = setInterval(() => {
      if (!res.writableEnded) {
        res.write(`: heartbeat\n\n`);
      }
    }, 25000);
    req.on("close", () => clearInterval(timer));
  });

  router.get("/super-admin/overview", requireSuperAdmin, (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const totalUsers = (db.prepare("SELECT COUNT(*) as c FROM users").get() as { c: number }).c || 0;
    const lockedUsers = (db.prepare("SELECT COUNT(*) as c FROM users WHERE locked_until IS NOT NULL AND locked_until > ?").get(utcNowIso()) as { c: number }).c || 0;
    const openAlerts =
      (
        db
          .prepare("SELECT COUNT(*) as c FROM financial_alerts WHERE status IN ('NEW','open','acknowledged','investigating','under_review','escalated')")
          .get() as { c: number }
      ).c || 0;
    const failedSms = (db.prepare("SELECT COUNT(*) as c FROM sms_outbox WHERE status = 'FAILED'").get() as { c: number }).c || 0;
    const highAudits = (db.prepare("SELECT COUNT(*) as c FROM audit_logs WHERE severity IN ('high','critical')").get() as { c: number }).c || 0;
    res.json({
      super_admin_username: req.currentUser!.username,
      total_users: totalUsers,
      locked_users: lockedUsers,
      open_security_alerts: openAlerts,
      failed_sms_count: failedSms,
      high_severity_audit_events: highAudits,
    });
  });
}
