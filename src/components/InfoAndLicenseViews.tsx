import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Award,
  CheckCircle2,
  Clock,
  CupSoda,
  HeartHandshake,
  Info,
  Palette,
  RefreshCw,
  ShieldCheck,
  Smile,
  UtensilsCrossed,
} from "lucide-react";
import { apiRequest } from "../services/api";
import {
  AuthUser,
  LicenseConfiguration,
  PublicSystemInfo,
  SystemDiagnostics,
} from "../types/api";
import { LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";

export const AppFooter: React.FC<{
  lang: LanguageCode;
  publicInfo: PublicSystemInfo | null;
  onNavigateRoute: (route: "/about" | "/design-information" | "/license-information") => void;
}> = ({ lang, publicInfo, onNavigateRoute }) => {
  const t = translations[lang];
  const year = new Date().getFullYear();

  const licensedOrg =
    publicInfo?.licensed_organization_name ||
    publicInfo?.organization_name ||
    t.licensedDefaultOrg;

  const commitmentTitle =
    lang === "am"
      ? publicInfo?.commitment_title_am || t.footerCommitmentTitle
      : publicInfo?.commitment_title_en || t.footerCommitmentTitle;

  const commitmentBody =
    lang === "am"
      ? publicInfo?.commitment_body_am || t.footerCommitmentBody
      : publicInfo?.commitment_body_en || t.footerCommitmentBody;

  const highlights = [
    { icon: UtensilsCrossed, label: t.highlightQualityFood },
    { icon: CupSoda, label: t.highlightFreshDrinks },
    { icon: ShieldCheck, label: t.highlightHygienicPrep },
    { icon: HeartHandshake, label: t.highlightCustomerService },
    { icon: Smile, label: t.highlightCustomerSatisfaction },
  ];

  return (
    <footer className="bg-white border-t border-slate-200 text-slate-600">
      <div className="max-w-[1440px] mx-auto px-5 sm:px-6 lg:px-8 py-6">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
          {/* Section 1: License Information & Cafeteria Mark */}
          <div className="md:col-span-4 space-y-2.5">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#0F294A] text-teal-300 flex items-center justify-center shrink-0">
                <UtensilsCrossed className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold tracking-wide text-[#0D9488]">
                  {t.licensedToLabel}:{" "}
                  <span className="text-[#0F294A] font-bold">{licensedOrg}</span>
                </p>
                <p className="text-[11px] text-slate-500 truncate">{t.appName}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs pt-1">
              <button
                type="button"
                onClick={() => onNavigateRoute("/about")}
                className="font-medium text-slate-600 hover:text-[#0D9488] hover:underline transition-colors"
              >
                {t.footerAbout}
              </button>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => onNavigateRoute("/design-information")}
                className="font-medium text-slate-600 hover:text-[#0D9488] hover:underline transition-colors"
              >
                {t.footerDesignInfo}
              </button>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => onNavigateRoute("/license-information")}
                className="font-medium text-slate-600 hover:text-[#0D9488] hover:underline transition-colors"
              >
                {t.footerLicenseInfo}
              </button>
            </div>
          </div>

          {/* Section 2: Quality and Service Commitment */}
          <div className="md:col-span-5 space-y-1.5">
            <h3 className="text-xs font-bold tracking-wide text-[#0F294A]">
              {commitmentTitle}
            </h3>
            <p className="text-xs leading-relaxed text-slate-600">
              {commitmentBody}
            </p>
          </div>

          {/* Section 3: Service Highlights */}
          <div className="md:col-span-3 space-y-2">
            <h3 className="text-xs font-bold tracking-wide text-[#0F294A]">
              {t.footerHighlightsHeading}
            </h3>
            <ul className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-1 gap-1.5 text-xs text-slate-700">
              {highlights.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.label} className="flex items-center gap-2">
                    <Icon className="w-3.5 h-3.5 text-[#0D9488] shrink-0" />
                    <span className="leading-snug">{item.label}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </div>

      {/* Bottom Branding & Dynamic Copyright Bar */}
      <div className="bg-[#0F294A] text-slate-200 px-5 sm:px-6 lg:px-8 py-3">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px]">
          <p className="font-semibold text-white">{t.designedByMitiku}</p>
          <p className="text-slate-200 text-center sm:text-right">
            © {year} {t.footerCopyrightOrg}
          </p>
        </div>
      </div>
    </footer>
  );
};

