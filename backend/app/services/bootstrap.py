from datetime import date, time
from decimal import Decimal
from typing import Optional
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.permissions import (
    DEFAULT_ROLE_PERMISSION_MAP,
    SYSTEM_PERMISSIONS,
    SYSTEM_ROLES,
)
from app.core.security import (
    hash_password,
    utc_now,
    validate_password_strength,
    validate_strict_lowercase_password,
    validate_super_admin_initial_password,
    validate_super_admin_pin,
)
from app.models.audit import SystemSetting
from app.models.catalog import ProductCategory, UnitOfMeasure
from app.models.financial_security import (
    BusinessDaySetting,
    DiscountPolicy,
    NotificationRule,
    RefundPolicy,
    SmsGatewayConfig,
)
from app.models.inventory import InventoryLocation
from app.models.organization import OrganizationProfile
from app.models.payroll import PayrollRule
from app.models.rbac import Permission, Role, RolePermission
from app.models.user import SystemBootstrapState, User
from app.models.workforce import AttendanceRule, Department, ShiftTemplate
from app.services.audit_service import record_audit_log


DEFAULT_NOTIFICATION_RULES = [
    (
        "unauthorized_sale_cancellation",
        "critical",
        "SELAM CAFETERIA ALERT: A sale cancellation activity was recorded. Cashier: {cashier}. Transaction: {transaction_id}. Amount: {amount} ETB. Status: {status}. Time: {time}. Review your dashboard.",
        "የሰላም ካፍቴሪያ ማስጠንቀቂያ: ያልተፈቀደ የሽያጭ ስረዛ ሙከራ ተመዝግቧል። ገንዘብ ተቀባይ: {cashier}። ግብይት: {transaction_id}። መጠን: {amount} ብር። ሁኔታ: {status}። ሰዓት: {time}።",
    ),
    (
        "completed_sale_void",
        "high",
        "SELAM CAFETERIA ALERT: Completed sale voided. Cashier: {cashier}. Transaction: {transaction_id}. Amount: {amount} ETB. Approved by: {approver}. Time: {time}.",
        "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የተጠናቀቀ ሽያጭ ተሰርዟል። ገንዘብ ተቀባይ: {cashier}። ግብይት: {transaction_id}። መጠን: {amount} ብር። ያጸደቀው: {approver}። ሰዓት: {time}።",
    ),
    (
        "refund_request",
        "medium",
        "SELAM CAFETERIA ALERT: Refund requested. Cashier: {cashier}. Refund: {refund_amount} ETB. Sale: {transaction_id}. Approval: {approval_status}. Time: {time}.",
        "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የተመላሽ ጥያቄ ቀርቧል። ገንዘብ ተቀባይ: {cashier}። ተመላሽ: {refund_amount} ብር። ሽያጭ: {transaction_id}። ሁኔታ: {approval_status}። ሰዓት: {time}።",
    ),
    (
        "completed_refund",
        "high",
        "SELAM CAFETERIA ALERT: Refund recorded. Cashier: {cashier}. Refund: {refund_amount} ETB. Sale: {transaction_id}. Approval: {approval_status}. Time: {time}.",
        "የሰላም ካፍቴሪያ ማስጠንቀቂያ: ተመላሽ ተመዝግቧል። ገንዘብ ተቀባይ: {cashier}። ተመላሽ: {refund_amount} ብር። ሽያጭ: {transaction_id}። ማረጋገጫ: {approval_status}። ሰዓት: {time}።",
    ),
    (
        "suspicious_refund",
        "critical",
        "SELAM CAFETERIA SECURITY ALERT: Suspicious refund activity flagged. Cashier: {cashier}. Refund: {refund_amount} ETB. Sale: {transaction_id}. Time: {time}.",
        "የሰላም ካፍቴሪያ የደህንነት ማስጠንቀቂያ: አጠራጣሪ የተመላሽ እንቅስቃሴ ተለይቷል። ገንዘብ ተቀባይ: {cashier}። መጠን: {refund_amount} ብር። ሽያጭ: {transaction_id}።",
    ),
    (
        "deleted_cancelled_order",
        "high",
        "SELAM CAFETERIA ALERT: Order cancelled/abandoned. Cashier: {cashier}. Order: {transaction_id}. Amount: {amount} ETB. Paid: {paid}. Time: {time}.",
        "የሰላም ካፍቴሪያ ማስጠንቀቂያ: ትዕዛዝ ተሰርዟል። ገንዘብ ተቀባይ: {cashier}። ትዕዛዝ: {transaction_id}። መጠን: {amount} ብር። ሰዓት: {time}።",
    ),
    (
        "discount_limit_exceeded",
        "high",
        "SELAM CAFETERIA ALERT: Discount limit alert. Cashier: {cashier}. Discount: {discount_amount} ETB ({discount_percent}%). Approval: {approval_status}. Transaction: {transaction_id}.",
        "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የቅናሽ ገደብ ማለፍ። ገንዘብ ተቀባይ: {cashier}። ቅናሽ: {discount_amount} ብር ({discount_percent}%)። ሁኔታ: {approval_status}።",
    ),
    (
        "cash_shortage",
        "critical",
        "SELAM CAFETERIA ALERT: Cash shortage detected. Cashier: {cashier}. Expected: {expected_cash} ETB. Counted: {actual_cash} ETB. Difference: {difference} ETB. Shift: {shift_id}.",
        "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የገንዘብ ጉድለት ተገኝቷል። ገንዘብ ተቀባይ: {cashier}። የሚጠበቅ: {expected_cash} ብር። የተቆጠረ: {actual_cash} ብር። ልዩነት: {difference} ብር።",
    ),
    (
        "cash_overage",
        "high",
        "SELAM CAFETERIA ALERT: Cash overage detected. Cashier: {cashier}. Expected: {expected_cash} ETB. Counted: {actual_cash} ETB. Difference: +{difference} ETB. Shift: {shift_id}.",
        "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የገንዘብ ትርፍ ተገኝቷል። ገንዘብ ተቀባይ: {cashier}። የሚጠበቅ: {expected_cash} ብር። የተቆጠረ: {actual_cash} ብር። ልዩነት: +{difference} ብር።",
    ),
    (
        "daily_sales_threshold",
        "low",
        "SELAM CAFETERIA: Daily sales threshold reached ({milestone}). Sales: {sales_amount} ETB. Target: {target_amount} ETB. Date: {business_date}. Time: {time}.",
        "የሰላም ካፍቴሪያ: የዕለቱ የሽያጭ ግብ ደረጃ ({milestone}) ተደርሷል። ሽያጭ: {sales_amount} ብር። ግብ: {target_amount} ብር። ቀን: {business_date}።",
    ),
    (
        "duplicate_transaction_attempt",
        "high",
        "SELAM CAFETERIA SECURITY ALERT: Potential duplicate transaction detected. Reference: {transaction_reference}. Cashier: {cashier}. Review the POS transaction history.",
        "የሰላም ካፍቴሪያ የደህንነት ማስጠንቀቂያ: ተደጋጋሚ የሽያጭ ሙከራ ተገኝቷል። ማጣቀሻ: {transaction_reference}። ገንዘብ ተቀባይ: {cashier}።",
    ),
    (
        "sms_gateway_outage",
        "critical",
        "SELAM CAFETERIA SYSTEM ALERT: SMS delivery service is experiencing failures. Pending: {pending_count}. Failed: {failed_count}. Check the notification dashboard.",
        "የሰላም ካፍቴሪያ የስርዓት ማስጠንቀቂያ: የኤስኤምኤስ አገልግሎት ችግር አጋጥሞታል። በመጠባበቅ ላይ: {pending_count}። የወደቁ: {failed_count}።",
    ),
    (
        "failed_sms_delivery",
        "high",
        "SELAM CAFETERIA SYSTEM ALERT: SMS delivery failed after retries. Pending: {pending_count}. Failed: {failed_count}. Check the notification dashboard.",
        "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የኤስኤምኤስ መላክ አልተሳካም። በመጠባበቅ ላይ: {pending_count}። የወደቁ: {failed_count}።",
    ),
    (
        "repeated_suspicious_activity",
        "critical",
        "SELAM CAFETERIA SECURITY ALERT: Repeated suspicious cashier activity recorded for {cashier}. Event: {event}. Time: {time}. Review dashboard.",
        "የሰላም ካፍቴሪያ የደህንነት ማስጠንቀቂያ: ተደጋጋሚ አጠራጣሪ እንቅስቃሴ ለ {cashier} ተመዝግቧል። ሁኔታ: {event}።",
    ),
    (
        "cash_reconciliation_failure",
        "critical",
        "SELAM CAFETERIA ALERT: Cash reconciliation exception for {cashier}. Shift: {shift_id}. Difference: {difference} ETB.",
        "የሰላም ካፍቴሪያ ማስጠንቀቂያ: የገንዘብ ማመሳከሪያ ስህተት ለ {cashier}። ፈረቃ: {shift_id}። ልዩነት: {difference} ብር።",
    ),
    (
        "inventory_discrepancy",
        "high",
        "SELAM CAFETERIA INVENTORY ALERT: Stock discrepancy or critical low stock for {item}. Quantity: {qty}. Time: {time}.",
        "የሰላም ካፍቴሪያ የክምችት ማስጠንቀቂያ: የእቃ ልዩነት ወይም ዝቅተኛ ክምችት ለ {item}። መጠን: {qty}።",
    ),
]


DEFAULT_UNITS = [
    ("Piece", "ፍሬ", "pcs", None, Decimal("1.000000")),
    ("Kilogram", "ኪሎ ግራም", "kg", None, Decimal("1.000000")),
    ("Gram", "ግራም", "g", "Kilogram", Decimal("0.001000")),
    ("Liter", "ሊትር", "L", None, Decimal("1.000000")),
    ("Milliliter", "ሚሊ ሊትር", "mL", "Liter", Decimal("0.001000")),
    ("Bottle", "ጠርሙስ", "btl", None, Decimal("1.000000")),
    ("Packet", "ፓኬት", "pkt", None, Decimal("1.000000")),
    ("Box", "ሳጥን", "box", None, Decimal("1.000000")),
    ("Cup", "ስኒ / ኩባያ", "cup", None, Decimal("1.000000")),
    ("Plate", "ሳህን", "plt", None, Decimal("1.000000")),
    ("Portion", "ድርሻ", "por", None, Decimal("1.000000")),
    ("Bag", "ከረጢት / ጆንያ", "bag", None, Decimal("1.000000")),
    ("Carton", "ካርቶን", "ctn", None, Decimal("1.000000")),
]

DEFAULT_CATEGORIES = [
    # Root categories
    ("Food", "ምግብ", "Prepared cafeteria meals, breakfast, lunch, dinner, and bakery", None),
    ("Drinks", "መጠጦች", "Coffee, tea, bottled water, soft drinks, juice, and milk", None),
    ("Supplies", "አቅርቦቶች", "Raw ingredients, cooking supplies, and disposable consumables", None),
    # Food subcategories
    ("Ethiopian Traditional Food", "የኢትዮጵያ ባህላዊ ምግብ", "Injera and traditional dishes", "Food"),
    ("Breakfast", "ቁርስ", "Morning cafeteria menu", "Food"),
    ("Lunch & Dinner", "ምሳ እና እራት", "Main meal selections", "Food"),
    ("Snacks & Bakery", "መክሰስ እና ዳቦ", "Cakes, bread, and light snacks", "Food"),
    # Drinks subcategories
    ("Coffee & Tea", "ቡና እና ሻይ", "Ethiopian coffee, macchiato, espresso, cappuccino, and tea", "Drinks"),
    ("Cold Beverages", "ቀዝቃዛ መጠጦች", "Bottled water, soft drinks, juice, and milk", "Drinks"),
    # Supplies subcategories
    ("Kitchen Ingredients", "የማብሰያ ግብዓቶች", "Coffee beans, sugar, oil, flour, spices", "Supplies"),
    ("Consumables & Cleaning", "ተጠቃሚ እቃዎች", "Cups, plates, packaging, and cleaning materials", "Supplies"),
]

DEFAULT_LOCATIONS = [
    ("Main Store", "ዋና መጋዘን", "Central hospital cafeteria dry and bulk store"),
    ("Kitchen Store", "የወጥ ቤት መጋዘን", "Active culinary preparation ingredient store"),
    ("Beverage Store", "የመጠጥ መጋዘን", "Bottled drinks, juices, coffee, and tea stock"),
    ("Cafeteria Counter", "የካፍቴሪያ ካውንተር", "Front-of-house POS service stock"),
    ("Cold Storage", "ቀዝቃዛ ማከማቻ", "Refrigerated dairy, meat, and perishable goods"),
    ("Bakery Store", "የዳቦ መጋዘን", "Flour, bakery ingredients, and baked products"),
]

DEFAULT_DEPARTMENTS = [
    ("DEPT-KIT", "Kitchen", "ወጥ ቤት", "Main cooking and kitchen operations"),
    ("DEPT-PREP", "Food Preparation", "የምግብ ዝግጅት", "Ingredient preparation and meal plating"),
    ("DEPT-COF", "Coffee & Tea", "ቡና እና ሻይ", "Traditional coffee, espresso, macchiato, and tea station"),
    ("DEPT-BEV", "Beverage Service", "የመጠጥ አገልግሎት", "Water, soft drinks, juice, and dairy service"),
    ("DEPT-CSH", "Cashier", "ገንዘብ ተቀባይ", "POS billing and cash reconciliation counter"),
    ("DEPT-WTR", "Waiter / Table Service", "አስተናጋጅ", "Dining hall and hospital ward table service"),
    ("DEPT-CLN", "Cleaning & Sanitation", "ጽዳት እና ንጽህና", "Kitchen hygiene, dishwashing, and dining sanitation"),
    ("DEPT-STR", "Store & Inventory", "መጋዘን እና ክምችት", "Receiving, storage, and stock control"),
    ("DEPT-MGT", "Management", "አመራር", "Cafeteria supervision and operational management"),
    ("DEPT-ADM", "Administration", "አስተዳደር", "Office coordination and system administration"),
]

