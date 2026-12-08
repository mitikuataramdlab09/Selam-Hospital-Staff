from typing import Any, Optional
import uuid
from sqlalchemy.orm import Session

from app.models.audit import AuditLog


def record_audit_log(
    db: Session,
    *,
    user_id: Optional[uuid.UUID],
    action: str,
    module_name: str,
    record_type: str,
    record_id: Optional[str],
    description: str,
    ip_address: Optional[str] = None,
    user_agent: Optional[str] = None,
    user_role: Optional[str] = None,
    workstation: Optional[str] = None,
    transaction_id: Optional[str] = None,
    before_values: Optional[dict[str, Any]] = None,
    after_values: Optional[dict[str, Any]] = None,
    reason: Optional[str] = None,
    approval_record: Optional[str] = None,
    severity: str = "info",
) -> AuditLog:
    entry = AuditLog(
        user_id=user_id,
        user_role=user_role[:100] if user_role else None,
        workstation=workstation[:120] if workstation else None,
        action=action,
        module_name=module_name,
        record_type=record_type,
        record_id=str(record_id) if record_id is not None else None,
        transaction_id=str(transaction_id)[:120] if transaction_id else None,
        description=description,
        before_values=before_values,
        after_values=after_values,
        reason=reason,
        approval_record=approval_record[:120] if approval_record else None,
        severity=severity,
        ip_address=ip_address[:64] if ip_address else None,
        user_agent=user_agent[:512] if user_agent else None,
    )
    db.add(entry)
    return entry
