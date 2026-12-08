# SELAM CAFETERIA MANAGEMENT SYSTEM

**Hospital:** Selam Primary Hospital — Dilla, Ethiopia  
**Currency:** Ethiopian Birr (`ETB`) · **Timezone:** `Africa/Addis_Ababa` · **Languages:** English & Amharic (`አማርኛ`)  
**Stack:** PostgreSQL 16 · FastAPI · SQLAlchemy 2.x · Alembic · React 19 + TypeScript + Vite + Tailwind CSS v4 · Docker Compose

---

## 1. Implemented Scope (Phase 1 + Phase 2 + Phase 3)

### Phase 1 — Core Foundation, Security & Governance
- **Authentication & Sessions:** Argon2id password hashing, JWT access tokens (15m default), rotating refresh tokens with token-family reuse detection, account lockout after 5 failed attempts, and sliding-window auth rate limiting.
- **First-Run Super Admin 8-Digit PIN Setup & Separate Portal:** First-run setup via Web UI (`/api/v1/auth/super-admin/setup`) or CLI (`python -m app.cli bootstrap-admin`) enforcing an exact **8-digit numeric PIN (`^[0-9]{8}$`)** with confirmation match and permanent lock once initialized. Separate **Super Admin Login** (`/auth/super-admin/login`) vs **Staff & Admin Login** (`/auth/login`) portals with strict backend role isolation, plus `python -m app.cli recover-super-admin`.
- **Role-Based Access Control (RBAC):** 10 seeded system roles and 59 granular permissions enforced server-side with `ACCESS_DENIED` audit logging.
- **Editable Organization Profile, Audit Ledger & Bilingual UI:** Magic-byte validated logo upload, immutable `audit_logs` with `severity`, `user_role`, `workstation`, `transaction_id`, `before_values`, `after_values`, and full English/Amharic + Ethiopian Calendar support.

### Phase 2 — Product Catalog, Food & Drinks, Suppliers, Purchasing & Inventory
- **Product Catalog & Recipes:** Categories, units of measure with conversion factors, barcodes, food/drink menus, and recipe costing (`ProductRecipe`, `RecipeIngredient`).
- **Suppliers, Purchasing & FEFO Inventory:** Draft -> Submit -> Approve -> Goods Receipt -> Confirm workflow updating Weighted Average Cost (`WAC`), multi-location balances, FEFO batches, stock transfers, variance counts, and CSV/Excel exports.

### Phase 3 — Financial Fraud Detection, Cashier Accountability, SMS Outbox & Unified Owner Monitor
- **Anti-Duplicate POS & Sales Integrity:** DB-enforced unique `idempotency_key` replay protection returning the original sale without double-charging, plus 60-second `request_fingerprint` suspicious duplicate detection (`duplicate_sale_logs`), and automatic recipe/counter inventory deduction.
- **Non-Destructive Cancellations, Voids & Refunds:** Original completed sales are never deleted. Unauthorized direct void attempts by cashiers are blocked (`403`), audited (`critical`), and trigger immediate `FinancialAlert` + SMS alerts. Refunds cap at remaining refundable balance and flag unlinked or repeated refunds.
- **Discount Limits & Anti-Split Detection:** Configurable role/cashier/daily/10-minute anti-split caps with optional inline supervisor credential override.
- **Cashier Shifts & Cash Reconciliation:** Authoritative formula (`Expected = Opening + CashSales - CashRefunds - CashExpenses - TransfersOut + TransfersIn`), automatic shortage/overage threshold alerts, and supervisor verification.
- **Daily Sales Threshold Milestones:** Configurable targets (`50%`, `75%`, `100%`, `150%`) deduplicated via `sales_threshold_triggers`.
- **Transactional SMS Outbox & Delivery Tracking:** `QUEUED`, `PROCESSING`, `SENT` (unconfirmed), `DELIVERED` (confirmed via HMAC-signed webhook callback with idempotent `callback_id`), `RETRY_PENDING`, `FAILED`, `EXPIRED`, `UNKNOWN`, exponential backoff retries, secondary gateway failover, and gateway outage alerts — never rolling back completed POS sales.
- **Unified Owner Real-Time Dashboard:** Integrates financial KPIs, hourly/product/category/payment charts, cashier & shift risk, inventory asset & stock loss value, received procurement spend, security alerts, and SMS health with authenticated SSE (`GET /api/v1/owner/events/stream`) and 15s polling fallback.

---

## 2. Quick Start with Docker Compose (Recommended)

Run PostgreSQL 16, FastAPI (with automatic `alembic upgrade head`), and the React frontend together:

```bash
docker compose up --build
```

- **Web Application (Frontend + `/api` proxy):** `http://localhost:3000`
- **FastAPI Backend Health:** `http://localhost:8000/api/v1/health`
- **Swagger / OpenAPI Docs:** `http://localhost:8000/docs`

On first launch, open `http://localhost:3000` and complete **First-Time Super Admin Setup** using a unique username and exact **8-digit numeric PIN** (or run `docker compose exec backend python -m app.cli bootstrap-admin`).

---

## 3. Manual Local Setup (Linux / macOS / Windows)

### Prerequisites
- **PostgreSQL 15+**
- **Python 3.11+** (with `pip` and `venv`)
- **Node.js 20+** and `npm`

### Step 1: Provision PostgreSQL Databases
```bash
psql -U postgres -c "CREATE USER selam_user WITH PASSWORD 'REPLACE_WITH_STRONG_PASSWORD';"
psql -U postgres -c "CREATE DATABASE selam_cafeteria OWNER selam_user;"
psql -U postgres -c "CREATE DATABASE selam_cafeteria_test OWNER selam_user;"
```

### Step 2: Configure & Migrate Backend
On Linux/macOS:
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Edit backend/.env with DATABASE_URL, TEST_DATABASE_URL, JWT_SECRET_KEY, SMS_CALLBACK_SECRET
alembic upgrade head
python -m app.cli seed-rbac
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

On Windows PowerShell:
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env
alembic upgrade head
python -m app.cli seed-rbac
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

### Step 3: Start Frontend (Separate Terminal)
```bash
cp .env.example .env
npm install
npm run dev
```

### Step 4: Super Admin CLI Bootstrap & Recovery
```bash
cd backend
python -m app.cli bootstrap-admin
# Emergency PIN recovery if Super Admin is locked out:
python -m app.cli recover-super-admin --username superadmin
```

---

## 4. Running Automated Backend Tests (`pytest`)
Ensure `TEST_DATABASE_URL` points to the isolated `selam_cafeteria_test` PostgreSQL database (never production):

```bash
cd backend
source .venv/bin/activate
pytest -v
```

Test suites:
- `tests/test_phase1_core.py` — Phase 1 auth, RBAC, organization, audit logs
- `tests/test_phase2_workflows.py` — Phase 2 catalog, recipes, purchasing, FEFO inventory
- `tests/test_super_admin_security.py` — All 16 Super Admin 8-digit PIN, portal isolation, Argon2id, lockout, and health checks
- `tests/test_phase3_financial_security_and_owner.py` — POS idempotency, cancellations/voids, refunds, anti-split discounts, cash reconciliation, SMS outbox retries/callbacks, and Unified Owner Dashboard accuracy

See `docs/PHASE3_INTEGRATION_REPORT.md` for architecture details and verification status.
