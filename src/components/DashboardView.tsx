import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Database,
  Package,
  RefreshCw,
  Shield,
  Truck,
  Users,
} from "lucide-react";
import { apiRequest } from "../services/api";
import { DashboardSummary, Phase2DashboardMetrics } from "../types/api";
import { CalendarMode, formatDisplayDate, formatETB, formatQty, LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";

interface DashboardViewProps {
  lang: LanguageCode;
  calendarMode: CalendarMode;
  onNavigate: (view: string) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  lang,
  calendarMode,
  onNavigate,
}) => {
  const t = translations[lang];
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [phase2, setPhase2] = useState<Phase2DashboardMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, p2] = await Promise.all([
        apiRequest<DashboardSummary>("/dashboard/summary"),
        apiRequest<Phase2DashboardMetrics>("/reports/dashboard"),
      ]);
      setSummary(s);
      setPhase2(p2);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load dashboard summary.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  if (loading) {
    return <div className="p-8 text-sm text-slate-500">{t.loading}</div>;
  }

  if (error) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-sm text-[#DC2626] flex items-center justify-between">
        <span>{error}</span>
        <button
          onClick={loadData}
          className="px-3 py-1.5 text-xs font-medium bg-slate-100 text-slate-800 rounded-lg hover:bg-slate-200"
        >
          {t.refresh}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">
            {lang === "am" ? "የሥርዓት እና የክምችት አጠቃላይ እይታ" : "Administrative & Inventory Overview"}
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            {summary?.organization_name
              ? `${summary.organization_name} · ${summary.cafeteria_name || ""}`
              : lang === "am"
              ? "የድርጅት መገለጫ ገና አልተሞላም"
              : "Organization profile not yet configured"}
          </p>
        </div>
        <button
          onClick={loadData}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          {t.refresh}
        </button>
      </div>

      {/* Phase 1 Core KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
            <span>{t.navOrganization}</span>
            <Building2 className="w-4 h-4 text-[#0D9488]" />
          </div>
          <p className="text-2xl font-bold text-slate-900 tabular-nums font-mono">
            {summary?.organization_completion_percentage ?? 0}%
          </p>
          <div className="mt-2 flex items-center justify-between text-xs">
            <span className={summary?.organization_configured ? "text-[#16A34A] font-medium" : "text-[#D97706] font-medium"}>
              {summary?.organization_configured ? t.configured : t.notConfigured}
            </span>
            <button
              onClick={() => onNavigate("organization")}
              className="text-[#0D9488] hover:underline font-medium"
            >
              {lang === "am" ? "ክፈት" : "Configure"}
            </button>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
            <span>{lang === "am" ? "የተመዘገቡ ሠራተኞች" : "Staff Accounts"}</span>
            <Users className="w-4 h-4 text-[#0F294A]" />
          </div>
          <p className="text-2xl font-bold text-slate-900 tabular-nums font-mono">
            {summary?.total_users ?? 0}
          </p>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            <span className="text-[#16A34A] font-medium">{summary?.active_users ?? 0} {t.active}</span>
            {" · "}
            <span>{summary?.inactive_users ?? 0} {t.inactive}</span>
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
            <span>{lang === "am" ? "ሚናዎች እና ፈቃዶች" : "Roles & Permissions"}</span>
            <Shield className="w-4 h-4 text-[#0D9488]" />
          </div>
          <p className="text-2xl font-bold text-slate-900 tabular-nums font-mono">
            {summary?.available_roles ?? 0}
          </p>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            {summary?.total_permissions ?? 0} {lang === "am" ? "ፈቃዶች" : "RBAC permissions"}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
            <span>{lang === "am" ? "የሥርዓት እና የኖድ ሁኔታ" : "System & Node Status"}</span>
            <Database className="w-4 h-4 text-[#16A34A]" />
          </div>
          <p className="text-lg font-bold text-[#16A34A] capitalize">
            {summary?.database_status ?? "unknown"}
          </p>
          <p className="mt-2 text-xs text-slate-500 font-mono truncate">
            {summary?.deployment_node_mode} · {summary?.node_device_id}
          </p>
        </div>
      </div>

      {/* Phase 2 Real Inventory & Catalog KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
            <span>{lang === "am" ? "ንቁ ምርቶች" : "Active Products"}</span>
            <Package className="w-4 h-4 text-[#0F294A]" />
          </div>
          <p className="text-2xl font-bold text-slate-900 tabular-nums font-mono">
            {phase2?.total_active_products ?? 0}
          </p>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            Food {phase2?.food_products_count ?? 0} · Drink {phase2?.drink_products_count ?? 0} · Supply {phase2?.supply_products_count ?? 0}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
            <span>{lang === "am" ? "ጠቅላላ የክምችት ዋጋ" : "Total Inventory Value"}</span>
            <span className="text-xs font-mono text-[#0D9488]">ETB</span>
          </div>
          <p className="text-2xl font-bold text-slate-900 tabular-nums font-mono">
            {formatETB(phase2?.total_inventory_value)}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            {lang === "am" ? "በተመዘነ አማካይ ዋጋ (WAC)" : "Weighted Average Cost basis"}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
            <span>{lang === "am" ? "ንቁ አቅራቢዎች" : "Active Suppliers"}</span>
            <Truck className="w-4 h-4 text-[#0D9488]" />
          </div>
          <p className="text-2xl font-bold text-slate-900 tabular-nums font-mono">
            {phase2?.active_suppliers_count ?? 0}
          </p>
          <button
            onClick={() => onNavigate("suppliers")}
            className="mt-2 text-xs text-[#0D9488] hover:underline font-medium"
          >
            {lang === "am" ? "አቅራቢዎችን ይመልከቱ" : "Manage Suppliers"}
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
            <span>{lang === "am" ? "ዝቅተኛ ክምችት እና የአገልግሎት ጊዜ" : "Stock & Expiry Alerts"}</span>
            <AlertTriangle className="w-4 h-4 text-[#D97706]" />
          </div>
          <p className="text-2xl font-bold text-slate-900 tabular-nums font-mono">
            {(phase2?.low_stock_products_count ?? 0) + (phase2?.expired_batches_count ?? 0)}
          </p>
          <p className="mt-2 text-xs tabular-nums">
            <span className="text-[#D97706] font-medium">Low {phase2?.low_stock_products_count ?? 0}</span>
            {" · "}
            <span className="text-[#D97706]">Near Exp {phase2?.near_expiry_batches_count ?? 0}</span>
            {" · "}
            <span className="text-[#DC2626] font-medium">Expired {phase2?.expired_batches_count ?? 0}</span>
          </p>
        </div>
      </div>

      {/* Stock by Location & Recent Inventory Transactions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              {lang === "am" ? "ክምችት በማከማቻ ቦታ" : "Stock Value by Location"}
            </h3>
            <button
              onClick={() => onNavigate("inventory_overview")}
              className="text-xs font-medium text-[#0D9488] hover:underline"
            >
              {lang === "am" ? "ዝርዝር" : "View Balances"}
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-2.5 font-medium">Location</th>
                  <th className="text-right px-4 py-2.5 font-medium">SKUs</th>
                  <th className="text-right px-4 py-2.5 font-medium">Qty</th>
                  <th className="text-right px-5 py-2.5 font-medium">Value (ETB)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(phase2?.stock_by_location || []).map((loc) => (
                  <tr key={loc.location_id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-medium text-slate-800">{loc.location_name}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">{loc.sku_count}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">
                      {formatQty(loc.total_quantity)}
                    </td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums text-slate-900 font-medium">
                      {formatETB(loc.total_value)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              {lang === "am" ? "የቅርብ ጊዜ የክምችት እንቅስቃሴዎች" : "Recent Inventory Transactions"}
            </h3>
            <button
              onClick={() => onNavigate("stock_adjustments")}
              className="text-xs font-medium text-[#0D9488] hover:underline"
            >
              {lang === "am" ? "መዝገብ" : "Full Ledger"}
            </button>
          </div>
          {phase2 && phase2.recent_inventory_transactions.length > 0 ? (
            <div className="divide-y divide-slate-100">
              {phase2.recent_inventory_transactions.map((tx) => (
                <div key={tx.id} className="px-5 py-3 flex items-center justify-between gap-4 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900 truncate">{tx.product_name}</p>
                    <p className="text-xs text-slate-500">
                      {tx.transaction_type} · {tx.location_name} ·{" "}
                      <span className="font-mono">{tx.transaction_number}</span>
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p
                      className={`font-mono tabular-nums font-semibold ${
                        Number(tx.quantity) >= 0 ? "text-[#16A34A]" : "text-[#D97706]"
                      }`}
                    >
                      {Number(tx.quantity) >= 0 ? `+${formatQty(tx.quantity)}` : formatQty(tx.quantity)}
                    </p>
                    <p className="text-[11px] text-slate-400 font-mono">
                      {formatDisplayDate(tx.created_at, calendarMode, lang, true)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
          )}
        </div>
      </div>

      {/* Recent Security Audit Activities */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            {lang === "am" ? "የቅርብ ጊዜ የደህንነት እና የአስተዳደር እንቅስቃሴዎች" : "Recent Security & Administrative Activities"}
          </h3>
          <button
            onClick={() => onNavigate("audit_logs")}
            className="text-xs font-medium text-[#0D9488] hover:underline"
          >
            {lang === "am" ? "ሁሉንም ይመልከቱ" : "View All Logs"}
          </button>
        </div>
        {summary && summary.recent_audit_logs.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left px-5 py-2.5 font-medium">Timestamp ({t.timezoneLabel})</th>
                  <th className="text-left px-4 py-2.5 font-medium">User</th>
                  <th className="text-left px-4 py-2.5 font-medium">Action</th>
                  <th className="text-left px-5 py-2.5 font-medium">Description</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {summary.recent_audit_logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatDisplayDate(log.created_at, calendarMode, lang, true)}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-700 whitespace-nowrap">
                      {log.username || "system"}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-mono font-medium text-[#0F294A] whitespace-nowrap">
                      {log.action}
                    </td>
                    <td className="px-5 py-2.5 text-xs text-slate-600">{log.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-8 text-center text-sm text-slate-500">{t.emptyState}</div>
        )}
      </div>
    </div>
  );
};
