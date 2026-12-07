export const categories = { student: "Student", university: "University", travco_internal: "Travco Internal" } as const;
export const conditions = { none: "None", minor_only: "Minor only", non_goa_only: "Outside Goa only", dmd_only: "DMD only (not NEET qualified)" } as const;
export const statuses = { pending: "Pending", in_progress: "In Progress", completed: "Completed", not_applicable: "Not Applicable" } as const;
export type Category = keyof typeof categories;
export type Condition = keyof typeof conditions;
export const people = ["Child", "Mother", "Father"] as const;
export type Person = typeof people[number];
export type FileKind = "original" | "apostille";
export type SpecialKind = "student_passport" | "marksheet" | "name_diversion" | "test_schedule";
export type Status = keyof typeof statuses;
type Timed = { id: string; created_at: string; updated_at: string };
export type Stage = { stage_number: number; short_name: string; full_name: string };
export type VisaApostille = { student_id: string; grade: number; title: string; item_id: string | null; completed: boolean };
export type AdmissionProgress = { activated: boolean; completed_items: number; applicable_items: number; progress_pct: number };
/** Why a stage is locked (016): activation pending, an earlier stage open, or Admission Fee dues (Stage 06 only). */
export type StageLockReason = "activation" | "previous_stage" | "admission_dues";
/** 032: what a stage is for in its layout (Visa tab / Travel tab). Georgia: 04–05 visa, 06 departure; Russia: 03 visa, 05 departure. */
export type StageKind = "visa" | "departure";
export type AdmissionStage = Stage & AdmissionProgress & { student_id: string; status: "locked" | "in_progress" | "completed"; lock_reason: StageLockReason | null; stage_kind: StageKind | null };
/** 032: the student's visa stages and departure stage, read from the layout (never hard-coded stage numbers). */
export const visaStages = <T extends Pick<AdmissionStage, "stage_kind">>(stages: T[]) => stages.filter(stage => stage.stage_kind === "visa");
export const departureStage = <T extends Pick<AdmissionStage, "stage_kind" | "stage_number">>(stages: T[]) =>
  stages.find(stage => stage.stage_kind === "departure") ?? [...stages].sort((a, b) => a.stage_number - b.stage_number).at(-1);
export const stageLabel = (number: number) => String(number).padStart(2, "0");
export type StageTemplate = Stage & Timed & { code: string; sort_order: number; is_active: boolean };
type ChecklistFields = Timed & { tab_category: Category; title: string; is_folder: boolean; is_optional: boolean; requires_upload: boolean; condition_rule: Condition; sort_order: number };
export type ItemTemplate = ChecklistFields & { stage_template_id: string; parent_template_id: string | null; is_active: boolean; special_kind: SpecialKind | null; /** 025: stable code for per-university exclusions (e.g. EQE_APPLICATION). */ code: string | null; /** 031: template set (georgia_v2 = 6 stages / 22 steps). */ layout: DmsLayout;
  /** 047: required before visa submission (Visa Management readiness), its order and short label. */
  required_for_visa_readiness: boolean; visa_readiness_order: number | null; visa_readiness_label: string | null;
  /** 047: document slot configuration (snapshotted onto student items). */
  payment_category: PaymentCategoryKey | null; payment_file_role: PaymentFileRole | null; linked_travel_doc: LinkedTravelDoc | null;
  /** 049: the parent identity document this item holds (Mother / Father × Aadhaar / PAN / Passport); snapshotted onto items. */
  parent_identity_role?: ParentIdentityRole | null; parent_identity_doc?: ParentIdentityDoc | null };
