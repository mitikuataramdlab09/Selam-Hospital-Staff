from datetime import date, timedelta
from decimal import Decimal
import io
from openpyxl import load_workbook
from sqlalchemy import func, select
from tests.conftest import create_role_user_and_login

from app.models.inventory import InventoryLocationBalance, InventoryTransaction
from app.models.catalog import Product


def _get_ref_ids(client, headers):
    cats = client.get("/api/v1/categories", headers=headers).json()
    units = client.get("/api/v1/units", headers=headers).json()
    locs = client.get("/api/v1/inventory/locations", headers=headers).json()
    return {
        "cats": {c["category_name"]: c["id"] for c in cats},
        "units": {u["unit_name"]: u["id"] for u in units},
        "locs": {l["location_name"]: l["id"] for l in locs},
    }


def test_product_catalog_crud_validation_and_deactivation(client, super_admin_auth):
    h = super_admin_auth["headers"]
    refs = _get_ref_ids(client, h)

    # Create product
    p_resp = client.post(
        "/api/v1/products",
        headers=h,
        json={
            "product_code": "COF-001",
            "barcode": "6900001112223",
            "product_name": "Ethiopian Roasted Coffee Beans",
            "product_name_am": "የተቆላ ቡና",
            "category_id": refs["cats"]["Kitchen Ingredients"],
            "product_type": "supply",
            "unit_id": refs["units"]["Kilogram"],
            "purchase_price": "450.00",
            "selling_price": "600.00",
            "minimum_stock": "5.00",
            "expiry_tracking_enabled": True,
        },
    )
    assert p_resp.status_code == 201, p_resp.text
    prod_id = p_resp.json()["id"]

    # Duplicate product_code rejected
    dup_code = client.post(
        "/api/v1/products",
        headers=h,
        json={
            "product_code": "COF-001",
            "product_name": "Duplicate Code",
            "category_id": refs["cats"]["Kitchen Ingredients"],
            "product_type": "supply",
            "unit_id": refs["units"]["Kilogram"],
            "purchase_price": "100.00",
            "selling_price": "120.00",
        },
    )
    assert dup_code.status_code == 409

    # Duplicate barcode rejected
    dup_bc = client.post(
        "/api/v1/products",
        headers=h,
        json={
            "product_code": "COF-002",
            "barcode": "6900001112223",
            "product_name": "Duplicate Barcode",
            "category_id": refs["cats"]["Kitchen Ingredients"],
            "product_type": "supply",
            "unit_id": refs["units"]["Kilogram"],
            "purchase_price": "100.00",
            "selling_price": "120.00",
        },
    )
    assert dup_bc.status_code == 409

    # Invalid negative price rejected
    neg_price = client.post(
        "/api/v1/products",
        headers=h,
        json={
            "product_code": "COF-003",
            "product_name": "Negative Price",
            "category_id": refs["cats"]["Kitchen Ingredients"],
            "product_type": "supply",
            "unit_id": refs["units"]["Kilogram"],
            "purchase_price": "-10.00",
            "selling_price": "100.00",
        },
    )
    assert neg_price.status_code == 422

    # Barcode lookup and search
    bc_lookup = client.get("/api/v1/products/barcode/6900001112223", headers=h)
    assert bc_lookup.status_code == 200
    assert bc_lookup.json()["id"] == prod_id

    search = client.get("/api/v1/products?search=Roasted", headers=h)
    assert search.status_code == 200
    assert len(search.json()) == 1

    # Deactivate product
    deact = client.patch(f"/api/v1/products/{prod_id}/status", headers=h, json={"is_active": False})
    assert deact.status_code == 200
    assert deact.json()["is_active"] is False


