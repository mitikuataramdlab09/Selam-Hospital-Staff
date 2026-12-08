from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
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
    AttendanceApprovalHistory,
    AttendanceBreak,
    AttendanceCorrectionRequest,
    AttendanceRecord,
    AttendanceRule,
    Employee,
    ShiftAssignment,
)
from app.schemas.workforce import (
    AttendanceActionIn,
    AttendanceBreakOut,
    AttendanceCorrectionCreate,
    AttendanceCorrectionOut,
    AttendanceCorrectionReview,
    AttendanceRecordOut,
    AttendanceRuleOut,
    AttendanceRuleUpdate,
    ManualAttendanceCreate,
    OfflineAttendanceSyncBatch,
)
from app.services.audit_service import record_audit_log


router = APIRouter(prefix="/attendance", tags=["Phase 3.2 — Employee Attendance Management"])

ADDIS_TZ = timezone(timedelta(hours=3))


def _addis_now(dt: Optional[datetime] = None) -> datetime:
    base = dt or datetime.now(timezone.utc)
    if base.tzinfo is None:
        base = base.replace(tzinfo=ADDIS_TZ)
    return base.astimezone(ADDIS_TZ)


def _get_or_create_rule(db: Session) -> AttendanceRule:
    rule = db.scalar(select(AttendanceRule).where(AttendanceRule.is_active.is_(True)).limit(1))
    if rule is None:
        rule = AttendanceRule()
        db.add(rule)
        db.flush()
    return rule


def _resolve_target_employee(
    db: Session,
    current_user: User,
    requested_employee_id: Optional[uuid.UUID],
) -> Employee:
    perms = get_user_permissions(current_user)
    can_manage = current_user.is_super_admin or "attendance.manage" in perms

    if requested_employee_id is not None:
        emp = db.scalar(select(Employee).where(Employee.id == requested_employee_id))
        if emp is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found.")
        if emp.user_id != current_user.id and not can_manage:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You can only record attendance for your own linked employee profile.",
            )
        return emp

    emp = db.scalar(select(Employee).where(Employee.user_id == current_user.id))
    if emp is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Your account is not linked to an employee profile yet. Ask HR or an administrator to link your profile.",
        )
    return emp


def _find_shift_for_date(db: Session, employee_id: uuid.UUID, target_date: date) -> Optional[ShiftAssignment]:
    return db.scalar(
        select(ShiftAssignment)
        .where(
            ShiftAssignment.employee_id == employee_id,
            ShiftAssignment.assignment_date == target_date,
            ShiftAssignment.status != "cancelled",
        )
        .order_by(ShiftAssignment.scheduled_start_at.asc())
        .limit(1)
    )


def _compute_scheduled_bounds(
    attendance_date: date,
    rule: AttendanceRule,
    shift: Optional[ShiftAssignment],
) -> tuple[datetime, datetime, int]:
    if shift is not None:
        grace = shift.shift_template.grace_period_minutes if shift.shift_template else rule.grace_period_minutes
        return shift.scheduled_start_at, shift.scheduled_end_at, grace

    start_dt = datetime.combine(attendance_date, rule.default_shift_start_time, tzinfo=ADDIS_TZ)
    end_date = (
        attendance_date + timedelta(days=1)
        if rule.default_shift_end_time <= rule.default_shift_start_time
        else attendance_date
    )
    end_dt = datetime.combine(end_date, rule.default_shift_end_time, tzinfo=ADDIS_TZ)
    return start_dt, end_dt, rule.grace_period_minutes


