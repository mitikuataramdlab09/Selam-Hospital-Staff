import json
import re
from datetime import timedelta
import secrets
from typing import Optional, Union
from urllib.parse import urlparse
import uuid
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta, get_current_user
from app.core.config import AUTH_POLICY_FLAGS, get_settings
from app.core.database import get_db
from app.core.permissions import get_user_permissions, require_super_admin
from app.core.security import (
    auth_rate_limiter,
    build_otpauth_uri,
    create_access_token,
    create_refresh_token,
    decode_token,
    generate_mfa_backup_codes,
    generate_mfa_challenge_token,
    generate_totp_secret,
    hash_password,
    hash_token,
    needs_rehash,
    resolve_device_meta,
    utc_now,
    validate_password_strength,
    validate_strict_lowercase_password,
    validate_super_admin_initial_password,
    validate_super_admin_pin,
    verify_password,
    verify_totp_code,
)
from app.models.audit import AuditLog
from app.models.financial_security import FinancialAlert, SmsOutbox
from app.models.rbac import Role
from app.models.user import (
    MfaChallenge,
    PasswordRecoveryToken,
    RefreshToken,
    SuperAdminInvitation,
    User,
    UserMfaSetting,
)
from app.schemas.auth import (
    AuthUserOut,
    ChangePasswordRequest,
    LoginRequest,
    LogoutRequest,
    MfaChallengeOut,
    MfaDisableRequest,
    MfaEnableOut,
    MfaEnableRequest,
    MfaSetupOut,
    MfaStatusOut,
    MfaVerifyRequest,
    PasswordRecoveryAuthorizeOut,
    PasswordRecoveryConfirmIn,
    PasswordRecoveryItemOut,
    PasswordRecoveryRequestIn,
    RefreshRequest,
    SessionOut,
    SuperAdminInvitationCreateRequest,
    SuperAdminInvitationOut,
    SuperAdminPinChangeRequest,
    SuperAdminRegisterRequest,
    SuperAdminSetupRequest,
    TokenResponse,
)
from app.services.audit_service import record_audit_log
from app.services.bootstrap import (
    create_first_super_admin,
    is_initial_setup_completed,
    seed_rbac_and_defaults,
)


router = APIRouter(prefix="/auth", tags=["Authentication"])

REFRESH_COOKIE_NAME = "selam_refresh_token"
REFRESH_COOKIE_PATH = "/api/v1/auth"


def _is_https_request(request: Request) -> bool:
    forwarded = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    if forwarded:
        return forwarded == "https"
    return request.url.scheme.lower() == "https"


def _set_refresh_cookie(
    request: Request,
    response: Response,
    refresh_token: str,
    max_age_seconds: int,
) -> None:
    is_https = _is_https_request(request)
    response.set_cookie(
        key=REFRESH_COOKIE_NAME,
        value=refresh_token,
        httponly=True,
        secure=is_https,
        samesite="none" if is_https else "lax",
        path=REFRESH_COOKIE_PATH,
        max_age=max(max_age_seconds, 60),
    )


def _clear_refresh_cookie(request: Request, response: Response) -> None:
    is_https = _is_https_request(request)
    response.delete_cookie(
        key=REFRESH_COOKIE_NAME,
        path=REFRESH_COOKIE_PATH,
        secure=is_https,
        samesite="none" if is_https else "lax",
        httponly=True,
    )


def _verify_cookie_csrf(request: Request) -> None:
    x_requested_with = request.headers.get("x-requested-with", "").strip().lower()
    if x_requested_with == "xmlhttprequest":
        return

    origin = request.headers.get("origin", "").strip()
    host = request.headers.get("host", "").strip().lower()
    if origin and host:
        parsed_origin = urlparse(origin)
        if parsed_origin.netloc.lower() == host:
            return
        settings = get_settings()
        if origin in settings.cors_origins_list:
            return

    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Missing CSRF verification header for session refresh.",
    )


def _build_auth_user_out(user: User) -> AuthUserOut:
    return AuthUserOut(
        id=user.id,
        full_name=user.full_name,
        username=user.username,
        email=user.email,
        phone_number=user.phone_number,
        department_id=user.department_id,
        department_name=user.department.department_name if user.department else None,
        position=user.position,
        role_id=user.role_id,
        role_name=user.role.role_name if user.role else "Unassigned",
        is_active=user.is_active,
        is_super_admin=user.is_super_admin,
        must_change_password=user.must_change_password,
        permissions=sorted(get_user_permissions(user)),
        last_login_at=user.last_login_at,
        last_password_change_at=user.last_password_change_at,
        created_at=user.created_at,
    )


@router.get("/bootstrap-status", summary="Check whether initial Super Admin setup is completed")
def get_bootstrap_status(db: Session = Depends(get_db)):
    setup_completed = is_initial_setup_completed(db)
    return {
        "super_admin_initialized": setup_completed,
        "initial_setup_completed": setup_completed,
        "setup_open": not setup_completed,
        "auth_policy": AUTH_POLICY_FLAGS,
    }


@router.post(
    "/super-admin/setup",
    response_model=AuthUserOut,
    status_code=status.HTTP_201_CREATED,
    summary="One-time initial Super Admin account creation (strict 8-12 lowercase letters password)",
)
def setup_first_super_admin(
    payload: SuperAdminSetupRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)

    if db.bind is not None and db.bind.dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(735261901)"))

    if is_initial_setup_completed(db):
        record_audit_log(
            db,
            user_id=None,
            action="SUPER_ADMIN_SETUP_BLOCKED",
            module_name="auth",
            record_type="user",
            record_id=None,
            description="Blocked attempt to register a second Super Admin via public setup endpoint.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="critical",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Initial Super Admin setup is already completed and permanently locked.",
        )

    if payload.password != payload.confirm_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Password and confirmation password do not match.",
        )

    pw_error = validate_strict_lowercase_password(payload.password)
    if pw_error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=pw_error)

    try:
        user = create_first_super_admin(
            db,
            full_name=payload.full_name,
            username=payload.username,
            password=payload.password,
            email=payload.email,
            phone_number=payload.phone_number,
            lock_source="web_setup",
        )
    except IntegrityError as exc:
        db.rollback()
        if is_initial_setup_completed(db):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Initial Super Admin setup is already completed and permanently locked.",
            ) from exc
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username already exists.",
        ) from exc
    except ValueError as exc:
        msg = str(exc)
        if "already completed" in msg.lower() or "permanently locked" in msg.lower():
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=msg) from exc
        if "already taken" in msg.lower():
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username already exists.") from exc
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=msg) from exc

    return _build_auth_user_out(user)


@router.post(
    "/register",
    status_code=status.HTTP_403_FORBIDDEN,
    summary="Disabled public registration endpoint (accounts are provisioned by Super Admin only)",
)
def register_public_staff_account(
    request: Request,
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    record_audit_log(
        db,
        user_id=None,
        action="PUBLIC_SIGNUP_BLOCKED",
        module_name="auth",
        record_type="user",
        record_id=None,
        description="Blocked public self-registration attempt on /auth/register.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="medium",
    )
    db.commit()
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Public self-registration is disabled. Please contact your system administrator to create an account.",
    )


