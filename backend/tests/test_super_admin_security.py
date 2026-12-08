from sqlalchemy import select

from app.core.security import auth_rate_limiter
from app.models.audit import AuditLog
from app.models.user import RefreshToken, User
from tests.conftest import create_role_user_and_login


def _setup_payload(
    *,
    username: str = "superadmin_root",
    password: str = "84920317",
    confirm_password: str = "84920317",
) -> dict:
    return {
        "full_name": "Selam Primary Super Admin",
        "username": username,
        "password": password,
        "confirm_password": confirm_password,
    }


def test_health_and_bootstrap_status_before_and_after_setup(client):
    h1 = client.get("/api/v1/health")
    assert h1.status_code == 200
    body1 = h1.json()
    assert body1["api"] == "online"
    assert body1["database"] == "connected"
    assert body1["super_admin_initialized"] is False

    res = client.post("/api/v1/auth/super-admin/setup", json=_setup_payload())
    assert res.status_code == 201, res.text

    h2 = client.get("/api/v1/health")
    assert h2.status_code == 200
    assert h2.json()["super_admin_initialized"] is True


def test_first_super_admin_setup_succeeds_with_8_digit_pin(client, db_session):
    res = client.post("/api/v1/auth/super-admin/setup", json=_setup_payload(password="73918264", confirm_password="73918264"))
    assert res.status_code == 201, res.text
    data = res.json()
    assert data["is_super_admin"] is True
    assert data["username"] == "superadmin_root"

    user = db_session.scalar(select(User).where(User.username == "superadmin_root"))
    assert user is not None
    # Argon2id hash verified, never plaintext
    assert user.password_hash.startswith("$argon2id$")
    assert "73918264" not in user.password_hash

    # Plaintext password must never appear in audit logs
    logs = db_session.scalars(select(AuditLog)).all()
    for log in logs:
        assert "73918264" not in (log.description or "")
        assert "73918264" not in str(log.after_values or "")


def test_setup_rejects_7_digit_pin(client):
    res = client.post("/api/v1/auth/super-admin/setup", json=_setup_payload(password="1234567", confirm_password="1234567"))
    assert res.status_code == 422


def test_setup_rejects_9_digit_pin(client):
    res = client.post("/api/v1/auth/super-admin/setup", json=_setup_payload(password="123456789", confirm_password="123456789"))
    assert res.status_code == 422


def test_setup_rejects_letters_and_symbols(client):
    for bad_pin in ("1234abcd", "1234-567", "1234 567", "Abcd1234"):
        res = client.post(
            "/api/v1/auth/super-admin/setup",
            json=_setup_payload(password=bad_pin, confirm_password=bad_pin),
        )
        assert res.status_code == 422


def test_setup_rejects_mismatched_confirmation(client):
    res = client.post(
        "/api/v1/auth/super-admin/setup",
        json=_setup_payload(password="84920317", confirm_password="84920318"),
    )
    assert res.status_code == 400


def test_duplicate_super_admin_registration_blocked_and_audited(client, db_session):
    r1 = client.post("/api/v1/auth/super-admin/setup", json=_setup_payload())
    assert r1.status_code == 201

    r2 = client.post(
        "/api/v1/auth/super-admin/setup",
        json=_setup_payload(username="second_super", password="11223344", confirm_password="11223344"),
    )
    assert r2.status_code == 403

    blocked_log = db_session.scalar(
        select(AuditLog).where(AuditLog.action == "SUPER_ADMIN_SETUP_BLOCKED")
    )
    assert blocked_log is not None


def test_super_admin_portal_login_and_staff_portal_separation(client):
    r1 = client.post("/api/v1/auth/super-admin/setup", json=_setup_payload(password="48291035", confirm_password="48291035"))
    assert r1.status_code == 201

    # Super Admin rejected on staff-only portal
    staff_attempt = client.post(
        "/api/v1/auth/login",
        json={"username": "superadmin_root", "password": "48291035", "portal": "staff"},
    )
    assert staff_attempt.status_code == 403

    # Super Admin succeeds on dedicated Super Admin portal
    sa_login = client.post(
        "/api/v1/auth/super-admin/login",
        json={"username": "superadmin_root", "password": "48291035", "portal": "super_admin"},
    )
    assert sa_login.status_code == 200
    sa_body = sa_login.json()
    assert sa_body["user"]["is_super_admin"] is True


