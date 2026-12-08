from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import json
from typing import Any, Dict, List, Optional
import uuid

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.permissions import get_user_permissions
from app.models.catalog import Product, ProductRecipe, UnitOfMeasure
from app.models.financial_security import (
    BusinessDaySetting,
    CashierShift,
    CashReconciliation,
    DiscountEvent,
    DiscountPolicy,
    DuplicateSaleLog,
    Expense,
    FinancialAlert,
    PosSale,
    PosSaleItem,
    RefundPolicy,
    SaleCancellation,
    SaleRefund,
    SalesThresholdTrigger,
)
from app.models.inventory import InventoryLocation, InventoryLocationBalance
from app.models.user import User
from app.services.audit_service import record_audit_log
from app.services.inventory_service import (
    generate_doc_number,
    is_negative_stock_allowed,
    post_outbound_stock,
)
from app.services.realtime_bus import realtime_bus
from app.services.sms_service import enqueue_alert_and_sms


Q2 = Decimal("0.01")


def quant2(value: Decimal) -> Decimal:
    return Decimal(value).quantize(Q2, rounding=ROUND_HALF_UP)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _addis_business_date(now_utc: datetime, start_hhmm: str = "06:00") -> date:
    # Africa/Addis_Ababa is fixed UTC+3 year-round
    addis_now = now_utc + timedelta(hours=3)
    try:
        hh, mm = [int(x) for x in start_hhmm.split(":")]
    except Exception:
        hh, mm = 6, 0
    if (addis_now.hour, addis_now.minute) < (hh, mm):
        return (addis_now - timedelta(days=1)).date()
    return addis_now.date()


