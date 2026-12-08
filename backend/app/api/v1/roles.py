from typing import List
import uuid
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.core.database import get_db
from app.core.permissions import PAYROLL_PERMISSIONS, require_permissions
from app.models.rbac import Permission, Role, RolePermission
from app.models.user import User
from app.schemas.rbac import PermissionOut, RoleCreate, RoleOut, RolePermissionsUpdate
from app.services.audit_service import record_audit_log


router = APIRouter(tags=["Roles & Permissions"])


def _to_role_out(role: Role) -> RoleOut:
    perms = [
        PermissionOut.model_validate(rp.permission)
        for rp in role.role_permissions
        if rp.permission is not None
    ]
    perms.sort(key=lambda p: (p.module_name, p.permission_name))
    return RoleOut(
        id=role.id,
        role_name=role.role_name,
        description=role.description,
        is_system_role=role.is_system_role,
        permissions=perms,
        created_at=role.created_at,
        updated_at=role.updated_at,
    )


@router.get("/roles", response_model=List[RoleOut], summary="List all system and custom roles")
def list_roles(
    current_user: User = Depends(require_permissions("roles.view")),
    db: Session = Depends(get_db),
):
    roles = db.scalars(select(Role).order_by(Role.is_system_role.desc(), Role.role_name.asc())).all()
    return [_to_role_out(r) for r in roles]


@router.post("/roles", response_model=RoleOut, status_code=status.HTTP_201_CREATED, summary="Create a custom role")
def create_role(
    payload: RoleCreate,
    request: Request,
    current_user: User = Depends(require_permissions("roles.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    name = payload.role_name.strip()
    existing = db.scalar(select(Role).where(Role.role_name == name))
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Role '{name}' already exists.",
        )

    role = Role(
        role_name=name,
        description=payload.description.strip() if payload.description else None,
        is_system_role=False,
    )
    db.add(role)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        action="ROLE_CREATED",
        module_name="roles",
        record_type="role",
        record_id=str(role.id),
        description=f"Created custom role '{role.role_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(role)
    return _to_role_out(role)


@router.get("/permissions", response_model=List[PermissionOut], summary="List all available RBAC permissions")
def list_permissions(
    current_user: User = Depends(require_permissions("roles.view")),
    db: Session = Depends(get_db),
):
    perms = db.scalars(
        select(Permission).order_by(Permission.module_name.asc(), Permission.permission_name.asc())
    ).all()
    return [PermissionOut.model_validate(p) for p in perms]


@router.get("/roles/{role_id}/permissions", response_model=List[PermissionOut], summary="Get permissions assigned to a role")
def get_role_permissions(
    role_id: uuid.UUID,
    current_user: User = Depends(require_permissions("roles.view")),
    db: Session = Depends(get_db),
):
    role = db.scalar(select(Role).where(Role.id == role_id))
    if role is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Role not found.")
    perms = [
        PermissionOut.model_validate(rp.permission)
        for rp in role.role_permissions
        if rp.permission is not None
    ]
    perms.sort(key=lambda p: (p.module_name, p.permission_name))
    return perms


@router.put("/roles/{role_id}/permissions", response_model=RoleOut, summary="Update permissions assigned to a role")
def update_role_permissions(
    role_id: uuid.UUID,
    payload: RolePermissionsUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("roles.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    role = db.scalar(select(Role).where(Role.id == role_id))
    if role is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Role not found.")

    if role.role_name == "Super Admin":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Super Admin governance permissions cannot be restricted.",
        )

    unique_ids = list(dict.fromkeys(payload.permission_ids))
    if unique_ids:
        found_perms = db.scalars(select(Permission).where(Permission.id.in_(unique_ids))).all()
        if len(found_perms) != len(unique_ids):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="One or more permission IDs are invalid.",
            )
    else:
        found_perms = []

    if role.role_name != "General Manager" and any(p.permission_name in PAYROLL_PERMISSIONS for p in found_perms):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Confidential payroll permissions can only belong to the General Manager role.",
        )

    db.execute(delete(RolePermission).where(RolePermission.role_id == role.id))
    db.flush()

    for perm in found_perms:
        db.add(RolePermission(role_id=role.id, permission_id=perm.id))

    perm_names = sorted(p.permission_name for p in found_perms)
    record_audit_log(
        db,
        user_id=current_user.id,
        action="ROLE_PERMISSIONS_UPDATED",
        module_name="roles",
        record_type="role",
        record_id=str(role.id),
        description=f"Updated permissions for role '{role.role_name}': {', '.join(perm_names) if perm_names else 'none'}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(role)
    role = db.scalar(select(Role).where(Role.id == role_id))
    return _to_role_out(role)
