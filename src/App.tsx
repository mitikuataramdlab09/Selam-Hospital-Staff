import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowLeftRight,
  Barcode,
  Bell,
  BookOpen,
  Building2,
  Calculator,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ChefHat,
  ClipboardCheck,
  ClipboardList,
  Clock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Coffee,
  Cookie,
  CopyCheck,
  CreditCard,
  Croissant,
  CupSoda,
  DollarSign,
  Droplets,
  FileBarChart2,
  FileSpreadsheet,
  FolderTree,
  Globe,
  History,
  KeyRound,
  Layers,
  LayoutDashboard,
  Leaf,
  LogOut,
  MapPin,
  Menu,
  MessageSquare,
  Package,
  PackageCheck,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  RefreshCw,
  Ruler,
  Scale,
  ScrollText,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  SlidersHorizontal,
  Soup,
  Thermometer,
  Trash2,
  TrendingUp,
  Truck,
  UserCheck,
  UserPlus,
  Users,
  UtensilsCrossed,
  Wallet,
  X,
  Banknote,
} from "lucide-react";
import {
  ApiError,
  apiRequest,
  fetchPublicSystemInfo,
  getAccessToken,
  loginRequest,
  logoutRequest,
  restoreSessionRequest,
  setSessionTokens,
} from "./services/api";
import {
  AuthUser,
  HealthResponse,
  LoginSuccessResponse,
  MfaChallengeResponse,
  PublicSystemInfo,
} from "./types/api";
import { CalendarMode, LanguageCode } from "./utils/formatters";
import { translations } from "./i18n/translations";
import { playAlertTone, showBrowserAlertNotification, unlockAudioEngine } from "./utils/soundAlerts";
import { LoginView } from "./components/LoginView";
import { LogoutView } from "./components/LogoutView";
import { DashboardView } from "./components/DashboardView";
import { OrganizationProfileView } from "./components/OrganizationProfileView";
import { RolesPermissionsView, UserManagementView } from "./components/UsersAndRolesViews";
import {
  CategoriesUnitsView,
  FoodAndDrinksView,
  ProductCatalogView,
  RecipesView,
} from "./components/CatalogAndMenuViews";
import { CustomerMenuView } from "./components/CustomerMenuView";
import { FoodSafetyView } from "./components/FoodSafetyView";
import {
  GoodsReceivingView,
  ProcurementMatchingAndRiskView,
  PurchaseOrdersView,
  SuppliersView,
} from "./components/PurchasingViews";
import {
  InventoryLocationsView,
  InventoryOverviewView,
  InventoryReportsView,
  InventorySecurityView,
  PhysicalStockCountView,
  StockAdjustmentsView,
  StockRequisitionsView,
  StockTransfersView,
} from "./components/InventoryAndReportsViews";
import { AuditLogsView, SystemSettingsView } from "./components/AuditAndSettingsViews";
import {
  SecurityPoliciesView,
  SuperAdminDashboardView,
  SuperAdminInvitationsAndRecoveryView,
  SuperAdminPinChangeView,
} from "./components/SuperAdminViews";
import { OwnerDashboardView } from "./components/OwnerDashboardView";
import { PosTerminalView, ShiftsAndCashView } from "./components/PosAndCashierViews";
import { DuplicateRevenueView, SecurityAlertsView, SmsMonitoringView } from "./components/SecurityAlertsAndSmsViews";
import {
  AboutPageView,
  AppFooter,
  ComingSoonView,
  DesignInfoPageView,
  LicenseInfoPageView,
  SystemHealthDiagnosticsView,
} from "./components/InfoAndLicenseViews";
import { EmployeeManagementView } from "./components/EmployeeManagementView";
import { AttendanceManagementView } from "./components/AttendanceManagementView";
import { ShiftManagementView } from "./components/ShiftManagementView";
import { PayrollManagementView } from "./components/PayrollManagementView";
import { WorkforceExtendedView } from "./components/WorkforceExtendedView";

interface NavItem {
  id: string;
  labelKey: string;
  groupKey: string;
  icon: React.FC<{ className?: string }>;
  permission?: string;
  superAdminOnly?: boolean;
  generalManagerOnly?: boolean;
  comingSoon?: boolean;
}

type InfoRoute = "/about" | "/design-information" | "/license-information";

function parseInfoRoute(pathname: string): InfoRoute | null {
  if (pathname === "/about" || pathname === "/design-information" || pathname === "/license-information") {
    return pathname;
  }
  return null;
}

const SETUP_ROUTE_PATHS = new Set([
  "/register",
  "/signup",
  "/create-account",
  "/super-admin/setup",
  "/super-admin/register",
  "/admin/setup",
]);

function isSetupPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, "").toLowerCase() || "/";
  return SETUP_ROUTE_PATHS.has(normalized);
}

