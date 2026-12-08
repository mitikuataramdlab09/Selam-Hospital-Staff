from typing import Callable, Dict, List, Set, Tuple
from fastapi import Depends, HTTPException, Request, status

from sqlalchemy.orm import Session
from app.api.deps import get_current_user, get_client_meta
from app.core.database import get_db
from app.models.user import User
from app.services.audit_service import record_audit_log


# Canonical System Roles (immutable system roles)
SYSTEM_ROLES: List[Tuple[str, str]] = [
    ("Super Admin", "Full system administration, security configuration, and user/role governance (no salary/payroll access)."),
    ("General Manager", "Executive hospital cafeteria authority with sole access to confidential salary and payroll records."),
    ("General Administrator", "Hospital cafeteria executive oversight across operations, finance, and alerts."),
    ("Cafeteria Manager", "Daily cafeteria operations, service channels, shifts, attendance, and staff coordination."),
    ("HR / Staff Admin", "Workforce administration for employee profiles, departments, and attendance records (no salary/payroll access)."),
    ("Finance Officer", "Financial accounting, cash closing, expenses, and tax compliance (no salary/payroll access)."),
    ("Cashier", "Counter POS sales processing, receipts, and shift cash reconciliation."),
    ("Waiter", "Table service order taking, kitchen dispatch, and service confirmation."),
    ("Kitchen Staff", "Kitchen display queue management and meal preparation status updates."),
    ("Storekeeper", "Inventory receiving, issuing, stock counts, and wastage control."),
    ("Purchasing Officer", "Supplier management and procurement order registration."),
    ("Auditor", "Read-only financial, inventory, and security audit inspection (no salary/payroll access)."),
    ("Employee", "Standard cafeteria employee self-service for attendance, shifts, and correction requests."),
]

# Payroll / Salary permissions strictly restricted to General Manager ONLY (never bypassed by Super Admin)
PAYROLL_PERMISSIONS: Set[str] = {
    "payroll.view",
    "payroll.manage",
    "payroll.approve",
    "payroll.export",
}

