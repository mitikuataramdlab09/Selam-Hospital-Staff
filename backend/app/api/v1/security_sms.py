from datetime import datetime, timezone
from typing import List, Optional
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.permissions import require_permissions
from app.core.security import verify_hmac_signature
from app.models.financial_security import (
    AlertInvestigation,
    BusinessDaySetting,
    DiscountPolicy,
    FinancialAlert,
    NotificationRule,
    RefundPolicy,
    SmsDeliveryStatusHistory,
    SmsGatewayConfig,
    SmsOutbox,
)
from app.models.user import User
from app.schemas.financial_security import (
    AlertInvestigationActionIn,
    AlertInvestigationOut,
    BusinessDaySettingIn,
    DiscountPolicyIn,
    FinancialAlertOut,
    NotificationRuleUpdateIn,
    RefundPolicyIn,
    SmsDeliveryCallbackIn,
    SmsGatewayUpdateIn,
)
from app.services.audit_service import record_audit_log
from app.services.realtime_bus import realtime_bus
from app.services.sms_service import apply_delivery_callback, process_sms_outbox


router = APIRouter(tags=["Financial Security, Policies & SMS Outbox"])


def _to_alert_out(alert: FinancialAlert) -> FinancialAlertOut:
    return FinancialAlertOut(
        id=alert.id,
        alert_number=alert.alert_number,
        category=alert.category,
        severity=alert.severity,
        title=alert.title,
        description=alert.description,
        related_sale_id=alert.related_sale_id,
        related_user_id=alert.related_user_id,
        related_user_name=alert.related_user.full_name if alert.related_user else None,
        amount_etb=alert.amount_etb,
        status=alert.status,
        assigned_to=alert.assigned_to,
        outcome=alert.outcome,
        created_at=alert.created_at,
        updated_at=alert.updated_at,
        resolved_at=alert.resolved_at,
        investigations=[
            AlertInvestigationOut(
                id=inv.id,
                actor_id=inv.actor_id,
                actor_name=inv.actor.full_name if inv.actor else None,
                action=inv.action,
                note=inv.note,
                previous_status=inv.previous_status,
                new_status=inv.new_status,
                created_at=inv.created_at,
            )
            for inv in sorted(alert.investigations or [], key=lambda x: x.created_at)
        ],
    )


@router.get("/security/alerts", response_model=List[FinancialAlertOut], summary="List financial security alerts with filtering")
def list_financial_alerts(
    category: Optional[str] = Query(default=None),
    severity: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    current_user: User = Depends(require_permissions("security.alerts.view")),
    db: Session = Depends(get_db),
):
    stmt = select(FinancialAlert)
    if category:
        stmt = stmt.where(FinancialAlert.category == category)
    if severity:
        stmt = stmt.where(FinancialAlert.severity == severity)
    if status_filter:
        stmt = stmt.where(FinancialAlert.status == status_filter)
    alerts = db.scalars(stmt.order_by(FinancialAlert.created_at.desc()).limit(200)).all()
    return [_to_alert_out(a) for a in alerts]


@router.post("/security/alerts/{alert_id}/investigate", response_model=FinancialAlertOut, summary="Investigate, assign, escalate, or resolve a financial alert")
def investigate_alert(
    alert_id: uuid.UUID,
    payload: AlertInvestigationActionIn,
    current_user: User = Depends(require_permissions("security.alerts.investigate")),
    db: Session = Depends(get_db),
):
    alert = db.scalar(select(FinancialAlert).where(FinancialAlert.id == alert_id).with_for_update())
    if alert is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Financial alert not found.")

    prev_status = alert.status
    new_status = prev_status
    if payload.action in {"open", "under_review", "escalated", "resolved"}:
        new_status = payload.action
        alert.status = new_status
        if new_status == "resolved":
            alert.resolved_at = datetime.now(timezone.utc)

    if payload.assigned_to is not None:
        alert.assigned_to = payload.assigned_to
    if payload.outcome is not None:
        alert.outcome = payload.outcome

    db.add(
        AlertInvestigation(
            alert_id=alert.id,
            actor_id=current_user.id,
            action=payload.action,
            note=payload.note,
            previous_status=prev_status,
            new_status=new_status,
        )
    )
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="FINANCIAL_ALERT_INVESTIGATED",
        module_name="security",
        record_type="financial_alert",
        record_id=str(alert.id),
        description=f"Alert {alert.alert_number} updated ({payload.action}) by {current_user.username}.",
        before_values={"status": prev_status},
        after_values={"status": new_status, "outcome": alert.outcome},
        reason=payload.note,
        severity="medium",
    )
    db.commit()
    db.refresh(alert)
    realtime_bus.publish("alert_updated", {"alert_id": str(alert.id), "status": alert.status})
    return _to_alert_out(alert)


