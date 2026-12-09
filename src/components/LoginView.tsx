import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  Users,
} from "lucide-react";
import { HealthResponse, LoginSuccessResponse, MfaChallengeResponse, PublicSystemInfo } from "../types/api";
import { LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";
import {
  ApiError,
  confirmPasswordRecovery,
  isStrictLowercasePassword,
  isWebAuthnSupported,
  loginWithSuperAdminPasskey,
  requestPasswordRecovery,
  STRICT_PASSWORD_ERROR,
  superAdminSetupRequest,
  verifySuperAdminMfaRequest,
} from "../services/api";
import { AppFooter } from "./InfoAndLicenseViews";

interface LoginViewProps {
  lang: LanguageCode;
  onChangeLang: (lang: LanguageCode) => void;
  health: HealthResponse | null;
  backendChecking: boolean;
  backendErrorKind?: "backend_offline" | "database_unavailable" | null;
  superAdminInitialized: boolean | null;
  publicInfo: PublicSystemInfo | null;
  onRetryHealth: () => void | Promise<void>;
  onLogin: (
    username: string,
    password: string,
    portal: "staff" | "super_admin"
  ) => Promise<MfaChallengeResponse | void>;
  onMfaAuthenticated?: (data: LoginSuccessResponse) => void;
  initialMode?: "signin" | "setup";
  onOpenInfoRoute: (route: "/about" | "/design-information" | "/license-information") => void;
  logoutSuccessMessage?: string | null;
  onDismissLogoutSuccess?: () => void;
}

type AuthMode = "signin" | "setup" | "forgot";

function isTechnicalOrUnavailableError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.status === 0 || err.status >= 500) return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  return (
    msg.includes("unable to connect") ||
    msg.includes("unexpected token") ||
    msg.includes("doctype") ||
    msg.includes("failed to fetch") ||
    msg.includes("temporarily unavailable") ||
    msg.includes("econnrefused") ||
    msg.includes("networkerror")
  );
}

