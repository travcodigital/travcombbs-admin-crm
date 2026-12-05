// Finance Master (/finance/master) shared model: types, category mapping and the pure consolidation / transaction
// grouping used by the sheets AND the Excel export, so what is exported is exactly what is displayed (server + client safe).
import type { PaymentCategoryKey, PaymentChannel } from "@/lib/dms";
import type { CurrencyCode } from "@/types/database";

/** Sheet 1 — Admission Fee & First Instalment. */
export const SHEET1_CATEGORIES = ["admission_fee", "first_instalment"] as const satisfies readonly PaymentCategoryKey[];
/**
 * Sheet 2 — the three Second Instalment components (payment group "second_instalment", 030/032), consolidated into
 * one figure per student. Hostel / Personal Expenses never mix in here.
 */
export const SHEET2_CATEGORIES = ["second_instalment", "documents_processing_fee", "trc_fee"] as const satisfies readonly PaymentCategoryKey[];
/** Sheet 3 — Accommodation (payment group "forex"). */
export const SHEET3_CATEGORIES = ["hostel_fee", "personal_expenses"] as const satisfies readonly PaymentCategoryKey[];
export const ALL_MASTER_CATEGORIES = [...SHEET1_CATEGORIES, ...SHEET2_CATEGORIES, ...SHEET3_CATEGORIES] as const;
export type MasterCategory = (typeof ALL_MASTER_CATEGORIES)[number];

export type MasterStatus = "paid" | "partial" | "pending";

/** One payment_transactions row (via v_payment_records). */
export type MasterPayment = {
  id: string;
  category: MasterCategory;
  payment_ref: string;
  amount_usd: number | null;
  amount_inr: number | null;
  ledger_amount: number;
  ledger_currency: string;
  paid_on: string;
  paid_at: string | null;
  logged_at: string;
  payment_method: string;
  payment_channel: PaymentChannel | null;
  payment_mode: string | null;
  reference_number: string | null;
  notes: string | null;
  /** 030: shared by the per-component records of one bundled (combined) payment; null for single / historical rows. */
  group_id: string | null;
  /** logged = awaiting verification · confirmed = verified · rejected. */
  status: "logged" | "confirmed" | "rejected";
};

export type MasterCell = {
  category: MasterCategory;
  /** False when the category is excluded for the student (university exception 025 / layout 032): shown as N/A. */
  applicable: boolean;
  currency: CurrencyCode;
  /** Applicable fee (the revised amount when present), in `currency`. */
  expected: number | null;
  /** Verified total in `currency` (student_fees.amount_paid). */
  received: number;
  outstanding: number;
  isRevised: boolean;
  status: MasterStatus;
  /** 032: optional in the student's layout (Russia Personal Expenses). */
  optional: boolean;
  /**
   * 032: optional with nothing billed or received — mirrors the Payments tab's countsTowardGroup, so it never holds
   * a row back from Paid and shows as "Optional" instead of Pending.
   */
  notBilled: boolean;
  /** Sums of the verified payments as recorded (both sides kept, never converted). */
  receivedUsd: number;
  receivedInr: number;
  /** Every non-rejected payment, oldest first (rejected ones are kept at the end for the history view). */
  payments: MasterPayment[];
};

export type MasterStudent = {
  id: string;
  code: string;
  name: string;
  status: string;
  universityId: string;
  university: string;
  universityShort: string;
  country: string;
  intake: string | null;
  cells: Record<MasterCategory, MasterCell>;
};

export type FinanceMasterData = { generatedAt: string; students: MasterStudent[] };

/** Column labels (the DB display names stay unchanged; these match the Payments-tab component names). */
export const MASTER_LABELS: Record<MasterCategory, string> = {
  admission_fee: "APF",
  first_instalment: "1st Instalment",
  second_instalment: "Second Course Fee",
  documents_processing_fee: "Documentation Fee",
  trc_fee: "TRC Fee",
  hostel_fee: "Hostel Fee",
  personal_expenses: "Personal Expenses",
};

export const STATUS_LABELS: Record<MasterStatus, string> = { paid: "Paid", partial: "Partial", pending: "Pending" };

// ---------------------------------------------------------------- money (integer cents, so sums never drift)
export const toCents = (n: number | null | undefined) => Math.round(Number(n ?? 0) * 100);
export const fromCents = (c: number) => c / 100;
export const sumMoney = (values: (number | null | undefined)[]) => fromCents(values.reduce<number>((t, v) => t + toCents(v), 0));

