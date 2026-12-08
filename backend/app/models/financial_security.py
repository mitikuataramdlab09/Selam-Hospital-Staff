from datetime import date, datetime, timezone
from decimal import Decimal
import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class BusinessDaySetting(Base):
    __tablename__ = "business_day_settings"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    business_day_start_time: Mapped[str] = mapped_column(String(10), default="06:00", nullable=False)
    daily_sales_target_etb: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("25000.00"), nullable=False)
    target_metric: Mapped[str] = mapped_column(String(24), default="net", nullable=False)  # gross | net
    milestone_percentages: Mapped[list] = mapped_column(JSONB, default=lambda: [50, 75, 100, 150], nullable=False)
    alert_frequency_mode: Mapped[str] = mapped_column(String(32), default="once_per_milestone", nullable=False)
    large_transaction_alert_etb: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("5000.00"), nullable=False)
    cash_discrepancy_threshold_etb: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("50.00"), nullable=False)
    sms_outage_alert_minutes: Mapped[int] = mapped_column(Integer, default=10, nullable=False)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False)


class DiscountPolicy(Base):
    __tablename__ = "discount_policies"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    policy_name: Mapped[str] = mapped_column(String(120), default="Default Cafeteria Discount Policy", nullable=False)
    max_discount_percent: Mapped[Decimal] = mapped_column(Numeric(6, 2), default=Decimal("10.00"), nullable=False)
    max_discount_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("200.00"), nullable=False)
    daily_discount_threshold: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("1000.00"), nullable=False)
    require_supervisor_approval: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    role_limits: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    cashier_limits: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    restricted_product_ids: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False)


class RefundPolicy(Base):
    __tablename__ = "refund_policies"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    policy_name: Mapped[str] = mapped_column(String(120), default="Default Cafeteria Refund Policy", nullable=False)
    max_self_refund_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    require_supervisor_approval: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    max_refunds_per_shift_alert: Mapped[int] = mapped_column(Integer, default=3, nullable=False)
    allow_unlinked_refund: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False)


