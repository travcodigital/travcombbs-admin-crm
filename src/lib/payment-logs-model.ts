// Payment Logs (/finance/logs) shared model: pure, server + client safe, unit-tested.
//
// One row per ACTUAL logged transaction, read straight from v_payment_records (no new table, nothing stored):
//  - every non-rejected record appears exactly once;
//  - the component records of one combined payment (030: shared payment_group_id) form ONE row, never duplicated;
//  - two separate payments by the same student stay two rows;
//  - a fee with nothing logged never appears (no synthetic Pending rows).
import type { PaymentCategoryKey, PaymentChannel } from "@/lib/dms";
import { PAYMENT_CATEGORY_KEYS } from "@/lib/dms";

type Num = number | string | null | undefined;

/** The v_payment_records columns the log reads. */
export type RawLogRecord = {
  id: string; payment_ref: string; student_id: string; category: string | null;
  amount_usd: Num; amount_inr: Num; exchange_rate: Num;
  paid_on: string; paid_at: string | null; logged_at: string; logged_by: string | null;
  payment_method: string; payment_channel: string | null; payment_mode: string | null;
  transaction_reference: string | null; remarks: string | null;
  status: string; confirmed_at: string | null; confirmed_by: string | null;
  receipt_path: string | null; receipt_file_name: string | null; legacy_receipt_path: string | null;
  payment_group_id: string | null;
};

export type LogStudent = { id: string; code: string; name: string; country: string; universityId: string; university: string; universityShort: string };

export type LogStatus = "verified" | "awaiting";
export const LOG_STATUS_LABELS: Record<LogStatus, string> = { verified: "Verified", awaiting: "Awaiting verification" };

export const LOG_CATEGORY_LABELS: Record<PaymentCategoryKey, string> = {
  admission_fee: "Admission Fee",
  first_instalment: "First Instalment",
  second_instalment: "Second Course Fee",
  documents_processing_fee: "Documentation Fee",
  trc_fee: "TRC Fee",
  hostel_fee: "Hostel Fee",
  personal_expenses: "Personal Expenses",
  medical_charge: "Medical Charge",
};

export type LogReceipt = { bucket: "student-documents" | "payment-receipts"; path: string; name: string };

/** One component record inside a log row (a single payment has exactly one). */
export type LogComponent = {
  id: string; paymentRef: string; category: PaymentCategoryKey | null; usd: number | null; inr: number | null;
  status: LogStatus; receipt: LogReceipt | null; notes: string | null;
};

export type PaymentLog = {
  key: string;
  student: LogStudent;
  categories: PaymentCategoryKey[];
  components: LogComponent[];
  /** Sums of the component records as recorded (USD and INR kept apart, never converted). */
  usd: number;
  inr: number;
  exchangeRate: number | null;
  /** Original payment day (ISO) and time, exactly as logged. */
  paidOn: string;
  paidAt: string | null;
  loggedAt: string;
  loggedBy: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  mode: string;
  /** Staff-entered mode text as recorded (e.g. "SWIFT"), if any. */
  paymentMode: string | null;
  method: string;
  channel: PaymentChannel | null;
  reference: string | null;
  status: LogStatus;
  /** True when 2+ component records were saved as one combined payment. */
  bundled: boolean;
};

// ---------------------------------------------------------------- money (integer cents)
const cents = (n: Num) => Math.round(Number(n ?? 0) * 100);
const num = (n: Num) => (n === null || n === undefined || n === "" ? null : Number(n));
const sum = (values: Num[]) => values.reduce<number>((t, v) => t + cents(v), 0) / 100;
const order = (c: PaymentCategoryKey | null) => (c ? PAYMENT_CATEGORY_KEYS.indexOf(c) : 99);
const isCategory = (c: string | null): c is PaymentCategoryKey => Boolean(c) && (PAYMENT_CATEGORY_KEYS as readonly string[]).includes(c!);
const uniq = <T,>(list: (T | null | undefined)[]) => [...new Set(list.filter((x): x is T => x !== null && x !== undefined && x !== ""))];

export const logCategoryLabel = (c: PaymentCategoryKey | null) => (c ? LOG_CATEGORY_LABELS[c] : "Other");
export const logComponentsLabel = (log: PaymentLog) => log.categories.map(logCategoryLabel).join(" + ") || "Other";

function receiptOf(r: RawLogRecord): LogReceipt | null {
  if (r.receipt_path) return { bucket: "student-documents", path: r.receipt_path, name: r.receipt_file_name ?? "receipt" };
  if (r.legacy_receipt_path) return { bucket: "payment-receipts", path: r.legacy_receipt_path, name: "receipt" };
  return null;
}

/**
 * Builds the log: rejected records dropped, combined payments grouped by payment_group_id (one row), everything else one
 * row per record. `modeOf` turns a record into its display mode (staff-entered mode → channel → method label).
 * Newest payment first (payment day, then logged time).
 */
