import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from "lucide-react";
import { apiRequest, getAccessToken } from "../services/api";
import { OwnerDashboardData } from "../types/api";
import { CalendarMode, formatDisplayDate, formatETB, LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";

export const OwnerDashboardView: React.FC<{
  lang: LanguageCode;
  calendarMode: CalendarMode;
  onNavigate: (view: string) => void;
}> = ({ lang, calendarMode, onNavigate }) => {
  const t = translations[lang];
  const [period, setPeriod] = useState<"today" | "yesterday" | "week" | "month" | "custom">("today");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [data, setData] = useState<OwnerDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<"connected" | "polling">("polling");

  const fetchDashboard = useCallback(async () => {
    setError(null);
    try {
      const qs = new URLSearchParams({ period });
      if (period === "custom" && startDate && endDate) {
        qs.set("start_date", startDate);
        qs.set("end_date", endDate);
      }
      if (paymentMethod) qs.set("payment_method", paymentMethod);
      const res = await apiRequest<OwnerDashboardData>(`/owner/dashboard?${qs.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load Unified Owner Dashboard.");
    } finally {
      setLoading(false);
    }
  }, [period, startDate, endDate, paymentMethod]);

  const fetchDashboardRef = useRef(fetchDashboard);
  fetchDashboardRef.current = fetchDashboard;

  useEffect(() => {
    setLoading(true);
    fetchDashboard();
  }, [fetchDashboard]);

  // Decoupled SSE stream (does not tear down on filter changes) + 15s polling fallback
  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    async function connectSse() {
      const token = getAccessToken();
      if (!token) {
        if (active) setStreamStatus("polling");
        return;
      }
      try {
        const res = await fetch("/api/v1/owner/events/stream", {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          if (active) setStreamStatus("polling");
          return;
        }
        if (active) setStreamStatus("connected");
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        while (active) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          if (chunk.includes("event: update")) {
            void fetchDashboardRef.current();
          }
        }
        if (active) setStreamStatus("polling");
      } catch {
        if (active) setStreamStatus("polling");
      }
    }

    connectSse();
    const poll = setInterval(() => {
      void fetchDashboardRef.current();
    }, 15000);

    return () => {
      active = false;
      controller.abort();
      clearInterval(poll);
    };
  }, []);

  const hourlyMax = Math.max(
    1,
    ...(data?.charts.sales_by_hour.map((h) => Number(h.amount)) ?? [1])
  );
  const topProdMax = Math.max(
    1,
    ...(data?.charts.sales_by_product.map((p) => Number(p.revenue)) ?? [1])
  );
  const topCatMax = Math.max(
    1,
    ...(data?.charts.sales_by_category.map((c) => Number(c.revenue)) ?? [1])
  );

  return (
    <div className="space-y-6">
      {/* Header & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navOwnerDashboard}</h2>
          <p className="text-sm text-slate-500 mt-1">
            {lang === "am"
              ? "POS፣ የገንዘብ ቆጠራ፣ ክምችት፣ ግዥ፣ የደህንነት ማንቂያዎች እና SMS ቀጥታ የፋይናንስ ቁጥጥር።"
              : "Unified real-time monitoring across POS sales, cash drawers, inventory COGS, procurement, security alerts, and SMS delivery."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700">
            <Activity className={`w-3.5 h-3.5 ${streamStatus === "connected" ? "text-[#16A34A]" : "text-[#D97706]"}`} />
            {streamStatus === "connected" ? "SSE Live Stream" : "15s Sync Active"}
          </span>
          <select
            aria-label="Filter reporting period"
            value={period}
            onChange={(e) => setPeriod(e.target.value as typeof period)}
            className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg font-medium"
          >
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="week">Last 7 Days</option>
            <option value="month">This Month</option>
            <option value="custom">Custom Range</option>
          </select>
          {period === "custom" && (
            <>
              <input
                aria-label="Start date"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg"
              />
              <input
                aria-label="End date"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg"
              />
            </>
          )}
          <select
            aria-label="Filter payment method"
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value)}
            className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg font-medium"
          >
            <option value="">All Payment Methods</option>
            <option value="cash">Cash</option>
            <option value="card">Card</option>
            <option value="digital">Digital / Telebirr</option>
          </select>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void fetchDashboard();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#173b69] rounded-lg cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            {t.refresh}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-[#DC2626] flex flex-wrap items-center justify-between gap-3"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void fetchDashboard();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0F294A] bg-white border border-red-200 hover:bg-red-100 rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {t.retry}
          </button>
        </div>
      )}

      {loading && !data ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">{t.loading}</div>
      ) : !error && data ? (
        <>
          {/* Section A: Primary Financial KPIs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Net Sales (Authoritative)</p>
              <p className="text-2xl font-bold text-slate-900 mt-2 tabular-nums">
                {formatETB(data.financial_overview.net_sales)}
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                Gross: {formatETB(data.financial_overview.gross_sales)} · {data.financial_overview.total_transactions} tx
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Estimated Operating Profit</p>
              <p
                className={`text-2xl font-bold mt-2 tabular-nums ${
                  Number(data.financial_overview.estimated_operating_profit) < 0 ? "text-[#DC2626]" : "text-[#16A34A]"
                }`}
              >
                {formatETB(data.financial_overview.estimated_operating_profit)}
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                COGS: {formatETB(data.financial_overview.cogs_total || "0.00")} · Expenses: {formatETB(data.financial_overview.total_expenses)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Refunds, Voids & Discounts</p>
              <p className="text-2xl font-bold text-[#D97706] mt-2 tabular-nums">
                {formatETB(
                  Number(data.financial_overview.total_refunds) +
                    Number(data.financial_overview.total_voided_sales) +
                    Number(data.financial_overview.total_cancelled_sales)
                )}
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                Discounts: {formatETB(data.financial_overview.total_discounts)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Open Security Alerts</p>
              <p className={`text-2xl font-bold mt-2 tabular-nums ${data.security_overview.open_alerts_count > 0 ? "text-[#DC2626]" : "text-slate-900"}`}>
                {data.security_overview.open_alerts_count}
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                Critical: {data.security_overview.critical_alerts_count} · SMS Rate: {data.sms_overview.delivery_success_rate_pct}%
              </p>
            </div>
          </div>

          {/* Target Progress + Payment Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-[#0D9488]" />
                  <h3 className="text-sm font-semibold text-slate-900">Daily Sales Target Attainment</h3>
                </div>
                <span className="text-xs font-mono font-semibold text-slate-700 tabular-nums">
                  {data.financial_overview.sales_target_progress_pct}% of {formatETB(data.financial_overview.sales_target)}
                </span>
              </div>
              <div className="w-full h-3 bg-slate-100 rounded-md overflow-hidden">
                <div
                  className="h-full bg-[#0D9488] transition-all"
                  style={{ width: `${Math.min(100, data.financial_overview.sales_target_progress_pct)}%` }}
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-xs">
                <div>
                  <span className="text-slate-500 block">Cash Sales</span>
                  <span className="font-semibold text-slate-900 tabular-nums">{formatETB(data.financial_overview.cash_sales)}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Card Sales</span>
                  <span className="font-semibold text-slate-900 tabular-nums">{formatETB(data.financial_overview.card_sales)}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Digital / Telebirr</span>
                  <span className="font-semibold text-slate-900 tabular-nums">{formatETB(data.financial_overview.digital_sales)}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Cash Drawer Net Variance</span>
                  <span className={`font-semibold tabular-nums ${Number(data.financial_overview.cash_shortage) > 0 ? "text-[#DC2626]" : "text-[#16A34A]"}`}>
                    -{formatETB(data.financial_overview.cash_shortage)} / +{formatETB(data.financial_overview.cash_overage)}
                  </span>
                </div>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900">Inventory & Procurement</h3>
              <div className="flex justify-between text-xs py-1 border-b border-slate-100">
                <span className="text-slate-500">Inventory Asset Value</span>
                <span className="font-semibold tabular-nums">{formatETB(data.inventory_overview.total_inventory_value)}</span>
              </div>
              <div className="flex justify-between text-xs py-1 border-b border-slate-100">
                <span className="text-slate-500">Low / Out of Stock SKUs</span>
                <span className="font-semibold tabular-nums text-[#D97706]">
                  {data.inventory_overview.low_stock_count} / {data.inventory_overview.out_of_stock_count}
                </span>
              </div>
              <div className="flex justify-between text-xs py-1 border-b border-slate-100">
                <span className="text-slate-500">Recorded Stock Loss</span>
                <span className="font-semibold tabular-nums text-[#DC2626]">{formatETB(data.inventory_overview.stock_loss_value_etb)}</span>
              </div>
              <div className="flex justify-between text-xs py-1">
                <span className="text-slate-500">Received Procurement Spend</span>
                <span className="font-semibold tabular-nums">{formatETB(data.procurement_overview.received_procurement_spend)}</span>
              </div>
            </div>
          </div>

          {/* Data-Driven Charts: Hourly Sales, Top Products & Sales by Category */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-4">Hourly Sales (Addis Ababa)</h3>
              {data.charts.sales_by_hour.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">No completed sales recorded in selected period.</p>
              ) : (
                <div className="flex items-end gap-2 h-44 pt-4">
                  {data.charts.sales_by_hour.map((pt) => {
                    const pct = Math.max(6, Math.round((Number(pt.amount) / hourlyMax) * 100));
                    return (
                      <div key={pt.hour} className="flex-1 flex flex-col items-center gap-1 min-w-[28px]">
                        <span className="text-[10px] font-mono text-slate-500 tabular-nums">
                          {Math.round(Number(pt.amount))}
                        </span>
                        <div className="w-full bg-slate-100 rounded-t-md h-28 flex items-end">
                          <div className="w-full bg-[#0F294A] rounded-t-md" style={{ height: `${pct}%` }} />
                        </div>
                        <span className="text-[10px] font-mono text-slate-600">{pt.hour}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-4">Top Selling Products</h3>
              {data.charts.sales_by_product.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">No product sales recorded in selected period.</p>
              ) : (
                <div className="space-y-3">
                  {data.charts.sales_by_product.slice(0, 6).map((item) => {
                    const pct = Math.max(4, Math.round((Number(item.revenue) / topProdMax) * 100));
                    return (
                      <div key={item.product_name} className="space-y-1">
                        <div className="flex justify-between text-xs gap-2">
                          <span className="font-medium text-slate-800 truncate">{item.product_name} ({item.quantity})</span>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">{formatETB(item.revenue)}</span>
                        </div>
                        <div className="w-full h-2 bg-slate-100 rounded-md overflow-hidden">
                          <div className="h-full bg-[#0D9488]" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-4">Revenue by Category</h3>
              {data.charts.sales_by_category.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">No category revenue recorded in selected period.</p>
              ) : (
                <div className="space-y-3">
                  {data.charts.sales_by_category.slice(0, 6).map((cat) => {
                    const pct = Math.max(4, Math.round((Number(cat.revenue) / topCatMax) * 100));
                    return (
                      <div key={cat.category} className="space-y-1">
                        <div className="flex justify-between text-xs gap-2">
                          <span className="font-medium text-slate-800 truncate">{cat.category}</span>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">{formatETB(cat.revenue)}</span>
                        </div>
                        <div className="w-full h-2 bg-slate-100 rounded-md overflow-hidden">
                          <div className="h-full bg-[#0F294A]" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Cashier Performance & Recent Alerts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">Cashier Performance & Shift Risk</h3>
                <button onClick={() => onNavigate("shifts_cash")} className="text-xs font-semibold text-[#0D9488]">
                  View Shifts
                </button>
              </div>
              {data.cashier_overview.cashier_performance.length === 0 ? (
                <p className="p-6 text-xs text-slate-500 text-center">No cashier transactions in period.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="text-left px-4 py-2.5 font-medium">Cashier</th>
                        <th className="text-right px-3 py-2.5 font-medium">Tx</th>
                        <th className="text-right px-3 py-2.5 font-medium">Net Sales</th>
                        <th className="text-right px-3 py-2.5 font-medium">Discounts</th>
                        <th className="text-right px-4 py-2.5 font-medium">Refunds</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.cashier_overview.cashier_performance.map((c) => (
                        <tr key={c.cashier_id}>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{c.cashier_name}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{c.tx_count}</td>
                          <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{formatETB(c.net_sales)}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-[#D97706]">{formatETB(c.discounts)}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums text-[#DC2626]">{formatETB(c.refunds)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-[#DC2626]" />
                  <h3 className="text-sm font-semibold text-slate-900">Recent Financial Security Alerts & SMS</h3>
                </div>
                <button onClick={() => onNavigate("security_alerts")} className="text-xs font-semibold text-[#0D9488]">
                  Investigate
                </button>
              </div>
              <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="inline-flex items-center gap-1.5 text-slate-700">
                  <MessageSquare className="w-3.5 h-3.5 text-[#0D9488]" />
                  SMS Gateway: <strong>{data.sms_overview.gateway_name}</strong> ({data.sms_overview.gateway_health})
                </span>
                <span className="font-mono text-slate-600 tabular-nums">
                  Delivered: {data.sms_overview.counts.DELIVERED || 0} · Sent: {data.sms_overview.counts.SENT || 0} · Failed: {data.sms_overview.counts.FAILED || 0}
                </span>
              </div>
              {data.security_overview.recent_alerts.length === 0 ? (
                <p className="p-6 text-xs text-slate-500 text-center">No financial security alerts triggered.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {data.security_overview.recent_alerts.slice(0, 5).map((a) => (
                    <div key={a.id} className="px-5 py-3 flex items-start justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                          <AlertTriangle className={`w-3.5 h-3.5 shrink-0 ${a.severity === "critical" ? "text-[#DC2626]" : "text-[#D97706]"}`} />
                          <span className="truncate">{a.title}</span>
                        </p>
                        <p className="text-slate-500 mt-0.5 font-mono">
                          {a.alert_number} · {formatDisplayDate(a.created_at, calendarMode, lang, true)}
                        </p>
                      </div>
                      <span className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 text-slate-700 font-medium uppercase text-[10px] shrink-0">
                        {a.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
};
