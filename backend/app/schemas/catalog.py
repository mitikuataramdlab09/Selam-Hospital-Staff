from datetime import datetime
from decimal import Decimal
from typing import List, Literal, Optional
import uuid
from pydantic import BaseModel, Field, field_validator


ProductType = Literal["food", "drink", "supply", "other"]


class UnitCreate(BaseModel):
    unit_name: str = Field(..., min_length=1, max_length=80)
    unit_name_am: Optional[str] = Field(default=None, max_length=80)
    abbreviation: str = Field(..., min_length=1, max_length=24)
    base_unit_id: Optional[uuid.UUID] = None
    conversion_factor_to_base: Decimal = Field(default=Decimal("1.0"), gt=Decimal("0"))


class UnitOut(BaseModel):
    id: uuid.UUID
    unit_name: str
    unit_name_am: Optional[str] = None
    abbreviation: str
    base_unit_id: Optional[uuid.UUID] = None
    conversion_factor_to_base: Decimal
    is_active: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class CategoryCreate(BaseModel):
    category_name: str = Field(..., min_length=2, max_length=120)
    category_name_am: Optional[str] = Field(default=None, max_length=120)
    description: Optional[str] = Field(default=None, max_length=500)
    parent_category_id: Optional[uuid.UUID] = None
    is_active: bool = True


class CategoryUpdate(BaseModel):
    category_name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    category_name_am: Optional[str] = Field(default=None, max_length=120)
    description: Optional[str] = Field(default=None, max_length=500)
    parent_category_id: Optional[uuid.UUID] = None
    is_active: Optional[bool] = None


class CategoryOut(BaseModel):
    id: uuid.UUID
    category_name: str
    category_name_am: Optional[str] = None
    description: Optional[str] = None
    parent_category_id: Optional[uuid.UUID] = None
    parent_category_name: Optional[str] = None
    is_active: bool
    created_at: datetime
    updated_at: datetime


class ProductCreate(BaseModel):
    product_code: str = Field(..., min_length=1, max_length=64)
    barcode: Optional[str] = Field(default=None, max_length=128)
    product_name: str = Field(..., min_length=2, max_length=180)
    product_name_am: Optional[str] = Field(default=None, max_length=180)
    description: Optional[str] = Field(default=None, max_length=1000)
    description_am: Optional[str] = Field(default=None, max_length=1000)
    category_id: uuid.UUID
    product_type: ProductType
    menu_section: Optional[str] = Field(default=None, max_length=64)
    is_vegetarian: bool = False
    is_available_for_service: bool = True
    unit_id: uuid.UUID
    purchase_price: Decimal = Field(default=Decimal("0"), ge=Decimal("0"))
    selling_price: Decimal = Field(default=Decimal("0"), ge=Decimal("0"))
    minimum_stock: Decimal = Field(default=Decimal("0"), ge=Decimal("0"))
    maximum_stock: Optional[Decimal] = Field(default=None, ge=Decimal("0"))
    expiry_tracking_enabled: bool = False

    @field_validator("barcode", mode="before")
    @classmethod
    def empty_barcode_to_none(cls, v):
        if isinstance(v, str) and not v.strip():
            return None
        return v


class ProductUpdate(BaseModel):
    barcode: Optional[str] = Field(default=None, max_length=128)
    product_name: Optional[str] = Field(default=None, min_length=2, max_length=180)
    product_name_am: Optional[str] = Field(default=None, max_length=180)
    description: Optional[str] = Field(default=None, max_length=1000)
    description_am: Optional[str] = Field(default=None, max_length=1000)
    category_id: Optional[uuid.UUID] = None
    product_type: Optional[ProductType] = None
    menu_section: Optional[str] = Field(default=None, max_length=64)
    is_vegetarian: Optional[bool] = None
    is_available_for_service: Optional[bool] = None
    unit_id: Optional[uuid.UUID] = None
    purchase_price: Optional[Decimal] = Field(default=None, ge=Decimal("0"))
    selling_price: Optional[Decimal] = Field(default=None, ge=Decimal("0"))
    minimum_stock: Optional[Decimal] = Field(default=None, ge=Decimal("0"))
    maximum_stock: Optional[Decimal] = Field(default=None, ge=Decimal("0"))
    expiry_tracking_enabled: Optional[bool] = None

    @field_validator("barcode", mode="before")
    @classmethod
    def empty_barcode_to_none(cls, v):
        if isinstance(v, str) and not v.strip():
            return None
        return v


class ProductStatusUpdate(BaseModel):
    is_active: bool


class ProductOut(BaseModel):
    id: uuid.UUID
    product_code: str
    barcode: Optional[str] = None
    product_name: str
    product_name_am: Optional[str] = None
    description: Optional[str] = None
    description_am: Optional[str] = None
    category_id: uuid.UUID
    category_name: str
    product_type: str
    menu_section: Optional[str] = None
    is_vegetarian: bool
    is_available_for_service: bool
    unit_id: uuid.UUID
    unit_name: str
    unit_abbreviation: str
    purchase_price: Decimal
    selling_price: Decimal
    weighted_avg_cost: Decimal
    current_stock: Decimal
    minimum_stock: Decimal
    maximum_stock: Optional[Decimal] = None
    image_url: Optional[str] = None
    expiry_tracking_enabled: bool
    is_active: bool
    is_low_stock: bool
    has_recipe: bool
    created_at: datetime
    updated_at: datetime


class RecipeIngredientIn(BaseModel):
    ingredient_product_id: uuid.UUID
    quantity_required: Decimal = Field(..., gt=Decimal("0"))
    unit_id: uuid.UUID
    wastage_percentage: Decimal = Field(default=Decimal("0"), ge=Decimal("0"), lt=Decimal("100"))


class RecipeCreate(BaseModel):
    product_id: uuid.UUID
    recipe_name: str = Field(..., min_length=2, max_length=180)
    preparation_instructions: Optional[str] = Field(default=None, max_length=2000)
    yield_quantity: Decimal = Field(default=Decimal("1"), gt=Decimal("0"))
    yield_unit_id: uuid.UUID
    is_active: bool = True
    ingredients: List[RecipeIngredientIn] = Field(..., min_length=1)


class RecipeUpdate(BaseModel):
    recipe_name: Optional[str] = Field(default=None, min_length=2, max_length=180)
    preparation_instructions: Optional[str] = Field(default=None, max_length=2000)
    yield_quantity: Optional[Decimal] = Field(default=None, gt=Decimal("0"))
    yield_unit_id: Optional[uuid.UUID] = None
    is_active: Optional[bool] = None
    ingredients: Optional[List[RecipeIngredientIn]] = None


class RecipeIngredientOut(BaseModel):
    id: uuid.UUID
    ingredient_product_id: uuid.UUID
    ingredient_product_code: str
    ingredient_product_name: str
    quantity_required: Decimal
    unit_id: uuid.UUID
    unit_abbreviation: str
    wastage_percentage: Decimal
    effective_quantity: Decimal
    unit_purchase_cost: Decimal
    estimated_line_cost: Decimal


class RecipeOut(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    product_code: str
    product_name: str
    recipe_name: str
    preparation_instructions: Optional[str] = None
    yield_quantity: Decimal
    yield_unit_id: uuid.UUID
    yield_unit_abbreviation: str
    is_active: bool
    ingredients: List[RecipeIngredientOut]
    estimated_total_cost: Decimal
    estimated_unit_cost: Decimal
    created_at: datetime
    updated_at: datetime