def _compute_sale_fingerprint(
    *,
    cashier_id: uuid.UUID,
    items: List[Dict[str, Any]],
    net_amount: Decimal,
    now_utc: datetime,
) -> str:
    # 60-second time bucket for flagging accidental rapid double-submission with a different key
    bucket = int(now_utc.timestamp() // 60)
    normalized_items = sorted(
        [(str(i["product_id"]), str(quant2(Decimal(i["quantity"])))) for i in items],
        key=lambda x: x[0],
    )
    raw = json.dumps(
        {
            "cashier_id": str(cashier_id),
            "items": normalized_items,
            "net": str(quant2(net_amount)),
            "bucket": bucket,
        },
        sort_keys=True,
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _evaluate_discount_policy(
    db: Session,
    *,
    cashier: User,
    items: List[Dict[str, Any]],
    gross_amount: Decimal,
    requested_discount: Decimal,
    supervisor_approved_by: Optional[User],
    device_id: Optional[str],
) -> tuple[Decimal, Optional[uuid.UUID]]:
    if requested_discount <= Decimal("0"):
        return Decimal("0.00"), None

    policy = db.scalar(select(DiscountPolicy).where(DiscountPolicy.is_active.is_(True)).limit(1))
    if policy is None:
        return Decimal("0.00"), None

    # Check item-specific discount restrictions
    restricted_ids = {str(x) for x in (policy.restricted_product_ids or [])}
    for item in items:
        if str(item["product_id"]) in restricted_ids and Decimal(item.get("line_discount", 0)) > Decimal("0"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Discount is restricted on one or more selected items.",
            )

    role_name = cashier.role.role_name if cashier.role else ""
    max_pct = Decimal(policy.max_discount_percent)
    max_amt = Decimal(policy.max_discount_amount)

    if role_name in (policy.role_limits or {}):
        rl = policy.role_limits[role_name]
        max_pct = Decimal(str(rl.get("max_percent", max_pct)))
        max_amt = Decimal(str(rl.get("max_amount", max_amt)))
    if str(cashier.id) in (policy.cashier_limits or {}):
        cl = policy.cashier_limits[str(cashier.id)]
        max_pct = Decimal(str(cl.get("max_percent", max_pct)))
        max_amt = Decimal(str(cl.get("max_amount", max_amt)))

    pct_cap_amount = quant2((gross_amount * max_pct) / Decimal("100")) if gross_amount > 0 else Decimal("0.00")
    permitted_amount = min(max_amt, pct_cap_amount)
    requested_pct = quant2((requested_discount / gross_amount) * Decimal("100")) if gross_amount > 0 else Decimal("0.00")

    # Anti-split check: sum cashier's discounts in last 10 minutes + today
    ten_mins_ago = _utc_now() - timedelta(minutes=10)
    recent_discount_sum = Decimal(
        db.scalar(
            select(func.coalesce(func.sum(PosSale.discount_amount), 0)).where(
                PosSale.cashier_id == cashier.id,
                PosSale.created_at >= ten_mins_ago,
                PosSale.status == "completed",
            )
        )
        or 0
    )
    today_start = _utc_now().replace(hour=0, minute=0, second=0, microsecond=0)
    daily_discount_sum = Decimal(
        db.scalar(
            select(func.coalesce(func.sum(PosSale.discount_amount), 0)).where(
                PosSale.cashier_id == cashier.id,
                PosSale.created_at >= today_start,
                PosSale.status == "completed",
            )
        )
        or 0
    )

    split_abuse = (recent_discount_sum + requested_discount) > max_amt and requested_discount <= max_amt
    daily_exceeded = (daily_discount_sum + requested_discount) > Decimal(policy.daily_discount_threshold)
    limit_exceeded = requested_discount > permitted_amount or split_abuse or daily_exceeded

    if not limit_exceeded:
        return requested_discount, None

    # Check if supervisor/cashier has override permission
    can_override = cashier.is_super_admin or "pos.discounts.override" in get_user_permissions(cashier)
    if supervisor_approved_by is not None:
        can_override = supervisor_approved_by.is_super_admin or (
            "pos.discounts.override" in get_user_permissions(supervisor_approved_by)
        )
        approver_id = supervisor_approved_by.id
    else:
        approver_id = cashier.id if can_override else None

    if can_override and approver_id is not None:
        db.add(
            DiscountEvent(
                cashier_id=cashier.id,
                original_amount=gross_amount,
                requested_discount_amount=requested_discount,
                requested_discount_percent=requested_pct,
                permitted_discount_amount=permitted_amount,
                final_amount=quant2(gross_amount - requested_discount),
                approved_by=approver_id,
                status="approved",
                reason="Supervisor override authorized",
                device_id=device_id,
            )
        )
        return requested_discount, approver_id

    # Blocked unauthorized discount — log event, audit log, financial alert & SMS
    reason_msg = (
        "Split-transaction cumulative discount threshold exceeded"
        if split_abuse
        else (
            "Daily cashier discount threshold exceeded"
            if daily_exceeded
            else f"Requested discount {requested_discount} ETB ({requested_pct}%) exceeds permitted {permitted_amount} ETB"
        )
    )
    db.add(
        DiscountEvent(
            cashier_id=cashier.id,
            original_amount=gross_amount,
            requested_discount_amount=requested_discount,
            requested_discount_percent=requested_pct,
            permitted_discount_amount=permitted_amount,
            final_amount=quant2(gross_amount - requested_discount),
            status="blocked_exceeded",
            reason=reason_msg,
            device_id=device_id,
        )
    )
    record_audit_log(
        db,
        user_id=cashier.id,
        user_role=role_name,
        workstation=device_id,
        action="DISCOUNT_LIMIT_BLOCKED",
        module_name="pos",
        record_type="discount",
        record_id=str(cashier.id),
        description=reason_msg,
        reason=reason_msg,
        severity="high",
    )
    enqueue_alert_and_sms(
        db,
        category="discount_limit_exceeded",
        severity="high",
        title=f"Discount Policy Violation ({cashier.username})",
        description=reason_msg,
        related_user_id=cashier.id,
        amount_etb=requested_discount,
        event_key=f"disc-block:{cashier.id}:{int(_utc_now().timestamp())}",
        template_vars={
            "cashier": cashier.full_name,
            "discount_amount": requested_discount,
            "discount_percent": requested_pct,
            "approval_status": "BLOCKED",
            "transaction_id": "PENDING",
        },
    )
    db.commit()
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=f"Discount requires supervisor authorization: {reason_msg}",
    )


def _deduct_inventory_for_sale(
    db: Session,
    *,
    sale: PosSale,
    product: Product,
    sold_qty: Decimal,
    cashier_id: uuid.UUID,
    device_id: Optional[str],
    preferred_location_id: Optional[uuid.UUID],
) -> None:
    """
    Deduct inventory on POS sale strictly using verified Phase 2 models:
    - If product has an active ProductRecipe: deduct each recipe ingredient using unit conversion & wastage.
    - Else if product has stock tracked at preferred_location_id or Cafeteria Counter / Main Store: deduct product directly.
    - Never invents unverified recipe consumption quantities.
    """
    recipe = db.scalar(
        select(ProductRecipe).where(ProductRecipe.product_id == product.id, ProductRecipe.is_active.is_(True))
    )
    kitchen_loc = db.scalar(select(InventoryLocation).where(InventoryLocation.location_name == "Kitchen Store"))
    counter_loc = (
        db.scalar(select(InventoryLocation).where(InventoryLocation.id == preferred_location_id))
        if preferred_location_id
        else db.scalar(select(InventoryLocation).where(InventoryLocation.location_name == "Cafeteria Counter"))
    )

    if recipe and recipe.ingredients:
        target_loc = kitchen_loc or counter_loc
        if target_loc is None:
            return
        yield_qty = Decimal(recipe.yield_quantity) if Decimal(recipe.yield_quantity) > 0 else Decimal("1")
        multiplier = sold_qty / yield_qty
        for ing in recipe.ingredients:
            ing_prod = db.scalar(select(Product).where(Product.id == ing.ingredient_product_id))
            if ing_prod is None:
                continue
            ing_unit = db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.id == ing.unit_id))
            prod_unit = db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.id == ing_prod.unit_id))
            factor = Decimal("1")
            if ing_unit and prod_unit and ing_unit.id != prod_unit.id:
                factor = Decimal(ing_unit.conversion_factor_to_base) / (
                    Decimal(prod_unit.conversion_factor_to_base) or Decimal("1")
                )
            wastage_mult = Decimal("1") + (Decimal(ing.wastage_percentage) / Decimal("100"))
            consume_qty = (Decimal(ing.quantity_required) * factor * wastage_mult * multiplier).quantize(
                Decimal("0.0001"), rounding=ROUND_HALF_UP
            )
            if consume_qty <= Decimal("0"):
                continue

            bal = db.scalar(
                select(InventoryLocationBalance).where(
                    InventoryLocationBalance.product_id == ing_prod.id,
                    InventoryLocationBalance.inventory_location_id == target_loc.id,
                )
            )
            if (bal and Decimal(bal.quantity) >= consume_qty) or is_negative_stock_allowed(db):
                post_outbound_stock(
                    db,
                    product_id=ing_prod.id,
                    location_id=target_loc.id,
                    quantity=consume_qty,
                    transaction_type="POS Recipe Consumption",
                    performed_by=cashier_id,
                    reference_type="pos_sale",
                    reference_id=sale.transaction_reference,
                    notes=f"Auto recipe deduction for {product.product_name}",
                    device_id=device_id,
                )
        return

    # Direct stock deduction if product has tracked balance at counter or main store
    if counter_loc is not None:
        bal = db.scalar(
            select(InventoryLocationBalance).where(
                InventoryLocationBalance.product_id == product.id,
                InventoryLocationBalance.inventory_location_id == counter_loc.id,
            )
        )
        if bal and (Decimal(bal.quantity) >= sold_qty or is_negative_stock_allowed(db)):
            post_outbound_stock(
                db,
                product_id=product.id,
                location_id=counter_loc.id,
                quantity=sold_qty,
                transaction_type="POS Sale",
                performed_by=cashier_id,
                reference_type="pos_sale",
                reference_id=sale.transaction_reference,
                notes=f"POS sale {sale.transaction_reference}",
                device_id=device_id,
            )
        elif bal and Decimal(bal.quantity) < sold_qty and not is_negative_stock_allowed(db):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Insufficient stock for '{product.product_name}' at '{counter_loc.location_name}'.",
            )


def _check_daily_sales_milestones(db: Session, *, business_date: date, biz_settings: BusinessDaySetting) -> None:
    metric_col = PosSale.gross_amount if biz_settings.target_metric == "gross" else PosSale.net_amount
    total_today = Decimal(
        db.scalar(
            select(func.coalesce(func.sum(metric_col), 0)).where(
                PosSale.business_date == business_date,
                PosSale.status == "completed",
                PosSale.payment_status != "unpaid",
            )
        )
        or 0
    )
    target = Decimal(biz_settings.daily_sales_target_etb)
    if target <= Decimal("0"):
        return

    milestones = sorted([int(m) for m in (biz_settings.milestone_percentages or [50, 75, 100, 150])])
    for pct in milestones:
        threshold_amt = quant2((target * Decimal(pct)) / Decimal("100"))
        if total_today >= threshold_amt:
            milestone_label = f"{pct}%"
            already = db.scalar(
                select(SalesThresholdTrigger).where(
                    SalesThresholdTrigger.business_date == business_date,
                    SalesThresholdTrigger.milestone_label == milestone_label,
                )
            )
            if already is None:
                db.add(
                    SalesThresholdTrigger(
                        business_date=business_date,
                        milestone_label=milestone_label,
                        threshold_amount=threshold_amt,
                        actual_sales_amount=total_today,
                    )
                )
                db.flush()
                enqueue_alert_and_sms(
                    db,
                    category="daily_sales_threshold",
                    severity="low",
                    title=f"Daily Sales Milestone Reached ({milestone_label})",
                    description=f"Daily sales reached {total_today} ETB ({milestone_label} of {target} ETB target) on {business_date.isoformat()}.",
                    amount_etb=total_today,
                    event_key=f"sales-milestone:{business_date.isoformat()}:{milestone_label}",
                    template_vars={
                        "milestone": milestone_label,
                        "sales_amount": total_today,
                        "target_amount": target,
                        "business_date": business_date.isoformat(),
                        "time": (_utc_now() + timedelta(hours=3)).strftime("%H:%M"),
                    },
                )


def create_pos_sale(
    db: Session,
    *,
    cashier: User,
    idempotency_key: str,
    items: List[Dict[str, Any]],
    payment_method: str,
    shift_id: Optional[uuid.UUID],
    discount_amount: Decimal,
    discount_reason: Optional[str],
    supervisor_approver: Optional[User],
    inventory_location_id: Optional[uuid.UUID],
    device_id: Optional[str],
    notes: Optional[str],
) -> tuple[PosSale, bool]:
    """
    Atomic POS Sale creation with strict backend anti-duplicate protection:
    - Same idempotency_key -> logs exact replay and returns original sale (no second sale created).
    - Different idempotency_key with matching fingerprint within 60s -> flags suspicious duplicate for review.
    """
    existing = db.scalar(select(PosSale).where(PosSale.idempotency_key == idempotency_key))
    if existing is not None:
        db.add(
            DuplicateSaleLog(
                idempotency_key=idempotency_key,
                matched_sale_id=existing.id,
                cashier_id=cashier.id,
                detection_type="exact_idempotency_replay",
                attempted_amount=existing.net_amount,
                device_id=device_id,
                review_status="auto_deduplicated",
                notes="Idempotency key replay blocked; original sale returned.",
            )
        )
        record_audit_log(
            db,
            user_id=cashier.id,
            user_role=cashier.role.role_name if cashier.role else None,
            workstation=device_id,
            action="POS_DUPLICATE_IDEMPOTENCY_BLOCKED",
            module_name="pos",
            record_type="pos_sale",
            record_id=str(existing.id),
            transaction_id=existing.transaction_reference,
            description=f"Duplicate sale submission with existing idempotency key '{idempotency_key}' blocked.",
            severity="medium",
        )
        db.commit()
        return existing, True

    if not items:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Sale must contain at least one item.")

    if shift_id is not None:
        shift = db.scalar(select(CashierShift).where(CashierShift.id == shift_id).with_for_update())
        if shift is None or shift.status != "open":
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Specified cashier shift is not open.")
        if shift.cashier_id != cashier.id and not cashier.is_super_admin:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cannot record sale under another cashier's shift.")

    biz_settings = db.scalar(select(BusinessDaySetting).limit(1))
    now_utc = _utc_now()
    business_date = _addis_business_date(now_utc, biz_settings.business_day_start_time if biz_settings else "06:00")

    line_rows: List[PosSaleItem] = []
    gross_total = Decimal("0.00")
    item_discount_total = Decimal("0.00")

    for line in items:
        prod = db.scalar(select(Product).where(Product.id == line["product_id"]).with_for_update())
        if prod is None or not prod.is_active:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active product not found in catalog.")
        qty = Decimal(line["quantity"])
        if qty <= Decimal("0"):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Item quantity must be positive.")
        unit_price = Decimal(prod.selling_price)
        line_disc = quant2(Decimal(line.get("line_discount", 0)))
        raw_line = quant2(unit_price * qty)
        if line_disc > raw_line:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Line discount cannot exceed line amount.")
        gross_total += raw_line
        item_discount_total += line_disc
        line_rows.append(
            PosSaleItem(
                product_id=prod.id,
                product_name=prod.product_name,
                quantity=qty,
                unit_price=unit_price,
                line_discount=line_disc,
                line_total=quant2(raw_line - line_disc),
                unit_cost_snapshot=Decimal(prod.weighted_avg_cost),
            )
        )

    total_discount_requested = quant2(Decimal(discount_amount) + item_discount_total)
    if total_discount_requested > gross_total:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Total discount cannot exceed gross sale amount.")

    approved_discount, approver_id = _evaluate_discount_policy(
        db,
        cashier=cashier,
        items=items,
        gross_amount=gross_total,
        requested_discount=total_discount_requested,
        supervisor_approved_by=supervisor_approver,
        device_id=device_id,
    )

    net_amount = quant2(gross_total - approved_discount)
    discount_pct = quant2((approved_discount / gross_total) * Decimal("100")) if gross_total > 0 else Decimal("0.00")
    fingerprint = _compute_sale_fingerprint(
        cashier_id=cashier.id,
        items=items,
        net_amount=net_amount,
        now_utc=now_utc,
    )

    # Suspicious duplicate check (same fingerprint in same 60s window with DIFFERENT idempotency key)
    suspicious_match = db.scalar(
        select(PosSale).where(
            PosSale.request_fingerprint == fingerprint,
            PosSale.status == "completed",
        ).order_by(PosSale.created_at.desc()).limit(1)
    )

    sale = PosSale(
        transaction_reference=generate_doc_number("SAL"),
        idempotency_key=idempotency_key,
        request_fingerprint=fingerprint,
        shift_id=shift_id,
        cashier_id=cashier.id,
        business_date=business_date,
        device_id=device_id,
        payment_method=payment_method,
        payment_status="paid",
        status="completed",
        gross_amount=gross_total,
        discount_amount=approved_discount,
        discount_percent=discount_pct,
        tax_amount=Decimal("0.00"),
        net_amount=net_amount,
        refunded_amount=Decimal("0.00"),
        discount_reason=discount_reason,
        discount_approved_by=approver_id,
        notes=notes,
    )
    db.add(sale)
    db.flush()

    for lr in line_rows:
        lr.sale_id = sale.id
        db.add(lr)
        prod = db.scalar(select(Product).where(Product.id == lr.product_id))
        if prod:
            _deduct_inventory_for_sale(
                db,
                sale=sale,
                product=prod,
                sold_qty=Decimal(lr.quantity),
                cashier_id=cashier.id,
                device_id=device_id,
                preferred_location_id=inventory_location_id,
            )

    if suspicious_match is not None:
        db.add(
            DuplicateSaleLog(
                idempotency_key=idempotency_key,
                matched_sale_id=suspicious_match.id,
                cashier_id=cashier.id,
                detection_type="suspicious_fingerprint_match",
                attempted_amount=net_amount,
                device_id=device_id,
                review_status="flagged_for_review",
                notes=f"Matches {suspicious_match.transaction_reference} within 60s with new idempotency key.",
            )
        )
        enqueue_alert_and_sms(
            db,
            category="duplicate_transaction_attempt",
            severity="high",
            title=f"Potential Duplicate Sale Flagged ({sale.transaction_reference})",
            description=f"Sale {sale.transaction_reference} ({net_amount} ETB) matches {suspicious_match.transaction_reference} submitted within 60 seconds with a different key.",
            related_sale_id=sale.id,
            related_user_id=cashier.id,
            amount_etb=net_amount,
            event_key=f"dup-fp:{sale.id}",
            template_vars={
                "transaction_reference": sale.transaction_reference,
                "cashier": cashier.full_name,
            },
        )

    if biz_settings:
        if net_amount >= Decimal(biz_settings.large_transaction_alert_etb):
            enqueue_alert_and_sms(
                db,
                category="daily_sales_threshold",
                severity="medium",
                title=f"Large Transaction Recorded ({sale.transaction_reference})",
                description=f"Large POS sale of {net_amount} ETB processed by {cashier.full_name}.",
                related_sale_id=sale.id,
                related_user_id=cashier.id,
                amount_etb=net_amount,
                event_key=f"large-tx:{sale.id}",
                template_vars={
                    "milestone": "Large Transaction",
                    "sales_amount": net_amount,
                    "target_amount": biz_settings.large_transaction_alert_etb,
                    "business_date": business_date.isoformat(),
                    "time": (_utc_now() + timedelta(hours=3)).strftime("%H:%M"),
                },
            )
        _check_daily_sales_milestones(db, business_date=business_date, biz_settings=biz_settings)

    record_audit_log(
        db,
        user_id=cashier.id,
        user_role=cashier.role.role_name if cashier.role else None,
        workstation=device_id,
        action="POS_SALE_COMPLETED",
        module_name="pos",
        record_type="pos_sale",
        record_id=str(sale.id),
        transaction_id=sale.transaction_reference,
        description=f"Completed sale {sale.transaction_reference} for {net_amount} ETB ({payment_method}).",
        after_values={
            "gross": str(gross_total),
            "discount": str(approved_discount),
            "net": str(net_amount),
            "payment_method": payment_method,
        },
        severity="info",
    )
    db.commit()
    db.refresh(sale)
    realtime_bus.publish(
        "pos_sale_created",
        {
            "sale_id": str(sale.id),
            "transaction_reference": sale.transaction_reference,
            "net_amount": str(sale.net_amount),
        },
    )
    return sale, False


