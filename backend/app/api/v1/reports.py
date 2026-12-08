import csv
from datetime import date, timedelta
from decimal import Decimal
import io
from typing import Any, List, Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from openpyxl import Workbook
from openpyxl.styles import Font
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.permissions import require_permissions
from app.models.audit import SystemSetting
from app.models.catalog import Product
from app.models.inventory import (
    InventoryBatch,
    InventoryLocation,
    InventoryLocationBalance,
    InventoryTransaction,
    StockCount,
)
from app.models.purchasing import GoodsReceipt
from app.models.supplier import Supplier
from app.models.user import User
from app.schemas.reports import Phase2DashboardMetricsOut
from app.services.inventory_service import quant4


router = APIRouter(prefix="/reports", tags=["Inventory & Catalog Reports"])


def _format_report_response(
    *,
    filename_base: str,
    sheet_title: str,
    headers: List[str],
    rows: List[List[Any]],
    dict_rows: List[dict],
    export_format: Literal["json", "csv", "xlsx"],
):
    if export_format == "json":
        return {"rows": dict_rows, "count": len(dict_rows)}

    if export_format == "csv":
        buf = io.StringIO()
        # UTF-8 BOM ensures Excel opens Amharic Unicode cleanly
        buf.write("\ufeff")
        writer = csv.writer(buf)
        writer.writerow(headers)
        for r in rows:
            writer.writerow([str(v) if v is not None else "" for v in r])
        buf.seek(0)
        return StreamingResponse(
            iter([buf.getvalue()]),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{filename_base}.csv"'},
        )

    # Excel .xlsx export via openpyxl
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_title[:31]
    ws.append(headers)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    for r in rows:
        ws.append([float(v) if isinstance(v, Decimal) else (v if v is not None else "") for v in r])

    out = io.BytesIO()
    wb.save(out)
    out.seek(0)
    return StreamingResponse(
        out,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename_base}.xlsx"'},
    )


@router.get("/dashboard", response_model=Phase2DashboardMetricsOut, summary="Load real Phase 2 inventory, catalog, and supplier metrics")
def get_phase2_dashboard_metrics(
    current_user: User = Depends(require_permissions("dashboard.view")),
    db: Session = Depends(get_db),
):
    total_active_products = db.scalar(select(func.count(Product.id)).where(Product.is_active.is_(True))) or 0
    food_count = db.scalar(
        select(func.count(Product.id)).where(Product.is_active.is_(True), Product.product_type == "food")
    ) or 0
    drink_count = db.scalar(
        select(func.count(Product.id)).where(Product.is_active.is_(True), Product.product_type == "drink")
    ) or 0
    supply_count = db.scalar(
        select(func.count(Product.id)).where(Product.is_active.is_(True), Product.product_type == "supply")
    ) or 0
    active_suppliers = db.scalar(select(func.count(Supplier.id)).where(Supplier.is_active.is_(True))) or 0

    active_products = db.scalars(select(Product).where(Product.is_active.is_(True))).all()
    total_inv_value = Decimal("0")
    low_stock_count = 0
    for p in active_products:
        total_inv_value += Decimal(p.current_stock) * Decimal(p.weighted_avg_cost)
        if Decimal(p.minimum_stock) > 0 and Decimal(p.current_stock) <= Decimal(p.minimum_stock):
            low_stock_count += 1

    near_setting = db.scalar(select(SystemSetting).where(SystemSetting.setting_key == "near_expiry_alert_days"))
    near_days = int(near_setting.setting_value) if near_setting and near_setting.setting_value.isdigit() else 30
    today = date.today()
    near_cutoff = today + timedelta(days=near_days)

    expired_count = db.scalar(
        select(func.count(InventoryBatch.id)).where(
            InventoryBatch.quantity_remaining > 0,
            InventoryBatch.expiry_date.is_not(None),
            InventoryBatch.expiry_date < today,
        )
    ) or 0

    near_expiry_count = db.scalar(
        select(func.count(InventoryBatch.id)).where(
            InventoryBatch.quantity_remaining > 0,
            InventoryBatch.expiry_date.is_not(None),
            InventoryBatch.expiry_date >= today,
            InventoryBatch.expiry_date <= near_cutoff,
        )
    ) or 0

    recent_grs = db.scalars(select(GoodsReceipt).order_by(GoodsReceipt.created_at.desc()).limit(5)).all()
    recent_txs = db.scalars(
        select(InventoryTransaction).order_by(InventoryTransaction.created_at.desc()).limit(8)
    ).all()

    locations = db.scalars(select(InventoryLocation).where(InventoryLocation.is_active.is_(True))).all()
    stock_by_loc = []
    for loc in locations:
        bals = db.scalars(
            select(InventoryLocationBalance).where(InventoryLocationBalance.inventory_location_id == loc.id)
        ).all()
        loc_qty = sum((Decimal(b.quantity) for b in bals), Decimal("0"))
        loc_val = sum((Decimal(b.quantity) * Decimal(b.product.weighted_avg_cost) for b in bals), Decimal("0"))
        stock_by_loc.append(
            {
                "location_id": str(loc.id),
                "location_name": loc.location_name,
                "total_quantity": str(quant4(loc_qty)),
                "total_value": str(quant4(loc_val)),
                "sku_count": sum(1 for b in bals if Decimal(b.quantity) > 0),
            }
        )

    return Phase2DashboardMetricsOut(
        total_active_products=total_active_products,
        food_products_count=food_count,
        drink_products_count=drink_count,
        supply_products_count=supply_count,
        active_suppliers_count=active_suppliers,
        total_inventory_value=quant4(total_inv_value),
        low_stock_products_count=low_stock_count,
        near_expiry_batches_count=near_expiry_count,
        expired_batches_count=expired_count,
        recent_goods_receipts=[
            {
                "id": str(gr.id),
                "goods_receipt_number": gr.goods_receipt_number,
                "supplier_name": gr.supplier.supplier_name,
                "status": gr.status,
                "received_date": gr.received_date.isoformat(),
            }
            for gr in recent_grs
        ],
        recent_inventory_transactions=[
            {
                "id": str(tx.id),
                "transaction_number": tx.transaction_number,
                "product_name": tx.product.product_name,
                "location_name": tx.location.location_name,
                "transaction_type": tx.transaction_type,
                "quantity": str(tx.quantity),
                "created_at": tx.created_at.isoformat(),
            }
            for tx in recent_txs
        ],
        stock_by_location=stock_by_loc,
    )


