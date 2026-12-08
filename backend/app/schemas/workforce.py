from datetime import date, datetime, time
from decimal import Decimal
from typing import List, Literal, Optional
import uuid
from pydantic import BaseModel, ConfigDict, EmailStr, Field


# ==============================================================================
# PHASE 3.1 — DEPARTMENTS & EMPLOYEES (NO SALARY FIELDS)
# ==============================================================================


class DepartmentCreate(BaseModel):
    department_code: Optional[str] = Field(default=None, max_length=24)
    department_name: str = Field(..., min_length=2, max_length=120)
    department_name_am: Optional[str] = Field(default=None, max_length=120)
    description: Optional[str] = Field(default=None, max_length=500)


class DepartmentUpdate(BaseModel):
    department_name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    department_name_am: Optional[str] = Field(default=None, max_length=120)
    description: Optional[str] = Field(default=None, max_length=500)


class DepartmentStatusUpdate(BaseModel):
    is_active: bool


class DepartmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    department_code: str
    department_name: str
    department_name_am: Optional[str] = None
    description: Optional[str] = None
    is_active: bool
    created_at: datetime
    updated_at: datetime


class EmployeeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: Optional[uuid.UUID] = None
    full_name: str = Field(..., min_length=2, max_length=150)
    gender: Optional[str] = Field(default=None, max_length=24)
    phone_number: str = Field(..., min_length=5, max_length=40)
    email: Optional[EmailStr] = None
    address: Optional[str] = Field(default=None, max_length=300)
    department_id: uuid.UUID
    job_position: str = Field(..., min_length=2, max_length=120)
    employment_type: Literal["full_time", "part_time", "contract", "temporary"] = "full_time"
    date_of_employment: date
    employment_status: Literal[
        "Active", "Inactive", "On Leave", "Suspended", "Resigned", "Terminated"
    ] = "Active"
    emergency_contact_name: Optional[str] = Field(default=None, max_length=150)
    emergency_contact_phone: Optional[str] = Field(default=None, max_length=40)
    profile_photo_url: Optional[str] = Field(default=None, max_length=500)
    notes: Optional[str] = Field(default=None, max_length=1000)


class EmployeeUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: Optional[uuid.UUID] = None
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=150)
    gender: Optional[str] = Field(default=None, max_length=24)
    phone_number: Optional[str] = Field(default=None, min_length=5, max_length=40)
    email: Optional[EmailStr] = None
    address: Optional[str] = Field(default=None, max_length=300)
    department_id: Optional[uuid.UUID] = None
    job_position: Optional[str] = Field(default=None, min_length=2, max_length=120)
    employment_type: Optional[Literal["full_time", "part_time", "contract", "temporary"]] = None
    date_of_employment: Optional[date] = None
    emergency_contact_name: Optional[str] = Field(default=None, max_length=150)
    emergency_contact_phone: Optional[str] = Field(default=None, max_length=40)
    profile_photo_url: Optional[str] = Field(default=None, max_length=500)
    notes: Optional[str] = Field(default=None, max_length=1000)


class EmployeeStatusUpdate(BaseModel):
    employment_status: Literal[
        "Active", "Inactive", "On Leave", "Suspended", "Resigned", "Terminated"
    ]
    effective_date: Optional[date] = None
    notes: Optional[str] = Field(default=None, max_length=500)


class EmployeePromotionCreate(BaseModel):
    department_id: Optional[uuid.UUID] = None
    new_position: str = Field(..., min_length=2, max_length=120)
    effective_date: date
    notes: Optional[str] = Field(default=None, max_length=500)


class EmployeeDocumentCreate(BaseModel):
    document_type: str = Field(..., min_length=2, max_length=64)
    title: str = Field(..., min_length=2, max_length=160)
    reference_note: Optional[str] = Field(default=None, max_length=300)


class EmployeeHistoryOut(BaseModel):
    id: uuid.UUID
    change_type: str
    previous_department: Optional[str] = None
    new_department: Optional[str] = None
    previous_position: Optional[str] = None
    new_position: Optional[str] = None
    previous_status: Optional[str] = None
    new_status: Optional[str] = None
    effective_date: date
    notes: Optional[str] = None
    created_at: datetime


class EmployeeDocumentOut(BaseModel):
    id: uuid.UUID
    document_type: str
    title: str
    reference_note: Optional[str] = None
    created_at: datetime


class EmployeeOut(BaseModel):
    id: uuid.UUID
    employee_code: str
    user_id: Optional[uuid.UUID] = None
    full_name: str
    gender: Optional[str] = None
    phone_number: str
    email: Optional[str] = None
    address: Optional[str] = None
    department_id: uuid.UUID
    department_name: str
    job_position: str
    employment_type: str
    date_of_employment: date
    employment_status: str
    emergency_contact_name: Optional[str] = None
    emergency_contact_phone: Optional[str] = None
    profile_photo_url: Optional[str] = None
    notes: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class EmployeeProfileOut(EmployeeOut):
    employment_history: List[EmployeeHistoryOut] = []
    documents: List[EmployeeDocumentOut] = []


