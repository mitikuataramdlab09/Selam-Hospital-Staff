import base64
import hmac
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
import hashlib
import re
import secrets
import struct
import threading
from typing import Any, Deque, Dict, List, Optional, Tuple
import urllib.parse
import uuid

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
import jwt
from jwt import InvalidTokenError

from app.core.config import get_settings


_password_hasher = PasswordHasher(
    time_cost=3,
    memory_cost=65536,
    parallelism=4,
    hash_len=32,
    salt_len=16,
)


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def hash_password(password: str) -> str:
    return _password_hasher.hash(password)


def verify_password(plain_password: str, password_hash: str) -> bool:
    try:
        return _password_hasher.verify(password_hash, plain_password)
    except (VerifyMismatchError, InvalidHashError):
        return False


def needs_rehash(password_hash: str) -> bool:
    try:
        return _password_hasher.check_needs_rehash(password_hash)
    except InvalidHashError:
        return False


STRICT_PASSWORD_REGEX = re.compile(r"^[a-z]{8,12}$")
STRICT_PASSWORD_ERROR = (
    "Password must contain 8–12 lowercase English letters only (a–z), "
    "without spaces, numbers, uppercase letters or symbols."
)


def validate_strict_lowercase_password(password: str) -> Optional[str]:
    if not isinstance(password, str) or not STRICT_PASSWORD_REGEX.fullmatch(password):
        return STRICT_PASSWORD_ERROR
    return None


def validate_password_strength(password: str) -> Optional[str]:
    return validate_strict_lowercase_password(password)


def validate_super_admin_pin(password: str) -> Optional[str]:
    return validate_strict_lowercase_password(password)


def validate_super_admin_initial_password(password: str) -> Optional[str]:
    return validate_strict_lowercase_password(password)


def generate_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def build_otpauth_uri(*, secret: str, username: str, issuer: str = "Selam Cafeteria") -> str:
    label = urllib.parse.quote(f"{issuer}:{username}")
    qs = urllib.parse.urlencode(
        {
            "secret": secret,
            "issuer": issuer,
            "algorithm": "SHA1",
            "digits": "6",
            "period": "30",
        }
    )
    return f"otpauth://totp/{label}?{qs}"


def compute_totp_code(
    secret_b32: str, timestamp_seconds: Optional[float] = None, step_seconds: int = 30, digits: int = 6
) -> str:
    cleaned = re.sub(r"\s+", "", secret_b32.upper())
    padding = (-len(cleaned)) % 8
    key = base64.b32decode(cleaned + ("=" * padding), casefold=True)
    ts = datetime.now(timezone.utc).timestamp() if timestamp_seconds is None else timestamp_seconds
    counter = int(ts // step_seconds)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    binary = (
        ((digest[offset] & 0x7F) << 24)
        | ((digest[offset + 1] & 0xFF) << 16)
        | ((digest[offset + 2] & 0xFF) << 8)
        | (digest[offset + 3] & 0xFF)
    )
    return str(binary % (10**digits)).zfill(digits)


def verify_totp_code(secret_b32: str, code: str, window_steps: int = 1) -> bool:
    normalized = re.sub(r"\s+", "", str(code or ""))
    if not re.fullmatch(r"[0-9]{6}", normalized) or not secret_b32:
        return False
    now_ts = datetime.now(timezone.utc).timestamp()
    for delta in range(-window_steps, window_steps + 1):
        candidate = compute_totp_code(secret_b32, now_ts + delta * 30)
        if hmac.compare_digest(candidate, normalized):
            return True
    return False


def generate_mfa_backup_codes(count: int = 8) -> Tuple[List[str], List[str]]:
    codes: List[str] = []
    hashes: List[str] = []
    for _ in range(count):
        raw = secrets.token_hex(4).upper()
        formatted = f"{raw[:4]}-{raw[4:]}"
        codes.append(formatted)
        hashes.append(hash_token(formatted))
    return codes, hashes


def generate_mfa_challenge_token() -> str:
    return f"MFA-{secrets.token_urlsafe(24)}"


def verify_hmac_signature(payload_bytes: bytes, signature_hex: str, secret: str) -> bool:
    if not secret or not signature_hex:
        return False
    expected = hmac.new(secret.encode("utf-8"), payload_bytes, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature_hex.strip().lower())


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_access_token(
    *,
    user_id: uuid.UUID,
    username: str,
    is_super_admin: bool,
    role_name: Optional[str],
    session_id: Optional[str] = None,
    expires_delta: Optional[timedelta] = None,
) -> Tuple[str, str, datetime]:
    settings = get_settings()
    now = utc_now()
    expire = now + (expires_delta or timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES))
    jti = str(uuid.uuid4())
    payload: Dict[str, Any] = {
        "sub": str(user_id),
        "username": username,
        "is_super_admin": is_super_admin,
        "role": role_name,
        "type": "access",
        "jti": jti,
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
    }
    if session_id:
        payload["sid"] = str(session_id)
    encoded = jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)
    return encoded, jti, expire