# Canonical Phase 1 + Phase 2 + Phase 3 Permissions
SYSTEM_PERMISSIONS: List[Tuple[str, str, str]] = [
    ("dashboard.view", "View administrative dashboard overview and system health", "dashboard"),
    ("users.view", "View staff accounts and role assignments", "users"),
    ("users.create", "Create new staff accounts", "users"),
    ("users.update", "Update staff details and role assignments", "users"),
    ("users.deactivate", "Activate or deactivate staff accounts", "users"),
    ("roles.view", "View roles and assigned permissions", "roles"),
    ("roles.manage", "Create roles and modify role permissions", "roles"),
    ("organization.view", "View organization and cafeteria profile settings", "organization"),
    ("organization.update", "Create or update organization profile and logo", "organization"),
    ("audit_logs.view", "View security and administrative audit logs", "audit_logs"),
    ("system.settings.view", "View system and hybrid node configuration", "system"),
    ("system.settings.manage", "Update non-secret system settings and language defaults", "system"),
    # Phase 2 — Products, Categories & Recipes
    ("products.view", "View product catalog, food/drink menus, and barcodes", "products"),
    ("products.create", "Create new products and upload product images", "products"),
    ("products.update", "Edit product catalog items, pricing, and availability", "products"),
    ("products.deactivate", "Activate or deactivate products", "products"),
    ("products.export", "Export product catalog reports", "products"),
    ("categories.manage", "Create and edit product categories and units of measure", "categories"),
    ("recipes.view", "View food and beverage recipes and cost calculations", "recipes"),
    ("recipes.manage", "Create and update recipes and ingredient quantities", "recipes"),
    # Phase 2 — Suppliers
    ("suppliers.view", "View suppliers and supplier-product mappings", "suppliers"),
    ("suppliers.create", "Register new suppliers", "suppliers"),
    ("suppliers.update", "Update supplier profiles and linked products", "suppliers"),
    ("suppliers.deactivate", "Activate or deactivate suppliers", "suppliers"),
    ("suppliers.export", "Export supplier directories", "suppliers"),
    # Phase 2 — Purchasing & Goods Receiving
    ("purchases.view", "View purchase orders and supplier history", "purchases"),
    ("purchases.create", "Create and edit draft purchase orders", "purchases"),
    ("purchases.submit", "Submit purchase orders for approval", "purchases"),
    ("purchases.approve", "Approve submitted purchase orders", "purchases"),
    ("purchases.cancel", "Cancel purchase orders", "purchases"),
    ("goods_receipts.view", "View goods receipts and batch deliveries", "goods_receipts"),
    ("goods_receipts.create", "Register draft goods receipts against approved POs", "goods_receipts"),
    ("goods_receipts.confirm", "Confirm goods receipts and post stock into inventory", "goods_receipts"),
    # Phase 2 — Inventory & Reports
    ("inventory.view", "View inventory balances, batches, locations, and ledger", "inventory"),
    ("inventory.receive", "Receive stock into inventory locations", "inventory"),
    ("inventory.issue", "Issue stock out of inventory locations", "inventory"),
    ("inventory.transfer", "Create, approve, and complete inter-location stock transfers", "inventory"),
    ("inventory.adjust", "Record stock adjustments, damage, expiry, and wastage", "inventory"),
    ("inventory.count", "Create and submit physical stock counts", "inventory"),
    ("inventory.approve_adjustments", "Approve material stock adjustments and stock count variances", "inventory"),
    ("inventory.reports.view", "View and export inventory valuation, expiry, and movement reports", "inventory"),
    # Phase 3 — POS, Financial Security, Reconciliation, Alerts, SMS & Owner Dashboard
    ("owner.dashboard.view", "View unified real-time Owner financial, POS, inventory, security, and SMS dashboard", "owner"),
    ("pos.sales.view", "View POS sales transactions and receipts", "pos"),
    ("pos.sales.create", "Process POS sales transactions", "pos"),
    ("pos.shifts.manage", "Open and close own cashier shifts and record cash counts", "pos"),
    ("pos.cancellations.request", "Submit sale or order cancellation requests", "pos"),
    ("pos.cancellations.approve", "Approve or reject sale cancellations and execute voids", "pos"),
    ("pos.refunds.request", "Submit refund requests against completed sales", "pos"),
    ("pos.refunds.approve", "Approve or reject refund requests", "pos"),
    ("pos.discounts.override", "Authorize discounts exceeding cashier threshold", "pos"),
    ("finance.reconciliation.view", "View cashier shift cash reconciliations and discrepancy logs", "finance"),
    ("finance.reconciliation.verify", "Verify and finalize cashier cash reconciliations", "finance"),
    ("finance.expenses.view", "View cafeteria operating expenses", "finance"),
    ("finance.expenses.manage", "Record and approve cafeteria operating expenses", "finance"),
    ("security.alerts.view", "View financial security alerts and duplicate sale logs", "security"),
    ("security.alerts.investigate", "Investigate, assign, escalate, and resolve financial security alerts", "security"),
    ("security.policies.manage", "Configure discount policies, refund policies, and business day thresholds", "security"),
    ("sms.view", "View SMS outbox, delivery status history, and gateway health", "sms"),
    ("sms.manage", "Configure SMS providers, notification rules, and retry failed messages", "sms"),
    # Phase 3.1 — Employee Management (no salary fields)
    ("employees.view", "View employee directory, profiles, and employment history", "employees"),
    ("employees.create", "Register new employee operational profiles", "employees"),
    ("employees.update", "Edit employee profiles, promotions, and documents", "employees"),
    ("employees.status", "Change employee status (Active, Inactive, On Leave, etc.)", "employees"),
    ("employees.export", "Export operational employee directory reports", "employees"),
    ("departments.manage", "Add, edit, and deactivate cafeteria departments", "employees"),
    # Phase 3.2 — Employee Attendance Management
    ("attendance.self", "Clock in/out, start/end break, view own attendance, and submit corrections", "attendance"),
    ("attendance.view", "View operational attendance dashboard, records, and reports", "attendance"),
    ("attendance.manage", "Record manual attendance, review corrections, and configure rules", "attendance"),
    # Phase 3.3 — Employee Shift Management
    ("shifts.self", "View own shift schedule and submit shift change requests", "shifts"),
    ("shifts.view", "View shift schedules, coverage, and operational shift reports", "shifts"),
    ("shifts.manage", "Configure shift templates, assign employees, and review shift requests", "shifts"),
    # Phase 3.4 — Confidential Salary & Payroll Management (General Manager ONLY)
    ("payroll.view", "View confidential employee salary records, payroll runs, and payslips (General Manager only)", "payroll"),
    ("payroll.manage", "Configure salaries, payroll rules, and calculate payroll periods (General Manager only)", "payroll"),
    ("payroll.approve", "Validate, finalize, reopen payroll periods, and record payments (General Manager only)", "payroll"),
    ("payroll.export", "Export confidential payroll reports and download PDF payslips (General Manager only)", "payroll"),
]

