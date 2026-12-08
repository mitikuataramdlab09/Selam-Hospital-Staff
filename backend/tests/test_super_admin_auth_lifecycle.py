from datetime import timedelta
from sqlalchemy import select

from app.core.security import auth_rate_limiter, utc_now
from app.models.audit import AuditLog
from app.models.user import SuperAdminInvitation, User
from tests.conftest import create_role_user_and_login


def _create_initial_super_admin(client):
    resp = client.post(
        "/api/v1/auth/super-admin/setup",
        json={
            "full_name": "Primary Super Admin",
            "username": "root_super",
            "password": "84920317",
            "confirm_password": "84920317",
        },
    )
    assert resp.status_code == 201, resp.text
    login = client.post(
        "/api/v1/auth/super-admin/login",
        json={"username": "root_super", "password": "84920317", "portal": "super_admin"},
    )
    assert login.status_code == 200, login.text
    data = login.json()
    return {
        "headers": {"Authorization": f"Bearer {data['access_token']}"},
        "refresh_token": data["refresh_token"],
        "user": data["user"],
    }


def test_invitation_creation_requires_super_admin_and_rejects_staff(client, db_session):
    auth_rate_limiter._attempts.clear()
    sa = _create_initial_super_admin(client)

    staff = create_role_user_and_login(
        client,
        db_session,
        super_headers=sa["headers"],
        role_name="General Administrator",
        username="gen_admin_inv",
    )

    denied = client.post(
        "/api/v1/auth/super-admin/invitations",
        headers=staff["headers"],
        json={"expires_in_hours": 12},
    )
    assert denied.status_code == 403

    created = client.post(
        "/api/v1/auth/super-admin/invitations",
        headers=sa["headers"],
        json={"intended_username": "second_super", "expires_in_hours": 24},
    )
    assert created.status_code == 201, created.text
    assert created.json()["invitation_code"].startswith("SELAM-SA-")


def test_super_admin_register_enforces_single_use_expiry_and_forced_password_change(client, db_session):
    auth_rate_limiter._attempts.clear()
    sa = _create_initial_super_admin(client)

    # Expired invitation is rejected
    expired_inv = client.post(
        "/api/v1/auth/super-admin/invitations",
        headers=sa["headers"],
        json={"expires_in_hours": 1},
    ).json()
    inv_row = db_session.scalar(select(SuperAdminInvitation).where(SuperAdminInvitation.id == expired_inv["id"]))
    inv_row.expires_at = utc_now() - timedelta(minutes=5)
    db_session.commit()

    exp_res = client.post(
        "/api/v1/auth/super-admin/register",
        json={
            "full_name": "Late Super",
            "username": "late_super",
            "temporary_password": "TempPass!2026",
            "confirm_temporary_password": "TempPass!2026",
            "invitation_code": expired_inv["invitation_code"],
        },
    )
    assert exp_res.status_code == 403

    # Valid invitation succeeds and marks must_change_password=True
    valid_inv = client.post(
        "/api/v1/auth/super-admin/invitations",
        headers=sa["headers"],
        json={"intended_username": "invited_super", "expires_in_hours": 24},
    ).json()
    reg_res = client.post(
        "/api/v1/auth/super-admin/register",
        json={
            "full_name": "Invited Super Admin",
            "username": "invited_super",
            "temporary_password": "TempPass!2026",
            "confirm_temporary_password": "TempPass!2026",
            "invitation_code": valid_inv["invitation_code"],
        },
    )
    assert reg_res.status_code == 201, reg_res.text
    assert reg_res.json()["must_change_password"] is True
    assert reg_res.json()["is_super_admin"] is True

    # Reuse of same invitation code is rejected
    reuse_res = client.post(
        "/api/v1/auth/super-admin/register",
        json={
            "full_name": "Replay Super",
            "username": "replay_super",
            "temporary_password": "TempPass!2026",
            "confirm_temporary_password": "TempPass!2026",
            "invitation_code": valid_inv["invitation_code"],
        },
    )
    assert reuse_res.status_code == 403

    # Temporary password logs in, but protected routes are blocked until password is changed
    temp_login = client.post(
        "/api/v1/auth/super-admin/login",
        json={"username": "invited_super", "password": "TempPass!2026", "portal": "super_admin"},
    )
    assert temp_login.status_code == 200
    temp_headers = {"Authorization": f"Bearer {temp_login.json()['access_token']}"}
    assert temp_login.json()["user"]["must_change_password"] is True

    blocked_ov = client.get("/api/v1/auth/super-admin/overview", headers=temp_headers)
    assert blocked_ov.status_code == 403

    # Change password succeeds and clears must_change_password
    chg = client.post(
        "/api/v1/auth/change-password",
        headers=temp_headers,
        json={
            "current_password": "TempPass!2026",
            "new_password": "NewStrong!2026Pass",
            "confirm_password": "NewStrong!2026Pass",
        },
    )
    assert chg.status_code == 200, chg.text

    # Old temporary password no longer works
    old_try = client.post(
        "/api/v1/auth/super-admin/login",
        json={"username": "invited_super", "password": "TempPass!2026", "portal": "super_admin"},
    )
    assert old_try.status_code == 401

    # New password logs in cleanly and grants access
    new_login = client.post(
        "/api/v1/auth/super-admin/login",
        json={"username": "invited_super", "password": "NewStrong!2026Pass", "portal": "super_admin"},
    )
    assert new_login.status_code == 200
    new_headers = {"Authorization": f"Bearer {new_login.json()['access_token']}"}
    assert new_login.json()["user"]["must_change_password"] is False
    assert client.get("/api/v1/auth/super-admin/overview", headers=new_headers).status_code == 200


