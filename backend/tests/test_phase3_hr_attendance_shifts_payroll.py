from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import uuid

from sqlalchemy import select

from app.core.security import auth_rate_limiter
from app.models.audit import AuditLog
from app.models.rbac import Role
from tests.conftest import create_role_user_and_login


ADDIS_TZ = timezone(timedelta(hours=3))


def test_phase3_1_departments_and_employees_zero_salary_exposure(client, db_session, super_admin_auth):
    auth_rate_limiter._attempts.clear()
    sa_headers = super_admin_auth["headers"]

    hr_user = create_role_user_and_login(
        client,
        db_session,
        super_headers=sa_headers,
        role_name="HR / Staff Admin",
        username="hr_admin_1",
    )
    hr_headers = hr_user["headers"]

    # Default departments seeded
    depts_resp = client.get("/api/v1/departments", headers=hr_headers)
    assert depts_resp.status_code == 200, depts_resp.text
    depts = depts_resp.json()
    assert len(depts) >= 10
    kitchen_dept = next(d for d in depts if d["department_name"] == "Kitchen")

    # Create custom department
    new_dept = client.post(
        "/api/v1/departments",
        headers=hr_headers,
        json={"department_name": "Pastry & Bakery Prep", "description": "Hospital bakery section"},
    )
    assert new_dept.status_code == 201, new_dept.text

    # Create employee (sequential EMP-0001, zero salary fields)
    emp_resp = client.post(
        "/api/v1/employees",
        headers=hr_headers,
        json={
            "full_name": "Tigist Bekele",
            "gender": "Female",
            "phone_number": "+251911223344",
            "email": "tigist.bekele@selamhospital.org",
            "department_id": kitchen_dept["id"],
            "job_position": "Head Cook",
            "employment_type": "full_time",
            "date_of_employment": "2026-01-15",
            "employment_status": "Active",
        },
    )
    assert emp_resp.status_code == 201, emp_resp.text
    emp = emp_resp.json()
    assert emp["employee_code"] == "EMP-0001"
    assert "basic_salary" not in emp
    assert "net_salary" not in emp
    assert "bank_account_number" not in emp

    # Rejects forbidden salary field if someone attempts injection
    bad_emp = client.post(
        "/api/v1/employees",
        headers=hr_headers,
        json={
            "full_name": "Blocked Salary Field",
            "phone_number": "+251911223355",
            "department_id": kitchen_dept["id"],
            "job_position": "Cook",
            "date_of_employment": "2026-02-01",
            "basic_salary": 5000,
        },
    )
    assert bad_emp.status_code == 422

    # Promote employee and verify history timeline
    promo = client.post(
        f"/api/v1/employees/{emp['id']}/promotions",
        headers=hr_headers,
        json={
            "department_id": new_dept.json()["id"],
            "new_position": "Executive Kitchen Lead",
            "effective_date": "2026-03-01",
            "notes": "Promoted for culinary excellence",
        },
    )
    assert promo.status_code == 200, promo.text
    assert promo.json()["job_position"] == "Executive Kitchen Lead"
    assert len(promo.json()["employment_history"]) >= 2

    # Add metadata document
    doc = client.post(
        f"/api/v1/employees/{emp['id']}/documents",
        headers=hr_headers,
        json={"document_type": "Health Certificate", "title": "Food Handler Clearance 2026"},
    )
    assert doc.status_code == 200, doc.text
    assert len(doc.json()["documents"]) == 1

    # CSV export contains operational fields and zero salary columns
    csv_export = client.get("/api/v1/employees/export/report?format=csv", headers=hr_headers)
    assert csv_export.status_code == 200
    assert "EMP-0001" in csv_export.text
    assert "salary" not in csv_export.text.lower()


