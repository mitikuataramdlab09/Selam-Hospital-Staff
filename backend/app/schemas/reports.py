from datetime import date
from decimal import Decimal
from typing import List, Optional
import uuid
from pydantic import BaseModel


class Phase2DashboardMetricsOut(BaseModel):
    total_active_products: int
    food_products_count: int
    drink_products_count: int
    supply_products_count: int
    active_suppliers_count: int
    total_inventory_value: Decimal
    low_stock_products_count: int
    near_expiry_batches_count: int
    expired_batches_count: int
    recent_goods_receipts: List[dict]
    recent_inventory_transactions: List[dict]
    stock_by_location: List[dict]


class InventoryValuationRow(BaseModel):
    product_id: uuid.UUID
    product_code: str
    product_name: str
    category_name: str
    product_type: str
    unit_abbreviation: str
    current_stock: Decimal
    weighted_avg_cost: Decimal
    selling_price: Decimal
    inventory_value: Decimal
    potential_retail_value: Decimal


class LowStockRow(BaseModel):
    product_id: uuid.UUID
    product_code: str
    product_name: str
    category_name: str
    unit_abbreviation: str
    current_stock: Decimal
    minimum_stock: Decimal
    deficit: Decimal


class ExpiryReportRow(BaseModel):
    batch_id: uuid.UUID
    product_id: uuid.UUID
    product_code: str
    product_name: str
    location_name: str
    batch_number: str
    quantity_remaining: Decimal
    unit_cost: Decimal
    batch_value: Decimal
    expiry_date: Optional[date] = None
    days_until_expiry: Optional[int] = None
    status: str