# Default permissions seeded per system role
DEFAULT_ROLE_PERMISSION_MAP: Dict[str, List[str]] = {
    "Super Admin": [perm[0] for perm in SYSTEM_PERMISSIONS if perm[0] not in PAYROLL_PERMISSIONS],
    "General Manager": [
        "dashboard.view",
        "owner.dashboard.view",
        "roles.view",
        "organization.view",
        "audit_logs.view",
        "system.settings.view",
        "employees.view",
        "employees.create",
        "employees.update",
        "employees.status",
        "employees.export",
        "departments.manage",
        "attendance.self",
        "attendance.view",
        "attendance.manage",
        "shifts.self",
        "shifts.view",
        "shifts.manage",
        "payroll.view",
        "payroll.manage",
        "payroll.approve",
        "payroll.export",
        "pos.sales.view",
        "finance.reconciliation.view",
        "finance.expenses.view",
        "security.alerts.view",
        "sms.view",
    ],
    "General Administrator": [
        "dashboard.view",
        "owner.dashboard.view",
        "roles.view",
        "organization.view",
        "audit_logs.view",
        "system.settings.view",
        "products.view",
        "products.export",
        "recipes.view",
        "suppliers.view",
        "suppliers.export",
        "purchases.view",
        "purchases.approve",
        "goods_receipts.view",
        "inventory.view",
        "inventory.approve_adjustments",
        "inventory.reports.view",
        "pos.sales.view",
        "pos.cancellations.approve",
        "pos.refunds.approve",
        "pos.discounts.override",
        "finance.reconciliation.view",
        "finance.reconciliation.verify",
        "finance.expenses.view",
        "finance.expenses.manage",
        "security.alerts.view",
        "security.alerts.investigate",
        "sms.view",
        "employees.view",
        "employees.export",
        "attendance.view",
        "shifts.view",
    ],
    "Cafeteria Manager": [
        "dashboard.view",
        "owner.dashboard.view",
        "roles.view",
        "organization.view",
        "system.settings.view",
        "products.view",
        "products.create",
        "products.update",
        "products.deactivate",
        "products.export",
        "categories.manage",
        "recipes.view",
        "recipes.manage",
        "suppliers.view",
        "suppliers.export",
        "purchases.view",
        "purchases.create",
        "purchases.submit",
        "purchases.approve",
        "goods_receipts.view",
        "inventory.view",
        "inventory.issue",
        "inventory.transfer",
        "inventory.approve_adjustments",
        "inventory.reports.view",
        "pos.sales.view",
        "pos.cancellations.approve",
        "pos.refunds.approve",
        "pos.discounts.override",
        "finance.reconciliation.view",
        "finance.reconciliation.verify",
        "finance.expenses.view",
        "security.alerts.view",
        "security.alerts.investigate",
        "sms.view",
        "employees.view",
        "employees.create",
        "employees.update",
        "employees.status",
        "employees.export",
        "departments.manage",
        "attendance.self",
        "attendance.view",
        "attendance.manage",
        "shifts.self",
        "shifts.view",
        "shifts.manage",
    ],
    "HR / Staff Admin": [
        "dashboard.view",
        "organization.view",
        "employees.view",
        "employees.create",
        "employees.update",
        "employees.status",
        "employees.export",
        "departments.manage",
        "attendance.self",
        "attendance.view",
        "attendance.manage",
        "shifts.self",
        "shifts.view",
        "shifts.manage",
    ],
    "Finance Officer": [
        "dashboard.view",
        "owner.dashboard.view",
        "organization.view",
        "audit_logs.view",
        "products.view",
        "products.export",
        "recipes.view",
        "suppliers.view",
        "suppliers.export",
        "purchases.view",
        "purchases.approve",
        "goods_receipts.view",
        "inventory.view",
        "inventory.reports.view",
        "pos.sales.view",
        "finance.reconciliation.view",
        "finance.reconciliation.verify",
        "finance.expenses.view",
        "finance.expenses.manage",
        "security.alerts.view",
        "sms.view",
    ],
    "Cashier": [
        "dashboard.view",
        "organization.view",
        "products.view",
        "pos.sales.view",
        "pos.sales.create",
        "pos.shifts.manage",
        "pos.cancellations.request",
        "pos.refunds.request",
        "attendance.self",
        "shifts.self",
    ],
    "Waiter": [
        "dashboard.view",
        "organization.view",
        "products.view",
        "pos.sales.view",
        "pos.cancellations.request",
        "attendance.self",
        "shifts.self",
    ],
    "Kitchen Staff": [
        "dashboard.view",
        "organization.view",
        "products.view",
        "recipes.view",
        "inventory.view",
        "attendance.self",
        "shifts.self",
    ],
    "Storekeeper": [
        "dashboard.view",
        "organization.view",
        "products.view",
        "categories.manage",
        "suppliers.view",
        "purchases.view",
        "goods_receipts.view",
        "goods_receipts.create",
        "goods_receipts.confirm",
        "inventory.view",
        "inventory.receive",
        "inventory.issue",
        "inventory.transfer",
        "inventory.adjust",
        "inventory.count",
        "inventory.reports.view",
        "attendance.self",
        "shifts.self",
    ],
    "Purchasing Officer": [
        "dashboard.view",
        "organization.view",
        "products.view",
        "suppliers.view",
        "suppliers.create",
        "suppliers.update",
        "suppliers.deactivate",
        "suppliers.export",
        "purchases.view",
        "purchases.create",
        "purchases.submit",
        "purchases.cancel",
        "goods_receipts.view",
        "inventory.view",
        "attendance.self",
        "shifts.self",
    ],
    "Auditor": [
        "dashboard.view",
        "owner.dashboard.view",
        "roles.view",
        "organization.view",
        "audit_logs.view",
        "system.settings.view",
        "products.view",
        "products.export",
        "recipes.view",
        "suppliers.view",
        "suppliers.export",
        "purchases.view",
        "goods_receipts.view",
        "inventory.view",
        "inventory.reports.view",
        "pos.sales.view",
        "finance.reconciliation.view",
        "finance.expenses.view",
        "security.alerts.view",
        "sms.view",
        "employees.view",
        "attendance.view",
        "shifts.view",
    ],
    "Employee": [
        "dashboard.view",
        "organization.view",
        "attendance.self",
        "shifts.self",
    ],
}


