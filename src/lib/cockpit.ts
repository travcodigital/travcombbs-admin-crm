import "server-only";

import { createClient } from "@/lib/supabase/server";
import type {
  ActivityLogRow,
  AppRole,
  PaymentTransactionRow,
  StudentFeeRow,
  StudentInterviewRow,
  StudentOverviewRow,
  StudentRow,
  StudentStepRow,
} from "@/types/database";
import { paymentPlan } from "@/lib/dms";
import { BackendUnavailableError } from "@/lib/session-status";
import { dayKey } from "@/lib/utils";
import { loadCourierTracking, type CourierTrackingData } from "@/lib/courier/loader";
import { loadProcessTimeline } from "@/lib/process-timeline";
import type { ProcessTimeline } from "@/lib/process-timeline-model";
import {
  affidavitEndpoints, PERSON_DETAIL_KEYS, PERSON_ROLES, personProfilesFrom, type AffidavitHistoryEntry, type PersonDetailKey, type PersonProfileEntry,
  type PersonRole,
} from "@/lib/affidavits/registry";
import { resolveParentDetails, type ParentDocExtraction, type ResolvedParentDetails } from "@/lib/parent-ocr-model";

const AFFIDAVIT_COLUMNS = "id, student_id, template_slug, affidavit_name, version, pdf_status, pdf_error, docx_file_size, pdf_file_size, generated_by, created_at, input_snapshot";

/** 042: generated affidavit history of ONE student (RLS-scoped read; storage paths are never selected). */
async function loadAffidavitHistory(supabase: Awaited<ReturnType<typeof createClient>>, studentId: string) {
  const { data, error } = await supabase.from("student_generated_affidavits").select(AFFIDAVIT_COLUMNS)
    .eq("student_id", studentId).order("created_at", { ascending: false }).order("version", { ascending: false });
  if (error) {
    console.error("[cockpit] affidavit history unavailable", error.message);
    return { available: false, history: [] };
  }
  const history: AffidavitHistoryEntry[] = (data ?? []).filter((r) => r.student_id === studentId).map((r) => ({
    id: r.id, template_slug: r.template_slug, affidavit_name: r.affidavit_name, version: r.version, pdf_status: r.pdf_status,
    pdf_error: r.pdf_error, docx_file_size: Number(r.docx_file_size), pdf_file_size: r.pdf_file_size === null ? null : Number(r.pdf_file_size),
    generated_by: r.generated_by, created_at: r.created_at, input_snapshot: r.input_snapshot ?? {}, endpoints: affidavitEndpoints(r),
  }));
  return { available: true, history };
}

/** 044: Saved Person Details of ONE student (student / mother / father; graceful when the table is unavailable). */
async function loadPersonDetails(supabase: Awaited<ReturnType<typeof createClient>>, studentId: string) {
  const { data, error } = await supabase.from("student_name_diversion_profiles")
    .select(`student_id, person_role, ${PERSON_DETAIL_KEYS.join(", ")}, updated_at, updated_by`).eq("student_id", studentId);
  if (error) {
    console.error("[cockpit] saved person details unavailable", error.message);
    return { available: false, profiles: [] as PersonProfileEntry[] };
  }
  const roles = new Set<string>(PERSON_ROLES.map((r) => r.key));
  const rows = (data ?? []) as unknown as (Record<string, string | null> & { student_id: string; person_role: string; updated_at: string })[];
  const profiles: PersonProfileEntry[] = rows.filter((r) => r.student_id === studentId && roles.has(r.person_role)).map((r) => ({
    ...(Object.fromEntries(PERSON_DETAIL_KEYS.map((k) => [k, r[k] ?? null])) as Record<PersonDetailKey, string | null>),
    person_role: r.person_role as PersonRole, updated_at: r.updated_at, updated_by: r.updated_by ?? null,
  }));
  return { available: true, profiles };
}

/**
 * 049: the parents' identity document reads of ONE student (latest upload + verified record per person × document) and
 * the resolved parent details with per-field provenance (verified OCR → OCR → saved → CRM → empty).
 */
async function loadParentExtractions(supabase: Awaited<ReturnType<typeof createClient>>, studentId: string) {
  const { data, error } = await supabase.from("student_parent_doc_extractions").select("*").eq("student_id", studentId)
    .or("is_latest.eq.true,is_active_verified.eq.true").order("created_at", { ascending: false });
  if (error) console.error("[cockpit] parent document details unavailable", error.code);
  return { available: !error, extractions: error ? [] : ((data ?? []) as ParentDocExtraction[]).filter((r) => r.student_id === studentId) };
}

