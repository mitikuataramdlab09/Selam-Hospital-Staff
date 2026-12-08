from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
import secrets
from typing import Literal, Optional
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response
from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.api.v1.reports import _format_report_response
from app.core.database import get_db
from app.core.permissions import require_general_manager
from app.models.organization import OrganizationProfile
from app.models.payroll import (
    EmployeeSalaryHistory,
    EmployeeSalaryRecord,
    PayrollCalculationSnapshot,
    PayrollDeduction,
    PayrollEarning,
    PayrollPayment,
    PayrollPeriod,
    PayrollRecord,
    PayrollRule,
    Payslip,
)
from app.models.user import User
from app.models.workforce import AttendanceRecord, Employee, ShiftAssignment
from app.schemas.payroll import (
    EmployeeSalaryHistoryOut,
    EmployeeSalaryOut,
    EmployeeSalaryUpsert,
    PayrollAdjustmentIn,
    PayrollLineItemOut,
    PayrollPaymentCreate,
    PayrollPaymentOut,
    PayrollPeriodCreate,
    PayrollPeriodOut,
    PayrollPeriodReopen,
    PayrollRecordOut,
    PayrollRuleCreate,
    PayrollRuleOut,
    PayslipOut,
)
from app.services.audit_service import record_audit_log


router = APIRouter(prefix="/payroll", tags=["Phase 3.4 — Restricted Payroll & Salaries (General Manager Only)"])


def _q2(val: Decimal) -> Decimal:
    return val.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _get_or_create_default_rule(db: Session) -> PayrollRule:
    rule = db.scalar(select(PayrollRule).where(PayrollRule.is_active.is_(True)).order_by(PayrollRule.effective_from.desc()).limit(1))
    if rule is None:
        rule = PayrollRule(
            rule_name="Configurable Default Policy (Configure Rates Before Finalizing)",
            rule_code="DEFAULT-CONF-001",
            effective_from=date.today(),
            tax_rate_pct=Decimal("0.0000"),
            pension_employee_pct=Decimal("0.0000"),
            pension_employer_pct=Decimal("0.0000"),
            overtime_multiplier=Decimal("1.00"),
            absence_deduction_enabled=False,
            late_deduction_enabled=False,
            standard_working_days_per_month=26,
            is_active=True,
            notes="Rates start at 0%. Configure statutory tax/pension and overtime multipliers in Payroll Rules.",
        )
        db.add(rule)
        db.flush()
    return rule


def _serialize_salary(rec: EmployeeSalaryRecord) -> EmployeeSalaryOut:
    return EmployeeSalaryOut(
        id=rec.id,
        employee_id=rec.employee_id,
        employee_code=rec.employee.employee_code if rec.employee else "",
        employee_name=rec.employee.full_name if rec.employee else "",
        department_name=rec.employee.department.department_name if (rec.employee and rec.employee.department) else "Unassigned",
        job_position=rec.employee.job_position if rec.employee else "",
        salary_type=rec.salary_type,
        basic_salary=rec.basic_salary,
        default_allowance=rec.default_allowance,
        overtime_hourly_rate=rec.overtime_hourly_rate,
        bank_name=rec.bank_name,
        bank_account_number=rec.bank_account_number,
        effective_date=rec.effective_date,
        status=rec.status,
        updated_at=rec.updated_at,
    )


def _serialize_record(rec: PayrollRecord) -> PayrollRecordOut:
    return PayrollRecordOut(
        id=rec.id,
        payroll_period_id=rec.payroll_period_id,
        employee_id=rec.employee_id,
        employee_code=rec.employee.employee_code if rec.employee else "",
        employee_name=rec.employee.full_name if rec.employee else "",
        department_name=rec.employee.department.department_name if (rec.employee and rec.employee.department) else "Unassigned",
        job_position=rec.employee.job_position if rec.employee else "",
        salary_type=rec.salary_type,
        basic_salary=rec.basic_salary,
        days_worked=rec.days_worked,
        scheduled_days=rec.scheduled_days,
        approved_absences=rec.approved_absences,
        late_minutes=rec.late_minutes,
        approved_overtime_minutes=rec.approved_overtime_minutes,
        overtime_pay=rec.overtime_pay,
        allowances_total=rec.allowances_total,
        bonuses_total=rec.bonuses_total,
        gross_salary=rec.gross_salary,
        tax_deduction=rec.tax_deduction,
        pension_employee_deduction=rec.pension_employee_deduction,
        absence_deduction=rec.absence_deduction,
        advance_deduction=rec.advance_deduction,
        other_deductions=rec.other_deductions,
        total_deductions=rec.total_deductions,
        net_salary=rec.net_salary,
        employer_pension_contribution=rec.employer_pension_contribution,
        total_employer_cost=rec.total_employer_cost,
        attendance_flags=rec.attendance_flags_json or [],
        status=rec.status,
        earnings=[
            PayrollLineItemOut(id=e.id, item_type=e.earning_type, description=e.description, amount=e.amount)
            for e in rec.earnings
        ],
        deductions=[
            PayrollLineItemOut(id=d.id, item_type=d.deduction_type, description=d.description, amount=d.amount)
            for d in rec.deductions
        ],
    )


