from datetime import date
from decimal import Decimal
from typing import List, Optional
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.core.database import get_db
from app.core.permissions import get_user_permissions, require_permissions
from app.models.audit import SystemSetting
from app.models.catalog import Product, UnitOfMeasure
from app.models.inventory import (
    InventoryBatch,
    InventoryLocation,
    InventoryLocationBalance,
    InventoryTransaction,
    InventoryTransfer,
    InventoryTransferItem,
    StockCount,
    StockCountItem,
)
from app.models.user import User
from app.schemas.inventory import (
    InventoryBalanceOut,
    InventoryBatchOut,
    InventoryLocationCreate,
    InventoryLocationOut,
    InventoryTransactionOut,
    StockAdjustmentRequest,
    StockCountCreate,
    StockCountItemOut,
    StockCountOut,
    StockIssueRequest,
    TransferCreate,
    TransferItemOut,
    TransferOut,
)
from app.services.audit_service import record_audit_log
from app.services.inventory_service import (
    generate_doc_number,
    get_or_create_locked_balance,
    post_inbound_stock,
    post_outbound_stock,
    quant4,
)


router = APIRouter(prefix="/inventory", tags=["Inventory Management"])


def _get_near_expiry_days(db: Session) -> int:
    setting = db.scalar(select(SystemSetting).where(SystemSetting.setting_key == "near_expiry_alert_days"))
    if setting:
        try:
            return max(1, int(setting.setting_value))
        except ValueError:
            pass
    return 30


def _to_tx_out(tx: InventoryTransaction) -> InventoryTransactionOut:
    return InventoryTransactionOut(
        id=tx.id,
        transaction_number=tx.transaction_number,
        product_id=tx.product_id,
        product_code=tx.product.product_code,
        product_name=tx.product.product_name,
        inventory_location_id=tx.inventory_location_id,
        location_name=tx.location.location_name,
        transaction_type=tx.transaction_type,
        quantity=Decimal(tx.quantity),
        unit_cost=Decimal(tx.unit_cost),
        total_cost=Decimal(tx.total_cost),
        balance_after=Decimal(tx.balance_after),
        reference_type=tx.reference_type,
        reference_id=tx.reference_id,
        batch_id=tx.batch_id,
        notes=tx.notes,
        performed_by=tx.performed_by,
        performed_by_name=tx.performed_by_user.full_name if tx.performed_by_user else "",
        device_id=tx.device_id,
        client_transaction_id=tx.client_transaction_id,
        created_at=tx.created_at,
    )


def _to_transfer_out(tr: InventoryTransfer) -> TransferOut:
    return TransferOut(
        id=tr.id,
        transfer_number=tr.transfer_number,
        source_location_id=tr.source_location_id,
        source_location_name=tr.source_location.location_name,
        destination_location_id=tr.destination_location_id,
        destination_location_name=tr.destination_location.location_name,
        status=tr.status,
        notes=tr.notes,
        requested_by=tr.requested_by,
        approved_by=tr.approved_by,
        completed_by=tr.completed_by,
        items=[
            TransferItemOut(
                id=it.id,
                product_id=it.product_id,
                product_code=it.product.product_code,
                product_name=it.product.product_name,
                quantity=Decimal(it.quantity),
                unit_id=it.unit_id,
                unit_abbreviation=it.unit.abbreviation,
            )
            for it in tr.items
        ],
        created_at=tr.created_at,
        updated_at=tr.updated_at,
    )


def _to_stock_count_out(sc: StockCount) -> StockCountOut:
    return StockCountOut(
        id=sc.id,
        count_number=sc.count_number,
        inventory_location_id=sc.inventory_location_id,
        location_name=sc.location.location_name,
        status=sc.status,
        count_date=sc.count_date,
        notes=sc.notes,
        counted_by=sc.counted_by,
        reviewed_by=sc.reviewed_by,
        approved_by=sc.approved_by,
        items=[
            StockCountItemOut(
                id=it.id,
                product_id=it.product_id,
                product_code=it.product.product_code,
                product_name=it.product.product_name,
                system_quantity=Decimal(it.system_quantity),
                counted_quantity=Decimal(it.counted_quantity),
                variance_quantity=Decimal(it.variance_quantity),
                notes=it.notes,
            )
            for it in sc.items
        ],
        created_at=sc.created_at,
        updated_at=sc.updated_at,
    )