# ==============================================================================
# PHASE 3.2 — ATTENDANCE MANAGEMENT
# ==============================================================================


class AttendanceRuleUpdate(BaseModel):
    grace_period_minutes: int = Field(default=15, ge=0, le=180)
    standard_daily_hours: Decimal = Field(default=Decimal("8.00"), gt=0, le=24)
    default_shift_start_time: time = time(8, 0)
    default_shift_end_time: time = time(16, 0)
    overtime_enabled: bool = False
    overtime_min_minutes: int = Field(default=30, ge=0, le=240)
    allow_offline_sync: bool = True


class AttendanceRuleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    rule_name: str
    grace_period_minutes: int
    standard_daily_hours: Decimal
    default_shift_start_time: time
    default_shift_end_time: time
    overtime_enabled: bool
    overtime_min_minutes: int
    allow_offline_sync: bool
    is_active: bool
    updated_at: datetime


class AttendanceActionIn(BaseModel):
    employee_id: Optional[uuid.UUID] = None
    notes: Optional[str] = Field(default=None, max_length=300)
    client_sync_id: Optional[str] = Field(default=None, max_length=80)
    recorded_at: Optional[datetime] = None


class ManualAttendanceCreate(BaseModel):
    employee_id: uuid.UUID
    attendance_date: date
    clock_in_at: Optional[datetime] = None
    clock_out_at: Optional[datetime] = None
    total_break_minutes: int = Field(default=0, ge=0, le=480)
    status: Literal[
        "Present", "Late", "Absent", "Half Day", "On Leave", "Holiday", "Day Off", "Incomplete Attendance"
    ] = "Present"
    notes: Optional[str] = Field(default=None, max_length=500)


class OfflineAttendanceSyncItem(BaseModel):
    client_sync_id: str = Field(..., min_length=4, max_length=80)
    action: Literal["clock_in", "clock_out", "break_start", "break_end"]
    employee_id: Optional[uuid.UUID] = None
    occurred_at: datetime
    notes: Optional[str] = Field(default=None, max_length=300)


class OfflineAttendanceSyncBatch(BaseModel):
    items: List[OfflineAttendanceSyncItem] = Field(..., min_length=1, max_length=100)


class AttendanceCorrectionCreate(BaseModel):
    attendance_record_id: uuid.UUID
    request_type: Literal["missing_clock_in", "missing_clock_out", "incorrect_time", "incorrect_break"]
    requested_clock_in_at: Optional[datetime] = None
    requested_clock_out_at: Optional[datetime] = None
    requested_break_minutes: Optional[int] = Field(default=None, ge=0, le=480)
    reason: str = Field(..., min_length=5, max_length=500)


class AttendanceCorrectionReview(BaseModel):
    decision: Literal["approved", "rejected"]
    review_notes: str = Field(..., min_length=2, max_length=500)


class AttendanceBreakOut(BaseModel):
    id: uuid.UUID
    break_start_at: datetime
    break_end_at: Optional[datetime] = None
    duration_minutes: int
    notes: Optional[str] = None


class AttendanceRecordOut(BaseModel):
    id: uuid.UUID
    employee_id: uuid.UUID
    employee_code: str
    employee_name: str
    department_name: str
    attendance_date: date
    shift_assignment_id: Optional[uuid.UUID] = None
    shift_name: Optional[str] = None
    clock_in_at: Optional[datetime] = None
    clock_out_at: Optional[datetime] = None
    scheduled_start_at: Optional[datetime] = None
    scheduled_end_at: Optional[datetime] = None
    total_break_minutes: int
    total_worked_minutes: int
    late_minutes: int
    early_departure_minutes: int
    overtime_minutes: int
    status: str
    source: str
    sync_conflict: bool
    is_finalized: bool
    notes: Optional[str] = None
    breaks: List[AttendanceBreakOut] = []
    created_at: datetime


class AttendanceCorrectionOut(BaseModel):
    id: uuid.UUID
    attendance_record_id: uuid.UUID
    employee_id: uuid.UUID
    employee_code: str
    employee_name: str
    attendance_date: date
    request_type: str
    requested_clock_in_at: Optional[datetime] = None
    requested_clock_out_at: Optional[datetime] = None
    requested_break_minutes: Optional[int] = None
    reason: str
    status: str
    review_notes: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    created_at: datetime


# ==============================================================================
# PHASE 3.3 — SHIFT MANAGEMENT
# ==============================================================================


class ShiftTemplateCreate(BaseModel):
    shift_code: Optional[str] = Field(default=None, max_length=24)
    shift_name: str = Field(..., min_length=2, max_length=100)
    shift_name_am: Optional[str] = Field(default=None, max_length=100)
    shift_type: Literal["morning", "afternoon", "night", "custom"] = "custom"
    start_time: time
    end_time: time
    break_duration_minutes: int = Field(default=30, ge=0, le=240)
    grace_period_minutes: int = Field(default=15, ge=0, le=120)
    department_id: Optional[uuid.UUID] = None
    max_staff_capacity: int = Field(default=10, ge=1, le=200)
    description: Optional[str] = Field(default=None, max_length=500)


class ShiftTemplateUpdate(BaseModel):
    shift_name: Optional[str] = Field(default=None, min_length=2, max_length=100)
    shift_name_am: Optional[str] = Field(default=None, max_length=100)
    shift_type: Optional[Literal["morning", "afternoon", "night", "custom"]] = None
    start_time: Optional[time] = None
    end_time: Optional[time] = None
    break_duration_minutes: Optional[int] = Field(default=None, ge=0, le=240)
    grace_period_minutes: Optional[int] = Field(default=None, ge=0, le=120)
    department_id: Optional[uuid.UUID] = None
    max_staff_capacity: Optional[int] = Field(default=None, ge=1, le=200)
    description: Optional[str] = Field(default=None, max_length=500)


class ShiftTemplateStatusUpdate(BaseModel):
    is_active: bool


class ShiftTemplateOut(BaseModel):
    id: uuid.UUID
    shift_code: str
    shift_name: str
    shift_name_am: Optional[str] = None
    shift_type: str
    start_time: time
    end_time: time
    crosses_midnight: bool
    break_duration_minutes: int
    grace_period_minutes: int
    department_id: Optional[uuid.UUID] = None
    department_name: Optional[str] = None
    max_staff_capacity: int
    is_active: bool
    description: Optional[str] = None


class ShiftAssignmentCreate(BaseModel):
    employee_ids: List[uuid.UUID] = Field(..., min_length=1, max_length=50)
    shift_template_id: uuid.UUID
    department_id: Optional[uuid.UUID] = None
    assignment_date: date
    override_capacity: bool = False
    notes: Optional[str] = Field(default=None, max_length=300)


class RecurringShiftScheduleCreate(BaseModel):
    employee_ids: List[uuid.UUID] = Field(..., min_length=1, max_length=50)
    shift_template_id: uuid.UUID
    department_id: Optional[uuid.UUID] = None
    weekdays: List[int] = Field(..., min_length=1, max_length=7)  # 0=Mon..6=Sun
    start_date: date
    end_date: date
    override_capacity: bool = False
    notes: Optional[str] = Field(default=None, max_length=300)


class ShiftAssignmentUpdate(BaseModel):
    shift_template_id: Optional[uuid.UUID] = None
    department_id: Optional[uuid.UUID] = None
    assignment_date: Optional[date] = None
    notes: Optional[str] = Field(default=None, max_length=300)


class ShiftAssignmentCancel(BaseModel):
    cancellation_reason: str = Field(..., min_length=3, max_length=300)


class ShiftAssignmentOut(BaseModel):
    id: uuid.UUID
    employee_id: uuid.UUID
    employee_code: str
    employee_name: str
    department_id: uuid.UUID
    department_name: str
    shift_template_id: uuid.UUID
    shift_name: str
    shift_type: str
    assignment_date: date
    scheduled_start_at: datetime
    scheduled_end_at: datetime
    crosses_midnight: bool
    status: str
    notes: Optional[str] = None
    cancellation_reason: Optional[str] = None


class ShiftChangeRequestCreate(BaseModel):
    shift_assignment_id: uuid.UUID
    request_type: Literal["shift_swap", "change_date", "change_time", "day_off"]
    target_date: Optional[date] = None
    target_shift_template_id: Optional[uuid.UUID] = None
    swap_with_employee_id: Optional[uuid.UUID] = None
    reason: str = Field(..., min_length=5, max_length=500)


class ShiftChangeRequestReview(BaseModel):
    decision: Literal["approved", "rejected"]
    review_notes: str = Field(..., min_length=2, max_length=500)


class ShiftChangeRequestOut(BaseModel):
    id: uuid.UUID
    shift_assignment_id: uuid.UUID
    employee_id: uuid.UUID
    employee_code: str
    employee_name: str
    current_assignment_date: date
    current_shift_name: str
    request_type: str
    target_date: Optional[date] = None
    target_shift_template_id: Optional[uuid.UUID] = None
    swap_with_employee_id: Optional[uuid.UUID] = None
    reason: str
    status: str
    review_notes: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    created_at: datetime
