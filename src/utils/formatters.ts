export type LanguageCode = "en" | "am";
export type CalendarMode = "gregorian" | "ethiopian";

export function formatETB(value: string | number | null | undefined, _lang?: LanguageCode): string {
  const num = typeof value === "number" ? value : Number(value ?? 0);
  if (Number.isNaN(num)) return "ETB 0.00";
  return `ETB ${num.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatQty(value: string | number | null | undefined): string {
  const num = typeof value === "number" ? value : Number(value ?? 0);
  if (Number.isNaN(num)) return "0";
  return num.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 4,
  });
}

const ETHIOPIAN_MONTHS_AM = [
  "መስከረም",
  "ጥቅምት",
  "ኅዳር",
  "ታኅሣሥ",
  "ጥር",
  "የካቲት",
  "መጋቢት",
  "ሚያዝያ",
  "ግንቦት",
  "ሰኔ",
  "ሐምሌ",
  "ነሐሴ",
  "ጳጉሜን",
];

const ETHIOPIAN_MONTHS_EN = [
  "Meskerem",
  "Tikimt",
  "Hidar",
  "Tahsas",
  "Tir",
  "Yekatit",
  "Megabit",
  "Miazia",
  "Ginbot",
  "Sene",
  "Hamle",
  "Nehase",
  "Pagume",
];

function gregorianToJdn(year: number, month: number, day: number): number {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return (
    day +
    Math.floor((153 * m + 2) / 5) +
    365 * y +
    Math.floor(y / 4) -
    Math.floor(y / 100) +
    Math.floor(y / 400) -
    32045
  );
}

function jdnToEthiopian(jdn: number): { year: number; month: number; day: number } {
  const jdOffset = 1723856;
  const r = (jdn - jdOffset) % 1461;
  const n = (r % 365) + 365 * Math.floor(r / 1460);
  const year = 4 * Math.floor((jdn - jdOffset) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460);
  const month = Math.floor(n / 30) + 1;
  const day = (n % 30) + 1;
  return { year, month, day };
}

export function formatDisplayDate(
  isoValue: string | null | undefined,
  calendarMode: CalendarMode,
  lang: LanguageCode,
  includeTime = false
): string {
  if (!isoValue) return "—";
  const dateObj = new Date(isoValue);
  if (Number.isNaN(dateObj.getTime())) return String(isoValue);

  // Convert to Africa/Addis_Ababa local parts
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Addis_Ababa",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(dateObj);

  const getPart = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const gYear = Number(getPart("year"));
  const gMonth = Number(getPart("month"));
  const gDay = Number(getPart("day"));
  const timeStr = `${getPart("hour")}:${getPart("minute")}`;

  if (calendarMode === "ethiopian") {
    const jdn = gregorianToJdn(gYear, gMonth, gDay);
    const eth = jdnToEthiopian(jdn);
    const monthNames = lang === "am" ? ETHIOPIAN_MONTHS_AM : ETHIOPIAN_MONTHS_EN;
    const mName = monthNames[Math.max(0, Math.min(12, eth.month - 1))];
    const suffix = lang === "am" ? "ዓ.ም" : "E.C.";
    const base = `${mName} ${eth.day}, ${eth.year} ${suffix}`;
    return includeTime ? `${base} · ${timeStr}` : base;
  }

  const base = `${gYear}-${String(gMonth).padStart(2, "0")}-${String(gDay).padStart(2, "0")}`;
  return includeTime ? `${base} ${timeStr}` : base;
}

export function formatDateValue(
  isoValue: string | null | undefined,
  calendarMode: CalendarMode,
  lang: LanguageCode
): string {
  return formatDisplayDate(isoValue, calendarMode, lang, false);
}

export function formatDateTimeValue(
  isoValue: string | null | undefined,
  calendarMode: CalendarMode,
  lang: LanguageCode
): string {
  return formatDisplayDate(isoValue, calendarMode, lang, true);
}