DEFAULT_SHIFT_TEMPLATES = [
    ("SHF-MORN", "Morning Shift", "የጠዋት ፈረቃ", "morning", time(6, 0), time(14, 0), False, 30, 15, 12),
    ("SHF-AFTN", "Afternoon Shift", "የከሰዓት ፈረቃ", "afternoon", time(14, 0), time(22, 0), False, 30, 15, 12),
    ("SHF-NGHT", "Night Shift", "የሌሊት ፈረቃ", "night", time(22, 0), time(6, 0), True, 30, 15, 6),
]


def seed_rbac_and_defaults(db: Session) -> None:
    """Idempotently seed system roles, permissions, empty org profile, settings, units, categories, locations, and Phase 3 security/SMS defaults."""
    # 1. Permissions
    existing_perms = {p.permission_name: p for p in db.scalars(select(Permission)).all()}
    for perm_name, desc, module_name in SYSTEM_PERMISSIONS:
        if perm_name not in existing_perms:
            perm = Permission(permission_name=perm_name, description=desc, module_name=module_name)
            db.add(perm)
            existing_perms[perm_name] = perm
    db.flush()

    # 2. Roles
    existing_roles = {r.role_name: r for r in db.scalars(select(Role)).all()}
    for role_name, desc in SYSTEM_ROLES:
        if role_name not in existing_roles:
            role = Role(role_name=role_name, description=desc, is_system_role=True)
            db.add(role)
            existing_roles[role_name] = role
    db.flush()

    # 3. Role-Permission assignments (additive only)
    existing_pairs = {(rp.role_id, rp.permission_id) for rp in db.scalars(select(RolePermission)).all()}
    for role_name, perm_names in DEFAULT_ROLE_PERMISSION_MAP.items():
        role = existing_roles.get(role_name)
        if not role:
            continue
        for perm_name in perm_names:
            perm = existing_perms.get(perm_name)
            if perm and (role.id, perm.id) not in existing_pairs:
                db.add(RolePermission(role_id=role.id, permission_id=perm.id))
                existing_pairs.add((role.id, perm.id))

    # 4. Initially empty OrganizationProfile (only system defaults populated)
    org_exists = db.scalar(select(OrganizationProfile).limit(1))
    if org_exists is None:
        db.add(
            OrganizationProfile(
                country="Ethiopia",
                currency_code="ETB",
                timezone="Africa/Addis_Ababa",
                default_language="English",
                is_active=True,
            )
        )

    # 5. Non-secret default system settings
    settings = get_settings()
    default_settings = [
        ("default_language", "English", "Primary interface language (English or Amharic)", True),
        ("date_calendar_mode", "gregorian", "Date display calendar mode (gregorian or ethiopian)", True),
        ("display_timezone", "Africa/Addis_Ababa", "User-facing operational timezone", True),
        ("currency_code", "ETB", "Default operating currency code", True),
        ("allow_negative_stock", "false", "Allow inventory balance below zero when issuing stock (default false)", False),
        ("default_purchase_tax_rate", "0.00", "Configurable default purchase tax percentage (must be verified by Finance)", False),
        ("near_expiry_alert_days", "30", "Number of days ahead to flag near-expiry inventory batches", False),
        ("deployment_node_mode", settings.DEPLOYMENT_NODE_MODE, "Hybrid node deployment mode (local or cloud)", False),
        ("node_device_id", settings.NODE_DEVICE_ID, "Unique identifier for this server node", False),
        ("footer_commitment_title_en", "OUR COMMITMENT TO QUALITY", "Footer quality commitment heading (English)", True),
        (
            "footer_commitment_body_en",
            "We are dedicated to serving Selam Hospital and its community with fresh, hygienic, nutritious, and high-quality food and beverages. We strive to provide excellent customer service, a welcoming environment, and a satisfying experience for every customer.",
            "Footer quality commitment message (English)",
            True,
        ),
        ("footer_commitment_title_am", "የጥራት እና የአገልግሎት ቃል ኪዳናችን", "Footer quality commitment heading (Amharic)", True),
        (
            "footer_commitment_body_am",
            "ለሰላም ሆስፒታልና ለካፌተሪያችን ተጠቃሚዎች ትኩስ፣ ንጹህ፣ ገንቢና ጥራት ያለው ምግብና መጠጥ ለማቅረብ ቁርጠኞች ነን። እያንዳንዱ ተጠቃሚ የሚያረካ አገልግሎት፣ ምቹ አካባቢና አስደሳች ተሞክሮ እንዲያገኝ በጥራትና በኃላፊነት እንሰራለን።",
            "Footer quality commitment message (Amharic)",
            True,
        ),
    ]
    existing_settings = {s.setting_key: s for s in db.scalars(select(SystemSetting)).all()}
    for key, val, desc, is_pub in default_settings:
        if key not in existing_settings:
            db.add(
                SystemSetting(
                    setting_key=key,
                    setting_value=val,
                    description=desc,
                    is_public=is_pub,
                )
            )

    # 6. Phase 2 Reference Data: Units of Measure
    existing_units = {u.unit_name: u for u in db.scalars(select(UnitOfMeasure)).all()}
    for unit_name, unit_name_am, abbr, base_name, factor in DEFAULT_UNITS:
        if unit_name not in existing_units:
            base_id = existing_units[base_name].id if base_name and base_name in existing_units else None
            unit = UnitOfMeasure(
                unit_name=unit_name,
                unit_name_am=unit_name_am,
                abbreviation=abbr,
                base_unit_id=base_id,
                conversion_factor_to_base=factor,
                is_active=True,
            )
            db.add(unit)
            db.flush()
            existing_units[unit_name] = unit

    # 7. Phase 2 Reference Data: Default Categories
    existing_cats = {c.category_name: c for c in db.scalars(select(ProductCategory)).all()}
    for cat_name, cat_name_am, desc, parent_name in DEFAULT_CATEGORIES:
        if cat_name not in existing_cats:
            parent_id = existing_cats[parent_name].id if parent_name and parent_name in existing_cats else None
            cat = ProductCategory(
                category_name=cat_name,
                category_name_am=cat_name_am,
                description=desc,
                parent_category_id=parent_id,
                is_active=True,
            )
            db.add(cat)
            db.flush()
            existing_cats[cat_name] = cat

    # 8. Phase 2 Reference Data: Default Inventory Locations
    existing_locs = {loc.location_name: loc for loc in db.scalars(select(InventoryLocation)).all()}
    for loc_name, loc_name_am, desc in DEFAULT_LOCATIONS:
        if loc_name not in existing_locs:
            loc = InventoryLocation(
                location_name=loc_name,
                location_name_am=loc_name_am,
                description=desc,
                is_active=True,
            )
            db.add(loc)
            existing_locs[loc_name] = loc

    # 9. Phase 3 Financial Security & SMS Policy Defaults
    if db.scalar(select(BusinessDaySetting).limit(1)) is None:
        db.add(BusinessDaySetting())
    if db.scalar(select(DiscountPolicy).limit(1)) is None:
        db.add(DiscountPolicy())
    if db.scalar(select(RefundPolicy).limit(1)) is None:
        db.add(RefundPolicy())

    existing_gateways = {g.provider_name: g for g in db.scalars(select(SmsGatewayConfig)).all()}
    if "local_outbox_simulator" not in existing_gateways:
        db.add(
            SmsGatewayConfig(
                provider_name="local_outbox_simulator",
                is_primary=True,
                is_active=True,
                sender_id="SELAM_CAFE",
                supports_delivery_receipts=False,
                health_status="healthy",
            )
        )
    if "primary_http_gateway" not in existing_gateways:
        db.add(
            SmsGatewayConfig(
                provider_name="primary_http_gateway",
                is_primary=False,
                is_active=False,
                sender_id="SELAM_CAFE",
                supports_delivery_receipts=True,
                health_status="healthy",
            )
        )
    if "secondary_fallback_gateway" not in existing_gateways:
        db.add(
            SmsGatewayConfig(
                provider_name="secondary_fallback_gateway",
                is_primary=False,
                is_active=False,
                sender_id="SELAM_CAFE",
                supports_delivery_receipts=False,
                health_status="healthy",
            )
        )

    existing_rules = {r.category: r for r in db.scalars(select(NotificationRule)).all()}
    for category, severity, tmpl_en, tmpl_am in DEFAULT_NOTIFICATION_RULES:
        if category not in existing_rules:
            db.add(
                NotificationRule(
                    category=category,
                    is_active=True,
                    severity=severity,
                    recipient_phones=[],
                    template_en=tmpl_en,
                    template_am=tmpl_am,
                )
            )

    # 10. Phase 3.1-3.4 Reference Templates (departments, attendance rules, shift templates, zero-rate payroll rule template)
    existing_depts = {d.department_name: d for d in db.scalars(select(Department)).all()}
    for d_code, d_name, d_name_am, d_desc in DEFAULT_DEPARTMENTS:
        if d_name not in existing_depts:
            dept = Department(
                department_code=d_code,
                department_name=d_name,
                department_name_am=d_name_am,
                description=d_desc,
                is_active=True,
            )
            db.add(dept)
            existing_depts[d_name] = dept

    if db.scalar(select(AttendanceRule).limit(1)) is None:
        db.add(AttendanceRule())

    existing_shifts = {s.shift_code: s for s in db.scalars(select(ShiftTemplate)).all()}
    for s_code, s_name, s_name_am, s_type, s_start, s_end, crosses, brk, grace, cap in DEFAULT_SHIFT_TEMPLATES:
        if s_code not in existing_shifts:
            db.add(
                ShiftTemplate(
                    shift_code=s_code,
                    shift_name=s_name,
                    shift_name_am=s_name_am,
                    shift_type=s_type,
                    start_time=s_start,
                    end_time=s_end,
                    crosses_midnight=crosses,
                    break_duration_minutes=brk,
                    grace_period_minutes=grace,
                    max_staff_capacity=cap,
                    is_active=True,
                )
            )

    if db.scalar(select(PayrollRule).limit(1)) is None:
        db.add(
            PayrollRule(
                rule_name="Configurable Default Payroll Rule (Verify Rates Before Finalizing)",
                rule_code="DEFAULT-CONF-001",
                effective_from=date(2026, 1, 1),
                tax_rate_pct=Decimal("0.0000"),
                pension_employee_pct=Decimal("0.0000"),
                pension_employer_pct=Decimal("0.0000"),
                overtime_multiplier=Decimal("1.00"),
                absence_deduction_enabled=False,
                late_deduction_enabled=False,
                standard_working_days_per_month=26,
                is_active=True,
                notes="Rates start at 0% until verified and configured by the General Manager.",
            )
        )

    # 11. Persistent initial setup lock backfill
    state = db.scalar(select(SystemBootstrapState).where(SystemBootstrapState.id == "primary"))
    if state is None:
        state = SystemBootstrapState(id="primary", initial_setup_completed=False)
        db.add(state)
        db.flush()
    existing_initial = db.scalar(
        select(User)
        .where((User.is_initial_super_admin.is_(True)) | (User.is_super_admin.is_(True)))
        .order_by(User.is_initial_super_admin.desc(), User.created_at.asc())
        .limit(1)
    )
    if existing_initial is not None and not state.initial_setup_completed:
        state.initial_setup_completed = True
        state.initial_super_admin_id = state.initial_super_admin_id or existing_initial.id
        state.initial_super_admin_username = state.initial_super_admin_username or existing_initial.username
        state.completed_at = state.completed_at or existing_initial.created_at or utc_now()
        state.lock_source = state.lock_source or "migration_backfill"

    db.commit()