export type Item = ChecklistFields & { payment_category: PaymentCategoryKey | null; special_kind: SpecialKind | null; person: Person | null; is_archived: boolean; apostille_status: "pending" | "apostille"; is_activation_payment: boolean; completed_before_exclusion: boolean; /** 031: stable step code on georgia_v2 root items. */ step_code: string | null; student_id: string; stage_number: number; stage_short_name: string; stage_full_name: string; parent_item_id: string | null; template_item_id: string | null; status: Status; assigned_to: string | null; remarks: string | null;
  /** 047: this item is the slot for that file role of its payment (null = the category's catch-all receipt slot). */
  payment_file_role: PaymentFileRole | null;
  /** 047: also satisfied by the student's current Travel record of this type. */
  linked_travel_doc: LinkedTravelDoc | null;
  /** 047: Not Applicable set by the document sync (TT Copy for Link Transfer only). */
  payment_auto_na: boolean;
  /** 049: parent identity slot (uploads here are read by parent OCR for the Affidavit Generator). */
  parent_identity_role?: ParentIdentityRole | null; parent_identity_doc?: ParentIdentityDoc | null };
export type ParentIdentityRole = "student" | "mother" | "father";
/** 051: `marksheet` = the Student's Class 12th Marksheet (Student only; DB check). */
export type ParentIdentityDoc = "aadhaar" | "pan" | "passport" | "marksheet";
export type LinkedTravelDoc = "flight_ticket" | "visa";
/**
 * 047: one row of v_student_document_links — a checklist item satisfied by a payment record (Payment Proof, TT Copy,
 * receipt) or a Travel record (flight ticket, visa), with the state derived in Postgres from the real payments, fee
 * balance and current files. Stages, Payments and Documents read this; never recompute it client-side.
 */
export type DocumentLinkState = "uploaded" | "missing" | "awaiting_payment" | "balance_due" | "not_required";
export type DocumentLink = {
  student_id: string; item_id: string; parent_item_id: string | null; stage_number: number; title: string;
  link_source: "payment" | "travel"; payment_category: PaymentCategoryKey | null; payment_file_role: PaymentFileRole | null;
  linked_travel_doc: LinkedTravelDoc | null; payments: number; wsfx_payments: number; link_payments: number;
  fee_currency: "INR" | "USD" | null; fee_remaining: number | null; fee_settled: boolean;
  /** Canonical student_dms_files ids satisfying the slot (may live on the payment, not on this item). */
  file_ids: string[]; travel_record_id: string | null; state: DocumentLinkState;
};
/** 047: one row of v_student_visa_requirements (layout configuration minus the student's university exceptions). */
export type VisaRequirement = { student_id: string; layout: DmsLayout; template_item_id: string; code: string | null; label: string; readiness_order: number };
/**
 * 031/032: checklist layout (public.dms_layouts). Every non-legacy layout is a step layout: numbered steps, each
 * holding one or more documents, no stage locks after Enrollment Activation. georgia_v2 = 6 stages / 21–22 steps,
 * russia_v1 = 5 stages / 11 steps.
 */
export type DmsLayout = "legacy" | "georgia_v2" | "russia_v1";
export const DMS_LAYOUTS: Record<DmsLayout, string> = { georgia_v2: "Georgia · 6 stages / numbered steps", russia_v1: "Russia · 5 stages / 11 steps", legacy: "Other countries · legacy checklist" };
export const isStepLayout = (layout: DmsLayout | null | undefined) => Boolean(layout) && layout !== "legacy";
export type StepStatus = "completed" | "in_progress" | "pending" | "not_applicable";
/**
 * 031: one row of student_dms_steps. A step is a root checklist item; its requirements are the non-folder items
 * of its subtree. display_number runs 1…N over the student's live steps, so excluded steps (EQE for DTMU / TSMU /
 * TMA) leave no gaps.
 */
export type DmsStep = {
  student_id: string; step_item_id: string; step_code: string | null; stage_number: number; title: string; sort_order: number;
  is_folder: boolean; required_items: number; completed_items: number; optional_items: number; current_files: number;
  status: StepStatus; display_number: number;
};
export type DmsFile = { file_kind: FileKind; payment_id: string | null; payment_file_role: PaymentFileRole | null; id: string; dms_item_id: string; student_id: string; file_name: string; storage_path: string; mime_type: string; file_size: number; version_number: number; is_current: boolean; replaced_by_file_id: string | null; uploaded_by: string; uploaded_at: string };
/** A counted step: mirrors student_stage_progress (013/016). Optional items and apostille slots never count. */
export const isCountedStep = (item: Item) =>
  !item.is_archived && !item.is_folder && !item.is_optional && (item.is_activation_payment || item.status !== "not_applicable");
/** Mirrors student_stage_progress (013): apostille slots are optional and never counted. */
export function progress(items: Item[]) {
  const applicable = items.filter(isCountedStep);
  const done = applicable.filter(item => item.status === "completed").length;
  const count = applicable.length;
  return { done, count, percent: count ? Math.round(100 * done / count) : 0 };
}

// ---------------------------------------------------------------- Payments (014)
export const PAYMENT_CATEGORY_KEYS = ["admission_fee", "first_instalment", "second_instalment", "documents_processing_fee", "trc_fee", "hostel_fee", "personal_expenses", "medical_charge"] as const;
export type PaymentCategoryKey = typeof PAYMENT_CATEGORY_KEYS[number];
export type PaymentCategory = {
  key: PaymentCategoryKey; display_name: string; expected_usd: number | null; expected_inr: number | null;
  fee_code: string; receipt_title: string; receipt_stage: number; sort_order: number;
  /** 022: channels the DB accepts (null = no channel, e.g. Admission Fee). */
  allowed_channels: PaymentChannel[] | null;
  /** 022: coverage note, e.g. "12 months" for the Hostel Fee. */
  coverage: string | null;
};
/** One row of v_payment_records. `currency` is what the student paid in; the ledger keeps the fee currency. */
export type PaymentRecord = {
  id: string; payment_ref: string; student_id: string; student_fee_id: string; category: PaymentCategoryKey | null;
  amount_usd: number | null; amount_inr: number | null; exchange_rate: number | null; currency: "INR" | "USD" | null;
  ledger_amount: number; ledger_currency: string; payment_method: string; transaction_reference: string | null; remarks: string | null;
  paid_at: string | null; paid_on: string; logged_at: string; logged_by: string | null;
  status: "logged" | "confirmed" | "rejected"; confirmed_at: string | null; confirmed_by: string | null; rejection_reason: string | null;
  legacy_receipt_path: string | null; receipt_file_id: string | null; receipt_path: string | null; receipt_file_name: string | null; receipt_item_id: string | null;
  payment_channel: PaymentChannel | null; payment_mode: string | null;
  swift_receipt_file_id: string | null; payment_proof_file_id: string | null; tt_copy_file_id: string | null;
  /** 030: shared by the separate component records of one combined payment. */
  payment_group_id: string | null;
};
export type PaymentChannel = "wsfx" | "link_payment";
/**
 * 030: Georgia / legacy default — Admission Fee and First Instalment are single cards; "Second Instalment" and
 * "Forex" group separate component categories (each keeps its own fee row, payments and applicable-fee override).
 * 032: the real plan is per layout (public.payment_layout_categories via get_student_dms.payment_layout, see
 * paymentPlan); this constant is only the fallback when a snapshot carries no configuration.
 */
