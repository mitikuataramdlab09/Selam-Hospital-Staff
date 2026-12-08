"""Add Phase 3.1-3.4 workforce, attendance, shift, and isolated General-Manager-only payroll tables

Revision ID: 20261129_0005
Revises: 20261129_0004
Create Date: 2026-11-29 10:45:00+00:00
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261129_0005"
down_revision = "20261129_0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Phase 3.1 — Departments & Employees (no salary columns)
    op.create_table(
        "departments",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("department_code", sa.String(length=24), nullable=False),
        sa.Column("department_name", sa.String(length=120), nullable=False),
        sa.Column("department_name_am", sa.String(length=120), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("department_code", name="uq_departments_code"),
        sa.UniqueConstraint("department_name", name="uq_departments_name"),
    )
    op.create_index("ix_departments_code", "departments", ["department_code"])

    op.create_table(
        "employee_positions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("department_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("departments.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.String(length=120), nullable=False),
        sa.Column("title_am", sa.String(length=120), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("department_id", "title", name="uq_employee_positions_dept_title"),
    )
    op.create_index("ix_employee_positions_department_id", "employee_positions", ["department_id"])

    op.create_table(
        "employees",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("employee_code", sa.String(length=32), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("full_name", sa.String(length=150), nullable=False),
        sa.Column("gender", sa.String(length=24), nullable=True),
        sa.Column("phone_number", sa.String(length=40), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("address", sa.String(length=300), nullable=True),
        sa.Column("department_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("departments.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("job_position", sa.String(length=120), nullable=False),
        sa.Column("employment_type", sa.String(length=32), nullable=False, server_default=sa.text("'full_time'")),
        sa.Column("date_of_employment", sa.Date(), nullable=False),
        sa.Column("employment_status", sa.String(length=32), nullable=False, server_default=sa.text("'Active'")),
        sa.Column("emergency_contact_name", sa.String(length=150), nullable=True),
        sa.Column("emergency_contact_phone", sa.String(length=40), nullable=True),
        sa.Column("profile_photo_url", sa.String(length=500), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("employee_code", name="uq_employees_code"),
        sa.UniqueConstraint("user_id", name="uq_employees_user_id"),
    )
    op.create_index("ix_employees_department_id", "employees", ["department_id"])
    op.create_index("ix_employees_status", "employees", ["employment_status"])
    op.create_index("ix_employees_user_id", "employees", ["user_id"])

    op.create_table(
        "employee_employment_history",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="CASCADE"), nullable=False),
        sa.Column("change_type", sa.String(length=40), nullable=False),
        sa.Column("previous_department", sa.String(length=120), nullable=True),
        sa.Column("new_department", sa.String(length=120), nullable=True),
        sa.Column("previous_position", sa.String(length=120), nullable=True),
        sa.Column("new_position", sa.String(length=120), nullable=True),
        sa.Column("previous_status", sa.String(length=32), nullable=True),
        sa.Column("new_status", sa.String(length=32), nullable=True),
        sa.Column("effective_date", sa.Date(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("changed_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_employee_employment_history_emp_id", "employee_employment_history", ["employee_id"])

    op.create_table(
        "employee_documents",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="CASCADE"), nullable=False),
        sa.Column("document_type", sa.String(length=64), nullable=False),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("reference_note", sa.String(length=300), nullable=True),
        sa.Column("uploaded_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_employee_documents_emp_id", "employee_documents", ["employee_id"])

    # Phase 3.3 — Shift Management
    op.create_table(
        "shift_templates",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("shift_code", sa.String(length=24), nullable=False),
        sa.Column("shift_name", sa.String(length=100), nullable=False),
        sa.Column("shift_name_am", sa.String(length=100), nullable=True),
        sa.Column("shift_type", sa.String(length=24), nullable=False, server_default=sa.text("'custom'")),
        sa.Column("start_time", sa.Time(), nullable=False),
        sa.Column("end_time", sa.Time(), nullable=False),
        sa.Column("crosses_midnight", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("break_duration_minutes", sa.Integer(), nullable=False, server_default=sa.text("30")),
        sa.Column("grace_period_minutes", sa.Integer(), nullable=False, server_default=sa.text("15")),
        sa.Column("department_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("departments.id", ondelete="SET NULL"), nullable=True),
        sa.Column("max_staff_capacity", sa.Integer(), nullable=False, server_default=sa.text("10")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("shift_code", name="uq_shift_templates_code"),
    )

    op.create_table(
        "shift_assignments",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="CASCADE"), nullable=False),
        sa.Column("shift_template_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("shift_templates.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("department_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("departments.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("assignment_date", sa.Date(), nullable=False),
        sa.Column("scheduled_start_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("scheduled_end_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default=sa.text("'scheduled'")),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("cancellation_reason", sa.String(length=300), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("employee_id", "shift_template_id", "assignment_date", name="uq_shift_assignments_emp_tmpl_date"),
    )
    op.create_index("ix_shift_assignments_date", "shift_assignments", ["assignment_date"])
    op.create_index("ix_shift_assignments_emp_date", "shift_assignments", ["employee_id", "assignment_date"])

    op.create_table(
        "recurring_shift_rules",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="CASCADE"), nullable=False),
        sa.Column("shift_template_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("shift_templates.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("department_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("departments.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("weekdays_csv", sa.String(length=40), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "shift_change_requests",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("shift_assignment_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("shift_assignments.id", ondelete="CASCADE"), nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="CASCADE"), nullable=False),
        sa.Column("request_type", sa.String(length=32), nullable=False),
        sa.Column("target_date", sa.Date(), nullable=True),
        sa.Column("target_shift_template_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("shift_templates.id", ondelete="SET NULL"), nullable=True),
        sa.Column("swap_with_employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="SET NULL"), nullable=True),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default=sa.text("'pending'")),
        sa.Column("reviewed_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("review_notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_shift_change_requests_status", "shift_change_requests", ["status"])
    op.create_index("ix_shift_change_requests_emp", "shift_change_requests", ["employee_id"])

    op.create_table(
        "shift_approval_history",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("shift_change_request_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("shift_change_requests.id", ondelete="SET NULL"), nullable=True),
        sa.Column("shift_assignment_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("shift_assignments.id", ondelete="SET NULL"), nullable=True),
        sa.Column("action", sa.String(length=40), nullable=False),
        sa.Column("actor_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    # Phase 3.2 — Attendance Management
    op.create_table(
        "attendance_rules",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("rule_name", sa.String(length=100), nullable=False),
        sa.Column("grace_period_minutes", sa.Integer(), nullable=False, server_default=sa.text("15")),
        sa.Column("standard_daily_hours", sa.Numeric(5, 2), nullable=False, server_default=sa.text("8.00")),
        sa.Column("default_shift_start_time", sa.Time(), nullable=False),
        sa.Column("default_shift_end_time", sa.Time(), nullable=False),
        sa.Column("overtime_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("overtime_min_minutes", sa.Integer(), nullable=False, server_default=sa.text("30")),
        sa.Column("allow_offline_sync", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "attendance_records",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="CASCADE"), nullable=False),
        sa.Column("attendance_date", sa.Date(), nullable=False),
        sa.Column("shift_assignment_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("shift_assignments.id", ondelete="SET NULL"), nullable=True),
        sa.Column("clock_in_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("clock_out_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("scheduled_start_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("scheduled_end_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("total_break_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("total_worked_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("late_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("early_departure_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("overtime_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("status", sa.String(length=32), nullable=False, server_default=sa.text("'Present'")),
        sa.Column("source", sa.String(length=32), nullable=False, server_default=sa.text("'self'")),
        sa.Column("client_sync_id", sa.String(length=80), nullable=True),
        sa.Column("sync_conflict", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_finalized", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("employee_id", "attendance_date", name="uq_attendance_records_emp_date"),
        sa.UniqueConstraint("client_sync_id", name="uq_attendance_records_client_sync_id"),
    )
    op.create_index("ix_attendance_records_date", "attendance_records", ["attendance_date"])
    op.create_index("ix_attendance_records_status", "attendance_records", ["status"])

    op.create_table(
        "attendance_breaks",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("attendance_record_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("attendance_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("break_start_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("break_end_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("duration_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("notes", sa.String(length=200), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_attendance_breaks_record_id", "attendance_breaks", ["attendance_record_id"])

    op.create_table(
        "attendance_correction_requests",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("attendance_record_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("attendance_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="CASCADE"), nullable=False),
        sa.Column("request_type", sa.String(length=40), nullable=False),
        sa.Column("requested_clock_in_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("requested_clock_out_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("requested_break_minutes", sa.Integer(), nullable=True),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default=sa.text("'pending'")),
        sa.Column("reviewed_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("review_notes", sa.Text(), nullable=True),
        sa.Column("original_snapshot_json", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_attendance_corrections_status", "attendance_correction_requests", ["status"])
    op.create_index("ix_attendance_corrections_emp", "attendance_correction_requests", ["employee_id"])

    op.create_table(
        "attendance_approval_history",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("correction_request_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("attendance_correction_requests.id", ondelete="SET NULL"), nullable=True),
        sa.Column("attendance_record_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("attendance_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("action", sa.String(length=40), nullable=False),
        sa.Column("actor_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("previous_values_json", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("new_values_json", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    # Phase 3.4 — Isolated General-Manager-only Payroll & Salary tables
    op.create_table(
        "payroll_rules",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("rule_name", sa.String(length=120), nullable=False),
        sa.Column("rule_code", sa.String(length=40), nullable=False),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("effective_to", sa.Date(), nullable=True),
        sa.Column("tax_rate_pct", sa.Numeric(6, 4), nullable=False, server_default=sa.text("0.0000")),
        sa.Column("pension_employee_pct", sa.Numeric(6, 4), nullable=False, server_default=sa.text("0.0000")),
        sa.Column("pension_employer_pct", sa.Numeric(6, 4), nullable=False, server_default=sa.text("0.0000")),
        sa.Column("overtime_multiplier", sa.Numeric(5, 2), nullable=False, server_default=sa.text("1.00")),
        sa.Column("absence_deduction_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("late_deduction_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("standard_working_days_per_month", sa.Integer(), nullable=False, server_default=sa.text("26")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("rule_code", name="uq_payroll_rules_code"),
    )

    op.create_table(
        "employee_salary_records",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="CASCADE"), nullable=False),
        sa.Column("salary_type", sa.String(length=24), nullable=False, server_default=sa.text("'monthly'")),
        sa.Column("basic_salary", sa.Numeric(12, 2), nullable=False),
        sa.Column("default_allowance", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("overtime_hourly_rate", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("bank_name", sa.String(length=120), nullable=True),
        sa.Column("bank_account_number", sa.String(length=80), nullable=True),
        sa.Column("effective_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default=sa.text("'active'")),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("employee_id", name="uq_employee_salary_records_emp"),
    )
    op.create_index("ix_employee_salary_records_emp_id", "employee_salary_records", ["employee_id"])

    op.create_table(
        "employee_salary_history",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="CASCADE"), nullable=False),
        sa.Column("previous_basic_salary", sa.Numeric(12, 2), nullable=True),
        sa.Column("new_basic_salary", sa.Numeric(12, 2), nullable=False),
        sa.Column("previous_salary_type", sa.String(length=24), nullable=True),
        sa.Column("new_salary_type", sa.String(length=24), nullable=False),
        sa.Column("effective_date", sa.Date(), nullable=False),
        sa.Column("change_reason", sa.Text(), nullable=True),
        sa.Column("changed_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_employee_salary_history_emp_id", "employee_salary_history", ["employee_id"])

    op.create_table(
        "payroll_periods",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("period_code", sa.String(length=32), nullable=False),
        sa.Column("period_name", sa.String(length=120), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default=sa.text("'draft'")),
        sa.Column("payroll_rule_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("payroll_rules.id", ondelete="SET NULL"), nullable=True),
        sa.Column("total_employees", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("total_gross", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("total_deductions", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("total_net", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("total_employer_cost", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("calculated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finalized_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("finalized_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reopen_reason", sa.Text(), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("period_code", name="uq_payroll_periods_code"),
    )

    op.create_table(
        "payroll_records",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("payroll_period_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("payroll_periods.id", ondelete="CASCADE"), nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("salary_type", sa.String(length=24), nullable=False),
        sa.Column("basic_salary", sa.Numeric(12, 2), nullable=False),
        sa.Column("days_worked", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("scheduled_days", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("approved_absences", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("late_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("approved_overtime_minutes", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("overtime_pay", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("allowances_total", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("bonuses_total", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("gross_salary", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("tax_deduction", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("pension_employee_deduction", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("absence_deduction", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("advance_deduction", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("other_deductions", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("total_deductions", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("net_salary", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("employer_pension_contribution", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("total_employer_cost", sa.Numeric(12, 2), nullable=False, server_default=sa.text("0.00")),
        sa.Column("attendance_flags_json", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("status", sa.String(length=24), nullable=False, server_default=sa.text("'draft'")),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("payroll_period_id", "employee_id", name="uq_payroll_records_period_emp"),
    )
    op.create_index("ix_payroll_records_period_id", "payroll_records", ["payroll_period_id"])
    op.create_index("ix_payroll_records_emp_id", "payroll_records", ["employee_id"])

    op.create_table(
        "payroll_earnings",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("payroll_record_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("payroll_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("earning_type", sa.String(length=32), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=False),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "payroll_deductions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("payroll_record_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("payroll_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("deduction_type", sa.String(length=32), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=False),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "payroll_calculation_snapshots",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("payroll_period_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("payroll_periods.id", ondelete="CASCADE"), nullable=False),
        sa.Column("payroll_record_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("payroll_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("rule_snapshot_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("inputs_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("outputs_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("calculated_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "payslips",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("payslip_number", sa.String(length=64), nullable=False),
        sa.Column("payroll_record_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("payroll_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("payroll_period_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("payroll_periods.id", ondelete="CASCADE"), nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("employees.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("payment_status", sa.String(length=24), nullable=False, server_default=sa.text("'pending'")),
        sa.Column("issued_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("payslip_number", name="uq_payslips_number"),
        sa.UniqueConstraint("payroll_record_id", name="uq_payslips_record_id"),
    )

    op.create_table(
        "payroll_payments",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("payroll_record_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("payroll_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("payslip_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("payslips.id", ondelete="SET NULL"), nullable=True),
        sa.Column("payment_date", sa.Date(), nullable=False),
        sa.Column("payment_method", sa.String(length=32), nullable=False),
        sa.Column("transaction_reference", sa.String(length=120), nullable=True),
        sa.Column("amount_paid", sa.Numeric(12, 2), nullable=False),
        sa.Column("payment_status", sa.String(length=24), nullable=False, server_default=sa.text("'pending'")),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("recorded_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_payroll_payments_record_id", "payroll_payments", ["payroll_record_id"])


def downgrade() -> None:
    op.drop_index("ix_payroll_payments_record_id", table_name="payroll_payments")
    op.drop_table("payroll_payments")
    op.drop_table("payslips")
    op.drop_table("payroll_calculation_snapshots")
    op.drop_table("payroll_deductions")
    op.drop_table("payroll_earnings")
    op.drop_index("ix_payroll_records_emp_id", table_name="payroll_records")
    op.drop_index("ix_payroll_records_period_id", table_name="payroll_records")
    op.drop_table("payroll_records")
    op.drop_table("payroll_periods")
    op.drop_index("ix_employee_salary_history_emp_id", table_name="employee_salary_history")
    op.drop_table("employee_salary_history")
    op.drop_index("ix_employee_salary_records_emp_id", table_name="employee_salary_records")
    op.drop_table("employee_salary_records")
    op.drop_table("payroll_rules")

    op.drop_table("attendance_approval_history")
    op.drop_index("ix_attendance_corrections_emp", table_name="attendance_correction_requests")
    op.drop_index("ix_attendance_corrections_status", table_name="attendance_correction_requests")
    op.drop_table("attendance_correction_requests")
    op.drop_index("ix_attendance_breaks_record_id", table_name="attendance_breaks")
    op.drop_table("attendance_breaks")
    op.drop_index("ix_attendance_records_status", table_name="attendance_records")
    op.drop_index("ix_attendance_records_date", table_name="attendance_records")
    op.drop_table("attendance_records")
    op.drop_table("attendance_rules")

    op.drop_table("shift_approval_history")
    op.drop_index("ix_shift_change_requests_emp", table_name="shift_change_requests")
    op.drop_index("ix_shift_change_requests_status", table_name="shift_change_requests")
    op.drop_table("shift_change_requests")
    op.drop_table("recurring_shift_rules")
    op.drop_index("ix_shift_assignments_emp_date", table_name="shift_assignments")
    op.drop_index("ix_shift_assignments_date", table_name="shift_assignments")
    op.drop_table("shift_assignments")
    op.drop_table("shift_templates")

    op.drop_index("ix_employee_documents_emp_id", table_name="employee_documents")
    op.drop_table("employee_documents")
    op.drop_index("ix_employee_employment_history_emp_id", table_name="employee_employment_history")
    op.drop_table("employee_employment_history")
    op.drop_index("ix_employees_user_id", table_name="employees")
    op.drop_index("ix_employees_status", table_name="employees")
    op.drop_index("ix_employees_department_id", table_name="employees")
    op.drop_table("employees")
    op.drop_index("ix_employee_positions_department_id", table_name="employee_positions")
    op.drop_table("employee_positions")
    op.drop_index("ix_departments_code", table_name="departments")
    op.drop_table("departments")
