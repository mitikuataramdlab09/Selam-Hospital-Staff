from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
import re
from typing import List, Optional
import uuid

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.deps import get_client_meta
from app.core.config import get_settings
from app.core.database import get_db
from app.core.permissions import require_permissions
from app.models.catalog import (
    Product,
    ProductCategory,
    ProductRecipe,
    RecipeIngredient,
    UnitOfMeasure,
)
from app.models.user import User
from app.schemas.catalog import (
    CategoryCreate,
    CategoryOut,
    CategoryUpdate,
    ProductCreate,
    ProductOut,
    ProductStatusUpdate,
    ProductUpdate,
    RecipeCreate,
    RecipeIngredientOut,
    RecipeOut,
    RecipeUpdate,
    UnitCreate,
    UnitOut,
)
from app.services.audit_service import record_audit_log


router = APIRouter(tags=["Product Catalog, Categories & Recipes"])

SAFE_PRODUCT_IMAGE_RE = re.compile(r"^product_[a-f0-9]{32}\.(png|jpg|webp)$")
Q4 = Decimal("0.0001")


def _detect_image_extension(data: bytes) -> Optional[str]:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def _to_category_out(cat: ProductCategory) -> CategoryOut:
    return CategoryOut(
        id=cat.id,
        category_name=cat.category_name,
        category_name_am=cat.category_name_am,
        description=cat.description,
        parent_category_id=cat.parent_category_id,
        parent_category_name=cat.parent_category.category_name if cat.parent_category else None,
        is_active=cat.is_active,
        created_at=cat.created_at,
        updated_at=cat.updated_at,
    )


def _to_product_out(prod: Product) -> ProductOut:
    return ProductOut(
        id=prod.id,
        product_code=prod.product_code,
        barcode=prod.barcode,
        product_name=prod.product_name,
        product_name_am=prod.product_name_am,
        description=prod.description,
        description_am=prod.description_am,
        category_id=prod.category_id,
        category_name=prod.category.category_name if prod.category else "",
        product_type=prod.product_type,
        menu_section=prod.menu_section,
        is_vegetarian=prod.is_vegetarian,
        is_available_for_service=prod.is_available_for_service,
        unit_id=prod.unit_id,
        unit_name=prod.unit.unit_name if prod.unit else "",
        unit_abbreviation=prod.unit.abbreviation if prod.unit else "",
        purchase_price=Decimal(prod.purchase_price),
        selling_price=Decimal(prod.selling_price),
        weighted_avg_cost=Decimal(prod.weighted_avg_cost),
        current_stock=Decimal(prod.current_stock),
        minimum_stock=Decimal(prod.minimum_stock),
        maximum_stock=Decimal(prod.maximum_stock) if prod.maximum_stock is not None else None,
        image_url=prod.image_url,
        expiry_tracking_enabled=prod.expiry_tracking_enabled,
        is_active=prod.is_active,
        is_low_stock=Decimal(prod.current_stock) <= Decimal(prod.minimum_stock) and Decimal(prod.minimum_stock) > Decimal("0"),
        has_recipe=prod.recipe is not None,
        created_at=prod.created_at,
        updated_at=prod.updated_at,
    )


def _convert_unit_factor(from_unit: UnitOfMeasure, to_unit: UnitOfMeasure) -> Decimal:
    """Return multiplier to convert 1 `from_unit` into `to_unit`, if compatible."""
    if from_unit.id == to_unit.id:
        return Decimal("1")
    from_root = from_unit.base_unit_id or from_unit.id
    to_root = to_unit.base_unit_id or to_unit.id
    if from_root != to_root:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Incompatible units: cannot convert '{from_unit.unit_name}' to '{to_unit.unit_name}'.",
        )
    return Decimal(from_unit.conversion_factor_to_base) / Decimal(to_unit.conversion_factor_to_base)