def _issue_login_session(
    *,
    db: Session,
    request: Request,
    response: Response,
    user: User,
    device_id: Optional[str] = None,
    device_name: Optional[str] = None,
    platform: Optional[str] = None,
) -> TokenResponse:
    settings = get_settings()
    ip_address, user_agent = get_client_meta(request)
    resolved_device_id, resolved_device_name, resolved_platform = resolve_device_meta(
        device_id=device_id,
        device_name=device_name,
        platform=platform,
        user_agent=user_agent,
    )
    now = utc_now()
    user.failed_login_attempts = 0
    user.locked_until = None
    user.last_login_at = now

    role_name = user.role.role_name if user.role else None
    refresh_delta = timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)
    refresh_token, jti, family, refresh_exp = create_refresh_token(
        user_id=user.id,
        expires_delta=refresh_delta,
    )
    access_token, _, _ = create_access_token(
        user_id=user.id,
        username=user.username,
        is_super_admin=user.is_super_admin,
        role_name=role_name,
        session_id=str(family),
    )

    db.add(
        RefreshToken(
            user_id=user.id,
            token_jti=jti,
            token_family=family,
            token_hash=hash_token(refresh_token),
            expires_at=refresh_exp,
            ip_address=ip_address,
            user_agent=user_agent,
            device_id=resolved_device_id,
            device_name=resolved_device_name,
            platform=resolved_platform,
            last_active_at=now,
        )
    )

    device_note = f" ({resolved_device_name} [{resolved_platform}])"
    record_audit_log(
        db,
        user_id=user.id,
        user_role=role_name,
        workstation=resolved_device_id or resolved_device_name,
        action="LOGIN_SUCCESS",
        module_name="auth",
        record_type="user",
        record_id=str(user.id),
        description=f"User '{user.username}' signed in successfully{device_note}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(user)

    _set_refresh_cookie(
        request,
        response,
        refresh_token,
        int(refresh_delta.total_seconds()),
    )

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        expires_in=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        user=_build_auth_user_out(user),
    )


def _perform_login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session,
    *,
    require_super_admin_portal: bool = False,
) -> Union[TokenResponse, MfaChallengeOut]:
    settings = get_settings()
    ip_address, user_agent = get_client_meta(request)
    normalized_username = payload.username.strip().lower()
    rate_key = f"{ip_address or 'unknown'}:{normalized_username}"

    allowed, retry_after = auth_rate_limiter.check_and_record(
        rate_key,
        max_attempts=settings.AUTH_RATE_LIMIT_MAX_ATTEMPTS,
        window_seconds=settings.AUTH_RATE_LIMIT_WINDOW_SECONDS,
    )
    if not allowed:
        record_audit_log(
            db,
            user_id=None,
            action="LOGIN_RATE_LIMITED",
            module_name="auth",
            record_type="user",
            record_id=normalized_username,
            description=f"Rate limit exceeded for login attempt from {ip_address}.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="high",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many login attempts. Try again in {retry_after} seconds.",
            headers={"Retry-After": str(retry_after)},
        )

    user = db.scalar(select(User).where(User.username == normalized_username))
    now = utc_now()

    if user is not None and user.locked_until is not None and user.locked_until > now:
        record_audit_log(
            db,
            user_id=user.id,
            user_role=user.role.role_name if user.role else None,
            action="LOGIN_BLOCKED_LOCKED",
            module_name="auth",
            record_type="user",
            record_id=str(user.id),
            description=f"Locked account '{user.username}' attempted sign in before lockout expiry.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="high",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many failed login attempts. Account is temporarily locked.",
        )

    if user is None or not verify_password(payload.password, user.password_hash):
        if user is not None:
            user.failed_login_attempts += 1
            if user.failed_login_attempts >= settings.ACCOUNT_LOCKOUT_MAX_ATTEMPTS:
                user.locked_until = now + timedelta(minutes=settings.ACCOUNT_LOCKOUT_MINUTES)
                record_audit_log(
                    db,
                    user_id=user.id,
                    user_role=user.role.role_name if user.role else None,
                    action="ACCOUNT_LOCKED",
                    module_name="auth",
                    record_type="user",
                    record_id=str(user.id),
                    description=f"Account '{user.username}' locked for {settings.ACCOUNT_LOCKOUT_MINUTES} minutes after repeated failed logins.",
                    ip_address=ip_address,
                    user_agent=user_agent,
                    severity="critical",
                )
        record_audit_log(
            db,
            user_id=user.id if user else None,
            user_role=user.role.role_name if (user and user.role) else None,
            action="LOGIN_FAILED",
            module_name="auth",
            record_type="user",
            record_id=str(user.id) if user else normalized_username,
            description="Authentication failed with invalid credentials.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="medium",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password.",
        )

    is_super_admin_portal = require_super_admin_portal or payload.portal == "super_admin"
    if is_super_admin_portal:
        if not user.is_super_admin:
            record_audit_log(
                db,
                user_id=user.id,
                user_role=user.role.role_name if user.role else None,
                action="SUPER_ADMIN_PORTAL_ACCESS_DENIED",
                module_name="auth",
                record_type="user",
                record_id=str(user.id),
                description=f"Non-Super-Admin '{user.username}' attempted Super Admin portal authentication.",
                ip_address=ip_address,
                user_agent=user_agent,
                severity="critical",
            )
            db.commit()
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied. Super Admin privileges are required for this portal.",
            )
    elif payload.portal == "staff" and user.is_super_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Super Admin accounts must sign in through the dedicated Super Admin Login portal.",
        )

    if not user.is_active:
        record_audit_log(
            db,
            user_id=user.id,
            user_role=user.role.role_name if user.role else None,
            action="LOGIN_BLOCKED_INACTIVE",
            module_name="auth",
            record_type="user",
            record_id=str(user.id),
            description=f"Inactive account '{user.username}' attempted to sign in.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="medium",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is deactivated. Contact the Super Administrator.",
        )

    auth_rate_limiter.reset(rate_key)
    user.failed_login_attempts = 0
    user.locked_until = None

    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(payload.password)

    resolved_device_id, resolved_device_name, resolved_platform = resolve_device_meta(
        device_id=payload.device_id,
        device_name=payload.device_name,
        platform=payload.platform,
        user_agent=user_agent,
    )

    if is_super_admin_portal:
        mfa_setting = db.scalar(select(UserMfaSetting).where(UserMfaSetting.user_id == user.id))
        if mfa_setting is not None and mfa_setting.mfa_enabled and mfa_setting.totp_secret:
            challenge_token = generate_mfa_challenge_token()
            db.add(
                MfaChallenge(
                    user_id=user.id,
                    token_hash=hash_token(challenge_token),
                    remember_me=False,
                    device_id=resolved_device_id,
                    device_name=resolved_device_name,
                    platform=resolved_platform,
                    failed_attempts=0,
                    expires_at=now + timedelta(minutes=5),
                )
            )
            record_audit_log(
                db,
                user_id=user.id,
                user_role=user.role.role_name if user.role else None,
                workstation=resolved_device_id or resolved_device_name,
                action="SUPER_ADMIN_MFA_CHALLENGE_ISSUED",
                module_name="auth",
                record_type="user",
                record_id=str(user.id),
                description=f"Issued MFA verification challenge for Super Admin '{user.username}' ({resolved_device_name}).",
                ip_address=ip_address,
                user_agent=user_agent,
            )
            db.commit()
            return MfaChallengeOut(
                mfa_required=True,
                mfa_challenge_token=challenge_token,
                mfa_methods=["totp", "backup_code"],
                expires_in=300,
                username=user.username,
            )

    return _issue_login_session(
        db=db,
        request=request,
        response=response,
        user=user,
        device_id=resolved_device_id,
        device_name=resolved_device_name,
        platform=resolved_platform,
    )


