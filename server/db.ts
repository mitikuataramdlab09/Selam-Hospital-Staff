import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hashPassword, utcNowIso, validatePasswordStrength } from "./security.ts";
import { initOperationalSchema } from "./modules/schema.ts";

export const SYSTEM_ROLES: Array<[string, string]> = [
  ["Super Admin", "Full system administration, security configuration, and user/role governance (no salary/payroll access)."],
  ["General Manager", "Executive hospital cafeteria authority with sole access to confidential salary and payroll records."],
  ["General Administrator", "Hospital cafeteria executive oversight across operations, finance, and alerts."],
  ["Cafeteria Manager", "Daily cafeteria operations, service channels, shifts, attendance, and staff coordination."],
  ["HR / Staff Admin", "Workforce administration for employee profiles, departments, and attendance records (no salary/payroll access)."],
  ["Finance Officer", "Financial accounting, cash closing, expenses, and tax compliance (no salary/payroll access)."],
  ["Cashier", "Counter POS sales processing, receipts, and shift cash reconciliation."],
  ["Waiter", "Table service order taking, kitchen dispatch, and service confirmation."],
  ["Kitchen Staff", "Kitchen display queue management and meal preparation status updates."],
  ["Storekeeper", "Inventory receiving, issuing, stock counts, and wastage control."],
  ["Purchasing Officer", "Supplier management and procurement order registration."],
  ["Auditor", "Read-only financial, inventory, and security audit inspection (no salary/payroll access)."],
  ["Employee", "Standard cafeteria employee self-service for attendance, shifts, and correction requests."],
];

export const PAYROLL_PERMISSIONS = new Set<string>([
  "payroll.view",
  "payroll.manage",
  "payroll.approve",
  "payroll.export",
]);

export const SYSTEM_PERMISSIONS: Array<[string, string, string]> = [
  ["dashboard.view", "View administrative dashboard overview and system health", "dashboard"],
  ["users.view", "View staff accounts and role assignments", "users"],
  ["users.create", "Create new staff accounts", "users"],
  ["users.update", "Update staff details and role assignments", "users"],
  ["users.deactivate", "Activate or deactivate staff accounts", "users"],
  ["roles.view", "View roles and assigned permissions", "roles"],
  ["roles.manage", "Create roles and modify role permissions", "roles"],
  ["organization.view", "View organization and cafeteria profile settings", "organization"],
  ["organization.update", "Create or update organization profile and logo", "organization"],
  ["audit_logs.view", "View security and administrative audit logs", "audit_logs"],
  ["system.settings.view", "View system and hybrid node configuration", "system"],
  ["system.settings.manage", "Update non-secret system settings and language defaults", "system"],
  ["products.view", "View product catalog, food/drink menus, and barcodes", "products"],
  ["products.create", "Create new products and upload product images", "products"],
  ["products.update", "Edit product catalog items, pricing, and availability", "products"],
  ["products.deactivate", "Activate or deactivate products", "products"],
  ["products.export", "Export product catalog reports", "products"],
  ["categories.manage", "Create and edit product categories and units of measure", "categories"],
  ["recipes.view", "View food and beverage recipes and cost calculations", "recipes"],
  ["recipes.manage", "Create and update recipes and ingredient quantities", "recipes"],
  ["suppliers.view", "View suppliers and supplier-product mappings", "suppliers"],
  ["suppliers.create", "Register new suppliers", "suppliers"],
  ["suppliers.update", "Update supplier profiles and linked products", "suppliers"],
  ["suppliers.deactivate", "Activate or deactivate suppliers", "suppliers"],
  ["suppliers.export", "Export supplier directories", "suppliers"],
  ["purchases.view", "View purchase orders and supplier history", "purchases"],
  ["purchases.create", "Create and edit draft purchase orders", "purchases"],
  ["purchases.submit", "Submit purchase orders for approval", "purchases"],
  ["purchases.approve", "Approve submitted purchase orders", "purchases"],
  ["purchases.cancel", "Cancel purchase orders", "purchases"],
  ["goods_receipts.view", "View goods receipts and batch deliveries", "goods_receipts"],
  ["goods_receipts.create", "Register draft goods receipts against approved POs", "goods_receipts"],
  ["goods_receipts.confirm", "Confirm goods receipts and post stock into inventory", "goods_receipts"],
  ["inventory.view", "View inventory balances, batches, locations, and ledger", "inventory"],
  ["inventory.receive", "Receive stock into inventory locations", "inventory"],
  ["inventory.issue", "Issue stock out of inventory locations", "inventory"],
  ["inventory.transfer", "Create, approve, and complete inter-location stock transfers", "inventory"],
  ["inventory.adjust", "Record stock adjustments, damage, expiry, and wastage", "inventory"],
  ["inventory.count", "Create and submit physical stock counts", "inventory"],
  ["inventory.approve_adjustments", "Approve material stock adjustments and stock count variances", "inventory"],
  ["inventory.reports.view", "View and export inventory valuation, expiry, and movement reports", "inventory"],
  ["owner.dashboard.view", "View unified real-time Owner financial, POS, inventory, security, and SMS dashboard", "owner"],
  ["pos.sales.view", "View POS sales transactions and receipts", "pos"],
  ["pos.sales.create", "Process POS sales transactions", "pos"],
  ["pos.shifts.manage", "Open and close own cashier shifts and record cash counts", "pos"],
  ["pos.cancellations.request", "Submit sale or order cancellation requests", "pos"],
  ["pos.cancellations.approve", "Approve or reject sale cancellations and execute voids", "pos"],
  ["pos.refunds.request", "Submit refund requests against completed sales", "pos"],
  ["pos.refunds.approve", "Approve or reject refund requests", "pos"],
  ["pos.discounts.override", "Authorize discounts exceeding cashier threshold", "pos"],
  ["finance.reconciliation.view", "View cashier shift cash reconciliations and discrepancy logs", "finance"],
  ["finance.reconciliation.verify", "Verify and finalize cashier cash reconciliations", "finance"],
  ["finance.expenses.view", "View cafeteria operating expenses", "finance"],
  ["finance.expenses.manage", "Record and approve cafeteria operating expenses", "finance"],
  ["security.alerts.view", "View financial security alerts and duplicate sale logs", "security"],
  ["security.alerts.investigate", "Investigate, assign, escalate, and resolve financial security alerts", "security"],
  ["security.policies.manage", "Configure discount policies, refund policies, and business day thresholds", "security"],
  ["sms.view", "View SMS outbox, delivery status history, and gateway health", "sms"],
  ["sms.manage", "Configure SMS providers, notification rules, and retry failed messages", "sms"],
  ["employees.view", "View employee directory, profiles, and employment history", "employees"],
  ["employees.create", "Register new employee operational profiles", "employees"],
  ["employees.update", "Edit employee profiles, promotions, and documents", "employees"],
  ["employees.status", "Change employee status (Active, Inactive, On Leave, etc.)", "employees"],
  ["employees.export", "Export operational employee directory reports", "employees"],
  ["departments.manage", "Add, edit, and deactivate cafeteria departments", "employees"],
  ["attendance.self", "Clock in/out, start/end break, view own attendance, and submit corrections", "attendance"],
  ["attendance.view", "View operational attendance dashboard, records, and reports", "attendance"],
  ["attendance.manage", "Record manual attendance, review corrections, and configure rules", "attendance"],
  ["shifts.self", "View own shift schedule and submit shift change requests", "shifts"],
  ["shifts.view", "View shift schedules, coverage, and operational shift reports", "shifts"],
  ["shifts.manage", "Configure shift templates, assign employees, and review shift requests", "shifts"],
  ["payroll.view", "View confidential employee salary records, payroll runs, and payslips (General Manager only)", "payroll"],
  ["payroll.manage", "Configure salaries, payroll rules, and calculate payroll periods (General Manager only)", "payroll"],
  ["payroll.approve", "Validate, finalize, reopen payroll periods, and record payments (General Manager only)", "payroll"],
  ["payroll.export", "Export confidential payroll reports and download PDF payslips (General Manager only)", "payroll"],
  ["product_image.upload", "Capture and upload product images", "products"],
  ["product_image.manage", "Set primary product image, archive, and restore product photos", "products"],
  ["products.availability.manage", "Mark products out of stock, temporarily unavailable, or re-activate", "products"],
  ["products.availability.override", "Override POS product availability block with mandatory reason", "pos"],
  ["categories.view", "View product categories and units", "categories"],
  ["customer_menu.view", "View digital customer food & beverage menu", "products"],
  ["duplicate_revenue.view", "View duplicate revenue alerts and record comparison", "security"],
  ["duplicate_revenue.investigate", "Investigate duplicate revenue alerts", "security"],
  ["duplicate_revenue.resolve", "Resolve or reverse duplicate revenue entries", "security"],
  ["cash.reconcile.reopen", "Reopen closed cash drawer reconciliations with audit reason", "finance"],
  ["inventory.security.view", "View inventory security alerts and discrepancy flags", "inventory"],
  ["inventory.security.investigate", "Investigate and resolve inventory discrepancy alerts", "inventory"],
  ["inventory.requisitions.create", "Create internal stock requisitions between locations", "inventory"],
  ["inventory.requisitions.approve", "Approve and issue internal stock requisitions", "inventory"],
  ["suppliers.bank.change_request", "Submit supplier bank account change requests", "suppliers"],
  ["suppliers.bank.verify", "Independently verify supplier bank account change requests", "suppliers"],
  ["procurement.invoices.match", "Register and 3-way match supplier invoices", "purchases"],
  ["procurement.payments.release", "Release verified supplier payments", "purchases"],
  ["food_safety.view", "View cold chain temperature logs, expiry, quarantine, and hygiene", "food_safety"],
  ["food_safety.manage", "Log cold chain temperatures, hygiene inspections, and cleaning tasks", "food_safety"],
  ["food_safety.quarantine", "Quarantine, release, or dispose unsafe/expired food batches", "food_safety"],
  ["food_safety.incidents", "Report and manage food safety incidents and recalls", "food_safety"],
  ["workforce.leave.manage", "Approve or reject staff leave requests", "employees"],
  ["workforce.overtime.approve", "Approve or reject staff overtime requests", "employees"],
  ["workforce.meals.manage", "View and manage staff meal tracking and labor analytics", "employees"],
  ["workforce.fraud.investigate", "Investigate workforce attendance and meal fraud alerts", "security"],
];

