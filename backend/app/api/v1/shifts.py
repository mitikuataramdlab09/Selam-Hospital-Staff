from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.api.v1.reports import _format_report_response
from app.core.database import get_db
from app.core.permissions import get_user_permissions, require_permissions
from app.models.user import User
from app.models.workforce import (
    AttendanceRecord,
    Department,
    Employee,
    RecurringShiftRule,
    ShiftApprovalHistory,
    ShiftAssignment,
    ShiftChangeRequest,
    ShiftTemplate,
)
from app.schemas.workforce import (
    RecurringShiftScheduleCreate,
    ShiftAssignmentCancel,
    ShiftAssignmentCreate,
    ShiftAssignmentOut,
    ShiftAssignmentUpdate,
    ShiftChangeRequestCreate,
    ShiftChangeRequestOut,
    ShiftChangeRequestReview,
    ShiftTemplateCreate,
    ShiftTemplateOut,
    ShiftTemplateStatusUpdate,
    ShiftTemplateUpdate,
)
from app.services.audit_service import record_audit_log


router = APIRouter(prefix="/shifts", tags=["Phase 3.3 — Shift Management"])

ADDIS_TZ = timezone(timedelta(hours=3))


def _compute_shift_window(assignment_date: date, tmpl: ShiftTemplate) -> tuple[datetime, datetime, bool]:
    crosses = tmpl.end_time <= tmpl.start_time
    start_dt = datetime.combine(assignment_date, tmpl.start_time, tzinfo=ADDIS_TZ)
    end_date = assignment_date + timedelta(days=1) if crosses else assignment_date
    end_dt = datetime.combine(end_date, tmpl.end_time, tzinfo=ADDIS_TZ)
    return start_dt, end_dt, crosses


def _serialize_template(t: ShiftTemplate) -> ShiftTemplateOut:
    return ShiftTemplateOut(
        id=t.id,
        shift_code=t.shift_code,
        shift_name=t.shift_name,
        shift_name_am=t.shift_name_am,
        shift_type=t.shift_type,
        start_time=t.start_time,
        end_time=t.end_time,
        crosses_midnight=t.crosses_midnight,
        break_duration_minutes=t.break_duration_minutes,
        grace_period_minutes=t.grace_period_minutes,
        department_id=t.department_id,
        department_name=t.department.department_name if t.department else None,
        max_staff_capacity=t.max_staff_capacity,
        is_active=t.is_active,
        description=t.description,
    )


def _serialize_assignment(a: ShiftAssignment) -> ShiftAssignmentOut:
    return ShiftAssignmentOut(
        id=a.id,
        employee_id=a.employee_id,
        employee_code=a.employee.employee_code if a.employee else "",
        employee_name=a.employee.full_name if a.employee else "",
        department_id=a.department_id,
        department_name=a.department.department_name if a.department else "Unassigned",
        shift_template_id=a.shift_template_id,
        shift_name=a.shift_template.shift_name if a.shift_template else "",
        shift_type=a.shift_template.shift_type if a.shift_template else "custom",
        assignment_date=a.assignment_date,
        scheduled_start_at=a.scheduled_start_at,
        scheduled_end_at=a.scheduled_end_at,
        crosses_midnight=a.shift_template.crosses_midnight if a.shift_template else False,
        status=a.status,
        notes=a.notes,
        cancellation_reason=a.cancellation_reason,
    )


def _serialize_change_req(req: ShiftChangeRequest) -> ShiftChangeRequestOut:
    return ShiftChangeRequestOut(
        id=req.id,
        shift_assignment_id=req.shift_assignment_id,
        employee_id=req.employee_id,
        employee_code=req.employee.employee_code if req.employee else "",
        employee_name=req.employee.full_name if req.employee else "",
        current_assignment_date=req.shift_assignment.assignment_date if req.shift_assignment else date.today(),
        current_shift_name=(
            req.shift_assignment.shift_template.shift_name
            if (req.shift_assignment and req.shift_assignment.shift_template)
            else ""
        ),
        request_type=req.request_type,
        target_date=req.target_date,
        target_shift_template_id=req.target_shift_template_id,
        swap_with_employee_id=req.swap_with_employee_id,
        reason=req.reason,
        status=req.status,
        review_notes=req.review_notes,
        reviewed_at=req.reviewed_at,
        created_at=req.created_at,
    )


def _next_shift_code(db: Session) -> str:
    codes = db.scalars(select(ShiftTemplate.shift_code)).all()
    max_num = 0
    for code in codes:
        if code and code.startswith("SHF-"):
            part = code[4:]
            if part.isdigit():
                max_num = max(max_num, int(part))
    return f"SHF-{max_num + 1:03d}"


def _validate_assignment_rules(
    db: Session,
    *,
    emp: Employee,
    tmpl: ShiftTemplate,
    assignment_date: date,
    start_dt: datetime,
    end_dt: datetime,
    override_capacity: bool,
    exclude_assignment_id: Optional[uuid.UUID] = None,
) -> None:
    if emp.employment_status != "Active":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot assign shift: employee '{emp.employee_code}' ({emp.full_name}) status is '{emp.employment_status}'.",
        )
    if not tmpl.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Shift template '{tmpl.shift_name}' is inactive.",
        )

    # Check overlapping shifts across neighboring dates (supports overnight midnight crossing)
    window_start_date = assignment_date - timedelta(days=1)
    window_end_date = assignment_date + timedelta(days=1)
    existing_for_emp = db.scalars(
        select(ShiftAssignment).where(
            ShiftAssignment.employee_id == emp.id,
            ShiftAssignment.assignment_date >= window_start_date,
            ShiftAssignment.assignment_date <= window_end_date,
            ShiftAssignment.status != "cancelled",
        )
    ).all()

    for ex in existing_for_emp:
        if exclude_assignment_id and ex.id == exclude_assignment_id:
            continue
        if ex.shift_template_id == tmpl.id and ex.assignment_date == assignment_date:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Duplicate shift prevented: {emp.full_name} is already assigned to '{tmpl.shift_name}' on {assignment_date.isoformat()}.",
            )
        if start_dt < ex.scheduled_end_at and end_dt > ex.scheduled_start_at:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Overlapping shift conflict for {emp.full_name} on {assignment_date.isoformat()} with existing shift '{ex.shift_template.shift_name if ex.shift_template else ex.id}'.",
            )

    if not override_capacity:
        same_shift_count = len(
            db.scalars(
                select(ShiftAssignment).where(
                    ShiftAssignment.shift_template_id == tmpl.id,
                    ShiftAssignment.assignment_date == assignment_date,
                    ShiftAssignment.status != "cancelled",
                    *(
                        [ShiftAssignment.id != exclude_assignment_id]
                        if exclude_assignment_id
                        else []
                    ),
                )
            ).all()
        )
        if same_shift_count >= tmpl.max_staff_capacity:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Shift '{tmpl.shift_name}' on {assignment_date.isoformat()} has reached maximum capacity ({tmpl.max_staff_capacity}).",
            )


# ------------------------------------------------------------------------------
# DASHBOARD
# ------------------------------------------------------------------------------


@router.get("/dashboard", summary="Operational shift scheduling overview (zero salary fields)")
def get_shift_dashboard(
    target_date: Optional[date] = Query(default=None),
    current_user: User = Depends(require_permissions("shifts.view")),
    db: Session = Depends(get_db),
):
    day = target_date or datetime.now(ADDIS_TZ).date()
    active_employees = db.scalars(select(Employee).where(Employee.employment_status == "Active")).all()
    today_assignments = db.scalars(
        select(ShiftAssignment).where(
            ShiftAssignment.assignment_date == day,
            ShiftAssignment.status != "cancelled",
        )
    ).all()

    assigned_emp_ids = {a.employee_id for a in today_assignments}
    morning_count = sum(1 for a in today_assignments if a.shift_template and a.shift_template.shift_type == "morning")
    afternoon_count = sum(1 for a in today_assignments if a.shift_template and a.shift_template.shift_type == "afternoon")
    night_count = sum(1 for a in today_assignments if a.shift_template and a.shift_template.shift_type == "night")
    unassigned_count = sum(1 for e in active_employees if e.id not in assigned_emp_ids)
    pending_requests = len(
        db.scalars(select(ShiftChangeRequest).where(ShiftChangeRequest.status == "pending")).all()
    )

    today_attendance = db.scalars(
        select(AttendanceRecord).where(AttendanceRecord.attendance_date == day)
    ).all()
    att_by_emp = {r.employee_id: r for r in today_attendance}
    missed_or_late_conflicts = 0
    for a in today_assignments:
        rec = att_by_emp.get(a.employee_id)
        if rec and (rec.late_minutes > 0 or rec.status == "Absent"):
            missed_or_late_conflicts += 1

    return {
        "date": day.isoformat(),
        "total_active_employees": len(active_employees),
        "scheduled_today_count": len(today_assignments),
        "morning_shift_count": morning_count,
        "afternoon_shift_count": afternoon_count,
        "night_shift_count": night_count,
        "unassigned_employees_today": unassigned_count,
        "pending_shift_requests": pending_requests,
        "attendance_conflicts_today": missed_or_late_conflicts,
    }


# ------------------------------------------------------------------------------
# SHIFT TEMPLATES
# ------------------------------------------------------------------------------


@router.get("/templates", response_model=list[ShiftTemplateOut])
def list_shift_templates(
    include_inactive: bool = Query(default=True),
    current_user: User = Depends(require_permissions("shifts.self")),
    db: Session = Depends(get_db),
):
    stmt = select(ShiftTemplate).order_by(ShiftTemplate.start_time.asc())
    if not include_inactive:
        stmt = stmt.where(ShiftTemplate.is_active.is_(True))
    return [_serialize_template(t) for t in db.scalars(stmt).all()]


@router.post("/templates", response_model=ShiftTemplateOut, status_code=status.HTTP_201_CREATED)
def create_shift_template(
    payload: ShiftTemplateCreate,
    request: Request,
    current_user: User = Depends(require_permissions("shifts.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    code_clean = payload.shift_code.strip().upper() if payload.shift_code else _next_shift_code(db)
    if db.scalar(select(ShiftTemplate).where(ShiftTemplate.shift_code == code_clean)) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Shift code '{code_clean}' already exists.")

    if payload.department_id is not None:
        if db.scalar(select(Department).where(Department.id == payload.department_id)) is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Department not found.")

    crosses_midnight = payload.end_time <= payload.start_time
    tmpl = ShiftTemplate(
        shift_code=code_clean,
        shift_name=payload.shift_name.strip(),
        shift_name_am=payload.shift_name_am.strip() if payload.shift_name_am else None,
        shift_type=payload.shift_type,
        start_time=payload.start_time,
        end_time=payload.end_time,
        crosses_midnight=crosses_midnight,
        break_duration_minutes=payload.break_duration_minutes,
        grace_period_minutes=payload.grace_period_minutes,
        department_id=payload.department_id,
        max_staff_capacity=payload.max_staff_capacity,
        description=payload.description.strip() if payload.description else None,
        is_active=True,
        created_by=current_user.id,
    )
    db.add(tmpl)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SHIFT_TEMPLATE_CREATED",
        module_name="shifts",
        record_type="shift_template",
        record_id=str(tmpl.id),
        description=f"Created shift template '{tmpl.shift_name}' ({tmpl.start_time}-{tmpl.end_time}, overnight={crosses_midnight}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(tmpl)
    return _serialize_template(tmpl)


@router.put("/templates/{template_id}", response_model=ShiftTemplateOut)
def update_shift_template(
    template_id: uuid.UUID,
    payload: ShiftTemplateUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("shifts.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    tmpl = db.scalar(select(ShiftTemplate).where(ShiftTemplate.id == template_id))
    if tmpl is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift template not found.")

    if payload.shift_name is not None:
        tmpl.shift_name = payload.shift_name.strip()
    if payload.shift_name_am is not None:
        tmpl.shift_name_am = payload.shift_name_am.strip() or None
    if payload.shift_type is not None:
        tmpl.shift_type = payload.shift_type
    if payload.start_time is not None:
        tmpl.start_time = payload.start_time
    if payload.end_time is not None:
        tmpl.end_time = payload.end_time
    tmpl.crosses_midnight = tmpl.end_time <= tmpl.start_time
    if payload.break_duration_minutes is not None:
        tmpl.break_duration_minutes = payload.break_duration_minutes
    if payload.grace_period_minutes is not None:
        tmpl.grace_period_minutes = payload.grace_period_minutes
    if payload.department_id is not None:
        tmpl.department_id = payload.department_id
    if payload.max_staff_capacity is not None:
        tmpl.max_staff_capacity = payload.max_staff_capacity
    if payload.description is not None:
        tmpl.description = payload.description.strip() or None

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SHIFT_TEMPLATE_UPDATED",
        module_name="shifts",
        record_type="shift_template",
        record_id=str(tmpl.id),
        description=f"Updated shift template '{tmpl.shift_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(tmpl)
    return _serialize_template(tmpl)


@router.patch("/templates/{template_id}/status", response_model=ShiftTemplateOut)
def update_shift_template_status(
    template_id: uuid.UUID,
    payload: ShiftTemplateStatusUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("shifts.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    tmpl = db.scalar(select(ShiftTemplate).where(ShiftTemplate.id == template_id))
    if tmpl is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift template not found.")

    tmpl.is_active = payload.is_active
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SHIFT_TEMPLATE_STATUS_CHANGED",
        module_name="shifts",
        record_type="shift_template",
        record_id=str(tmpl.id),
        description=f"Set shift template '{tmpl.shift_name}' active={payload.is_active}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(tmpl)
    return _serialize_template(tmpl)


# ------------------------------------------------------------------------------
# SHIFT ASSIGNMENTS & RECURRING SCHEDULES
# ------------------------------------------------------------------------------


@router.get("/assignments", response_model=list[ShiftAssignmentOut])
def list_shift_assignments(
    start_date: Optional[date] = Query(default=None),
    end_date: Optional[date] = Query(default=None),
    department_id: Optional[uuid.UUID] = Query(default=None),
    employee_id: Optional[uuid.UUID] = Query(default=None),
    shift_template_id: Optional[uuid.UUID] = Query(default=None),
    include_cancelled: bool = Query(default=False),
    current_user: User = Depends(require_permissions("shifts.self")),
    db: Session = Depends(get_db),
):
    perms = get_user_permissions(current_user)
    can_view_all = current_user.is_super_admin or "shifts.view" in perms or "shifts.manage" in perms

    stmt = select(ShiftAssignment)
    if start_date:
        stmt = stmt.where(ShiftAssignment.assignment_date >= start_date)
    if end_date:
        stmt = stmt.where(ShiftAssignment.assignment_date <= end_date)
    if department_id:
        stmt = stmt.where(ShiftAssignment.department_id == department_id)
    if shift_template_id:
        stmt = stmt.where(ShiftAssignment.shift_template_id == shift_template_id)
    if not include_cancelled:
        stmt = stmt.where(ShiftAssignment.status != "cancelled")

    if not can_view_all:
        emp = db.scalar(select(Employee).where(Employee.user_id == current_user.id))
        if emp is None:
            return []
        stmt = stmt.where(ShiftAssignment.employee_id == emp.id)
    elif employee_id:
        stmt = stmt.where(ShiftAssignment.employee_id == employee_id)

    rows = db.scalars(stmt.order_by(ShiftAssignment.assignment_date.asc(), ShiftAssignment.scheduled_start_at.asc()).limit(500)).all()
    return [_serialize_assignment(a) for a in rows]


@router.post("/assignments", response_model=list[ShiftAssignmentOut], status_code=status.HTTP_201_CREATED)
def assign_employees_to_shift(
    payload: ShiftAssignmentCreate,
    request: Request,
    current_user: User = Depends(require_permissions("shifts.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    tmpl = db.scalar(select(ShiftTemplate).where(ShiftTemplate.id == payload.shift_template_id))
    if tmpl is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift template not found.")

    start_dt, end_dt, _ = _compute_shift_window(payload.assignment_date, tmpl)
    created: list[ShiftAssignment] = []

    for emp_id in dict.fromkeys(payload.employee_ids):
        emp = db.scalar(select(Employee).where(Employee.id == emp_id))
        if emp is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Employee '{emp_id}' not found.")

        dept_id = payload.department_id or tmpl.department_id or emp.department_id
        _validate_assignment_rules(
            db,
            emp=emp,
            tmpl=tmpl,
            assignment_date=payload.assignment_date,
            start_dt=start_dt,
            end_dt=end_dt,
            override_capacity=payload.override_capacity,
        )

        assignment = ShiftAssignment(
            employee_id=emp.id,
            shift_template_id=tmpl.id,
            department_id=dept_id,
            assignment_date=payload.assignment_date,
            scheduled_start_at=start_dt,
            scheduled_end_at=end_dt,
            status="scheduled",
            notes=payload.notes.strip() if payload.notes else None,
            created_by=current_user.id,
            updated_by=current_user.id,
        )
        db.add(assignment)
        db.flush()
        created.append(assignment)

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SHIFT_EMPLOYEES_ASSIGNED",
        module_name="shifts",
        record_type="shift_assignment",
        record_id=str(created[0].id) if created else None,
        description=f"Assigned {len(created)} employee(s) to '{tmpl.shift_name}' on {payload.assignment_date.isoformat()}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    for a in created:
        db.refresh(a)
    return [_serialize_assignment(a) for a in created]


@router.post("/assignments/recurring", status_code=status.HTTP_201_CREATED)
def create_recurring_shift_schedule(
    payload: RecurringShiftScheduleCreate,
    request: Request,
    current_user: User = Depends(require_permissions("shifts.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    if payload.end_date < payload.start_date:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="End date must be on or after start date.")
    if (payload.end_date - payload.start_date).days > 90:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Recurring schedules are capped at 90 days per batch.")

    tmpl = db.scalar(select(ShiftTemplate).where(ShiftTemplate.id == payload.shift_template_id))
    if tmpl is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift template not found.")

    valid_weekdays = {w for w in payload.weekdays if 0 <= w <= 6}
    if not valid_weekdays:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Select at least one valid weekday (0=Mon..6=Sun).")

    created_count = 0
    skipped = []
    weekdays_csv = ",".join(str(w) for w in sorted(valid_weekdays))

    for emp_id in dict.fromkeys(payload.employee_ids):
        emp = db.scalar(select(Employee).where(Employee.id == emp_id))
        if emp is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Employee '{emp_id}' not found.")
        if emp.employment_status != "Active":
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Employee '{emp.full_name}' is not Active.")

        dept_id = payload.department_id or tmpl.department_id or emp.department_id
        db.add(
            RecurringShiftRule(
                employee_id=emp.id,
                shift_template_id=tmpl.id,
                department_id=dept_id,
                weekdays_csv=weekdays_csv,
                start_date=payload.start_date,
                end_date=payload.end_date,
                created_by=current_user.id,
            )
        )

        cursor = payload.start_date
        while cursor <= payload.end_date:
            if cursor.weekday() in valid_weekdays:
                start_dt, end_dt, _ = _compute_shift_window(cursor, tmpl)
                try:
                    _validate_assignment_rules(
                        db,
                        emp=emp,
                        tmpl=tmpl,
                        assignment_date=cursor,
                        start_dt=start_dt,
                        end_dt=end_dt,
                        override_capacity=payload.override_capacity,
                    )
                    db.add(
                        ShiftAssignment(
                            employee_id=emp.id,
                            shift_template_id=tmpl.id,
                            department_id=dept_id,
                            assignment_date=cursor,
                            scheduled_start_at=start_dt,
                            scheduled_end_at=end_dt,
                            status="scheduled",
                            notes=payload.notes.strip() if payload.notes else None,
                            created_by=current_user.id,
                            updated_by=current_user.id,
                        )
                    )
                    db.flush()
                    created_count += 1
                except HTTPException as exc:
                    skipped.append({"employee_code": emp.employee_code, "date": cursor.isoformat(), "reason": exc.detail})
            cursor += timedelta(days=1)

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SHIFT_RECURRING_CREATED",
        module_name="shifts",
        record_type="recurring_shift_rule",
        record_id=None,
        description=f"Generated {created_count} recurring shift assignments for '{tmpl.shift_name}' ({payload.start_date} to {payload.end_date}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    return {"created_count": created_count, "skipped_count": len(skipped), "skipped": skipped}


@router.put("/assignments/{assignment_id}", response_model=ShiftAssignmentOut)
def update_shift_assignment(
    assignment_id: uuid.UUID,
    payload: ShiftAssignmentUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("shifts.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    assignment = db.scalar(select(ShiftAssignment).where(ShiftAssignment.id == assignment_id))
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift assignment not found.")
    if assignment.status == "cancelled":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cancelled shift assignments cannot be edited.")

    tmpl = (
        db.scalar(select(ShiftTemplate).where(ShiftTemplate.id == payload.shift_template_id))
        if payload.shift_template_id
        else assignment.shift_template
    )
    if tmpl is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift template not found.")

    new_date = payload.assignment_date or assignment.assignment_date
    start_dt, end_dt, _ = _compute_shift_window(new_date, tmpl)
    _validate_assignment_rules(
        db,
        emp=assignment.employee,
        tmpl=tmpl,
        assignment_date=new_date,
        start_dt=start_dt,
        end_dt=end_dt,
        override_capacity=False,
        exclude_assignment_id=assignment.id,
    )

    assignment.shift_template_id = tmpl.id
    assignment.assignment_date = new_date
    assignment.scheduled_start_at = start_dt
    assignment.scheduled_end_at = end_dt
    if payload.department_id:
        assignment.department_id = payload.department_id
    if payload.notes is not None:
        assignment.notes = payload.notes.strip() or None
    assignment.updated_by = current_user.id

    db.add(
        ShiftApprovalHistory(
            shift_assignment_id=assignment.id,
            action="assignment_updated",
            actor_id=current_user.id,
            notes=f"Reassigned to {tmpl.shift_name} on {new_date.isoformat()}.",
        )
    )
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SHIFT_ASSIGNMENT_UPDATED",
        module_name="shifts",
        record_type="shift_assignment",
        record_id=str(assignment.id),
        description=f"Updated shift assignment for {assignment.employee.employee_code} to '{tmpl.shift_name}' on {new_date.isoformat()}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(assignment)
    return _serialize_assignment(assignment)


@router.post("/assignments/{assignment_id}/cancel", response_model=ShiftAssignmentOut)
def cancel_shift_assignment(
    assignment_id: uuid.UUID,
    payload: ShiftAssignmentCancel,
    request: Request,
    current_user: User = Depends(require_permissions("shifts.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    assignment = db.scalar(select(ShiftAssignment).where(ShiftAssignment.id == assignment_id))
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift assignment not found.")
    if assignment.status == "cancelled":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Shift assignment is already cancelled.")

    assignment.status = "cancelled"
    assignment.cancellation_reason = payload.cancellation_reason.strip()
    assignment.updated_by = current_user.id

    db.add(
        ShiftApprovalHistory(
            shift_assignment_id=assignment.id,
            action="assignment_cancelled",
            actor_id=current_user.id,
            notes=assignment.cancellation_reason,
        )
    )
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SHIFT_ASSIGNMENT_CANCELLED",
        module_name="shifts",
        record_type="shift_assignment",
        record_id=str(assignment.id),
        description=f"Cancelled shift assignment {assignment.id} ({assignment.cancellation_reason}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(assignment)
    return _serialize_assignment(assignment)


# ------------------------------------------------------------------------------
# STAFF COVERAGE & CHANGE REQUESTS
# ------------------------------------------------------------------------------


@router.get("/coverage", summary="Shift staffing coverage breakdown")
def get_shift_coverage(
    target_date: Optional[date] = Query(default=None),
    current_user: User = Depends(require_permissions("shifts.view")),
    db: Session = Depends(get_db),
):
    day = target_date or datetime.now(ADDIS_TZ).date()
    templates = db.scalars(select(ShiftTemplate).where(ShiftTemplate.is_active.is_(True)).order_by(ShiftTemplate.start_time.asc())).all()
    assignments = db.scalars(
        select(ShiftAssignment).where(
            ShiftAssignment.assignment_date == day,
            ShiftAssignment.status != "cancelled",
        )
    ).all()

    by_tmpl = []
    for t in templates:
        matched = [a for a in assignments if a.shift_template_id == t.id]
        by_tmpl.append({
            "shift_template_id": str(t.id),
            "shift_code": t.shift_code,
            "shift_name": t.shift_name,
            "shift_type": t.shift_type,
            "assigned_count": len(matched),
            "max_staff_capacity": t.max_staff_capacity,
            "coverage_pct": round((len(matched) / max(1, t.max_staff_capacity)) * 100, 1),
            "understaffed": len(matched) == 0,
        })

    departments = db.scalars(select(Department).where(Department.is_active.is_(True)).order_by(Department.department_name.asc())).all()
    by_dept = []
    for d in departments:
        matched = [a for a in assignments if a.department_id == d.id]
        by_dept.append({
            "department_id": str(d.id),
            "department_name": d.department_name,
            "assigned_count": len(matched),
            "understaffed": len(matched) == 0,
        })

    return {"date": day.isoformat(), "by_shift": by_tmpl, "by_department": by_dept}


@router.get("/change-requests", response_model=list[ShiftChangeRequestOut])
def list_shift_change_requests(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    current_user: User = Depends(require_permissions("shifts.self")),
    db: Session = Depends(get_db),
):
    perms = get_user_permissions(current_user)
    can_view_all = current_user.is_super_admin or "shifts.view" in perms or "shifts.manage" in perms
    stmt = select(ShiftChangeRequest).order_by(ShiftChangeRequest.created_at.desc())
    if status_filter:
        stmt = stmt.where(ShiftChangeRequest.status == status_filter)
    if not can_view_all:
        emp = db.scalar(select(Employee).where(Employee.user_id == current_user.id))
        if emp is None:
            return []
        stmt = stmt.where(ShiftChangeRequest.employee_id == emp.id)

    return [_serialize_change_req(r) for r in db.scalars(stmt.limit(200)).all()]


@router.post("/change-requests", response_model=ShiftChangeRequestOut, status_code=status.HTTP_201_CREATED)
def submit_shift_change_request(
    payload: ShiftChangeRequestCreate,
    request: Request,
    current_user: User = Depends(require_permissions("shifts.self")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    assignment = db.scalar(select(ShiftAssignment).where(ShiftAssignment.id == payload.shift_assignment_id))
    if assignment is None or assignment.status == "cancelled":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active shift assignment not found.")

    perms = get_user_permissions(current_user)
    can_manage = current_user.is_super_admin or "shifts.manage" in perms
    if not can_manage and (assignment.employee is None or assignment.employee.user_id != current_user.id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You can only request changes for your own shifts.")

    req_row = ShiftChangeRequest(
        shift_assignment_id=assignment.id,
        employee_id=assignment.employee_id,
        request_type=payload.request_type,
        target_date=payload.target_date,
        target_shift_template_id=payload.target_shift_template_id,
        swap_with_employee_id=payload.swap_with_employee_id,
        reason=payload.reason.strip(),
        status="pending",
    )
    db.add(req_row)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="SHIFT_CHANGE_REQUESTED",
        module_name="shifts",
        record_type="shift_change_request",
        record_id=str(req_row.id),
        description=f"Submitted {payload.request_type} request for shift on {assignment.assignment_date.isoformat()}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(req_row)
    return _serialize_change_req(req_row)


@router.post("/change-requests/{request_id}/review", response_model=ShiftChangeRequestOut)
def review_shift_change_request(
    request_id: uuid.UUID,
    payload: ShiftChangeRequestReview,
    request: Request,
    current_user: User = Depends(require_permissions("shifts.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    req_row = db.scalar(select(ShiftChangeRequest).where(ShiftChangeRequest.id == request_id))
    if req_row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift change request not found.")
    if req_row.status != "pending":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Request is already '{req_row.status}'.")

    assignment = req_row.shift_assignment
    req_row.status = payload.decision
    req_row.reviewed_by = current_user.id
    req_row.reviewed_at = datetime.now(timezone.utc)
    req_row.review_notes = payload.review_notes.strip()

    if payload.decision == "approved":
        if req_row.request_type == "day_off":
            assignment.status = "cancelled"
            assignment.cancellation_reason = f"Approved day-off request: {req_row.reason}"
        elif req_row.request_type == "shift_swap" and req_row.swap_with_employee_id:
            target_emp = db.scalar(select(Employee).where(Employee.id == req_row.swap_with_employee_id))
            if target_emp is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Swap target employee not found.")
            _validate_assignment_rules(
                db,
                emp=target_emp,
                tmpl=assignment.shift_template,
                assignment_date=assignment.assignment_date,
                start_dt=assignment.scheduled_start_at,
                end_dt=assignment.scheduled_end_at,
                override_capacity=True,
                exclude_assignment_id=assignment.id,
            )
            assignment.employee_id = target_emp.id
            assignment.updated_by = current_user.id
        else:
            new_date = req_row.target_date or assignment.assignment_date
            new_tmpl = (
                db.scalar(select(ShiftTemplate).where(ShiftTemplate.id == req_row.target_shift_template_id))
                if req_row.target_shift_template_id
                else assignment.shift_template
            )
            if new_tmpl is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target shift template not found.")
            start_dt, end_dt, _ = _compute_shift_window(new_date, new_tmpl)
            _validate_assignment_rules(
                db,
                emp=assignment.employee,
                tmpl=new_tmpl,
                assignment_date=new_date,
                start_dt=start_dt,
                end_dt=end_dt,
                override_capacity=False,
                exclude_assignment_id=assignment.id,
            )
            assignment.assignment_date = new_date
            assignment.shift_template_id = new_tmpl.id
            assignment.scheduled_start_at = start_dt
            assignment.scheduled_end_at = end_dt
            assignment.updated_by = current_user.id

    db.add(
        ShiftApprovalHistory(
            shift_change_request_id=req_row.id,
            shift_assignment_id=assignment.id,
            action=f"request_{payload.decision}",
            actor_id=current_user.id,
            notes=payload.review_notes.strip(),
        )
    )
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action=f"SHIFT_CHANGE_{payload.decision.upper()}",
        module_name="shifts",
        record_type="shift_change_request",
        record_id=str(req_row.id),
        description=f"{payload.decision.capitalize()} shift change request ({req_row.request_type}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(req_row)
    return _serialize_change_req(req_row)


# ------------------------------------------------------------------------------
# OPERATIONAL SHIFT REPORTS (ZERO SALARY FIELDS)
# ------------------------------------------------------------------------------


@router.get("/reports", summary="Operational shift schedules and coverage reports (JSON/CSV/XLSX)")
def get_shift_reports(
    report_type: Literal[
        "daily",
        "weekly",
        "monthly",
        "employee_history",
        "coverage",
        "missed",
        "late",
        "overtime",
        "swap_history",
    ] = Query(default="daily"),
    start_date: Optional[date] = Query(default=None),
    end_date: Optional[date] = Query(default=None),
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    current_user: User = Depends(require_permissions("shifts.view")),
    db: Session = Depends(get_db),
):
    end_d = end_date or datetime.now(ADDIS_TZ).date()
    start_d = start_date or (end_d - timedelta(days=6 if report_type == "weekly" else 30 if report_type != "daily" else 0))

    if report_type == "swap_history":
        reqs = db.scalars(select(ShiftChangeRequest).order_by(ShiftChangeRequest.created_at.desc()).limit(250)).all()
        headers = ["Request Date", "Employee ID", "Employee Name", "Type", "Current Date", "Target Date", "Status", "Reason"]
        rows = []
        dict_rows = []
        for r in reqs:
            c_date = r.shift_assignment.assignment_date.isoformat() if r.shift_assignment else ""
            t_date = r.target_date.isoformat() if r.target_date else ""
            rows.append([
                r.created_at.date().isoformat(),
                r.employee.employee_code if r.employee else "",
                r.employee.full_name if r.employee else "",
                r.request_type,
                c_date,
                t_date,
                r.status,
                r.reason,
            ])
            dict_rows.append({
                "created_at": r.created_at.isoformat(),
                "employee_code": r.employee.employee_code if r.employee else "",
                "employee_name": r.employee.full_name if r.employee else "",
                "request_type": r.request_type,
                "current_date": c_date,
                "target_date": t_date,
                "status": r.status,
                "reason": r.reason,
            })
        return _format_report_response(
            filename_base="selam_shift_change_history",
            sheet_title="Shift Requests",
            headers=headers,
            rows=rows,
            dict_rows=dict_rows,
            export_format=export_format,
        )

    assignments = db.scalars(
        select(ShiftAssignment)
        .where(
            and_(ShiftAssignment.assignment_date >= start_d, ShiftAssignment.assignment_date <= end_d),
            ShiftAssignment.status != "cancelled",
        )
        .order_by(ShiftAssignment.assignment_date.asc(), ShiftAssignment.scheduled_start_at.asc())
    ).all()

    att_records = db.scalars(
        select(AttendanceRecord).where(
            and_(AttendanceRecord.attendance_date >= start_d, AttendanceRecord.attendance_date <= end_d)
        )
    ).all()
    att_map = {(r.employee_id, r.attendance_date): r for r in att_records}

    headers = [
        "Date",
        "Employee ID",
        "Employee Name",
        "Department",
        "Shift",
        "Start",
        "End",
        "Status",
        "Attendance Status",
        "Late (min)",
        "Overtime (min)",
    ]
    rows = []
    dict_rows = []
    for a in assignments:
        att = att_map.get((a.employee_id, a.assignment_date))
        att_status = att.status if att else "Unrecorded"
        late_min = att.late_minutes if att else 0
        ot_min = att.overtime_minutes if att else 0

        if report_type == "missed" and att_status not in ("Absent", "Unrecorded"):
            continue
        if report_type == "late" and late_min <= 0:
            continue
        if report_type == "overtime" and ot_min <= 0:
            continue

        s_str = a.scheduled_start_at.astimezone(ADDIS_TZ).strftime("%H:%M")
        e_str = a.scheduled_end_at.astimezone(ADDIS_TZ).strftime("%H:%M")
        emp_code = a.employee.employee_code if a.employee else ""
        emp_name = a.employee.full_name if a.employee else ""
        dept_name = a.department.department_name if a.department else "Unassigned"
        shift_name = a.shift_template.shift_name if a.shift_template else ""

        rows.append([
            a.assignment_date.isoformat(),
            emp_code,
            emp_name,
            dept_name,
            shift_name,
            s_str,
            e_str,
            a.status,
            att_status,
            late_min,
            ot_min,
        ])
        dict_rows.append({
            "assignment_date": a.assignment_date.isoformat(),
            "employee_code": emp_code,
            "employee_name": emp_name,
            "department_name": dept_name,
            "shift_name": shift_name,
            "scheduled_start": s_str,
            "scheduled_end": e_str,
            "shift_status": a.status,
            "attendance_status": att_status,
            "late_minutes": late_min,
            "overtime_minutes": ot_min,
        })

    return _format_report_response(
        filename_base=f"selam_shifts_{report_type}",
        sheet_title="Shift Report",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )
