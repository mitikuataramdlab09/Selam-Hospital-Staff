from datetime import date
from typing import Dict, List, Optional
import uuid
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.core.database import get_db
from app.core.permissions import require_super_admin
from app.core.security import hash_password, utc_now, validate_password_strength
from app.models.audit import AuditLog
from app.models.rbac import Role
from app.models.user import RefreshToken, User
from app.models.workforce import Department, Employee, EmployeeEmploymentHistory
from app.schemas.audit import AuditLogOut
from app.schemas.user import UserCreate, UserOut, UserResetPasswordIn, UserStatusUpdate, UserUpdate
from app.services.audit_service import record_audit_log


router = APIRouter(prefix="/users", tags=["User Management (Super Admin Only)"])


def _next_employee_code(db: Session) -> str:
    codes = db.scalars(select(Employee.employee_code)).all()
    max_num = 0
    for code in codes:
        if code and code.startswith("EMP-"):
            suffix = code[4:]
            if suffix.isdigit():
                max_num = max(max_num, int(suffix))
    return f"EMP-{max_num + 1:04d}"


def _employee_code_map(db: Session, user_ids: List[uuid.UUID]) -> Dict[uuid.UUID, str]:
    if not user_ids:
        return {}
    rows = db.execute(
        select(Employee.user_id, Employee.employee_code).where(Employee.user_id.in_(user_ids))
    ).all()
    return {uid: code for uid, code in rows if uid is not None}


def _to_user_out(user: User, employee_code: Optional[str] = None) -> UserOut:
    return UserOut(
        id=user.id,
        full_name=user.full_name,
        username=user.username,
        email=user.email,
        phone_number=user.phone_number,
        department_id=user.department_id,
        department_name=user.department.department_name if user.department else None,
        position=user.position,
        employee_code=employee_code,
        role_id=user.role_id,
        role_name=user.role.role_name if user.role else "Unassigned",
        is_active=user.is_active,
        is_super_admin=user.is_super_admin,
        must_change_password=user.must_change_password,
        last_login_at=user.last_login_at,
        last_password_change_at=user.last_password_change_at,
        created_by=user.created_by,
        created_at=user.created_at,
        updated_at=user.updated_at,
    )


@router.get("", response_model=List[UserOut], summary="List staff and administrator accounts (Super Admin only)")
def list_users(
    search: Optional[str] = Query(default=None, max_length=120),
    role_id: Optional[uuid.UUID] = Query(default=None),
    department_id: Optional[uuid.UUID] = Query(default=None),
    is_active: Optional[bool] = Query(default=None),
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    stmt = select(User)
    if role_id is not None:
        stmt = stmt.where(User.role_id == role_id)
    if department_id is not None:
        stmt = stmt.where(User.department_id == department_id)
    if is_active is not None:
        stmt = stmt.where(User.is_active.is_(is_active))
    if search and search.strip():
        pat = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                User.full_name.ilike(pat),
                User.username.ilike(pat),
                User.position.ilike(pat),
                User.phone_number.ilike(pat),
                User.email.ilike(pat),
            )
        )

    users = db.scalars(stmt.order_by(User.created_at.desc())).all()
    code_map = _employee_code_map(db, [u.id for u in users])
    return [_to_user_out(u, code_map.get(u.id)) for u in users]


