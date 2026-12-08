import asyncio
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Dict, Literal, Optional
import uuid

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.permissions import require_permissions
from app.models.audit import AuditLog, SystemSetting
from app.models.catalog import Product, ProductCategory
from app.models.financial_security import (
    BusinessDaySetting,
    CashierShift,
    CashReconciliation,
    DuplicateSaleLog,
    Expense,
    FinancialAlert,
    PosSale,
    PosSaleItem,
    SaleCancellation,
    SaleRefund,
    SmsGatewayConfig,
    SmsOutbox,
)
from app.models.inventory import InventoryBatch, InventoryTransaction
from app.models.purchasing import PurchaseOrder
from app.models.user import User
from app.services.pos_financial_service import quant2
from app.services.realtime_bus import realtime_bus


router = APIRouter(prefix="/owner", tags=["Unified Owner Real-Time Dashboard"])


def _resolve_date_range(
    period: Literal["today", "yesterday", "week", "month", "custom"],
    start_date: Optional[date],
    end_date: Optional[date],
) -> tuple[date, date]:
    addis_today = (datetime.now(timezone.utc) + timedelta(hours=3)).date()
    if period == "yesterday":
        y = addis_today - timedelta(days=1)
        return y, y
    if period == "week":
        return addis_today - timedelta(days=6), addis_today
    if period == "month":
        return addis_today.replace(day=1), addis_today
    if period == "custom" and start_date and end_date:
        return start_date, end_date
    return addis_today, addis_today