export const PAYMENT_GROUPS = {
  second_instalment: { label: "Second Instalment", components: ["second_instalment", "documents_processing_fee", "trc_fee"] },
  forex: { label: "Forex", components: ["hostel_fee", "personal_expenses"] },
} as const satisfies Record<string, { label: string; components: readonly PaymentCategoryKey[] }>;
export type PaymentGroupKey = keyof typeof PAYMENT_GROUPS;
export const PAYMENT_GROUP_KEYS = Object.keys(PAYMENT_GROUPS) as PaymentGroupKey[];
/** UI names for grouped components (DB display names are unchanged). */
export const COMPONENT_LABELS: Partial<Record<PaymentCategoryKey, string>> = {
  second_instalment: "Second Course Fee", documents_processing_fee: "Documentation Fee", trc_fee: "TRC Fee",
  hostel_fee: "Hostel Fee", personal_expenses: "Personal Expenses", medical_charge: "Medical Charge",
};
/** 032: one row of get_student_dms.payment_layout (the student's layout, excluded categories removed). */
export type PaymentLayoutEntry = {
  category: PaymentCategoryKey; group_key: PaymentGroupKey | null; group_label: string | null; label: string | null;
  sort_order: number; is_optional: boolean;
};
export type PaymentGroupPlan = { key: PaymentGroupKey; label: string; components: PaymentCategoryKey[]; optional: PaymentCategoryKey[] };
/** 032: the student's Payments-tab cards: single-category cards, then component groups (serialisable). */
export type PaymentPlan = { singles: PaymentCategoryKey[]; groups: PaymentGroupPlan[] };
export function paymentPlan(layout: PaymentLayoutEntry[] | null | undefined, available: PaymentCategoryKey[]): PaymentPlan {
  const has = (key: PaymentCategoryKey) => available.includes(key);
  if (!layout?.length) {
    return {
      singles: (["admission_fee", "first_instalment"] as const).filter(has),
      groups: PAYMENT_GROUP_KEYS.map((key) => ({ key, label: PAYMENT_GROUPS[key].label, components: PAYMENT_GROUPS[key].components.filter(has), optional: [] }))
        .filter((g) => g.components.length > 0),
    };
  }
  const rows = [...layout].sort((a, b) => a.sort_order - b.sort_order).filter((row) => has(row.category));
  const groups: PaymentGroupPlan[] = [];
  for (const row of rows) {
    if (!row.group_key) continue;
    let group = groups.find((g) => g.key === row.group_key);
    if (!group) groups.push(group = { key: row.group_key, label: row.group_label ?? PAYMENT_GROUPS[row.group_key]?.label ?? row.group_key, components: [], optional: [] });
    group.components.push(row.category);
    if (row.is_optional) group.optional.push(row.category);
  }
  return { singles: rows.filter((row) => !row.group_key).map((row) => row.category), groups };
}
export const groupOf = (plan: PaymentPlan, key: PaymentCategoryKey | null | undefined): PaymentGroupPlan | null =>
  key ? plan.groups.find((g) => g.components.includes(key)) ?? null : null;
export const groupByKey = (plan: PaymentPlan, key: PaymentGroupKey): PaymentGroupPlan | null => plan.groups.find((g) => g.key === key) ?? null;
export const categoryLabel = (category: Pick<PaymentCategory, "key" | "display_name">) =>
  COMPONENT_LABELS[category.key] ?? category.display_name;
/** 'link_payment' is the stored value (backward compatible); the UI calls it "Link Transfer" (022). */
export const PAYMENT_CHANNELS: Record<PaymentChannel, string> = { wsfx: "WSFX", link_payment: "Link Transfer" };
/** Channels a category accepts (022), e.g. ["wsfx"] for Documents Processing, ["link_payment"] for Hostel. */
export const categoryChannels = (category: Pick<PaymentCategory, "allowed_channels"> | null | undefined): PaymentChannel[] =>
  category?.allowed_channels?.length ? category.allowed_channels : ["wsfx", "link_payment"];
export const channelSummary = (channels: PaymentChannel[]) =>
  channels.length === 1 ? `${PAYMENT_CHANNELS[channels[0]]} only` : channels.map((c) => PAYMENT_CHANNELS[c]).join(" or ");
/** Files linked to one payment record (016). Receipts complete the category's receipt task. */
export type PaymentFileRole = "receipt" | "swift_receipt" | "payment_proof" | "tt_copy";
export const PAYMENT_FILE_ROLES: Record<PaymentFileRole, string> = { receipt: "Receipt", swift_receipt: "Swift Receipt", payment_proof: "Payment Proof", tt_copy: "TT Copy" };
/** Extra proof files each category offers beside its receipt. */
export const CATEGORY_FILE_ROLES: Record<PaymentCategoryKey, PaymentFileRole[]> = {
  admission_fee: ["payment_proof", "swift_receipt", "receipt"],
  first_instalment: ["payment_proof", "tt_copy", "receipt"],
  second_instalment: ["payment_proof", "tt_copy", "receipt"],
  documents_processing_fee: ["payment_proof", "tt_copy", "receipt"],
  trc_fee: ["payment_proof", "tt_copy", "receipt"],
  hostel_fee: ["payment_proof", "receipt"],
  personal_expenses: ["payment_proof", "tt_copy", "receipt"],
  medical_charge: ["payment_proof", "tt_copy", "receipt"],
};
/** Admission Fee terms + balance from get_student_dms (016). Amounts are INR. */
export type AdmissionFeeState = {
  fee_id: string; payment_type: "full" | "upfront"; original_inr: number; discount_inr: number; net_inr: number;
  received_inr: number; pending_inr: number; remaining_inr: number; status: string;
  dues_cleared_at: string | null; dues_cleared_by: string | null;
};
/**
 * 029: one row per payment category from v_student_fee_balances. applicable_fee = revised amount ?? default;
 * outstanding_balance = applicable_fee − total_received (verified). Amounts are in the category's currency.
 */