const NAV_ITEMS: NavItem[] = [
  // 1. Main Dashboard
  { id: "dashboard", labelKey: "navDashboard", groupKey: "navGroupMainDashboard", icon: LayoutDashboard, permission: "dashboard.view" },
  { id: "super_admin_dashboard", labelKey: "navSuperAdminConsole", groupKey: "navGroupMainDashboard", icon: ShieldCheck, superAdminOnly: true },

  // 2. Food Management
  { id: "food_meals", labelKey: "navFoodMeals", groupKey: "navGroupFood", icon: UtensilsCrossed, permission: "products.view" },
  { id: "breakfast", labelKey: "navBreakfast", groupKey: "navGroupFood", icon: Coffee, permission: "products.view" },
  { id: "lunch", labelKey: "navLunch", groupKey: "navGroupFood", icon: Soup, permission: "products.view" },
  { id: "dinner", labelKey: "navDinner", groupKey: "navGroupFood", icon: UtensilsCrossed, permission: "products.view" },
  { id: "ethiopian_traditional", labelKey: "navEthiopianTraditional", groupKey: "navGroupFood", icon: Soup, permission: "products.view" },
  { id: "meat_meals", labelKey: "navMeatMeals", groupKey: "navGroupFood", icon: UtensilsCrossed, permission: "products.view" },
  { id: "vegetarian_meals", labelKey: "navVegetarianMeals", groupKey: "navGroupFood", icon: Leaf, permission: "products.view" },
  { id: "food_safety", labelKey: "navFoodSafety", groupKey: "navGroupFood", icon: Thermometer, permission: "food_safety.view" },

  // 3. Drink Management
  { id: "drinks_beverages", labelKey: "navDrinksBeverages", groupKey: "navGroupDrink", icon: CupSoda, permission: "products.view" },
  { id: "bottled_water", labelKey: "navBottledWater", groupKey: "navGroupDrink", icon: Droplets, permission: "products.view" },
  { id: "soft_drinks", labelKey: "navSoftDrinks", groupKey: "navGroupDrink", icon: CupSoda, permission: "products.view" },
  { id: "fresh_juice", labelKey: "navFreshJuice", groupKey: "navGroupDrink", icon: CupSoda, permission: "products.view" },
  { id: "milk_dairy", labelKey: "navMilkDairy", groupKey: "navGroupDrink", icon: Droplets, permission: "products.view" },

  // 4. Coffee Management
  { id: "coffee", labelKey: "navCoffee", groupKey: "navGroupCoffee", icon: Coffee, permission: "products.view" },
  { id: "ethiopian_coffee", labelKey: "navEthiopianCoffee", groupKey: "navGroupCoffee", icon: Coffee, permission: "products.view" },
  { id: "macchiato", labelKey: "navMacchiato", groupKey: "navGroupCoffee", icon: Coffee, permission: "products.view" },
  { id: "espresso", labelKey: "navEspresso", groupKey: "navGroupCoffee", icon: Coffee, permission: "products.view" },
  { id: "cappuccino", labelKey: "navCappuccino", groupKey: "navGroupCoffee", icon: Coffee, permission: "products.view" },

  // 5. Tea & Hot Drinks
  { id: "tea", labelKey: "navTea", groupKey: "navGroupTea", icon: Coffee, permission: "products.view" },
  { id: "ethiopian_tea", labelKey: "navEthiopianTea", groupKey: "navGroupTea", icon: Coffee, permission: "products.view" },
  { id: "black_tea", labelKey: "navBlackTea", groupKey: "navGroupTea", icon: Coffee, permission: "products.view" },
  { id: "herbal_tea", labelKey: "navHerbalTea", groupKey: "navGroupTea", icon: Leaf, permission: "products.view" },
  { id: "other_hot_drinks", labelKey: "navOtherHotDrinks", groupKey: "navGroupTea", icon: Coffee, permission: "products.view" },

  // 6. Bakery & Snacks
  { id: "bakery", labelKey: "navBakery", groupKey: "navGroupBakery", icon: Croissant, permission: "products.view" },
  { id: "bread", labelKey: "navBread", groupKey: "navGroupBakery", icon: Croissant, permission: "products.view" },
  { id: "cakes", labelKey: "navCakes", groupKey: "navGroupBakery", icon: Cookie, permission: "products.view" },
  { id: "snacks", labelKey: "navSnacks", groupKey: "navGroupBakery", icon: Cookie, permission: "products.view" },
  { id: "biscuits", labelKey: "navBiscuits", groupKey: "navGroupBakery", icon: Cookie, permission: "products.view" },

  // 7. Kitchen & Recipe Management
  { id: "kitchen_dashboard", labelKey: "navKitchenDashboard", groupKey: "navGroupKitchen", icon: ChefHat, permission: "recipes.view" },
  { id: "recipes", labelKey: "navRecipes", groupKey: "navGroupKitchen", icon: ChefHat, permission: "recipes.view" },
  { id: "ingredients", labelKey: "navIngredients", groupKey: "navGroupKitchen", icon: Layers, permission: "products.view" },
  { id: "recipe_cost", labelKey: "navRecipeCost", groupKey: "navGroupKitchen", icon: Calculator, permission: "recipes.view" },

  // 8. Product Management
  { id: "products", labelKey: "navProducts", groupKey: "navGroupProduct", icon: Package, permission: "products.view" },
  { id: "categories_units", labelKey: "navCategoriesUnits", groupKey: "navGroupProduct", icon: FolderTree, permission: "products.view" },
  { id: "units_measure", labelKey: "navUnitsMeasure", groupKey: "navGroupProduct", icon: Ruler, permission: "products.view" },
  { id: "barcodes", labelKey: "navBarcodes", groupKey: "navGroupProduct", icon: Barcode, permission: "products.view" },

  // 9. Supplier & Purchasing
  { id: "suppliers", labelKey: "navSuppliers", groupKey: "navGroupPurchasing", icon: Truck, permission: "suppliers.view" },
  { id: "purchase_orders", labelKey: "navPurchaseOrders", groupKey: "navGroupPurchasing", icon: FileSpreadsheet, permission: "purchases.view" },
  { id: "goods_receiving", labelKey: "navGoodsReceiving", groupKey: "navGroupPurchasing", icon: PackageCheck, permission: "goods_receipts.view" },
  { id: "procurement_matching", labelKey: "navProcurementMatching", groupKey: "navGroupPurchasing", icon: Scale, permission: "purchases.view" },

  // 10. Inventory Management
  { id: "inventory_overview", labelKey: "navInventoryOverview", groupKey: "navGroupInventory", icon: ClipboardCheck, permission: "inventory.view" },
  { id: "inventory_locations", labelKey: "navInventoryLocations", groupKey: "navGroupInventory", icon: MapPin, permission: "inventory.view" },
  { id: "stock_requisitions", labelKey: "navStockRequisitions", groupKey: "navGroupInventory", icon: ClipboardList, permission: "inventory.view" },
  { id: "stock_transfers", labelKey: "navStockTransfers", groupKey: "navGroupInventory", icon: ArrowLeftRight, permission: "inventory.view" },
  { id: "stock_adjustments", labelKey: "navStockAdjustments", groupKey: "navGroupInventory", icon: SlidersHorizontal, permission: "inventory.view" },
  { id: "stock_counts", labelKey: "navStockCounts", groupKey: "navGroupInventory", icon: Scale, permission: "inventory.view" },
  { id: "inventory_security", labelKey: "navInventorySecurity", groupKey: "navGroupInventory", icon: ShieldAlert, permission: "inventory.security.view" },
  { id: "low_stock_alerts", labelKey: "navLowStockAlerts", groupKey: "navGroupInventory", icon: ShieldAlert, permission: "inventory.reports.view" },
  { id: "expiry_management", labelKey: "navExpiryManagement", groupKey: "navGroupInventory", icon: CalendarClock, permission: "inventory.reports.view" },
  { id: "wastage_stock", labelKey: "navWastageStock", groupKey: "navGroupInventory", icon: Trash2, permission: "inventory.view" },
  { id: "reports", labelKey: "navReports", groupKey: "navGroupInventory", icon: FileBarChart2, permission: "inventory.reports.view" },

  // 11. Sales & Customer Management
  { id: "pos_terminal", labelKey: "navPosTerminal", groupKey: "navGroupSales", icon: CreditCard, permission: "pos.sales.view" },
  { id: "customer_menu", labelKey: "navCustomerMenu", groupKey: "navGroupSales", icon: BookOpen, permission: "products.view" },
  { id: "sales_history", labelKey: "navSalesHistory", groupKey: "navGroupSales", icon: History, permission: "pos.sales.view" },
  { id: "customers", labelKey: "navCustomers", groupKey: "navGroupSales", icon: UserCheck, permission: "pos.sales.view", comingSoon: true },
  { id: "receipts_refunds", labelKey: "navReceiptsRefunds", groupKey: "navGroupSales", icon: Receipt, permission: "pos.sales.view" },

  // 12. Finance & Reports
  { id: "owner_dashboard", labelKey: "navOwnerDashboard", groupKey: "navGroupFinance", icon: Activity, permission: "owner.dashboard.view" },
  { id: "income", labelKey: "navIncome", groupKey: "navGroupFinance", icon: TrendingUp, permission: "owner.dashboard.view" },
  { id: "expenses", labelKey: "navExpenses", groupKey: "navGroupFinance", icon: Wallet, permission: "pos.sales.view" },
  { id: "shifts_cash", labelKey: "navShiftsCash", groupKey: "navGroupFinance", icon: DollarSign, permission: "pos.sales.view" },
  { id: "duplicate_revenue", labelKey: "navDuplicateRevenue", groupKey: "navGroupFinance", icon: CopyCheck, permission: "duplicate_revenue.view" },
  { id: "financial_reports", labelKey: "navFinancialReports", groupKey: "navGroupFinance", icon: FileBarChart2, permission: "owner.dashboard.view" },
  { id: "sales_analytics", labelKey: "navSalesAnalytics", groupKey: "navGroupFinance", icon: TrendingUp, permission: "owner.dashboard.view" },

  // 12b. Workforce & HR Operations
  { id: "employees", labelKey: "navEmployees", groupKey: "navGroupWorkforce", icon: Users, permission: "employees.view" },
  { id: "attendance", labelKey: "navAttendance", groupKey: "navGroupWorkforce", icon: Clock, permission: "attendance.self" },
  { id: "shifts", labelKey: "navShifts", groupKey: "navGroupWorkforce", icon: CalendarDays, permission: "shifts.self" },
  { id: "workforce_ops", labelKey: "navWorkforceOps", groupKey: "navGroupWorkforce", icon: CalendarClock, permission: "attendance.self" },

  // 12c. Confidential Payroll (STRICTLY GENERAL MANAGER ONLY - NO SUPER ADMIN BYPASS)
  { id: "payroll", labelKey: "navPayroll", groupKey: "navGroupPayroll", icon: Banknote, permission: "payroll.view", generalManagerOnly: true },

  // 13. Administration
  { id: "users", labelKey: "navUsers", groupKey: "navGroupAdmin", icon: Users, superAdminOnly: true },
  { id: "roles", labelKey: "navRoles", groupKey: "navGroupAdmin", icon: Shield, permission: "roles.view" },
  { id: "security_alerts", labelKey: "navSecurityAlerts", groupKey: "navGroupAdmin", icon: ShieldAlert, permission: "security.alerts.view" },
  { id: "sms_monitoring", labelKey: "navSmsMonitoring", groupKey: "navGroupAdmin", icon: MessageSquare, permission: "sms.view" },
  { id: "security_policies", labelKey: "navSecurityPolicies", groupKey: "navGroupAdmin", icon: Sliders, permission: "security.policies.manage" },
  { id: "audit_logs", labelKey: "navAuditLogs", groupKey: "navGroupAdmin", icon: ScrollText, permission: "audit_logs.view" },
  { id: "super_admin_invitations", labelKey: "navSuperAdminInvitations", groupKey: "navGroupAdmin", icon: UserPlus, superAdminOnly: true },
  { id: "super_admin_pin", labelKey: "navSuperAdminPin", groupKey: "navGroupAdmin", icon: KeyRound, superAdminOnly: true },

  // 14. System
  { id: "organization", labelKey: "navOrganization", groupKey: "navGroupSystem", icon: Building2, permission: "organization.view" },
  { id: "settings", labelKey: "navSettings", groupKey: "navGroupSystem", icon: Settings },
  { id: "language_settings", labelKey: "navLanguageSettings", groupKey: "navGroupSystem", icon: Globe },
  { id: "security_settings", labelKey: "navSecuritySettings", groupKey: "navGroupSystem", icon: KeyRound },
  { id: "system_health", labelKey: "navSystemHealth", groupKey: "navGroupSystem", icon: Activity, superAdminOnly: true },
];