def handle_sale_cancellation(
    db: Session,
    *,
    sale_id: uuid.UUID,
    actor: User,
    cancellation_type: str,
    reason: str,
    device_id: Optional[str],
    direct_execute: bool = False,
) -> SaleCancellation:
    """
    Never permanently deletes the original PosSale.
    Distinguishes authorized cancellation, unauthorized attempt, completed void, pending approval, and repeated patterns.
    """
    sale = db.scalar(select(PosSale).where(PosSale.id == sale_id).with_for_update())
    if sale is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Original sale not found.")
    if sale.status in {"voided", "cancelled"}:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Sale is already voided or cancelled.")

    can_approve = actor.is_super_admin or ("pos.cancellations.approve" in get_user_permissions(actor))
    recent_cancels = db.scalar(
        select(func.count(SaleCancellation.id)).where(
            SaleCancellation.requested_by == actor.id,
            SaleCancellation.created_at >= _utc_now() - timedelta(hours=24),
        )
    ) or 0
    repeated = recent_cancels >= 2

    if direct_execute and not can_approve:
        # Unauthorized attempt to void/delete a completed sale directly!
        canc = SaleCancellation(
            cancellation_number=generate_doc_number("CNC"),
            sale_id=sale.id,
            transaction_reference=sale.transaction_reference,
            cancellation_type="unauthorized_attempt",
            classification="unauthorized_attempt",
            original_amount=sale.net_amount,
            cancelled_amount=sale.net_amount,
            payment_already_collected=(sale.payment_status != "unpaid"),
            reason=reason,
            requested_by=actor.id,
            device_id=device_id,
            status="blocked",
        )
        db.add(canc)
        db.flush()
        record_audit_log(
            db,
            user_id=actor.id,
            user_role=actor.role.role_name if actor.role else None,
            workstation=device_id,
            action="UNAUTHORIZED_SALE_VOID_ATTEMPT",
            module_name="pos",
            record_type="sale_cancellation",
            record_id=str(canc.id),
            transaction_id=sale.transaction_reference,
            description=f"Unauthorized direct void/deletion attempt by '{actor.username}' on {sale.transaction_reference}.",
            reason=reason,
            severity="critical",
        )
        enqueue_alert_and_sms(
            db,
            category="unauthorized_sale_cancellation",
            severity="critical",
            title=f"Unauthorized Sale Cancellation Attempt ({sale.transaction_reference})",
            description=f"User {actor.full_name} attempted unauthorized deletion/void of {sale.transaction_reference} ({sale.net_amount} ETB).",
            related_sale_id=sale.id,
            related_user_id=actor.id,
            amount_etb=sale.net_amount,
            event_key=f"unauth-cancel:{canc.id}",
            template_vars={
                "cashier": actor.full_name,
                "transaction_id": sale.transaction_reference,
                "amount": sale.net_amount,
                "status": "BLOCKED_UNAUTHORIZED",
                "time": (_utc_now() + timedelta(hours=3)).strftime("%H:%M"),
            },
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Unauthorized sale deletion/void blocked and logged. Submit a cancellation request for supervisor approval.",
        )

    if can_approve and direct_execute:
        classification = "repeated_pattern" if repeated else (
            "completed_void" if cancellation_type == "void" else "authorized_cancellation"
        )
        canc = SaleCancellation(
            cancellation_number=generate_doc_number("CNC"),
            sale_id=sale.id,
            transaction_reference=sale.transaction_reference,
            cancellation_type=cancellation_type,
            classification=classification,
            original_amount=sale.net_amount,
            cancelled_amount=sale.net_amount,
            payment_already_collected=(sale.payment_status != "unpaid"),
            reason=reason,
            requested_by=actor.id,
            approved_by=actor.id,
            device_id=device_id,
            status="approved",
            resolved_at=_utc_now(),
        )
        sale.status = "voided" if cancellation_type == "void" else "cancelled"
        db.add(canc)
        db.flush()
        alert_cat = "deleted_cancelled_order" if cancellation_type == "order_cancellation" else "completed_sale_void"
        enqueue_alert_and_sms(
            db,
            category=alert_cat,
            severity="high",
            title=f"Sale Voided/Cancelled ({sale.transaction_reference})",
            description=f"{sale.transaction_reference} ({sale.net_amount} ETB) {sale.status} by {actor.full_name}. Reason: {reason}",
            related_sale_id=sale.id,
            related_user_id=actor.id,
            amount_etb=sale.net_amount,
            event_key=f"void:{canc.id}",
            template_vars={
                "cashier": sale.cashier.full_name if sale.cashier else actor.full_name,
                "transaction_id": sale.transaction_reference,
                "amount": sale.net_amount,
                "approver": actor.full_name,
                "paid": "YES" if sale.payment_status != "unpaid" else "NO",
                "time": (_utc_now() + timedelta(hours=3)).strftime("%H:%M"),
            },
        )
    else:
        classification = "repeated_pattern" if repeated else "pending_approval"
        canc = SaleCancellation(
            cancellation_number=generate_doc_number("CNC"),
            sale_id=sale.id,
            transaction_reference=sale.transaction_reference,
            cancellation_type=cancellation_type,
            classification=classification,
            original_amount=sale.net_amount,
            cancelled_amount=sale.net_amount,
            payment_already_collected=(sale.payment_status != "unpaid"),
            reason=reason,
            requested_by=actor.id,
            device_id=device_id,
            status="pending",
        )
        sale.status = "pending_void"
        db.add(canc)
        db.flush()
        if repeated:
            enqueue_alert_and_sms(
                db,
                category="repeated_suspicious_activity",
                severity="high",
                title=f"Repeated Cancellation Pattern ({actor.username})",
                description=f"{actor.full_name} submitted {recent_cancels + 1} cancellations in 24h.",
                related_sale_id=sale.id,
                related_user_id=actor.id,
                amount_etb=sale.net_amount,
                event_key=f"rep-cancel:{canc.id}",
                template_vars={
                    "cashier": actor.full_name,
                    "event": f"Repeated cancellation ({canc.cancellation_number})",
                    "time": (_utc_now() + timedelta(hours=3)).strftime("%H:%M"),
                },
            )

    record_audit_log(
        db,
        user_id=actor.id,
        user_role=actor.role.role_name if actor.role else None,
        workstation=device_id,
        action=f"SALE_CANCELLATION_{canc.status.upper()}",
        module_name="pos",
        record_type="sale_cancellation",
        record_id=str(canc.id),
        transaction_id=sale.transaction_reference,
        description=f"Cancellation {canc.cancellation_number} ({canc.classification}) for {sale.transaction_reference}.",
        reason=reason,
        severity="high" if canc.status == "approved" else "medium",
    )
    db.commit()
    db.refresh(canc)
    realtime_bus.publish("sale_cancellation_updated", {"cancellation_id": str(canc.id), "status": canc.status})
    return canc


