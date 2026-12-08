"""Phase 2 additive PostgreSQL schema: catalog, recipes, suppliers, purchasing, inventory.

Revision ID: 20261129_0002
Revises: 20261129_0001
Create Date: 2026-11-29 04:50:00+00:00
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "20261129_0002"
down_revision: Union[str, None] = "20261129_0001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "units_of_measure",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("unit_name", sa.String(length=80), nullable=False),
        sa.Column("unit_name_am", sa.String(length=80), nullable=True),
        sa.Column("abbreviation", sa.String(length=24), nullable=False),
        sa.Column("base_unit_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("units_of_measure.id", ondelete="SET NULL"), nullable=True),
        sa.Column("conversion_factor_to_base", sa.Numeric(14, 6), nullable=False, server_default=sa.text("1.0")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("unit_name", name="uq_units_of_measure_name"),
    )

    op.create_table(
        "product_categories",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("category_name", sa.String(length=120), nullable=False),
        sa.Column("category_name_am", sa.String(length=120), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("parent_category_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("product_categories.id", ondelete="SET NULL"), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("category_name", name="uq_product_categories_name"),
    )
    op.create_index("ix_product_categories_parent", "product_categories", ["parent_category_id"], unique=False)

    op.create_table(
        "products",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("product_code", sa.String(length=64), nullable=False),
        sa.Column("barcode", sa.String(length=128), nullable=True),
        sa.Column("product_name", sa.String(length=180), nullable=False),
        sa.Column("product_name_am", sa.String(length=180), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("description_am", sa.Text(), nullable=True),
        sa.Column("category_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("product_categories.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("product_type", sa.String(length=32), nullable=False),
        sa.Column("menu_section", sa.String(length=64), nullable=True),
        sa.Column("is_vegetarian", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_available_for_service", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("unit_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("units_of_measure.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("purchase_price", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("selling_price", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("weighted_avg_cost", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("current_stock", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("minimum_stock", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("maximum_stock", sa.Numeric(14, 4), nullable=True),
        sa.Column("image_url", sa.Text(), nullable=True),
        sa.Column("expiry_tracking_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.UniqueConstraint("product_code", name="uq_products_product_code"),
        sa.UniqueConstraint("barcode", name="uq_products_barcode"),
        sa.CheckConstraint("purchase_price >= 0", name="ck_products_purchase_price_non_negative"),
        sa.CheckConstraint("selling_price >= 0", name="ck_products_selling_price_non_negative"),
        sa.CheckConstraint("minimum_stock >= 0", name="ck_products_min_stock_non_negative"),
    )
    op.create_index("ix_products_code", "products", ["product_code"], unique=True)
    op.create_index("ix_products_barcode", "products", ["barcode"], unique=True)
    op.create_index("ix_products_category_id", "products", ["category_id"], unique=False)
    op.create_index("ix_products_type", "products", ["product_type"], unique=False)

    op.create_table(
        "product_recipes",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="CASCADE"), nullable=False),
        sa.Column("recipe_name", sa.String(length=180), nullable=False),
        sa.Column("preparation_instructions", sa.Text(), nullable=True),
        sa.Column("yield_quantity", sa.Numeric(14, 4), nullable=False, server_default=sa.text("1")),
        sa.Column("yield_unit_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("units_of_measure.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("product_id", name="uq_product_recipes_product_id"),
        sa.CheckConstraint("yield_quantity > 0", name="ck_product_recipes_yield_positive"),
    )

    op.create_table(
        "recipe_ingredients",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("recipe_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("product_recipes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("ingredient_product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("quantity_required", sa.Numeric(14, 4), nullable=False),
        sa.Column("unit_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("units_of_measure.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("wastage_percentage", sa.Numeric(6, 2), nullable=False, server_default=sa.text("0")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("recipe_id", "ingredient_product_id", name="uq_recipe_ingredient_unique"),
        sa.CheckConstraint("quantity_required > 0", name="ck_recipe_ingredients_qty_positive"),
        sa.CheckConstraint("wastage_percentage >= 0 AND wastage_percentage < 100", name="ck_recipe_ingredients_wastage_range"),
    )

    op.create_table(
        "suppliers",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("supplier_code", sa.String(length=64), nullable=False),
        sa.Column("supplier_name", sa.String(length=200), nullable=False),
        sa.Column("supplier_name_am", sa.String(length=200), nullable=True),
        sa.Column("contact_person", sa.String(length=150), nullable=True),
        sa.Column("phone_number", sa.String(length=40), nullable=True),
        sa.Column("alternative_phone", sa.String(length=40), nullable=True),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("address", sa.String(length=300), nullable=True),
        sa.Column("city", sa.String(length=120), nullable=True),
        sa.Column("region", sa.String(length=120), nullable=True),
        sa.Column("country", sa.String(length=120), nullable=False, server_default="Ethiopia"),
        sa.Column("tin_number", sa.String(length=80), nullable=True),
        sa.Column("business_license_number", sa.String(length=80), nullable=True),
        sa.Column("bank_name", sa.String(length=150), nullable=True),
        sa.Column("bank_account_number", sa.String(length=80), nullable=True),
        sa.Column("payment_terms", sa.String(length=120), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.UniqueConstraint("supplier_code", name="uq_suppliers_supplier_code"),
    )
    op.create_index("ix_suppliers_code", "suppliers", ["supplier_code"], unique=True)
    op.create_index("ix_suppliers_name", "suppliers", ["supplier_name"], unique=False)

    op.create_table(
        "supplier_products",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("supplier_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="CASCADE"), nullable=False),
        sa.Column("supplier_product_code", sa.String(length=80), nullable=True),
        sa.Column("last_purchase_price", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("lead_time_days", sa.Integer(), nullable=True),
        sa.Column("is_preferred", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("supplier_id", "product_id", name="uq_supplier_products_pair"),
    )

    op.create_table(
        "inventory_locations",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("location_name", sa.String(length=120), nullable=False),
        sa.Column("location_name_am", sa.String(length=120), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("location_name", name="uq_inventory_locations_name"),
    )

    op.create_table(
        "purchase_orders",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("purchase_order_number", sa.String(length=64), nullable=False),
        sa.Column("supplier_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("suppliers.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("order_date", sa.Date(), nullable=False),
        sa.Column("expected_delivery_date", sa.Date(), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="draft"),
        sa.Column("tax_rate_percent", sa.Numeric(6, 2), nullable=False, server_default=sa.text("0")),
        sa.Column("tax_basis_note", sa.String(length=255), nullable=True),
        sa.Column("subtotal", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("discount_amount", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("tax_amount", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("total_amount", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("approved_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("purchase_order_number", name="uq_purchase_orders_number"),
    )
    op.create_index("ix_purchase_orders_supplier_id", "purchase_orders", ["supplier_id"], unique=False)
    op.create_index("ix_purchase_orders_status", "purchase_orders", ["status"], unique=False)

    op.create_table(
        "purchase_order_items",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("purchase_order_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("purchase_orders.id", ondelete="CASCADE"), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("ordered_quantity", sa.Numeric(14, 4), nullable=False),
        sa.Column("received_quantity", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("unit_cost", sa.Numeric(14, 4), nullable=False),
        sa.Column("discount_amount", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("tax_amount", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("line_total", sa.Numeric(14, 4), nullable=False),
        sa.Column("unit_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("units_of_measure.id", ondelete="RESTRICT"), nullable=False),
        sa.CheckConstraint("ordered_quantity > 0", name="ck_po_items_ordered_positive"),
        sa.CheckConstraint("received_quantity >= 0", name="ck_po_items_received_non_negative"),
        sa.CheckConstraint("unit_cost >= 0", name="ck_po_items_unit_cost_non_negative"),
    )

    op.create_table(
        "goods_receipts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("goods_receipt_number", sa.String(length=64), nullable=False),
        sa.Column("purchase_order_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("purchase_orders.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("supplier_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("suppliers.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("inventory_location_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("inventory_locations.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="draft"),
        sa.Column("received_date", sa.Date(), nullable=False),
        sa.Column("received_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("confirmed_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("delivery_note_number", sa.String(length=120), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("client_transaction_id", sa.String(length=128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("goods_receipt_number", name="uq_goods_receipts_number"),
        sa.UniqueConstraint("client_transaction_id", name="uq_goods_receipts_client_tx"),
    )

    op.create_table(
        "goods_receipt_items",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("goods_receipt_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("goods_receipts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("purchase_order_item_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("purchase_order_items.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("received_quantity", sa.Numeric(14, 4), nullable=False),
        sa.Column("accepted_quantity", sa.Numeric(14, 4), nullable=False),
        sa.Column("rejected_quantity", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("unit_cost", sa.Numeric(14, 4), nullable=False),
        sa.Column("batch_number", sa.String(length=80), nullable=True),
        sa.Column("manufacturing_date", sa.Date(), nullable=True),
        sa.Column("expiry_date", sa.Date(), nullable=True),
        sa.Column("unit_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("units_of_measure.id", ondelete="RESTRICT"), nullable=False),
        sa.CheckConstraint("received_quantity > 0", name="ck_gr_items_received_positive"),
        sa.CheckConstraint("accepted_quantity >= 0 AND rejected_quantity >= 0", name="ck_gr_items_acc_rej_non_neg"),
    )

    op.create_table(
        "inventory_location_balances",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="CASCADE"), nullable=False),
        sa.Column("inventory_location_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("inventory_locations.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("quantity", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("product_id", "inventory_location_id", name="uq_inv_loc_balance_prod_loc"),
    )

    op.create_table(
        "inventory_batches",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("inventory_location_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("inventory_locations.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("batch_number", sa.String(length=80), nullable=False),
        sa.Column("quantity_received", sa.Numeric(14, 4), nullable=False),
        sa.Column("quantity_remaining", sa.Numeric(14, 4), nullable=False),
        sa.Column("unit_cost", sa.Numeric(14, 4), nullable=False),
        sa.Column("manufacturing_date", sa.Date(), nullable=True),
        sa.Column("expiry_date", sa.Date(), nullable=True),
        sa.Column("goods_receipt_item_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("goods_receipt_items.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )
    op.create_index("ix_inventory_batches_prod_loc", "inventory_batches", ["product_id", "inventory_location_id"], unique=False)
    op.create_index("ix_inventory_batches_expiry", "inventory_batches", ["expiry_date"], unique=False)

    op.create_table(
        "inventory_transactions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("transaction_number", sa.String(length=64), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("inventory_location_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("inventory_locations.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("transaction_type", sa.String(length=64), nullable=False),
        sa.Column("quantity", sa.Numeric(14, 4), nullable=False),
        sa.Column("unit_cost", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("total_cost", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0")),
        sa.Column("balance_after", sa.Numeric(14, 4), nullable=False),
        sa.Column("reference_type", sa.String(length=64), nullable=True),
        sa.Column("reference_id", sa.String(length=120), nullable=True),
        sa.Column("batch_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("inventory_batches.id", ondelete="SET NULL"), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("performed_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("device_id", sa.String(length=120), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("client_transaction_id", sa.String(length=128), nullable=True),
        sa.UniqueConstraint("transaction_number", name="uq_inv_transactions_number"),
        sa.UniqueConstraint("client_transaction_id", name="uq_inv_transactions_client_tx"),
    )
    op.create_index("ix_inv_transactions_prod_loc", "inventory_transactions", ["product_id", "inventory_location_id"], unique=False)
    op.create_index("ix_inv_transactions_created_at", "inventory_transactions", ["created_at"], unique=False)

    op.create_table(
        "inventory_transfers",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("transfer_number", sa.String(length=64), nullable=False),
        sa.Column("source_location_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("inventory_locations.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("destination_location_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("inventory_locations.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="draft"),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("requested_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("approved_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("completed_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("client_transaction_id", sa.String(length=128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("transfer_number", name="uq_inv_transfers_number"),
        sa.UniqueConstraint("client_transaction_id", name="uq_inv_transfers_client_tx"),
    )

    op.create_table(
        "inventory_transfer_items",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("transfer_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("inventory_transfers.id", ondelete="CASCADE"), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("quantity", sa.Numeric(14, 4), nullable=False),
        sa.Column("unit_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("units_of_measure.id", ondelete="RESTRICT"), nullable=False),
        sa.CheckConstraint("quantity > 0", name="ck_inv_transfer_items_qty_positive"),
    )

    op.create_table(
        "stock_counts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("count_number", sa.String(length=64), nullable=False),
        sa.Column("inventory_location_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("inventory_locations.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="draft"),
        sa.Column("count_date", sa.Date(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("counted_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("reviewed_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("approved_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("count_number", name="uq_stock_counts_number"),
    )

    op.create_table(
        "stock_count_items",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("stock_count_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("stock_counts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("system_quantity", sa.Numeric(14, 4), nullable=False),
        sa.Column("counted_quantity", sa.Numeric(14, 4), nullable=False),
        sa.Column("variance_quantity", sa.Numeric(14, 4), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("stock_count_items")
    op.drop_table("stock_counts")
    op.drop_table("inventory_transfer_items")
    op.drop_table("inventory_transfers")
    op.drop_table("inventory_transactions")
    op.drop_table("inventory_batches")
    op.drop_table("inventory_location_balances")
    op.drop_table("goods_receipt_items")
    op.drop_table("goods_receipts")
    op.drop_table("purchase_order_items")
    op.drop_table("purchase_orders")
    op.drop_table("inventory_locations")
    op.drop_table("supplier_products")
    op.drop_table("suppliers")
    op.drop_table("recipe_ingredients")
    op.drop_table("product_recipes")
    op.drop_table("products")
    op.drop_table("product_categories")
    op.drop_table("units_of_measure")
