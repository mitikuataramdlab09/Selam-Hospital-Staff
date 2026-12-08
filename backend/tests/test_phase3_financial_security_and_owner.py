from datetime import datetime, timezone
import hashlib
import hmac
import json
from decimal import Decimal

from sqlalchemy import select

from app.core.config import get_settings
from app.models.financial_security import (
    DuplicateSaleLog,
    FinancialAlert,
    PosSale,
    SmsDeliveryStatusHistory,
    SmsGatewayConfig,
    SmsOutbox,
)
from tests.conftest import create_role_user_and_login


def _seed_pos_product(client, super_headers: dict) -> dict:
    cats = client.get("/api/v1/catalog/categories", headers=super_headers).json()
    units = client.get("/api/v1/catalog/units", headers=super_headers).json()
    locs = client.get("/api/v1/inventory/locations", headers=super_headers).json()
    counter_loc = next(l for l in locs if l["location_name"] == "Cafeteria Counter")

    prod_res = client.post(
        "/api/v1/catalog/products",
        headers=super_headers,
        json={
            "product_code": "DRK-MAC-001",
            "product_name": "Macchiato",
            "product_name_am": "ማኪያቶ",
            "category_id": cats[0]["id"],
            "product_type": "drink",
            "unit_id": units[0]["id"],
            "purchase_price": "20.00",
            "selling_price": "50.00",
            "minimum_stock": "5",
            "is_available_for_service": True,
        },
    )
    assert prod_res.status_code == 201, prod_res.text
    prod = prod_res.json()

    # Add 50 units at Cafeteria Counter via adjustment
    adj_res = client.post(
        "/api/v1/inventory/adjustments",
        headers=super_headers,
        json={
            "product_id": prod["id"],
            "inventory_location_id": counter_loc["id"],
            "adjustment_type": "Stock Adjustment Increase",
            "quantity": "50",
            "unit_cost": "20.00",
            "reason": "Opening counter stock for Phase 3 tests",
        },
    )
    assert adj_res.status_code == 201, adj_res.text
    return {"product": prod, "location": counter_loc}


def test_pos_idempotency_and_duplicate_fingerprint_protection(client, db_session, super_admin_auth):
    seeded = _seed_pos_product(client, super_admin_auth["headers"])
    cashier = create_role_user_and_login(
        client, db_session, super_headers=super_admin_auth["headers"], role_name="Cashier", username="cashier_dup"
    )

    payload = {
        "idempotency_key": "pos-idem-0001-xyz",
        "payment_method": "cash",
        "inventory_location_id": seeded["location"]["id"],
        "device_id": "POS-TERM-01",
        "items": [{"product_id": seeded["product"]["id"], "quantity": "2"}],
    }
    r1 = client.post("/api/v1/pos/sales", headers=cashier["headers"], json=payload)
    assert r1.status_code == 201, r1.text
    s1 = r1.json()
    assert s1["idempotent_replay"] is False
    assert Decimal(s1["net_amount"]) == Decimal("100.00")

    # Exact replay with same idempotency_key -> returns same sale ID, creates NO second sale
    r2 = client.post("/api/v1/pos/sales", headers=cashier["headers"], json=payload)
    assert r2.status_code == 201
    s2 = r2.json()
    assert s2["idempotent_replay"] is True
    assert s2["id"] == s1["id"]
    assert db_session.query(PosSale).count() == 1

    # Different idempotency_key within 60s with identical items/amount -> flagged suspicious
    payload_diff_key = {**payload, "idempotency_key": "pos-idem-0002-xyz"}
    r3 = client.post("/api/v1/pos/sales", headers=cashier["headers"], json=payload_diff_key)
    assert r3.status_code == 201
    dup_logs = db_session.scalars(select(DuplicateSaleLog)).all()
    assert any(d.detection_type == "exact_idempotency_replay" for d in dup_logs)
    assert any(d.detection_type == "suspicious_fingerprint_match" for d in dup_logs)