class CashierShift(Base):
    __tablename__ = "cashier_shifts"
    __table_args__ = (
        Index("ix_cashier_shifts_cashier_id", "cashier_id"),
        Index("ix_cashier_shifts_business_date", "business_date"),
        Index("ix_cashier_shifts_status", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    shift_number: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    cashier_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    device_id: Mapped[str | None] = mapped_column(String(120), nullable=True)
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    opened_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    opening_cash: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="open", nullable=False)  # open | closed | reconciled
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    cashier: Mapped["User"] = relationship("User", foreign_keys=[cashier_id], lazy="selectin")


class PosSale(Base):
    __tablename__ = "pos_sales"
    __table_args__ = (
        Index("ix_pos_sales_cashier_id", "cashier_id"),
        Index("ix_pos_sales_shift_id", "shift_id"),
        Index("ix_pos_sales_business_date", "business_date"),
        Index("ix_pos_sales_fingerprint", "request_fingerprint"),
        CheckConstraint("gross_amount >= 0", name="ck_pos_sales_gross_non_neg"),
        CheckConstraint("discount_amount >= 0", name="ck_pos_sales_discount_non_neg"),
        CheckConstraint("net_amount >= 0", name="ck_pos_sales_net_non_neg"),
        CheckConstraint("refunded_amount >= 0", name="ck_pos_sales_refunded_non_neg"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    transaction_reference: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    request_fingerprint: Mapped[str] = mapped_column(String(128), nullable=False)
    shift_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("cashier_shifts.id", ondelete="RESTRICT"), nullable=True)
    cashier_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    device_id: Mapped[str | None] = mapped_column(String(120), nullable=True)
    payment_method: Mapped[str] = mapped_column(String(32), default="cash", nullable=False)  # cash | card | digital | other
    payment_status: Mapped[str] = mapped_column(String(32), default="paid", nullable=False)  # paid | unpaid | partial_refund | refunded
    status: Mapped[str] = mapped_column(String(32), default="completed", nullable=False)  # completed | pending_void | voided | cancelled
    gross_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    discount_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    discount_percent: Mapped[Decimal] = mapped_column(Numeric(6, 2), default=Decimal("0.00"), nullable=False)
    tax_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    net_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    refunded_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    discount_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    discount_approved_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False)

    cashier: Mapped["User"] = relationship("User", foreign_keys=[cashier_id], lazy="selectin")
    items: Mapped[list["PosSaleItem"]] = relationship("PosSaleItem", back_populates="sale", cascade="all, delete-orphan", lazy="selectin")


class PosSaleItem(Base):
    __tablename__ = "pos_sale_items"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    sale_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("pos_sales.id", ondelete="CASCADE"), nullable=False)
    product_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("products.id", ondelete="RESTRICT"), nullable=False)
    product_name: Mapped[str] = mapped_column(String(180), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(Numeric(14, 4), nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(Numeric(14, 4), nullable=False)
    line_discount: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    line_total: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    unit_cost_snapshot: Mapped[Decimal] = mapped_column(Numeric(14, 4), default=Decimal("0.0000"), nullable=False)

    sale: Mapped["PosSale"] = relationship("PosSale", back_populates="items")


class SaleCancellation(Base):
    __tablename__ = "sale_cancellations"
    __table_args__ = (
        Index("ix_sale_cancellations_sale_id", "sale_id"),
        Index("ix_sale_cancellations_requested_by", "requested_by"),
        Index("ix_sale_cancellations_status", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    cancellation_number: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    sale_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("pos_sales.id", ondelete="RESTRICT"), nullable=False)
    transaction_reference: Mapped[str] = mapped_column(String(64), nullable=False)
    cancellation_type: Mapped[str] = mapped_column(String(48), nullable=False)  # void | order_cancellation | unauthorized_attempt
    classification: Mapped[str] = mapped_column(String(48), nullable=False)
    original_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    cancelled_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    payment_already_collected: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    requested_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    approved_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    device_id: Mapped[str | None] = mapped_column(String(120), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="pending", nullable=False)  # pending | approved | rejected | blocked
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    requester: Mapped["User"] = relationship("User", foreign_keys=[requested_by], lazy="selectin")


class SaleRefund(Base):
    __tablename__ = "sale_refunds"
    __table_args__ = (
        Index("ix_sale_refunds_sale_id", "sale_id"),
        Index("ix_sale_refunds_cashier_id", "cashier_id"),
        Index("ix_sale_refunds_status", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    refund_reference: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    sale_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("pos_sales.id", ondelete="RESTRICT"), nullable=True)
    refund_type: Mapped[str] = mapped_column(String(24), default="partial", nullable=False)  # full | partial
    refund_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    payment_method: Mapped[str] = mapped_column(String(32), default="cash", nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    cashier_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    approved_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="pending", nullable=False)  # pending | completed | rejected | flagged_suspicious
    is_suspicious: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    suspicion_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    cashier: Mapped["User"] = relationship("User", foreign_keys=[cashier_id], lazy="selectin")


class DiscountEvent(Base):
    __tablename__ = "discount_events"
    __table_args__ = (Index("ix_discount_events_cashier_id", "cashier_id"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    sale_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("pos_sales.id", ondelete="SET NULL"), nullable=True)
    cashier_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    original_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    requested_discount_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    requested_discount_percent: Mapped[Decimal] = mapped_column(Numeric(6, 2), nullable=False)
    permitted_discount_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    final_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    approved_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False)  # approved | pending_approval | blocked_exceeded
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    device_id: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)

    cashier: Mapped["User"] = relationship("User", foreign_keys=[cashier_id], lazy="selectin")


class CashReconciliation(Base):
    __tablename__ = "cash_reconciliations"
    __table_args__ = (
        UniqueConstraint("shift_id", name="uq_cash_reconciliations_shift_id"),
        Index("ix_cash_reconciliations_cashier_id", "cashier_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    reconciliation_number: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    shift_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cashier_shifts.id", ondelete="RESTRICT"), nullable=False)
    cashier_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    opening_cash: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    total_cash_sales: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    cash_refunds: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    authorized_cash_expenses: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    cash_transfers_out: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    cash_transfers_in: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    expected_cash: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    actual_counted_cash: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    cash_shortage: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    cash_overage: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"), nullable=False)
    discrepancy_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)  # balanced | shortage_flagged | overage_flagged | verified
    verified_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    reconciled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)

    cashier: Mapped["User"] = relationship("User", foreign_keys=[cashier_id], lazy="selectin")


class Expense(Base):
    __tablename__ = "expenses"
    __table_args__ = (Index("ix_expenses_expense_date", "expense_date"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    expense_number: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    category: Mapped[str] = mapped_column(String(80), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    payment_method: Mapped[str] = mapped_column(String(32), default="cash", nullable=False)
    shift_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("cashier_shifts.id", ondelete="SET NULL"), nullable=True)
    expense_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="approved", nullable=False)  # pending | approved | rejected
    recorded_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    approved_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class DuplicateSaleLog(Base):
    __tablename__ = "duplicate_sale_logs"
    __table_args__ = (Index("ix_duplicate_sale_logs_cashier", "cashier_id"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False)
    matched_sale_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("pos_sales.id", ondelete="SET NULL"), nullable=True)
    cashier_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    detection_type: Mapped[str] = mapped_column(String(48), nullable=False)
    attempted_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    device_id: Mapped[str | None] = mapped_column(String(120), nullable=True)
    review_status: Mapped[str] = mapped_column(String(32), default="flagged_for_review", nullable=False)
    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class FinancialAlert(Base):
    __tablename__ = "financial_alerts"
    __table_args__ = (
        Index("ix_financial_alerts_status", "status"),
        Index("ix_financial_alerts_severity", "severity"),
        Index("ix_financial_alerts_category", "category"),
        Index("ix_financial_alerts_created_at", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    alert_number: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    category: Mapped[str] = mapped_column(String(64), nullable=False)
    severity: Mapped[str] = mapped_column(String(24), nullable=False)  # low | medium | high | critical
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    related_sale_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("pos_sales.id", ondelete="SET NULL"), nullable=True)
    related_user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    amount_etb: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="open", nullable=False)  # open | under_review | escalated | resolved
    assigned_to: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    outcome: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    investigations: Mapped[list["AlertInvestigation"]] = relationship(
        "AlertInvestigation", back_populates="alert", cascade="all, delete-orphan", lazy="selectin"
    )
    related_user: Mapped["User | None"] = relationship("User", foreign_keys=[related_user_id], lazy="selectin")


class AlertInvestigation(Base):
    __tablename__ = "alert_investigations"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    alert_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("financial_alerts.id", ondelete="CASCADE"), nullable=False)
    actor_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    action: Mapped[str] = mapped_column(String(48), nullable=False)
    note: Mapped[str] = mapped_column(Text, nullable=False)
    previous_status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    new_status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)

    alert: Mapped["FinancialAlert"] = relationship("FinancialAlert", back_populates="investigations")
    actor: Mapped["User"] = relationship("User", foreign_keys=[actor_id], lazy="selectin")


