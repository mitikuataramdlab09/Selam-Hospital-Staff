from datetime import datetime
import re
from typing import Optional
import uuid
from pydantic import BaseModel, EmailStr, Field, field_validator


TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


class OrganizationProfileBase(BaseModel):
    organization_name: str = Field(..., min_length=2, max_length=200)
    cafeteria_name: str = Field(..., min_length=2, max_length=200)
    hospital_name: str = Field(..., min_length=2, max_length=200)
    address: Optional[str] = Field(default=None, max_length=300)
    city: Optional[str] = Field(default=None, max_length=120)
    region: Optional[str] = Field(default=None, max_length=120)
    country: str = Field(default="Ethiopia", min_length=2, max_length=120)
    phone_number: Optional[str] = Field(default=None, max_length=40)
    alternative_phone: Optional[str] = Field(default=None, max_length=40)
    email: Optional[EmailStr] = None
    website: Optional[str] = Field(default=None, max_length=255)
    cafeteria_manager_name: Optional[str] = Field(default=None, max_length=150)
    tin_number: Optional[str] = Field(default=None, max_length=80)
    business_license_number: Optional[str] = Field(default=None, max_length=80)
    opening_hours: Optional[str] = Field(default=None, max_length=40)
    closing_hours: Optional[str] = Field(default=None, max_length=40)
    currency_code: str = Field(default="ETB", min_length=3, max_length=10)
    timezone: str = Field(default="Africa/Addis_Ababa", min_length=2, max_length=64)
    default_language: str = Field(default="English", min_length=2, max_length=32)
    is_active: bool = True

    @field_validator("email", mode="before")
    @classmethod
    def normalize_empty_email(cls, v):
        if isinstance(v, str) and not v.strip():
            return None
        return v

    @field_validator("opening_hours", "closing_hours")
    @classmethod
    def validate_time_hhmm(cls, v: Optional[str]) -> Optional[str]:
        if v is None or not v.strip():
            return None
        cleaned = v.strip()
        if not TIME_RE.match(cleaned):
            raise ValueError("Time must be in 24-hour HH:MM format (e.g., 06:30 or 20:00).")
        return cleaned

    @field_validator("website")
    @classmethod
    def validate_website(cls, v: Optional[str]) -> Optional[str]:
        if v is None or not v.strip():
            return None
        cleaned = v.strip()
        if not (cleaned.startswith("https://") or cleaned.startswith("http://")):
            raise ValueError("Website URL must begin with http:// or https://")
        return cleaned

    @field_validator("default_language")
    @classmethod
    def validate_language(cls, v: str) -> str:
        allowed = {"English", "Amharic"}
        if v not in allowed:
            raise ValueError("default_language must be 'English' or 'Amharic'.")
        return v


class OrganizationProfileCreate(OrganizationProfileBase):
    pass


class OrganizationProfileUpdate(OrganizationProfileBase):
    pass


class OrganizationProfileOut(BaseModel):
    id: uuid.UUID
    organization_name: Optional[str] = None
    cafeteria_name: Optional[str] = None
    hospital_name: Optional[str] = None
    logo_url: Optional[str] = None
    address: Optional[str] = None
    city: Optional[str] = None
    region: Optional[str] = None
    country: str
    phone_number: Optional[str] = None
    alternative_phone: Optional[str] = None
    email: Optional[str] = None
    website: Optional[str] = None
    cafeteria_manager_name: Optional[str] = None
    tin_number: Optional[str] = None
    business_license_number: Optional[str] = None
    opening_hours: Optional[str] = None
    closing_hours: Optional[str] = None
    currency_code: str
    timezone: str
    default_language: str
    is_active: bool
    is_configured: bool
    completion_percentage: int
    created_at: datetime
    updated_at: datetime
    updated_by: Optional[uuid.UUID] = None
    updated_by_name: Optional[str] = None


class LicenseConfigurationUpdate(BaseModel):
    licensed_organization_name: Optional[str] = Field(default=None, max_length=200)
    license_status: Optional[str] = Field(default=None, max_length=64)
    notes: Optional[str] = Field(default=None, max_length=500)
    commitment_title_en: Optional[str] = Field(default=None, max_length=200)
    commitment_body_en: Optional[str] = Field(default=None, max_length=1000)
    commitment_title_am: Optional[str] = Field(default=None, max_length=200)
    commitment_body_am: Optional[str] = Field(default=None, max_length=1000)


class LicenseConfigurationOut(BaseModel):
    id: uuid.UUID
    licensed_organization_name: Optional[str] = None
    license_status: Optional[str] = None
    notes: Optional[str] = None
    commitment_title_en: Optional[str] = None
    commitment_body_en: Optional[str] = None
    commitment_title_am: Optional[str] = None
    commitment_body_am: Optional[str] = None
    is_configured: bool
    updated_at: datetime
    updated_by: Optional[uuid.UUID] = None
    updated_by_name: Optional[str] = None


class PublicSystemInfoOut(BaseModel):
    app_name: str
    app_version: str
    organization_name: Optional[str] = None
    cafeteria_name: Optional[str] = None
    hospital_name: Optional[str] = None
    logo_url: Optional[str] = None
    licensed_organization_name: Optional[str] = None
    license_status: Optional[str] = None
    commitment_title_en: str
    commitment_body_en: str
    commitment_title_am: str
    commitment_body_am: str