def _recalculate_record(
    rec: AttendanceRecord,
    rule: AttendanceRule,
    shift: Optional[ShiftAssignment],
    *,
    preserve_manual_status: bool = False,
) -> None:
    if rec.breaks:
        rec.total_break_minutes = sum(b.duration_minutes for b in rec.breaks if b.break_end_at is not None)

    sched_start, sched_end, grace = _compute_scheduled_bounds(rec.attendance_date, rule, shift)
    rec.scheduled_start_at = sched_start
    rec.scheduled_end_at = sched_end

    if rec.clock_in_at is not None:
        late_cutoff = sched_start + timedelta(minutes=grace)
        if rec.clock_in_at > late_cutoff:
            rec.late_minutes = max(0, int((rec.clock_in_at - sched_start).total_seconds() // 60))
        else:
            rec.late_minutes = 0
    else:
        rec.late_minutes = 0

    if rec.clock_in_at is not None and rec.clock_out_at is not None:
        gross_mins = max(0, int((rec.clock_out_at - rec.clock_in_at).total_seconds() // 60))
        rec.total_worked_minutes = max(0, gross_mins - rec.total_break_minutes)
        if rec.clock_out_at < sched_end:
            rec.early_departure_minutes = max(0, int((sched_end - rec.clock_out_at).total_seconds() // 60))
        else:
            rec.early_departure_minutes = 0

        standard_mins = int(Decimal(rule.standard_daily_hours) * Decimal(60))
        scheduled_mins = max(0, int((sched_end - sched_start).total_seconds() // 60))
        baseline_mins = max(standard_mins, scheduled_mins) if scheduled_mins > 0 else standard_mins
        if rule.overtime_enabled and rec.total_worked_minutes > baseline_mins:
            extra = rec.total_worked_minutes - baseline_mins
            rec.overtime_minutes = extra if extra >= rule.overtime_min_minutes else 0
        else:
            rec.overtime_minutes = 0

        if not preserve_manual_status:
            if rec.late_minutes > 0:
                rec.status = "Late"
            elif rec.total_worked_minutes > 0 and rec.total_worked_minutes < int(standard_mins * 0.6):
                rec.status = "Half Day"
            else:
                rec.status = "Present"
    elif rec.clock_in_at is not None and rec.clock_out_at is None and not preserve_manual_status:
        rec.status = "Late" if rec.late_minutes > 0 else "Present"


def _serialize_record(rec: AttendanceRecord) -> AttendanceRecordOut:
    return AttendanceRecordOut(
        id=rec.id,
        employee_id=rec.employee_id,
        employee_code=rec.employee.employee_code if rec.employee else "",
        employee_name=rec.employee.full_name if rec.employee else "",
        department_name=rec.employee.department.department_name if (rec.employee and rec.employee.department) else "Unassigned",
        attendance_date=rec.attendance_date,
        shift_assignment_id=rec.shift_assignment_id,
        shift_name=(
            rec.shift_assignment.shift_template.shift_name
            if (rec.shift_assignment and rec.shift_assignment.shift_template)
            else None
        ),
        clock_in_at=rec.clock_in_at,
        clock_out_at=rec.clock_out_at,
        scheduled_start_at=rec.scheduled_start_at,
        scheduled_end_at=rec.scheduled_end_at,
        total_break_minutes=rec.total_break_minutes,
        total_worked_minutes=rec.total_worked_minutes,
        late_minutes=rec.late_minutes,
        early_departure_minutes=rec.early_departure_minutes,
        overtime_minutes=rec.overtime_minutes,
        status=rec.status,
        source=rec.source,
        sync_conflict=rec.sync_conflict,
        is_finalized=rec.is_finalized,
        notes=rec.notes,
        breaks=[
            AttendanceBreakOut(
                id=b.id,
                break_start_at=b.break_start_at,
                break_end_at=b.break_end_at,
                duration_minutes=b.duration_minutes,
                notes=b.notes,
            )
            for b in rec.breaks
        ],
        created_at=rec.created_at,
    )


def _serialize_correction(c: AttendanceCorrectionRequest) -> AttendanceCorrectionOut:
    return AttendanceCorrectionOut(
        id=c.id,
        attendance_record_id=c.attendance_record_id,
        employee_id=c.employee_id,
        employee_code=c.employee.employee_code if c.employee else "",
        employee_name=c.employee.full_name if c.employee else "",
        attendance_date=c.attendance_record.attendance_date if c.attendance_record else date.today(),
        request_type=c.request_type,
        requested_clock_in_at=c.requested_clock_in_at,
        requested_clock_out_at=c.requested_clock_out_at,
        requested_break_minutes=c.requested_break_minutes,
        reason=c.reason,
        status=c.status,
        review_notes=c.review_notes,
        reviewed_at=c.reviewed_at,
        created_at=c.created_at,
    )


# ------------------------------------------------------------------------------
# RULES
# ------------------------------------------------------------------------------


@router.get("/rules", response_model=AttendanceRuleOut)
def get_attendance_rules(
    current_user: User = Depends(require_permissions("attendance.self")),
    db: Session = Depends(get_db),
):
    rule = _get_or_create_rule(db)
    db.commit()
    db.refresh(rule)
    return rule


@router.put("/rules", response_model=AttendanceRuleOut)
def update_attendance_rules(
    payload: AttendanceRuleUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("attendance.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    rule = _get_or_create_rule(db)
    rule.grace_period_minutes = payload.grace_period_minutes
    rule.standard_daily_hours = payload.standard_daily_hours
    rule.default_shift_start_time = payload.default_shift_start_time
    rule.default_shift_end_time = payload.default_shift_end_time
    rule.overtime_enabled = payload.overtime_enabled
    rule.overtime_min_minutes = payload.overtime_min_minutes
    rule.allow_offline_sync = payload.allow_offline_sync
    rule.updated_by = current_user.id

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="ATTENDANCE_RULE_UPDATED",
        module_name="attendance",
        record_type="attendance_rule",
        record_id=str(rule.id),
        description=f"Updated attendance rules (grace={rule.grace_period_minutes}m, overtime={rule.overtime_enabled}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(rule)
    return rule


# ------------------------------------------------------------------------------
# SELF-SERVICE CLOCK IN / OUT / BREAKS & OFFLINE SYNC
# ------------------------------------------------------------------------------


@router.get("/my", response_model=list[AttendanceRecordOut])
def get_my_attendance(
    start_date: Optional[date] = Query(default=None),
    end_date: Optional[date] = Query(default=None),
    current_user: User = Depends(require_permissions("attendance.self")),
    db: Session = Depends(get_db),
):
    emp = db.scalar(select(Employee).where(Employee.user_id == current_user.id))
    if emp is None:
        return []
    stmt = select(AttendanceRecord).where(AttendanceRecord.employee_id == emp.id)
    if start_date:
        stmt = stmt.where(AttendanceRecord.attendance_date >= start_date)
    if end_date:
        stmt = stmt.where(AttendanceRecord.attendance_date <= end_date)
    rows = db.scalars(stmt.order_by(AttendanceRecord.attendance_date.desc()).limit(60)).all()
    return [_serialize_record(r) for r in rows]


@router.post("/clock-in", response_model=AttendanceRecordOut, status_code=status.HTTP_201_CREATED)
def clock_in(
    payload: AttendanceActionIn,
    request: Request,
    current_user: User = Depends(require_permissions("attendance.self")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    emp = _resolve_target_employee(db, current_user, payload.employee_id)
    if emp.employment_status != "Active":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Employee '{emp.employee_code}' is '{emp.employment_status}' and cannot clock in.",
        )

    if payload.client_sync_id:
        existing_sync = db.scalar(select(AttendanceRecord).where(AttendanceRecord.client_sync_id == payload.client_sync_id))
        if existing_sync is not None:
            return _serialize_record(existing_sync)

    event_time = _addis_now(payload.recorded_at)
    target_date = event_time.date()
    existing = db.scalar(
        select(AttendanceRecord).where(
            AttendanceRecord.employee_id == emp.id,
            AttendanceRecord.attendance_date == target_date,
        )
    )
    if existing is not None and existing.clock_in_at is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Duplicate clock-in prevented: {emp.full_name} already clocked in on {target_date.isoformat()}.",
        )

    rule = _get_or_create_rule(db)
    shift = _find_shift_for_date(db, emp.id, target_date)

    if existing is None:
        rec = AttendanceRecord(
            employee_id=emp.id,
            attendance_date=target_date,
            shift_assignment_id=shift.id if shift else None,
            clock_in_at=event_time,
            source="offline_sync" if payload.client_sync_id else "self",
            client_sync_id=payload.client_sync_id,
            notes=payload.notes.strip() if payload.notes else None,
            created_by=current_user.id,
            updated_by=current_user.id,
        )
        db.add(rec)
    else:
        rec = existing
        rec.shift_assignment_id = shift.id if shift else rec.shift_assignment_id
        rec.clock_in_at = event_time
        rec.updated_by = current_user.id
        if payload.notes:
            rec.notes = payload.notes.strip()

    _recalculate_record(rec, rule, shift)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="ATTENDANCE_CLOCK_IN",
        module_name="attendance",
        record_type="attendance_record",
        record_id=str(rec.id),
        description=f"{emp.employee_code} clocked in at {event_time.isoformat()} (late={rec.late_minutes}m).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(rec)
    return _serialize_record(rec)


@router.post("/clock-out", response_model=AttendanceRecordOut)
def clock_out(
    payload: AttendanceActionIn,
    request: Request,
    current_user: User = Depends(require_permissions("attendance.self")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    emp = _resolve_target_employee(db, current_user, payload.employee_id)
    event_time = _addis_now(payload.recorded_at)
    target_date = event_time.date()

    rec = db.scalar(
        select(AttendanceRecord).where(
            AttendanceRecord.employee_id == emp.id,
            AttendanceRecord.attendance_date == target_date,
        )
    )
    if rec is None or rec.clock_in_at is None:
        # Support overnight shift started yesterday
        prev_rec = db.scalar(
            select(AttendanceRecord).where(
                AttendanceRecord.employee_id == emp.id,
                AttendanceRecord.attendance_date == (target_date - timedelta(days=1)),
                AttendanceRecord.clock_in_at.is_not(None),
                AttendanceRecord.clock_out_at.is_(None),
            )
        )
        if prev_rec is not None:
            rec = prev_rec
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot clock out before clocking in.",
            )

    if rec.clock_out_at is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Already clocked out for this attendance record.",
        )

    if event_time <= rec.clock_in_at:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Clock-out time must be after clock-in time.",
        )

    open_break = next((b for b in rec.breaks if b.break_end_at is None), None)
    if open_break is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please end your active break before clocking out.",
        )

    rule = _get_or_create_rule(db)
    shift = rec.shift_assignment or _find_shift_for_date(db, emp.id, rec.attendance_date)
    rec.clock_out_at = event_time
    rec.updated_by = current_user.id
    if payload.notes:
        rec.notes = f"{rec.notes} | {payload.notes.strip()}".strip(" |") if rec.notes else payload.notes.strip()

    _recalculate_record(rec, rule, shift)

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="ATTENDANCE_CLOCK_OUT",
        module_name="attendance",
        record_type="attendance_record",
        record_id=str(rec.id),
        description=f"{emp.employee_code} clocked out at {event_time.isoformat()} (worked={rec.total_worked_minutes}m).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(rec)
    return _serialize_record(rec)


@router.post("/break-start", response_model=AttendanceRecordOut)
def start_break(
    payload: AttendanceActionIn,
    request: Request,
    current_user: User = Depends(require_permissions("attendance.self")),
    db: Session = Depends(get_db),
):
    emp = _resolve_target_employee(db, current_user, payload.employee_id)
    event_time = _addis_now(payload.recorded_at)
    target_date = event_time.date()

    rec = db.scalar(
        select(AttendanceRecord).where(
            AttendanceRecord.employee_id == emp.id,
            AttendanceRecord.attendance_date == target_date,
        )
    )
    if rec is None or rec.clock_in_at is None or rec.clock_out_at is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Employee must be actively clocked in before starting a break.",
        )

    if any(b.break_end_at is None for b in rec.breaks):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A break is already in progress. End the active break before starting another.",
        )

    db.add(
        AttendanceBreak(
            attendance_record_id=rec.id,
            break_start_at=event_time,
            notes=payload.notes.strip() if payload.notes else None,
            created_by=current_user.id,
        )
    )
    db.commit()
    db.refresh(rec)
    return _serialize_record(rec)


@router.post("/break-end", response_model=AttendanceRecordOut)
def end_break(
    payload: AttendanceActionIn,
    request: Request,
    current_user: User = Depends(require_permissions("attendance.self")),
    db: Session = Depends(get_db),
):
    emp = _resolve_target_employee(db, current_user, payload.employee_id)
    event_time = _addis_now(payload.recorded_at)
    target_date = event_time.date()

    rec = db.scalar(
        select(AttendanceRecord).where(
            AttendanceRecord.employee_id == emp.id,
            AttendanceRecord.attendance_date == target_date,
        )
    )
    if rec is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No active attendance record found for today.")

    open_break = next((b for b in rec.breaks if b.break_end_at is None), None)
    if open_break is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot end break: no active break has been started.",
        )

    if event_time < open_break.break_start_at:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Break end time cannot precede break start time.")

    open_break.break_end_at = event_time
    open_break.duration_minutes = max(0, int((event_time - open_break.break_start_at).total_seconds() // 60))

    rule = _get_or_create_rule(db)
    _recalculate_record(rec, rule, rec.shift_assignment)
    db.commit()
    db.refresh(rec)
    return _serialize_record(rec)


@router.post("/sync", summary="Synchronize offline attendance queue safely with conflict detection")
def sync_offline_attendance(
    payload: OfflineAttendanceSyncBatch,
    request: Request,
    current_user: User = Depends(require_permissions("attendance.self")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    rule = _get_or_create_rule(db)
    if not rule.allow_offline_sync:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Offline attendance sync is currently disabled.")

    synced = 0
    duplicates = 0
    conflicts = []

    ordered = sorted(payload.items, key=lambda x: x.occurred_at)
    for item in ordered:
        dup_rec = db.scalar(select(AttendanceRecord).where(AttendanceRecord.client_sync_id == item.client_sync_id))
        if dup_rec is not None:
            duplicates += 1
            continue

        emp = _resolve_target_employee(db, current_user, item.employee_id)
        event_time = _addis_now(item.occurred_at)
        target_date = event_time.date()
        rec = db.scalar(
            select(AttendanceRecord).where(
                AttendanceRecord.employee_id == emp.id,
                AttendanceRecord.attendance_date == target_date,
            )
        )

        if rec is not None and rec.is_finalized:
            rec.sync_conflict = True
            conflicts.append({
                "client_sync_id": item.client_sync_id,
                "reason": "Attendance record is already finalized; offline event flagged for review.",
            })
            continue

        shift = _find_shift_for_date(db, emp.id, target_date)

        if item.action == "clock_in":
            if rec is not None and rec.clock_in_at is not None:
                rec.sync_conflict = True
                conflicts.append({
                    "client_sync_id": item.client_sync_id,
                    "reason": f"Conflicting clock-in already recorded for {target_date.isoformat()}.",
                })
                continue
            if rec is None:
                rec = AttendanceRecord(
                    employee_id=emp.id,
                    attendance_date=target_date,
                    shift_assignment_id=shift.id if shift else None,
                    clock_in_at=event_time,
                    source="offline_sync",
                    client_sync_id=item.client_sync_id,
                    notes=item.notes,
                    created_by=current_user.id,
                    updated_by=current_user.id,
                )
                db.add(rec)
            else:
                rec.clock_in_at = event_time
                rec.source = "offline_sync"
                rec.client_sync_id = item.client_sync_id
            _recalculate_record(rec, rule, shift)
            synced += 1

        elif item.action == "clock_out":
            if rec is None or rec.clock_in_at is None:
                conflicts.append({
                    "client_sync_id": item.client_sync_id,
                    "reason": "Missing clock-in for offline clock-out event.",
                })
                continue
            if rec.clock_out_at is not None or event_time <= rec.clock_in_at:
                rec.sync_conflict = True
                conflicts.append({
                    "client_sync_id": item.client_sync_id,
                    "reason": "Clock-out conflict or invalid timestamp.",
                })
                continue
            rec.clock_out_at = event_time
            _recalculate_record(rec, rule, shift)
            synced += 1

        elif item.action == "break_start":
            if rec is None or rec.clock_in_at is None or any(b.break_end_at is None for b in rec.breaks):
                conflicts.append({
                    "client_sync_id": item.client_sync_id,
                    "reason": "Invalid break_start offline sequence.",
                })
                continue
            db.add(
                AttendanceBreak(
                    attendance_record_id=rec.id,
                    break_start_at=event_time,
                    notes=item.notes,
                    created_by=current_user.id,
                )
            )
            synced += 1

        elif item.action == "break_end":
            open_b = next((b for b in (rec.breaks if rec else []) if b.break_end_at is None), None)
            if rec is None or open_b is None or event_time < open_b.break_start_at:
                conflicts.append({
                    "client_sync_id": item.client_sync_id,
                    "reason": "No matching active break for break_end.",
                })
                continue
            open_b.break_end_at = event_time
            open_b.duration_minutes = max(0, int((event_time - open_b.break_start_at).total_seconds() // 60))
            _recalculate_record(rec, rule, shift)
            synced += 1

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="ATTENDANCE_OFFLINE_SYNC",
        module_name="attendance",
        record_type="attendance_sync",
        record_id=None,
        description=f"Synced {synced} offline attendance events ({duplicates} duplicates skipped, {len(conflicts)} conflicts).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    return {
        "synced_count": synced,
        "duplicate_count": duplicates,
        "conflict_count": len(conflicts),
        "conflicts": conflicts,
    }


# ------------------------------------------------------------------------------
# DASHBOARD, RECORDS & MANUAL ENTRY (ZERO SALARY FIELDS)
# ------------------------------------------------------------------------------


@router.get("/dashboard", summary="Operational attendance dashboard")
def get_attendance_dashboard(
    target_date: Optional[date] = Query(default=None),
    current_user: User = Depends(require_permissions("attendance.view")),
    db: Session = Depends(get_db),
):
    day = target_date or _addis_now().date()
    active_employees = db.scalars(select(Employee).where(Employee.employment_status == "Active")).all()
    on_leave_employees = db.scalars(select(Employee).where(Employee.employment_status == "On Leave")).all()
    scheduled_today = db.scalars(
        select(ShiftAssignment).where(
            ShiftAssignment.assignment_date == day,
            ShiftAssignment.status != "cancelled",
        )
    ).all()
    records = db.scalars(select(AttendanceRecord).where(AttendanceRecord.attendance_date == day)).all()

    present_count = sum(1 for r in records if r.status in ("Present", "Half Day"))
    late_count = sum(1 for r in records if r.status == "Late")
    absent_count = sum(1 for r in records if r.status == "Absent")
    incomplete_count = sum(
        1 for r in records if (r.clock_in_at is not None and r.clock_out_at is None) or r.status == "Incomplete Attendance"
    )
    pending_corrections = (
        db.scalar(select(func.count_star()).select_from(AttendanceCorrectionRequest).where(AttendanceCorrectionRequest.status == "pending"))
        if hasattr(db, "scalar")
        else 0
    )
    pending_corr_count = len(
        db.scalars(select(AttendanceCorrectionRequest).where(AttendanceCorrectionRequest.status == "pending")).all()
    )
    sync_conflicts = len(db.scalars(select(AttendanceRecord).where(AttendanceRecord.sync_conflict.is_(True))).all())

    return {
        "date": day.isoformat(),
        "total_active_employees": len(active_employees),
        "scheduled_today": len(scheduled_today),
        "present_count": present_count,
        "late_count": late_count,
        "absent_count": absent_count,
        "on_leave_count": len(on_leave_employees) + sum(1 for r in records if r.status == "On Leave"),
        "incomplete_count": incomplete_count,
        "pending_corrections_count": pending_corr_count,
        "sync_conflicts_count": sync_conflicts,
    }


@router.get("/records", response_model=list[AttendanceRecordOut])
def list_attendance_records(
    start_date: Optional[date] = Query(default=None),
    end_date: Optional[date] = Query(default=None),
    employee_id: Optional[uuid.UUID] = Query(default=None),
    department_id: Optional[uuid.UUID] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    search: Optional[str] = Query(default=None),
    current_user: User = Depends(require_permissions("attendance.view")),
    db: Session = Depends(get_db),
):
    stmt = select(AttendanceRecord)
    if start_date:
        stmt = stmt.where(AttendanceRecord.attendance_date >= start_date)
    if end_date:
        stmt = stmt.where(AttendanceRecord.attendance_date <= end_date)
    if employee_id:
        stmt = stmt.where(AttendanceRecord.employee_id == employee_id)
    if status_filter:
        stmt = stmt.where(AttendanceRecord.status == status_filter)

    rows = db.scalars(stmt.order_by(AttendanceRecord.attendance_date.desc(), AttendanceRecord.created_at.desc()).limit(300)).all()
    if department_id is not None:
        rows = [r for r in rows if r.employee and r.employee.department_id == department_id]
    if search and search.strip():
        q = search.strip().lower()
        rows = [
            r
            for r in rows
            if r.employee and (q in r.employee.full_name.lower() or q in r.employee.employee_code.lower())
        ]
    return [_serialize_record(r) for r in rows]


@router.post("/manual", response_model=AttendanceRecordOut, status_code=status.HTTP_201_CREATED)
def record_manual_attendance(
    payload: ManualAttendanceCreate,
    request: Request,
    current_user: User = Depends(require_permissions("attendance.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    emp = db.scalar(select(Employee).where(Employee.id == payload.employee_id))
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found.")

    if payload.clock_in_at and payload.clock_out_at and payload.clock_out_at <= payload.clock_in_at:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Clock-out time must be after clock-in time.")

    rule = _get_or_create_rule(db)
    shift = _find_shift_for_date(db, emp.id, payload.attendance_date)
    rec = db.scalar(
        select(AttendanceRecord).where(
            AttendanceRecord.employee_id == emp.id,
            AttendanceRecord.attendance_date == payload.attendance_date,
        )
    )

    prev_snapshot = None
    if rec is None:
        rec = AttendanceRecord(
            employee_id=emp.id,
            attendance_date=payload.attendance_date,
            shift_assignment_id=shift.id if shift else None,
            source="manual",
            created_by=current_user.id,
            updated_by=current_user.id,
        )
        db.add(rec)
        db.flush()
    else:
        prev_snapshot = {
            "clock_in_at": rec.clock_in_at.isoformat() if rec.clock_in_at else None,
            "clock_out_at": rec.clock_out_at.isoformat() if rec.clock_out_at else None,
            "total_break_minutes": rec.total_break_minutes,
            "status": rec.status,
        }
        rec.source = "manual"
        rec.updated_by = current_user.id

    rec.clock_in_at = _addis_now(payload.clock_in_at) if payload.clock_in_at else None
    rec.clock_out_at = _addis_now(payload.clock_out_at) if payload.clock_out_at else None
    rec.total_break_minutes = payload.total_break_minutes
    rec.status = payload.status
    rec.notes = payload.notes.strip() if payload.notes else rec.notes
    rec.sync_conflict = False

    _recalculate_record(rec, rule, shift, preserve_manual_status=True)

    db.add(
        AttendanceApprovalHistory(
            attendance_record_id=rec.id,
            action="manual_entry",
            actor_id=current_user.id,
            notes=payload.notes,
            previous_values_json=prev_snapshot,
            new_values_json={
                "clock_in_at": rec.clock_in_at.isoformat() if rec.clock_in_at else None,
                "clock_out_at": rec.clock_out_at.isoformat() if rec.clock_out_at else None,
                "total_break_minutes": rec.total_break_minutes,
                "status": rec.status,
            },
        )
    )
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="ATTENDANCE_MANUAL_RECORDED",
        module_name="attendance",
        record_type="attendance_record",
        record_id=str(rec.id),
        description=f"Manual attendance saved for {emp.employee_code} on {payload.attendance_date.isoformat()} ({rec.status}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(rec)
    return _serialize_record(rec)


# ------------------------------------------------------------------------------
# CORRECTION REQUESTS & APPROVAL WORKFLOW
# ------------------------------------------------------------------------------


@router.get("/corrections", response_model=list[AttendanceCorrectionOut])
def list_correction_requests(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    current_user: User = Depends(require_permissions("attendance.self")),
    db: Session = Depends(get_db),
):
    perms = get_user_permissions(current_user)
    can_view_all = current_user.is_super_admin or "attendance.view" in perms or "attendance.manage" in perms

    stmt = select(AttendanceCorrectionRequest).order_by(AttendanceCorrectionRequest.created_at.desc())
    if status_filter:
        stmt = stmt.where(AttendanceCorrectionRequest.status == status_filter)
    if not can_view_all:
        emp = db.scalar(select(Employee).where(Employee.user_id == current_user.id))
        if emp is None:
            return []
        stmt = stmt.where(AttendanceCorrectionRequest.employee_id == emp.id)

    rows = db.scalars(stmt.limit(200)).all()
    return [_serialize_correction(c) for c in rows]


@router.post("/corrections", response_model=AttendanceCorrectionOut, status_code=status.HTTP_201_CREATED)
def submit_correction_request(
    payload: AttendanceCorrectionCreate,
    request: Request,
    current_user: User = Depends(require_permissions("attendance.self")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    rec = db.scalar(select(AttendanceRecord).where(AttendanceRecord.id == payload.attendance_record_id))
    if rec is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attendance record not found.")

    perms = get_user_permissions(current_user)
    can_manage = current_user.is_super_admin or "attendance.manage" in perms
    if not can_manage and (rec.employee is None or rec.employee.user_id != current_user.id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only request attendance corrections for your own records.",
        )

    if (
        payload.requested_clock_in_at
        and payload.requested_clock_out_at
        and payload.requested_clock_out_at <= payload.requested_clock_in_at
    ):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Requested clock-out must be after clock-in.")

    req_row = AttendanceCorrectionRequest(
        attendance_record_id=rec.id,
        employee_id=rec.employee_id,
        request_type=payload.request_type,
        requested_clock_in_at=_addis_now(payload.requested_clock_in_at) if payload.requested_clock_in_at else None,
        requested_clock_out_at=_addis_now(payload.requested_clock_out_at) if payload.requested_clock_out_at else None,
        requested_break_minutes=payload.requested_break_minutes,
        reason=payload.reason.strip(),
        status="pending",
    )
    db.add(req_row)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action="ATTENDANCE_CORRECTION_SUBMITTED",
        module_name="attendance",
        record_type="attendance_correction",
        record_id=str(req_row.id),
        description=f"Submitted attendance correction ({payload.request_type}) for record {rec.attendance_date.isoformat()}.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(req_row)
    return _serialize_correction(req_row)


@router.post("/corrections/{correction_id}/review", response_model=AttendanceCorrectionOut)
def review_correction_request(
    correction_id: uuid.UUID,
    payload: AttendanceCorrectionReview,
    request: Request,
    current_user: User = Depends(require_permissions("attendance.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    corr = db.scalar(select(AttendanceCorrectionRequest).where(AttendanceCorrectionRequest.id == correction_id))
    if corr is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Correction request not found.")
    if corr.status != "pending":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Correction request is already '{corr.status}'.")

    rec = corr.attendance_record
    original_snapshot = {
        "clock_in_at": rec.clock_in_at.isoformat() if rec.clock_in_at else None,
        "clock_out_at": rec.clock_out_at.isoformat() if rec.clock_out_at else None,
        "total_break_minutes": rec.total_break_minutes,
        "total_worked_minutes": rec.total_worked_minutes,
        "late_minutes": rec.late_minutes,
        "status": rec.status,
    }
    corr.original_snapshot_json = original_snapshot
    corr.status = payload.decision
    corr.reviewed_by = current_user.id
    corr.reviewed_at = datetime.now(timezone.utc)
    corr.review_notes = payload.review_notes.strip()

    if payload.decision == "approved":
        rule = _get_or_create_rule(db)
        if corr.requested_clock_in_at is not None:
            rec.clock_in_at = corr.requested_clock_in_at
        if corr.requested_clock_out_at is not None:
            rec.clock_out_at = corr.requested_clock_out_at
        if corr.requested_break_minutes is not None:
            rec.total_break_minutes = corr.requested_break_minutes
        rec.source = "corrected"
        rec.sync_conflict = False
        rec.updated_by = current_user.id
        _recalculate_record(rec, rule, rec.shift_assignment)

    new_snapshot = {
        "clock_in_at": rec.clock_in_at.isoformat() if rec.clock_in_at else None,
        "clock_out_at": rec.clock_out_at.isoformat() if rec.clock_out_at else None,
        "total_break_minutes": rec.total_break_minutes,
        "total_worked_minutes": rec.total_worked_minutes,
        "late_minutes": rec.late_minutes,
        "status": rec.status,
    }
    db.add(
        AttendanceApprovalHistory(
            correction_request_id=corr.id,
            attendance_record_id=rec.id,
            action=f"correction_{payload.decision}",
            actor_id=current_user.id,
            notes=payload.review_notes.strip(),
            previous_values_json=original_snapshot,
            new_values_json=new_snapshot,
        )
    )
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role=current_user.role.role_name if current_user.role else None,
        action=f"ATTENDANCE_CORRECTION_{payload.decision.upper()}",
        module_name="attendance",
        record_type="attendance_correction",
        record_id=str(corr.id),
        description=f"{payload.decision.capitalize()} attendance correction for {rec.employee.employee_code if rec.employee else rec.employee_id}.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="medium",
    )
    db.commit()
    db.refresh(corr)
    return _serialize_correction(corr)


# ------------------------------------------------------------------------------
# OPERATIONAL ATTENDANCE REPORTS (ZERO SALARY FIELDS)
# ------------------------------------------------------------------------------


@router.get("/reports", summary="Operational attendance reports in JSON/CSV/XLSX")
def get_attendance_reports(
    report_type: Literal[
        "daily",
        "weekly",
        "monthly",
        "late",
        "absence",
        "early_departure",
        "overtime",
        "department",
        "incomplete",
    ] = Query(default="daily"),
    start_date: Optional[date] = Query(default=None),
    end_date: Optional[date] = Query(default=None),
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    current_user: User = Depends(require_permissions("attendance.view")),
    db: Session = Depends(get_db),
):
    end_d = end_date or _addis_now().date()
    if start_date is None:
        if report_type == "weekly":
            start_d = end_d - timedelta(days=6)
        elif report_type == "monthly":
            start_d = end_d.replace(day=1)
        else:
            start_d = end_d - timedelta(days=30) if report_type != "daily" else end_d
    else:
        start_d = start_date

    records = db.scalars(
        select(AttendanceRecord)
        .where(and_(AttendanceRecord.attendance_date >= start_d, AttendanceRecord.attendance_date <= end_d))
        .order_by(AttendanceRecord.attendance_date.desc(), AttendanceRecord.created_at.desc())
    ).all()

    if report_type == "late":
        records = [r for r in records if r.late_minutes > 0 or r.status == "Late"]
    elif report_type == "absence":
        records = [r for r in records if r.status == "Absent"]
    elif report_type == "early_departure":
        records = [r for r in records if r.early_departure_minutes > 0]
    elif report_type == "overtime":
        records = [r for r in records if r.overtime_minutes > 0]
    elif report_type == "incomplete":
        records = [r for r in records if (r.clock_in_at is not None and r.clock_out_at is None) or r.status == "Incomplete Attendance" or r.sync_conflict]

    if report_type == "department":
        summary: dict[str, dict] = {}
        for r in records:
            dept = r.employee.department.department_name if (r.employee and r.employee.department) else "Unassigned"
            bucket = summary.setdefault(
                dept,
                {"department": dept, "records": 0, "present": 0, "late": 0, "absent": 0, "worked_hours": 0.0, "overtime_hours": 0.0},
            )
            bucket["records"] += 1
            if r.status in ("Present", "Half Day"):
                bucket["present"] += 1
            elif r.status == "Late":
                bucket["late"] += 1
            elif r.status == "Absent":
                bucket["absent"] += 1
            bucket["worked_hours"] = round(bucket["worked_hours"] + (r.total_worked_minutes / 60.0), 2)
            bucket["overtime_hours"] = round(bucket["overtime_hours"] + (r.overtime_minutes / 60.0), 2)

        headers = ["Department", "Total Records", "Present", "Late", "Absent", "Worked Hours", "Overtime Hours"]
        dict_rows = list(summary.values())
        rows = [
            [d["department"], d["records"], d["present"], d["late"], d["absent"], d["worked_hours"], d["overtime_hours"]]
            for d in dict_rows
        ]
        return _format_report_response(
            filename_base=f"selam_attendance_{report_type}",
            sheet_title="Department Attendance",
            headers=headers,
            rows=rows,
            dict_rows=dict_rows,
            export_format=export_format,
        )

    headers = [
        "Date",
        "Employee ID",
        "Employee Name",
        "Department",
        "Shift",
        "Clock In",
        "Clock Out",
        "Break (min)",
        "Worked (min)",
        "Late (min)",
        "Early Dep (min)",
        "Overtime (min)",
        "Status",
        "Source",
        "Sync Conflict",
    ]
    rows = []
    dict_rows = []
    for r in records:
        emp_code = r.employee.employee_code if r.employee else ""
        emp_name = r.employee.full_name if r.employee else ""
        dept_name = r.employee.department.department_name if (r.employee and r.employee.department) else "Unassigned"
        shift_name = (
            r.shift_assignment.shift_template.shift_name
            if (r.shift_assignment and r.shift_assignment.shift_template)
            else "Default"
        )
        ci = r.clock_in_at.isoformat() if r.clock_in_at else ""
        co = r.clock_out_at.isoformat() if r.clock_out_at else ""
        rows.append([
            r.attendance_date.isoformat(),
            emp_code,
            emp_name,
            dept_name,
            shift_name,
            ci,
            co,
            r.total_break_minutes,
            r.total_worked_minutes,
            r.late_minutes,
            r.early_departure_minutes,
            r.overtime_minutes,
            r.status,
            r.source,
            "Yes" if r.sync_conflict else "No",
        ])
        dict_rows.append({
            "attendance_date": r.attendance_date.isoformat(),
            "employee_code": emp_code,
            "employee_name": emp_name,
            "department_name": dept_name,
            "shift_name": shift_name,
            "clock_in_at": ci or None,
            "clock_out_at": co or None,
            "total_break_minutes": r.total_break_minutes,
            "total_worked_minutes": r.total_worked_minutes,
            "late_minutes": r.late_minutes,
            "early_departure_minutes": r.early_departure_minutes,
            "overtime_minutes": r.overtime_minutes,
            "status": r.status,
            "source": r.source,
            "sync_conflict": r.sync_conflict,
        })

    return _format_report_response(
        filename_base=f"selam_attendance_{report_type}",
        sheet_title=f"Attendance {report_type.title()}",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )
