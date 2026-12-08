import React, { useEffect, useState } from "react";
import { RefreshCw, Search, UtensilsCrossed } from "lucide-react";
import { apiRequest } from "../services/api";
import { ProductItem } from "../types/api";
import { formatETB, LanguageCode } from "../utils/formatters";

interface CustomerMenuViewProps {
  lang: LanguageCode;
}

export const CustomerMenuView: React.FC<CustomerMenuViewProps> = ({ lang }) => {
  const [items, setItems] = useState<ProductItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState("all");
  const [vegOnly, setVegOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);

  const loadMenu = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<ProductItem[]>("/customer-menu");
      setItems(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load customer menu.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMenu();
  }, []);

  const filtered = items.filter((p) => {
    if (section !== "all" && p.menu_section !== section) return false;
    if (vegOnly && !p.is_vegetarian) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${p.product_name} ${p.product_name_am || ""} ${p.category_name} ${p.description || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const availabilityLabel = (p: ProductItem) => {
    const st = p.availability_status || (p.is_available_for_service ? "AVAILABLE" : "OUT_OF_STOCK");
    if (st === "OUT_OF_STOCK") return { text: lang === "am" ? "አልቋል" : "Out of Stock", cls: "text-[#DC2626]" };
    if (st === "TEMPORARILY_UNAVAILABLE" || st === "PREPARATION_UNAVAILABLE") {
      return { text: lang === "am" ? "ለጊዜው የለም" : "Temporarily Unavailable", cls: "text-[#D97706]" };
    }
    if (st === "LOW_STOCK") return { text: lang === "am" ? "ውስን ክምችት" : "Limited Stock", cls: "text-[#D97706]" };
    return { text: lang === "am" ? "ይገኛል" : "Available Now", cls: "text-[#16A34A]" };
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">
            {lang === "am" ? "የደንበኞች ዲጂታል ምግብ እና መጠጥ ዝርዝር" : "Digital Food & Beverage Menu"}
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            {lang === "am"
              ? "በካፌተሪያችን የሚገኙ ምግቦች፣ ቡና፣ ሻይ እና መጠጦች በቀጥታ ሁኔታ"
              : "Live cafeteria menu with verified product photography, ETB pricing, and real-time kitchen availability."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadMenu()}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-700 whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          {lang === "am" ? "አድስ" : "Refresh Menu"}
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {[
            { id: "all", label: lang === "am" ? "ሁሉም" : "All Items" },
            { id: "breakfast", label: lang === "am" ? "ቁርስ" : "Breakfast" },
            { id: "lunch_dinner", label: lang === "am" ? "ምሳ እና እራት" : "Lunch & Dinner" },
            { id: "coffee_tea", label: lang === "am" ? "ቡና እና ሻይ" : "Coffee & Tea" },
            { id: "snacks_bakery", label: lang === "am" ? "ዳቦ እና መክሰስ" : "Bakery & Snacks" },
            { id: "beverage", label: lang === "am" ? "መጠጦች" : "Cold Beverages" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSection(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                section === tab.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
            <input type="checkbox" checked={vegOnly} onChange={(e) => setVegOnly(e.target.checked)} />
            {lang === "am" ? "የጾም ብቻ" : "Fasting / Vegetarian Only"}
          </label>
          <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-1.5 min-w-[210px]">
            <Search className="w-3.5 h-3.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={lang === "am" ? "ምግብ ወይም መጠጥ ፈልግ..." : "Search menu..."}
              className="text-xs w-full focus:outline-none"
            />
          </div>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((k) => (
            <div key={k} className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          {lang === "am" ? "ምንም ምግብ ወይም መጠጥ አልተገኘም።" : "No menu items match the selected filter."}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filtered.map((p) => {
            const avail = availabilityLabel(p);
            const blocked =
              !p.is_available_for_service ||
              p.availability_status === "OUT_OF_STOCK" ||
              p.availability_status === "TEMPORARILY_UNAVAILABLE" ||
              p.availability_status === "PREPARATION_UNAVAILABLE";

            return (
              <div
                key={p.id}
                className={`bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col transition-opacity ${
                  blocked ? "opacity-75" : ""
                }`}
              >
                <div className="aspect-[4/3] bg-slate-100 flex items-center justify-center overflow-hidden">
                  {p.image_url || p.thumbnail_url ? (
                    <img
                      src={p.image_url || p.thumbnail_url || ""}
                      alt={lang === "am" && p.product_name_am ? p.product_name_am : p.product_name}
                      referrerPolicy="no-referrer"
                      className={`w-full h-full object-cover ${blocked ? "grayscale" : ""}`}
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-1.5 text-slate-400">
                      <UtensilsCrossed className="w-8 h-8" />
                      <span className="text-[11px]">{p.category_name}</span>
                    </div>
                  )}
                </div>

                <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                  <div>
                    <h3 className="font-semibold text-slate-900">
                      {lang === "am" && p.product_name_am ? p.product_name_am : p.product_name}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {p.category_name} · {p.is_vegetarian ? (lang === "am" ? "የጾም" : "Vegetarian") : (lang === "am" ? "መደበኛ" : "Standard")}
                    </p>
                    {p.description && (
                      <p className="text-xs text-slate-600 mt-2 line-clamp-2">{p.description}</p>
                    )}
                  </div>

                  <div className="flex items-center justify-between pt-3 border-t border-slate-100">
                    <span className="font-mono tabular-nums font-bold text-[#0F294A]">
                      {formatETB(p.selling_price, lang)}
                    </span>
                    <span className={`text-xs font-semibold ${avail.cls}`}>{avail.text}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