def test_recipe_creation_unit_conversion_and_cost_calculation(client, super_admin_auth):
    h = super_admin_auth["headers"]
    refs = _get_ref_ids(client, h)

    # Create ingredient (Coffee beans in Kg at 500 ETB/kg)
    ing_coffee = client.post(
        "/api/v1/products",
        headers=h,
        json={
            "product_code": "ING-COF",
            "product_name": "Ground Coffee",
            "category_id": refs["cats"]["Kitchen Ingredients"],
            "product_type": "supply",
            "unit_id": refs["units"]["Kilogram"],
            "purchase_price": "500.00",
            "selling_price": "0.00",
        },
    ).json()

    # Create finished drink (Ethiopian Coffee Cup)
    cup_coffee = client.post(
        "/api/v1/products",
        headers=h,
        json={
            "product_code": "DRK-BUNNA",
            "product_name": "Traditional Ethiopian Coffee",
            "category_id": refs["cats"]["Coffee & Tea"],
            "product_type": "drink",
            "menu_section": "coffee_tea",
            "is_vegetarian": True,
            "unit_id": refs["units"]["Cup"],
            "purchase_price": "0.00",
            "selling_price": "30.00",
        },
    ).json()

    # Self-referencing recipe rejected
    self_ref = client.post(
        "/api/v1/recipes",
        headers=h,
        json={
            "product_id": cup_coffee["id"],
            "recipe_name": "Invalid Self Ref",
            "yield_quantity": "1",
            "yield_unit_id": refs["units"]["Cup"],
            "ingredients": [
                {
                    "ingredient_product_id": cup_coffee["id"],
                    "quantity_required": "1",
                    "unit_id": refs["units"]["Cup"],
                }
            ],
        },
    )
    assert self_ref.status_code == 400

    # Valid recipe: 20 Gram of coffee (500 ETB/kg = 0.5 ETB/g -> 20g = 10.00 ETB)
    rec = client.post(
        "/api/v1/recipes",
        headers=h,
        json={
            "product_id": cup_coffee["id"],
            "recipe_name": "Jebena Bunna Single Cup",
            "yield_quantity": "1",
            "yield_unit_id": refs["units"]["Cup"],
            "ingredients": [
                {
                    "ingredient_product_id": ing_coffee["id"],
                    "quantity_required": "20",
                    "unit_id": refs["units"]["Gram"],
                    "wastage_percentage": "0",
                }
            ],
        },
    )
    assert rec.status_code == 201, rec.text
    assert Decimal(rec.json()["estimated_total_cost"]) == Decimal("10.0000")