@router.get("/dashboard", summary="Unified real-time Owner financial, POS, cashier, inventory, procurement, security, and SMS dashboard")
def get_unified_owner_dashboard(
    period: Literal["today", "yesterday", "week", "month", "custom"] = Query(default="today"),
    start_date: Optional[date] = Query(default=None),
    end_date: Optional[date] = Query(default=None),
    cashier_id: Optional[uuid.UUID] = Query(default=None),
    payment_method: Optional[str] = Query(default=None),
    current_user: User = Depends(require_permissions("owner.dashboard.view")),
    db: Session = Depends(get_db),
):
    d_start, d_end = _resolve_date_range(period, start_date, end_date)
    biz = db.scalar(select(BusinessDaySetting).limit(1))
    sales_target = Decimal(biz.daily_sales_target_etb) if biz else Decimal("25000.00")

    # 1. Authoritative POS Sales (exclude pending/cancelled/voided from active revenue)
    sale_filters = [
        PosSale.business_date >= d_start,
        PosSale.business_date <= d_end,
    ]
    if cashier_id:
        sale_filters.append(PosSale.cashier_id == cashier_id)
    if payment_method and payment_method.strip().lower() != "all":
        pm_norm = payment_method.strip().lower()
        if pm_norm == "digital":
            sale_filters.append(PosSale.payment_method.in_(["digital", "mobile_money", "telebirr", "cbe_birr"]))
        else:
            sale_filters.append(PosSale.payment_method == pm_norm)

    all_sales = db.scalars(select(PosSale).where(*sale_filters)).all()
    completed_sales = [s for s in all_sales if s.status == "completed" and s.payment_status != "unpaid"]
    cancelled_sales = [s for s in all_sales if s.status == "cancelled"]
    voided_sales = [s for s in all_sales if s.status == "voided"]

    gross_sales = quant2(sum((Decimal(s.gross_amount) for s in completed_sales), Decimal("0.00")))
    total_discounts = quant2(sum((Decimal(s.discount_amount) for s in completed_sales), Decimal("0.00")))
    net_sales_before_refunds = quant2(sum((Decimal(s.net_amount) for s in completed_sales), Decimal("0.00")))
    total_refunded_on_sales = quant2(sum((Decimal(s.refunded_amount) for s in completed_sales), Decimal("0.00")))
    net_sales = quant2(net_sales_before_refunds - total_refunded_on_sales)

    cash_sales = quant2(sum((Decimal(s.net_amount) for s in completed_sales if s.payment_method == "cash"), Decimal("0.00")))
    card_sales = quant2(sum((Decimal(s.net_amount) for s in completed_sales if s.payment_method == "card"), Decimal("0.00")))
    digital_sales = quant2(sum((Decimal(s.net_amount) for s in completed_sales if s.payment_method == "digital"), Decimal("0.00")))
    other_sales = quant2(sum((Decimal(s.net_amount) for s in completed_sales if s.payment_method == "other"), Decimal("0.00")))

    total_cancelled_amt = quant2(sum((Decimal(s.net_amount) for s in cancelled_sales), Decimal("0.00")))
    total_voided_amt = quant2(sum((Decimal(s.net_amount) for s in voided_sales), Decimal("0.00")))

    # Operating profit estimate strictly from recorded WAC cost snapshots & approved expenses
    cogs_total = Decimal("0.00")
    product_sales_map: Dict[str, dict] = {}
    category_sales_map: Dict[str, Decimal] = {}
    hourly_map: Dict[str, Decimal] = {}

    cat_names = {c.id: c.category_name for c in db.scalars(select(ProductCategory)).all()}
    prod_cats = {p.id: cat_names.get(p.category_id, "Uncategorized") for p in db.scalars(select(Product)).all()}

    for s in completed_sales:
        hr_label = (s.created_at + timedelta(hours=3)).strftime("%H:00")
        hourly_map[hr_label] = hourly_map.get(hr_label, Decimal("0.00")) + Decimal(s.net_amount)
        for item in s.items:
            cogs_total += Decimal(item.quantity) * Decimal(item.unit_cost_snapshot)
            pname = item.product_name
            if pname not in product_sales_map:
                product_sales_map[pname] = {"product_name": pname, "quantity": Decimal("0"), "revenue": Decimal("0.00")}
            product_sales_map[pname]["quantity"] += Decimal(item.quantity)
            product_sales_map[pname]["revenue"] += Decimal(item.line_total)
            cname = prod_cats.get(item.product_id, "Other")
            category_sales_map[cname] = category_sales_map.get(cname, Decimal("0.00")) + Decimal(item.line_total)

    expenses_rows = db.scalars(
        select(Expense).where(Expense.expense_date >= d_start, Expense.expense_date <= d_end, Expense.status == "approved")
    ).all()
    total_expenses = quant2(sum((Decimal(e.amount) for e in expenses_rows), Decimal("0.00")))
    net_operating_sales = quant2(net_sales - total_expenses)
    estimated_operating_profit = quant2(net_sales - quant2(cogs_total) - total_expenses)

    # 2. Procurement Expenditure (Received POs only — never count Draft POs as expenditure!)
    po_rows = db.scalars(select(PurchaseOrder).where(PurchaseOrder.order_date >= d_start, PurchaseOrder.order_date <= d_end)).all()
    received_procurement_spend = quant2(sum((Decimal(p.total_amount) for p in po_rows if p.status == "received"), Decimal("0.00")))
    pending_po_approvals = sum(1 for p in po_rows if p.status == "submitted")

    # 3. Cashier & Shift Integration
    shifts = db.scalars(
        select(CashierShift).where(CashierShift.business_date >= d_start, CashierShift.business_date <= d_end)
    ).all()
    reconciliations = db.scalars(select(CashReconciliation)).all()
    rec_by_shift = {r.shift_id: r for r in reconciliations}
    total_shortage = quant2(sum((Decimal(r.cash_shortage) for r in reconciliations if r.shift_id in {s.id for s in shifts}), Decimal("0.00")))
    total_overage = quant2(sum((Decimal(r.cash_overage) for r in reconciliations if r.shift_id in {s.id for s in shifts}), Decimal("0.00")))

    cashier_perf: Dict[str, dict] = {}
    for s in all_sales:
        cid = str(s.cashier_id)
        if cid not in cashier_perf:
            cashier_perf[cid] = {
                "cashier_id": cid,
                "cashier_name": s.cashier.full_name if s.cashier else "Unknown",
                "tx_count": 0,
                "net_sales": Decimal("0.00"),
                "discounts": Decimal("0.00"),
                "refunds": Decimal("0.00"),
                "cancellations": 0,
            }
        if s.status == "completed":
            cashier_perf[cid]["tx_count"] += 1
            cashier_perf[cid]["net_sales"] += Decimal(s.net_amount)
            cashier_perf[cid]["discounts"] += Decimal(s.discount_amount)
            cashier_perf[cid]["refunds"] += Decimal(s.refunded_amount)
        elif s.status in {"voided", "cancelled"}:
            cashier_perf[cid]["cancellations"] += 1

    # 4. Inventory & Stock Loss Overview
    active_products = db.scalars(select(Product).where(Product.is_active.is_(True))).all()
    inv_value = quant2(sum((Decimal(p.current_stock) * Decimal(p.weighted_avg_cost) for p in active_products), Decimal("0.00")))
    low_stock = sum(1 for p in active_products if Decimal(p.minimum_stock) > 0 and Decimal(p.current_stock) <= Decimal(p.minimum_stock))
    out_of_stock = sum(1 for p in active_products if Decimal(p.current_stock) <= Decimal("0"))
    today_d = date.today()
    expiring_batches = db.scalar(
        select(func.count(InventoryBatch.id)).where(
            InventoryBatch.quantity_remaining > 0,
            InventoryBatch.expiry_date.is_not(None),
            InventoryBatch.expiry_date <= today_d + timedelta(days=30),
        )
    ) or 0
    stock_losses = db.scalars(
        select(InventoryTransaction).where(
            InventoryTransaction.transaction_type.in_(["Damage", "Expiry", "Wastage", "Stock Adjustment Decrease"])
        )
    ).all()
    total_stock_loss_etb = quant2(sum((abs(Decimal(tx.total_cost)) for tx in stock_losses), Decimal("0.00")))

    # 5. Security & SMS Overview
    open_alerts = db.scalars(select(FinancialAlert).order_by(FinancialAlert.created_at.desc()).limit(50)).all()
    unauth_cancellations = db.scalar(
        select(func.count(SaleCancellation.id)).where(SaleCancellation.classification == "unauthorized_attempt")
    ) or 0
    dup_attempts = db.scalar(select(func.count(DuplicateSaleLog.id))) or 0
    failed_logins = db.scalar(select(func.count(AuditLog.id)).where(AuditLog.action == "LOGIN_FAILED")) or 0

    sms_all = db.scalars(select(SmsOutbox)).all()
    sms_counts = {
        "QUEUED": 0,
        "PROCESSING": 0,
        "SENT": 0,
        "DELIVERED": 0,
        "FAILED": 0,
        "RETRY_PENDING": 0,
        "EXPIRED": 0,
        "UNKNOWN": 0,
    }
    for m in sms_all:
        sms_counts[m.status] = sms_counts.get(m.status, 0) + 1
    total_attempted_sms = len(sms_all)
    success_sms = sms_counts["SENT"] + sms_counts["DELIVERED"]
    sms_success_rate = round((success_sms / total_attempted_sms) * 100, 1) if total_attempted_sms > 0 else 100.0
    gateways = db.scalars(select(SmsGatewayConfig)).all()
    primary_gw = next((g for g in gateways if g.is_primary), gateways[0] if gateways else None)

    return {
        "period": {"mode": period, "start_date": d_start.isoformat(), "end_date": d_end.isoformat()},
        "financial_overview": {
            "gross_sales": str(gross_sales),
            "net_sales": str(net_sales),
            "total_transactions": len(completed_sales),
            "cash_sales": str(cash_sales),
            "card_sales": str(card_sales),
            "digital_sales": str(digital_sales),
            "other_sales": str(other_sales),
            "total_refunds": str(total_refunded_on_sales),
            "total_cancelled_sales": str(total_cancelled_amt),
            "total_voided_sales": str(total_voided_amt),
            "total_discounts": str(total_discounts),
            "total_expenses": str(total_expenses),
            "net_operating_sales": str(net_operating_sales),
            "estimated_operating_profit": str(estimated_operating_profit),
            "sales_target": str(sales_target),
            "sales_target_progress_pct": float(round((net_sales / sales_target) * 100, 1)) if sales_target > 0 else 0.0,
            "cash_shortage": str(total_shortage),
            "cash_overage": str(total_overage),
        },
        "cashier_overview": {
            "open_shifts_count": sum(1 for s in shifts if s.status == "open"),
            "reconciled_shifts_count": sum(1 for s in shifts if s.status in ("closed", "reconciled")),
            "cashier_performance": [
                {
                    **v,
                    "net_sales": str(quant2(v["net_sales"])),
                    "discounts": str(quant2(v["discounts"])),
                    "refunds": str(quant2(v["refunds"])),
                    "avg_ticket": str(quant2(v["net_sales"] / v["tx_count"])) if v["tx_count"] > 0 else "0.00",
                }
                for v in cashier_perf.values()
            ],
            "shifts": [
                {
                    "id": str(s.id),
                    "shift_number": s.shift_number,
                    "cashier_name": s.cashier.full_name if s.cashier else "Unknown",
                    "status": s.status,
                    "opening_cash": str(s.opening_cash),
                    "discrepancy": str(rec_by_shift[s.id].discrepancy_amount) if s.id in rec_by_shift else None,
                    "reconciliation_status": rec_by_shift[s.id].status if s.id in rec_by_shift else "pending",
                }
                for s in shifts
            ],
        },
        "inventory_overview": {
            "total_inventory_value": str(inv_value),
            "active_products_count": len(active_products),
            "low_stock_count": low_stock,
            "out_of_stock_count": out_of_stock,
            "expiring_batches_count": expiring_batches,
            "stock_loss_value_etb": str(total_stock_loss_etb),
        },
        "procurement_overview": {
            "received_procurement_spend": str(received_procurement_spend),
            "pending_po_approvals": pending_po_approvals,
            "total_pos_in_period": len(po_rows),
        },
        "security_overview": {
            "open_alerts_count": sum(1 for a in open_alerts if a.status in {"open", "under_review", "escalated"}),
            "critical_alerts_count": sum(1 for a in open_alerts if a.severity == "critical" and a.status != "resolved"),
            "unauthorized_cancellation_attempts": unauth_cancellations,
            "duplicate_attempts": dup_attempts,
            "failed_logins": failed_logins,
            "recent_alerts": [
                {
                    "id": str(a.id),
                    "alert_number": a.alert_number,
                    "category": a.category,
                    "severity": a.severity,
                    "title": a.title,
                    "status": a.status,
                    "amount_etb": str(a.amount_etb) if a.amount_etb is not None else None,
                    "created_at": a.created_at.isoformat(),
                }
                for a in open_alerts[:10]
            ],
        },
        "sms_overview": {
            "gateway_name": primary_gw.provider_name if primary_gw else "none",
            "gateway_health": primary_gw.health_status if primary_gw else "unknown",
            "counts": sms_counts,
            "delivery_success_rate_pct": sms_success_rate,
            "backlog_count": sms_counts["QUEUED"] + sms_counts["RETRY_PENDING"] + sms_counts["PROCESSING"],
        },
        "charts": {
            "sales_by_hour": [{"hour": k, "amount": str(quant2(v))} for k, v in sorted(hourly_map.items())],
            "sales_by_product": sorted(
                [
                    {"product_name": v["product_name"], "quantity": str(v["quantity"]), "revenue": str(quant2(v["revenue"]))}
                    for v in product_sales_map.values()
                ],
                key=lambda x: Decimal(x["revenue"]),
                reverse=True,
            )[:10],
            "sales_by_category": [
                {"category": k, "revenue": str(quant2(v))} for k, v in sorted(category_sales_map.items())
            ],
            "payment_distribution": [
                {"method": "cash", "amount": str(cash_sales)},
                {"method": "card", "amount": str(card_sales)},
                {"method": "digital", "amount": str(digital_sales)},
                {"method": "other", "amount": str(other_sales)},
            ],
        },
    }


@router.get("/events/stream", summary="Authenticated real-time Server-Sent Events (SSE) stream for Owner monitoring")
async def owner_events_stream(
    request: Request,
    current_user: User = Depends(require_permissions("owner.dashboard.view")),
):
    loop = asyncio.get_running_loop()
    queue = realtime_bus.subscribe(loop)

    async def event_generator():
        try:
            yield f"event: connected\ndata: {{\"user\": \"{current_user.username}\"}}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    payload = await asyncio.wait_for(queue.get(), timeout=20.0)
                    yield f"event: update\ndata: {payload}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            realtime_bus.unsubscribe(queue)

    return StreamingResponse(event_generator(), media_type="text/event-stream")