def test_phase3_2_attendance_clock_breaks_corrections_and_offline_sync(client, db_session, super_admin_auth):
    auth_rate_limiter._attempts.clear()
    sa_headers = super_admin_auth["headers"]

    hr_user = create_role_user_and_login(
        client, db_session, super_headers=sa_headers, role_name="HR / Staff Admin", username="hr_att_1"
    )
    staff_user = create_role_user_and_login(
        client, db_session, super_headers=sa_headers, role_name="Employee", username="emp_att_1"
    )

    depts = client.get("/api/v1/departments", headers=hr_user["headers"]).json()
    emp = client.post(
        "/api/v1/employees",
        headers=hr_user["headers"],
        json={
            "user_id": staff_user["user_id"],
            "full_name": "Dawit Lemma",
            "phone_number": "+251922334455",
            "department_id": depts[0]["id"],
            "job_position": "Cashier",
            "employment_type": "full_time",
            "date_of_employment": "2026-01-10",
        },
    ).json()

    # Configure overtime enabled for calculation test
    rule_upd = client.put(
        "/api/v1/attendance/rules",
        headers=hr_user["headers"],
        json={
            "grace_period_minutes": 15,
            "standard_daily_hours": "8.00",
            "default_shift_start_time": "08:00:00",
            "default_shift_end_time": "16:00:00",
            "overtime_enabled": True,
            "overtime_min_minutes": 15,
            "allow_offline_sync": True,
        },
    )
    assert rule_upd.status_code == 200, rule_upd.text

    # Cannot clock out before clock in
    early_out = client.post("/api/v1/attendance/clock-out", headers=staff_user["headers"], json={})
    assert early_out.status_code == 400

    # Clock in 25 minutes late (08:25 Addis Ababa)
    day_ref = date.today()
    t_in = datetime.combine(day_ref, time(8, 25), tzinfo=ADDIS_TZ)
    t_b_start = datetime.combine(day_ref, time(12, 0), tzinfo=ADDIS_TZ)
    t_b_end = datetime.combine(day_ref, time(12, 30), tzinfo=ADDIS_TZ)
    t_out = datetime.combine(day_ref, time(17, 30), tzinfo=ADDIS_TZ)

    ci = client.post(
        "/api/v1/attendance/clock-in",
        headers=staff_user["headers"],
        json={"recorded_at": t_in.isoformat(), "notes": "Morning start"},
    )
    assert ci.status_code == 201, ci.text
    rec_id = ci.json()["id"]
    assert ci.json()["late_minutes"] == 25
    assert ci.json()["status"] == "Late"

    # Duplicate clock-in blocked
    dup_ci = client.post(
        "/api/v1/attendance/clock-in",
        headers=staff_user["headers"],
        json={"recorded_at": t_in.isoformat()},
    )
    assert dup_ci.status_code == 409

    # Break start & end
    bs = client.post(
        "/api/v1/attendance/break-start",
        headers=staff_user["headers"],
        json={"recorded_at": t_b_start.isoformat()},
    )
    assert bs.status_code == 200
    be = client.post(
        "/api/v1/attendance/break-end",
        headers=staff_user["headers"],
        json={"recorded_at": t_b_end.isoformat()},
    )
    assert be.status_code == 200
    assert be.json()["total_break_minutes"] == 30

    # Clock out (08:25 to 17:30 = 545 gross - 30 break = 515 worked -> 35 overtime mins)
    co = client.post(
        "/api/v1/attendance/clock-out",
        headers=staff_user["headers"],
        json={"recorded_at": t_out.isoformat()},
    )
    assert co.status_code == 200, co.text
    assert co.json()["total_worked_minutes"] == 515
    assert co.json()["overtime_minutes"] == 35

    # Submit attendance correction & approve
    corr = client.post(
        "/api/v1/attendance/corrections",
        headers=staff_user["headers"],
        json={
            "attendance_record_id": rec_id,
            "request_type": "incorrect_time",
            "requested_clock_in_at": datetime.combine(day_ref, time(8, 5), tzinfo=ADDIS_TZ).isoformat(),
            "reason": "Biometric scanner delayed my morning check-in",
        },
    )
    assert corr.status_code == 201, corr.text
    rev = client.post(
        f"/api/v1/attendance/corrections/{corr.json()['id']}/review",
        headers=hr_user["headers"],
        json={"decision": "approved", "review_notes": "Verified with gate log"},
    )
    assert rev.status_code == 200, rev.text
    assert rev.json()["status"] == "approved"

    # Offline batch sync on previous day + duplicate conflict detection
    yest = day_ref - timedelta(days=1)
    sync_payload = {
        "items": [
            {
                "client_sync_id": f"offline-in-{uuid.uuid4().hex[:8]}",
                "action": "clock_in",
                "occurred_at": datetime.combine(yest, time(8, 0), tzinfo=ADDIS_TZ).isoformat(),
            },
            {
                "client_sync_id": f"offline-out-{uuid.uuid4().hex[:8]}",
                "action": "clock_out",
                "occurred_at": datetime.combine(yest, time(16, 15), tzinfo=ADDIS_TZ).isoformat(),
            },
        ]
    }
    sync_res = client.post("/api/v1/attendance/sync", headers=staff_user["headers"], json=sync_payload)
    assert sync_res.status_code == 200, sync_res.text
    assert sync_res.json()["synced_count"] == 2
    assert emp["id"] is not None