@router.get("/security/policies", summary="View Business Day, Discount, and Refund policies")
def get_security_policies(
    current_user: User = Depends(require_permissions("security.alerts.view")),
    db: Session = Depends(get_db),
):
    biz = db.scalar(select(BusinessDaySetting).limit(1))
    disc = db.scalar(select(DiscountPolicy).limit(1))
    ref = db.scalar(select(RefundPolicy).limit(1))
    return {
        "business_day": {
            "business_day_start_time": biz.business_day_start_time if biz else "06:00",
            "daily_sales_target_etb": str(biz.daily_sales_target_etb) if biz else "25000.00",
            "target_metric": biz.target_metric if biz else "net",
            "milestone_percentages": biz.milestone_percentages if biz else [50, 75, 100, 150],
            "large_transaction_alert_etb": str(biz.large_transaction_alert_etb) if biz else "5000.00",
            "cash_discrepancy_threshold_etb": str(biz.cash_discrepancy_threshold_etb) if biz else "50.00",
            "sms_outage_alert_minutes": biz.sms_outage_alert_minutes if biz else 10,
        },
        "discount_policy": {
            "max_discount_percent": str(disc.max_discount_percent) if disc else "10.00",
            "max_discount_amount": str(disc.max_discount_amount) if disc else "200.00",
            "daily_discount_threshold": str(disc.daily_discount_threshold) if disc else "1000.00",
            "require_supervisor_approval": disc.require_supervisor_approval if disc else True,
            "role_limits": disc.role_limits if disc else {},
            "cashier_limits": disc.cashier_limits if disc else {},
            "restricted_product_ids": disc.restricted_product_ids if disc else [],
        },
        "refund_policy": {
            "max_self_refund_amount": str(ref.max_self_refund_amount) if ref else "0.00",
            "require_supervisor_approval": ref.require_supervisor_approval if ref else True,
            "max_refunds_per_shift_alert": ref.max_refunds_per_shift_alert if ref else 3,
            "allow_unlinked_refund": ref.allow_unlinked_refund if ref else False,
        },
    }


@router.put("/security/policies/business-day", summary="Update Business Day & Daily Sales Threshold settings")
def update_business_day_policy(
    payload: BusinessDaySettingIn,
    current_user: User = Depends(require_permissions("security.policies.manage")),
    db: Session = Depends(get_db),
):
    biz = db.scalar(select(BusinessDaySetting).limit(1))
    if biz is None:
        biz = BusinessDaySetting()
        db.add(biz)
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(biz, field, val)
    biz.updated_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="BUSINESS_DAY_POLICY_UPDATED",
        module_name="security",
        record_type="business_day_setting",
        record_id=str(biz.id),
        description="Updated business day & daily sales threshold policy.",
        after_values=payload.model_dump(exclude_unset=True, mode="json"),
    )
    db.commit()
    return {"message": "Business day settings updated."}


@router.put("/security/policies/discount", summary="Update configurable Discount Policy")
def update_discount_policy(
    payload: DiscountPolicyIn,
    current_user: User = Depends(require_permissions("security.policies.manage")),
    db: Session = Depends(get_db),
):
    disc = db.scalar(select(DiscountPolicy).limit(1))
    if disc is None:
        disc = DiscountPolicy()
        db.add(disc)
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(disc, field, val)
    disc.updated_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="DISCOUNT_POLICY_UPDATED",
        module_name="security",
        record_type="discount_policy",
        record_id=str(disc.id),
        description="Updated cafeteria discount policy.",
        after_values=payload.model_dump(exclude_unset=True, mode="json"),
    )
    db.commit()
    return {"message": "Discount policy updated."}