export type CockpitStaff = { id: string; name: string; role: AppRole; isActive: boolean };

export type CockpitData = {
  generatedAt: string;
  today: string;
  student: StudentRow;
  overview: StudentOverviewRow;
  steps: StudentStepRow[];
  admissionStages: import("./dms").AdmissionStage[];
  admissionProgress: import("./dms").AdmissionProgress;
  visaApostilles: import("./dms").VisaApostille[];
  dmsItems: import("./dms").Item[];
  dmsFiles: import("./dms").DmsFile[];
  /** 047: checklist items satisfied by a payment or Travel record, with their DB-derived state (v_student_document_links). */
  documentLinks: import("./dms").DocumentLink[];
  /** 031/032: numbered steps (student_dms_steps) of a step layout (Georgia, Russia); empty for legacy layouts. */
  dmsSteps: import("./dms").DmsStep[];
  dmsLayout: import("./dms").DmsLayout;
  /** 031: false for universities without the EQE steps (DTMU, TSMU, TMA). */
  requiresEqe: boolean;
  paymentCategories: import("./dms").PaymentCategory[];
  /** 032: the student's Payments-tab cards from their layout (single categories + component groups). */
  paymentPlan: import("./dms").PaymentPlan;
  payments: import("./dms").PaymentRecord[];
  usdToInrRate: number;
  admission: import("./dms").AdmissionFeeState | null;
  invoices: import("./dms").PaymentInvoice[];
  /** 029: applicable fee / received / balance per category, and the fee-revision audit trail. */
  feeBalances: import("./dms").FeeBalance[];
  feeRevisions: import("./dms").FeeRevision[];
  fees: StudentFeeRow[];
  transactions: PaymentTransactionRow[];
  interviews: StudentInterviewRow[];
  activity: ActivityLogRow[];
  staff: CockpitStaff[];
  refund: import("@/types/database").RefundRow | null;
  workflowName: string;
  countryCode: string | null;
  /** 033: current flight-ticket / visa OCR records (older uploads stay as history). */
  flightTicket: import("./travel-docs").FlightTicket | null;
  visaRecord: import("./travel-docs").VisaRecord | null;
  /** 038: current NEET record (null until a scorecard is saved) and its upload / replace / edit history, newest first. */
  neetRecord: import("./neet").NeetRecord | null;
  neetHistory: import("./neet").NeetHistoryEntry[];
  /** 039: the safe NEET credentials (four fields + has_password); never the password or its ciphertext. */
  neetCredentials: import("./neet-credentials-model").NeetCredentials | null;
  /**
   * 040: courier parcels (documents + scan timeline, no raw provider payloads), the student's courier-eligible
   * documents and which free providers are configured (ids only, never keys). `available` is false when the courier
   * tables could not be read (e.g. migration 040 not applied yet) so the profile still renders.
   */
  courier: CourierTrackingData & { available: boolean };
  /**
   * 042: this student's generated affidavits, newest first (metadata, values used and same-origin endpoints; never
   * storage paths). `available` is false when the table could not be read (migration 042 not applied yet).
   */
  affidavits: { available: boolean; history: AffidavitHistoryEntry[] };
  /** 043: saved Name Diversion Details (one entry per person that has a saved row). */
  /** 044: Saved Person Details (Settings → Affidavit Generator). */
  personDetails: { available: boolean; profiles: PersonProfileEntry[] };
  /**
   * 049: parent identity OCR (Document Collection → Affidavit Generator): latest + verified extraction per Mother / Father
   * × Aadhaar / PAN / Passport, and every parent detail resolved with its provenance. `available` false = table missing.
   */
  parentIdentity: { available: boolean; extractions: ParentDocExtraction[]; resolved: ResolvedParentDetails };
  /**
   * 048: Process Timeline (deadlines, delays, reminders, audit history) from get_student_timeline. `configured` is false
   * for a workflow without timeline rules (Russia, legacy) — no deadline, badge or reminder is shown then.
   */
  timeline: ProcessTimeline;
};

