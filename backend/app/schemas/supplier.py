from datetime import datetime
from decimal import Decimal
from typing import List, Optional
import uuid
from pydantic import BaseModel, EmailStr, Field, field_validator


class SupplierProductLinkIn(BaseModel):
    product_id: uuid.UUID
    supplier_product_code: Optional[str] = Field(default=None, max_length=80)
    last_purchase_price: Decimal = Field(default=Decimal("0"), ge=Decimal("0"))
    lead_time_days: Optional[int] = Field(default=None, ge=0)
    is_preferred: bool = False


class SupplierProductOut(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    product_code: str
    product_name: str
    supplier_product_code: Optional[str] = None
    last_purchase_price: Decimal
    lead_time_days: Optional[int] = None
    is_preferred: bool


class SupplierCreate(BaseModel):
    supplier_code: str = Field(..., min_length=1, max_length=64)
    supplier_name: str = Field(..., min_length=2, max_length=200)
    supplier_name_am: Optional[str] = Field(default=None, max_length=200)
    contact_person: Optional[str] = Field(default=None, max_length=150)
    phone_number: Optional[str] = Field(default=None, max_length=40)
    alternative_phone: Optional[str] = Field(default=None, max_length=40)
    email: Optional[EmailStr] = None
    address: Optional[str] = Field(default=None, max_length=300)
    city: Optional[str] = Field(default=None, max_length=120)
    region: Optional[str] = Field(default=None, max_length=120)
    country: str = Field(default="Ethiopia", min_length=2, max_length=120)
    tin_number: Optional[str] = Field(default=None, max_length=80)
    business_license_number: Optional[str] = Field(default=None, max_length=80)
    bank_name: Optional[str] = Field(default=None, max_length=150)
    bank_account_number: Optional[str] = Field(default=None, max_length=80)
    payment_terms: Optional[str] = Field(default=None, max_length=120)
    notes: Optional[str] = Field(default=None, max_length=1000)
    supplied_products: List[SupplierProductLinkIn] = []

    @field_validator("email", mode="before")
    @classmethod
    def empty_email_to_none(cls, v):
        if isinstance(v, str) and not v.strip():
            return None
        return v


class SupplierUpdate(BaseModel):
    supplier_name: Optional[str] = Field(default=None, min_length=2, max_length=200)
    supplier_name_am: Optional[str] = Field(default=None, max_length=200)
    contact_person: Optional[str] = Field(default=None, max_length=150)
    phone_number: Optional[str] = Field(default=None, max_length=40)
    alternative_phone: Optional[str] = Field(default=None, max_length=40)
    email: Optional[EmailStr] = None
    address: Optional[str] = Field(default=None, max_length=300)
    city: Optional[str] = Field(default=None, max_length=120)
    region: Optional[str] = Field(default=None, max_length=120)
    country: Optional[str] = Field(default=None, min_length=2, max_length=120)
    tin_number: Optional[str] = Field(default=None, max_length=80)
    business_license_number: Optional[str] = Field(default=None, max_length=80)
    bank_name: Optional[str] = Field(default=None, max_length=150)
    bank_account_number: Optional[str] = Field(default=None, max_length=80)
    payment_terms: Optional[str] = Field(default=None, max_length=120)
    notes: Optional[str] = Field(default=None, max_length=1000)
    supplied_products: Optional[List[SupplierProductLinkIn]] = None

    @field_validator("email", mode="before")
    @classmethod
    def empty_email_to_none(cls, v):
        if isinstance(v, str) and not v.strip():
            return None
        return v


class SupplierStatusUpdate(BaseModel):
    is_active: bool


class SupplierOut(BaseModel):
    id: uuid.UUID
    supplier_code: str
    supplier_name: str
    supplier_name_am: Optional[str] = None
    contact_person: Optional[str] = None
    phone_number: Optional[str] = None
    alternative_phone: Optional[str] = None
    email: Optional[str] = None
    address: Optional[str] = None
    city: Optional[str] = None
    region: Optional[str] = None
    country: str
    tin_number: Optional[str] = None
    business_license_number: Optional[str] = None
    bank_name: Optional[str] = None
    bank_account_number: Optional[str] = None
    payment_terms: Optional[str] = None
    notes: Optional[str] = None
    is_active: bool
    supplied_products: List[SupplierProductOut] = []
    purchase_orders_count: int = 0
    total_purchased_amount: Decimal = Decimal("0")
    created_at: datetime
    updated_at: datetime
