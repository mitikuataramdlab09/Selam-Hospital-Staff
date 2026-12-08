from decimal import Decimal
from typing import List, Optional
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.core.database import get_db
from app.core.permissions import require_permissions
from app.models.catalog import Product
from app.models.purchasing import PurchaseOrder
from app.models.supplier import Supplier, SupplierProduct
from app.models.user import User
from app.schemas.supplier import (
    SupplierCreate,
    SupplierOut,
    SupplierProductOut,
    SupplierStatusUpdate,
    SupplierUpdate,
)
from app.services.audit_service import record_audit_log


router = APIRouter(prefix="/suppliers", tags=["Supplier Management"])


def _to_supplier_out(db: Session, supplier: Supplier) -> SupplierOut:
    po_stats = db.execute(
        select(
            func.count(PurchaseOrder.id),
            func.coalesce(func.sum(PurchaseOrder.total_amount), 0),
        ).where(PurchaseOrder.supplier_id == supplier.id, PurchaseOrder.status != "cancelled")
    ).one()

    linked = [
        SupplierProductOut(
            id=sp.id,
            product_id=sp.product_id,
            product_code=sp.product.product_code,
            product_name=sp.product.product_name,
            supplier_product_code=sp.supplier_product_code,
            last_purchase_price=Decimal(sp.last_purchase_price),
            lead_time_days=sp.lead_time_days,
            is_preferred=sp.is_preferred,
        )
        for sp in supplier.supplier_products
        if sp.product is not None
    ]

    return SupplierOut(
        id=supplier.id,
        supplier_code=supplier.supplier_code,
        supplier_name=supplier.supplier_name,
        supplier_name_am=supplier.supplier_name_am,
        contact_person=supplier.contact_person,
        phone_number=supplier.phone_number,
        alternative_phone=supplier.alternative_phone,
        email=supplier.email,
        address=supplier.address,
        city=supplier.city,
        region=supplier.region,
        country=supplier.country,
        tin_number=supplier.tin_number,
        business_license_number=supplier.business_license_number,
        bank_name=supplier.bank_name,
        bank_account_number=supplier.bank_account_number,
        payment_terms=supplier.payment_terms,
        notes=supplier.notes,
        is_active=supplier.is_active,
        supplied_products=linked,
        purchase_orders_count=int(po_stats[0] or 0),
        total_purchased_amount=Decimal(po_stats[1] or 0),
        created_at=supplier.created_at,
        updated_at=supplier.updated_at,
    )


@router.get("", response_model=List[SupplierOut], summary="List and search suppliers")
def list_suppliers(
    search: Optional[str] = Query(default=None, max_length=120),
    is_active: Optional[bool] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(require_permissions("suppliers.view")),
    db: Session = Depends(get_db),
):
    stmt = select(Supplier)
    if search:
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                Supplier.supplier_name.ilike(pattern),
                Supplier.supplier_name_am.ilike(pattern),
                Supplier.supplier_code.ilike(pattern),
                Supplier.contact_person.ilike(pattern),
                Supplier.phone_number.ilike(pattern),
            )
        )
    if is_active is not None:
        stmt = stmt.where(Supplier.is_active.is_(is_active))

    suppliers = db.scalars(
        stmt.order_by(Supplier.supplier_name.asc()).offset(offset).limit(limit)
    ).all()
    return [_to_supplier_out(db, s) for s in suppliers]


