from sqlalchemy import select

from app.core.security import auth_rate_limiter
from app.models.audit import AuditLog
from app.models.rbac import Role
from app.models.user import RefreshToken, User
from app.models.workforce import Department, Employee
from tests.conftest import create_role_user_and_login


def test_public_registration_disabled_and_unauth_users_rejected(client):
    auth_rate_limiter._attempts.clear()

    reg = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Public Attempt",
            "username": "public.attempt",
            "password": "TempUser!2026",
            "confirm_password": "TempUser!2026",
        },
    )
    assert reg.status_code == 403

    assert client.get("/api/v1/users").status_code == 401
    assert client.post("/api/v1/users", json={}).status_code == 401


def test_non_super_admin_users_blocked_from_user_management(client, db_session, super_admin_auth):
    auth_rate_limiter._attempts.clear()
    sa_headers = super_admin_auth["headers"]

    for role_name, uname in [
        ("General Administrator", "gen_admin_um"),
        ("General Manager", "gen_mgr_um"),
        ("Cafeteria Manager", "cafe_mgr_um"),
        ("Cashier", "cashier_um"),
        ("Employee", "emp_um"),
    ]:
        staff = create_role_user_and_login(
            client,
            db_session,
            super_headers=sa_headers,
            role_name=role_name,
            username=uname,
        )
        assert client.get("/api/v1/users", headers=staff["headers"]).status_code == 403
        assert client.post("/api/v1/users", headers=staff["headers"], json={}).status_code == 403
        assert (
            client.patch(
                f"/api/v1/users/{staff['user_id']}/status",
                headers=staff["headers"],
                json={"is_active": False},
            ).status_code
            == 403
        )
        assert (
            client.post(
                f"/api/v1/users/{staff['user_id']}/reset-password",
                headers=staff["headers"],
                json={
                    "temporary_password": "ResetTemp!2026",
                    "confirm_temporary_password": "ResetTemp!2026",
                },
            ).status_code
            == 403
        )


