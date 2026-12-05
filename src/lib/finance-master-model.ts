// Finance Master (/finance/master) shared model — a LEDGER of actual logged payment transactions, never a receivables list.
// Types, category mapping, the loader's pure row builder and the consolidation / transaction grouping used by the sheets
// AND the Excel export, so what is exported is exactly what is displayed (server + client safe, no I/O).
//
// Core rule: a student exists on a sheet only when they have at least one actual, non-rejected payment record
// (v_payment_records) in that sheet's categories. Unlogged components are blank (—); nothing is ever "Pending".
import type { PaymentCategoryKey, PaymentChannel } from "@/lib/dms";

/** Sheet 1 — Admission Fee & First Instalment. */
export const SHEET1_CATEGORIES = ["admission_fee", "first_instalment"] as const satisfies readonly PaymentCategoryKey[];
/** Sheet 2 · Course & Processing — the Second Instalment payment group (030/032), consolidated into one figure. */
export const COURSE_CATEGORIES = ["second_instalment", "documents_processing_fee", "trc_fee"] as const satisfies readonly PaymentCategoryKey[];
/** Sheet 2 — Second Instalment: Course & Processing + Hostel Fee + Personal Expenses. */
export const SHEET2_CATEGORIES = [...COURSE_CATEGORIES, "hostel_fee", "personal_expenses"] as const satisfies readonly PaymentCategoryKey[];
export const ALL_MASTER_CATEGORIES = [...SHEET1_CATEGORIES, ...SHEET2_CATEGORIES] as const;
export type MasterCategory = (typeof ALL_MASTER_CATEGORIES)[number];

/** Row status over the actual logged records of a sheet (there is no unpaid state: unpaid students are not rows). */
export type MasterStatus = "paid" | "partial" | "awaiting";
export const STATUS_LABELS: Record<MasterStatus, string> = { paid: "Paid", partial: "Partial", awaiting: "Awaiting" };
/** Transaction status: every record verified → Paid, else Awaiting (logged, not yet verified). */
export type TxnStatus = "paid" | "awaiting";
export const TXN_STATUS_LABELS: Record<TxnStatus, string> = { paid: "Paid", awaiting: "Awaiting" };

/** One non-rejected payment_transactions row (via v_payment_records). */
export type MasterPayment = {
  id: string;
  category: MasterCategory;
  payment_ref: string;
  amount_usd: number | null;
  amount_inr: number | null;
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
  /** logged = awaiting verification · confirmed = verified. Rejected records never enter the model. */
  status: "logged" | "confirmed";
};

