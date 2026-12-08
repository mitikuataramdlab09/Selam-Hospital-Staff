from datetime import date, datetime, timezone
from decimal import Decimal
from typing import List, Optional
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.core.database import SessionLocal, get_db
from app.core.permissions import get_user_permissions, require_permissions
from app.core.security import verify_password
from app.models.financial_security import (
    CashierShift,
    CashReconciliation,
    DiscountEvent,
    DuplicateSaleLog,
    Expense,
    PosSale,
    SaleCancellation,
    SaleRefund,
)
from app.models.user import User
from app.schemas.financial_security import (
    CashierShiftOut,
    CashReconciliationOut,
    ExpenseCreateIn,
    ExpenseOut,
    PosSaleCreate,
    PosSaleItemOut,
    PosSaleOut,
    RefundCreateIn,
    RefundOut,
    ReviewDecisionIn,
    SaleCancellationIn,
    SaleCancellationOut,
    ShiftOpenIn,
    ShiftReconcileIn,
)
from app.services.audit_service import record_audit_log
from app.services.inventory_service import generate_doc_number
from app.services.pos_financial_service import (
    close_and_reconcile_shift,
    create_pos_sale,
    create_refund_request,
    handle_sale_cancellation,
    quant2,
    review_refund_request,
    review_sale_cancellation,
)
from app.services.realtime_bus import realtime_bus
from app.services.sms_service import process_sms_outbox


router = APIRouter(tags=["POS, Shifts & Cash Reconciliation"])


def _run_outbox_worker_background() -> None:
    try:
        with SessionLocal() as bg_db:
            process_sms_outbox(bg_db, limit=25)
    except Exception:
        # Outbox failures must never disrupt completed financial operations
        pass


def _to_sale_out(sale: PosSale, *, replay: bool = False) -> PosSaleOut:
    return PosSaleOut(
        id=sale.id,
        transaction_reference=sale.transaction_reference,
        idempotency_key=sale.idempotency_key,
        shift_id=sale.shift_id,
        cashier_id=sale.cashier_id,
        cashier_name=sale.cashier.full_name if sale.cashier else None,
        business_date=sale.business_date,
        device_id=sale.device_id,
        payment_method=sale.payment_method,
        payment_status=sale.payment_status,
        status=sale.status,
        gross_amount=sale.gross_amount,
        discount_amount=sale.discount_amount,
        discount_percent=sale.discount_percent,
        net_amount=sale.net_amount,
        refunded_amount=sale.refunded_amount,
        idempotent_replay=replay,
        created_at=sale.created_at,
        items=[
            PosSaleItemOut(
                id=i.id,
                product_id=i.product_id,
                product_name=i.product_name,
                quantity=i.quantity,
                unit_price=i.unit_price,
                line_discount=i.line_discount,
                line_total=i.line_total,
            )
            for i in (sale.items or [])
        ],
    )


@router.post("/pos/sales", response_model=PosSaleOut, status_code=status.HTTP_201_CREATED, summary="Create POS sale with anti-duplicate idempotency and discount checks")
def create_sale_endpoint(
    payload: PosSaleCreate,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(require_permissions("pos.sales.create")),
    db: Session = Depends(get_db),
):
    supervisor: Optional[User] = None
    if payload.supervisor_username and payload.supervisor_password:
        sup = db.scalar(select(User).where(User.username == payload.supervisor_username.strip().lower()))
        if sup and sup.is_active and verify_password(payload.supervisor_password, sup.password_hash):
            supervisor = sup
        else:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid supervisor override credentials.")

    sale, replay = create_pos_sale(
        db,
        cashier=current_user,
        idempotency_key=payload.idempotency_key,
        items=[i.model_dump() for i in payload.items],
        payment_method=payload.payment_method,
        shift_id=payload.shift_id,
        discount_amount=payload.discount_amount,
        discount_reason=payload.discount_reason,
        supervisor_approver=supervisor,
        inventory_location_id=payload.inventory_location_id,
        device_id=payload.device_id,
        notes=payload.notes,
    )
    background_tasks.add_task(_run_outbox_worker_background)
    return _to_sale_out(sale, replay=replay)