def _serialize_payslip(ps: Payslip, org_name: str) -> PayslipOut:
    rec = ps.payroll_record
    per = ps.payroll_period
    emp = ps.employee
    return PayslipOut(
        id=ps.id,
        payslip_number=ps.payslip_number,
        payroll_record_id=ps.payroll_record_id,
        payroll_period_id=ps.payroll_period_id,
        period_name=per.period_name if per else "",
        period_code=per.period_code if per else "",
        start_date=per.start_date if per else date.today(),
        end_date=per.end_date if per else date.today(),
        employee_id=ps.employee_id,
        employee_code=emp.employee_code if emp else "",
        employee_name=emp.full_name if emp else "",
        department_name=emp.department.department_name if (emp and emp.department) else "Unassigned",
        job_position=emp.job_position if emp else "",
        organization_name=org_name,
        basic_salary=rec.basic_salary,
        overtime_pay=rec.overtime_pay,
        allowances_total=rec.allowances_total,
        bonuses_total=rec.bonuses_total,
        gross_salary=rec.gross_salary,
        tax_deduction=rec.tax_deduction,
        pension_employee_deduction=rec.pension_employee_deduction,
        absence_deduction=rec.absence_deduction,
        advance_deduction=rec.advance_deduction,
        other_deductions=rec.other_deductions,
        total_deductions=rec.total_deductions,
        net_salary=rec.net_salary,
        payment_status=ps.payment_status,
        issued_at=ps.issued_at,
    )


def _pdf_escape(text: str) -> str:
    ascii_safe = text.encode("latin-1", "replace").decode("latin-1")
    return ascii_safe.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _build_payslip_pdf_bytes(ps: PayslipOut) -> bytes:
    """Generate a valid single-page PDF 1.4 payslip document without third-party binary dependencies."""
    lines = [
        (760, 14, "F2", ps.organization_name.upper()),
        (742, 10, "F1", "CONFIDENTIAL EMPLOYEE PAYSLIP (GENERAL MANAGER AUTHORIZED)"),
        (718, 10, "F2", f"Payslip No: {ps.payslip_number}    Period: {ps.period_name} ({ps.start_date} to {ps.end_date})"),
        (700, 10, "F1", f"Employee: {ps.employee_name} ({ps.employee_code})"),
        (685, 10, "F1", f"Department: {ps.department_name}    Position: {ps.job_position}"),
        (660, 11, "F2", "EARNINGS (ETB)"),
        (642, 10, "F1", f"  Basic Salary Pay .............................. {ps.basic_salary:,.2f} ETB"),
        (626, 10, "F1", f"  Allowances .................................... {ps.allowances_total:,.2f} ETB"),
        (610, 10, "F1", f"  Overtime Pay .................................. {ps.overtime_pay:,.2f} ETB"),
        (594, 10, "F1", f"  Bonuses & Incentives .......................... {ps.bonuses_total:,.2f} ETB"),
        (574, 11, "F2", f"  GROSS SALARY .................................. {ps.gross_salary:,.2f} ETB"),
        (544, 11, "F2", "DEDUCTIONS (ETB)"),
        (526, 10, "F1", f"  Tax Deduction ................................. {ps.tax_deduction:,.2f} ETB"),
        (510, 10, "F1", f"  Employee Pension .............................. {ps.pension_employee_deduction:,.2f} ETB"),
        (494, 10, "F1", f"  Absence / Unpaid Leave ........................ {ps.absence_deduction:,.2f} ETB"),
        (478, 10, "F1", f"  Salary Advances ............................... {ps.advance_deduction:,.2f} ETB"),
        (462, 10, "F1", f"  Other Deductions .............................. {ps.other_deductions:,.2f} ETB"),
        (442, 11, "F2", f"  TOTAL DEDUCTIONS .............................. {ps.total_deductions:,.2f} ETB"),
        (408, 13, "F2", f"NET SALARY PAYABLE: {ps.net_salary:,.2f} ETB"),
        (386, 10, "F1", f"Payment Status: {ps.payment_status.upper()}    Issued At (UTC): {ps.issued_at.isoformat()}"),
        (356, 9, "F1", "Strictly Confidential - Generated by Selam Primary Hospital Cafeteria Management System"),
    ]
    stream_cmds = ["BT"]
    for y, size, font_ref, txt in lines:
        stream_cmds.append(f"/{font_ref} {size} Tf 1 0 0 1 48 {y} Tm ({_pdf_escape(txt)}) Tj")
    stream_cmds.append("ET")
    stream_bytes = "\n".join(stream_cmds).encode("latin-1")

    objects = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >> endobj\n",
        b"4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier >> endobj\n",
        b"5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold >> endobj\n",
        f"6 0 obj << /Length {len(stream_bytes)} >> stream\n".encode("latin-1") + stream_bytes + b"\nendstream endobj\n",
    ]

    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(pdf))
        pdf.extend(obj)

    xref_pos = len(pdf)
    pdf.extend(f"xref\n0 {len(objects) + 1}\n".encode("latin-1"))
    pdf.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        pdf.extend(f"{off:010d} 00000 n \n".encode("latin-1"))
    pdf.extend(
        f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("latin-1")
    )
    return bytes(pdf)


def _recompute_period_totals(db: Session, period: PayrollPeriod) -> None:
    records = db.scalars(select(PayrollRecord).where(PayrollRecord.payroll_period_id == period.id)).all()
    period.total_employees = len(records)
    period.total_gross = _q2(sum((Decimal(r.gross_salary) for r in records), Decimal("0.00")))
    period.total_deductions = _q2(sum((Decimal(r.total_deductions) for r in records), Decimal("0.00")))
    period.total_net = _q2(sum((Decimal(r.net_salary) for r in records), Decimal("0.00")))
    period.total_employer_cost = _q2(sum((Decimal(r.total_employer_cost) for r in records), Decimal("0.00")))


# ------------------------------------------------------------------------------
# DASHBOARD
# ------------------------------------------------------------------------------