@router.post("/login", response_model=Union[TokenResponse, MfaChallengeOut], summary="Authenticate staff or administrator account")
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    return _perform_login(payload, request, response, db, require_super_admin_portal=False)


@router.post("/super-admin/login", response_model=Union[TokenResponse, MfaChallengeOut], summary="Authenticate dedicated Super Admin portal")
def super_admin_login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    return _perform_login(payload, request, response, db, require_super_admin_portal=True)


@router.post("/super-admin/mfa/verify", response_model=TokenResponse, summary="Verify TOTP or backup code to finish Super Admin sign in")
def verify_super_admin_mfa(
    payload: MfaVerifyRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    settings = get_settings()
    ip_address, user_agent = get_client_meta(request)
    rate_key = f"mfa_verify:{ip_address or 'unknown'}"
    allowed, retry_after = auth_rate_limiter.check_and_record(
        rate_key,
        max_attempts=settings.AUTH_RATE_LIMIT_MAX_ATTEMPTS,
        window_seconds=settings.AUTH_RATE_LIMIT_WINDOW_SECONDS,
    )
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many MFA verification attempts. Try again in {retry_after} seconds.",
            headers={"Retry-After": str(retry_after)},
        )

    now = utc_now()
    challenge = db.scalar(
        select(MfaChallenge).where(MfaChallenge.token_hash == hash_token(payload.mfa_challenge_token.strip()))
    )
    if (
        challenge is None
        or challenge.used_at is not None
        or challenge.expires_at <= now
        or challenge.failed_attempts >= 5
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired MFA verification session. Please sign in again.",
        )

    user = db.scalar(select(User).where(User.id == challenge.user_id))
    if user is None or not user.is_active or not user.is_super_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Super Admin account is unavailable.")

    mfa = db.scalar(select(UserMfaSetting).where(UserMfaSetting.user_id == user.id))
    if mfa is None or not mfa.mfa_enabled or not mfa.totp_secret:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="MFA is not active for this account.")

    raw_code = payload.code.strip()
    verified = False
    used_backup_hash: Optional[str] = None
    if payload.use_backup_code or not re.fullmatch(r"[0-9]{6}", re.sub(r"\s+", "", raw_code)):
        cleaned = re.sub(r"[^A-F0-9]", "", raw_code.upper())
        candidates = {raw_code.upper()}
        if len(cleaned) == 8:
            candidates.add(f"{cleaned[:4]}-{cleaned[4:]}")
        hashes = json.loads(mfa.backup_codes_hashes or "[]")
        for cand in candidates:
            h = hash_token(cand)
            if h in hashes:
                verified = True
                used_backup_hash = h
                break
    else:
        verified = verify_totp_code(mfa.totp_secret, raw_code)

    if not verified:
        challenge.failed_attempts += 1
        if challenge.failed_attempts >= 5:
            challenge.used_at = now
        record_audit_log(
            db,
            user_id=user.id,
            user_role=user.role.role_name if user.role else None,
            action="SUPER_ADMIN_MFA_FAILED",
            module_name="auth",
            record_type="user",
            record_id=str(user.id),
            description=f"Invalid MFA verification code entered for '{user.username}'.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="high",
        )
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid authentication code.")

    challenge.used_at = now
    mfa.last_verified_at = now
    if used_backup_hash:
        hashes = json.loads(mfa.backup_codes_hashes or "[]")
        mfa.backup_codes_hashes = json.dumps([h for h in hashes if h != used_backup_hash])

    record_audit_log(
        db,
        user_id=user.id,
        user_role="Super Admin",
        action="SUPER_ADMIN_MFA_BACKUP_USED" if used_backup_hash else "SUPER_ADMIN_MFA_VERIFIED",
        module_name="auth",
        record_type="user",
        record_id=str(user.id),
        description=f"Super Admin '{user.username}' completed MFA verification.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high" if used_backup_hash else "info",
    )
    auth_rate_limiter.reset(rate_key)
    return _issue_login_session(
        db=db,
        request=request,
        response=response,
        user=user,
        device_id=challenge.device_id,
        device_name=challenge.device_name,
        platform=challenge.platform,
    )


@router.get("/super-admin/mfa/status", response_model=MfaStatusOut, summary="Get Super Admin MFA status")
def get_super_admin_mfa_status(
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    mfa = db.scalar(select(UserMfaSetting).where(UserMfaSetting.user_id == current_user.id))
    remaining = len(json.loads(mfa.backup_codes_hashes or "[]")) if mfa else 0
    return MfaStatusOut(
        mfa_enabled=bool(mfa and mfa.mfa_enabled),
        enrolled_at=mfa.enrolled_at if mfa else None,
        last_verified_at=mfa.last_verified_at if mfa else None,
        backup_codes_remaining=remaining,
    )


@router.post("/super-admin/mfa/setup", response_model=MfaSetupOut, summary="Generate TOTP secret for Super Admin MFA enrollment")
def setup_super_admin_mfa(
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    mfa = db.scalar(select(UserMfaSetting).where(UserMfaSetting.user_id == current_user.id))
    if mfa is not None and mfa.mfa_enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Multi-factor authentication is already enabled. Disable MFA before re-configuring.",
        )

    secret = generate_totp_secret()
    uri = build_otpauth_uri(secret=secret, username=current_user.username)
    if mfa is None:
        mfa = UserMfaSetting(
            user_id=current_user.id,
            mfa_enabled=False,
            totp_secret=secret,
            backup_codes_hashes="[]",
        )
        db.add(mfa)
    else:
        mfa.mfa_enabled = False
        mfa.totp_secret = secret
        mfa.backup_codes_hashes = "[]"

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="Super Admin",
        action="SUPER_ADMIN_MFA_SETUP_INITIATED",
        module_name="auth",
        record_type="user",
        record_id=str(current_user.id),
        description=f"Super Admin '{current_user.username}' initiated TOTP MFA enrollment.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="medium",
    )
    db.commit()
    return MfaSetupOut(
        secret=secret,
        otpauth_uri=uri,
        issuer="Selam Cafeteria",
        account_name=current_user.username,
    )


