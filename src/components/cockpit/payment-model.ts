// Pure helpers for the Payments tab, Log Payment panel and receipt gating (server + client safe).
import type { CurrencyCode, StudentFeeRow } from "@/types/database";
import type { CockpitData } from "@/lib/cockpit";
import type { FeeBalance, PaymentCategory, PaymentCategoryKey, PaymentRecord } from "@/lib/dms";

const cents = (n: number) => Math.round(n * 100);

export type CategorySummary = {
  category: PaymentCategory;
  fee: StudentFeeRow | null;
  currency: CurrencyCode;
  /** 029: the applicable fee (the student's revised amount when present, else the default). */
  expected: number;
  /** 029: the default the revision replaced (equals `expected` when never revised). */
  defaultAmount: number;
  /** 029: revised away from the default. */
  isRevised: boolean;
  /** 029: a student-specific fee row exists (discounts are then refused by the DB). */
  hasOverride: boolean;
  balance: FeeBalance | null;
  confirmed: number;
  logged: number;
  remaining: number;
  /** What can still be logged: expected − confirmed − awaiting confirmation. */
  loggable: number;
  records: PaymentRecord[];
  receiptsLinked: number;
  receiptItemId: string | null;
  /** 032: optional in the student's layout (Russia Personal Expenses) — never blocks its card. */
  optional: boolean;
  /** 032: optional and no amount set yet (no fee row): the amount is entered when it is first paid or set. */
  unset: boolean;
};

/**
 * Expected = applicable fee (029): v_student_fee_balances, which equals the student's ledger fee (kept in step
 * with any revision by the DB); the category default only when neither is loaded.
 * Remaining = applicable − verified received.
 */
export function summarizeCategory(data: CockpitData, category: PaymentCategory): CategorySummary {
  const fee = data.fees.find((f) => f.code === category.fee_code && !f.retired_at) ?? null;
  const balance = data.feeBalances.find((b) => b.fee_category === category.key) ?? null;
  const currency: CurrencyCode = balance?.currency ?? fee?.currency ?? (category.expected_usd === null ? "INR" : "USD");
  const optional = Boolean(balance?.is_optional);
  const unset = optional && !fee && (balance?.applicable_fee ?? null) === null;
  const expected = balance ? balance.applicable_fee ?? 0 : fee ? Number(fee.amount) : Number(category.expected_usd ?? category.expected_inr ?? 0);
  const records = data.payments.filter((p) => p.category === category.key);
  const sum = (status: PaymentRecord["status"]) =>
    records.filter((p) => p.status === status).reduce((n, p) => n + cents(p.ledger_amount), 0) / 100;
  const confirmed = fee ? Number(fee.amount_paid) : sum("confirmed");
  const logged = sum("logged");
  const settled = fee?.status === "paid" || fee?.status === "waived";
  const remaining = settled ? 0 : Math.max(0, cents(expected) - cents(confirmed)) / 100;
  const loggable = settled ? 0 : Math.max(0, cents(expected) - cents(confirmed) - cents(logged)) / 100;
  const receiptItem = data.dmsItems.find((i) => i.payment_category === category.key && !i.is_archived && !i.is_folder) ?? null;
  return {
    category, fee, currency, expected, confirmed, optional, unset,
    defaultAmount: balance?.default_amount ?? expected, isRevised: balance?.is_revised ?? false, hasOverride: Boolean(balance?.revised_at), balance, logged, remaining, loggable, records,
    receiptsLinked: records.filter((p) => p.status !== "rejected" && p.receipt_file_id).length,
    receiptItemId: receiptItem?.id ?? null,
  };
}

export const categoryByKey = (data: CockpitData, key: PaymentCategoryKey | null) =>
  key ? data.paymentCategories.find((c) => c.key === key) ?? null : null;

/** "yyyy-MM-ddTHH:mm" for <input type="datetime-local">, in Asia/Kolkata (the portal's display zone). */
export function istLocalInput(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
/** Interprets a datetime-local value as IST and returns an ISO string with offset. */
export const istInputToIso = (value: string) => `${value}:00+05:30`;

export type ComponentStatus = "paid" | "partial" | "pending";
/** 032: totals of a mixed-currency card (e.g. Russia Second Instalment: INR components + a USD Documentation Fee). */
export function totalsByCurrency(parts: CategorySummary[], pick: (s: CategorySummary) => number) {
  const out = new Map<CurrencyCode, number>();
  for (const p of parts) out.set(p.currency, ((out.get(p.currency) ?? 0) * 100 + Math.round(pick(p) * 100)) / 100);
  return [...out.entries()].sort(([a], [b]) => (a === "INR" ? -1 : b === "INR" ? 1 : a.localeCompare(b))).map(([currency, amount]) => ({ currency, amount }));
}
/** Paid = verified money covers the applicable fee (or waived); Partial = some verified money; else Pending. */
export function categoryStatus(s: CategorySummary): ComponentStatus {
  if (s.remaining <= 0 && (s.confirmed > 0 || s.fee?.status === "waived")) return "paid";
  return s.confirmed > 0 ? "partial" : "pending";
}
/**
 * 030: a grouped card is Paid only when every component is Paid; Partial once any money is verified.
 * 032: an optional component with no amount set (or nothing billed) never holds the card back.
 */
export const countsTowardGroup = (s: CategorySummary) => !(s.optional && (s.unset || (s.expected <= 0 && s.confirmed <= 0)));
export function groupStatus(parts: CategorySummary[]): ComponentStatus {
  const st = parts.filter(countsTowardGroup).map(categoryStatus);
  if (st.length && st.every((x) => x === "paid")) return "paid";
  return st.some((x) => x !== "pending") ? "partial" : "pending";
}