def test_full_purchasing_goods_receipt_fefo_transfer_count_and_reconciliation(client, db_session, super_admin_auth):
    h = super_admin_auth["headers"]
    refs = _get_ref_ids(client, h)
    main_store = refs["locs"]["Main Store"]
    kitchen_store = refs["locs"]["Kitchen Store"]
    kg_id = refs["units"]["Kilogram"]

    # 1. Create product with expiry tracking and minimum stock 5
    prod = client.post(
        "/api/v1/products",
        headers=h,
        json={
            "product_code": "SUP-SUGAR",
            "product_name": "Refined Sugar",
            "category_id": refs["cats"]["Kitchen Ingredients"],
            "product_type": "supply",
            "unit_id": kg_id,
            "purchase_price": "100.00",
            "selling_price": "130.00",
            "minimum_stock": "5.00",
            "expiry_tracking_enabled": True,
        },
    ).json()

    # 2. Register supplier
    sup = client.post(
        "/api/v1/suppliers",
        headers=h,
        json={
            "supplier_code": "SUP-001",
            "supplier_name": "Dilla Agro Trading PLC",
            "city": "Dilla",
            "phone_number": "+251900000001",
        },
    )
    assert sup.status_code == 201
    sup_id = sup.json()["id"]

    # 3. Create Draft PO (must NOT affect inventory)
    po = client.post(
        "/api/v1/purchase-orders",
        headers=h,
        json={
            "supplier_id": sup_id,
            "order_date": date.today().isoformat(),
            "tax_rate_percent": "0.00",
            "tax_basis_note": "Test tax-exempt staple",
            "items": [
                {
                    "product_id": prod["id"],
                    "ordered_quantity": "20.00",
                    "unit_cost": "100.00",
                    "unit_id": kg_id,
                }
            ],
        },
    ).json()
    po_item_id = po["items"][0]["id"]
    assert Decimal(client.get(f"/api/v1/products/{prod['id']}", headers=h).json()["current_stock"]) == Decimal("0")

    # Submit and Approve PO
    assert client.post(f"/api/v1/purchase-orders/{po['id']}/submit", headers=h).status_code == 200
    assert client.post(f"/api/v1/purchase-orders/{po['id']}/approve", headers=h).status_code == 200

    # 4. Partial Goods Receipt #1 (12 kg expiring sooner: +10 days)
    soon_expiry = (date.today() + timedelta(days=10)).isoformat()
    later_expiry = (date.today() + timedelta(days=90)).isoformat()

    gr1 = client.post(
        "/api/v1/goods-receipts",
        headers=h,
        json={
            "purchase_order_id": po["id"],
            "inventory_location_id": main_store,
            "received_date": date.today().isoformat(),
            "items": [
                {
                    "purchase_order_item_id": po_item_id,
                    "product_id": prod["id"],
                    "received_quantity": "12",
                    "accepted_quantity": "10",
                    "rejected_quantity": "2",
                    "unit_cost": "100.00",
                    "batch_number": "BATCH-SOON",
                    "expiry_date": soon_expiry,
                    "unit_id": kg_id,
                }
            ],
        },
    )
    assert gr1.status_code == 201, gr1.text
    gr1_id = gr1.json()["id"]

    # Confirm GR1 and verify duplicate confirmation is blocked
    assert client.post(f"/api/v1/goods-receipts/{gr1_id}/confirm", headers=h).status_code == 200
    assert client.post(f"/api/v1/goods-receipts/{gr1_id}/confirm", headers=h).status_code == 409

    # Over-receipt beyond remaining 10 kg must fail
    over_gr = client.post(
        "/api/v1/goods-receipts",
        headers=h,
        json={
            "purchase_order_id": po["id"],
            "inventory_location_id": main_store,
            "received_date": date.today().isoformat(),
            "items": [
                {
                    "purchase_order_item_id": po_item_id,
                    "product_id": prod["id"],
                    "received_quantity": "15",
                    "accepted_quantity": "15",
                    "rejected_quantity": "0",
                    "unit_cost": "100.00",
                    "unit_id": kg_id,
                }
            ],
        },
    )
    assert over_gr.status_code == 400

    # Partial Goods Receipt #2 (remaining 10 kg at 120 ETB, later expiry)
    gr2 = client.post(
        "/api/v1/goods-receipts",
        headers=h,
        json={
            "purchase_order_id": po["id"],
            "inventory_location_id": main_store,
            "received_date": date.today().isoformat(),
            "items": [
                {
                    "purchase_order_item_id": po_item_id,
                    "product_id": prod["id"],
                    "received_quantity": "10",
                    "accepted_quantity": "10",
                    "rejected_quantity": "0",
                    "unit_cost": "120.00",
                    "batch_number": "BATCH-LATER",
                    "expiry_date": later_expiry,
                    "unit_id": kg_id,
                }
            ],
        },
    ).json()
    assert client.post(f"/api/v1/goods-receipts/{gr2['id']}/confirm", headers=h).status_code == 200

    # PO should now be received, total stock = 20, WAC = (10*100 + 10*120)/20 = 110.0000
    po_after = client.get(f"/api/v1/purchase-orders/{po['id']}", headers=h).json()
    assert po_after["status"] == "received"
    prod_after = client.get(f"/api/v1/products/{prod['id']}", headers=h).json()
    assert Decimal(prod_after["current_stock"]) == Decimal("20.0000")
    assert Decimal(prod_after["weighted_avg_cost"]) == Decimal("110.0000")

    # 5. Issue 6 kg with idempotency key — must consume from BATCH-SOON (FEFO)
    issue_payload = {
        "product_id": prod["id"],
        "inventory_location_id": main_store,
        "quantity": "6",
        "notes": "Morning kitchen issue",
        "client_transaction_id": "idem-issue-001",
    }
    iss1 = client.post("/api/v1/inventory/issues", headers=h, json=issue_payload)
    assert iss1.status_code == 201
    # Duplicate idempotency request must NOT deduct twice
    iss_dup = client.post("/api/v1/inventory/issues", headers=h, json=issue_payload)
    assert iss_dup.status_code == 201
    assert iss_dup.json()["id"] == iss1.json()["id"]

    batches = client.get(f"/api/v1/inventory/batches?product_id={prod['id']}", headers=h).json()
    soon_batch = next(b for b in batches if b["batch_number"] == "BATCH-SOON")
    later_batch = next(b for b in batches if b["batch_number"] == "BATCH-LATER")
    assert Decimal(soon_batch["quantity_remaining"]) == Decimal("4.0000")
    assert Decimal(later_batch["quantity_remaining"]) == Decimal("10.0000")

    # Negative stock prevention: cannot issue 100 kg
    neg_issue = client.post(
        "/api/v1/inventory/issues",
        headers=h,
        json={"product_id": prod["id"], "inventory_location_id": main_store, "quantity": "100"},
    )
    assert neg_issue.status_code == 400

    # 6. Stock transfer: move 4 kg from Main Store -> Kitchen Store
    trf = client.post(
        "/api/v1/inventory/transfers",
        headers=h,
        json={
            "source_location_id": main_store,
            "destination_location_id": kitchen_store,
            "items": [{"product_id": prod["id"], "quantity": "4", "unit_id": kg_id}],
        },
    ).json()
    assert client.post(f"/api/v1/inventory/transfers/{trf['id']}/approve", headers=h).status_code == 200
    assert client.post(f"/api/v1/inventory/transfers/{trf['id']}/complete", headers=h).status_code == 200

    # 7. Physical Stock Count at Main Store (system=10, counted=9 -> variance -1)
    cnt = client.post(
        "/api/v1/inventory/stock-counts",
        headers=h,
        json={
            "inventory_location_id": main_store,
            "count_date": date.today().isoformat(),
            "items": [{"product_id": prod["id"], "counted_quantity": "9"}],
        },
    ).json()
    assert Decimal(cnt["items"][0]["variance_quantity"]) == Decimal("-1.0000")
    assert client.post(f"/api/v1/inventory/stock-counts/{cnt['id']}/submit", headers=h).status_code == 200
    assert client.post(f"/api/v1/inventory/stock-counts/{cnt['id']}/approve", headers=h).status_code == 200
    assert client.post(f"/api/v1/inventory/stock-counts/{cnt['id']}/complete", headers=h).status_code == 200

    # 8. Mathematical Ledger Reconciliation Check:
    # SUM(inventory_transactions.quantity) == product.current_stock == SUM(inventory_location_balances.quantity)
    ledger_sum = db_session.scalar(
        select(func.coalesce(func.sum(InventoryTransaction.quantity), 0)).where(
            InventoryTransaction.product_id == prod["id"]
        )
    )
    loc_sum = db_session.scalar(
        select(func.coalesce(func.sum(InventoryLocationBalance.quantity), 0)).where(
            InventoryLocationBalance.product_id == prod["id"]
        )
    )
    db_prod = db_session.scalar(select(Product).where(Product.id == prod["id"]))
    assert Decimal(ledger_sum) == Decimal("13.0000")
    assert Decimal(loc_sum) == Decimal("13.0000")
    assert Decimal(db_prod.current_stock) == Decimal("13.0000")

    # 9. Reports & CSV / Excel (.xlsx) export verification
    exp_rep = client.get("/api/v1/reports/expiry", headers=h)
    assert exp_rep.status_code == 200
    assert exp_rep.json()["count"] >= 0

    csv_resp = client.get("/api/v1/reports/inventory-valuation?format=csv", headers=h)
    assert csv_resp.status_code == 200
    assert "SUP-SUGAR" in csv_resp.text

    xlsx_resp = client.get("/api/v1/reports/inventory-valuation?format=xlsx", headers=h)
    assert xlsx_resp.status_code == 200
    wb = load_workbook(io.BytesIO(xlsx_resp.content))
    ws = wb.active
    values = [[cell.value for cell in row] for row in ws.iter_rows()]
    assert values[0][0] == "Product Code"
    assert any(row[0] == "SUP-SUGAR" for row in values[1:])