@router.post("/super-admin/mfa/enable", response_model=MfaEnableOut, summary="Verify first TOTP code and enable Super Admin MFA")
def enable_super_admin_mfa(
    payload: MfaEnableRequest,
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    mfa = db.scalar(select(UserMfaSetting).where(UserMfaSetting.user_id == current_user.id))
    if mfa is None or not mfa.totp_secret:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Initialize MFA setup before enabling.")
    if mfa.mfa_enabled:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Multi-factor authentication is already enabled.")
    if not verify_totp_code(mfa.totp_secret, payload.totp_code):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid 6-digit verification code from authenticator app.")

    codes, hashes = generate_mfa_backup_codes(8)
    now = utc_now()
    mfa.mfa_enabled = True
    mfa.backup_codes_hashes = json.dumps(hashes)
    mfa.enrolled_at = now
    mfa.last_verified_at = now

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="Super Admin",
        action="SUPER_ADMIN_MFA_ENABLED",
        module_name="auth",
        record_type="user",
        record_id=str(current_user.id),
        description=f"Super Admin '{current_user.username}' enabled TOTP multi-factor authentication.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    return MfaEnableOut(
        mfa_enabled=True,
        backup_codes=codes,
        message="Multi-factor authentication enabled. Store these single-use backup codes safely.",
    )


@router.post("/super-admin/mfa/disable", summary="Disable Super Admin MFA after verifying password and code")
def disable_super_admin_mfa(
    payload: MfaDisableRequest,
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    if not verify_password(payload.current_password, current_user.password_hash):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Current password is incorrect.")

    mfa = db.scalar(select(UserMfaSetting).where(UserMfaSetting.user_id == current_user.id))
    if mfa is None or not mfa.mfa_enabled or not mfa.totp_secret:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Multi-factor authentication is not enabled.")

    raw_code = payload.code.strip()
    valid = verify_totp_code(mfa.totp_secret, raw_code)
    if not valid:
        cleaned = re.sub(r"[^A-F0-9]", "", raw_code.upper())
        candidates = {raw_code.upper()}
        if len(cleaned) == 8:
            candidates.add(f"{cleaned[:4]}-{cleaned[4:]}")
        hashes = json.loads(mfa.backup_codes_hashes or "[]")
        valid = any(hash_token(c) in hashes for c in candidates)

    if not valid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Valid 6-digit authenticator code or backup code is required.",
        )

    mfa.mfa_enabled = False
    mfa.totp_secret = None
    mfa.backup_codes_hashes = "[]"

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="Super Admin",
        action="SUPER_ADMIN_MFA_DISABLED",
        module_name="auth",
        record_type="user",
        record_id=str(current_user.id),
        description=f"Super Admin '{current_user.username}' disabled multi-factor authentication.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    return {"mfa_enabled": False, "message": "Multi-factor authentication has been disabled."}


@router.post(
    "/super-admin/invitations",
    response_model=SuperAdminInvitationOut,
    status_code=status.HTTP_201_CREATED,
    summary="Generate single-use expiring invitation code for a new Super Admin (Super Admin only)",
)
def create_super_admin_invitation(
    payload: SuperAdminInvitationCreateRequest,
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    raw_code = f"SELAM-SA-{secrets.token_urlsafe(12)}"
    expires_at = utc_now() + timedelta(hours=payload.expires_in_hours)
    intended_username = (
        payload.intended_username.strip().lower()
        if payload.intended_username and payload.intended_username.strip()
        else None
    )

    invitation = SuperAdminInvitation(
        token_hash=hash_token(raw_code),
        intended_username=intended_username,
        intended_full_name=payload.intended_full_name.strip() if payload.intended_full_name else None,
        note=payload.note.strip() if payload.note else None,
        expires_at=expires_at,
        created_by=current_user.id,
    )
    db.add(invitation)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="Super Admin",
        action="SUPER_ADMIN_INVITATION_CREATED",
        module_name="auth",
        record_type="super_admin_invitation",
        record_id=str(invitation.id),
        description=f"Super Admin '{current_user.username}' created single-use Super Admin invitation (expires {expires_at.isoformat()}).",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(invitation)

    return SuperAdminInvitationOut(
        id=invitation.id,
        intended_username=invitation.intended_username,
        intended_full_name=invitation.intended_full_name,
        note=invitation.note,
        expires_at=invitation.expires_at,
        used_at=invitation.used_at,
        is_revoked=invitation.is_revoked,
        created_at=invitation.created_at,
        invitation_code=raw_code,
    )


@router.get(
    "/super-admin/invitations",
    response_model=list[SuperAdminInvitationOut],
    summary="List Super Admin invitations (Super Admin only)",
)
def list_super_admin_invitations(
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    rows = db.scalars(
        select(SuperAdminInvitation).order_by(SuperAdminInvitation.created_at.desc())
    ).all()
    return [
        SuperAdminInvitationOut(
            id=r.id,
            intended_username=r.intended_username,
            intended_full_name=r.intended_full_name,
            note=r.note,
            expires_at=r.expires_at,
            used_at=r.used_at,
            is_revoked=r.is_revoked,
            created_at=r.created_at,
            invitation_code=None,
        )
        for r in rows
    ]


@router.post(
    "/super-admin/register",
    response_model=AuthUserOut,
    status_code=status.HTTP_201_CREATED,
    summary="Register a new Super Admin using an authorized single-use invitation code",
)
def register_super_admin_with_invitation(
    payload: SuperAdminRegisterRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    now = utc_now()

    if payload.temporary_password != payload.confirm_temporary_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Temporary password and confirmation do not match.",
        )

    pw_err = validate_strict_lowercase_password(payload.temporary_password)
    if pw_err:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=pw_err)

    code_hash = hash_token(payload.invitation_code.strip())
    invitation = db.scalar(
        select(SuperAdminInvitation).where(SuperAdminInvitation.token_hash == code_hash)
    )
    if invitation is None or invitation.is_revoked:
        record_audit_log(
            db,
            user_id=None,
            action="SUPER_ADMIN_INVITE_REJECTED",
            module_name="auth",
            record_type="super_admin_invitation",
            record_id=None,
            description="Rejected Super Admin registration with invalid or revoked invitation code.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="high",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid or unauthorized invitation code.",
        )

    if invitation.used_at is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invitation code has already been used.",
        )
    if invitation.expires_at <= now:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invitation code has expired.",
        )

    normalized_username = payload.username.strip().lower()
    if invitation.intended_username and invitation.intended_username != normalized_username:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invitation code is restricted to a different authorized username.",
        )

    dup_user = db.scalar(select(User).where(User.username == normalized_username))
    if dup_user is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Username '{normalized_username}' is already taken.",
        )

    super_role = db.scalar(select(Role).where(Role.role_name == "Super Admin"))
    if super_role is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Super Admin system role is not initialized.",
        )

    new_user = User(
        full_name=payload.full_name.strip(),
        username=normalized_username,
        password_hash=hash_password(payload.temporary_password),
        role_id=super_role.id,
        is_active=True,
        is_super_admin=True,
        must_change_password=True,
        created_by=invitation.created_by,
    )
    db.add(new_user)
    db.flush()

    invitation.used_at = now
    invitation.used_by = new_user.id
    invitation.is_revoked = True

    record_audit_log(
        db,
        user_id=new_user.id,
        user_role="Super Admin",
        action="SUPER_ADMIN_INVITED_REGISTERED",
        module_name="auth",
        record_type="user",
        record_id=str(new_user.id),
        description=f"Registered Super Admin '{new_user.username}' via authorized invitation (created_by={invitation.created_by}).",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(new_user)
    return _build_auth_user_out(new_user)


@router.post("/super-admin/change-password", summary="Change Super Admin 8-digit numeric password and revoke all active sessions")
def change_super_admin_pin(
    payload: SuperAdminPinChangeRequest,
    request: Request,
    response: Response,
    current_user: User = Depends(require_super_admin_allow_password_change := get_current_user),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    if not current_user.is_super_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Super Admin privileges are required for this operation.",
        )

    if not verify_password(payload.current_password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )
    if payload.new_password != payload.confirm_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password and confirmation password do not match.",
        )
    if payload.current_password == payload.new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password must differ from the current password.",
        )

    pin_error = validate_super_admin_pin(payload.new_password)
    if pin_error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=pin_error)

    now = utc_now()
    current_user.password_hash = hash_password(payload.new_password)
    current_user.must_change_password = False
    current_user.last_password_change_at = now

    db.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == current_user.id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=utc_now())
    )

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="Super Admin",
        action="SUPER_ADMIN_PASSWORD_CHANGED",
        module_name="auth",
        record_type="user",
        record_id=str(current_user.id),
        description=f"Super Admin '{current_user.username}' updated security password and revoked existing sessions.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    _clear_refresh_cookie(request, response)
    return {"message": "Super Admin password updated successfully. All prior sessions have been revoked."}


