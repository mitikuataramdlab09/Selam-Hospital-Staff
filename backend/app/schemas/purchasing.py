from datetime import date, datetime
from decimal import Decimal
from typing import List, Optional
import uuid
from pydantic import BaseModel, Field


class PurchaseOrderItemIn(BaseModel):
    product_id: uuid.UUID
    ordered_quantity: Decimal = Field(..., gt=Decimal("0"))
    unit_cost: Decimal = Field(..., ge=Decimal("0"))
    discount_amount: Decimal = Field(default=Decimal("0"), ge=Decimal("0"))
    unit_id: uuid.UUID


class PurchaseOrderCreate(BaseModel):
    supplier_id: uuid.UUID
    order_date: date
    expected_delivery_date: Optional[date] = None
    tax_rate_percent: Decimal = Field(default=Decimal("0"), ge=Decimal("0"), le=Decimal("100"))
    tax_basis_note: Optional[str] = Field(default=None, max_length=255)
    notes: Optional[str] = Field(default=None, max_length=1000)
    items: List[PurchaseOrderItemIn] = Field(..., min_length=1)


class PurchaseOrderUpdate(BaseModel):
    supplier_id: Optional[uuid.UUID] = None
    order_date: Optional[date] = None
    expected_delivery_date: Optional[date] = None
    tax_rate_percent: Optional[Decimal] = Field(default=None, ge=Decimal("0"), le=Decimal("100"))
    tax_basis_note: Optional[str] = Field(default=None, max_length=255)
    notes: Optional[str] = Field(default=None, max_length=1000)
    items: Optional[List[PurchaseOrderItemIn]] = None


class PurchaseOrderItemOut(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    product_code: str
    product_name: str
    ordered_quantity: Decimal
    received_quantity: Decimal
    remaining_quantity: Decimal
    unit_cost: Decimal
    discount_amount: Decimal
    tax_amount: Decimal
    line_total: Decimal
    unit_id: uuid.UUID
    unit_abbreviation: str


class PurchaseOrderOut(BaseModel):
    id: uuid.UUID
    purchase_order_number: str
    supplier_id: uuid.UUID
    supplier_name: str
    order_date: date
    expected_delivery_date: Optional[date] = None
    status: str
    tax_rate_percent: Decimal
    tax_basis_note: Optional[str] = None
    subtotal: Decimal
    discount_amount: Decimal
    tax_amount: Decimal
    total_amount: Decimal
    notes: Optional[str] = None
    created_by: uuid.UUID
    approved_by: Optional[uuid.UUID] = None
    items: List[PurchaseOrderItemOut]
    created_at: datetime
    updated_at: datetime


class GoodsReceiptItemIn(BaseModel):
    purchase_order_item_id: Optional[uuid.UUID] = None
    product_id: uuid.UUID
    received_quantity: Decimal = Field(..., gt=Decimal("0"))
    accepted_quantity: Decimal = Field(..., ge=Decimal("0"))
    rejected_quantity: Decimal = Field(default=Decimal("0"), ge=Decimal("0"))
    unit_cost: Decimal = Field(..., ge=Decimal("0"))
    batch_number: Optional[str] = Field(default=None, max_length=80)
    manufacturing_date: Optional[date] = None
    expiry_date: Optional[date] = None
    unit_id: uuid.UUID


class GoodsReceiptCreate(BaseModel):
    purchase_order_id: uuid.UUID
    inventory_location_id: uuid.UUID
    received_date: date
    delivery_note_number: Optional[str] = Field(default=None, max_length=120)
    notes: Optional[str] = Field(default=None, max_length=1000)
    client_transaction_id: Optional[str] = Field(default=None, max_length=128)
    allow_over_receipt_exception: bool = False
    items: List[GoodsReceiptItemIn] = Field(..., min_length=1)


class GoodsReceiptItemOut(BaseModel):
    id: uuid.UUID
    purchase_order_item_id: Optional[uuid.UUID] = None
    product_id: uuid.UUID
    product_code: str
    product_name: str
    received_quantity: Decimal
    accepted_quantity: Decimal
    rejected_quantity: Decimal
    unit_cost: Decimal
    batch_number: Optional[str] = None
    manufacturing_date: Optional[date] = None
    expiry_date: Optional[date] = None
    unit_id: uuid.UUID
    unit_abbreviation: str


class GoodsReceiptOut(BaseModel):
    id: uuid.UUID
    goods_receipt_number: str
    purchase_order_id: uuid.UUID
    purchase_order_number: str
    supplier_id: uuid.UUID
    supplier_name: str
    inventory_location_id: uuid.UUID
    location_name: str
    status: str
    received_date: date
    received_by: uuid.UUID
    confirmed_by: Optional[uuid.UUID] = None
    confirmed_at: Optional[datetime] = None
    delivery_note_number: Optional[str] = None
    notes: Optional[str] = None
    client_transaction_id: Optional[str] = None
    items: List[GoodsReceiptItemOut]
    created_at: datetime
