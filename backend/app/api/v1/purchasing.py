from datetime import datetime, timezone
from decimal import Decimal
from typing import List, Optional
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.core.database import get_db
from app.core.permissions import require_permissions
from app.models.catalog import Product, UnitOfMeasure
from app.models.inventory import InventoryLocation
from app.models.purchasing import (
    GoodsReceipt,
    GoodsReceiptItem,
    PurchaseOrder,
    PurchaseOrderItem,
)
from app.models.supplier import Supplier, SupplierProduct
from app.models.user import User
from app.schemas.purchasing import (
    GoodsReceiptCreate,
    GoodsReceiptItemOut,
    GoodsReceiptOut,
    PurchaseOrderCreate,
    PurchaseOrderItemOut,
    PurchaseOrderOut,
    PurchaseOrderUpdate,
)
from app.services.audit_service import record_audit_log
from app.services.inventory_service import generate_doc_number, post_inbound_stock, quant4


router = APIRouter(tags=["Purchasing & Goods Receiving"])


def _to_po_out(po: PurchaseOrder) -> PurchaseOrderOut:
    items_out = [
        PurchaseOrderItemOut(
            id=it.id,
            product_id=it.product_id,
            product_code=it.product.product_code,
            product_name=it.product.product_name,
            ordered_quantity=Decimal(it.ordered_quantity),
            received_quantity=Decimal(it.received_quantity),
            remaining_quantity=max(Decimal("0"), Decimal(it.ordered_quantity) - Decimal(it.received_quantity)),
            unit_cost=Decimal(it.unit_cost),
            discount_amount=Decimal(it.discount_amount),
            tax_amount=Decimal(it.tax_amount),
            line_total=Decimal(it.line_total),
            unit_id=it.unit_id,
            unit_abbreviation=it.unit.abbreviation,
        )
        for it in po.items
    ]
    return PurchaseOrderOut(
        id=po.id,
        purchase_order_number=po.purchase_order_number,
        supplier_id=po.supplier_id,
        supplier_name=po.supplier.supplier_name,
        order_date=po.order_date,
        expected_delivery_date=po.expected_delivery_date,
        status=po.status,
        tax_rate_percent=Decimal(po.tax_rate_percent),
        tax_basis_note=po.tax_basis_note,
        subtotal=Decimal(po.subtotal),
        discount_amount=Decimal(po.discount_amount),
        tax_amount=Decimal(po.tax_amount),
        total_amount=Decimal(po.total_amount),
        notes=po.notes,
        created_by=po.created_by,
        approved_by=po.approved_by,
        items=items_out,
        created_at=po.created_at,
        updated_at=po.updated_at,
    )


def _to_gr_out(gr: GoodsReceipt) -> GoodsReceiptOut:
    items_out = [
        GoodsReceiptItemOut(
            id=it.id,
            purchase_order_item_id=it.purchase_order_item_id,
            product_id=it.product_id,
            product_code=it.product.product_code,
            product_name=it.product.product_name,
            received_quantity=Decimal(it.received_quantity),
            accepted_quantity=Decimal(it.accepted_quantity),
            rejected_quantity=Decimal(it.rejected_quantity),
            unit_cost=Decimal(it.unit_cost),
            batch_number=it.batch_number,
            manufacturing_date=it.manufacturing_date,
            expiry_date=it.expiry_date,
            unit_id=it.unit_id,
            unit_abbreviation=it.unit.abbreviation,
        )
        for it in gr.items
    ]
    return GoodsReceiptOut(
        id=gr.id,
        goods_receipt_number=gr.goods_receipt_number,
        purchase_order_id=gr.purchase_order_id,
        purchase_order_number=gr.purchase_order.purchase_order_number,
        supplier_id=gr.supplier_id,
        supplier_name=gr.supplier.supplier_name,
        inventory_location_id=gr.inventory_location_id,
        location_name=gr.location.location_name,
        status=gr.status,
        received_date=gr.received_date,
        received_by=gr.received_by,
        confirmed_by=gr.confirmed_by,
        confirmed_at=gr.confirmed_at,
        delivery_note_number=gr.delivery_note_number,
        notes=gr.notes,
        client_transaction_id=gr.client_transaction_id,
        items=items_out,
        created_at=gr.created_at,
    )