def test_super_admin_creates_employee_and_enforces_first_login_password_change(
    client, db_session, super_admin_auth
):
    auth_rate_limiter._attempts.clear()
    sa_headers = super_admin_auth["headers"]

    cashier_role = db_session.scalar(select(Role).where(Role.role_name == "Cashier"))
    super_role = db_session.scalar(select(Role).where(Role.role_name == "Super Admin"))
    dept = db_session.scalar(select(Department).where(Department.department_code == "DEPT-CSH"))
    assert cashier_role is not None
    assert super_role is not None
    assert dept is not None

    # 1. Super Admin creates employee account with temporary password & department/position
    create_res = client.post(
        "/api/v1/users",
        headers=sa_headers,
        json={
            "full_name": "Tigist Bekele",
            "username": "tigist.b",
            "department_id": str(dept.id),
            "position": "Senior Cashier",
            "role_id": str(cashier_role.id),
            "password": "TempCashier!2026",
            "confirm_password": "TempCashier!2026",
            "phone_number": "+251911223344",
            "email": "tigist.b@selamhospital.org",
            "employee_code": "EMP-9001",
            "is_active": True,
            "must_change_password": True,
        },
    )
    assert create_res.status_code == 201, create_res.text
    body = create_res.json()
    assert body["username"] == "tigist.b"
    assert body["department_name"] == dept.department_name
    assert body["position"] == "Senior Cashier"
    assert body["employee_code"] == "EMP-9001"
    assert body["must_change_password"] is True
    assert body["is_super_admin"] is False

    # Verify Argon2id hash & linked operational Employee record (zero salary data)
    user_row = db_session.scalar(select(User).where(User.username == "tigist.b"))
    assert user_row is not None
    assert user_row.password_hash.startswith("$argon2id$")
    assert "TempCashier!2026" not in user_row.password_hash
    emp_row = db_session.scalar(select(Employee).where(Employee.user_id == user_row.id))
    assert emp_row is not None
    assert emp_row.employee_code == "EMP-9001"

    # 2. Duplicate username returns 409 Conflict
    dup_res = client.post(
        "/api/v1/users",
        headers=sa_headers,
        json={
            "full_name": "Duplicate Tigist",
            "username": "tigist.b",
            "department_id": str(dept.id),
            "position": "Cashier",
            "role_id": str(cashier_role.id),
            "password": "TempCashier!2026",
            "confirm_password": "TempCashier!2026",
        },
    )
    assert dup_res.status_code == 409
    assert dup_res.json()["detail"] == "Username already exists."

    # 3. Privilege escalation via /users (Super Admin role or extra fields) rejected
    esc_extra = client.post(
        "/api/v1/users",
        headers=sa_headers,
        json={
            "full_name": "Extra Escalate",
            "username": "esc.extra",
            "role_id": str(cashier_role.id),
            "password": "TempCashier!2026",
            "confirm_password": "TempCashier!2026",
            "is_super_admin": True,
        },
    )
    assert esc_extra.status_code == 422

    esc_role = client.post(
        "/api/v1/users",
        headers=sa_headers,
        json={
            "full_name": "Role Escalate",
            "username": "esc.role",
            "role_id": str(super_role.id),
            "password": "TempCashier!2026",
            "confirm_password": "TempCashier!2026",
        },
    )
    assert esc_role.status_code == 403

    # 4. First login with temporary password -> must_change_password=True -> blocks protected routes
    first_login = client.post(
        "/api/v1/auth/login",
        json={"username": "tigist.b", "password": "TempCashier!2026", "portal": "staff"},
    )
    assert first_login.status_code == 200
    assert first_login.json()["user"]["must_change_password"] is True
    temp_headers = {"Authorization": f"Bearer {first_login.json()['access_token']}"}
    temp_refresh = first_login.json()["refresh_token"]

    assert client.get("/api/v1/dashboard/summary", headers=temp_headers).status_code == 403

    # 5. Employee sets personal password -> clears must_change_password & revokes prior tokens
    chg = client.post(
        "/api/v1/auth/change-password",
        headers=temp_headers,
        json={
            "current_password": "TempCashier!2026",
            "new_password": "TigistPersonal!2026",
            "confirm_password": "TigistPersonal!2026",
        },
    )
    assert chg.status_code == 200
    assert chg.json()["message"] == "Password changed successfully."

    # Prior refresh token revoked, old temporary password no longer valid
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": temp_refresh}).status_code == 401
    assert (
        client.post(
            "/api/v1/auth/login",
            json={"username": "tigist.b", "password": "TempCashier!2026", "portal": "staff"},
        ).status_code
        == 401
    )

    # New password works and grants normal operational access
    clean_login = client.post(
        "/api/v1/auth/login",
        json={"username": "tigist.b", "password": "TigistPersonal!2026", "portal": "staff"},
    )
    assert clean_login.status_code == 200
    assert clean_login.json()["user"]["must_change_password"] is False
    assert clean_login.json()["user"]["last_password_change_at"] is not None
    clean_headers = {"Authorization": f"Bearer {clean_login.json()['access_token']}"}
    clean_refresh = clean_login.json()["refresh_token"]
    assert client.get("/api/v1/dashboard/summary", headers=clean_headers).status_code == 200

    # 6. Super Admin resets temporary password -> forces must_change_password=True again
    reset_res = client.post(
        f"/api/v1/users/{user_row.id}/reset-password",
        headers=sa_headers,
        json={
            "temporary_password": "ResetTemp!2026",
            "confirm_temporary_password": "ResetTemp!2026",
            "revoke_sessions": True,
        },
    )
    assert reset_res.status_code == 200
    assert reset_res.json()["must_change_password"] is True
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": clean_refresh}).status_code == 401

    # 7. Deactivate account -> blocks login & preserves records; Reactivate -> restores login
    deact = client.patch(
        f"/api/v1/users/{user_row.id}/status",
        headers=sa_headers,
        json={"is_active": False},
    )
    assert deact.status_code == 200
    assert deact.json()["is_active"] is False
    assert (
        client.post(
            "/api/v1/auth/login",
            json={"username": "tigist.b", "password": "ResetTemp!2026", "portal": "staff"},
        ).status_code
        == 403
    )
    assert db_session.scalar(select(Employee).where(Employee.user_id == user_row.id)) is not None

    react = client.patch(
        f"/api/v1/users/{user_row.id}/status",
        headers=sa_headers,
        json={"is_active": True},
    )
    assert react.status_code == 200
    assert (
        client.post(
            "/api/v1/auth/login",
            json={"username": "tigist.b", "password": "ResetTemp!2026", "portal": "staff"},
        ).status_code
        == 200
    )

    # 8. Super Admin still blocked from General-Manager-only payroll routes
    assert client.get("/api/v1/payroll/periods", headers=sa_headers).status_code == 403

    # 9. Audit logs never store plaintext passwords
    logs = db_session.scalars(select(AuditLog)).all()
    for log in logs:
        desc = log.description or ""
        assert "TempCashier!2026" not in desc
        assert "TigistPersonal!2026" not in desc
        assert "ResetTemp!2026" not in desc