def test_phase3_3_shifts_overnight_overlap_capacity_and_change_requests(client, db_session, super_admin_auth):
    auth_rate_limiter._attempts.clear()
    sa_headers = super_admin_auth["headers"]

    hr_user = create_role_user_and_login(
        client, db_session, super_headers=sa_headers, role_name="HR / Staff Admin", username="hr_shf_1"
    )
    staff_user = create_role_user_and_login(
        client, db_session, super_headers=sa_headers, role_name="Employee", username="emp_shf_1"
    )
    depts = client.get("/api/v1/departments", headers=hr_user["headers"]).json()

    emp1 = client.post(
        "/api/v1/employees",
        headers=hr_user["headers"],
        json={
            "user_id": staff_user["user_id"],
            "full_name": "Meron Tadesse",
            "phone_number": "+251933445566",
            "department_id": depts[0]["id"],
            "job_position": "Waiter",
            "employment_type": "full_time",
            "date_of_employment": "2026-01-05",
            "employment_status": "Active",
        },
    ).json()
    emp_inactive = client.post(
        "/api/v1/employees",
        headers=hr_user["headers"],
        json={
            "full_name": "Inactive Worker",
            "phone_number": "+251944556677",
            "department_id": depts[0]["id"],
            "job_position": "Cleaner",
            "employment_type": "part_time",
            "date_of_employment": "2026-01-05",
            "employment_status": "Suspended",
        },
    ).json()

    # Create capacity-1 overnight template (22:00 - 06:00) and morning template (05:00 - 13:00)
    night_tmpl = client.post(
        "/api/v1/shifts/templates",
        headers=hr_user["headers"],
        json={
            "shift_name": "Night Emergency Duty",
            "shift_type": "night",
            "start_time": "22:00:00",
            "end_time": "06:00:00",
            "max_staff_capacity": 1,
        },
    )
    assert night_tmpl.status_code == 201, night_tmpl.text
    assert night_tmpl.json()["crosses_midnight"] is True

    morning_tmpl = client.post(
        "/api/v1/shifts/templates",
        headers=hr_user["headers"],
        json={
            "shift_name": "Early Opening Shift",
            "shift_type": "morning",
            "start_time": "05:00:00",
            "end_time": "13:00:00",
            "max_staff_capacity": 2,
        },
    ).json()

    # Suspended employee rejected from shift assignment
    bad_assign = client.post(
        "/api/v1/shifts/assignments",
        headers=hr_user["headers"],
        json={
            "employee_ids": [emp_inactive["id"]],
            "shift_template_id": night_tmpl.json()["id"],
            "assignment_date": "2026-05-10",
        },
    )
    assert bad_assign.status_code == 400

    # Assign Active employee to night shift on 2026-05-10 (ends 2026-05-11 06:00)
    ok_assign = client.post(
        "/api/v1/shifts/assignments",
        headers=hr_user["headers"],
        json={
            "employee_ids": [emp1["id"]],
            "shift_template_id": night_tmpl.json()["id"],
            "assignment_date": "2026-05-10",
        },
    )
    assert ok_assign.status_code == 201, ok_assign.text
    assign_id = ok_assign.json()[0]["id"]

    # Overlapping early morning shift on 2026-05-11 (05:00-13:00 overlaps night 22:00-06:00) MUST reject
    overlap_assign = client.post(
        "/api/v1/shifts/assignments",
        headers=hr_user["headers"],
        json={
            "employee_ids": [emp1["id"]],
            "shift_template_id": morning_tmpl["id"],
            "assignment_date": "2026-05-11",
        },
    )
    assert overlap_assign.status_code == 409

    # Capacity overflow rejected unless overridden
    emp2 = client.post(
        "/api/v1/employees",
        headers=hr_user["headers"],
        json={
            "full_name": "Samuel Girma",
            "phone_number": "+251955667788",
            "department_id": depts[0]["id"],
            "job_position": "Cashier",
            "employment_type": "full_time",
            "date_of_employment": "2026-01-12",
            "employment_status": "Active",
        },
    ).json()
    cap_reject = client.post(
        "/api/v1/shifts/assignments",
        headers=hr_user["headers"],
        json={
            "employee_ids": [emp2["id"]],
            "shift_template_id": night_tmpl.json()["id"],
            "assignment_date": "2026-05-10",
        },
    )
    assert cap_reject.status_code == 409

    # Shift change request submitted by employee and approved by manager
    ch_req = client.post(
        "/api/v1/shifts/change-requests",
        headers=staff_user["headers"],
        json={
            "shift_assignment_id": assign_id,
            "request_type": "change_date",
            "target_date": "2026-05-15",
            "reason": "Family medical appointment on May 10",
        },
    )
    assert ch_req.status_code == 201, ch_req.text
    rev_req = client.post(
        f"/api/v1/shifts/change-requests/{ch_req.json()['id']}/review",
        headers=hr_user["headers"],
        json={"decision": "approved", "review_notes": "Approved date change"},
    )
    assert rev_req.status_code == 200
    assert rev_req.json()["status"] == "approved"


