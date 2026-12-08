export interface AuthUser {
  id: string;
  full_name: string;
  username: string;
  email: string | null;
  phone_number: string | null;
  department_id?: string | null;
  department_name?: string | null;
  position?: string | null;
  role_id: string;
  role_name: string;
  is_active: boolean;
  is_super_admin: boolean;
  must_change_password: boolean;
  permissions: string[];
  last_login_at: string | null;
  last_password_change_at?: string | null;
  created_at: string;
}

export interface HealthResponse {
  status: string;
  api?: string;
  service: string;
  environment: string;
  database: string;
  super_admin_initialized?: boolean;
  initial_setup_completed?: boolean;
  deployment_node_mode: string;
  node_device_id: string;
  timezone: string;
  currency: string;
  timestamp_utc: string;
}

export interface LoginSuccessResponse {
  access_token: string;
  refresh_token: string;
  token_type?: string;
  expires_in?: number;
  user: AuthUser;
}

export interface MfaChallengeResponse {
  mfa_required: true;
  mfa_challenge_token: string;
  mfa_methods: string[];
  expires_in: number;
  username: string;
}

export interface MfaStatusResponse {
  mfa_enabled: boolean;
  enrolled_at: string | null;
  last_verified_at: string | null;
  backup_codes_remaining: number;
}

export interface MfaSetupResponse {
  secret: string;
  otpauth_uri: string;
  issuer: string;
  account_name: string;
}

export interface MfaEnableResponse {
  mfa_enabled: boolean;
  backup_codes: string[];
  message: string;
}

export interface OrganizationProfile {
  id: string;
  organization_name: string | null;
  cafeteria_name: string | null;
  hospital_name: string | null;
  logo_url: string | null;
  address: string | null;
  city: string | null;
  region: string | null;
  country: string;
  phone_number: string | null;
  alternative_phone: string | null;
  email: string | null;
  website: string | null;
  cafeteria_manager_name: string | null;
  tin_number: string | null;
  business_license_number: string | null;
  opening_hours: string | null;
  closing_hours: string | null;
  currency_code: string;
  timezone: string;
  default_language: string;
  is_active: boolean;
  is_configured: boolean;
  completion_percentage: number;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
  updated_by_name: string | null;
}

