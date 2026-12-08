import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import express, { type Request, type Response, type Router } from "express";
import { recordAuditLog, resolveUploadsDir } from "../db.ts";
import {
  addisDateNow,
  type AuthedRequest,
  decodeBase64DataUrl,
  emitOwnerUpdate,
  fromCents,
  fromMilliQty,
  type ModuleDeps,
  nextDocNumber,
  parseMultipartSingleFile,
  saveValidatedUploadFile,
  toCents,
  toMilliQty,
  utcNowIso,
} from "./common.ts";

const SAFE_PRODUCT_IMG_RE = /^prod_[a-f0-9]{32}\.(png|jpg|webp)$/;

export function syncProductAvailabilityFromStock(db: DatabaseSync, productId: string, actorId?: string | null): void {
  const prod = db.prepare("SELECT * FROM products WHERE id = ?").get(productId) as any;
  if (!prod) return;

  const totalMilli = (
    db
      .prepare("SELECT COALESCE(SUM(CAST(ROUND(CAST(quantity AS REAL) * 1000) AS INTEGER)), 0) as s FROM inventory_balances WHERE product_id = ?")
      .get(productId) as { s: number }
  ).s;

  const newStockStr = fromMilliQty(totalMilli);
  const now = utcNowIso();
  db.prepare("UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?").run(newStockStr, now, productId);

  if (!prod.is_active) return;
  if (["DISABLED", "ARCHIVED", "TEMPORARILY_UNAVAILABLE", "PREPARATION_UNAVAILABLE"].includes(prod.availability_status)) {
    return;
  }

  // Only auto-manage stock-out if product has inventory tracking balances or auto_stockout_enabled
  const hasBalances = (db.prepare("SELECT COUNT(*) as c FROM inventory_balances WHERE product_id = ?").get(productId) as { c: number }).c > 0;
  const hasRecipe = (db.prepare("SELECT COUNT(*) as c FROM recipes WHERE product_id = ? AND is_active = 1").get(productId) as { c: number }).c > 0;
  const minMilli = toMilliQty(prod.minimum_stock);

  let nextStatus = prod.availability_status;
  let availableForService = prod.is_available_for_service;

  if (hasRecipe) {
    // Check if any active recipe ingredient is out of stock
    const ings = db
      .prepare(
        `SELECT ri.ingredient_product_id, ri.quantity_required, ri.wastage_percentage, p.current_stock
         FROM recipe_ingredients ri
         JOIN recipes r ON r.id = ri.recipe_id
         JOIN products p ON p.id = ri.ingredient_product_id
         WHERE r.product_id = ? AND r.is_active = 1`
      )
      .all(productId) as Array<{ ingredient_product_id: string; quantity_required: string; wastage_percentage: string; current_stock: string }>;

    const ingHasBalances = ings.some(
      (i) => (db.prepare("SELECT COUNT(*) as c FROM inventory_balances WHERE product_id = ?").get(i.ingredient_product_id) as { c: number }).c > 0
    );
    if (ingHasBalances) {
      const missing = ings.some((i) => {
        const reqMilli = Math.round(toMilliQty(i.quantity_required) * (1 + Number(i.wastage_percentage || 0) / 100));
        return toMilliQty(i.current_stock) < reqMilli;
      });
      if (missing && prod.auto_stockout_enabled) {
        nextStatus = "OUT_OF_STOCK";
        availableForService = 0;
      } else if (!missing && prod.availability_status === "OUT_OF_STOCK") {
        nextStatus = "AVAILABLE";
        availableForService = 1;
      }
    }
  } else if (hasBalances && prod.auto_stockout_enabled) {
    if (totalMilli <= 0) {
      nextStatus = "OUT_OF_STOCK";
      availableForService = 0;
    } else if (minMilli > 0 && totalMilli <= minMilli) {
      nextStatus = "LOW_STOCK";
      availableForService = 1;
    } else if (prod.availability_status === "OUT_OF_STOCK" || prod.availability_status === "LOW_STOCK") {
      nextStatus = "AVAILABLE";
      availableForService = 1;
    }
  }

  if (nextStatus !== prod.availability_status || availableForService !== prod.is_available_for_service) {
    db.prepare("UPDATE products SET availability_status = ?, is_available_for_service = ?, updated_at = ? WHERE id = ?").run(
      nextStatus,
      availableForService,
      now,
      productId
    );
    db.prepare(
      "INSERT INTO product_availability_logs (id, product_id, previous_status, new_status, reason, trigger_source, changed_by, created_at) VALUES (?, ?, ?, ?, ?, 'stock_sync', ?, ?)"
    ).run(
      crypto.randomUUID(),
      productId,
      prod.availability_status,
      nextStatus,
      nextStatus === "OUT_OF_STOCK" ? "Auto-updated from stock balance reaching zero." : "Auto-synced from inventory balance.",
      actorId ?? null,
      now
    );
    emitOwnerUpdate("product_availability", { product_id: productId, availability_status: nextStatus });
  }
}

