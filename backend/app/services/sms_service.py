from datetime import datetime, timedelta, timezone
from decimal import Decimal
import ipaddress
import json
import os
import socket
from typing import Any, Dict, Optional
import urllib.error
import urllib.parse
import urllib.request
import uuid

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models.financial_security import (
    FinancialAlert,
    NotificationRule,
    SmsDeliveryAttempt,
    SmsDeliveryStatusHistory,
    SmsGatewayConfig,
    SmsOutbox,
)
from app.models.organization import OrganizationProfile
from app.services.inventory_service import generate_doc_number
from app.services.realtime_bus import realtime_bus


class _SafeDict(dict):
    def __missing__(self, key: str) -> str:
        return "N/A"


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _validate_gateway_url(url: str) -> None:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("SMS gateway endpoint must use http or https.")
    host = parsed.hostname
    if not host:
        raise ValueError("SMS gateway endpoint hostname is missing.")
    # Prevent SSRF against cloud metadata or loopback in HTTP adapter
    if host.lower() in {"localhost", "127.0.0.1", "::1", "169.254.169.254"}:
        raise ValueError(f"Blocked restricted SMS gateway host: {host}")
    try:
        ip = ipaddress.ip_address(socket.gethostbyname(host))
        if ip.is_loopback or ip.is_link_local or ip.is_multicast:
            raise ValueError(f"Blocked non-routable SMS gateway address: {ip}")
    except OSError:
        # DNS resolution failures will be handled gracefully during send attempt
        pass


def render_sms_template(template: str, variables: Dict[str, Any]) -> str:
    return template.format_map(_SafeDict({k: str(v) for k, v in variables.items()}))


def enqueue_alert_and_sms(
    db: Session,
    *,
    category: str,
    severity: str,
    title: str,
    description: str,
    template_vars: Dict[str, Any],
    event_key: str,
    related_sale_id: Optional[uuid.UUID] = None,
    related_user_id: Optional[uuid.UUID] = None,
    amount_etb: Optional[Decimal] = None,
    create_alert: bool = True,
) -> Optional[FinancialAlert]:
    """
    Transactional Outbox creator:
    Commits FinancialAlert + QUEUED SmsOutbox records inside the same DB transaction as the financial event.
    """
    alert: Optional[FinancialAlert] = None
    if create_alert:
        alert = FinancialAlert(
            alert_number=generate_doc_number("ALT"),
            category=category,
            severity=severity,
            title=title[:200],
            description=description,
            related_sale_id=related_sale_id,
            related_user_id=related_user_id,
            amount_etb=amount_etb,
            status="open",
        )
        db.add(alert)
        db.flush()

    rule = db.scalar(select(NotificationRule).where(NotificationRule.category == category))
    if rule is None or not rule.is_active:
        return alert

    recipients = list(rule.recipient_phones or [])
    if not recipients:
        return alert

    # Check minimum alert interval cooldown for same category
    if rule.min_interval_seconds > 0:
        cutoff = _utc_now() - timedelta(seconds=rule.min_interval_seconds)
        recent_sms = db.scalar(
            select(SmsOutbox.id).where(
                SmsOutbox.category == category,
                SmsOutbox.created_at >= cutoff,
            ).limit(1)
        )
        if recent_sms is not None and category not in {
            "unauthorized_sale_cancellation",
            "suspicious_refund",
            "cash_shortage",
            "cash_overage",
        }:
            return alert

    org = db.scalar(select(OrganizationProfile).limit(1))
    lang_pref = "am" if (org and org.default_language and org.default_language.lower().startswith("am")) else "en"
    tmpl = rule.template_am if lang_pref == "am" else rule.template_en
    body = render_sms_template(tmpl, template_vars)

    for idx, phone in enumerate(recipients):
        cleaned_phone = str(phone).strip()
        if not cleaned_phone:
            continue
        unique_key = f"{event_key}:{idx}:{cleaned_phone}"
        existing = db.scalar(select(SmsOutbox).where(SmsOutbox.event_key == unique_key))
        if existing is not None:
            continue

        outbox = SmsOutbox(
            outbox_number=generate_doc_number("SMS"),
            event_key=unique_key[:160],
            category=category,
            alert_id=alert.id if alert else None,
            recipient_phone=cleaned_phone[:40],
            language=lang_pref,
            message_body=body,
            status="QUEUED",
            delivery_confirmed=False,
            max_retries=rule.max_retries,
        )
        db.add(outbox)
        db.flush()
        db.add(
            SmsDeliveryStatusHistory(
                outbox_id=outbox.id,
                previous_status=None,
                new_status="QUEUED",
                source="worker",
                raw_note="Enqueued via transactional outbox",
            )
        )

    return alert