@router.get("/products", summary="Product catalog report (JSON/CSV/XLSX)")
def report_products(
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    current_user: User = Depends(require_permissions("products.export")),
    db: Session = Depends(get_db),
):
    products = db.scalars(select(Product).order_by(Product.product_code.asc())).all()
    headers = [
        "Product Code", "Barcode", "Product Name", "Amharic Name", "Category",
        "Type", "Unit", "Purchase Price (ETB)", "Selling Price (ETB)", "WAC (ETB)",
        "Current Stock", "Minimum Stock", "Active",
    ]
    rows = []
    dict_rows = []
    for p in products:
        rows.append([
            p.product_code, p.barcode, p.product_name, p.product_name_am,
            p.category.category_name, p.product_type, p.unit.abbreviation,
            Decimal(p.purchase_price), Decimal(p.selling_price), Decimal(p.weighted_avg_cost),
            Decimal(p.current_stock), Decimal(p.minimum_stock), "Yes" if p.is_active else "No",
        ])
        dict_rows.append({
            "product_code": p.product_code,
            "barcode": p.barcode,
            "product_name": p.product_name,
            "product_name_am": p.product_name_am,
            "category_name": p.category.category_name,
            "product_type": p.product_type,
            "unit": p.unit.abbreviation,
            "purchase_price": str(p.purchase_price),
            "selling_price": str(p.selling_price),
            "weighted_avg_cost": str(p.weighted_avg_cost),
            "current_stock": str(p.current_stock),
            "minimum_stock": str(p.minimum_stock),
            "is_active": p.is_active,
        })
    return _format_report_response(
        filename_base="selam_product_catalog",
        sheet_title="Product Catalog",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )


@router.get("/suppliers", summary="Supplier directory report (JSON/CSV/XLSX)")
def report_suppliers(
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    current_user: User = Depends(require_permissions("suppliers.export")),
    db: Session = Depends(get_db),
):
    suppliers = db.scalars(select(Supplier).order_by(Supplier.supplier_code.asc())).all()
    headers = [
        "Supplier Code", "Supplier Name", "Amharic Name", "Contact Person",
        "Phone", "Email", "City", "TIN", "Payment Terms", "Active",
    ]
    rows = []
    dict_rows = []
    for s in suppliers:
        rows.append([
            s.supplier_code, s.supplier_name, s.supplier_name_am, s.contact_person,
            s.phone_number, s.email, s.city, s.tin_number, s.payment_terms,
            "Yes" if s.is_active else "No",
        ])
        dict_rows.append({
            "supplier_code": s.supplier_code,
            "supplier_name": s.supplier_name,
            "supplier_name_am": s.supplier_name_am,
            "contact_person": s.contact_person,
            "phone_number": s.phone_number,
            "email": s.email,
            "city": s.city,
            "tin_number": s.tin_number,
            "payment_terms": s.payment_terms,
            "is_active": s.is_active,
        })
    return _format_report_response(
        filename_base="selam_suppliers",
        sheet_title="Suppliers",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )


@router.get("/inventory-valuation", summary="Inventory valuation report using Weighted Average Cost")
def report_inventory_valuation(
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    current_user: User = Depends(require_permissions("inventory.reports.view")),
    db: Session = Depends(get_db),
):
    products = db.scalars(select(Product).where(Product.is_active.is_(True)).order_by(Product.product_name.asc())).all()
    headers = [
        "Product Code", "Product Name", "Category", "Type", "Unit",
        "Current Stock", "Weighted Avg Cost (ETB)", "Selling Price (ETB)",
        "Inventory Value (ETB)", "Potential Retail Value (ETB)",
    ]
    rows = []
    dict_rows = []
    for p in products:
        stock = Decimal(p.current_stock)
        wac = Decimal(p.weighted_avg_cost)
        sell = Decimal(p.selling_price)
        val = quant4(stock * wac)
        retail = quant4(stock * sell)
        rows.append([
            p.product_code, p.product_name, p.category.category_name, p.product_type,
            p.unit.abbreviation, stock, wac, sell, val, retail,
        ])
        dict_rows.append({
            "product_id": str(p.id),
            "product_code": p.product_code,
            "product_name": p.product_name,
            "category_name": p.category.category_name,
            "product_type": p.product_type,
            "unit_abbreviation": p.unit.abbreviation,
            "current_stock": str(stock),
            "weighted_avg_cost": str(wac),
            "selling_price": str(sell),
            "inventory_value": str(val),
            "potential_retail_value": str(retail),
        })
    return _format_report_response(
        filename_base="selam_inventory_valuation",
        sheet_title="Inventory Valuation",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )


@router.get("/low-stock", summary="Low-stock alert report")
def report_low_stock(
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    current_user: User = Depends(require_permissions("inventory.reports.view")),
    db: Session = Depends(get_db),
):
    products = db.scalars(
        select(Product).where(
            Product.is_active.is_(True),
            Product.minimum_stock > 0,
            Product.current_stock <= Product.minimum_stock,
        ).order_by(Product.product_name.asc())
    ).all()
    headers = ["Product Code", "Product Name", "Category", "Unit", "Current Stock", "Minimum Stock", "Deficit"]
    rows = []
    dict_rows = []
    for p in products:
        cur = Decimal(p.current_stock)
        mn = Decimal(p.minimum_stock)
        deficit = quant4(max(Decimal("0"), mn - cur))
        rows.append([p.product_code, p.product_name, p.category.category_name, p.unit.abbreviation, cur, mn, deficit])
        dict_rows.append({
            "product_id": str(p.id),
            "product_code": p.product_code,
            "product_name": p.product_name,
            "category_name": p.category.category_name,
            "unit_abbreviation": p.unit.abbreviation,
            "current_stock": str(cur),
            "minimum_stock": str(mn),
            "deficit": str(deficit),
        })
    return _format_report_response(
        filename_base="selam_low_stock",
        sheet_title="Low Stock",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )


@router.get("/expiry", summary="Near-expiry and expired inventory batches report")
def report_expiry(
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    current_user: User = Depends(require_permissions("inventory.reports.view")),
    db: Session = Depends(get_db),
):
    near_setting = db.scalar(select(SystemSetting).where(SystemSetting.setting_key == "near_expiry_alert_days"))
    near_days = int(near_setting.setting_value) if near_setting and near_setting.setting_value.isdigit() else 30
    today = date.today()
    cutoff = today + timedelta(days=near_days)

    batches = db.scalars(
        select(InventoryBatch)
        .where(
            InventoryBatch.quantity_remaining > 0,
            InventoryBatch.expiry_date.is_not(None),
            InventoryBatch.expiry_date <= cutoff,
        )
        .order_by(InventoryBatch.expiry_date.asc())
    ).all()

    headers = [
        "Product Code", "Product Name", "Location", "Batch Number",
        "Qty Remaining", "Unit Cost (ETB)", "Batch Value (ETB)", "Expiry Date", "Days Remaining", "Status",
    ]
    rows = []
    dict_rows = []
    for b in batches:
        days_left = (b.expiry_date - today).days
        st = "expired" if days_left < 0 else "near_expiry"
        qty = Decimal(b.quantity_remaining)
        cost = Decimal(b.unit_cost)
        val = quant4(qty * cost)
        rows.append([
            b.product.product_code, b.product.product_name, b.location.location_name,
            b.batch_number, qty, cost, val, b.expiry_date.isoformat(), days_left, st,
        ])
        dict_rows.append({
            "batch_id": str(b.id),
            "product_id": str(b.product_id),
            "product_code": b.product.product_code,
            "product_name": b.product.product_name,
            "location_name": b.location.location_name,
            "batch_number": b.batch_number,
            "quantity_remaining": str(qty),
            "unit_cost": str(cost),
            "batch_value": str(val),
            "expiry_date": b.expiry_date.isoformat(),
            "days_until_expiry": days_left,
            "status": st,
        })
    return _format_report_response(
        filename_base="selam_expiry_report",
        sheet_title="Expiry Report",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )


@router.get("/stock-movements", summary="Inventory movement ledger report")
def report_stock_movements(
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    current_user: User = Depends(require_permissions("inventory.reports.view")),
    db: Session = Depends(get_db),
):
    txs = db.scalars(select(InventoryTransaction).order_by(InventoryTransaction.created_at.desc()).limit(500)).all()
    headers = [
        "Transaction #", "Date (UTC)", "Product Code", "Product Name", "Location",
        "Type", "Quantity", "Unit Cost (ETB)", "Total Cost (ETB)", "Balance After", "Reference", "Performed By",
    ]
    rows = []
    dict_rows = []
    for t in txs:
        rows.append([
            t.transaction_number, t.created_at.isoformat(), t.product.product_code,
            t.product.product_name, t.location.location_name, t.transaction_type,
            Decimal(t.quantity), Decimal(t.unit_cost), Decimal(t.total_cost),
            Decimal(t.balance_after), t.reference_id, t.performed_by_user.full_name,
        ])
        dict_rows.append({
            "transaction_number": t.transaction_number,
            "created_at": t.created_at.isoformat(),
            "product_code": t.product.product_code,
            "product_name": t.product.product_name,
            "location_name": t.location.location_name,
            "transaction_type": t.transaction_type,
            "quantity": str(t.quantity),
            "unit_cost": str(t.unit_cost),
            "total_cost": str(t.total_cost),
            "balance_after": str(t.balance_after),
            "reference_id": t.reference_id,
            "performed_by": t.performed_by_user.full_name,
        })
    return _format_report_response(
        filename_base="selam_stock_movements",
        sheet_title="Stock Movements",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )


@router.get("/stock-count-variance", summary="Physical stock count variance report")
def report_stock_count_variance(
    export_format: Literal["json", "csv", "xlsx"] = Query(default="json", alias="format"),
    current_user: User = Depends(require_permissions("inventory.reports.view")),
    db: Session = Depends(get_db),
):
    counts = db.scalars(select(StockCount).order_by(StockCount.created_at.desc())).all()
    headers = [
        "Count #", "Count Date", "Location", "Status", "Product Code",
        "Product Name", "System Qty", "Counted Qty", "Variance Qty",
    ]
    rows = []
    dict_rows = []
    for sc in counts:
        for it in sc.items:
            rows.append([
                sc.count_number, sc.count_date.isoformat(), sc.location.location_name,
                sc.status, it.product.product_code, it.product.product_name,
                Decimal(it.system_quantity), Decimal(it.counted_quantity), Decimal(it.variance_quantity),
            ])
            dict_rows.append({
                "count_number": sc.count_number,
                "count_date": sc.count_date.isoformat(),
                "location_name": sc.location.location_name,
                "status": sc.status,
                "product_code": it.product.product_code,
                "product_name": it.product.product_name,
                "system_quantity": str(it.system_quantity),
                "counted_quantity": str(it.counted_quantity),
                "variance_quantity": str(it.variance_quantity),
            })
    return _format_report_response(
        filename_base="selam_stock_count_variance",
        sheet_title="Stock Count Variance",
        headers=headers,
        rows=rows,
        dict_rows=dict_rows,
        export_format=export_format,
    )