def test_unauthorized_sale_void_blocked_and_original_sale_preserved(client, db_session, super_admin_auth):
    seeded = _seed_pos_product(client, super_admin_auth["headers"])
    cashier = create_role_user_and_login(
        client, db_session, super_headers=super_admin_auth["headers"], role_name="Cashier", username="cashier_void"
    )
    manager = create_role_user_and_login(
        client, db_session, super_headers=super_admin_auth["headers"], role_name="Cafeteria Manager", username="mgr_void"
    )

    sale = client.post(
        "/api/v1/pos/sales",
        headers=cashier["headers"],
        json={
            "idempotency_key": "pos-void-test-001",
            "payment_method": "cash",
            "inventory_location_id": seeded["location"]["id"],
            "items": [{"product_id": seeded["product"]["id"], "quantity": "4"}],
        },
    ).json()

    # Cashier attempts unauthorized direct void -> blocked 403, critical alert + SMS queued, sale intact
    unauth = client.post(
        f"/api/v1/pos/sales/{sale['id']}/cancel",
        headers=cashier["headers"],
        json={"cancellation_type": "void", "reason": "Customer changed mind", "direct_execute": True},
    )
    assert unauth.status_code == 403

    db_sale = db_session.get(PosSale, sale["id"])
    assert db_sale is not None
    assert db_sale.status == "completed"

    crit_alert = db_session.scalar(
        select(FinancialAlert).where(FinancialAlert.category == "unauthorized_sale_cancellation")
    )
    assert crit_alert is not None and crit_alert.severity == "critical"

    # Cashier submits pending cancellation request -> Manager approves -> sale becomes voided (still in DB!)
    req_resp = client.post(
        f"/api/v1/pos/sales/{sale['id']}/cancel",
        headers=cashier["headers"],
        json={"cancellation_type": "void", "reason": "Wrong beverage entered", "direct_execute": False},
    )
    assert req_resp.status_code == 200
    canc_id = req_resp.json()["id"]

    app_resp = client.post(
        f"/api/v1/pos/cancellations/{canc_id}/review",
        headers=manager["headers"],
        json={"approve": True, "notes": "Verified receipt"},
    )
    assert app_resp.status_code == 200
    assert app_resp.json()["status"] == "approved"

    db_session.refresh(db_sale)
    assert db_sale.status == "voided"


def test_refund_limits_unlinked_refund_and_discount_anti_split(client, db_session, super_admin_auth):
    seeded = _seed_pos_product(client, super_admin_auth["headers"])
    cashier = create_role_user_and_login(
        client, db_session, super_headers=super_admin_auth["headers"], role_name="Cashier", username="cashier_ref"
    )
    manager = create_role_user_and_login(
        client, db_session, super_headers=super_admin_auth["headers"], role_name="Cafeteria Manager", username="mgr_ref"
    )

    # Unlinked refund attempt blocked & flagged suspicious
    unlinked = client.post(
        "/api/v1/pos/refunds",
        headers=cashier["headers"],
        json={"refund_amount": "50.00", "payment_method": "cash", "reason": "Cash drawer adjustment"},
    )
    assert unlinked.status_code == 400
    assert db_session.scalar(select(FinancialAlert).where(FinancialAlert.category == "suspicious_refund")) is not None

    # Create sale of 200 ETB
    sale = client.post(
        "/api/v1/pos/sales",
        headers=cashier["headers"],
        json={
            "idempotency_key": "pos-ref-test-001",
            "payment_method": "cash",
            "inventory_location_id": seeded["location"]["id"],
            "items": [{"product_id": seeded["product"]["id"], "quantity": "4"}],
        },
    ).json()

    # Over-refund (> 200) rejected
    over_ref = client.post(
        "/api/v1/pos/refunds",
        headers=cashier["headers"],
        json={"sale_id": sale["id"], "refund_amount": "250.00", "payment_method": "cash", "reason": "Too high"},
    )
    assert over_ref.status_code == 400

    # Partial refund 60 ETB requested by cashier -> pending -> manager approves
    r_req = client.post(
        "/api/v1/pos/refunds",
        headers=cashier["headers"],
        json={"sale_id": sale["id"], "refund_amount": "60.00", "payment_method": "cash", "reason": "Spilled drink"},
    )
    assert r_req.status_code == 201
    assert r_req.json()["status"] == "pending"

    r_app = client.post(
        f"/api/v1/pos/refunds/{r_req.json()['id']}/review",
        headers=manager["headers"],
        json={"approve": True, "notes": "Approved partial refund"},
    )
    assert r_app.status_code == 200
    assert r_app.json()["status"] == "completed"

    # Discount exceeding policy (e.g. 50% on 500 ETB = 250 ETB > 200 ETB max) blocked for Cashier without supervisor override
    big_disc = client.post(
        "/api/v1/pos/sales",
        headers=cashier["headers"],
        json={
            "idempotency_key": "pos-disc-block-001",
            "payment_method": "cash",
            "discount_amount": "250.00",
            "inventory_location_id": seeded["location"]["id"],
            "items": [{"product_id": seeded["product"]["id"], "quantity": "10"}],
        },
    )
    assert big_disc.status_code == 403

    # Same discount succeeds with supervisor override credentials
    ok_disc = client.post(
        "/api/v1/pos/sales",
        headers=cashier["headers"],
        json={
            "idempotency_key": "pos-disc-ok-002",
            "payment_method": "cash",
            "discount_amount": "250.00",
            "discount_reason": "Hospital staff event",
            "supervisor_username": "mgr_ref",
            "supervisor_password": "StaffPass!2026",
            "inventory_location_id": seeded["location"]["id"],
            "items": [{"product_id": seeded["product"]["id"], "quantity": "10"}],
        },
    )
    assert ok_disc.status_code == 201