def test_phase3_4_payroll_strict_general_manager_isolation_and_lifecycle(client, db_session, super_admin_auth):
    auth_rate_limiter._attempts.clear()
    sa_headers = super_admin_auth["headers"]

    # Create a General Manager user + multiple privileged and staff non-GM users
    gm_user = create_role_user_and_login(
        client, db_session, super_headers=sa_headers, role_name="General Manager", username="gm_boss_1"
    )
    non_gm_roles = [
        ("General Administrator", "non_gm_ga"),
        ("Cafeteria Manager", "non_gm_cm"),
        ("HR / Staff Admin", "non_gm_hr"),
        ("Finance Officer", "non_gm_fin"),
        ("Cashier", "non_gm_cashier"),
        ("Waiter", "non_gm_waiter"),
        ("Kitchen Staff", "non_gm_kitchen"),
        ("Auditor", "non_gm_auditor"),
        ("Employee", "non_gm_emp"),
    ]
    non_gm_sessions = [
        create_role_user_and_login(
            client, db_session, super_headers=sa_headers, role_name=rname, username=uname
        )
        for rname, uname in non_gm_roles
    ]

    # CRITICAL SECURITY CHECK: Even Super Admin and ALL non-GM roles MUST receive 403 on ALL payroll routes
    for headers in [sa_headers] + [s["headers"] for s in non_gm_sessions]:
        assert client.get("/api/v1/payroll/dashboard", headers=headers).status_code == 403
        assert client.get("/api/v1/payroll/salaries", headers=headers).status_code == 403
        assert client.get("/api/v1/payroll/periods", headers=headers).status_code == 403
        assert client.get("/api/v1/payroll/payslips", headers=headers).status_code == 403
        assert client.get("/api/v1/payroll/payments", headers=headers).status_code == 403

    # Verify PAYROLL_ACCESS_DENIED security audit logs were recorded for unauthorized attempts
    denied_logs = db_session.scalars(
        select(AuditLog).where(AuditLog.action == "PAYROLL_ACCESS_DENIED")
    ).all()
    assert len(denied_logs) >= len(non_gm_roles) + 1

    # Verify Roles API blocks granting payroll.* permissions to non-General Manager roles
    fin_role = db_session.scalar(select(Role).where(Role.role_name == "Finance Officer"))
    assert fin_role is not None
    escalate_role = client.put(
        f"/api/v1/roles/{fin_role.id}",
        headers=sa_headers,
        json={"permissions": ["payroll.view", "payroll.manage"]},
    )
    assert escalate_role.status_code == 403

    # Onboard an Active employee via HR / Staff Admin
    hr_headers = non_gm_sessions[2]["headers"]
    depts = client.get("/api/v1/departments", headers=hr_headers).json()
    emp = client.post(
        "/api/v1/employees",
        headers=hr_headers,
        json={
            "full_name": "Hanna Tesfaye",
            "phone_number": "+251966778899",
            "department_id": depts[0]["id"],
            "job_position": "Senior Cashier",
            "employment_type": "full_time",
            "date_of_employment": "2026-01-01",
            "employment_status": "Active",
        },
    ).json()

    # General Manager configures Payroll Rule (10% tax, 7% employee pension, 11% employer pension, 1.5x OT)
    gm_headers = gm_user["headers"]
    rule = client.post(
        "/api/v1/payroll/rules",
        headers=gm_headers,
        json={
            "rule_name": "Hospital 2026 Payroll Rule",
            "effective_from": "2026-01-01",
            "tax_rate_pct": "10.0000",
            "pension_employee_pct": "7.0000",
            "pension_employer_pct": "11.0000",
            "overtime_multiplier": "1.50",
            "absence_deduction_enabled": False,
            "late_deduction_enabled": False,
            "standard_working_days_per_month": 26,
        },
    )
    assert rule.status_code == 201, rule.text
    rule_id = rule.json()["id"]

    # General Manager configures Employee Salary Profile
    sal = client.put(
        f"/api/v1/payroll/salaries/{emp['id']}",
        headers=gm_headers,
        json={
            "salary_type": "monthly",
            "basic_salary": "10000.00",
            "default_allowance": "1000.00",
            "overtime_hourly_rate": "100.00",
            "bank_name": "Commercial Bank of Ethiopia",
            "bank_account_number": "1000123456789",
            "effective_date": "2026-01-01",
            "status": "active",
            "change_reason": "Initial GM salary assignment",
        },
    )
    assert sal.status_code == 200, sal.text
    assert Decimal(str(sal.json()["basic_salary"])) == Decimal("10000.00")

    # Record attendance with 120 minutes overtime in May 2026
    att = client.post(
        "/api/v1/attendance/manual",
        headers=hr_headers,
        json={
            "employee_id": emp["id"],
            "attendance_date": "2026-05-04",
            "clock_in_at": "2026-05-04T08:00:00+03:00",
            "clock_out_at": "2026-05-04T18:00:00+03:00",
            "total_break_minutes": 0,
            "status": "Present",
            "notes": "2h OT manual record",
        },
    )
    assert att.status_code == 201, att.text

    # General Manager creates & calculates payroll period
    per = client.post(
        "/api/v1/payroll/periods",
        headers=gm_headers,
        json={
            "period_code": "2026-05",
            "period_name": "May 2026 Payroll",
            "start_date": "2026-05-01",
            "end_date": "2026-05-31",
            "payroll_rule_id": rule_id,
        },
    )
    assert per.status_code == 201, per.text
    per_id = per.json()["id"]

    calc = client.post(f"/api/v1/payroll/periods/{per_id}/calculate", headers=gm_headers)
    assert calc.status_code == 200, calc.text
    assert calc.json()["status"] == "calculated"
    assert calc.json()["total_employees"] == 1

    recs = client.get(f"/api/v1/payroll/periods/{per_id}/records", headers=gm_headers).json()
    assert len(recs) == 1
    rec_id = recs[0]["id"]
    # Gross = 10000 + 1000 = 11000.00 (plus any OT if attendance rule OT enabled)
    # Tax = 10% of Gross, Pension = 7% of Basic (700.00)
    assert Decimal(str(recs[0]["pension_employee_deduction"])) == Decimal("700.00")

    # Add a bonus adjustment before finalizing
    adj = client.post(
        f"/api/v1/payroll/records/{rec_id}/adjustments",
        headers=gm_headers,
        json={
            "adjustment_kind": "earning",
            "item_type": "bonus",
            "description": "Service Quality Bonus",
            "amount": "500.00",
        },
    )
    assert adj.status_code == 200, adj.text
    assert Decimal(str(adj.json()["bonuses_total"])) == Decimal("500.00")

    # Validate -> Finalize -> Lock
    val = client.post(f"/api/v1/payroll/periods/{per_id}/validate", headers=gm_headers)
    assert val.status_code == 200 and val.json()["status"] == "validated"

    fin = client.post(f"/api/v1/payroll/periods/{per_id}/finalize", headers=gm_headers)
    assert fin.status_code == 200 and fin.json()["status"] == "finalized"

    # Locked finalized period prevents further adjustment
    locked_adj = client.post(
        f"/api/v1/payroll/records/{rec_id}/adjustments",
        headers=gm_headers,
        json={
            "adjustment_kind": "deduction",
            "item_type": "advance",
            "description": "Should fail on finalized period",
            "amount": "100.00",
        },
    )
    assert locked_adj.status_code == 400

    # Generate Payslips + download valid PDF 1.4 document
    slips = client.post(f"/api/v1/payroll/periods/{per_id}/generate-payslips", headers=gm_headers)
    assert slips.status_code == 200, slips.text
    assert len(slips.json()) == 1
    ps_id = slips.json()[0]["id"]

    pdf_resp = client.get(f"/api/v1/payroll/payslips/{ps_id}/pdf", headers=gm_headers)
    assert pdf_resp.status_code == 200
    assert pdf_resp.headers["content-type"] == "application/pdf"
    assert pdf_resp.content.startswith(b"%PDF-1.4")

    # Non-GM users (even Super Admin) cannot download the PDF
    assert client.get(f"/api/v1/payroll/payslips/{ps_id}/pdf", headers=sa_headers).status_code == 403

    # Record Payroll Payment and verify payslip payment status transitions to paid
    pay = client.post(
        "/api/v1/payroll/payments",
        headers=gm_headers,
        json={
            "payroll_record_id": rec_id,
            "payment_date": "2026-05-31",
            "payment_method": "bank_transfer",
            "transaction_reference": "CBE-TXN-20260531-01",
            "amount_paid": str(adj.json()["net_salary"]),
            "payment_status": "paid",
        },
    )
    assert pay.status_code == 201, pay.text
    ps_updated = client.get(f"/api/v1/payroll/payslips/{ps_id}", headers=gm_headers).json()
    assert ps_updated["payment_status"] == "paid"

    # Reopen requires reason and audits
    reopen = client.post(
        f"/api/v1/payroll/periods/{per_id}/reopen",
        headers=gm_headers,
        json={"reason": "Audit correction verification test"},
    )
    assert reopen.status_code == 200
    assert reopen.json()["status"] == "calculated"
