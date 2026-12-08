from datetime import date, datetime
from decimal import Decimal
from typing import Any, Dict, List, Literal, Optional
import uuid
from pydantic import BaseModel, Field


class PosSaleItemIn(BaseModel):
    product_id: uuid.UUID
    quantity: Decimal = Field(..., gt=0)
    line_discount: Decimal = Field(default=Decimal("0.00"), ge=0)


class PosSaleCreate(BaseModel):
    idempotency_key: str = Field(..., min_length=6, max_length=128)
    shift_id: Optional[uuid.UUID] = None
    payment_method: Literal["cash", "card", "digital", "other"] = "cash"
    discount_amount: Decimal = Field(default=Decimal("0.00"), ge=0)
    discount_reason: Optional[str] = Field(default=None, max_length=300)
    supervisor_username: Optional[str] = None
    supervisor_password: Optional[str] = None
    inventory_location_id: Optional[uuid.UUID] = None
    device_id: Optional[str] = Field(default=None, max_length=120)
    notes: Optional[str] = Field(default=None, max_length=500)
    items: List[PosSaleItemIn]


class PosSaleItemOut(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    product_name: str
    quantity: Decimal
    unit_price: Decimal
    line_discount: Decimal
    line_total: Decimal


class PosSaleOut(BaseModel):
    id: uuid.UUID
    transaction_reference: str
    idempotency_key: str
    shift_id: Optional[uuid.UUID]
    cashier_id: uuid.UUID
    cashier_name: Optional[str] = None
    business_date: date
    device_id: Optional[str]
    payment_method: str
    payment_status: str
    status: str
    gross_amount: Decimal
    discount_amount: Decimal
    discount_percent: Decimal
    net_amount: Decimal
    refunded_amount: Decimal
    idempotent_replay: bool = False
    created_at: datetime
    items: List[PosSaleItemOut] = []


class SaleCancellationIn(BaseModel):
    cancellation_type: Literal["void", "order_cancellation"] = "void"
    reason: str = Field(..., min_length=3, max_length=500)
    device_id: Optional[str] = Field(default=None, max_length=120)
    direct_execute: bool = False


class ReviewDecisionIn(BaseModel):
    approve: bool
    notes: Optional[str] = Field(default=None, max_length=500)


class SaleCancellationOut(BaseModel):
    id: uuid.UUID
    cancellation_number: str
    sale_id: uuid.UUID
    transaction_reference: str
    cancellation_type: str
    classification: str
    original_amount: Decimal
    cancelled_amount: Decimal
    payment_already_collected: bool
    reason: str
    requested_by: uuid.UUID
    requester_name: Optional[str] = None
    approved_by: Optional[uuid.UUID] = None
    status: str
    created_at: datetime
    resolved_at: Optional[datetime] = None


class RefundCreateIn(BaseModel):
    sale_id: Optional[uuid.UUID] = None
    refund_amount: Decimal = Field(..., gt=0)
    payment_method: Literal["cash", "card", "digital", "other"] = "cash"
    reason: str = Field(..., min_length=3, max_length=500)


class RefundOut(BaseModel):
    id: uuid.UUID
    refund_reference: str
    sale_id: Optional[uuid.UUID]
    refund_type: str
    refund_amount: Decimal
    payment_method: str
    reason: str
    cashier_id: uuid.UUID
    cashier_name: Optional[str] = None
    approved_by: Optional[uuid.UUID]
    status: str
    is_suspicious: bool
    suspicion_notes: Optional[str]
    created_at: datetime
    completed_at: Optional[datetime]


class ShiftOpenIn(BaseModel):
    opening_cash: Decimal = Field(default=Decimal("0.00"), ge=0)
    device_id: Optional[str] = Field(default=None, max_length=120)
    notes: Optional[str] = Field(default=None, max_length=500)


class ShiftReconcileIn(BaseModel):
    actual_counted_cash: Decimal = Field(..., ge=0)
    cash_transfers_out: Decimal = Field(default=Decimal("0.00"), ge=0)
    cash_transfers_in: Decimal = Field(default=Decimal("0.00"), ge=0)
    notes: Optional[str] = Field(default=None, max_length=500)


class CashierShiftOut(BaseModel):
    id: uuid.UUID
    shift_number: str
    cashier_id: uuid.UUID
    cashier_name: Optional[str] = None
    device_id: Optional[str]
    business_date: date
    opened_at: datetime
    closed_at: Optional[datetime]
    opening_cash: Decimal
    status: str


class CashReconciliationOut(BaseModel):
    id: uuid.UUID
    reconciliation_number: str
    shift_id: uuid.UUID
    cashier_id: uuid.UUID
    cashier_name: Optional[str] = None
    opening_cash: Decimal
    total_cash_sales: Decimal
    cash_refunds: Decimal
    authorized_cash_expenses: Decimal
    cash_transfers_out: Decimal
    cash_transfers_in: Decimal
    expected_cash: Decimal
    actual_counted_cash: Decimal
    cash_shortage: Decimal
    cash_overage: Decimal
    discrepancy_amount: Decimal
    status: str
    verified_by: Optional[uuid.UUID]
    verified_at: Optional[datetime]
    notes: Optional[str]
    reconciled_at: datetime


class ExpenseCreateIn(BaseModel):
    category: str = Field(..., min_length=2, max_length=80)
    description: str = Field(..., min_length=3, max_length=500)
    amount: Decimal = Field(..., gt=0)
    payment_method: Literal["cash", "bank", "digital"] = "cash"
    shift_id: Optional[uuid.UUID] = None
    expense_date: Optional[date] = None


class ExpenseOut(BaseModel):
    id: uuid.UUID
    expense_number: str
    category: str
    description: str
    amount: Decimal
    payment_method: str
    shift_id: Optional[uuid.UUID]
    expense_date: date
    status: str
    recorded_by: uuid.UUID
    created_at: datetime


class AlertInvestigationActionIn(BaseModel):
    action: Literal["open", "under_review", "escalated", "resolved", "note_added"]
    note: str = Field(..., min_length=2, max_length=1000)
    assigned_to: Optional[uuid.UUID] = None
    outcome: Optional[str] = Field(default=None, max_length=500)


class AlertInvestigationOut(BaseModel):
    id: uuid.UUID
    actor_id: uuid.UUID
    actor_name: Optional[str] = None
    action: str
    note: str
    previous_status: Optional[str]
    new_status: Optional[str]
    created_at: datetime


class FinancialAlertOut(BaseModel):
    id: uuid.UUID
    alert_number: str
    category: str
    severity: str
    title: str
    description: str
    related_sale_id: Optional[uuid.UUID]
    related_user_id: Optional[uuid.UUID]
    related_user_name: Optional[str] = None
    amount_etb: Optional[Decimal]
    status: str
    assigned_to: Optional[uuid.UUID]
    outcome: Optional[str]
    created_at: datetime
    updated_at: datetime
    resolved_at: Optional[datetime]
    investigations: List[AlertInvestigationOut] = []


class BusinessDaySettingIn(BaseModel):
    business_day_start_time: Optional[str] = Field(default=None, max_length=10)
    daily_sales_target_etb: Optional[Decimal] = Field(default=None, gt=0)
    target_metric: Optional[Literal["gross", "net"]] = None
    milestone_percentages: Optional[List[int]] = None
    large_transaction_alert_etb: Optional[Decimal] = Field(default=None, gt=0)
    cash_discrepancy_threshold_etb: Optional[Decimal] = Field(default=None, ge=0)
    sms_outage_alert_minutes: Optional[int] = Field(default=None, ge=1)


class DiscountPolicyIn(BaseModel):
    max_discount_percent: Optional[Decimal] = Field(default=None, ge=0, le=100)
    max_discount_amount: Optional[Decimal] = Field(default=None, ge=0)
    daily_discount_threshold: Optional[Decimal] = Field(default=None, ge=0)
    require_supervisor_approval: Optional[bool] = None
    role_limits: Optional[Dict[str, Any]] = None
    cashier_limits: Optional[Dict[str, Any]] = None
    restricted_product_ids: Optional[List[str]] = None


class RefundPolicyIn(BaseModel):
    max_self_refund_amount: Optional[Decimal] = Field(default=None, ge=0)
    require_supervisor_approval: Optional[bool] = None
    max_refunds_per_shift_alert: Optional[int] = Field(default=None, ge=1)
    allow_unlinked_refund: Optional[bool] = None


class NotificationRuleUpdateIn(BaseModel):
    is_active: Optional[bool] = None
    severity: Optional[Literal["low", "medium", "high", "critical"]] = None
    recipient_phones: Optional[List[str]] = None
    threshold_value: Optional[Decimal] = None
    min_interval_seconds: Optional[int] = Field(default=None, ge=0)
    max_retries: Optional[int] = Field(default=None, ge=0, le=10)
    template_en: Optional[str] = None
    template_am: Optional[str] = None
    business_hours_only: Optional[bool] = None
    escalation_phone: Optional[str] = None


class SmsGatewayUpdateIn(BaseModel):
    is_primary: Optional[bool] = None
    is_active: Optional[bool] = None
    api_endpoint: Optional[str] = None
    sender_id: Optional[str] = None
    supports_delivery_receipts: Optional[bool] = None
    health_status: Optional[Literal["healthy", "degraded", "down"]] = None
    timeout_seconds: Optional[int] = Field(default=None, ge=1, le=60)
    max_retries: Optional[int] = Field(default=None, ge=0, le=10)
    backoff_base_seconds: Optional[int] = Field(default=None, ge=1, le=3600)


class SmsDeliveryCallbackIn(BaseModel):
    provider_message_id: str
    callback_id: str
    status: Literal["DELIVERED", "FAILED", "EXPIRED", "UNKNOWN"]
    note: Optional[str] = None