def _compute_po_lines(db: Session, items_in, tax_rate_percent: Decimal):
    subtotal = Decimal("0")
    total_discount = Decimal("0")
    total_tax = Decimal("0")
    total_amount = Decimal("0")
    built_items: List[PurchaseOrderItem] = []

    for item in items_in:
        if not db.scalar(select(Product).where(Product.id == item.product_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="PO item product not found.")
        if not db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.id == item.unit_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="PO item unit not found.")

        gross = quant4(Decimal(item.ordered_quantity) * Decimal(item.unit_cost))
        disc = quant4(Decimal(item.discount_amount))
        if disc > gross:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Line discount cannot exceed line subtotal.")
        net_before_tax = quant4(gross - disc)
        line_tax = quant4(net_before_tax * (Decimal(tax_rate_percent) / Decimal("100")))
        line_total = quant4(net_before_tax + line_tax)

        subtotal += gross
        total_discount += disc
        total_tax += line_tax
        total_amount += line_total

        built_items.append(
            PurchaseOrderItem(
                product_id=item.product_id,
                ordered_quantity=quant4(item.ordered_quantity),
                received_quantity=Decimal("0"),
                unit_cost=quant4(item.unit_cost),
                discount_amount=disc,
                tax_amount=line_tax,
                line_total=line_total,
                unit_id=item.unit_id,
            )
        )

    return built_items, quant4(subtotal), quant4(total_discount), quant4(total_tax), quant4(total_amount)


# ---------------------------------------------------------------------------
# Purchase Orders
# ---------------------------------------------------------------------------

@router.get("/purchase-orders", response_model=List[PurchaseOrderOut], summary="List purchase orders")
def list_purchase_orders(
    supplier_id: Optional[uuid.UUID] = Query(default=None),
    po_status: Optional[str] = Query(default=None, alias="status"),
    current_user: User = Depends(require_permissions("purchases.view")),
    db: Session = Depends(get_db),
):
    stmt = select(PurchaseOrder)
    if supplier_id:
        stmt = stmt.where(PurchaseOrder.supplier_id == supplier_id)
    if po_status:
        stmt = stmt.where(PurchaseOrder.status == po_status.strip())
    orders = db.scalars(stmt.order_by(PurchaseOrder.created_at.desc())).all()
    return [_to_po_out(po) for po in orders]


@router.post("/purchase-orders", response_model=PurchaseOrderOut, status_code=status.HTTP_201_CREATED, summary="Create draft purchase order")
def create_purchase_order(
    payload: PurchaseOrderCreate,
    request: Request,
    current_user: User = Depends(require_permissions("purchases.create")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    supplier = db.scalar(select(Supplier).where(Supplier.id == payload.supplier_id))
    if supplier is None or not supplier.is_active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active supplier not found.")

    built_items, subtotal, disc, tax, total = _compute_po_lines(db, payload.items, payload.tax_rate_percent)

    po = PurchaseOrder(
        purchase_order_number=generate_doc_number("PO"),
        supplier_id=supplier.id,
        order_date=payload.order_date,
        expected_delivery_date=payload.expected_delivery_date,
        status="draft",
        tax_rate_percent=payload.tax_rate_percent,
        tax_basis_note=payload.tax_basis_note.strip() if payload.tax_basis_note else None,
        subtotal=subtotal,
        discount_amount=disc,
        tax_amount=tax,
        total_amount=total,
        notes=payload.notes.strip() if payload.notes else None,
        created_by=current_user.id,
        items=built_items,
    )
    db.add(po)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        action="PURCHASE_ORDER_CREATED",
        module_name="purchasing",
        record_type="purchase_order",
        record_id=str(po.id),
        description=f"Created draft PO {po.purchase_order_number} for supplier '{supplier.supplier_name}' (Total: {total} ETB).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(po)
    po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.id == po.id))
    return _to_po_out(po)


