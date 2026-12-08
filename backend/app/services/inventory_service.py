from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Optional
import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models.audit import SyncRecord, SystemSetting
from app.models.catalog import Product
from app.models.inventory import (
    InventoryBatch,
    InventoryLocation,
    InventoryLocationBalance,
    InventoryTransaction,
)


Q4 = Decimal("0.0001")


def quant4(value: Decimal) -> Decimal:
    return Decimal(value).quantize(Q4, rounding=ROUND_HALF_UP)


def generate_doc_number(prefix: str) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    short = uuid.uuid4().hex[:6].upper()
    return f"{prefix}-{stamp}-{short}"


def is_negative_stock_allowed(db: Session) -> bool:
    setting = db.scalar(select(SystemSetting).where(SystemSetting.setting_key == "allow_negative_stock"))
    return bool(setting and setting.setting_value.strip().lower() == "true")


def get_or_create_locked_balance(
    db: Session,
    *,
    product_id: uuid.UUID,
    location_id: uuid.UUID,
) -> InventoryLocationBalance:
    bal = db.scalar(
        select(InventoryLocationBalance)
        .where(
            InventoryLocationBalance.product_id == product_id,
            InventoryLocationBalance.inventory_location_id == location_id,
        )
        .with_for_update()
    )
    if bal is None:
        bal = InventoryLocationBalance(
            product_id=product_id,
            inventory_location_id=location_id,
            quantity=Decimal("0"),
        )
        db.add(bal)
        db.flush()
        bal = db.scalar(
            select(InventoryLocationBalance)
            .where(InventoryLocationBalance.id == bal.id)
            .with_for_update()
        )
    return bal


def _record_sync_foundation(
    db: Session,
    *,
    entity_type: str,
    entity_id: str,
    operation_type: str,
    device_id: Optional[str],
    client_transaction_id: Optional[str],
) -> None:
    if not client_transaction_id:
        return
    settings = get_settings()
    existing = db.scalar(
        select(SyncRecord).where(SyncRecord.client_transaction_id == client_transaction_id)
    )
    if existing is None:
        db.add(
            SyncRecord(
                entity_type=entity_type,
                entity_id=entity_id,
                operation_type=operation_type,
                device_id=device_id or settings.NODE_DEVICE_ID,
                client_transaction_id=client_transaction_id,
                sync_status="synced",
                synced_at=datetime.now(timezone.utc),
            )
        )


def post_inbound_stock(
    db: Session,
    *,
    product_id: uuid.UUID,
    location_id: uuid.UUID,
    quantity: Decimal,
    unit_cost: Decimal,
    transaction_type: str,
    performed_by: uuid.UUID,
    reference_type: Optional[str] = None,
    reference_id: Optional[str] = None,
    batch_number: Optional[str] = None,
    manufacturing_date: Optional[date] = None,
    expiry_date: Optional[date] = None,
    goods_receipt_item_id: Optional[uuid.UUID] = None,
    notes: Optional[str] = None,
    device_id: Optional[str] = None,
    client_transaction_id: Optional[str] = None,
) -> InventoryTransaction:
    if quantity <= Decimal("0"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Inbound quantity must be positive.")
    if unit_cost < Decimal("0"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unit cost cannot be negative.")

    if client_transaction_id:
        existing_tx = db.scalar(
            select(InventoryTransaction).where(
                InventoryTransaction.client_transaction_id == client_transaction_id
            )
        )
        if existing_tx is not None:
            return existing_tx

    product = db.scalar(select(Product).where(Product.id == product_id).with_for_update())
    if product is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product not found.")
    location = db.scalar(select(InventoryLocation).where(InventoryLocation.id == location_id))
    if location is None or not location.is_active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active inventory location not found.")

    qty_in = quant4(quantity)
    cost = quant4(unit_cost)
    bal = get_or_create_locked_balance(db, product_id=product.id, location_id=location.id)

    # Weighted Average Cost (WAC) valuation update
    old_stock = Decimal(product.current_stock)
    old_wac = Decimal(product.weighted_avg_cost)
    if old_stock <= Decimal("0"):
        new_wac = cost
    else:
        new_wac = quant4(((old_stock * old_wac) + (qty_in * cost)) / (old_stock + qty_in))

    new_loc_qty = quant4(Decimal(bal.quantity) + qty_in)
    new_prod_qty = quant4(old_stock + qty_in)

    bal.quantity = new_loc_qty
    product.current_stock = new_prod_qty
    product.weighted_avg_cost = new_wac
    if cost > Decimal("0"):
        product.purchase_price = cost

    batch_id: Optional[uuid.UUID] = None
    if batch_number or expiry_date or product.expiry_tracking_enabled:
        batch = InventoryBatch(
            product_id=product.id,
            inventory_location_id=location.id,
            batch_number=batch_number or generate_doc_number("BATCH"),
            quantity_received=qty_in,
            quantity_remaining=qty_in,
            unit_cost=cost,
            manufacturing_date=manufacturing_date,
            expiry_date=expiry_date,
            goods_receipt_item_id=goods_receipt_item_id,
        )
        db.add(batch)
        db.flush()
        batch_id = batch.id

    tx = InventoryTransaction(
        transaction_number=generate_doc_number("TXN"),
        product_id=product.id,
        inventory_location_id=location.id,
        transaction_type=transaction_type,
        quantity=qty_in,
        unit_cost=cost,
        total_cost=quant4(qty_in * cost),
        balance_after=new_loc_qty,
        reference_type=reference_type,
        reference_id=reference_id,
        batch_id=batch_id,
        notes=notes,
        performed_by=performed_by,
        device_id=device_id,
        client_transaction_id=client_transaction_id,
    )
    db.add(tx)
    db.flush()

    _record_sync_foundation(
        db,
        entity_type="inventory_transaction",
        entity_id=str(tx.id),
        operation_type=transaction_type,
        device_id=device_id,
        client_transaction_id=client_transaction_id,
    )
    return tx


def post_outbound_stock(
    db: Session,
    *,
    product_id: uuid.UUID,
    location_id: uuid.UUID,
    quantity: Decimal,
    transaction_type: str,
    performed_by: uuid.UUID,
    reference_type: Optional[str] = None,
    reference_id: Optional[str] = None,
    notes: Optional[str] = None,
    device_id: Optional[str] = None,
    client_transaction_id: Optional[str] = None,
) -> InventoryTransaction:
    if quantity <= Decimal("0"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Outbound quantity must be positive.")

    if client_transaction_id:
        existing_tx = db.scalar(
            select(InventoryTransaction).where(
                InventoryTransaction.client_transaction_id == client_transaction_id
            )
        )
        if existing_tx is not None:
            return existing_tx

    product = db.scalar(select(Product).where(Product.id == product_id).with_for_update())
    if product is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product not found.")
    location = db.scalar(select(InventoryLocation).where(InventoryLocation.id == location_id))
    if location is None or not location.is_active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active inventory location not found.")

    qty_out = quant4(quantity)
    bal = get_or_create_locked_balance(db, product_id=product.id, location_id=location.id)
    allow_negative = is_negative_stock_allowed(db)

    new_loc_qty = quant4(Decimal(bal.quantity) - qty_out)
    new_prod_qty = quant4(Decimal(product.current_stock) - qty_out)
    if not allow_negative and (new_loc_qty < Decimal("0") or new_prod_qty < Decimal("0")):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Insufficient stock for '{product.product_name}' at '{location.location_name}'. "
                f"Available: {bal.quantity}, Requested: {qty_out}. Negative stock is disabled."
            ),
        )

    # FEFO batch allocation (First Expired, First Out)
    remaining_to_consume = qty_out
    consumed_batch_id: Optional[uuid.UUID] = None
    batches = db.scalars(
        select(InventoryBatch)
        .where(
            InventoryBatch.product_id == product.id,
            InventoryBatch.inventory_location_id == location.id,
            InventoryBatch.quantity_remaining > 0,
        )
        .order_by(InventoryBatch.expiry_date.asc().nulls_last(), InventoryBatch.created_at.asc())
        .with_for_update()
    ).all()

    for batch in batches:
        if remaining_to_consume <= Decimal("0"):
            break
        take = min(Decimal(batch.quantity_remaining), remaining_to_consume)
        batch.quantity_remaining = quant4(Decimal(batch.quantity_remaining) - take)
        remaining_to_consume = quant4(remaining_to_consume - take)
        if consumed_batch_id is None:
            consumed_batch_id = batch.id

    unit_cost = quant4(Decimal(product.weighted_avg_cost))
    bal.quantity = new_loc_qty
    product.current_stock = new_prod_qty

    signed_qty = quant4(-qty_out)
    tx = InventoryTransaction(
        transaction_number=generate_doc_number("TXN"),
        product_id=product.id,
        inventory_location_id=location.id,
        transaction_type=transaction_type,
        quantity=signed_qty,
        unit_cost=unit_cost,
        total_cost=quant4(qty_out * unit_cost),
        balance_after=new_loc_qty,
        reference_type=reference_type,
        reference_id=reference_id,
        batch_id=consumed_batch_id,
        notes=notes,
        performed_by=performed_by,
        device_id=device_id,
        client_transaction_id=client_transaction_id,
    )
    db.add(tx)
    db.flush()

    _record_sync_foundation(
        db,
        entity_type="inventory_transaction",
        entity_id=str(tx.id),
        operation_type=transaction_type,
        device_id=device_id,
        client_transaction_id=client_transaction_id,
    )
    return tx