export const AboutPageView: React.FC<{
  lang: LanguageCode;
  publicInfo: PublicSystemInfo | null;
  onBack: () => void;
}> = ({ lang, publicInfo, onBack }) => {
  const t = translations[lang];
  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="text-xs text-slate-500">
          <span>{t.appShort}</span>
          <span className="mx-2">/</span>
          <span className="font-semibold text-slate-800">{t.footerAbout}</span>
        </div>
        <button
          onClick={onBack}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          {t.backToDashboard}
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#0F294A] text-teal-300 flex items-center justify-center">
            <Info className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">{t.appName}</h1>
            <p className="text-xs text-slate-500">
              {publicInfo?.hospital_name || t.hospitalLocation} · Version {publicInfo?.app_version || "3.1.0"}
            </p>
          </div>
        </div>
        <p className="text-sm text-slate-700 leading-relaxed">
          {lang === "am"
            ? "ሰላም ካፍቴሪያ አስተዳደር ሥርዓት የሆስፒታሉን ካፍቴሪያ የምግብና መጠጥ ሽያጭ፣ የወጥ ቤት አዘገጃጀት፣ የአቅራቢዎችና የግዥ አስተዳደር፣ የክምችት ቁጥጥር፣ የገንዘብ ማመሳከሪያ እና የፋይናንስ ደህንነት ክትትል በአንድ የተቀናጀ ሥርዓት ያስተዳድራል።"
            : "SELAM CAFETERIA MANAGEMENT SYSTEM is an integrated hospital cafeteria operations, POS sales, recipe costing, procurement, FEFO inventory control, cash reconciliation, and financial fraud prevention platform tailored for Selam Primary Hospital."}
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100 text-xs">
          <div>
            <p className="text-slate-400">Currency</p>
            <p className="font-semibold text-slate-800 mt-0.5">Ethiopian Birr (ETB)</p>
          </div>
          <div>
            <p className="text-slate-400">Timezone</p>
            <p className="font-semibold text-slate-800 mt-0.5">Africa/Addis_Ababa</p>
          </div>
          <div>
            <p className="text-slate-400">Languages</p>
            <p className="font-semibold text-slate-800 mt-0.5">English & Amharic (አማርኛ)</p>
          </div>
        </div>
      </div>
    </div>
  );
};