@router.post(
    "",
    response_model=UserOut,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new staff or employee account with temporary password (Super Admin only)",
)
def create_user(
    payload: UserCreate,
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)

    if payload.confirm_password is not None and payload.password != payload.confirm_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Temporary password and confirmation password do not match.",
        )

    strength_error = validate_password_strength(payload.password)
    if strength_error:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=strength_error)

    role = db.scalar(select(Role).where(Role.id == payload.role_id))
    if role is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Selected role not found.")

    if role.role_name == "Super Admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Use Super Admin invitations to create additional Super Admin accounts.",
        )

    department: Optional[Department] = None
    if payload.department_id is not None:
        department = db.scalar(select(Department).where(Department.id == payload.department_id))
        if department is None or not department.is_active:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Selected department not found or inactive.")

    dup_username = db.scalar(select(User).where(User.username == payload.username))
    if dup_username is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username already exists.",
        )

    if payload.email:
        dup_email = db.scalar(select(User).where(User.email == str(payload.email)))
        if dup_email is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Email '{payload.email}' is already registered.",
            )

    clean_emp_code: Optional[str] = None
    if payload.employee_code:
        clean_emp_code = payload.employee_code.strip().upper()
        dup_emp = db.scalar(select(Employee).where(Employee.employee_code == clean_emp_code))
        if dup_emp is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Employee ID '{clean_emp_code}' is already assigned.",
            )

    new_user = User(
        full_name=payload.full_name.strip(),
        username=payload.username,
        email=str(payload.email) if payload.email else None,
        phone_number=payload.phone_number.strip() if payload.phone_number else None,
        department_id=department.id if department else None,
        position=payload.position.strip() if payload.position else role.role_name,
        password_hash=hash_password(payload.password),
        role_id=role.id,
        is_active=payload.is_active,
        is_super_admin=False,  # Never allow privilege escalation via staff account creation
        must_change_password=payload.must_change_password,
        created_by=current_user.id,
    )
    db.add(new_user)

    try:
        db.flush()

        linked_code: Optional[str] = None
        if department is not None:
            linked_code = clean_emp_code or _next_employee_code(db)
            emp = Employee(
                employee_code=linked_code,
                user_id=new_user.id,
                full_name=new_user.full_name,
                phone_number=new_user.phone_number or "Not Provided",
                email=new_user.email,
                department_id=department.id,
                job_position=new_user.position or role.role_name,
                employment_type="full_time",
                date_of_employment=date.today(),
                employment_status="Active" if payload.is_active else "Inactive",
                created_by=current_user.id,
            )
            db.add(emp)
            db.flush()
            db.add(
                EmployeeEmploymentHistory(
                    employee_id=emp.id,
                    change_type="Hired",
                    new_department=department.department_name,
                    new_position=emp.job_position,
                    new_status=emp.employment_status,
                    effective_date=date.today(),
                    notes=f"Account '{new_user.username}' provisioned by Super Admin.",
                    changed_by=current_user.id,
                )
            )

        record_audit_log(
            db,
            user_id=current_user.id,
            user_role="Super Admin",
            action="USER_CREATED",
            module_name="users",
            record_type="user",
            record_id=str(new_user.id),
            description=(
                f"Super Admin '{current_user.username}' created account '{new_user.username}' "
                f"(role='{role.role_name}', department='{department.department_name if department else 'None'}', "
                f"must_change_password={new_user.must_change_password})."
            ),
            ip_address=ip_address,
            user_agent=user_agent,
            severity="medium",
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username already exists.",
        ) from exc

    db.refresh(new_user)
    code_map = _employee_code_map(db, [new_user.id])
    return _to_user_out(new_user, code_map.get(new_user.id))


@router.get("/{user_id}", response_model=UserOut, summary="Get user account details (Super Admin only)")
def get_user(
    user_id: uuid.UUID,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    user = db.scalar(select(User).where(User.id == user_id))
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    code_map = _employee_code_map(db, [user.id])
    return _to_user_out(user, code_map.get(user.id))


@router.put("/{user_id}", response_model=UserOut, summary="Update user profile, department, position, or role (Super Admin only)")
def update_user(
    user_id: uuid.UUID,
    payload: UserUpdate,
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    user = db.scalar(select(User).where(User.id == user_id))
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

    changes = []
    if payload.full_name is not None:
        user.full_name = payload.full_name.strip()
        changes.append("full_name")

    if payload.email is not None:
        email_val = str(payload.email)
        dup_email = db.scalar(select(User).where(User.email == email_val, User.id != user.id))
        if dup_email is not None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email is already in use.")
        user.email = email_val
        changes.append("email")
    elif "email" in payload.model_fields_set and payload.email is None:
        user.email = None
        changes.append("email")

    if payload.phone_number is not None:
        user.phone_number = payload.phone_number.strip() or None
        changes.append("phone_number")
    elif "phone_number" in payload.model_fields_set and payload.phone_number is None:
        user.phone_number = None
        changes.append("phone_number")

    if payload.department_id is not None:
        dept = db.scalar(select(Department).where(Department.id == payload.department_id))
        if dept is None or not dept.is_active:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Selected department not found or inactive.")
        user.department_id = dept.id
        changes.append(f"department={dept.department_name}")
    elif "department_id" in payload.model_fields_set and payload.department_id is None:
        user.department_id = None
        changes.append("department=None")

    if payload.position is not None:
        user.position = payload.position.strip() or None
        changes.append("position")
    elif "position" in payload.model_fields_set and payload.position is None:
        user.position = None
        changes.append("position")

    if payload.must_change_password is not None:
        user.must_change_password = payload.must_change_password
        changes.append("must_change_password")

    if payload.role_id is not None and payload.role_id != user.role_id:
        role = db.scalar(select(Role).where(Role.id == payload.role_id))
        if role is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Role not found.")
        if role.role_name == "Super Admin" and not user.is_super_admin:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Use Super Admin invitations to grant Super Admin privileges.",
            )
        if user.is_super_admin and role.role_name != "Super Admin":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot downgrade a Super Admin's primary role.",
            )
        user.role_id = role.id
        changes.append(f"role={role.role_name}")

    # Sync linked operational Employee record (without touching any salary/payroll records)
    linked_emp = db.scalar(select(Employee).where(Employee.user_id == user.id))
    if linked_emp is not None:
        linked_emp.full_name = user.full_name
        linked_emp.email = user.email
        if user.phone_number:
            linked_emp.phone_number = user.phone_number
        if user.department_id is not None:
            linked_emp.department_id = user.department_id
        if user.position:
            linked_emp.job_position = user.position

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="Super Admin",
        action="USER_UPDATED",
        module_name="users",
        record_type="user",
        record_id=str(user.id),
        description=f"Updated user '{user.username}' fields: {', '.join(changes) if changes else 'none'}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(user)
    code_map = _employee_code_map(db, [user.id])
    return _to_user_out(user, code_map.get(user.id))