def test_shift_reconciliation_shortage_overage_and_owner_dashboard_math(client, db_session, super_admin_auth):
    seeded = _seed_pos_product(client, super_admin_auth["headers"])
    cashier = create_role_user_and_login(
        client, db_session, super_headers=super_admin_auth["headers"], role_name="Cashier", username="cashier_shift"
    )
    owner = create_role_user_and_login(
        client, db_session, super_headers=super_admin_auth["headers"], role_name="General Admin", username="owner_admin"
    )

    # Cashier blocked from Owner Dashboard
    cashier_owner_try = client.get("/api/v1/owner/dashboard", headers=cashier["headers"])
    assert cashier_owner_try.status_code == 403

    # Open shift with 500 ETB float
    shf = client.post(
        "/api/v1/pos/shifts/open",
        headers=cashier["headers"],
        json={"opening_cash": "500.00", "device_id": "POS-01"},
    ).json()

    # Complete 1 cash sale = 300 ETB
    client.post(
        "/api/v1/pos/sales",
        headers=cashier["headers"],
        json={
            "idempotency_key": "pos-shift-sale-1",
            "shift_id": shf["id"],
            "payment_method": "cash",
            "inventory_location_id": seeded["location"]["id"],
            "items": [{"product_id": seeded["product"]["id"], "quantity": "6"}],
        },
    )

    # Record 50 ETB cash expense on shift by owner/accountant
    exp = client.post(
        "/api/v1/finance/expenses",
        headers=owner["headers"],
        json={
            "category": "Kitchen Supplies",
            "description": "Emergency charcoal bag",
            "amount": "50.00",
            "payment_method": "cash",
            "shift_id": shf["id"],
        },
    )
    assert exp.status_code == 201

    # Expected cash = 500 + 300 - 0 - 50 = 750.00 ETB. Counted 650 -> 100.00 ETB shortage (> 50 threshold)
    rec = client.post(
        f"/api/v1/pos/shifts/{shf['id']}/reconcile",
        headers=cashier["headers"],
        json={"actual_counted_cash": "650.00", "notes": "End of shift"},
    )
    assert rec.status_code == 200
    rbody = rec.json()
    assert Decimal(rbody["expected_cash"]) == Decimal("750.00")
    assert Decimal(rbody["cash_shortage"]) == Decimal("100.00")
    assert rbody["status"] == "shortage_flagged"

    # Shortage alert generated
    assert db_session.scalar(select(FinancialAlert).where(FinancialAlert.category == "cash_shortage")) is not None

    # Owner dashboard reflects exact financial totals
    dash = client.get("/api/v1/owner/dashboard?period=today", headers=owner["headers"])
    assert dash.status_code == 200
    djson = dash.json()
    assert Decimal(djson["financial_overview"]["net_sales"]) == Decimal("300.00")
    assert Decimal(djson["financial_overview"]["total_expenses"]) == Decimal("50.00")
    assert Decimal(djson["financial_overview"]["cash_shortage"]) == Decimal("100.00")


