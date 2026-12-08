from datetime import datetime
from typing import Any, Dict, List, Optional
import uuid
from pydantic import BaseModel, Field


class AuditLogOut(BaseModel):
    id: uuid.UUID
    user_id: Optional[uuid.UUID] = None
    username: Optional[str] = None
    user_full_name: Optional[str] = None
    user_role: Optional[str] = None
    workstation: Optional[str] = None
    action: str
    module_name: str
    record_type: str
    record_id: Optional[str] = None
    transaction_id: Optional[str] = None
    description: str
    before_values: Optional[Dict[str, Any]] = None
    after_values: Optional[Dict[str, Any]] = None
    reason: Optional[str] = None
    approval_record: Optional[str] = None
    severity: str = "info"
    ip_address: Optional[str] = None
    user_agent: Optional[str] = None
    created_at: datetime


class AuditLogListResponse(BaseModel):
    items: List[AuditLogOut]
    total: int
    limit: int
    offset: int


class SystemSettingOut(BaseModel):
    id: uuid.UUID
    setting_key: str
    setting_value: str
    description: Optional[str] = None
    is_public: bool
    updated_at: datetime

    model_config = {"from_attributes": True}


class SystemSettingUpdate(BaseModel):
    setting_value: str = Field(..., min_length=1, max_length=1000)
    description: Optional[str] = Field(default=None, max_length=500)


class DashboardSummaryOut(BaseModel):
    organization_configured: bool
    organization_completion_percentage: int
    organization_name: Optional[str] = None
    cafeteria_name: Optional[str] = None
    total_users: int
    active_users: int
    inactive_users: int
    available_roles: int
    total_permissions: int
    pending_sync_records: int
    recent_audit_logs: List[AuditLogOut]
    database_status: str
    deployment_node_mode: str
    node_device_id: str
    timezone: str
    currency_code: str