@router.get("/super-admin/overview", summary="Super Admin-only governance and security status overview")
def get_super_admin_overview(
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    total_users = db.scalar(select(func.count(User.id))) or 0
    locked_users = db.scalar(
        select(func.count(User.id)).where(User.locked_until.is_not(None), User.locked_until > utc_now())
    ) or 0
    open_alerts = db.scalar(
        select(func.count(FinancialAlert.id)).where(FinancialAlert.status.in_(["open", "under_review", "escalated"]))
    ) or 0
    failed_sms = db.scalar(select(func.count(SmsOutbox.id)).where(SmsOutbox.status == "FAILED")) or 0
    recent_security_events = db.scalar(
        select(func.count(AuditLog.id)).where(AuditLog.severity.in_(["high", "critical"]))
    ) or 0
    return {
        "super_admin_username": current_user.username,
        "total_users": total_users,
        "locked_users": locked_users,
        "open_security_alerts": open_alerts,
        "failed_sms_count": failed_sms,
        "high_severity_audit_events": recent_security_events,
    }


@router.post("/password-recovery/request", summary="Submit password recovery request (non-enumerating)")
def request_password_recovery(
    payload: PasswordRecoveryRequestIn,
    request: Request,
    db: Session = Depends(get_db),
):
    settings = get_settings()
    ip_address, user_agent = get_client_meta(request)
    allowed, retry_after = auth_rate_limiter.check_and_record(
        f"rec_req:{ip_address}",
        max_attempts=settings.AUTH_RATE_LIMIT_MAX_ATTEMPTS,
        window_seconds=settings.AUTH_RATE_LIMIT_WINDOW_SECONDS,
    )
    if not allowed:
        record_audit_log(
            db,
            user_id=None,
            action="PASSWORD_RECOVERY_RATE_LIMITED",
            module_name="auth",
            record_type="password_recovery",
            description=f"Password recovery request rate-limited from {ip_address}.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="high",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many recovery attempts. Please try again in {retry_after} seconds.",
            headers={"Retry-After": str(retry_after)},
        )

    normalized_username = payload.username.strip().lower()
    if not normalized_username:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Username is required.")

    user = db.scalar(select(User).where(User.username == normalized_username, User.is_active.is_(True)))
    now = utc_now()

    if user is not None:
        db.execute(
            update(PasswordRecoveryToken)
            .where(
                PasswordRecoveryToken.user_id == user.id,
                PasswordRecoveryToken.status.in_(["pending", "authorized"]),
                PasswordRecoveryToken.used_at.is_(None),
                PasswordRecoveryToken.revoked_at.is_(None),
            )
            .values(status="revoked", revoked_at=now)
        )
        req_row = PasswordRecoveryToken(
            user_id=user.id,
            requested_by_username=user.username,
            reason=payload.reason.strip() if payload.reason else None,
            requested_ip=ip_address,
            status="pending",
            delivery_channel="admin_authorization",
            failed_attempts=0,
        )
        db.add(req_row)
        db.flush()
        record_audit_log(
            db,
            user_id=user.id,
            user_role=user.role.role_name if user.role else None,
            action="PASSWORD_RECOVERY_REQUESTED",
            module_name="auth",
            record_type="password_recovery",
            record_id=str(req_row.id),
            description=f"Password recovery request recorded for account '{user.username}'.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="medium",
        )
        db.commit()

    return {
        "message": (
            "If the account exists and is eligible, your recovery request has been logged. "
            "Automatic SMS/email delivery is not configured—ask an authorized Super Administrator "
            "(or run the server CLI 'issue-recovery-code' command) to obtain your one-time REC-... code."
        ),
        "delivery_configured": False,
        "delivery_method": "admin_or_cli",
        "request_status": "pending_authorization",
    }


@router.get(
    "/password-recovery/requests",
    response_model=list[PasswordRecoveryItemOut],
    summary="List password recovery requests (Super Admin only)",
)
def list_password_recovery_requests(
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    rows = db.scalars(
        select(PasswordRecoveryToken).order_by(PasswordRecoveryToken.created_at.desc()).limit(50)
    ).all()
    return [
        PasswordRecoveryItemOut(
            id=r.id,
            requested_by_username=r.requested_by_username,
            status=r.status,
            delivery_channel=r.delivery_channel,
            failed_attempts=r.failed_attempts,
            reason=r.reason,
            requested_ip=r.requested_ip,
            authorized_at=r.authorized_at,
            expires_at=r.expires_at,
            used_at=r.used_at,
            revoked_at=r.revoked_at,
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.post(
    "/password-recovery/{request_id}/authorize",
    response_model=PasswordRecoveryAuthorizeOut,
    summary="Authorize a recovery request and issue a one-time expiring code (Super Admin only)",
)
def authorize_password_recovery(
    request_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    rec = db.scalar(select(PasswordRecoveryToken).where(PasswordRecoveryToken.id == request_id))
    if rec is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Recovery request not found.")
    if rec.status == "used" or rec.used_at is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Recovery request already used.")
    if rec.status == "revoked" or rec.revoked_at is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Recovery request has been revoked. Submit a new request.",
        )

    target_user = db.scalar(select(User).where(User.id == rec.user_id, User.is_active.is_(True)))
    if target_user is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Target user account is inactive or unavailable.",
        )

    now = utc_now()
    raw_code = f"REC-{secrets.token_urlsafe(9)}"
    expires_at = now + timedelta(minutes=15)

    db.execute(
        update(PasswordRecoveryToken)
        .where(
            PasswordRecoveryToken.user_id == rec.user_id,
            PasswordRecoveryToken.id != rec.id,
            PasswordRecoveryToken.status.in_(["pending", "authorized"]),
            PasswordRecoveryToken.used_at.is_(None),
            PasswordRecoveryToken.revoked_at.is_(None),
        )
        .values(status="revoked", revoked_at=now)
    )

    rec.token_hash = hash_token(raw_code)
    rec.status = "authorized"
    rec.delivery_channel = "admin_console"
    rec.failed_attempts = 0
    rec.revoked_at = None
    rec.authorized_by = current_user.id
    rec.authorized_at = now
    rec.expires_at = expires_at

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="Super Admin",
        action="PASSWORD_RECOVERY_AUTHORIZED",
        module_name="auth",
        record_type="password_recovery",
        record_id=str(rec.id),
        description=f"Super Admin '{current_user.username}' authorized password recovery for '{rec.requested_by_username}'.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()

    return PasswordRecoveryAuthorizeOut(
        request_id=rec.id,
        username=rec.requested_by_username,
        recovery_code=raw_code,
        expires_at=expires_at,
    )


@router.post("/password-recovery/confirm", summary="Complete password recovery using authorized one-time code")
def confirm_password_recovery(
    payload: PasswordRecoveryConfirmIn,
    request: Request,
    db: Session = Depends(get_db),
):
    settings = get_settings()
    ip_address, user_agent = get_client_meta(request)
    now = utc_now()
    normalized_username = payload.username.strip().lower()

    confirm_rate_key = f"rec_confirm:{ip_address}:{normalized_username or 'unknown'}"
    allowed, retry_after = auth_rate_limiter.check_and_record(
        confirm_rate_key,
        max_attempts=settings.AUTH_RATE_LIMIT_MAX_ATTEMPTS,
        window_seconds=settings.AUTH_RATE_LIMIT_WINDOW_SECONDS,
    )
    if not allowed:
        record_audit_log(
            db,
            user_id=None,
            action="PASSWORD_RECOVERY_RATE_LIMITED",
            module_name="auth",
            record_type="password_recovery",
            record_id=normalized_username or None,
            description=f"Password recovery confirmation rate-limited from {ip_address}.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="high",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many recovery attempts. Please try again in {retry_after} seconds.",
            headers={"Retry-After": str(retry_after)},
        )

    if payload.new_password != payload.confirm_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password and confirmation password do not match.",
        )

    code_hash = hash_token(payload.recovery_code.strip())

    rec = db.scalar(
        select(PasswordRecoveryToken).where(
            PasswordRecoveryToken.token_hash == code_hash,
            PasswordRecoveryToken.requested_by_username == normalized_username,
        )
    )
    if (
        rec is None
        or rec.status != "authorized"
        or rec.used_at is not None
        or rec.revoked_at is not None
        or rec.expires_at is None
        or rec.expires_at <= now
    ):
        open_auth = db.scalar(
            select(PasswordRecoveryToken)
            .where(
                PasswordRecoveryToken.requested_by_username == normalized_username,
                PasswordRecoveryToken.status == "authorized",
                PasswordRecoveryToken.used_at.is_(None),
                PasswordRecoveryToken.revoked_at.is_(None),
            )
            .order_by(PasswordRecoveryToken.created_at.desc())
        )
        if open_auth is not None:
            open_auth.failed_attempts = (open_auth.failed_attempts or 0) + 1
            if open_auth.failed_attempts >= 5:
                open_auth.status = "revoked"
                open_auth.revoked_at = now
                record_audit_log(
                    db,
                    user_id=open_auth.user_id,
                    action="PASSWORD_RECOVERY_BRUTEFORCE_REVOKED",
                    module_name="auth",
                    record_type="password_recovery",
                    record_id=str(open_auth.id),
                    description=f"Revoked active recovery code for '{normalized_username}' after repeated failed attempts.",
                    ip_address=ip_address,
                    user_agent=user_agent,
                    severity="critical",
                )
        record_audit_log(
            db,
            user_id=None,
            action="PASSWORD_RECOVERY_FAILED",
            module_name="auth",
            record_type="password_recovery",
            record_id=normalized_username,
            description=f"Rejected password recovery attempt for '{normalized_username}'.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="medium",
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid, unauthorized, or expired recovery code.",
        )

    user = db.scalar(select(User).where(User.id == rec.user_id, User.is_active.is_(True)))
    if user is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid recovery request.")

    strength_err = validate_strict_lowercase_password(payload.new_password)
    if strength_err:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=strength_err)

    user.password_hash = hash_password(payload.new_password)
    user.must_change_password = False
    user.last_password_change_at = now
    user.failed_login_attempts = 0
    user.locked_until = None
    rec.status = "used"
    rec.used_at = now

    db.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )

    record_audit_log(
        db,
        user_id=user.id,
        user_role=user.role.role_name if user.role else None,
        action="PASSWORD_RECOVERY_COMPLETED",
        module_name="auth",
        record_type="user",
        record_id=str(user.id),
        description=f"Account '{user.username}' completed password recovery and revoked active sessions.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    auth_rate_limiter.reset(confirm_rate_key)
    auth_rate_limiter.reset(f"{ip_address}:{user.username}")
    return {"message": "Password reset successfully. You may now sign in with your new password."}



@router.post("/refresh", response_model=TokenResponse, summary="Rotate refresh token and issue new access token")
def refresh_tokens(
    request: Request,
    response: Response,
    payload: Optional[RefreshRequest] = None,
    db: Session = Depends(get_db),
):
    settings = get_settings()
    ip_address, user_agent = get_client_meta(request)

    body_token = payload.refresh_token if payload and payload.refresh_token else None
    cookie_token = request.cookies.get(REFRESH_COOKIE_NAME)
    if not body_token and cookie_token:
        _verify_cookie_csrf(request)
    raw_refresh_token = body_token or cookie_token

    def _unauthorized_and_clear(detail: str) -> JSONResponse:
        err_resp = JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": detail},
        )
        _clear_refresh_cookie(request, err_resp)
        return err_resp

    if not raw_refresh_token:
        return _unauthorized_and_clear("Invalid or expired refresh token.")

    try:
        claims = decode_token(raw_refresh_token, expected_type="refresh")
        token_jti = uuid.UUID(str(claims["jti"]))
        user_id = uuid.UUID(str(claims["sub"]))
    except (ValueError, KeyError):
        return _unauthorized_and_clear("Invalid or expired refresh token.")

    stored = db.scalar(select(RefreshToken).where(RefreshToken.token_jti == token_jti))
    if stored is None or stored.user_id != user_id or stored.token_hash != hash_token(raw_refresh_token):
        return _unauthorized_and_clear("Refresh token is unrecognized.")

    if stored.revoked_at is not None:
        now = utc_now()
        db.execute(
            update(RefreshToken)
            .where(RefreshToken.token_family == stored.token_family, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
        )
        record_audit_log(
            db,
            user_id=stored.user_id,
            action="TOKEN_REUSE_DETECTED",
            module_name="auth",
            record_type="refresh_token",
            record_id=str(stored.token_family),
            description="Revoked refresh token reuse detected; invalidated token family.",
            ip_address=ip_address,
            user_agent=user_agent,
            severity="critical",
        )
        db.commit()
        return _unauthorized_and_clear("Refresh token has been revoked.")

    if stored.expires_at <= utc_now():
        return _unauthorized_and_clear("Refresh token has expired.")

    user = db.scalar(select(User).where(User.id == user_id))
    if user is None or not user.is_active:
        err_resp = JSONResponse(
            status_code=status.HTTP_403_FORBIDDEN,
            content={"detail": "User account is inactive or unavailable."},
        )
        _clear_refresh_cookie(request, err_resp)
        return err_resp

    remember_window = timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)

    new_refresh, new_jti, _, new_exp = create_refresh_token(
        user_id=user.id,
        token_family=stored.token_family,
        expires_delta=remember_window,
    )
    new_access, _, _ = create_access_token(
        user_id=user.id,
        username=user.username,
        is_super_admin=user.is_super_admin,
        role_name=user.role.role_name if user.role else None,
        session_id=str(stored.token_family),
    )

    now = utc_now()
    stored.revoked_at = now
    stored.replaced_by_jti = new_jti

    _, resolved_device_name, resolved_platform = resolve_device_meta(
        device_id=stored.device_id,
        device_name=stored.device_name,
        platform=stored.platform,
        user_agent=user_agent or stored.user_agent,
    )

    db.add(
        RefreshToken(
            user_id=user.id,
            token_jti=new_jti,
            token_family=stored.token_family,
            token_hash=hash_token(new_refresh),
            expires_at=new_exp,
            ip_address=ip_address,
            user_agent=user_agent,
            device_id=stored.device_id,
            device_name=resolved_device_name,
            platform=resolved_platform,
            last_active_at=now,
        )
    )
    db.commit()

    _set_refresh_cookie(request, response, new_refresh, int(remember_window.total_seconds()))

    return TokenResponse(
        access_token=new_access,
        refresh_token=new_refresh,
        expires_in=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        user=_build_auth_user_out(user),
    )