export const DEFAULT_ROLE_PERMISSION_MAP: Record<string, string[]> = {
  "Super Admin": SYSTEM_PERMISSIONS.map((p) => p[0]).filter((name) => !PAYROLL_PERMISSIONS.has(name)),
  "General Manager": [
    "dashboard.view", "owner.dashboard.view", "roles.view", "organization.view", "audit_logs.view", "system.settings.view",
    "employees.view", "employees.create", "employees.update", "employees.status", "employees.export", "departments.manage",
    "attendance.self", "attendance.view", "attendance.manage", "shifts.self", "shifts.view", "shifts.manage",
    "payroll.view", "payroll.manage", "payroll.approve", "payroll.export",
    "pos.sales.view", "finance.reconciliation.view", "finance.expenses.view", "security.alerts.view", "sms.view",
    "duplicate_revenue.view", "inventory.security.view", "food_safety.view", "workforce.leave.manage",
    "workforce.overtime.approve", "workforce.meals.manage", "workforce.fraud.investigate",
  ],
  "General Administrator": [
    "dashboard.view", "owner.dashboard.view", "roles.view", "organization.view", "audit_logs.view", "system.settings.view",
    "products.view", "products.export", "recipes.view", "suppliers.view", "suppliers.export", "purchases.view", "purchases.approve",
    "goods_receipts.view", "inventory.view", "inventory.approve_adjustments", "inventory.reports.view",
    "pos.sales.view", "pos.cancellations.approve", "pos.refunds.approve", "pos.discounts.override",
    "finance.reconciliation.view", "finance.reconciliation.verify", "finance.expenses.view", "finance.expenses.manage",
    "security.alerts.view", "security.alerts.investigate", "sms.view",
    "employees.view", "employees.export", "attendance.view", "shifts.view",
    "customer_menu.view", "duplicate_revenue.view", "duplicate_revenue.investigate", "duplicate_revenue.resolve",
    "cash.reconcile.reopen", "inventory.security.view", "inventory.security.investigate",
    "suppliers.bank.verify", "procurement.invoices.match", "procurement.payments.release",
    "food_safety.view", "food_safety.manage", "food_safety.quarantine", "food_safety.incidents",
  ],
  "Cafeteria Manager": [
    "dashboard.view", "owner.dashboard.view", "roles.view", "organization.view", "system.settings.view",
    "products.view", "products.create", "products.update", "products.deactivate", "products.export",
    "product_image.upload", "product_image.manage", "products.availability.manage", "products.availability.override",
    "categories.view", "categories.manage", "recipes.view", "recipes.manage", "customer_menu.view",
    "suppliers.view", "suppliers.export",
    "purchases.view", "purchases.create", "purchases.submit", "purchases.approve", "goods_receipts.view",
    "inventory.view", "inventory.issue", "inventory.transfer", "inventory.approve_adjustments", "inventory.reports.view",
    "inventory.requisitions.create", "inventory.requisitions.approve", "inventory.security.view", "inventory.security.investigate",
    "pos.sales.view", "pos.cancellations.approve", "pos.refunds.approve", "pos.discounts.override",
    "finance.reconciliation.view", "finance.reconciliation.verify", "finance.expenses.view",
    "security.alerts.view", "security.alerts.investigate", "duplicate_revenue.view", "duplicate_revenue.investigate", "sms.view",
    "employees.view", "employees.create", "employees.update", "employees.status", "employees.export", "departments.manage",
    "attendance.self", "attendance.view", "attendance.manage", "shifts.self", "shifts.view", "shifts.manage",
    "food_safety.view", "food_safety.manage", "food_safety.quarantine", "food_safety.incidents",
    "workforce.leave.manage", "workforce.overtime.approve", "workforce.meals.manage",
  ],
  "HR / Staff Admin": [
    "dashboard.view", "organization.view", "employees.view", "employees.create", "employees.update", "employees.status",
    "employees.export", "departments.manage", "attendance.self", "attendance.view", "attendance.manage",
    "shifts.self", "shifts.view", "shifts.manage", "workforce.leave.manage", "workforce.overtime.approve", "workforce.meals.manage",
  ],
  "Finance Officer": [
    "dashboard.view", "owner.dashboard.view", "organization.view", "audit_logs.view",
    "products.view", "products.export", "recipes.view", "suppliers.view", "suppliers.export",
    "purchases.view", "purchases.approve", "goods_receipts.view", "inventory.view", "inventory.reports.view",
    "pos.sales.view", "finance.reconciliation.view", "finance.reconciliation.verify", "cash.reconcile.reopen",
    "finance.expenses.view", "finance.expenses.manage", "security.alerts.view", "sms.view",
    "duplicate_revenue.view", "duplicate_revenue.investigate", "duplicate_revenue.resolve",
    "suppliers.bank.verify", "procurement.invoices.match", "procurement.payments.release",
  ],
  "Cashier": [
    "dashboard.view", "organization.view", "products.view", "customer_menu.view", "pos.sales.view", "pos.sales.create",
    "pos.shifts.manage", "pos.cancellations.request", "pos.refunds.request", "attendance.self", "shifts.self",
    "products.availability.manage",
  ],
  "Waiter": [
    "dashboard.view", "organization.view", "products.view", "customer_menu.view", "pos.sales.view", "pos.cancellations.request",
    "attendance.self", "shifts.self",
  ],
  "Kitchen Staff": [
    "dashboard.view", "organization.view", "products.view", "customer_menu.view", "recipes.view", "inventory.view",
    "inventory.requisitions.create", "products.availability.manage", "food_safety.view", "food_safety.manage",
    "attendance.self", "shifts.self",
  ],
  "Storekeeper": [
    "dashboard.view", "organization.view", "products.view", "categories.view", "categories.manage", "suppliers.view",
    "purchases.view", "goods_receipts.view", "goods_receipts.create", "goods_receipts.confirm",
    "inventory.view", "inventory.receive", "inventory.issue", "inventory.transfer", "inventory.adjust", "inventory.count", "inventory.reports.view",
    "inventory.requisitions.create", "inventory.requisitions.approve", "inventory.security.view",
    "food_safety.view", "food_safety.manage", "food_safety.quarantine",
    "attendance.self", "shifts.self",
  ],
  "Purchasing Officer": [
    "dashboard.view", "organization.view", "products.view", "suppliers.view", "suppliers.create", "suppliers.update",
    "suppliers.deactivate", "suppliers.export", "suppliers.bank.change_request",
    "purchases.view", "purchases.create", "purchases.submit", "purchases.cancel",
    "goods_receipts.view", "inventory.view", "procurement.invoices.match", "attendance.self", "shifts.self",
  ],
  "Auditor": [
    "dashboard.view", "owner.dashboard.view", "roles.view", "organization.view", "audit_logs.view", "system.settings.view",
    "products.view", "products.export", "recipes.view", "suppliers.view", "suppliers.export", "purchases.view",
    "goods_receipts.view", "inventory.view", "inventory.reports.view", "inventory.security.view", "pos.sales.view",
    "finance.reconciliation.view", "finance.expenses.view", "security.alerts.view", "duplicate_revenue.view", "sms.view",
    "food_safety.view", "employees.view", "attendance.view", "shifts.view",
  ],
  "Employee": ["dashboard.view", "organization.view", "customer_menu.view", "attendance.self", "shifts.self"],
};

