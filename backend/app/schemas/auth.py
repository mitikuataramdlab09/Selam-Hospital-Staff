from datetime import datetime
import re
from typing import List, Literal, Optional
import uuid
from pydantic import BaseModel, ConfigDict, Field, field_validator


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=80)
    password: str = Field(..., min_length=1, max_length=256)
    device_id: Optional[str] = Field(default=None, max_length=120)
    device_name: Optional[str] = Field(default=None, max_length=160)
    platform: Optional[str] = Field(default=None, max_length=40)
    portal: Optional[Literal["staff", "super_admin"]] = Field(default=None)



class PublicRegisterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: str = Field(..., min_length=2, max_length=150)
    username: str = Field(..., min_length=3, max_length=80)
    password: str = Field(..., min_length=1, max_length=128)
    confirm_password: str = Field(..., min_length=1, max_length=128)

    @field_validator("full_name")
    @classmethod
    def validate_full_name_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Full name must be at least 2 characters.")
        return cleaned

    @field_validator("username")
    @classmethod
    def validate_username_format(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if not re.fullmatch(r"[a-z0-9._-]{3,80}", cleaned):
            raise ValueError(
                "Username must be 3–80 characters using lowercase letters, numbers, dots, underscores, or hyphens."
            )
        return cleaned


class PublicRegisterResponse(BaseModel):
    id: uuid.UUID
    full_name: str
    username: str
    role_name: str
    status: Literal["pending_approval", "active"]
    message: str


class SuperAdminSetupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: str = Field(..., min_length=2, max_length=150)
    username: str = Field(..., min_length=3, max_length=80)
    email: Optional[str] = Field(default=None, max_length=150)
    phone_number: Optional[str] = Field(default=None, max_length=40)
    password: str = Field(..., min_length=1, max_length=128)
    confirm_password: str = Field(..., min_length=1, max_length=128)

    @field_validator("full_name")
    @classmethod
    def validate_full_name_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Full name must be at least 2 characters.")
        return cleaned

    @field_validator("username")
    @classmethod
    def validate_username_format(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if not re.fullmatch(r"[a-z0-9._-]{3,80}", cleaned):
            raise ValueError(
                "Username must be 3–80 characters using lowercase letters, numbers, dots, underscores, or hyphens."
            )
        return cleaned

    @field_validator("email")
    @classmethod
    def validate_optional_email(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip().lower()
        if not cleaned:
            return None
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", cleaned):
            raise ValueError("Please enter a valid email address.")
        return cleaned

    @field_validator("phone_number")
    @classmethod
    def validate_optional_phone(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class SuperAdminInvitationCreateRequest(BaseModel):
    intended_username: Optional[str] = Field(default=None, max_length=80)
    intended_full_name: Optional[str] = Field(default=None, max_length=150)
    note: Optional[str] = Field(default=None, max_length=300)
    expires_in_hours: int = Field(default=24, ge=1, le=168)


class SuperAdminInvitationOut(BaseModel):
    id: uuid.UUID
    intended_username: Optional[str] = None
    intended_full_name: Optional[str] = None
    note: Optional[str] = None
    expires_at: datetime
    used_at: Optional[datetime] = None
    is_revoked: bool
    created_at: datetime
    invitation_code: Optional[str] = None


class SuperAdminRegisterRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=150)
    username: str = Field(..., min_length=3, max_length=80)
    temporary_password: str = Field(..., min_length=1, max_length=128)
    confirm_temporary_password: str = Field(..., min_length=1, max_length=128)
    invitation_code: str = Field(..., min_length=8, max_length=128)


class SuperAdminPinChangeRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=256)
    new_password: str = Field(..., min_length=1, max_length=64)
    confirm_password: str = Field(..., min_length=1, max_length=64)


class RefreshRequest(BaseModel):
    refresh_token: Optional[str] = Field(default=None, min_length=10)


class LogoutRequest(BaseModel):
    refresh_token: Optional[str] = Field(default=None)
    all_devices: bool = False


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=256)
    new_password: str = Field(..., min_length=1, max_length=256)
    confirm_password: Optional[str] = Field(default=None, max_length=256)


class PasswordRecoveryRequestIn(BaseModel):
    username: str = Field(..., min_length=1, max_length=80)
    reason: Optional[str] = Field(default=None, max_length=300)


class PasswordRecoveryAuthorizeOut(BaseModel):
    request_id: uuid.UUID
    username: str
    recovery_code: str
    expires_at: datetime


class PasswordRecoveryConfirmIn(BaseModel):
    username: str = Field(..., min_length=1, max_length=80)
    recovery_code: str = Field(..., min_length=6, max_length=128)
    new_password: str = Field(..., min_length=1, max_length=256)
    confirm_password: str = Field(..., min_length=1, max_length=256)


class PasswordRecoveryItemOut(BaseModel):
    id: uuid.UUID
    requested_by_username: str
    status: str
    delivery_channel: Optional[str] = None
    failed_attempts: int = 0
    reason: Optional[str] = None
    requested_ip: Optional[str] = None
    authorized_at: Optional[datetime] = None
    expires_at: Optional[datetime] = None
    used_at: Optional[datetime] = None
    revoked_at: Optional[datetime] = None
    created_at: datetime


class AuthUserOut(BaseModel):
    id: uuid.UUID
    full_name: str
    username: str
    email: Optional[str] = None
    phone_number: Optional[str] = None
    department_id: Optional[uuid.UUID] = None
    department_name: Optional[str] = None
    position: Optional[str] = None
    role_id: uuid.UUID
    role_name: str
    is_active: bool
    is_super_admin: bool
    must_change_password: bool
    permissions: List[str]
    last_login_at: Optional[datetime] = None
    last_password_change_at: Optional[datetime] = None
    created_at: datetime


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int
    user: AuthUserOut


class MfaChallengeOut(BaseModel):
    mfa_required: Literal[True] = True
    mfa_challenge_token: str
    mfa_methods: List[str] = ["totp", "backup_code"]
    expires_in: int = 300
    username: str


class MfaVerifyRequest(BaseModel):
    mfa_challenge_token: str = Field(..., min_length=10, max_length=256)
    code: str = Field(..., min_length=4, max_length=32)
    use_backup_code: bool = False


class MfaStatusOut(BaseModel):
    mfa_enabled: bool
    enrolled_at: Optional[datetime] = None
    last_verified_at: Optional[datetime] = None
    backup_codes_remaining: int = 0


class MfaSetupOut(BaseModel):
    secret: str
    otpauth_uri: str
    issuer: str
    account_name: str


class MfaEnableRequest(BaseModel):
    totp_code: str = Field(..., min_length=6, max_length=12)


class MfaEnableOut(BaseModel):
    mfa_enabled: bool
    backup_codes: List[str]
    message: str


class MfaDisableRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=256)
    code: str = Field(..., min_length=4, max_length=32)


class SessionOut(BaseModel):
    session_id: str
    device_id: Optional[str] = None
    device_name: str
    platform: str
    ip_address: Optional[str] = None
    user_agent: Optional[str] = None
    created_at: datetime
    last_active_at: Optional[datetime] = None
    expires_at: datetime
    revoked_at: Optional[datetime] = None
    status: Literal["active", "revoked", "expired"]
    is_current: bool = False