@router.post("/logout", summary="Revoke current device session or all sessions when requested")
def logout(
    request: Request,
    response: Response,
    payload: Optional[LogoutRequest] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    now = utc_now()
    all_devices = bool(payload and payload.all_devices)
    raw_token = (payload.refresh_token if payload and payload.refresh_token else None) or request.cookies.get(
        REFRESH_COOKIE_NAME
    )
    session_family = getattr(request.state, "session_family", None)

    if all_devices:
        db.execute(
            update(RefreshToken)
            .where(RefreshToken.user_id == current_user.id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
        )
    else:
        revoked_specific = False
        if raw_token:
            try:
                claims = decode_token(raw_token, expected_type="refresh")
                family_val = claims.get("family")
                if family_val:
                    db.execute(
                        update(RefreshToken)
                        .where(
                            RefreshToken.token_family == uuid.UUID(str(family_val)),
                            RefreshToken.user_id == current_user.id,
                            RefreshToken.revoked_at.is_(None),
                        )
                        .values(revoked_at=now)
                    )
                    revoked_specific = True
                else:
                    jti = uuid.UUID(str(claims["jti"]))
                    db.execute(
                        update(RefreshToken)
                        .where(
                            RefreshToken.token_jti == jti,
                            RefreshToken.user_id == current_user.id,
                            RefreshToken.revoked_at.is_(None),
                        )
                        .values(revoked_at=now)
                    )
                    revoked_specific = True
            except (ValueError, KeyError):
                revoked_specific = False

        if not revoked_specific and session_family:
            db.execute(
                update(RefreshToken)
                .where(
                    RefreshToken.token_family == uuid.UUID(str(session_family)),
                    RefreshToken.user_id == current_user.id,
                    RefreshToken.revoked_at.is_(None),
                )
                .values(revoked_at=now)
            )
            revoked_specific = True

        if not revoked_specific:
            db.execute(
                update(RefreshToken)
                .where(RefreshToken.user_id == current_user.id, RefreshToken.revoked_at.is_(None))
                .values(revoked_at=now)
            )

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="LOGOUT_ALL_DEVICES" if all_devices else "LOGOUT",
        module_name="auth",
        record_type="user",
        record_id=str(current_user.id),
        description=(
            f"User '{current_user.username}' signed out of all devices."
            if all_devices
            else f"User '{current_user.username}' signed out of current device session."
        ),
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    _clear_refresh_cookie(request, response)
    return {
        "message": "Signed out of all devices successfully." if all_devices else "Signed out successfully."
    }


@router.get("/me", response_model=AuthUserOut, summary="Return authenticated user profile and permissions")
def get_me(current_user: User = Depends(get_current_user)):
    return _build_auth_user_out(current_user)


def _list_user_sessions(db: Session, user_id: uuid.UUID, current_family: Optional[str]) -> list[SessionOut]:
    now = utc_now()
    rows = db.scalars(
        select(RefreshToken)
        .where(RefreshToken.user_id == user_id)
        .order_by(RefreshToken.created_at.desc())
        .limit(100)
    ).all()

    grouped: dict[str, dict] = {}
    for row in rows:
        fam = str(row.token_family)
        entry = grouped.get(fam)
        if entry is None:
            grouped[fam] = {
                "latest": row,
                "earliest_created_at": row.created_at,
                "has_active": row.revoked_at is None and row.expires_at > now,
                "active_row": row if (row.revoked_at is None and row.expires_at > now) else None,
            }
        else:
            if row.created_at < entry["earliest_created_at"]:
                entry["earliest_created_at"] = row.created_at
            if row.revoked_at is None and row.expires_at > now:
                entry["has_active"] = True
                entry["active_row"] = row

    result: list[SessionOut] = []
    for fam, entry in grouped.items():
        ref = entry["active_row"] or entry["latest"]
        if entry["has_active"]:
            st = "active"
        elif ref.revoked_at is not None:
            st = "revoked"
        else:
            st = "expired"
        _, dname, plat = resolve_device_meta(
            device_id=ref.device_id,
            device_name=ref.device_name,
            platform=ref.platform,
            user_agent=ref.user_agent,
        )
        result.append(
            SessionOut(
                session_id=fam,
                device_id=ref.device_id,
                device_name=dname,
                platform=plat,
                ip_address=ref.ip_address,
                user_agent=ref.user_agent,
                created_at=entry["earliest_created_at"],
                last_active_at=ref.last_active_at or ref.created_at,
                expires_at=ref.expires_at,
                revoked_at=None if entry["has_active"] else ref.revoked_at,
                status=st,
                is_current=bool(current_family and fam == current_family),
            )
        )
    result.sort(key=lambda s: (0 if s.status == "active" else 1, -(s.last_active_at or s.created_at).timestamp()))
    return result[:25]


@router.get("/sessions", response_model=list[SessionOut], summary="List active and recent cross-device sessions")
def list_sessions(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return _list_user_sessions(db, current_user.id, getattr(request.state, "session_family", None))


@router.delete("/sessions/{session_id}", summary="Revoke a specific device session")
def revoke_session(
    session_id: str,
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    try:
        family_uuid = uuid.UUID(session_id)
    except ValueError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found.")

    exists = db.scalar(
        select(RefreshToken.id).where(
            RefreshToken.token_family == family_uuid,
            RefreshToken.user_id == current_user.id,
        )
    )
    if exists is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found.")

    now = utc_now()
    db.execute(
        update(RefreshToken)
        .where(
            RefreshToken.token_family == family_uuid,
            RefreshToken.user_id == current_user.id,
            RefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )
    is_current = str(family_uuid) == getattr(request.state, "session_family", None)
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SESSION_REVOKED",
        module_name="auth",
        record_type="refresh_token",
        record_id=str(family_uuid),
        description=f"User '{current_user.username}' revoked device session {family_uuid}.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="medium",
    )
    db.commit()
    if is_current:
        _clear_refresh_cookie(request, response)
    return {"message": "Device session revoked.", "revoked_session_id": str(family_uuid), "is_current": is_current}


@router.post("/sessions/revoke-others", summary="Log out all other devices except the current session")
def revoke_other_sessions(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    current_family = getattr(request.state, "session_family", None)
    now = utc_now()
    stmt = (
        update(RefreshToken)
        .where(RefreshToken.user_id == current_user.id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    if current_family:
        stmt = stmt.where(RefreshToken.token_family != uuid.UUID(current_family))
    res = db.execute(stmt)
    revoked_count = int(res.rowcount or 0)
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="OTHER_SESSIONS_REVOKED",
        module_name="auth",
        record_type="user",
        record_id=str(current_user.id),
        description=f"User '{current_user.username}' revoked {revoked_count} other device session(s).",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    return {"message": "All other device sessions have been logged out.", "revoked_count": revoked_count}


@router.get("/super-admin/security-overview", summary="Super Admin Account & Device Security overview")
def get_super_admin_security_overview(
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    mfa = db.scalar(select(UserMfaSetting).where(UserMfaSetting.user_id == current_user.id))
    remaining_backup = len(json.loads(mfa.backup_codes_hashes or "[]")) if mfa else 0
    sessions = _list_user_sessions(db, current_user.id, getattr(request.state, "session_family", None))

    recent_success = db.scalars(
        select(AuditLog)
        .where(
            AuditLog.user_id == current_user.id,
            AuditLog.action.in_(["LOGIN_SUCCESS", "SUPER_ADMIN_MFA_VERIFIED", "SUPER_ADMIN_MFA_BACKUP_USED"]),
        )
        .order_by(AuditLog.created_at.desc())
        .limit(15)
    ).all()

    recent_failed = db.scalars(
        select(AuditLog)
        .where(
            AuditLog.action.in_(
                [
                    "LOGIN_FAILED",
                    "LOGIN_BLOCKED_LOCKED",
                    "ACCOUNT_LOCKED",
                    "SUPER_ADMIN_MFA_FAILED",
                    "SUPER_ADMIN_PORTAL_ACCESS_DENIED",
                ]
            )
        )
        .order_by(AuditLog.created_at.desc())
        .limit(15)
    ).all()

    pw_history = db.scalars(
        select(AuditLog)
        .where(
            AuditLog.user_id == current_user.id,
            AuditLog.action.in_(
                [
                    "SUPER_ADMIN_PASSWORD_CHANGED",
                    "PASSWORD_CHANGED",
                    "PASSWORD_RECOVERY_COMPLETED",
                    "CLI_SUPER_ADMIN_RECOVERED",
                    "SUPER_ADMIN_BOOTSTRAPPED",
                ]
            ),
        )
        .order_by(AuditLog.created_at.desc())
        .limit(15)
    ).all()

    security_alerts = db.scalars(
        select(AuditLog)
        .where(AuditLog.severity.in_(["high", "critical"]))
        .order_by(AuditLog.created_at.desc())
        .limit(15)
    ).all()

    def _audit_out(a: AuditLog) -> dict:
        return {
            "id": str(a.id),
            "action": a.action,
            "description": a.description,
            "workstation": a.workstation,
            "ip_address": a.ip_address,
            "user_agent": a.user_agent,
            "severity": a.severity,
            "created_at": a.created_at,
        }

    return {
        "account": {
            "id": str(current_user.id),
            "full_name": current_user.full_name,
            "username": current_user.username,
            "role_name": current_user.role.role_name if current_user.role else "Super Admin",
            "is_active": current_user.is_active,
            "is_initial_super_admin": current_user.is_initial_super_admin,
            "created_at": current_user.created_at,
            "last_login_at": current_user.last_login_at,
            "last_password_change_at": current_user.last_password_change_at,
        },
        "mfa": {
            "mfa_enabled": bool(mfa and mfa.mfa_enabled),
            "enrolled_at": mfa.enrolled_at if mfa else None,
            "last_verified_at": mfa.last_verified_at if mfa else None,
            "backup_codes_remaining": remaining_backup,
        },
        "password_policy": {
            "rule_summary": "8–12 lowercase English letters only (a–z)",
            "max_login_attempts": settings.ACCOUNT_LOCKOUT_MAX_ATTEMPTS,
            "lockout_minutes": settings.ACCOUNT_LOCKOUT_MINUTES,
        },
        "auth_policy": AUTH_POLICY_FLAGS,
        "active_sessions": [s.model_dump() for s in sessions],
        "recent_successful_logins": [_audit_out(a) for a in recent_success],
        "recent_failed_logins": [_audit_out(a) for a in recent_failed],
        "password_change_history": [_audit_out(a) for a in pw_history],
        "security_alerts": [_audit_out(a) for a in security_alerts],
    }


@router.post("/change-password", summary="Change authenticated user password and revoke existing sessions")
def change_password(
    payload: ChangePasswordRequest,
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)

    if payload.confirm_password is not None and payload.new_password != payload.confirm_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password and confirmation password do not match.",
        )

    if not verify_password(payload.current_password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )

    if payload.current_password == payload.new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password must differ from the current password.",
        )

    strength_error = validate_strict_lowercase_password(payload.new_password)

    if strength_error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=strength_error,
        )

    now = utc_now()
    current_user.password_hash = hash_password(payload.new_password)
    current_user.must_change_password = False
    current_user.last_password_change_at = now

    db.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == current_user.id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="PASSWORD_CHANGED",
        module_name="auth",
        record_type="user",
        record_id=str(current_user.id),
        description=f"User '{current_user.username}' changed their password.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    _clear_refresh_cookie(request, response)
    return {"message": "Password changed successfully."}
