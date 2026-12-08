import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { AppRole } from "@/types/database";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const ROLE_LABELS: Record<AppRole, string> = {
  super_admin: "Super Admin",
  processing_manager: "Processing Manager",
  processing_executive: "Processing Executive",
  accounts_finance: "Accounts & Finance",
  payment_department: "Payment Department",
  visa_department: "Visa Department",
};

export function initials(name: string | null | undefined, fallback = "?") {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return fallback;
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** Whole days elapsed since an ISO timestamp (0 if null/future). */
export function daysSince(iso: string | null | undefined, now: Date = new Date()) {
  if (!iso) return 0;
  const diff = now.getTime() - new Date(iso).getTime();
  return diff > 0 ? Math.floor(diff / 86_400_000) : 0;
}

export const APP_TIME_ZONE = "Asia/Kolkata";

// Indian display format (DD/MM/YYYY, 12-hour clock) in IST. Built from parts so SSR and CSR always agree.
const dateTimePartsFmt = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
  timeZone: APP_TIME_ZONE,
});
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function istParts(iso: string | Date) {
  const p = Object.fromEntries(dateTimePartsFmt.formatToParts(typeof iso === "string" ? new Date(iso) : iso).map((x) => [x.type, x.value]));
  const hour = p.hour === "00" ? "12" : p.hour;
  return { day: p.day, month: p.month, year: p.year, hour, minute: p.minute, period: String(p.dayPeriod ?? "").toUpperCase() };
}

/**
 * "04/12/2026" (DD/MM/YYYY). A plain calendar date ("2026-12-04") is reordered as-is (no time-zone shift);
 * a timestamp is shown as its IST calendar day. Storage stays ISO; this is display only.
 */
export function formatDateIN(value: string | Date | null | undefined) {
  if (!value) return "—";
  if (typeof value === "string") {
    const m = ISO_DAY.exec(value);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    if (Number.isNaN(new Date(value).getTime())) return value;
  }
  const p = istParts(value);
  return `${p.day}/${p.month}/${p.year}`;
}

/** "04/12/2026, 05:30 PM" in IST. */
export function formatDateTimeIN(value: string | Date | null | undefined) {
  if (!value) return "—";
  if (typeof value === "string" && Number.isNaN(new Date(value).getTime())) return value;
  const p = istParts(value);
  return `${p.day}/${p.month}/${p.year}, ${p.hour}:${p.minute} ${p.period}`.trim();
}

/** "05:30 PM IST" (zero-padded 12-hour clock in Asia/Kolkata). */
export function formatTimeIST(value: string | Date | null | undefined) {
  if (!value) return "—";
  if (typeof value === "string" && Number.isNaN(new Date(value).getTime())) return "—";
  const p = istParts(value);
  return `${p.hour.padStart(2, "0")}:${p.minute} ${p.period} IST`;
}

/** "2026-12-04" → "04/12/2026"; null when the value is not a complete ISO day. */
export function isoToIndian(iso: string | null | undefined) {
  const m = iso ? ISO_DAY.exec(iso.slice(0, 10)) : null;
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}

/** "04/12/2026" → "2026-12-04"; null unless it is a real calendar day. */
export function indianToIso(text: string) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1900 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

const timeFmt = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: APP_TIME_ZONE });
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: APP_TIME_ZONE });

/** "10:30 am" in IST — deterministic on server and client. */
export function formatTime(iso: string | null | undefined) {
  return iso ? timeFmt.format(new Date(iso)).toUpperCase() : "—";
}

/** Calendar day (YYYY-MM-DD) of an instant in IST. */
export function dayKey(iso: string | Date) {
  return dayKeyFmt.format(typeof iso === "string" ? new Date(iso) : iso);
}

/** Monday-first week (7 day keys) containing the given day key. */
export function weekOf(key: string) {
  const [y, m, d] = key.split("-").map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  const offset = (base.getUTCDay() + 6) % 7; // Monday = 0
  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(Date.UTC(y, m - 1, d - offset + i));
    return day.toISOString().slice(0, 10);
  });
}

export function shiftDays(key: string, days: number) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Age in whole years for a YYYY-MM-DD birth date relative to `today` (YYYY-MM-DD). */
export function ageOn(birth: string, today: string) {
  const [by, bm, bd] = birth.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}

export function includesQuery(query: string, ...fields: (string | null | undefined)[]) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => f?.toLowerCase().includes(q));
}

/** DD/MM/YYYY everywhere in the CRM (alias kept so every existing call site follows the Indian format). */
export const formatDate = formatDateIN;
/** DD/MM/YYYY, hh:mm AM/PM in IST. */
export const formatDateTime = formatDateTimeIN;
/** Same Indian date-time format; kept for existing callers. */
export const formatShortDateTime = formatDateTimeIN;

export function humanize(value: string) {
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