@router.get("/pos/sales", response_model=List[PosSaleOut], summary="List POS sales")
def list_sales(
    business_date: Optional[date] = Query(default=None),
    cashier_id: Optional[uuid.UUID] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    current_user: User = Depends(require_permissions("pos.sales.view")),
    db: Session = Depends(get_db),
):
    perms = get_user_permissions(current_user)
    stmt = select(PosSale)
    if not (current_user.is_super_admin or "owner.dashboard.view" in perms or "finance.reconciliation.view" in perms):
        stmt = stmt.where(PosSale.cashier_id == current_user.id)
    elif cashier_id:
        stmt = stmt.where(PosSale.cashier_id == cashier_id)

    if business_date:
        stmt = stmt.where(PosSale.business_date == business_date)
    if status_filter:
        stmt = stmt.where(PosSale.status == status_filter)

    sales = db.scalars(stmt.order_by(PosSale.created_at.desc()).limit(200)).all()
    return [_to_sale_out(s) for s in sales]


@router.post("/pos/sales/{sale_id}/cancel", response_model=SaleCancellationOut, summary="Request sale/order cancellation or execute authorized void")
def cancel_sale_endpoint(
    sale_id: uuid.UUID,
    payload: SaleCancellationIn,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(require_permissions("pos.cancellations.request")),
    db: Session = Depends(get_db),
):
    canc = handle_sale_cancellation(
        db,
        sale_id=sale_id,
        actor=current_user,
        cancellation_type=payload.cancellation_type,
        reason=payload.reason,
        device_id=payload.device_id,
        direct_execute=payload.direct_execute,
    )
    background_tasks.add_task(_run_outbox_worker_background)
    return SaleCancellationOut(
        id=canc.id,
        cancellation_number=canc.cancellation_number,
        sale_id=canc.sale_id,
        transaction_reference=canc.transaction_reference,
        cancellation_type=canc.cancellation_type,
        classification=canc.classification,
        original_amount=canc.original_amount,
        cancelled_amount=canc.cancelled_amount,
        payment_already_collected=canc.payment_already_collected,
        reason=canc.reason,
        requested_by=canc.requested_by,
        requester_name=canc.requester.full_name if canc.requester else None,
        approved_by=canc.approved_by,
        status=canc.status,
        created_at=canc.created_at,
        resolved_at=canc.resolved_at,
    )


@router.get("/pos/cancellations", response_model=List[SaleCancellationOut], summary="List sale cancellations and void attempts")
def list_cancellations(
    current_user: User = Depends(require_permissions("pos.sales.view")),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(SaleCancellation).order_by(SaleCancellation.created_at.desc()).limit(200)).all()
    return [
        SaleCancellationOut(
            id=c.id,
            cancellation_number=c.cancellation_number,
            sale_id=c.sale_id,
            transaction_reference=c.transaction_reference,
            cancellation_type=c.cancellation_type,
            classification=c.classification,
            original_amount=c.original_amount,
            cancelled_amount=c.cancelled_amount,
            payment_already_collected=c.payment_already_collected,
            reason=c.reason,
            requested_by=c.requested_by,
            requester_name=c.requester.full_name if c.requester else None,
            approved_by=c.approved_by,
            status=c.status,
            created_at=c.created_at,
            resolved_at=c.resolved_at,
        )
        for c in rows
    ]