def create_refresh_token(
    *,
    user_id: uuid.UUID,
    token_family: Optional[uuid.UUID] = None,
    expires_delta: Optional[timedelta] = None,
) -> Tuple[str, uuid.UUID, uuid.UUID, datetime]:
    settings = get_settings()
    now = utc_now()
    expire = now + (expires_delta or timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS))
    jti = uuid.uuid4()
    family = token_family or uuid.uuid4()
    payload: Dict[str, Any] = {
        "sub": str(user_id),
        "type": "refresh",
        "jti": str(jti),
        "family": str(family),
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
    }
    encoded = jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)
    return encoded, jti, family, expire


def decode_token(token: str, expected_type: str) -> Dict[str, Any]:
    settings = get_settings()
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET_KEY,
            algorithms=[settings.JWT_ALGORITHM],
        )
    except InvalidTokenError as exc:
        raise ValueError("Invalid or expired authentication token.") from exc

    if payload.get("type") != expected_type:
        raise ValueError("Unexpected token type.")
    if not payload.get("sub") or not payload.get("jti"):
        raise ValueError("Malformed token claims.")
    return payload


class SlidingWindowRateLimiter:
    """Thread-safe sliding-window rate limiter for authentication endpoints."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._attempts: Dict[str, Deque[float]] = defaultdict(deque)

    def check_and_record(self, key: str, max_attempts: int, window_seconds: int) -> Tuple[bool, int]:
        now = utc_now().timestamp()
        cutoff = now - window_seconds
        with self._lock:
            bucket = self._attempts[key]
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            if len(bucket) >= max_attempts:
                retry_after = max(1, int(bucket[0] + window_seconds - now))
                return False, retry_after
            bucket.append(now)
            return True, 0

    def reset(self, key: str) -> None:
        with self._lock:
            self._attempts.pop(key, None)


auth_rate_limiter = SlidingWindowRateLimiter()


ALLOWED_PLATFORMS = {"desktop_web", "mobile_web", "tablet_web", "android", "ios", "api"}


def resolve_device_meta(
    *,
    device_id: Optional[str] = None,
    device_name: Optional[str] = None,
    platform: Optional[str] = None,
    user_agent: Optional[str] = None,
) -> Tuple[Optional[str], str, str]:
    clean_id = device_id.strip()[:120] if device_id and device_id.strip() else None
    ua = user_agent or ""
    ua_lower = ua.lower()

    plat = (platform or "").strip().lower()[:40]
    if plat not in ALLOWED_PLATFORMS:
        if any(k in ua_lower for k in ("expo", "reactnative", "okhttp", "selam-mobile-android")):
            plat = "android"
        elif any(k in ua_lower for k in ("cfnetwork", "selam-mobile-ios")):
            plat = "ios"
        elif "ipad" in ua_lower or "tablet" in ua_lower:
            plat = "tablet_web"
        elif any(k in ua_lower for k in ("android", "iphone", "ipod", "mobile")):
            plat = "mobile_web"
        else:
            plat = "desktop_web"

    resolved_name = device_name.strip()[:160] if device_name and device_name.strip() else ""
    if not resolved_name:
        if plat == "android":
            resolved_name = "Android Mobile App"
        elif plat == "ios":
            resolved_name = "iOS Mobile App"
        else:
            browser = "Web Browser"
            if "edg/" in ua_lower:
                browser = "Edge"
            elif "chrome/" in ua_lower or "crios/" in ua_lower:
                browser = "Chrome"
            elif "firefox/" in ua_lower or "fxios/" in ua_lower:
                browser = "Firefox"
            elif "safari/" in ua_lower:
                browser = "Safari"

            os_label = "Mobile" if plat == "mobile_web" else "Desktop"
            if "windows" in ua_lower:
                os_label = "Windows"
            elif "android" in ua_lower:
                os_label = "Android"
            elif "iphone" in ua_lower or "ipad" in ua_lower:
                os_label = "iOS"
            elif "mac os" in ua_lower or "macintosh" in ua_lower:
                os_label = "macOS"
            elif "linux" in ua_lower:
                os_label = "Linux"
            resolved_name = f"{browser} on {os_label}"

    return clean_id, resolved_name, plat