export const livePayments = (cell: MasterCell) => cell.payments.filter((p) => p.status !== "rejected");

/**
 * Row status over the components in scope, read from each component's own DB status (v_student_fee_balances):
 * Paid = every applicable, billed component is paid · Partial = any money on any of them · Pending = none.
 * One component being paid never marks another as paid. Null when no component applies to the student.
 */
export function rowStatus(student: MasterStudent, cats: readonly MasterCategory[]): MasterStatus | null {
  const cells = cats.map((c) => student.cells[c]).filter((c) => c.applicable && !c.notBilled);
  if (!cells.length) return null;
  if (cells.every((c) => c.status === "paid")) return "paid";
  return cells.some((c) => c.status !== "pending" || c.received > 0) ? "partial" : "pending";
}

// ---------------------------------------------------------------- Sheet 2 · Consolidated
export type Consolidated = {
  /** Applicable (billed) components, in sheet order. */
  cells: MasterCell[];
  /** Verified USD / INR across the three components (each payment record once). */
  usd: number;
  inr: number;
  /** Latest non-rejected payment date (ISO day), or null. */
  lastPaidOn: string | null;
  /** Distinct modes across the non-rejected payments ("Multiple" is decided by the view). */
  modes: string[];
  status: MasterStatus | null;
  /** Non-rejected payment records across the components (bundled components count as one transaction each). */
  paymentCount: number;
  /** Logged, not yet verified. */
  awaiting: number;
};

export function consolidate(student: MasterStudent, cats: readonly MasterCategory[], modeOf: (p: MasterPayment) => string): Consolidated {
  const all = cats.map((c) => student.cells[c]);
  const cells = all.filter((c) => c.applicable);
  const live = all.flatMap(livePayments);
  const dates = live.map((p) => p.paid_on).sort();
  return {
    cells,
    usd: sumMoney(all.map((c) => c.receivedUsd)),
    inr: sumMoney(all.map((c) => c.receivedInr)),
    lastPaidOn: dates.at(-1) ?? null,
    modes: [...new Set(live.map(modeOf))],
    status: rowStatus(student, cats),
    paymentCount: live.length,
    awaiting: live.filter((p) => p.status === "logged").length,
  };
}

// ---------------------------------------------------------------- Sheet 2 · Separate Payments (transaction level)
export type TxnStatus = "paid" | "awaiting" | "pending";
export const TXN_STATUS_LABELS: Record<TxnStatus, string> = { paid: "Paid", awaiting: "Awaiting", pending: "Pending" };

export type MasterTransaction = {
  /** Stable row key. */
  key: string;
  student: MasterStudent;
  status: TxnStatus;
  /** Components in the transfer (or, for a Pending row, the components still open), in sheet order. */
  categories: MasterCategory[];
  /** Component records of the transfer (each record appears in exactly one transaction). Empty for Pending rows. */
  payments: MasterPayment[];
  usd: number;
  inr: number;
  paidOn: string | null;
  mode: string | null;
  reference: string | null;
  /** True when the components were linked by payment_group_id (bundled by the logger, 030). */
  bundled: boolean;
  /** Pending rows: what is still open per component (in its own currency; null = amount not set). */
  due: { category: MasterCategory; amount: number | null; currency: CurrencyCode }[];
};

/**
 * Groups a student's Second Instalment payment records into transactions, each record in exactly one row:
 *  1. Records sharing a payment_group_id (one bundled transfer recorded by log_combined_payment) → one row.
 *  2. Historical records without a group id are merged ONLY when student + date + reference + channel + mode +
 *     method all match AND the reference is non-empty AND the categories differ; otherwise each stays its own row.
 * Rejected records are left out (they are not money received). A transaction is Paid when every record in it is
 * verified, else Awaiting. Each student with open components also gets one Pending row naming them (no amounts,
 * so totals never include money that has not been received).
 */
