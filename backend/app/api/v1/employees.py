from datetime import date
from typing import Literal, Optional
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta, get_current_user
from app.api.v1.reports import _format_report_response
from app.core.database import get_db
from app.core.permissions import _enforce_password_updated, get_user_permissions, require_permissions
from app.models.user import User
from app.models.workforce import (
    Department,
    Employee,
    EmployeeDocument,
    EmployeeEmploymentHistory,
)
from app.schemas.workforce import (
    DepartmentCreate,
    DepartmentOut,
    DepartmentStatusUpdate,
    DepartmentUpdate,
    EmployeeCreate,
    EmployeeDocumentCreate,
    EmployeeDocumentOut,
    EmployeeHistoryOut,
    EmployeeOut,
    EmployeeProfileOut,
    EmployeePromotionCreate,
    EmployeeStatusUpdate,
    EmployeeUpdate,
)
from app.services.audit_service import record_audit_log


router = APIRouter(tags=["Phase 3.1 — Employees & Departments"])


def _serialize_employee(emp: Employee) -> EmployeeOut:
    return EmployeeOut(
        id=emp.id,
        employee_code=emp.employee_code,
        user_id=emp.user_id,
        full_name=emp.full_name,
        gender=emp.gender,
        phone_number=emp.phone_number,
        email=emp.email,
        address=emp.address,
        department_id=emp.department_id,
        department_name=emp.department.department_name if emp.department else "Unassigned",
        job_position=emp.job_position,
        employment_type=emp.employment_type,
        date_of_employment=emp.date_of_employment,
        employment_status=emp.employment_status,
        emergency_contact_name=emp.emergency_contact_name,
        emergency_contact_phone=emp.emergency_contact_phone,
        profile_photo_url=emp.profile_photo_url,
        notes=emp.notes,
        created_at=emp.created_at,
        updated_at=emp.updated_at,
    )


def _serialize_employee_profile(emp: Employee) -> EmployeeProfileOut:
    base = _serialize_employee(emp)
    return EmployeeProfileOut(
        **base.model_dump(),
        employment_history=[
            EmployeeHistoryOut(
                id=h.id,
                change_type=h.change_type,
                previous_department=h.previous_department,
                new_department=h.new_department,
                previous_position=h.previous_position,
                new_position=h.new_position,
                previous_status=h.previous_status,
                new_status=h.new_status,
                effective_date=h.effective_date,
                notes=h.notes,
                created_at=h.created_at,
            )
            for h in emp.employment_history
        ],
        documents=[
            EmployeeDocumentOut(
                id=d.id,
                document_type=d.document_type,
                title=d.title,
                reference_note=d.reference_note,
                created_at=d.created_at,
            )
            for d in emp.documents
        ],
    )


def _next_employee_code(db: Session) -> str:
    codes = db.scalars(select(Employee.employee_code)).all()
    max_num = 0
    for code in codes:
        if code and code.startswith("EMP-"):
            suffix = code[4:]
            if suffix.isdigit():
                max_num = max(max_num, int(suffix))
    return f"EMP-{max_num + 1:04d}"


def _next_department_code(db: Session) -> str:
    codes = db.scalars(select(Department.department_code)).all()
    max_num = 0
    for code in codes:
        if code and code.startswith("DEPT-"):
            suffix = code[5:]
            if suffix.isdigit():
                max_num = max(max_num, int(suffix))
    return f"DEPT-{max_num + 1:03d}"


# ------------------------------------------------------------------------------
# DEPARTMENTS
# ------------------------------------------------------------------------------