export function formatProductOut(db: DatabaseSync, row: any) {
  const images = db
    .prepare("SELECT * FROM product_images WHERE product_id = ? ORDER BY is_primary DESC, sort_order ASC, created_at DESC")
    .all(row.id) as Array<any>;
  const activeImages = images.filter((i) => i.status === "active");
  const primaryImg = activeImages.find((i) => i.is_primary) || activeImages[0];
  const hasRecipe = Boolean(
    db.prepare("SELECT 1 FROM recipes WHERE product_id = ? AND is_active = 1 LIMIT 1").get(row.id)
  );
  const currMilli = toMilliQty(row.current_stock);
  const minMilli = toMilliQty(row.minimum_stock);
  return {
    id: row.id,
    product_code: row.product_code,
    barcode: row.barcode,
    product_name: row.product_name,
    product_name_am: row.product_name_am,
    description: row.description,
    description_am: row.description_am,
    category_id: row.category_id,
    category_name: row.category_name || "Uncategorized",
    product_type: row.product_type,
    menu_section: row.menu_section,
    is_vegetarian: Boolean(row.is_vegetarian),
    is_available_for_service: Boolean(row.is_available_for_service),
    availability_status: row.availability_status || (row.is_active ? "AVAILABLE" : "DISABLED"),
    unavailable_reason: row.unavailable_reason || null,
    unavailable_until: row.unavailable_until || null,
    auto_stockout_enabled: Boolean(row.auto_stockout_enabled ?? 1),
    unit_id: row.unit_id,
    unit_name: row.unit_name || "Piece",
    unit_abbreviation: row.unit_abbreviation || "pcs",
    purchase_price: row.purchase_price,
    selling_price: row.selling_price,
    weighted_avg_cost: row.weighted_avg_cost,
    current_stock: row.current_stock,
    minimum_stock: row.minimum_stock,
    maximum_stock: row.maximum_stock,
    image_url: primaryImg?.image_url || row.image_url || null,
    thumbnail_url: primaryImg?.thumbnail_url || row.thumbnail_url || row.image_url || null,
    images: images.map((img) => ({
      ...img,
      is_primary: Boolean(img.is_primary),
    })),
    expiry_tracking_enabled: Boolean(row.expiry_tracking_enabled),
    is_active: Boolean(row.is_active),
    is_low_stock: minMilli > 0 && currMilli <= minMilli,
    has_recipe: hasRecipe,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function mountCatalogAndImagesModule(router: Router, deps: ModuleDeps): void {
  const { getDatabase, requireAuth, requirePermissions } = deps;

  // =========================================================================
  // CATEGORIES & UNITS
  // =========================================================================
  router.get("/categories", requirePermissions("products.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT c.*, p.category_name as parent_category_name
         FROM product_categories c
         LEFT JOIN product_categories p ON p.id = c.parent_category_id
         ORDER BY c.category_name ASC`
      )
      .all() as Array<any>;
    res.json(rows.map((r) => ({ ...r, is_active: Boolean(r.is_active) })));
  });

  router.post("/categories", requirePermissions("categories.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const name = String(b.category_name || "").trim();
    if (!name) {
      res.status(422).json({ detail: "Category name is required." });
      return;
    }
    if (db.prepare("SELECT id FROM product_categories WHERE LOWER(category_name) = LOWER(?)").get(name)) {
      res.status(409).json({ detail: "A category with this name already exists." });
      return;
    }
    const id = crypto.randomUUID();
    const now = utcNowIso();
    db.prepare(
      "INSERT INTO product_categories (id, category_name, category_name_am, description, parent_category_id, is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)"
    ).run(id, name, b.category_name_am?.trim() || null, b.description?.trim() || null, b.parent_category_id || null, now);
    const created = db
      .prepare(
        `SELECT c.*, p.category_name as parent_category_name
         FROM product_categories c LEFT JOIN product_categories p ON p.id = c.parent_category_id WHERE c.id = ?`
      )
      .get(id) as any;
    res.status(201).json({ ...created, is_active: Boolean(created.is_active) });
  });

  router.put("/categories/:id", requirePermissions("categories.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const existing = db.prepare("SELECT * FROM product_categories WHERE id = ?").get(req.params.id) as any;
    if (!existing) {
      res.status(404).json({ detail: "Category not found." });
      return;
    }
    const b = (req.body || {}) as Record<string, any>;
    db.prepare(
      "UPDATE product_categories SET category_name = COALESCE(?, category_name), category_name_am = COALESCE(?, category_name_am), description = COALESCE(?, description), is_active = COALESCE(?, is_active) WHERE id = ?"
    ).run(
      b.category_name?.trim() || null,
      b.category_name_am !== undefined ? b.category_name_am?.trim() || null : null,
      b.description !== undefined ? b.description?.trim() || null : null,
      b.is_active !== undefined ? (b.is_active ? 1 : 0) : null,
      req.params.id
    );
    const updated = db.prepare("SELECT * FROM product_categories WHERE id = ?").get(req.params.id) as any;
    res.json({ ...updated, is_active: Boolean(updated.is_active) });
  });

  router.get("/units", requirePermissions("products.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db.prepare("SELECT * FROM units_of_measure ORDER BY unit_name ASC").all() as Array<any>;
    res.json(rows.map((u) => ({ ...u, is_active: Boolean(u.is_active) })));
  });

  router.post("/units", requirePermissions("categories.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const unitName = String(b.unit_name || "").trim();
    const abbr = String(b.abbreviation || "").trim();
    if (!unitName || !abbr) {
      res.status(422).json({ detail: "Unit name and abbreviation are required." });
      return;
    }
    if (db.prepare("SELECT id FROM units_of_measure WHERE LOWER(unit_name) = LOWER(?)").get(unitName)) {
      res.status(409).json({ detail: "Unit of measure already exists." });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO units_of_measure (id, unit_name, unit_name_am, abbreviation, base_unit_id, conversion_factor_to_base, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)"
    ).run(
      id,
      unitName,
      b.unit_name_am?.trim() || null,
      abbr,
      b.base_unit_id || null,
      String(b.conversion_factor_to_base || "1.000000"),
      utcNowIso()
    );
    const created = db.prepare("SELECT * FROM units_of_measure WHERE id = ?").get(id) as any;
    res.status(201).json({ ...created, is_active: Boolean(created.is_active) });
  });

  // =========================================================================
  // PRODUCTS CATALOG & "ADD OTHER"
  // =========================================================================
  function queryProducts(db: DatabaseSync, query: Record<string, any>) {
    const conds: string[] = [];
    const args: Array<string | number> = [];
    if (query.is_active === "true") conds.push("p.is_active = 1");
    if (query.is_active === "false") conds.push("p.is_active = 0");
    if (query.product_type) {
      conds.push("p.product_type = ?");
      args.push(String(query.product_type));
    }
    if (query.category_id) {
      conds.push("p.category_id = ?");
      args.push(String(query.category_id));
    }
    if (query.availability_status) {
      conds.push("p.availability_status = ?");
      args.push(String(query.availability_status));
    }
    if (query.search && String(query.search).trim()) {
      const pat = `%${String(query.search).trim().toLowerCase()}%`;
      conds.push(
        "(LOWER(p.product_name) LIKE ? OR LOWER(COALESCE(p.product_name_am,'')) LIKE ? OR LOWER(p.product_code) LIKE ? OR LOWER(COALESCE(p.barcode,'')) LIKE ?)"
      );
      args.push(pat, pat, pat, pat);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const rows = db
      .prepare(
        `SELECT p.*, c.category_name, u.unit_name, u.abbreviation as unit_abbreviation
         FROM products p
         LEFT JOIN product_categories c ON c.id = p.category_id
         LEFT JOIN units_of_measure u ON u.id = p.unit_id
         ${where}
         ORDER BY p.product_name ASC`
      )
      .all(...args) as Array<any>;
    return rows.map((r) => formatProductOut(db, r));
  }

  router.get("/products", requirePermissions("products.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(queryProducts(db, req.query as Record<string, any>));
  });

  router.get("/catalog/products", requirePermissions("products.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    res.json(queryProducts(db, { ...req.query, is_active: req.query.is_active || "true" }));
  });

  router.get("/customer-menu", requireAuth, (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT p.*, c.category_name, c.category_name_am, u.unit_name, u.abbreviation as unit_abbreviation
         FROM products p
         LEFT JOIN product_categories c ON c.id = p.category_id
         LEFT JOIN units_of_measure u ON u.id = p.unit_id
         WHERE p.is_active = 1 AND p.product_type IN ('food', 'drink', 'other')
           AND p.availability_status NOT IN ('DISABLED', 'ARCHIVED')
         ORDER BY c.category_name ASC, p.product_name ASC`
      )
      .all() as Array<any>;
    res.json(
      rows.map((r) => ({
        ...formatProductOut(db, r),
        category_name_am: r.category_name_am || null,
      }))
    );
  });

  router.post("/products", requirePermissions("products.create"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    const name = String(b.product_name || "").trim();
    if (!name) {
      res.status(422).json({ detail: "Product name is required." });
      return;
    }

    let code = String(b.product_code || "").trim().toUpperCase();
    if (!code) {
      code = nextDocNumber(db, "products", "product_code", "PRD-", 4);
    }
    if (db.prepare("SELECT id FROM products WHERE LOWER(product_code) = LOWER(?)").get(code)) {
      res.status(409).json({ detail: `Product code '${code}' already exists.` });
      return;
    }
    if (!b.allow_duplicate_name && db.prepare("SELECT id FROM products WHERE LOWER(product_name) = LOWER(?)").get(name)) {
      res.status(409).json({ detail: `A product named '${name}' already exists. Rename or verify existing item.` });
      return;
    }

    let categoryId = String(b.category_id || "").trim();
    if (!categoryId && b.new_category_name && String(b.new_category_name).trim()) {
      const catName = String(b.new_category_name).trim();
      const existingCat = db.prepare("SELECT id FROM product_categories WHERE LOWER(category_name) = LOWER(?)").get(catName) as { id: string } | undefined;
      if (existingCat) {
        categoryId = existingCat.id;
      } else {
        categoryId = crypto.randomUUID();
        db.prepare(
          "INSERT INTO product_categories (id, category_name, category_name_am, is_active, created_at) VALUES (?, ?, ?, 1, ?)"
        ).run(categoryId, catName, b.new_category_name_am?.trim() || null, utcNowIso());
      }
    }
    if (!categoryId) {
      const fallbackCat = db.prepare("SELECT id FROM product_categories LIMIT 1").get() as { id: string } | undefined;
      categoryId = fallbackCat?.id || "";
    }

    let unitId = String(b.unit_id || "").trim();
    if (!unitId) {
      const fallbackUnit = db.prepare("SELECT id FROM units_of_measure LIMIT 1").get() as { id: string } | undefined;
      unitId = fallbackUnit?.id || "";
    }

    const id = crypto.randomUUID();
    const now = utcNowIso();
    const purchasePrice = fromCents(toCents(b.purchase_price || 0));
    const sellingPrice = fromCents(toCents(b.selling_price || 0));
    const initStock = fromMilliQty(toMilliQty(b.initial_stock || b.current_stock || 0));
    const minStock = fromMilliQty(toMilliQty(b.minimum_stock || 0));
    const availableForService = b.is_available_for_service === false ? 0 : 1;
    const availStatus = availableForService ? "AVAILABLE" : "TEMPORARILY_UNAVAILABLE";

    db.prepare(
      `INSERT INTO products (
        id, product_code, barcode, product_name, product_name_am, description, description_am,
        category_id, product_type, menu_section, is_vegetarian, is_available_for_service,
        availability_status, auto_stockout_enabled, unit_id, purchase_price, selling_price,
        weighted_avg_cost, current_stock, minimum_stock, maximum_stock,
        expiry_tracking_enabled, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      id,
      code,
      b.barcode?.trim() || null,
      name,
      b.product_name_am?.trim() || null,
      b.description?.trim() || null,
      b.description_am?.trim() || null,
      categoryId,
      b.product_type || "food",
      b.menu_section?.trim() || null,
      b.is_vegetarian ? 1 : 0,
      availableForService,
      availStatus,
      b.auto_stockout_enabled === false ? 0 : 1,
      unitId,
      purchasePrice,
      sellingPrice,
      purchasePrice,
      initStock,
      minStock,
      b.maximum_stock ? fromMilliQty(toMilliQty(b.maximum_stock)) : null,
      b.expiry_tracking_enabled ? 1 : 0,
      now,
      now
    );

    // If initial stock > 0, record opening inventory balance cleanly in Cafeteria Counter or specified location
    if (toMilliQty(initStock) > 0) {
      const loc = (b.inventory_location_id
        ? db.prepare("SELECT id FROM inventory_locations WHERE id = ?").get(b.inventory_location_id)
        : db.prepare("SELECT id FROM inventory_locations WHERE location_name = 'Cafeteria Counter' OR location_name = 'Main Store' LIMIT 1").get()) as
        | { id: string }
        | undefined;
      if (loc) {
        db.prepare(
          "INSERT OR IGNORE INTO inventory_balances (id, product_id, inventory_location_id, quantity, weighted_avg_cost, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
        ).run(crypto.randomUUID(), id, loc.id, initStock, purchasePrice, now);
        db.prepare(
          `INSERT INTO inventory_transactions (
            id, transaction_number, product_id, inventory_location_id, transaction_type,
            quantity, unit_cost, total_cost, balance_after, reference_type, reference_id, notes, performed_by, created_at
          ) VALUES (?, ?, ?, ?, 'Opening Balance', ?, ?, ?, ?, 'product', ?, 'Initial stock on product creation', ?, ?)`
        ).run(
          crypto.randomUUID(),
          nextDocNumber(db, "inventory_transactions", "transaction_number", "INV-"),
          id,
          loc.id,
          initStock,
          purchasePrice,
          fromCents(Math.round((toMilliQty(initStock) / 1000) * toCents(purchasePrice))),
          initStock,
          id,
          req.currentUser!.id,
          now
        );
      }
    }

    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: req.currentUser!.role_name,
      action: "PRODUCT_CREATED",
      moduleName: "catalog",
      recordType: "product",
      recordId: id,
      description: `Created product ${code} (${name}) at ${sellingPrice} ETB.`,
    });
    emitOwnerUpdate("catalog_updated", { product_id: id });

    const created = db
      .prepare(
        `SELECT p.*, c.category_name, u.unit_name, u.abbreviation as unit_abbreviation
         FROM products p LEFT JOIN product_categories c ON c.id = p.category_id LEFT JOIN units_of_measure u ON u.id = p.unit_id WHERE p.id = ?`
      )
      .get(id);
    res.status(201).json(formatProductOut(db, created));
  });

  router.put("/products/:id", requirePermissions("products.update"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const existing = db.prepare("SELECT * FROM products WHERE id = ?").get(req.params.id) as any;
    if (!existing) {
      res.status(404).json({ detail: "Product not found." });
      return;
    }
    const b = (req.body || {}) as Record<string, any>;
    const now = utcNowIso();
    const availForService =
      b.is_available_for_service !== undefined
        ? b.is_available_for_service
          ? 1
          : 0
        : existing.is_available_for_service;
    let nextAvailStatus = existing.availability_status;
    if (b.availability_status) {
      nextAvailStatus = String(b.availability_status);
    } else if (b.is_available_for_service !== undefined) {
      nextAvailStatus = b.is_available_for_service ? "AVAILABLE" : "TEMPORARILY_UNAVAILABLE";
    }

    db.prepare(
      `UPDATE products SET
        barcode = ?, product_name = ?, product_name_am = ?, description = ?, description_am = ?,
        category_id = ?, product_type = ?, menu_section = ?, is_vegetarian = ?,
        is_available_for_service = ?, availability_status = ?, unavailable_reason = ?,
        unit_id = ?, purchase_price = ?, selling_price = ?, minimum_stock = ?,
        expiry_tracking_enabled = ?, auto_stockout_enabled = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      b.barcode !== undefined ? b.barcode?.trim() || null : existing.barcode,
      b.product_name !== undefined ? String(b.product_name).trim() : existing.product_name,
      b.product_name_am !== undefined ? b.product_name_am?.trim() || null : existing.product_name_am,
      b.description !== undefined ? b.description?.trim() || null : existing.description,
      b.description_am !== undefined ? b.description_am?.trim() || null : existing.description_am,
      b.category_id || existing.category_id,
      b.product_type || existing.product_type,
      b.menu_section !== undefined ? b.menu_section || null : existing.menu_section,
      b.is_vegetarian !== undefined ? (b.is_vegetarian ? 1 : 0) : existing.is_vegetarian,
      availForService,
      nextAvailStatus,
      b.unavailable_reason !== undefined ? b.unavailable_reason : existing.unavailable_reason,
      b.unit_id || existing.unit_id,
      b.purchase_price !== undefined ? fromCents(toCents(b.purchase_price)) : existing.purchase_price,
      b.selling_price !== undefined ? fromCents(toCents(b.selling_price)) : existing.selling_price,
      b.minimum_stock !== undefined ? fromMilliQty(toMilliQty(b.minimum_stock)) : existing.minimum_stock,
      b.expiry_tracking_enabled !== undefined ? (b.expiry_tracking_enabled ? 1 : 0) : existing.expiry_tracking_enabled,
      b.auto_stockout_enabled !== undefined ? (b.auto_stockout_enabled ? 1 : 0) : existing.auto_stockout_enabled,
      now,
      existing.id
    );

    const updated = db
      .prepare(
        `SELECT p.*, c.category_name, u.unit_name, u.abbreviation as unit_abbreviation
         FROM products p LEFT JOIN product_categories c ON c.id = p.category_id LEFT JOIN units_of_measure u ON u.id = p.unit_id WHERE p.id = ?`
      )
      .get(existing.id);
    emitOwnerUpdate("catalog_updated", { product_id: existing.id });
    res.json(formatProductOut(db, updated));
  });

  router.patch("/products/:id/status", requirePermissions("products.deactivate"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const existing = db.prepare("SELECT * FROM products WHERE id = ?").get(req.params.id) as any;
    if (!existing) {
      res.status(404).json({ detail: "Product not found." });
      return;
    }
    const isActive = Boolean((req.body as { is_active?: boolean })?.is_active);
    const now = utcNowIso();
    const newAvail = isActive ? "AVAILABLE" : "DISABLED";
    db.prepare(
      "UPDATE products SET is_active = ?, is_available_for_service = ?, availability_status = ?, updated_at = ? WHERE id = ?"
    ).run(isActive ? 1 : 0, isActive ? 1 : 0, newAvail, now, existing.id);

    db.prepare(
      "INSERT INTO product_availability_logs (id, product_id, previous_status, new_status, reason, trigger_source, changed_by, created_at) VALUES (?, ?, ?, ?, ?, 'status_toggle', ?, ?)"
    ).run(
      crypto.randomUUID(),
      existing.id,
      existing.availability_status,
      newAvail,
      isActive ? "Re-activated product" : "Deactivated product",
      req.currentUser!.id,
      now
    );
    emitOwnerUpdate("product_availability", { product_id: existing.id, availability_status: newAvail });
    res.json({ id: existing.id, is_active: isActive, availability_status: newAvail });
  });

  // Granular Availability Status Control (AVAILABLE, LOW_STOCK, OUT_OF_STOCK, TEMPORARILY_UNAVAILABLE, PREPARATION_UNAVAILABLE, DISABLED, ARCHIVED)
  router.patch("/products/:id/availability", requirePermissions("products.availability.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const existing = db.prepare("SELECT * FROM products WHERE id = ?").get(req.params.id) as any;
    if (!existing) {
      res.status(404).json({ detail: "Product not found." });
      return;
    }
    const b = (req.body || {}) as {
      availability_status?: string;
      reason?: string;
      unavailable_until?: string | null;
    };
    const allowed = new Set([
      "AVAILABLE",
      "LOW_STOCK",
      "OUT_OF_STOCK",
      "TEMPORARILY_UNAVAILABLE",
      "PREPARATION_UNAVAILABLE",
      "DISABLED",
      "ARCHIVED",
    ]);
    const nextStatus = String(b.availability_status || "").toUpperCase();
    if (!allowed.has(nextStatus)) {
      res.status(422).json({ detail: "Invalid product availability status." });
      return;
    }
    const isAvailService = nextStatus === "AVAILABLE" || nextStatus === "LOW_STOCK" ? 1 : 0;
    const isActive = nextStatus === "DISABLED" || nextStatus === "ARCHIVED" ? 0 : 1;
    const now = utcNowIso();

    db.prepare(
      `UPDATE products SET
        availability_status = ?, is_available_for_service = ?, is_active = ?,
        unavailable_reason = ?, unavailable_until = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextStatus, isAvailService, isActive, b.reason?.trim() || null, b.unavailable_until || null, now, existing.id);

    db.prepare(
      "INSERT INTO product_availability_logs (id, product_id, previous_status, new_status, reason, trigger_source, changed_by, created_at) VALUES (?, ?, ?, ?, ?, 'manual', ?, ?)"
    ).run(
      crypto.randomUUID(),
      existing.id,
      existing.availability_status,
      nextStatus,
      b.reason?.trim() || null,
      req.currentUser!.id,
      now
    );

    recordAuditLog(db, {
      userId: req.currentUser!.id,
      userRole: req.currentUser!.role_name,
      action: "PRODUCT_AVAILABILITY_CHANGED",
      moduleName: "catalog",
      recordType: "product",
      recordId: existing.id,
      beforeValues: { availability_status: existing.availability_status },
      afterValues: { availability_status: nextStatus },
      reason: b.reason?.trim() || null,
      description: `Changed ${existing.product_name} availability from ${existing.availability_status} to ${nextStatus}.`,
    });
    emitOwnerUpdate("product_availability", { product_id: existing.id, availability_status: nextStatus });

    const updated = db
      .prepare(
        `SELECT p.*, c.category_name, u.unit_name, u.abbreviation as unit_abbreviation
         FROM products p LEFT JOIN product_categories c ON c.id = p.category_id LEFT JOIN units_of_measure u ON u.id = p.unit_id WHERE p.id = ?`
      )
      .get(existing.id);
    res.json(formatProductOut(db, updated));
  });

  router.get("/products/:id/availability-logs", requirePermissions("products.view"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT l.*, u.full_name as changed_by_name
         FROM product_availability_logs l
         LEFT JOIN users u ON u.id = l.changed_by
         WHERE l.product_id = ?
         ORDER BY l.created_at DESC LIMIT 50`
      )
      .all(req.params.id);
    res.json(rows);
  });

  // =========================================================================
  // PRODUCT IMAGES (MULTIPART + BASE64 CAMERA CROP UPLOAD, GALLERY, ARCHIVE)
  // =========================================================================
  router.post(
    "/products/:id/image",
    requirePermissions("products.update"),
    express.raw({ type: "multipart/form-data", limit: "6mb" }),
    (req: AuthedRequest, res: Response) => {
      const db = getDatabase();
      const prod = db.prepare("SELECT * FROM products WHERE id = ?").get(req.params.id) as any;
      if (!prod) {
        res.status(404).json({ detail: "Product not found." });
        return;
      }

      try {
        let fileBuffer: Buffer | null = null;
        let origFilename = "camera-capture.jpg";
        let captureSource = "upload";
        let makePrimary = true;

        const contentType = String(req.headers["content-type"] || "");
        if (contentType.includes("multipart/form-data")) {
          const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
          const part = parseMultipartSingleFile(contentType, body);
          if (!part) {
            res.status(400).json({ detail: "Missing uploaded image file." });
            return;
          }
          fileBuffer = part.data;
          origFilename = part.filename || origFilename;
        } else {
          const bodyObj = (req.body || {}) as {
            image_data_url?: string;
            thumbnail_data_url?: string;
            filename?: string;
            capture_source?: string;
            is_primary?: boolean;
          };
          if (bodyObj.image_data_url) {
            fileBuffer = decodeBase64DataUrl(bodyObj.image_data_url);
            origFilename = bodyObj.filename || "camera-capture.webp";
            captureSource = bodyObj.capture_source || "camera";
            if (bodyObj.is_primary === false) makePrimary = false;
          }
        }

        if (!fileBuffer) {
          res.status(400).json({ detail: "Invalid or missing image data." });
          return;
        }

        const saved = saveValidatedUploadFile({
          subDir: "products",
          prefix: "prod",
          buffer: fileBuffer,
          maxBytes: 5 * 1024 * 1024,
        });

        let thumbUrl = `/api/v1/uploads/products/${saved.filename}`;
        if (!contentType.includes("multipart/form-data")) {
          const thumbDataUrl = (req.body as { thumbnail_data_url?: string })?.thumbnail_data_url;
          if (thumbDataUrl) {
            const thumbBuf = decodeBase64DataUrl(thumbDataUrl);
            if (thumbBuf) {
              const savedThumb = saveValidatedUploadFile({
                subDir: "products",
                prefix: "prod",
                buffer: thumbBuf,
                maxBytes: 512 * 1024,
              });
              thumbUrl = `/api/v1/uploads/products/${savedThumb.filename}`;
            }
          }
        }

        const imageUrl = `/api/v1/uploads/products/${saved.filename}`;
        const imgId = crypto.randomUUID();
        const now = utcNowIso();

        if (makePrimary) {
          db.prepare("UPDATE product_images SET is_primary = 0 WHERE product_id = ?").run(prod.id);
        }

        db.prepare(
          `INSERT INTO product_images (
            id, product_id, image_url, thumbnail_url, original_filename, mime_type,
            file_size_bytes, width_px, height_px, capture_source, is_primary, status,
            sort_order, uploaded_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?)`
        ).run(
          imgId,
          prod.id,
          imageUrl,
          thumbUrl,
          origFilename,
          `image/${saved.ext === "jpg" ? "jpeg" : saved.ext}`,
          saved.byteSize,
          saved.dimensions?.width ?? null,
          saved.dimensions?.height ?? null,
          captureSource,
          makePrimary ? 1 : 0,
          req.currentUser!.id,
          now
        );

        if (makePrimary || !prod.image_url) {
          db.prepare("UPDATE products SET image_url = ?, thumbnail_url = ?, primary_image_id = ?, updated_at = ? WHERE id = ?").run(
            imageUrl,
            thumbUrl,
            imgId,
            now,
            prod.id
          );
        }

        recordAuditLog(db, {
          userId: req.currentUser!.id,
          userRole: req.currentUser!.role_name,
          action: "PRODUCT_IMAGE_UPLOADED",
          moduleName: "catalog",
          recordType: "product_image",
          recordId: imgId,
          description: `Uploaded ${captureSource} image (${saved.ext.toUpperCase()}, ${Math.round(saved.byteSize / 1024)} KB) for '${prod.product_name}'.`,
        });

        const updated = db
          .prepare(
            `SELECT p.*, c.category_name, u.unit_name, u.abbreviation as unit_abbreviation
             FROM products p LEFT JOIN product_categories c ON c.id = p.category_id LEFT JOIN units_of_measure u ON u.id = p.unit_id WHERE p.id = ?`
          )
          .get(prod.id);
        res.status(201).json(formatProductOut(db, updated));
      } catch (err) {
        res.status(400).json({ detail: err instanceof Error ? err.message : "Image upload failed." });
      }
    }
  );

  router.patch("/products/:id/images/:imageId/primary", requirePermissions("products.update"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const img = db
      .prepare("SELECT * FROM product_images WHERE id = ? AND product_id = ? AND status = 'active'")
      .get(req.params.imageId, req.params.id) as any;
    if (!img) {
      res.status(404).json({ detail: "Active product image not found." });
      return;
    }
    const now = utcNowIso();
    db.prepare("UPDATE product_images SET is_primary = 0 WHERE product_id = ?").run(req.params.id);
    db.prepare("UPDATE product_images SET is_primary = 1 WHERE id = ?").run(img.id);
    db.prepare("UPDATE products SET image_url = ?, thumbnail_url = ?, primary_image_id = ?, updated_at = ? WHERE id = ?").run(
      img.image_url,
      img.thumbnail_url,
      img.id,
      now,
      req.params.id
    );
    const updated = db
      .prepare(
        `SELECT p.*, c.category_name, u.unit_name, u.abbreviation as unit_abbreviation
         FROM products p LEFT JOIN product_categories c ON c.id = p.category_id LEFT JOIN units_of_measure u ON u.id = p.unit_id WHERE p.id = ?`
      )
      .get(req.params.id);
    res.json(formatProductOut(db, updated));
  });

  router.patch("/products/:id/images/:imageId/archive", requirePermissions("products.update"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const img = db.prepare("SELECT * FROM product_images WHERE id = ? AND product_id = ?").get(req.params.imageId, req.params.id) as any;
    if (!img) {
      res.status(404).json({ detail: "Product image not found." });
      return;
    }
    const archive = (req.body as { archived?: boolean })?.archived !== false;
    const now = utcNowIso();
    db.prepare("UPDATE product_images SET status = ?, is_primary = CASE WHEN ? THEN 0 ELSE is_primary END, archived_by = ?, archived_at = ? WHERE id = ?").run(
      archive ? "archived" : "active",
      archive ? 1 : 0,
      archive ? req.currentUser!.id : null,
      archive ? now : null,
      img.id
    );

    const nextPrimary = db
      .prepare("SELECT * FROM product_images WHERE product_id = ? AND status = 'active' ORDER BY is_primary DESC, created_at DESC LIMIT 1")
      .get(req.params.id) as any;
    db.prepare("UPDATE products SET image_url = ?, thumbnail_url = ?, primary_image_id = ?, updated_at = ? WHERE id = ?").run(
      nextPrimary?.image_url || null,
      nextPrimary?.thumbnail_url || null,
      nextPrimary?.id || null,
      now,
      req.params.id
    );
    if (nextPrimary && !nextPrimary.is_primary) {
      db.prepare("UPDATE product_images SET is_primary = 1 WHERE id = ?").run(nextPrimary.id);
    }

    const updated = db
      .prepare(
        `SELECT p.*, c.category_name, u.unit_name, u.abbreviation as unit_abbreviation
         FROM products p LEFT JOIN product_categories c ON c.id = p.category_id LEFT JOIN units_of_measure u ON u.id = p.unit_id WHERE p.id = ?`
      )
      .get(req.params.id);
    res.json(formatProductOut(db, updated));
  });

  // Publicly accessible product image serving (filenames are CSPRNG-validated and confined inside uploads/products)
  router.get("/uploads/products/:filename", (req: Request, res: Response) => {
    const filename = String(req.params.filename || "");
    if (!SAFE_PRODUCT_IMG_RE.test(filename)) {
      res.status(404).json({ detail: "Product image not found." });
      return;
    }
    const dir = path.resolve(resolveUploadsDir(), "products");
    const filePath = path.resolve(dir, filename);
    if (!filePath.startsWith(dir + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).json({ detail: "Product image not found." });
      return;
    }
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.sendFile(filePath);
  });

  // =========================================================================
  // RECIPES & COST CALCULATION
  // =========================================================================
  router.get("/recipes", requirePermissions("recipes.view"), (_req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const recipes = db
      .prepare(
        `SELECT r.*, p.product_code, p.product_name, u.abbreviation as yield_unit_abbreviation
         FROM recipes r
         JOIN products p ON p.id = r.product_id
         JOIN units_of_measure u ON u.id = r.yield_unit_id
         ORDER BY r.recipe_name ASC`
      )
      .all() as Array<any>;

    const out = recipes.map((r) => {
      const ings = db
        .prepare(
          `SELECT ri.*, ip.product_code as ingredient_product_code, ip.product_name as ingredient_product_name,
                  ip.purchase_price, ip.weighted_avg_cost, u.abbreviation as unit_abbreviation
           FROM recipe_ingredients ri
           JOIN products ip ON ip.id = ri.ingredient_product_id
           JOIN units_of_measure u ON u.id = ri.unit_id
           WHERE ri.recipe_id = ?`
        )
        .all(r.id) as Array<any>;

      let totalCostCents = 0;
      const mappedIngs = ings.map((i) => {
        const qty = Number(i.quantity_required || 0);
        const wastePct = Number(i.wastage_percentage || 0);
        const effQty = qty * (1 + wastePct / 100);
        const unitCost = Number(i.weighted_avg_cost || i.purchase_price || 0);
        const lineCents = Math.round(effQty * unitCost * 100);
        totalCostCents += lineCents;
        return {
          id: i.id,
          ingredient_product_id: i.ingredient_product_id,
          ingredient_product_code: i.ingredient_product_code,
          ingredient_product_name: i.ingredient_product_name,
          quantity_required: fromMilliQty(toMilliQty(qty)),
          unit_id: i.unit_id,
          unit_abbreviation: i.unit_abbreviation,
          wastage_percentage: Number(wastePct).toFixed(2),
          effective_quantity: effQty.toFixed(3),
          unit_purchase_cost: fromCents(toCents(unitCost)),
          estimated_line_cost: fromCents(lineCents),
        };
      });
      const yieldNum = Math.max(0.001, Number(r.yield_quantity || 1));
      const unitCostCents = Math.round(totalCostCents / yieldNum);
      return {
        id: r.id,
        product_id: r.product_id,
        product_code: r.product_code,
        product_name: r.product_name,
        recipe_name: r.recipe_name,
        preparation_instructions: r.preparation_instructions,
        yield_quantity: r.yield_quantity,
        yield_unit_id: r.yield_unit_id,
        yield_unit_abbreviation: r.yield_unit_abbreviation,
        is_active: Boolean(r.is_active),
        ingredients: mappedIngs,
        estimated_total_cost: fromCents(totalCostCents),
        estimated_unit_cost: fromCents(unitCostCents),
      };
    });
    res.json(out);
  });

  router.post("/recipes", requirePermissions("recipes.manage"), (req: AuthedRequest, res: Response) => {
    const db = getDatabase();
    const b = (req.body || {}) as Record<string, any>;
    if (!b.product_id || !String(b.recipe_name || "").trim()) {
      res.status(422).json({ detail: "Product and recipe name are required." });
      return;
    }
    const existing = db.prepare("SELECT id FROM recipes WHERE product_id = ?").get(b.product_id) as { id: string } | undefined;
    const now = utcNowIso();
    const recipeId = existing?.id || crypto.randomUUID();
    const yieldQty = fromMilliQty(Math.max(1, toMilliQty(b.yield_quantity || 1)));
    const prod = db.prepare("SELECT unit_id FROM products WHERE id = ?").get(b.product_id) as { unit_id: string } | undefined;
    const yieldUnitId = b.yield_unit_id || prod?.unit_id;

    db.exec("BEGIN IMMEDIATE");
    try {
      if (existing) {
        db.prepare(
          "UPDATE recipes SET recipe_name = ?, preparation_instructions = ?, yield_quantity = ?, yield_unit_id = ?, is_active = 1, updated_at = ? WHERE id = ?"
        ).run(String(b.recipe_name).trim(), b.preparation_instructions?.trim() || null, yieldQty, yieldUnitId, now, recipeId);
        db.prepare("DELETE FROM recipe_ingredients WHERE recipe_id = ?").run(recipeId);
      } else {
        db.prepare(
          "INSERT INTO recipes (id, product_id, recipe_name, preparation_instructions, yield_quantity, yield_unit_id, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)"
        ).run(recipeId, b.product_id, String(b.recipe_name).trim(), b.preparation_instructions?.trim() || null, yieldQty, yieldUnitId, now, now);
      }

      const ings = Array.isArray(b.ingredients) ? b.ingredients : [];
      const insIng = db.prepare(
        "INSERT INTO recipe_ingredients (id, recipe_id, ingredient_product_id, quantity_required, unit_id, wastage_percentage) VALUES (?, ?, ?, ?, ?, ?)"
      );
      for (const ing of ings) {
        if (!ing.ingredient_product_id) continue;
        insIng.run(
          crypto.randomUUID(),
          recipeId,
          ing.ingredient_product_id,
          fromMilliQty(Math.max(1, toMilliQty(ing.quantity_required || 1))),
          ing.unit_id || yieldUnitId,
          Number(ing.wastage_percentage || 0).toFixed(2)
        );
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    syncProductAvailabilityFromStock(db, b.product_id, req.currentUser!.id);
    res.status(201).json({ id: recipeId, message: "Recipe saved." });
  });

  // Suppress unused import lint if needed
  void addisDateNow;
}