def review_sale_cancellation(
    db: Session,
    *,
    cancellation_id: uuid.UUID,
    approver: User,
    approve: bool,
    notes: Optional[str],
) -> SaleCancellation:
    canc = db.scalar(select(SaleCancellation).where(SaleCancellation.id == cancellation_id).with_for_update())
    if canc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cancellation request not found.")
    if canc.status != "pending":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Cancellation is not pending review.")
    sale = db.scalar(select(PosSale).where(PosSale.id == canc.sale_id).with_for_update())

    canc.approved_by = approver.id
    canc.resolved_at = _utc_now()
    if approve:
        canc.status = "approved"
        canc.classification = "completed_void" if canc.cancellation_type == "void" else "authorized_cancellation"
        if sale:
            sale.status = "voided" if canc.cancellation_type == "void" else "cancelled"
        enqueue_alert_and_sms(
            db,
            category="completed_sale_void",
            severity="high",
            title=f"Sale Void Approved ({canc.transaction_reference})",
            description=f"Approved by {approver.full_name}. Amount: {canc.cancelled_amount} ETB.",
            related_sale_id=canc.sale_id,
            related_user_id=canc.requested_by,
            amount_etb=canc.cancelled_amount,
            event_key=f"void-approved:{canc.id}",
            template_vars={
                "cashier": canc.requester.full_name if canc.requester else "Staff",
                "transaction_id": canc.transaction_reference,
                "amount": canc.cancelled_amount,
                "approver": approver.full_name,
                "time": (_utc_now() + timedelta(hours=3)).strftime("%H:%M"),
            },
        )
    else:
        canc.status = "rejected"
        if sale and sale.status == "pending_void":
            sale.status = "completed"

    record_audit_log(
        db,
        user_id=approver.id,
        user_role=approver.role.role_name if approver.role else None,
        action="SALE_CANCELLATION_APPROVED" if approve else "SALE_CANCELLATION_REJECTED",
        module_name="pos",
        record_type="sale_cancellation",
        record_id=str(canc.id),
        transaction_id=canc.transaction_reference,
        description=f"Cancellation {canc.cancellation_number} {'approved' if approve else 'rejected'} by {approver.username}.",
        reason=notes,
        approval_record=approver.username,
        severity="high" if approve else "info",
    )
    db.commit()
    db.refresh(canc)
    realtime_bus.publish("sale_cancellation_updated", {"cancellation_id": str(canc.id), "status": canc.status})
    return canc