/** The raw OCR payload stays on the server. */
function withoutRaw<T extends { ocr_raw_json: unknown }>(row: T): Omit<T, "ocr_raw_json"> {
  const { ocr_raw_json: _raw, ...rest } = row;
  void _raw;
  return rest;
}

/** A failed read is an error (→ error boundary with Retry), never "student not found" or an empty section. */
function required<T extends { error: { message: string; code?: string } | null }>(what: string, result: T): T {
  if (result.error) {
    console.error(`[cockpit] ${what} unavailable`, result.error.code ?? "", result.error.message);
    throw new BackendUnavailableError(what, result.error);
  }
  return result;
}

/**
 * Everything the cockpit renders, under the caller's RLS. All reads are keyed by the student id (template names come
 * from two tiny lookup reads), so they run in ONE parallel wave; only the parcel details of Courier Tracking need a
 * second one. Null = the student does not exist (or is not visible).
 */
export async function loadCockpit(studentId: string): Promise<CockpitData | null> {
  const supabase = await createClient();
  const dmsRead = supabase.rpc("get_student_dms", { p_student: studentId }, { get: true }).then((r) => required("Student checklist", r));
  dmsRead.then(undefined, () => {}); // also awaited below; avoids an unhandled rejection if another read throws first
  const [student, overview, steps, fees, transactions, interviews, activity, staff, refund, dms, workflows, catalog, ticketRead, visaRead, neetRead, neetHistoryRead, neetCredentialsRead,
    courier, affidavits, personDetails, timeline, parentExtractions] = await Promise.all([
    supabase.from("students").select("*").eq("id", studentId).maybeSingle(),
    supabase.from("v_student_overview").select("*").eq("id", studentId).maybeSingle(),
    supabase.from("student_steps").select("*").eq("student_id", studentId).order("stage_number").order("step_number"),
    supabase.from("student_fees").select("*").eq("student_id", studentId).order("sequence"),
    supabase.from("payment_transactions").select("*").eq("student_id", studentId).order("logged_at", { ascending: false }),
    supabase.from("student_interviews").select("*").eq("student_id", studentId).order("scheduled_at", { ascending: false }),
    supabase.from("activity_logs").select("*").eq("student_id", studentId).order("created_at", { ascending: false }).limit(300),
    supabase.from("profiles").select("id, full_name, email, role, is_active"),
    supabase.from("v_current_refunds").select("*").eq("student_id",studentId).maybeSingle().throwOnError(),
    dmsRead,
    supabase.from("workflow_templates").select("id, name"),
    supabase.from("v_university_catalog").select("id, country_code"),
    supabase.from("student_flight_tickets").select("*").eq("student_id", studentId).eq("is_current", true).maybeSingle(),
    supabase.from("student_visa_records").select("*").eq("student_id", studentId).eq("is_current", true).maybeSingle(),
    supabase.from("student_neet_records").select("*").eq("student_id", studentId).maybeSingle(),
    supabase.from("student_neet_history").select("*").eq("student_id", studentId).order("created_at", { ascending: false }).limit(100),
    supabase.rpc("get_neet_credentials", { p_student: studentId }),
    loadCourierTracking(studentId, dmsRead.then((r) => ({ items: r.data!.items, files: r.data!.files })))
      .then((c) => ({ ...c, available: true }))
      .catch((cause: unknown) => {
        console.error("[cockpit] courier tracking unavailable", cause);
        return { shipments: [], trackableDocuments: [], liveProviders: [], available: false };
      }),
    loadAffidavitHistory(supabase, studentId),
    loadPersonDetails(supabase, studentId),
    loadProcessTimeline(studentId),
    loadParentExtractions(supabase, studentId),
  ]);
  required("Student", student);
  required("Student overview", overview);
  for (const [what, result] of [["Workflow steps", steps], ["Fees", fees], ["Payments", transactions], ["Interviews", interviews], ["Activity", activity], ["Team", staff],
    ["Workflow", workflows], ["University", catalog], ["Flight ticket", ticketRead], ["Visa record", visaRead], ["NEET record", neetRead], ["NEET history", neetHistoryRead],
    ["NEET credentials", neetCredentialsRead]] as const) required(what, result);
  if (!student.data || !overview.data || !dms.data) return null;
  const { workflow_template_id: workflowId, university_id: universityId } = student.data;
  const workflow = workflows.data?.find((w) => w.id === workflowId);
  const uni = catalog.data?.find((u) => u.id === universityId);
  const [ticket, visa, neet, neetHistory, neetCredentials] = [ticketRead.data, visaRead.data, neetRead.data, neetHistoryRead.data, neetCredentialsRead.data];
  const now = new Date();
  const parentIdentity = { ...parentExtractions, resolved: resolveParentDetails({ extractions: parentExtractions.extractions,
    profiles: personProfilesFrom(personDetails.profiles), student: student.data as StudentRow, studentId, keys: PERSON_DETAIL_KEYS }) };

  return {
    generatedAt: now.toISOString(),
    today: dayKey(now),
    admissionStages: dms.data.stages,
    admissionProgress: dms.data.progress,
    visaApostilles: dms.data.apostilles,
    dmsItems: dms.data.items,
    dmsFiles: dms.data.files,
    documentLinks: (dms.data.document_links ?? []).map((l) => ({ ...l, fee_remaining: l.fee_remaining === null ? null : Number(l.fee_remaining) })),
    dmsSteps: dms.data.steps ?? [],
    dmsLayout: dms.data.layout ?? "legacy",
    requiresEqe: dms.data.requires_eqe ?? true,
    paymentCategories: dms.data.payment_categories ?? [],
    paymentPlan: paymentPlan(dms.data.payment_layout, (dms.data.payment_categories ?? []).map((c) => c.key)),
    payments: (dms.data.payments ?? []).map((p) => ({ ...p, ledger_amount: Number(p.ledger_amount),
      amount_usd: p.amount_usd === null ? null : Number(p.amount_usd), amount_inr: p.amount_inr === null ? null : Number(p.amount_inr),
      exchange_rate: p.exchange_rate === null ? null : Number(p.exchange_rate) })),
    usdToInrRate: Number(dms.data.usd_to_inr_rate ?? 0),
    admission: dms.data.admission ? { ...dms.data.admission, original_inr: Number(dms.data.admission.original_inr),
      discount_inr: Number(dms.data.admission.discount_inr), net_inr: Number(dms.data.admission.net_inr),
      received_inr: Number(dms.data.admission.received_inr), pending_inr: Number(dms.data.admission.pending_inr),
      remaining_inr: Number(dms.data.admission.remaining_inr) } : null,
    invoices: (dms.data.invoices ?? []).map((v) => ({ ...v, original_fee_inr: Number(v.original_fee_inr), discount_inr: Number(v.discount_inr),
      amount_received_inr: Number(v.amount_received_inr), remaining_balance_inr: Number(v.remaining_balance_inr) })),
    feeBalances: (dms.data.fee_balances ?? []).map((b) => ({ ...b, default_amount: b.default_amount === null ? null : Number(b.default_amount), applicable_fee: b.applicable_fee === null ? null : Number(b.applicable_fee),
      total_received: Number(b.total_received), awaiting_verification: Number(b.awaiting_verification), outstanding_balance: Number(b.outstanding_balance) })),
    feeRevisions: (dms.data.fee_revisions ?? []).map((r) => ({ ...r, previous_amount: Number(r.previous_amount), revised_amount: Number(r.revised_amount),
      default_amount: Number(r.default_amount) })),
    student: student.data as StudentRow,
    overview: overview.data as StudentOverviewRow,
    steps: (steps.data ?? []) as StudentStepRow[],
    fees: (fees.data ?? []) as StudentFeeRow[],
    transactions: (transactions.data ?? []) as PaymentTransactionRow[],
    interviews: (interviews.data ?? []) as StudentInterviewRow[],
    activity: (activity.data ?? []) as ActivityLogRow[],
    staff: (staff.data ?? []).map((p) => ({ id: p.id, name: p.full_name ?? p.email, isActive:p.is_active, role: p.role })),
    refund: refund.data,
    workflowName: workflow?.name ?? "Workflow",
    countryCode: uni?.country_code ?? null,
    flightTicket: ticket ? withoutRaw(ticket) : null,
    visaRecord: visa ? withoutRaw(visa) : null,
    neetRecord: neet ? withoutRaw(neet) : null,
    neetHistory: neetHistory ?? [],
    neetCredentials: (neetCredentials ?? null) as import("./neet-credentials-model").NeetCredentials | null,
    courier: courier as CourierTrackingData & { available: boolean },
    affidavits,
    personDetails,
    parentIdentity,
    timeline,
  };
}