def is_general_manager(user: User) -> bool:
    return bool(user.role and user.role.role_name == "General Manager")


def get_user_permissions(user: User) -> Set[str]:
    if user.is_super_admin:
        # Super Admin NEVER automatically receives confidential payroll/salary permissions
        base = {perm[0] for perm in SYSTEM_PERMISSIONS if perm[0] not in PAYROLL_PERMISSIONS}
        if is_general_manager(user):
            base |= PAYROLL_PERMISSIONS
        return base
    if not user.role:
        return set()
    perms = {
        rp.permission.permission_name
        for rp in user.role.role_permissions
        if rp.permission is not None
    }
    if not is_general_manager(user):
        perms -= PAYROLL_PERMISSIONS
    return perms


def _enforce_password_updated(user: User) -> None:
    if user.must_change_password:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Temporary password change required before accessing protected resources.",
        )


def require_permissions(*required_permissions: str) -> Callable:
    """FastAPI dependency enforcing backend RBAC permissions on protected routes."""

    def dependency(
        request: Request,
        current_user: User = Depends(get_current_user),
        db: Session = Depends(get_db),
    ) -> User:
        _enforce_password_updated(current_user)
        requires_payroll = any(perm in PAYROLL_PERMISSIONS for perm in required_permissions)
        if current_user.is_super_admin and not requires_payroll:
            return current_user

        granted = get_user_permissions(current_user)
        missing = [perm for perm in required_permissions if perm not in granted]
        if missing:
            ip_address, user_agent = get_client_meta(request)
            with Session(bind=db.get_bind()) as audit_db:
                record_audit_log(
                    audit_db,
                    user_id=current_user.id,
                    user_role=current_user.role.role_name if current_user.role else None,
                    action="PAYROLL_ACCESS_DENIED" if requires_payroll else "ACCESS_DENIED",
                    module_name="payroll" if requires_payroll else "rbac",
                    record_type="endpoint",
                    record_id=request.url.path,
                    description=f"Denied access to {request.method} {request.url.path}. Missing permissions: {', '.join(missing)}",
                    ip_address=ip_address,
                    user_agent=user_agent,
                    severity="high" if requires_payroll else "medium",
                )
                audit_db.commit()

            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=(
                    "Access denied. Only the General Manager is authorized to access salary and payroll information."
                    if requires_payroll
                    else f"Insufficient permissions. Required: {', '.join(missing)}"
                ),
            )
        return current_user

    return dependency


