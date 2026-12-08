import React, { useRef, useState } from "react";
import { AlertCircle, ArrowLeft, Loader2, LogOut, ShieldCheck } from "lucide-react";
import { AuthUser, PublicSystemInfo } from "../types/api";
import { LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";
import { AppFooter } from "./InfoAndLicenseViews";

interface LogoutViewProps {
  lang: LanguageCode;
  onChangeLang: (lang: LanguageCode) => void;
  currentUser: AuthUser;
  publicInfo: PublicSystemInfo | null;
  onConfirmLogout: () => Promise<void>;
  onCancel: () => void;
  onOpenInfoRoute: (route: "/about" | "/design-information" | "/license-information") => void;
}

export const LogoutView: React.FC<LogoutViewProps> = ({
  lang,
  onChangeLang,
  currentUser,
  publicInfo,
  onConfirmLogout,
  onCancel,
  onOpenInfoRoute,
}) => {
  const t = translations[lang];
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    if (submittingRef.current) return;
    setError(null);
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirmLogout();
    } catch {
      setError(t.logoutFailed);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F2F3F5] flex flex-col justify-between">
      <div className="flex-1 flex flex-col justify-center p-4 sm:p-6">
        {/* Top Compact Language Switcher */}
        <div className="max-w-md w-full mx-auto flex items-center justify-end mb-3">
          <div className="flex items-center gap-1 p-1 bg-[#E5E7EB] border border-slate-300/80 rounded-lg">
            <button
              type="button"
              onClick={() => onChangeLang("en")}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                lang === "en" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-700 hover:text-slate-900"
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => onChangeLang("am")}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                lang === "am" ? "bg-white text-[#0F294A] shadow-sm" : "text-slate-700 hover:text-slate-900"
              }`}
            >
              አማርኛ
            </button>
          </div>
        </div>

        {/* Centered White Logout Confirmation Card */}
        <div className="w-full max-w-md mx-auto">
          <div className="bg-white border border-slate-200/90 rounded-2xl p-6 sm:p-8 shadow-sm">
            {/* Brand Logo + Organization */}
            <div className="flex flex-col items-center text-center mb-5">
              {publicInfo?.logo_url ? (
                <img
                  src={publicInfo.logo_url}
                  alt={t.appName}
                  referrerPolicy="no-referrer"
                  className="w-10 h-10 rounded-xl object-contain border border-slate-200 mb-2.5 bg-white"
                />
              ) : (
                <div className="w-10 h-10 rounded-xl bg-[#0F294A] text-teal-300 flex items-center justify-center mb-2.5">
                  <ShieldCheck className="w-5 h-5" />
                </div>
              )}
              <p className="text-xs font-bold tracking-wider uppercase text-[#0F294A]">
                {t.appName}
              </p>
            </div>

            {/* Professional Logout Icon + Confirmation Heading */}
            <div className="flex flex-col items-center text-center mb-5">
              <div className="w-12 h-12 rounded-full bg-[#EBEDF0] text-[#0F294A] flex items-center justify-center mb-3">
                <LogOut className="w-5 h-5" />
              </div>
              <h1 className="text-xl font-bold text-slate-900">{t.logoutConfirmTitle}</h1>
              <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">{t.logoutConfirmDesc}</p>
            </div>

            {/* Subtle Darker Gray Active Account Summary */}
            <div className="bg-[#EBEDF0] border border-slate-200/80 rounded-xl px-4 py-3 mb-5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 truncate">{currentUser.full_name}</p>
                <p className="text-xs text-slate-600 truncate">
                  @{currentUser.username} · {currentUser.role_name}
                </p>
              </div>
              <div className="w-9 h-9 rounded-full bg-[#0F294A] text-white text-xs font-bold flex items-center justify-center shrink-0">
                {currentUser.full_name.slice(0, 1).toUpperCase()}
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626] flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row gap-2.5">
              <button
                type="button"
                disabled={submitting}
                onClick={onCancel}
                className="w-full sm:flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-700 bg-[#EBEDF0] hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
              >
                <ArrowLeft className="w-4 h-4" />
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirm}
                className="w-full sm:flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#0F294A] hover:bg-[#DC2626] focus:outline-none focus:ring-2 focus:ring-[#0F294A] focus:ring-offset-2 rounded-lg transition-colors cursor-pointer disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <LogOut className="w-4 h-4" />
                )}
                {submitting ? t.signingOut : t.logout}
              </button>
            </div>
          </div>
        </div>
      </div>

      <AppFooter lang={lang} publicInfo={publicInfo} onNavigateRoute={onOpenInfoRoute} />
    </div>
  );
};