@router.get("/purchase-orders/{po_id}", response_model=PurchaseOrderOut, summary="Get purchase order details")
def get_purchase_order(
    po_id: uuid.UUID,
    current_user: User = Depends(require_permissions("purchases.view")),
    db: Session = Depends(get_db),
):
    po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.id == po_id))
    if po is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Purchase order not found.")
    return _to_po_out(po)


@router.put("/purchase-orders/{po_id}", response_model=PurchaseOrderOut, summary="Update draft purchase order")
def update_purchase_order(
    po_id: uuid.UUID,
    payload: PurchaseOrderUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("purchases.create")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.id == po_id))
    if po is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Purchase order not found.")
    if po.status != "draft":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only draft purchase orders can be edited.")

    if payload.supplier_id is not None:
        supplier = db.scalar(select(Supplier).where(Supplier.id == payload.supplier_id))
        if supplier is None or not supplier.is_active:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active supplier not found.")
        po.supplier_id = supplier.id
    if payload.order_date is not None:
        po.order_date = payload.order_date
    if payload.expected_delivery_date is not None:
        po.expected_delivery_date = payload.expected_delivery_date
    if payload.tax_rate_percent is not None:
        po.tax_rate_percent = payload.tax_rate_percent
    if payload.tax_basis_note is not None:
        po.tax_basis_note = payload.tax_basis_note.strip() or None
    if payload.notes is not None:
        po.notes = payload.notes.strip() or None

    if payload.items is not None:
        po.items.clear()
        db.flush()
        built_items, subtotal, disc, tax, total = _compute_po_lines(db, payload.items, po.tax_rate_percent)
        po.items = built_items
        po.subtotal = subtotal
        po.discount_amount = disc
        po.tax_amount = tax
        po.total_amount = total

    record_audit_log(
        db,
        user_id=current_user.id,
        action="PURCHASE_ORDER_UPDATED",
        module_name="purchasing",
        record_type="purchase_order",
        record_id=str(po.id),
        description=f"Updated draft PO {po.purchase_order_number}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(po)
    po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.id == po.id))
    return _to_po_out(po)


@router.post("/purchase-orders/{po_id}/submit", response_model=PurchaseOrderOut, summary="Submit PO for approval")
def submit_purchase_order(
    po_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_permissions("purchases.submit")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.id == po_id))
    if po is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Purchase order not found.")
    if po.status != "draft":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only draft purchase orders can be submitted.")

    po.status = "submitted"
    record_audit_log(
        db,
        user_id=current_user.id,
        action="PURCHASE_ORDER_SUBMITTED",
        module_name="purchasing",
        record_type="purchase_order",
        record_id=str(po.id),
        description=f"Submitted PO {po.purchase_order_number} for approval.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(po)
    return _to_po_out(po)


@router.post("/purchase-orders/{po_id}/approve", response_model=PurchaseOrderOut, summary="Approve submitted purchase order")
def approve_purchase_order(
    po_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_permissions("purchases.approve")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.id == po_id))
    if po is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Purchase order not found.")
    if po.status != "submitted":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only submitted purchase orders can be approved.")

    po.status = "approved"
    po.approved_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        action="PURCHASE_ORDER_APPROVED",
        module_name="purchasing",
        record_type="purchase_order",
        record_id=str(po.id),
        description=f"Approved PO {po.purchase_order_number}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(po)
    return _to_po_out(po)