def test_general_admin_cashier_waiter_blocked_from_super_admin_portal_and_routes(client, db_session):
    client.post("/api/v1/auth/super-admin/setup", json=_setup_payload(password="48291035", confirm_password="48291035"))
    sa_login = client.post(
        "/api/v1/auth/super-admin/login",
        json={"username": "superadmin_root", "password": "48291035", "portal": "super_admin"},
    ).json()
    sa_headers = {"Authorization": f"Bearer {sa_login['access_token']}"}

    for role_name, uname in [
        ("General Admin", "genadmin_u"),
        ("Cashier", "cashier_u"),
        ("Waiter", "waiter_u"),
    ]:
        staff = create_role_user_and_login(
            client,
            db_session,
            super_headers=sa_headers,
            role_name=role_name,
            username=uname,
        )
        # Blocked from Super Admin Login Portal
        portal_resp = client.post(
            "/api/v1/auth/super-admin/login",
            json={"username": uname, "password": "StaffPass!2026", "portal": "super_admin"},
        )
        assert portal_resp.status_code == 403

        # Blocked from Super Admin Overview & PIN Change routes
        ov = client.get("/api/v1/auth/super-admin/overview", headers=staff["headers"])
        assert ov.status_code == 403
        pin_chg = client.post(
            "/api/v1/auth/super-admin/change-password",
            headers=staff["headers"],
            json={"current_password": "StaffPass!2026", "new_password": "99887766", "confirm_password": "99887766"},
        )
        assert pin_chg.status_code == 403

    # Super Admin succeeds on overview
    sa_ov = client.get("/api/v1/auth/super-admin/overview", headers=sa_headers)
    assert sa_ov.status_code == 200
    assert sa_ov.json()["super_admin_username"] == "superadmin_root"


def test_super_admin_pin_change_validation_and_session_revocation(client, db_session):
    client.post("/api/v1/auth/super-admin/setup", json=_setup_payload(password="10293847", confirm_password="10293847"))
    login_data = client.post(
        "/api/v1/auth/super-admin/login",
        json={"username": "superadmin_root", "password": "10293847", "portal": "super_admin"},
    ).json()
    headers = {"Authorization": f"Bearer {login_data['access_token']}"}
    old_refresh = login_data["refresh_token"]

    # Invalid PIN formats rejected
    for bad in ("1234567", "123456789", "1234abcd"):
        bad_res = client.post(
            "/api/v1/auth/super-admin/change-password",
            headers=headers,
            json={"current_password": "10293847", "new_password": bad, "confirm_password": bad},
        )
        assert bad_res.status_code == 422

    # Valid 8-digit PIN change succeeds and revokes prior refresh tokens
    ok_res = client.post(
        "/api/v1/auth/super-admin/change-password",
        headers=headers,
        json={"current_password": "10293847", "new_password": "56473829", "confirm_password": "56473829"},
    )
    assert ok_res.status_code == 200

    # Prior refresh token must now be rejected
    refresh_attempt = client.post("/api/v1/auth/refresh", json={"refresh_token": old_refresh})
    assert refresh_attempt.status_code == 401

    revoked_rows = db_session.scalars(select(RefreshToken).where(RefreshToken.revoked_at.is_not(None))).all()
    assert len(revoked_rows) >= 1

    # Can sign in with new 8-digit PIN
    new_login = client.post(
        "/api/v1/auth/super-admin/login",
        json={"username": "superadmin_root", "password": "56473829", "portal": "super_admin"},
    )
    assert new_login.status_code == 200


def test_account_lockout_and_rate_limit_on_repeated_failed_logins(client, db_session):
    auth_rate_limiter._attempts.clear()
    client.post("/api/v1/auth/super-admin/setup", json=_setup_payload(password="24681357", confirm_password="24681357"))

    for _ in range(5):
        r = client.post(
            "/api/v1/auth/super-admin/login",
            json={"username": "superadmin_root", "password": "00000000", "portal": "super_admin"},
        )
        assert r.status_code == 401

    # 6th attempt must be blocked (locked account or sliding-window rate limiter -> 429)
    blocked = client.post(
        "/api/v1/auth/super-admin/login",
        json={"username": "superadmin_root", "password": "24681357", "portal": "super_admin"},
    )
    assert blocked.status_code == 429

    lock_log = db_session.scalar(select(AuditLog).where(AuditLog.action == "ACCOUNT_LOCKED"))
    assert lock_log is not None