@router.put("/security/policies/refund", summary="Update configurable Refund Policy")
def update_refund_policy(
    payload: RefundPolicyIn,
    current_user: User = Depends(require_permissions("security.policies.manage")),
    db: Session = Depends(get_db),
):
    ref = db.scalar(select(RefundPolicy).limit(1))
    if ref is None:
        ref = RefundPolicy()
        db.add(ref)
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(ref, field, val)
    ref.updated_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="REFUND_POLICY_UPDATED",
        module_name="security",
        record_type="refund_policy",
        record_id=str(ref.id),
        description="Updated cafeteria refund policy.",
        after_values=payload.model_dump(exclude_unset=True, mode="json"),
    )
    db.commit()
    return {"message": "Refund policy updated."}


@router.get("/sms/outbox", summary="List SMS Outbox messages and delivery states")
def list_sms_outbox(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    category: Optional[str] = Query(default=None),
    current_user: User = Depends(require_permissions("sms.view")),
    db: Session = Depends(get_db),
):
    stmt = select(SmsOutbox)
    if status_filter:
        stmt = stmt.where(SmsOutbox.status == status_filter)
    if category:
        stmt = stmt.where(SmsOutbox.category == category)
    rows = db.scalars(stmt.order_by(SmsOutbox.created_at.desc()).limit(250)).all()
    return [
        {
            "id": str(r.id),
            "outbox_number": r.outbox_number,
            "category": r.category,
            "recipient_phone": r.recipient_phone,
            "language": r.language,
            "message_body": r.message_body,
            "status": r.status,
            "delivery_confirmed": r.delivery_confirmed,
            "provider_name": r.provider_name,
            "provider_message_id": r.provider_message_id,
            "retry_count": r.retry_count,
            "max_retries": r.max_retries,
            "last_error": r.last_error,
            "sent_at": r.sent_at.isoformat() if r.sent_at else None,
            "delivered_at": r.delivered_at.isoformat() if r.delivered_at else None,
            "created_at": r.created_at.isoformat(),
        }
        for r in rows
    ]


@router.get("/sms/outbox/{outbox_id}/history", summary="View SMS delivery status transition history")
def get_sms_history(
    outbox_id: uuid.UUID,
    current_user: User = Depends(require_permissions("sms.view")),
    db: Session = Depends(get_db),
):
    rows = db.scalars(
        select(SmsDeliveryStatusHistory)
        .where(SmsDeliveryStatusHistory.outbox_id == outbox_id)
        .order_by(SmsDeliveryStatusHistory.created_at.asc())
    ).all()
    return [
        {
            "id": str(h.id),
            "callback_id": h.callback_id,
            "previous_status": h.previous_status,
            "new_status": h.new_status,
            "source": h.source,
            "raw_note": h.raw_note,
            "created_at": h.created_at.isoformat(),
        }
        for h in rows
    ]


@router.post("/sms/outbox/process", summary="Run SMS outbox queue processor now")
def trigger_outbox_processing(
    current_user: User = Depends(require_permissions("sms.manage")),
    db: Session = Depends(get_db),
):
    return process_sms_outbox(db, limit=50)


@router.post("/sms/outbox/{outbox_id}/retry", summary="Manually retry a failed or pending SMS")
def retry_sms_item(
    outbox_id: uuid.UUID,
    current_user: User = Depends(require_permissions("sms.manage")),
    db: Session = Depends(get_db),
):
    item = db.scalar(select(SmsOutbox).where(SmsOutbox.id == outbox_id))
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SMS outbox record not found.")
    item.status = "QUEUED"
    item.next_retry_at = None
    db.add(
        SmsDeliveryStatusHistory(
            outbox_id=item.id,
            previous_status=item.status,
            new_status="QUEUED",
            source="manual_retry",
            raw_note=f"Manual retry initiated by {current_user.username}",
        )
    )
    db.commit()
    return process_sms_outbox(db, force_outbox_id=item.id)