@router.post("/purchase-orders/{po_id}/cancel", response_model=PurchaseOrderOut, summary="Cancel purchase order")
def cancel_purchase_order(
    po_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_permissions("purchases.cancel")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.id == po_id))
    if po is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Purchase order not found.")
    if po.status in ("partially_received", "received", "cancelled"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot cancel purchase order in '{po.status}' status.",
        )

    po.status = "cancelled"
    record_audit_log(
        db,
        user_id=current_user.id,
        action="PURCHASE_ORDER_CANCELLED",
        module_name="purchasing",
        record_type="purchase_order",
        record_id=str(po.id),
        description=f"Cancelled PO {po.purchase_order_number}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(po)
    return _to_po_out(po)


# ---------------------------------------------------------------------------
# Goods Receipts
# ---------------------------------------------------------------------------

@router.get("/goods-receipts", response_model=List[GoodsReceiptOut], summary="List goods receipts")
def list_goods_receipts(
    purchase_order_id: Optional[uuid.UUID] = Query(default=None),
    current_user: User = Depends(require_permissions("goods_receipts.view")),
    db: Session = Depends(get_db),
):
    stmt = select(GoodsReceipt)
    if purchase_order_id:
        stmt = stmt.where(GoodsReceipt.purchase_order_id == purchase_order_id)
    receipts = db.scalars(stmt.order_by(GoodsReceipt.created_at.desc())).all()
    return [_to_gr_out(gr) for gr in receipts]


@router.post("/goods-receipts", response_model=GoodsReceiptOut, status_code=status.HTTP_201_CREATED, summary="Create draft goods receipt against approved PO")
def create_goods_receipt(
    payload: GoodsReceiptCreate,
    request: Request,
    current_user: User = Depends(require_permissions("goods_receipts.create")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)

    if payload.client_transaction_id:
        existing_gr = db.scalar(
            select(GoodsReceipt).where(GoodsReceipt.client_transaction_id == payload.client_transaction_id)
        )
        if existing_gr is not None:
            return _to_gr_out(existing_gr)

    po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.id == payload.purchase_order_id))
    if po is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Purchase order not found.")
    if po.status not in ("approved", "partially_received"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Goods receipt requires an approved PO. Current status: '{po.status}'.",
        )

    location = db.scalar(select(InventoryLocation).where(InventoryLocation.id == payload.inventory_location_id))
    if location is None or not location.is_active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active inventory location not found.")

    po_items_by_id = {it.id: it for it in po.items}
    po_items_by_prod = {it.product_id: it for it in po.items}
    gr_items: List[GoodsReceiptItem] = []

    for item in payload.items:
        if quant4(item.accepted_quantity + item.rejected_quantity) != quant4(item.received_quantity):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Accepted quantity plus rejected quantity must equal received quantity.",
            )

        po_item = None
        if item.purchase_order_item_id:
            po_item = po_items_by_id.get(item.purchase_order_item_id)
        elif item.product_id in po_items_by_prod:
            po_item = po_items_by_prod[item.product_id]

        if po_item is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Received product does not belong to the referenced purchase order.",
            )

        remaining = quant4(Decimal(po_item.ordered_quantity) - Decimal(po_item.received_quantity))
        if quant4(item.accepted_quantity) > remaining and not payload.allow_over_receipt_exception:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Accepted quantity ({item.accepted_quantity}) exceeds PO remaining quantity ({remaining}).",
            )

        gr_items.append(
            GoodsReceiptItem(
                purchase_order_item_id=po_item.id,
                product_id=item.product_id,
                received_quantity=quant4(item.received_quantity),
                accepted_quantity=quant4(item.accepted_quantity),
                rejected_quantity=quant4(item.rejected_quantity),
                unit_cost=quant4(item.unit_cost),
                batch_number=item.batch_number.strip() if item.batch_number else None,
                manufacturing_date=item.manufacturing_date,
                expiry_date=item.expiry_date,
                unit_id=item.unit_id,
            )
        )

    gr = GoodsReceipt(
        goods_receipt_number=generate_doc_number("GR"),
        purchase_order_id=po.id,
        supplier_id=po.supplier_id,
        inventory_location_id=location.id,
        status="draft",
        received_date=payload.received_date,
        received_by=current_user.id,
        delivery_note_number=payload.delivery_note_number.strip() if payload.delivery_note_number else None,
        notes=payload.notes.strip() if payload.notes else None,
        client_transaction_id=payload.client_transaction_id,
        items=gr_items,
    )
    db.add(gr)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        action="GOODS_RECEIPT_CREATED",
        module_name="purchasing",
        record_type="goods_receipt",
        record_id=str(gr.id),
        description=f"Created draft Goods Receipt {gr.goods_receipt_number} against PO {po.purchase_order_number}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(gr)
    gr = db.scalar(select(GoodsReceipt).where(GoodsReceipt.id == gr.id))
    return _to_gr_out(gr)


