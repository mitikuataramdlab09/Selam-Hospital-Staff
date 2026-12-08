from pathlib import Path
import re
import uuid
from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.core.config import get_settings
from app.core.database import get_db
from app.core.permissions import require_permissions, require_super_admin
from app.models.audit import SystemSetting
from app.models.organization import LicenseConfiguration, OrganizationProfile
from app.models.user import User
from app.schemas.organization import (
    LicenseConfigurationOut,
    LicenseConfigurationUpdate,
    OrganizationProfileCreate,
    OrganizationProfileOut,
    OrganizationProfileUpdate,
    PublicSystemInfoOut,
)
from app.services.audit_service import record_audit_log


router = APIRouter(prefix="/organization", tags=["Organization Profile"])

SAFE_LOGO_FILENAME_RE = re.compile(r"^logo_[a-f0-9]{32}\.(png|jpg|webp)$")

COMPLETION_FIELDS = [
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


def _detect_image_extension(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def _get_or_create_empty_profile(db: Session) -> OrganizationProfile:
    profile = db.scalar(select(OrganizationProfile).limit(1))
    if profile is None:
        profile = OrganizationProfile(
            country="Ethiopia",
            currency_code="ETB",
            timezone="Africa/Addis_Ababa",
            default_language="English",
            is_active=True,
        )
        db.add(profile)
        db.commit()
        db.refresh(profile)
    return profile


def _get_or_create_license_config(db: Session) -> LicenseConfiguration:
    cfg = db.scalar(select(LicenseConfiguration).limit(1))
    if cfg is None:
        cfg = LicenseConfiguration()
        db.add(cfg)
        db.commit()
        db.refresh(cfg)
    return cfg


DEFAULT_FOOTER_COMMITMENT = {
    "footer_commitment_title_en": "OUR COMMITMENT TO QUALITY",
    "footer_commitment_body_en": (
        "We are dedicated to serving Selam Hospital and its community with fresh, hygienic, nutritious, "
        "and high-quality food and beverages. We strive to provide excellent customer service, "
        "a welcoming environment, and a satisfying experience for every customer."
    ),
    "footer_commitment_title_am": "የጥራት እና የአገልግሎት ቃል ኪዳናችን",
    "footer_commitment_body_am": (
        "ለሰላም ሆስፒታልና ለካፌተሪያችን ተጠቃሚዎች ትኩስ፣ ንጹህ፣ ገንቢና ጥራት ያለው ምግብና መጠጥ ለማቅረብ ቁርጠኞች ነን። "
        "እያንዳንዱ ተጠቃሚ የሚያረካ አገልግሎት፣ ምቹ አካባቢና አስደሳች ተሞክሮ እንዲያገኝ በጥራትና በኃላፊነት እንሰራለን።"
    ),
}


def _load_footer_commitment(db: Session) -> dict[str, str]:
    keys = list(DEFAULT_FOOTER_COMMITMENT.keys())
    rows = db.scalars(select(SystemSetting).where(SystemSetting.setting_key.in_(keys))).all()
    values = dict(DEFAULT_FOOTER_COMMITMENT)
    for row in rows:
        if row.setting_value and row.setting_value.strip():
            values[row.setting_key] = row.setting_value.strip()
    return values


def _upsert_footer_setting(db: Session, key: str, value: str, user_id: uuid.UUID) -> None:
    row = db.scalar(select(SystemSetting).where(SystemSetting.setting_key == key))
    if row is None:
        db.add(
            SystemSetting(
                setting_key=key,
                setting_value=value,
                description=f"Super Admin configurable footer setting ({key})",
                is_public=True,
                updated_by=user_id,
            )
        )
    else:
        row.setting_value = value
        row.updated_by = user_id


def _resolve_licensed_name(cfg: LicenseConfiguration | None, profile: OrganizationProfile | None) -> str:
    if cfg and cfg.licensed_organization_name and cfg.licensed_organization_name.strip():
        return cfg.licensed_organization_name.strip()
    if profile and profile.organization_name and profile.organization_name.strip():
        return profile.organization_name.strip()
    if profile and profile.cafeteria_name and profile.cafeteria_name.strip():
        return profile.cafeteria_name.strip()
    return "SELAM HOSPITAL CAFETERIA"


def _to_license_out(
    cfg: LicenseConfiguration,
    profile: OrganizationProfile | None,
    db: Session,
) -> LicenseConfigurationOut:
    licensed_name = _resolve_licensed_name(cfg, profile)
    commitment = _load_footer_commitment(db)
    return LicenseConfigurationOut(
        id=cfg.id,
        licensed_organization_name=licensed_name,
        license_status=cfg.license_status,
        notes=cfg.notes,
        commitment_title_en=commitment["footer_commitment_title_en"],
        commitment_body_en=commitment["footer_commitment_body_en"],
        commitment_title_am=commitment["footer_commitment_title_am"],
        commitment_body_am=commitment["footer_commitment_body_am"],
        is_configured=bool(licensed_name or cfg.license_status),
        updated_at=cfg.updated_at,
        updated_by=cfg.updated_by,
        updated_by_name=cfg.updated_by_user.full_name if cfg.updated_by_user else None,
    )


def _to_org_out(profile: OrganizationProfile) -> OrganizationProfileOut:
    filled = sum(1 for field in COMPLETION_FIELDS if getattr(profile, field))
    completion_pct = int(round((filled / len(COMPLETION_FIELDS)) * 100))
    is_configured = bool(
        profile.organization_name and profile.cafeteria_name and profile.hospital_name
    )
    return OrganizationProfileOut(
        id=profile.id,
        organization_name=profile.organization_name,
        cafeteria_name=profile.cafeteria_name,
        hospital_name=profile.hospital_name,
        logo_url=profile.logo_url,
        address=profile.address,
        city=profile.city,
        region=profile.region,
        country=profile.country,
        phone_number=profile.phone_number,
        alternative_phone=profile.alternative_phone,
        email=profile.email,
        website=profile.website,
        cafeteria_manager_name=profile.cafeteria_manager_name,
        tin_number=profile.tin_number,
        business_license_number=profile.business_license_number,
        opening_hours=profile.opening_hours,
        closing_hours=profile.closing_hours,
        currency_code=profile.currency_code,
        timezone=profile.timezone,
        default_language=profile.default_language,
        is_active=profile.is_active,
        is_configured=is_configured,
        completion_percentage=completion_pct,
        created_at=profile.created_at,
        updated_at=profile.updated_at,
        updated_by=profile.updated_by,
        updated_by_name=profile.updated_by_user.full_name if profile.updated_by_user else None,
    )


def _apply_profile_payload(
    profile: OrganizationProfile,
    payload: OrganizationProfileCreate | OrganizationProfileUpdate,
    user: User,
) -> None:
    profile.organization_name = payload.organization_name.strip()
    profile.cafeteria_name = payload.cafeteria_name.strip()
    profile.hospital_name = payload.hospital_name.strip()
    profile.address = payload.address.strip() if payload.address else None
    profile.city = payload.city.strip() if payload.city else None
    profile.region = payload.region.strip() if payload.region else None
    profile.country = payload.country.strip()
    profile.phone_number = payload.phone_number.strip() if payload.phone_number else None
    profile.alternative_phone = payload.alternative_phone.strip() if payload.alternative_phone else None
    profile.email = str(payload.email) if payload.email else None
    profile.website = payload.website.strip() if payload.website else None
    profile.cafeteria_manager_name = (
        payload.cafeteria_manager_name.strip() if payload.cafeteria_manager_name else None
    )
    profile.tin_number = payload.tin_number.strip() if payload.tin_number else None
    profile.business_license_number = (
        payload.business_license_number.strip() if payload.business_license_number else None
    )
    profile.opening_hours = payload.opening_hours
    profile.closing_hours = payload.closing_hours
    profile.currency_code = payload.currency_code.strip().upper()
    profile.timezone = payload.timezone.strip()
    profile.default_language = payload.default_language
    profile.is_active = payload.is_active
    profile.updated_by = user.id


@router.get("/public-info", response_model=PublicSystemInfoOut, summary="Public safe system & license display info")
def get_public_system_info(db: Session = Depends(get_db)):
    settings = get_settings()
    profile = db.scalar(select(OrganizationProfile).limit(1))
    cfg = db.scalar(select(LicenseConfiguration).limit(1))
    licensed_name = _resolve_licensed_name(cfg, profile)
    commitment = _load_footer_commitment(db)
    return PublicSystemInfoOut(
        app_name=settings.APP_NAME,
        app_version="3.1.0",
        organization_name=profile.organization_name if profile else None,
        cafeteria_name=profile.cafeteria_name if profile else None,
        hospital_name=profile.hospital_name if profile else None,
        logo_url=profile.logo_url if profile else None,
        licensed_organization_name=licensed_name,
        license_status=cfg.license_status if cfg else None,
        commitment_title_en=commitment["footer_commitment_title_en"],
        commitment_body_en=commitment["footer_commitment_body_en"],
        commitment_title_am=commitment["footer_commitment_title_am"],
        commitment_body_am=commitment["footer_commitment_body_am"],
    )


@router.get("/license", response_model=LicenseConfigurationOut, summary="View license configuration")
def get_license_configuration(
    current_user: User = Depends(require_permissions("organization.view")),
    db: Session = Depends(get_db),
):
    profile = db.scalar(select(OrganizationProfile).limit(1))
    cfg = _get_or_create_license_config(db)
    return _to_license_out(cfg, profile, db)


@router.put("/license", response_model=LicenseConfigurationOut, summary="Update license & footer configuration (Super Admin only)")
def update_license_configuration(
    payload: LicenseConfigurationUpdate,
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    cfg = _get_or_create_license_config(db)
    profile = db.scalar(select(OrganizationProfile).limit(1))

    cfg.licensed_organization_name = (
        payload.licensed_organization_name.strip()
        if payload.licensed_organization_name and payload.licensed_organization_name.strip()
        else None
    )
    cfg.license_status = (
        payload.license_status.strip()
        if payload.license_status and payload.license_status.strip()
        else None
    )
    cfg.notes = payload.notes.strip() if payload.notes and payload.notes.strip() else None
    cfg.updated_by = current_user.id

    commitment_map = {
        "footer_commitment_title_en": payload.commitment_title_en,
        "footer_commitment_body_en": payload.commitment_body_en,
        "footer_commitment_title_am": payload.commitment_title_am,
        "footer_commitment_body_am": payload.commitment_body_am,
    }
    for key, val in commitment_map.items():
        if val is not None and val.strip():
            _upsert_footer_setting(db, key, val.strip(), current_user.id)

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="Super Admin",
        action="LICENSE_CONFIG_UPDATED",
        module_name="organization",
        record_type="license_configuration",
        record_id=str(cfg.id),
        description=f"License & footer branding configuration updated by Super Admin '{current_user.username}'.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(cfg)
    return _to_license_out(cfg, profile, db)


@router.get("/profile", response_model=OrganizationProfileOut, summary="Get organization profile")
def get_organization_profile(
    current_user: User = Depends(require_permissions("organization.view")),
    db: Session = Depends(get_db),
):
    profile = _get_or_create_empty_profile(db)
    return _to_org_out(profile)


@router.post(
    "/profile",
    response_model=OrganizationProfileOut,
    status_code=status.HTTP_201_CREATED,
    summary="Create or initialize organization profile",
)
def create_organization_profile(
    payload: OrganizationProfileCreate,
    request: Request,
    current_user: User = Depends(require_permissions("organization.update")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    profile = _get_or_create_empty_profile(db)
    was_configured = bool(profile.organization_name)

    _apply_profile_payload(profile, payload, current_user)
    record_audit_log(
        db,
        user_id=current_user.id,
        action="ORGANIZATION_PROFILE_UPDATED" if was_configured else "ORGANIZATION_PROFILE_CREATED",
        module_name="organization",
        record_type="organization_profile",
        record_id=str(profile.id),
        description=f"Organization profile saved for '{profile.organization_name}' ({profile.cafeteria_name}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(profile)
    return _to_org_out(profile)


@router.put("/profile", response_model=OrganizationProfileOut, summary="Update organization profile")
def update_organization_profile(
    payload: OrganizationProfileUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("organization.update")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    profile = _get_or_create_empty_profile(db)

    _apply_profile_payload(profile, payload, current_user)
    record_audit_log(
        db,
        user_id=current_user.id,
        action="ORGANIZATION_PROFILE_UPDATED",
        module_name="organization",
        record_type="organization_profile",
        record_id=str(profile.id),
        description=f"Organization profile updated by '{current_user.username}' for '{profile.organization_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(profile)
    return _to_org_out(profile)


@router.post("/logo", response_model=OrganizationProfileOut, summary="Upload and validate organization logo")
async def upload_organization_logo(
    request: Request,
    file: UploadFile = File(...),
    current_user: User = Depends(require_permissions("organization.update")),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    ip_address, user_agent = get_client_meta(request)

    raw = await file.read(settings.MAX_LOGO_SIZE_BYTES + 1)
    if not raw:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded file is empty.")
    if len(raw) > settings.MAX_LOGO_SIZE_BYTES:
        max_mb = round(settings.MAX_LOGO_SIZE_BYTES / (1024 * 1024), 2)
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Logo exceeds maximum allowed size of {max_mb} MB.",
        )

    ext = _detect_image_extension(raw)
    if ext is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported logo format. Allowed formats: PNG, JPEG, WEBP.",
        )

    logos_dir = (Path(settings.UPLOAD_DIR) / "logos").resolve()
    logos_dir.mkdir(parents=True, exist_ok=True)

    safe_filename = f"logo_{uuid.uuid4().hex}.{ext}"
    target_path = (logos_dir / safe_filename).resolve()
    if not target_path.is_relative_to(logos_dir):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid upload path.")

    target_path.write_bytes(raw)

    profile = _get_or_create_empty_profile(db)
    profile.logo_url = f"{settings.API_V1_PREFIX}/organization/logo/{safe_filename}"
    profile.updated_by = current_user.id

    record_audit_log(
        db,
        user_id=current_user.id,
        action="ORGANIZATION_LOGO_UPDATED",
        module_name="organization",
        record_type="organization_profile",
        record_id=str(profile.id),
        description=f"Organization logo updated ({safe_filename}, {len(raw)} bytes).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(profile)
    return _to_org_out(profile)


@router.get("/logo/{filename}", summary="Serve uploaded organization logo securely")
def get_organization_logo(filename: str):
    if not SAFE_LOGO_FILENAME_RE.match(filename):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Logo not found.")

    settings = get_settings()
    logos_dir = (Path(settings.UPLOAD_DIR) / "logos").resolve()
    file_path = (logos_dir / filename).resolve()
    if not file_path.is_relative_to(logos_dir) or not file_path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Logo not found.")

    return FileResponse(path=str(file_path))