export const LoginView: React.FC<LoginViewProps> = ({
  lang,
  onChangeLang,
  health,
  backendChecking,
  backendErrorKind,
  superAdminInitialized,
  publicInfo,
  onRetryHealth,
  onLogin,
  onMfaAuthenticated,
  initialMode = "signin",
  onOpenInfoRoute,
  logoutSuccessMessage,
  onDismissLogoutSuccess,
}) => {
  const t = translations[lang];
  const [mode, setMode] = useState<AuthMode>("signin");
  const [portal, setPortal] = useState<"staff" | "super_admin">("staff");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // Stage 1 First Super Admin Setup / Authorized Recovery fields
  const [fullName, setFullName] = useState("");
  const [setupEmail, setSetupEmail] = useState("");
  const [setupPhone, setSetupPhone] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [recoveryReason, setRecoveryReason] = useState("");
  const [recoveryStep, setRecoveryStep] = useState<"request" | "confirm">("request");

  // Super Admin MFA Challenge State
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeResponse | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [useBackupCode, setUseBackupCode] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [passkeySubmitting, setPasskeySubmitting] = useState(false);
  const submittingRef = useRef(false);
  const setupCompletedRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const webAuthnSupported = isWebAuthnSupported();

  const backendUnavailable = !backendChecking && !health;
  // CASE A: Backend verified online AND no Super Admin exists
  const canShowFirstAdminButton = Boolean(health) && superAdminInitialized === false;
  // CASE B/C/E: Backend verified online AND Super Admin already exists
  const superAdminExists = Boolean(health) && superAdminInitialized === true;

  // Automatic switching:
  // CASE A: No Super Admin exists -> automatically display dedicated Initial Super Admin Registration
  // CASE B/C/E: Super Admin exists or backend unavailable -> never open public signup
  useEffect(() => {
    if (!health || superAdminInitialized !== false) {
      if (superAdminInitialized === true) {
        setupCompletedRef.current = false;
      }
      if (mode === "setup") {
        setMode("signin");
      }
      return;
    }
    if (!setupCompletedRef.current && (initialMode === "setup" || superAdminInitialized === false)) {
      setMode("setup");
    }
  }, [health, superAdminInitialized, initialMode]);

  const resetMessages = () => {
    setError(null);
    setSuccessMsg(null);
    onDismissLogoutSuccess?.();
  };

  const handlePasskeySignIn = async () => {
    if (submittingRef.current) return;
    resetMessages();
    const cleanedUsername = username.trim().toLowerCase();
    if (!cleanedUsername || /\s/.test(cleanedUsername)) {
      setError(t.passkeyUsernameRequired);
      return;
    }
    if (!webAuthnSupported) {
      setError(t.passkeyUnsupportedHint);
      return;
    }
    submittingRef.current = true;
    setPasskeySubmitting(true);
    try {
      const authData = await loginWithSuperAdminPasskey(cleanedUsername);
      onMfaAuthenticated?.(authData);
    } catch (err) {
      if (err instanceof ApiError && err.isDatabaseError) {
        setError(t.databaseUnavailable);
      } else if (isTechnicalOrUnavailableError(err)) {
        setError(t.signInUnavailable);
      } else if (err instanceof Error && err.message) {
        setError(err.message);
      } else {
        setError(t.signInUnavailable);
      }
    } finally {
      submittingRef.current = false;
      setPasskeySubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    resetMessages();

    if (mode === "signin" && mfaChallenge) {
      const cleanedCode = mfaCode.trim();
      if (!cleanedCode) {
        setError(
          useBackupCode
            ? "Enter one of your single-use backup codes."
            : "Enter the 6-digit code from your authenticator app."
        );
        return;
      }
      submittingRef.current = true;
      setSubmitting(true);
      try {
        const authData = await verifySuperAdminMfaRequest(
          mfaChallenge.mfa_challenge_token,
          cleanedCode,
          useBackupCode
        );
        setMfaChallenge(null);
        setMfaCode("");
        setUseBackupCode(false);
        onMfaAuthenticated?.(authData);
      } catch (err) {
        if (err instanceof ApiError && err.isDatabaseError) {
          setError(t.databaseUnavailable);
        } else if (isTechnicalOrUnavailableError(err)) {
          setError(t.signInUnavailable);
        } else if (err instanceof Error && err.message) {
          setError(err.message);
        } else {
          setError("Invalid authentication code.");
        }
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    if (mode === "setup") {
      if (!canShowFirstAdminButton) {
        setMode("signin");
        setError(t.connectionUnavailable);
        return;
      }
      if (!fullName.trim() || !username.trim()) {
        setError(lang === "am" ? "ሙሉ ስም እና የተጠቃሚ ስም ያስፈልጋሉ።" : "Full name and username are required.");
        return;
      }
      const cleanedSetupEmail = setupEmail.trim().toLowerCase();
      if (cleanedSetupEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanedSetupEmail)) {
        setError(lang === "am" ? "እባክዎ ትክክለኛ የኢሜይል አድራሻ ያስገቡ።" : "Please enter a valid email address.");
        return;
      }
      if (!isStrictLowercasePassword(password)) {
        setError(STRICT_PASSWORD_ERROR);
        return;
      }
      if (password !== confirmPassword) {
        setError(lang === "am" ? "የይለፍ ቃሉ እና ማረጋገጫው አይመሳሰሉም።" : "Passwords do not match.");
        return;
      }
      submittingRef.current = true;
      setSubmitting(true);
      try {
        await superAdminSetupRequest({
          full_name: fullName.trim(),
          username: username.trim().toLowerCase(),
          email: cleanedSetupEmail || null,
          phone_number: setupPhone.trim() || null,
          password,
          confirm_password: confirmPassword,
        });
        setupCompletedRef.current = true;
        setFullName("");
        setSetupEmail("");
        setSetupPhone("");
        setPassword("");
        setConfirmPassword("");
        setPortal("super_admin");
        setMode("signin");
        setSuccessMsg(t.firstSuperAdminCreated);
        await onRetryHealth();
      } catch (err) {
        if (err instanceof ApiError && err.isDatabaseError) {
          setError(t.databaseUnavailable);
        } else if (isTechnicalOrUnavailableError(err)) {
          setError(t.connectionUnavailable);
        } else if (err instanceof ApiError && err.status === 409) {
          setError(t.duplicateUsername);
        } else if (err instanceof Error && err.message) {
          setError(err.message);
        } else {
          setError(t.connectionUnavailable);
        }
        onRetryHealth();
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    if (mode === "forgot") {
      const cleanedUser = username.trim();
      if (!cleanedUser) {
        setError(lang === "am" ? "የተጠቃሚ ስም ያስገቡ።" : "Username is required.");
        return;
      }
      if (/\s/.test(cleanedUser)) {
        setError(
          lang === "am"
            ? "የተጠቃሚ ስም ክፍተት (Space) ሊኖረው አይችልም። እባክዎ ያለ ክፍተት ያስገቡ።"
            : "Username cannot contain spaces. Enter your single-word lowercase username without spaces."
        );
        return;
      }
      if (recoveryStep === "confirm") {
        if (!recoveryCode.trim()) {
          setError(
            lang === "am"
              ? "የተፈቀደ የመልሶ ማግኛ ኮድ (REC-...) ያስገቡ።"
              : "Authorized recovery code (REC-...) is required."
          );
          return;
        }
        if (!password) {
          setError(lang === "am" ? "አዲስ የይለፍ ቃል ያስገቡ።" : "New password is required.");
          return;
        }
        if (!isStrictLowercasePassword(password)) {
          setError(STRICT_PASSWORD_ERROR);
          return;
        }
        if (password !== confirmPassword) {
          setError(lang === "am" ? "አዲሱ የይለፍ ቃል አይመሳሰልም።" : "New password and confirmation do not match.");
          return;
        }
      }
      submittingRef.current = true;
      setSubmitting(true);
      try {
        if (recoveryStep === "request") {
          const res = await requestPasswordRecovery({
            username: cleanedUser.toLowerCase(),
            reason: recoveryReason.trim() || undefined,
          });
          setSuccessMsg(res.message);
          setRecoveryStep("confirm");
        } else {
          const res = await confirmPasswordRecovery({
            username: cleanedUser.toLowerCase(),
            recovery_code: recoveryCode.trim(),
            new_password: password,
            confirm_password: confirmPassword,
          });
          setSuccessMsg(res.message);
          setPassword("");
          setConfirmPassword("");
          setRecoveryCode("");
          setUsername(cleanedUser.toLowerCase());
          setMode("signin");
        }
      } catch (err) {
        setError(
          isTechnicalOrUnavailableError(err)
            ? t.connectionUnavailable
            : err instanceof Error
            ? err.message
            : t.connectionUnavailable
        );
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    // Standard Sign In
    const cleanedLoginUsername = username.trim();
    if (!cleanedLoginUsername || !password) {
      setError(
        lang === "am"
          ? "የተጠቃሚ ስም እና የይለፍ ቃል ያስፈልጋሉ።"
          : "Username and password are required."
      );
      return;
    }
    if (/\s/.test(cleanedLoginUsername)) {
      setError(
        lang === "am"
          ? "የተጠቃሚ ስም ክፍተት (Space) ሊኖረው አይችልም። እባክዎ ያለ ክፍተት ያስገቡ።"
          : "Username cannot contain spaces. Remove spaces between words and enter your lowercase username."
      );
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const loginRes = await onLogin(cleanedLoginUsername.toLowerCase(), password, portal);
      if (loginRes && "mfa_required" in loginRes && loginRes.mfa_required) {
        setMfaChallenge(loginRes);
        setMfaCode("");
        setUseBackupCode(false);
        setPassword("");
      }
    } catch (err) {
      if (err instanceof ApiError && err.isDatabaseError) {
        setError(t.databaseUnavailable);
      } else if (isTechnicalOrUnavailableError(err)) {
        setError(t.signInUnavailable);
      } else if (err instanceof ApiError && err.status === 401) {
        setError(
          lang === "am"
            ? "የተሳሳተ የተጠቃሚ ስም ወይም የይለፍ ቃል።"
            : "Invalid username or password."
        );
      } else if (err instanceof Error && err.message) {
        setError(err.message);
      } else {
        setError(t.signInUnavailable);
      }
      if (!health) {
        onRetryHealth();
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const orgSubtitle = publicInfo?.organization_name || t.hospitalLocation;

  return (
    <div className="min-h-screen bg-[#F2F3F5] flex flex-col justify-between">
      <div className="flex-1 flex flex-col justify-center p-4 sm:p-6">
        {/* Top Compact Bar: Language Toggle */}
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

        {/* Centered Compact Authentication Card */}
        <div className="w-full max-w-md mx-auto">
          <div className="bg-white border border-slate-200/90 rounded-2xl p-6 sm:p-8 shadow-sm">
            {/* Small Organization Logo & System Title */}
            <div className="flex flex-col items-center text-center mb-5 pb-4 border-b border-slate-100">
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
              <p className="text-[11px] text-slate-500 mt-0.5">{orgSubtitle}</p>
              <p className="text-[11px] font-medium text-[#0D9488] mt-1">
                {lang === "am"
                  ? "ሰርቨር: Selam Hospital Cafeteria Server"
                  : "Server: Selam Hospital Cafeteria Server"}
              </p>
            </div>

            {/* Centered Welcome Headline */}
            <div className="text-center mb-5">
              <h1 className="text-xl font-bold text-slate-900">
                {mode === "setup"
                  ? t.setupTitle
                  : mode === "forgot"
                  ? lang === "am"
                    ? "የይለፍ ቃል መልሶ ማግኛ"
                    : "Account Recovery"
                  : t.welcomeBackTitle}
              </h1>
              <p className="text-sm text-slate-600 mt-1">
                {mode === "setup"
                  ? t.setupSubtitle
                  : mode === "forgot"
                  ? lang === "am"
                    ? "የመልሶ ማግኛ ጥያቄ ያስገቡ ወይም በተፈቀደ ኮድ ይቀይሩ።"
                    : "Request recovery authorization or enter your recovery code."
                  : t.welcomeBackSubtitle}
              </p>
            </div>

            {/* CASE C — Backend or Database unavailable: Friendly alert + Retry button (never opens first-admin setup) */}
            {backendUnavailable && (
              <div
                role="alert"
                className="mb-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-center justify-between gap-2.5"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#D97706]" />
                  <span>
                    {backendErrorKind === "database_unavailable"
                      ? t.databaseUnavailable
                      : t.connectionUnavailable}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    resetMessages();
                    onRetryHealth();
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-[#0F294A] bg-white border border-amber-300 hover:bg-amber-100 rounded-md shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  {t.retry}
                </button>
              </div>
            )}

            {/* Unified Staff & Admin vs Super Admin Login Mode Selector */}
            {mode === "signin" && !mfaChallenge && (
              <div className="mb-4 space-y-1.5">
                <div
                  role="tablist"
                  aria-label="Login Portal"
                  className="grid grid-cols-2 gap-1 p-1 bg-[#EBEDF0] rounded-lg"
                >
                  <button
                    type="button"
                    role="tab"
                    id="portal-tab-staff"
                    aria-selected={portal === "staff"}
                    aria-controls="portal-login-panel"
                    onClick={() => {
                      setPortal("staff");
                      resetMessages();
                    }}
                    className={`py-2 px-3 text-xs font-semibold rounded-md transition-colors inline-flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D9488] cursor-pointer ${
                      portal === "staff"
                        ? "bg-[#0F294A] text-white shadow-sm"
                        : "text-slate-600 hover:text-slate-900 hover:bg-white/60"
                    }`}
                  >
                    <Users className="w-3.5 h-3.5 shrink-0" />
                    <span>{t.tabStaffLogin}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="portal-tab-super-admin"
                    aria-selected={portal === "super_admin"}
                    aria-controls="portal-login-panel"
                    onClick={() => {
                      setPortal("super_admin");
                      resetMessages();
                    }}
                    className={`py-2 px-3 text-xs font-semibold rounded-md transition-colors inline-flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D9488] cursor-pointer ${
                      portal === "super_admin"
                        ? "bg-[#0F294A] text-white shadow-sm"
                        : "text-slate-600 hover:text-slate-900 hover:bg-white/60"
                    }`}
                  >
                    <KeyRound className="w-3.5 h-3.5 shrink-0" />
                    <span>{t.tabSuperAdminLogin}</span>
                  </button>
                </div>
                <p className="text-[11px] text-center text-slate-500">
                  {portal === "super_admin" ? t.superAdminPortalHint : t.staffPortalHint}
                </p>
              </div>
            )}

            {logoutSuccessMessage && !error && !successMsg && (
              <div
                role="status"
                className="mb-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-medium text-[#16A34A] flex items-start gap-2"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#16A34A]" />
                <span>{logoutSuccessMessage}</span>
              </div>
            )}

            {successMsg && (
              <div
                role="status"
                className="mb-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-medium text-[#16A34A] flex items-start gap-2"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#16A34A]" />
                <span>{successMsg}</span>
              </div>
            )}

            {error &&
              (!backendUnavailable ||
                (error !== t.signInUnavailable && error !== t.databaseUnavailable)) && (
              <div
                role="alert"
                className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626] flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {mode === "signin" && mfaChallenge ? (
              <form onSubmit={handleSubmit} noValidate className="space-y-4">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
                  <p className="font-semibold text-[#0F294A]">Two-Factor Verification Required</p>
                  <p>
                    {useBackupCode
                      ? `Enter one of your single-use backup codes for @${mfaChallenge.username}.`
                      : `Enter the 6-digit verification code from your authenticator app for @${mfaChallenge.username}.`}
                  </p>
                </div>

                <div>
                  <label htmlFor="auth-mfa-code" className="block text-xs font-medium text-slate-700 mb-1">
                    {useBackupCode ? "Single-Use Backup Code" : "Authenticator Code"}
                  </label>
                  <input
                    id="auth-mfa-code"
                    type="text"
                    inputMode={useBackupCode ? "text" : "numeric"}
                    autoComplete="one-time-code"
                    required
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder={useBackupCode ? "ABCD-1234" : "6-digit code"}
                    className="w-full px-3.5 py-2 text-sm font-mono tracking-wider text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#0F294A] hover:bg-[#0D9488] rounded-lg transition-colors cursor-pointer disabled:bg-slate-400"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                  {submitting ? "Verifying..." : "Verify & Sign In"}
                </button>

                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      resetMessages();
                      setUseBackupCode((v) => !v);
                      setMfaCode("");
                    }}
                    className="text-[#0D9488] font-medium hover:underline"
                  >
                    {useBackupCode ? "Use authenticator app code" : "Use a single-use backup code"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      resetMessages();
                      setMfaChallenge(null);
                      setMfaCode("");
                      setUseBackupCode(false);
                    }}
                    className="text-slate-600 hover:text-slate-900 font-medium"
                  >
                    Back to Sign In
                  </button>
                </div>
              </form>
            ) : (
            <form
              id="portal-login-panel"
              aria-labelledby={
                mode === "signin"
                  ? portal === "super_admin"
                    ? "portal-tab-super-admin"
                    : "portal-tab-staff"
                  : undefined
              }
              onSubmit={handleSubmit}
              noValidate
              className="space-y-3.5"
            >
              {mode === "setup" && (
                <div>
                  <label htmlFor="auth-full-name" className="block text-xs font-medium text-slate-700 mb-1">
                    {lang === "am" ? "ሙሉ ስም" : "Full Name"}
                  </label>
                  <input
                    id="auth-full-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                    placeholder={lang === "am" ? "ሙሉ ስም" : "Full Name"}
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-username" className="block text-xs font-medium text-slate-700 mb-1">
                  {t.username}
                </label>
                <input
                  id="auth-username"
                  type="text"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                  placeholder={lang === "am" ? "የተጠቃሚ ስም ያስገቡ" : "Enter your username"}
                />
                {/\s/.test(username.trim()) && (
                  <p className="text-[11px] text-[#D97706] mt-1">
                    {lang === "am"
                      ? "የተጠቃሚ ስም ክፍተት ሊኖረው አይችልም (ያለ ክፍተት ያስገቡ)።"
                      : "Usernames are single-word without spaces (remove spaces between words)."}
                  </p>
                )}
              </div>

              {mode === "setup" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="auth-setup-email" className="block text-xs font-medium text-slate-700 mb-1">
                      {lang === "am" ? "ኢሜይል አድራሻ" : "Email Address"}
                    </label>
                    <input
                      id="auth-setup-email"
                      type="email"
                      autoComplete="email"
                      value={setupEmail}
                      onChange={(e) => setSetupEmail(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                      placeholder="admin@selamhospital.org"
                    />
                  </div>
                  <div>
                    <label htmlFor="auth-setup-phone" className="block text-xs font-medium text-slate-700 mb-1">
                      {lang === "am" ? "ስልክ ቁጥር" : "Phone Number"}
                    </label>
                    <input
                      id="auth-setup-phone"
                      type="tel"
                      autoComplete="tel"
                      value={setupPhone}
                      onChange={(e) => setSetupPhone(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                      placeholder="+251 9..."
                    />
                  </div>
                </div>
              )}

              {mode === "forgot" && recoveryStep === "request" && (
                <div>
                  <label htmlFor="auth-recovery-reason" className="block text-xs font-medium text-slate-700 mb-1">
                    {lang === "am" ? "ምክንያት (አማራጭ)" : "Reason (Optional)"}
                  </label>
                  <input
                    id="auth-recovery-reason"
                    type="text"
                    value={recoveryReason}
                    onChange={(e) => setRecoveryReason(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                    placeholder="Forgot password"
                  />
                </div>
              )}

              {mode === "forgot" && recoveryStep === "confirm" && (
                <div>
                  <label htmlFor="auth-recovery-code" className="block text-xs font-medium text-slate-700 mb-1">
                    {lang === "am" ? "የመልሶ ማግኛ ኮድ" : "Authorized Recovery Code"}
                  </label>
                  <input
                    id="auth-recovery-code"
                    type="text"
                    required
                    value={recoveryCode}
                    onChange={(e) => setRecoveryCode(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                    placeholder="REC-..."
                  />
                </div>
              )}

              {(mode !== "forgot" || recoveryStep === "confirm") && (
                <div>
                  <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 mb-1">
                    {mode === "forgot"
                      ? lang === "am"
                        ? "አዲስ የይለፍ ቃል"
                        : "New Password"
                      : t.password}
                  </label>
                  <div className="relative">
                    <input
                      id="auth-password"
                      type={showPassword ? "text" : "password"}
                      maxLength={128}
                      autoComplete={mode === "signin" ? "current-password" : "new-password"}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full pl-3.5 pr-10 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                      placeholder="••••••••"
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {(mode === "setup" || mode === "forgot") && (
                    <p className="text-[11px] text-slate-500 mt-1">{t.firstAdminPasswordHint}</p>
                  )}
                </div>
              )}

              {(mode === "setup" || (mode === "forgot" && recoveryStep === "confirm")) && (
                <div>
                  <label htmlFor="auth-confirm-password" className="block text-xs font-medium text-slate-700 mb-1">
                    {t.confirmPassword}
                  </label>
                  <div className="relative">
                    <input
                      id="auth-confirm-password"
                      type={showConfirmPassword ? "text" : "password"}
                      maxLength={128}
                      autoComplete="new-password"
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full pl-3.5 pr-10 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                      placeholder="••••••••"
                    />
                    <button
                      type="button"
                      aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                      onClick={() => setShowConfirmPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                    >
                      {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              {mode === "signin" && (
                <div className="flex items-center justify-between text-xs pt-0.5">
                  <span className="text-[11px] text-slate-500">
                    {lang === "am"
                      ? "ያልተገደበ የመለያ ጊዜ · ራስ-ሰር መቆለፍ የለም"
                      : "Unlimited account validity · No auto-lock"}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      resetMessages();
                      setRecoveryStep("request");
                      setMode("forgot");
                    }}
                    className="font-medium text-[#0D9488] hover:underline"
                  >
                    {t.forgotPassword}
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || passkeySubmitting}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#0F294A] hover:bg-[#0D9488] focus:outline-none focus:ring-2 focus:ring-[#0D9488] focus:ring-offset-2 rounded-lg transition-colors cursor-pointer disabled:bg-slate-400 disabled:text-white disabled:cursor-not-allowed"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : mode === "setup" ? (
                  <UserPlus className="w-4 h-4" />
                ) : (
                  <Lock className="w-4 h-4" />
                )}
                {submitting
                  ? t.signingIn
                  : mode === "setup"
                  ? t.createSuperAdminBtn
                  : mode === "forgot"
                  ? recoveryStep === "request"
                    ? lang === "am"
                      ? "የመልሶ ማግኛ ጥያቄ ላክ"
                      : "Request Recovery"
                    : lang === "am"
                    ? "የይለፍ ቃል ዳግም አስጀምር"
                    : "Reset Password"
                  : t.signIn}
              </button>

              {mode === "signin" && portal === "super_admin" && (
                <div className="pt-2 space-y-2">
                  <div className="relative flex items-center justify-center">
                    <div className="border-t border-slate-200 w-full" />
                    <span className="bg-white px-2.5 text-[11px] text-slate-400 whitespace-nowrap">
                      {t.orUsePasswordless}
                    </span>
                    <div className="border-t border-slate-200 w-full" />
                  </div>
                  <button
                    type="button"
                    disabled={submitting || passkeySubmitting}
                    onClick={() => void handlePasskeySignIn()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-[#0F294A] bg-slate-50 hover:bg-teal-50 border border-slate-300 hover:border-[#0D9488] focus:outline-none focus:ring-2 focus:ring-[#0D9488] focus:ring-offset-2 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {passkeySubmitting ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#0D9488]" />
                    ) : (
                      <Fingerprint className="w-4 h-4 text-[#0D9488]" />
                    )}
                    <span>{passkeySubmitting ? t.passkeySigningIn : t.passkeySignInBtn}</span>
                  </button>
                  {!webAuthnSupported && (
                    <p className="text-[11px] text-slate-500 text-center">{t.passkeyUnsupportedHint}</p>
                  )}
                </div>
              )}

              {/* CASE A — No Super Admin exists (backend confirmed online & setup_open): show exclusive First Super Admin Sign Up button */}
              {mode === "signin" && canShowFirstAdminButton && (
                <div className="pt-2 border-t border-slate-100 space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      resetMessages();
                      setPassword("");
                      setConfirmPassword("");
                      setMode("setup");
                    }}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-[#0F294A] bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg transition-colors cursor-pointer"
                  >
                    <UserPlus className="w-4 h-4 text-[#0D9488]" />
                    {t.createFirstSuperAdminBtn}
                  </button>
                  <p className="text-center text-[11px] text-slate-500">
                    {t.bootstrapNoticeDesc}
                  </p>
                </div>
              )}

              {/* CASE B/C/E — First Super Admin exists: hide Sign Up completely */}
              {mode === "signin" && superAdminExists && (
                <p className="text-center text-[11px] text-slate-500 pt-1">
                  {portal === "super_admin" ? t.superAdminLockedHint : t.contactAdminCreateAccount}
                </p>
              )}

              {mode === "forgot" && (
                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setSuccessMsg(null);
                      setRecoveryStep((s) => (s === "request" ? "confirm" : "request"));
                    }}
                    className="text-[#0D9488] font-medium hover:underline"
                  >
                    {recoveryStep === "request"
                      ? lang === "am"
                        ? "የመልሶ ማግኛ ኮድ አለኝ"
                        : "I already have a recovery code"
                      : lang === "am"
                      ? "አዲስ ጥያቄ ላክ"
                      : "Request a new code"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      resetMessages();
                      setPassword("");
                      setConfirmPassword("");
                      setMode("signin");
                    }}
                    className="text-slate-600 hover:text-slate-900 font-medium ml-auto cursor-pointer"
                  >
                    {lang === "am" ? "ወደ መግቢያ ተመለስ" : "Back to Sign In"}
                  </button>
                </div>
              )}
            </form>
            )}
          </div>
        </div>
      </div>

      {/* Consistent Premium Hospital Cafeteria Footer */}
      <AppFooter lang={lang} publicInfo={publicInfo} onNavigateRoute={onOpenInfoRoute} />
    </div>
  );
};