const DEFAULT_DEPARTMENTS: Array<[string, string, string, string]> = [
  ["DEPT-KIT", "Kitchen", "ወጥ ቤት", "Main cooking and kitchen operations"],
  ["DEPT-PREP", "Food Preparation", "የምግብ ዝግጅት", "Ingredient preparation and meal plating"],
  ["DEPT-COF", "Coffee & Tea", "ቡና እና ሻይ", "Traditional coffee, espresso, macchiato, and tea station"],
  ["DEPT-BEV", "Beverage Service", "የመጠጥ አገልግሎት", "Water, soft drinks, juice, and dairy service"],
  ["DEPT-CSH", "Cashier", "ገንዘብ ተቀባይ", "POS billing and cash reconciliation counter"],
  ["DEPT-WTR", "Waiter / Table Service", "አስተናጋጅ", "Dining hall and hospital ward table service"],
  ["DEPT-CLN", "Cleaning & Sanitation", "ጽዳት እና ንጽህና", "Kitchen hygiene, dishwashing, and dining sanitation"],
  ["DEPT-STR", "Store & Inventory", "መጋዘን እና ክምችት", "Receiving, storage, and stock control"],
  ["DEPT-MGT", "Management", "አመራር", "Cafeteria supervision and operational management"],
  ["DEPT-ADM", "Administration", "አስተዳደር", "Office coordination and system administration"],
];

const DEFAULT_UNITS: Array<[string, string, string, string | null, string]> = [
  ["Piece", "ፍሬ", "pcs", null, "1.000000"],
  ["Kilogram", "ኪሎ ግራም", "kg", null, "1.000000"],
  ["Gram", "ግራም", "g", "Kilogram", "0.001000"],
  ["Liter", "ሊትር", "L", null, "1.000000"],
  ["Milliliter", "ሚሊ ሊትር", "mL", "Liter", "0.001000"],
  ["Bottle", "ጠርሙስ", "btl", null, "1.000000"],
  ["Packet", "ፓኬት", "pkt", null, "1.000000"],
  ["Box", "ሳጥን", "box", null, "1.000000"],
  ["Cup", "ስኒ / ኩባያ", "cup", null, "1.000000"],
  ["Plate", "ሳህን", "plt", null, "1.000000"],
  ["Portion", "ድርሻ", "por", null, "1.000000"],
  ["Bag", "ከረጢት / ጆንያ", "bag", null, "1.000000"],
  ["Carton", "ካርቶን", "ctn", null, "1.000000"],
];

const DEFAULT_CATEGORIES: Array<[string, string, string, string | null]> = [
  ["Food", "ምግብ", "Prepared cafeteria meals, breakfast, lunch, dinner, and bakery", null],
  ["Drinks", "መጠጦች", "Coffee, tea, bottled water, soft drinks, juice, and milk", null],
  ["Supplies", "አቅርቦቶች", "Raw ingredients, cooking supplies, and disposable consumables", null],
  ["Ethiopian Traditional Food", "የኢትዮጵያ ባህላዊ ምግብ", "Injera and traditional dishes", "Food"],
  ["Breakfast", "ቁርስ", "Morning cafeteria menu", "Food"],
  ["Lunch & Dinner", "ምሳ እና እራት", "Main meal selections", "Food"],
  ["Snacks & Bakery", "መክሰስ እና ዳቦ", "Cakes, bread, and light snacks", "Food"],
  ["Coffee & Tea", "ቡና እና ሻይ", "Ethiopian coffee, macchiato, espresso, cappuccino, and tea", "Drinks"],
  ["Cold Beverages", "ቀዝቃዛ መጠጦች", "Bottled water, soft drinks, juice, and milk", "Drinks"],
  ["Kitchen Ingredients", "የማብሰያ ግብዓቶች", "Coffee beans, sugar, oil, flour, spices", "Supplies"],
  ["Consumables & Cleaning", "ተጠቃሚ እቃዎች", "Cups, plates, packaging, and cleaning materials", "Supplies"],
];

const DEFAULT_LOCATIONS: Array<[string, string, string]> = [
  ["Main Store", "ዋና መጋዘን", "Central hospital cafeteria dry and bulk store"],
  ["Kitchen Store", "የወጥ ቤት መጋዘን", "Active culinary preparation ingredient store"],
  ["Beverage Store", "የመጠጥ መጋዘን", "Bottled drinks, juices, coffee, and tea stock"],
  ["Cafeteria Counter", "የካፍቴሪያ ካውንተር", "Front-of-house POS service stock"],
  ["Cold Storage", "ቀዝቃዛ ማከማቻ", "Refrigerated dairy, meat, and perishable goods"],
  ["Bakery Store", "የዳቦ መጋዘን", "Flour, bakery ingredients, and baked products"],
];

const DEFAULT_SHIFT_TEMPLATES: Array<[string, string, string, string, string, string, number, number, number, number]> = [
  ["SHF-MORN", "Morning Shift", "የጠዋት ፈረቃ", "morning", "06:00", "14:00", 0, 30, 15, 12],
  ["SHF-AFTN", "Afternoon Shift", "የከሰዓት ፈረቃ", "afternoon", "14:00", "22:00", 0, 30, 15, 12],
  ["SHF-NGHT", "Night Shift", "የሌሊት ፈረቃ", "night", "22:00", "06:00", 1, 30, 15, 6],
];

const DEFAULT_NOTIFICATION_RULES: Array<[string, string, string, string]> = [
  ["unauthorized_sale_cancellation", "critical", "SELAM CAFETERIA ALERT: Sale cancellation activity recorded.", "የሰላም ካፍቴሪያ ማስጠንቀቂያ: ያልተፈቀደ የሽያጭ ስረዛ ተመዝግቧል።"],
  ["completed_sale_void", "high", "SELAM CAFETERIA ALERT: Completed sale voided.", "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የተጠናቀቀ ሽያጭ ተሰርዟል።"],
  ["refund_request", "medium", "SELAM CAFETERIA ALERT: Refund requested.", "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የተመላሽ ጥያቄ ቀርቧል።"],
  ["completed_refund", "high", "SELAM CAFETERIA ALERT: Refund recorded.", "የሰላም ካፍቴሪያ ማስጠንቀቂያ: ተመላሽ ተመዝግቧል።"],
  ["suspicious_refund", "critical", "SELAM CAFETERIA SECURITY ALERT: Suspicious refund flagged.", "የሰላም ካፍቴሪያ የደህንነት ማስጠንቀቂያ: አጠራጣሪ ተመላሽ ተለይቷል።"],
  ["discount_limit_exceeded", "high", "SELAM CAFETERIA ALERT: Discount limit exceeded.", "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የቅናሽ ገደብ ማለፍ።"],
  ["cash_shortage", "critical", "SELAM CAFETERIA ALERT: Cash shortage detected.", "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የገንዘብ ጉድለት ተገኝቷል።"],
  ["cash_overage", "high", "SELAM CAFETERIA ALERT: Cash overage detected.", "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የገንዘብ ትርፍ ተገኝቷል።"],
  ["daily_sales_threshold", "low", "SELAM CAFETERIA: Daily sales threshold reached.", "የሰላም ካፍቴሪያ: የዕለቱ የሽያጭ ግብ ደረጃ ተደርሷል።"],
  ["sms_gateway_outage", "critical", "SELAM CAFETERIA SYSTEM ALERT: SMS gateway experiencing failures.", "የሰላም ካፍቴሪያ የስርዓት ማስጠንቀቂያ: የኤስኤምኤስ አገልግሎት ችግር አጋጥሞታል።"],
];

export function resolveSqlitePath(): string {
  const custom = (process.env.SQLITE_DB_PATH || "").trim();
  if (custom) return path.resolve(custom);
  return path.join(process.cwd(), "data", "selam_cafeteria.db");
}

