from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import func, or_, select, text
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.core.config import get_settings
from app.core.database import get_db
from app.core.permissions import get_user_permissions, require_permissions
from app.models.audit import AuditLog, SyncRecord, SystemSetting
from app.models.organization import OrganizationProfile
from app.models.rbac import Permission, Role
from app.models.user import User
from app.schemas.audit import (
    AuditLogListResponse,
    AuditLogOut,
    DashboardSummaryOut,
    SystemSettingOut,
    SystemSettingUpdate,
)
from app.services.audit_service import record_audit_log


router = APIRouter(tags=["Audit & Administration"])


def _to_audit_out(entry: AuditLog) -> AuditLogOut:
    return AuditLogOut(
        id=entry.id,
        user_id=entry.user_id,
        username=entry.user.username if entry.user else None,
        user_full_name=entry.user.full_name if entry.user else None,
        user_role=entry.user_role,
        workstation=entry.workstation,
        action=entry.action,
        module_name=entry.module_name,
        record_type=entry.record_type,
        record_id=entry.record_id,
        transaction_id=entry.transaction_id,
        description=entry.description,
        before_values=entry.before_values,
        after_values=entry.after_values,
        reason=entry.reason,
        approval_record=entry.approval_record,
        severity=entry.severity,
        ip_address=entry.ip_address,
        user_agent=entry.user_agent,
        created_at=entry.created_at,
    )


@router.get("/audit-logs", response_model=AuditLogListResponse, summary="Query immutable administrative and security audit logs")
def list_audit_logs(
    module_name: Optional[str] = Query(default=None, max_length=80),
    action: Optional[str] = Query(default=None, max_length=80),
    severity: Optional[str] = Query(default=None, max_length=24),
    search: Optional[str] = Query(default=None, max_length=120),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(require_permissions("audit_logs.view")),
    db: Session = Depends(get_db),
):
    stmt = select(AuditLog)
    count_stmt = select(func.count(AuditLog.id))

    if module_name:
        stmt = stmt.where(AuditLog.module_name == module_name.strip())
        count_stmt = count_stmt.where(AuditLog.module_name == module_name.strip())
    if action:
        stmt = stmt.where(AuditLog.action == action.strip())
        count_stmt = count_stmt.where(AuditLog.action == action.strip())
    if severity:
        stmt = stmt.where(AuditLog.severity == severity.strip())
        count_stmt = count_stmt.where(AuditLog.severity == severity.strip())
    if search:
        pattern = f"%{search.strip()}%"
        cond = or_(
            AuditLog.description.ilike(pattern),
            AuditLog.action.ilike(pattern),
            AuditLog.record_type.ilike(pattern),
            AuditLog.record_id.ilike(pattern),
            AuditLog.transaction_id.ilike(pattern),
        )
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = db.scalar(count_stmt) or 0
    rows = db.scalars(
        stmt.order_by(AuditLog.created_at.desc()).offset(offset).limit(limit)
    ).all()

    return AuditLogListResponse(
        items=[_to_audit_out(r) for r in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/dashboard/summary", response_model=DashboardSummaryOut, summary="Load real Phase 1 operational and security summary")
def get_dashboard_summary(
    current_user: User = Depends(require_permissions("dashboard.view")),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    db.execute(text("SELECT 1"))

    profile = db.scalar(select(OrganizationProfile).limit(1))
    completion_fields = [
        "organization_name",
        "cafeteria_name",
        "hospital_name",
        "logo_url",
        "address",
        "city",
        "region",
        "phone_number",
        "email",
        "cafeteria_manager_name",
        "tin_number",
        "business_license_number",
        "opening_hours",
        "closing_hours",
    ]
    if profile:
        filled = sum(1 for f in completion_fields if getattr(profile, f))
        completion_pct = int(round((filled / len(completion_fields)) * 100))
        org_configured = bool(
            profile.organization_name and profile.cafeteria_name and profile.hospital_name
        )
    else:
        completion_pct = 0
        org_configured = False

    total_users = db.scalar(select(func.count(User.id))) or 0
    active_users = db.scalar(select(func.count(User.id)).where(User.is_active.is_(True))) or 0
    inactive_users = total_users - active_users
    available_roles = db.scalar(select(func.count(Role.id))) or 0
    total_permissions = db.scalar(select(func.count(Permission.id))) or 0
    pending_sync_records = (
        db.scalar(select(func.count(SyncRecord.id)).where(SyncRecord.sync_status == "pending")) or 0
    )

    granted = get_user_permissions(current_user)
    recent_logs: List[AuditLogOut] = []
    if current_user.is_super_admin or "audit_logs.view" in granted:
        rows = db.scalars(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(10)).all()
        recent_logs = [_to_audit_out(r) for r in rows]

    return DashboardSummaryOut(
        organization_configured=org_configured,
        organization_completion_percentage=completion_pct,
        organization_name=profile.organization_name if profile else None,
        cafeteria_name=profile.cafeteria_name if profile else None,
        total_users=total_users,
        active_users=active_users,
        inactive_users=inactive_users,
        available_roles=available_roles,
        total_permissions=total_permissions,
        pending_sync_records=pending_sync_records,
        recent_audit_logs=recent_logs,
        database_status="connected",
        deployment_node_mode=settings.DEPLOYMENT_NODE_MODE,
        node_device_id=settings.NODE_DEVICE_ID,
        timezone=profile.timezone if profile else "Africa/Addis_Ababa",
        currency_code=profile.currency_code if profile else "ETB",
    )


@router.get("/system-settings", response_model=List[SystemSettingOut], summary="List non-secret system settings")
def list_system_settings(
    current_user: User = Depends(require_permissions("system.settings.view")),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(SystemSetting).order_by(SystemSetting.setting_key.asc())).all()
    return [SystemSettingOut.model_validate(r) for r in rows]


@router.put("/system-settings/{setting_key}", response_model=SystemSettingOut, summary="Update a non-secret system setting")
def update_system_setting(
    setting_key: str,
    payload: SystemSettingUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("system.settings.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    if setting_key.startswith("footer_") and not current_user.is_super_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only a Super Admin can modify footer branding and quality commitment settings.",
        )
    setting = db.scalar(select(SystemSetting).where(SystemSetting.setting_key == setting_key))
    if setting is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="System setting not found.")

    old_val = setting.setting_value
    setting.setting_value = payload.setting_value.strip()
    if payload.description is not None:
        setting.description = payload.description.strip()
    setting.updated_by = current_user.id

    record_audit_log(
        db,
        user_id=current_user.id,
        action="SYSTEM_SETTING_UPDATED",
        module_name="system",
        record_type="system_setting",
        record_id=setting_key,
        description=f"Updated setting '{setting_key}' from '{old_val}' to '{setting.setting_value}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(setting)
    return SystemSettingOut.model_validate(setting)
