// Finance Master (/finance/master) shared model: types + category mapping (server + client safe).
import type { PaymentCategoryKey, PaymentChannel } from "@/lib/dms";
import type { CurrencyCode } from "@/types/database";

/** Sheet 1 — payment_categories.key → column label. */
export const SHEET1_CATEGORIES = ["admission_fee", "first_instalment"] as const satisfies readonly PaymentCategoryKey[];
/** Sheet 2 — the five Second Instalment components, always kept separate (never summed together). */
export const SHEET2_CATEGORIES = ["second_instalment", "documents_processing_fee", "hostel_fee", "trc_fee", "personal_expenses"] as const satisfies readonly PaymentCategoryKey[];
export type MasterCategory = (typeof SHEET1_CATEGORIES)[number] | (typeof SHEET2_CATEGORIES)[number];

export type MasterStatus = "paid" | "partial" | "pending";

/** One payment_transactions row (via v_payment_records). */
export type MasterPayment = {
  id: string;
  payment_ref: string;
  amount_usd: number | null;
  amount_inr: number | null;
  ledger_amount: number;
  ledger_currency: string;
  paid_on: string;
  paid_at: string | null;
  payment_method: string;
  payment_channel: PaymentChannel | null;
  payment_mode: string | null;
  reference_number: string | null;
  notes: string | null;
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
  hostel_fee: "Hostel Fee",
  trc_fee: "TRC Fee",
  personal_expenses: "Personal Expenses",
};