def create_refund_request(
    db: Session,
    *,
    cashier: User,
    sale_id: Optional[uuid.UUID],
    refund_amount: Decimal,
    payment_method: str,
    reason: str,
) -> SaleRefund:
    policy = db.scalar(select(RefundPolicy).where(RefundPolicy.is_active.is_(True)).limit(1))
    amt = quant2(Decimal(refund_amount))
    if amt <= Decimal("0"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Refund amount must be positive.")

    if sale_id is None:
        # Unlinked refund attempt — flag suspicious and reject unless policy permits
        suspicious_ref = SaleRefund(
            refund_reference=generate_doc_number("RFD"),
            sale_id=None,
            refund_type="partial",
            refund_amount=amt,
            payment_method=payment_method,
            reason=reason,
            cashier_id=cashier.id,
            status="flagged_suspicious",
            is_suspicious=True,
            suspicion_notes="Attempted refund without original sale transaction.",
        )
        db.add(suspicious_ref)
        db.flush()
        enqueue_alert_and_sms(
            db,
            category="suspicious_refund",
            severity="critical",
            title=f"Unlinked Refund Attempt ({suspicious_ref.refund_reference})",
            description=f"{cashier.full_name} attempted a {amt} ETB refund with no original sale reference.",
            related_user_id=cashier.id,
            amount_etb=amt,
            event_key=f"susp-refund:{suspicious_ref.id}",
            template_vars={
                "cashier": cashier.full_name,
                "refund_amount": amt,
                "transaction_id": "NONE",
                "time": (_utc_now() + timedelta(hours=3)).strftime("%H:%M"),
            },
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Refund without an original sale transaction is prohibited and has been flagged.",
        )

    sale = db.scalar(select(PosSale).where(PosSale.id == sale_id).with_for_update())
    if sale is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Original sale transaction not found.")
    if sale.status in {"voided", "cancelled"}:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Cannot refund a voided or cancelled sale.")

    refundable_balance = quant2(Decimal(sale.net_amount) - Decimal(sale.refunded_amount))
    if amt > refundable_balance:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Refund amount ({amt} ETB) exceeds refundable balance ({refundable_balance} ETB).",
        )

    recent_refunds = db.scalar(
        select(func.count(SaleRefund.id)).where(
            SaleRefund.cashier_id == cashier.id,
            SaleRefund.created_at >= _utc_now() - timedelta(hours=12),
        )
    ) or 0
    max_shift_refunds = policy.max_refunds_per_shift_alert if policy else 3
    is_suspicious = recent_refunds >= max_shift_refunds
    refund_type = "full" if amt == refundable_balance else "partial"

    can_auto_approve = (
        cashier.is_super_admin
        or ("pos.refunds.approve" in get_user_permissions(cashier))
        or (policy and not policy.require_supervisor_approval and amt <= Decimal(policy.max_self_refund_amount))
    )

    refund = SaleRefund(
        refund_reference=generate_doc_number("RFD"),
        sale_id=sale.id,
        refund_type=refund_type,
        refund_amount=amt,
        payment_method=payment_method,
        reason=reason,
        cashier_id=cashier.id,
        approved_by=cashier.id if can_auto_approve else None,
        status="completed" if can_auto_approve else "pending",
        is_suspicious=is_suspicious,
        suspicion_notes="Repeated refund activity threshold reached" if is_suspicious else None,
        completed_at=_utc_now() if can_auto_approve else None,
    )
    db.add(refund)
    db.flush()

    if can_auto_approve:
        sale.refunded_amount = quant2(Decimal(sale.refunded_amount) + amt)
        sale.payment_status = "refunded" if sale.refunded_amount >= sale.net_amount else "partial_refund"

    cat = "suspicious_refund" if is_suspicious else ("completed_refund" if can_auto_approve else "refund_request")
    enqueue_alert_and_sms(
        db,
        category=cat,
        severity="critical" if is_suspicious else ("high" if can_auto_approve else "medium"),
        title=f"Refund {'Completed' if can_auto_approve else 'Requested'} ({refund.refund_reference})",
        description=f"Refund {refund.refund_reference} of {amt} ETB against {sale.transaction_reference}.",
        related_sale_id=sale.id,
        related_user_id=cashier.id,
        amount_etb=amt,
        event_key=f"refund:{refund.id}",
        template_vars={
            "cashier": cashier.full_name,
            "refund_amount": amt,
            "transaction_id": sale.transaction_reference,
            "approval_status": refund.status.upper(),
            "time": (_utc_now() + timedelta(hours=3)).strftime("%H:%M"),
        },
    )
    record_audit_log(
        db,
        user_id=cashier.id,
        user_role=cashier.role.role_name if cashier.role else None,
        action="SALE_REFUND_CREATED",
        module_name="pos",
        record_type="sale_refund",
        record_id=str(refund.id),
        transaction_id=sale.transaction_reference,
        description=f"Refund {refund.refund_reference} ({amt} ETB, status={refund.status}) on {sale.transaction_reference}.",
        reason=reason,
        severity="high" if is_suspicious else "info",
    )
    db.commit()
    db.refresh(refund)
    realtime_bus.publish("refund_updated", {"refund_id": str(refund.id), "status": refund.status})
    return refund


def review_refund_request(
    db: Session,
    *,
    refund_id: uuid.UUID,
    approver: User,
    approve: bool,
    notes: Optional[str],
) -> SaleRefund:
    refund = db.scalar(select(SaleRefund).where(SaleRefund.id == refund_id).with_for_update())
    if refund is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Refund request not found.")
    if refund.status != "pending":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Refund is not pending approval.")
    if refund.sale_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot approve an unlinked refund.")

    sale = db.scalar(select(PosSale).where(PosSale.id == refund.sale_id).with_for_update())
    if sale is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Original sale not found.")

    refund.approved_by = approver.id
    if approve:
        refundable_balance = quant2(Decimal(sale.net_amount) - Decimal(sale.refunded_amount))
        if Decimal(refund.refund_amount) > refundable_balance:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Refund exceeds remaining refundable balance.")
        sale.refunded_amount = quant2(Decimal(sale.refunded_amount) + Decimal(refund.refund_amount))
        sale.payment_status = "refunded" if sale.refunded_amount >= sale.net_amount else "partial_refund"
        refund.status = "completed"
        refund.completed_at = _utc_now()
        enqueue_alert_and_sms(
            db,
            category="completed_refund",
            severity="high",
            title=f"Refund Approved ({refund.refund_reference})",
            description=f"Refund {refund.refund_reference} ({refund.refund_amount} ETB) approved by {approver.full_name}.",
            related_sale_id=sale.id,
            related_user_id=refund.cashier_id,
            amount_etb=refund.refund_amount,
            event_key=f"refund-done:{refund.id}",
            template_vars={
                "cashier": refund.cashier.full_name if refund.cashier else "Cashier",
                "refund_amount": refund.refund_amount,
                "transaction_id": sale.transaction_reference,
                "approval_status": "APPROVED",
                "time": (_utc_now() + timedelta(hours=3)).strftime("%H:%M"),
            },
        )
    else:
        refund.status = "rejected"

    record_audit_log(
        db,
        user_id=approver.id,
        user_role=approver.role.role_name if approver.role else None,
        action="SALE_REFUND_APPROVED" if approve else "SALE_REFUND_REJECTED",
        module_name="pos",
        record_type="sale_refund",
        record_id=str(refund.id),
        transaction_id=sale.transaction_reference,
        description=f"Refund {refund.refund_reference} {'approved' if approve else 'rejected'} by {approver.username}.",
        reason=notes,
        approval_record=approver.username,
        severity="high" if approve else "info",
    )
    db.commit()
    db.refresh(refund)
    realtime_bus.publish("refund_updated", {"refund_id": str(refund.id), "status": refund.status})
    return refund