@router.post("/pos/cancellations/{cancellation_id}/review", response_model=SaleCancellationOut, summary="Approve or reject a pending sale cancellation")
def review_cancellation_endpoint(
    cancellation_id: uuid.UUID,
    payload: ReviewDecisionIn,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(require_permissions("pos.cancellations.approve")),
    db: Session = Depends(get_db),
):
    canc = review_sale_cancellation(
        db,
        cancellation_id=cancellation_id,
        approver=current_user,
        approve=payload.approve,
        notes=payload.notes,
    )
    background_tasks.add_task(_run_outbox_worker_background)
    return SaleCancellationOut(
        id=canc.id,
        cancellation_number=canc.cancellation_number,
        sale_id=canc.sale_id,
        transaction_reference=canc.transaction_reference,
        cancellation_type=canc.cancellation_type,
        classification=canc.classification,
        original_amount=canc.original_amount,
        cancelled_amount=canc.cancelled_amount,
        payment_already_collected=canc.payment_already_collected,
        reason=canc.reason,
        requested_by=canc.requested_by,
        requester_name=canc.requester.full_name if canc.requester else None,
        approved_by=canc.approved_by,
        status=canc.status,
        created_at=canc.created_at,
        resolved_at=canc.resolved_at,
    )


@router.post("/pos/refunds", response_model=RefundOut, status_code=status.HTTP_201_CREATED, summary="Create or request a refund against a completed sale")
def create_refund_endpoint(
    payload: RefundCreateIn,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(require_permissions("pos.refunds.request")),
    db: Session = Depends(get_db),
):
    ref = create_refund_request(
        db,
        cashier=current_user,
        sale_id=payload.sale_id,
        refund_amount=payload.refund_amount,
        payment_method=payload.payment_method,
        reason=payload.reason,
    )
    background_tasks.add_task(_run_outbox_worker_background)
    return RefundOut(
        id=ref.id,
        refund_reference=ref.refund_reference,
        sale_id=ref.sale_id,
        refund_type=ref.refund_type,
        refund_amount=ref.refund_amount,
        payment_method=ref.payment_method,
        reason=ref.reason,
        cashier_id=ref.cashier_id,
        cashier_name=ref.cashier.full_name if ref.cashier else None,
        approved_by=ref.approved_by,
        status=ref.status,
        is_suspicious=ref.is_suspicious,
        suspicion_notes=ref.suspicion_notes,
        created_at=ref.created_at,
        completed_at=ref.completed_at,
    )


@router.get("/pos/refunds", response_model=List[RefundOut], summary="List refund requests and completed refunds")
def list_refunds(
    current_user: User = Depends(require_permissions("pos.sales.view")),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(SaleRefund).order_by(SaleRefund.created_at.desc()).limit(200)).all()
    return [
        RefundOut(
            id=r.id,
            refund_reference=r.refund_reference,
            sale_id=r.sale_id,
            refund_type=r.refund_type,
            refund_amount=r.refund_amount,
            payment_method=r.payment_method,
            reason=r.reason,
            cashier_id=r.cashier_id,
            cashier_name=r.cashier.full_name if r.cashier else None,
            approved_by=r.approved_by,
            status=r.status,
            is_suspicious=r.is_suspicious,
            suspicion_notes=r.suspicion_notes,
            created_at=r.created_at,
            completed_at=r.completed_at,
        )
        for r in rows
    ]


@router.post("/pos/refunds/{refund_id}/review", response_model=RefundOut, summary="Approve or reject a pending refund")
def review_refund_endpoint(
    refund_id: uuid.UUID,
    payload: ReviewDecisionIn,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(require_permissions("pos.refunds.approve")),
    db: Session = Depends(get_db),
):
    ref = review_refund_request(
        db,
        refund_id=refund_id,
        approver=current_user,
        approve=payload.approve,
        notes=payload.notes,
    )
    background_tasks.add_task(_run_outbox_worker_background)
    return RefundOut(
        id=ref.id,
        refund_reference=ref.refund_reference,
        sale_id=ref.sale_id,
        refund_type=ref.refund_type,
        refund_amount=ref.refund_amount,
        payment_method=ref.payment_method,
        reason=ref.reason,
        cashier_id=ref.cashier_id,
        cashier_name=ref.cashier.full_name if ref.cashier else None,
        approved_by=ref.approved_by,
        status=ref.status,
        is_suspicious=ref.is_suspicious,
        suspicion_notes=ref.suspicion_notes,
        created_at=ref.created_at,
        completed_at=ref.completed_at,
    )