@router.get("/departments", response_model=list[DepartmentOut], summary="List cafeteria departments")
def list_departments(
    include_inactive: bool = Query(default=True),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _enforce_password_updated(current_user)
    perms = get_user_permissions(current_user)
    allowed = {"employees.view", "departments.manage", "shifts.view", "shifts.manage", "attendance.view", "payroll.view"}
    if not current_user.is_super_admin and not (perms & allowed):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions to view departments.")

    stmt = select(Department).order_by(Department.department_code.asc())
    if not include_inactive:
        stmt = stmt.where(Department.is_active.is_(True))
    return db.scalars(stmt).all()


@router.post("/departments", response_model=DepartmentOut, status_code=status.HTTP_201_CREATED)
def create_department(
    payload: DepartmentCreate,
    request: Request,
    current_user: User = Depends(require_permissions("departments.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    name_clean = payload.department_name.strip()
    dup_name = db.scalar(select(Department).where(func.lower(Department.department_name) == name_clean.lower()))
    if dup_name is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Department '{name_clean}' already exists.")

    code_clean = payload.department_code.strip().upper() if payload.department_code else _next_department_code(db)
    dup_code = db.scalar(select(Department).where(Department.department_code == code_clean))
    if dup_code is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Department code '{code_clean}' already exists.")

    dept = Department(
        department_code=code_clean,
        department_name=name_clean,
        department_name_am=payload.department_name_am.strip() if payload.department_name_am else None,
        description=payload.description.strip() if payload.description else None,
        is_active=True,
    )
    db.add(dept)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="DEPARTMENT_CREATED",
        module_name="employees",
        record_type="department",
        record_id=str(dept.id),
        description=f"Created department '{dept.department_name}' ({dept.department_code}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(dept)
    return dept


@router.put("/departments/{department_id}", response_model=DepartmentOut)
def update_department(
    department_id: uuid.UUID,
    payload: DepartmentUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("departments.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    dept = db.scalar(select(Department).where(Department.id == department_id))
    if dept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Department not found.")

    if payload.department_name is not None:
        name_clean = payload.department_name.strip()
        dup = db.scalar(
            select(Department).where(
                func.lower(Department.department_name) == name_clean.lower(),
                Department.id != department_id,
            )
        )
        if dup is not None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Department '{name_clean}' already exists.")
        dept.department_name = name_clean
    if payload.department_name_am is not None:
        dept.department_name_am = payload.department_name_am.strip() or None
    if payload.description is not None:
        dept.description = payload.description.strip() or None

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="DEPARTMENT_UPDATED",
        module_name="employees",
        record_type="department",
        record_id=str(dept.id),
        description=f"Updated department '{dept.department_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(dept)
    return dept


@router.patch("/departments/{department_id}/status", response_model=DepartmentOut)
def update_department_status(
    department_id: uuid.UUID,
    payload: DepartmentStatusUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("departments.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    dept = db.scalar(select(Department).where(Department.id == department_id))
    if dept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Department not found.")

    dept.is_active = payload.is_active
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="DEPARTMENT_STATUS_CHANGED",
        module_name="employees",
        record_type="department",
        record_id=str(dept.id),
        description=f"Set department '{dept.department_name}' active={payload.is_active}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(dept)
    return dept


# ------------------------------------------------------------------------------
# EMPLOYEES (OPERATIONAL ONLY — ZERO SALARY FIELDS)
# ------------------------------------------------------------------------------


@router.get("/employees/me-profile", response_model=Optional[EmployeeProfileOut])
def get_my_employee_profile(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _enforce_password_updated(current_user)
    emp = db.scalar(select(Employee).where(Employee.user_id == current_user.id))
    if emp is None:
        return None
    return _serialize_employee_profile(emp)


@router.get("/employees/dashboard", summary="Operational employee overview (zero salary data)")
def get_employee_dashboard(
    current_user: User = Depends(require_permissions("employees.view")),
    db: Session = Depends(get_db),
):
    employees = db.scalars(select(Employee)).all()
    departments = db.scalars(select(Department).order_by(Department.department_name.asc())).all()

    status_counts: dict[str, int] = {
        "Active": 0,
        "Inactive": 0,
        "On Leave": 0,
        "Suspended": 0,
        "Resigned": 0,
        "Terminated": 0,
    }
    dept_counts: dict[uuid.UUID, int] = {}
    for e in employees:
        status_counts[e.employment_status] = status_counts.get(e.employment_status, 0) + 1
        dept_counts[e.department_id] = dept_counts.get(e.department_id, 0) + 1

    return {
        "total_employees": len(employees),
        "active_employees": status_counts.get("Active", 0),
        "inactive_employees": status_counts.get("Inactive", 0),
        "on_leave_employees": status_counts.get("On Leave", 0),
        "suspended_employees": status_counts.get("Suspended", 0),
        "resigned_employees": status_counts.get("Resigned", 0),
        "terminated_employees": status_counts.get("Terminated", 0),
        "total_departments": sum(1 for d in departments if d.is_active),
        "status_breakdown": status_counts,
        "department_breakdown": [
            {
                "department_id": str(d.id),
                "department_code": d.department_code,
                "department_name": d.department_name,
                "employee_count": dept_counts.get(d.id, 0),
                "is_active": d.is_active,
            }
            for d in departments
        ],
    }


@router.get("/employees/export/report", summary="Operational employee directory report (zero salary fields)")
def export_employees_report(
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    department_id: Optional[uuid.UUID] = Query(default=None),
    employment_status: Optional[str] = Query(default=None, alias="status"),
    current_user: User = Depends(require_permissions("employees.export")),
    db: Session = Depends(get_db),
):
    stmt = select(Employee).order_by(Employee.employee_code.asc())
    if department_id is not None:
        stmt = stmt.where(Employee.department_id == department_id)
    if employment_status:
        stmt = stmt.where(Employee.employment_status == employment_status)

    rows_orm = db.scalars(stmt).all()
    headers = [
        "Employee ID",
        "Full Name",
        "Gender",
        "Phone",
        "Email",
        "Department",
        "Job Position",
        "Employment Type",
        "Date of Employment",
        "Status",
    ]
    rows = []
    dict_rows = []
    for e in rows_orm:
        dept_name = e.department.department_name if e.department else "Unassigned"
        rows.append([
            e.employee_code,
            e.full_name,
            e.gender,
            e.phone_number,
            e.email,
            dept_name,
            e.job_position,
            e.employment_type,
            e.date_of_employment.isoformat(),
            e.employment_status,
        ])
        dict_rows.append({
            "employee_code": e.employee_code,
            "full_name": e.full_name,
            "gender": e.gender,
            "phone_number": e.phone_number,
            "email": e.email,
            "department_name": dept_name,
            "job_position": e.job_position,
            "employment_type": e.employment_type,
            "date_of_employment": e.date_of_employment.isoformat(),
            "employment_status": e.employment_status,
        })

    return _format_report_response(
        filename_base="selam_employees_directory",
        sheet_title="Employees Directory",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )


@router.get("/employees", summary="List employees with search, filter, and pagination")
def list_employees(
    search: Optional[str] = Query(default=None),
    department_id: Optional[uuid.UUID] = Query(default=None),
    employment_status: Optional[str] = Query(default=None, alias="status"),
    employment_type: Optional[str] = Query(default=None),
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    current_user: User = Depends(require_permissions("employees.view")),
    db: Session = Depends(get_db),
):
    stmt = select(Employee)
    count_stmt = select(func.count(Employee.id))

    if search and search.strip():
        pattern = f"%{search.strip()}%"
        cond = or_(
            Employee.employee_code.ilike(pattern),
            Employee.full_name.ilike(pattern),
            Employee.phone_number.ilike(pattern),
            Employee.job_position.ilike(pattern),
        )
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)
    if department_id is not None:
        stmt = stmt.where(Employee.department_id == department_id)
        count_stmt = count_stmt.where(Employee.department_id == department_id)
    if employment_status:
        stmt = stmt.where(Employee.employment_status == employment_status)
        count_stmt = count_stmt.where(Employee.employment_status == employment_status)
    if employment_type:
        stmt = stmt.where(Employee.employment_type == employment_type)
        count_stmt = count_stmt.where(Employee.employment_type == employment_type)

    total = db.scalar(count_stmt) or 0
    rows = db.scalars(stmt.order_by(Employee.employee_code.asc()).offset(skip).limit(limit)).all()
    return {
        "items": [_serialize_employee(e) for e in rows],
        "total": total,
        "skip": skip,
        "limit": limit,
    }


@router.post("/employees", response_model=EmployeeProfileOut, status_code=status.HTTP_201_CREATED)
def create_employee(
    payload: EmployeeCreate,
    request: Request,
    current_user: User = Depends(require_permissions("employees.create")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    dept = db.scalar(select(Department).where(Department.id == payload.department_id))
    if dept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Selected department not found.")

    if payload.user_id is not None:
        linked_user = db.scalar(select(User).where(User.id == payload.user_id))
        if linked_user is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Linked user account not found.")
        existing_link = db.scalar(select(Employee).where(Employee.user_id == payload.user_id))
        if existing_link is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"User account is already linked to employee '{existing_link.employee_code}'.",
            )

    emp_code = _next_employee_code(db)
    emp = Employee(
        employee_code=emp_code,
        user_id=payload.user_id,
        full_name=payload.full_name.strip(),
        gender=payload.gender.strip() if payload.gender else None,
        phone_number=payload.phone_number.strip(),
        email=str(payload.email) if payload.email else None,
        address=payload.address.strip() if payload.address else None,
        department_id=dept.id,
        job_position=payload.job_position.strip(),
        employment_type=payload.employment_type,
        date_of_employment=payload.date_of_employment,
        employment_status=payload.employment_status,
        emergency_contact_name=payload.emergency_contact_name.strip() if payload.emergency_contact_name else None,
        emergency_contact_phone=payload.emergency_contact_phone.strip() if payload.emergency_contact_phone else None,
        profile_photo_url=payload.profile_photo_url.strip() if payload.profile_photo_url else None,
        notes=payload.notes.strip() if payload.notes else None,
        created_by=current_user.id,
    )
    db.add(emp)
    db.flush()

    db.add(
        EmployeeEmploymentHistory(
            employee_id=emp.id,
            change_type="hired",
            new_department=dept.department_name,
            new_position=emp.job_position,
            new_status=emp.employment_status,
            effective_date=emp.date_of_employment,
            notes="Initial employee onboarding profile created.",
            changed_by=current_user.id,
        )
    )

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="EMPLOYEE_CREATED",
        module_name="employees",
        record_type="employee",
        record_id=str(emp.id),
        description=f"Registered employee {emp.employee_code} ({emp.full_name}) in {dept.department_name}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(emp)
    return _serialize_employee_profile(emp)


@router.get("/employees/{employee_id}", response_model=EmployeeProfileOut)
def get_employee_detail(
    employee_id: uuid.UUID,
    current_user: User = Depends(require_permissions("employees.view")),
    db: Session = Depends(get_db),
):
    emp = db.scalar(select(Employee).where(Employee.id == employee_id))
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found.")
    return _serialize_employee_profile(emp)


@router.put("/employees/{employee_id}", response_model=EmployeeProfileOut)
def update_employee(
    employee_id: uuid.UUID,
    payload: EmployeeUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("employees.update")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    emp = db.scalar(select(Employee).where(Employee.id == employee_id))
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found.")

    prev_dept_name = emp.department.department_name if emp.department else None
    prev_position = emp.job_position
    new_dept_name = prev_dept_name

    if payload.department_id is not None and payload.department_id != emp.department_id:
        dept = db.scalar(select(Department).where(Department.id == payload.department_id))
        if dept is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target department not found.")
        emp.department_id = dept.id
        new_dept_name = dept.department_name

    if payload.user_id is not None and payload.user_id != emp.user_id:
        linked_user = db.scalar(select(User).where(User.id == payload.user_id))
        if linked_user is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Linked user account not found.")
        dup = db.scalar(select(Employee).where(Employee.user_id == payload.user_id, Employee.id != emp.id))
        if dup is not None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="User is already linked to another employee.")
        emp.user_id = payload.user_id

    if payload.full_name is not None:
        emp.full_name = payload.full_name.strip()
    if payload.gender is not None:
        emp.gender = payload.gender.strip() or None
    if payload.phone_number is not None:
        emp.phone_number = payload.phone_number.strip()
    if payload.email is not None:
        emp.email = str(payload.email)
    if payload.address is not None:
        emp.address = payload.address.strip() or None
    if payload.job_position is not None:
        emp.job_position = payload.job_position.strip()
    if payload.employment_type is not None:
        emp.employment_type = payload.employment_type
    if payload.date_of_employment is not None:
        emp.date_of_employment = payload.date_of_employment
    if payload.emergency_contact_name is not None:
        emp.emergency_contact_name = payload.emergency_contact_name.strip() or None
    if payload.emergency_contact_phone is not None:
        emp.emergency_contact_phone = payload.emergency_contact_phone.strip() or None
    if payload.profile_photo_url is not None:
        emp.profile_photo_url = payload.profile_photo_url.strip() or None
    if payload.notes is not None:
        emp.notes = payload.notes.strip() or None

    if new_dept_name != prev_dept_name or emp.job_position != prev_position:
        db.add(
            EmployeeEmploymentHistory(
                employee_id=emp.id,
                change_type="transfer_or_role_update",
                previous_department=prev_dept_name,
                new_department=new_dept_name,
                previous_position=prev_position,
                new_position=emp.job_position,
                previous_status=emp.employment_status,
                new_status=emp.employment_status,
                effective_date=date.today(),
                notes="Department or job position updated.",
                changed_by=current_user.id,
            )
        )

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="EMPLOYEE_UPDATED",
        module_name="employees",
        record_type="employee",
        record_id=str(emp.id),
        description=f"Updated operational profile for {emp.employee_code} ({emp.full_name}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(emp)
    return _serialize_employee_profile(emp)


@router.patch("/employees/{employee_id}/status", response_model=EmployeeProfileOut)
def update_employee_status(
    employee_id: uuid.UUID,
    payload: EmployeeStatusUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("employees.status")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    emp = db.scalar(select(Employee).where(Employee.id == employee_id))
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found.")

    prev_status = emp.employment_status
    emp.employment_status = payload.employment_status

    db.add(
        EmployeeEmploymentHistory(
            employee_id=emp.id,
            change_type="status_change",
            previous_department=emp.department.department_name if emp.department else None,
            new_department=emp.department.department_name if emp.department else None,
            previous_position=emp.job_position,
            new_position=emp.job_position,
            previous_status=prev_status,
            new_status=payload.employment_status,
            effective_date=payload.effective_date or date.today(),
            notes=payload.notes,
            changed_by=current_user.id,
        )
    )

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="EMPLOYEE_STATUS_UPDATED",
        module_name="employees",
        record_type="employee",
        record_id=str(emp.id),
        description=f"Changed status of {emp.employee_code} from '{prev_status}' to '{payload.employment_status}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(emp)
    return _serialize_employee_profile(emp)


@router.post("/employees/{employee_id}/promotions", response_model=EmployeeProfileOut)
def record_employee_promotion(
    employee_id: uuid.UUID,
    payload: EmployeePromotionCreate,
    request: Request,
    current_user: User = Depends(require_permissions("employees.update")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    emp = db.scalar(select(Employee).where(Employee.id == employee_id))
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found.")

    prev_dept = emp.department.department_name if emp.department else None
    new_dept = prev_dept
    if payload.department_id is not None:
        dept = db.scalar(select(Department).where(Department.id == payload.department_id))
        if dept is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target department not found.")
        emp.department_id = dept.id
        new_dept = dept.department_name

    prev_pos = emp.job_position
    emp.job_position = payload.new_position.strip()

    db.add(
        EmployeeEmploymentHistory(
            employee_id=emp.id,
            change_type="promotion",
            previous_department=prev_dept,
            new_department=new_dept,
            previous_position=prev_pos,
            new_position=emp.job_position,
            previous_status=emp.employment_status,
            new_status=emp.employment_status,
            effective_date=payload.effective_date,
            notes=payload.notes,
            changed_by=current_user.id,
        )
    )

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="EMPLOYEE_PROMOTED",
        module_name="employees",
        record_type="employee",
        record_id=str(emp.id),
        description=f"Promoted {emp.employee_code} from '{prev_pos}' to '{emp.job_position}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(emp)
    return _serialize_employee_profile(emp)


@router.post("/employees/{employee_id}/documents", response_model=EmployeeProfileOut)
def add_employee_document(
    employee_id: uuid.UUID,
    payload: EmployeeDocumentCreate,
    request: Request,
    current_user: User = Depends(require_permissions("employees.update")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    emp = db.scalar(select(Employee).where(Employee.id == employee_id))
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found.")

    db.add(
        EmployeeDocument(
            employee_id=emp.id,
            document_type=payload.document_type.strip(),
            title=payload.title.strip(),
            reference_note=payload.reference_note.strip() if payload.reference_note else None,
            uploaded_by=current_user.id,
        )
    )
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="EMPLOYEE_DOCUMENT_ADDED",
        module_name="employees",
        record_type="employee_document",
        record_id=str(emp.id),
        description=f"Added document '{payload.title}' for employee {emp.employee_code}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(emp)
    return _serialize_employee_profile(emp)