export const DesignInfoPageView: React.FC<{
  lang: LanguageCode;
  publicInfo: PublicSystemInfo | null;
  onBack: () => void;
}> = ({ lang, publicInfo, onBack }) => {
  const t = translations[lang];
  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="text-xs text-slate-500">
          <span>{t.appShort}</span>
          <span className="mx-2">/</span>
          <span className="font-semibold text-slate-800">{t.footerDesignInfo}</span>
        </div>
        <button
          onClick={onBack}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          {t.backToDashboard}
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#0F294A] text-teal-300 flex items-center justify-center">
            <Palette className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">{t.footerDesignInfo}</h1>
            <p className="text-xs text-slate-500">{t.designedByMitiku}</p>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100 text-sm">
          <div className="p-4 bg-slate-50 rounded-lg">
            <p className="text-xs text-slate-500">System Author & Architect</p>
            <p className="font-bold text-slate-900 mt-1">Mitiku Atara</p>
          </div>
          <div className="p-4 bg-slate-50 rounded-lg">
            <p className="text-xs text-slate-500">Application Version</p>
            <p className="font-mono font-bold text-slate-900 mt-1">
              v{publicInfo?.app_version || "3.1.0"}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export const LicenseInfoPageView: React.FC<{
  lang: LanguageCode;
  currentUser: AuthUser | null;
  publicInfo: PublicSystemInfo | null;
  onUpdated: () => void;
  onBack: () => void;
}> = ({ lang, currentUser, publicInfo, onUpdated, onBack }) => {
  const t = translations[lang];
  const [license, setLicense] = useState<LicenseConfiguration | null>(null);
  const [orgName, setOrgName] = useState("");
  const [statusText, setStatusText] = useState("");
  const [notes, setNotes] = useState("");
  const [titleEn, setTitleEn] = useState(t.footerCommitmentTitle);
  const [bodyEn, setBodyEn] = useState(t.footerCommitmentBody);
  const [titleAm, setTitleAm] = useState(translations.am.footerCommitmentTitle);
  const [bodyAm, setBodyAm] = useState(translations.am.footerCommitmentBody);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (currentUser) {
      apiRequest<LicenseConfiguration>("/organization/license")
        .then((res) => {
          setLicense(res);
          setOrgName(res.licensed_organization_name || "");
          setStatusText(res.license_status || "");
          setNotes(res.notes || "");
          if (res.commitment_title_en) setTitleEn(res.commitment_title_en);
          if (res.commitment_body_en) setBodyEn(res.commitment_body_en);
          if (res.commitment_title_am) setTitleAm(res.commitment_title_am);
          if (res.commitment_body_am) setBodyAm(res.commitment_body_am);
        })
        .catch(() => setLicense(null));
    }
  }, [currentUser]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setSaving(true);
    try {
      const updated = await apiRequest<LicenseConfiguration>("/organization/license", {
        method: "PUT",
        body: JSON.stringify({
          licensed_organization_name: orgName || null,
          license_status: statusText || null,
          notes: notes || null,
          commitment_title_en: titleEn || null,
          commitment_body_en: bodyEn || null,
          commitment_title_am: titleAm || null,
          commitment_body_am: bodyAm || null,
        }),
      });
      setLicense(updated);
      setMsg({ type: "ok", text: "License and footer quality message saved." });
      onUpdated();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : t.connectionUnavailable });
    } finally {
      setSaving(false);
    }
  };

  const displayOrg =
    license?.licensed_organization_name ||
    publicInfo?.licensed_organization_name ||
    publicInfo?.organization_name ||
    t.licensedDefaultOrg;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="text-xs text-slate-500">
          <span>{t.appShort}</span>
          <span className="mx-2">/</span>
          <span className="font-semibold text-slate-800">{t.footerLicenseInfo}</span>
        </div>
        <button
          onClick={onBack}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          {t.backToDashboard}
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#0F294A] text-teal-300 flex items-center justify-center">
            <Award className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">{t.footerLicenseInfo}</h1>
            <p className="text-xs text-slate-500">{t.appName}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100 text-sm">
          <div className="p-4 bg-slate-50 rounded-lg">
            <p className="text-xs text-slate-500">{t.licensedToLabel}</p>
            <p className="font-bold text-slate-900 mt-1">{displayOrg}</p>
          </div>
          <div className="p-4 bg-slate-50 rounded-lg">
            <p className="text-xs text-slate-500">License Status</p>
            <p className="font-semibold text-slate-900 mt-1">
              {license?.license_status || publicInfo?.license_status || t.licenseNotConfigured}
            </p>
          </div>
        </div>

        {license?.notes && (
          <div className="p-4 bg-slate-50 rounded-lg text-xs text-slate-700">{license.notes}</div>
        )}
      </div>

      {currentUser?.is_super_admin && (
        <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900">
            Configure License & Footer Quality Commitment (Super Admin Only)
          </h2>
          {msg && (
            <div
              className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
                msg.type === "ok"
                  ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
                  : "bg-red-50 border-red-200 text-[#DC2626]"
              }`}
            >
              {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
              <span>{msg.text}</span>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Licensed Organization Name
              </label>
              <input
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                placeholder="SELAM HOSPITAL CAFETERIA"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">License Status</label>
              <input
                value={statusText}
                onChange={(e) => setStatusText(e.target.value)}
                placeholder="Active"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Notes</label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional licensing notes"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Quality Commitment Heading (English)
              </label>
              <input
                value={titleEn}
                onChange={(e) => setTitleEn(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Quality Commitment Heading (Amharic)
              </label>
              <input
                value={titleAm}
                onChange={(e) => setTitleAm(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Quality Commitment Statement (English)
              </label>
              <textarea
                rows={3}
                value={bodyEn}
                onChange={(e) => setBodyEn(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Quality Commitment Statement (Amharic)
              </label>
              <textarea
                rows={3}
                value={bodyAm}
                onChange={(e) => setBodyAm(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#173b69] rounded-lg disabled:opacity-50"
          >
            {saving ? t.loading : t.saveChanges}
          </button>
        </form>
      )}
    </div>
  );
};

export const ComingSoonView: React.FC<{
  lang: LanguageCode;
  title: string;
  onBack: () => void;
}> = ({ lang, title, onBack }) => {
  const t = translations[lang];
  return (
    <div className="max-w-2xl bg-white border border-slate-200 rounded-xl p-8 space-y-4">
      <div className="flex items-center gap-3">
        <Clock className="w-6 h-6 text-[#0D9488]" />
        <div>
          <h2 className="text-xl font-bold text-slate-900">{title}</h2>
          <p className="text-xs font-semibold uppercase tracking-wide text-[#0D9488] mt-0.5">
            {t.comingSoonBadge}
          </p>
        </div>
      </div>
      <p className="text-sm text-slate-600">
        {lang === "am"
          ? "ይህ ክፍል በሚቀጥለው ምዕራፍ ውስጥ ከዳታቤዝ ጋር ተገናኝቶ ይለቀቃል።"
          : "This module is scheduled for an upcoming release and is intentionally disabled until its database workflow is implemented."}
      </p>
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        {t.backToDashboard}
      </button>
    </div>
  );
};

export const SystemHealthDiagnosticsView: React.FC<{
  lang: LanguageCode;
  currentUser: AuthUser;
  lastClientHealthTime: string | null;
  lastClientHealthError: string | null;
}> = ({ lang, currentUser, lastClientHealthTime, lastClientHealthError }) => {
  const t = translations[lang];
  const [diag, setDiag] = useState<SystemDiagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDiagnostics = async () => {
    if (!currentUser.is_super_admin) {
      setError("Access restricted strictly to the Super Administrator.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setDiag(await apiRequest<SystemDiagnostics>("/health/diagnostics"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t.connectionUnavailable);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDiagnostics();
  }, [currentUser.is_super_admin]);

  if (!currentUser.is_super_admin) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-sm text-[#DC2626]">
        Forbidden: Super Admin privileges are required to view System Health diagnostics.
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navSystemHealth}</h2>
          <p className="text-sm text-slate-500 mt-1">
            Protected Super Admin-only runtime status & database connectivity verification (no secrets exposed).
          </p>
        </div>
        <button
          onClick={loadDiagnostics}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          {t.refresh}
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">{t.loading}</div>
      ) : diag ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs text-slate-500">Application Status</p>
            <p className="text-lg font-bold text-[#16A34A] capitalize mt-1">{diag.application_status}</p>
            <p className="text-xs font-mono text-slate-400 mt-1">API v{diag.api_version}</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs text-slate-500">PostgreSQL Connectivity</p>
            <p
              className={`text-lg font-bold capitalize mt-1 ${
                diag.database_query_verified ? "text-[#16A34A]" : "text-[#DC2626]"
              }`}
            >
              {diag.database_status}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Query verified: {diag.database_query_verified ? "Yes (SELECT 1)" : "No"}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs text-slate-500">Deployment & Environment</p>
            <p className="text-sm font-bold text-slate-900 mt-1">
              {diag.environment} · {diag.deployment_node_mode}
            </p>
            <p className="text-xs font-mono text-slate-500 mt-1">{diag.node_device_id}</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5 sm:col-span-2 lg:col-span-3 space-y-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-800">
              <ShieldCheck className="w-4 h-4 text-[#0D9488]" />
              <span>Health Check Audit Timestamps</span>
            </div>
            <p className="text-slate-600">
              Last Successful Backend Health Check:{" "}
              <span className="font-mono">{diag.last_successful_health_check_utc || lastClientHealthTime || "—"}</span>
            </p>
            <p className="text-slate-600">
              Last Connection Error:{" "}
              <span className="font-mono text-slate-700">
                {diag.last_connection_error || lastClientHealthError || "None recorded"}
              </span>
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
};