@router.get("/pos/discounts", summary="List discount override and policy block events")
def list_discount_events(
    current_user: User = Depends(require_permissions("security.alerts.view")),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(DiscountEvent).order_by(DiscountEvent.created_at.desc()).limit(200)).all()
    return [
        {
            "id": str(d.id),
            "sale_id": str(d.sale_id) if d.sale_id else None,
            "cashier_id": str(d.cashier_id),
            "cashier_name": d.cashier.full_name if d.cashier else None,
            "original_amount": str(d.original_amount),
            "requested_discount_amount": str(d.requested_discount_amount),
            "requested_discount_percent": str(d.requested_discount_percent),
            "permitted_discount_amount": str(d.permitted_discount_amount),
            "final_amount": str(d.final_amount),
            "status": d.status,
            "reason": d.reason,
            "created_at": d.created_at.isoformat(),
        }
        for d in rows
    ]


@router.get("/pos/duplicates", summary="List detected duplicate transaction replays and suspicious fingerprint matches")
def list_duplicate_logs(
    current_user: User = Depends(require_permissions("security.alerts.view")),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(DuplicateSaleLog).order_by(DuplicateSaleLog.created_at.desc()).limit(200)).all()
    return [
        {
            "id": str(d.id),
            "idempotency_key": d.idempotency_key,
            "matched_sale_id": str(d.matched_sale_id) if d.matched_sale_id else None,
            "cashier_id": str(d.cashier_id),
            "detection_type": d.detection_type,
            "attempted_amount": str(d.attempted_amount),
            "device_id": d.device_id,
            "review_status": d.review_status,
            "notes": d.notes,
            "created_at": d.created_at.isoformat(),
        }
        for d in rows
    ]


@router.post("/pos/shifts/open", response_model=CashierShiftOut, status_code=status.HTTP_201_CREATED, summary="Open a cashier shift")
def open_shift(
    payload: ShiftOpenIn,
    current_user: User = Depends(require_permissions("pos.shifts.manage")),
    db: Session = Depends(get_db),
):
    existing_open = db.scalar(
        select(CashierShift).where(CashierShift.cashier_id == current_user.id, CashierShift.status == "open")
    )
    if existing_open is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="You already have an open cashier shift.")

    shift = CashierShift(
        shift_number=generate_doc_number("SHF"),
        cashier_id=current_user.id,
        device_id=payload.device_id,
        business_date=date.today(),
        opening_cash=quant2(payload.opening_cash),
        status="open",
        notes=payload.notes,
    )
    db.add(shift)
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        workstation=payload.device_id,
        action="SHIFT_OPENED",
        module_name="pos",
        record_type="cashier_shift",
        record_id=shift.shift_number,
        description=f"Opened shift {shift.shift_number} with opening cash {shift.opening_cash} ETB.",
    )
    db.commit()
    db.refresh(shift)
    return CashierShiftOut(
        id=shift.id,
        shift_number=shift.shift_number,
        cashier_id=shift.cashier_id,
        cashier_name=current_user.full_name,
        device_id=shift.device_id,
        business_date=shift.business_date,
        opened_at=shift.opened_at,
        closed_at=shift.closed_at,
        opening_cash=shift.opening_cash,
        status=shift.status,
    )


@router.get("/pos/shifts", response_model=List[CashierShiftOut], summary="List cashier shifts")
def list_shifts(
    current_user: User = Depends(require_permissions("pos.sales.view")),
    db: Session = Depends(get_db),
):
    perms = get_user_permissions(current_user)
    stmt = select(CashierShift)
    if not (current_user.is_super_admin or "owner.dashboard.view" in perms or "finance.reconciliation.view" in perms):
        stmt = stmt.where(CashierShift.cashier_id == current_user.id)
    rows = db.scalars(stmt.order_by(CashierShift.opened_at.desc()).limit(100)).all()
    return [
        CashierShiftOut(
            id=s.id,
            shift_number=s.shift_number,
            cashier_id=s.cashier_id,
            cashier_name=s.cashier.full_name if s.cashier else None,
            device_id=s.device_id,
            business_date=s.business_date,
            opened_at=s.opened_at,
            closed_at=s.closed_at,
            opening_cash=s.opening_cash,
            status=s.status,
        )
        for s in rows
    ]


