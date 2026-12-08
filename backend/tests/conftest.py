import os
from typing import Generator
import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.core.database import Base, get_db
import app.models  # noqa: F401
from app.main import create_application
from app.models.rbac import Role
from app.services.bootstrap import create_first_super_admin, seed_rbac_and_defaults


settings = get_settings()
TEST_DB_URL = os.environ.get("TEST_DATABASE_URL") or settings.TEST_DATABASE_URL

engine = create_engine(TEST_DB_URL, pool_pre_ping=True, future=True)
TestingSessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False, expire_on_commit=False)


@pytest.fixture(scope="function")
def db_session() -> Generator[Session, None, None]:
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)

    db = TestingSessionLocal()
    try:
        seed_rbac_and_defaults(db)
        yield db
    finally:
        db.close()


@pytest.fixture(scope="function")
def client(db_session: Session, tmp_path) -> Generator[TestClient, None, None]:
    settings.UPLOAD_DIR = str(tmp_path / "uploads")
    app = create_application()

    def override_get_db() -> Generator[Session, None, None]:
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


@pytest.fixture(scope="function")
def super_admin_auth(client: TestClient, db_session: Session) -> dict:
    password = f"SelamAdmin!{uuid.uuid4().hex[:8]}"
    user = create_first_super_admin(
        db_session,
        full_name="Test Super Admin",
        username="superadmin_test",
        password=password,
        email="superadmin_test@example.org",
    )
    resp = client.post(
        "/api/v1/auth/login",
        json={"username": user.username, "password": password},
    )
    assert resp.status_code == 200
    data = resp.json()
    return {
        "user": user,
        "password": password,
        "access_token": data["access_token"],
        "refresh_token": data["refresh_token"],
        "headers": {"Authorization": f"Bearer {data['access_token']}"},
    }


def create_role_user_and_login(
    client: TestClient,
    db_session: Session,
    *,
    super_headers: dict,
    role_name: str,
    username: str,
    password: str = "StaffPass!2026",
) -> dict:
    role = db_session.scalar(select(Role).where(Role.role_name == role_name))
    assert role is not None
    create_resp = client.post(
        "/api/v1/users",
        headers=super_headers,
        json={
            "full_name": f"Test {role_name}",
            "username": username,
            "password": password,
            "role_id": str(role.id),
            "must_change_password": False,
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    login_resp = client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": password},
    )
    assert login_resp.status_code == 200, login_resp.text
    body = login_resp.json()
    return {
        "user_id": create_resp.json()["id"],
        "headers": {"Authorization": f"Bearer {body['access_token']}"},
        "refresh_token": body["refresh_token"],
    }