export function buildPaymentLogs(records: RawLogRecord[], students: LogStudent[], staff: Record<string, string>,
  modeOf: (r: RawLogRecord) => string): PaymentLog[] {
  const studentOf = new Map(students.map((s) => [s.id, s]));
  const groups = new Map<string, RawLogRecord[]>();
  for (const r of records) {
    if (r.status === "rejected") continue;
    const key = r.payment_group_id ? `g:${r.student_id}:${r.payment_group_id}` : `p:${r.id}`;
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }

  const logs: PaymentLog[] = [];
  for (const [key, list] of groups) {
    const rows = [...list].sort((a, b) => order(isCategory(a.category) ? a.category : null) - order(isCategory(b.category) ? b.category : null) || a.id.localeCompare(b.id));
    const first = rows[0];
    const student = studentOf.get(first.student_id) ?? {
      id: first.student_id, code: "—", name: "Unknown student", country: "", universityId: "", university: "", universityShort: "",
    };
    const modes = uniq(rows.map(modeOf));
    const status: LogStatus = rows.every((r) => r.status === "confirmed") ? "verified" : "awaiting";
    const confirmedAt = status === "verified" ? rows.map((r) => r.confirmed_at).filter((x): x is string => Boolean(x)).sort().at(-1) ?? null : null;
    logs.push({
      key,
      student,
      categories: uniq(rows.map((r) => (isCategory(r.category) ? r.category : null))),
      components: rows.map((r) => ({
        id: r.id, paymentRef: r.payment_ref, category: isCategory(r.category) ? r.category : null, usd: num(r.amount_usd), inr: num(r.amount_inr),
        status: r.status === "confirmed" ? "verified" : "awaiting", receipt: receiptOf(r), notes: r.remarks?.trim() || null,
      })),
      usd: sum(rows.map((r) => r.amount_usd)),
      inr: sum(rows.map((r) => r.amount_inr)),
      exchangeRate: num(first.exchange_rate),
      paidOn: rows.map((r) => r.paid_on).sort()[0],
      paidAt: first.paid_at,
      loggedAt: rows.map((r) => r.logged_at).sort()[0],
      loggedBy: first.logged_by ? staff[first.logged_by] ?? null : null,
      confirmedAt,
      confirmedBy: status === "verified" ? uniq(rows.map((r) => (r.confirmed_by ? staff[r.confirmed_by] : null))).join(", ") || null : null,
      mode: modes.length > 1 ? "Multiple" : modes[0] ?? "—",
      paymentMode: uniq(rows.map((r) => r.payment_mode?.trim())).join(", ") || null,
      method: first.payment_method,
      channel: (first.payment_channel as PaymentChannel | null) ?? null,
      reference: uniq(rows.map((r) => r.transaction_reference?.trim())).join(", ") || null,
      status,
      bundled: rows.length > 1,
    });
  }
  return logs.sort((a, b) => b.paidOn.localeCompare(a.paidOn) || b.loggedAt.localeCompare(a.loggedAt) || a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------- filters
export type LogFilters = { search: string; country: string; university: string; category: string; mode: string; date: string };
export const EMPTY_LOG_FILTERS: LogFilters = { search: "", country: "", university: "", category: "", mode: "", date: "" };
export const activeLogFilters = (f: LogFilters) => [f.search.trim(), f.country, f.university, f.category, f.mode, f.date].filter(Boolean).length;

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\s+/g, " ").trim();

/** Search = student name or TRV ID; Category matches any component of a combined payment; Date = the payment day. */
export function filterPaymentLogs(logs: PaymentLog[], f: LogFilters) {
  const q = norm(f.search);
  return logs.filter((l) =>
    (!q || norm(l.student.name).includes(q) || norm(l.student.code).includes(q))
    && (!f.country || l.student.country === f.country)
    && (!f.university || l.student.universityId === f.university)
    && (!f.category || l.categories.includes(f.category as PaymentCategoryKey))
    && (!f.mode || l.mode === f.mode)
    && (!f.date || l.paidOn === f.date));
}

/** Filter choices from the log itself (never a value with no rows behind it). */
export function logFilterOptions(logs: PaymentLog[], country: string) {
  const byLabel = (a: readonly [string, string], b: readonly [string, string]) => a[1].localeCompare(b[1]);
  return {
    countries: uniq(logs.map((l) => l.student.country)).sort().map((c) => [c, c] as const),
    universities: [...new Map(logs.filter((l) => !country || l.student.country === country).filter((l) => l.student.universityId)
      .map((l) => [l.student.universityId, l.student.university] as const)).entries()].sort(byLabel),
    categories: PAYMENT_CATEGORY_KEYS.filter((c) => logs.some((l) => l.categories.includes(c))).map((c) => [c, LOG_CATEGORY_LABELS[c]] as const),
    modes: uniq(logs.map((l) => l.mode)).sort().map((m) => [m, m] as const),
  };
}

/** USD / INR over the given rows (each record once). */
export const logTotals = (logs: PaymentLog[]) => ({ usd: sum(logs.map((l) => l.usd)), inr: sum(logs.map((l) => l.inr)) });