@router.post("/pos/shifts/{shift_id}/reconcile", response_model=CashReconciliationOut, summary="Close shift and calculate cash shortage/overage")
def reconcile_shift_endpoint(
    shift_id: uuid.UUID,
    payload: ShiftReconcileIn,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(require_permissions("pos.shifts.manage")),
    db: Session = Depends(get_db),
):
    rec = close_and_reconcile_shift(
        db,
        shift_id=shift_id,
        actor=current_user,
        actual_counted_cash=payload.actual_counted_cash,
        cash_transfers_out=payload.cash_transfers_out,
        cash_transfers_in=payload.cash_transfers_in,
        notes=payload.notes,
    )
    background_tasks.add_task(_run_outbox_worker_background)
    return CashReconciliationOut(
        id=rec.id,
        reconciliation_number=rec.reconciliation_number,
        shift_id=rec.shift_id,
        cashier_id=rec.cashier_id,
        cashier_name=rec.cashier.full_name if rec.cashier else None,
        opening_cash=rec.opening_cash,
        total_cash_sales=rec.total_cash_sales,
        cash_refunds=rec.cash_refunds,
        authorized_cash_expenses=rec.authorized_cash_expenses,
        cash_transfers_out=rec.cash_transfers_out,
        cash_transfers_in=rec.cash_transfers_in,
        expected_cash=rec.expected_cash,
        actual_counted_cash=rec.actual_counted_cash,
        cash_shortage=rec.cash_shortage,
        cash_overage=rec.cash_overage,
        discrepancy_amount=rec.discrepancy_amount,
        status=rec.status,
        verified_by=rec.verified_by,
        verified_at=rec.verified_at,
        notes=rec.notes,
        reconciled_at=rec.reconciled_at,
    )


@router.get("/finance/reconciliations", response_model=List[CashReconciliationOut], summary="List cashier cash reconciliations")
def list_reconciliations(
    current_user: User = Depends(require_permissions("pos.sales.view")),
    db: Session = Depends(get_db),
):
    perms = get_user_permissions(current_user)
    stmt = select(CashReconciliation)
    if not (current_user.is_super_admin or "finance.reconciliation.view" in perms or "owner.dashboard.view" in perms):
        stmt = stmt.where(CashReconciliation.cashier_id == current_user.id)
    rows = db.scalars(stmt.order_by(CashReconciliation.reconciled_at.desc()).limit(150)).all()
    return [
        CashReconciliationOut(
            id=r.id,
            reconciliation_number=r.reconciliation_number,
            shift_id=r.shift_id,
            cashier_id=r.cashier_id,
            cashier_name=r.cashier.full_name if r.cashier else None,
            opening_cash=r.opening_cash,
            total_cash_sales=r.total_cash_sales,
            cash_refunds=r.cash_refunds,
            authorized_cash_expenses=r.authorized_cash_expenses,
            cash_transfers_out=r.cash_transfers_out,
            cash_transfers_in=r.cash_transfers_in,
            expected_cash=r.expected_cash,
            actual_counted_cash=r.actual_counted_cash,
            cash_shortage=r.cash_shortage,
            cash_overage=r.cash_overage,
            discrepancy_amount=r.discrepancy_amount,
            status=r.status,
            verified_by=r.verified_by,
            verified_at=r.verified_at,
            notes=r.notes,
            reconciled_at=r.reconciled_at,
        )
        for r in rows
    ]


