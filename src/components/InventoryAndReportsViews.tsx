import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, ClipboardList, Download, EyeOff, Plus, ShieldAlert } from "lucide-react";
import { apiRequest, downloadReportFile } from "../services/api";
import {
  AuthUser,
  InventoryBalanceItem,
  InventoryBatchItem,
  InventoryLocationItem,
  InventorySecurityAlert,
  InventoryTransactionItem,
  InventoryTransferItemRecord,
  ProductItem,
  StockCountRecord,
  UnitItem,
} from "../types/api";
import { CalendarMode, formatDisplayDate, formatETB, formatQty, LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";

interface InvProps {
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
  initialMode?: "issue" | "adjust";
  initialAdjType?: string;
  viewTitle?: string;
}

export const InventoryOverviewView: React.FC<InvProps> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const [balances, setBalances] = useState<InventoryBalanceItem[]>([]);
  const [batches, setBatches] = useState<InventoryBatchItem[]>([]);
  const [locations, setLocations] = useState<InventoryLocationItem[]>([]);
  const [locFilter, setLocFilter] = useState("");
  const [loading, setLoading] = useState(true);

  const loadAll = async () => {
    setLoading(true);
    try {
      const qs = locFilter ? `?location_id=${locFilter}` : "";
      const [bal, bat, loc] = await Promise.all([
        apiRequest<InventoryBalanceItem[]>(`/inventory/balances${qs}`),
        apiRequest<InventoryBatchItem[]>(`/inventory/batches${qs}`),
        apiRequest<InventoryLocationItem[]>("/inventory/locations"),
      ]);
      setBalances(bal);
      setBatches(bat);
      setLocations(loc);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [locFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navInventoryOverview}</h2>
          <p className="text-sm text-slate-500 mt-1">
            Real-time stock balances by location and FEFO batch expiry monitoring ({currentUser.role_name}).
          </p>
        </div>
        <select
          value={locFilter}
          onChange={(e) => setLocFilter(e.target.value)}
          className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg"
        >
          <option value="">All Store Locations</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>{l.location_name}</option>
          ))}
        </select>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Stock Balances by Location</h3>
        </div>
        {loading ? (
          <div className="p-8 text-sm text-slate-500">{t.loading}</div>
        ) : balances.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-2.5 font-medium">Product</th>
                  <th className="text-left px-4 py-2.5 font-medium">Location</th>
                  <th className="text-right px-4 py-2.5 font-medium">On Hand</th>
                  <th className="text-right px-4 py-2.5 font-medium">WAC (ETB)</th>
                  <th className="text-right px-5 py-2.5 font-medium">Total Value (ETB)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {balances.map((b) => (
                  <tr key={`${b.product_id}-${b.inventory_location_id}`} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5">
                      <p className="font-medium text-slate-900">{b.product_name}</p>
                      <p className="text-xs font-mono text-slate-400">{b.product_code}</p>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{b.location_name}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      <span className={b.is_low_stock ? "text-[#D97706] font-semibold" : "text-slate-800"}>
                        {formatQty(b.quantity)} {b.unit_abbreviation}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">{formatETB(b.weighted_avg_cost)}</td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">{formatETB(b.total_value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Active Batches & FEFO Expiry Queue</h3>
        </div>
        {batches.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-2.5 font-medium">Batch #</th>
                  <th className="text-left px-4 py-2.5 font-medium">Product</th>
                  <th className="text-left px-4 py-2.5 font-medium">Location</th>
                  <th className="text-right px-4 py-2.5 font-medium">Remaining</th>
                  <th className="text-left px-4 py-2.5 font-medium">Expiry Date</th>
                  <th className="text-left px-5 py-2.5 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {batches.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-800">{b.batch_number}</td>
                    <td className="px-4 py-2.5 text-slate-900">{b.product_name}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{b.location_name}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatQty(b.quantity_remaining)}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{b.expiry_date || "No Expiry"}</td>
                    <td className="px-5 py-2.5 text-xs font-semibold capitalize">
                      <span
                        className={
                          b.expiry_status === "expired"
                            ? "text-[#DC2626]"
                            : b.expiry_status === "near_expiry"
                            ? "text-[#D97706]"
                            : "text-[#16A34A]"
                        }
                      >
                        {b.expiry_status.replace("_", " ")}
                      </span>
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

export const InventoryLocationsView: React.FC<InvProps> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const canManage = currentUser.is_super_admin || currentUser.permissions.includes("categories.manage");
  const [locations, setLocations] = useState<InventoryLocationItem[]>([]);
  const [name, setName] = useState("");
  const [nameAm, setNameAm] = useState("");
  const [desc, setDesc] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const loadLocs = async () => {
    setLocations(await apiRequest<InventoryLocationItem[]>("/inventory/locations"));
  };
  useEffect(() => { loadLocs(); }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest("/inventory/locations", {
      method: "POST",
      body: JSON.stringify({ location_name: name, location_name_am: nameAm || null, description: desc || null }),
    });
    setName(""); setNameAm(""); setDesc("");
    setMsg("Inventory location created.");
    await loadLocs();
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navInventoryLocations}</h2>
        <p className="text-sm text-slate-500 mt-1">Manage hospital cafeteria storage rooms and counters.</p>
      </div>
      {msg && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-[#16A34A]">{msg}</div>}
      {canManage && (
        <form onSubmit={handleAdd} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-4 gap-3">
          <input required placeholder="Location name *" value={name} onChange={(e) => setName(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          <input placeholder="Amharic name" value={nameAm} onChange={(e) => setNameAm(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          <input placeholder="Description" value={desc} onChange={(e) => setDesc(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">Add Location</button>
        </form>
      )}
      <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
        {locations.map((l) => (
          <div key={l.id} className="px-5 py-3.5 flex items-center justify-between">
            <div>
              <p className="font-medium text-slate-900">{l.location_name} {l.location_name_am ? `· ${l.location_name_am}` : ""}</p>
              <p className="text-xs text-slate-500">{l.description || "—"}</p>
            </div>
            <span className="text-xs font-medium text-[#16A34A]">{l.is_active ? t.active : t.inactive}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const StockTransfersView: React.FC<InvProps> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const canTransfer = currentUser.is_super_admin || currentUser.permissions.includes("inventory.transfer");
  const [transfers, setTransfers] = useState<InventoryTransferItemRecord[]>([]);
  const [locations, setLocations] = useState<InventoryLocationItem[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [srcId, setSrcId] = useState("");
  const [dstId, setDstId] = useState("");
  const [prodId, setProdId] = useState("");
  const [qty, setQty] = useState("1");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAll = async () => {
    const [tr, loc, prod, u] = await Promise.all([
      apiRequest<InventoryTransferItemRecord[]>("/inventory/transfers"),
      apiRequest<InventoryLocationItem[]>("/inventory/locations"),
      apiRequest<ProductItem[]>("/products?is_active=true"),
      apiRequest<UnitItem[]>("/units"),
    ]);
    setTransfers(tr); setLocations(loc); setProducts(prod); setUnits(u);
    if (!srcId && loc.length > 0) setSrcId(loc[0].id);
    if (!dstId && loc.length > 1) setDstId(loc[1].id);
    if (!prodId && prod.length > 0) setProdId(prod[0].id);
  };
  useEffect(() => { loadAll(); }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    const chosen = products.find((p) => p.id === prodId);
    if (!chosen) return;
    try {
      await apiRequest("/inventory/transfers", {
        method: "POST",
        body: JSON.stringify({
          source_location_id: srcId,
          destination_location_id: dstId,
          items: [{ product_id: prodId, quantity: qty, unit_id: chosen.unit_id || units[0]?.id }],
        }),
      });
      setMsg({ type: "ok", text: "Stock transfer created." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Transfer failed." });
    }
  };

  const runAction = async (id: string, action: "approve" | "complete") => {
    setMsg(null);
    try {
      await apiRequest(`/inventory/transfers/${id}/${action}`, { method: "POST" });
      setMsg({ type: "ok", text: `Transfer ${action}d.` });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : `Failed to ${action} transfer.` });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navStockTransfers}</h2>
        <p className="text-sm text-slate-500 mt-1">Move inventory atomically between Main Store, Kitchen Store, Beverage Store, and Counter.</p>
      </div>
      {msg && (
        <div className={`p-3 rounded-lg border text-sm ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.text}
        </div>
      )}
      {canTransfer && products.length > 0 && (
        <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-5 gap-3">
          <select value={srcId} onChange={(e) => setSrcId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
            {locations.map((l) => <option key={l.id} value={l.id}>From: {l.location_name}</option>)}
          </select>
          <select value={dstId} onChange={(e) => setDstId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
            {locations.map((l) => <option key={l.id} value={l.id}>To: {l.location_name}</option>)}
          </select>
          <select value={prodId} onChange={(e) => setProdId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
            {products.map((p) => <option key={p.id} value={p.id}>{p.product_name}</option>)}
          </select>
          <input type="number" step="0.0001" min="0.0001" value={qty} onChange={(e) => setQty(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg" placeholder="Qty" />
          <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">Request Transfer</button>
        </form>
      )}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {transfers.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
              <tr>
                <th className="text-left px-5 py-3 font-medium">Transfer #</th>
                <th className="text-left px-4 py-3 font-medium">Route</th>
                <th className="text-left px-4 py-3 font-medium">Items</th>
                <th className="text-left px-4 py-3 font-medium">Status</th>
                <th className="text-right px-5 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {transfers.map((tr) => (
                <tr key={tr.id}>
                  <td className="px-5 py-3 font-mono text-xs font-semibold">{tr.transfer_number}</td>
                  <td className="px-4 py-3 text-xs">{tr.source_location_name} → {tr.destination_location_name}</td>
                  <td className="px-4 py-3 text-xs">{tr.items.map((it) => `${it.product_name} (${formatQty(it.quantity)} ${it.unit_abbreviation})`).join(", ")}</td>
                  <td className="px-4 py-3 text-xs capitalize font-medium">{tr.status}</td>
                  <td className="px-5 py-3 text-right space-x-2">
                    {tr.status === "submitted" && canTransfer && (
                      <button onClick={() => runAction(tr.id, "approve")} className="text-xs font-semibold text-[#0D9488] hover:underline">Approve</button>
                    )}
                    {tr.status === "approved" && canTransfer && (
                      <button onClick={() => runAction(tr.id, "complete")} className="text-xs font-semibold text-[#16A34A] hover:underline">Complete</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

export const StockAdjustmentsView: React.FC<InvProps> = ({
  lang,
  calendarMode,
  currentUser,
  initialMode = "issue",
  initialAdjType = "Damaged Stock",
  viewTitle,
}) => {
  const t = translations[lang];
  const canAdjust = currentUser.is_super_admin || currentUser.permissions.includes("inventory.adjust");
  const canIssue = currentUser.is_super_admin || currentUser.permissions.includes("inventory.issue");

  const [txs, setTxs] = useState<InventoryTransactionItem[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [locations, setLocations] = useState<InventoryLocationItem[]>([]);
  const [mode, setMode] = useState<"issue" | "adjust">(initialMode);
  const [productId, setProductId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [adjType, setAdjType] = useState(initialAdjType);
  const [qty, setQty] = useState("1");
  const [unitCost, setUnitCost] = useState("");
  const [notes, setNotes] = useState("");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    setMode(initialMode);
    setAdjType(initialAdjType);
  }, [initialMode, initialAdjType]);

  const loadAll = async () => {
    const [txList, prod, loc] = await Promise.all([
      apiRequest<InventoryTransactionItem[]>("/inventory/transactions"),
      apiRequest<ProductItem[]>("/products?is_active=true"),
      apiRequest<InventoryLocationItem[]>("/inventory/locations"),
    ]);
    setTxs(txList); setProducts(prod); setLocations(loc);
    if (!productId && prod.length > 0) setProductId(prod[0].id);
    if (!locationId && loc.length > 0) setLocationId(loc[0].id);
  };
  useEffect(() => { loadAll(); }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      if (mode === "issue") {
        await apiRequest("/inventory/issues", {
          method: "POST",
          body: JSON.stringify({
            product_id: productId,
            inventory_location_id: locationId,
            quantity: qty,
            notes: notes || null,
          }),
        });
      } else {
        await apiRequest("/inventory/adjustments", {
          method: "POST",
          body: JSON.stringify({
            product_id: productId,
            inventory_location_id: locationId,
            adjustment_type: adjType,
            quantity: qty,
            unit_cost: unitCost ? unitCost : null,
            notes,
          }),
        });
      }
      setNotes("");
      setMsg({ type: "ok", text: "Immutable inventory transaction recorded." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Transaction failed." });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{viewTitle || t.navStockAdjustments}</h2>
        <p className="text-sm text-slate-500 mt-1">
          Issue stock (FEFO), record opening balances, adjustments, damaged/expired stock, and inspect the immutable stock ledger.
        </p>
      </div>
      {msg && (
        <div className={`p-3 rounded-lg border text-sm ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.text}
        </div>
      )}
      {(canIssue || canAdjust) && products.length > 0 && (
        <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
            {canIssue && (
              <button type="button" onClick={() => setMode("issue")} className={`px-3 py-1.5 text-xs font-medium rounded-md ${mode === "issue" ? "bg-white shadow-sm" : "text-slate-600"}`}>
                Stock Issue (FEFO)
              </button>
            )}
            {canAdjust && (
              <button type="button" onClick={() => setMode("adjust")} className={`px-3 py-1.5 text-xs font-medium rounded-md ${mode === "adjust" ? "bg-white shadow-sm" : "text-slate-600"}`}>
                Stock Adjustment / Wastage
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <select value={productId} onChange={(e) => setProductId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
              {products.map((p) => <option key={p.id} value={p.id}>{p.product_name} ({formatQty(p.current_stock)} {p.unit_abbreviation})</option>)}
            </select>
            <select value={locationId} onChange={(e) => setLocationId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
              {locations.map((l) => <option key={l.id} value={l.id}>{l.location_name}</option>)}
            </select>
            {mode === "adjust" && (
              <select value={adjType} onChange={(e) => setAdjType(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
                <option value="Opening Balance">Opening Balance</option>
                <option value="Stock Adjustment Increase">Stock Adjustment Increase</option>
                <option value="Stock Adjustment Decrease">Stock Adjustment Decrease</option>
                <option value="Damaged Stock">Damaged Stock</option>
                <option value="Expired Stock">Expired Stock</option>
                <option value="Wastage">Wastage</option>
                <option value="Return to Supplier">Return to Supplier</option>
              </select>
            )}
            <input type="number" step="0.0001" min="0.0001" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="Quantity" className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            {mode === "adjust" && (adjType === "Opening Balance" || adjType === "Stock Adjustment Increase") && (
              <input type="number" step="0.01" min="0" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} placeholder="Unit Cost ETB (optional)" className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            )}
            <input required={mode === "adjust"} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Reason / Notes *" className="px-3 py-2 text-xs border border-slate-300 rounded-lg md:col-span-2" />
            <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">Post Transaction</button>
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Immutable Inventory Stock Ledger</h3>
        </div>
        {txs.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-2.5 font-medium">TX #</th>
                  <th className="text-left px-4 py-2.5 font-medium">Date</th>
                  <th className="text-left px-4 py-2.5 font-medium">Product</th>
                  <th className="text-left px-4 py-2.5 font-medium">Location</th>
                  <th className="text-left px-4 py-2.5 font-medium">Type</th>
                  <th className="text-right px-4 py-2.5 font-medium">Qty</th>
                  <th className="text-right px-4 py-2.5 font-medium">Bal After</th>
                  <th className="text-left px-5 py-2.5 font-medium">By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {txs.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-mono text-xs">{tx.transaction_number}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{formatDisplayDate(tx.created_at, calendarMode, lang, true)}</td>
                    <td className="px-4 py-2.5 text-slate-900">{tx.product_name}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{tx.location_name}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">{tx.transaction_type}</td>
                    <td className={`px-4 py-2.5 text-right font-mono tabular-nums font-semibold ${Number(tx.quantity) >= 0 ? "text-[#16A34A]" : "text-[#D97706]"}`}>
                      {Number(tx.quantity) >= 0 ? `+${formatQty(tx.quantity)}` : formatQty(tx.quantity)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">{formatQty(tx.balance_after)}</td>
                    <td className="px-5 py-2.5 text-xs text-slate-600">{tx.performed_by_name}</td>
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

export const PhysicalStockCountView: React.FC<InvProps> = ({ lang, currentUser }) => {
  const t = translations[lang];
  const canCount = currentUser.is_super_admin || currentUser.permissions.includes("inventory.count");
  const canApprove = currentUser.is_super_admin || currentUser.permissions.includes("inventory.approve_adjustments");

  const [counts, setCounts] = useState<StockCountRecord[]>([]);
  const [locations, setLocations] = useState<InventoryLocationItem[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [locId, setLocId] = useState("");
  const [prodId, setProdId] = useState("");
  const [countedQty, setCountedQty] = useState("0");
  const [isBlindCount, setIsBlindCount] = useState(true);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAll = async () => {
    const [c, l, p] = await Promise.all([
      apiRequest<StockCountRecord[]>("/inventory/stock-counts"),
      apiRequest<InventoryLocationItem[]>("/inventory/locations"),
      apiRequest<ProductItem[]>("/products?is_active=true"),
    ]);
    setCounts(c); setLocations(l); setProducts(p);
    if (!locId && l.length > 0) setLocId(l[0].id);
    if (!prodId && p.length > 0) setProdId(p[0].id);
  };
  useEffect(() => { loadAll(); }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest("/inventory/stock-counts", {
        method: "POST",
        body: JSON.stringify({
          inventory_location_id: locId,
          count_date: new Date().toISOString().slice(0, 10),
          is_blind_count: isBlindCount,
          items: [{ product_id: prodId, counted_quantity: countedQty }],
        }),
      });
      setMsg({ type: "ok", text: isBlindCount ? "Blind stock count recorded (system quantity masked until submitted)." : "Physical stock count recorded with calculated variance." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to create stock count." });
    }
  };

  const runAction = async (id: string, action: "submit" | "approve" | "complete") => {
    setMsg(null);
    try {
      await apiRequest(`/inventory/stock-counts/${id}/${action}`, { method: "POST" });
      setMsg({ type: "ok", text: `Stock count ${action}d.` });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : `Failed to ${action}.` });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navStockCounts}</h2>
        <p className="text-sm text-slate-500 mt-1">Compare physical warehouse counts against recorded balances (blind count supported) and post approved variances.</p>
      </div>
      {msg && <div className={`p-3 rounded-lg border text-sm ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>{msg.text}</div>}
      {canCount && products.length > 0 && (
        <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-5 gap-3 items-center">
          <select value={locId} onChange={(e) => setLocId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
            {locations.map((l) => <option key={l.id} value={l.id}>{l.location_name}</option>)}
          </select>
          <select value={prodId} onChange={(e) => setProdId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
            {products.map((p) => <option key={p.id} value={p.id}>{p.product_name}</option>)}
          </select>
          <input type="number" step="0.0001" min="0" value={countedQty} onChange={(e) => setCountedQty(e.target.value)} placeholder="Counted Qty" className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input type="checkbox" checked={isBlindCount} onChange={(e) => setIsBlindCount(e.target.checked)} className="rounded border-slate-300" />
            <EyeOff className="w-3.5 h-3.5 text-slate-500" />
            <span>Blind Count</span>
          </label>
          <button type="submit" className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">
            <Plus className="w-3.5 h-3.5" /> Record Count
          </button>
        </form>
      )}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {counts.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
              <tr>
                <th className="text-left px-5 py-3 font-medium">Count #</th>
                <th className="text-left px-4 py-3 font-medium">Location</th>
                <th className="text-left px-4 py-3 font-medium">Variances</th>
                <th className="text-left px-4 py-3 font-medium">Status</th>
                <th className="text-right px-5 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {counts.map((sc) => (
                <tr key={sc.id}>
                  <td className="px-5 py-3 font-mono text-xs font-semibold">
                    <div>{sc.count_number}</div>
                    {sc.is_blind_count && (
                      <span className="inline-block mt-1 px-1.5 py-0.5 text-[10px] font-semibold bg-slate-100 border border-slate-200 text-slate-600 rounded">
                        BLIND
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs">{sc.location_name} · {sc.count_date}</td>
                  <td className="px-4 py-3 text-xs font-mono">
                    {sc.items.map((it) => {
                      const sysDisp = it.system_quantity === "BLIND" ? "BLIND (Hidden)" : formatQty(it.system_quantity);
                      const varDisp = it.variance_quantity === "BLIND" ? "BLIND" : formatQty(it.variance_quantity);
                      return `${it.product_name}: Sys ${sysDisp} vs Cnt ${formatQty(it.counted_quantity)} (Var ${varDisp})`;
                    }).join("; ")}
                  </td>
                  <td className="px-4 py-3 text-xs capitalize font-medium">{sc.status}</td>
                  <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                    {sc.status === "draft" && canCount && <button onClick={() => runAction(sc.id, "submit")} className="text-xs font-semibold text-[#0D9488] hover:underline">Submit</button>}
                    {sc.status === "submitted" && canApprove && <button onClick={() => runAction(sc.id, "approve")} className="text-xs font-semibold text-[#0F294A] hover:underline">Approve</button>}
                    {sc.status === "approved" && canApprove && <button onClick={() => runAction(sc.id, "complete")} className="text-xs font-semibold text-[#16A34A] hover:underline">Post Variances</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

export const InventoryReportsView: React.FC<{
  lang: LanguageCode;
  initialReportKey?: string;
  viewTitle?: string;
}> = ({ lang, initialReportKey = "inventory-valuation", viewTitle }) => {
  const t = translations[lang];
  const [reportKey, setReportKey] = useState(initialReportKey);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setReportKey(initialReportKey);
  }, [initialReportKey]);

  const reportDefs = [
    { key: "inventory-valuation", label: "Inventory Valuation" },
    { key: "low-stock", label: "Low-Stock Alert" },
    { key: "expiry", label: "Near-Expiry & Expired" },
    { key: "stock-movements", label: "Stock Movement Ledger" },
    { key: "stock-count-variance", label: "Stock Count Variance" },
    { key: "products", label: "Product Catalog" },
    { key: "suppliers", label: "Supplier Directory" },
  ];

  const loadReport = async (key: string) => {
    setLoading(true);
    try {
      const res = await apiRequest<{ rows: Array<Record<string, unknown>> }>(`/reports/${key}?format=json`);
      setRows(res.rows || []);
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReport(reportKey);
  }, [reportKey]);

  const cols = rows.length > 0 ? Object.keys(rows[0]) : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{viewTitle || t.navReports}</h2>
          <p className="text-sm text-slate-500 mt-1">Live cafeteria inventory reports with downloadable CSV and Excel (.xlsx) exports.</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => downloadReportFile(`/reports/${reportKey}?format=csv`, `selam_${reportKey}.csv`)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
          >
            <Download className="w-3.5 h-3.5" />
            {t.exportCsv}
          </button>
          <button
            onClick={() => downloadReportFile(`/reports/${reportKey}?format=xlsx`, `selam_${reportKey}.xlsx`)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0f766e] rounded-lg"
          >
            <Download className="w-3.5 h-3.5" />
            {t.exportExcel}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
        {reportDefs.map((r) => (
          <button
            key={r.key}
            onClick={() => setReportKey(r.key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              reportKey === r.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
            }`}
          >
            {r.label}
          </button>
        ))}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-sm text-slate-500">{t.loading}</div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  {cols.map((c) => (
                    <th key={c} className="text-left px-4 py-2.5 font-medium capitalize whitespace-nowrap">
                      {c.replace(/_/g, " ")}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r, i) => (
                  <tr key={i} className="hover:bg-slate-50">
                    {cols.map((c) => (
                      <td key={c} className="px-4 py-2.5 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {String(r[c] ?? "—")}
                      </td>
                    ))}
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

interface RequisitionRecord {
  id: string;
  requisition_number: string;
  from_location_id: string;
  from_location_name: string;
  to_location_id: string;
  to_location_name: string;
  department_name: string | null;
  purpose: string | null;
  status: string;
  requested_by_name: string | null;
  approved_by_name: string | null;
  issued_by_name: string | null;
  created_at: string;
  items: Array<{
    id: string;
    product_id: string;
    product_code: string;
    product_name: string;
    requested_quantity: string;
    issued_quantity?: string | null;
    unit_abbreviation: string;
  }>;
}

export const StockRequisitionsView: React.FC<InvProps> = ({ lang, calendarMode, currentUser }) => {
  const t = translations[lang];
  const canCreate = currentUser.is_super_admin || currentUser.permissions.includes("inventory.requisitions.create");
  const canApprove = currentUser.is_super_admin || currentUser.permissions.includes("inventory.requisitions.approve");

  const [reqs, setReqs] = useState<RequisitionRecord[]>([]);
  const [locations, setLocations] = useState<InventoryLocationItem[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [fromLocId, setFromLocId] = useState("");
  const [toLocId, setToLocId] = useState("");
  const [deptName, setDeptName] = useState("Kitchen Operations");
  const [purpose, setPurpose] = useState("");
  const [prodId, setProdId] = useState("");
  const [qty, setQty] = useState("1");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAll = async () => {
    const [rList, locList, prodList] = await Promise.all([
      apiRequest<RequisitionRecord[]>("/inventory/requisitions"),
      apiRequest<InventoryLocationItem[]>("/inventory/locations"),
      apiRequest<ProductItem[]>("/products?is_active=true"),
    ]);
    setReqs(rList);
    setLocations(locList);
    setProducts(prodList);
    if (!fromLocId && locList.length > 0) setFromLocId(locList[0].id);
    if (!toLocId && locList.length > 1) setToLocId(locList[1].id);
    if (!prodId && prodList.length > 0) setProdId(prodList[0].id);
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    const prod = products.find((p) => p.id === prodId);
    if (!prod) return;
    try {
      await apiRequest("/inventory/requisitions", {
        method: "POST",
        body: JSON.stringify({
          from_location_id: fromLocId,
          to_location_id: toLocId,
          department_name: deptName.trim() || null,
          purpose: purpose.trim() || null,
          items: [{ product_id: prod.id, requested_quantity: qty, unit_id: prod.unit_id }],
        }),
      });
      setPurpose("");
      setMsg({ type: "ok", text: "Stock requisition submitted." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to submit requisition." });
    }
  };

  const runAction = async (id: string, action: "approve" | "issue") => {
    setMsg(null);
    try {
      await apiRequest(`/inventory/requisitions/${id}/${action}`, { method: "POST" });
      setMsg({ type: "ok", text: `Requisition ${action === "approve" ? "approved" : "issued via FEFO"}.` });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : `Failed to ${action} requisition.` });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <ClipboardList className="w-6 h-6 text-[#0D9488]" />
          {t.navStockRequisitions || "Stock Requisitions"}
        </h2>
        <p className="text-sm text-slate-500 mt-1">
          Authorized internal stock requests from Main Store to Kitchen or Cafeteria Counter with FEFO issue tracking.
        </p>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{msg.text}</span>
        </div>
      )}

      {canCreate && products.length > 0 && locations.length >= 2 && (
        <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-6 gap-3">
          <select value={fromLocId} onChange={(e) => setFromLocId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
            {locations.map((l) => <option key={l.id} value={l.id}>From: {l.location_name}</option>)}
          </select>
          <select value={toLocId} onChange={(e) => setToLocId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
            {locations.map((l) => <option key={l.id} value={l.id}>To: {l.location_name}</option>)}
          </select>
          <select value={prodId} onChange={(e) => setProdId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg">
            {products.map((p) => <option key={p.id} value={p.id}>{p.product_name}</option>)}
          </select>
          <input type="number" step="0.001" min="0.001" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="Qty" className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input value={deptName} onChange={(e) => setDeptName(e.target.value)} placeholder="Department" className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg whitespace-nowrap">
            Submit Requisition
          </button>
          <input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="Purpose / Kitchen prep batch note (optional)" className="px-3 py-2 text-xs border border-slate-300 rounded-lg md:col-span-6" />
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {reqs.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-3 font-medium">Req #</th>
                  <th className="text-left px-4 py-3 font-medium">Route & Dept</th>
                  <th className="text-left px-4 py-3 font-medium">Items</th>
                  <th className="text-left px-4 py-3 font-medium">Requested By</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-right px-5 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reqs.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-mono text-xs font-semibold text-[#0F294A]">
                      <div>{r.requisition_number}</div>
                      <div className="text-[10px] font-normal text-slate-400">{formatDisplayDate(r.created_at, calendarMode, lang, true)}</div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <p className="font-medium text-slate-800">{r.from_location_name} → {r.to_location_name}</p>
                      <p className="text-slate-500">{r.department_name || "General"} {r.purpose ? `· ${r.purpose}` : ""}</p>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {r.items.map((it) => `${it.product_name} (${formatQty(it.requested_quantity)} ${it.unit_abbreviation})`).join(", ")}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{r.requested_by_name || "—"}</td>
                    <td className="px-4 py-3 text-xs uppercase font-semibold">
                      <span className={r.status === "issued" ? "text-[#16A34A]" : r.status === "approved" ? "text-[#0D9488]" : "text-[#D97706]"}>
                        {r.status}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                      {r.status === "submitted" && canApprove && (
                        <button onClick={() => runAction(r.id, "approve")} className="text-xs font-semibold text-[#0F294A] hover:underline">
                          Approve
                        </button>
                      )}
                      {(r.status === "submitted" || r.status === "approved") && canApprove && (
                        <button onClick={() => runAction(r.id, "issue")} className="text-xs font-semibold text-[#0D9488] hover:underline">
                          Issue Stock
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

interface InventoryRuleRecord {
  id: string;
  rule_code: string;
  title: string;
  description: string | null;
  threshold_value: string;
  severity: string;
  is_active: number | boolean;
}

export const InventorySecurityView: React.FC<InvProps> = ({ lang, calendarMode, currentUser }) => {
  const t = translations[lang];
  const canInvestigate = currentUser.is_super_admin || currentUser.permissions.includes("inventory.security.investigate");

  const [alerts, setAlerts] = useState<InventorySecurityAlert[]>([]);
  const [rules, setRules] = useState<InventoryRuleRecord[]>([]);
  const [selected, setSelected] = useState<InventorySecurityAlert | null>(null);
  const [statusChoice, setStatusChoice] = useState<"under_review" | "escalated" | "resolved" | "false_positive">("under_review");
  const [notes, setNotes] = useState("");
  const [outcome, setOutcome] = useState("");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAll = async () => {
    const [aList, rList] = await Promise.all([
      apiRequest<InventorySecurityAlert[]>("/inventory/security/alerts"),
      apiRequest<InventoryRuleRecord[]>("/inventory/security/rules"),
    ]);
    setAlerts(aList);
    setRules(rList);
    if (selected) {
      setSelected(aList.find((x) => x.id === selected.id) || null);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const updateRule = async (r: InventoryRuleRecord, threshold: string, isActive: boolean) => {
    setMsg(null);
    try {
      await apiRequest(`/inventory/security/rules/${r.id}`, {
        method: "PUT",
        body: JSON.stringify({ threshold_value: threshold, is_active: isActive, severity: r.severity }),
      });
      setMsg({ type: "ok", text: `Updated rule ${r.rule_code}.` });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to update security rule." });
    }
  };

  const handleInvestigate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setMsg(null);
    try {
      const updated = await apiRequest<InventorySecurityAlert>(`/inventory/security/alerts/${selected.id}/investigate`, {
        method: "POST",
        body: JSON.stringify({
          status: statusChoice,
          investigation_notes: notes.trim() || null,
          resolution_outcome: outcome.trim() || null,
        }),
      });
      setSelected(updated);
      setNotes("");
      setOutcome("");
      setMsg({ type: "ok", text: `Alert ${updated.alert_number} updated to ${updated.status}.` });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to save investigation." });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <ShieldAlert className="w-6 h-6 text-[#DC2626]" />
          {t.navInventorySecurity || "Inventory Theft & Discrepancy Security"}
        </h2>
        <p className="text-sm text-slate-500 mt-1">
          Detect unauthorized after-hours removals, large adjustments, transfer shortages, and high blind-count variances.
        </p>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-sm ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Inventory Security & Discrepancy Alerts</h3>
          </div>
          {alerts.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {alerts.map((a) => (
                <button
                  key={a.id}
                  onClick={() => setSelected(a)}
                  className={`w-full text-left p-4 hover:bg-slate-50 flex items-start justify-between gap-3 ${selected?.id === a.id ? "bg-slate-50" : ""}`}
                >
                  <div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-[#0F294A]">{a.alert_number}</span>
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200">{a.rule_code}</span>
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold uppercase ${a.severity === "critical" ? "bg-red-50 text-[#DC2626] border-red-200" : "bg-amber-50 text-[#D97706] border-amber-200"}`}>
                        {a.severity}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-slate-900 mt-1">{a.title}</p>
                    <p className="text-xs text-slate-500 mt-0.5">{a.description}</p>
                  </div>
                  <div className="text-right text-xs shrink-0">
                    <span className="px-2 py-0.5 rounded border border-slate-200 bg-white uppercase text-[10px] font-medium">
                      {a.status.replace("_", " ")}
                    </span>
                    {a.estimated_loss_etb && (
                      <p className="font-mono font-semibold text-[#DC2626] mt-1 tabular-nums">{formatETB(a.estimated_loss_etb)}</p>
                    )}
                    <p className="text-[10px] text-slate-400 font-mono mt-0.5">{formatDisplayDate(a.created_at, calendarMode, lang, true)}</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Discrepancy Investigation</h3>
          {!selected ? (
            <p className="text-xs text-slate-500">Select an alert to record investigation findings or escalate to management.</p>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                <p className="font-semibold text-slate-900">{selected.title}</p>
                <p className="text-slate-600">{selected.description}</p>
                {selected.variance_qty && <p className="font-mono">Variance Qty: {selected.variance_qty}</p>}
                {selected.investigation_notes && <p className="text-slate-700">Notes: {selected.investigation_notes}</p>}
                {selected.resolution_outcome && <p className="text-[#16A34A] font-medium">Outcome: {selected.resolution_outcome}</p>}
              </div>
              {canInvestigate && (
                <form onSubmit={handleInvestigate} className="space-y-2.5">
                  <select value={statusChoice} onChange={(e) => setStatusChoice(e.target.value as typeof statusChoice)} className="w-full px-3 py-2 border border-slate-300 rounded-lg">
                    <option value="under_review">Mark Under Review</option>
                    <option value="escalated">Escalate</option>
                    <option value="resolved">Resolve Confirmed Discrepancy</option>
                    <option value="false_positive">Close as False Positive</option>
                  </select>
                  <textarea rows={2} required value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Investigation notes..." className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                  <input value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="Resolution outcome (optional)" className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                  <button type="submit" className="w-full py-2 font-semibold text-white bg-[#0F294A] rounded-lg">
                    Update Security Investigation
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-900">Automated Theft & Discrepancy Rules</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {rules.map((r) => (
            <div key={r.id} className="border border-slate-200 rounded-lg p-3.5 text-xs space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold text-[#0F294A]">{r.rule_code}</span>
                <span className="uppercase text-[10px] px-1.5 py-0.5 rounded bg-slate-100">{r.severity}</span>
              </div>
              <p className="font-medium text-slate-900">{r.title}</p>
              <p className="text-slate-500">{r.description}</p>
              <div className="flex items-center justify-between pt-1">
                <span className="font-mono text-slate-700">Threshold: {r.threshold_value}</span>
                {canInvestigate && (
                  <button
                    onClick={() => updateRule(r, r.threshold_value, !Boolean(r.is_active))}
                    className={`px-2.5 py-1 rounded font-semibold ${Boolean(r.is_active) ? "bg-emerald-50 text-[#16A34A]" : "bg-slate-100 text-slate-600"}`}
                  >
                    {Boolean(r.is_active) ? "Active" : "Disabled"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

