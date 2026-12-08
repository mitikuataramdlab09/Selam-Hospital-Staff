import React, { useEffect, useState } from "react";
import { AlertCircle, Camera, CheckCircle2, ImagePlus, Plus, Search, UtensilsCrossed } from "lucide-react";
import { apiRequest } from "../services/api";
import { AuthUser, CategoryItem, ProductItem, RecipeItem, UnitItem } from "../types/api";
import { formatETB, formatQty, LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";
import { CameraImageModal } from "./CameraImageModal";

interface CatalogProps {
  lang: LanguageCode;
  currentUser: AuthUser;
  initialSearch?: string;
  initialTypeFilter?: string;
  initialSection?: string;
  initialVegOnly?: boolean;
  viewTitle?: string;
}

export const ProductCatalogView: React.FC<CatalogProps> = ({
  lang,
  currentUser,
  initialSearch = "",
  initialTypeFilter = "",
  viewTitle,
}) => {
  const t = translations[lang];
  const canCreate = currentUser.is_super_admin || currentUser.permissions.includes("products.create");
  const canUpdate = currentUser.is_super_admin || currentUser.permissions.includes("products.update");
  const canDeactivate = currentUser.is_super_admin || currentUser.permissions.includes("products.deactivate");

  const [products, setProducts] = useState<ProductItem[]>([]);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [search, setSearch] = useState(initialSearch);
  const [typeFilter, setTypeFilter] = useState(initialTypeFilter);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [capturedImageDraft, setCapturedImageDraft] = useState<{ imageDataUrl: string; thumbnailDataUrl: string; captureSource: "camera" | "upload" } | null>(null);
  const [cameraModalTarget, setCameraModalTarget] = useState<ProductItem | "draft" | null>(null);
  const [quickCatName, setQuickCatName] = useState("");
  const [showQuickCat, setShowQuickCat] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [form, setForm] = useState({
    product_code: "",
    barcode: "",
    product_name: "",
    product_name_am: "",
    description: "",
    category_id: "",
    product_type: "food" as "food" | "drink" | "supply" | "other",
    menu_section: "",
    is_vegetarian: false,
    is_available_for_service: true,
    unit_id: "",
    purchase_price: "0",
    selling_price: "0",
    minimum_stock: "0",
    expiry_tracking_enabled: false,
  });

  const loadAll = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set("search", search.trim());
      if (typeFilter) qs.set("product_type", typeFilter);
      const [prods, cats, u] = await Promise.all([
        apiRequest<ProductItem[]>(`/products?${qs.toString()}`),
        apiRequest<CategoryItem[]>("/categories"),
        apiRequest<UnitItem[]>("/units"),
      ]);
      setProducts(prods);
      setCategories(cats);
      setUnits(u);
      if (!form.category_id && cats.length > 0) {
        setForm((prev) => ({ ...prev, category_id: cats[0].id }));
      }
      if (!form.unit_id && u.length > 0) {
        setForm((prev) => ({ ...prev, unit_id: u[0].id }));
      }
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to load products." });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSearch(initialSearch);
    setTypeFilter(initialTypeFilter);
  }, [initialSearch, initialTypeFilter]);

  useEffect(() => {
    loadAll();
  }, [typeFilter, search]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      let saved: ProductItem;
      if (editingId) {
        saved = await apiRequest<ProductItem>(`/products/${editingId}`, {
          method: "PUT",
          body: JSON.stringify({
            barcode: form.barcode.trim() || null,
            product_name: form.product_name,
            product_name_am: form.product_name_am.trim() || null,
            description: form.description.trim() || null,
            category_id: form.category_id,
            product_type: form.product_type,
            menu_section: form.menu_section || null,
            is_vegetarian: form.is_vegetarian,
            is_available_for_service: form.is_available_for_service,
            unit_id: form.unit_id,
            purchase_price: form.purchase_price,
            selling_price: form.selling_price,
            minimum_stock: form.minimum_stock,
            expiry_tracking_enabled: form.expiry_tracking_enabled,
          }),
        });
      } else {
        saved = await apiRequest<ProductItem>("/products", {
          method: "POST",
          body: JSON.stringify({
            ...form,
            barcode: form.barcode.trim() || null,
            product_name_am: form.product_name_am.trim() || null,
            description: form.description.trim() || null,
            menu_section: form.menu_section || null,
          }),
        });
      }

      if (capturedImageDraft) {
        await apiRequest<ProductItem>(`/products/${saved.id}/image`, {
          method: "POST",
          body: JSON.stringify({
            image_data_url: capturedImageDraft.imageDataUrl,
            thumbnail_data_url: capturedImageDraft.thumbnailDataUrl,
            capture_source: capturedImageDraft.captureSource,
          }),
        });
      } else if (imageFile) {
        const fd = new FormData();
        fd.append("file", imageFile);
        await apiRequest<ProductItem>(`/products/${saved.id}/image`, { method: "POST", body: fd });
      }

      setShowForm(false);
      setEditingId(null);
      setImageFile(null);
      setCapturedImageDraft(null);
      setMsg({ type: "ok", text: `Saved product '${saved.product_name}'.` });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to save product." });
    }
  };

  const handleToggleStatus = async (p: ProductItem) => {
    try {
      await apiRequest(`/products/${p.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: !p.is_active }),
      });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Status update failed." });
    }
  };

  const handleChangeAvailability = async (p: ProductItem, status: string) => {
    try {
      await apiRequest(`/products/${p.id}/availability`, {
        method: "PATCH",
        body: JSON.stringify({ availability_status: status }),
      });
      setMsg({ type: "ok", text: `Updated ${p.product_name} availability to ${status.replace(/_/g, " ")}.` });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Availability update failed." });
    }
  };

  const handleCreateQuickCategory = async () => {
    if (!quickCatName.trim()) return;
    try {
      const cat = await apiRequest<CategoryItem>("/categories", {
        method: "POST",
        body: JSON.stringify({ category_name: quickCatName.trim() }),
      });
      setCategories((prev) => [...prev, cat]);
      setForm((prev) => ({ ...prev, category_id: cat.id }));
      setQuickCatName("");
      setShowQuickCat(false);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Could not create category." });
    }
  };

  const startEdit = (p: ProductItem) => {
    setEditingId(p.id);
    setForm({
      product_code: p.product_code,
      barcode: p.barcode || "",
      product_name: p.product_name,
      product_name_am: p.product_name_am || "",
      description: p.description || "",
      category_id: p.category_id,
      product_type: p.product_type,
      menu_section: p.menu_section || "",
      is_vegetarian: p.is_vegetarian,
      is_available_for_service: p.is_available_for_service,
      unit_id: p.unit_id,
      purchase_price: p.purchase_price,
      selling_price: p.selling_price,
      minimum_stock: p.minimum_stock,
      expiry_tracking_enabled: p.expiry_tracking_enabled,
    });
    setShowForm(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{viewTitle || t.navProducts}</h2>
          <p className="text-sm text-slate-500 mt-1">
            Manage food, drinks, ingredients, barcodes, pricing (ETB), and minimum stock levels.
          </p>
        </div>
        {canCreate && (
          <button
            onClick={() => {
              setEditingId(null);
              setShowForm(!showForm);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#173b69] rounded-lg whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Add Product
          </button>
        )}
      </div>

      {msg && (
        <div
          className={`p-3.5 rounded-lg border text-sm flex items-center gap-2 ${
            msg.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
              : "bg-red-50 border-red-200 text-[#DC2626]"
          }`}
        >
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{msg.text}</span>
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 flex-1 min-w-[240px] bg-white border border-slate-200 rounded-lg px-3 py-2">
          <Search className="w-4 h-4 text-slate-400" />
          <input
            placeholder="Search by product name, Amharic, code, or barcode..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && loadAll()}
            className="w-full text-sm focus:outline-none"
          />
          <button
            onClick={loadAll}
            className="text-xs font-semibold text-[#0D9488] hover:underline whitespace-nowrap shrink-0"
          >
            Search
          </button>
        </div>
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {["", "food", "drink", "supply"].map((tp) => (
            <button
              key={tp || "all"}
              onClick={() => setTypeFilter(tp)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize whitespace-nowrap shrink-0 ${
                typeFilter === tp ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
              }`}
            >
              {tp || "All Types"}
            </button>
          ))}
        </div>
      </div>

      {showForm && (
        <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">
            {editingId ? "Edit Product" : "New Product"}
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <input
              required
              disabled={Boolean(editingId)}
              placeholder="Product Code (e.g. FOOD-001) *"
              value={form.product_code}
              onChange={(e) => setForm({ ...form, product_code: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
            <input
              placeholder="Barcode (optional)"
              value={form.barcode}
              onChange={(e) => setForm({ ...form, barcode: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              required
              placeholder="Product Name (English) *"
              value={form.product_name}
              onChange={(e) => setForm({ ...form, product_name: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              placeholder="Product Name (Amharic)"
              value={form.product_name_am}
              onChange={(e) => setForm({ ...form, product_name_am: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <div className="flex gap-1.5">
              <select
                value={form.category_id}
                onChange={(e) => setForm({ ...form, category_id: e.target.value })}
                className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.category_name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setShowQuickCat((s) => !s)}
                title="Add Other Category"
                className="px-2.5 py-2 text-xs font-semibold border border-slate-300 rounded-lg text-[#0F294A] hover:bg-slate-50 whitespace-nowrap"
              >
                + Category
              </button>
            </div>
            <select
              value={form.product_type}
              onChange={(e) =>
                setForm({ ...form, product_type: e.target.value as "food" | "drink" | "supply" | "other" })
              }
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            >
              <option value="food">Food</option>
              <option value="drink">Drink</option>
              <option value="supply">Supply</option>
              <option value="other">Other</option>
            </select>
            <select
              value={form.unit_id}
              onChange={(e) => setForm({ ...form, unit_id: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            >
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.unit_name} ({u.abbreviation})
                </option>
              ))}
            </select>
            <select
              value={form.menu_section}
              onChange={(e) => setForm({ ...form, menu_section: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            >
              <option value="">Menu Section (Optional)</option>
              <option value="breakfast">Breakfast</option>
              <option value="lunch_dinner">Lunch & Dinner</option>
              <option value="coffee_tea">Coffee & Tea</option>
              <option value="snacks_bakery">Snacks & Bakery</option>
              <option value="beverage">Cold Beverages</option>
            </select>
            <input
              type="number"
              step="0.01"
              min="0"
              placeholder="Purchase Price (ETB)"
              value={form.purchase_price}
              onChange={(e) => setForm({ ...form, purchase_price: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              type="number"
              step="0.01"
              min="0"
              placeholder="Selling Price (ETB)"
              value={form.selling_price}
              onChange={(e) => setForm({ ...form, selling_price: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              type="number"
              step="0.01"
              min="0"
              placeholder="Minimum Stock Alert Level"
              value={form.minimum_stock}
              onChange={(e) => setForm({ ...form, minimum_stock: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCameraModalTarget("draft")}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#0F294A] border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                <Camera className="w-4 h-4 text-[#0D9488]" />
                {capturedImageDraft ? "Photo Ready (Retake)" : "Camera / Crop Photo"}
              </button>
              <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs text-slate-700 border border-slate-300 rounded-lg cursor-pointer truncate">
                <ImagePlus className="w-4 h-4 text-slate-500 shrink-0" />
                <span className="truncate">{imageFile ? imageFile.name : "Quick File"}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => setImageFile(e.target.files?.[0] || null)}
                  className="hidden"
                />
              </label>
            </div>
          </div>
          {showQuickCat && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center gap-2 text-xs">
              <input
                value={quickCatName}
                onChange={(e) => setQuickCatName(e.target.value)}
                placeholder="New category name (e.g. Fasting Specials)"
                className="flex-1 min-w-[200px] px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
              />
              <button
                type="button"
                onClick={() => void handleCreateQuickCategory()}
                className="px-3 py-1.5 bg-[#0D9488] text-white font-semibold rounded-lg"
              >
                Add Category
              </button>
            </div>
          )}
          <div className="flex flex-wrap gap-6 text-xs text-slate-700">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.is_vegetarian}
                onChange={(e) => setForm({ ...form, is_vegetarian: e.target.checked })}
              />
              Vegetarian / Fasting
            </label>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.is_available_for_service}
                onChange={(e) => setForm({ ...form, is_available_for_service: e.target.checked })}
              />
              Available for Service
            </label>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.expiry_tracking_enabled}
                onChange={(e) => setForm({ ...form, expiry_tracking_enabled: e.target.checked })}
              />
              Track Batch Expiry Dates
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 text-xs font-medium bg-slate-100 rounded-lg"
            >
              {t.cancel}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] rounded-lg">
              {t.saveChanges}
            </button>
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-sm text-slate-500">{t.loading}</div>
        ) : products.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-3 font-medium">Product</th>
                  <th className="text-left px-4 py-3 font-medium">Code / Barcode</th>
                  <th className="text-left px-4 py-3 font-medium">Category</th>
                  <th className="text-right px-4 py-3 font-medium">Purchase</th>
                  <th className="text-right px-4 py-3 font-medium">Selling</th>
                  <th className="text-right px-4 py-3 font-medium">Stock</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-right px-5 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {products.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => canUpdate && setCameraModalTarget(p)}
                          title={canUpdate ? "Capture or manage product photos" : p.product_name}
                          className="w-11 h-11 rounded-lg bg-slate-100 border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center relative group"
                        >
                          {p.thumbnail_url || p.image_url ? (
                            <img
                              src={p.thumbnail_url || p.image_url || ""}
                              alt={p.product_name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Camera className="w-4 h-4 text-slate-400" />
                          )}
                        </button>
                        <div>
                          <p className="font-medium text-slate-900">{p.product_name}</p>
                          <p className="text-xs text-slate-500">
                            {p.product_name_am || p.product_type}
                            {p.has_recipe ? " · Recipe" : ""}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs font-mono text-slate-700">
                      <p>{p.product_code}</p>
                      <p className="text-slate-400">{p.barcode || "—"}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{p.category_name}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {formatETB(p.purchase_price)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatETB(p.selling_price)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      <span className={p.is_low_stock ? "text-[#D97706] font-semibold" : "text-slate-800"}>
                        {formatQty(p.current_stock)} {p.unit_abbreviation}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="space-y-1">
                        <span className={p.is_active ? "text-[#16A34A] font-medium" : "text-[#DC2626] font-medium"}>
                          {p.is_active ? t.active : t.inactive}
                        </span>
                        {canUpdate && p.is_active && (
                          <div>
                            <select
                              value={p.availability_status || (p.is_available_for_service ? "AVAILABLE" : "OUT_OF_STOCK")}
                              onChange={(e) => void handleChangeAvailability(p, e.target.value)}
                              className="text-[11px] px-1.5 py-0.5 border border-slate-200 rounded bg-white text-slate-700"
                            >
                              <option value="AVAILABLE">Available</option>
                              <option value="LOW_STOCK">Low Stock</option>
                              <option value="OUT_OF_STOCK">Out of Stock</option>
                              <option value="TEMPORARILY_UNAVAILABLE">Temp Unavailable</option>
                              <option value="PREPARATION_UNAVAILABLE">Kitchen Paused</option>
                            </select>
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                      {canUpdate && (
                        <>
                          <button
                            onClick={() => setCameraModalTarget(p)}
                            className="text-xs font-medium text-[#0F294A] hover:underline"
                          >
                            Photo
                          </button>
                          <button
                            onClick={() => startEdit(p)}
                            className="text-xs font-medium text-[#0D9488] hover:underline"
                          >
                            Edit
                          </button>
                        </>
                      )}
                      {canDeactivate && (
                        <button
                          onClick={() => handleToggleStatus(p)}
                          className="text-xs font-medium text-slate-600 hover:text-slate-900"
                        >
                          {p.is_active ? "Deactivate" : "Activate"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <CameraImageModal
        open={Boolean(cameraModalTarget)}
        onClose={() => setCameraModalTarget(null)}
        productId={cameraModalTarget && cameraModalTarget !== "draft" ? cameraModalTarget.id : null}
        productName={cameraModalTarget && cameraModalTarget !== "draft" ? cameraModalTarget.product_name : form.product_name || "New Product"}
        existingImages={cameraModalTarget && cameraModalTarget !== "draft" ? cameraModalTarget.images || [] : []}
        onSaved={(payload) => {
          if (cameraModalTarget === "draft") {
            setCapturedImageDraft({
              imageDataUrl: payload.imageDataUrl,
              thumbnailDataUrl: payload.thumbnailDataUrl,
              captureSource: payload.captureSource,
            });
          } else {
            setMsg({ type: "ok", text: "Product photo updated." });
            void loadAll();
          }
        }}
        onRefreshGallery={async () => {
          await loadAll();
        }}
      />
    </div>
  );
};

export const FoodAndDrinksView: React.FC<CatalogProps> = ({
  lang,
  currentUser,
  initialSection = "all",
  initialVegOnly = false,
  initialSearch = "",
  viewTitle,
}) => {
  const t = translations[lang];
  const canUpdate = currentUser.is_super_admin || currentUser.permissions.includes("products.update");
  const [items, setItems] = useState<ProductItem[]>([]);
  const [section, setSection] = useState<string>(initialSection);
  const [vegOnly, setVegOnly] = useState(initialVegOnly);
  const [searchTerm, setSearchTerm] = useState(initialSearch);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setSection(initialSection);
    setVegOnly(initialVegOnly);
    setSearchTerm(initialSearch);
  }, [initialSection, initialVegOnly, initialSearch]);

  const loadMenu = async () => {
    setLoading(true);
    try {
      const all = await apiRequest<ProductItem[]>("/products");
      setItems(all.filter((p) => p.product_type === "food" || p.product_type === "drink"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMenu();
  }, []);

  const toggleAvailability = async (p: ProductItem) => {
    await apiRequest(`/products/${p.id}`, {
      method: "PUT",
      body: JSON.stringify({ is_available_for_service: !p.is_available_for_service }),
    });
    await loadMenu();
  };

  const filtered = items.filter((p) => {
    if (section !== "all" && p.menu_section !== section) return false;
    if (vegOnly && !p.is_vegetarian) return false;
    if (searchTerm.trim()) {
      const q = searchTerm.trim().toLowerCase();
      const hay = `${p.product_name} ${p.product_name_am || ""} ${p.category_name} ${p.description || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{viewTitle || t.navFoodDrinks}</h2>
          <p className="text-sm text-slate-500 mt-1">
            Dedicated hospital cafeteria menu for meals, breakfast, lunch/dinner, coffee & tea, and beverages.
          </p>
        </div>
        <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-1.5 min-w-[210px]">
          <Search className="w-3.5 h-3.5 text-slate-400" />
          <input
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="text-xs w-full focus:outline-none"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {[
            { id: "all", label: "All Menu" },
            { id: "breakfast", label: "Breakfast" },
            { id: "lunch_dinner", label: "Lunch & Dinner" },
            { id: "coffee_tea", label: "Coffee & Tea" },
            { id: "snacks_bakery", label: "Snacks & Bakery" },
            { id: "beverage", label: "Beverages" },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setSection(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                section === tab.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
          <input type="checkbox" checked={vegOnly} onChange={(e) => setVegOnly(e.target.checked)} />
          Vegetarian / Fasting Only
        </label>
      </div>

      {loading ? (
        <div className="p-8 text-sm text-slate-500">{t.loading}</div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          {t.emptyState}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((p) => (
            <div key={p.id} className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
              <div className="h-36 bg-slate-100 flex items-center justify-center overflow-hidden">
                {p.image_url ? (
                  <img
                    src={p.image_url}
                    alt={p.product_name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <UtensilsCrossed className="w-8 h-8 text-slate-300" />
                )}
              </div>
              <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                <div>
                  <h3 className="font-semibold text-slate-900">{p.product_name}</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {p.category_name} · {p.is_vegetarian ? "Vegetarian" : "Standard"}
                    {p.has_recipe ? " · Recipe" : ""}
                  </p>
                </div>
                <div className="flex items-center justify-between pt-3 border-t border-slate-100">
                  <span className="font-mono tabular-nums font-bold text-[#0F294A]">
                    {formatETB(p.selling_price)}
                  </span>
                  {canUpdate ? (
                    <button
                      onClick={() => toggleAvailability(p)}
                      className={`text-xs font-semibold ${
                        p.is_available_for_service ? "text-[#16A34A]" : "text-[#DC2626]"
                      }`}
                    >
                      {p.is_available_for_service ? "Available" : "Unavailable"}
                    </button>
                  ) : (
                    <span className="text-xs text-slate-500">
                      {p.is_available_for_service ? "Available" : "Unavailable"}
                    </span>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const CategoriesUnitsView: React.FC<CatalogProps> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const canManage = currentUser.is_super_admin || currentUser.permissions.includes("categories.manage");
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [catName, setCatName] = useState("");
  const [catNameAm, setCatNameAm] = useState("");
  const [parentCatId, setParentCatId] = useState("");
  const [unitName, setUnitName] = useState("");
  const [unitAbbr, setUnitAbbr] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const loadAll = async () => {
    const [c, u] = await Promise.all([
      apiRequest<CategoryItem[]>("/categories"),
      apiRequest<UnitItem[]>("/units"),
    ]);
    setCategories(c);
    setUnits(u);
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleAddCat = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    await apiRequest("/categories", {
      method: "POST",
      body: JSON.stringify({
        category_name: catName,
        category_name_am: catNameAm || null,
        parent_category_id: parentCatId || null,
      }),
    });
    setCatName("");
    setCatNameAm("");
    setMsg("Category added.");
    await loadAll();
  };

  const handleAddUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    await apiRequest("/units", {
      method: "POST",
      body: JSON.stringify({
        unit_name: unitName,
        abbreviation: unitAbbr,
      }),
    });
    setUnitName("");
    setUnitAbbr("");
    setMsg("Unit of measure added.");
    await loadAll();
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navCategoriesUnits}</h2>
        <p className="text-sm text-slate-500 mt-1">Manage customizable product categories and measurement units.</p>
      </div>
      {msg && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-[#16A34A]">{msg}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Product Categories</h3>
          {canManage && (
            <form onSubmit={handleAddCat} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                required
                placeholder="Category name"
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
              <input
                placeholder="Amharic name"
                value={catNameAm}
                onChange={(e) => setCatNameAm(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
              <div className="flex gap-2">
                <select
                  value={parentCatId}
                  onChange={(e) => setParentCatId(e.target.value)}
                  className="flex-1 px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                >
                  <option value="">Top-level</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.category_name}
                    </option>
                  ))}
                </select>
                <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">
                  Add
                </button>
              </div>
            </form>
          )}
          <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
            {categories.map((c) => (
              <div key={c.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <span className="font-medium text-slate-800">{c.category_name}</span>
                  {c.category_name_am && <span className="text-slate-500 ml-2">({c.category_name_am})</span>}
                </div>
                <span className="text-slate-400">{c.parent_category_name || "Root"}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Units of Measure</h3>
          {canManage && (
            <form onSubmit={handleAddUnit} className="flex gap-2">
              <input
                required
                placeholder="Unit name (e.g. Tin)"
                value={unitName}
                onChange={(e) => setUnitName(e.target.value)}
                className="flex-1 px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
              <input
                required
                placeholder="Abbr (tin)"
                value={unitAbbr}
                onChange={(e) => setUnitAbbr(e.target.value)}
                className="w-24 px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
              <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">
                Add
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
            {units.map((u) => (
              <div key={u.id} className="py-2.5 flex items-center justify-between text-xs">
                <span className="font-medium text-slate-800">
                  {u.unit_name} {u.unit_name_am ? `(${u.unit_name_am})` : ""}
                </span>
                <span className="font-mono text-slate-500">{u.abbreviation}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export const RecipesView: React.FC<CatalogProps> = ({ lang, currentUser, viewTitle }) => {
  const t = translations[lang];
  const canManage = currentUser.is_super_admin || currentUser.permissions.includes("recipes.manage");
  const [recipes, setRecipes] = useState<RecipeItem[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [productId, setProductId] = useState("");
  const [recipeName, setRecipeName] = useState("");
  const [yieldQty, setYieldQty] = useState("1");
  const [yieldUnitId, setYieldUnitId] = useState("");
  const [instructions, setInstructions] = useState("");
  const [ingredients, setIngredients] = useState<
    Array<{ ingredient_product_id: string; quantity_required: string; unit_id: string; wastage_percentage: string }>
  >([]);

  const loadAll = async () => {
    const [r, p, u] = await Promise.all([
      apiRequest<RecipeItem[]>("/recipes"),
      apiRequest<ProductItem[]>("/products"),
      apiRequest<UnitItem[]>("/units"),
    ]);
    setRecipes(r);
    setProducts(p);
    setUnits(u);
    if (!productId && p.length > 0) setProductId(p[0].id);
    if (!yieldUnitId && u.length > 0) setYieldUnitId(u[0].id);
  };

  useEffect(() => {
    loadAll();
  }, []);

  const addIngredientRow = () => {
    if (products.length === 0 || units.length === 0) return;
    setIngredients([
      ...ingredients,
      {
        ingredient_product_id: products[0].id,
        quantity_required: "1",
        unit_id: units[0].id,
        wastage_percentage: "0",
      },
    ]);
  };

  const handleSaveRecipe = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest("/recipes", {
        method: "POST",
        body: JSON.stringify({
          product_id: productId,
          recipe_name: recipeName,
          preparation_instructions: instructions || null,
          yield_quantity: yieldQty,
          yield_unit_id: yieldUnitId,
          ingredients,
        }),
      });
      setShowForm(false);
      setRecipeName("");
      setInstructions("");
      setIngredients([]);
      setMsg({ type: "ok", text: "Recipe saved with estimated ingredient cost." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to save recipe." });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{viewTitle || t.navRecipes}</h2>
          <p className="text-sm text-slate-500 mt-1">
            Configure meal & beverage ingredient requirements and calculate estimated preparation cost in ETB.
          </p>
        </div>
        {canManage && (
          <button
            onClick={() => {
              if (ingredients.length === 0) addIngredientRow();
              setShowForm(!showForm);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg"
          >
            <Plus className="w-4 h-4" />
            New Recipe
          </button>
        )}
      </div>

      {msg && (
        <div
          className={`p-3 rounded-lg border text-sm ${
            msg.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
              : "bg-red-50 border-red-200 text-[#DC2626]"
          }`}
        >
          {msg.text}
        </div>
      )}

      {showForm && (
        <form onSubmit={handleSaveRecipe} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <select
              value={productId}
              onChange={(e) => setProductId(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.product_name} ({p.product_code})
                </option>
              ))}
            </select>
            <input
              required
              placeholder="Recipe name *"
              value={recipeName}
              onChange={(e) => setRecipeName(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              type="number"
              step="0.01"
              min="0.01"
              placeholder="Yield Qty"
              value={yieldQty}
              onChange={(e) => setYieldQty(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <select
              value={yieldUnitId}
              onChange={(e) => setYieldUnitId(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            >
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  Yield: {u.unit_name}
                </option>
              ))}
            </select>
          </div>
          <textarea
            placeholder="Preparation instructions (optional)"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            rows={2}
          />
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">Ingredients</span>
              <button
                type="button"
                onClick={addIngredientRow}
                className="text-xs font-medium text-[#0D9488] hover:underline"
              >
                + Add Ingredient
              </button>
            </div>
            {ingredients.map((row, idx) => (
              <div key={idx} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <select
                  value={row.ingredient_product_id}
                  onChange={(e) => {
                    const next = [...ingredients];
                    next[idx].ingredient_product_id = e.target.value;
                    setIngredients(next);
                  }}
                  className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                >
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.product_name}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  value={row.quantity_required}
                  onChange={(e) => {
                    const next = [...ingredients];
                    next[idx].quantity_required = e.target.value;
                    setIngredients(next);
                  }}
                  className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                  placeholder="Qty"
                />
                <select
                  value={row.unit_id}
                  onChange={(e) => {
                    const next = [...ingredients];
                    next[idx].unit_id = e.target.value;
                    setIngredients(next);
                  }}
                  className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                >
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.unit_name} ({u.abbreviation})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="99"
                  value={row.wastage_percentage}
                  onChange={(e) => {
                    const next = [...ingredients];
                    next[idx].wastage_percentage = e.target.value;
                    setIngredients(next);
                  }}
                  className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                  placeholder="Wastage %"
                />
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 text-xs bg-slate-100 rounded-lg">
              {t.cancel}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] rounded-lg">
              Save Recipe
            </button>
          </div>
        </form>
      )}

      {recipes.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
          {t.emptyState}
        </div>
      ) : (
        <div className="space-y-4">
          {recipes.map((r) => (
            <div key={r.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-slate-900">
                    {r.recipe_name} · <span className="text-slate-500 font-normal">{r.product_name}</span>
                  </h3>
                  <p className="text-xs text-slate-500">
                    Yield: {formatQty(r.yield_quantity)} {r.yield_unit_abbreviation}
                  </p>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <p className="text-sm font-bold text-[#0F294A]">Est. Cost: {formatETB(r.estimated_total_cost)}</p>
                  <p className="text-xs text-slate-500">Per Unit: {formatETB(r.estimated_unit_cost)}</p>
                </div>
              </div>
              <div className="border-t border-slate-100 pt-2 divide-y divide-slate-100 text-xs">
                {r.ingredients.map((ing) => (
                  <div key={ing.id} className="py-1.5 flex items-center justify-between">
                    <span className="text-slate-700">
                      {ing.ingredient_product_name} ({formatQty(ing.quantity_required)} {ing.unit_abbreviation}
                      {Number(ing.wastage_percentage) > 0 ? ` + ${ing.wastage_percentage}% wastage` : ""})
                    </span>
                    <span className="font-mono tabular-nums text-slate-900">{formatETB(ing.estimated_line_cost)}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
