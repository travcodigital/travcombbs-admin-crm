import type { StageTemplate,ItemTemplate,Item,DmsFile,AdmissionStage,AdmissionProgress,VisaApostille } from "@/lib/dms";
/**
 * Supabase database types for supabase/migrations/001_initial_schema.sql.
 *
 * Covers migrations 001–003. Hand-maintained in the exact shape `supabase gen types typescript` emits, so
 * it can be swapped for the generated file at any time:
 *   npx supabase gen types typescript --project-id <ref> --schema public > src/types/database.ts
 * Keep this file in sync with every migration.
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

type Timestamps = { created_at: string; updated_at: string };

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------
export type AppRole = "super_admin" | "processing_manager" | "processing_executive" | "accounts_finance" | "payment_department" | "visa_department";
export type TestScheduleStatus = "pending" | "passed" | "rescheduled";
export type RefundCurrency = "INR" | "USD" | "EUR";
export type StudentRefund = {
  id: string; student_id: string; refund_amount: number; currency: RefundCurrency;
  refund_date: string; refund_method: string; reference_no: string | null; reason: string;
  notes: string | null; receipt_path: string | null; refunded_by: string; is_active: boolean;
  restored_at: string | null; restored_by: string | null; restore_reason: string | null; created_at: string;
};
export type RefundRow = StudentRefund & {
  full_name: string; phone: string | null; student_code: string; university_id: string;
  university_short_name: string; university_name: string; country_name: string; country_code: string; processed_by: string;
};

export type StudentStatus = "refunded" | "active" | "on_hold" | "withdrawn" | "completed";
export type StageStatus = "locked" | "in_progress" | "completed";
export type StepStatus = "locked" | "pending" | "completed" | "not_applicable";
export type PaymentGate = "none" | "specific_fees" | "all_fees";
export type DocumentStatus = "locked" | "pending_upload" | "uploaded" | "in_review" | "approved" | "rejected";
export type DocumentKind = "checklist" | "additional_request";
export type CurrencyCode = "INR" | "USD" | "EUR" | "GEL" | "RUB";
export type FeeStatus = "locked" | "due" | "partially_paid" | "paid" | "waived";
export type TransactionStatus = "pending_verification" | "verified" | "rejected";
export type PaymentMethod = "bank_transfer" | "upi" | "card" | "cheque" | "cash" | "wire_transfer" | "other";
export type SyncDirection = "outbound" | "inbound";
export type SyncStatus = "queued" | "in_flight" | "succeeded" | "failed" | "skipped";
export type InterviewKind = "interview" | "grammar_test";
export type InterviewStatus = "scheduled" | "completed" | "no_show" | "cancelled";
export type InterviewMode = "online" | "in_person" | "phone";
export type PaymentState = "gate0_pending" | "partially_paid" | "fully_paid";
export type EqeStatus = "not_started" | "in_progress" | "completed" | "not_applicable";

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------
/** 052 + 055: CRM access model — exactly one permanent Owner; everyone else Admin (`standard` before 055). */
export type CrmRole = "owner" | "admin";
export type CrmUserStatus = "active" | "removed";

export type ProfileRow = {
  id: string;
  email: string;
  full_name: string | null;
  /** Legacy department role (activity `actor_role` only; no access meaning since 026). */
  role: AppRole;
  /** Kept in step with `status` by the 052 guard trigger. */
  is_active: boolean;
  phone: string | null;
  avatar_url: string | null;
  /** 052 (written only by DB triggers / Owner RPCs). */
  crm_role: CrmRole;
  status: CrmUserStatus;
  created_by: string | null;
  removed_at: string | null;
  removed_by: string | null;
} & Timestamps;

/** 052: immutable snapshot written only by delete_student_permanently; SELECT = Owner only. */
export type DeletedStudentLogRow = {
  id: string;
  student_id_snapshot: string;
  student_name: string;
  trv_id: string | null;
  country_name: string | null;
  country_code: string | null;
  university_name: string | null;
  university_code: string | null;
  deleted_by_user_id: string | null;
  deleted_by_name: string;
  deleted_by_email: string;
  deleted_at: string;
};

/** 055: immutable, Owner-only Activity Logs entry (snapshots; written only by database triggers). */
export type SystemActivityLogRow = {
  id: string;
  action: string;
  category: import("@/lib/activity-log-model").ActivityCategory;
  entity_type: string;
  entity_id: string | null;
  entity_label: string;
  summary: string;
  metadata: Record<string, Json>;
  actor_user_id: string | null;
  actor_name: string;
  actor_email: string;
  actor_role: CrmRole;
  created_at: string;
};
export type SystemActivityFeed = {
  total: number;
  counts: Partial<Record<SystemActivityLogRow["category"], number>>;
  actors: { id: string; name: string; email: string }[];
  rows: SystemActivityLogRow[];
};

/** 052 RPC shapes. */
export type CrmUserSummary = {
  id: string; full_name: string | null; email: string; role: CrmRole; status: CrmUserStatus;
  created_at: string; created_by: string | null; removed_at: string | null; removed_by: string | null;
};
export type CrmMyStatus = {
  id: string; email: string; full_name: string | null; role: CrmRole; status: CrmUserStatus; legacy_role: AppRole; created_at: string;
  /** 053: a verified TOTP factor exists / the session meets it (aal2, or no factor). Absent before 053. */
  mfa_enrolled?: boolean; mfa_satisfied?: boolean;
};
export type LoginAttemptState = { allowed: boolean; failures: number; retry_after_seconds: number };

export type CountryRow = { id: string; code: string; name: string; is_active: boolean; /** 031: checklist layout for this country's students. */ dms_layout: import("@/lib/dms").DmsLayout } & Timestamps;

export type WorkflowTemplateRow = {
  id: string;
  country_id: string;
  code: string;
  version: number;
  name: string;
  description: string | null;
  is_active: boolean;
} & Timestamps;

