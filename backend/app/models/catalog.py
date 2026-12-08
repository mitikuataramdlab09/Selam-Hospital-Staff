from datetime import datetime, timezone
from decimal import Decimal
import uuid

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, Numeric, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class UnitOfMeasure(Base):
    __tablename__ = "units_of_measure"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    unit_name: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    unit_name_am: Mapped[str | None] = mapped_column(String(80), nullable=True)
    abbreviation: Mapped[str] = mapped_column(String(24), nullable=False)
    base_unit_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("units_of_measure.id", ondelete="SET NULL"), nullable=True
    )
    conversion_factor_to_base: Mapped[Decimal] = mapped_column(
        Numeric(14, 6), default=Decimal("1.000000"), nullable=False
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False
    )

    base_unit: Mapped["UnitOfMeasure | None"] = relationship("UnitOfMeasure", remote_side=[id], lazy="selectin")


class ProductCategory(Base):
    __tablename__ = "product_categories"
    __table_args__ = (Index("ix_product_categories_parent", "parent_category_id"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    category_name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    category_name_am: Mapped[str | None] = mapped_column(String(120), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    parent_category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("product_categories.id", ondelete="SET NULL"), nullable=True
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False
    )

    parent_category: Mapped["ProductCategory | None"] = relationship(
        "ProductCategory", remote_side=[id], lazy="selectin"
    )


class Product(Base):
    __tablename__ = "products"
    __table_args__ = (
        CheckConstraint("purchase_price >= 0", name="ck_products_purchase_price_non_negative"),
        CheckConstraint("selling_price >= 0", name="ck_products_selling_price_non_negative"),
        CheckConstraint("minimum_stock >= 0", name="ck_products_min_stock_non_negative"),
        Index("ix_products_category_id", "category_id"),
        Index("ix_products_type", "product_type"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    product_code: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    barcode: Mapped[str | None] = mapped_column(String(128), unique=True, nullable=True, index=True)
    product_name: Mapped[str] = mapped_column(String(180), nullable=False)
    product_name_am: Mapped[str | None] = mapped_column(String(180), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    description_am: Mapped[str | None] = mapped_column(Text, nullable=True)
    category_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("product_categories.id", ondelete="RESTRICT"), nullable=False
    )
    product_type: Mapped[str] = mapped_column(String(32), nullable=False)  # food, drink, supply, other
    menu_section: Mapped[str | None] = mapped_column(String(64), nullable=True)  # breakfast, lunch, dinner, coffee_tea, snacks_bakery, beverage
    is_vegetarian: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_available_for_service: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    unit_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("units_of_measure.id", ondelete="RESTRICT"), nullable=False
    )
    purchase_price: Mapped[Decimal] = mapped_column(Numeric(14, 4), default=Decimal("0"), nullable=False)
    selling_price: Mapped[Decimal] = mapped_column(Numeric(14, 4), default=Decimal("0"), nullable=False)
    weighted_avg_cost: Mapped[Decimal] = mapped_column(Numeric(14, 4), default=Decimal("0"), nullable=False)
    current_stock: Mapped[Decimal] = mapped_column(Numeric(14, 4), default=Decimal("0"), nullable=False)
    minimum_stock: Mapped[Decimal] = mapped_column(Numeric(14, 4), default=Decimal("0"), nullable=False)
    maximum_stock: Mapped[Decimal | None] = mapped_column(Numeric(14, 4), nullable=True)
    image_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    expiry_tracking_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    category: Mapped["ProductCategory"] = relationship("ProductCategory", lazy="selectin")
    unit: Mapped["UnitOfMeasure"] = relationship("UnitOfMeasure", lazy="selectin")
    recipe: Mapped["ProductRecipe | None"] = relationship(
        "ProductRecipe", back_populates="product", uselist=False, lazy="selectin"
    )


class ProductRecipe(Base):
    __tablename__ = "product_recipes"
    __table_args__ = (
        UniqueConstraint("product_id", name="uq_product_recipes_product_id"),
        CheckConstraint("yield_quantity > 0", name="ck_product_recipes_yield_positive"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    product_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("products.id", ondelete="CASCADE"), nullable=False
    )
    recipe_name: Mapped[str] = mapped_column(String(180), nullable=False)
    preparation_instructions: Mapped[str | None] = mapped_column(Text, nullable=True)
    yield_quantity: Mapped[Decimal] = mapped_column(Numeric(14, 4), default=Decimal("1"), nullable=False)
    yield_unit_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("units_of_measure.id", ondelete="RESTRICT"), nullable=False
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False
    )

    product: Mapped["Product"] = relationship("Product", back_populates="recipe")
    yield_unit: Mapped["UnitOfMeasure"] = relationship("UnitOfMeasure", lazy="selectin")
    ingredients: Mapped[list["RecipeIngredient"]] = relationship(
        "RecipeIngredient", back_populates="recipe", cascade="all, delete-orphan", lazy="selectin"
    )


class RecipeIngredient(Base):
    __tablename__ = "recipe_ingredients"
    __table_args__ = (
        UniqueConstraint("recipe_id", "ingredient_product_id", name="uq_recipe_ingredient_unique"),
        CheckConstraint("quantity_required > 0", name="ck_recipe_ingredients_qty_positive"),
        CheckConstraint("wastage_percentage >= 0 AND wastage_percentage < 100", name="ck_recipe_ingredients_wastage_range"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    recipe_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("product_recipes.id", ondelete="CASCADE"), nullable=False
    )
    ingredient_product_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("products.id", ondelete="RESTRICT"), nullable=False
    )
    quantity_required: Mapped[Decimal] = mapped_column(Numeric(14, 4), nullable=False)
    unit_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("units_of_measure.id", ondelete="RESTRICT"), nullable=False
    )
    wastage_percentage: Mapped[Decimal] = mapped_column(Numeric(6, 2), default=Decimal("0"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)

    recipe: Mapped["ProductRecipe"] = relationship("ProductRecipe", back_populates="ingredients")
    ingredient_product: Mapped["Product"] = relationship("Product", lazy="selectin")
    unit: Mapped["UnitOfMeasure"] = relationship("UnitOfMeasure", lazy="selectin")