def require_super_admin(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> User:
    _enforce_password_updated(current_user)
    if not current_user.is_super_admin:
        ip_address, user_agent = get_client_meta(request)
        with Session(bind=db.get_bind()) as audit_db:
            record_audit_log(
                audit_db,
                user_id=current_user.id,
                action="ACCESS_DENIED",
                module_name="rbac",
                record_type="super_admin_endpoint",
                record_id=request.url.path,
                description=f"Non-Super-Admin attempted privileged route {request.method} {request.url.path}",
                ip_address=ip_address,
                user_agent=user_agent,
            )
            audit_db.commit()

        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Super Admin privileges are required for this operation.",
        )
    return current_user


def require_general_manager(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> User:
    """Strict dependency: ONLY authenticated users assigned the General Manager role may pass (zero Super Admin bypass)."""
    _enforce_password_updated(current_user)
    if not is_general_manager(current_user):
        ip_address, user_agent = get_client_meta(request)
        role_name = current_user.role.role_name if current_user.role else "Unassigned"
        with Session(bind=db.get_bind()) as audit_db:
            record_audit_log(
                audit_db,
                user_id=current_user.id,
                user_role=role_name,
                action="PAYROLL_ACCESS_DENIED",
                module_name="payroll",
                record_type="payroll_endpoint",
                record_id=request.url.path,
                description=f"Unauthorized salary/payroll access attempt by role '{role_name}' ({current_user.username}) on {request.method} {request.url.path}.",
                ip_address=ip_address,
                user_agent=user_agent,
                severity="high",
            )
            audit_db.commit()

        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied. Only the General Manager is authorized to access salary and payroll information.",
        )
    return current_user