export function studentTransactions(student: MasterStudent, cats: readonly MasterCategory[], modeOf: (p: MasterPayment) => string): MasterTransaction[] {
  const order = (c: MasterCategory) => cats.indexOf(c);
  const live = cats.flatMap((c) => livePayments(student.cells[c]));
  const groups = new Map<string, MasterPayment[]>();
  for (const p of live) {
    const ref = p.reference_number?.trim();
    let key = p.group_id ? `g:${p.group_id}` : ref
      ? `h:${p.paid_on}|${ref.toLowerCase()}|${p.payment_channel ?? ""}|${(p.payment_mode ?? "").trim().toLowerCase()}|${p.payment_method}`
      : `p:${p.id}`;
    // A historical match on the same category is a second payment, not a bundle: keep it on its own row.
    if (key.startsWith("h:") && groups.get(key)?.some((x) => x.category === p.category)) key = `p:${p.id}`;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }

  const rows: MasterTransaction[] = [...groups].map(([key, list]) => {
    const payments = [...list].sort((a, b) => order(a.category) - order(b.category));
    const modes = [...new Set(payments.map(modeOf))];
    const refs = [...new Set(payments.map((p) => p.reference_number?.trim()).filter((r): r is string => Boolean(r)))];
    return {
      key: `${student.id}:${key}`,
      student,
      status: payments.every((p) => p.status === "confirmed") ? "paid" : "awaiting",
      categories: [...new Set(payments.map((p) => p.category))],
      payments,
      usd: sumMoney(payments.map((p) => p.amount_usd)),
      inr: sumMoney(payments.map((p) => p.amount_inr)),
      paidOn: payments.map((p) => p.paid_on).sort().at(-1) ?? null,
      mode: modes.length > 1 ? "Multiple" : modes[0] ?? null,
      reference: refs.join(", ") || null,
      bundled: key.startsWith("g:") || key.startsWith("h:"),
      due: [],
    };
  });

  const open = cats.map((c) => student.cells[c]).filter((c) => c.applicable && !c.notBilled && c.status !== "paid");
  if (open.length) {
    rows.push({
      key: `${student.id}:pending`, student, status: "pending", categories: open.map((c) => c.category), payments: [],
      usd: 0, inr: 0, paidOn: null, mode: null, reference: null, bundled: false,
      due: open.map((c) => ({ category: c.category, amount: c.expected === null ? null : c.outstanding, currency: c.currency })),
    });
  }
  return rows;
}

/**
 * Separate Payments qualification, read from the student's actual (non-rejected) transactions:
 *  - no transaction at all → not separate (never a Pending-only row);
 *  - exactly ONE transaction covering every applicable, billed component → a combined payment, not separate;
 *  - otherwise (a transaction covering only a subset, or 2+ distinct transactions) → separate.
 */
export function isSeparatePayer(student: MasterStudent, cats: readonly MasterCategory[], txns: MasterTransaction[]) {
  const paid = txns.filter((t) => t.status !== "pending");
  if (!paid.length) return false;
  if (paid.length > 1) return true;
  const applicable = cats.filter((c) => student.cells[c].applicable && !student.cells[c].notBilled);
  return !applicable.every((c) => paid[0].categories.includes(c));
}

/** Rows of one student for the Separate Payments view: empty unless the student genuinely paid separately. */
export function separateTransactions(student: MasterStudent, cats: readonly MasterCategory[], modeOf: (p: MasterPayment) => string) {
  const txns = studentTransactions(student, cats, modeOf);
  return isSeparatePayer(student, cats, txns) ? txns : [];
}

/**
 * Separate Payments rows of many students (only students who paid separately, see isSeparatePayer): latest payments
 * first, Pending rows (the components still open for those students) after them, by student name.
 */
export function allTransactions(students: MasterStudent[], cats: readonly MasterCategory[], modeOf: (p: MasterPayment) => string) {
  const rows = students.flatMap((s) => separateTransactions(s, cats, modeOf));
  return rows.sort((a, b) => {
    if ((a.status === "pending") !== (b.status === "pending")) return a.status === "pending" ? 1 : -1;
    if (a.paidOn !== b.paidOn) return (b.paidOn ?? "").localeCompare(a.paidOn ?? "");
    return a.student.name.localeCompare(b.student.name) || a.key.localeCompare(b.key);
  });
}

/** Totals over the Paid transactions only — every record counted once. */
export function paidTransactionTotals(rows: MasterTransaction[]) {
  const paid = rows.filter((r) => r.status === "paid");
  return { usd: sumMoney(paid.map((r) => r.usd)), inr: sumMoney(paid.map((r) => r.inr)) };
}

/** Per-category verified totals over students (USD and INR kept separately, never converted). */
export function categoryTotals(rows: MasterStudent[], cat: MasterCategory) {
  return { usd: sumMoney(rows.map((s) => s.cells[cat].receivedUsd)), inr: sumMoney(rows.map((s) => s.cells[cat].receivedInr)) };
}