export type WorkflowStageTemplateRow = {
  id: string;
  workflow_template_id: string;
  stage_number: number;
  code: string;
  name: string;
  description: string | null;
  sla_days: number | null;
} & Timestamps;

export type WorkflowStepTemplateRow = {
  id: string;
  stage_template_id: string;
  step_number: number;
  code: string;
  name: string;
  description: string | null;
  is_optional: boolean;
  payment_gate: PaymentGate;
  required_fee_codes: string[];
  required_document_codes: string[];
  milestone: string | null;
  sla_days: number | null;
} & Timestamps;

export type DocumentTemplateRow = {
  id: string;
  workflow_template_id: string;
  stage_template_id: string;
  code: string;
  name: string;
  description: string | null;
  is_required: boolean;
  sort_order: number;
} & Timestamps;

export type UniversityRow = {
  id: string;
  country_id: string;
  workflow_template_id: string;
  code: string;
  name: string;
  short_name: string;
  city: string | null;
  default_course: string;
  is_active: boolean;
  /** 025: order on country pages and pickers (then name). */
  display_order: number;
  /** 025: dms_item_templates.code values never provisioned for this university's students (e.g. EQE_APPLICATION). */
  excluded_doc_codes: string[];
  /** 025: payment_categories.key values that do not apply (never admission_fee). */
  excluded_payment_categories: string[];
  /** 031: generated — false when EQE_APPLICATION / EQE_DOCUMENT are excluded (DTMU, TSMU, TMA). */
  readonly requires_eqe: boolean;
} & Timestamps;

export type FeeStructureRow = {
  id: string;
  university_id: string;
  name: string;
  version: number;
  is_active: boolean;
  effective_from: string;
} & Timestamps;

export type FeeStructureItemRow = {
  id: string;
  fee_structure_id: string;
  code: string;
  name: string;
  sequence: number;
  amount: number;
  currency: CurrencyCode;
  is_gate: boolean;
  unlock_after_step_code: string | null;
  unlock_after_fee_code: string | null;
} & Timestamps;

export type StudentRow = {
  is_goa_resident: boolean;
  is_minor_override: boolean;
  dms_stages: import("@/lib/dms").Stage[] | null;
  id: string;
  student_code: string;
  first_name: string;
  last_name: string | null;
  full_name: string;
  email: string | null;
  phone: string | null;
  passport_number: string | null;
  passport_updated: boolean;
  /** 016: synced with the Stage 01 Test Schedule task via set_test_schedule_status. */
  test_schedule_status: TestScheduleStatus;
  /** 019: scheduled test date & time (IST in the UI). Written with the status by set_test_schedule_status. */
  test_schedule_at: string | null;
  test_schedule_updated_at: string | null;
  test_schedule_updated_by: string | null;
  date_of_birth: string | null;
  gender: "male" | "female" | "other" | null;
  nationality: string;
  guardian_name: string | null;
  guardian_phone: string | null;
  address: string | null;
  intake: string | null;
  course: string | null;
  academic_year: string | null;
  city: string | null;
  state: string | null;
  university_id: string;
  workflow_template_id: string;
  fee_structure_id: string;
  status: StudentStatus;
  current_stage_number: number;
  gate0_cleared_at: string | null;
  completed_at: string | null;
  assigned_executive_id: string | null;
  assigned_manager_id: string | null;
  external_partner_id: string | null;
  notes: string | null;
  created_by: string | null;
  /** 021: residence (state/city are mirrored into `state`/`city`, which drive Goa residency). */
  residential_country: string | null;
  residential_state: string | null;
  residential_city: string | null;
  passport_status: PassportStatus | null;
  aadhaar_number: string | null;
  mother_passport_no: string | null;
  father_passport_no: string | null;
  /** 021: MD = NEET qualified · DMD = not NEET qualified (adds the Stage 04 Undertaking). */
  neet_qualification: NeetQualification;
  /** 025: snapshot of the university's exceptions at enrollment (system-controlled). */
  excluded_doc_codes: string[];
  excluded_payment_categories: string[];
  /** 031: snapshot of the country's checklist layout at enrollment (system-controlled). */
  dms_layout: import("@/lib/dms").DmsLayout;
  /** 027: alternative mobile + structured parents' contact (guardian_* stays the Guardian contact). */
  alternate_phone: string | null;
  father_name: string | null;
  father_phone: string | null;
  mother_name: string | null;
  mother_phone: string | null;
} & Timestamps;
/** 037: no_passport | applied | active | renewal_required ("pending" = legacy, shown as No Passport). */
export type PassportStatus = "no_passport" | "applied" | "active" | "renewal_required" | "pending";
export type NeetQualification = "MD" | "DMD";

/** 042: one generated affidavit version (append-only). Files: student-documents/affidavits/<student_id>/<id>/… */
export type AffidavitPdfStatus = "ready" | "unavailable" | "failed";
export type StudentGeneratedAffidavitRow = {
  id: string;
  student_id: string;
  template_slug: string;
  affidavit_name: string;
  /** 1, 2, 3… per (student_id, template_slug); regenerating never overwrites an earlier version. */
  version: number;
  /** Exact values (resolved + manually entered, cleaned, before formatting) used for this document. */
  input_snapshot: Record<string, string>;
  docx_storage_path: string;
  docx_file_size: number;
  pdf_storage_path: string | null;
  pdf_file_size: number | null;
  pdf_status: AffidavitPdfStatus;
  pdf_error: string | null;
  generated_by: string | null;
  created_at: string;
};

/**
 * 043 + 044: Saved Person Details — one row per (student_id, person_role) for student / mother / father, read by the
 * affidavit generator (priority: saved value → students column → manual). Written only by save_affidavit_person_profile.
 * passport_name: the student's own passport name; for a parent, that parent's name as printed on the STUDENT's passport.
 */
export type StudentNameDiversionProfileRow = {
  id: string;
  student_id: string;
  person_role: "student" | "mother" | "father";
  passport_name: string | null;
  aadhaar_name: string | null;
  pan_name: string | null;
  bank_statement_name: string | null;
  marksheet_name: string | null;
  aadhaar_number: string | null;
  pan_number: string | null;
  nationality: string | null;
  /** ISO yyyy-mm-dd. */
  date_of_birth: string | null;
  passport_number: string | null;
  passport_issue_date: string | null;
  passport_expiry_date: string | null;
  passport_issuing_authority: string | null;
  passport_address: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type StudentStageRow = {
  id: string;
  student_id: string;
  stage_template_id: string | null;
  stage_number: number;
  code: string;
  name: string;
  description: string | null;
  sla_days: number | null;
  status: StageStatus;
  unlocked_at: string | null;
  completed_at: string | null;
} & Timestamps;

export type StudentStepRow = {
  id: string;
  student_id: string;
  student_stage_id: string;
  step_template_id: string | null;
  stage_number: number;
  step_number: number;
  code: string;
  name: string;
  description: string | null;
  is_optional: boolean;
  payment_gate: PaymentGate;
  required_fee_codes: string[];
  required_document_codes: string[];
  milestone: string | null;
  sla_days: number | null;
  status: StepStatus;
  unlocked_at: string | null;
  completed_at: string | null;
  completed_by: string | null;
  completion_note: string | null;
} & Timestamps;

export type StudentFeeRow = {
  id: string;
  student_id: string;
  fee_item_id: string | null;
  code: string;
  name: string;
  sequence: number;
  amount: number;
  currency: CurrencyCode;
  is_gate: boolean;
  unlock_after_step_code: string | null;
  unlock_after_fee_code: string | null;
  status: FeeStatus;
  amount_paid: number;
  unlocked_at: string | null;
  paid_at: string | null;
  due_date: string | null;
  /** Set by 015 when a removed fee (Third Installment) is kept only for its payment history. */
  retired_at: string | null;
  /** 016 Admission Fee terms. `amount` is the net fee; `original_amount` is set once a discount applies. */
  payment_type: "full" | "upfront";
  original_amount: number | null;
  discount_inr: number;
  admission_dues_cleared_at: string | null;
  admission_dues_cleared_by: string | null;
} & Timestamps;

export type StudentDocumentRow = {
  id: string;
  student_id: string;
  student_stage_id: string | null;
  document_template_id: string | null;
  kind: DocumentKind;
  code: string;
  name: string;
  description: string | null;
  tags: string[];
  stage_number: number | null;
  is_required: boolean;
  sort_order: number;
  status: DocumentStatus;
  current_version: number;
  storage_path: string | null;
  file_name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  unlocked_at: string | null;
  uploaded_by: string | null;
  uploaded_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  request_note: string | null;
  requested_by: string | null;
  due_date: string | null;
} & Timestamps;

export type StudentDocumentVersionRow = {
  id: string;
  student_document_id: string;
  student_id: string;
  version: number;
  storage_path: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number | null;
  uploaded_by: string | null;
  uploaded_at: string;
  review_status: DocumentStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
};

export type PaymentTransactionRow = {
  id: string;
  student_id: string;
  student_fee_id: string;
  amount: number;
  currency: CurrencyCode;
  payment_method: PaymentMethod;
  reference_number: string | null;
  paid_on: string;
  receipt_path: string | null;
  notes: string | null;
  status: TransactionStatus;
  category: import("@/lib/dms").PaymentCategoryKey | null;
  payment_ref: string;
  amount_usd: number | null;
  amount_inr: number | null;
  exchange_rate: number | null;
  paid_currency: CurrencyCode | null;
  paid_at: string | null;
  payment_channel: import("@/lib/dms").PaymentChannel | null;
  payment_mode: string | null;
  swift_receipt_file_id: string | null;
  payment_proof_file_id: string | null;
  tt_copy_file_id: string | null;
  /** 030: shared by the per-component records of one combined payment (log_combined_payment). */
  payment_group_id: string | null;
  logged_by: string | null;
  logged_at: string;
  verified_by: string | null;
  verified_at: string | null;
  rejection_reason: string | null;
} & Timestamps;

export type ActivityLogRow = {
  id: number;
  student_id: string | null;
  actor_id: string | null;
  actor_role: AppRole | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: Json;
  created_at: string;
};

export type PartnerSyncLogRow = {
  id: string;
  student_id: string | null;
  partner_name: string;
  direction: SyncDirection;
  entity_type: string;
  entity_id: string | null;
  status: SyncStatus;
  attempt: number;
  payload: Json | null;
  response: Json | null;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
};

export type UniversityCatalogRow = {
  id: string;
  code: string;
  name: string;
  short_name: string;
  city: string | null;
  is_active: boolean;
  country_id: string;
  country_code: string;
  country_name: string;
  workflow_template_id: string;
  workflow_name: string;
  workflow_version: number;
  fee_structure_id: string | null;
  fee_structure_name: string | null;
  fee_item_count: number;
  fee_totals: Json;
  stage_count: number;
  step_count: number;
  document_count: number;
};

export type StudentOverviewRow = {
  id: string;
  student_code: string;
  first_name: string;
  last_name: string | null;
  full_name: string;
  email: string | null;
  phone: string | null;
  guardian_phone: string | null;
  passport_number: string | null;
  gender: "male" | "female" | "other" | null;
  date_of_birth: string | null;
  nationality: string;
  city: string | null;
  state: string | null;
  course: string | null;
  academic_year: string | null;
  intake: string | null;
  status: StudentStatus;
  current_stage_number: number;
  gate0_cleared_at: string | null;
  completed_at: string | null;
  assigned_executive_id: string | null;
  assigned_executive_name: string | null;
  assigned_executive_email: string | null;
  external_partner_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  university_id: string;
  university_code: string;
  university_name: string;
  university_short_name: string;
  country_name: string;
  current_stage_name: string | null;
  total_steps: number;
  completed_steps: number;
  next_step_id: string | null;
  next_step_name: string | null;
  next_step_code: string | null;
  next_step_stage_number: number | null;
  next_step_number: number | null;
  next_step_unlocked_at: string | null;
  docs_total: number;
  docs_locked: number;
  docs_pending_upload: number;
  docs_awaiting_review: number;
  docs_rejected: number;
  docs_approved: number;
  fees_total: number;
  fees_paid: number;
  fees_due: number;
  gate_fee_status: FeeStatus | null;
  payment_state: PaymentState;
  fee_totals: { currency: CurrencyCode; total: number; paid: number }[];
  eqe_status: EqeStatus;
  payments_awaiting_verification: number;
};

export type StudentInterviewRow = {
  id: string;
  student_id: string;
  kind: InterviewKind;
  scheduled_at: string;
  duration_minutes: number;
  mode: InterviewMode;
  location: string | null;
  notes: string | null;
  status: InterviewStatus;
  outcome_note: string | null;
  created_by: string | null;
  updated_by: string | null;
} & Timestamps;

// ---------------------------------------------------------------------------
// Insert / Update helpers
// ---------------------------------------------------------------------------
type Optional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;
type Table<Row, Insert, Update = Partial<Insert>> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
};
type TemplateInsert<R, Req extends keyof R> = Pick<R, Req> &
  Partial<Omit<R, Req | "id" | "created_at" | "updated_at">> & { id?: string };

export type StudentInsert = Pick<StudentRow, "first_name" | "university_id"> &
  Partial<
    Pick<
      StudentRow,
      | "last_name" | "email" | "phone" | "passport_number" | "date_of_birth" | "gender" | "nationality"
      | "guardian_name" | "guardian_phone" | "address" | "intake" | "notes" | "external_partner_id"
      | "course" | "academic_year" | "city" | "state" | "passport_updated" | "is_goa_resident" | "is_minor_override"
      | "assigned_executive_id" | "assigned_manager_id"
      | "residential_country" | "residential_state" | "residential_city" | "passport_status" | "aadhaar_number"
      | "mother_passport_no" | "father_passport_no" | "neet_qualification"
      | "alternate_phone" | "father_name" | "father_phone" | "mother_name" | "mother_phone"
    >
  >;
export type StudentUpdate = Partial<Omit<StudentInsert, "university_id">>;

export type Database = {
  __InternalSupabase: { PostgrestVersion: "12" };
  public: {
    Tables: {
      dms_stage_templates: Table<StageTemplate,TemplateInsert<StageTemplate,"stage_number"|"code"|"short_name"|"full_name">>;
      dms_item_templates: Table<ItemTemplate,TemplateInsert<ItemTemplate,"stage_template_id"|"tab_category"|"title">>;
      student_dms_items: Table<Item,never,never>;
      student_dms_files: Table<DmsFile,never,never>;
      payment_categories: Table<import("@/lib/dms").PaymentCategory,never,never>;
      app_settings: Table<{ key: "usd_to_inr_rate"; value: number; updated_at: string; updated_by: string | null },never,never>;
      payment_invoices: Table<import("@/lib/dms").PaymentInvoice,never,never>;
      // 029: written only by set_student_fee_amount.
      student_fee_overrides: Table<{ student_id: string; fee_category: string; revised_amount: number; original_default_amount: number;
        currency: CurrencyCode; reason: string | null; created_at: string; updated_by: string | null; updated_at: string },never,never>;
      student_fee_override_audit: Table<import("@/lib/dms").FeeRevision,never,never>;
      payment_audit_logs: Table<{ id: number; payment_id: string; student_id: string | null; action: "create" | "confirm" | "reject" | "edit" | "delete";
        actor_id: string | null; actor_role: AppRole | null; reason: string | null; before: Json | null; after: Json | null; created_at: string },never,never>;
      profiles: Table<ProfileRow, Optional<ProfileRow, "full_name" | "role" | "is_active" | "phone" | "avatar_url" | "created_at" | "updated_at" | "crm_role" | "status" | "created_by" | "removed_at" | "removed_by">, Partial<Pick<ProfileRow, "full_name" | "phone" | "avatar_url">>>;
      // 052: Owner-only SELECT; never written by clients.
      deleted_students_log: Table<DeletedStudentLogRow, never, never>;
      // 055: Owner-only SELECT; written only by database triggers.
      system_activity_logs: Table<SystemActivityLogRow, never, never>;
      countries: Table<CountryRow, TemplateInsert<CountryRow, "code" | "name">>;
      workflow_templates: Table<WorkflowTemplateRow, TemplateInsert<WorkflowTemplateRow, "country_id" | "code" | "name">>;
      workflow_stage_templates: Table<WorkflowStageTemplateRow, TemplateInsert<WorkflowStageTemplateRow, "workflow_template_id" | "stage_number" | "code" | "name">>;
      workflow_step_templates: Table<WorkflowStepTemplateRow, TemplateInsert<WorkflowStepTemplateRow, "stage_template_id" | "step_number" | "code" | "name">>;
      document_templates: Table<DocumentTemplateRow, TemplateInsert<DocumentTemplateRow, "workflow_template_id" | "stage_template_id" | "code" | "name">>;
      universities: Table<UniversityRow, TemplateInsert<UniversityRow, "country_id" | "workflow_template_id" | "code" | "name" | "short_name">>;
      fee_structures: Table<FeeStructureRow, TemplateInsert<FeeStructureRow, "university_id" | "name">>;
      fee_structure_items: Table<FeeStructureItemRow, TemplateInsert<FeeStructureItemRow, "fee_structure_id" | "code" | "name" | "sequence" | "amount" | "currency">>;
      students: Table<StudentRow, StudentInsert, StudentUpdate>;
      // Snapshot + ledger tables are read-only for clients (writes go through RPCs).
      student_stages: Table<StudentStageRow, never, never>;
      student_steps: Table<StudentStepRow, never, never>;
      student_fees: Table<StudentFeeRow, never, never>;
      student_documents: Table<StudentDocumentRow, never, never>;
      student_document_versions: Table<StudentDocumentVersionRow, never, never>;
      payment_transactions: Table<PaymentTransactionRow, never, never>;
      student_refunds: Table<StudentRefund, never, never>;
      student_interviews: Table<StudentInterviewRow, never, never>;
      // Insertable by the service role only (authenticated users have no INSERT grant).
      activity_logs: Table<ActivityLogRow, Optional<Omit<ActivityLogRow, "id" | "created_at">, "student_id" | "actor_id" | "actor_role" | "entity_id" | "details">, never>;
      partner_sync_logs: Table<PartnerSyncLogRow, Optional<Omit<PartnerSyncLogRow, "id" | "created_at">, "student_id" | "entity_id" | "status" | "attempt" | "payload" | "response" | "error_message" | "completed_at">, Partial<PartnerSyncLogRow>>;
      student_code_counters: Table<{ year: number; last_value: number }, never, never>;
      // 033: flight-ticket / visa OCR records (read-only for clients; written by register_travel_document,
      // save_travel_document_ocr and update_travel_document).
      student_flight_tickets: Table<import("@/lib/travel-docs").FlightTicketRow, never, never>;
      student_visa_records: Table<import("@/lib/travel-docs").VisaRecordRow, never, never>;
      // 038: NEET scorecard record (one per student) + immutable upload / replace / edit history (written by
      // save_neet_scorecard and update_neet_record only).
      student_neet_records: Table<import("@/lib/neet").NeetRecordRow, never, never>;
      student_neet_history: Table<import("@/lib/neet").NeetHistoryEntry, never, never>;
      // 039: NEET credentials audit (immutable). student_neet_credentials itself is deliberately NOT typed here:
      // clients have no grant on it (ciphertext never leaves the server); use get_neet_credentials / save_neet_credentials.
      student_neet_credentials_audit: Table<{ id: string; student_id: string; action: "created" | "updated" | "password_revealed";
        changed_fields: string[]; actor_id: string | null; created_at: string }, never, never>;
      // 040: courier parcels, their documents and the scan timeline (read-only for clients; written by
      // create_courier_shipment, record_courier_sync, add_manual_courier_update and apply_courier_webhook only).
      student_courier_shipments: Table<import("@/lib/courier/model").CourierShipment & { raw_provider_payload: Json | null }, never, never>;
      student_courier_shipment_documents: Table<import("@/lib/courier/model").CourierShipmentDocument, never, never>;
      student_courier_events: Table<Omit<import("@/lib/courier/model").CourierEvent, "note"> & { raw_event: Json | null }, never, never>;
      // 042: generated affidavits (append-only, versioned; written by record_student_affidavit only).
      student_generated_affidavits: Table<StudentGeneratedAffidavitRow, never, never>;
      // 043/044: Saved Person Details (read-only for clients; written by save_affidavit_person_profile only).
      student_name_diversion_profiles: Table<StudentNameDiversionProfileRow, never, never>;
      // 049 + 050 + 051: identity OCR (Student / Mother / Father × Aadhaar / PAN / Passport + the Student's Class 12th Marksheet,
      // document_type 'marksheet' → marksheet_name; Student only, DB check), one row per uploaded DMS file. Read-only for
      // clients; written by the file insert trigger, begin_parent_doc_extraction, record_parent_doc_extraction and
      // verify_parent_doc_extraction only.
      student_parent_doc_extractions: Table<import("@/lib/parent-ocr-model").ParentDocExtraction, never, never>;
      // 046: versioned multi-leg flight itineraries (read-only for clients; written by the 046 functions only:
      // the 033/034 ticket OCR sync, save_flight_itinerary and update_flight_itinerary).
      student_flight_itineraries: Table<import("@/lib/departures-model").FlightItinerary, never, never>;
      // 048: Process Timeline. Rules are workflow configuration (read-only); the runtime tables are written only by the
      // 048 functions (fn_sync_student_timeline via triggers, set_visa_processing_days, acknowledge_timeline_reminder,
      // fn_sync_overdue_timeline_events). Events are append-only.
      workflow_timeline_rules: Table<{ layout: string; rule_code: string; rule_kind: import("@/lib/process-timeline-model").TimelineRuleKind;
        stage_number: number; step_order: number | null; eval_order: number; title: string; step_code: string | null;
        completion_source: import("@/lib/process-timeline-model").TimelineCompletionSource; payment_category: string | null;
        payment_completion: "first_payment" | "settled" | null; anchor_rule_code: string | null; offset_days: number;
        offset_source: "fixed" | "anchor_visa_processing_days"; captures_visa_duration: boolean; completion_reminder_type: string | null;
        completion_reminder_title: string | null; completion_reminder_message: string | null; completion_reminder_unless_step: string | null;
        is_active: boolean; created_at: string; updated_at: string }, never, never>;
      student_timeline_steps: Table<Omit<import("@/lib/process-timeline-model").TimelineStepRow,
        "eval_order" | "anchor_rule_code" | "offset_source" | "captures_visa_duration" | "completion_source" | "status" | "overdue_days" | "today_ist">
        & { status_snapshot: import("@/lib/process-timeline-model").TimelineStatus; created_at: string }, never, never>;
      student_timeline_reminders: Table<import("@/lib/process-timeline-model").TimelineReminder, never, never>;
      student_timeline_events: Table<import("@/lib/process-timeline-model").TimelineEvent, never, never>;
      // 032: layout registry, per-layout stage lists and Payments-tab configuration (read-only for clients).
      dms_layouts: Table<{ code: import("@/lib/dms").DmsLayout; name: string; is_step_layout: boolean; created_at: string }, never, never>;
      dms_layout_stages: Table<{ layout: import("@/lib/dms").DmsLayout; stage_number: number; short_name: string; full_name: string; stage_kind: import("@/lib/dms").StageKind | null }, never, never>;
      payment_groups: Table<{ key: string; label: string }, never, never>;
      payment_layout_categories: Table<{ layout: import("@/lib/dms").DmsLayout; category: import("@/lib/dms").PaymentCategoryKey; group_key: string | null; sort_order: number;
        label: string | null; is_optional: boolean; allowed_channels: import("@/lib/dms").PaymentChannel[] | null; currency: CurrencyCode | null }, never, never>;
    };
    Views: {
      student_visa_apostilles: {Row:VisaApostille;Relationships:[]};
      student_stage_progress: {Row:AdmissionStage;Relationships:[]};
      /** 031: one row per step (root checklist item) with document counts and gap-free display numbers. */
      student_dms_steps: {Row:import("@/lib/dms").DmsStep;Relationships:[]};
      v_payment_records: { Row: import("@/lib/dms").PaymentRecord; Relationships: [] };
      /** 047: payment / Travel document slots with their derived state. */
      v_student_document_links: { Row: import("@/lib/dms").DocumentLink; Relationships: [] };
      /** 047: visa-submission documents per student (template configuration minus university exceptions). */
      v_student_visa_requirements: { Row: import("@/lib/dms").VisaRequirement; Relationships: [] };
      v_student_fee_balances: { Row: import("@/lib/dms").FeeBalance; Relationships: [] };
      /** 048: timeline rows with status / overdue_days against today in IST. */
      v_student_timeline_steps: { Row: import("@/lib/process-timeline-model").TimelineStepRow; Relationships: [] };
      v_current_refunds: { Row: RefundRow; Relationships: [] };
      v_university_catalog: { Row: UniversityCatalogRow; Relationships: [] };
      v_student_overview: { Row: StudentOverviewRow; Relationships: [] };
    };
    Functions: {
      edit_admission_item: { Args:{p_student:string;p_item:string;p_changes:Json}; Returns:string };
      get_student_dms: { Args: {p_student:string}; Returns:{items:Item[];files:DmsFile[];apostilles:VisaApostille[];stages:AdmissionStage[];progress:AdmissionProgress;
        /** 031 */ steps?:import("@/lib/dms").DmsStep[];layout?:import("@/lib/dms").DmsLayout;requires_eqe?:boolean;
        /** 032 */ payment_layout?:import("@/lib/dms").PaymentLayoutEntry[];
        /** 047 */ document_links?:import("@/lib/dms").DocumentLink[];visa_requirements?:import("@/lib/dms").VisaRequirement[];
        payment_categories:import("@/lib/dms").PaymentCategory[];payments:import("@/lib/dms").PaymentRecord[];usd_to_inr_rate:number;
        admission:import("@/lib/dms").AdmissionFeeState|null;invoices:import("@/lib/dms").PaymentInvoice[];
        fee_balances:import("@/lib/dms").FeeBalance[];fee_revisions:import("@/lib/dms").FeeRevision[]} };
      /** 029: set a student's applicable fee for one category (never below what is received). Returns the v_student_fee_balances row. */
      set_student_fee_amount: { Args:{p_student:string;p_category:string;p_amount:number;p_reason?:string|null}; Returns:Json };
      set_test_schedule_status: { Args:{p_student:string;p_status:TestScheduleStatus;p_at?:string|null}; Returns:string };
      set_admission_fee_terms: { Args:{p_student:string;p_payment_type:"full"|"upfront";p_discount_inr:number;p_note?:string|null}; Returns:string };
      record_admission_payment: { Args:{p_student:string;p_payment_type:"full"|"upfront";p_discount_inr:number;p_amount_inr:number;
        p_paid_at:string;p_method:PaymentMethod;p_reference?:string|null;p_remarks?:string|null}; Returns:string };
      mark_admission_dues_cleared: { Args:{p_student:string;p_note?:string|null}; Returns:string };
      set_name_diversion_person: { Args:{p_student:string;p_parent:string;p_person:string;p_selected:boolean}; Returns:string };
      register_dms_file: { Args: {p_item:string;p_path:string;p_name:string;p_mime:string;p_size:number;p_replace?:string|null;p_payment?:string|null;p_role?:import("@/lib/dms").PaymentFileRole|null}; Returns:string };
      log_student_payment: { Args: { p_student:string; p_category:string; p_method:PaymentMethod; p_paid_at:string; p_amount_usd?:number|null;
        p_amount_inr?:number|null; p_exchange_rate?:number|null; p_paid_currency?:string|null; p_reference?:string|null; p_remarks?:string|null;
        p_payment_channel?:string|null; p_payment_mode?:string|null; p_auto_confirm?:boolean }; Returns:string };
      /** 030: records 1..n components of a payment group (second_instalment | forex) as separate verified records. */
      log_combined_payment: { Args: { p_student:string; p_group:string; p_components:Json; p_method:PaymentMethod; p_paid_at:string;
        p_reference?:string|null; p_remarks?:string|null; p_payment_channel?:string|null; p_payment_mode?:string|null }; Returns:string[] };
      update_student_payment: { Args: { p_payment:string; p_method:PaymentMethod; p_paid_at:string; p_amount_usd?:number|null;
        p_amount_inr?:number|null; p_exchange_rate?:number|null; p_paid_currency?:string|null; p_reference?:string|null; p_remarks?:string|null;
        p_payment_channel?:string|null; p_payment_mode?:string|null }; Returns:string };
      delete_student_payment: { Args: { p_payment:string; p_reason:string }; Returns:undefined };
      /** 025: super admin only. Returns the student's storage objects as 'bucket/path' for post-commit purge. */
      delete_student_permanently: { Args: { p_student_id:string }; Returns:string[] };
      // 052: Owner-based user management + login rate limiting.
      fn_is_active_crm_user: { Args: Record<PropertyKey, never>; Returns: boolean };
      fn_is_crm_owner: { Args: Record<PropertyKey, never>; Returns: boolean };
      /** 054: the Students page in one read; raises when the caller's access is not confirmed. */
      get_student_roster: { Args: { p_limit?: number; p_offset?: number }; Returns: Json };
      get_my_crm_status: { Args: Record<PropertyKey, never>; Returns: CrmMyStatus | null };
      crm_list_users: { Args: Record<PropertyKey, never>; Returns: CrmUserSummary[] };
      crm_register_user: { Args: { p_user_id: string; p_full_name: string }; Returns: CrmUserSummary & { reactivated: boolean } };
      crm_remove_user: { Args: { p_user_id: string }; Returns: { id: string; status: CrmUserStatus; removed_at: string; already_removed: boolean } };
      // 055: Owner user management + Activity Logs.
      crm_update_user: { Args: { p_user_id: string; p_full_name: string }; Returns: CrmUserSummary };
      crm_reactivate_user: { Args: { p_user_id: string }; Returns: CrmUserSummary & { already_active: boolean } };
      crm_check_password_reset: { Args: { p_user_id: string }; Returns: CrmUserSummary };
      crm_record_password_reset: { Args: { p_user_id: string }; Returns: CrmUserSummary };
      get_system_activity_feed: {
        Args: { p_category?: string | null; p_action?: string | null; p_actor?: string | null; p_from?: string | null; p_until?: string | null;
          p_search?: string | null; p_limit?: number; p_offset?: number };
        Returns: SystemActivityFeed;
      };
      fn_check_and_record_login_attempt: { Args: { p_email_hash: string; p_ip_hash: string; p_outcome: "check" | "failure" | "success" }; Returns: LoginAttemptState };
      /** 033: returns the saved record (FlightTicket | VisaRecord) as JSON. 034: flight p_fields may carry `segments` (FlightSegment[]). */
      register_travel_document: { Args: { p_student:string; p_doc_type:import("@/lib/travel-docs").TravelDocType; p_path:string; p_name:string; p_mime:string }; Returns:Json };
      save_travel_document_ocr: { Args: { p_doc_type:import("@/lib/travel-docs").TravelDocType; p_record:string; p_status:"extracted"|"failed"|"manual"; p_fields:Json; p_raw?:Json|null; p_error?:string|null }; Returns:Json };
      update_travel_document: { Args: { p_doc_type:import("@/lib/travel-docs").TravelDocType; p_record:string; p_fields:Json }; Returns:Json };
      save_flight_itinerary: { Args: { p_student:string; p_legs:Json; p_source?:"manual"|"ocr_corrected"; p_document?:string|null }; Returns:Json };
      update_flight_itinerary: { Args: { p_itinerary:string; p_legs?:Json|null; p_verify?:boolean }; Returns:Json };
      /** 048: the student's Process Timeline (steps with live IST status, reminders, audit history). */
      get_student_timeline: { Args: { p_student:string }; Returns:Json };
      /** 048: marks a reminder Done (idempotent); returns the reminder row. */
      acknowledge_timeline_reminder: { Args: { p_student:string; p_reminder:string }; Returns:Json };
      /** 048: Visa Duration 10 | 15 | 30 on the Visa Application row; returns get_student_timeline. */
      set_visa_processing_days: { Args: { p_student:string; p_days:number }; Returns:Json };
      /** 048: service_role only (cron). Idempotent per IST day. */
      fn_sync_overdue_timeline_events: { Args: { p_today?:string|null }; Returns:Json };
      /** 035: soft-archives the current ticket / visa (is_current = false, file kept, activity logged). Idempotent. */
      archive_travel_document: { Args: { p_student_id:string; p_doc_type:import("@/lib/travel-docs").TravelDocType }; Returns:Json };
      /** 038: returns the saved NeetRecord as JSON. */
      save_neet_scorecard: { Args: { p_student:string; p_path:string; p_name:string; p_mime:string; p_size:number|null; p_fields:Json; p_confidence?:Json|null; p_raw?:Json|null }; Returns:Json };
      update_neet_record: { Args: { p_student:string; p_fields:Json }; Returns:Json };
      get_neet_credentials: { Args: { p_student:string }; Returns:Json };
      save_neet_credentials: { Args: { p_student:string; p_fields:Json; p_password?:Json|null }; Returns:Json };
      /** service_role only (called by revealNeetPassword after requireStaff()). */
      reveal_neet_credential_secret: { Args: { p_student:string; p_actor:string }; Returns:Json };
      /** 040: each returns the parcel (CourierShipmentWithDetails) as JSON, unless noted. */
      create_courier_shipment: { Args: { p_student:string; p_shipment:Json; p_documents:Json }; Returns:Json };
      /** 042: records the next version of a generated affidavit (files already uploaded); returns the row as JSON. */
      record_student_affidavit: { Args: { p_id:string; p_student:string; p_template_slug:string; p_affidavit_name:string; p_input_snapshot:Json;
        p_docx_path:string; p_docx_size:number; p_pdf_path?:string|null; p_pdf_size?:number|null; p_pdf_status?:AffidavitPdfStatus; p_pdf_error?:string|null }; Returns:Json };
      /** 043: upserts one person's Name Diversion Details (null / blank = not recorded); returns the row as JSON. */
      /** 044: full replace of one person's saved details; unknown keys refused. Returns the saved row. */
      save_affidavit_person_profile: { Args: { p_student:string; p_person_role:string; p_details:Json }; Returns:Json };
      /** 049 (050/051: person-aware; p_document_type adds 'marksheet' for p_person_role 'student'): each returns the extraction row (ParentDocExtraction) as JSON. */
      begin_parent_doc_extraction: { Args: { p_student:string; p_file:string; p_person_role:string; p_document_type:string }; Returns:Json };
      record_parent_doc_extraction: { Args: { p_extraction:string; p_outcome:"extracted"|"failed"; p_fields?:Json; p_confidence?:Json; p_error_code?:string|null }; Returns:Json };
      verify_parent_doc_extraction: { Args: { p_student:string; p_extraction:string; p_fields:Json }; Returns:Json };
      /** 040: { proceed, reason, shipment }; raises COOLDOWN within 60 s of the last attempt. */
      begin_courier_refresh: { Args: { p_shipment:string }; Returns:Json };
      /** 040: { ok, inserted_events, shipment }. */
      record_courier_sync: { Args: { p_shipment:string; p_result:Json }; Returns:Json };
      add_manual_courier_update: { Args: { p_shipment:string; p_status:import("@/lib/courier/model").ManualStatusBucket; p_title:string;
        p_location?:string|null; p_event_at?:string|null; p_note?:string|null }; Returns:Json };
      /** 040: service_role only (webhook route); returns the number of parcels updated. */
      apply_courier_webhook: { Args: { p_provider:import("@/lib/courier/model").TrackingProviderId; p_external_id:string|null; p_tracking_number:string|null; p_result:Json }; Returns:number };
      can_delete_students: { Args: Record<PropertyKey, never>; Returns:boolean };
      set_usd_to_inr_rate: { Args: { p_rate:number }; Returns:number };
      can_manage_payments: { Args: Record<PropertyKey, never>; Returns:boolean };
      move_dms_template: { Args: {p_kind:string;p_id:string;p_direction:number}; Returns:undefined };
      get_finance_dashboard: { Args: Record<PropertyKey, never>; Returns: Json };
      search_students: { Args: {p_query:string}; Returns: Pick<StudentRow,"id"|"full_name"|"student_code"|"status">[] };
      get_current_refunds: { Args: Record<PropertyKey,never>; Returns: Json };
      current_app_role: { Args: Record<PropertyKey, never>; Returns: AppRole | null };
      is_staff: { Args: Record<PropertyKey, never>; Returns: boolean };
      mark_student_refunded: { Args: { p_student_id: string; p_amount: number; p_currency: RefundCurrency;
        p_date: string; p_method: string; p_reason: string; p_reference: string | null; p_notes: string | null;
        p_receipt: string | null }; Returns: string };
      restore_refunded_student: { Args: { p_student_id: string; p_reason: string }; Returns: undefined };
      can_access_student: { Args: { p_student_id: string }; Returns: boolean };
      try_uuid: { Args: { p_value: string }; Returns: string | null };
      get_student_gatekeeper_summary: { Args: { p_student_id: string }; Returns: Json };
      complete_student_step: {
        Args: { p_step_id: string; p_mark_not_applicable?: boolean; p_note?: string | null };
        Returns: Json;
      };
      log_payment_transaction: {
        Args: {
          p_student_fee_id: string;
          p_amount: number;
          p_payment_method: PaymentMethod;
          p_paid_on: string;
          p_receipt_path: string;
          p_reference_number?: string | null;
          p_notes?: string | null;
        };
        Returns: string;
      };
      verify_payment_transaction: {
        Args: { p_transaction_id: string; p_decision: "verified" | "rejected"; p_reason?: string | null };
        Returns: Json;
      };
      register_document_upload: {
        Args: {
          p_document_id: string;
          p_storage_path: string;
          p_file_name: string;
          p_mime_type?: string | null;
          p_size_bytes?: number | null;
        };
        Returns: Json;
      };
      review_document: {
        Args: { p_document_id: string; p_decision: "start_review" | "approved" | "rejected"; p_reason?: string | null };
        Returns: Json;
      };
      request_additional_document: {
        Args: { p_student_id: string; p_name: string; p_tags?: string[]; p_note?: string | null; p_due_date?: string | null };
        Returns: string;
      };
      schedule_student_interview: {
        Args: {
          p_student_id: string;
          p_kind: InterviewKind;
          p_scheduled_at: string;
          p_duration_minutes?: number;
          p_mode?: InterviewMode;
          p_location?: string | null;
          p_notes?: string | null;
        };
        Returns: string;
      };
      update_interview_status: {
        Args: { p_interview_id: string; p_status: InterviewStatus; p_note?: string | null };
        Returns: undefined;
      };
      get_operations_dashboard: { Args: Record<PropertyKey, never>; Returns: Json };
      set_student_status: {
        Args: { p_student_id: string; p_status: StudentStatus; p_note?: string | null };
        Returns: undefined;
      };
      reschedule_student_interview: {
        Args: { p_interview_id: string; p_scheduled_at: string; p_note?: string | null };
        Returns: undefined;
      };
      admin_set_profile_role: {
        Args: { p_user_id: string; p_role: AppRole; p_is_active?: boolean };
        Returns: undefined;
      };
    };
    Enums: {
      app_role: AppRole;
      student_status: StudentStatus;
      stage_status: StageStatus;
      step_status: StepStatus;
      payment_gate: PaymentGate;
      document_status: DocumentStatus;
      document_kind: DocumentKind;
      currency_code: CurrencyCode;
      fee_status: FeeStatus;
      transaction_status: TransactionStatus;
      payment_method: PaymentMethod;
      sync_direction: SyncDirection;
      sync_status: SyncStatus;
      interview_kind: InterviewKind;
      interview_status: InterviewStatus;
      interview_mode: InterviewMode;
    };
    CompositeTypes: { [_ in never]: never };
  };
};

export type Tables<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Row"];
export type Views<T extends keyof Database["public"]["Views"]> = Database["public"]["Views"][T]["Row"];
export type Enums<T extends keyof Database["public"]["Enums"]> = Database["public"]["Enums"][T];