def test_phase2_rbac_isolation(client, db_session, super_admin_auth):
    h_super = super_admin_auth["headers"]
    refs = _get_ref_ids(client, h_super)

    cashier = create_role_user_and_login(
        client, db_session, super_headers=h_super, role_name="Cashier", username="cashier_rbac"
    )
    waiter = create_role_user_and_login(
        client, db_session, super_headers=h_super, role_name="Waiter", username="waiter_rbac"
    )
    storekeeper = create_role_user_and_login(
        client, db_session, super_headers=h_super, role_name="Storekeeper", username="storekeeper_rbac"
    )

    # Cashier cannot create products or adjust inventory
    assert client.post(
        "/api/v1/products",
        headers=cashier["headers"],
        json={
            "product_code": "X1",
            "product_name": "Blocked",
            "category_id": refs["cats"]["Food"],
            "product_type": "food",
            "unit_id": refs["units"]["Plate"],
        },
    ).status_code == 403

    # Waiter cannot register suppliers
    assert client.post(
        "/api/v1/suppliers",
        headers=waiter["headers"],
        json={"supplier_code": "S-BLK", "supplier_name": "Blocked Supplier"},
    ).status_code == 403

    # Storekeeper cannot approve material Opening Balance / Stock Adjustment Increase without inventory.approve_adjustments
    prod = client.post(
        "/api/v1/products",
        headers=h_super,
        json={
            "product_code": "RBAC-PROD",
            "product_name": "RBAC Test Item",
            "category_id": refs["cats"]["Supplies"],
            "product_type": "supply",
            "unit_id": refs["units"]["Piece"],
        },
    ).json()
    adj_denied = client.post(
        "/api/v1/inventory/adjustments",
        headers=storekeeper["headers"],
        json={
            "product_id": prod["id"],
            "inventory_location_id": refs["locs"]["Main Store"],
            "adjustment_type": "Stock Adjustment Increase",
            "quantity": "5",
            "notes": "Storekeeper should not self-approve increase",
        },
    )
    assert adj_denied.status_code == 403