@router.get("/dashboard", summary="Confidential Payroll Dashboard (General Manager Only)")
def get_payroll_dashboard(
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    periods = db.scalars(select(PayrollPeriod).order_by(PayrollPeriod.start_date.desc())).all()
    latest = periods[0] if periods else None
    active_salaries = db.scalars(select(EmployeeSalaryRecord).where(EmployeeSalaryRecord.status == "active")).all()
    active_employees = db.scalars(select(Employee).where(Employee.employment_status == "Active")).all()
    configured_emp_ids = {s.employee_id for s in active_salaries}
    unconfigured_count = sum(1 for e in active_employees if e.id not in configured_emp_ids)

    payments = db.scalars(select(PayrollPayment)).all()
    paid_total = _q2(sum((Decimal(p.amount_paid) for p in payments if p.payment_status in ("paid", "partially_paid")), Decimal("0.00")))
    pending_payslips = len(db.scalars(select(Payslip).where(Payslip.payment_status == "pending")).all())

    return {
        "latest_period": {
            "id": str(latest.id),
            "period_code": latest.period_code,
            "period_name": latest.period_name,
            "status": latest.status,
            "total_employees": latest.total_employees,
            "total_gross": str(latest.total_gross),
            "total_deductions": str(latest.total_deductions),
            "total_net": str(latest.total_net),
            "total_employer_cost": str(latest.total_employer_cost),
        }
        if latest
        else None,
        "configured_salaries_count": len(active_salaries),
        "unconfigured_active_employees": unconfigured_count,
        "total_periods_count": len(periods),
        "pending_payslips_count": pending_payslips,
        "total_paid_to_date": str(paid_total),
    }


# ------------------------------------------------------------------------------
# PAYROLL RULES
# ------------------------------------------------------------------------------


@router.get("/rules", response_model=list[PayrollRuleOut])
def list_payroll_rules(
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    _get_or_create_default_rule(db)
    db.commit()
    return db.scalars(select(PayrollRule).order_by(PayrollRule.effective_from.desc())).all()


@router.post("/rules", response_model=PayrollRuleOut, status_code=status.HTTP_201_CREATED)
def create_payroll_rule(
    payload: PayrollRuleCreate,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    code = payload.rule_code.strip().upper() if payload.rule_code else f"RULE-{secrets.token_hex(3).upper()}"
    if db.scalar(select(PayrollRule).where(PayrollRule.rule_code == code)) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Payroll rule code '{code}' already exists.")

    rule = PayrollRule(
        rule_name=payload.rule_name.strip(),
        rule_code=code,
        effective_from=payload.effective_from,
        effective_to=payload.effective_to,
        tax_rate_pct=payload.tax_rate_pct,
        pension_employee_pct=payload.pension_employee_pct,
        pension_employer_pct=payload.pension_employer_pct,
        overtime_multiplier=payload.overtime_multiplier,
        absence_deduction_enabled=payload.absence_deduction_enabled,
        late_deduction_enabled=payload.late_deduction_enabled,
        standard_working_days_per_month=payload.standard_working_days_per_month,
        notes=payload.notes.strip() if payload.notes else None,
        is_active=True,
        created_by=current_user.id,
    )
    db.add(rule)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="PAYROLL_RULE_CREATED",
        module_name="payroll",
        record_type="payroll_rule",
        record_id=str(rule.id),
        description=f"General Manager created payroll policy '{rule.rule_name}' ({rule.rule_code}).",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(rule)
    return rule


@router.put("/rules/{rule_id}", response_model=PayrollRuleOut)
def update_payroll_rule(
    rule_id: uuid.UUID,
    payload: PayrollRuleCreate,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    rule = db.scalar(select(PayrollRule).where(PayrollRule.id == rule_id))
    if rule is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll rule not found.")

    rule.rule_name = payload.rule_name.strip()
    rule.effective_from = payload.effective_from
    rule.effective_to = payload.effective_to
    rule.tax_rate_pct = payload.tax_rate_pct
    rule.pension_employee_pct = payload.pension_employee_pct
    rule.pension_employer_pct = payload.pension_employer_pct
    rule.overtime_multiplier = payload.overtime_multiplier
    rule.absence_deduction_enabled = payload.absence_deduction_enabled
    rule.late_deduction_enabled = payload.late_deduction_enabled
    rule.standard_working_days_per_month = payload.standard_working_days_per_month
    rule.notes = payload.notes.strip() if payload.notes else None

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="PAYROLL_RULE_UPDATED",
        module_name="payroll",
        record_type="payroll_rule",
        record_id=str(rule.id),
        description=f"General Manager updated payroll policy '{rule.rule_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(rule)
    return rule


# ------------------------------------------------------------------------------
# RESTRICTED EMPLOYEE SALARY PROFILES
# ------------------------------------------------------------------------------


@router.get("/salaries", response_model=list[EmployeeSalaryOut])
def list_employee_salaries(
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(EmployeeSalaryRecord).order_by(EmployeeSalaryRecord.updated_at.desc())).all()
    return [_serialize_salary(r) for r in rows]


@router.put("/salaries/{employee_id}", response_model=EmployeeSalaryOut)
def upsert_employee_salary(
    employee_id: uuid.UUID,
    payload: EmployeeSalaryUpsert,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    emp = db.scalar(select(Employee).where(Employee.id == employee_id))
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found.")

    rec = db.scalar(select(EmployeeSalaryRecord).where(EmployeeSalaryRecord.employee_id == employee_id))
    prev_basic = rec.basic_salary if rec else None
    prev_type = rec.salary_type if rec else None

    if rec is None:
        rec = EmployeeSalaryRecord(
            employee_id=emp.id,
            salary_type=payload.salary_type,
            basic_salary=_q2(payload.basic_salary),
            default_allowance=_q2(payload.default_allowance),
            overtime_hourly_rate=_q2(payload.overtime_hourly_rate),
            bank_name=payload.bank_name.strip() if payload.bank_name else None,
            bank_account_number=payload.bank_account_number.strip() if payload.bank_account_number else None,
            effective_date=payload.effective_date,
            status=payload.status,
            updated_by=current_user.id,
        )
        db.add(rec)
    else:
        rec.salary_type = payload.salary_type
        rec.basic_salary = _q2(payload.basic_salary)
        rec.default_allowance = _q2(payload.default_allowance)
        rec.overtime_hourly_rate = _q2(payload.overtime_hourly_rate)
        rec.bank_name = payload.bank_name.strip() if payload.bank_name else None
        rec.bank_account_number = payload.bank_account_number.strip() if payload.bank_account_number else None
        rec.effective_date = payload.effective_date
        rec.status = payload.status
        rec.updated_by = current_user.id

    db.add(
        EmployeeSalaryHistory(
            employee_id=emp.id,
            previous_basic_salary=prev_basic,
            new_basic_salary=_q2(payload.basic_salary),
            previous_salary_type=prev_type,
            new_salary_type=payload.salary_type,
            effective_date=payload.effective_date,
            change_reason=payload.change_reason.strip() if payload.change_reason else None,
            changed_by=current_user.id,
        )
    )
    # Audit log intentionally omits raw salary values
    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="EMPLOYEE_SALARY_UPDATED",
        module_name="payroll",
        record_type="employee_salary",
        record_id=str(emp.id),
        description=f"General Manager updated confidential salary profile for {emp.employee_code}.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(rec)
    return _serialize_salary(rec)


@router.get("/salaries/{employee_id}/history", response_model=list[EmployeeSalaryHistoryOut])
def get_employee_salary_history(
    employee_id: uuid.UUID,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    return db.scalars(
        select(EmployeeSalaryHistory)
        .where(EmployeeSalaryHistory.employee_id == employee_id)
        .order_by(EmployeeSalaryHistory.created_at.desc())
    ).all()


# ------------------------------------------------------------------------------
# PAYROLL PERIODS, CALCULATION & WORKFLOW
# ------------------------------------------------------------------------------


@router.get("/periods", response_model=list[PayrollPeriodOut])
def list_payroll_periods(
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    return db.scalars(select(PayrollPeriod).order_by(PayrollPeriod.start_date.desc())).all()


@router.post("/periods", response_model=PayrollPeriodOut, status_code=status.HTTP_201_CREATED)
def create_payroll_period(
    payload: PayrollPeriodCreate,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    if payload.end_date < payload.start_date:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="End date must be on or after start date.")

    code_clean = payload.period_code.strip().upper()
    if db.scalar(select(PayrollPeriod).where(PayrollPeriod.period_code == code_clean)) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Payroll period '{code_clean}' already exists.")

    rule = (
        db.scalar(select(PayrollRule).where(PayrollRule.id == payload.payroll_rule_id))
        if payload.payroll_rule_id
        else _get_or_create_default_rule(db)
    )
    if rule is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Selected payroll rule not found.")

    period = PayrollPeriod(
        period_code=code_clean,
        period_name=payload.period_name.strip(),
        start_date=payload.start_date,
        end_date=payload.end_date,
        status="draft",
        payroll_rule_id=rule.id,
        created_by=current_user.id,
    )
    db.add(period)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="PAYROLL_PERIOD_CREATED",
        module_name="payroll",
        record_type="payroll_period",
        record_id=str(period.id),
        description=f"General Manager created payroll period {period.period_code} ({period.start_date} to {period.end_date}).",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(period)
    return period


def _apply_record_totals(rec: PayrollRecord, rule: PayrollRule, base_pay: Decimal, salary_rec: EmployeeSalaryRecord) -> None:
    manual_allowances = _q2(
        sum((Decimal(e.amount) for e in rec.earnings if e.earning_type == "allowance"), Decimal("0.00"))
    )
    manual_bonuses = _q2(
        sum((Decimal(e.amount) for e in rec.earnings if e.earning_type in ("bonus", "incentive")), Decimal("0.00"))
    )
    manual_overtime = _q2(
        sum((Decimal(e.amount) for e in rec.earnings if e.earning_type == "overtime"), Decimal("0.00"))
    )
    other_earnings = _q2(
        sum((Decimal(e.amount) for e in rec.earnings if e.earning_type == "other"), Decimal("0.00"))
    )

    auto_overtime = _q2(
        (Decimal(rec.approved_overtime_minutes) / Decimal(60))
        * Decimal(salary_rec.overtime_hourly_rate)
        * Decimal(rule.overtime_multiplier)
    )
    rec.overtime_pay = _q2(auto_overtime + manual_overtime)
    rec.allowances_total = _q2(Decimal(salary_rec.default_allowance) + manual_allowances)
    rec.bonuses_total = manual_bonuses
    rec.gross_salary = _q2(base_pay + rec.overtime_pay + rec.allowances_total + rec.bonuses_total + other_earnings)

    manual_tax = _q2(sum((Decimal(d.amount) for d in rec.deductions if d.deduction_type == "tax"), Decimal("0.00")))
    manual_pension = _q2(
        sum((Decimal(d.amount) for d in rec.deductions if d.deduction_type == "pension"), Decimal("0.00"))
    )
    manual_absence = _q2(
        sum((Decimal(d.amount) for d in rec.deductions if d.deduction_type == "absence"), Decimal("0.00"))
    )
    manual_advance = _q2(
        sum((Decimal(d.amount) for d in rec.deductions if d.deduction_type == "advance"), Decimal("0.00"))
    )
    manual_other = _q2(
        sum((Decimal(d.amount) for d in rec.deductions if d.deduction_type == "other"), Decimal("0.00"))
    )

    auto_tax = _q2(rec.gross_salary * (Decimal(rule.tax_rate_pct) / Decimal("100")))
    auto_pension_emp = _q2(base_pay * (Decimal(rule.pension_employee_pct) / Decimal("100")))
    auto_absence = Decimal("0.00")
    if rule.absence_deduction_enabled and rec.approved_absences > 0 and rec.salary_type == "monthly":
        daily_rate = Decimal(rec.basic_salary) / Decimal(max(1, rule.standard_working_days_per_month))
        auto_absence = _q2(daily_rate * Decimal(rec.approved_absences))

    rec.tax_deduction = _q2(auto_tax + manual_tax)
    rec.pension_employee_deduction = _q2(auto_pension_emp + manual_pension)
    rec.absence_deduction = _q2(auto_absence + manual_absence)
    rec.advance_deduction = manual_advance
    rec.other_deductions = manual_other

    rec.total_deductions = _q2(
        rec.tax_deduction
        + rec.pension_employee_deduction
        + rec.absence_deduction
        + rec.advance_deduction
        + rec.other_deductions
    )
    rec.net_salary = _q2(rec.gross_salary - rec.total_deductions)
    rec.employer_pension_contribution = _q2(base_pay * (Decimal(rule.pension_employer_pct) / Decimal("100")))
    rec.total_employer_cost = _q2(rec.gross_salary + rec.employer_pension_contribution)


@router.post("/periods/{period_id}/calculate", response_model=PayrollPeriodOut)
def calculate_payroll_period(
    period_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    period = db.scalar(select(PayrollPeriod).where(PayrollPeriod.id == period_id))
    if period is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll period not found.")
    if period.status == "finalized":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Finalized payroll period is locked. Reopen with reason before recalculating.")

    rule = period.payroll_rule or _get_or_create_default_rule(db)
    salaries = db.scalars(select(EmployeeSalaryRecord).where(EmployeeSalaryRecord.status == "active")).all()
    if not salaries:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No active employee salary records configured. Set employee salaries first.",
        )

    for sal in salaries:
        emp = sal.employee
        if emp is None or emp.employment_status in ("Terminated", "Resigned"):
            continue

        att_rows = db.scalars(
            select(AttendanceRecord).where(
                AttendanceRecord.employee_id == emp.id,
                and_(
                    AttendanceRecord.attendance_date >= period.start_date,
                    AttendanceRecord.attendance_date <= period.end_date,
                ),
            )
        ).all()
        shift_rows = db.scalars(
            select(ShiftAssignment).where(
                ShiftAssignment.employee_id == emp.id,
                and_(
                    ShiftAssignment.assignment_date >= period.start_date,
                    ShiftAssignment.assignment_date <= period.end_date,
                ),
                ShiftAssignment.status != "cancelled",
            )
        ).all()

        days_worked = sum(1 for a in att_rows if a.status in ("Present", "Late", "Half Day"))
        absences = sum(1 for a in att_rows if a.status == "Absent")
        late_mins = sum(a.late_minutes for a in att_rows)
        overtime_mins = sum(a.overtime_minutes for a in att_rows)
        worked_mins = sum(a.total_worked_minutes for a in att_rows)

        flags = []
        if any(a.sync_conflict for a in att_rows):
            flags.append("attendance_sync_conflict")
        if any(a.clock_in_at is not None and a.clock_out_at is None for a in att_rows):
            flags.append("incomplete_clock_out")
        if len(shift_rows) > 0 and len(att_rows) == 0:
            flags.append("scheduled_shifts_without_attendance")

        if sal.salary_type == "daily":
            base_pay = _q2(Decimal(sal.basic_salary) * Decimal(days_worked))
        elif sal.salary_type == "hourly":
            hours = Decimal(worked_mins) / Decimal(60)
            base_pay = _q2(Decimal(sal.basic_salary) * hours)
        else:
            base_pay = _q2(Decimal(sal.basic_salary))

        rec = db.scalar(
            select(PayrollRecord).where(
                PayrollRecord.payroll_period_id == period.id,
                PayrollRecord.employee_id == emp.id,
            )
        )
        if rec is None:
            rec = PayrollRecord(
                payroll_period_id=period.id,
                employee_id=emp.id,
                salary_type=sal.salary_type,
                basic_salary=base_pay,
                created_by=current_user.id,
            )
            db.add(rec)
            db.flush()

        rec.salary_type = sal.salary_type
        rec.basic_salary = base_pay
        rec.days_worked = days_worked
        rec.scheduled_days = len(shift_rows)
        rec.approved_absences = absences
        rec.late_minutes = late_mins
        rec.approved_overtime_minutes = overtime_mins
        rec.attendance_flags_json = flags
        rec.status = "calculated"

        _apply_record_totals(rec, rule, base_pay, sal)

        db.add(
            PayrollCalculationSnapshot(
                payroll_period_id=period.id,
                payroll_record_id=rec.id,
                rule_snapshot_json={
                    "rule_code": rule.rule_code,
                    "tax_rate_pct": str(rule.tax_rate_pct),
                    "pension_employee_pct": str(rule.pension_employee_pct),
                    "pension_employer_pct": str(rule.pension_employer_pct),
                    "overtime_multiplier": str(rule.overtime_multiplier),
                },
                inputs_json={
                    "salary_type": sal.salary_type,
                    "days_worked": days_worked,
                    "scheduled_days": len(shift_rows),
                    "absences": absences,
                    "overtime_minutes": overtime_mins,
                },
                outputs_json={
                    "gross_salary": str(rec.gross_salary),
                    "total_deductions": str(rec.total_deductions),
                    "net_salary": str(rec.net_salary),
                },
                calculated_by=current_user.id,
            )
        )

    db.flush()
    _recompute_period_totals(db, period)
    period.status = "calculated"
    period.calculated_at = datetime.now(timezone.utc)

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="PAYROLL_PERIOD_CALCULATED",
        module_name="payroll",
        record_type="payroll_period",
        record_id=str(period.id),
        description=f"General Manager calculated payroll period {period.period_code} for {period.total_employees} employee(s).",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(period)
    return period


@router.post("/periods/{period_id}/validate", response_model=PayrollPeriodOut)
def validate_payroll_period(
    period_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    period = db.scalar(select(PayrollPeriod).where(PayrollPeriod.id == period_id))
    if period is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll period not found.")
    if period.status != "calculated":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Payroll period must be calculated before validation.")

    records = db.scalars(select(PayrollRecord).where(PayrollRecord.payroll_period_id == period.id)).all()
    if not records:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot validate an empty payroll run.")

    negatives = [r.employee.employee_code for r in records if Decimal(r.net_salary) < Decimal("0.00") and r.employee]
    if negatives:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Validation failed: negative net salary detected for {', '.join(negatives)}.",
        )

    for r in records:
        r.status = "validated"
    period.status = "validated"

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="PAYROLL_PERIOD_VALIDATED",
        module_name="payroll",
        record_type="payroll_period",
        record_id=str(period.id),
        description=f"General Manager validated payroll period {period.period_code}.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(period)
    return period


@router.post("/periods/{period_id}/finalize", response_model=PayrollPeriodOut)
def finalize_payroll_period(
    period_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    period = db.scalar(select(PayrollPeriod).where(PayrollPeriod.id == period_id))
    if period is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll period not found.")
    if period.status != "validated":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Payroll period must be validated before finalization.")

    records = db.scalars(select(PayrollRecord).where(PayrollRecord.payroll_period_id == period.id)).all()
    for r in records:
        r.status = "finalized"
    period.status = "finalized"
    period.finalized_by = current_user.id
    period.finalized_at = datetime.now(timezone.utc)

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="PAYROLL_PERIOD_FINALIZED",
        module_name="payroll",
        record_type="payroll_period",
        record_id=str(period.id),
        description=f"General Manager finalized and locked payroll period {period.period_code}.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="critical",
    )
    db.commit()
    db.refresh(period)
    return period


@router.post("/periods/{period_id}/reopen", response_model=PayrollPeriodOut)
def reopen_payroll_period(
    period_id: uuid.UUID,
    payload: PayrollPeriodReopen,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    period = db.scalar(select(PayrollPeriod).where(PayrollPeriod.id == period_id))
    if period is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll period not found.")
    if period.status != "finalized":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only finalized periods can be reopened.")

    period.status = "calculated"
    period.reopen_reason = payload.reason.strip()
    records = db.scalars(select(PayrollRecord).where(PayrollRecord.payroll_period_id == period.id)).all()
    for r in records:
        r.status = "calculated"

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="PAYROLL_PERIOD_REOPENED",
        module_name="payroll",
        record_type="payroll_period",
        record_id=str(period.id),
        description=f"General Manager reopened finalized payroll period {period.period_code} (reason: {period.reopen_reason}).",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="critical",
    )
    db.commit()
    db.refresh(period)
    return period


@router.get("/periods/{period_id}/records", response_model=list[PayrollRecordOut])
def list_period_payroll_records(
    period_id: uuid.UUID,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    rows = db.scalars(
        select(PayrollRecord)
        .where(PayrollRecord.payroll_period_id == period_id)
        .order_by(PayrollRecord.created_at.asc())
    ).all()
    return [_serialize_record(r) for r in rows]


@router.post("/records/{record_id}/adjustments", response_model=PayrollRecordOut)
def add_payroll_adjustment(
    record_id: uuid.UUID,
    payload: PayrollAdjustmentIn,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    rec = db.scalar(select(PayrollRecord).where(PayrollRecord.id == record_id))
    if rec is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll record not found.")
    if rec.payroll_period.status == "finalized":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot adjust a finalized payroll period.")

    if payload.adjustment_kind == "earning":
        db.add(
            PayrollEarning(
                payroll_record_id=rec.id,
                earning_type=payload.item_type,
                description=payload.description.strip(),
                amount=_q2(payload.amount),
                created_by=current_user.id,
            )
        )
    else:
        db.add(
            PayrollDeduction(
                payroll_record_id=rec.id,
                deduction_type=payload.item_type,
                description=payload.description.strip(),
                amount=_q2(payload.amount),
                created_by=current_user.id,
            )
        )

    db.flush()
    db.refresh(rec)
    rule = rec.payroll_period.payroll_rule or _get_or_create_default_rule(db)
    sal = db.scalar(select(EmployeeSalaryRecord).where(EmployeeSalaryRecord.employee_id == rec.employee_id))
    if sal is not None:
        _apply_record_totals(rec, rule, Decimal(rec.basic_salary), sal)
    _recompute_period_totals(db, rec.payroll_period)

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="PAYROLL_ADJUSTMENT_ADDED",
        module_name="payroll",
        record_type="payroll_record",
        record_id=str(rec.id),
        description=f"General Manager added {payload.adjustment_kind} ({payload.item_type}) to payroll record {rec.id}.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(rec)
    return _serialize_record(rec)


# ------------------------------------------------------------------------------
# PAYSLIPS & PDF DOWNLOAD
# ------------------------------------------------------------------------------


@router.post("/periods/{period_id}/generate-payslips", response_model=list[PayslipOut])
def generate_period_payslips(
    period_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    period = db.scalar(select(PayrollPeriod).where(PayrollPeriod.id == period_id))
    if period is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll period not found.")
    if period.status not in ("validated", "finalized"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Validate or finalize payroll period before issuing payslips.")

    org = db.scalar(select(OrganizationProfile).limit(1))
    org_name = (org.cafeteria_name or org.organization_name or "SELAM HOSPITAL CAFETERIA") if org else "SELAM HOSPITAL CAFETERIA"

    records = db.scalars(select(PayrollRecord).where(PayrollRecord.payroll_period_id == period.id)).all()
    result = []
    for rec in records:
        ps = db.scalar(select(Payslip).where(Payslip.payroll_record_id == rec.id))
        if ps is None:
            ps_num = f"PSL-{period.period_code}-{secrets.token_hex(4).upper()}"
            ps = Payslip(
                payslip_number=ps_num,
                payroll_record_id=rec.id,
                payroll_period_id=period.id,
                employee_id=rec.employee_id,
                payment_status="pending",
                issued_by=current_user.id,
            )
            db.add(ps)
            db.flush()
            db.refresh(ps)
        result.append(_serialize_payslip(ps, org_name))

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="PAYSLIPS_GENERATED",
        module_name="payroll",
        record_type="payroll_period",
        record_id=str(period.id),
        description=f"General Manager issued/verified {len(result)} confidential payslip(s) for {period.period_code}.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    return result


@router.get("/payslips", response_model=list[PayslipOut])
def list_payslips(
    payroll_period_id: Optional[uuid.UUID] = Query(default=None),
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    org = db.scalar(select(OrganizationProfile).limit(1))
    org_name = (org.cafeteria_name or org.organization_name or "SELAM HOSPITAL CAFETERIA") if org else "SELAM HOSPITAL CAFETERIA"
    stmt = select(Payslip).order_by(Payslip.issued_at.desc())
    if payroll_period_id:
        stmt = stmt.where(Payslip.payroll_period_id == payroll_period_id)
    return [_serialize_payslip(ps, org_name) for ps in db.scalars(stmt.limit(300)).all()]


@router.get("/payslips/{payslip_id}", response_model=PayslipOut)
def get_payslip_detail(
    payslip_id: uuid.UUID,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ps = db.scalar(select(Payslip).where(Payslip.id == payslip_id))
    if ps is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payslip not found.")
    org = db.scalar(select(OrganizationProfile).limit(1))
    org_name = (org.cafeteria_name or org.organization_name or "SELAM HOSPITAL CAFETERIA") if org else "SELAM HOSPITAL CAFETERIA"
    return _serialize_payslip(ps, org_name)


@router.get("/payslips/{payslip_id}/pdf", summary="Download confidential payslip PDF (General Manager Only)")
def download_payslip_pdf(
    payslip_id: uuid.UUID,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ps = db.scalar(select(Payslip).where(Payslip.id == payslip_id))
    if ps is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payslip not found.")
    org = db.scalar(select(OrganizationProfile).limit(1))
    org_name = (org.cafeteria_name or org.organization_name or "SELAM HOSPITAL CAFETERIA") if org else "SELAM HOSPITAL CAFETERIA"
    ps_out = _serialize_payslip(ps, org_name)
    pdf_bytes = _build_payslip_pdf_bytes(ps_out)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{ps_out.payslip_number}.pdf"'},
    )


# ------------------------------------------------------------------------------
# PAYMENT TRACKING
# ------------------------------------------------------------------------------


@router.get("/payments", response_model=list[PayrollPaymentOut])
def list_payroll_payments(
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(PayrollPayment).order_by(PayrollPayment.created_at.desc()).limit(250)).all()
    out = []
    for p in rows:
        rec = db.scalar(select(PayrollRecord).where(PayrollRecord.id == p.payroll_record_id))
        out.append(
            PayrollPaymentOut(
                id=p.id,
                payroll_record_id=p.payroll_record_id,
                payslip_id=p.payslip_id,
                employee_name=rec.employee.full_name if (rec and rec.employee) else "",
                employee_code=rec.employee.employee_code if (rec and rec.employee) else "",
                period_name=rec.payroll_period.period_name if (rec and rec.payroll_period) else "",
                payment_date=p.payment_date,
                payment_method=p.payment_method,
                transaction_reference=p.transaction_reference,
                amount_paid=p.amount_paid,
                payment_status=p.payment_status,
                notes=p.notes,
                created_at=p.created_at,
            )
        )
    return out


@router.post("/payments", response_model=PayrollPaymentOut, status_code=status.HTTP_201_CREATED)
def record_payroll_payment(
    payload: PayrollPaymentCreate,
    request: Request,
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    rec = db.scalar(select(PayrollRecord).where(PayrollRecord.id == payload.payroll_record_id))
    if rec is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll record not found.")

    ps = db.scalar(select(Payslip).where(Payslip.payroll_record_id == rec.id))
    pmt = PayrollPayment(
        payroll_record_id=rec.id,
        payslip_id=ps.id if ps else None,
        payment_date=payload.payment_date,
        payment_method=payload.payment_method,
        transaction_reference=payload.transaction_reference.strip() if payload.transaction_reference else None,
        amount_paid=_q2(payload.amount_paid),
        payment_status=payload.payment_status,
        notes=payload.notes.strip() if payload.notes else None,
        recorded_by=current_user.id,
    )
    db.add(pmt)
    if ps is not None:
        ps.payment_status = payload.payment_status

    record_audit_log(
        db,
        user_id=current_user.id,
        user_role="General Manager",
        action="PAYROLL_PAYMENT_RECORDED",
        module_name="payroll",
        record_type="payroll_payment",
        record_id=str(rec.id),
        description=f"General Manager recorded payroll payment status '{payload.payment_status}' via {payload.payment_method} for {rec.employee.employee_code if rec.employee else rec.id}.",
        ip_address=ip_address,
        user_agent=user_agent,
        severity="high",
    )
    db.commit()
    db.refresh(pmt)
    return PayrollPaymentOut(
        id=pmt.id,
        payroll_record_id=pmt.payroll_record_id,
        payslip_id=pmt.payslip_id,
        employee_name=rec.employee.full_name if rec.employee else "",
        employee_code=rec.employee.employee_code if rec.employee else "",
        period_name=rec.payroll_period.period_name if rec.payroll_period else "",
        payment_date=pmt.payment_date,
        payment_method=pmt.payment_method,
        transaction_reference=pmt.transaction_reference,
        amount_paid=pmt.amount_paid,
        payment_status=pmt.payment_status,
        notes=pmt.notes,
        created_at=pmt.created_at,
    )


# ------------------------------------------------------------------------------
# CONFIDENTIAL PAYROLL REPORTS
# ------------------------------------------------------------------------------


@router.get("/reports/{report_type}", summary="Confidential Payroll Reports (General Manager Only)")
def get_payroll_report(
    report_type: Literal[
        "monthly_summary",
        "department_cost",
        "employee_history",
        "deductions",
        "overtime",
        "payment_status",
    ],
    period_id: Optional[uuid.UUID] = Query(default=None),
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    current_user: User = Depends(require_general_manager),
    db: Session = Depends(get_db),
):
    stmt = select(PayrollRecord).order_by(PayrollRecord.created_at.desc())
    if period_id:
        stmt = stmt.where(PayrollRecord.payroll_period_id == period_id)
    records = db.scalars(stmt.limit(500)).all()

    if report_type == "department_cost":
        dept_map: dict[str, dict] = {}
        for r in records:
            dept = r.employee.department.department_name if (r.employee and r.employee.department) else "Unassigned"
            b = dept_map.setdefault(
                dept,
                {"department": dept, "employees": 0, "gross_etb": Decimal("0.00"), "deductions_etb": Decimal("0.00"), "net_etb": Decimal("0.00"), "employer_cost_etb": Decimal("0.00")},
            )
            b["employees"] += 1
            b["gross_etb"] += Decimal(r.gross_salary)
            b["deductions_etb"] += Decimal(r.total_deductions)
            b["net_etb"] += Decimal(r.net_salary)
            b["employer_cost_etb"] += Decimal(r.total_employer_cost)
        headers = ["Department", "Employees", "Gross (ETB)", "Deductions (ETB)", "Net (ETB)", "Employer Cost (ETB)"]
        dict_rows = [
            {
                "department": d["department"],
                "employees": d["employees"],
                "gross_etb": str(_q2(d["gross_etb"])),
                "deductions_etb": str(_q2(d["deductions_etb"])),
                "net_etb": str(_q2(d["net_etb"])),
                "employer_cost_etb": str(_q2(d["employer_cost_etb"])),
            }
            for d in dept_map.values()
        ]
        rows = [[d["department"], d["employees"], Decimal(d["gross_etb"]), Decimal(d["deductions_etb"]), Decimal(d["net_etb"]), Decimal(d["employer_cost_etb"])] for d in dict_rows]
        return _format_report_response(
            filename_base="selam_payroll_department_cost",
            sheet_title="Department Cost",
            headers=headers,
            rows=rows,
            dict_rows=dict_rows,
            export_format=export_format,
        )

    headers = [
        "Period",
        "Employee ID",
        "Employee Name",
        "Department",
        "Basic (ETB)",
        "Overtime (ETB)",
        "Allowances (ETB)",
        "Bonuses (ETB)",
        "Gross (ETB)",
        "Tax (ETB)",
        "Pension (ETB)",
        "Total Deductions (ETB)",
        "Net Salary (ETB)",
        "Status",
    ]
    rows = []
    dict_rows = []
    for r in records:
        p_code = r.payroll_period.period_code if r.payroll_period else ""
        e_code = r.employee.employee_code if r.employee else ""
        e_name = r.employee.full_name if r.employee else ""
        d_name = r.employee.department.department_name if (r.employee and r.employee.department) else "Unassigned"
        rows.append([
            p_code, e_code, e_name, d_name,
            Decimal(r.basic_salary), Decimal(r.overtime_pay), Decimal(r.allowances_total), Decimal(r.bonuses_total),
            Decimal(r.gross_salary), Decimal(r.tax_deduction), Decimal(r.pension_employee_deduction),
            Decimal(r.total_deductions), Decimal(r.net_salary), r.status,
        ])
        dict_rows.append({
            "period_code": p_code,
            "employee_code": e_code,
            "employee_name": e_name,
            "department_name": d_name,
            "basic_salary": str(r.basic_salary),
            "overtime_pay": str(r.overtime_pay),
            "allowances_total": str(r.allowances_total),
            "bonuses_total": str(r.bonuses_total),
            "gross_salary": str(r.gross_salary),
            "tax_deduction": str(r.tax_deduction),
            "pension_employee_deduction": str(r.pension_employee_deduction),
            "total_deductions": str(r.total_deductions),
            "net_salary": str(r.net_salary),
            "status": r.status,
        })

    return _format_report_response(
        filename_base=f"selam_payroll_{report_type}",
        sheet_title="Confidential Payroll",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )
