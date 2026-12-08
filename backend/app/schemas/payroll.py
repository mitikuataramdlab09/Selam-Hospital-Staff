from datetime import date, datetime
from decimal import Decimal
from typing import List, Literal, Optional
import uuid
from pydantic import BaseModel, ConfigDict, Field


class PayrollRuleCreate(BaseModel):
    rule_name: str = Field(..., min_length=2, max_length=120)
    rule_code: Optional[str] = Field(default=None, max_length=40)
    effective_from: date
    effective_to: Optional[date] = None
    tax_rate_pct: Decimal = Field(default=Decimal("0.0000"), ge=0, le=100)
    pension_employee_pct: Decimal = Field(default=Decimal("0.0000"), ge=0, le=100)
    pension_employer_pct: Decimal = Field(default=Decimal("0.0000"), ge=0, le=100)
    overtime_multiplier: Decimal = Field(default=Decimal("1.00"), ge=1, le=5)
    absence_deduction_enabled: bool = False
    late_deduction_enabled: bool = False
    standard_working_days_per_month: int = Field(default=26, ge=1, le=31)
    notes: Optional[str] = Field(default=None, max_length=500)


class PayrollRuleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    rule_name: str
    rule_code: str
    effective_from: date
    effective_to: Optional[date] = None
    tax_rate_pct: Decimal
    pension_employee_pct: Decimal
    pension_employer_pct: Decimal
    overtime_multiplier: Decimal
    absence_deduction_enabled: bool
    late_deduction_enabled: bool
    standard_working_days_per_month: int
    is_active: bool
    notes: Optional[str] = None
    created_at: datetime


class EmployeeSalaryUpsert(BaseModel):
    salary_type: Literal["monthly", "daily", "hourly"] = "monthly"
    basic_salary: Decimal = Field(..., gt=0, le=10000000)
    default_allowance: Decimal = Field(default=Decimal("0.00"), ge=0, le=10000000)
    overtime_hourly_rate: Decimal = Field(default=Decimal("0.00"), ge=0, le=1000000)
    bank_name: Optional[str] = Field(default=None, max_length=120)
    bank_account_number: Optional[str] = Field(default=None, max_length=80)
    effective_date: date
    status: Literal["active", "suspended", "frozen"] = "active"
    change_reason: Optional[str] = Field(default=None, max_length=500)


class EmployeeSalaryOut(BaseModel):
    id: uuid.UUID
    employee_id: uuid.UUID
    employee_code: str
    employee_name: str
    department_name: str
    job_position: str
    salary_type: str
    basic_salary: Decimal
    default_allowance: Decimal
    overtime_hourly_rate: Decimal
    bank_name: Optional[str] = None
    bank_account_number: Optional[str] = None
    effective_date: date
    status: str
    updated_at: datetime


class EmployeeSalaryHistoryOut(BaseModel):
    id: uuid.UUID
    employee_id: uuid.UUID
    previous_basic_salary: Optional[Decimal] = None
    new_basic_salary: Decimal
    previous_salary_type: Optional[str] = None
    new_salary_type: str
    effective_date: date
    change_reason: Optional[str] = None
    created_at: datetime


class PayrollPeriodCreate(BaseModel):
    period_code: str = Field(..., min_length=4, max_length=32)
    period_name: str = Field(..., min_length=3, max_length=120)
    start_date: date
    end_date: date
    payroll_rule_id: Optional[uuid.UUID] = None


class PayrollPeriodReopen(BaseModel):
    reason: str = Field(..., min_length=5, max_length=500)


class PayrollPeriodOut(BaseModel):
    id: uuid.UUID
    period_code: str
    period_name: str
    start_date: date
    end_date: date
    status: str
    payroll_rule_id: Optional[uuid.UUID] = None
    total_employees: int
    total_gross: Decimal
    total_deductions: Decimal
    total_net: Decimal
    total_employer_cost: Decimal
    calculated_at: Optional[datetime] = None
    finalized_at: Optional[datetime] = None
    reopen_reason: Optional[str] = None
    created_at: datetime


class PayrollAdjustmentIn(BaseModel):
    adjustment_kind: Literal["earning", "deduction"]
    item_type: Literal[
        "allowance", "bonus", "overtime", "incentive", "other", "tax", "pension", "absence", "advance"
    ]
    description: str = Field(..., min_length=2, max_length=200)
    amount: Decimal = Field(..., gt=0, le=10000000)


class PayrollLineItemOut(BaseModel):
    id: uuid.UUID
    item_type: str
    description: str
    amount: Decimal


class PayrollRecordOut(BaseModel):
    id: uuid.UUID
    payroll_period_id: uuid.UUID
    employee_id: uuid.UUID
    employee_code: str
    employee_name: str
    department_name: str
    job_position: str
    salary_type: str
    basic_salary: Decimal
    days_worked: int
    scheduled_days: int
    approved_absences: int
    late_minutes: int
    approved_overtime_minutes: int
    overtime_pay: Decimal
    allowances_total: Decimal
    bonuses_total: Decimal
    gross_salary: Decimal
    tax_deduction: Decimal
    pension_employee_deduction: Decimal
    absence_deduction: Decimal
    advance_deduction: Decimal
    other_deductions: Decimal
    total_deductions: Decimal
    net_salary: Decimal
    employer_pension_contribution: Decimal
    total_employer_cost: Decimal
    attendance_flags: List[str] = []
    status: str
    earnings: List[PayrollLineItemOut] = []
    deductions: List[PayrollLineItemOut] = []


class PayslipOut(BaseModel):
    id: uuid.UUID
    payslip_number: str
    payroll_record_id: uuid.UUID
    payroll_period_id: uuid.UUID
    period_name: str
    period_code: str
    start_date: date
    end_date: date
    employee_id: uuid.UUID
    employee_code: str
    employee_name: str
    department_name: str
    job_position: str
    organization_name: str
    basic_salary: Decimal
    overtime_pay: Decimal
    allowances_total: Decimal
    bonuses_total: Decimal
    gross_salary: Decimal
    tax_deduction: Decimal
    pension_employee_deduction: Decimal
    absence_deduction: Decimal
    advance_deduction: Decimal
    other_deductions: Decimal
    total_deductions: Decimal
    net_salary: Decimal
    payment_status: str
    issued_at: datetime


class PayrollPaymentCreate(BaseModel):
    payroll_record_id: uuid.UUID
    payment_date: date
    payment_method: Literal["bank_transfer", "cash", "mobile_money", "cheque"]
    transaction_reference: Optional[str] = Field(default=None, max_length=120)
    amount_paid: Decimal = Field(..., ge=0, le=10000000)
    payment_status: Literal["pending", "paid", "partially_paid", "failed"] = "paid"
    notes: Optional[str] = Field(default=None, max_length=500)


class PayrollPaymentOut(BaseModel):
    id: uuid.UUID
    payroll_record_id: uuid.UUID
    payslip_id: Optional[uuid.UUID] = None
    employee_name: str
    employee_code: str
    period_name: str
    payment_date: date
    payment_method: str
    transaction_reference: Optional[str] = None
    amount_paid: Decimal
    payment_status: str
    notes: Optional[str] = None
    created_at: datetime