@router.get("/goods-receipts/{gr_id}", response_model=GoodsReceiptOut, summary="Get goods receipt details")
def get_goods_receipt(
    gr_id: uuid.UUID,
    current_user: User = Depends(require_permissions("goods_receipts.view")),
    db: Session = Depends(get_db),
):
    gr = db.scalar(select(GoodsReceipt).where(GoodsReceipt.id == gr_id))
    if gr is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goods receipt not found.")
    return _to_gr_out(gr)


@router.post("/goods-receipts/{gr_id}/confirm", response_model=GoodsReceiptOut, summary="Confirm goods receipt and post inventory stock")
def confirm_goods_receipt(
    gr_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_permissions("goods_receipts.confirm")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    gr = db.scalar(select(GoodsReceipt).where(GoodsReceipt.id == gr_id).with_for_update())
    if gr is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goods receipt not found.")
    if gr.status == "confirmed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Goods receipt {gr.goods_receipt_number} is already confirmed.",
        )

    po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.id == gr.purchase_order_id).with_for_update())
    if po is None or po.status not in ("approved", "partially_received"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Referenced PO is not receivable.")

    po_items_by_id = {it.id: it for it in po.items}

    for gr_item in gr.items:
        accepted = Decimal(gr_item.accepted_quantity)
        if accepted <= Decimal("0"):
            continue

        po_item = po_items_by_id.get(gr_item.purchase_order_item_id)
        if po_item:
            po_item.received_quantity = quant4(Decimal(po_item.received_quantity) + accepted)

        # Update supplier-product last purchase price link
        sp = db.scalar(
            select(SupplierProduct).where(
                SupplierProduct.supplier_id == gr.supplier_id,
                SupplierProduct.product_id == gr_item.product_id,
            )
        )
        if sp:
            sp.last_purchase_price = Decimal(gr_item.unit_cost)
        else:
            db.add(
                SupplierProduct(
                    supplier_id=gr.supplier_id,
                    product_id=gr_item.product_id,
                    last_purchase_price=Decimal(gr_item.unit_cost),
                )
            )

        tx_idempotency = f"gr:{gr.id}:item:{gr_item.id}"
        post_inbound_stock(
            db,
            product_id=gr_item.product_id,
            location_id=gr.inventory_location_id,
            quantity=accepted,
            unit_cost=Decimal(gr_item.unit_cost),
            transaction_type="Purchase Receipt",
            performed_by=current_user.id,
            reference_type="goods_receipt",
            reference_id=gr.goods_receipt_number,
            batch_number=gr_item.batch_number,
            manufacturing_date=gr_item.manufacturing_date,
            expiry_date=gr_item.expiry_date,
            goods_receipt_item_id=gr_item.id,
            notes=f"Confirmed GR {gr.goods_receipt_number} (PO {po.purchase_order_number})",
            client_transaction_id=tx_idempotency,
        )

    all_received = all(Decimal(it.received_quantity) >= Decimal(it.ordered_quantity) for it in po.items)
    any_received = any(Decimal(it.received_quantity) > Decimal("0") for it in po.items)
    if all_received:
        po.status = "received"
    elif any_received:
        po.status = "partially_received"

    gr.status = "confirmed"
    gr.confirmed_by = current_user.id
    gr.confirmed_at = datetime.now(timezone.utc)

    record_audit_log(
        db,
        user_id=current_user.id,
        action="GOODS_RECEIPT_CONFIRMED",
        module_name="purchasing",
        record_type="goods_receipt",
        record_id=str(gr.id),
        description=f"Confirmed GR {gr.goods_receipt_number} and posted accepted quantities into inventory.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(gr)
    gr = db.scalar(select(GoodsReceipt).where(GoodsReceipt.id == gr.id))
    return _to_gr_out(gr)
