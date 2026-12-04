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

const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: APP_TIME_ZONE });
const dateTimeFmt = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: APP_TIME_ZONE,
});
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

export function formatDate(iso: string | null | undefined) {
  return iso ? dateFmt.format(new Date(iso)) : "—";
}
export function formatDateTime(iso: string | null | undefined) {
  return iso ? dateTimeFmt.format(new Date(iso)) : "—";
}

const shortDateTimeFmt = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true, timeZone: APP_TIME_ZONE });
/** "05 Dec, 11:00 AM" in IST (built from parts so SSR and CSR agree). */
export function formatShortDateTime(iso: string | null | undefined) {
  if (!iso) return "—";
  const p = Object.fromEntries(shortDateTimeFmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.day} ${p.month}, ${p.hour}:${p.minute} ${String(p.dayPeriod ?? "").toUpperCase()}`.trim();
}

export function humanize(value: string) {
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