def _send_via_provider(
    gateway: SmsGatewayConfig,
    outbox: SmsOutbox,
) -> tuple[bool, Optional[int], Optional[str], Optional[str]]:
    """
    Execute provider send. Returns (success, http_status, provider_message_id, error_message).
    """
    settings = get_settings()

    if gateway.provider_name == "local_outbox_simulator":
        if gateway.health_status == "down":
            return False, 503, None, "Simulated SMS gateway outage (provider marked down)."
        return True, 200, f"sim-{uuid.uuid4().hex[:12]}", None

    if not gateway.api_endpoint:
        return False, None, None, f"Gateway '{gateway.provider_name}' has no api_endpoint configured."

    _validate_gateway_url(gateway.api_endpoint)
    api_key = (
        settings.SMS_PRIMARY_API_KEY
        if gateway.provider_name == "primary_http_gateway"
        else settings.SMS_SECONDARY_API_KEY
    )

    payload = json.dumps(
        {
            "to": outbox.recipient_phone,
            "sender_id": gateway.sender_id,
            "message": outbox.message_body,
            "outbox_number": outbox.outbox_number,
        }
    ).encode("utf-8")

    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    req = urllib.request.Request(gateway.api_endpoint, data=payload, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=gateway.timeout_seconds) as resp:
            resp_body = resp.read().decode("utf-8", errors="ignore")
            msg_id = None
            try:
                parsed = json.loads(resp_body)
                msg_id = parsed.get("message_id") or parsed.get("id")
            except json.JSONDecodeError:
                pass
            return True, resp.status, str(msg_id or f"gw-{uuid.uuid4().hex[:10]}"), None
    except urllib.error.HTTPError as exc:
        return False, exc.code, None, f"HTTP {exc.code}: {exc.reason}"
    except Exception as exc:
        return False, None, None, f"{type(exc).__name__}: {exc}"


def _pick_gateway(db: Session) -> Optional[SmsGatewayConfig]:
    primary = db.scalar(
        select(SmsGatewayConfig).where(SmsGatewayConfig.is_primary.is_(True), SmsGatewayConfig.is_active.is_(True))
    )
    if primary and primary.health_status != "down":
        return primary
    fallback = db.scalar(
        select(SmsGatewayConfig)
        .where(SmsGatewayConfig.is_active.is_(True), SmsGatewayConfig.health_status != "down")
        .order_by(SmsGatewayConfig.is_primary.desc())
    )
    return fallback or primary


