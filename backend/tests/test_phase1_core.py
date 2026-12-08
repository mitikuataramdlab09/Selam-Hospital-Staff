from sqlalchemy import select
from tests.conftest import create_role_user_and_login

from app.models.audit import AuditLog
from app.services.bootstrap import create_first_super_admin


def test_health_endpoint(client):
    resp = client.get("/api/v1/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "healthy"
    assert body["database"] == "connected"
    assert body["currency"] == "ETB"
    assert body["timezone"] == "Africa/Addis_Ababa"


def test_super_admin_bootstrap_and_lock(db_session):
    admin = create_first_super_admin(
        db_session,
        full_name="Initial Super Admin",
        username="root_admin",
        password="StrongPassword!123",
    )
    assert admin.is_super_admin is True
    assert admin.password_hash.startswith("$argon2")

    # Second bootstrap must be rejected
    try:
        create_first_super_admin(
            db_session,
            full_name="Second Admin",
            username="second_admin",
            password="StrongPassword!123",
        )
        assert False, "Expected ValueError when bootstrapping second Super Admin"
    except ValueError:
        pass


def test_auth_login_refresh_rotation_logout_and_password_change(client, db_session, super_admin_auth):
    # Invalid password rejected
    bad = client.post(
        "/api/v1/auth/login",
        json={"username": "superadmin_test", "password": "WrongPassword!1"},
    )
    assert bad.status_code == 401

    # Refresh token rotation works
    refresh_1 = super_admin_auth["refresh_token"]
    rot = client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_1})
    assert rot.status_code == 200
    new_access = rot.json()["access_token"]
    refresh_2 = rot.json()["refresh_token"]
    assert refresh_2 != refresh_1

    # Reusing already-rotated refresh_1 must fail and revoke token family
    reuse = client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_1})
    assert reuse.status_code == 401

    # Password change revokes active tokens and requires new password
    cp = client.post(
        "/api/v1/auth/change-password",
        headers={"Authorization": f"Bearer {new_access}"},
        json={
            "current_password": super_admin_auth["password"],
            "new_password": "UpdatedAdmin!2026",
        },
    )
    assert cp.status_code == 200

    relogin = client.post(
        "/api/v1/auth/login",
        json={"username": "superadmin_test", "password": "UpdatedAdmin!2026"},
    )
    assert relogin.status_code == 200

    # Logout revokes refresh token
    out = client.post(
        "/api/v1/auth/logout",
        headers={"Authorization": f"Bearer {relogin.json()['access_token']}"},
        json={"refresh_token": relogin.json()["refresh_token"]},
    )
    assert out.status_code == 200
    after_logout = client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": relogin.json()["refresh_token"]},
    )
    assert after_logout.status_code == 401


def test_inactive_user_rejected_and_rbac_enforced(client, db_session, super_admin_auth):
    cashier = create_role_user_and_login(
        client,
        db_session,
        super_headers=super_admin_auth["headers"],
        role_name="Cashier",
        username="cashier_one",
    )

    # Cashier cannot update organization profile
    denied = client.put(
        "/api/v1/organization/profile",
        headers=cashier["headers"],
        json={
            "organization_name": "Unauthorized Org",
            "cafeteria_name": "Unauthorized Cafe",
            "hospital_name": "Unauthorized Hospital",
        },
    )
    assert denied.status_code == 403

    # Verify ACCESS_DENIED audit log was recorded
    denied_log = db_session.scalar(
        select(AuditLog).where(AuditLog.action == "ACCESS_DENIED").order_by(AuditLog.created_at.desc())
    )
    assert denied_log is not None

    # Deactivate cashier
    deact = client.patch(
        f"/api/v1/users/{cashier['user_id']}/status",
        headers=super_admin_auth["headers"],
        json={"is_active": False},
    )
    assert deact.status_code == 200
    assert deact.json()["is_active"] is False

    # Inactive cashier cannot log in or use existing token
    login_blocked = client.post(
        "/api/v1/auth/login",
        json={"username": "cashier_one", "password": "StaffPass!2026"},
    )
    assert login_blocked.status_code == 403
    me_blocked = client.get("/api/v1/auth/me", headers=cashier["headers"])
    assert me_blocked.status_code == 403


def test_organization_profile_initially_empty_update_and_logo_upload(client, db_session, super_admin_auth):
    # Initially empty identity fields
    initial = client.get("/api/v1/organization/profile", headers=super_admin_auth["headers"])
    assert initial.status_code == 200
    assert initial.json()["organization_name"] is None
    assert initial.json()["is_configured"] is False
    assert initial.json()["currency_code"] == "ETB"
    assert initial.json()["timezone"] == "Africa/Addis_Ababa"

    # Invalid opening_hours rejected
    bad_time = client.put(
        "/api/v1/organization/profile",
        headers=super_admin_auth["headers"],
        json={
            "organization_name": "Selam Primary Hospital",
            "cafeteria_name": "Selam Staff & Patient Cafeteria",
            "hospital_name": "Selam Primary Hospital",
            "opening_hours": "99:99",
        },
    )
    assert bad_time.status_code == 422

    # Valid update persists and creates audit log
    upd = client.put(
        "/api/v1/organization/profile",
        headers=super_admin_auth["headers"],
        json={
            "organization_name": "Selam Primary Hospital",
            "cafeteria_name": "Selam Cafeteria",
            "hospital_name": "Selam Primary Hospital",
            "city": "Dilla",
            "region": "South Ethiopia",
            "country": "Ethiopia",
            "opening_hours": "06:30",
            "closing_hours": "21:00",
            "currency_code": "ETB",
            "timezone": "Africa/Addis_Ababa",
            "default_language": "English",
        },
    )
    assert upd.status_code == 200
    assert upd.json()["is_configured"] is True
    assert upd.json()["city"] == "Dilla"

    # Invalid file rejected by magic-byte validation
    bad_logo = client.post(
        "/api/v1/organization/logo",
        headers=super_admin_auth["headers"],
        files={"file": ("evil.png", b"not-a-real-png-payload", "image/png")},
    )
    assert bad_logo.status_code == 400

    # Valid minimal 1x1 PNG accepted
    valid_png = (
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
        b"\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\nIDATx\x9cc\x00\x01\x00"
        b"\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
    )
    ok_logo = client.post(
        "/api/v1/organization/logo",
        headers=super_admin_auth["headers"],
        files={"file": ("logo.png", valid_png, "image/png")},
    )
    assert ok_logo.status_code == 200
    logo_url = ok_logo.json()["logo_url"]
    assert logo_url.startswith("/api/v1/organization/logo/logo_")

    fetched_logo = client.get(logo_url)
    assert fetched_logo.status_code == 200