def _to_recipe_out(recipe: ProductRecipe) -> RecipeOut:
    ingredients_out: List[RecipeIngredientOut] = []
    total_cost = Decimal("0")

    for ing in recipe.ingredients:
        ing_prod = ing.ingredient_product
        ing_unit = ing.unit
        prod_unit = ing_prod.unit

        wastage_multiplier = Decimal("1") + (Decimal(ing.wastage_percentage) / Decimal("100"))
        effective_qty = (Decimal(ing.quantity_required) * wastage_multiplier).quantize(Q4, rounding=ROUND_HALF_UP)

        # Convert ingredient recipe quantity into ingredient product's stock unit for accurate cost
        try:
            factor = _convert_unit_factor(ing_unit, prod_unit)
        except HTTPException:
            factor = Decimal("1")

        unit_cost = Decimal(ing_prod.weighted_avg_cost) if Decimal(ing_prod.weighted_avg_cost) > 0 else Decimal(ing_prod.purchase_price)
        line_cost = (effective_qty * factor * unit_cost).quantize(Q4, rounding=ROUND_HALF_UP)
        total_cost += line_cost

        ingredients_out.append(
            RecipeIngredientOut(
                id=ing.id,
                ingredient_product_id=ing.ingredient_product_id,
                ingredient_product_code=ing_prod.product_code,
                ingredient_product_name=ing_prod.product_name,
                quantity_required=Decimal(ing.quantity_required),
                unit_id=ing.unit_id,
                unit_abbreviation=ing_unit.abbreviation,
                wastage_percentage=Decimal(ing.wastage_percentage),
                effective_quantity=effective_qty,
                unit_purchase_cost=unit_cost,
                estimated_line_cost=line_cost,
            )
        )

    total_cost = total_cost.quantize(Q4, rounding=ROUND_HALF_UP)
    unit_yield_cost = (total_cost / Decimal(recipe.yield_quantity)).quantize(Q4, rounding=ROUND_HALF_UP)

    return RecipeOut(
        id=recipe.id,
        product_id=recipe.product_id,
        product_code=recipe.product.product_code,
        product_name=recipe.product.product_name,
        recipe_name=recipe.recipe_name,
        preparation_instructions=recipe.preparation_instructions,
        yield_quantity=Decimal(recipe.yield_quantity),
        yield_unit_id=recipe.yield_unit_id,
        yield_unit_abbreviation=recipe.yield_unit.abbreviation,
        is_active=recipe.is_active,
        ingredients=ingredients_out,
        estimated_total_cost=total_cost,
        estimated_unit_cost=unit_yield_cost,
        created_at=recipe.created_at,
        updated_at=recipe.updated_at,
    )


# ---------------------------------------------------------------------------
# Units of Measure
# ---------------------------------------------------------------------------

@router.get("/units", response_model=List[UnitOut], summary="List units of measure")
def list_units(
    current_user: User = Depends(require_permissions("products.view")),
    db: Session = Depends(get_db),
):
    units = db.scalars(select(UnitOfMeasure).order_by(UnitOfMeasure.unit_name.asc())).all()
    return [UnitOut.model_validate(u) for u in units]