def process_sms_outbox(db: Session, *, limit: int = 25, force_outbox_id: Optional[uuid.UUID] = None) -> Dict[str, int]:
    """
    Independent SMS Outbox processor. Never fails or rolls back completed financial sales.
    Handles exponential backoff, secondary gateway failover, and outage alerting.
    """
    now = _utc_now()
    stmt = select(SmsOutbox)
    if force_outbox_id is not None:
        stmt = stmt.where(SmsOutbox.id == force_outbox_id)
    else:
        stmt = stmt.where(
            SmsOutbox.status.in_(["QUEUED", "RETRY_PENDING"]),
            (SmsOutbox.next_retry_at.is_(None)) | (SmsOutbox.next_retry_at <= now),
        ).order_by(SmsOutbox.created_at.asc()).limit(limit)

    items = db.scalars(stmt).all()
    sent_count = 0
    retry_count = 0
    failed_count = 0

    for item in items:
        gateway = _pick_gateway(db)
        if gateway is None:
            item.status = "FAILED"
            item.last_error = "No active SMS gateway configured."
            failed_count += 1
            continue

        prev_status = item.status
        item.status = "PROCESSING"
        db.flush()

        ok, http_status, provider_msg_id, err_msg = _send_via_provider(gateway, item)
        attempt_no = item.retry_count + 1
        db.add(
            SmsDeliveryAttempt(
                outbox_id=item.id,
                attempt_number=attempt_no,
                provider_name=gateway.provider_name,
                status="SENT" if ok else "FAILED",
                http_status=http_status,
                provider_message_id=provider_msg_id,
                error_message=err_msg,
            )
        )

        gateway.last_checked_at = now
        if ok:
            gateway.consecutive_failures = 0
            gateway.last_error = None
            if gateway.health_status == "degraded":
                gateway.health_status = "healthy"
            item.status = "SENT"
            item.provider_name = gateway.provider_name
            item.provider_message_id = provider_msg_id
            item.sent_at = now
            item.last_error = None
            # SENT means submitted to provider, NOT confirmed delivered unless callback arrives
            item.delivery_confirmed = False
            db.add(
                SmsDeliveryStatusHistory(
                    outbox_id=item.id,
                    previous_status=prev_status,
                    new_status="SENT",
                    source="worker",
                    raw_note=(
                        "Submitted to provider; awaiting delivery receipt"
                        if gateway.supports_delivery_receipts
                        else "Submitted to provider (delivery receipt unconfirmed/unsupported)"
                    ),
                )
            )
            sent_count += 1
        else:
            gateway.consecutive_failures += 1
            gateway.last_error = err_msg
            if gateway.consecutive_failures >= 3:
                gateway.health_status = "down"
            elif gateway.consecutive_failures >= 1:
                gateway.health_status = "degraded"

            item.retry_count += 1
            item.provider_name = gateway.provider_name
            item.last_error = err_msg
            if item.retry_count < item.max_retries:
                backoff_secs = gateway.backoff_base_seconds * (2 ** (item.retry_count - 1))
                item.status = "RETRY_PENDING"
                item.next_retry_at = now + timedelta(seconds=backoff_secs)
                retry_count += 1
            else:
                item.status = "FAILED"
                failed_count += 1

            db.add(
                SmsDeliveryStatusHistory(
                    outbox_id=item.id,
                    previous_status=prev_status,
                    new_status=item.status,
                    source="worker",
                    raw_note=err_msg,
                )
            )

            # Create internal in-app gateway outage alert if gateway failures persist
            if gateway.consecutive_failures >= 3:
                existing_open_outage = db.scalar(
                    select(FinancialAlert.id).where(
                        FinancialAlert.category == "sms_gateway_outage",
                        FinancialAlert.status.in_(["open", "under_review"]),
                    ).limit(1)
                )
                if existing_open_outage is None:
                    db.add(
                        FinancialAlert(
                            alert_number=generate_doc_number("ALT"),
                            category="sms_gateway_outage",
                            severity="critical",
                            title=f"SMS Gateway Outage ({gateway.provider_name})",
                            description=f"SMS provider '{gateway.provider_name}' failed {gateway.consecutive_failures} consecutive times. Last error: {err_msg}",
                            status="open",
                        )
                    )

    db.commit()
    if sent_count or retry_count or failed_count:
        realtime_bus.publish(
            "sms_outbox_updated",
            {"sent": sent_count, "retry_pending": retry_count, "failed": failed_count},
        )
    return {"processed": len(items), "sent": sent_count, "retry_pending": retry_count, "failed": failed_count}


def apply_delivery_callback(
    db: Session,
    *,
    provider_message_id: str,
    callback_id: str,
    new_status: str,
    raw_note: Optional[str] = None,
) -> tuple[SmsOutbox, bool]:
    """
    Idempotent provider delivery callback handler.
    Returns (outbox, is_duplicate_callback).
    """
    existing_cb = db.scalar(
        select(SmsDeliveryStatusHistory).where(SmsDeliveryStatusHistory.callback_id == callback_id)
    )
    outbox = db.scalar(select(SmsOutbox).where(SmsOutbox.provider_message_id == provider_message_id))
    if outbox is None:
        raise ValueError("SMS message with specified provider_message_id not found.")

    if existing_cb is not None:
        return outbox, True

    normalized_status = new_status.strip().upper()
    if normalized_status not in {"DELIVERED", "FAILED", "EXPIRED", "UNKNOWN"}:
        raise ValueError("Invalid callback status. Must be DELIVERED, FAILED, EXPIRED, or UNKNOWN.")

    prev = outbox.status
    outbox.status = normalized_status
    if normalized_status == "DELIVERED":
        outbox.delivery_confirmed = True
        outbox.delivered_at = _utc_now()
    elif normalized_status in {"FAILED", "EXPIRED"}:
        outbox.delivery_confirmed = False
        if raw_note:
            outbox.last_error = raw_note

    db.add(
        SmsDeliveryStatusHistory(
            outbox_id=outbox.id,
            callback_id=callback_id,
            previous_status=prev,
            new_status=normalized_status,
            source="provider_callback",
            raw_note=raw_note,
        )
    )
    db.commit()
    db.refresh(outbox)
    realtime_bus.publish("sms_delivery_callback", {"outbox_id": str(outbox.id), "status": outbox.status})
    return outbox, False
