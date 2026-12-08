import React, { useEffect, useState } from "react";
import { Building2, CheckCircle2, Edit3, ImagePlus, AlertCircle } from "lucide-react";
import { apiRequest } from "../services/api";
import { AuthUser, LicenseConfiguration, OrganizationProfile } from "../types/api";
import { CalendarMode, formatDisplayDate, LanguageCode } from "../utils/formatters";
import { translations } from "../i18n/translations";

interface OrganizationProfileViewProps {
  lang: LanguageCode;
  calendarMode: CalendarMode;
  currentUser: AuthUser;
  onUpdated?: () => void;
}

export const OrganizationProfileView: React.FC<OrganizationProfileViewProps> = ({
  lang,
  calendarMode,
  currentUser,
  onUpdated,
}) => {
  const t = translations[lang];
  const canEdit =
    currentUser.is_super_admin || currentUser.permissions.includes("organization.update");

  const [profile, setProfile] = useState<OrganizationProfile | null>(null);
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [selectedLogoFile, setSelectedLogoFile] = useState<File | null>(null);

  const [form, setForm] = useState({
    organization_name: "",
    cafeteria_name: "",
    hospital_name: "",
    address: "",
    city: "",
    region: "",
    country: "Ethiopia",
    phone_number: "",
    alternative_phone: "",
    email: "",
    website: "",
    cafeteria_manager_name: "",
    tin_number: "",
    business_license_number: "",
    opening_hours: "",
    closing_hours: "",
    currency_code: "ETB",
    timezone: "Africa/Addis_Ababa",
    default_language: "English",
    is_active: true,
  });

  const syncFormFromProfile = (p: OrganizationProfile) => {
    setForm({
      organization_name: p.organization_name || "",
      cafeteria_name: p.cafeteria_name || "",
      hospital_name: p.hospital_name || "",
      address: p.address || "",
      city: p.city || "",
      region: p.region || "",
      country: p.country || "Ethiopia",
      phone_number: p.phone_number || "",
      alternative_phone: p.alternative_phone || "",
      email: p.email || "",
      website: p.website || "",
      cafeteria_manager_name: p.cafeteria_manager_name || "",
      tin_number: p.tin_number || "",
      business_license_number: p.business_license_number || "",
      opening_hours: p.opening_hours || "",
      closing_hours: p.closing_hours || "",
      currency_code: p.currency_code || "ETB",
      timezone: p.timezone || "Africa/Addis_Ababa",
      default_language: p.default_language || "English",
      is_active: p.is_active,
    });
  };

  const loadProfile = async () => {
    setLoading(true);
    try {
      const p = await apiRequest<OrganizationProfile>("/organization/profile");
      setProfile(p);
      syncFormFromProfile(p);
    } catch (err) {
      setMessage({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to load organization profile.",
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProfile();
  }, []);

  const handleLogoFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setMessage({ type: "err", text: "Logo must be PNG, JPEG, or WEBP." });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setMessage({ type: "err", text: "Logo file size must not exceed 2 MB." });
      return;
    }
    setMessage(null);
    setSelectedLogoFile(file);
    const reader = new FileReader();
    reader.onload = () => setLogoPreview(String(reader.result));
    reader.readAsDataURL(file);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!form.organization_name.trim() || !form.cafeteria_name.trim() || !form.hospital_name.trim()) {
      setMessage({
        type: "err",
        text: "Organization Name, Cafeteria Name, and Hospital Name are required.",
      });
      return;
    }

    setSaving(true);
    try {
      let updated = await apiRequest<OrganizationProfile>("/organization/profile", {
        method: "PUT",
        body: JSON.stringify({
          ...form,
          email: form.email.trim() || null,
          website: form.website.trim() || null,
          opening_hours: form.opening_hours.trim() || null,
          closing_hours: form.closing_hours.trim() || null,
        }),
      });

      if (selectedLogoFile) {
        const fd = new FormData();
        fd.append("file", selectedLogoFile);
        updated = await apiRequest<OrganizationProfile>("/organization/logo", {
          method: "POST",
          body: fd,
        });
      }

      setProfile(updated);
      syncFormFromProfile(updated);
      setSelectedLogoFile(null);
      setLogoPreview(null);
      setEditing(false);
      setMessage({ type: "ok", text: "Organization profile saved." });
      onUpdated?.();
    } catch (err) {
      setMessage({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to save organization profile.",
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="p-8 text-sm text-slate-500">{t.loading}</div>;
  }

  const displayedLogo = logoPreview || profile?.logo_url || null;

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t.navOrganization}</h2>
          <p className="text-sm text-slate-500 mt-1">
            {profile?.is_configured
              ? `${t.configured} · ${profile.completion_percentage}% complete`
              : `${t.notConfigured} · Enter real hospital & cafeteria identity details`}
          </p>
        </div>

        {canEdit && !editing && (
          <button
            type="button"
            onClick={() => {
              setMessage(null);
              setEditing(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#173b69] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Edit3 className="w-3.5 h-3.5" />
            {t.editOrgProfile}
          </button>
        )}
      </div>

      {message && (
        <div
          className={`p-3.5 rounded-lg border text-sm flex items-center gap-2 ${
            message.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
              : "bg-red-50 border-red-200 text-[#DC2626]"
          }`}
        >
          {message.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{message.text}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
        {/* Logo Upload & Preview */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-5 pb-6 border-b border-slate-200">
          <div className="w-24 h-24 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
            {displayedLogo ? (
              <img
                src={displayedLogo}
                alt="Organization logo"
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain"
              />
            ) : (
              <Building2 className="w-8 h-8 text-slate-300" />
            )}
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-semibold text-slate-900">Organization Logo</p>
            <p className="text-xs text-slate-500">
              PNG, JPEG, or WEBP · Maximum 2 MB · Empty until uploaded by Super Admin
            </p>
            {editing && (
              <label className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-[#0F294A] bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer mt-1">
                <ImagePlus className="w-3.5 h-3.5" />
                Select Logo Image
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleLogoFileChange}
                  className="hidden"
                />
              </label>
            )}
          </div>
        </div>

        {/* Form Fields */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[
            { key: "organization_name", label: "Organization Name *", required: true },
            { key: "cafeteria_name", label: "Cafeteria Name *", required: true },
            { key: "hospital_name", label: "Hospital Name *", required: true },
            { key: "cafeteria_manager_name", label: "Cafeteria Manager" },
            { key: "address", label: "Street / Compound Address" },
            { key: "city", label: "City" },
            { key: "region", label: "Region" },
            { key: "country", label: "Country *", required: true },
            { key: "phone_number", label: "Phone Number" },
            { key: "alternative_phone", label: "Alternative Phone" },
            { key: "email", label: "Email Address", type: "email" },
            { key: "website", label: "Website (https://...)" },
            { key: "tin_number", label: "TIN Number" },
            { key: "business_license_number", label: "Business License Number" },
            { key: "opening_hours", label: "Opening Time (HH:MM)" },
            { key: "closing_hours", label: "Closing Time (HH:MM)" },
            { key: "currency_code", label: "Currency Code" },
            { key: "timezone", label: "Timezone" },
          ].map((f) => (
            <div key={f.key}>
              <label className="block text-xs font-medium text-slate-600 mb-1">{f.label}</label>
              <input
                type={f.type || "text"}
                disabled={!editing}
                required={f.required && editing}
                value={String(form[f.key as keyof typeof form] ?? "")}
                onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                placeholder={editing ? "" : "Unset"}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50 disabled:text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
              />
            </div>
          ))}

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Default Language</label>
            <select
              disabled={!editing}
              value={form.default_language}
              onChange={(e) => setForm({ ...form, default_language: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
            >
              <option value="English">English</option>
              <option value="Amharic">Amharic (አማርኛ)</option>
            </select>
          </div>
        </div>

        {profile && (
          <div className="pt-4 border-t border-slate-100 text-xs text-slate-500 flex flex-wrap gap-4">
            <span>
              Last Updated: {formatDisplayDate(profile.updated_at, calendarMode, lang, true)}
            </span>
            {profile.updated_by_name && <span>Updated By: {profile.updated_by_name}</span>}
          </div>
        )}

        {editing && (
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
            <button
              type="button"
              onClick={() => {
                if (profile) syncFormFromProfile(profile);
                setSelectedLogoFile(null);
                setLogoPreview(null);
                setEditing(false);
              }}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0f766e] rounded-lg disabled:opacity-50"
            >
              {saving ? "Saving..." : t.saveChanges}
            </button>
          </div>
        )}
      </form>

      {currentUser.is_super_admin && (
        <SuperAdminFooterBrandingEditor lang={lang} onSaved={() => onUpdated?.()} />
      )}
    </div>
  );
};

const SuperAdminFooterBrandingEditor: React.FC<{
  lang: LanguageCode;
  onSaved: () => void;
}> = ({ lang, onSaved }) => {
  const t = translations[lang];
  const [licensedName, setLicensedName] = useState("");
  const [titleEn, setTitleEn] = useState(t.footerCommitmentTitle);
  const [bodyEn, setBodyEn] = useState(t.footerCommitmentBody);
  const [titleAm, setTitleAm] = useState(translations.am.footerCommitmentTitle);
  const [bodyAm, setBodyAm] = useState(translations.am.footerCommitmentBody);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    apiRequest<LicenseConfiguration>("/organization/license")
      .then((res) => {
        setLicensedName(res.licensed_organization_name || "");
        if (res.commitment_title_en) setTitleEn(res.commitment_title_en);
        if (res.commitment_body_en) setBodyEn(res.commitment_body_en);
        if (res.commitment_title_am) setTitleAm(res.commitment_title_am);
        if (res.commitment_body_am) setBodyAm(res.commitment_body_am);
      })
      .catch(() => {});
  }, []);

  const handleSaveFooter = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setSaving(true);
    try {
      await apiRequest<LicenseConfiguration>("/organization/license", {
        method: "PUT",
        body: JSON.stringify({
          licensed_organization_name: licensedName || null,
          commitment_title_en: titleEn || null,
          commitment_body_en: bodyEn || null,
          commitment_title_am: titleAm || null,
          commitment_body_am: bodyAm || null,
        }),
      });
      setNotice({ type: "ok", text: "License and footer quality branding updated." });
      onSaved();
    } catch (err) {
      setNotice({ type: "err", text: err instanceof Error ? err.message : t.connectionUnavailable });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSaveFooter} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">
          Footer License & Quality Commitment Branding (Super Admin Only)
        </h3>
        <p className="text-xs text-slate-500 mt-0.5">
          Controls the Licensed Organization Name and bilingual Quality Commitment displayed in the site-wide footer.
        </p>
      </div>

      {notice && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
            notice.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-[#16A34A]"
              : "bg-red-50 border-red-200 text-[#DC2626]"
          }`}
        >
          {notice.type === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{notice.text}</span>
        </div>
      )}

      <div>
        <label className="block text-xs font-medium text-slate-600 mb-1">
          Licensed To Organization Name
        </label>
        <input
          value={licensedName}
          onChange={(e) => setLicensedName(e.target.value)}
          placeholder="SELAM HOSPITAL CAFETERIA"
          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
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

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">
            Quality Commitment Text (English)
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
            Quality Commitment Text (Amharic)
          </label>
          <textarea
            rows={3}
            value={bodyAm}
            onChange={(e) => setBodyAm(e.target.value)}
            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
          />
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#173b69] rounded-lg disabled:opacity-50"
        >
          {saving ? t.loading : t.saveChanges}
        </button>
      </div>
    </form>
  );
};
