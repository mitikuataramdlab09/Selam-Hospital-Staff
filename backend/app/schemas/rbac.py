from datetime import datetime
from typing import List, Optional
import uuid
from pydantic import BaseModel, Field


class PermissionOut(BaseModel):
    id: uuid.UUID
    permission_name: str
    description: Optional[str] = None
    module_name: str
    created_at: datetime

    model_config = {"from_attributes": True}


class RoleCreate(BaseModel):
    role_name: str = Field(..., min_length=2, max_length=100)
    description: Optional[str] = Field(default=None, max_length=500)


class RoleOut(BaseModel):
    id: uuid.UUID
    role_name: str
    description: Optional[str] = None
    is_system_role: bool
    permissions: List[PermissionOut] = []
    created_at: datetime
    updated_at: datetime


class RolePermissionsUpdate(BaseModel):
    permission_ids: List[uuid.UUID]
