from contextlib import asynccontextmanager
import logging
from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError

from app.api.v1.router import api_router
from app.core.config import get_settings
from app.core.database import SessionLocal
from app.services.bootstrap import bootstrap_from_env_if_configured, seed_rbac_and_defaults


logger = logging.getLogger("selam_cafeteria")
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)


@asynccontextmanager
async def lifespan(_: FastAPI):
    try:
        with SessionLocal() as db:
            seed_rbac_and_defaults(db)
            created = bootstrap_from_env_if_configured(db)
            if created:
                logger.info("Initial Super Admin created from one-time bootstrap environment variables.")
    except SQLAlchemyError as exc:
        logger.warning("Database seed skipped on startup (ensure Alembic migrations ran): %s", type(exc).__name__)
    yield


def create_application() -> FastAPI:
    settings = get_settings()

    application = FastAPI(
        title=settings.APP_NAME,
        description=(
            "Phase 1 Backend API for SELAM CAFETERIA MANAGEMENT SYSTEM (Dilla, Ethiopia) — "
            "PostgreSQL persistence, Argon2id authentication, RBAC, Organization Profile, and Audit Trails."
        ),
        version="1.0.0-phase1",
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json",
        lifespan=lifespan,
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Requested-With"],
    )

    @application.exception_handler(SQLAlchemyError)
    async def sqlalchemy_exception_handler(_: Request, exc: SQLAlchemyError):
        logger.error("Database error: %s", type(exc).__name__)
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"detail": "Database service is temporarily unavailable."},
        )

    application.include_router(api_router, prefix=settings.API_V1_PREFIX)
    return application


app = create_application()