def close_and_reconcile_shift(
    db: Session,
    *,
    shift_id: uuid.UUID,
    actor: User,
    actual_counted_cash: Decimal,
    cash_transfers_out: Decimal = Decimal("0.00"),
    cash_transfers_in: Decimal = Decimal("0.00"),
    notes: Optional[str] = None,
) -> CashReconciliation:
    shift = db.scalar(select(CashierShift).where(CashierShift.id == shift_id).with_for_update())
    if shift is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cashier shift not found.")
    if shift.cashier_id != actor.id and not (
        actor.is_super_admin or "finance.reconciliation.verify" in get_user_permissions(actor)
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cannot reconcile another cashier's shift.")

    existing_rec = db.scalar(select(CashReconciliation).where(CashReconciliation.shift_id == shift.id))
    if existing_rec is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Shift has already been reconciled.")

    total_cash_sales = quant2(
        Decimal(
            db.scalar(
                select(func.coalesce(func.sum(PosSale.net_amount), 0)).where(
                    PosSale.shift_id == shift.id,
                    PosSale.payment_method == "cash",
                    PosSale.status == "completed",
                    PosSale.payment_status != "unpaid",
                )
            )
            or 0
        )
    )
    cash_refunds = quant2(
        Decimal(
            db.scalar(
                select(func.coalesce(func.sum(SaleRefund.refund_amount), 0))
                .join(PosSale, PosSale.id == SaleRefund.sale_id)
                .where(
                    PosSale.shift_id == shift.id,
                    SaleRefund.payment_method == "cash",
                    SaleRefund.status == "completed",
                )
            )
            or 0
        )
    )
    cash_expenses = quant2(
        Decimal(
            db.scalar(
                select(func.coalesce(func.sum(Expense.amount), 0)).where(
                    Expense.shift_id == shift.id,
                    Expense.payment_method == "cash",
                    Expense.status == "approved",
                )
            )
            or 0
        )
    )

    opening = quant2(Decimal(shift.opening_cash))
    transfers_out = quant2(Decimal(cash_transfers_out))
    transfers_in = quant2(Decimal(cash_transfers_in))
    counted = quant2(Decimal(actual_counted_cash))

    # Authoritative Cash Formula:
    # Expected cash = Opening + cash sales - cash refunds - authorized cash expenses - transfers out + transfers in
    expected = quant2(opening + total_cash_sales - cash_refunds - cash_expenses - transfers_out + transfers_in)
    discrepancy = quant2(counted - expected)
    shortage = quant2(abs(discrepancy)) if discrepancy < Decimal("0") else Decimal("0.00")
    overage = discrepancy if discrepancy > Decimal("0") else Decimal("0.00")

    biz_settings = db.scalar(select(BusinessDaySetting).limit(1))
    threshold = Decimal(biz_settings.cash_discrepancy_threshold_etb) if biz_settings else Decimal("50.00")

    if discrepancy == Decimal("0.00"):
        rec_status = "balanced"
    elif shortage > Decimal("0"):
        rec_status = "shortage_flagged"
    else:
        rec_status = "overage_flagged"

    rec = CashReconciliation(
        reconciliation_number=generate_doc_number("REC"),
        shift_id=shift.id,
        cashier_id=shift.cashier_id,
        opening_cash=opening,
        total_cash_sales=total_cash_sales,
        cash_refunds=cash_refunds,
        authorized_cash_expenses=cash_expenses,
        cash_transfers_out=transfers_out,
        cash_transfers_in=transfers_in,
        expected_cash=expected,
        actual_counted_cash=counted,
        cash_shortage=shortage,
        cash_overage=overage,
        discrepancy_amount=discrepancy,
        status=rec_status,
        notes=notes,
    )
    shift.status = "reconciled"
    shift.closed_at = _utc_now()
    db.add(rec)
    db.flush()

    if abs(discrepancy) > threshold:
        cat = "cash_shortage" if discrepancy < Decimal("0") else "cash_overage"
        cashier_user = db.scalar(select(User).where(User.id == shift.cashier_id))
        cashier_name = cashier_user.full_name if cashier_user else "Cashier"
        enqueue_alert_and_sms(
            db,
            category=cat,
            severity="critical" if discrepancy < Decimal("0") else "high",
            title=f"Cash {'Shortage' if discrepancy < 0 else 'Overage'} Detected ({shift.shift_number})",
            description=f"{cashier_name} shift {shift.shift_number}: Expected {expected} ETB, Counted {counted} ETB, Difference {discrepancy} ETB.",
            related_user_id=shift.cashier_id,
            amount_etb=abs(discrepancy),
            event_key=f"cash-disc:{rec.id}",
            template_vars={
                "cashier": cashier_name,
                "expected_cash": expected,
                "actual_cash": counted,
                "difference": discrepancy,
                "shift_id": shift.shift_number,
            },
        )

    record_audit_log(
        db,
        user_id=actor.id,
        user_role=actor.role.role_name if actor.role else None,
        action="CASH_RECONCILIATION_RECORDED",
        module_name="finance",
        record_type="cash_reconciliation",
        record_id=str(rec.id),
        description=f"Shift {shift.shift_number} reconciled: expected={expected} ETB, counted={counted} ETB, discrepancy={discrepancy} ETB.",
        after_values={
            "expected_cash": str(expected),
            "actual_counted_cash": str(counted),
            "discrepancy": str(discrepancy),
            "status": rec_status,
        },
        severity="critical" if shortage > threshold else ("high" if overage > threshold else "info"),
    )
    db.commit()
    db.refresh(rec)
    realtime_bus.publish("cash_reconciliation_recorded", {"reconciliation_id": str(rec.id), "status": rec.status})
    return rec