class SmsGatewayConfig(Base):
    __tablename__ = "sms_gateway_configs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    provider_name: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    api_endpoint: Mapped[str | None] = mapped_column(String(300), nullable=True)
    sender_id: Mapped[str] = mapped_column(String(32), default="SELAM_CAFE", nullable=False)
    supports_delivery_receipts: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    timeout_seconds: Mapped[int] = mapped_column(Integer, default=10, nullable=False)
    max_retries: Mapped[int] = mapped_column(Integer, default=3, nullable=False)
    backoff_base_seconds: Mapped[int] = mapped_column(Integer, default=30, nullable=False)
    health_status: Mapped[str] = mapped_column(String(24), default="healthy", nullable=False)  # healthy | degraded | down
    consecutive_failures: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False)


class NotificationRule(Base):
    __tablename__ = "notification_rules"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    category: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    severity: Mapped[str] = mapped_column(String(24), default="high", nullable=False)
    recipient_phones: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    threshold_value: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    min_interval_seconds: Mapped[int] = mapped_column(Integer, default=60, nullable=False)
    max_retries: Mapped[int] = mapped_column(Integer, default=3, nullable=False)
    template_en: Mapped[str] = mapped_column(Text, nullable=False)
    template_am: Mapped[str] = mapped_column(Text, nullable=False)
    business_hours_only: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    escalation_phone: Mapped[str | None] = mapped_column(String(40), nullable=True)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False)


class SmsOutbox(Base):
    __tablename__ = "sms_outbox"
    __table_args__ = (
        Index("ix_sms_outbox_status", "status"),
        Index("ix_sms_outbox_category", "category"),
        Index("ix_sms_outbox_created_at", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    outbox_number: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    event_key: Mapped[str] = mapped_column(String(160), unique=True, nullable=False)
    category: Mapped[str] = mapped_column(String(64), nullable=False)
    alert_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("financial_alerts.id", ondelete="SET NULL"), nullable=True)
    recipient_phone: Mapped[str] = mapped_column(String(40), nullable=False)
    language: Mapped[str] = mapped_column(String(10), default="en", nullable=False)
    message_body: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="QUEUED", nullable=False)
    delivery_confirmed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    provider_name: Mapped[str | None] = mapped_column(String(64), nullable=True)
    provider_message_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    retry_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    max_retries: Mapped[int] = mapped_column(Integer, default=3, nullable=False)
    next_retry_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False)


class SmsDeliveryAttempt(Base):
    __tablename__ = "sms_delivery_attempts"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    outbox_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("sms_outbox.id", ondelete="CASCADE"), nullable=False)
    attempt_number: Mapped[int] = mapped_column(Integer, nullable=False)
    provider_name: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    http_status: Mapped[int | None] = mapped_column(Integer, nullable=True)
    provider_message_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    attempted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class SmsDeliveryStatusHistory(Base):
    __tablename__ = "sms_delivery_status_history"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    outbox_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("sms_outbox.id", ondelete="CASCADE"), nullable=False)
    callback_id: Mapped[str | None] = mapped_column(String(128), unique=True, nullable=True)
    previous_status: Mapped[str | None] = mapped_column(String(24), nullable=True)
    new_status: Mapped[str] = mapped_column(String(24), nullable=False)
    source: Mapped[str] = mapped_column(String(32), nullable=False)  # worker | provider_callback | manual_retry
    raw_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class SalesThresholdTrigger(Base):
    __tablename__ = "sales_threshold_triggers"
    __table_args__ = (
        UniqueConstraint("business_date", "milestone_label", name="uq_sales_threshold_date_milestone"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    milestone_label: Mapped[str] = mapped_column(String(64), nullable=False)
    threshold_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    actual_sales_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    triggered_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