@router.post("", response_model=SupplierOut, status_code=status.HTTP_201_CREATED, summary="Register a supplier")
def create_supplier(
    payload: SupplierCreate,
    request: Request,
    current_user: User = Depends(require_permissions("suppliers.create")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    code = payload.supplier_code.strip().upper()
    if db.scalar(select(Supplier).where(Supplier.supplier_code == code)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Supplier code '{code}' already exists.")

    supplier = Supplier(
        supplier_code=code,
        supplier_name=payload.supplier_name.strip(),
        supplier_name_am=payload.supplier_name_am.strip() if payload.supplier_name_am else None,
        contact_person=payload.contact_person.strip() if payload.contact_person else None,
        phone_number=payload.phone_number.strip() if payload.phone_number else None,
        alternative_phone=payload.alternative_phone.strip() if payload.alternative_phone else None,
        email=str(payload.email) if payload.email else None,
        address=payload.address.strip() if payload.address else None,
        city=payload.city.strip() if payload.city else None,
        region=payload.region.strip() if payload.region else None,
        country=payload.country.strip(),
        tin_number=payload.tin_number.strip() if payload.tin_number else None,
        business_license_number=payload.business_license_number.strip() if payload.business_license_number else None,
        bank_name=payload.bank_name.strip() if payload.bank_name else None,
        bank_account_number=payload.bank_account_number.strip() if payload.bank_account_number else None,
        payment_terms=payload.payment_terms.strip() if payload.payment_terms else None,
        notes=payload.notes.strip() if payload.notes else None,
        is_active=True,
        created_by=current_user.id,
        updated_by=current_user.id,
    )
    db.add(supplier)
    db.flush()

    for link in payload.supplied_products:
        if not db.scalar(select(Product).where(Product.id == link.product_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Supplied product not found.")
        db.add(
            SupplierProduct(
                supplier_id=supplier.id,
                product_id=link.product_id,
                supplier_product_code=link.supplier_product_code,
                last_purchase_price=link.last_purchase_price,
                lead_time_days=link.lead_time_days,
                is_preferred=link.is_preferred,
            )
        )

    record_audit_log(
        db,
        user_id=current_user.id,
        action="SUPPLIER_CREATED",
        module_name="suppliers",
        record_type="supplier",
        record_id=str(supplier.id),
        description=f"Registered supplier '{supplier.supplier_name}' ({supplier.supplier_code}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(supplier)
    supplier = db.scalar(select(Supplier).where(Supplier.id == supplier.id))
    return _to_supplier_out(db, supplier)


@router.get("/{supplier_id}", response_model=SupplierOut, summary="Get supplier profile")
def get_supplier(
    supplier_id: uuid.UUID,
    current_user: User = Depends(require_permissions("suppliers.view")),
    db: Session = Depends(get_db),
):
    supplier = db.scalar(select(Supplier).where(Supplier.id == supplier_id))
    if supplier is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Supplier not found.")
    return _to_supplier_out(db, supplier)


@router.put("/{supplier_id}", response_model=SupplierOut, summary="Update supplier profile")
def update_supplier(
    supplier_id: uuid.UUID,
    payload: SupplierUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("suppliers.update")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    supplier = db.scalar(select(Supplier).where(Supplier.id == supplier_id))
    if supplier is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Supplier not found.")

    scalar_fields = [
        "supplier_name",
        "supplier_name_am",
        "contact_person",
        "phone_number",
        "alternative_phone",
        "address",
        "city",
        "region",
        "country",
        "tin_number",
        "business_license_number",
        "bank_name",
        "bank_account_number",
        "payment_terms",
        "notes",
    ]
    for field in scalar_fields:
        val = getattr(payload, field)
        if val is not None:
            setattr(supplier, field, val.strip() or None if field != "supplier_name" and field != "country" else val.strip())

    if "email" in payload.model_fields_set:
        supplier.email = str(payload.email) if payload.email else None

    if payload.supplied_products is not None:
        supplier.supplier_products.clear()
        db.flush()
        for link in payload.supplied_products:
            if not db.scalar(select(Product).where(Product.id == link.product_id)):
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Supplied product not found.")
            supplier.supplier_products.append(
                SupplierProduct(
                    supplier_id=supplier.id,
                    product_id=link.product_id,
                    supplier_product_code=link.supplier_product_code,
                    last_purchase_price=link.last_purchase_price,
                    lead_time_days=link.lead_time_days,
                    is_preferred=link.is_preferred,
                )
            )

    supplier.updated_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        action="SUPPLIER_UPDATED",
        module_name="suppliers",
        record_type="supplier",
        record_id=str(supplier.id),
        description=f"Updated supplier '{supplier.supplier_name}' ({supplier.supplier_code}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(supplier)
    supplier = db.scalar(select(Supplier).where(Supplier.id == supplier.id))
    return _to_supplier_out(db, supplier)


@router.patch("/{supplier_id}/status", response_model=SupplierOut, summary="Activate or deactivate a supplier")
def update_supplier_status(
    supplier_id: uuid.UUID,
    payload: SupplierStatusUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("suppliers.deactivate")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    supplier = db.scalar(select(Supplier).where(Supplier.id == supplier_id))
    if supplier is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Supplier not found.")

    supplier.is_active = payload.is_active
    supplier.updated_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        action="SUPPLIER_ACTIVATED" if payload.is_active else "SUPPLIER_DEACTIVATED",
        module_name="suppliers",
        record_type="supplier",
        record_id=str(supplier.id),
        description=f"{'Activated' if payload.is_active else 'Deactivated'} supplier '{supplier.supplier_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(supplier)
    return _to_supplier_out(db, supplier)
