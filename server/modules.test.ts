import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { createApiApp } from "../server.ts";
import { openDatabase, resolveUploadsDir } from "./db.ts";
import { authRateLimiter } from "./security.ts";

let tempDir: string;
let dbPath: string;
let db: DatabaseSync;
let server: http.Server;
let baseUrl: string;
const createdUploadFiles: string[] = [];

const SA_USER = "superadmin.mod";
const SA_PASS = "selammodpass";

// Valid 1x1 PNG buffer (exact magic bytes + minimal IHDR/IDAT/IEND)
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

async function jsonReq(
  pathname: string,
  options: RequestInit = {}
): Promise<{ status: number; headers: Headers; body: any }> {
  const res = await fetch(`${baseUrl}${pathname}`, options);
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body };
}

async function login(username: string, password: string, portal: "super_admin" | "staff") {
  const endpoint = portal === "super_admin" ? "/auth/super-admin/login" : "/auth/login";
  const res = await jsonReq(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password, portal }),
  });
  assert.equal(res.status, 200, `Expected 200 login for ${username} on ${portal}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return {
    user: res.body.user,
    token: res.body.access_token as string,
    headers: {
      Authorization: `Bearer ${res.body.access_token}`,
      "Content-Type": "application/json",
    },
  };
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "selam-mod-qa-"));
  dbPath = path.join(tempDir, "test_modules.db");
  db = openDatabase(dbPath);
  authRateLimiter.clearAll();

  const app = createApiApp({ getDatabase: () => db });
  server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind ephemeral modules test server.");
  }
  baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  // Initialize Super Admin once for all module suites
  const setupRes = await jsonReq("/auth/super-admin/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      full_name: "Modules QA Super Admin",
      username: SA_USER,
      password: SA_PASS,
      confirm_password: SA_PASS,
    }),
  });
  assert.equal(setupRes.status, 201);
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
  for (const f of createdUploadFiles) {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch {
      // ignore cleanup failures
    }
  }
});

describe("SELAM Cafeteria End-to-End Operational & Security Modules Verification", () => {
  let saHeaders: Record<string, string>;
  let gmHeaders: Record<string, string>;
  let cashierHeaders: Record<string, string>;
  let storekeeperHeaders: Record<string, string>;
  let purchasingHeaders: Record<string, string>;
  let financeHeaders: Record<string, string>;

  let cashierUserId: string;
  let counterLocId: string;
  let mainStoreLocId: string;
  let pcsUnitId: string;
  let testProductId: string;
  let supplierId: string;

  test("Suite 1: Super Admin login, multi-role staff setup, and strict General Manager Payroll isolation", async () => {
    const sa = await login(SA_USER, SA_PASS, "super_admin");
    saHeaders = sa.headers;

    // Super Admin MUST NOT bypass General Manager isolation on Payroll endpoints
    const saPayrollDash = await jsonReq("/payroll/dashboard", { headers: saHeaders });
    assert.equal(saPayrollDash.status, 403);
    const saPayrollPeriods = await jsonReq("/payroll/periods", { headers: saHeaders });
    assert.equal(saPayrollPeriods.status, 403);

    const rolesRes = await jsonReq("/roles", { headers: saHeaders });
    assert.equal(rolesRes.status, 200);
    const roleMap = new Map<string, string>(rolesRes.body.map((r: any) => [r.role_name, r.id]));

    const staffUsers = [
      { username: "gm.mod", full_name: "General Manager QA", role: "General Manager" },
      { username: "cashier.mod", full_name: "Cashier QA", role: "Cashier" },
      { username: "storekeeper.mod", full_name: "Storekeeper QA", role: "Storekeeper" },
      { username: "purchasing.mod", full_name: "Purchasing Officer QA", role: "Purchasing Officer" },
      { username: "finance.mod", full_name: "Finance Officer QA", role: "Finance Officer" },
    ];
    const staffPw = "staffmodpass";

    for (const u of staffUsers) {
      const roleId = roleMap.get(u.role);
      assert.ok(roleId, `Missing role ${u.role}`);
      const cr = await jsonReq("/users", {
        method: "POST",
        headers: saHeaders,
        body: JSON.stringify({
          full_name: u.full_name,
          username: u.username,
          role_id: roleId,
          password: staffPw,
          confirm_password: staffPw,
          must_change_password: false,
        }),
      });
      assert.equal(cr.status, 201, `Failed to create ${u.username}: ${JSON.stringify(cr.body)}`);
    }

    const gm = await login("gm.mod", staffPw, "staff");
    gmHeaders = gm.headers;
    const cashier = await login("cashier.mod", staffPw, "staff");
    cashierHeaders = cashier.headers;
    cashierUserId = cashier.user.id;
    storekeeperHeaders = (await login("storekeeper.mod", staffPw, "staff")).headers;
    purchasingHeaders = (await login("purchasing.mod", staffPw, "staff")).headers;
    financeHeaders = (await login("finance.mod", staffPw, "staff")).headers;

    // General Manager accesses Payroll cleanly (200), while Cashier & Finance are denied (403)
    const gmDash = await jsonReq("/payroll/dashboard", { headers: gmHeaders });
    assert.equal(gmDash.status, 200);
    assert.equal((await jsonReq("/payroll/dashboard", { headers: cashierHeaders })).status, 403);
    assert.equal((await jsonReq("/payroll/dashboard", { headers: financeHeaders })).status, 403);

    // Resolve locations & unit IDs for downstream suites
    const locs = await jsonReq("/inventory/locations", { headers: saHeaders });
    assert.equal(locs.status, 200);
    counterLocId = locs.body.find((l: any) => l.location_name === "Cafeteria Counter")?.id;
    mainStoreLocId = locs.body.find((l: any) => l.location_name === "Main Store")?.id;
    assert.ok(counterLocId && mainStoreLocId);

    const units = await jsonReq("/units", { headers: saHeaders });
    assert.equal(units.status, 200);
    pcsUnitId = units.body.find((u: any) => u.abbreviation === "pcs")?.id;
    assert.ok(pcsUnitId);
  });

  test("Suite 2: Product creation (+ inline category), magic-byte PNG image upload, forged file rejection, and image retrieval", async () => {
    const prodRes = await jsonReq("/products", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        product_name: "Special Injera Tibs",
        product_name_am: "ልዩ ጥብስ",
        new_category_name: "Hospital Specials",
        product_type: "food",
        unit_id: pcsUnitId,
        purchase_price: "100.00",
        selling_price: "250.00",
        initial_stock: "10.000",
        minimum_stock: "2.000",
        inventory_location_id: counterLocId,
      }),
    });
    assert.equal(prodRes.status, 201);
    testProductId = prodRes.body.id;
    assert.equal(prodRes.body.category_name, "Hospital Specials");

    // Valid PNG base64 upload succeeds (201) and persists file on disk
    const imgRes = await jsonReq(`/products/${testProductId}/image`, {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        image_data_url: TINY_PNG_DATA_URL,
        filename: "tibs.png",
        capture_source: "camera",
        is_primary: true,
      }),
    });
    assert.equal(imgRes.status, 201);
    assert.ok(imgRes.body.image_url?.startsWith("/api/v1/uploads/products/prod_"));
    assert.equal(imgRes.body.images.length, 1);

    const uploadedFileName = path.basename(imgRes.body.image_url);
    createdUploadFiles.push(path.join(resolveUploadsDir(), "products", uploadedFileName));

    // Fetch served image directly
    const imgFetch = await fetch(`${baseUrl}/uploads/products/${uploadedFileName}`);
    assert.equal(imgFetch.status, 200);
    const buf = Buffer.from(await imgFetch.arrayBuffer());
    assert.equal(buf[0], 0x89);
    assert.equal(buf[1], 0x50); // 'P'

    // Reject forged executable / non-image bytes even with image/png data URL prefix
    const forgedExeBase64 = Buffer.from("MZ\x90\x00ThisIsNotAPNGExecutable").toString("base64");
    const forgedRes = await jsonReq(`/products/${testProductId}/image`, {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        image_data_url: `data:image/png;base64,${forgedExeBase64}`,
        filename: "malware.png",
      }),
    });
    assert.equal(forgedRes.status, 400);
  });

  test("Suite 3: Granular availability control blocks POS unless authorized override is provided, and syncs customer menu", async () => {
    // Mark OUT_OF_STOCK
    const outRes = await jsonReq(`/products/${testProductId}/availability`, {
      method: "PATCH",
      headers: cashierHeaders,
      body: JSON.stringify({ availability_status: "OUT_OF_STOCK", reason: "Kitchen ran out" }),
    });
    assert.equal(outRes.status, 200);
    assert.equal(outRes.body.availability_status, "OUT_OF_STOCK");

    // Customer menu reflects OUT_OF_STOCK item with image
    const menuRes = await jsonReq("/customer-menu", { headers: cashierHeaders });
    assert.equal(menuRes.status, 200);
    const menuItem = menuRes.body.find((p: any) => p.id === testProductId);
    assert.ok(menuItem);
    assert.equal(menuItem.availability_status, "OUT_OF_STOCK");
    assert.ok(menuItem.image_url);

    // Cashier POS sale without override fails (400)
    const blockedSale = await jsonReq("/pos/sales", {
      method: "POST",
      headers: cashierHeaders,
      body: JSON.stringify({
        payment_method: "cash",
        items: [{ product_id: testProductId, quantity: "1" }],
      }),
    });
    assert.equal(blockedSale.status, 400);

    // Cashier lacks products.availability.override -> 403 even when passing override_availability: true
    const cashierOverride = await jsonReq("/pos/sales", {
      method: "POST",
      headers: cashierHeaders,
      body: JSON.stringify({
        payment_method: "cash",
        override_availability: true,
        override_reason: "Testing unauthorized override",
        items: [{ product_id: testProductId, quantity: "1" }],
      }),
    });
    assert.equal(cashierOverride.status, 403);

    // Super Admin (with products.availability.override) overrides cleanly -> 201 and creates audit log in product_override_logs
    const adminOverride = await jsonReq("/pos/sales", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        payment_method: "cash",
        override_availability: true,
        override_reason: "Last plated portion reserved for ward patient",
        items: [{ product_id: testProductId, quantity: "1" }],
      }),
    });
    assert.equal(adminOverride.status, 201);
    const ovRow = db
      .prepare("SELECT * FROM product_override_logs WHERE sale_id = ?")
      .get(adminOverride.body.id) as any;
    assert.ok(ovRow);
    assert.equal(ovRow.previous_status, "OUT_OF_STOCK");

    // Restore AVAILABLE for next tests (remaining counter stock is 9.000)
    const backRes = await jsonReq(`/products/${testProductId}/availability`, {
      method: "PATCH",
      headers: saHeaders,
      body: JSON.stringify({ availability_status: "AVAILABLE", reason: "Replenished" }),
    });
    assert.equal(backRes.status, 200);
  });

  test("Suite 4: Oversell protection & expired inventory batch blocking", async () => {
    // Request 15 units when only 9 exist -> rejected (400) and stock remains unchanged
    const oversell = await jsonReq("/pos/sales", {
      method: "POST",
      headers: cashierHeaders,
      body: JSON.stringify({
        payment_method: "cash",
        items: [{ product_id: testProductId, quantity: "15" }],
      }),
    });
    assert.equal(oversell.status, 400);

    // Create product backed strictly by an expired batch at Cafeteria Counter
    const expProd = await jsonReq("/products", {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        product_name: "Fresh Milk Carton",
        product_type: "drink",
        unit_id: pcsUnitId,
        purchase_price: "40.00",
        selling_price: "70.00",
        initial_stock: "5.000",
        inventory_location_id: counterLocId,
        expiry_tracking_enabled: true,
      }),
    });
    assert.equal(expProd.status, 201);

    db.prepare(
      `INSERT INTO inventory_batches (
        id, product_id, inventory_location_id, batch_number, quantity_received, quantity_remaining, unit_cost, expiry_date, quarantine_status, created_at
      ) VALUES (?, ?, ?, 'EXP-BATCH-01', '5.000', '5.000', '40.00', '2020-01-01', 'clear', ?)`
    ).run(crypto.randomUUID(), expProd.body.id, counterLocId, new Date().toISOString());

    const sellExpired = await jsonReq("/pos/sales", {
      method: "POST",
      headers: cashierHeaders,
      body: JSON.stringify({
        payment_method: "cash",
        items: [{ product_id: expProd.body.id, quantity: "1" }],
      }),
    });
    assert.equal(sellExpired.status, 400);
    assert.ok(String(sellExpired.body.detail).toLowerCase().includes("expired"));
  });

  test("Suite 5: Cash reconciliation Expected Cash isolates Cash from Card & Staff Meals, enforces segregation & reopen reason", async () => {
    // Open cashier shift with 500.00 ETB float
    const openShift = await jsonReq("/pos/shifts/open", {
      method: "POST",
      headers: cashierHeaders,
      body: JSON.stringify({ opening_cash: "500.00", device_id: "TEST-POS-01" }),
    });
    assert.equal(openShift.status, 201);
    const shiftId = openShift.body.id;

    // 1. Cash Sale: 2 x 250 = 500.00
    const cashSale = await jsonReq("/pos/sales", {
      method: "POST",
      headers: cashierHeaders,
      body: JSON.stringify({
        shift_id: shiftId,
        payment_method: "cash",
        receipt_number: "RCP-CASH-100",
        items: [{ product_id: testProductId, quantity: "2" }],
      }),
    });
    assert.equal(cashSale.status, 201);

    // 2. Card Sale: 1 x 250 = 250.00 (MUST NOT affect Expected Cash)
    const cardSale = await jsonReq("/pos/sales", {
      method: "POST",
      headers: cashierHeaders,
      body: JSON.stringify({
        shift_id: shiftId,
        payment_method: "card",
        receipt_number: "RCP-CARD-101",
        items: [{ product_id: testProductId, quantity: "1" }],
      }),
    });
    assert.equal(cardSale.status, 201);

    // 3. Staff Meal: 1 x 250 (MUST NOT affect Expected Cash)
    const mealSale = await jsonReq("/pos/sales", {
      method: "POST",
      headers: cashierHeaders,
      body: JSON.stringify({
        shift_id: shiftId,
        transaction_kind: "staff_meal",
        items: [{ product_id: testProductId, quantity: "1" }],
      }),
    });
    assert.equal(mealSale.status, 201);
    assert.equal(mealSale.body.payment_method, "staff_benefit");

    // 4. Cash Drop: 150.00 + Cash Inflow: 50.00
    assert.equal(
      (
        await jsonReq(`/pos/shifts/${shiftId}/cash-movements`, {
          method: "POST",
          headers: cashierHeaders,
          body: JSON.stringify({ movement_type: "cash_drop", amount: "150.00", reason: "Mid-shift safe drop" }),
        })
      ).status,
      201
    );
    assert.equal(
      (
        await jsonReq(`/pos/shifts/${shiftId}/cash-movements`, {
          method: "POST",
          headers: cashierHeaders,
          body: JSON.stringify({ movement_type: "cash_inflow", amount: "50.00", reason: "Change float added" }),
        })
      ).status,
      201
    );

    // Expected Cash = 500 (open) + 500 (cash sale) + 50 (inflow) - 150 (drop) = 900.00
    // Actual counted = 880.00 => Cash Shortage = 20.00
    const recRes = await jsonReq(`/pos/shifts/${shiftId}/reconcile`, {
      method: "POST",
      headers: cashierHeaders,
      body: JSON.stringify({
        actual_counted_cash: "880.00",
        denomination_breakdown: { "200": 4, "50": 1, "10": 3 },
        notes: "End of shift count",
      }),
    });
    assert.equal(recRes.status, 201);
    assert.equal(recRes.body.expected_cash, "900.00");
    assert.equal(recRes.body.cash_shortage, "20.00");
    assert.equal(recRes.body.status, "CASH_SHORTAGE");

    // Segregation of duties: Finance Officer verifies independently -> 200; self-verify blocked if attempted
    db.prepare("UPDATE cash_reconciliations SET cashier_id = ? WHERE id = ?").run(cashierUserId, recRes.body.id);
    const verifyRes = await jsonReq(`/finance/reconciliations/${recRes.body.id}/verify`, {
      method: "POST",
      headers: financeHeaders,
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.status, "verified");

    // Reopen requires valid audit reason
    const badReopen = await jsonReq(`/finance/reconciliations/${recRes.body.id}/reopen`, {
      method: "POST",
      headers: financeHeaders,
      body: JSON.stringify({ reason: "no" }),
    });
    assert.equal(badReopen.status, 422);

    const goodReopen = await jsonReq(`/finance/reconciliations/${recRes.body.id}/reopen`, {
      method: "POST",
      headers: financeHeaders,
      body: JSON.stringify({ reason: "Recounting 20 ETB missing voucher" }),
    });
    assert.equal(goodReopen.status, 200);
    assert.equal(goodReopen.body.status, "reopened");
  });

  test("Suite 6: Duplicate Revenue detection (Rule D exact receipt match) & non-destructive reversal", async () => {
    // Manual income entry duplicating RCP-CASH-100 from Suite 5
    const dupManual = await jsonReq("/finance/manual-income", {
      method: "POST",
      headers: financeHeaders,
      body: JSON.stringify({
        receipt_number: "RCP-CASH-100",
        payment_method: "cash",
        amount: "500.00",
        description: "End of day manual cash log",
      }),
    });
    assert.equal(dupManual.status, 201);
    const manualId = dupManual.body.id;

    const alertsRes = await jsonReq("/security/duplicate-revenue", { headers: financeHeaders });
    assert.equal(alertsRes.status, 200);
    const dupAlert = alertsRes.body.find(
      (a: any) => a.rule_code === "RULE_D_MANUAL_SYSTEM_REF" && a.record_a_id === manualId
    );
    assert.ok(dupAlert, "Expected RULE_D_MANUAL_SYSTEM_REF alert to be generated");

    // Finance Officer attempts to reverse their own manual entry -> blocked by segregation (403)
    const selfReverse = await jsonReq(`/security/duplicate-revenue/${dupAlert.id}/resolve`, {
      method: "POST",
      headers: financeHeaders,
      body: JSON.stringify({
        status: "CONFIRMED_DUPLICATE",
        resolution_type: "REVERSE_MANUAL",
        resolution_notes: "Self reversal attempt",
        reverse_record_type: "manual_income",
        reverse_record_id: manualId,
      }),
    });
    assert.equal(selfReverse.status, 403);

    // Super Admin resolves & reverses manual entry non-destructively
    const resolved = await jsonReq(`/security/duplicate-revenue/${dupAlert.id}/resolve`, {
      method: "POST",
      headers: saHeaders,
      body: JSON.stringify({
        status: "CONFIRMED_DUPLICATE",
        resolution_type: "REVERSE_MANUAL",
        resolution_notes: "Verified duplicate manual sheet entry for RCP-CASH-100",
        reverse_record_type: "manual_income",
        reverse_record_id: manualId,
      }),
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.status, "CONFIRMED_DUPLICATE");

    const manualRow = db.prepare("SELECT status FROM manual_income_entries WHERE id = ?").get(manualId) as { status: string };
    assert.equal(manualRow.status, "reversed");
  });

  test("Suite 7: Blind Stock Count masks system quantities for counter & triggers Inventory Security Alert on shortage variance", async () => {
    // Storekeeper has inventory.count but NOT inventory.approve_adjustments
    const countRes = await jsonReq("/inventory/stock-counts", {
      method: "POST",
      headers: storekeeperHeaders,
      body: JSON.stringify({
        inventory_location_id: counterLocId,
        is_blind_count: true,
        notes: "Evening blind audit",
        items: [{ product_id: testProductId, counted_quantity: "1.000" }],
      }),
    });
    assert.equal(countRes.status, 201);

    // Storekeeper sees "BLIND" for draft blind count
    const skView = await jsonReq("/inventory/stock-counts", { headers: storekeeperHeaders });
    assert.equal(skView.status, 200);
    const skCount = skView.body.find((c: any) => c.id === countRes.body.id);
    assert.equal(skCount.items[0].system_quantity, "BLIND");
    assert.equal(skCount.items[0].variance_quantity, "BLIND");

    // Super Admin (has inventory.approve_adjustments) sees real figures
    const saView = await jsonReq("/inventory/stock-counts", { headers: saHeaders });
    const saCount = saView.body.find((c: any) => c.id === countRes.body.id);
    assert.notEqual(saCount.items[0].system_quantity, "BLIND");

    // Submit triggers HIGH_STOCK_COUNT_VARIANCE inventory security alert
    const subRes = await jsonReq(`/inventory/stock-counts/${countRes.body.id}/submit`, {
      method: "POST",
      headers: storekeeperHeaders,
    });
    assert.equal(subRes.status, 200);

    const invAlerts = await jsonReq("/inventory/security/alerts", { headers: saHeaders });
    assert.equal(invAlerts.status, 200);
    const foundAlert = invAlerts.body.find((a: any) => a.rule_code === "HIGH_STOCK_COUNT_VARIANCE" && a.product_id === testProductId);
    assert.ok(foundAlert, "Expected HIGH_STOCK_COUNT_VARIANCE security alert");
  });

  test("Suite 8: Supplier Bank Change Hold (ON_HOLD) & 3-Way Invoice Mismatch (MISMATCH_HOLD) block Supplier Payments", async () => {
    // Create supplier
    const supRes = await jsonReq("/suppliers", {
      method: "POST",
      headers: purchasingHeaders,
      body: JSON.stringify({
        supplier_name: "Abyssinia Fresh Foods PLC",
        tin_number: "0099887766",
        bank_name: "Commercial Bank of Ethiopia",
        bank_account_number: "1000123456789",
      }),
    });
    assert.equal(supRes.status, 201);
    supplierId = supRes.body.id;

    // Create, submit & approve PO (10 pcs @ 100.00 = 1000.00)
    const poRes = await jsonReq("/purchase-orders", {
      method: "POST",
      headers: purchasingHeaders,
      body: JSON.stringify({
        supplier_id: supplierId,
        items: [{ product_id: testProductId, ordered_quantity: "10.000", unit_cost: "100.00", unit_id: pcsUnitId }],
      }),
    });
    assert.equal(poRes.status, 201);
    const poId = poRes.body.id;
    const poItemId = poRes.body.items[0].id;

    assert.equal((await jsonReq(`/purchase-orders/${poId}/submit`, { method: "POST", headers: purchasingHeaders })).status, 200);
    assert.equal((await jsonReq(`/purchase-orders/${poId}/approve`, { method: "POST", headers: saHeaders })).status, 200);

    // Receive & confirm GRN for all 10 pcs @ 100.00
    const grnRes = await jsonReq("/goods-receipts", {
      method: "POST",
      headers: storekeeperHeaders,
      body: JSON.stringify({
        purchase_order_id: poId,
        inventory_location_id: mainStoreLocId,
        items: [
          {
            purchase_order_item_id: poItemId,
            product_id: testProductId,
            accepted_quantity: "10.000",
            rejected_quantity: "0.000",
            unit_cost: "100.00",
            unit_id: pcsUnitId,
          },
        ],
      }),
    });
    assert.equal(grnRes.status, 201);
    assert.equal((await jsonReq(`/goods-receipts/${grnRes.body.id}/confirm`, { method: "POST", headers: storekeeperHeaders })).status, 200);

    // Register mismatched invoice (1250.00 vs 1000.00 received) -> MISMATCH_HOLD
    const badInv = await jsonReq("/procurement/invoices", {
      method: "POST",
      headers: financeHeaders,
      body: JSON.stringify({
        purchase_order_id: poId,
        goods_receipt_id: grnRes.body.id,
        billed_amount: "1250.00",
      }),
    });
    assert.equal(badInv.status, 201);
    assert.equal(badInv.body.match_status, "MISMATCH_HOLD");

    // Payment blocked on mismatched invoice (403)
    const payBlocked1 = await jsonReq("/procurement/payments", {
      method: "POST",
      headers: financeHeaders,
      body: JSON.stringify({ invoice_id: badInv.body.id }),
    });
    assert.equal(payBlocked1.status, 403);

    // Register matched invoice (1000.00) -> MATCHED
    const goodInv = await jsonReq("/procurement/invoices", {
      method: "POST",
      headers: financeHeaders,
      body: JSON.stringify({
        purchase_order_id: poId,
        goods_receipt_id: grnRes.body.id,
        billed_amount: "1000.00",
      }),
    });
    assert.equal(goodInv.status, 201);
    assert.equal(goodInv.body.match_status, "MATCHED");

    // Purchasing Officer requests supplier bank change -> triggers ON_HOLD
    const bankReq = await jsonReq(`/suppliers/${supplierId}/bank-change`, {
      method: "POST",
      headers: purchasingHeaders,
      body: JSON.stringify({
        new_bank_name: "Dashen Bank",
        new_bank_account_number: "5000987654321",
        reason: "Supplier updated corporate bank account",
      }),
    });
    assert.equal(bankReq.status, 201);

    // Even matched invoice payment is blocked while supplier is ON_HOLD (403)
    const payBlockedHold = await jsonReq("/procurement/payments", {
      method: "POST",
      headers: financeHeaders,
      body: JSON.stringify({ invoice_id: goodInv.body.id }),
    });
    assert.equal(payBlockedHold.status, 403);

    // Finance Officer independently verifies bank change (clears ON_HOLD) -> payment succeeds (201)
    const verifyBank = await jsonReq(`/suppliers/bank-changes/${bankReq.body.id}/verify`, {
      method: "POST",
      headers: financeHeaders,
      body: JSON.stringify({ approve: true, notes: "Confirmed via phone callback" }),
    });
    assert.equal(verifyBank.status, 200);
    assert.equal(verifyBank.body.status, "verified");

    const paySuccess = await jsonReq("/procurement/payments", {
      method: "POST",
      headers: financeHeaders,
      body: JSON.stringify({ invoice_id: goodInv.body.id, bank_reference: "CBE-TX-991" }),
    });
    assert.equal(paySuccess.status, 201);
    assert.equal(paySuccess.body.status, "released");
  });

  test("Suite 9: Food Safety Temperature Excursion auto-alert & Batch Quarantine blocks FEFO issue", async () => {
    const eqRes = await jsonReq("/food-safety/equipment", { headers: storekeeperHeaders });
    assert.equal(eqRes.status, 200);
    const fridge = eqRes.body.find((e: any) => e.equipment_type === "refrigerator");
    assert.ok(fridge);
    assert.equal(fridge.sensor_mode, "manual_only");

    // Record 12.5°C on 0–4°C fridge -> EXCURSION + temperature_excursions + financial_alerts
    const tempRes = await jsonReq("/food-safety/temperature-logs", {
      method: "POST",
      headers: storekeeperHeaders,
      body: JSON.stringify({
        equipment_id: fridge.id,
        recorded_temp_c: "12.5",
        notes: "Door seal left open",
      }),
    });
    assert.equal(tempRes.status, 201);
    assert.equal(tempRes.body.status, "EXCURSION");

    const excRes = await jsonReq("/food-safety/excursions", { headers: storekeeperHeaders });
    assert.equal(excRes.status, 200);
    assert.ok(excRes.body.some((x: any) => x.temperature_log_id === tempRes.body.id && x.status === "open"));

    // Quarantine Main Store batch created in Suite 8
    const batches = await jsonReq(`/inventory/batches?location_id=${mainStoreLocId}`, { headers: storekeeperHeaders });
    assert.equal(batches.status, 200);
    const targetBatch = batches.body.find((b: any) => b.product_id === testProductId && Number(b.quantity_remaining) > 0);
    assert.ok(targetBatch);

    const qRes = await jsonReq("/food-safety/quarantines", {
      method: "POST",
      headers: storekeeperHeaders,
      body: JSON.stringify({ batch_id: targetBatch.id, reason: "Chiller temperature excursion exposure" }),
    });
    assert.equal(qRes.status, 201);

    // FEFO issue from Main Store MUST fail while batch is quarantined
    const blockedIssue = await jsonReq("/inventory/issues", {
      method: "POST",
      headers: storekeeperHeaders,
      body: JSON.stringify({
        product_id: testProductId,
        inventory_location_id: mainStoreLocId,
        quantity: "1",
        notes: "Attempted issue of quarantined batch",
      }),
    });
    assert.equal(blockedIssue.status, 400);
    assert.ok(String(blockedIssue.body.detail).toLowerCase().includes("quarantined"));
  });
});