@router.post("/finance/reconciliations/{rec_id}/verify", response_model=CashReconciliationOut, summary="Supervisor/Finance verification of cash reconciliation")
def verify_reconciliation(
    rec_id: uuid.UUID,
    current_user: User = Depends(require_permissions("finance.reconciliation.verify")),
    db: Session = Depends(get_db),
):
    rec = db.scalar(select(CashReconciliation).where(CashReconciliation.id == rec_id).with_for_update())
    if rec is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Reconciliation record not found.")
    rec.verified_by = current_user.id
    rec.verified_at = datetime.now(timezone.utc)
    rec.status = "verified"
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="CASH_RECONCILIATION_VERIFIED",
        module_name="finance",
        record_type="cash_reconciliation",
        record_id=str(rec.id),
        description=f"Reconciliation {rec.reconciliation_number} verified by {current_user.username}.",
        approval_record=current_user.username,
    )
    db.commit()
    db.refresh(rec)
    realtime_bus.publish("cash_reconciliation_verified", {"reconciliation_id": str(rec.id)})
    return CashReconciliationOut(
        id=rec.id,
        reconciliation_number=rec.reconciliation_number,
        shift_id=rec.shift_id,
        cashier_id=rec.cashier_id,
        cashier_name=rec.cashier.full_name if rec.cashier else None,
        opening_cash=rec.opening_cash,
        total_cash_sales=rec.total_cash_sales,
        cash_refunds=rec.cash_refunds,
        authorized_cash_expenses=rec.authorized_cash_expenses,
        cash_transfers_out=rec.cash_transfers_out,
        cash_transfers_in=rec.cash_transfers_in,
        expected_cash=rec.expected_cash,
        actual_counted_cash=rec.actual_counted_cash,
        cash_shortage=rec.cash_shortage,
        cash_overage=rec.cash_overage,
        discrepancy_amount=rec.discrepancy_amount,
        status=rec.status,
        verified_by=rec.verified_by,
        verified_at=rec.verified_at,
        notes=rec.notes,
        reconciled_at=rec.reconciled_at,
    )


@router.post("/finance/expenses", response_model=ExpenseOut, status_code=status.HTTP_201_CREATED, summary="Record an approved cafeteria expense")
def create_expense(
    payload: ExpenseCreateIn,
    current_user: User = Depends(require_permissions("finance.expenses.manage")),
    db: Session = Depends(get_db),
):
    exp = Expense(
        expense_number=generate_doc_number("EXP"),
        category=payload.category.strip(),
        description=payload.description.strip(),
        amount=quant2(payload.amount),
        payment_method=payload.payment_method,
        shift_id=payload.shift_id,
        expense_date=payload.expense_date or date.today(),
        status="approved",
        recorded_by=current_user.id,
        approved_by=current_user.id,
    )
    db.add(exp)
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="EXPENSE_RECORDED",
        module_name="finance",
        record_type="expense",
        record_id=exp.expense_number,
        description=f"Recorded {exp.category} expense {exp.expense_number} for {exp.amount} ETB ({exp.payment_method}).",
    )
    db.commit()
    db.refresh(exp)
    realtime_bus.publish("expense_recorded", {"expense_id": str(exp.id), "amount": str(exp.amount)})
    return ExpenseOut(
        id=exp.id,
        expense_number=exp.expense_number,
        category=exp.category,
        description=exp.description,
        amount=exp.amount,
        payment_method=exp.payment_method,
        shift_id=exp.shift_id,
        expense_date=exp.expense_date,
        status=exp.status,
        recorded_by=exp.recorded_by,
        created_at=exp.created_at,
    )


@router.get("/finance/expenses", response_model=List[ExpenseOut], summary="List operating expenses")
def list_expenses(
    current_user: User = Depends(require_permissions("finance.expenses.view")),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(Expense).order_by(Expense.created_at.desc()).limit(200)).all()
    return [
        ExpenseOut(
            id=e.id,
            expense_number=e.expense_number,
            category=e.category,
            description=e.description,
            amount=e.amount,
            payment_method=e.payment_method,
            shift_id=e.shift_id,
            expense_date=e.expense_date,
            status=e.status,
            recorded_by=e.recorded_by,
            created_at=e.created_at,
        )
        for e in rows
    ]
