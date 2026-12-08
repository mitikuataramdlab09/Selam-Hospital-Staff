import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  DollarSign,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  ShoppingCart,
  Trash2,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { apiRequest } from "../services/api";
import {
  AuthUser,
  CashierShiftRecord,
  CashReconciliationRecord,
  EmployeeItem,
  ExpenseRecord,
  PosSaleRecord,
  ProductItem,
  SaleCancellationRecord,
  SaleRefundRecord,
} from "../types/api";
import { CalendarMode, formatDisplayDate, formatETB, LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";

function makeIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `pos-${crypto.randomUUID()}`;
  }
  return `pos-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const BLOCKED_AVAILABILITY = new Set([
  "OUT_OF_STOCK",
  "TEMPORARILY_UNAVAILABLE",
  "PREPARATION_UNAVAILABLE",
  "DISABLED",
  "ARCHIVED",
]);

const ETB_DENOMINATIONS = [
  { key: "200", label: "200 ETB", value: 200 },
  { key: "100", label: "100 ETB", value: 100 },
  { key: "50", label: "50 ETB", value: 50 },
  { key: "10", label: "10 ETB", value: 10 },
  { key: "5", label: "5 ETB", value: 5 },
  { key: "1", label: "1 ETB", value: 1 },
  { key: "0.5", label: "0.50 ETB", value: 0.5 },
];

export const PosTerminalView: React.FC<{
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
}> = ({ lang, calendarMode, currentUser }) => {
  const t = translations[lang];
  const canCreateSale = currentUser.is_super_admin || currentUser.permissions.includes("pos.sales.create");
  const canApproveCancel = currentUser.is_super_admin || currentUser.permissions.includes("pos.cancellations.approve");
  const canApproveRefund = currentUser.is_super_admin || currentUser.permissions.includes("pos.refunds.approve");
  const canOverrideAvailability =
    currentUser.is_super_admin || currentUser.permissions.includes("products.availability.override");

  const [tab, setTab] = useState<"register" | "sales" | "approvals">("register");
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [shifts, setShifts] = useState<CashierShiftRecord[]>([]);
  const [sales, setSales] = useState<PosSaleRecord[]>([]);
  const [cancellations, setCancellations] = useState<SaleCancellationRecord[]>([]);
  const [refunds, setRefunds] = useState<SaleRefundRecord[]>([]);
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [prodSearch, setProdSearch] = useState("");

  const [cart, setCart] = useState<Array<{ product: ProductItem; quantity: number }>>([]);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(makeIdempotencyKey);
  const [transactionKind, setTransactionKind] = useState<"customer_sale" | "staff_meal">("customer_sale");
  const [staffEmployeeId, setStaffEmployeeId] = useState("");
  const [receiptNumber, setReceiptNumber] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "card" | "digital" | "other">("cash");
  const [discountAmount, setDiscountAmount] = useState("0");
  const [discountReason, setDiscountReason] = useState("");
  const [supUsername, setSupUsername] = useState("");
  const [supPassword, setSupPassword] = useState("");
  const [overrideAvailability, setOverrideAvailability] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Modal state for Void and Refund (replaces window.prompt)
  const [voidTarget, setVoidTarget] = useState<PosSaleRecord | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [refundTarget, setRefundTarget] = useState<PosSaleRecord | null>(null);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundMethod, setRefundMethod] = useState<"cash" | "card" | "digital">("cash");
  const [refundReason, setRefundReason] = useState("");

  const loadAll = async () => {
    try {
      const [prods, shf, sls, cncs, rfds] = await Promise.all([
        apiRequest<ProductItem[]>("/catalog/products?is_active=true"),
        apiRequest<CashierShiftRecord[]>("/pos/shifts"),
        apiRequest<PosSaleRecord[]>("/pos/sales"),
        apiRequest<SaleCancellationRecord[]>("/pos/cancellations"),
        apiRequest<SaleRefundRecord[]>("/pos/refunds"),
      ]);
      setProducts(prods.filter((p) => p.product_type !== "supply"));
      setShifts(shf);
      setSales(sls);
      setCancellations(cncs);
      setRefunds(rfds);
      try {
        const empRes = await apiRequest<{ items: EmployeeItem[] }>("/employees?limit=200");
        setEmployees(empRes.items || []);
      } catch {
        setEmployees([]);
      }
    } catch {
      // ignore initial permission variation
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const openShift = shifts.find((s) => s.cashier_id === currentUser.id && s.status === "open");

  const filteredProducts = useMemo(() => {
    const q = prodSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.product_name.toLowerCase().includes(q) ||
        (p.product_name_am || "").toLowerCase().includes(q) ||
        p.category_name.toLowerCase().includes(q)
    );
  }, [products, prodSearch]);

  const addToCart = (prod: ProductItem) => {
    const st = prod.availability_status || (prod.is_available_for_service ? "AVAILABLE" : "OUT_OF_STOCK");
    const isBlocked = !prod.is_available_for_service || BLOCKED_AVAILABILITY.has(st);
    if (isBlocked && !(canOverrideAvailability && overrideAvailability)) {
      setMsg({
        type: "err",
        text: `${prod.product_name} is currently ${st.replace(/_/g, " ")}${prod.availability_reason ? ` (${prod.availability_reason})` : ""}.`,
      });
      return;
    }
    setIdempotencyKey(makeIdempotencyKey());
    setCart((prev) => {
      const found = prev.find((i) => i.product.id === prod.id);
      if (found) {
        return prev.map((i) => (i.product.id === prod.id ? { ...i, quantity: i.quantity + 1 } : i));
      }
      return [...prev, { product: prod, quantity: 1 }];
    });
  };

  const grossTotal = cart.reduce((acc, i) => acc + Number(i.product.selling_price) * i.quantity, 0);
  const netPreview =
    transactionKind === "staff_meal" ? grossTotal : Math.max(0, grossTotal - Number(discountAmount || 0));

  const submitSale = async () => {
    if (cart.length === 0) return;
    setMsg(null);
    setSubmitting(true);
    try {
      const created = await apiRequest<PosSaleRecord>("/pos/sales", {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: idempotencyKey,
          shift_id: openShift?.id || null,
          transaction_kind: transactionKind,
          staff_employee_id: transactionKind === "staff_meal" && staffEmployeeId ? staffEmployeeId : null,
          receipt_number: receiptNumber.trim() || null,
          payment_method: transactionKind === "staff_meal" ? "staff_benefit" : paymentMethod,
          discount_amount: transactionKind === "staff_meal" ? "0" : discountAmount || "0",
          discount_reason: discountReason.trim() || null,
          supervisor_username: supUsername.trim() || null,
          supervisor_password: supPassword || null,
          override_availability: overrideAvailability,
          override_reason: overrideAvailability ? overrideReason.trim() : null,
          device_id: "WEB-POS-01",
          items: cart.map((c) => ({ product_id: c.product.id, quantity: String(c.quantity) })),
        }),
      });
      setMsg({
        type: "ok",
        text: created.idempotent_replay
          ? `Duplicate prevented: returned original sale ${created.transaction_reference} (${formatETB(created.net_amount)}).`
          : `${transactionKind === "staff_meal" ? "Staff Meal" : "Sale"} ${created.transaction_reference} completed (${formatETB(created.net_amount)}).`,
      });
      setCart([]);
      setReceiptNumber("");
      setDiscountAmount("0");
      setDiscountReason("");
      setSupUsername("");
      setSupPassword("");
      setOverrideAvailability(false);
      setOverrideReason("");
      setIdempotencyKey(makeIdempotencyKey());
      loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to complete POS sale." });
    } finally {
      setSubmitting(false);
    }
  };

  const submitVoidModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget || voidReason.trim().length < 3) return;
    setMsg(null);
    try {
      const res = await apiRequest<SaleCancellationRecord>(`/pos/sales/${voidTarget.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({
          cancellation_type: "void",
          reason: voidReason.trim(),
          device_id: "WEB-POS-01",
          direct_execute: canApproveCancel,
        }),
      });
      setMsg({ type: "ok", text: `Cancellation ${res.cancellation_number} (${res.status}).` });
      setVoidTarget(null);
      setVoidReason("");
      loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Cancellation failed." });
    }
  };

  const submitRefundModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundTarget || !refundAmount || refundReason.trim().length < 3) return;
    setMsg(null);
    try {
      const res = await apiRequest<SaleRefundRecord>("/pos/refunds", {
        method: "POST",
        body: JSON.stringify({
          sale_id: refundTarget.id,
          refund_amount: refundAmount,
          payment_method: refundMethod,
          reason: refundReason.trim(),
        }),
      });
      setMsg({ type: "ok", text: `Refund ${res.refund_reference} (${res.status}).` });
      setRefundTarget(null);
      setRefundAmount("");
      setRefundReason("");
      loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Refund failed." });
    }
  };

  const reviewCancel = async (id: string, approve: boolean) => {
    await apiRequest(`/pos/cancellations/${id}/review`, {
      method: "POST",
      body: JSON.stringify({ approve, notes: approve ? "Supervisor approved" : "Supervisor rejected" }),
    });
    loadAll();
  };

  const reviewRefund = async (id: string, approve: boolean) => {
    await apiRequest(`/pos/refunds/${id}/review`, {
      method: "POST",
      body: JSON.stringify({ approve, notes: approve ? "Supervisor approved" : "Supervisor rejected" }),
    });
    loadAll();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navPosTerminal}</h2>
          <p className="text-sm text-slate-500 mt-1">
            Idempotent checkout, live availability blocking, staff meal logging, and non-destructive void/refund controls.
          </p>
        </div>
        <div className="flex items-center gap-1 bg-slate-200/70 p-1 rounded-lg text-xs font-semibold">
          <button
            onClick={() => setTab("register")}
            className={`px-3 py-1.5 rounded-md whitespace-nowrap ${tab === "register" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}
          >
            POS Checkout
          </button>
          <button
            onClick={() => setTab("sales")}
            className={`px-3 py-1.5 rounded-md whitespace-nowrap ${tab === "sales" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}
          >
            Sales Ledger ({sales.length})
          </button>
          <button
            onClick={() => setTab("approvals")}
            className={`px-3 py-1.5 rounded-md whitespace-nowrap ${tab === "approvals" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}
          >
            Voids & Refunds ({cancellations.filter((c) => c.status === "pending").length + refunds.filter((r) => r.status === "pending").length})
          </button>
        </div>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      {tab === "register" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-slate-900">Cafeteria Menu Catalog</h3>
              <div className="flex items-center gap-3">
                <input
                  value={prodSearch}
                  onChange={(e) => setProdSearch(e.target.value)}
                  placeholder="Search item..."
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
                <span className="text-xs font-mono text-slate-500 whitespace-nowrap">
                  {openShift ? `Shift: ${openShift.shift_number}` : "No open shift"}
                </span>
              </div>
            </div>
            {canOverrideAvailability && (
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center gap-3 text-xs">
                <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overrideAvailability}
                    onChange={(e) => setOverrideAvailability(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Authorized Availability / Stock-Out Override
                </label>
                {overrideAvailability && (
                  <input
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Override audit reason (required)..."
                    className="flex-1 min-w-[200px] px-2.5 py-1 border border-slate-300 rounded-md bg-white"
                  />
                )}
              </div>
            )}
            {filteredProducts.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">No matching menu products found.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {filteredProducts.map((p) => {
                  const st = p.availability_status || (p.is_available_for_service ? "AVAILABLE" : "OUT_OF_STOCK");
                  const isBlocked = !p.is_available_for_service || BLOCKED_AVAILABILITY.has(st);
                  const canAdd = canCreateSale && (!isBlocked || (canOverrideAvailability && overrideAvailability));
                  const thumb = p.thumbnail_url || p.image_url;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={!canAdd}
                      onClick={() => addToCart(p)}
                      className={`text-left p-3 border rounded-xl transition-colors flex gap-3 items-start ${
                        isBlocked
                          ? "border-slate-200 bg-slate-50/70 opacity-75"
                          : "border-slate-200 hover:border-[#0D9488] bg-white"
                      }`}
                    >
                      <div className="w-12 h-12 rounded-lg bg-slate-100 border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center">
                        {thumb ? (
                          <img src={thumb} alt={p.product_name} className="w-full h-full object-cover" />
                        ) : (
                          <UtensilsCrossed className="w-5 h-5 text-slate-400" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-slate-900 truncate">{p.product_name}</p>
                        <p className="text-[11px] text-slate-500 truncate">{p.category_name}</p>
                        <div className="mt-1.5 flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#0F294A] tabular-nums">{formatETB(p.selling_price)}</span>
                          {isBlocked ? (
                            <span className="text-[10px] font-semibold text-[#DC2626] uppercase whitespace-nowrap">
                              {st.replace(/_/g, " ")}
                            </span>
                          ) : st === "LOW_STOCK" ? (
                            <span className="text-[10px] font-semibold text-[#D97706] uppercase whitespace-nowrap">Low</span>
                          ) : (
                            <Plus className="w-4 h-4 text-[#0D9488]" />
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-[#0D9488]" />
                Current Ticket
              </h3>
              <span className="text-[10px] font-mono text-slate-400 truncate max-w-[140px]" title={idempotencyKey}>
                {idempotencyKey}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg text-xs font-semibold">
              <button
                type="button"
                onClick={() => setTransactionKind("customer_sale")}
                className={`py-1.5 rounded-md ${transactionKind === "customer_sale" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}
              >
                Customer Sale
              </button>
              <button
                type="button"
                onClick={() => setTransactionKind("staff_meal")}
                className={`py-1.5 rounded-md ${transactionKind === "staff_meal" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-600"}`}
              >
                Staff Meal
              </button>
            </div>

            {cart.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">Select items from menu to build an order.</p>
            ) : (
              <div className="space-y-2 divide-y divide-slate-100">
                {cart.map((c) => (
                  <div key={c.product.id} className="pt-2 flex items-center justify-between text-xs gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 truncate">{c.product.product_name}</p>
                      <p className="text-slate-500 tabular-nums">
                        {c.quantity} × {formatETB(c.product.selling_price)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-semibold tabular-nums">
                        {formatETB(Number(c.product.selling_price) * c.quantity)}
                      </span>
                      <button
                        onClick={() => setCart((prev) => prev.filter((x) => x.product.id !== c.product.id))}
                        className="text-slate-400 hover:text-[#DC2626]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="border-t border-slate-200 pt-3 space-y-3 text-xs">
              {transactionKind === "staff_meal" && (
                <div>
                  <label className="block text-slate-600 mb-1">Staff Member (Optional)</label>
                  <select
                    value={staffEmployeeId}
                    onChange={(e) => setStaffEmployeeId(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
                  >
                    <option value="">Logged-in Staff ({currentUser.full_name})</option>
                    {employees.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.employee_code} · {e.full_name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-slate-600 mb-1">External Receipt / Reference # (Optional)</label>
                <input
                  value={receiptNumber}
                  onChange={(e) => setReceiptNumber(e.target.value)}
                  placeholder="e.g. RCP-1042 or Telebirr TXN"
                  className="w-full px-2.5 py-1.5 font-mono border border-slate-300 rounded-lg"
                />
              </div>

              {transactionKind === "customer_sale" && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-600 mb-1">Payment Method</label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
                    >
                      <option value="cash">Cash</option>
                      <option value="card">Card</option>
                      <option value="digital">Digital / Telebirr</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Discount (ETB)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={discountAmount}
                      onChange={(e) => setDiscountAmount(e.target.value)}
                      className="w-full px-2.5 py-1.5 font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
              )}

              {transactionKind === "customer_sale" && Number(discountAmount) > 0 && (
                <div className="space-y-2 p-2.5 bg-slate-50 rounded-lg border border-slate-200">
                  <input
                    placeholder="Discount reason"
                    value={discountReason}
                    onChange={(e) => setDiscountReason(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      placeholder="Supervisor user (if > cap)"
                      value={supUsername}
                      onChange={(e) => setSupUsername(e.target.value)}
                      className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                    />
                    <input
                      type="password"
                      placeholder="Supervisor password"
                      value={supPassword}
                      onChange={(e) => setSupPassword(e.target.value)}
                      className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-between font-bold text-sm text-slate-900 pt-1">
                <span>{transactionKind === "staff_meal" ? "Staff Benefit Value" : "Net Payable"}</span>
                <span className="tabular-nums">{formatETB(netPreview)}</span>
              </div>

              <button
                type="button"
                disabled={submitting || cart.length === 0 || !canCreateSale}
                onClick={submitSale}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 font-semibold text-white bg-[#0F294A] hover:bg-[#173b69] rounded-lg disabled:opacity-50"
              >
                <CreditCard className="w-4 h-4" />
                {submitting ? "Processing..." : transactionKind === "staff_meal" ? "Record Staff Meal" : "Complete Sale"}
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === "sales" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-4 py-3 font-medium">Reference</th>
                  <th className="text-left px-4 py-3 font-medium">Time</th>
                  <th className="text-left px-4 py-3 font-medium">Cashier</th>
                  <th className="text-left px-4 py-3 font-medium">Method</th>
                  <th className="text-right px-4 py-3 font-medium">Net (ETB)</th>
                  <th className="text-right px-4 py-3 font-medium">Refunded</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-right px-4 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sales.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono font-semibold text-[#0F294A]">{s.transaction_reference}</td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500">
                      {formatDisplayDate(s.created_at, calendarMode, lang, true)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{s.cashier_name || "—"}</td>
                    <td className="px-4 py-2.5 uppercase text-slate-600">{s.payment_method}</td>
                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{formatETB(s.net_amount)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-[#DC2626]">{formatETB(s.refunded_amount)}</td>
                    <td className="px-4 py-2.5">
                      <span className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 font-medium uppercase text-[10px] whitespace-nowrap">
                        {s.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
                      {s.status === "completed" && (
                        <>
                          <button
                            onClick={() => {
                              const rem = Number(s.net_amount) - Number(s.refunded_amount);
                              setRefundTarget(s);
                              setRefundAmount(rem.toFixed(2));
                              setRefundReason("");
                            }}
                            className="text-[#0D9488] font-semibold hover:underline"
                          >
                            Refund
                          </button>
                          <button
                            onClick={() => {
                              setVoidTarget(s);
                              setVoidReason("");
                            }}
                            className="text-[#DC2626] font-semibold hover:underline"
                          >
                            Void
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "approvals" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-[#D97706]" />
              <h3 className="text-sm font-semibold text-slate-900">Sale Cancellations & Void Attempts</h3>
            </div>
            <div className="divide-y divide-slate-100">
              {cancellations.length === 0 ? (
                <p className="p-6 text-xs text-slate-500 text-center">No cancellations recorded.</p>
              ) : (
                cancellations.map((c) => (
                  <div key={c.id} className="p-4 text-xs flex items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold text-slate-900">
                        {c.cancellation_number} · {c.transaction_reference} ({formatETB(c.cancelled_amount)})
                      </p>
                      <p className="text-slate-500 mt-0.5">
                        {c.classification} · By {c.requester_name} · Reason: {c.reason}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 uppercase text-[10px]">
                        {c.status}
                      </span>
                      {c.status === "pending" && canApproveCancel && (
                        <>
                          <button onClick={() => reviewCancel(c.id, true)} className="px-2 py-1 bg-[#16A34A] text-white rounded">
                            Approve
                          </button>
                          <button onClick={() => reviewCancel(c.id, false)} className="px-2 py-1 bg-slate-200 text-slate-800 rounded">
                            Reject
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center gap-2">
              <Receipt className="w-4 h-4 text-[#DC2626]" />
              <h3 className="text-sm font-semibold text-slate-900">Refund Requests & Approvals</h3>
            </div>
            <div className="divide-y divide-slate-100">
              {refunds.length === 0 ? (
                <p className="p-6 text-xs text-slate-500 text-center">No refunds recorded.</p>
              ) : (
                refunds.map((r) => (
                  <div key={r.id} className="p-4 text-xs flex items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold text-slate-900">
                        {r.refund_reference} · {formatETB(r.refund_amount)} ({r.refund_type})
                      </p>
                      <p className="text-slate-500 mt-0.5">
                        By {r.cashier_name} · {r.reason}
                        {r.is_suspicious && <span className="text-[#DC2626] font-semibold ml-1">[SUSPICIOUS]</span>}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 uppercase text-[10px]">
                        {r.status}
                      </span>
                      {r.status === "pending" && canApproveRefund && (
                        <>
                          <button onClick={() => reviewRefund(r.id, true)} className="px-2 py-1 bg-[#16A34A] text-white rounded">
                            Approve
                          </button>
                          <button onClick={() => reviewRefund(r.id, false)} className="px-2 py-1 bg-slate-200 text-slate-800 rounded">
                            Reject
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Void Sale Modal */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form onSubmit={submitVoidModal} className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Void Sale {voidTarget.transaction_reference}</h3>
              <button type="button" onClick={() => setVoidTarget(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500">
              Amount: <strong className="tabular-nums">{formatETB(voidTarget.net_amount)}</strong>. A security alert and immutable audit log entry will be recorded.
            </p>
            <textarea
              required
              minLength={3}
              rows={3}
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Enter mandatory void / cancellation reason..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setVoidTarget(null)} className="px-3 py-1.5 text-xs bg-slate-100 rounded-lg">
                {t.cancel}
              </button>
              <button type="submit" className="px-4 py-1.5 text-xs font-semibold text-white bg-[#DC2626] rounded-lg">
                {canApproveCancel ? "Execute Void" : "Submit Void Request"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Refund Sale Modal */}
      {refundTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form onSubmit={submitRefundModal} className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Refund Sale {refundTarget.transaction_reference}</h3>
              <button type="button" onClick={() => setRefundTarget(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-slate-600 mb-1">Refund Amount (ETB)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={Math.max(0.01, Number(refundTarget.net_amount) - Number(refundTarget.refunded_amount))}
                  required
                  value={refundAmount}
                  onChange={(e) => setRefundAmount(e.target.value)}
                  className="w-full px-3 py-2 font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Refund Method</label>
                <select
                  value={refundMethod}
                  onChange={(e) => setRefundMethod(e.target.value as typeof refundMethod)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                >
                  <option value="cash">Cash</option>
                  <option value="card">Card</option>
                  <option value="digital">Digital / Telebirr</option>
                </select>
              </div>
            </div>
            <textarea
              required
              minLength={3}
              rows={3}
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              placeholder="Enter refund justification..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRefundTarget(null)} className="px-3 py-1.5 text-xs bg-slate-100 rounded-lg">
                {t.cancel}
              </button>
              <button type="submit" className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0D9488] rounded-lg">
                Submit Refund
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export const ShiftsAndCashView: React.FC<{
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
}> = ({ lang, calendarMode, currentUser }) => {
  const t = translations[lang];
  const canVerify = currentUser.is_super_admin || currentUser.permissions.includes("finance.reconciliation.verify");
  const canReopen = currentUser.is_super_admin || currentUser.permissions.includes("cash.reconcile.reopen");
  const canManageExpense = currentUser.is_super_admin || currentUser.permissions.includes("finance.expenses.manage");

  const [shifts, setShifts] = useState<CashierShiftRecord[]>([]);
  const [recs, setRecs] = useState<CashReconciliationRecord[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [movements, setMovements] = useState<Array<{ id: string; movement_number: string; movement_type: string; amount: string; reason: string; performed_by_name: string; created_at: string }>>([]);

  const [openingCash, setOpeningCash] = useState("500.00");
  const [denoms, setDenoms] = useState<Record<string, number>>({ "200": 0, "100": 0, "50": 0, "10": 0, "5": 0, "1": 0, "0.5": 0 });
  const [manualCountedCash, setManualCountedCash] = useState("");
  const [closeNotes, setCloseNotes] = useState("");

  const [movType, setMovType] = useState<"cash_drop" | "cash_inflow" | "cash_payout">("cash_drop");
  const [movAmount, setMovAmount] = useState("");
  const [movReason, setMovReason] = useState("");

  const [expCategory, setExpCategory] = useState("Kitchen Supplies");
  const [expDesc, setExpDesc] = useState("");
  const [expAmount, setExpAmount] = useState("");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [reopenTarget, setReopenTarget] = useState<CashReconciliationRecord | null>(null);
  const [reopenReason, setReopenReason] = useState("");
  const [printRec, setPrintRec] = useState<CashReconciliationRecord | null>(null);

  const loadData = async () => {
    try {
      const [s, r] = await Promise.all([
        apiRequest<CashierShiftRecord[]>("/pos/shifts"),
        apiRequest<CashReconciliationRecord[]>("/finance/reconciliations"),
      ]);
      setShifts(s);
      setRecs(r);
      const mine = s.find((x) => x.cashier_id === currentUser.id && x.status === "open");
      if (mine) {
        try {
          setMovements(await apiRequest(`/pos/shifts/${mine.id}/cash-movements`));
        } catch {
          setMovements([]);
        }
      } else {
        setMovements([]);
      }
      try {
        setExpenses(await apiRequest<ExpenseRecord[]>("/finance/expenses"));
      } catch {
        setExpenses([]);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const myOpenShift = shifts.find((s) => s.cashier_id === currentUser.id && s.status === "open");

  const denomTotal = useMemo(() => {
    return ETB_DENOMINATIONS.reduce((acc, d) => acc + d.value * Math.max(0, Number(denoms[d.key] || 0)), 0);
  }, [denoms]);

  const effectiveCountedCash = manualCountedCash.trim() !== "" ? manualCountedCash : denomTotal.toFixed(2);

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest("/pos/shifts/open", {
        method: "POST",
        body: JSON.stringify({ opening_cash: openingCash, device_id: "WEB-POS-01" }),
      });
      setMsg({ type: "ok", text: "Cashier shift opened." });
      loadData();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to open shift." });
    }
  };

  const handleCashMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!myOpenShift) return;
    setMsg(null);
    try {
      await apiRequest(`/pos/shifts/${myOpenShift.id}/cash-movements`, {
        method: "POST",
        body: JSON.stringify({ movement_type: movType, amount: movAmount, reason: movReason }),
      });
      setMovAmount("");
      setMovReason("");
      setMsg({ type: "ok", text: "Cash drawer movement recorded." });
      loadData();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to post cash movement." });
    }
  };

  const handleReconcile = async (shiftId: string) => {
    setMsg(null);
    try {
      const rec = await apiRequest<CashReconciliationRecord>(`/pos/shifts/${shiftId}/reconcile`, {
        method: "POST",
        body: JSON.stringify({
          actual_counted_cash: effectiveCountedCash,
          denomination_breakdown: denoms,
          notes: closeNotes.trim() || null,
        }),
      });
      setMsg({
        type: "ok",
        text: `Reconciled ${rec.reconciliation_number} (${rec.status}): Expected ${formatETB(rec.expected_cash)}, Counted ${formatETB(rec.actual_counted_cash)}.`,
      });
      setManualCountedCash("");
      setCloseNotes("");
      setDenoms({ "200": 0, "100": 0, "50": 0, "10": 0, "5": 0, "1": 0, "0.5": 0 });
      loadData();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Reconciliation failed." });
    }
  };

  const handleVerify = async (recId: string) => {
    setMsg(null);
    try {
      await apiRequest(`/finance/reconciliations/${recId}/verify`, { method: "POST" });
      setMsg({ type: "ok", text: "Cash reconciliation independently verified." });
      loadData();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Verification failed." });
    }
  };

  const handleReopenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reopenTarget) return;
    setMsg(null);
    try {
      await apiRequest(`/finance/reconciliations/${reopenTarget.id}/reopen`, {
        method: "POST",
        body: JSON.stringify({ reason: reopenReason }),
      });
      setReopenTarget(null);
      setReopenReason("");
      setMsg({ type: "ok", text: "Reconciliation reopened and logged to audit trail." });
      loadData();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Reopen failed." });
    }
  };

  const handleCreateExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiRequest("/finance/expenses", {
        method: "POST",
        body: JSON.stringify({
          category: expCategory,
          description: expDesc,
          amount: expAmount,
          payment_method: "cash",
          shift_id: myOpenShift?.id || null,
        }),
      });
      setExpDesc("");
      setExpAmount("");
      setMsg({ type: "ok", text: "Operating expense recorded." });
      loadData();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to record expense." });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">{t.navShiftsCash}</h2>
        <p className="text-sm text-slate-500 mt-1">
          Expected Cash = Opening + Cash Sales + Cash Inflows − Cash Refunds − Cash Expenses − Safe Drops/Payouts.
        </p>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg border text-sm flex items-center gap-2 ${msg.type === "ok" ? "bg-emerald-50 border-emerald-200 text-[#16A34A]" : "bg-red-50 border-red-200 text-[#DC2626]"}`}>
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <DollarSign className="w-4 h-4 text-[#0D9488]" />
            {myOpenShift ? `Active Shift: ${myOpenShift.shift_number}` : "Open New Cashier Shift"}
          </h3>
          {!myOpenShift ? (
            <form onSubmit={handleOpenShift} className="flex flex-wrap items-end gap-3">
              <div className="flex-1 min-w-[160px]">
                <label className="block text-xs text-slate-600 mb-1">Opening Float Cash (ETB)</label>
                <input
                  type="number"
                  step="0.01"
                  value={openingCash}
                  onChange={(e) => setOpeningCash(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg whitespace-nowrap">
                Open Shift
              </button>
            </form>
          ) : (
            <div className="space-y-4 text-xs">
              <p className="text-slate-600">
                Opening Cash: <strong className="tabular-nums">{formatETB(myOpenShift.opening_cash)}</strong> · Opened{" "}
                {formatDisplayDate(myOpenShift.opened_at, calendarMode, lang, true)}
              </p>

              {/* ETB Denomination Cash Counter */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">ETB Denomination Counter</span>
                  <span className="font-mono font-bold text-[#0F294A] tabular-nums">
                    Counted Sum: {formatETB(denomTotal)}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {ETB_DENOMINATIONS.map((d) => (
                    <label key={d.key} className="block">
                      <span className="text-[11px] text-slate-500">{d.label}</span>
                      <input
                        type="number"
                        min="0"
                        value={denoms[d.key] || 0}
                        onChange={(e) => setDenoms({ ...denoms, [d.key]: Math.max(0, Number(e.target.value || 0)) })}
                        className="w-full px-2 py-1 mt-0.5 font-mono border border-slate-300 rounded bg-white"
                      />
                    </label>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 mb-1">Override / Direct Counted Total (ETB)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={manualCountedCash}
                    onChange={(e) => setManualCountedCash(e.target.value)}
                    placeholder={`Auto: ${denomTotal.toFixed(2)} ETB`}
                    className="w-full px-3 py-2 font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Closing Notes</label>
                  <input
                    value={closeNotes}
                    onChange={(e) => setCloseNotes(e.target.value)}
                    placeholder="Optional drawer remark"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={() => handleReconcile(myOpenShift.id)}
                className="w-full py-2.5 font-semibold text-white bg-[#0D9488] hover:bg-[#0f766e] rounded-lg"
              >
                Close & Reconcile Shift ({formatETB(effectiveCountedCash)})
              </button>
            </div>
          )}
        </div>

        <div className="space-y-4">
          {myOpenShift && (
            <form onSubmit={handleCashMovement} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
              <h3 className="text-sm font-semibold text-slate-900">Mid-Shift Cash Movement (Drop / Inflow / Payout)</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select
                  value={movType}
                  onChange={(e) => setMovType(e.target.value as typeof movType)}
                  className="px-3 py-2 border border-slate-300 rounded-lg"
                >
                  <option value="cash_drop">Safe Drop (Out)</option>
                  <option value="cash_inflow">Cash Float Inflow (In)</option>
                  <option value="cash_payout">Cash Payout (Out)</option>
                </select>
                <input
                  type="number"
                  step="0.01"
                  required
                  placeholder="Amount (ETB)"
                  value={movAmount}
                  onChange={(e) => setMovAmount(e.target.value)}
                  className="px-3 py-2 font-mono border border-slate-300 rounded-lg"
                />
                <input
                  required
                  placeholder="Reason *"
                  value={movReason}
                  onChange={(e) => setMovReason(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">{movements.length} movements on active shift</span>
                <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#0F294A] rounded-lg">
                  Record Movement
                </button>
              </div>
            </form>
          )}

          {canManageExpense && (
            <form onSubmit={handleCreateExpense} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">Record Operating / Drawer Expense</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  value={expCategory}
                  onChange={(e) => setExpCategory(e.target.value)}
                  placeholder="Category"
                  className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
                <input
                  value={expDesc}
                  onChange={(e) => setExpDesc(e.target.value)}
                  required
                  placeholder="Description"
                  className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
                <input
                  type="number"
                  step="0.01"
                  value={expAmount}
                  onChange={(e) => setExpAmount(e.target.value)}
                  required
                  placeholder="Amount (ETB)"
                  className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg">
                Record Cash Expense ({expenses.length} logged)
              </button>
            </form>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Cash Reconciliations & Shortage/Overage Audit</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
              <tr>
                <th className="text-left px-4 py-3 font-medium">Rec #</th>
                <th className="text-left px-4 py-3 font-medium">Cashier</th>
                <th className="text-right px-3 py-3 font-medium">Expected</th>
                <th className="text-right px-3 py-3 font-medium">Counted</th>
                <th className="text-right px-3 py-3 font-medium">Shortage / Overage</th>
                <th className="text-left px-4 py-3 font-medium">Status</th>
                <th className="text-right px-4 py-3 font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recs.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2.5 font-mono font-semibold text-[#0F294A]">{r.reconciliation_number}</td>
                  <td className="px-4 py-2.5 text-slate-700">{r.cashier_name || "—"}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{formatETB(r.expected_cash)}</td>
                  <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{formatETB(r.actual_counted_cash)}</td>
                  <td className={`px-3 py-2.5 text-right font-semibold tabular-nums ${Number(r.cash_shortage) > 0 ? "text-[#DC2626]" : Number(r.cash_overage) > 0 ? "text-[#D97706]" : "text-[#16A34A]"}`}>
                    {Number(r.cash_shortage) > 0
                      ? `-${formatETB(r.cash_shortage)}`
                      : Number(r.cash_overage) > 0
                      ? `+${formatETB(r.cash_overage)}`
                      : "Balanced"}
                  </td>
                  <td className="px-4 py-2.5 uppercase text-[10px] font-medium">{r.status}</td>
                  <td className="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
                    <button onClick={() => setPrintRec(r)} className="text-slate-600 font-semibold hover:underline">
                      Slip
                    </button>
                    {r.status !== "verified" && r.status !== "reopened" && canVerify && (
                      <button onClick={() => handleVerify(r.id)} className="text-[#0D9488] font-semibold hover:underline">
                        Verify
                      </button>
                    )}
                    {r.status !== "reopened" && canReopen && (
                      <button
                        onClick={() => {
                          setReopenTarget(r);
                          setReopenReason("");
                        }}
                        className="text-[#D97706] font-semibold hover:underline"
                      >
                        Reopen
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Reopen Audit Modal */}
      {reopenTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form onSubmit={handleReopenSubmit} className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Reopen {reopenTarget.reconciliation_number}</h3>
              <button type="button" onClick={() => setReopenTarget(null)} className="text-slate-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              required
              minLength={5}
              rows={3}
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="Audit reason required (min 5 characters)..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReopenTarget(null)} className="px-3 py-1.5 text-xs bg-slate-100 rounded-lg">
                {t.cancel}
              </button>
              <button type="submit" className="px-4 py-1.5 text-xs font-semibold text-white bg-[#D97706] rounded-lg">
                Confirm Reopen
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Printable Settlement Slip Modal */}
      {printRec && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-lg p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-[#0F294A]">Cashier Shift Settlement Slip</h3>
                <p className="text-slate-500">Selam Primary Hospital Cafeteria · {printRec.reconciliation_number}</p>
              </div>
              <button type="button" onClick={() => setPrintRec(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-y-2 border-b border-slate-200 pb-3">
              <span className="text-slate-500">Cashier:</span>
              <span className="font-semibold text-right">{printRec.cashier_name || "—"}</span>
              <span className="text-slate-500">Reconciled At:</span>
              <span className="font-mono text-right">{formatDisplayDate(printRec.reconciled_at, calendarMode, lang, true)}</span>
              <span className="text-slate-500">Opening Float:</span>
              <span className="font-mono text-right tabular-nums">{formatETB(printRec.opening_cash)}</span>
              <span className="text-slate-500">+ Cash Sales:</span>
              <span className="font-mono text-right tabular-nums">{formatETB(printRec.total_cash_sales)}</span>
              <span className="text-slate-500">+ Cash Inflows:</span>
              <span className="font-mono text-right tabular-nums">{formatETB(printRec.cash_transfers_in)}</span>
              <span className="text-slate-500">− Cash Refunds:</span>
              <span className="font-mono text-right tabular-nums">{formatETB(printRec.cash_refunds)}</span>
              <span className="text-slate-500">− Drawer Expenses:</span>
              <span className="font-mono text-right tabular-nums">{formatETB(printRec.authorized_cash_expenses)}</span>
              <span className="text-slate-500">− Safe Drops / Payouts:</span>
              <span className="font-mono text-right tabular-nums">{formatETB(printRec.cash_transfers_out)}</span>
            </div>
            <div className="grid grid-cols-2 gap-y-2 font-semibold text-sm">
              <span>Expected Cash Drawer:</span>
              <span className="font-mono text-right tabular-nums">{formatETB(printRec.expected_cash)}</span>
              <span>Physical Counted Cash:</span>
              <span className="font-mono text-right tabular-nums">{formatETB(printRec.actual_counted_cash)}</span>
              <span>Variance Status:</span>
              <span className="text-right uppercase">{printRec.status}</span>
            </div>
            {printRec.verified_by_name && (
              <p className="text-[11px] text-[#16A34A] font-medium">
                Independently Verified by: {printRec.verified_by_name}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPrintRec(null)} className="px-3 py-1.5 bg-slate-100 rounded-lg">
                Close
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 font-semibold text-white bg-[#0F294A] rounded-lg"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Slip
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
