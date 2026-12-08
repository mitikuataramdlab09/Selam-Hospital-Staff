from datetime import datetime
import re
from typing import Optional
import uuid
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


USERNAME_RE = re.compile(r"^[a-z0-9._-]{3,80}$")


class UserCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: str = Field(..., min_length=2, max_length=150)
    username: str = Field(..., min_length=3, max_length=80)
    email: Optional[EmailStr] = None
    phone_number: Optional[str] = Field(default=None, max_length=40)
    department_id: Optional[uuid.UUID] = None
    position: Optional[str] = Field(default=None, max_length=120)
    employee_code: Optional[str] = Field(default=None, max_length=32)
    password: str = Field(..., min_length=1, max_length=256)
    confirm_password: Optional[str] = Field(default=None, min_length=1, max_length=256)
    role_id: uuid.UUID
    is_active: bool = True
    must_change_password: bool = True

    @field_validator("full_name")
    @classmethod
    def validate_full_name(cls, v: str) -> str:
        cleaned = v.strip()
        if len(cleaned) < 2:
            raise ValueError("Employee full name must be at least 2 characters.")
        return cleaned

    @field_validator("username")
    @classmethod
    def validate_username(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if not USERNAME_RE.match(cleaned):
            raise ValueError("Username may contain only letters, numbers, '.', '_', and '-' (3-80 chars).")
        return cleaned

    @field_validator("email", mode="before")
    @classmethod
    def empty_email_to_none(cls, v):
        if isinstance(v, str) and not v.strip():
            return None
        return v

    @field_validator("phone_number", "position", "employee_code", mode="before")
    @classmethod
    def empty_str_to_none(cls, v):
        if isinstance(v, str) and not v.strip():
            return None
        return v.strip() if isinstance(v, str) else v


class UserUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: Optional[str] = Field(default=None, min_length=2, max_length=150)
    email: Optional[EmailStr] = None
    phone_number: Optional[str] = Field(default=None, max_length=40)
    department_id: Optional[uuid.UUID] = None
    position: Optional[str] = Field(default=None, max_length=120)
    role_id: Optional[uuid.UUID] = None
    must_change_password: Optional[bool] = None

    @field_validator("email", mode="before")
    @classmethod
    def empty_email_to_none(cls, v):
        if isinstance(v, str) and not v.strip():
            return None
        return v

    @field_validator("phone_number", "position", mode="before")
    @classmethod
    def empty_str_to_none(cls, v):
        if isinstance(v, str) and not v.strip():
            return None
        return v.strip() if isinstance(v, str) else v


class UserStatusUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    is_active: bool


class UserResetPasswordIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    temporary_password: str = Field(..., min_length=1, max_length=256)
    confirm_temporary_password: str = Field(..., min_length=1, max_length=256)
    revoke_sessions: bool = True


class UserOut(BaseModel):
    id: uuid.UUID
    full_name: str
    username: str
    email: Optional[str] = None
    phone_number: Optional[str] = None
    department_id: Optional[uuid.UUID] = None
    department_name: Optional[str] = None
    position: Optional[str] = None
    employee_code: Optional[str] = None
    role_id: uuid.UUID
    role_name: str
    is_active: bool
    is_super_admin: bool
    must_change_password: bool
    last_login_at: Optional[datetime] = None
    last_password_change_at: Optional[datetime] = None
    created_by: Optional[uuid.UUID] = None
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}