def test_password_recovery_non_enumerating_and_super_admin_authorized(client, db_session):
    auth_rate_limiter._attempts.clear()
    sa = _create_initial_super_admin(client)
    staff = create_role_user_and_login(
        client,
        db_session,
        super_headers=sa["headers"],
        role_name="Cashier",
        username="cashier_rec",
    )

    # Non-existent and existent usernames return identical 200 non-enumerating responses
    r_missing = client.post("/api/v1/auth/password-recovery/request", json={"username": "does_not_exist"})
    r_real = client.post("/api/v1/auth/password-recovery/request", json={"username": "cashier_rec"})
    assert r_missing.status_code == 200
    assert r_real.status_code == 200
    assert r_missing.json()["message"] == r_real.json()["message"]

    # Staff cannot authorize recovery requests
    reqs = client.get("/api/v1/auth/password-recovery/requests", headers=sa["headers"]).json()
    assert len(reqs) == 1
    req_id = reqs[0]["id"]
    assert client.post(f"/api/v1/auth/password-recovery/{req_id}/authorize", headers=staff["headers"]).status_code == 403

    # Super Admin authorizes and user resets password with code
    auth_rec = client.post(f"/api/v1/auth/password-recovery/{req_id}/authorize", headers=sa["headers"])
    assert auth_rec.status_code == 200
    code = auth_rec.json()["recovery_code"]

    conf = client.post(
        "/api/v1/auth/password-recovery/confirm",
        json={
            "username": "cashier_rec",
            "recovery_code": code,
            "new_password": "Recovered!2026Pass",
            "confirm_password": "Recovered!2026Pass",
        },
    )
    assert conf.status_code == 200, conf.text

    # Old refresh token revoked
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": staff["refresh_token"]}).status_code == 401