export function resolveUploadsDir(): string {
  const custom = (process.env.UPLOAD_DIR || "").trim();
  if (custom) return path.resolve(custom);
  return path.join(process.cwd(), "data", "uploads");
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      role_name TEXT NOT NULL UNIQUE,
      description TEXT,
      is_system_role INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id TEXT PRIMARY KEY,
      permission_name TEXT NOT NULL UNIQUE,
      description TEXT,
      module_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
      PRIMARY KEY (role_id, permission_id)
    );

    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      department_code TEXT NOT NULL UNIQUE,
      department_name TEXT NOT NULL UNIQUE,
      department_name_am TEXT,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      email TEXT UNIQUE,
      phone_number TEXT,
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      position TEXT,
      password_hash TEXT NOT NULL,
      role_id TEXT NOT NULL REFERENCES roles(id),
      is_active INTEGER NOT NULL DEFAULT 1,
      is_super_admin INTEGER NOT NULL DEFAULT 0,
      is_initial_super_admin INTEGER NOT NULL DEFAULT 0,
      must_change_password INTEGER NOT NULL DEFAULT 0,
      failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      last_login_at TEXT,
      last_password_change_at TEXT,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_users_initial_super_admin
      ON users(is_initial_super_admin) WHERE is_initial_super_admin = 1;

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_jti TEXT NOT NULL UNIQUE,
      token_family TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      replaced_by_jti TEXT,
      device_id TEXT,
      device_name TEXT,
      platform TEXT,
      last_active_at TEXT,
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS ix_refresh_tokens_token_family ON refresh_tokens(token_family);

    CREATE TABLE IF NOT EXISTS super_admin_invitations (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      intended_username TEXT,
      intended_full_name TEXT,
      note TEXT,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      is_revoked INTEGER NOT NULL DEFAULT 0,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_recovery_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      requested_by_username TEXT NOT NULL,
      token_hash TEXT UNIQUE,
      reason TEXT,
      requested_ip TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      delivery_channel TEXT,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      authorized_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      authorized_at TEXT,
      expires_at TEXT,
      used_at TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS ix_password_recovery_tokens_user_id ON password_recovery_tokens(user_id);
    CREATE INDEX IF NOT EXISTS ix_password_recovery_tokens_status ON password_recovery_tokens(status);

    CREATE TABLE IF NOT EXISTS system_bootstrap_state (
      id TEXT PRIMARY KEY,
      initial_setup_completed INTEGER NOT NULL DEFAULT 0,
      initial_super_admin_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      initial_super_admin_username TEXT,
      completed_at TEXT,
      lock_source TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_mfa_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      mfa_enabled INTEGER NOT NULL DEFAULT 0,
      totp_secret TEXT,
      backup_codes_hashes TEXT NOT NULL DEFAULT '[]',
      enrolled_at TEXT,
      last_verified_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mfa_challenges (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      remember_me INTEGER NOT NULL DEFAULT 0,
      device_id TEXT,
      device_name TEXT,
      platform TEXT,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS ix_mfa_challenges_user_id ON mfa_challenges(user_id);

    CREATE TABLE IF NOT EXISTS webauthn_credentials (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      credential_id TEXT NOT NULL UNIQUE,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      transports TEXT NOT NULL DEFAULT '[]',
      device_name TEXT NOT NULL DEFAULT 'Trusted Passkey Device',
      aaguid TEXT,
      credential_device_type TEXT NOT NULL DEFAULT 'singleDevice',
      backed_up INTEGER NOT NULL DEFAULT 0,
      is_revoked INTEGER NOT NULL DEFAULT 0,
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );

    CREATE INDEX IF NOT EXISTS ix_webauthn_credentials_user_id ON webauthn_credentials(user_id);

    CREATE TABLE IF NOT EXISTS webauthn_challenges (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      challenge TEXT NOT NULL UNIQUE,
      flow_type TEXT NOT NULL,
      expected_origin TEXT NOT NULL,
      expected_rp_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS ix_webauthn_challenges_user_id ON webauthn_challenges(user_id);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      user_role TEXT,
      workstation TEXT,
      action TEXT NOT NULL,
      module_name TEXT NOT NULL,
      record_type TEXT NOT NULL,
      record_id TEXT,
      transaction_id TEXT,
      description TEXT NOT NULL,
      before_values TEXT,
      after_values TEXT,
      reason TEXT,
      approval_record TEXT,
      severity TEXT NOT NULL DEFAULT 'info',
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS organization_profile (
      id TEXT PRIMARY KEY,
      organization_name TEXT,
      cafeteria_name TEXT,
      hospital_name TEXT,
      logo_url TEXT,
      address TEXT,
      city TEXT,
      region TEXT,
      country TEXT NOT NULL DEFAULT 'Ethiopia',
      phone_number TEXT,
      alternative_phone TEXT,
      email TEXT,
      website TEXT,
      cafeteria_manager_name TEXT,
      tin_number TEXT,
      business_license_number TEXT,
      opening_hours TEXT,
      closing_hours TEXT,
      currency_code TEXT NOT NULL DEFAULT 'ETB',
      timezone TEXT NOT NULL DEFAULT 'Africa/Addis_Ababa',
      default_language TEXT NOT NULL DEFAULT 'English',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS license_configurations (
      id TEXT PRIMARY KEY,
      licensed_organization_name TEXT,
      license_status TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      id TEXT PRIMARY KEY,
      setting_key TEXT NOT NULL UNIQUE,
      setting_value TEXT NOT NULL,
      description TEXT,
      is_public INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS units_of_measure (
      id TEXT PRIMARY KEY,
      unit_name TEXT NOT NULL UNIQUE,
      unit_name_am TEXT,
      abbreviation TEXT NOT NULL,
      base_unit_id TEXT REFERENCES units_of_measure(id) ON DELETE SET NULL,
      conversion_factor_to_base TEXT NOT NULL DEFAULT '1.000000',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS product_categories (
      id TEXT PRIMARY KEY,
      category_name TEXT NOT NULL UNIQUE,
      category_name_am TEXT,
      description TEXT,
      parent_category_id TEXT REFERENCES product_categories(id) ON DELETE SET NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_locations (
      id TEXT PRIMARY KEY,
      location_name TEXT NOT NULL UNIQUE,
      location_name_am TEXT,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      product_code TEXT NOT NULL UNIQUE,
      barcode TEXT,
      product_name TEXT NOT NULL,
      product_name_am TEXT,
      description TEXT,
      description_am TEXT,
      category_id TEXT NOT NULL REFERENCES product_categories(id),
      product_type TEXT NOT NULL DEFAULT 'food',
      menu_section TEXT,
      is_vegetarian INTEGER NOT NULL DEFAULT 0,
      is_available_for_service INTEGER NOT NULL DEFAULT 1,
      unit_id TEXT NOT NULL REFERENCES units_of_measure(id),
      purchase_price TEXT NOT NULL DEFAULT '0.00',
      selling_price TEXT NOT NULL DEFAULT '0.00',
      weighted_avg_cost TEXT NOT NULL DEFAULT '0.00',
      current_stock TEXT NOT NULL DEFAULT '0.000',
      minimum_stock TEXT NOT NULL DEFAULT '0.000',
      maximum_stock TEXT,
      image_url TEXT,
      expiry_tracking_enabled INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY,
      supplier_code TEXT NOT NULL UNIQUE,
      supplier_name TEXT NOT NULL,
      supplier_name_am TEXT,
      contact_person TEXT,
      phone_number TEXT,
      alternative_phone TEXT,
      email TEXT,
      address TEXT,
      tin_number TEXT,
      payment_terms TEXT,
      notes TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      employee_code TEXT NOT NULL UNIQUE,
      user_id TEXT UNIQUE REFERENCES users(id) ON DELETE SET NULL,
      full_name TEXT NOT NULL,
      gender TEXT,
      phone_number TEXT NOT NULL DEFAULT 'Not Provided',
      email TEXT,
      address TEXT,
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      job_position TEXT NOT NULL,
      employment_type TEXT NOT NULL DEFAULT 'full_time',
      date_of_employment TEXT NOT NULL,
      employment_status TEXT NOT NULL DEFAULT 'Active',
      emergency_contact_name TEXT,
      emergency_contact_phone TEXT,
      profile_photo_url TEXT,
      notes TEXT,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS employee_employment_history (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      change_type TEXT NOT NULL,
      previous_department TEXT,
      new_department TEXT,
      previous_position TEXT,
      new_position TEXT,
      previous_status TEXT,
      new_status TEXT,
      effective_date TEXT NOT NULL,
      notes TEXT,
      changed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS business_day_settings (
      id TEXT PRIMARY KEY,
      business_day_start_time TEXT NOT NULL DEFAULT '06:00',
      daily_sales_target_etb TEXT NOT NULL DEFAULT '0.00',
      target_metric TEXT NOT NULL DEFAULT 'net',
      milestone_percentages TEXT NOT NULL DEFAULT '[50,75,100]',
      large_transaction_alert_etb TEXT NOT NULL DEFAULT '5000.00',
      cash_discrepancy_threshold_etb TEXT NOT NULL DEFAULT '50.00',
      sms_outage_alert_minutes INTEGER NOT NULL DEFAULT 15,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS discount_policies (
      id TEXT PRIMARY KEY,
      max_discount_percent TEXT NOT NULL DEFAULT '10.00',
      max_discount_amount TEXT NOT NULL DEFAULT '200.00',
      daily_discount_threshold TEXT NOT NULL DEFAULT '1000.00',
      require_supervisor_approval INTEGER NOT NULL DEFAULT 1,
      role_limits TEXT NOT NULL DEFAULT '{}',
      cashier_limits TEXT NOT NULL DEFAULT '{}',
      restricted_product_ids TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS refund_policies (
      id TEXT PRIMARY KEY,
      max_self_refund_amount TEXT NOT NULL DEFAULT '0.00',
      require_supervisor_approval INTEGER NOT NULL DEFAULT 1,
      max_refunds_per_shift_alert INTEGER NOT NULL DEFAULT 3,
      allow_unlinked_refund INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sms_gateway_configs (
      id TEXT PRIMARY KEY,
      provider_name TEXT NOT NULL UNIQUE,
      is_primary INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 0,
      api_endpoint TEXT,
      sender_id TEXT NOT NULL DEFAULT 'SELAM_CAFE',
      supports_delivery_receipts INTEGER NOT NULL DEFAULT 0,
      timeout_seconds INTEGER NOT NULL DEFAULT 10,
      max_retries INTEGER NOT NULL DEFAULT 3,
      backoff_base_seconds INTEGER NOT NULL DEFAULT 30,
      health_status TEXT NOT NULL DEFAULT 'healthy',
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_rules (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      severity TEXT NOT NULL DEFAULT 'medium',
      recipient_phones TEXT NOT NULL DEFAULT '[]',
      threshold_value TEXT,
      min_interval_seconds INTEGER NOT NULL DEFAULT 60,
      max_retries INTEGER NOT NULL DEFAULT 3,
      template_en TEXT NOT NULL,
      template_am TEXT NOT NULL,
      business_hours_only INTEGER NOT NULL DEFAULT 0,
      escalation_phone TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS financial_alerts (
      id TEXT PRIMARY KEY,
      alert_number TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      related_sale_id TEXT,
      related_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      amount_etb TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      assigned_to TEXT,
      outcome TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sms_outbox (
      id TEXT PRIMARY KEY,
      outbox_number TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      recipient_phone TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      message_body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      delivery_confirmed INTEGER NOT NULL DEFAULT 0,
      provider_name TEXT,
      provider_message_id TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 3,
      last_error TEXT,
      sent_at TEXT,
      delivered_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shift_templates (
      id TEXT PRIMARY KEY,
      shift_code TEXT NOT NULL UNIQUE,
      shift_name TEXT NOT NULL,
      shift_name_am TEXT,
      shift_type TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      crosses_midnight INTEGER NOT NULL DEFAULT 0,
      break_duration_minutes INTEGER NOT NULL DEFAULT 30,
      grace_period_minutes INTEGER NOT NULL DEFAULT 15,
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      max_staff_capacity INTEGER NOT NULL DEFAULT 12,
      is_active INTEGER NOT NULL DEFAULT 1,
      description TEXT
    );

    CREATE TABLE IF NOT EXISTS attendance_rules (
      id TEXT PRIMARY KEY,
      rule_name TEXT NOT NULL DEFAULT 'Default Attendance Rule',
      grace_period_minutes INTEGER NOT NULL DEFAULT 15,
      standard_daily_hours TEXT NOT NULL DEFAULT '8.00',
      default_shift_start_time TEXT NOT NULL DEFAULT '08:00',
      default_shift_end_time TEXT NOT NULL DEFAULT '16:00',
      overtime_enabled INTEGER NOT NULL DEFAULT 1,
      overtime_min_minutes INTEGER NOT NULL DEFAULT 30,
      allow_offline_sync INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_rules (
      id TEXT PRIMARY KEY,
      rule_name TEXT NOT NULL,
      rule_code TEXT NOT NULL UNIQUE,
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      tax_rate_pct TEXT NOT NULL DEFAULT '0.0000',
      pension_employee_pct TEXT NOT NULL DEFAULT '0.0000',
      pension_employer_pct TEXT NOT NULL DEFAULT '0.0000',
      overtime_multiplier TEXT NOT NULL DEFAULT '1.00',
      absence_deduction_enabled INTEGER NOT NULL DEFAULT 0,
      late_deduction_enabled INTEGER NOT NULL DEFAULT 0,
      standard_working_days_per_month INTEGER NOT NULL DEFAULT 26,
      is_active INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      created_at TEXT NOT NULL
    );
  `);

  ensureColumnExists(db, "password_recovery_tokens", "delivery_channel", "TEXT");
  ensureColumnExists(db, "password_recovery_tokens", "failed_attempts", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(db, "password_recovery_tokens", "revoked_at", "TEXT");
  ensureColumnExists(db, "refresh_tokens", "device_id", "TEXT");
  ensureColumnExists(db, "refresh_tokens", "device_name", "TEXT");
  ensureColumnExists(db, "refresh_tokens", "platform", "TEXT");
  ensureColumnExists(db, "refresh_tokens", "last_active_at", "TEXT");
  ensureColumnExists(db, "mfa_challenges", "device_name", "TEXT");
  ensureColumnExists(db, "mfa_challenges", "platform", "TEXT");

  initOperationalSchema(db);
}

function ensureColumnExists(db: DatabaseSync, tableName: string, columnName: string, columnDef: string): void {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (!columns.some((col) => col.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`);
  }
}

export function seedRbacAndDefaults(db: DatabaseSync): void {
  const now = utcNowIso();

  const insertPerm = db.prepare(
    "INSERT OR IGNORE INTO permissions (id, permission_name, description, module_name, created_at) VALUES (?, ?, ?, ?, ?)"
  );
  for (const [name, desc, mod] of SYSTEM_PERMISSIONS) {
    insertPerm.run(crypto.randomUUID(), name, desc, mod, now);
  }

  const insertRole = db.prepare(
    "INSERT OR IGNORE INTO roles (id, role_name, description, is_system_role, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
  );
  for (const [roleName, desc] of SYSTEM_ROLES) {
    insertRole.run(crypto.randomUUID(), roleName, desc, now, now);
  }

  const permRows = db.prepare("SELECT id, permission_name FROM permissions").all() as Array<{ id: string; permission_name: string }>;
  const roleRows = db.prepare("SELECT id, role_name FROM roles").all() as Array<{ id: string; role_name: string }>;
  const permByName = new Map(permRows.map((p) => [p.permission_name, p.id]));
  const roleByName = new Map(roleRows.map((r) => [r.role_name, r.id]));

  const insertRolePerm = db.prepare(
    "INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)"
  );
  for (const [roleName, permNames] of Object.entries(DEFAULT_ROLE_PERMISSION_MAP)) {
    const roleId = roleByName.get(roleName);
    if (!roleId) continue;
    for (const permName of permNames) {
      const permId = permByName.get(permName);
      if (permId) insertRolePerm.run(roleId, permId);
    }
  }

  const insertDept = db.prepare(
    "INSERT OR IGNORE INTO departments (id, department_code, department_name, department_name_am, description, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)"
  );
  for (const [code, name, nameAm, desc] of DEFAULT_DEPARTMENTS) {
    insertDept.run(crypto.randomUUID(), code, name, nameAm, desc, now, now);
  }

  const orgCount = (db.prepare("SELECT COUNT(*) as c FROM organization_profile").get() as { c: number }).c;
  if (orgCount === 0) {
    db.prepare(
      "INSERT INTO organization_profile (id, country, currency_code, timezone, default_language, is_active, created_at, updated_at) VALUES (?, 'Ethiopia', 'ETB', 'Africa/Addis_Ababa', 'English', 1, ?, ?)"
    ).run(crypto.randomUUID(), now, now);
  }

  const licCount = (db.prepare("SELECT COUNT(*) as c FROM license_configurations").get() as { c: number }).c;
  if (licCount === 0) {
    db.prepare(
      "INSERT INTO license_configurations (id, created_at, updated_at) VALUES (?, ?, ?)"
    ).run(crypto.randomUUID(), now, now);
  }

  const settingsToSeed: Array<[string, string, string, number]> = [
    ["default_language", "English", "Primary interface language (English or Amharic)", 1],
    ["date_calendar_mode", "gregorian", "Date display calendar mode (gregorian or ethiopian)", 1],
    ["display_timezone", "Africa/Addis_Ababa", "User-facing operational timezone", 1],
    ["currency_code", "ETB", "Default operating currency code", 1],
    ["allow_negative_stock", "false", "Allow inventory balance below zero when issuing stock (default false)", 0],
    ["default_purchase_tax_rate", "0.00", "Configurable default purchase tax percentage", 0],
    ["near_expiry_alert_days", "30", "Number of days ahead to flag near-expiry inventory batches", 0],
    ["deployment_node_mode", process.env.DEPLOYMENT_NODE_MODE || "local", "Hybrid node deployment mode (local or cloud)", 0],
    ["node_device_id", process.env.NODE_DEVICE_ID || "selam-primary-node", "Unique identifier for this server node", 0],
    ["footer_commitment_title_en", "OUR COMMITMENT TO QUALITY", "Footer quality commitment heading (English)", 1],
    ["footer_commitment_body_en", "We are dedicated to serving Selam Hospital and its community with fresh, hygienic, nutritious, and high-quality food and beverages. We strive to provide excellent customer service, a welcoming environment, and a satisfying experience for every customer.", "Footer quality commitment message (English)", 1],
    ["footer_commitment_title_am", "የጥራት እና የአገልግሎት ቃል ኪዳናችን", "Footer quality commitment heading (Amharic)", 1],
    ["footer_commitment_body_am", "ለሰላም ሆስፒታልና ለካፌተሪያችን ተጠቃሚዎች ትኩስ፣ ንጹህ፣ ገንቢና ጥራት ያለው ምግብና መጠጥ ለማቅረብ ቁርጠኞች ነን። እያንዳንዱ ተጠቃሚ የሚያረካ አገልግሎት፣ ምቹ አካባቢና አስደሳች ተሞክሮ እንዲያገኝ በጥራትና በኃላፊነት እንሰራለን።", "Footer quality commitment message (Amharic)", 1],
  ];
  const insertSetting = db.prepare(
    "INSERT OR IGNORE INTO system_settings (id, setting_key, setting_value, description, is_public, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
  );
  for (const [k, v, desc, isPub] of settingsToSeed) {
    insertSetting.run(crypto.randomUUID(), k, v, desc, isPub, now);
  }

  const unitIds = new Map<string, string>();
  for (const row of db.prepare("SELECT id, unit_name FROM units_of_measure").all() as Array<{ id: string; unit_name: string }>) {
    unitIds.set(row.unit_name, row.id);
  }
  const insertUnit = db.prepare(
    "INSERT OR IGNORE INTO units_of_measure (id, unit_name, unit_name_am, abbreviation, base_unit_id, conversion_factor_to_base, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)"
  );
  for (const [name, nameAm, abbr, baseName, factor] of DEFAULT_UNITS) {
    if (!unitIds.has(name)) {
      const id = crypto.randomUUID();
      const baseId = baseName ? unitIds.get(baseName) || null : null;
      insertUnit.run(id, name, nameAm, abbr, baseId, factor, now);
      unitIds.set(name, id);
    }
  }

  const catIds = new Map<string, string>();
  for (const row of db.prepare("SELECT id, category_name FROM product_categories").all() as Array<{ id: string; category_name: string }>) {
    catIds.set(row.category_name, row.id);
  }
  const insertCat = db.prepare(
    "INSERT OR IGNORE INTO product_categories (id, category_name, category_name_am, description, parent_category_id, is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)"
  );
  for (const [name, nameAm, desc, parentName] of DEFAULT_CATEGORIES) {
    if (!catIds.has(name)) {
      const id = crypto.randomUUID();
      const parentId = parentName ? catIds.get(parentName) || null : null;
      insertCat.run(id, name, nameAm, desc, parentId, now);
      catIds.set(name, id);
    }
  }

  const insertLoc = db.prepare(
    "INSERT OR IGNORE INTO inventory_locations (id, location_name, location_name_am, description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)"
  );
  for (const [name, nameAm, desc] of DEFAULT_LOCATIONS) {
    insertLoc.run(crypto.randomUUID(), name, nameAm, desc, now);
  }

  if ((db.prepare("SELECT COUNT(*) as c FROM business_day_settings").get() as { c: number }).c === 0) {
    db.prepare("INSERT INTO business_day_settings (id, updated_at) VALUES (?, ?)").run(crypto.randomUUID(), now);
  }
  if ((db.prepare("SELECT COUNT(*) as c FROM discount_policies").get() as { c: number }).c === 0) {
    db.prepare("INSERT INTO discount_policies (id, updated_at) VALUES (?, ?)").run(crypto.randomUUID(), now);
  }
  if ((db.prepare("SELECT COUNT(*) as c FROM refund_policies").get() as { c: number }).c === 0) {
    db.prepare("INSERT INTO refund_policies (id, updated_at) VALUES (?, ?)").run(crypto.randomUUID(), now);
  }

  const insertGateway = db.prepare(
    "INSERT OR IGNORE INTO sms_gateway_configs (id, provider_name, is_primary, is_active, sender_id, supports_delivery_receipts, health_status, updated_at) VALUES (?, ?, ?, ?, 'SELAM_CAFE', ?, 'healthy', ?)"
  );
  insertGateway.run(crypto.randomUUID(), "local_outbox_simulator", 1, 1, 0, now);
  insertGateway.run(crypto.randomUUID(), "primary_http_gateway", 0, 0, 1, now);
  insertGateway.run(crypto.randomUUID(), "secondary_fallback_gateway", 0, 0, 0, now);

  const insertRule = db.prepare(
    "INSERT OR IGNORE INTO notification_rules (id, category, is_active, severity, recipient_phones, template_en, template_am, updated_at) VALUES (?, ?, 1, ?, '[]', ?, ?, ?)"
  );
  for (const [cat, sev, tmplEn, tmplAm] of DEFAULT_NOTIFICATION_RULES) {
    insertRule.run(crypto.randomUUID(), cat, sev, tmplEn, tmplAm, now);
  }

  const insertShift = db.prepare(
    "INSERT OR IGNORE INTO shift_templates (id, shift_code, shift_name, shift_name_am, shift_type, start_time, end_time, crosses_midnight, break_duration_minutes, grace_period_minutes, max_staff_capacity, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)"
  );
  for (const [code, name, nameAm, stype, start, end, crosses, brk, grace, cap] of DEFAULT_SHIFT_TEMPLATES) {
    insertShift.run(crypto.randomUUID(), code, name, nameAm, stype, start, end, crosses, brk, grace, cap);
  }

  if ((db.prepare("SELECT COUNT(*) as c FROM attendance_rules").get() as { c: number }).c === 0) {
    db.prepare("INSERT INTO attendance_rules (id, updated_at) VALUES (?, ?)").run(crypto.randomUUID(), now);
  }

  if ((db.prepare("SELECT COUNT(*) as c FROM payroll_rules").get() as { c: number }).c === 0) {
    db.prepare(
      "INSERT INTO payroll_rules (id, rule_name, rule_code, effective_from, notes, created_at) VALUES (?, 'Configurable Default Payroll Rule (Verify Rates Before Finalizing)', 'DEFAULT-CONF-001', '2026-01-01', 'Rates start at 0% until verified and configured by the General Manager.', ?)"
    ).run(crypto.randomUUID(), now);
  }

  // Ensure singleton bootstrap lock state exists and backfills from any existing Super Admin
  db.prepare(
    "INSERT OR IGNORE INTO system_bootstrap_state (id, initial_setup_completed, updated_at) VALUES ('primary', 0, ?)"
  ).run(now);
  const existingInitial = db
    .prepare(
      `SELECT id, username, created_at
       FROM users
       WHERE is_initial_super_admin = 1 OR is_super_admin = 1
       ORDER BY is_initial_super_admin DESC, created_at ASC
       LIMIT 1`
    )
    .get() as { id: string; username: string; created_at: string } | undefined;
  if (existingInitial) {
    db.prepare(
      `UPDATE system_bootstrap_state
       SET initial_setup_completed = 1,
           initial_super_admin_id = COALESCE(initial_super_admin_id, ?),
           initial_super_admin_username = COALESCE(initial_super_admin_username, ?),
           completed_at = COALESCE(completed_at, ?),
           lock_source = COALESCE(lock_source, 'migration_backfill'),
           updated_at = ?
       WHERE id = 'primary'`
    ).run(existingInitial.id, existingInitial.username, existingInitial.created_at || now, now);
  }
}

export function isInitialSetupCompleted(db: DatabaseSync): boolean {
  const lockRow = db
    .prepare("SELECT initial_setup_completed FROM system_bootstrap_state WHERE id = 'primary'")
    .get() as { initial_setup_completed: number } | undefined;
  if (lockRow?.initial_setup_completed === 1) {
    return true;
  }
  const existingSuper = db
    .prepare("SELECT id FROM users WHERE is_initial_super_admin = 1 OR is_super_admin = 1 LIMIT 1")
    .get();
  return Boolean(existingSuper);
}

export function markInitialSetupCompleted(
  db: DatabaseSync,
  params: { userId: string; username: string; lockSource: string }
): void {
  const now = utcNowIso();
  db.prepare(
    `INSERT INTO system_bootstrap_state (
      id, initial_setup_completed, initial_super_admin_id, initial_super_admin_username,
      completed_at, lock_source, updated_at
    ) VALUES ('primary', 1, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      initial_setup_completed = 1,
      initial_super_admin_id = COALESCE(system_bootstrap_state.initial_super_admin_id, excluded.initial_super_admin_id),
      initial_super_admin_username = COALESCE(system_bootstrap_state.initial_super_admin_username, excluded.initial_super_admin_username),
      completed_at = COALESCE(system_bootstrap_state.completed_at, excluded.completed_at),
      lock_source = COALESCE(system_bootstrap_state.lock_source, excluded.lock_source),
      updated_at = excluded.updated_at`
  ).run(params.userId, params.username, now, params.lockSource, now);
}

export function recordAuditLog(
  db: DatabaseSync,
  params: {
    userId?: string | null;
    userRole?: string | null;
    workstation?: string | null;
    action: string;
    moduleName: string;
    recordType: string;
    recordId?: string | null;
    transactionId?: string | null;
    description: string;
    beforeValues?: Record<string, unknown> | null;
    afterValues?: Record<string, unknown> | null;
    reason?: string | null;
    approvalRecord?: string | null;
    severity?: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
): void {
  db.prepare(
    `INSERT INTO audit_logs (
      id, user_id, user_role, workstation, action, module_name, record_type, record_id,
      transaction_id, description, before_values, after_values, reason, approval_record,
      severity, ip_address, user_agent, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.userId ?? null,
    params.userRole ?? null,
    params.workstation ?? null,
    params.action,
    params.moduleName,
    params.recordType,
    params.recordId ?? null,
    params.transactionId ?? null,
    params.description,
    params.beforeValues ? JSON.stringify(params.beforeValues) : null,
    params.afterValues ? JSON.stringify(params.afterValues) : null,
    params.reason ?? null,
    params.approvalRecord ?? null,
    params.severity || "info",
    params.ipAddress ?? null,
    params.userAgent ?? null,
    utcNowIso()
  );
}

export function bootstrapFromEnvIfConfigured(db: DatabaseSync): boolean {
  const username = (process.env.BOOTSTRAP_SUPER_ADMIN_USERNAME || "").trim().toLowerCase();
  const password = process.env.BOOTSTRAP_SUPER_ADMIN_PASSWORD || "";
  const fullName = (process.env.BOOTSTRAP_SUPER_ADMIN_FULL_NAME || "").trim() || "System Super Administrator";
  if (!username || !password) return false;

  if (isInitialSetupCompleted(db)) return false;

  const strengthError = validatePasswordStrength(password);
  if (strengthError) {
    throw new Error(`BOOTSTRAP_SUPER_ADMIN_PASSWORD invalid: ${strengthError}`);
  }

  const superRole = db.prepare("SELECT id FROM roles WHERE role_name = 'Super Admin'").get() as { id: string } | undefined;
  if (!superRole) return false;

  const now = utcNowIso();
  const userId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO users (
      id, full_name, username, email, phone_number, password_hash, role_id,
      is_active, is_super_admin, is_initial_super_admin, must_change_password,
      failed_login_attempts, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 0, 0, ?, ?)`
  ).run(
    userId,
    fullName,
    username,
    (process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL || "").trim() || null,
    (process.env.BOOTSTRAP_SUPER_ADMIN_PHONE || "").trim() || null,
    hashPassword(password),
    superRole.id,
    now,
    now
  );

  markInitialSetupCompleted(db, {
    userId,
    username,
    lockSource: "env_bootstrap",
  });

  recordAuditLog(db, {
    userId,
    userRole: "Super Admin",
    action: "SUPER_ADMIN_BOOTSTRAPPED",
    moduleName: "auth",
    recordType: "user",
    recordId: userId,
    description: `Initial Super Admin account '${username}' created via environment bootstrap.`,
    severity: "high",
  });
  return true;
}

export function openDatabase(dbPath?: string): DatabaseSync {
  const resolvedPath = dbPath || resolveSqlitePath();
  if (resolvedPath !== ":memory:") {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }
  const db = new DatabaseSync(resolvedPath);
  initSchema(db);
  seedRbacAndDefaults(db);
  bootstrapFromEnvIfConfigured(db);
  return db;
}

let cachedDb: DatabaseSync | null = null;
let cachedDbPath: string | null = null;

export function getDb(): DatabaseSync {
  const targetPath = resolveSqlitePath();
  if (!cachedDb || cachedDbPath !== targetPath) {
    cachedDb = openDatabase(targetPath);
    cachedDbPath = targetPath;
  }
  return cachedDb;
}