def test_strong_password_first_admin_setup_and_deactivation_never_reopens_setup(client, db_session):
    auth_rate_limiter._attempts.clear()

    # Reject extra privilege-escalation fields on first-admin setup
    esc = client.post(
        "/api/v1/auth/super-admin/setup",
        json={
            "full_name": "Root Admin",
            "username": "root_admin_1",
            "password": "SelamFirst!2026",
            "confirm_password": "SelamFirst!2026",
            "role_id": "00000000-0000-0000-0000-000000000000",
        },
    )
    assert esc.status_code == 422

    # Strong password succeeds for initial Super Admin creation
    res = client.post(
        "/api/v1/auth/super-admin/setup",
        json={
            "full_name": "Root Admin",
            "username": "root_admin_1",
            "password": "SelamFirst!2026",
            "confirm_password": "SelamFirst!2026",
        },
    )
    assert res.status_code == 201, res.text
    assert res.json()["is_super_admin"] is True

    sa_user = db_session.scalar(select(User).where(User.username == "root_admin_1"))
    assert sa_user is not None
    assert sa_user.is_initial_super_admin is True
    assert sa_user.password_hash.startswith("$argon2id$")

    # Bootstrap status and health permanently show initialized
    bs = client.get("/api/v1/auth/bootstrap-status")
    assert bs.status_code == 200
    assert bs.json()["super_admin_initialized"] is True
    assert bs.json()["setup_open"] is False

    # Even if an existing Super Admin account is deactivated, first-admin setup must NEVER reopen
    sa_user.is_active = False
    db_session.commit()

    bs_after = client.get("/api/v1/auth/bootstrap-status")
    assert bs_after.status_code == 200
    assert bs_after.json()["super_admin_initialized"] is True
    assert bs_after.json()["setup_open"] is False

    health_after = client.get("/api/v1/health")
    assert health_after.status_code == 200
    assert health_after.json()["super_admin_initialized"] is True

    reopen_attempt = client.post(
        "/api/v1/auth/super-admin/setup",
        json={
            "full_name": "Second Root",
            "username": "second_root",
            "password": "SelamSecond!2026",
            "confirm_password": "SelamSecond!2026",
        },
    )
    assert reopen_attempt.status_code == 403


def test_httponly_cookie_session_persistence_csrf_and_logout_revocation(client):
    auth_rate_limiter._attempts.clear()
    setup_res = client.post(
        "/api/v1/auth/super-admin/setup",
        json=_setup_payload(
            username="cookie_super_admin",
            password="SelamCookie!2026",
            confirm_password="SelamCookie!2026",
        ),
    )
    assert setup_res.status_code == 201

    login_res = client.post(
        "/api/v1/auth/super-admin/login",
        json={
            "username": "cookie_super_admin",
            "password": "SelamCookie!2026",
            "portal": "super_admin",
            "remember_me": True,
        },
    )
    assert login_res.status_code == 200
    set_cookie_header = login_res.headers.get("set-cookie", "")
    assert "selam_refresh_token=" in set_cookie_header
    assert "httponly" in set_cookie_header.lower()

    # Cookie refresh without CSRF header or Origin must be rejected
    csrf_fail = client.post("/api/v1/auth/refresh", json={})
    assert csrf_fail.status_code == 403

    # Cookie refresh with X-Requested-With succeeds and rotates tokens
    refresh_ok = client.post(
        "/api/v1/auth/refresh",
        json={},
        headers={"X-Requested-With": "XMLHttpRequest"},
    )
    assert refresh_ok.status_code == 200, refresh_ok.text
    refreshed_body = refresh_ok.json()
    assert refreshed_body["user"]["username"] == "cookie_super_admin"
    assert refreshed_body["user"]["is_super_admin"] is True

    # Logout revokes session and clears HttpOnly cookie
    logout_res = client.post(
        "/api/v1/auth/logout",
        json={},
        headers={
            "Authorization": f"Bearer {refreshed_body['access_token']}",
            "X-Requested-With": "XMLHttpRequest",
        },
    )
    assert logout_res.status_code == 200
    assert "selam_refresh_token=" in logout_res.headers.get("set-cookie", "")

    # Subsequent refresh after logout fails cleanly
    after_logout = client.post(
        "/api/v1/auth/refresh",
        json={},
        headers={"X-Requested-With": "XMLHttpRequest"},
    )
    assert after_logout.status_code == 401