export default function App() {
  const [lang, setLang] = useState<LanguageCode>("en");
  const [calendarMode, setCalendarMode] = useState<CalendarMode>("gregorian");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [backendChecking, setBackendChecking] = useState(true);
  const [backendErrorKind, setBackendErrorKind] = useState<
    "backend_offline" | "database_unavailable" | null
  >(null);
  const [lastClientHealthTime, setLastClientHealthTime] = useState<string | null>(null);
  const [lastClientHealthError, setLastClientHealthError] = useState<string | null>(null);
  const [superAdminInitialized, setSuperAdminInitialized] = useState<boolean | null>(null);
  const [publicInfo, setPublicInfo] = useState<PublicSystemInfo | null>(null);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [loginSuccessVisible, setLoginSuccessVisible] = useState(false);
  const [logoutSuccessVisible, setLogoutSuccessVisible] = useState(false);
  const [passwordChangedNoticeVisible, setPasswordChangedNoticeVisible] = useState(false);
  const [activeView, setActiveView] = useState<string>("dashboard");
  const [infoRoute, setInfoRoute] = useState<InfoRoute | null>(() =>
    typeof window !== "undefined" ? parseInfoRoute(window.location.pathname) : null
  );

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({
    navGroupMainDashboard: true,
    navGroupFood: true,
    navGroupInventory: true,
    navGroupSales: true,
    navGroupFinance: true,
    navGroupWorkforce: true,
    navGroupPayroll: true,
    navGroupAdmin: true,
    navGroupSystem: true,
  });

  const [quickSearch, setQuickSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notifications, setNotifications] = useState<Array<{
    id: string;
    category: string;
    severity: string;
    title: string;
    message: string;
    is_read: boolean;
    play_sound: boolean;
    created_at: string;
  }>>([]);
  const seenNotifIdsRef = React.useRef<Set<string>>(new Set());
  const firstNotifLoadRef = React.useRef(true);

  const t = translations[lang];

  const routeUserToLandingView = (user: AuthUser) => {
    if (user.must_change_password) {
      setActiveView(user.is_super_admin ? "super_admin_pin" : "settings");
    } else if (user.is_super_admin) {
      setActiveView("super_admin_dashboard");
    } else if (user.permissions.includes("owner.dashboard.view")) {
      setActiveView("owner_dashboard");
    } else if (user.permissions.includes("pos.sales.create")) {
      setActiveView("pos_terminal");
    } else if (
      user.permissions.includes("employees.create") ||
      user.permissions.includes("attendance.manage")
    ) {
      setActiveView("employees");
    } else if (
      user.permissions.includes("inventory.receive") ||
      user.permissions.includes("inventory.adjust")
    ) {
      setActiveView("inventory_overview");
    } else if (user.permissions.includes("purchases.create")) {
      setActiveView("purchase_orders");
    } else if (
      user.permissions.includes("recipes.view") ||
      user.permissions.includes("food_safety.manage")
    ) {
      setActiveView("kitchen_dashboard");
    } else {
      setActiveView("dashboard");
    }
  };

  const checkBackend = async (attemptRestore = false) => {
    setBackendChecking(true);
    try {
      const h = await apiRequest<HealthResponse>("/health", {}, false);
      setHealth(h);
      setBackendErrorKind(null);
      setLastClientHealthTime(new Date().toISOString());
      setLastClientHealthError(null);

      if (typeof h.super_admin_initialized === "boolean") {
        setSuperAdminInitialized(h.super_admin_initialized);
      } else {
        try {
          const bs = await apiRequest<{ super_admin_initialized: boolean }>("/auth/bootstrap-status", {}, false);
          setSuperAdminInitialized(bs.super_admin_initialized);
        } catch {
          setSuperAdminInitialized(null);
        }
      }

      try {
        const pInfo = await fetchPublicSystemInfo();
        setPublicInfo(pInfo);
      } catch {
        // non-blocking public metadata fetch
      }

      if (attemptRestore) {
        const restoredUser = await restoreSessionRequest();
        if (restoredUser) {
          setCurrentUser(restoredUser);
          routeUserToLandingView(restoredUser);
        }
      }
    } catch (err) {
      setHealth(null);
      setSuperAdminInitialized(null);
      if (err instanceof ApiError && err.isDatabaseError) {
        setBackendErrorKind("database_unavailable");
        setLastClientHealthError("Database service unavailable");
      } else {
        setBackendErrorKind("backend_offline");
        setLastClientHealthError("Connection unavailable");
      }
    } finally {
      setBackendChecking(false);
    }
  };

  useEffect(() => {
    void checkBackend(true);
  }, []);

  useEffect(() => {
    if (!currentUser) {
      setNotifications([]);
      seenNotifIdsRef.current.clear();
      firstNotifLoadRef.current = true;
      return;
    }

    let cancelled = false;
    const fetchNotifications = async () => {
      try {
        const list = await apiRequest<typeof notifications>("/notifications");
        if (cancelled || !Array.isArray(list)) return;
        setNotifications(list);

        if (firstNotifLoadRef.current) {
          for (const n of list) seenNotifIdsRef.current.add(n.id);
          firstNotifLoadRef.current = false;
          return;
        }

        const fresh = list.filter((n) => !seenNotifIdsRef.current.has(n.id));
        for (const n of fresh) seenNotifIdsRef.current.add(n.id);
        const loud = fresh.find((n) => !n.is_read && n.play_sound);
        if (loud) {
          const sev = (loud.severity === "low" || loud.severity === "medium" || loud.severity === "high" || loud.severity === "critical")
            ? loud.severity
            : "high";
          void playAlertTone(sev, sev === "critical" ? "urgent" : "chime");
          showBrowserAlertNotification(loud.title, loud.message);
        }
      } catch {
        // non-blocking notification refresh
      }
    };

    void fetchNotifications();
    const timer = window.setInterval(() => void fetchNotifications(), 18000);

    // Unlock audio engine softly on first user gesture
    const handleUnlock = () => {
      void unlockAudioEngine();
    };
    window.addEventListener("pointerdown", handleUnlock, { once: true });

    // Authenticated SSE stream when user has owner.dashboard.view
    const abortCtrl = new AbortController();
    const token = getAccessToken();
    if (token && (currentUser.is_super_admin || currentUser.permissions.includes("owner.dashboard.view"))) {
      void (async () => {
        try {
          const res = await fetch("/api/v1/owner/events/stream", {
            headers: { Authorization: `Bearer ${token}` },
            signal: abortCtrl.signal,
          });
          if (!res.ok || !res.body) return;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          while (!cancelled) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            if (chunk.includes("data:")) {
              void fetchNotifications();
            }
          }
        } catch {
          // ignore aborted SSE on logout/unmount
        }
      })();
    }

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      abortCtrl.abort();
      window.removeEventListener("pointerdown", handleUnlock);
    };
  }, [currentUser?.id]);

  useEffect(() => {
    if (!loginSuccessVisible) return;
    const timer = window.setTimeout(() => setLoginSuccessVisible(false), 3000);
    return () => window.clearTimeout(timer);
  }, [loginSuccessVisible]);

  useEffect(() => {
    if (!logoutSuccessVisible) return;
    const timer = window.setTimeout(() => setLogoutSuccessVisible(false), 3500);
    return () => window.clearTimeout(timer);
  }, [logoutSuccessVisible]);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseInfoRoute(window.location.pathname);
      setInfoRoute(parsed);
      if (!currentUser && !parsed) {
        setActiveView("dashboard");
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [currentUser]);

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      !currentUser &&
      !infoRoute &&
      !backendChecking &&
      isSetupPath(window.location.pathname) &&
      superAdminInitialized !== false
    ) {
      window.history.replaceState(null, "", "/");
    }
  }, [currentUser, infoRoute, backendChecking, superAdminInitialized]);

  const navigateInfoRoute = (route: InfoRoute) => {
    if (typeof window !== "undefined") {
      window.history.pushState({ infoRoute: route }, "", route);
    }
    setInfoRoute(route);
    setMobileMenuOpen(false);
    setProfileMenuOpen(false);
  };

  const clearInfoRoute = () => {
    if (typeof window !== "undefined") {
      window.history.pushState({}, "", "/");
    }
    setInfoRoute(null);
  };

  const navigateView = (viewId: string) => {
    if (currentUser?.must_change_password) {
      setActiveView(currentUser.is_super_admin ? "super_admin_pin" : "settings");
      setMobileMenuOpen(false);
      return;
    }
    clearInfoRoute();
    setActiveView(viewId);
    const matched = NAV_ITEMS.find((i) => i.id === viewId);
    if (matched) {
      setExpandedGroups((prev) => ({ ...prev, [matched.groupKey]: true }));
    }
    setMobileMenuOpen(false);
    setProfileMenuOpen(false);
    setSearchFocused(false);
  };

  const completeAuthenticatedLogin = (data: LoginSuccessResponse) => {
    setLogoutSuccessVisible(false);
    setPasswordChangedNoticeVisible(false);
    setShowLogoutConfirm(false);
    setCurrentUser(data.user);
    setLoginSuccessVisible(true);
    clearInfoRoute();
    void checkBackend(false);
    routeUserToLandingView(data.user);
  };

  const handleLogin = async (
    username: string,
    password: string,
    portal: "staff" | "super_admin"
  ): Promise<MfaChallengeResponse | void> => {
    const res = await loginRequest(username, password, portal);
    if ("mfa_required" in res && res.mfa_required) {
      return res;
    }
    if ("access_token" in res) {
      completeAuthenticatedLogin(res);
    }
  };

  const openLogoutConfirmation = () => {
    setProfileMenuOpen(false);
    setMobileMenuOpen(false);
    setShowLogoutConfirm(true);
  };

  const confirmLogout = async () => {
    // Wait for real backend session revocation before clearing state or showing success
    await logoutRequest();
    setLoginSuccessVisible(false);
    setShowLogoutConfirm(false);
    setCurrentUser(null);
    setActiveView("dashboard");
    setProfileMenuOpen(false);
    setMobileMenuOpen(false);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", "/");
    }
    setInfoRoute(null);
    setLogoutSuccessVisible(true);
  };

  const handlePasswordChanged = () => {
    setSessionTokens(null, null);
    setShowLogoutConfirm(false);
    setLoginSuccessVisible(false);
    setLogoutSuccessVisible(false);
    setPasswordChangedNoticeVisible(true);
    setCurrentUser(null);
    setActiveView("dashboard");
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", "/");
    }
    setInfoRoute(null);
  };

  const visibleNav = useMemo(() => {
    if (!currentUser) return [];
    return NAV_ITEMS.filter((item) => {
      if (currentUser.must_change_password) {
        return item.id === (currentUser.is_super_admin ? "super_admin_pin" : "settings");
      }
      if (item.generalManagerOnly) return currentUser.role_name === "General Manager";
      if (item.superAdminOnly) return currentUser.is_super_admin;
      return !item.permission || currentUser.is_super_admin || currentUser.permissions.includes(item.permission);
    });
  }, [currentUser]);

  const groupedNav = useMemo(() => {
    return visibleNav.reduce<Record<string, NavItem[]>>((acc, item) => {
      if (!acc[item.groupKey]) acc[item.groupKey] = [];
      acc[item.groupKey].push(item);
      return acc;
    }, {});
  }, [visibleNav]);

  const searchResults = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    if (!q) return [];
    return visibleNav
      .filter((item) => (t[item.labelKey] || "").toLowerCase().includes(q) || (t[item.groupKey] || "").toLowerCase().includes(q))
      .slice(0, 8);
  }, [quickSearch, visibleNav, t]);

  // Public Info Routes (when unauthenticated)
  if (!currentUser && infoRoute) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col justify-between">
        <header className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            {publicInfo?.logo_url ? (
              <img
                src={publicInfo.logo_url}
                alt={t.appShort}
                referrerPolicy="no-referrer"
                className="w-7 h-7 rounded-md object-contain"
              />
            ) : (
              <ShieldCheck className="w-5 h-5 text-[#0F294A]" />
            )}
            <span className="text-sm font-bold text-[#0F294A]">{t.appName}</span>
          </div>
          <button
            onClick={clearInfoRoute}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#0F294A] rounded-lg"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            {t.signIn}
          </button>
        </header>
        <main className="flex-1 p-6 lg:p-8 w-full">
          {infoRoute === "/about" && (
            <AboutPageView lang={lang} publicInfo={publicInfo} onBack={clearInfoRoute} />
          )}
          {infoRoute === "/design-information" && (
            <DesignInfoPageView lang={lang} publicInfo={publicInfo} onBack={clearInfoRoute} />
          )}
          {infoRoute === "/license-information" && (
            <LicenseInfoPageView
              lang={lang}
              currentUser={null}
              publicInfo={publicInfo}
              onUpdated={checkBackend}
              onBack={clearInfoRoute}
            />
          )}
        </main>
        <AppFooter lang={lang} publicInfo={publicInfo} onNavigateRoute={navigateInfoRoute} />
      </div>
    );
  }

  if (!currentUser) {
    const wantsSetupRoute = superAdminInitialized === false;
    return (
      <LoginView
        lang={lang}
        onChangeLang={setLang}
        health={health}
        backendChecking={backendChecking}
        backendErrorKind={backendErrorKind}
        superAdminInitialized={superAdminInitialized}
        publicInfo={publicInfo}
        onRetryHealth={() => checkBackend(false)}
        onLogin={handleLogin}
        onMfaAuthenticated={completeAuthenticatedLogin}
        initialMode={wantsSetupRoute ? "setup" : "signin"}
        onOpenInfoRoute={navigateInfoRoute}
        logoutSuccessMessage={
          logoutSuccessVisible
            ? t.loggedOutSuccessfully
            : passwordChangedNoticeVisible
            ? t.passwordChangedSuccess
            : null
        }
        onDismissLogoutSuccess={() => {
          setLogoutSuccessVisible(false);
          setPasswordChangedNoticeVisible(false);
        }}
      />
    );
  }

  if (showLogoutConfirm) {
    return (
      <LogoutView
        lang={lang}
        onChangeLang={setLang}
        currentUser={currentUser}
        publicInfo={publicInfo}
        onConfirmLogout={confirmLogout}
        onCancel={() => setShowLogoutConfirm(false)}
        onOpenInfoRoute={(route) => {
          setShowLogoutConfirm(false);
          navigateInfoRoute(route);
        }}
      />
    );
  }

  const activeItem = visibleNav.find((i) => i.id === activeView) || visibleNav[0] || NAV_ITEMS[0];
  const notificationNavTarget = visibleNav.find((i) => i.id === "security_alerts")
    ? "security_alerts"
    : visibleNav.find((i) => i.id === "sms_monitoring")
    ? "sms_monitoring"
    : null;

  const toggleGroup = (groupKey: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  };

  const renderContent = () => {
    if (infoRoute === "/about") {
      return <AboutPageView lang={lang} publicInfo={publicInfo} onBack={clearInfoRoute} />;
    }
    if (infoRoute === "/design-information") {
      return <DesignInfoPageView lang={lang} publicInfo={publicInfo} onBack={clearInfoRoute} />;
    }
    if (infoRoute === "/license-information") {
      return (
        <LicenseInfoPageView
          lang={lang}
          currentUser={currentUser}
          publicInfo={publicInfo}
          onUpdated={checkBackend}
          onBack={clearInfoRoute}
        />
      );
    }

    if (currentUser.must_change_password) {
      return currentUser.is_super_admin ? (
        <SuperAdminPinChangeView
          lang={lang}
          currentUser={currentUser}
          onPasswordChanged={handlePasswordChanged}
        />
      ) : (
        <SystemSettingsView
          lang={lang}
          onChangeLang={setLang}
          calendarMode={calendarMode}
          onChangeCalendar={setCalendarMode}
          currentUser={currentUser}
          onPasswordChanged={handlePasswordChanged}
          onOpenLogout={openLogoutConfirmation}
        />
      );
    }

    switch (activeView) {
      case "super_admin_dashboard":
        return <SuperAdminDashboardView lang={lang} currentUser={currentUser} onNavigate={navigateView} />;
      case "super_admin_pin":
        return (
          <SuperAdminPinChangeView
            lang={lang}
            currentUser={currentUser}
            onPasswordChanged={handlePasswordChanged}
            onCurrentSessionRevoked={() => {
              setSessionTokens(null, null);
              setLoginSuccessVisible(false);
              setShowLogoutConfirm(false);
              setCurrentUser(null);
              setActiveView("dashboard");
              if (typeof window !== "undefined") {
                window.history.replaceState(null, "", "/");
              }
              setInfoRoute(null);
              setLogoutSuccessVisible(true);
            }}
            onCancel={() => navigateView("super_admin_dashboard")}
          />
        );
      case "super_admin_invitations":
        return <SuperAdminInvitationsAndRecoveryView lang={lang} currentUser={currentUser} />;
      case "system_health":
        return (
          <SystemHealthDiagnosticsView
            lang={lang}
            currentUser={currentUser}
            lastClientHealthTime={lastClientHealthTime}
            lastClientHealthError={lastClientHealthError}
          />
        );
      case "security_policies":
        return <SecurityPoliciesView lang={lang} currentUser={currentUser} />;
      case "owner_dashboard":
      case "income":
      case "financial_reports":
      case "sales_analytics":
        return <OwnerDashboardView lang={lang} calendarMode={calendarMode} onNavigate={navigateView} />;
      case "pos_terminal":
      case "sales_history":
      case "receipts_refunds":
        return <PosTerminalView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "customers":
        return (
          <ComingSoonView
            lang={lang}
            title={t.navCustomers}
            onBack={() => navigateView(visibleNav[0]?.id || "dashboard")}
          />
        );
      case "expenses":
      case "shifts_cash":
        return <ShiftsAndCashView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "duplicate_revenue":
        return <DuplicateRevenueView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "security_alerts":
        return <SecurityAlertsView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "sms_monitoring":
        return <SmsMonitoringView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "dashboard":
        return <DashboardView lang={lang} calendarMode={calendarMode} onNavigate={navigateView} />;
      case "organization":
        return (
          <OrganizationProfileView
            lang={lang}
            calendarMode={calendarMode}
            currentUser={currentUser}
            onUpdated={checkBackend}
          />
        );
      case "users":
        return <UserManagementView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "roles":
        return <RolesPermissionsView lang={lang} currentUser={currentUser} />;

      // Food Management
      case "food_meals":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="all" viewTitle={t.navFoodMeals} />;
      case "breakfast":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="breakfast" viewTitle={t.navBreakfast} />;
      case "lunch":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="lunch_dinner" viewTitle={t.navLunch} />;
      case "dinner":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="lunch_dinner" viewTitle={t.navDinner} />;
      case "ethiopian_traditional":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="lunch_dinner" initialSearch="Traditional" viewTitle={t.navEthiopianTraditional} />;
      case "meat_meals":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="lunch_dinner" initialSearch="Meat" viewTitle={t.navMeatMeals} />;
      case "vegetarian_meals":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="all" initialVegOnly={true} viewTitle={t.navVegetarianMeals} />;
      case "food_safety":
        return <FoodSafetyView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "customer_menu":
        return <CustomerMenuView lang={lang} />;

      // Drink Management
      case "drinks_beverages":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="beverage" viewTitle={t.navDrinksBeverages} />;
      case "bottled_water":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="beverage" initialSearch="Water" viewTitle={t.navBottledWater} />;
      case "soft_drinks":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="beverage" initialSearch="Soft" viewTitle={t.navSoftDrinks} />;
      case "fresh_juice":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="beverage" initialSearch="Juice" viewTitle={t.navFreshJuice} />;
      case "milk_dairy":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="beverage" initialSearch="Milk" viewTitle={t.navMilkDairy} />;

      // Coffee Management
      case "coffee":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="coffee_tea" initialSearch="Coffee" viewTitle={t.navCoffee} />;
      case "ethiopian_coffee":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="coffee_tea" initialSearch="Ethiopian Coffee" viewTitle={t.navEthiopianCoffee} />;
      case "macchiato":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="coffee_tea" initialSearch="Macchiato" viewTitle={t.navMacchiato} />;
      case "espresso":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="coffee_tea" initialSearch="Espresso" viewTitle={t.navEspresso} />;
      case "cappuccino":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="coffee_tea" initialSearch="Cappuccino" viewTitle={t.navCappuccino} />;

      // Tea & Hot Drinks
      case "tea":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="coffee_tea" initialSearch="Tea" viewTitle={t.navTea} />;
      case "ethiopian_tea":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="coffee_tea" initialSearch="Ethiopian Tea" viewTitle={t.navEthiopianTea} />;
      case "black_tea":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="coffee_tea" initialSearch="Black Tea" viewTitle={t.navBlackTea} />;
      case "herbal_tea":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="coffee_tea" initialSearch="Herbal" viewTitle={t.navHerbalTea} />;
      case "other_hot_drinks":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="coffee_tea" viewTitle={t.navOtherHotDrinks} />;

      // Bakery & Snacks
      case "bakery":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="snacks_bakery" initialSearch="Bakery" viewTitle={t.navBakery} />;
      case "bread":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="snacks_bakery" initialSearch="Bread" viewTitle={t.navBread} />;
      case "cakes":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="snacks_bakery" initialSearch="Cake" viewTitle={t.navCakes} />;
      case "snacks":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="snacks_bakery" initialSearch="Snack" viewTitle={t.navSnacks} />;
      case "biscuits":
        return <FoodAndDrinksView lang={lang} currentUser={currentUser} initialSection="snacks_bakery" initialSearch="Biscuit" viewTitle={t.navBiscuits} />;

      // Kitchen & Recipe Management
      case "kitchen_dashboard":
        return <RecipesView lang={lang} currentUser={currentUser} viewTitle={t.navKitchenDashboard} />;
      case "recipes":
        return <RecipesView lang={lang} currentUser={currentUser} viewTitle={t.navRecipes} />;
      case "ingredients":
        return <ProductCatalogView lang={lang} currentUser={currentUser} initialTypeFilter="supply" viewTitle={t.navIngredients} />;
      case "recipe_cost":
        return <RecipesView lang={lang} currentUser={currentUser} viewTitle={t.navRecipeCost} />;

      // Product Management
      case "products":
        return <ProductCatalogView lang={lang} currentUser={currentUser} viewTitle={t.navProducts} />;
      case "barcodes":
        return <ProductCatalogView lang={lang} currentUser={currentUser} viewTitle={t.navBarcodes} />;
      case "categories_units":
      case "units_measure":
        return <CategoriesUnitsView lang={lang} currentUser={currentUser} />;

      // Supplier & Purchasing
      case "suppliers":
        return <SuppliersView lang={lang} currentUser={currentUser} />;
      case "purchase_orders":
        return <PurchaseOrdersView lang={lang} currentUser={currentUser} />;
      case "goods_receiving":
        return <GoodsReceivingView lang={lang} currentUser={currentUser} />;
      case "procurement_matching":
        return <ProcurementMatchingAndRiskView lang={lang} currentUser={currentUser} />;

      // Inventory Management
      case "inventory_overview":
        return <InventoryOverviewView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "inventory_locations":
        return <InventoryLocationsView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "stock_requisitions":
        return <StockRequisitionsView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "stock_transfers":
        return <StockTransfersView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "stock_adjustments":
        return <StockAdjustmentsView lang={lang} calendarMode={calendarMode} currentUser={currentUser} initialMode="adjust" viewTitle={t.navStockAdjustments} />;
      case "wastage_stock":
        return <StockAdjustmentsView lang={lang} calendarMode={calendarMode} currentUser={currentUser} initialMode="adjust" initialAdjType="Damaged Stock" viewTitle={t.navWastageStock} />;
      case "stock_counts":
        return <PhysicalStockCountView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "inventory_security":
        return <InventorySecurityView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "low_stock_alerts":
        return <InventoryReportsView lang={lang} initialReportKey="low-stock" viewTitle={t.navLowStockAlerts} />;
      case "expiry_management":
        return <InventoryReportsView lang={lang} initialReportKey="expiry" viewTitle={t.navExpiryManagement} />;
      case "reports":
        return <InventoryReportsView lang={lang} initialReportKey="inventory-valuation" viewTitle={t.navReports} />;

      case "employees":
        return <EmployeeManagementView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "attendance":
        return <AttendanceManagementView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "shifts":
        return <ShiftManagementView lang={lang} currentUser={currentUser} />;
      case "workforce_ops":
        return <WorkforceExtendedView lang={lang} calendarMode={calendarMode} currentUser={currentUser} />;
      case "payroll":
        return <PayrollManagementView lang={lang} currentUser={currentUser} />;
      case "audit_logs":
        return <AuditLogsView lang={lang} calendarMode={calendarMode} />;
      case "settings":
      case "language_settings":
      case "security_settings":
        return (
          <SystemSettingsView
            lang={lang}
            onChangeLang={setLang}
            calendarMode={calendarMode}
            onChangeCalendar={setCalendarMode}
            currentUser={currentUser}
            onPasswordChanged={handlePasswordChanged}
            onSettingUpdated={checkBackend}
          />
        );
      default:
        return <DashboardView lang={lang} calendarMode={calendarMode} onNavigate={navigateView} />;
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Real Backend Authentication Success Toast (~3s) */}
      {loginSuccessVisible && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-300 shadow-lg text-xs sm:text-sm font-semibold text-[#16A34A]"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 text-[#16A34A]" />
          <span>{t.connectedSuccessfully}</span>
        </div>
      )}
      {/* Mobile Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/50 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Vertical Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 bg-[#0F294A] text-white flex flex-col transition-all duration-200 lg:static ${
          sidebarCollapsed ? "lg:w-[72px]" : "lg:w-64"
        } w-64 ${mobileMenuOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"}`}
      >
        {/* Brand Header */}
        <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 min-h-[60px]">
          <div className="flex items-center gap-2.5 min-w-0">
            {publicInfo?.logo_url ? (
              <img
                src={publicInfo.logo_url}
                alt={t.appShort}
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-lg object-contain bg-white p-0.5 shrink-0"
              />
            ) : (
              <div className="w-8 h-8 rounded-lg bg-[#0D9488] text-white flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4 h-4" />
              </div>
            )}
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <p className="text-xs font-bold tracking-tight text-white truncate">{t.appShort}</p>
                <p className="text-[10px] text-teal-200/80 truncate">Selam Primary Hospital</p>
              </div>
            )}
          </div>
          <button
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden text-slate-300 hover:text-white p-1"
            aria-label="Close sidebar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Vertical Navigation */}
        <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-2">
          {Object.entries(groupedNav).map(([groupKey, items]) => {
            const isExpanded = expandedGroups[groupKey] ?? false;
            return (
              <div key={groupKey} className="space-y-0.5">
                {!sidebarCollapsed ? (
                  <button
                    type="button"
                    onClick={() => toggleGroup(groupKey)}
                    className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-teal-300/90 hover:text-white rounded-md"
                  >
                    <span className="truncate">{t[groupKey]}</span>
                    {isExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-75" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-75" />
                    )}
                  </button>
                ) : (
                  <div className="border-t border-white/10 my-1.5" />
                )}

                {(sidebarCollapsed || isExpanded) &&
                  items.map((item) => {
                    const Icon = item.icon;
                    const active = !infoRoute && activeView === item.id;
                    return (
                      <button
                        key={item.id}
                        title={t[item.labelKey]}
                        onClick={() => navigateView(item.id)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors text-left ${
                          active
                            ? "bg-[#0D9488] text-white shadow-sm"
                            : "text-slate-200 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon className="w-4 h-4 shrink-0" />
                          {!sidebarCollapsed && <span className="truncate">{t[item.labelKey]}</span>}
                        </div>
                        {!sidebarCollapsed && item.comingSoon && (
                          <span className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-white/15 text-teal-200 shrink-0">
                            Soon
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>
            );
          })}
        </nav>

        {/* Bottom Sign Out */}
        <div className="p-2.5 border-t border-white/10">
          <button
            onClick={openLogoutConfirmation}
            title={t.logout}
            className="w-full flex items-center gap-2.5 px-2.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 rounded-lg"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {!sidebarCollapsed && <span>{t.logout}</span>}
          </button>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="bg-white border-b border-slate-200 px-4 lg:px-6 py-3 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <button
              onClick={() => setSidebarCollapsed((c) => !c)}
              className="hidden lg:inline-flex p-1.5 text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100"
              aria-label="Toggle sidebar"
              title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
            </button>
            <div className="text-xs sm:text-sm text-slate-500 truncate">
              <span className="font-semibold text-slate-900">{t.appShort}</span>
              <span className="mx-2">/</span>
              <span>
                {infoRoute === "/about"
                  ? t.footerAbout
                  : infoRoute === "/design-information"
                  ? t.footerDesignInfo
                  : infoRoute === "/license-information"
                  ? t.footerLicenseInfo
                  : t[activeItem.labelKey]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            {/* Quick Navigation Search */}
            <div className="relative hidden md:block">
              <div className="flex items-center gap-2 bg-slate-100 border border-slate-200 rounded-lg px-2.5 py-1.5 w-52 focus-within:bg-white focus-within:border-[#0D9488]">
                <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <input
                  value={quickSearch}
                  onFocus={() => setSearchFocused(true)}
                  onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
                  onChange={(e) => setQuickSearch(e.target.value)}
                  placeholder={t.searchPlaceholder}
                  className="bg-transparent text-xs text-slate-800 w-full focus:outline-none"
                />
              </div>
              {searchFocused && searchResults.length > 0 && (
                <div className="absolute right-0 mt-1.5 w-64 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 z-30">
                  {searchResults.map((res) => (
                    <button
                      key={res.id}
                      type="button"
                      onMouseDown={() => {
                        setQuickSearch("");
                        navigateView(res.id);
                      }}
                      className="w-full px-3.5 py-2 text-left text-xs hover:bg-slate-50 flex items-center justify-between"
                    >
                      <span className="font-medium text-slate-800">{t[res.labelKey]}</span>
                      <span className="text-[10px] text-slate-400">{t[res.groupKey]}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Notification Bell */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  void unlockAudioEngine();
                  setNotificationsOpen((o) => !o);
                }}
                title={t.navSmsMonitoring}
                className="p-2 text-slate-600 hover:text-[#0F294A] hover:bg-slate-100 rounded-lg relative"
              >
                <Bell className="w-4 h-4" />
                {notifications.filter((n) => !n.is_read).length > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#DC2626] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                    {notifications.filter((n) => !n.is_read).length}
                  </span>
                )}
              </button>
              {notificationsOpen && (
                <div className="absolute right-0 mt-1.5 w-80 bg-white border border-slate-200 rounded-xl shadow-lg py-2 z-30 text-xs">
                  <div className="px-3.5 py-2 border-b border-slate-100 flex items-center justify-between">
                    <span className="font-semibold text-slate-900">Recent Alerts ({notifications.filter((n) => !n.is_read).length} unread)</span>
                    {notificationNavTarget && (
                      <button
                        type="button"
                        onClick={() => {
                          setNotificationsOpen(false);
                          navigateView(notificationNavTarget);
                        }}
                        className="text-[11px] font-semibold text-[#0D9488] hover:underline"
                      >
                        Open Center
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                    {notifications.length === 0 ? (
                      <p className="px-3.5 py-4 text-slate-500 text-center">No recent alerts.</p>
                    ) : (
                      notifications.slice(0, 12).map((n) => (
                        <div key={n.id} className={`px-3.5 py-2.5 space-y-1 ${n.is_read ? "opacity-70" : "bg-amber-50/40"}`}>
                          <div className="flex items-start justify-between gap-2">
                            <p className="font-semibold text-slate-900">{n.title}</p>
                            {!n.is_read && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await apiRequest(`/notifications/${n.id}/read`, { method: "POST" });
                                  setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
                                }}
                                className="text-[10px] font-semibold text-[#0D9488] shrink-0 hover:underline"
                              >
                                Mark Read
                              </button>
                            )}
                          </div>
                          <p className="text-slate-600">{n.message}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Language Switcher */}
            <div className="hidden sm:flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                onClick={() => setLang("en")}
                className={`px-2 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                  lang === "en" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
                }`}
              >
                EN
              </button>
              <button
                onClick={() => setLang("am")}
                className={`px-2 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                  lang === "am" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
                }`}
              >
                አማ
              </button>
            </div>

            {/* Calendar Mode Switcher */}
            <div className="hidden xl:flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                onClick={() => setCalendarMode("gregorian")}
                className={`px-2 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                  calendarMode === "gregorian" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
                }`}
              >
                Gregorian
              </button>
              <button
                onClick={() => setCalendarMode("ethiopian")}
                className={`px-2 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                  calendarMode === "ethiopian" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
                }`}
              >
                ዓ.ም
              </button>
            </div>

            {/* User Profile Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setProfileMenuOpen((o) => !o)}
                className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-left"
              >
                <div className="w-7 h-7 rounded-full bg-[#0F294A] text-white text-xs font-bold flex items-center justify-center shrink-0">
                  {currentUser.full_name.slice(0, 1).toUpperCase()}
                </div>
                <div className="hidden sm:block text-left">
                  <p className="text-xs font-semibold text-slate-900 whitespace-nowrap leading-tight">
                    {currentUser.full_name}
                  </p>
                  <p className="text-[10px] text-slate-500 whitespace-nowrap leading-tight">
                    {currentUser.role_name}
                  </p>
                </div>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {profileMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-52 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 z-30 text-xs">
                  <div className="px-3.5 py-2 border-b border-slate-100">
                    <p className="font-semibold text-slate-900">{currentUser.full_name}</p>
                    <p className="text-slate-500">@{currentUser.username}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigateView("settings")}
                    className="w-full px-3.5 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    <span>{t.navSettings}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateView(currentUser.is_super_admin ? "super_admin_pin" : "settings")}
                    className="w-full px-3.5 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>{t.navSuperAdminPin}</span>
                  </button>
                  <div className="border-t border-slate-100 my-1" />
                  <button
                    type="button"
                    onClick={openLogoutConfirmation}
                    className="w-full px-3.5 py-2 text-left text-[#DC2626] hover:bg-red-50 flex items-center gap-2 font-medium"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>{t.logout}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Friendly compact banner ONLY when connection becomes unavailable */}
        {!backendChecking && !health && (
          <div className="bg-amber-50 border-b border-amber-200 px-6 py-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-amber-900">
              <AlertCircle className="w-4 h-4 text-[#D97706] shrink-0" />
              <span>
                {backendErrorKind === "database_unavailable"
                  ? t.databaseUnavailable
                  : t.connectionUnavailable}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                void checkBackend(false);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-[#0F294A] bg-white border border-amber-200 hover:bg-amber-100 rounded-md shrink-0"
            >
              <RefreshCw className="w-3 h-3" />
              {t.retry}
            </button>
          </div>
        )}

        <main className="flex-1 p-5 lg:p-8 max-w-[1440px] w-full mx-auto">
          {currentUser.must_change_password && (
            <div className="mb-6 p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
              <span className="font-semibold">{t.mustChangePasswordTitle}: </span>
              {t.mustChangePasswordDesc}
            </div>
          )}
          {renderContent()}
        </main>

        <AppFooter lang={lang} publicInfo={publicInfo} onNavigateRoute={navigateInfoRoute} />
      </div>
    </div>
  );
}