export type FeeBalance = {
  student_id: string; fee_category: PaymentCategoryKey; fee_code: string; display_name: string; sort_order: number;
  /** 032: null for an optional component (Russia Personal Expenses) whose amount has not been set yet. */
  student_fee_id: string | null; currency: "INR" | "USD"; default_amount: number | null; applicable_fee: number | null; is_revised: boolean;
  total_received: number; awaiting_verification: number; outstanding_balance: number; payment_status: "paid" | "partial" | "pending";
  revision_reason: string | null; revised_by: string | null; revised_at: string | null;
  /** 032: optional in the student's layout — never blocks its card. */
  is_optional?: boolean;
};
/** 029: insert-only audit of student-specific fee edits. */
export type FeeRevision = {
  id: string; student_id: string; fee_category: PaymentCategoryKey; currency: "INR" | "USD";
  previous_amount: number; revised_amount: number; default_amount: number; reason: string | null;
  changed_by: string | null; changed_at: string;
};
export type PaymentInvoice = {
  id: string; student_id: string; payment_id: string | null; invoice_number: string; version: number;
  payment_category: PaymentCategoryKey; payment_type: "full" | "upfront"; original_fee_inr: number; discount_inr: number;
  amount_received_inr: number; remaining_balance_inr: number; notice_text: string; created_at: string; created_by: string | null;
};
/** 047: the category's receipt slot (explicit `receipt` role, or the catch-all item of layouts without role slots). */
export const paymentReceiptItem = (items: readonly Item[], category: PaymentCategoryKey | null | undefined): Item | null =>
  category ? items.find((i) => i.payment_category === category && !i.is_archived && !i.is_folder && (i.payment_file_role ?? "receipt") === "receipt") ?? null : null;
/**
 * 047: where a payment file of this role is stored — its own slot when the layout has one (Georgia Stage 02 Payment
 * Proof / TT Copy), else the receipt slot. register_dms_file refuses any other item (PAYMENT_FILE_SLOT).
 */
export const paymentFileItem = (items: readonly Item[], category: PaymentCategoryKey | null | undefined, role: PaymentFileRole): Item | null =>
  (category ? items.find((i) => i.payment_category === category && !i.is_archived && !i.is_folder && i.payment_file_role === role) : null)
    ?? paymentReceiptItem(items, category);
export const DOCUMENT_LINK_LABELS: Record<DocumentLinkState, string> = {
  uploaded: "Uploaded", missing: "Missing", awaiting_payment: "Log payment first", balance_due: "Balance due", not_required: "Not required",
};

/** Payments a receipt can be attached to (logged or confirmed, newest first). */
export const receiptEligible = (payments: PaymentRecord[], category: PaymentCategoryKey) =>
  payments.filter(payment => payment.category === category && payment.status !== "rejected");

/**
 * Payment receipts / proofs belong to Payments (016), never to Stages: the five category receipts plus
 * receipt-type checklist items outside the categories (e.g. Second Instalment Receipt, Visa Payment Receipt).
 */
export const isPaymentDocument = (item: Pick<Item, "payment_category" | "is_activation_payment" | "title" | "is_folder">) =>
  !item.is_folder && (Boolean(item.payment_category) || item.is_activation_payment || /\b(receipt|payment proof)\b/i.test(item.title));