# ---------------------------------------------------------------------------
# Locations, Balances, Batches & Ledger
# ---------------------------------------------------------------------------

@router.get("/locations", response_model=List[InventoryLocationOut], summary="List inventory locations")
def list_locations(
    current_user: User = Depends(require_permissions("inventory.view")),
    db: Session = Depends(get_db),
):
    locs = db.scalars(select(InventoryLocation).order_by(InventoryLocation.location_name.asc())).all()
    return [InventoryLocationOut.model_validate(loc) for loc in locs]


@router.post("/locations", response_model=InventoryLocationOut, status_code=status.HTTP_201_CREATED, summary="Create inventory location")
def create_location(
    payload: InventoryLocationCreate,
    request: Request,
    current_user: User = Depends(require_permissions("categories.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    name = payload.location_name.strip()
    if db.scalar(select(InventoryLocation).where(InventoryLocation.location_name == name)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Location '{name}' already exists.")

    loc = InventoryLocation(
        location_name=name,
        location_name_am=payload.location_name_am.strip() if payload.location_name_am else None,
        description=payload.description.strip() if payload.description else None,
        is_active=True,
    )
    db.add(loc)
    db.flush()
    record_audit_log(
        db,
        user_id=current_user.id,
        action="INVENTORY_LOCATION_CREATED",
        module_name="inventory",
        record_type="inventory_location",
        record_id=str(loc.id),
        description=f"Created inventory location '{loc.location_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(loc)
    return InventoryLocationOut.model_validate(loc)


@router.get("/balances", response_model=List[InventoryBalanceOut], summary="Get stock balances by product and location")
def list_balances(
    location_id: Optional[uuid.UUID] = Query(default=None),
    product_id: Optional[uuid.UUID] = Query(default=None),
    current_user: User = Depends(require_permissions("inventory.view")),
    db: Session = Depends(get_db),
):
    stmt = select(InventoryLocationBalance)
    if location_id:
        stmt = stmt.where(InventoryLocationBalance.inventory_location_id == location_id)
    if product_id:
        stmt = stmt.where(InventoryLocationBalance.product_id == product_id)

    rows = db.scalars(stmt.order_by(InventoryLocationBalance.updated_at.desc())).all()
    result: List[InventoryBalanceOut] = []
    for bal in rows:
        prod = bal.product
        loc = bal.location
        qty = Decimal(bal.quantity)
        wac = Decimal(prod.weighted_avg_cost)
        result.append(
            InventoryBalanceOut(
                product_id=prod.id,
                product_code=prod.product_code,
                product_name=prod.product_name,
                product_type=prod.product_type,
                unit_abbreviation=prod.unit.abbreviation,
                inventory_location_id=loc.id,
                location_name=loc.location_name,
                quantity=qty,
                weighted_avg_cost=wac,
                total_value=quant4(qty * wac),
                minimum_stock=Decimal(prod.minimum_stock),
                is_low_stock=Decimal(prod.current_stock) <= Decimal(prod.minimum_stock) and Decimal(prod.minimum_stock) > 0,
                updated_at=bal.updated_at,
            )
        )
    return result


@router.get("/batches", response_model=List[InventoryBatchOut], summary="List active inventory batches and expiry status")
def list_batches(
    location_id: Optional[uuid.UUID] = Query(default=None),
    product_id: Optional[uuid.UUID] = Query(default=None),
    only_remaining: bool = Query(default=True),
    current_user: User = Depends(require_permissions("inventory.view")),
    db: Session = Depends(get_db),
):
    near_days = _get_near_expiry_days(db)
    today = date.today()
    stmt = select(InventoryBatch)
    if location_id:
        stmt = stmt.where(InventoryBatch.inventory_location_id == location_id)
    if product_id:
        stmt = stmt.where(InventoryBatch.product_id == product_id)
    if only_remaining:
        stmt = stmt.where(InventoryBatch.quantity_remaining > 0)

    batches = db.scalars(
        stmt.order_by(InventoryBatch.expiry_date.asc().nulls_last(), InventoryBatch.created_at.asc())
    ).all()

    out: List[InventoryBatchOut] = []
    for b in batches:
        if b.expiry_date is None:
            exp_status = "none"
        else:
            delta = (b.expiry_date - today).days
            if delta < 0:
                exp_status = "expired"
            elif delta <= near_days:
                exp_status = "near_expiry"
            else:
                exp_status = "ok"

        out.append(
            InventoryBatchOut(
                id=b.id,
                product_id=b.product_id,
                product_code=b.product.product_code,
                product_name=b.product.product_name,
                inventory_location_id=b.inventory_location_id,
                location_name=b.location.location_name,
                batch_number=b.batch_number,
                quantity_received=Decimal(b.quantity_received),
                quantity_remaining=Decimal(b.quantity_remaining),
                unit_cost=Decimal(b.unit_cost),
                manufacturing_date=b.manufacturing_date,
                expiry_date=b.expiry_date,
                expiry_status=exp_status,
                created_at=b.created_at,
            )
        )
    return out


@router.get("/transactions", response_model=List[InventoryTransactionOut], summary="Query immutable inventory ledger transactions")
def list_transactions(
    product_id: Optional[uuid.UUID] = Query(default=None),
    location_id: Optional[uuid.UUID] = Query(default=None),
    transaction_type: Optional[str] = Query(default=None, max_length=64),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(require_permissions("inventory.view")),
    db: Session = Depends(get_db),
):
    stmt = select(InventoryTransaction)
    if product_id:
        stmt = stmt.where(InventoryTransaction.product_id == product_id)
    if location_id:
        stmt = stmt.where(InventoryTransaction.inventory_location_id == location_id)
    if transaction_type:
        stmt = stmt.where(InventoryTransaction.transaction_type == transaction_type.strip())

    rows = db.scalars(
        stmt.order_by(InventoryTransaction.created_at.desc()).offset(offset).limit(limit)
    ).all()
    return [_to_tx_out(r) for r in rows]


# ---------------------------------------------------------------------------
# Stock Issue & Stock Adjustments
# ---------------------------------------------------------------------------

@router.post("/issues", response_model=InventoryTransactionOut, status_code=status.HTTP_201_CREATED, summary="Issue stock from an inventory location (FEFO)")
def issue_stock(
    payload: StockIssueRequest,
    request: Request,
    current_user: User = Depends(require_permissions("inventory.issue")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    tx = post_outbound_stock(
        db,
        product_id=payload.product_id,
        location_id=payload.inventory_location_id,
        quantity=payload.quantity,
        transaction_type="Stock Issue",
        performed_by=current_user.id,
        reference_type=payload.reference_type,
        reference_id=payload.reference_id,
        notes=payload.notes,
        device_id=payload.device_id,
        client_transaction_id=payload.client_transaction_id,
    )
    record_audit_log(
        db,
        user_id=current_user.id,
        action="STOCK_ISSUED",
        module_name="inventory",
        record_type="inventory_transaction",
        record_id=str(tx.id),
        description=f"Issued {payload.quantity} of product {payload.product_id} (TX {tx.transaction_number}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(tx)
    return _to_tx_out(tx)


@router.post("/adjustments", response_model=InventoryTransactionOut, status_code=status.HTTP_201_CREATED, summary="Record authorized stock adjustment, opening balance, damaged, expired, or wastage")
def create_stock_adjustment(
    payload: StockAdjustmentRequest,
    request: Request,
    current_user: User = Depends(require_permissions("inventory.adjust")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)

    # Material stock adjustments require inventory.approve_adjustments authorization
    if payload.adjustment_type in ("Stock Adjustment Increase", "Stock Adjustment Decrease", "Opening Balance"):
        granted = get_user_permissions(current_user)
        if not current_user.is_super_admin and "inventory.approve_adjustments" not in granted:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Material stock adjustments require 'inventory.approve_adjustments' permission.",
            )

    if payload.adjustment_type in ("Opening Balance", "Stock Adjustment Increase"):
        prod = db.scalar(select(Product).where(Product.id == payload.product_id))
        if prod is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product not found.")
        cost = payload.unit_cost if payload.unit_cost is not None else Decimal(prod.purchase_price)
        tx = post_inbound_stock(
            db,
            product_id=payload.product_id,
            location_id=payload.inventory_location_id,
            quantity=payload.quantity,
            unit_cost=cost,
            transaction_type=payload.adjustment_type,
            performed_by=current_user.id,
            reference_type="stock_adjustment",
            reference_id=payload.adjustment_type,
            batch_number=payload.batch_number,
            expiry_date=payload.expiry_date,
            notes=payload.notes,
            device_id=payload.device_id,
            client_transaction_id=payload.client_transaction_id,
        )
    else:
        tx = post_outbound_stock(
            db,
            product_id=payload.product_id,
            location_id=payload.inventory_location_id,
            quantity=payload.quantity,
            transaction_type=payload.adjustment_type,
            performed_by=current_user.id,
            reference_type="stock_adjustment",
            reference_id=payload.adjustment_type,
            notes=payload.notes,
            device_id=payload.device_id,
            client_transaction_id=payload.client_transaction_id,
        )

    record_audit_log(
        db,
        user_id=current_user.id,
        action="STOCK_ADJUSTMENT_RECORDED",
        module_name="inventory",
        record_type="inventory_transaction",
        record_id=str(tx.id),
        description=f"{payload.adjustment_type}: {payload.quantity} units (TX {tx.transaction_number}). Notes: {payload.notes}",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(tx)
    return _to_tx_out(tx)


# ---------------------------------------------------------------------------
# Inter-Location Transfers
# ---------------------------------------------------------------------------

@router.get("/transfers", response_model=List[TransferOut], summary="List inter-location stock transfers")
def list_transfers(
    current_user: User = Depends(require_permissions("inventory.view")),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(InventoryTransfer).order_by(InventoryTransfer.created_at.desc())).all()
    return [_to_transfer_out(t) for t in rows]


@router.post("/transfers", response_model=TransferOut, status_code=status.HTTP_201_CREATED, summary="Create stock transfer request")
def create_transfer(
    payload: TransferCreate,
    request: Request,
    current_user: User = Depends(require_permissions("inventory.transfer")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    if payload.source_location_id == payload.destination_location_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Source and destination locations must differ.")

    src = db.scalar(select(InventoryLocation).where(InventoryLocation.id == payload.source_location_id))
    dst = db.scalar(select(InventoryLocation).where(InventoryLocation.id == payload.destination_location_id))
    if src is None or dst is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source or destination location not found.")

    if payload.client_transaction_id:
        existing = db.scalar(
            select(InventoryTransfer).where(InventoryTransfer.client_transaction_id == payload.client_transaction_id)
        )
        if existing:
            return _to_transfer_out(existing)

    items: List[InventoryTransferItem] = []
    for it in payload.items:
        if not db.scalar(select(Product).where(Product.id == it.product_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transfer product not found.")
        if not db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.id == it.unit_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transfer unit not found.")
        items.append(InventoryTransferItem(product_id=it.product_id, quantity=quant4(it.quantity), unit_id=it.unit_id))

    tr = InventoryTransfer(
        transfer_number=generate_doc_number("TRF"),
        source_location_id=src.id,
        destination_location_id=dst.id,
        status="submitted",
        notes=payload.notes.strip() if payload.notes else None,
        requested_by=current_user.id,
        client_transaction_id=payload.client_transaction_id,
        items=items,
    )
    db.add(tr)
    db.flush()
    record_audit_log(
        db,
        user_id=current_user.id,
        action="STOCK_TRANSFER_CREATED",
        module_name="inventory",
        record_type="inventory_transfer",
        record_id=str(tr.id),
        description=f"Created transfer {tr.transfer_number} from '{src.location_name}' to '{dst.location_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(tr)
    tr = db.scalar(select(InventoryTransfer).where(InventoryTransfer.id == tr.id))
    return _to_transfer_out(tr)


@router.post("/transfers/{transfer_id}/approve", response_model=TransferOut, summary="Approve stock transfer")
def approve_transfer(
    transfer_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_permissions("inventory.transfer")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    tr = db.scalar(select(InventoryTransfer).where(InventoryTransfer.id == transfer_id))
    if tr is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transfer not found.")
    if tr.status not in ("draft", "submitted"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Cannot approve transfer in '{tr.status}' state.")

    tr.status = "approved"
    tr.approved_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        action="STOCK_TRANSFER_APPROVED",
        module_name="inventory",
        record_type="inventory_transfer",
        record_id=str(tr.id),
        description=f"Approved stock transfer {tr.transfer_number}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(tr)
    return _to_transfer_out(tr)


@router.post("/transfers/{transfer_id}/complete", response_model=TransferOut, summary="Complete approved stock transfer and move stock")
def complete_transfer(
    transfer_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_permissions("inventory.transfer")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    tr = db.scalar(select(InventoryTransfer).where(InventoryTransfer.id == transfer_id).with_for_update())
    if tr is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transfer not found.")
    if tr.status == "completed":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Transfer is already completed.")
    if tr.status != "approved":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Transfer must be approved before completion.")

    for it in tr.items:
        out_tx = post_outbound_stock(
            db,
            product_id=it.product_id,
            location_id=tr.source_location_id,
            quantity=Decimal(it.quantity),
            transaction_type="Stock Transfer",
            performed_by=current_user.id,
            reference_type="inventory_transfer",
            reference_id=tr.transfer_number,
            notes=f"Transfer out ({tr.transfer_number})",
            client_transaction_id=f"trf:{tr.id}:out:{it.id}",
        )
        post_inbound_stock(
            db,
            product_id=it.product_id,
            location_id=tr.destination_location_id,
            quantity=Decimal(it.quantity),
            unit_cost=Decimal(out_tx.unit_cost),
            transaction_type="Stock Transfer",
            performed_by=current_user.id,
            reference_type="inventory_transfer",
            reference_id=tr.transfer_number,
            notes=f"Transfer in ({tr.transfer_number})",
            client_transaction_id=f"trf:{tr.id}:in:{it.id}",
        )

    tr.status = "completed"
    tr.completed_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        action="STOCK_TRANSFER_COMPLETED",
        module_name="inventory",
        record_type="inventory_transfer",
        record_id=str(tr.id),
        description=f"Completed stock transfer {tr.transfer_number}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(tr)
    return _to_transfer_out(tr)


# ---------------------------------------------------------------------------
# Physical Stock Counts
# ---------------------------------------------------------------------------

@router.get("/stock-counts", response_model=List[StockCountOut], summary="List physical stock counts")
def list_stock_counts(
    current_user: User = Depends(require_permissions("inventory.view")),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(StockCount).order_by(StockCount.created_at.desc())).all()
    return [_to_stock_count_out(sc) for sc in rows]


@router.post("/stock-counts", response_model=StockCountOut, status_code=status.HTTP_201_CREATED, summary="Create physical stock count and compute variances")
def create_stock_count(
    payload: StockCountCreate,
    request: Request,
    current_user: User = Depends(require_permissions("inventory.count")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    loc = db.scalar(select(InventoryLocation).where(InventoryLocation.id == payload.inventory_location_id))
    if loc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Inventory location not found.")

    items: List[StockCountItem] = []
    for it in payload.items:
        if not db.scalar(select(Product).where(Product.id == it.product_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product not found.")
        bal = db.scalar(
            select(InventoryLocationBalance).where(
                InventoryLocationBalance.product_id == it.product_id,
                InventoryLocationBalance.inventory_location_id == loc.id,
            )
        )
        sys_qty = quant4(Decimal(bal.quantity)) if bal else Decimal("0.0000")
        counted = quant4(Decimal(it.counted_quantity))
        variance = quant4(counted - sys_qty)
        items.append(
            StockCountItem(
                product_id=it.product_id,
                system_quantity=sys_qty,
                counted_quantity=counted,
                variance_quantity=variance,
                notes=it.notes.strip() if it.notes else None,
            )
        )

    sc = StockCount(
        count_number=generate_doc_number("CNT"),
        inventory_location_id=loc.id,
        status="draft",
        count_date=payload.count_date,
        notes=payload.notes.strip() if payload.notes else None,
        counted_by=current_user.id,
        items=items,
    )
    db.add(sc)
    db.flush()
    record_audit_log(
        db,
        user_id=current_user.id,
        action="STOCK_COUNT_CREATED",
        module_name="inventory",
        record_type="stock_count",
        record_id=str(sc.id),
        description=f"Created physical stock count {sc.count_number} for '{loc.location_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(sc)
    sc = db.scalar(select(StockCount).where(StockCount.id == sc.id))
    return _to_stock_count_out(sc)


@router.post("/stock-counts/{count_id}/submit", response_model=StockCountOut, summary="Submit physical stock count for review")
def submit_stock_count(
    count_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_permissions("inventory.count")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    sc = db.scalar(select(StockCount).where(StockCount.id == count_id))
    if sc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stock count not found.")
    if sc.status != "draft":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only draft stock counts can be submitted.")

    sc.status = "submitted"
    sc.reviewed_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        action="STOCK_COUNT_SUBMITTED",
        module_name="inventory",
        record_type="stock_count",
        record_id=str(sc.id),
        description=f"Submitted physical stock count {sc.count_number}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(sc)
    return _to_stock_count_out(sc)


@router.post("/stock-counts/{count_id}/approve", response_model=StockCountOut, summary="Approve physical stock count variances")
def approve_stock_count(
    count_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_permissions("inventory.approve_adjustments")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    sc = db.scalar(select(StockCount).where(StockCount.id == count_id))
    if sc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stock count not found.")
    if sc.status != "submitted":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only submitted stock counts can be approved.")

    sc.status = "approved"
    sc.approved_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        action="STOCK_COUNT_APPROVED",
        module_name="inventory",
        record_type="stock_count",
        record_id=str(sc.id),
        description=f"Approved physical stock count {sc.count_number}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(sc)
    return _to_stock_count_out(sc)


@router.post("/stock-counts/{count_id}/complete", response_model=StockCountOut, summary="Post approved stock count variances to inventory ledger")
def complete_stock_count(
    count_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_permissions("inventory.approve_adjustments")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    sc = db.scalar(select(StockCount).where(StockCount.id == count_id).with_for_update())
    if sc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stock count not found.")
    if sc.status == "completed":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Stock count already completed.")
    if sc.status != "approved":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Stock count must be approved before completion.")

    for it in sc.items:
        bal = get_or_create_locked_balance(db, product_id=it.product_id, location_id=sc.inventory_location_id)
        current_sys = quant4(Decimal(bal.quantity))
        diff = quant4(Decimal(it.counted_quantity) - current_sys)
        it.system_quantity = current_sys
        it.variance_quantity = diff

        if diff > Decimal("0"):
            post_inbound_stock(
                db,
                product_id=it.product_id,
                location_id=sc.inventory_location_id,
                quantity=diff,
                unit_cost=Decimal(it.product.weighted_avg_cost or it.product.purchase_price),
                transaction_type="Physical Count Correction",
                performed_by=current_user.id,
                reference_type="stock_count",
                reference_id=sc.count_number,
                notes=f"Physical count surplus ({sc.count_number})",
                client_transaction_id=f"cnt:{sc.id}:item:{it.id}",
            )
        elif diff < Decimal("0"):
            post_outbound_stock(
                db,
                product_id=it.product_id,
                location_id=sc.inventory_location_id,
                quantity=abs(diff),
                transaction_type="Physical Count Correction",
                performed_by=current_user.id,
                reference_type="stock_count",
                reference_id=sc.count_number,
                notes=f"Physical count shortage ({sc.count_number})",
                client_transaction_id=f"cnt:{sc.id}:item:{it.id}",
            )

    sc.status = "completed"
    record_audit_log(
        db,
        user_id=current_user.id,
        action="STOCK_COUNT_COMPLETED",
        module_name="inventory",
        record_type="stock_count",
        record_id=str(sc.id),
        description=f"Completed stock count {sc.count_number} and posted variances to inventory ledger.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(sc)
    return _to_stock_count_out(sc)
