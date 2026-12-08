from functools import lru_cache
import secrets
from typing import List
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


_DEV_EPHEMERAL_JWT_SECRET = secrets.token_hex(64)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    APP_NAME: str = "SELAM CAFETERIA MANAGEMENT SYSTEM"
    APP_ENV: str = "development"
    API_V1_PREFIX: str = "/api/v1"
    DEBUG: bool = False

    DATABASE_URL: str = "postgresql+psycopg://postgres:postgres@localhost:5432/selam_cafeteria"
    TEST_DATABASE_URL: str = "postgresql+psycopg://postgres:postgres@localhost:5432/selam_cafeteria_test"
    DB_POOL_SIZE: int = 10
    DB_MAX_OVERFLOW: int = 20
    DB_POOL_TIMEOUT: int = 30

    JWT_SECRET_KEY: str = ""
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    CORS_ALLOWED_ORIGINS: str = "http://localhost:3000,http://127.0.0.1:3000"
    CORS_ORIGINS: str = ""

    UPLOAD_DIR: str = "./storage/uploads"
    MAX_LOGO_SIZE_BYTES: int = 2 * 1024 * 1024  # 2 MiB

    AUTH_RATE_LIMIT_MAX_ATTEMPTS: int = 10
    AUTH_RATE_LIMIT_WINDOW_SECONDS: int = 300
    ACCOUNT_LOCKOUT_MAX_ATTEMPTS: int = 5
    ACCOUNT_LOCKOUT_MINUTES: int = 15

    SMS_PRIMARY_API_KEY: str = ""
    SMS_SECONDARY_API_KEY: str = ""
    SMS_CALLBACK_SECRET: str = ""

    DEPLOYMENT_NODE_MODE: str = "local"
    NODE_DEVICE_ID: str = "hospital-local-server-01"

    BOOTSTRAP_SUPER_ADMIN_FULL_NAME: str = ""
    BOOTSTRAP_SUPER_ADMIN_USERNAME: str = ""
    BOOTSTRAP_SUPER_ADMIN_EMAIL: str = ""
    BOOTSTRAP_SUPER_ADMIN_PHONE: str = ""
    BOOTSTRAP_SUPER_ADMIN_PASSWORD: str = ""

    @field_validator("JWT_SECRET_KEY", mode="after")
    @classmethod
    def validate_jwt_secret(cls, value: str, info) -> str:
        env = (info.data.get("APP_ENV") or "development").lower()
        is_placeholder = not value or value.startswith("CHANGE_ME")
        if is_placeholder:
            if env == "production":
                raise ValueError("JWT_SECRET_KEY must be set to a strong secret in production.")
            return _DEV_EPHEMERAL_JWT_SECRET
        if len(value) < 32:
            raise ValueError("JWT_SECRET_KEY must be at least 32 characters.")
        return value

    APP_URL: str = ""

    @property
    def cors_origins_list(self) -> List[str]:
        raw = self.CORS_ORIGINS.strip() or self.CORS_ALLOWED_ORIGINS
        origins = [
            origin.strip().rstrip("/")
            for origin in raw.split(",")
            if origin.strip() and origin.strip() != "*"
        ]
        for extra in (self.APP_URL.strip().rstrip("/"), "http://localhost:5173", "http://127.0.0.1:5173"):
            if extra and extra != "*" and extra not in origins:
                origins.append(extra)
        return origins


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()


AUTH_POLICY_FLAGS = {
    "SUPER_ADMIN_ONLY_ACCOUNT_CREATION": True,
    "INACTIVITY_ACCOUNT_AUTO_LOCK": False,
    "INACTIVITY_SESSION_AUTO_LOGOUT": False,
    "INACTIVITY_ACCOUNT_DEACTIVATION": False,
    "AUTOMATIC_ACCOUNT_EXPIRATION": False,
    "AUTOMATIC_PASSWORD_EXPIRATION": False,
    "REMEMBER_ME_FEATURE": False,
    "AUTO_LOCK_AFTER_15_MINUTES": False,
    "ACCOUNT_VALIDITY": "UNLIMITED",
    "USERNAME_VALIDITY": "PERMANENT",
    "PASSWORD_POLICY_REGEX": "^[a-z]{8,12}$",
}

