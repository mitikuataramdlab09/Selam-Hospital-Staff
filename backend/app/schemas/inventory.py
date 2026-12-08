from datetime import date, datetime
from decimal import Decimal
from typing import List, Literal, Optional
import uuid
from pydantic import BaseModel, Field


AdjustmentType = Literal[
    "Opening Balance",
    "Stock Adjustment Increase",
    "Stock Adjustment Decrease",
    "Damaged Stock",
    "Expired Stock",
    "Wastage",
    "Return to Supplier",
]


class InventoryLocationCreate(BaseModel):
    location_name: str = Field(..., min_length=2, max_length=120)
    location_name_am: Optional[str] = Field(default=None, max_length=120)
    description: Optional[str] = Field(default=None, max_length=500)


class InventoryLocationOut(BaseModel):
    id: uuid.UUID
    location_name: str
    location_name_am: Optional[str] = None
    description: Optional[str] = None
    is_active: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class InventoryBalanceOut(BaseModel):
    product_id: uuid.UUID
    product_code: str
    product_name: str
    product_type: str
    unit_abbreviation: str
    inventory_location_id: uuid.UUID
    location_name: str
    quantity: Decimal
    weighted_avg_cost: Decimal
    total_value: Decimal
    minimum_stock: Decimal
    is_low_stock: bool
    updated_at: datetime


class InventoryBatchOut(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    product_code: str
    product_name: str
    inventory_location_id: uuid.UUID
    location_name: str
    batch_number: str
    quantity_received: Decimal
    quantity_remaining: Decimal
    unit_cost: Decimal
    manufacturing_date: Optional[date] = None
    expiry_date: Optional[date] = None
    expiry_status: str
    created_at: datetime


class InventoryTransactionOut(BaseModel):
    id: uuid.UUID
    transaction_number: str
    product_id: uuid.UUID
    product_code: str
    product_name: str
    inventory_location_id: uuid.UUID
    location_name: str
    transaction_type: str
    quantity: Decimal
    unit_cost: Decimal
    total_cost: Decimal
    balance_after: Decimal
    reference_type: Optional[str] = None
    reference_id: Optional[str] = None
    batch_id: Optional[uuid.UUID] = None
    notes: Optional[str] = None
    performed_by: uuid.UUID
    performed_by_name: str
    device_id: Optional[str] = None
    client_transaction_id: Optional[str] = None
    created_at: datetime


class StockIssueRequest(BaseModel):
    product_id: uuid.UUID
    inventory_location_id: uuid.UUID
    quantity: Decimal = Field(..., gt=Decimal("0"))
    reference_type: Optional[str] = Field(default="kitchen_issue", max_length=64)
    reference_id: Optional[str] = Field(default=None, max_length=120)
    notes: Optional[str] = Field(default=None, max_length=500)
    device_id: Optional[str] = Field(default=None, max_length=120)
    client_transaction_id: Optional[str] = Field(default=None, max_length=128)


class StockAdjustmentRequest(BaseModel):
    product_id: uuid.UUID
    inventory_location_id: uuid.UUID
    adjustment_type: AdjustmentType
    quantity: Decimal = Field(..., gt=Decimal("0"))
    unit_cost: Optional[Decimal] = Field(default=None, ge=Decimal("0"))
    batch_number: Optional[str] = Field(default=None, max_length=80)
    expiry_date: Optional[date] = None
    notes: str = Field(..., min_length=3, max_length=500)
    device_id: Optional[str] = Field(default=None, max_length=120)
    client_transaction_id: Optional[str] = Field(default=None, max_length=128)


class TransferItemIn(BaseModel):
    product_id: uuid.UUID
    quantity: Decimal = Field(..., gt=Decimal("0"))
    unit_id: uuid.UUID


class TransferCreate(BaseModel):
    source_location_id: uuid.UUID
    destination_location_id: uuid.UUID
    notes: Optional[str] = Field(default=None, max_length=500)
    client_transaction_id: Optional[str] = Field(default=None, max_length=128)
    items: List[TransferItemIn] = Field(..., min_length=1)


class TransferItemOut(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    product_code: str
    product_name: str
    quantity: Decimal
    unit_id: uuid.UUID
    unit_abbreviation: str


class TransferOut(BaseModel):
    id: uuid.UUID
    transfer_number: str
    source_location_id: uuid.UUID
    source_location_name: str
    destination_location_id: uuid.UUID
    destination_location_name: str
    status: str
    notes: Optional[str] = None
    requested_by: uuid.UUID
    approved_by: Optional[uuid.UUID] = None
    completed_by: Optional[uuid.UUID] = None
    items: List[TransferItemOut]
    created_at: datetime
    updated_at: datetime


class StockCountItemIn(BaseModel):
    product_id: uuid.UUID
    counted_quantity: Decimal = Field(..., ge=Decimal("0"))
    notes: Optional[str] = Field(default=None, max_length=500)


class StockCountCreate(BaseModel):
    inventory_location_id: uuid.UUID
    count_date: date
    notes: Optional[str] = Field(default=None, max_length=500)
    items: List[StockCountItemIn] = Field(..., min_length=1)


class StockCountItemOut(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    product_code: str
    product_name: str
    system_quantity: Decimal
    counted_quantity: Decimal
    variance_quantity: Decimal
    notes: Optional[str] = None


class StockCountOut(BaseModel):
    id: uuid.UUID
    count_number: str
    inventory_location_id: uuid.UUID
    location_name: str
    status: str
    count_date: date
    notes: Optional[str] = None
    counted_by: uuid.UUID
    reviewed_by: Optional[uuid.UUID] = None
    approved_by: Optional[uuid.UUID] = None
    items: List[StockCountItemOut]
    created_at: datetime
    updated_at: datetime
