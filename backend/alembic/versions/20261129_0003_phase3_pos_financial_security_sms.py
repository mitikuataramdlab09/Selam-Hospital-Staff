"""Phase 3 additive PostgreSQL schema: lockout columns, extended audit columns, POS, financial security, and SMS outbox.

Revision ID: 20261129_0003
Revises: 20261129_0002
Create Date: 2026-11-29 05:15:00+00:00
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "20261129_0003"
down_revision: Union[str, None] = "20261129_0002"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Additive columns on existing Phase 1 tables (preserving all existing rows)
    op.add_column("users", sa.Column("failed_login_attempts", sa.Integer(), nullable=False, server_default=sa.text("0")))
    op.add_column("users", sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True))

    op.add_column("audit_logs", sa.Column("user_role", sa.String(length=100), nullable=True))
    op.add_column("audit_logs", sa.Column("workstation", sa.String(length=120), nullable=True))
    op.add_column("audit_logs", sa.Column("transaction_id", sa.String(length=120), nullable=True))
    op.add_column("audit_logs", sa.Column("before_values", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.add_column("audit_logs", sa.Column("after_values", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.add_column("audit_logs", sa.Column("reason", sa.Text(), nullable=True))
    op.add_column("audit_logs", sa.Column("approval_record", sa.String(length=120), nullable=True))
    op.add_column("audit_logs", sa.Column("severity", sa.String(length=24), nullable=False, server_default="info"))
    op.create_index("ix_audit_logs_severity", "audit_logs", ["severity"], unique=False)

    op.create_table(
        "business_day_settings",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("business_day_start_time", sa.String(length=10), nullable=False, server_default="06:00"),
        sa.Column("daily_sales_target_etb", sa.Numeric(14, 2), nullable=False, server_default=sa.text("25000.00")),
        sa.Column("target_metric", sa.String(length=24), nullable=False, server_default="net"),
        sa.Column("milestone_percentages", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[50, 75, 100, 150]'::jsonb")),
        sa.Column("alert_frequency_mode", sa.String(length=32), nullable=False, server_default="once_per_milestone"),
        sa.Column("large_transaction_alert_etb", sa.Numeric(14, 2), nullable=False, server_default=sa.text("5000.00")),
        sa.Column("cash_discrepancy_threshold_etb", sa.Numeric(14, 2), nullable=False, server_default=sa.text("50.00")),
        sa.Column("sms_outage_alert_minutes", sa.Integer(), nullable=False, server_default=sa.text("10")),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )

    op.create_table(
        "discount_policies",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("policy_name", sa.String(length=120), nullable=False, server_default="Default Cafeteria Discount Policy"),
        sa.Column("max_discount_percent", sa.Numeric(6, 2), nullable=False, server_default=sa.text("10.00")),
        sa.Column("max_discount_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("200.00")),
        sa.Column("daily_discount_threshold", sa.Numeric(14, 2), nullable=False, server_default=sa.text("1000.00")),
        sa.Column("require_supervisor_approval", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("role_limits", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("cashier_limits", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("restricted_product_ids", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )

    op.create_table(
        "refund_policies",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("policy_name", sa.String(length=120), nullable=False, server_default="Default Cafeteria Refund Policy"),
        sa.Column("max_self_refund_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("require_supervisor_approval", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("max_refunds_per_shift_alert", sa.Integer(), nullable=False, server_default=sa.text("3")),
        sa.Column("allow_unlinked_refund", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )

    op.create_table(
        "cashier_shifts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("shift_number", sa.String(length=64), nullable=False),
        sa.Column("cashier_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("device_id", sa.String(length=120), nullable=True),
        sa.Column("business_date", sa.Date(), nullable=False),
        sa.Column("opened_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("opening_cash", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="open"),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.UniqueConstraint("shift_number", name="uq_cashier_shifts_number"),
    )
    op.create_index("ix_cashier_shifts_cashier_id", "cashier_shifts", ["cashier_id"], unique=False)
    op.create_index("ix_cashier_shifts_business_date", "cashier_shifts", ["business_date"], unique=False)
    op.create_index("ix_cashier_shifts_status", "cashier_shifts", ["status"], unique=False)

    op.create_table(
        "pos_sales",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("transaction_reference", sa.String(length=64), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("request_fingerprint", sa.String(length=128), nullable=False),
        sa.Column("shift_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("cashier_shifts.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("cashier_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("business_date", sa.Date(), nullable=False),
        sa.Column("device_id", sa.String(length=120), nullable=True),
        sa.Column("payment_method", sa.String(length=32), nullable=False, server_default="cash"),
        sa.Column("payment_status", sa.String(length=32), nullable=False, server_default="paid"),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="completed"),
        sa.Column("gross_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("discount_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("discount_percent", sa.Numeric(6, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("tax_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("net_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("refunded_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("discount_reason", sa.Text(), nullable=True),
        sa.Column("discount_approved_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("transaction_reference", name="uq_pos_sales_tx_ref"),
        sa.UniqueConstraint("idempotency_key", name="uq_pos_sales_idempotency"),
        sa.CheckConstraint("gross_amount >= 0", name="ck_pos_sales_gross_non_neg"),
        sa.CheckConstraint("discount_amount >= 0", name="ck_pos_sales_discount_non_neg"),
        sa.CheckConstraint("net_amount >= 0", name="ck_pos_sales_net_non_neg"),
        sa.CheckConstraint("refunded_amount >= 0", name="ck_pos_sales_refunded_non_neg"),
    )
    op.create_index("ix_pos_sales_cashier_id", "pos_sales", ["cashier_id"], unique=False)
    op.create_index("ix_pos_sales_shift_id", "pos_sales", ["shift_id"], unique=False)
    op.create_index("ix_pos_sales_business_date", "pos_sales", ["business_date"], unique=False)
    op.create_index("ix_pos_sales_fingerprint", "pos_sales", ["request_fingerprint"], unique=False)

    op.create_table(
        "pos_sale_items",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("sale_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("pos_sales.id", ondelete="CASCADE"), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("product_name", sa.String(length=180), nullable=False),
        sa.Column("quantity", sa.Numeric(14, 4), nullable=False),
        sa.Column("unit_price", sa.Numeric(14, 4), nullable=False),
        sa.Column("line_discount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("line_total", sa.Numeric(14, 2), nullable=False),
        sa.Column("unit_cost_snapshot", sa.Numeric(14, 4), nullable=False, server_default=sa.text("0.0000")),
    )

    op.create_table(
        "sale_cancellations",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("cancellation_number", sa.String(length=64), nullable=False),
        sa.Column("sale_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("pos_sales.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("transaction_reference", sa.String(length=64), nullable=False),
        sa.Column("cancellation_type", sa.String(length=48), nullable=False),
        sa.Column("classification", sa.String(length=48), nullable=False),
        sa.Column("original_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("cancelled_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("payment_already_collected", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("requested_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("approved_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("device_id", sa.String(length=120), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("cancellation_number", name="uq_sale_cancellations_number"),
    )
    op.create_index("ix_sale_cancellations_sale_id", "sale_cancellations", ["sale_id"], unique=False)
    op.create_index("ix_sale_cancellations_requested_by", "sale_cancellations", ["requested_by"], unique=False)
    op.create_index("ix_sale_cancellations_status", "sale_cancellations", ["status"], unique=False)

    op.create_table(
        "sale_refunds",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("refund_reference", sa.String(length=64), nullable=False),
        sa.Column("sale_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("pos_sales.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("refund_type", sa.String(length=24), nullable=False, server_default="partial"),
        sa.Column("refund_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("payment_method", sa.String(length=32), nullable=False, server_default="cash"),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("cashier_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("approved_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="pending"),
        sa.Column("is_suspicious", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("suspicion_notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("refund_reference", name="uq_sale_refunds_reference"),
    )
    op.create_index("ix_sale_refunds_sale_id", "sale_refunds", ["sale_id"], unique=False)
    op.create_index("ix_sale_refunds_cashier_id", "sale_refunds", ["cashier_id"], unique=False)
    op.create_index("ix_sale_refunds_status", "sale_refunds", ["status"], unique=False)

    op.create_table(
        "discount_events",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("sale_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("pos_sales.id", ondelete="SET NULL"), nullable=True),
        sa.Column("cashier_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("original_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("requested_discount_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("requested_discount_percent", sa.Numeric(6, 2), nullable=False),
        sa.Column("permitted_discount_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("final_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("approved_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("device_id", sa.String(length=120), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )
    op.create_index("ix_discount_events_cashier_id", "discount_events", ["cashier_id"], unique=False)

    op.create_table(
        "cash_reconciliations",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("reconciliation_number", sa.String(length=64), nullable=False),
        sa.Column("shift_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("cashier_shifts.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("cashier_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("opening_cash", sa.Numeric(14, 2), nullable=False),
        sa.Column("total_cash_sales", sa.Numeric(14, 2), nullable=False),
        sa.Column("cash_refunds", sa.Numeric(14, 2), nullable=False),
        sa.Column("authorized_cash_expenses", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("cash_transfers_out", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("cash_transfers_in", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("expected_cash", sa.Numeric(14, 2), nullable=False),
        sa.Column("actual_counted_cash", sa.Numeric(14, 2), nullable=False),
        sa.Column("cash_shortage", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("cash_overage", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("discrepancy_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("verified_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("reconciled_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("reconciliation_number", name="uq_cash_reconciliations_number"),
        sa.UniqueConstraint("shift_id", name="uq_cash_reconciliations_shift_id"),
    )
    op.create_index("ix_cash_reconciliations_cashier_id", "cash_reconciliations", ["cashier_id"], unique=False)

    op.create_table(
        "expenses",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("expense_number", sa.String(length=64), nullable=False),
        sa.Column("category", sa.String(length=80), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("payment_method", sa.String(length=32), nullable=False, server_default="cash"),
        sa.Column("shift_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("cashier_shifts.id", ondelete="SET NULL"), nullable=True),
        sa.Column("expense_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="approved"),
        sa.Column("recorded_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("approved_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("expense_number", name="uq_expenses_number"),
    )
    op.create_index("ix_expenses_expense_date", "expenses", ["expense_date"], unique=False)

    op.create_table(
        "duplicate_sale_logs",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("matched_sale_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("pos_sales.id", ondelete="SET NULL"), nullable=True),
        sa.Column("cashier_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("detection_type", sa.String(length=48), nullable=False),
        sa.Column("attempted_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("device_id", sa.String(length=120), nullable=True),
        sa.Column("review_status", sa.String(length=32), nullable=False, server_default="flagged_for_review"),
        sa.Column("reviewed_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )
    op.create_index("ix_duplicate_sale_logs_cashier", "duplicate_sale_logs", ["cashier_id"], unique=False)

    op.create_table(
        "financial_alerts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("alert_number", sa.String(length=64), nullable=False),
        sa.Column("category", sa.String(length=64), nullable=False),
        sa.Column("severity", sa.String(length=24), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("related_sale_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("pos_sales.id", ondelete="SET NULL"), nullable=True),
        sa.Column("related_user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("amount_etb", sa.Numeric(14, 2), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="open"),
        sa.Column("assigned_to", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("outcome", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("alert_number", name="uq_financial_alerts_number"),
    )
    op.create_index("ix_financial_alerts_status", "financial_alerts", ["status"], unique=False)
    op.create_index("ix_financial_alerts_severity", "financial_alerts", ["severity"], unique=False)
    op.create_index("ix_financial_alerts_category", "financial_alerts", ["category"], unique=False)
    op.create_index("ix_financial_alerts_created_at", "financial_alerts", ["created_at"], unique=False)

    op.create_table(
        "alert_investigations",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("alert_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("financial_alerts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("actor_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("action", sa.String(length=48), nullable=False),
        sa.Column("note", sa.Text(), nullable=False),
        sa.Column("previous_status", sa.String(length=32), nullable=True),
        sa.Column("new_status", sa.String(length=32), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )

    op.create_table(
        "sms_gateway_configs",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("provider_name", sa.String(length=64), nullable=False),
        sa.Column("is_primary", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("api_endpoint", sa.String(length=300), nullable=True),
        sa.Column("sender_id", sa.String(length=32), nullable=False, server_default="SELAM_CAFE"),
        sa.Column("supports_delivery_receipts", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("timeout_seconds", sa.Integer(), nullable=False, server_default=sa.text("10")),
        sa.Column("max_retries", sa.Integer(), nullable=False, server_default=sa.text("3")),
        sa.Column("backoff_base_seconds", sa.Integer(), nullable=False, server_default=sa.text("30")),
        sa.Column("health_status", sa.String(length=24), nullable=False, server_default="healthy"),
        sa.Column("consecutive_failures", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("last_checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("provider_name", name="uq_sms_gateway_configs_provider"),
    )

    op.create_table(
        "notification_rules",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("category", sa.String(length=64), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("severity", sa.String(length=24), nullable=False, server_default="high"),
        sa.Column("recipient_phones", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("threshold_value", sa.Numeric(14, 2), nullable=True),
        sa.Column("min_interval_seconds", sa.Integer(), nullable=False, server_default=sa.text("60")),
        sa.Column("max_retries", sa.Integer(), nullable=False, server_default=sa.text("3")),
        sa.Column("template_en", sa.Text(), nullable=False),
        sa.Column("template_am", sa.Text(), nullable=False),
        sa.Column("business_hours_only", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("escalation_phone", sa.String(length=40), nullable=True),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("category", name="uq_notification_rules_category"),
    )

    op.create_table(
        "sms_outbox",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("outbox_number", sa.String(length=64), nullable=False),
        sa.Column("event_key", sa.String(length=160), nullable=False),
        sa.Column("category", sa.String(length=64), nullable=False),
        sa.Column("alert_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("financial_alerts.id", ondelete="SET NULL"), nullable=True),
        sa.Column("recipient_phone", sa.String(length=40), nullable=False),
        sa.Column("language", sa.String(length=10), nullable=False, server_default="en"),
        sa.Column("message_body", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="QUEUED"),
        sa.Column("delivery_confirmed", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("provider_name", sa.String(length=64), nullable=True),
        sa.Column("provider_message_id", sa.String(length=128), nullable=True),
        sa.Column("retry_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("max_retries", sa.Integer(), nullable=False, server_default=sa.text("3")),
        sa.Column("next_retry_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("delivered_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("outbox_number", name="uq_sms_outbox_number"),
        sa.UniqueConstraint("event_key", name="uq_sms_outbox_event_key"),
    )
    op.create_index("ix_sms_outbox_status", "sms_outbox", ["status"], unique=False)
    op.create_index("ix_sms_outbox_category", "sms_outbox", ["category"], unique=False)
    op.create_index("ix_sms_outbox_created_at", "sms_outbox", ["created_at"], unique=False)

    op.create_table(
        "sms_delivery_attempts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("outbox_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("sms_outbox.id", ondelete="CASCADE"), nullable=False),
        sa.Column("attempt_number", sa.Integer(), nullable=False),
        sa.Column("provider_name", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("http_status", sa.Integer(), nullable=True),
        sa.Column("provider_message_id", sa.String(length=128), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("attempted_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )

    op.create_table(
        "sms_delivery_status_history",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("outbox_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("sms_outbox.id", ondelete="CASCADE"), nullable=False),
        sa.Column("callback_id", sa.String(length=128), nullable=True),
        sa.Column("previous_status", sa.String(length=24), nullable=True),
        sa.Column("new_status", sa.String(length=24), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("raw_note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("callback_id", name="uq_sms_delivery_history_callback"),
    )

    op.create_table(
        "sales_threshold_triggers",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("business_date", sa.Date(), nullable=False),
        sa.Column("milestone_label", sa.String(length=64), nullable=False),
        sa.Column("threshold_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("actual_sales_amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("triggered_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("business_date", "milestone_label", name="uq_sales_threshold_date_milestone"),
    )


def downgrade() -> None:
    op.drop_table("sales_threshold_triggers")
    op.drop_table("sms_delivery_status_history")
    op.drop_table("sms_delivery_attempts")
    op.drop_table("sms_outbox")
    op.drop_table("notification_rules")
    op.drop_table("sms_gateway_configs")
    op.drop_table("alert_investigations")
    op.drop_table("financial_alerts")
    op.drop_table("duplicate_sale_logs")
    op.drop_table("expenses")
    op.drop_table("cash_reconciliations")
    op.drop_table("discount_events")
    op.drop_table("sale_refunds")
    op.drop_table("sale_cancellations")
    op.drop_table("pos_sale_items")
    op.drop_table("pos_sales")
    op.drop_table("cashier_shifts")
    op.drop_table("refund_policies")
    op.drop_table("discount_policies")
    op.drop_table("business_day_settings")
    op.drop_index("ix_audit_logs_severity", table_name="audit_logs")
    op.drop_column("audit_logs", "severity")
    op.drop_column("audit_logs", "approval_record")
    op.drop_column("audit_logs", "reason")
    op.drop_column("audit_logs", "after_values")
    op.drop_column("audit_logs", "before_values")
    op.drop_column("audit_logs", "transaction_id")
    op.drop_column("audit_logs", "workstation")
    op.drop_column("audit_logs", "user_role")
    op.drop_column("users", "locked_until")
    op.drop_column("users", "failed_login_attempts")