@router.get("/sms/rules", summary="List configured SMS notification rules")
def list_notification_rules(
    current_user: User = Depends(require_permissions("sms.view")),
    db: Session = Depends(get_db),
):
    rules = db.scalars(select(NotificationRule).order_by(NotificationRule.category.asc())).all()
    return [
        {
            "id": str(r.id),
            "category": r.category,
            "is_active": r.is_active,
            "severity": r.severity,
            "recipient_phones": r.recipient_phones,
            "threshold_value": str(r.threshold_value) if r.threshold_value is not None else None,
            "min_interval_seconds": r.min_interval_seconds,
            "max_retries": r.max_retries,
            "template_en": r.template_en,
            "template_am": r.template_am,
            "business_hours_only": r.business_hours_only,
            "escalation_phone": r.escalation_phone,
        }
        for r in rules
    ]


@router.put("/sms/rules/{category}", summary="Update an SMS notification rule")
def update_notification_rule(
    category: str,
    payload: NotificationRuleUpdateIn,
    current_user: User = Depends(require_permissions("sms.manage")),
    db: Session = Depends(get_db),
):
    rule = db.scalar(select(NotificationRule).where(NotificationRule.category == category))
    if rule is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification rule category not found.")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(rule, field, val)
    rule.updated_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SMS_RULE_UPDATED",
        module_name="sms",
        record_type="notification_rule",
        record_id=category,
        description=f"Updated SMS notification rule '{category}'.",
    )
    db.commit()
    return {"message": f"Notification rule '{category}' updated."}


@router.get("/sms/gateways", summary="List SMS provider gateway configurations and health status")
def list_sms_gateways(
    current_user: User = Depends(require_permissions("sms.view")),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(SmsGatewayConfig).order_by(SmsGatewayConfig.is_primary.desc())).all()
    return [
        {
            "id": str(g.id),
            "provider_name": g.provider_name,
            "is_primary": g.is_primary,
            "is_active": g.is_active,
            "api_endpoint": g.api_endpoint,
            "sender_id": g.sender_id,
            "supports_delivery_receipts": g.supports_delivery_receipts,
            "timeout_seconds": g.timeout_seconds,
            "max_retries": g.max_retries,
            "backoff_base_seconds": g.backoff_base_seconds,
            "health_status": g.health_status,
            "consecutive_failures": g.consecutive_failures,
            "last_error": g.last_error,
        }
        for g in rows
    ]


@router.put("/sms/gateways/{provider_name}", summary="Update SMS provider configuration")
def update_sms_gateway(
    provider_name: str,
    payload: SmsGatewayUpdateIn,
    current_user: User = Depends(require_permissions("sms.manage")),
    db: Session = Depends(get_db),
):
    gw = db.scalar(select(SmsGatewayConfig).where(SmsGatewayConfig.provider_name == provider_name))
    if gw is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SMS gateway config not found.")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(gw, field, val)
    if payload.health_status == "healthy":
        gw.consecutive_failures = 0
        gw.last_error = None
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SMS_GATEWAY_UPDATED",
        module_name="sms",
        record_type="sms_gateway",
        record_id=provider_name,
        description=f"Updated SMS gateway '{provider_name}'.",
    )
    db.commit()
    return {"message": f"Gateway '{provider_name}' updated."}


@router.post("/sms/callbacks/delivery", summary="Authenticated webhook callback for provider SMS delivery receipts")
async def sms_delivery_callback(
    request: Request,
    payload: SmsDeliveryCallbackIn,
    x_sms_signature: Optional[str] = Header(default=None, alias="X-SMS-Signature"),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    if settings.SMS_CALLBACK_SECRET:
        raw_body = await request.body()
        if not verify_hmac_signature(raw_body, x_sms_signature or "", settings.SMS_CALLBACK_SECRET):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid SMS callback signature.")

    try:
        outbox, duplicate = apply_delivery_callback(
            db,
            provider_message_id=payload.provider_message_id,
            callback_id=payload.callback_id,
            new_status=payload.status,
            raw_note=payload.note,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    return {
        "outbox_id": str(outbox.id),
        "status": outbox.status,
        "delivery_confirmed": outbox.delivery_confirmed,
        "duplicate_callback_ignored": duplicate,
    }
