import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Download, Landmark, Plus, Scale, Search, ShieldAlert, Users } from "lucide-react";
import { apiRequest, downloadReportFile } from "../services/api";
import {
  AuthUser,
  GoodsReceiptRecord,
  InventoryLocationItem,
  ProductItem,
  PurchaseOrderItemRecord,
  SupplierItem,
  UnitItem,
} from "../types/api";
import { formatETB, formatQty, LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";

interface PurchasingProps {
  lang: LanguageCode;
  currentUser: AuthUser;
}

export const SuppliersView: React.FC<PurchasingProps> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const canCreate = currentUser.is_super_admin || currentUser.permissions.includes("suppliers.create");
  const canDeactivate = currentUser.is_super_admin || currentUser.permissions.includes("suppliers.deactivate");
  const canExport = currentUser.is_super_admin || currentUser.permissions.includes("suppliers.export");
  const canBankChange = currentUser.is_super_admin || currentUser.permissions.includes("suppliers.bank.change_request");

  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [bankSupplier, setBankSupplier] = useState<SupplierItem | null>(null);
  const [bankForm, setBankForm] = useState({ new_bank_name: "", new_bank_account_number: "", reason: "" });
  const [coiSupplier, setCoiSupplier] = useState<SupplierItem | null>(null);
  const [coiForm, setCoiForm] = useState({ staff_name: "", relationship_description: "" });
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [form, setForm] = useState({
    supplier_code: "",
    supplier_name: "",
    supplier_name_am: "",
    contact_person: "",
    phone_number: "",
    email: "",
    city: "",
    tin_number: "",
    payment_terms: "",
  });

  const loadSuppliers = async () => {
    const qs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : "";
    const list = await apiRequest<SupplierItem[]>(`/suppliers${qs}`);
    setSuppliers(list);
  };

  useEffect(() => {
    loadSuppliers();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest("/suppliers", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          email: form.email.trim() || null,
          supplier_name_am: form.supplier_name_am.trim() || null,
        }),
      });
      setShowForm(false);
      setForm({
        supplier_code: "",
        supplier_name: "",
        supplier_name_am: "",
        contact_person: "",
        phone_number: "",
        email: "",
        city: "",
        tin_number: "",
        payment_terms: "",
      });
      setMsg({ type: "ok", text: "Supplier registered." });
      await loadSuppliers();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to register supplier." });
    }
  };

  const toggleStatus = async (s: SupplierItem) => {
    await apiRequest(`/suppliers/${s.id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ is_active: !s.is_active }),
    });
    await loadSuppliers();
  };

  const handleBankChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bankSupplier) return;
    setMsg(null);
    try {
      await apiRequest(`/suppliers/${bankSupplier.id}/bank-change`, {
        method: "POST",
        body: JSON.stringify(bankForm),
      });
      setBankSupplier(null);
      setBankForm({ new_bank_name: "", new_bank_account_number: "", reason: "" });
      setMsg({ type: "ok", text: "Bank change requested. Payment hold activated until independently verified." });
      await loadSuppliers();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Bank change request failed." });
    }
  };

  const handleCoiSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!coiSupplier) return;
    setMsg(null);
    try {
      await apiRequest(`/suppliers/${coiSupplier.id}/conflicts`, {
        method: "POST",
        body: JSON.stringify(coiForm),
      });
      setCoiSupplier(null);
      setCoiForm({ staff_name: "", relationship_description: "" });
      setMsg({ type: "ok", text: "Conflict of interest disclosure logged." });
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to log disclosure." });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navSuppliers}</h2>
          <p className="text-sm text-slate-500 mt-1">Manage hospital cafeteria suppliers, TIN numbers, and purchase history.</p>
        </div>
        <div className="flex items-center gap-2">
          {canExport && (
            <button
              onClick={() => downloadReportFile("/reports/suppliers?format=csv", "selam_suppliers.csv")}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5" />
              {t.exportCsv}
            </button>
          )}
          {canCreate && (
            <button
              onClick={() => setShowForm(!showForm)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg"
            >
              <Plus className="w-4 h-4" />
              Register Supplier
            </button>
          )}
        </div>
      </div>

      {msg && (
        <div
          className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${
            msg.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
              : "bg-red-50 border-red-200 text-[#DC2626]"
          }`}
        >
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{msg.text}</span>
        </div>
      )}

      <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 max-w-md">
        <Search className="w-4 h-4 text-slate-400" />
        <input
          placeholder="Search suppliers by name, code, or phone..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && loadSuppliers()}
          className="w-full text-sm focus:outline-none"
        />
        <button onClick={loadSuppliers} className="text-xs font-semibold text-[#0D9488]">
          Search
        </button>
      </div>

      {showForm && (
        <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <input
              required
              placeholder="Supplier Code *"
              value={form.supplier_code}
              onChange={(e) => setForm({ ...form, supplier_code: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              required
              placeholder="Supplier Name *"
              value={form.supplier_name}
              onChange={(e) => setForm({ ...form, supplier_name: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              placeholder="Amharic Name"
              value={form.supplier_name_am}
              onChange={(e) => setForm({ ...form, supplier_name_am: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              placeholder="Contact Person"
              value={form.contact_person}
              onChange={(e) => setForm({ ...form, contact_person: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              placeholder="Phone Number"
              value={form.phone_number}
              onChange={(e) => setForm({ ...form, phone_number: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              type="email"
              placeholder="Email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              placeholder="City (e.g. Dilla)"
              value={form.city}
              onChange={(e) => setForm({ ...form, city: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              placeholder="TIN Number"
              value={form.tin_number}
              onChange={(e) => setForm({ ...form, tin_number: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              placeholder="Payment Terms (e.g. Net 15)"
              value={form.payment_terms}
              onChange={(e) => setForm({ ...form, payment_terms: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 text-xs bg-slate-100 rounded-lg">
              {t.cancel}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] rounded-lg">
              Save Supplier
            </button>
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {suppliers.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-3 font-medium">Supplier</th>
                  <th className="text-left px-4 py-3 font-medium">Code</th>
                  <th className="text-left px-4 py-3 font-medium">Contact</th>
                  <th className="text-right px-4 py-3 font-medium">Orders</th>
                  <th className="text-right px-4 py-3 font-medium">Total Purchased</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-right px-5 py-3 font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {suppliers.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <p className="font-medium text-slate-900">{s.supplier_name}</p>
                      <p className="text-xs text-slate-500">{s.city || "—"} {s.tin_number ? `· TIN ${s.tin_number}` : ""}</p>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{s.supplier_code}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <p>{s.contact_person || "—"}</p>
                      <p>{s.phone_number || ""}</p>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{s.purchase_orders_count}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{formatETB(s.total_purchased_amount)}</td>
                    <td className="px-4 py-3 text-xs font-medium space-y-1">
                      <div>
                        <span className={s.is_active ? "text-[#16A34A]" : "text-[#DC2626]"}>
                          {s.is_active ? t.active : t.inactive}
                        </span>
                      </div>
                      {s.payment_hold_status === "ON_HOLD" && (
                        <span className="inline-block px-1.5 py-0.5 rounded bg-red-50 border border-red-200 text-[#DC2626] text-[10px] font-semibold">
                          PAYMENT ON HOLD
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                      {canBankChange && (
                        <button
                          onClick={() => {
                            setCoiSupplier(null);
                            setBankSupplier(s);
                            setBankForm({ new_bank_name: s.bank_name || "", new_bank_account_number: "", reason: "" });
                          }}
                          className="text-xs font-medium text-[#0F294A] hover:underline"
                        >
                          Bank Change
                        </button>
                      )}
                      {canCreate && (
                        <button
                          onClick={() => {
                            setBankSupplier(null);
                            setCoiSupplier(s);
                          }}
                          className="text-xs font-medium text-[#0D9488] hover:underline"
                        >
                          Declare COI
                        </button>
                      )}
                      {canDeactivate && (
                        <button onClick={() => toggleStatus(s)} className="text-xs font-medium text-slate-600 hover:text-slate-900">
                          {s.is_active ? "Deactivate" : "Activate"}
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

      {bankSupplier && (
        <form onSubmit={handleBankChange} className="bg-white border border-amber-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Request Bank Account Change — {bankSupplier.supplier_name}
            </h3>
            <span className="text-[11px] text-[#D97706] font-medium">Places supplier ON HOLD until verified by a second reviewer</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input required placeholder="New Bank Name *" value={bankForm.new_bank_name} onChange={(e) => setBankForm({ ...bankForm, new_bank_name: e.target.value })} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            <input required placeholder="New Bank Account # *" value={bankForm.new_bank_account_number} onChange={(e) => setBankForm({ ...bankForm, new_bank_account_number: e.target.value })} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            <input required placeholder="Verification Reason *" value={bankForm.reason} onChange={(e) => setBankForm({ ...bankForm, reason: e.target.value })} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setBankSupplier(null)} className="px-3 py-1.5 text-xs bg-slate-100 rounded-lg">{t.cancel}</button>
            <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">Submit Bank Change</button>
          </div>
        </form>
      )}

      {coiSupplier && (
        <form onSubmit={handleCoiSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Declare Conflict of Interest — {coiSupplier.supplier_name}
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <input required placeholder="Related Staff Member Full Name *" value={coiForm.staff_name} onChange={(e) => setCoiForm({ ...coiForm, staff_name: e.target.value })} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            <input required placeholder="Relationship / Ownership Description *" value={coiForm.relationship_description} onChange={(e) => setCoiForm({ ...coiForm, relationship_description: e.target.value })} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCoiSupplier(null)} className="px-3 py-1.5 text-xs bg-slate-100 rounded-lg">{t.cancel}</button>
            <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0D9488] rounded-lg">Log COI Disclosure</button>
          </div>
        </form>
      )}
    </div>
  );
};

export const PurchaseOrdersView: React.FC<PurchasingProps> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const canCreate = currentUser.is_super_admin || currentUser.permissions.includes("purchases.create");
  const canSubmit = currentUser.is_super_admin || currentUser.permissions.includes("purchases.submit");
  const canApprove = currentUser.is_super_admin || currentUser.permissions.includes("purchases.approve");
  const canCancel = currentUser.is_super_admin || currentUser.permissions.includes("purchases.cancel");

  const [orders, setOrders] = useState<PurchaseOrderItemRecord[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [supplierId, setSupplierId] = useState("");
  const [orderDate, setOrderDate] = useState(new Date().toISOString().slice(0, 10));
  const [taxRate, setTaxRate] = useState("0.00");
  const [taxBasis, setTaxBasis] = useState("");
  const [lines, setLines] = useState<Array<{ product_id: string; ordered_quantity: string; unit_cost: string; unit_id: string }>>([]);

  const loadAll = async () => {
    const [po, sup, prod, u] = await Promise.all([
      apiRequest<PurchaseOrderItemRecord[]>("/purchase-orders"),
      apiRequest<SupplierItem[]>("/suppliers?is_active=true"),
      apiRequest<ProductItem[]>("/products?is_active=true"),
      apiRequest<UnitItem[]>("/units"),
    ]);
    setOrders(po);
    setSuppliers(sup);
    setProducts(prod);
    setUnits(u);
    if (!supplierId && sup.length > 0) setSupplierId(sup[0].id);
  };

  useEffect(() => {
    loadAll();
  }, []);

  const addLine = () => {
    if (products.length === 0 || units.length === 0) return;
    setLines([
      ...lines,
      { product_id: products[0].id, ordered_quantity: "1", unit_cost: products[0].purchase_price || "0", unit_id: products[0].unit_id },
    ]);
  };

  const handleCreatePO = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest("/purchase-orders", {
        method: "POST",
        body: JSON.stringify({
          supplier_id: supplierId,
          order_date: orderDate,
          tax_rate_percent: taxRate,
          tax_basis_note: taxBasis || null,
          items: lines,
        }),
      });
      setShowForm(false);
      setLines([]);
      setMsg({ type: "ok", text: "Draft purchase order created (does not affect stock until received)." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to create PO." });
    }
  };

  const runAction = async (poId: string, action: "submit" | "approve" | "cancel") => {
    setMsg(null);
    try {
      await apiRequest(`/purchase-orders/${poId}/${action}`, { method: "POST" });
      setMsg({ type: "ok", text: `Purchase order ${action}ed.` });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : `Failed to ${action} PO.` });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navPurchaseOrders}</h2>
          <p className="text-sm text-slate-500 mt-1">
            Create draft POs with configurable tax basis, submit for approval, and track received quantities.
          </p>
        </div>
        {canCreate && (
          <button
            onClick={() => {
              if (lines.length === 0) addLine();
              setShowForm(!showForm);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg"
          >
            <Plus className="w-4 h-4" />
            New Purchase Order
          </button>
        )}
      </div>

      {msg && (
        <div
          className={`p-3 rounded-lg border text-sm ${
            msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"
          }`}
        >
          {msg.text}
        </div>
      )}

      {showForm && (
        <form onSubmit={handleCreatePO} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg">
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.supplier_name}</option>
              ))}
            </select>
            <input type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg" />
            <input type="number" step="0.01" min="0" max="100" placeholder="Tax Rate %" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg" />
            <input placeholder="Tax Basis Note (e.g. VAT 15% / Exempt)" value={taxBasis} onChange={(e) => setTaxBasis(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          </div>
          <div className="space-y-2">
            <div className="flex justify-between items-center">
              <span className="text-xs font-semibold text-slate-700">Order Items</span>
              <button type="button" onClick={addLine} className="text-xs font-medium text-[#0D9488] hover:underline">+ Add Line</button>
            </div>
            {lines.map((line, i) => (
              <div key={i} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <select
                  value={line.product_id}
                  onChange={(e) => {
                    const next = [...lines];
                    const chosen = products.find((p) => p.id === e.target.value);
                    next[i].product_id = e.target.value;
                    if (chosen) {
                      next[i].unit_id = chosen.unit_id;
                      next[i].unit_cost = chosen.purchase_price;
                    }
                    setLines(next);
                  }}
                  className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                >
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.product_name}</option>
                  ))}
                </select>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  placeholder="Qty"
                  value={line.ordered_quantity}
                  onChange={(e) => {
                    const next = [...lines];
                    next[i].ordered_quantity = e.target.value;
                    setLines(next);
                  }}
                  className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="Unit Cost (ETB)"
                  value={line.unit_cost}
                  onChange={(e) => {
                    const next = [...lines];
                    next[i].unit_cost = e.target.value;
                    setLines(next);
                  }}
                  className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
                <select
                  value={line.unit_id}
                  onChange={(e) => {
                    const next = [...lines];
                    next[i].unit_id = e.target.value;
                    setLines(next);
                  }}
                  className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                >
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>{u.unit_name}</option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 text-xs bg-slate-100 rounded-lg">{t.cancel}</button>
            <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] rounded-lg">Save Draft PO</button>
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {orders.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-3 font-medium">PO Number</th>
                  <th className="text-left px-4 py-3 font-medium">Supplier</th>
                  <th className="text-left px-4 py-3 font-medium">Date</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-right px-4 py-3 font-medium">Total (ETB)</th>
                  <th className="text-right px-5 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((po) => (
                  <tr key={po.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-900">{po.purchase_order_number}</td>
                    <td className="px-4 py-3 text-slate-700">{po.supplier_name}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500">{po.order_date}</td>
                    <td className="px-4 py-3 text-xs font-medium capitalize">{po.status.replace("_", " ")}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">{formatETB(po.total_amount)}</td>
                    <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                      {po.status === "draft" && canSubmit && (
                        <button onClick={() => runAction(po.id, "submit")} className="text-xs font-semibold text-[#0D9488] hover:underline">Submit</button>
                      )}
                      {po.status === "submitted" && canApprove && (
                        <button onClick={() => runAction(po.id, "approve")} className="text-xs font-semibold text-[#16A34A] hover:underline">Approve</button>
                      )}
                      {(po.status === "draft" || po.status === "submitted") && canCancel && (
                        <button onClick={() => runAction(po.id, "cancel")} className="text-xs font-medium text-[#DC2626] hover:underline">Cancel</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export const GoodsReceivingView: React.FC<PurchasingProps> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const canCreate = currentUser.is_super_admin || currentUser.permissions.includes("goods_receipts.create");
  const canConfirm = currentUser.is_super_admin || currentUser.permissions.includes("goods_receipts.confirm");

  const [receipts, setReceipts] = useState<GoodsReceiptRecord[]>([]);
  const [receivablePOs, setReceivablePOs] = useState<PurchaseOrderItemRecord[]>([]);
  const [locations, setLocations] = useState<InventoryLocationItem[]>([]);
  const [selectedPoId, setSelectedPoId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [receivedDate, setReceivedDate] = useState(new Date().toISOString().slice(0, 10));
  const [deliveryNote, setDeliveryNote] = useState("");
  const [grItems, setGrItems] = useState<
    Array<{
      purchase_order_item_id: string;
      product_id: string;
      product_name: string;
      remaining: string;
      accepted_quantity: string;
      rejected_quantity: string;
      unit_cost: string;
      batch_number: string;
      expiry_date: string;
      unit_id: string;
    }>
  >([]);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAll = async () => {
    const [grs, pos, locs] = await Promise.all([
      apiRequest<GoodsReceiptRecord[]>("/goods-receipts"),
      apiRequest<PurchaseOrderItemRecord[]>("/purchase-orders"),
      apiRequest<InventoryLocationItem[]>("/inventory/locations"),
    ]);
    setReceipts(grs);
    const activePOs = pos.filter((p) => p.status === "approved" || p.status === "partially_received");
    setReceivablePOs(activePOs);
    setLocations(locs);
    if (!locationId && locs.length > 0) setLocationId(locs[0].id);
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleSelectPO = (poId: string) => {
    setSelectedPoId(poId);
    const po = receivablePOs.find((p) => p.id === poId);
    if (!po) {
      setGrItems([]);
      return;
    }
    setGrItems(
      po.items
        .filter((it) => Number(it.remaining_quantity) > 0)
        .map((it) => ({
          purchase_order_item_id: it.id,
          product_id: it.product_id,
          product_name: it.product_name,
          remaining: it.remaining_quantity,
          accepted_quantity: it.remaining_quantity,
          rejected_quantity: "0",
          unit_cost: it.unit_cost,
          batch_number: "",
          expiry_date: "",
          unit_id: it.unit_id,
        }))
    );
  };

  const handleCreateGR = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest("/goods-receipts", {
        method: "POST",
        body: JSON.stringify({
          purchase_order_id: selectedPoId,
          inventory_location_id: locationId,
          received_date: receivedDate,
          delivery_note_number: deliveryNote || null,
          items: grItems.map((it) => ({
            purchase_order_item_id: it.purchase_order_item_id,
            product_id: it.product_id,
            received_quantity: String(Number(it.accepted_quantity) + Number(it.rejected_quantity)),
            accepted_quantity: it.accepted_quantity,
            rejected_quantity: it.rejected_quantity,
            unit_cost: it.unit_cost,
            batch_number: it.batch_number || null,
            expiry_date: it.expiry_date || null,
            unit_id: it.unit_id,
          })),
        }),
      });
      setSelectedPoId("");
      setGrItems([]);
      setMsg({ type: "ok", text: "Draft goods receipt created. Click Confirm to post into inventory." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to create goods receipt." });
    }
  };

  const handleConfirmGR = async (id: string) => {
    setMsg(null);
    try {
      await apiRequest(`/goods-receipts/${id}/confirm`, { method: "POST" });
      setMsg({ type: "ok", text: "Goods receipt confirmed and inventory stock updated." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Confirmation failed." });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navGoodsReceiving}</h2>
        <p className="text-sm text-slate-500 mt-1">
          Receive partial or full deliveries against approved POs, inspect accepted/rejected quantities, and post batches to inventory.
        </p>
      </div>

      {msg && (
        <div
          className={`p-3 rounded-lg border text-sm ${
            msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"
          }`}
        >
          {msg.text}
        </div>
      )}

      {canCreate && receivablePOs.length > 0 && (
        <form onSubmit={handleCreateGR} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Receive Delivery Against Approved PO</h3>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <select value={selectedPoId} onChange={(e) => handleSelectPO(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg">
              <option value="">Select Approved PO...</option>
              {receivablePOs.map((po) => (
                <option key={po.id} value={po.id}>
                  {po.purchase_order_number} · {po.supplier_name}
                </option>
              ))}
            </select>
            <select value={locationId} onChange={(e) => setLocationId(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg">
              {locations.map((l) => (
                <option key={l.id} value={l.id}>{l.location_name}</option>
              ))}
            </select>
            <input type="date" value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg" />
            <input placeholder="Delivery Note #" value={deliveryNote} onChange={(e) => setDeliveryNote(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          </div>

          {grItems.length > 0 && (
            <div className="space-y-2">
              {grItems.map((it, idx) => (
                <div key={it.purchase_order_item_id} className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-center border-t border-slate-100 pt-2">
                  <div className="text-xs font-medium text-slate-800">
                    {it.product_name} <span className="text-slate-400">(Rem: {formatQty(it.remaining)})</span>
                  </div>
                  <input
                    type="number"
                    step="0.0001"
                    min="0"
                    placeholder="Accepted Qty"
                    value={it.accepted_quantity}
                    onChange={(e) => {
                      const next = [...grItems];
                      next[idx].accepted_quantity = e.target.value;
                      setGrItems(next);
                    }}
                    className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                  />
                  <input
                    type="number"
                    step="0.0001"
                    min="0"
                    placeholder="Rejected Qty"
                    value={it.rejected_quantity}
                    onChange={(e) => {
                      const next = [...grItems];
                      next[idx].rejected_quantity = e.target.value;
                      setGrItems(next);
                    }}
                    className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                  />
                  <input
                    placeholder="Batch #"
                    value={it.batch_number}
                    onChange={(e) => {
                      const next = [...grItems];
                      next[idx].batch_number = e.target.value;
                      setGrItems(next);
                    }}
                    className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                  />
                  <input
                    type="date"
                    value={it.expiry_date}
                    onChange={(e) => {
                      const next = [...grItems];
                      next[idx].expiry_date = e.target.value;
                      setGrItems(next);
                    }}
                    className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
              ))}
              <div className="flex justify-end pt-2">
                <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">
                  Create Draft Receipt
                </button>
              </div>
            </div>
          )}
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {receipts.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-3 font-medium">GR Number</th>
                  <th className="text-left px-4 py-3 font-medium">PO #</th>
                  <th className="text-left px-4 py-3 font-medium">Supplier</th>
                  <th className="text-left px-4 py-3 font-medium">Location</th>
                  <th className="text-left px-4 py-3 font-medium">Date</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-right px-5 py-3 font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {receipts.map((gr) => (
                  <tr key={gr.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-900">{gr.goods_receipt_number}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">{gr.purchase_order_number}</td>
                    <td className="px-4 py-3 text-slate-700">{gr.supplier_name}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{gr.location_name}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500">{gr.received_date}</td>
                    <td className="px-4 py-3 text-xs font-medium capitalize">
                      <span className={gr.status === "confirmed" ? "text-[#16A34A]" : "text-[#D97706]"}>{gr.status}</span>
                    </td>
                    <td className="px-5 py-3 text-right">
                      {gr.status === "draft" && canConfirm && (
                        <button onClick={() => handleConfirmGR(gr.id)} className="text-xs font-semibold text-[#0D9488] hover:underline">
                          Confirm Receipt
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
    </div>
  );
};

interface SupplierInvoiceRecord {
  id: string;
  invoice_number: string;
  supplier_id: string;
  supplier_name: string;
  payment_hold_status?: string;
  purchase_order_id: string;
  purchase_order_number: string;
  goods_receipt_id: string | null;
  goods_receipt_number: string | null;
  invoice_date: string;
  billed_amount: string;
  po_amount: string;
  received_amount: string;
  variance_amount: string;
  match_status: string;
  mismatch_notes: string | null;
}

interface SupplierPaymentRecord {
  id: string;
  payment_number: string;
  supplier_name: string;
  invoice_number: string;
  amount_paid: string;
  payment_method: string;
  bank_reference: string | null;
  payment_date: string;
  status: string;
}

interface BankChangeRecord {
  id: string;
  request_number: string;
  supplier_name: string;
  old_bank_name: string | null;
  old_bank_account_number: string | null;
  new_bank_name: string;
  new_bank_account_number: string;
  reason: string;
  status: string;
  requested_by_name: string | null;
  verified_by_name: string | null;
  created_at: string;
}

interface ConflictRecord {
  id: string;
  supplier_name: string;
  staff_name: string;
  relationship_description: string;
  status: string;
  created_at: string;
}

interface SupplierRiskScore {
  supplier_id: string;
  supplier_code: string;
  supplier_name: string;
  payment_hold_status: string;
  accepted_qty: string;
  rejected_qty: string;
  rejection_rate_pct: number;
  invoice_mismatches: number;
  risk_score: number;
  risk_tier: string;
}

export const ProcurementMatchingAndRiskView: React.FC<PurchasingProps> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const canMatch = currentUser.is_super_admin || currentUser.permissions.includes("procurement.invoices.match");
  const canRelease = currentUser.is_super_admin || currentUser.permissions.includes("procurement.payments.release");
  const canVerifyBank = currentUser.is_super_admin || currentUser.permissions.includes("suppliers.bank.verify");

  const [tab, setTab] = useState<"matching" | "bank_changes" | "conflicts" | "risk">("matching");
  const [invoices, setInvoices] = useState<SupplierInvoiceRecord[]>([]);
  const [payments, setPayments] = useState<SupplierPaymentRecord[]>([]);
  const [pos, setPos] = useState<PurchaseOrderItemRecord[]>([]);
  const [grns, setGrns] = useState<GoodsReceiptRecord[]>([]);
  const [bankChanges, setBankChanges] = useState<BankChangeRecord[]>([]);
  const [conflicts, setConflicts] = useState<ConflictRecord[]>([]);
  const [risks, setRisks] = useState<SupplierRiskScore[]>([]);

  const [poId, setPoId] = useState("");
  const [grnId, setGrnId] = useState("");
  const [invNum, setInvNum] = useState("");
  const [billedAmt, setBilledAmt] = useState("");
  const [payRef, setPayRef] = useState("");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAll = async () => {
    const [invList, payList, poList, grnList, bcList, coiList, riskList] = await Promise.all([
      apiRequest<SupplierInvoiceRecord[]>("/procurement/invoices"),
      apiRequest<SupplierPaymentRecord[]>("/procurement/payments"),
      apiRequest<PurchaseOrderItemRecord[]>("/purchase-orders"),
      apiRequest<GoodsReceiptRecord[]>("/goods-receipts"),
      apiRequest<BankChangeRecord[]>("/suppliers/bank-changes"),
      apiRequest<ConflictRecord[]>("/suppliers/conflicts"),
      apiRequest<SupplierRiskScore[]>("/suppliers/risk-performance"),
    ]);
    setInvoices(invList);
    setPayments(payList);
    setPos(poList.filter((p) => p.status !== "draft" && p.status !== "cancelled"));
    setGrns(grnList.filter((g) => g.status === "confirmed"));
    setBankChanges(bcList);
    setConflicts(coiList);
    setRisks(riskList);
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleMatchInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      const created = await apiRequest<SupplierInvoiceRecord>("/procurement/invoices", {
        method: "POST",
        body: JSON.stringify({
          purchase_order_id: poId,
          goods_receipt_id: grnId || null,
          invoice_number: invNum.trim() || null,
          billed_amount: billedAmt,
        }),
      });
      setInvNum("");
      setBilledAmt("");
      setMsg({
        type: created.match_status === "MATCHED" ? "ok" : "err",
        text: `${created.invoice_number}: ${created.match_status} — ${created.mismatch_notes || ""}`,
      });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Invoice matching failed." });
    }
  };

  const handleReleasePayment = async (invoiceId: string) => {
    setMsg(null);
    try {
      await apiRequest("/procurement/payments", {
        method: "POST",
        body: JSON.stringify({
          invoice_id: invoiceId,
          payment_method: "bank_transfer",
          bank_reference: payRef.trim() || null,
        }),
      });
      setPayRef("");
      setMsg({ type: "ok", text: "Supplier payment released." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Payment blocked." });
    }
  };

  const handleVerifyBank = async (id: string, approve: boolean) => {
    setMsg(null);
    try {
      await apiRequest(`/suppliers/bank-changes/${id}/verify`, {
        method: "POST",
        body: JSON.stringify({ approve, notes: approve ? "Verified independently" : "Rejected change" }),
      });
      setMsg({ type: "ok", text: `Bank change ${approve ? "verified & hold cleared" : "rejected & hold cleared"}.` });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Bank verification failed." });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navProcurementMatching || "3-Way Invoice Matching & Supplier Risk"}</h2>
        <p className="text-sm text-slate-500 mt-1">
          Block overbilled supplier invoices, verify supplier bank account changes via dual-control, and audit supplier rejection/risk scores.
        </p>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{msg.text}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 p-1 rounded-lg w-fit text-xs font-semibold">
        <button onClick={() => setTab("matching")} className={`px-3 py-1.5 rounded-md inline-flex items-center gap-1.5 ${tab === "matching" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}>
          <Scale className="w-3.5 h-3.5" /> 3-Way Match & Payments ({invoices.length})
        </button>
        <button onClick={() => setTab("bank_changes")} className={`px-3 py-1.5 rounded-md inline-flex items-center gap-1.5 ${tab === "bank_changes" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}>
          <Landmark className="w-3.5 h-3.5" /> Bank Change Holds ({bankChanges.filter((b) => b.status === "pending_verification").length})
        </button>
        <button onClick={() => setTab("conflicts")} className={`px-3 py-1.5 rounded-md inline-flex items-center gap-1.5 ${tab === "conflicts" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}>
          <Users className="w-3.5 h-3.5" /> COI Disclosures ({conflicts.length})
        </button>
        <button onClick={() => setTab("risk")} className={`px-3 py-1.5 rounded-md inline-flex items-center gap-1.5 ${tab === "risk" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}>
          <ShieldAlert className="w-3.5 h-3.5" /> Risk Scorecard ({risks.length})
        </button>
      </div>

      {tab === "matching" && (
        <div className="space-y-6">
          {canMatch && (
            <form onSubmit={handleMatchInvoice} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-5 gap-3">
              <select required value={poId} onChange={(e) => setPoId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
                <option value="">Select PO...</option>
                {pos.map((p) => <option key={p.id} value={p.id}>{p.purchase_order_number} · {p.supplier_name} ({formatETB(p.total_amount)})</option>)}
              </select>
              <select value={grnId} onChange={(e) => setGrnId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
                <option value="">Confirmed GRN (optional)...</option>
                {grns.filter((g) => !poId || g.purchase_order_id === poId).map((g) => (
                  <option key={g.id} value={g.id}>{g.goods_receipt_number}</option>
                ))}
              </select>
              <input placeholder="Supplier Invoice #" value={invNum} onChange={(e) => setInvNum(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              <input required type="number" step="0.01" min="0.01" placeholder="Billed Amount (ETB) *" value={billedAmt} onChange={(e) => setBilledAmt(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">
                Run 3-Way Match
              </button>
            </form>
          )}

          {canRelease && (
            <div className="flex items-center gap-2 max-w-md">
              <input placeholder="Optional bank payment reference for next release..." value={payRef} onChange={(e) => setPayRef(e.target.value)} className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg" />
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium">Invoice #</th>
                    <th className="text-left px-4 py-3 font-medium">Supplier / PO</th>
                    <th className="text-right px-4 py-3 font-medium">PO Amt</th>
                    <th className="text-right px-4 py-3 font-medium">Received Val</th>
                    <th className="text-right px-4 py-3 font-medium">Billed Amt</th>
                    <th className="text-left px-4 py-3 font-medium">Match Status</th>
                    <th className="text-right px-4 py-3 font-medium">Payment Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invoices.map((inv) => (
                    <tr key={inv.id}>
                      <td className="px-4 py-3 font-mono font-semibold text-[#0F294A]">{inv.invoice_number}</td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">{inv.supplier_name}</p>
                        <p className="text-slate-500 font-mono">{inv.purchase_order_number} {inv.goods_receipt_number ? `· ${inv.goods_receipt_number}` : ""}</p>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatETB(inv.po_amount)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatETB(inv.received_amount)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">{formatETB(inv.billed_amount)}</td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold uppercase ${
                          inv.match_status === "PAID" || inv.match_status === "MATCHED"
                            ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
                            : "bg-red-50 border-red-200 text-[#DC2626]"
                        }`}>
                          {inv.match_status}
                        </span>
                        {inv.payment_hold_status === "ON_HOLD" && (
                          <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[#D97706] text-[10px] font-semibold">HOLD</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canRelease && inv.match_status !== "PAID" && (
                          <button onClick={() => handleReleasePayment(inv.id)} className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0D9488] rounded-lg">
                            Release Payment
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {payments.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-900">Released Supplier Payments</div>
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-medium">Payment #</th>
                    <th className="text-left px-4 py-2.5 font-medium">Supplier</th>
                    <th className="text-left px-4 py-2.5 font-medium">Invoice #</th>
                    <th className="text-right px-4 py-2.5 font-medium">Amount Paid</th>
                    <th className="text-left px-4 py-2.5 font-medium">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td className="px-4 py-2.5 font-mono font-semibold">{p.payment_number}</td>
                      <td className="px-4 py-2.5">{p.supplier_name}</td>
                      <td className="px-4 py-2.5 font-mono">{p.invoice_number}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-[#16A34A]">{formatETB(p.amount_paid)}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-500">{p.payment_date}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === "bank_changes" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {bankChanges.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-4 py-3 font-medium">Request #</th>
                  <th className="text-left px-4 py-3 font-medium">Supplier</th>
                  <th className="text-left px-4 py-3 font-medium">Old Bank → New Bank</th>
                  <th className="text-left px-4 py-3 font-medium">Reason</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-right px-4 py-3 font-medium">Verify</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bankChanges.map((bc) => (
                  <tr key={bc.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{bc.request_number}</td>
                    <td className="px-4 py-3 font-medium">{bc.supplier_name}</td>
                    <td className="px-4 py-3">
                      <span className="text-slate-400">{bc.old_bank_name || "None"} ({bc.old_bank_account_number || "—"})</span> →{" "}
                      <span className="font-semibold text-slate-900">{bc.new_bank_name} ({bc.new_bank_account_number})</span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{bc.reason}</td>
                    <td className="px-4 py-3 uppercase font-semibold">{bc.status.replace("_", " ")}</td>
                    <td className="px-4 py-3 text-right space-x-2">
                      {bc.status === "pending_verification" && canVerifyBank && (
                        <>
                          <button onClick={() => handleVerifyBank(bc.id, true)} className="text-[#16A34A] font-semibold hover:underline">Verify</button>
                          <button onClick={() => handleVerifyBank(bc.id, false)} className="text-[#DC2626] font-semibold hover:underline">Reject</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "conflicts" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {conflicts.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-4 py-3 font-medium">Supplier</th>
                  <th className="text-left px-4 py-3 font-medium">Related Staff</th>
                  <th className="text-left px-4 py-3 font-medium">Relationship</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {conflicts.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{c.supplier_name}</td>
                    <td className="px-4 py-3 font-semibold">{c.staff_name}</td>
                    <td className="px-4 py-3 text-slate-600">{c.relationship_description}</td>
                    <td className="px-4 py-3 uppercase font-semibold text-[#D97706]">{c.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "risk" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
              <tr>
                <th className="text-left px-4 py-3 font-medium">Supplier</th>
                <th className="text-right px-4 py-3 font-medium">Accepted Qty</th>
                <th className="text-right px-4 py-3 font-medium">Rejected Qty</th>
                <th className="text-right px-4 py-3 font-medium">Rejection Rate</th>
                <th className="text-right px-4 py-3 font-medium">Invoice Mismatches</th>
                <th className="text-right px-4 py-3 font-medium">Risk Score</th>
                <th className="text-left px-4 py-3 font-medium">Tier</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {risks.map((r) => (
                <tr key={r.supplier_id}>
                  <td className="px-4 py-3 font-medium text-slate-900">
                    {r.supplier_name} <span className="font-mono text-slate-400">({r.supplier_code})</span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{r.accepted_qty}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{r.rejected_qty}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{r.rejection_rate_pct}%</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{r.invoice_mismatches}</td>
                  <td className="px-4 py-3 text-right font-mono font-bold tabular-nums">{r.risk_score}/100</td>
                  <td className="px-4 py-3">
                    <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                      r.risk_tier === "HIGH" ? "bg-red-50 border-red-200 text-[#DC2626]" : r.risk_tier === "MEDIUM" ? "bg-amber-50 border-amber-200 text-[#D97706]" : "bg-emerald-50 border-emerald-200 text-[#16A34A]"
                    }`}>
                      {r.risk_tier}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

