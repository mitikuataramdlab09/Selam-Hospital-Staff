from fastapi import APIRouter

from app.api.v1 import (
    attendance,
    audit_logs,
    auth,
    catalog,
    employees,
    health,
    inventory,
    organization,
    owner_dashboard,
    payroll,
    pos_finance,
    purchasing,
    reports,
    roles,
    security_sms,
    shifts,
    suppliers,
    users,
)


api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(users.router)
api_router.include_router(roles.router)
api_router.include_router(organization.router)
api_router.include_router(audit_logs.router)
api_router.include_router(catalog.router)
api_router.include_router(suppliers.router)
api_router.include_router(purchasing.router)
api_router.include_router(inventory.router)
api_router.include_router(reports.router)
api_router.include_router(pos_finance.router)
api_router.include_router(security_sms.router)
api_router.include_router(owner_dashboard.router)
api_router.include_router(employees.router)
api_router.include_router(attendance.router)
api_router.include_router(shifts.router)
api_router.include_router(payroll.router)