@router.post("/units", response_model=UnitOut, status_code=status.HTTP_201_CREATED, summary="Create a unit of measure")
def create_unit(
    payload: UnitCreate,
    request: Request,
    current_user: User = Depends(require_permissions("categories.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    name = payload.unit_name.strip()
    if db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.unit_name == name)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Unit '{name}' already exists.")

    if payload.base_unit_id:
        if not db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.id == payload.base_unit_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Base unit not found.")

    unit = UnitOfMeasure(
        unit_name=name,
        unit_name_am=payload.unit_name_am.strip() if payload.unit_name_am else None,
        abbreviation=payload.abbreviation.strip(),
        base_unit_id=payload.base_unit_id,
        conversion_factor_to_base=payload.conversion_factor_to_base,
    )
    db.add(unit)
    db.flush()
    record_audit_log(
        db,
        user_id=current_user.id,
        action="UNIT_CREATED",
        module_name="catalog",
        record_type="unit_of_measure",
        record_id=str(unit.id),
        description=f"Created unit '{unit.unit_name}' ({unit.abbreviation}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(unit)
    return UnitOut.model_validate(unit)


# ---------------------------------------------------------------------------
# Product Categories
# ---------------------------------------------------------------------------

@router.get("/categories", response_model=List[CategoryOut], summary="List product categories")
def list_categories(
    active_only: bool = Query(default=False),
    current_user: User = Depends(require_permissions("products.view")),
    db: Session = Depends(get_db),
):
    stmt = select(ProductCategory)
    if active_only:
        stmt = stmt.where(ProductCategory.is_active.is_(True))
    cats = db.scalars(stmt.order_by(ProductCategory.category_name.asc())).all()
    return [_to_category_out(c) for c in cats]


@router.post("/categories", response_model=CategoryOut, status_code=status.HTTP_201_CREATED, summary="Create product category")
def create_category(
    payload: CategoryCreate,
    request: Request,
    current_user: User = Depends(require_permissions("categories.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    name = payload.category_name.strip()
    if db.scalar(select(ProductCategory).where(ProductCategory.category_name == name)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Category '{name}' already exists.")

    if payload.parent_category_id:
        if not db.scalar(select(ProductCategory).where(ProductCategory.id == payload.parent_category_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Parent category not found.")

    cat = ProductCategory(
        category_name=name,
        category_name_am=payload.category_name_am.strip() if payload.category_name_am else None,
        description=payload.description.strip() if payload.description else None,
        parent_category_id=payload.parent_category_id,
        is_active=payload.is_active,
    )
    db.add(cat)
    db.flush()
    record_audit_log(
        db,
        user_id=current_user.id,
        action="CATEGORY_CREATED",
        module_name="catalog",
        record_type="product_category",
        record_id=str(cat.id),
        description=f"Created product category '{cat.category_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(cat)
    return _to_category_out(cat)


@router.put("/categories/{category_id}", response_model=CategoryOut, summary="Update product category")
def update_category(
    category_id: uuid.UUID,
    payload: CategoryUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("categories.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    cat = db.scalar(select(ProductCategory).where(ProductCategory.id == category_id))
    if cat is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Category not found.")

    if payload.category_name is not None:
        new_name = payload.category_name.strip()
        dup = db.scalar(
            select(ProductCategory).where(ProductCategory.category_name == new_name, ProductCategory.id != cat.id)
        )
        if dup:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Category '{new_name}' already exists.")
        cat.category_name = new_name
    if payload.category_name_am is not None:
        cat.category_name_am = payload.category_name_am.strip() or None
    if payload.description is not None:
        cat.description = payload.description.strip() or None
    if payload.parent_category_id is not None:
        if payload.parent_category_id == cat.id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Category cannot be its own parent.")
        cat.parent_category_id = payload.parent_category_id
    if payload.is_active is not None:
        cat.is_active = payload.is_active

    record_audit_log(
        db,
        user_id=current_user.id,
        action="CATEGORY_UPDATED",
        module_name="catalog",
        record_type="product_category",
        record_id=str(cat.id),
        description=f"Updated product category '{cat.category_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(cat)
    return _to_category_out(cat)


# ---------------------------------------------------------------------------
# Products
# ---------------------------------------------------------------------------

@router.get("/products", response_model=List[ProductOut], summary="List and filter products")
def list_products(
    search: Optional[str] = Query(default=None, max_length=120),
    category_id: Optional[uuid.UUID] = Query(default=None),
    product_type: Optional[str] = Query(default=None, max_length=32),
    menu_section: Optional[str] = Query(default=None, max_length=64),
    is_active: Optional[bool] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(require_permissions("products.view")),
    db: Session = Depends(get_db),
):
    stmt = select(Product)
    if search:
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                Product.product_name.ilike(pattern),
                Product.product_name_am.ilike(pattern),
                Product.product_code.ilike(pattern),
                Product.barcode.ilike(pattern),
            )
        )
    if category_id:
        stmt = stmt.where(Product.category_id == category_id)
    if product_type:
        stmt = stmt.where(Product.product_type == product_type.strip())
    if menu_section:
        stmt = stmt.where(Product.menu_section == menu_section.strip())
    if is_active is not None:
        stmt = stmt.where(Product.is_active.is_(is_active))

    products = db.scalars(
        stmt.order_by(Product.product_name.asc()).offset(offset).limit(limit)
    ).all()
    return [_to_product_out(p) for p in products]


@router.get("/products/barcode/{barcode}", response_model=ProductOut, summary="Lookup product by barcode")
def get_product_by_barcode(
    barcode: str,
    current_user: User = Depends(require_permissions("products.view")),
    db: Session = Depends(get_db),
):
    prod = db.scalar(select(Product).where(Product.barcode == barcode.strip()))
    if prod is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product barcode not found.")
    return _to_product_out(prod)


@router.post("/products", response_model=ProductOut, status_code=status.HTTP_201_CREATED, summary="Create a product")
def create_product(
    payload: ProductCreate,
    request: Request,
    current_user: User = Depends(require_permissions("products.create")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    code = payload.product_code.strip().upper()
    if db.scalar(select(Product).where(Product.product_code == code)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Product code '{code}' already exists.")

    barcode = payload.barcode.strip() if payload.barcode else None
    if barcode and db.scalar(select(Product).where(Product.barcode == barcode)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Barcode '{barcode}' already exists.")

    if not db.scalar(select(ProductCategory).where(ProductCategory.id == payload.category_id)):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Category not found.")
    if not db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.id == payload.unit_id)):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unit of measure not found.")

    prod = Product(
        product_code=code,
        barcode=barcode,
        product_name=payload.product_name.strip(),
        product_name_am=payload.product_name_am.strip() if payload.product_name_am else None,
        description=payload.description.strip() if payload.description else None,
        description_am=payload.description_am.strip() if payload.description_am else None,
        category_id=payload.category_id,
        product_type=payload.product_type,
        menu_section=payload.menu_section.strip() if payload.menu_section else None,
        is_vegetarian=payload.is_vegetarian,
        is_available_for_service=payload.is_available_for_service,
        unit_id=payload.unit_id,
        purchase_price=payload.purchase_price,
        selling_price=payload.selling_price,
        weighted_avg_cost=payload.purchase_price,
        current_stock=Decimal("0"),
        minimum_stock=payload.minimum_stock,
        maximum_stock=payload.maximum_stock,
        expiry_tracking_enabled=payload.expiry_tracking_enabled,
        is_active=True,
        created_by=current_user.id,
        updated_by=current_user.id,
    )
    db.add(prod)
    db.flush()

    record_audit_log(
        db,
        user_id=current_user.id,
        action="PRODUCT_CREATED",
        module_name="catalog",
        record_type="product",
        record_id=str(prod.id),
        description=f"Created product '{prod.product_name}' ({prod.product_code}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(prod)
    return _to_product_out(prod)


@router.get("/products/{product_id}", response_model=ProductOut, summary="Get product details")
def get_product(
    product_id: uuid.UUID,
    current_user: User = Depends(require_permissions("products.view")),
    db: Session = Depends(get_db),
):
    prod = db.scalar(select(Product).where(Product.id == product_id))
    if prod is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product not found.")
    return _to_product_out(prod)


@router.put("/products/{product_id}", response_model=ProductOut, summary="Update product details")
def update_product(
    product_id: uuid.UUID,
    payload: ProductUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("products.update")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    prod = db.scalar(select(Product).where(Product.id == product_id))
    if prod is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product not found.")

    if "barcode" in payload.model_fields_set:
        bc = payload.barcode.strip() if payload.barcode else None
        if bc:
            dup = db.scalar(select(Product).where(Product.barcode == bc, Product.id != prod.id))
            if dup:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Barcode '{bc}' is already used.")
        prod.barcode = bc

    if payload.product_name is not None:
        prod.product_name = payload.product_name.strip()
    if payload.product_name_am is not None:
        prod.product_name_am = payload.product_name_am.strip() or None
    if payload.description is not None:
        prod.description = payload.description.strip() or None
    if payload.description_am is not None:
        prod.description_am = payload.description_am.strip() or None
    if payload.category_id is not None:
        if not db.scalar(select(ProductCategory).where(ProductCategory.id == payload.category_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Category not found.")
        prod.category_id = payload.category_id
    if payload.product_type is not None:
        prod.product_type = payload.product_type
    if payload.menu_section is not None:
        prod.menu_section = payload.menu_section.strip() or None
    if payload.is_vegetarian is not None:
        prod.is_vegetarian = payload.is_vegetarian
    if payload.is_available_for_service is not None:
        prod.is_available_for_service = payload.is_available_for_service
    if payload.unit_id is not None:
        if not db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.id == payload.unit_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unit not found.")
        prod.unit_id = payload.unit_id
    if payload.purchase_price is not None:
        prod.purchase_price = payload.purchase_price
    if payload.selling_price is not None:
        prod.selling_price = payload.selling_price
    if payload.minimum_stock is not None:
        prod.minimum_stock = payload.minimum_stock
    if "maximum_stock" in payload.model_fields_set:
        prod.maximum_stock = payload.maximum_stock
    if payload.expiry_tracking_enabled is not None:
        prod.expiry_tracking_enabled = payload.expiry_tracking_enabled

    prod.updated_by = current_user.id

    record_audit_log(
        db,
        user_id=current_user.id,
        action="PRODUCT_UPDATED",
        module_name="catalog",
        record_type="product",
        record_id=str(prod.id),
        description=f"Updated product '{prod.product_name}' ({prod.product_code}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(prod)
    return _to_product_out(prod)


@router.patch("/products/{product_id}/status", response_model=ProductOut, summary="Activate or deactivate a product")
def update_product_status(
    product_id: uuid.UUID,
    payload: ProductStatusUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("products.deactivate")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    prod = db.scalar(select(Product).where(Product.id == product_id))
    if prod is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product not found.")

    prod.is_active = payload.is_active
    prod.updated_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        action="PRODUCT_ACTIVATED" if payload.is_active else "PRODUCT_DEACTIVATED",
        module_name="catalog",
        record_type="product",
        record_id=str(prod.id),
        description=f"{'Activated' if payload.is_active else 'Deactivated'} product '{prod.product_name}' ({prod.product_code}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(prod)
    return _to_product_out(prod)


@router.post("/products/{product_id}/image", response_model=ProductOut, summary="Upload validated product image")
async def upload_product_image(
    product_id: uuid.UUID,
    request: Request,
    file: UploadFile = File(...),
    current_user: User = Depends(require_permissions("products.update")),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    ip_address, user_agent = get_client_meta(request)
    prod = db.scalar(select(Product).where(Product.id == product_id))
    if prod is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product not found.")

    raw = await file.read(settings.MAX_LOGO_SIZE_BYTES + 1)
    if not raw:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded image is empty.")
    if len(raw) > settings.MAX_LOGO_SIZE_BYTES:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Image exceeds 2 MB limit.")

    ext = _detect_image_extension(raw)
    if ext is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Allowed image formats: PNG, JPEG, WEBP.")

    prod_dir = (Path(settings.UPLOAD_DIR) / "products").resolve()
    prod_dir.mkdir(parents=True, exist_ok=True)
    safe_filename = f"product_{uuid.uuid4().hex}.{ext}"
    target_path = (prod_dir / safe_filename).resolve()
    if not target_path.is_relative_to(prod_dir):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid upload path.")
    target_path.write_bytes(raw)

    prod.image_url = f"{settings.API_V1_PREFIX}/products/image/{safe_filename}"
    prod.updated_by = current_user.id
    record_audit_log(
        db,
        user_id=current_user.id,
        action="PRODUCT_IMAGE_UPDATED",
        module_name="catalog",
        record_type="product",
        record_id=str(prod.id),
        description=f"Uploaded image for product '{prod.product_name}' ({safe_filename}).",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.refresh(prod)
    return _to_product_out(prod)


@router.get("/products/image/{filename}", summary="Serve uploaded product image securely")
def get_product_image(filename: str):
    if not SAFE_PRODUCT_IMAGE_RE.match(filename):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Image not found.")
    settings = get_settings()
    prod_dir = (Path(settings.UPLOAD_DIR) / "products").resolve()
    file_path = (prod_dir / filename).resolve()
    if not file_path.is_relative_to(prod_dir) or not file_path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Image not found.")
    return FileResponse(path=str(file_path))


# ---------------------------------------------------------------------------
# Recipes & Ingredients
# ---------------------------------------------------------------------------

def _validate_recipe_ingredients(db: Session, product_id: uuid.UUID, ingredients) -> None:
    seen_ing = set()
    for item in ingredients:
        if item.ingredient_product_id == product_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A product recipe cannot reference the product itself as an ingredient.",
            )
        if item.ingredient_product_id in seen_ing:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Duplicate ingredient product in recipe.",
            )
        seen_ing.add(item.ingredient_product_id)

        ing_prod = db.scalar(select(Product).where(Product.id == item.ingredient_product_id))
        if ing_prod is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Ingredient product '{item.ingredient_product_id}' not found.",
            )
        ing_unit = db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.id == item.unit_id))
        if ing_unit is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ingredient unit not found.")
        _convert_unit_factor(ing_unit, ing_prod.unit)


@router.get("/recipes", response_model=List[RecipeOut], summary="List all product recipes and cost estimates")
def list_recipes(
    current_user: User = Depends(require_permissions("recipes.view")),
    db: Session = Depends(get_db),
):
    recipes = db.scalars(select(ProductRecipe).order_by(ProductRecipe.recipe_name.asc())).all()
    return [_to_recipe_out(r) for r in recipes]


@router.post("/recipes", response_model=RecipeOut, status_code=status.HTTP_201_CREATED, summary="Create a product recipe")
def create_recipe(
    payload: RecipeCreate,
    request: Request,
    current_user: User = Depends(require_permissions("recipes.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    product = db.scalar(select(Product).where(Product.id == payload.product_id))
    if product is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target product not found.")
    if db.scalar(select(ProductRecipe).where(ProductRecipe.product_id == payload.product_id)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This product already has a recipe.")
    if not db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.id == payload.yield_unit_id)):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Yield unit not found.")

    _validate_recipe_ingredients(db, payload.product_id, payload.ingredients)

    recipe = ProductRecipe(
        product_id=payload.product_id,
        recipe_name=payload.recipe_name.strip(),
        preparation_instructions=payload.preparation_instructions.strip() if payload.preparation_instructions else None,
        yield_quantity=payload.yield_quantity,
        yield_unit_id=payload.yield_unit_id,
        is_active=payload.is_active,
    )
    db.add(recipe)
    db.flush()

    for ing in payload.ingredients:
        db.add(
            RecipeIngredient(
                recipe_id=recipe.id,
                ingredient_product_id=ing.ingredient_product_id,
                quantity_required=ing.quantity_required,
                unit_id=ing.unit_id,
                wastage_percentage=ing.wastage_percentage,
            )
        )

    record_audit_log(
        db,
        user_id=current_user.id,
        action="RECIPE_CREATED",
        module_name="recipes",
        record_type="product_recipe",
        record_id=str(recipe.id),
        description=f"Created recipe '{recipe.recipe_name}' for product '{product.product_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(recipe)
    recipe = db.scalar(select(ProductRecipe).where(ProductRecipe.id == recipe.id))
    return _to_recipe_out(recipe)


@router.get("/recipes/{recipe_id}", response_model=RecipeOut, summary="Get recipe details")
def get_recipe(
    recipe_id: uuid.UUID,
    current_user: User = Depends(require_permissions("recipes.view")),
    db: Session = Depends(get_db),
):
    recipe = db.scalar(select(ProductRecipe).where(ProductRecipe.id == recipe_id))
    if recipe is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Recipe not found.")
    return _to_recipe_out(recipe)


@router.put("/recipes/{recipe_id}", response_model=RecipeOut, summary="Update recipe and ingredients")
def update_recipe(
    recipe_id: uuid.UUID,
    payload: RecipeUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("recipes.manage")),
    db: Session = Depends(get_db),
):
    ip_address, user_agent = get_client_meta(request)
    recipe = db.scalar(select(ProductRecipe).where(ProductRecipe.id == recipe_id))
    if recipe is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Recipe not found.")

    if payload.recipe_name is not None:
        recipe.recipe_name = payload.recipe_name.strip()
    if payload.preparation_instructions is not None:
        recipe.preparation_instructions = payload.preparation_instructions.strip() or None
    if payload.yield_quantity is not None:
        recipe.yield_quantity = payload.yield_quantity
    if payload.yield_unit_id is not None:
        if not db.scalar(select(UnitOfMeasure).where(UnitOfMeasure.id == payload.yield_unit_id)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Yield unit not found.")
        recipe.yield_unit_id = payload.yield_unit_id
    if payload.is_active is not None:
        recipe.is_active = payload.is_active

    if payload.ingredients is not None:
        if len(payload.ingredients) == 0:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Recipe must include at least one ingredient.")
        _validate_recipe_ingredients(db, recipe.product_id, payload.ingredients)
        recipe.ingredients.clear()
        db.flush()
        for ing in payload.ingredients:
            recipe.ingredients.append(
                RecipeIngredient(
                    recipe_id=recipe.id,
                    ingredient_product_id=ing.ingredient_product_id,
                    quantity_required=ing.quantity_required,
                    unit_id=ing.unit_id,
                    wastage_percentage=ing.wastage_percentage,
                )
            )

    record_audit_log(
        db,
        user_id=current_user.id,
        action="RECIPE_UPDATED",
        module_name="recipes",
        record_type="product_recipe",
        record_id=str(recipe.id),
        description=f"Updated recipe '{recipe.recipe_name}'.",
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.commit()
    db.expire(recipe)
    recipe = db.scalar(select(ProductRecipe).where(ProductRecipe.id == recipe.id))
    return _to_recipe_out(recipe)
