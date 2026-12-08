import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

function ensureCol(db: DatabaseSync, table: string, col: string, def: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }
}

export function initOperationalSchema(db: DatabaseSync): void {
  // Extend existing core tables idempotently without losing existing data
  ensureCol(db, "products", "availability_status", "TEXT NOT NULL DEFAULT 'AVAILABLE'");
  ensureCol(db, "products", "unavailable_reason", "TEXT");
  ensureCol(db, "products", "unavailable_until", "TEXT");
  ensureCol(db, "products", "thumbnail_url", "TEXT");
  ensureCol(db, "products", "primary_image_id", "TEXT");
  ensureCol(db, "products", "auto_stockout_enabled", "INTEGER NOT NULL DEFAULT 1");

  ensureCol(db, "suppliers", "city", "TEXT");
  ensureCol(db, "suppliers", "region", "TEXT");
  ensureCol(db, "suppliers", "country", "TEXT NOT NULL DEFAULT 'Ethiopia'");
  ensureCol(db, "suppliers", "business_license_number", "TEXT");
  ensureCol(db, "suppliers", "bank_name", "TEXT");
  ensureCol(db, "suppliers", "bank_account_number", "TEXT");
  ensureCol(db, "suppliers", "payment_hold_status", "TEXT NOT NULL DEFAULT 'CLEAR'");
  ensureCol(db, "suppliers", "risk_score", "INTEGER NOT NULL DEFAULT 0");

  db.exec(`
    -- ========================================================================
    -- 1. PRODUCT IMAGES, AVAILABILITY LOGS & RECIPES
    -- ========================================================================
    CREATE TABLE IF NOT EXISTS product_images (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      image_url TEXT NOT NULL,
      thumbnail_url TEXT NOT NULL,
      original_filename TEXT,
      mime_type TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      width_px INTEGER,
      height_px INTEGER,
      capture_source TEXT NOT NULL DEFAULT 'upload',
      is_primary INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      sort_order INTEGER NOT NULL DEFAULT 0,
      uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      archived_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      archived_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_product_images_product ON product_images(product_id);

    CREATE TABLE IF NOT EXISTS product_availability_logs (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      previous_status TEXT NOT NULL,
      new_status TEXT NOT NULL,
      reason TEXT,
      trigger_source TEXT NOT NULL DEFAULT 'manual',
      changed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS product_override_logs (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      sale_id TEXT,
      previous_status TEXT NOT NULL,
      override_reason TEXT NOT NULL,
      overridden_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recipes (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL UNIQUE REFERENCES products(id) ON DELETE CASCADE,
      recipe_name TEXT NOT NULL,
      preparation_instructions TEXT,
      yield_quantity TEXT NOT NULL DEFAULT '1.000',
      yield_unit_id TEXT NOT NULL REFERENCES units_of_measure(id),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recipe_ingredients (
      id TEXT PRIMARY KEY,
      recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
      ingredient_product_id TEXT NOT NULL REFERENCES products(id),
      quantity_required TEXT NOT NULL,
      unit_id TEXT NOT NULL REFERENCES units_of_measure(id),
      wastage_percentage TEXT NOT NULL DEFAULT '0.00'
    );

    -- ========================================================================
    -- 2. POS, CASH RECONCILIATION, DUPLICATE REVENUE & SECURITY EVIDENCE
    -- ========================================================================
    CREATE TABLE IF NOT EXISTS cashier_shifts (
      id TEXT PRIMARY KEY,
      shift_number TEXT NOT NULL UNIQUE,
      cashier_id TEXT NOT NULL REFERENCES users(id),
      device_id TEXT,
      business_date TEXT NOT NULL,
      opened_at TEXT NOT NULL,
      closed_at TEXT,
      opening_cash TEXT NOT NULL DEFAULT '0.00',
      status TEXT NOT NULL DEFAULT 'open'
    );

    CREATE TABLE IF NOT EXISTS cash_movements (
      id TEXT PRIMARY KEY,
      movement_number TEXT NOT NULL UNIQUE,
      shift_id TEXT NOT NULL REFERENCES cashier_shifts(id) ON DELETE CASCADE,
      movement_type TEXT NOT NULL,
      amount TEXT NOT NULL,
      reason TEXT NOT NULL,
      performed_by TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cash_reconciliations (
      id TEXT PRIMARY KEY,
      reconciliation_number TEXT NOT NULL UNIQUE,
      shift_id TEXT NOT NULL UNIQUE REFERENCES cashier_shifts(id) ON DELETE CASCADE,
      cashier_id TEXT NOT NULL REFERENCES users(id),
      opening_cash TEXT NOT NULL,
      total_cash_sales TEXT NOT NULL DEFAULT '0.00',
      cash_refunds TEXT NOT NULL DEFAULT '0.00',
      authorized_cash_expenses TEXT NOT NULL DEFAULT '0.00',
      cash_transfers_out TEXT NOT NULL DEFAULT '0.00',
      cash_transfers_in TEXT NOT NULL DEFAULT '0.00',
      expected_cash TEXT NOT NULL,
      actual_counted_cash TEXT NOT NULL,
      cash_shortage TEXT NOT NULL DEFAULT '0.00',
      cash_overage TEXT NOT NULL DEFAULT '0.00',
      discrepancy_amount TEXT NOT NULL DEFAULT '0.00',
      denomination_breakdown TEXT,
      status TEXT NOT NULL DEFAULT 'closed',
      verified_by TEXT REFERENCES users(id),
      verified_at TEXT,
      reopened_by TEXT REFERENCES users(id),
      reopen_reason TEXT,
      notes TEXT,
      reconciled_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pos_sales (
      id TEXT PRIMARY KEY,
      transaction_reference TEXT NOT NULL UNIQUE,
      idempotency_key TEXT NOT NULL UNIQUE,
      shift_id TEXT REFERENCES cashier_shifts(id),
      cashier_id TEXT NOT NULL REFERENCES users(id),
      business_date TEXT NOT NULL,
      device_id TEXT,
      sale_channel TEXT NOT NULL DEFAULT 'pos',
      transaction_kind TEXT NOT NULL DEFAULT 'customer_sale',
      receipt_number TEXT,
      payment_method TEXT NOT NULL DEFAULT 'cash',
      payment_status TEXT NOT NULL DEFAULT 'paid',
      status TEXT NOT NULL DEFAULT 'completed',
      gross_amount TEXT NOT NULL DEFAULT '0.00',
      discount_amount TEXT NOT NULL DEFAULT '0.00',
      discount_percent TEXT NOT NULL DEFAULT '0.00',
      net_amount TEXT NOT NULL DEFAULT '0.00',
      refunded_amount TEXT NOT NULL DEFAULT '0.00',
      discount_reason TEXT,
      supervisor_approved_by TEXT REFERENCES users(id),
      notes TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_pos_sales_bdate ON pos_sales(business_date);
    CREATE INDEX IF NOT EXISTS ix_pos_sales_cashier ON pos_sales(cashier_id);

    CREATE TABLE IF NOT EXISTS pos_sale_items (
      id TEXT PRIMARY KEY,
      sale_id TEXT NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      product_name TEXT NOT NULL,
      quantity TEXT NOT NULL,
      unit_price TEXT NOT NULL,
      unit_cost TEXT NOT NULL DEFAULT '0.00',
      line_discount TEXT NOT NULL DEFAULT '0.00',
      line_total TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sale_cancellations (
      id TEXT PRIMARY KEY,
      cancellation_number TEXT NOT NULL UNIQUE,
      sale_id TEXT NOT NULL REFERENCES pos_sales(id),
      transaction_reference TEXT NOT NULL,
      cancellation_type TEXT NOT NULL DEFAULT 'void',
      classification TEXT NOT NULL DEFAULT 'post_sale_void',
      original_amount TEXT NOT NULL,
      cancelled_amount TEXT NOT NULL,
      payment_already_collected INTEGER NOT NULL DEFAULT 1,
      reason TEXT NOT NULL,
      requested_by TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'pending',
      review_notes TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sale_refunds (
      id TEXT PRIMARY KEY,
      refund_reference TEXT NOT NULL UNIQUE,
      sale_id TEXT REFERENCES pos_sales(id),
      shift_id TEXT REFERENCES cashier_shifts(id),
      refund_type TEXT NOT NULL DEFAULT 'partial',
      refund_amount TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'cash',
      reason TEXT NOT NULL,
      cashier_id TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'pending',
      is_suspicious INTEGER NOT NULL DEFAULT 0,
      suspicion_notes TEXT,
      review_notes TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      expense_number TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      amount TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'cash',
      shift_id TEXT REFERENCES cashier_shifts(id),
      expense_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'approved',
      recorded_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manual_income_entries (
      id TEXT PRIMARY KEY,
      entry_number TEXT NOT NULL UNIQUE,
      business_date TEXT NOT NULL,
      receipt_number TEXT,
      payment_reference TEXT,
      source_channel TEXT NOT NULL DEFAULT 'manual_sheet',
      payment_method TEXT NOT NULL DEFAULT 'cash',
      amount TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      reversed_by TEXT REFERENCES users(id),
      reversal_reason TEXT,
      reversed_at TEXT,
      recorded_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS duplicate_revenue_alerts (
      id TEXT PRIMARY KEY,
      alert_number TEXT NOT NULL UNIQUE,
      rule_code TEXT NOT NULL,
      risk_score INTEGER NOT NULL DEFAULT 50,
      severity TEXT NOT NULL DEFAULT 'high',
      title TEXT NOT NULL,
      explanation TEXT NOT NULL,
      record_a_type TEXT NOT NULL,
      record_a_id TEXT NOT NULL,
      record_a_ref TEXT NOT NULL,
      record_a_amount TEXT NOT NULL,
      record_a_time TEXT NOT NULL,
      record_a_actor TEXT,
      record_b_type TEXT NOT NULL,
      record_b_id TEXT NOT NULL,
      record_b_ref TEXT NOT NULL,
      record_b_amount TEXT NOT NULL,
      record_b_time TEXT NOT NULL,
      record_b_actor TEXT,
      status TEXT NOT NULL DEFAULT 'NEW',
      resolution_type TEXT,
      resolution_notes TEXT,
      reviewed_by TEXT REFERENCES users(id),
      resolved_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS financial_alert_investigations (
      id TEXT PRIMARY KEY,
      alert_id TEXT NOT NULL REFERENCES financial_alerts(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      note TEXT NOT NULL,
      previous_status TEXT,
      new_status TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_evidence (
      id TEXT PRIMARY KEY,
      alert_type TEXT NOT NULL,
      alert_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_url TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      note TEXT,
      uploaded_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_notifications (
      id TEXT PRIMARY KEY,
      notification_number TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      related_type TEXT,
      related_id TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      play_sound INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_preferences (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      sound_enabled INTEGER NOT NULL DEFAULT 1,
      volume_pct INTEGER NOT NULL DEFAULT 75,
      desktop_notifications_enabled INTEGER NOT NULL DEFAULT 0,
      min_sound_severity TEXT NOT NULL DEFAULT 'medium',
      updated_at TEXT NOT NULL
    );

    -- ========================================================================
    -- 3. INVENTORY LOCATIONS, BALANCES, BATCHES, REQUISITIONS & SECURITY
    -- ========================================================================
    CREATE TABLE IF NOT EXISTS inventory_balances (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      inventory_location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE CASCADE,
      quantity TEXT NOT NULL DEFAULT '0.000',
      weighted_avg_cost TEXT NOT NULL DEFAULT '0.00',
      updated_at TEXT NOT NULL,
      UNIQUE(product_id, inventory_location_id)
    );

    CREATE TABLE IF NOT EXISTS inventory_batches (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      inventory_location_id TEXT NOT NULL REFERENCES inventory_locations(id) ON DELETE CASCADE,
      batch_number TEXT NOT NULL,
      quantity_received TEXT NOT NULL,
      quantity_remaining TEXT NOT NULL,
      unit_cost TEXT NOT NULL DEFAULT '0.00',
      expiry_date TEXT,
      quarantine_status TEXT NOT NULL DEFAULT 'clear',
      goods_receipt_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_transactions (
      id TEXT PRIMARY KEY,
      transaction_number TEXT NOT NULL UNIQUE,
      product_id TEXT NOT NULL REFERENCES products(id),
      inventory_location_id TEXT NOT NULL REFERENCES inventory_locations(id),
      transaction_type TEXT NOT NULL,
      quantity TEXT NOT NULL,
      unit_cost TEXT NOT NULL DEFAULT '0.00',
      total_cost TEXT NOT NULL DEFAULT '0.00',
      balance_after TEXT NOT NULL,
      reference_type TEXT,
      reference_id TEXT,
      notes TEXT,
      performed_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_requisitions (
      id TEXT PRIMARY KEY,
      requisition_number TEXT NOT NULL UNIQUE,
      from_location_id TEXT NOT NULL REFERENCES inventory_locations(id),
      to_location_id TEXT NOT NULL REFERENCES inventory_locations(id),
      department_name TEXT,
      purpose TEXT,
      status TEXT NOT NULL DEFAULT 'submitted',
      requested_by TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      issued_by TEXT REFERENCES users(id),
      received_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_requisition_items (
      id TEXT PRIMARY KEY,
      requisition_id TEXT NOT NULL REFERENCES stock_requisitions(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      requested_quantity TEXT NOT NULL,
      approved_quantity TEXT,
      issued_quantity TEXT,
      received_quantity TEXT,
      unit_id TEXT NOT NULL REFERENCES units_of_measure(id)
    );

    CREATE TABLE IF NOT EXISTS inventory_transfers (
      id TEXT PRIMARY KEY,
      transfer_number TEXT NOT NULL UNIQUE,
      source_location_id TEXT NOT NULL REFERENCES inventory_locations(id),
      destination_location_id TEXT NOT NULL REFERENCES inventory_locations(id),
      status TEXT NOT NULL DEFAULT 'submitted',
      notes TEXT,
      requested_by TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      completed_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_transfer_items (
      id TEXT PRIMARY KEY,
      transfer_id TEXT NOT NULL REFERENCES inventory_transfers(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity TEXT NOT NULL,
      received_quantity TEXT,
      unit_id TEXT NOT NULL REFERENCES units_of_measure(id)
    );

    CREATE TABLE IF NOT EXISTS stock_counts (
      id TEXT PRIMARY KEY,
      count_number TEXT NOT NULL UNIQUE,
      inventory_location_id TEXT NOT NULL REFERENCES inventory_locations(id),
      status TEXT NOT NULL DEFAULT 'draft',
      is_blind_count INTEGER NOT NULL DEFAULT 1,
      count_date TEXT NOT NULL,
      notes TEXT,
      created_by TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      completed_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_count_items (
      id TEXT PRIMARY KEY,
      stock_count_id TEXT NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      system_quantity TEXT NOT NULL,
      counted_quantity TEXT NOT NULL,
      variance_quantity TEXT NOT NULL,
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS inventory_security_rules (
      id TEXT PRIMARY KEY,
      rule_code TEXT NOT NULL UNIQUE,
      rule_name TEXT NOT NULL,
      description TEXT NOT NULL,
      threshold_value TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'high',
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_security_alerts (
      id TEXT PRIMARY KEY,
      alert_number TEXT NOT NULL UNIQUE,
      rule_code TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      product_id TEXT REFERENCES products(id),
      location_id TEXT REFERENCES inventory_locations(id),
      actor_user_id TEXT REFERENCES users(id),
      variance_qty TEXT,
      estimated_loss_etb TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      investigation_notes TEXT,
      resolution_outcome TEXT,
      investigated_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    );

    -- ========================================================================
    -- 4. PURCHASING, 3-WAY MATCH, BANK HOLD & SUPPLIER SECURITY
    -- ========================================================================
    CREATE TABLE IF NOT EXISTS supplier_supplied_products (
      id TEXT PRIMARY KEY,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      supplier_product_code TEXT,
      last_purchase_price TEXT NOT NULL DEFAULT '0.00',
      lead_time_days INTEGER,
      is_preferred INTEGER NOT NULL DEFAULT 0,
      UNIQUE(supplier_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS supplier_bank_change_requests (
      id TEXT PRIMARY KEY,
      request_number TEXT NOT NULL UNIQUE,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      old_bank_name TEXT,
      old_bank_account_number TEXT,
      new_bank_name TEXT NOT NULL,
      new_bank_account_number TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_verification',
      requested_by TEXT NOT NULL REFERENCES users(id),
      verified_by TEXT REFERENCES users(id),
      verification_notes TEXT,
      created_at TEXT NOT NULL,
      verified_at TEXT
    );

    CREATE TABLE IF NOT EXISTS supplier_conflicts (
      id TEXT PRIMARY KEY,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      staff_user_id TEXT REFERENCES users(id),
      staff_name TEXT NOT NULL,
      relationship_description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active_review',
      declared_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_orders (
      id TEXT PRIMARY KEY,
      purchase_order_number TEXT NOT NULL UNIQUE,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id),
      order_date TEXT NOT NULL,
      expected_delivery_date TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      version_number INTEGER NOT NULL DEFAULT 1,
      tax_rate_percent TEXT NOT NULL DEFAULT '0.00',
      tax_basis_note TEXT,
      subtotal TEXT NOT NULL DEFAULT '0.00',
      discount_amount TEXT NOT NULL DEFAULT '0.00',
      tax_amount TEXT NOT NULL DEFAULT '0.00',
      total_amount TEXT NOT NULL DEFAULT '0.00',
      notes TEXT,
      created_by TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_order_items (
      id TEXT PRIMARY KEY,
      purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      ordered_quantity TEXT NOT NULL,
      received_quantity TEXT NOT NULL DEFAULT '0.000',
      remaining_quantity TEXT NOT NULL,
      unit_cost TEXT NOT NULL,
      discount_amount TEXT NOT NULL DEFAULT '0.00',
      tax_amount TEXT NOT NULL DEFAULT '0.00',
      line_total TEXT NOT NULL,
      unit_id TEXT NOT NULL REFERENCES units_of_measure(id)
    );

    CREATE TABLE IF NOT EXISTS po_amendments (
      id TEXT PRIMARY KEY,
      purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      previous_total TEXT NOT NULL,
      new_total TEXT NOT NULL,
      reason TEXT NOT NULL,
      amended_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS goods_receipts (
      id TEXT PRIMARY KEY,
      goods_receipt_number TEXT NOT NULL UNIQUE,
      purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id),
      supplier_id TEXT NOT NULL REFERENCES suppliers(id),
      inventory_location_id TEXT NOT NULL REFERENCES inventory_locations(id),
      status TEXT NOT NULL DEFAULT 'draft',
      received_date TEXT NOT NULL,
      delivery_note_number TEXT,
      notes TEXT,
      created_by TEXT NOT NULL REFERENCES users(id),
      confirmed_by TEXT REFERENCES users(id),
      confirmed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS goods_receipt_items (
      id TEXT PRIMARY KEY,
      goods_receipt_id TEXT NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
      purchase_order_item_id TEXT REFERENCES purchase_order_items(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      received_quantity TEXT NOT NULL,
      accepted_quantity TEXT NOT NULL,
      rejected_quantity TEXT NOT NULL DEFAULT '0.000',
      unit_cost TEXT NOT NULL,
      batch_number TEXT,
      expiry_date TEXT,
      unit_id TEXT NOT NULL REFERENCES units_of_measure(id)
    );

    CREATE TABLE IF NOT EXISTS supplier_invoices (
      id TEXT PRIMARY KEY,
      invoice_number TEXT NOT NULL UNIQUE,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id),
      purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id),
      goods_receipt_id TEXT REFERENCES goods_receipts(id),
      invoice_date TEXT NOT NULL,
      billed_amount TEXT NOT NULL,
      po_amount TEXT NOT NULL,
      received_amount TEXT NOT NULL,
      variance_amount TEXT NOT NULL DEFAULT '0.00',
      match_status TEXT NOT NULL DEFAULT 'PENDING_MATCH',
      mismatch_notes TEXT,
      created_by TEXT NOT NULL REFERENCES users(id),
      matched_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS supplier_payments (
      id TEXT PRIMARY KEY,
      payment_number TEXT NOT NULL UNIQUE,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id),
      invoice_id TEXT NOT NULL REFERENCES supplier_invoices(id),
      amount_paid TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'bank_transfer',
      bank_reference TEXT,
      payment_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'released',
      released_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    -- ========================================================================
    -- 5. FOOD SAFETY, COLD CHAIN, TEMPERATURE, QUARANTINE & HYGIENE
    -- ========================================================================
    CREATE TABLE IF NOT EXISTS food_safety_policies (
      id TEXT PRIMARY KEY,
      policy_code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      chilled_min_c TEXT NOT NULL DEFAULT '0.0',
      chilled_max_c TEXT NOT NULL DEFAULT '4.0',
      frozen_max_c TEXT NOT NULL DEFAULT '-18.0',
      hot_holding_min_c TEXT NOT NULL DEFAULT '60.0',
      near_expiry_days INTEGER NOT NULL DEFAULT 14,
      notes TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT REFERENCES users(id),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cold_chain_equipment (
      id TEXT PRIMARY KEY,
      equipment_code TEXT NOT NULL UNIQUE,
      equipment_name TEXT NOT NULL,
      equipment_type TEXT NOT NULL DEFAULT 'refrigerator',
      location_id TEXT REFERENCES inventory_locations(id),
      min_temp_c TEXT NOT NULL DEFAULT '0.0',
      max_temp_c TEXT NOT NULL DEFAULT '4.0',
      sensor_mode TEXT NOT NULL DEFAULT 'manual_only',
      sensor_status TEXT NOT NULL DEFAULT 'not_configured',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS temperature_logs (
      id TEXT PRIMARY KEY,
      equipment_id TEXT NOT NULL REFERENCES cold_chain_equipment(id) ON DELETE CASCADE,
      recorded_temp_c TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NORMAL',
      source TEXT NOT NULL DEFAULT 'manual',
      notes TEXT,
      recorded_by TEXT NOT NULL REFERENCES users(id),
      recorded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS temperature_excursions (
      id TEXT PRIMARY KEY,
      excursion_number TEXT NOT NULL UNIQUE,
      equipment_id TEXT NOT NULL REFERENCES cold_chain_equipment(id),
      temperature_log_id TEXT NOT NULL REFERENCES temperature_logs(id),
      recorded_temp_c TEXT NOT NULL,
      allowed_range TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'critical',
      status TEXT NOT NULL DEFAULT 'open',
      corrective_action TEXT,
      resolved_by TEXT REFERENCES users(id),
      resolved_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS food_quarantines (
      id TEXT PRIMARY KEY,
      quarantine_number TEXT NOT NULL UNIQUE,
      batch_id TEXT NOT NULL REFERENCES inventory_batches(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'quarantined',
      quarantined_by TEXT NOT NULL REFERENCES users(id),
      released_by TEXT REFERENCES users(id),
      resolution_notes TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS hygiene_inspections (
      id TEXT PRIMARY KEY,
      inspection_number TEXT NOT NULL UNIQUE,
      area_name TEXT NOT NULL,
      checklist_items TEXT NOT NULL DEFAULT '[]',
      score_pct INTEGER NOT NULL DEFAULT 100,
      passed INTEGER NOT NULL DEFAULT 1,
      findings TEXT,
      inspected_by TEXT NOT NULL REFERENCES users(id),
      inspected_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cleaning_schedules (
      id TEXT PRIMARY KEY,
      task_name TEXT NOT NULL,
      area_name TEXT NOT NULL,
      frequency TEXT NOT NULL DEFAULT 'daily',
      assigned_role TEXT,
      last_completed_at TEXT,
      last_completed_by TEXT REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_food_safety_training (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      course_name TEXT NOT NULL,
      certificate_number TEXT,
      issued_date TEXT NOT NULL,
      expiry_date TEXT,
      status TEXT NOT NULL DEFAULT 'valid',
      recorded_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS food_safety_incidents (
      id TEXT PRIMARY KEY,
      incident_number TEXT NOT NULL UNIQUE,
      incident_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'high',
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      affected_batch_id TEXT REFERENCES inventory_batches(id),
      capa_plan TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      reported_by TEXT NOT NULL REFERENCES users(id),
      resolved_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    -- ========================================================================
    -- 6. WORKFORCE: EMPLOYEES DOCS, ATTENDANCE, SHIFTS, LEAVE, OVERTIME, PAYROLL & STAFF MEALS
    -- ========================================================================
    CREATE TABLE IF NOT EXISTS employee_documents (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      document_type TEXT NOT NULL,
      title TEXT NOT NULL,
      reference_note TEXT,
      uploaded_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shift_assignments (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      department_id TEXT REFERENCES departments(id),
      shift_template_id TEXT NOT NULL REFERENCES shift_templates(id),
      assignment_date TEXT NOT NULL,
      scheduled_start_at TEXT NOT NULL,
      scheduled_end_at TEXT NOT NULL,
      crosses_midnight INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'scheduled',
      notes TEXT,
      cancellation_reason TEXT,
      created_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shift_change_requests (
      id TEXT PRIMARY KEY,
      shift_assignment_id TEXT NOT NULL REFERENCES shift_assignments(id) ON DELETE CASCADE,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      request_type TEXT NOT NULL,
      target_date TEXT,
      target_shift_template_id TEXT REFERENCES shift_templates(id),
      swap_with_employee_id TEXT REFERENCES employees(id),
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      review_notes TEXT,
      reviewed_by TEXT REFERENCES users(id),
      reviewed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shift_handovers (
      id TEXT PRIMARY KEY,
      handover_number TEXT NOT NULL UNIQUE,
      outgoing_employee_id TEXT REFERENCES employees(id),
      incoming_employee_id TEXT REFERENCES employees(id),
      station_name TEXT NOT NULL,
      handover_date TEXT NOT NULL,
      cash_drawer_note TEXT,
      stock_note TEXT,
      equipment_note TEXT,
      status TEXT NOT NULL DEFAULT 'submitted',
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      shift_assignment_id TEXT REFERENCES shift_assignments(id),
      clock_in_at TEXT,
      clock_out_at TEXT,
      scheduled_start_at TEXT,
      scheduled_end_at TEXT,
      total_break_minutes INTEGER NOT NULL DEFAULT 0,
      total_worked_minutes INTEGER NOT NULL DEFAULT 0,
      late_minutes INTEGER NOT NULL DEFAULT 0,
      early_departure_minutes INTEGER NOT NULL DEFAULT 0,
      overtime_minutes INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'present',
      source TEXT NOT NULL DEFAULT 'web_self_service',
      sync_conflict INTEGER NOT NULL DEFAULT 0,
      is_finalized INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(employee_id, attendance_date)
    );

    CREATE TABLE IF NOT EXISTS attendance_breaks (
      id TEXT PRIMARY KEY,
      attendance_record_id TEXT NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
      break_start_at TEXT NOT NULL,
      break_end_at TEXT,
      duration_minutes INTEGER NOT NULL DEFAULT 0,
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS attendance_corrections (
      id TEXT PRIMARY KEY,
      attendance_record_id TEXT NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      request_type TEXT NOT NULL,
      requested_clock_in_at TEXT,
      requested_clock_out_at TEXT,
      requested_break_minutes INTEGER,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      review_notes TEXT,
      reviewed_by TEXT REFERENCES users(id),
      reviewed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS leave_requests (
      id TEXT PRIMARY KEY,
      request_number TEXT NOT NULL UNIQUE,
      employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      leave_type TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      days_count INTEGER NOT NULL DEFAULT 1,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reviewed_by TEXT REFERENCES users(id),
      review_notes TEXT,
      created_at TEXT NOT NULL,
      reviewed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS overtime_requests (
      id TEXT PRIMARY KEY,
      request_number TEXT NOT NULL UNIQUE,
      employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      work_date TEXT NOT NULL,
      requested_minutes INTEGER NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reviewed_by TEXT REFERENCES users(id),
      review_notes TEXT,
      created_at TEXT NOT NULL,
      reviewed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS employee_salaries (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL UNIQUE REFERENCES employees(id) ON DELETE CASCADE,
      salary_type TEXT NOT NULL DEFAULT 'monthly',
      basic_salary TEXT NOT NULL DEFAULT '0.00',
      default_allowance TEXT NOT NULL DEFAULT '0.00',
      overtime_hourly_rate TEXT NOT NULL DEFAULT '0.00',
      bank_name TEXT,
      bank_account_number TEXT,
      effective_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      updated_by TEXT REFERENCES users(id),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_periods (
      id TEXT PRIMARY KEY,
      period_code TEXT NOT NULL UNIQUE,
      period_name TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      payroll_rule_id TEXT REFERENCES payroll_rules(id),
      total_employees INTEGER NOT NULL DEFAULT 0,
      total_gross TEXT NOT NULL DEFAULT '0.00',
      total_deductions TEXT NOT NULL DEFAULT '0.00',
      total_net TEXT NOT NULL DEFAULT '0.00',
      total_employer_cost TEXT NOT NULL DEFAULT '0.00',
      calculated_at TEXT,
      finalized_at TEXT,
      reopen_reason TEXT,
      created_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_records (
      id TEXT PRIMARY KEY,
      payroll_period_id TEXT NOT NULL REFERENCES payroll_periods(id) ON DELETE CASCADE,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      salary_type TEXT NOT NULL DEFAULT 'monthly',
      basic_salary TEXT NOT NULL DEFAULT '0.00',
      days_worked INTEGER NOT NULL DEFAULT 0,
      scheduled_days INTEGER NOT NULL DEFAULT 0,
      approved_absences INTEGER NOT NULL DEFAULT 0,
      late_minutes INTEGER NOT NULL DEFAULT 0,
      approved_overtime_minutes INTEGER NOT NULL DEFAULT 0,
      overtime_pay TEXT NOT NULL DEFAULT '0.00',
      allowances_total TEXT NOT NULL DEFAULT '0.00',
      bonuses_total TEXT NOT NULL DEFAULT '0.00',
      gross_salary TEXT NOT NULL DEFAULT '0.00',
      tax_deduction TEXT NOT NULL DEFAULT '0.00',
      pension_employee_deduction TEXT NOT NULL DEFAULT '0.00',
      absence_deduction TEXT NOT NULL DEFAULT '0.00',
      advance_deduction TEXT NOT NULL DEFAULT '0.00',
      other_deductions TEXT NOT NULL DEFAULT '0.00',
      total_deductions TEXT NOT NULL DEFAULT '0.00',
      net_salary TEXT NOT NULL DEFAULT '0.00',
      employer_pension_contribution TEXT NOT NULL DEFAULT '0.00',
      total_employer_cost TEXT NOT NULL DEFAULT '0.00',
      attendance_flags TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'calculated',
      UNIQUE(payroll_period_id, employee_id)
    );

    CREATE TABLE IF NOT EXISTS payroll_line_items (
      id TEXT PRIMARY KEY,
      payroll_record_id TEXT NOT NULL REFERENCES payroll_records(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      item_type TEXT NOT NULL,
      description TEXT NOT NULL,
      amount TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_payslips (
      id TEXT PRIMARY KEY,
      payslip_number TEXT NOT NULL UNIQUE,
      payroll_record_id TEXT NOT NULL UNIQUE REFERENCES payroll_records(id) ON DELETE CASCADE,
      payroll_period_id TEXT NOT NULL REFERENCES payroll_periods(id) ON DELETE CASCADE,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      issued_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_payments (
      id TEXT PRIMARY KEY,
      payroll_record_id TEXT NOT NULL REFERENCES payroll_records(id) ON DELETE CASCADE,
      payslip_id TEXT REFERENCES payroll_payslips(id),
      payment_date TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'bank_transfer',
      transaction_reference TEXT,
      amount_paid TEXT NOT NULL,
      payment_status TEXT NOT NULL DEFAULT 'paid',
      notes TEXT,
      recorded_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_meals (
      id TEXT PRIMARY KEY,
      meal_number TEXT NOT NULL UNIQUE,
      sale_id TEXT REFERENCES pos_sales(id),
      employee_id TEXT REFERENCES employees(id),
      staff_user_id TEXT REFERENCES users(id),
      meal_date TEXT NOT NULL,
      meal_value_etb TEXT NOT NULL,
      items_summary TEXT NOT NULL,
      recorded_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workforce_fraud_alerts (
      id TEXT PRIMARY KEY,
      alert_number TEXT NOT NULL UNIQUE,
      rule_code TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'medium',
      employee_id TEXT REFERENCES employees(id),
      title TEXT NOT NULL,
      explanation TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      resolution_notes TEXT,
      reviewed_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
  `);

  const now = new Date().toISOString();

  // Seed default Inventory Security Rules if empty
  if ((db.prepare("SELECT COUNT(*) as c FROM inventory_security_rules").get() as { c: number }).c === 0) {
    const insRule = db.prepare(
      "INSERT OR IGNORE INTO inventory_security_rules (id, rule_code, rule_name, description, threshold_value, severity, is_active, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)"
    );
    insRule.run(crypto.randomUUID(), "HIGH_STOCK_COUNT_VARIANCE", "High Stock Count Discrepancy", "Flags physical vs system stock variance exceeding threshold.", "2.000", "critical", now);
    insRule.run(crypto.randomUUID(), "LARGE_STOCK_ADJUSTMENT", "Large Manual Stock Adjustment / Wastage", "Flags manual negative adjustments or wastage above threshold.", "5.000", "high", now);
    insRule.run(crypto.randomUUID(), "AFTER_HOURS_REMOVAL", "After-Hours Stock Issue / Adjustment", "Flags stock issues or negative adjustments outside standard hours (05:30-22:30 EAT).", "1", "high", now);
    insRule.run(crypto.randomUUID(), "TRANSFER_RECEIPT_SHORTAGE", "Transfer Dispatch vs Receipt Mismatch", "Flags partial receipt discrepancy during inter-store transfers.", "0.001", "high", now);
  }

  // Seed default Food Safety Policy & Cold Chain Units (marked honestly as manual_only / sensor not_configured)
  if ((db.prepare("SELECT COUNT(*) as c FROM food_safety_policies").get() as { c: number }).c === 0) {
    db.prepare(
      "INSERT INTO food_safety_policies (id, policy_code, title, version, chilled_min_c, chilled_max_c, frozen_max_c, hot_holding_min_c, near_expiry_days, notes, is_active, updated_at) VALUES (?, 'FSP-001', 'Selam Hospital Food Safety & Cold Chain Policy', 1, '0.0', '4.0', '-18.0', '60.0', 14, 'Default hospital food safety baseline. Adjust thresholds per Ministry of Health guidelines.', 1, ?)"
    ).run(crypto.randomUUID(), now);
  }

  if ((db.prepare("SELECT COUNT(*) as c FROM cold_chain_equipment").get() as { c: number }).c === 0) {
    const coldLoc = db.prepare("SELECT id FROM inventory_locations WHERE location_name = 'Cold Storage' LIMIT 1").get() as { id: string } | undefined;
    const eqIns = db.prepare(
      "INSERT OR IGNORE INTO cold_chain_equipment (id, equipment_code, equipment_name, equipment_type, location_id, min_temp_c, max_temp_c, sensor_mode, sensor_status, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual_only', 'not_configured', 1, ?)"
    );
    eqIns.run(crypto.randomUUID(), "CC-FRIDGE-01", "Main Dairy & Meat Chiller #1", "refrigerator", coldLoc?.id || null, "0.0", "4.0", now);
    eqIns.run(crypto.randomUUID(), "CC-FREEZER-01", "Main Deep Freezer #1", "freezer", coldLoc?.id || null, "-25.0", "-18.0", now);
  }

  if ((db.prepare("SELECT COUNT(*) as c FROM cleaning_schedules").get() as { c: number }).c === 0) {
    const clIns = db.prepare(
      "INSERT INTO cleaning_schedules (id, task_name, area_name, frequency, assigned_role, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)"
    );
    clIns.run(crypto.randomUUID(), "Sanitize Prep Counters & Cutting Boards", "Kitchen Prep Area", "per_shift", "Kitchen Staff", now);
    clIns.run(crypto.randomUUID(), "Deep Clean Espresso & Coffee Station", "Coffee & Tea Counter", "daily", "Waiter", now);
    clIns.run(crypto.randomUUID(), "Inspect & Wipe Cold Storage Seals", "Cold Storage", "daily", "Storekeeper", now);
  }
}