def test_logout_revokes_session_and_diagnostics_and_license_are_super_admin_only(client, db_session):
    auth_rate_limiter._attempts.clear()
    sa = _create_initial_super_admin(client)
    staff = create_role_user_and_login(
        client,
        db_session,
        super_headers=sa["headers"],
        role_name="Cashier",
        username="cashier_diag",
    )

    # Staff blocked from system diagnostics & license editing
    assert client.get("/api/v1/health/diagnostics", headers=staff["headers"]).status_code == 403
    assert client.put(
        "/api/v1/organization/license",
        headers=staff["headers"],
        json={"licensed_organization_name": "Unauthorized Org"},
    ).status_code == 403

    # Super Admin accesses non-secret diagnostics & license update
    diag = client.get("/api/v1/health/diagnostics", headers=sa["headers"])
    assert diag.status_code == 200
    diag_body = diag.json()
    assert diag_body["application_status"] == "online"
    assert diag_body["database_status"] == "connected"
    assert diag_body["database_query_verified"] is True
    assert "password" not in str(diag_body).lower()
    assert "secret" not in str(diag_body).lower()

    # Default public-info exposes SELAM HOSPITAL CAFETERIA & bilingual Quality Commitment
    pub_default = client.get("/api/v1/organization/public-info")
    assert pub_default.status_code == 200
    assert pub_default.json()["licensed_organization_name"] in ("SELAM HOSPITAL CAFETERIA", "Selam Primary Hospital")
    assert "OUR COMMITMENT TO QUALITY" in pub_default.json()["commitment_title_en"]
    assert "የጥራት" in pub_default.json()["commitment_title_am"]

    # Non-Super-Admin cannot update footer_* system settings even if granted settings permission
    assert client.put(
        "/api/v1/system-settings/footer_commitment_body_en",
        headers=staff["headers"],
        json={"setting_value": "Unauthorized Footer Override"},
    ).status_code == 403

    # Invalid username, wrong password, and empty credential login tests
    assert client.post(
        "/api/v1/auth/login",
        json={"username": "no_such_user", "password": "SomePassword!1", "portal": "staff"},
    ).status_code == 401
    assert client.post(
        "/api/v1/auth/login",
        json={"username": "cashier1", "password": "WrongPassword!9", "portal": "staff"},
    ).status_code == 401
    assert client.post(
        "/api/v1/auth/login",
        json={"username": "", "password": "", "portal": "staff"},
    ).status_code == 422

    # Super Admin updates license & footer commitment copy
    lic = client.put(
        "/api/v1/organization/license",
        headers=sa["headers"],
        json={
            "licensed_organization_name": "SELAM HOSPITAL CAFETERIA",
            "license_status": "Active",
            "commitment_title_en": "OUR COMMITMENT TO QUALITY",
        },
    )
    assert lic.status_code == 200
    assert lic.json()["licensed_organization_name"] == "SELAM HOSPITAL CAFETERIA"

    # Public info reflects updated metadata without auth
    pub = client.get("/api/v1/organization/public-info")
    assert pub.status_code == 200
    assert pub.json()["licensed_organization_name"] == "SELAM HOSPITAL CAFETERIA"

    # Logout revokes refresh session
    out = client.post("/api/v1/auth/logout", headers=sa["headers"], json={"refresh_token": sa["refresh_token"]})
    assert out.status_code == 200
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": sa["refresh_token"]}).status_code == 401

    # No plaintext secret or temporary passwords leaked in AuditLog
    logs = db_session.scalars(select(AuditLog)).all()
    for log in logs:
        assert "84920317" not in (log.description or "")
        assert "TempPass!2026" not in (log.description or "")


def test_public_signup_is_permanently_disabled_and_audited(client, db_session):
    auth_rate_limiter._attempts.clear()

    sa = _create_initial_super_admin(client)
    existing_staff = create_role_user_and_login(
        client, db_session, super_headers=sa["headers"], role_name="Cashier", username="existing_cashier"
    )

    res = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Abebe Kebede",
            "username": "abebe.k",
            "password": "Selam@12",
            "confirm_password": "Selam@12",
        },
    )
    assert res.status_code == 403
    assert "disabled" in res.json()["detail"].lower()

    created = db_session.scalar(select(User).where(User.username == "abebe.k"))
    assert created is None

    blocked_log = db_session.scalar(
        select(AuditLog).where(AuditLog.action == "PUBLIC_SIGNUP_BLOCKED")
    )
    assert blocked_log is not None

    # Existing users remain unchanged and can still sign in
    existing_login = client.post(
        "/api/v1/auth/login",
        json={"username": "existing_cashier", "password": "StaffPass!2026", "portal": "staff"},
    )
    assert existing_login.status_code == 200
    assert existing_staff["user_id"] is not None