export interface AuditLogItem {
  id: string;
  user_id: string | null;
  username: string | null;
  user_full_name: string | null;
  user_role: string | null;
  workstation: string | null;
  action: string;
  module_name: string;
  record_type: string;
  record_id: string | null;
  transaction_id: string | null;
  description: string;
  before_values?: Record<string, unknown> | null;
  after_values?: Record<string, unknown> | null;
  reason?: string | null;
  approval_record?: string | null;
  severity: string;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

export interface DashboardSummary {
  organization_configured: boolean;
  organization_completion_percentage: number;
  organization_name: string | null;
  cafeteria_name: string | null;
  total_users: number;
  active_users: number;
  inactive_users: number;
  available_roles: number;
  total_permissions: number;
  pending_sync_records: number;
  recent_audit_logs: AuditLogItem[];
  database_status: string;
  deployment_node_mode: string;
  node_device_id: string;
  timezone: string;
  currency_code: string;
}

export interface Phase2DashboardMetrics {
  total_active_products: number;
  food_products_count: number;
  drink_products_count: number;
  supply_products_count: number;
  active_suppliers_count: number;
  total_inventory_value: string;
  low_stock_products_count: number;
  near_expiry_batches_count: number;
  expired_batches_count: number;
  recent_goods_receipts: Array<{
    id: string;
    goods_receipt_number: string;
    supplier_name: string;
    status: string;
    received_date: string;
  }>;
  recent_inventory_transactions: Array<{
    id: string;
    transaction_number: string;
    product_name: string;
    location_name: string;
    transaction_type: string;
    quantity: string;
    created_at: string;
  }>;
  stock_by_location: Array<{
    location_id: string;
    location_name: string;
    total_quantity: string;
    total_value: string;
    sku_count: number;
  }>;
}

export interface UserItem {
  id: string;
  full_name: string;
  username: string;
  email: string | null;
  phone_number: string | null;
  department_id: string | null;
  department_name: string | null;
  position: string | null;
  employee_code: string | null;
  role_id: string;
  role_name: string;
  is_active: boolean;
  is_super_admin: boolean;
  must_change_password: boolean;
  last_login_at: string | null;
  last_password_change_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PermissionItem {
  id: string;
  permission_name: string;
  description: string | null;
  module_name: string;
  created_at: string;
}

export interface RoleItem {
  id: string;
  role_name: string;
  description: string | null;
  is_system_role: boolean;
  permissions: PermissionItem[];
  created_at: string;
  updated_at: string;
}

export interface SystemSettingItem {
  id: string;
  setting_key: string;
  setting_value: string;
  description: string | null;
  is_public: boolean;
  updated_at: string;
}

export interface UnitItem {
  id: string;
  unit_name: string;
  unit_name_am: string | null;
  abbreviation: string;
  base_unit_id: string | null;
  conversion_factor_to_base: string;
  is_active: boolean;
}

export interface CategoryItem {
  id: string;
  category_name: string;
  category_name_am: string | null;
  description: string | null;
  parent_category_id: string | null;
  parent_category_name: string | null;
  is_active: boolean;
}

export interface ProductItem {
  id: string;
  product_code: string;
  barcode: string | null;
  product_name: string;
  product_name_am: string | null;
  description: string | null;
  description_am: string | null;
  category_id: string;
  category_name: string;
  product_type: "food" | "drink" | "supply" | "other";
  menu_section: string | null;
  is_vegetarian: boolean;
  is_available_for_service: boolean;
  unit_id: string;
  unit_name: string;
  unit_abbreviation: string;
  purchase_price: string;
  selling_price: string;
  weighted_avg_cost: string;
  current_stock: string;
  minimum_stock: string;
  maximum_stock: string | null;
  image_url: string | null;
  thumbnail_url?: string | null;
  availability_status?: string;
  availability_reason?: string | null;
  images?: Array<{
    id: string;
    image_url: string;
    thumbnail_url: string | null;
    is_primary: boolean;
    width_px: number | null;
    height_px: number | null;
    byte_size: number;
    capture_source: string;
    is_archived: boolean;
    created_at: string;
  }>;
  expiry_tracking_enabled: boolean;
  is_active: boolean;
  is_low_stock: boolean;
  has_recipe: boolean;
  created_at: string;
  updated_at: string;
}

export interface RecipeItem {
  id: string;
  product_id: string;
  product_code: string;
  product_name: string;
  recipe_name: string;
  preparation_instructions: string | null;
  yield_quantity: string;
  yield_unit_id: string;
  yield_unit_abbreviation: string;
  is_active: boolean;
  ingredients: Array<{
    id: string;
    ingredient_product_id: string;
    ingredient_product_code: string;
    ingredient_product_name: string;
    quantity_required: string;
    unit_id: string;
    unit_abbreviation: string;
    wastage_percentage: string;
    effective_quantity: string;
    unit_purchase_cost: string;
    estimated_line_cost: string;
  }>;
  estimated_total_cost: string;
  estimated_unit_cost: string;
}

export interface SupplierItem {
  id: string;
  supplier_code: string;
  supplier_name: string;
  supplier_name_am: string | null;
  contact_person: string | null;
  phone_number: string | null;
  alternative_phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  region: string | null;
  country: string;
  tin_number: string | null;
  business_license_number: string | null;
  bank_name: string | null;
  bank_account_number: string | null;
  payment_terms: string | null;
  payment_hold_status?: string;
  notes: string | null;
  is_active: boolean;
  purchase_orders_count: number;
  total_purchased_amount: string;
  supplied_products: Array<{
    id: string;
    product_id: string;
    product_code: string;
    product_name: string;
    supplier_product_code: string | null;
    last_purchase_price: string;
    lead_time_days: number | null;
    is_preferred: boolean;
  }>;
}

export interface PurchaseOrderItemRecord {
  id: string;
  purchase_order_number: string;
  supplier_id: string;
  supplier_name: string;
  order_date: string;
  expected_delivery_date: string | null;
  status: string;
  tax_rate_percent: string;
  tax_basis_note: string | null;
  subtotal: string;
  discount_amount: string;
  tax_amount: string;
  total_amount: string;
  notes: string | null;
  items: Array<{
    id: string;
    product_id: string;
    product_code: string;
    product_name: string;
    ordered_quantity: string;
    received_quantity: string;
    remaining_quantity: string;
    unit_cost: string;
    discount_amount: string;
    tax_amount: string;
    line_total: string;
    unit_id: string;
    unit_abbreviation: string;
  }>;
  created_at: string;
}

export interface GoodsReceiptRecord {
  id: string;
  goods_receipt_number: string;
  purchase_order_id: string;
  purchase_order_number: string;
  supplier_id: string;
  supplier_name: string;
  inventory_location_id: string;
  location_name: string;
  status: string;
  received_date: string;
  delivery_note_number: string | null;
  notes: string | null;
  items: Array<{
    id: string;
    purchase_order_item_id: string | null;
    product_id: string;
    product_code: string;
    product_name: string;
    received_quantity: string;
    accepted_quantity: string;
    rejected_quantity: string;
    unit_cost: string;
    batch_number: string | null;
    expiry_date: string | null;
    unit_id: string;
    unit_abbreviation: string;
  }>;
  created_at: string;
}

export interface InventoryLocationItem {
  id: string;
  location_name: string;
  location_name_am: string | null;
  description: string | null;
  is_active: boolean;
  created_at: string;
}

export interface InventoryBalanceItem {
  product_id: string;
  product_code: string;
  product_name: string;
  product_type: string;
  unit_abbreviation: string;
  inventory_location_id: string;
  location_name: string;
  quantity: string;
  weighted_avg_cost: string;
  total_value: string;
  minimum_stock: string;
  is_low_stock: boolean;
  updated_at: string;
}

export interface InventoryBatchItem {
  id: string;
  product_id: string;
  product_code: string;
  product_name: string;
  inventory_location_id: string;
  location_name: string;
  batch_number: string;
  quantity_received: string;
  quantity_remaining: string;
  unit_cost: string;
  expiry_date: string | null;
  expiry_status: string;
  quarantine_status?: string;
}

export interface InventoryTransactionItem {
  id: string;
  transaction_number: string;
  product_id: string;
  product_code: string;
  product_name: string;
  inventory_location_id: string;
  location_name: string;
  transaction_type: string;
  quantity: string;
  unit_cost: string;
  total_cost: string;
  balance_after: string;
  reference_type: string | null;
  reference_id: string | null;
  notes: string | null;
  performed_by_name: string;
  created_at: string;
}

export interface InventoryTransferItemRecord {
  id: string;
  transfer_number: string;
  source_location_id: string;
  source_location_name: string;
  destination_location_id: string;
  destination_location_name: string;
  status: string;
  notes: string | null;
  items: Array<{
    id: string;
    product_id: string;
    product_code: string;
    product_name: string;
    quantity: string;
    unit_id: string;
    unit_abbreviation: string;
  }>;
  created_at: string;
}

export interface StockCountRecord {
  id: string;
  count_number: string;
  inventory_location_id: string;
  location_name: string;
  status: string;
  is_blind_count?: boolean;
  count_date: string;
  notes: string | null;
  items: Array<{
    id: string;
    product_id: string;
    product_code: string;
    product_name: string;
    system_quantity: string;
    counted_quantity: string;
    variance_quantity: string;
    notes: string | null;
  }>;
  created_at: string;
}

export interface SuperAdminOverview {
  super_admin_username: string;
  total_users: number;
  locked_users: number;
  open_security_alerts: number;
  failed_sms_count: number;
  high_severity_audit_events: number;
}

export interface PosSaleItemRecord {
  id: string;
  product_id: string;
  product_name: string;
  quantity: string;
  unit_price: string;
  line_discount: string;
  line_total: string;
}

export interface PosSaleRecord {
  id: string;
  transaction_reference: string;
  idempotency_key: string;
  shift_id: string | null;
  cashier_id: string;
  cashier_name: string | null;
  business_date: string;
  device_id: string | null;
  payment_method: string;
  payment_status: string;
  status: string;
  gross_amount: string;
  discount_amount: string;
  discount_percent: string;
  net_amount: string;
  refunded_amount: string;
  idempotent_replay: boolean;
  created_at: string;
  items: PosSaleItemRecord[];
}

export interface SaleCancellationRecord {
  id: string;
  cancellation_number: string;
  sale_id: string;
  transaction_reference: string;
  cancellation_type: string;
  classification: string;
  original_amount: string;
  cancelled_amount: string;
  payment_already_collected: boolean;
  reason: string;
  requested_by: string;
  requester_name: string | null;
  approved_by: string | null;
  status: string;
  created_at: string;
  resolved_at: string | null;
}

export interface SaleRefundRecord {
  id: string;
  refund_reference: string;
  sale_id: string | null;
  refund_type: string;
  refund_amount: string;
  payment_method: string;
  reason: string;
  cashier_id: string;
  cashier_name: string | null;
  approved_by: string | null;
  status: string;
  is_suspicious: boolean;
  suspicion_notes: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface CashierShiftRecord {
  id: string;
  shift_number: string;
  cashier_id: string;
  cashier_name: string | null;
  device_id: string | null;
  business_date: string;
  opened_at: string;
  closed_at: string | null;
  opening_cash: string;
  status: string;
}

export interface CashReconciliationRecord {
  id: string;
  reconciliation_number: string;
  shift_id: string;
  cashier_id: string;
  cashier_name: string | null;
  opening_cash: string;
  total_cash_sales: string;
  cash_refunds: string;
  authorized_cash_expenses: string;
  cash_transfers_out: string;
  cash_transfers_in: string;
  expected_cash: string;
  actual_counted_cash: string;
  cash_shortage: string;
  cash_overage: string;
  discrepancy_amount: string;
  denomination_breakdown?: string | null;
  status: string;
  verified_by: string | null;
  verified_by_name?: string | null;
  verified_at: string | null;
  reopen_reason?: string | null;
  notes: string | null;
  reconciled_at: string;
}

export interface ExpenseRecord {
  id: string;
  expense_number: string;
  category: string;
  description: string;
  amount: string;
  payment_method: string;
  shift_id: string | null;
  expense_date: string;
  status: string;
  recorded_by: string;
  created_at: string;
}

export interface FinancialAlertRecord {
  id: string;
  alert_number: string;
  category: string;
  severity: string;
  title: string;
  description: string;
  related_sale_id: string | null;
  related_user_id: string | null;
  related_user_name: string | null;
  amount_etb: string | null;
  status: string;
  assigned_to: string | null;
  outcome: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  investigations: Array<{
    id: string;
    actor_id: string;
    actor_name: string | null;
    action: string;
    note: string;
    previous_status: string | null;
    new_status: string | null;
    created_at: string;
  }>;
  evidence?: Array<{
    id: string;
    file_name: string;
    file_url: string;
    mime_type: string;
    uploaded_by_name: string | null;
    created_at: string;
  }>;
}

export interface SmsOutboxRecord {
  id: string;
  outbox_number: string;
  category: string;
  recipient_phone: string;
  language: string;
  message_body: string;
  status: string;
  delivery_confirmed: boolean;
  provider_name: string | null;
  provider_message_id: string | null;
  retry_count: number;
  max_retries: number;
  last_error: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  created_at: string;
}

export interface NotificationRuleRecord {
  id: string;
  category: string;
  is_active: boolean;
  severity: string;
  recipient_phones: string[];
  threshold_value: string | null;
  min_interval_seconds: number;
  max_retries: number;
  template_en: string;
  template_am: string;
  business_hours_only: boolean;
  escalation_phone: string | null;
}

export interface SmsGatewayRecord {
  id: string;
  provider_name: string;
  is_primary: boolean;
  is_active: boolean;
  api_endpoint: string | null;
  sender_id: string;
  supports_delivery_receipts: boolean;
  timeout_seconds: number;
  max_retries: number;
  backoff_base_seconds: number;
  health_status: string;
  consecutive_failures: number;
  last_error: string | null;
}

export interface SecurityPoliciesResponse {
  business_day: {
    business_day_start_time: string;
    daily_sales_target_etb: string;
    target_metric: "gross" | "net";
    milestone_percentages: number[];
    large_transaction_alert_etb: string;
    cash_discrepancy_threshold_etb: string;
    sms_outage_alert_minutes: number;
  };
  discount_policy: {
    max_discount_percent: string;
    max_discount_amount: string;
    daily_discount_threshold: string;
    require_supervisor_approval: boolean;
    role_limits: Record<string, unknown>;
    cashier_limits: Record<string, unknown>;
    restricted_product_ids: string[];
  };
  refund_policy: {
    max_self_refund_amount: string;
    require_supervisor_approval: boolean;
    max_refunds_per_shift_alert: number;
    allow_unlinked_refund: boolean;
  };
}

export interface OwnerDashboardData {
  period: { mode: string; start_date: string; end_date: string };
  financial_overview: {
    gross_sales: string;
    net_sales: string;
    cogs_total?: string;
    gross_profit?: string;
    total_transactions: number;
    cash_sales: string;
    card_sales: string;
    digital_sales: string;
    other_sales: string;
    total_refunds: string;
    total_cancelled_sales: string;
    total_voided_sales: string;
    total_discounts: string;
    total_expenses: string;
    net_operating_sales: string;
    estimated_operating_profit: string;
    sales_target: string;
    sales_target_progress_pct: number;
    cash_shortage: string;
    cash_overage: string;
  };
  cashier_overview: {
    open_shifts_count: number;
    reconciled_shifts_count: number;
    cashier_performance: Array<{
      cashier_id: string;
      cashier_name: string;
      tx_count: number;
      net_sales: string;
      discounts: string;
      refunds: string;
      cancellations: number;
      avg_ticket: string;
    }>;
    shifts: Array<{
      id: string;
      shift_number: string;
      cashier_name: string;
      status: string;
      opening_cash: string;
      discrepancy: string | null;
      reconciliation_status: string;
    }>;
  };
  inventory_overview: {
    total_inventory_value: string;
    active_products_count: number;
    low_stock_count: number;
    out_of_stock_count: number;
    expiring_batches_count: number;
    stock_loss_value_etb: string;
    open_inventory_security_alerts?: number;
  };
  procurement_overview: {
    received_procurement_spend: string;
    pending_po_approvals: number;
    total_pos_in_period: number;
  };
  security_overview: {
    open_alerts_count: number;
    critical_alerts_count: number;
    unauthorized_cancellation_attempts: number;
    duplicate_attempts: number;
    failed_logins: number;
    open_temperature_excursions?: number;
    active_quarantines?: number;
    recent_alerts: Array<{
      id: string;
      alert_number: string;
      category: string;
      severity: string;
      title: string;
      status: string;
      amount_etb: string | null;
      created_at: string;
    }>;
  };
  sms_overview: {
    gateway_name: string;
    gateway_health: string;
    counts: Record<string, number>;
    delivery_success_rate_pct: number;
    backlog_count: number;
  };
  charts: {
    sales_by_hour: Array<{ hour: string; amount: string }>;
    sales_by_product: Array<{ product_name: string; quantity: string; revenue: string }>;
    sales_by_category: Array<{ category: string; revenue: string }>;
    payment_distribution: Array<{ method: string; amount: string }>;
  };
}

export interface PasskeyCredentialItem {
  id: string;
  credential_id: string;
  device_name: string;
  credential_device_type: string;
  backed_up: boolean;
  transports: string[];
  is_revoked: boolean;
  revoked_at: string | null;
  created_at: string;
  last_used_at: string | null;
}

export interface PublicSystemInfo {
  app_name: string;
  app_version: string;
  organization_name: string | null;
  cafeteria_name: string | null;
  hospital_name: string | null;
  logo_url: string | null;
  licensed_organization_name: string | null;
  license_status: string | null;
  commitment_title_en?: string | null;
  commitment_body_en?: string | null;
  commitment_title_am?: string | null;
  commitment_body_am?: string | null;
}

export interface LicenseConfiguration {
  id: string;
  licensed_organization_name: string | null;
  license_status: string | null;
  notes: string | null;
  commitment_title_en?: string | null;
  commitment_body_en?: string | null;
  commitment_title_am?: string | null;
  commitment_body_am?: string | null;
  is_configured: boolean;
  updated_at: string;
  updated_by: string | null;
  updated_by_name: string | null;
}

export interface SuperAdminInvitation {
  id: string;
  intended_username: string | null;
  intended_full_name: string | null;
  note: string | null;
  expires_at: string;
  used_at: string | null;
  is_revoked: boolean;
  created_at: string;
  invitation_code?: string | null;
}

export interface PasswordRecoveryItem {
  id: string;
  requested_by_username: string;
  status: string;
  reason: string | null;
  requested_ip: string | null;
  authorized_at: string | null;
  expires_at: string | null;
  used_at: string | null;
  created_at: string;
}

export interface PasswordRecoveryAuthorizeResult {
  request_id: string;
  username: string;
  recovery_code: string;
  expires_at: string;
}

export interface SystemDiagnostics {
  checked_by: string;
  application_status: string;
  api_version: string;
  database_status: string;
  database_query_verified: boolean;
  last_successful_health_check_utc: string | null;
  last_connection_error: string | null;
  environment: string;
  deployment_node_mode: string;
  node_device_id: string;
  super_admin_initialized: boolean;
  timezone: string;
  currency: string;
  checked_at_utc: string;
}

// ==============================================================================
// PHASE 3.1 — EMPLOYEES & DEPARTMENTS (NO SALARY FIELDS)
// ==============================================================================

export interface DepartmentItem {
  id: string;
  department_code: string;
  department_name: string;
  department_name_am: string | null;
  description: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface EmployeeHistoryItem {
  id: string;
  change_type: string;
  previous_department: string | null;
  new_department: string | null;
  previous_position: string | null;
  new_position: string | null;
  previous_status: string | null;
  new_status: string | null;
  effective_date: string;
  notes: string | null;
  created_at: string;
}

export interface EmployeeDocumentItem {
  id: string;
  document_type: string;
  title: string;
  reference_note: string | null;
  created_at: string;
}

export interface EmployeeItem {
  id: string;
  employee_code: string;
  user_id: string | null;
  full_name: string;
  gender: string | null;
  phone_number: string;
  email: string | null;
  address: string | null;
  department_id: string;
  department_name: string;
  job_position: string;
  employment_type: string;
  date_of_employment: string;
  employment_status: string;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  profile_photo_url: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  employment_history?: EmployeeHistoryItem[];
  documents?: EmployeeDocumentItem[];
}

export interface EmployeeDashboardMetrics {
  total_employees: number;
  active_employees: number;
  inactive_employees: number;
  on_leave_employees: number;
  suspended_employees: number;
  resigned_employees: number;
  terminated_employees: number;
  total_departments: number;
  status_breakdown: Record<string, number>;
  department_breakdown: Array<{
    department_id: string;
    department_code: string;
    department_name: string;
    employee_count: number;
    is_active: boolean;
  }>;
}

// ==============================================================================
// PHASE 3.2 — ATTENDANCE MANAGEMENT
// ==============================================================================

export interface AttendanceRuleItem {
  id: string;
  rule_name: string;
  grace_period_minutes: number;
  standard_daily_hours: string;
  default_shift_start_time: string;
  default_shift_end_time: string;
  overtime_enabled: boolean;
  overtime_min_minutes: number;
  allow_offline_sync: boolean;
  is_active: boolean;
  updated_at: string;
}

export interface AttendanceRecordItem {
  id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  department_name: string;
  attendance_date: string;
  shift_assignment_id: string | null;
  shift_name: string | null;
  clock_in_at: string | null;
  clock_out_at: string | null;
  scheduled_start_at: string | null;
  scheduled_end_at: string | null;
  total_break_minutes: number;
  total_worked_minutes: number;
  late_minutes: number;
  early_departure_minutes: number;
  overtime_minutes: number;
  status: string;
  source: string;
  sync_conflict: boolean;
  is_finalized: boolean;
  notes: string | null;
  breaks: Array<{
    id: string;
    break_start_at: string;
    break_end_at: string | null;
    duration_minutes: number;
    notes: string | null;
  }>;
  created_at: string;
}

export interface AttendanceCorrectionItem {
  id: string;
  attendance_record_id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  attendance_date: string;
  request_type: string;
  requested_clock_in_at: string | null;
  requested_clock_out_at: string | null;
  requested_break_minutes: number | null;
  reason: string;
  status: string;
  review_notes: string | null;
  reviewed_at: string | null;
  created_at: string;
}

// ==============================================================================
// PHASE 3.3 — SHIFT MANAGEMENT
// ==============================================================================

export interface ShiftTemplateItem {
  id: string;
  shift_code: string;
  shift_name: string;
  shift_name_am: string | null;
  shift_type: string;
  start_time: string;
  end_time: string;
  crosses_midnight: boolean;
  break_duration_minutes: number;
  grace_period_minutes: number;
  department_id: string | null;
  department_name: string | null;
  max_staff_capacity: number;
  is_active: boolean;
  description: string | null;
}

export interface ShiftAssignmentItem {
  id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  department_id: string;
  department_name: string;
  shift_template_id: string;
  shift_name: string;
  shift_type: string;
  assignment_date: string;
  scheduled_start_at: string;
  scheduled_end_at: string;
  crosses_midnight: boolean;
  status: string;
  notes: string | null;
  cancellation_reason: string | null;
}

export interface ShiftChangeRequestItem {
  id: string;
  shift_assignment_id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  current_assignment_date: string;
  current_shift_name: string;
  request_type: string;
  target_date: string | null;
  target_shift_template_id: string | null;
  swap_with_employee_id: string | null;
  reason: string;
  status: string;
  review_notes: string | null;
  reviewed_at: string | null;
  created_at: string;
}

// ==============================================================================
// PHASE 3.4 — PAYROLL MANAGEMENT (GENERAL MANAGER ONLY)
// ==============================================================================

export interface PayrollRuleItem {
  id: string;
  rule_name: string;
  rule_code: string;
  effective_from: string;
  effective_to: string | null;
  tax_rate_pct: string;
  pension_employee_pct: string;
  pension_employer_pct: string;
  overtime_multiplier: string;
  absence_deduction_enabled: boolean;
  late_deduction_enabled: boolean;
  standard_working_days_per_month: number;
  is_active: boolean;
  notes: string | null;
  created_at: string;
}

export interface EmployeeSalaryItem {
  id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  department_name: string;
  job_position: string;
  salary_type: string;
  basic_salary: string;
  default_allowance: string;
  overtime_hourly_rate: string;
  bank_name: string | null;
  bank_account_number: string | null;
  effective_date: string;
  status: string;
  updated_at: string;
}

export interface PayrollPeriodItem {
  id: string;
  period_code: string;
  period_name: string;
  start_date: string;
  end_date: string;
  status: string;
  payroll_rule_id: string | null;
  total_employees: number;
  total_gross: string;
  total_deductions: string;
  total_net: string;
  total_employer_cost: string;
  calculated_at: string | null;
  finalized_at: string | null;
  reopen_reason: string | null;
  created_at: string;
}

export interface PayrollRecordItem {
  id: string;
  payroll_period_id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  department_name: string;
  job_position: string;
  salary_type: string;
  basic_salary: string;
  days_worked: number;
  scheduled_days: number;
  approved_absences: number;
  late_minutes: number;
  approved_overtime_minutes: number;
  overtime_pay: string;
  allowances_total: string;
  bonuses_total: string;
  gross_salary: string;
  tax_deduction: string;
  pension_employee_deduction: string;
  absence_deduction: string;
  advance_deduction: string;
  other_deductions: string;
  total_deductions: string;
  net_salary: string;
  employer_pension_contribution: string;
  total_employer_cost: string;
  attendance_flags: string[];
  status: string;
  earnings: Array<{ id: string; item_type: string; description: string; amount: string }>;
  deductions: Array<{ id: string; item_type: string; description: string; amount: string }>;
}

export interface PayslipItem {
  id: string;
  payslip_number: string;
  payroll_record_id: string;
  payroll_period_id: string;
  period_name: string;
  period_code: string;
  start_date: string;
  end_date: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  department_name: string;
  job_position: string;
  organization_name: string;
  basic_salary: string;
  overtime_pay: string;
  allowances_total: string;
  bonuses_total: string;
  gross_salary: string;
  tax_deduction: string;
  pension_employee_deduction: string;
  absence_deduction: string;
  advance_deduction: string;
  other_deductions: string;
  total_deductions: string;
  net_salary: string;
  payment_status: string;
  issued_at: string;
}

export interface PayrollPaymentItem {
  id: string;
  payroll_record_id: string;
  payslip_id: string | null;
  employee_name: string;
  employee_code: string;
  period_name: string;
  payment_date: string;
  payment_method: string;
  transaction_reference: string | null;
  amount_paid: string;
  payment_status: string;
  notes: string | null;
  created_at: string;
}

export interface DuplicateRevenueAlert {
  id: string;
  alert_number: string;
  rule_code: string;
  risk_score: number;
  severity: string;
  title: string;
  explanation: string;
  record_a_type: string;
  record_a_id: string;
  record_a_ref: string;
  record_a_amount: string;
  record_a_time: string;
  record_a_actor: string | null;
  record_b_type: string;
  record_b_id: string;
  record_b_ref: string;
  record_b_amount: string;
  record_b_time: string;
  record_b_actor: string | null;
  status: string;
  resolution_type: string | null;
  resolution_notes: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface InventorySecurityAlert {
  id: string;
  alert_number: string;
  rule_code: string;
  severity: string;
  title: string;
  description: string;
  product_id: string | null;
  product_name?: string | null;
  location_id: string | null;
  location_name?: string | null;
  actor_name?: string | null;
  variance_qty: string | null;
  estimated_loss_etb: string | null;
  status: string;
  investigation_notes: string | null;
  resolution_outcome: string | null;
  created_at: string;
}

export interface SessionItem {
  session_id: string;
  device_id: string | null;
  device_name: string;
  platform: string;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
  last_active_at: string;
  expires_at: string;
  revoked_at: string | null;
  status: "active" | "revoked" | "expired" | string;
  is_current: boolean;
}

export interface SecurityAuditEntry {
  id: string;
  action: string;
  description: string;
  workstation: string | null;
  ip_address: string | null;
  user_agent: string | null;
  severity: string;
  created_at: string;
}

export interface SuperAdminSecurityOverview {
  account: {
    id: string;
    full_name: string;
    username: string;
    role_name: string;
    is_active: boolean;
    is_initial_super_admin: boolean;
    created_at: string;
    last_login_at: string | null;
    last_password_change_at: string | null;
  };
  mfa: MfaStatusResponse;
  password_policy: {
    rule_summary: string;
    max_login_attempts: number;
    lockout_minutes: number;
  };
  active_sessions: SessionItem[];
  recent_successful_logins: SecurityAuditEntry[];
  recent_failed_logins: SecurityAuditEntry[];
  password_change_history: SecurityAuditEntry[];
  security_alerts: SecurityAuditEntry[];
}

