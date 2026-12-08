from datetime import datetime, timezone
import threading
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.config import AUTH_POLICY_FLAGS, get_settings
from app.core.database import get_db
from app.core.permissions import require_super_admin
from app.models.user import User
from app.services.bootstrap import is_initial_setup_completed


router = APIRouter(tags=["System Health"])

_health_lock = threading.Lock()
_last_successful_health_utc: Optional[str] = None
_last_health_error: Optional[str] = None


@router.get("/health", summary="Check API and PostgreSQL database connectivity")
def health_check(db: Session = Depends(get_db)):
    global _last_successful_health_utc, _last_health_error
    settings = get_settings()
    now_iso = datetime.now(timezone.utc).isoformat()
    try:
        db.execute(text("SELECT 1"))
        db_status = "connected"
        with _health_lock:
            _last_successful_health_utc = now_iso
            _last_health_error = None
    except Exception as exc:
        with _health_lock:
            _last_health_error = f"{now_iso}: Database connectivity check failed ({type(exc).__name__})"
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database service is temporarily unavailable.",
        ) from exc

    super_admin_initialized = False
    try:
        super_admin_initialized = is_initial_setup_completed(db)
    except Exception:
        pass

    return {
        "status": "healthy",
        "api": "online",
        "service": settings.APP_NAME,
        "environment": settings.APP_ENV,
        "database": db_status,
        "super_admin_initialized": super_admin_initialized,
        "initial_setup_completed": super_admin_initialized,
        "deployment_node_mode": settings.DEPLOYMENT_NODE_MODE,
        "node_device_id": settings.NODE_DEVICE_ID,
        "timezone": "Africa/Addis_Ababa",
        "currency": "ETB",
        "auth_policy": AUTH_POLICY_FLAGS,
        "timestamp_utc": now_iso,
    }


@router.get(
    "/health/diagnostics",
    summary="Super Admin-only non-secret system health diagnostics",
)
def get_super_admin_diagnostics(
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    global _last_successful_health_utc, _last_health_error
    settings = get_settings()
    now_iso = datetime.now(timezone.utc).isoformat()
    db_connected = False
    current_error: Optional[str] = None
    super_admin_initialized = False

    try:
        db.execute(text("SELECT 1"))
        db_connected = True
        super_admin_initialized = is_initial_setup_completed(db)
        with _health_lock:
            _last_successful_health_utc = now_iso
            _last_health_error = None
    except Exception as exc:
        current_error = f"Database connectivity failed ({type(exc).__name__})"
        with _health_lock:
            _last_health_error = f"{now_iso}: {current_error}"

    with _health_lock:
        last_ok = _last_successful_health_utc
        last_err = current_error or _last_health_error

    return {
        "checked_by": current_user.username,
        "application_status": "online",
        "api_version": "3.1.0",
        "database_status": "connected" if db_connected else "disconnected",
        "database_query_verified": db_connected,
        "last_successful_health_check_utc": last_ok,
        "last_connection_error": last_err,
        "environment": settings.APP_ENV,
        "deployment_node_mode": settings.DEPLOYMENT_NODE_MODE,
        "node_device_id": settings.NODE_DEVICE_ID,
        "super_admin_initialized": super_admin_initialized,
        "initial_setup_completed": super_admin_initialized,
        "timezone": "Africa/Addis_Ababa",
        "currency": "ETB",
        "checked_at_utc": now_iso,
    }