def is_initial_setup_completed(db: Session) -> bool:
    state = db.scalar(select(SystemBootstrapState).where(SystemBootstrapState.id == "primary"))
    if state is not None and state.initial_setup_completed:
        return True
    existing_super = db.scalar(
        select(User.id)
        .where((User.is_initial_super_admin.is_(True)) | (User.is_super_admin.is_(True)))
        .limit(1)
    )
    return existing_super is not None


def mark_initial_setup_completed(
    db: Session, *, user_id, username: str, lock_source: str
) -> None:
    now = utc_now()
    state = db.scalar(select(SystemBootstrapState).where(SystemBootstrapState.id == "primary"))
    if state is None:
        state = SystemBootstrapState(
            id="primary",
            initial_setup_completed=True,
            initial_super_admin_id=user_id,
            initial_super_admin_username=username,
            completed_at=now,
            lock_source=lock_source,
        )
        db.add(state)
    else:
        state.initial_setup_completed = True
        if state.initial_super_admin_id is None:
            state.initial_super_admin_id = user_id
        if not state.initial_super_admin_username:
            state.initial_super_admin_username = username
        if state.completed_at is None:
            state.completed_at = now
        if not state.lock_source:
            state.lock_source = lock_source


def create_first_super_admin(
    db: Session,
    *,
    full_name: str,
    username: str,
    password: str,
    email: Optional[str] = None,
    phone_number: Optional[str] = None,
    enforce_eight_digit_pin: bool = False,
    allow_pin_or_strong_password: bool = False,
    lock_source: str = "web_setup",
) -> User:
    """Safely create the initial Super Admin account if none exists, serialized at DB/transaction level."""
    seed_rbac_and_defaults(db)

    if db.bind is not None and db.bind.dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(735261901)"))

    super_role = db.scalar(select(Role).where(Role.role_name == "Super Admin").with_for_update())
    if super_role is None:
        raise RuntimeError("Super Admin system role missing. Run database migrations first.")

    if is_initial_setup_completed(db):
        raise ValueError("Initial Super Admin setup is already completed and permanently locked.")

    normalized_username = username.strip().lower()
    if not normalized_username:
        raise ValueError("Super Admin username is required.")

    strength_error = validate_strict_lowercase_password(password)
    if strength_error:
        raise ValueError(strength_error)

    existing_user = db.scalar(select(User).where(User.username == normalized_username).limit(1))
    if existing_user is not None:
        raise ValueError(f"Username '{normalized_username}' is already taken.")

    cleaned_email = email.strip() if email and email.strip() else None
    if cleaned_email:
        dup_email = db.scalar(select(User).where(User.email == cleaned_email).limit(1))
        if dup_email is not None:
            raise ValueError(f"Email '{cleaned_email}' is already registered.")

    user = User(
        full_name=full_name.strip(),
        username=normalized_username,
        email=cleaned_email,
        phone_number=phone_number.strip() if phone_number and phone_number.strip() else None,
        password_hash=hash_password(password),
        role_id=super_role.id,
        is_active=True,
        is_super_admin=True,
        is_initial_super_admin=True,
        must_change_password=False,
    )
    db.add(user)
    db.flush()

    mark_initial_setup_completed(
        db, user_id=user.id, username=user.username, lock_source=lock_source
    )

    record_audit_log(
        db,
        user_id=user.id,
        user_role="Super Admin",
        action="SUPER_ADMIN_BOOTSTRAPPED",
        module_name="auth",
        record_type="user",
        record_id=str(user.id),
        description=f"Initial Super Admin account '{user.username}' created via secure bootstrap.",
        severity="high",
    )
    db.commit()
    db.refresh(user)
    return user


def bootstrap_from_env_if_configured(db: Session) -> bool:
    """Create initial Super Admin from one-time env vars only if initial setup is not locked."""
    settings = get_settings()
    username = settings.BOOTSTRAP_SUPER_ADMIN_USERNAME.strip()
    password = settings.BOOTSTRAP_SUPER_ADMIN_PASSWORD
    full_name = settings.BOOTSTRAP_SUPER_ADMIN_FULL_NAME.strip() or "System Super Administrator"

    if not username or not password:
        return False

    if is_initial_setup_completed(db):
        return False

    create_first_super_admin(
        db,
        full_name=full_name,
        username=username,
        password=password,
        email=settings.BOOTSTRAP_SUPER_ADMIN_EMAIL or None,
        phone_number=settings.BOOTSTRAP_SUPER_ADMIN_PHONE or None,
        lock_source="env_bootstrap",
    )
    return True