// ---------------------------------------------------------------- Global step numbering (020)
export const CATEGORY_ORDER: Category[] = ["student", "university", "travco_internal"];
const CATEGORY_RANK: Record<Category, number> = { student: 0, university: 1, travco_internal: 2 };
/**
 * Display order inside a stage: Initial Payment (activation) first, then Student → University → Travco Internal,
 * then template order. The Test Schedule shares a sort order with early items and follows Document Collection.
 */
export const taskOrder = (a: Item, b: Item) => Number(b.is_activation_payment) - Number(a.is_activation_payment)
  || CATEGORY_RANK[a.tab_category] - CATEGORY_RANK[b.tab_category]
  || a.sort_order - b.sort_order
  || Number(b.special_kind === "test_schedule") - Number(a.special_kind === "test_schedule")
  || a.id.localeCompare(b.id);

export type StepIndex = { numbers: Map<string, number>; done: number; total: number; percent: number };
/**
 * Continuous step numbers (1…N) across all six stages, in the same order Stages renders them: stage → column
 * (Student, University, Travco Internal) → checklist tree (folder children and Name Diversion people follow
 * their parent). Only counted steps get a number, so excluded items (e.g. minor-only documents for adults)
 * and optional items leave no gaps. `done` matches student_stage_progress (activation needs Gate 0).
 */
export function indexSteps(items: Item[], activated: boolean): StepIndex {
  const live = items.filter(item => !item.is_archived).sort(taskOrder);
  const ids = new Set(live.map(item => item.id));
  const children = new Map<string | null, Item[]>();
  for (const item of live) {
    const key = item.parent_item_id && ids.has(item.parent_item_id) ? item.parent_item_id : null;
    children.set(key, [...(children.get(key) ?? []), item]);
  }
  const numbers = new Map<string, number>();
  let done = 0;
  const visit = (item: Item) => {
    if (isCountedStep(item)) {
      numbers.set(item.id, numbers.size + 1);
      if (item.status === "completed" && (!item.is_activation_payment || activated)) done += 1;
    }
    for (const child of children.get(item.id) ?? []) visit(child);
  };
  const roots = children.get(null) ?? [];
  const stages = [...new Set(roots.map(item => item.stage_number))].sort((a, b) => a - b);
  for (const stage of stages) for (const root of roots) if (root.stage_number === stage) visit(root);
  const total = numbers.size;
  return { numbers, done, total, percent: total ? Math.round(100 * done / total) : 0 };
}
export const stepLabel = (n: number) => `#${String(n).padStart(2, "0")}`;

// ---------------------------------------------------------------- Step layouts (031 Georgia · 032 Russia)
export const stepStatusLabel: Record<StepStatus, string> = { completed: "Completed", in_progress: "In Progress", pending: "Pending", not_applicable: "Not Applicable" };
/** The step's items: the root itself when it is a single document, otherwise every item below it. */
export function stepItems(items: Item[], stepItemId: string): Item[] {
  const live = items.filter(item => !item.is_archived);
  const out: Item[] = [];
  const visit = (id: string) => { for (const child of live.filter(item => item.parent_item_id === id)) { out.push(child); visit(child.id); } };
  const root = live.find(item => item.id === stepItemId);
  if (root) { out.push(root); visit(root.id); }
  return out;
}
/**
 * Live steps in order with their display number (1…N). Matches student_dms_steps.display_number; a step whose every
 * document is not applicable is hidden and skipped, so numbering never has gaps.
 */
export type NumberedStep = DmsStep & { number: number };
export const liveSteps = (steps: DmsStep[]): NumberedStep[] => steps.filter(step => step.status !== "not_applicable")
  .sort((a, b) => a.display_number - b.display_number).map((step, index) => ({ ...step, number: index + 1 }));
/** Current step: first incomplete step in display order (the student's actual next action). */
export const nextStep = (steps: DmsStep[]) => liveSteps(steps).find(step => step.status !== "completed") ?? null;
export function stepTotals(steps: DmsStep[]) {
  const live = liveSteps(steps);
  const done = live.filter(step => step.status === "completed").length;
  return { done, total: live.length, percent: live.length ? Math.round(100 * done / live.length) : 0 };
}