@router.patch("/{user_id}/status", response_model=UserOut, summary="Activate or deactivate a staff account (Super Admin only)")
def update_user_status(
    user_id: uuid.UUID,
    payload: UserStatusUpdate,
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    user = db.scalar(select(User).where(User.id == user_id))
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

    if user.id == current_user.id and not payload.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot deactivate your own currently signed-in account.",
        )

    if user.is_super_admin and not payload.is_active:
        active_super_count = db.scalar(
            select(func.count(User.id)).where(
                User.is_super_admin.is_(True),
                User.is_active.is_(True),
                User.id != user.id,
            )
        ) or 0
        if active_super_count == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot deactivate the only active Super Admin account.",
            )

    user.is_active = payload.is_active
    if not payload.is_active:
        db.execute(
            update(RefreshToken)
            .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=utc_now())
        )

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="Super Admin",
        action="USER_ACTIVATED" if payload.is_active else "USER_DEACTIVATED",
        module_name="users",
        record_type="user",
        record_id=str(user.id),
        description=f"{'Activated' if payload.is_active else 'Deactivated'} user '{user.username}'.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="medium",
    )
    db.commit()
    db.refresh(user)
    code_map = _employee_code_map(db, [user.id])
    return _to_user_out(user, code_map.get(user.id))


@router.post(
    "/{user_id}/reset-password",
    response_model=UserOut,
    summary="Reset an employee's temporary password and force change on next login (Super Admin only)",
)
def reset_user_password(
    user_id: uuid.UUID,
    payload: UserResetPasswordIn,
    request: Request,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    user = db.scalar(select(User).where(User.id == user_id))
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

    if payload.temporary_password != payload.confirm_temporary_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Temporary password and confirmation password do not match.",
        )

    strength_error = validate_password_strength(payload.temporary_password)
    if strength_error:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=strength_error)

    user.password_hash = hash_password(payload.temporary_password)
    user.must_change_password = True
    user.failed_login_attempts = 0
    user.locked_until = None

    if payload.revoke_sessions:
        db.execute(
            update(RefreshToken)
            .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=utc_now())
        )

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="Super Admin",
        action="USER_PASSWORD_RESET",
        module_name="users",
        record_type="user",
        record_id=str(user.id),
        description=f"Super Admin '{current_user.username}' issued a temporary password reset for '{user.username}' (must_change_password=True).",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(user)
    code_map = _employee_code_map(db, [user.id])
    return _to_user_out(user, code_map.get(user.id))


@router.get("/{user_id}/history", response_model=List[AuditLogOut], summary="View audit history for a user account (Super Admin only)")
def get_user_history(
    user_id: uuid.UUID,
    current_user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    user = db.scalar(select(User).where(User.id == user_id))
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

    rows = db.scalars(
        select(AuditLog)
        .where(or_(AuditLog.record_id == str(user_id), AuditLog.user_id == user_id))
        .order_by(AuditLog.created_at.desc())
        .limit(40)
    ).all()
    return [
        AuditLogOut(
            id=entry.id,
            user_id=entry.user_id,
            username=entry.user.username if entry.user else None,
            user_full_name=entry.user.full_name if entry.user else None,
            user_role=entry.user_role,
            workstation=entry.workstation,
            action=entry.action,
            module_name=entry.module_name,
            record_type=entry.record_type,
            record_id=entry.record_id,
            transaction_id=entry.transaction_id,
            description=entry.description,
            before_values=entry.before_values,
            after_values=entry.after_values,
            reason=entry.reason,
            approval_record=entry.approval_record,
            severity=entry.severity,
            ip_address=entry.ip_address,
            user_agent=entry.user_agent,
            created_at=entry.created_at,
        )
        for entry in rows
    ]