def test_sms_outbox_resilience_and_hmac_delivery_callback(client, db_session, super_admin_auth):
    # Mark local simulator gateway down -> verify outbox moves to RETRY_PENDING without crashing
    gw = db_session.scalar(select(SmsGatewayConfig).where(SmsGatewayConfig.provider_name == "local_outbox_simulator"))
    gw.health_status = "down"
    db_session.commit()

    seeded = _seed_pos_product(client, super_admin_auth["headers"])
    cashier = create_role_user_and_login(
        client, db_session, super_headers=super_admin_auth["headers"], role_name="Cashier", username="cashier_sms"
    )
    sale = client.post(
        "/api/v1/pos/sales",
        headers=cashier["headers"],
        json={
            "idempotency_key": "pos-sms-sale-1",
            "payment_method": "cash",
            "inventory_location_id": seeded["location"]["id"],
            "items": [{"product_id": seeded["product"]["id"], "quantity": "2"}],
        },
    ).json()

    # Trigger unauthorized void attempt -> creates SMS outbox entry while gateway is down
    client.post(
        f"/api/v1/pos/sales/{sale['id']}/cancel",
        headers=cashier["headers"],
        json={"cancellation_type": "void", "reason": "Test outage", "direct_execute": True},
    )
    proc_down = client.post("/api/v1/sms/outbox/process", headers=super_admin_auth["headers"]).json()
    assert proc_down["retry_pending"] >= 1

    # Restore gateway -> retry manually -> transitions to SENT (delivery_confirmed=False)
    gw.health_status = "healthy"
    db_session.commit()
    outbox_row = db_session.scalar(select(SmsOutbox).order_by(SmsOutbox.created_at.desc()).limit(1))
    assert outbox_row is not None

    retry_res = client.post(f"/api/v1/sms/outbox/{outbox_row.id}/retry", headers=super_admin_auth["headers"])
    assert retry_res.status_code == 200
    db_session.refresh(outbox_row)
    assert outbox_row.status == "SENT"
    assert outbox_row.delivery_confirmed is False
    assert outbox_row.provider_message_id is not None

    # Deliver HMAC-signed callback -> transitions SENT -> DELIVERED (delivery_confirmed=True)
    cb_payload = {
        "provider_message_id": outbox_row.provider_message_id,
        "callback_id": "cb-unique-001",
        "status": "DELIVERED",
        "note": "Ethio Telecom DLR confirmed",
    }
    raw = json.dumps(cb_payload).encode("utf-8")
    secret = get_settings().SMS_CALLBACK_SECRET
    headers = {"Content-Type": "application/json"}
    if secret:
        sig = hmac.new(secret.encode("utf-8"), raw, hashlib.sha256).hexdigest()
        headers["X-SMS-Signature"] = sig

    cb1 = client.post("/api/v1/sms/callbacks/delivery", content=raw, headers=headers)
    assert cb1.status_code == 200
    assert cb1.json()["status"] == "DELIVERED"
    assert cb1.json()["delivery_confirmed"] is True
    assert cb1.json()["duplicate_callback_ignored"] is False

    # Replay same callback_id -> idempotently ignored
    cb2 = client.post("/api/v1/sms/callbacks/delivery", content=raw, headers=headers)
    assert cb2.status_code == 200
    assert cb2.json()["duplicate_callback_ignored"] is True
    assert db_session.query(SmsDeliveryStatusHistory).filter(SmsDeliveryStatusHistory.callback_id == "cb-unique-001").count() == 1