export type MasterCell = {
  category: MasterCategory;
  /** False when the category is excluded for the student (university exception 025 / layout 032). */
  applicable: boolean;
  /** Applicable and billed (an optional, unbilled component — Russia Personal Expenses — is not). */
  billed: boolean;
  /** The component's own DB status (v_student_fee_balances) is paid. Only used to tell Paid from Partial. */
  settled: boolean;
  /** Actual logged (non-rejected) records, oldest first. Empty = nothing logged → shown as —. */
  payments: MasterPayment[];
  /** Sums of those records as recorded (both sides kept, never converted). */
  usd: number;
  inr: number;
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
/** Compact chip labels for the consolidated Course & Processing figure. */
export const SHORT_LABELS: Record<MasterCategory, string> = {
  admission_fee: "APF", first_instalment: "1st", second_instalment: "Course", documents_processing_fee: "Docs",
  trc_fee: "TRC", hostel_fee: "Hostel", personal_expenses: "Personal",
};

// ---------------------------------------------------------------- money (integer cents, so sums never drift)
export const toCents = (n: number | null | undefined) => Math.round(Number(n ?? 0) * 100);
export const fromCents = (c: number) => c / 100;
export const sumMoney = (values: (number | null | undefined)[]) => fromCents(values.reduce<number>((t, v) => t + toCents(v), 0));

// ---------------------------------------------------------------- loader rows → students (pure; used by loadFinanceMaster)
type Num = number | string | null | undefined;
export type RawStudent = {
  id: string; student_code: string; full_name: string; status: string; intake: string | null; academic_year: string | null;
  university_id: string; university_name: string; university_short_name: string; country_name: string;
};
export type RawBalance = { student_id: string; fee_category: string; applicable_fee: Num; total_received: Num; payment_status: string | null; is_optional: boolean | null };
export type RawPayment = {
  id: string; payment_ref: string; student_id: string; category: string | null; amount_usd: Num; amount_inr: Num;
  paid_on: string; paid_at: string | null; logged_at: string; payment_method: string; payment_channel: string | null;
  payment_mode: string | null; transaction_reference: string | null; remarks: string | null; status: string; payment_group_id: string | null;
};

const MASTER_SET = new Set<string>(ALL_MASTER_CATEGORIES);
const num = (n: Num) => (n === null || n === undefined || n === "" ? null : Number(n));

/** The students ids that have at least one actual (non-rejected) Finance Master payment record. */
export function payingStudentIds(payments: RawPayment[]) {
  return [...new Set(payments.filter((p) => p.status !== "rejected" && p.category && MASTER_SET.has(p.category)).map((p) => p.student_id))];
}

/**
 * Builds the Finance Master students from the actual payment records. A student without a single non-rejected record
 * in the master categories is never emitted; rejected records are dropped. Fee balances only say whether a component
 * applies (025/032) and whether it is settled (Paid vs Partial); they never create a row or a cell value.
 */
export function buildMasterStudents(students: RawStudent[], balances: RawBalance[], payments: RawPayment[]): MasterStudent[] {
  const paymentsOf = new Map<string, MasterPayment[]>();
  for (const p of payments) {
    if (p.status === "rejected" || !p.category || !MASTER_SET.has(p.category)) continue;
    const key = `${p.student_id}:${p.category}`;
    const list = paymentsOf.get(key) ?? [];
    list.push({
      id: p.id, category: p.category as MasterCategory, payment_ref: p.payment_ref, amount_usd: num(p.amount_usd), amount_inr: num(p.amount_inr),
      paid_on: p.paid_on, paid_at: p.paid_at, logged_at: p.logged_at, group_id: p.payment_group_id ?? null,
      payment_method: p.payment_method, payment_channel: p.payment_channel as PaymentChannel | null, payment_mode: p.payment_mode,
      reference_number: p.transaction_reference, notes: p.remarks, status: p.status === "confirmed" ? "confirmed" : "logged",
    });
    paymentsOf.set(key, list);
  }
  for (const list of paymentsOf.values()) list.sort((a, b) => a.paid_on.localeCompare(b.paid_on) || a.logged_at.localeCompare(b.logged_at) || a.id.localeCompare(b.id));
  const balanceOf = new Map(balances.map((b) => [`${b.student_id}:${b.fee_category}`, b]));

  const out: MasterStudent[] = [];
  for (const s of students) {
    if (!ALL_MASTER_CATEGORIES.some((c) => paymentsOf.has(`${s.id}:${c}`))) continue;
    const cells = {} as Record<MasterCategory, MasterCell>;
    for (const category of ALL_MASTER_CATEGORIES) {
      const b = balanceOf.get(`${s.id}:${category}`);
      const list = paymentsOf.get(`${s.id}:${category}`) ?? [];
      const expected = num(b?.applicable_fee);
      const notBilled = Boolean(b?.is_optional) && Number(b?.total_received ?? 0) <= 0 && (expected === null || expected <= 0);
      cells[category] = {
        category,
        applicable: Boolean(b),
        billed: Boolean(b) && !notBilled,
        settled: b?.payment_status === "paid",
        payments: list,
        usd: sumMoney(list.map((p) => p.amount_usd)),
        inr: sumMoney(list.map((p) => p.amount_inr)),
      };
    }
    out.push({
      id: s.id, code: s.student_code, name: s.full_name, status: s.status, universityId: s.university_id,
      university: s.university_name, universityShort: s.university_short_name, country: s.country_name,
      intake: [s.intake, s.academic_year].filter(Boolean).join(" · ") || null, cells,
    });
  }
  return out;
}

// ---------------------------------------------------------------- sheet rows (one per student with logged money)
export const loggedPayments = (student: MasterStudent, cats: readonly MasterCategory[]) => cats.flatMap((c) => student.cells[c].payments);
export const hasLogged = (student: MasterStudent, cats: readonly MasterCategory[]) => cats.some((c) => student.cells[c].payments.length > 0);
/** Students with at least one actual logged record in `cats` — the only rows a student sheet ever has. */
export const sheetRows = (students: MasterStudent[], cats: readonly MasterCategory[]) => students.filter((s) => hasLogged(s, cats));

/**
 * Row status over the actual records in `cats` (null when nothing is logged — such a student is not a row):
 * Awaiting = every record is still awaiting verification · Paid = every applicable, billed component is settled ·
 * Partial = money logged but not every component settled.
 */
export function rowStatus(student: MasterStudent, cats: readonly MasterCategory[]): MasterStatus | null {
  const live = loggedPayments(student, cats);
  if (!live.length) return null;
  if (live.every((p) => p.status === "logged")) return "awaiting";
  return cats.map((c) => student.cells[c]).filter((c) => c.billed).every((c) => c.settled) ? "paid" : "partial";
}

/** One sheet block (a component or a consolidated group): its actual records summed; null when nothing is logged. */
export type Summary = {
  /** Components with logged records, in sheet order. */
  categories: MasterCategory[];
  usd: number;
  inr: number;
  /** Latest payment date (ISO day). */
  lastPaidOn: string;
  /** "Multiple" when the records' modes differ. */
  mode: string;
  modes: string[];
  /** Logged records (bundled components count once each — their amounts are split, so nothing is double-counted). */
  count: number;
  awaiting: number;
};

export function summarize(student: MasterStudent, cats: readonly MasterCategory[], modeOf: (p: MasterPayment) => string): Summary | null {
  const live = loggedPayments(student, cats);
  if (!live.length) return null;
  const modes = [...new Set(live.map(modeOf))];
  return {
    categories: cats.filter((c) => student.cells[c].payments.length > 0),
    usd: sumMoney(cats.map((c) => student.cells[c].usd)),
    inr: sumMoney(cats.map((c) => student.cells[c].inr)),
    lastPaidOn: live.map((p) => p.paid_on).sort().at(-1)!,
    mode: modes.length > 1 ? "Multiple" : modes[0],
    modes,
    count: live.length,
    awaiting: live.filter((p) => p.status === "logged").length,
  };
}

/** Sheet 2 · Consolidated: the three blocks of one student. */
export type ConsolidatedRow = { course: Summary | null; hostel: Summary | null; personal: Summary | null };
export const consolidatedRow = (s: MasterStudent, modeOf: (p: MasterPayment) => string): ConsolidatedRow => ({
  course: summarize(s, COURSE_CATEGORIES, modeOf),
  hostel: summarize(s, ["hostel_fee"], modeOf),
  personal: summarize(s, ["personal_expenses"], modeOf),
});

/** Logged USD / INR totals over students for `cats` (each record once; USD and INR never converted). */
export function categoryTotals(rows: MasterStudent[], cats: readonly MasterCategory[]) {
  return {
    usd: sumMoney(rows.flatMap((s) => cats.map((c) => s.cells[c].usd))),
    inr: sumMoney(rows.flatMap((s) => cats.map((c) => s.cells[c].inr))),
  };
}

// ---------------------------------------------------------------- Sheet 2 · Separate Payments (transaction level)
export type MasterTransaction = {
  /** Stable row key. */
  key: string;
  student: MasterStudent;
  status: TxnStatus;
  /** Components in the transfer, in sheet order. */
  categories: MasterCategory[];
  /** Component records of the transfer (each record appears in exactly one transaction). */
  payments: MasterPayment[];
  usd: number;
  inr: number;
  paidOn: string;
  mode: string;
  reference: string | null;
  /** True when the components were linked by payment_group_id (bundled by the logger, 030) or the historical match. */
  bundled: boolean;
};

/**
 * Groups a student's actual records in `cats` into transactions, each record in exactly one row:
 *  1. Records sharing a payment_group_id (one bundled transfer recorded by log_combined_payment) → one row.
 *  2. Historical records without a group id are merged ONLY when student + date + reference + channel + mode +
 *     method all match AND the reference is non-empty AND the categories differ; otherwise each stays its own row.
 * There are no synthetic rows: every row is saved money.
 */
export function studentTransactions(student: MasterStudent, cats: readonly MasterCategory[], modeOf: (p: MasterPayment) => string): MasterTransaction[] {
  const order = (c: MasterCategory) => cats.indexOf(c);
  const groups = new Map<string, MasterPayment[]>();
  for (const p of loggedPayments(student, cats)) {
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

  return [...groups].map(([key, list]) => {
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
      paidOn: payments.map((p) => p.paid_on).sort().at(-1)!,
      mode: modes.length > 1 ? "Multiple" : modes[0],
      reference: refs.join(", ") || null,
      bundled: key.startsWith("g:") || key.startsWith("h:"),
    } satisfies MasterTransaction;
  });
}

/**
 * Separate Payments qualification over the five Second Instalment categories, read from actual transactions:
 *  - no transaction → excluded;
 *  - exactly ONE transaction that is purely Course & Processing and covers every applicable, billed course
 *    component (one consolidated transfer) → excluded;
 *  - anything else (a transaction covering only a subset, a Hostel / Personal Expenses transfer, or 2+ transfers) → included.
 */
export function isSeparatePayer(student: MasterStudent, txns: MasterTransaction[]) {
  if (!txns.length) return false;
  if (txns.length > 1) return true;
  const [t] = txns;
  const course = COURSE_CATEGORIES.filter((c) => student.cells[c].billed);
  const pureCourse = t.categories.every((c) => (COURSE_CATEGORIES as readonly string[]).includes(c));
  return !(course.length > 0 && pureCourse && course.every((c) => t.categories.includes(c)));
}

/** Separate Payments rows of one student: their actual transactions, or none unless they genuinely paid separately. */
export function separateTransactions(student: MasterStudent, modeOf: (p: MasterPayment) => string) {
  const txns = studentTransactions(student, SHEET2_CATEGORIES, modeOf);
  return isSeparatePayer(student, txns) ? txns : [];
}

/** Separate Payments rows of many students, latest payment first, then by student name. */
export function allSeparateTransactions(students: MasterStudent[], modeOf: (p: MasterPayment) => string) {
  return students.flatMap((s) => separateTransactions(s, modeOf)).sort((a, b) =>
    b.paidOn.localeCompare(a.paidOn) || a.student.name.localeCompare(b.student.name) || a.key.localeCompare(b.key));
}

/** Totals over the displayed transactions — every record counted once (equals the Excel SUM of the same rows). */
export function transactionTotals(rows: MasterTransaction[]) {
  return { usd: sumMoney(rows.map((r) => r.usd)), inr: sumMoney(rows.map((r) => r.inr)) };
}
