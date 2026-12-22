import "server-only";

/**
 * Travco Workflow Gatekeeper (server-only).
 *
 * Every workflow mutation in the app MUST go through this module. Layers:
 *   1. Zod validation of untrusted input (from Server Actions / Route Handlers).
 *   2. Active staff session check (fast, friendly errors; never trusted alone).
 *   3. Atomic Postgres RPC (SECURITY DEFINER) that checks active staff access, locks
 *      the student row, evaluates guardrails, mutates state, auto-unlocks the next
 *      fee / step / stage / documents, and writes activity_logs in the SAME
 *      transaction. Clients have no direct write access to workflow tables.
 *   4. Rejected attempts (workflow guardrail violations) are additionally audited as
 *      `guardrail.blocked` via the service-role client (best effort).
 *
 * Guardrail codes (EngineError.code) come from the database HINT field, e.g.
 * GATE0_LOCKED, STEP_LOCKED, PAYMENT_REQUIRED, DOCUMENT_APPROVAL_REQUIRED,
 * FEE_LOCKED, EXCEEDS_OUTSTANDING, REASON_REQUIRED.
 */

import { activationMessage } from "@/lib/activation-copy";
import { mfaPending } from "@/lib/auth-model";
import { readMyCrmStatus } from "@/lib/session-status";
import { z } from "zod";
import type { PostgrestError } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { AppRole, Database, Json, StudentGeneratedAffidavitRow, StudentNameDiversionProfileRow } from "@/types/database";
import { PAYMENT_CATEGORY_KEYS, PAYMENT_GROUP_KEYS } from "@/lib/dms";
import { MAX_SEGMENTS, VISA_ENTRIES, type TravelDocRecord, type TravelDocType } from "@/lib/travel-docs";
import { MAX_LEGS, type FlightItinerary } from "@/lib/departures-model";
import {
  TIMELINE_EVENT_TYPES, TIMELINE_STATUSES, type TimelineReminder, type TimelineSnapshot, type TimelineStatus,
} from "@/lib/process-timeline-model";
import { NEET_FIELD_KEYS, NEET_FIELD_MAX, type NeetRecord } from "@/lib/neet";
import { IDENTITY_DOC_TYPES, IDENTITY_ROLES, type ParentDocExtraction } from "@/lib/parent-ocr-model";
import { NEET_CREDENTIAL_MAX, NEET_PASSWORD_MAX, type NeetCredentials } from "@/lib/neet-credentials-model";
import { NeetCredentialsKeyError, assertNeetKey, decryptNeetPassword, encryptNeetPassword, type EncryptedSecret } from "@/lib/neet-credentials";
import { onboardStudentInput, optional, updateStudentInput, type OnboardStudentInput, type UpdateStudentInput } from "@/lib/schemas/student";
import { safeDownloadName } from "@/lib/download-filename";
import { COURIER_SLUGS, carrierFor } from "@/lib/courier/carriers";
import {
  COURIER_STATUS_BUCKETS, MANUAL_STATUS_BUCKETS, TRACKING_NUMBER_PATTERN, normalizeTrackingNumber, toCourierSyncPayload,
  type CourierShipmentWithDetails, type ProviderOutcome,
} from "@/lib/courier/model";
import type { WebhookUpdate } from "@/lib/courier/webhooks";

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------
export type EngineError = { code: string; message: string; fieldErrors?: Record<string, string[]> };
export type EngineResult<T> = { ok: true; data: T } | { ok: false; error: EngineError };

const ok = <T>(data: T): EngineResult<T> => ({ ok: true, data });
const fail = (code: string, message: string, fieldErrors?: Record<string, string[]>): EngineResult<never> => ({
  ok: false,
  error: { code, message, fieldErrors },
});

// ---------------------------------------------------------------------------
// Gatekeeper summary schema (shape of get_student_gatekeeper_summary())
// ---------------------------------------------------------------------------
const money = z.coerce.number();

export const blockerSchema = z.object({
  code: z.string(),
  message: z.string().transform(activationMessage),
  fee_code: z.string().optional(),
  document_code: z.string().optional(),
});

export const gatekeeperSummarySchema = z.object({
  student_id: z.uuid(),
  student_code: z.string(),
  status: z.enum(["active", "on_hold", "withdrawn", "completed", "refunded"]),
  gate0_cleared: z.boolean(),
  gate0_cleared_at: z.string().nullable(),
  current_stage_number: z.number().int(),
  progress: z.object({
    completed_steps: z.number().int(),
    total_steps: z.number().int(),
    percent: z.number().int(),
  }),
  current_stage: z
    .object({
      id: z.uuid(),
      stage_number: z.number().int(),
      name: z.string(),
      unlocked_at: z.string().nullable(),
      completed_steps: z.number().int(),
      total_steps: z.number().int(),
    })
    .nullable(),
  next_step: z
    .object({
      id: z.uuid(),
      code: z.string(),
      name: z.string(),
      stage_number: z.number().int(),
      step_number: z.number().int(),
      is_optional: z.boolean(),
      unlocked_at: z.string().nullable(),
      days_waiting: z.number().int(),
      can_complete: z.boolean(),
      blockers: z.array(blockerSchema),
    })
    .nullable(),
  fees: z.array(
    z.object({
      id: z.uuid(),
      code: z.string(),
      name: z.string(),
      sequence: z.number().int(),
      amount: money,
      currency: z.enum(["INR", "USD", "EUR", "GEL", "RUB"]),
      status: z.enum(["locked", "due", "partially_paid", "paid", "waived"]),
      amount_paid: money,
      amount_pending: money,
      is_gate: z.boolean(),
      unlocked_at: z.string().nullable(),
      paid_at: z.string().nullable(),
    }),
  ),
  fee_totals: z.array(
    z.object({ currency: z.string(), total: money, paid: money, outstanding: money }),
  ),
  documents: z.object({
    total: z.number().int(),
    locked: z.number().int(),
    pending_upload: z.number().int(),
    uploaded: z.number().int(),
    in_review: z.number().int(),
    approved: z.number().int(),
    rejected: z.number().int(),
  }),
});

export type GatekeeperSummary = z.infer<typeof gatekeeperSummarySchema>;
export type Blocker = z.infer<typeof blockerSchema>;

/** Derived, display-ready view of the summary. Pure: safe to unit test. */
export function deriveGatekeeperView(summary: GatekeeperSummary) {
  const gateFees = summary.fees.filter((f) => f.is_gate);
  const nextDueFee = summary.fees.find((f) => f.status === "due" || f.status === "partially_paid") ?? null;
  const phase: "awaiting_gate0" | "in_progress" | "completed" | "frozen" =
    summary.status === "completed"
      ? "completed"
      : summary.status !== "active"
        ? "frozen"
        : !summary.gate0_cleared
          ? "awaiting_gate0"
          : "in_progress";

  const headline =
    phase === "awaiting_gate0"
      ? "Awaiting Admission Fee verification to activate enrollment"
      : phase === "completed"
        ? "All stages complete — ready for departure"
        : phase === "frozen"
          ? `Workflow frozen (${summary.status.replace("_", " ")})`
          : summary.next_step
            ? `Stage ${summary.next_step.stage_number}.${summary.next_step.step_number} · ${summary.next_step.name}`
            : "No actionable sub-stage";

  return {
    phase,
    headline,
    gateFees,
    nextDueFee,
    primaryBlocker: summary.next_step?.blockers[0] ?? null,
    documentsAwaitingReview: summary.documents.uploaded + summary.documents.in_review,
    documentsOutstanding: summary.documents.pending_upload + summary.documents.rejected,
  };
}

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------
const reason = z.string().trim().max(1000).optional().nullable();

export const completeStepInput = z
  .object({
    stepId: z.uuid({ error: "Invalid sub-stage id." }),
    markNotApplicable: z.boolean().default(false),
    note: z.string().trim().max(1000).optional().nullable(),
  })
  .refine((v) => !v.markNotApplicable || (v.note ?? "").length >= 5, {
    path: ["note"],
    error: "A note (min 5 characters) is required to mark a sub-stage not applicable.",
  });

export const logPaymentInput = z.object({
  studentFeeId: z.uuid(),
  amount: z.coerce.number().positive("Amount must be greater than zero.").multipleOf(0.01, "Max 2 decimals."),
  paymentMethod: z.enum(["bank_transfer", "upi", "card", "cheque", "cash", "wire_transfer", "other"]),
  paidOn: z.iso.date({ error: "Use YYYY-MM-DD." }),
  receiptPath: z.string().trim().min(1, "Upload a receipt first."),
  referenceNumber: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const verifyPaymentInput = z
  .object({
    transactionId: z.uuid(),
    decision: z.enum(["verified", "rejected"]),
    reason,
  })
  .refine((v) => v.decision !== "rejected" || (v.reason ?? "").length >= 5, {
    path: ["reason"],
    error: "A rejection reason (min 5 characters) is required.",
  });

export const registerUploadInput = z.object({
  documentId: z.uuid(),
  storagePath: z.string().trim().min(1),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().max(120).optional().nullable(),
  sizeBytes: z.number().int().nonnegative().optional().nullable(),
});

export const reviewDocumentInput = z
  .object({
    documentId: z.uuid(),
    decision: z.enum(["start_review", "approved", "rejected"]),
    reason,
  })
  .refine((v) => v.decision !== "rejected" || (v.reason ?? "").length >= 5, {
    path: ["reason"],
    error: "A rejection reason (min 5 characters) is required.",
  });

export const requestDocumentInput = z.object({
  studentId: z.uuid(),
  name: z.string().trim().min(2).max(160),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  note: z.string().trim().max(1000).optional().nullable(),
  dueDate: z.iso.date().optional().nullable(),
});

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------
type ServerClient = Awaited<ReturnType<typeof createClient>>;
type Actor = { id: string; role: AppRole | null; active: boolean; /** The status read failed temporarily: refuse, but never call the user removed. */ unavailable: boolean };

function validationFailure(error: z.ZodError): EngineResult<never> {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    (fieldErrors[key] ??= []).push(issue.message);
  }
  return fail("VALIDATION_FAILED", error.issues[0]?.message ?? "Invalid input.", fieldErrors);
}

/** `redact`: log only the SQLSTATE (049: a constraint error's details can echo identity numbers from the failing row). */
function mapDbError(error: PostgrestError, redact = false): EngineError {
  if (error.code === "P0001" && error.hint) return { code: error.hint, message: activationMessage(error.message) };
  if (error.code === "42501") return { code: "FORBIDDEN", message: "You are not allowed to perform this action." };
  if (error.code === "23505") return { code: "DUPLICATE", message: "A record with these details already exists." };
  if (redact) console.error("[workflow-engine] database error", error.code);
  else console.error("[workflow-engine] database error", error);
  return { code: "DB_ERROR", message: "Something went wrong while saving. Please retry." };
}

async function resolveActor(supabase: ServerClient): Promise<Actor | null> {
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) return null;
  // 052: an active CRM user is required (removed users are refused here and again by the database).
  // No RBAC between active users (026); the legacy role is recorded for audit only.
  const read = await readMyCrmStatus(supabase);
  const me = read.kind === "ok" ? read.status : null;
  return {
    id: userId, role: me?.legacy_role ?? null, active: me?.id === userId && me.status === "active" && !mfaPending(me),
    unavailable: read.kind === "unavailable",
  };
}

/** Best-effort audit of a blocked attempt. Never throws, never blocks the response. */
async function auditBlocked(
  actor: Actor | null,
  operation: string,
  error: EngineError,
  context: { studentId?: string | null; entityType: string; entityId?: string | null },
) {
  if (error.code === "VALIDATION_FAILED" || error.code === "DB_ERROR") return;
  if (!process.env.SUPABASE_SECRET_KEY && !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  try {
    const admin = createAdminClient();
    await admin.from("activity_logs").insert({
      student_id: context.studentId ?? null,
      actor_id: actor?.id ?? null,
      actor_role: actor?.role ?? null,
      action: "guardrail.blocked",
      entity_type: context.entityType,
      entity_id: context.entityId ?? null,
      details: { operation, code: error.code, message: error.message } satisfies Json,
    });
  } catch (e) {
    console.warn("[workflow-engine] failed to audit blocked attempt", e);
  }
}

async function run<TInput, TOut>(opts: {
  operation: string;
  schema: z.ZodType<TInput>;
  input: unknown;
  entityType: string;
  entity: (input: TInput) => { studentId?: string | null; entityId?: string | null };
  execute: (supabase: ServerClient, input: TInput) => PromiseLike<{ data: unknown; error: PostgrestError | null }>;
  parse: (data: unknown) => TOut;
  /** Never log the raw database error (identity documents). */
  redactDbErrors?: boolean;
}): Promise<EngineResult<TOut>> {
  const parsed = opts.schema.safeParse(opts.input);
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const actor = await resolveActor(supabase);
  const ctx = { entityType: opts.entityType, ...opts.entity(parsed.data) };

  if (!actor) return fail("UNAUTHENTICATED", "Your session has expired. Please sign in again.");
  if (actor.unavailable) return fail("UNAVAILABLE", "Nothing was saved: the CRM could not be reached. Retry in a moment.");
  if (!actor.active) return fail("ACCOUNT_REMOVED", "Your CRM access has been removed.");

  const { data, error } = await opts.execute(supabase, parsed.data);
  if (error) {
    const mapped = mapDbError(error, opts.redactDbErrors);
    await auditBlocked(actor, opts.operation, mapped, ctx);
    return { ok: false, error: mapped };
  }
  try {
    return ok(opts.parse(data));
  } catch (e) {
    console.error(`[workflow-engine] ${opts.operation}: unexpected response shape`, opts.redactDbErrors ? (e instanceof Error ? e.name : "error") : e);
    return fail("CONTRACT_MISMATCH", "The server returned an unexpected response. Refresh and retry.");
  }
}

const parseSummary = (data: unknown) => gatekeeperSummarySchema.parse(data);

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Read the authoritative gatekeeper summary for one student. */
export async function getStudentGatekeeperSummary(studentId: string): Promise<EngineResult<GatekeeperSummary>> {
  const id = z.uuid().safeParse(studentId);
  if (!id.success) return validationFailure(id.error);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_student_gatekeeper_summary", { p_student_id: id.data });
  if (error) return { ok: false, error: mapDbError(error) };
  const parsed = gatekeeperSummarySchema.safeParse(data);
  if (!parsed.success) return fail("CONTRACT_MISMATCH", "Unexpected summary shape from database.");
  return ok(parsed.data);
}

/**
 * Complete the next sub-stage (or mark an optional one N/A with a note).
 * Enforces: Activation, strict step order, payment blockers, document approvals.
 * Auto-unlocks: next step, stage completion -> next stage + its documents, fee unlocks.
 */
export async function completeStudentStep(input: z.input<typeof completeStepInput>) {
  return run({
    operation: "complete_student_step",
    schema: completeStepInput,
    input,
    entityType: "student_step",
    entity: (i) => ({ entityId: i.stepId }),
    execute: (sb, i) =>
      sb.rpc("complete_student_step", {
        p_step_id: i.stepId,
        p_mark_not_applicable: i.markNotApplicable,
        p_note: i.note ?? null,
      }),
    parse: parseSummary,
  });
}

/** Log a (partial) payment with receipt against an unlocked fee. Pending until verified. */
export async function logPaymentTransaction(input: z.input<typeof logPaymentInput>) {
  return run({
    operation: "log_payment_transaction",
    schema: logPaymentInput,
    input,
    entityType: "student_fee",
    entity: (i) => ({ entityId: i.studentFeeId }),
    execute: (sb, i) =>
      sb.rpc("log_payment_transaction", {
        p_student_fee_id: i.studentFeeId,
        p_amount: i.amount,
        p_payment_method: i.paymentMethod,
        p_paid_on: i.paidOn,
        p_receipt_path: i.receiptPath,
        p_reference_number: i.referenceNumber ?? null,
        p_notes: i.notes ?? null,
      }),
    parse: (data) => ({ transactionId: z.uuid().parse(data) }),
  });
}

/**
 * Payment verification. On verify: fee -> partially_paid | paid; when the gate fee is
 * paid, enrollment is activated and Stage 1 + its documents unlock; sequential fees unlock.
 */
export async function verifyPaymentTransaction(input: z.input<typeof verifyPaymentInput>) {
  return run({
    operation: "verify_payment_transaction",
    schema: verifyPaymentInput,
    input,
    entityType: "payment_transaction",
    entity: (i) => ({ entityId: i.transactionId }),
    execute: (sb, i) =>
      sb.rpc("verify_payment_transaction", {
        p_transaction_id: i.transactionId,
        p_decision: i.decision,
        p_reason: i.reason ?? null,
      }),
    parse: parseSummary,
  });
}

/** Register a file already uploaded to `student-documents/<student>/<document>/...` as a new version. */
export async function registerDocumentUpload(input: z.input<typeof registerUploadInput>) {
  return run({
    operation: "register_document_upload",
    schema: registerUploadInput,
    input,
    entityType: "student_document",
    entity: (i) => ({ entityId: i.documentId }),
    execute: (sb, i) =>
      sb.rpc("register_document_upload", {
        p_document_id: i.documentId,
        p_storage_path: i.storagePath,
        p_file_name: i.fileName,
        p_mime_type: i.mimeType ?? null,
        p_size_bytes: i.sizeBytes ?? null,
      }),
    parse: (data) =>
      z.object({ document_id: z.uuid(), version: z.number().int(), status: z.string() }).parse(data),
  });
}

/** Document review: start_review | approved | rejected (reason mandatory on rejection). */
export async function reviewDocument(input: z.input<typeof reviewDocumentInput>) {
  return run({
    operation: "review_document",
    schema: reviewDocumentInput,
    input,
    entityType: "student_document",
    entity: (i) => ({ entityId: i.documentId }),
    execute: (sb, i) =>
      sb.rpc("review_document", {
        p_document_id: i.documentId,
        p_decision: i.decision,
        p_reason: i.reason ?? null,
      }),
    parse: (data) => z.object({ document_id: z.uuid(), status: z.string() }).parse(data),
  });
}

/** Ad-hoc document request with tags (EQE, Apostille, TRC…). Requires activated enrollment. */
export async function requestAdditionalDocument(input: z.input<typeof requestDocumentInput>) {
  return run({
    operation: "request_additional_document",
    schema: requestDocumentInput,
    input,
    entityType: "student",
    entity: (i) => ({ studentId: i.studentId, entityId: i.studentId }),
    execute: (sb, i) =>
      sb.rpc("request_additional_document", {
        p_student_id: i.studentId,
        p_name: i.name,
        p_tags: i.tags,
        p_note: i.note ?? null,
        p_due_date: i.dueDate ?? null,
      }),
    parse: (data) => ({ documentId: z.uuid().parse(data) }),
  });
}

/**
 * Short-lived signed URL for a private object. Access is checked by storage RLS.
 * `download`: false = inline preview; true = attachment under the stored name; a string = attachment under that
 * standardized name (lib/download-filename) — storage is never renamed, only the response's Content-Disposition.
 */
export async function createSignedFileUrl(
  bucket: "student-documents" | "payment-receipts",
  path: string,
  expiresInSeconds = 60,
  download: boolean | string = false,
): Promise<EngineResult<{ url: string }>> {
  const supabase = await createClient();
  const name = typeof download === "string" ? safeDownloadName(download) : null;
  const { data, error } = await supabase.storage
    .from(bucket)
    .createSignedUrl(path, expiresInSeconds, download ? { download: name ?? path.split("/").pop() ?? true } : undefined);
  if (error || !data) return fail("FORBIDDEN", "File not found or access denied.");
  return ok({ url: data.signedUrl });
}

// ---------------------------------------------------------------------------
// Phase 2: onboarding + interviews
// ---------------------------------------------------------------------------
export { onboardStudentInput, type OnboardStudentInput };

/**
 * Onboard a student. The INSERT fires the DB snapshot trigger (5 stages, 23 steps,
 * 16 documents, 5 fees since 015), generates the TRV code and writes `student.created` to
 * activity_logs — all in one transaction.
 */
export async function onboardStudent(input: OnboardStudentInput) {
  return run({
    operation: "onboard_student",
    schema: onboardStudentInput,
    input,
    entityType: "student",
    entity: () => ({}),
    execute: async (sb, i) => {
      const [first, ...rest] = i.fullName.split(/\s+/);
      const res = await sb
        .from("students")
        .insert({
          first_name: first,
          last_name: rest.join(" ") || null,
          gender: i.gender,
          date_of_birth: i.dateOfBirth,
          phone: i.phone,
          guardian_phone: i.guardianPhone ?? null,
          guardian_name: i.guardianName ?? null,
          alternate_phone: i.alternatePhone ?? null,
          father_name: i.fatherName ?? null,
          father_phone: i.fatherPhone ?? null,
          mother_name: i.motherName ?? null,
          mother_phone: i.motherPhone ?? null,
          email: i.email ?? null,
          nationality: i.nationality,
          // `state`/`city` mirror the residence (Goa residency and existing readers use them).
          city: i.residentialCity ?? null,
          state: i.residentialState ?? null,
          residential_country: i.residentialCountry,
          residential_state: i.residentialState ?? null,
          residential_city: i.residentialCity ?? null,
          is_minor_override: i.minorOverride,
          passport_number: i.passportNumber ?? null,
          passport_status: i.passportStatus ?? null,
          aadhaar_number: i.aadhaarNumber ?? null,
          father_passport_no: i.fatherPassportNo ?? null,
          mother_passport_no: i.motherPassportNo ?? null,
          neet_qualification: i.neetQualification,
          university_id: i.universityId,
          course: i.course ?? null,
          academic_year: i.academicYear,
          intake: i.intake,
          external_partner_id: i.externalPartnerId ?? null,
          passport_updated: i.passportUpdated,
        })
        .select("id, student_code")
        .single();
      if (res.error?.code === "23505") {
        const msg = res.error.message.includes("passport")
          ? "A student with this passport number already exists."
          : res.error.message.includes("external_partner")
            ? "This External Partner ID is already linked to another student."
            : "A student with these details already exists.";
        return { data: null, error: { ...res.error, code: "P0001", hint: "DUPLICATE", message: msg } as PostgrestError };
      }
      return res;
    },
    parse: (data) => z.object({ id: z.uuid(), student_code: z.string() }).parse(data),
  });
}

export const scheduleInterviewInput = z.object({
  studentId: z.uuid({ error: "Select a student." }),
  kind: z.enum(["interview", "grammar_test"]),
  scheduledAt: z.iso.datetime({ offset: true, error: "Pick a date and time." }),
  durationMinutes: z.coerce.number().int().min(5).max(480).default(30),
  mode: z.enum(["online", "in_person", "phone"]).default("online"),
  location: optional(z.string().trim().max(300)),
  notes: optional(z.string().trim().max(1000)),
});

export async function scheduleInterview(input: z.input<typeof scheduleInterviewInput>) {
  return run({
    operation: "schedule_student_interview",
    schema: scheduleInterviewInput,
    input,
    entityType: "student",
    entity: (i) => ({ studentId: i.studentId, entityId: i.studentId }),
    execute: (sb, i) =>
      sb.rpc("schedule_student_interview", {
        p_student_id: i.studentId,
        p_kind: i.kind,
        p_scheduled_at: i.scheduledAt,
        p_duration_minutes: i.durationMinutes,
        p_mode: i.mode,
        p_location: i.location ?? null,
        p_notes: i.notes ?? null,
      }),
    parse: (data) => ({ interviewId: z.uuid().parse(data) }),
  });
}

export const updateInterviewInput = z
  .object({
    interviewId: z.uuid(),
    status: z.enum(["completed", "no_show", "cancelled"]),
    note: optional(z.string().trim().max(1000)),
  })
  .refine((v) => v.status === "completed" || (v.note ?? "").length >= 3, {
    path: ["note"],
    error: "Add a short note explaining the change.",
  });

export async function updateInterviewStatus(input: z.input<typeof updateInterviewInput>) {
  return run({
    operation: "update_interview_status",
    schema: updateInterviewInput,
    input,
    entityType: "student_interview",
    entity: (i) => ({ entityId: i.interviewId }),
    execute: (sb, i) =>
      sb.rpc("update_interview_status", { p_interview_id: i.interviewId, p_status: i.status, p_note: i.note ?? null }),
    parse: () => ({ ok: true as const }),
  });
}

// ---------------------------------------------------------------------------
// Phase 3: profile edits, status, reschedule
// ---------------------------------------------------------------------------
type StudentUpdatePatch = Database["public"]["Tables"]["students"]["Update"];

/**
 * Edit student profile fields. Column-level grants + RLS + trg_students_guard_update
 * enforce the rules; trg_students_audit_update writes
 * `student.updated` / `student.reassigned` / `student.partner_linked` to activity_logs.
 */
export async function updateStudentProfile(input: UpdateStudentInput) {
  return run({
    operation: "update_student_profile",
    schema: updateStudentInput,
    input,
    entityType: "student",
    entity: (i) => ({ studentId: i.studentId, entityId: i.studentId }),
    execute: async (sb, i) => {
      const patch: StudentUpdatePatch = {};
      if (i.fullName !== undefined) {
        const [first, ...rest] = i.fullName.split(/\s+/);
        patch.first_name = first;
        patch.last_name = rest.join(" ") || null;
      }
      if (i.gender !== undefined) patch.gender = i.gender;
      if (i.dateOfBirth !== undefined) patch.date_of_birth = i.dateOfBirth;
      if (i.phone !== undefined) patch.phone = i.phone;
      if (i.guardianPhone !== undefined) patch.guardian_phone = i.guardianPhone;
      if (i.guardianName !== undefined) patch.guardian_name = i.guardianName;
      if (i.alternatePhone !== undefined) patch.alternate_phone = i.alternatePhone;
      if (i.fatherName !== undefined) patch.father_name = i.fatherName;
      if (i.fatherPhone !== undefined) patch.father_phone = i.fatherPhone;
      if (i.motherName !== undefined) patch.mother_name = i.motherName;
      if (i.motherPhone !== undefined) patch.mother_phone = i.motherPhone;
      if (i.email !== undefined) patch.email = i.email;
      if (i.nationality !== undefined) patch.nationality = i.nationality;
      if (i.city !== undefined) patch.city = i.city;
      if (i.state !== undefined) patch.state = i.state;
      if (i.residentialCountry !== undefined) patch.residential_country = i.residentialCountry;
      if (i.residentialState !== undefined) patch.residential_state = patch.state = i.residentialState;
      if (i.residentialCity !== undefined) patch.residential_city = patch.city = i.residentialCity;
      if (i.passportNumber !== undefined) patch.passport_number = i.passportNumber;
      if (i.passportStatus !== undefined) patch.passport_status = i.passportStatus;
      if (i.aadhaarNumber !== undefined) patch.aadhaar_number = i.aadhaarNumber;
      if (i.fatherPassportNo !== undefined) patch.father_passport_no = i.fatherPassportNo;
      if (i.motherPassportNo !== undefined) patch.mother_passport_no = i.motherPassportNo;
      if (i.neetQualification !== undefined) patch.neet_qualification = i.neetQualification;
      if (i.minorOverride !== undefined) patch.is_minor_override = i.minorOverride;
      if (i.passportUpdated !== undefined) patch.passport_updated = i.passportUpdated;
      if (i.course !== undefined) patch.course = i.course;
      if (i.academicYear !== undefined) patch.academic_year = i.academicYear;
      if (i.intake !== undefined) patch.intake = i.intake;
      if (i.externalPartnerId !== undefined) patch.external_partner_id = i.externalPartnerId;
      if (i.assignedExecutiveId !== undefined) patch.assigned_executive_id = i.assignedExecutiveId;
      if (i.notes !== undefined) patch.notes = i.notes;
      if (Object.keys(patch).length === 0) return { data: { id: i.studentId }, error: null };

      const res = await sb.from("students").update(patch).eq("id", i.studentId).select("id").maybeSingle();
      if (res.error?.code === "23505") {
        const msg = res.error.message.includes("passport")
          ? "Another student already has this passport number."
          : "This External Partner ID is already linked to another student.";
        return { data: null, error: { ...res.error, code: "P0001", hint: "DUPLICATE", message: msg } as PostgrestError };
      }
      if (!res.error && !res.data) {
        return { data: null, error: { code: "P0001", hint: "FORBIDDEN", message: "You cannot edit this student.", details: "", name: "PostgrestError" } as PostgrestError };
      }
      return res;
    },
    parse: (data) => z.object({ id: z.uuid() }).parse(data),
  });
}

export const setStudentStatusInput = z.object({
  studentId: z.uuid(),
  status: z.enum(["active", "on_hold", "withdrawn"]),
  note: z.string().trim().min(5, "Add a note (min 5 characters)."),
});

export async function setStudentStatus(input: z.input<typeof setStudentStatusInput>) {
  return run({
    operation: "set_student_status",
    schema: setStudentStatusInput,
    input,
    entityType: "student",
    entity: (i) => ({ studentId: i.studentId, entityId: i.studentId }),
    execute: (sb, i) => sb.rpc("set_student_status", { p_student_id: i.studentId, p_status: i.status, p_note: i.note }),
    parse: () => ({ ok: true as const }),
  });
}

export const rescheduleInterviewInput = z.object({
  interviewId: z.uuid(),
  scheduledAt: z.iso.datetime({ offset: true, error: "Pick a date and time." }),
  note: optional(z.string().trim().max(1000)),
});

export async function rescheduleInterview(input: z.input<typeof rescheduleInterviewInput>) {
  return run({
    operation: "reschedule_student_interview",
    schema: rescheduleInterviewInput,
    input,
    entityType: "student_interview",
    entity: (i) => ({ entityId: i.interviewId }),
    execute: (sb, i) =>
      sb.rpc("reschedule_student_interview", { p_interview_id: i.interviewId, p_scheduled_at: i.scheduledAt, p_note: i.note ?? null }),
    parse: () => ({ ok: true as const }),
  });
}

const refundInput = z.object({
  studentId: z.uuid(), amount: z.coerce.number().positive().max(9999999999.99).multipleOf(0.01),
  currency: z.enum(["INR","USD","EUR"]), date: z.iso.date(),
  method: z.enum(["UPI","NEFT/RTGS","Bank Transfer","Cash","Other"]),
  reference: z.string().trim().max(150), reason: z.string().trim().min(1).max(1000),
  notes: z.string().trim().max(2000), receipt: z.string().max(400).nullable(),
});

export async function markStudentRefunded(input: z.input<typeof refundInput>) {
  return run({
    operation: "mark_student_refunded", schema: refundInput, input, entityType: "student",
    entity: i => ({ studentId: i.studentId }),
    execute: (sb,i) => sb.rpc("mark_student_refunded", { p_student_id:i.studentId, p_amount:i.amount,
      p_currency:i.currency, p_date:i.date, p_method:i.method, p_reference:i.reference, p_reason:i.reason,
      p_notes:i.notes, p_receipt:i.receipt }),
    parse: data => z.uuid().parse(data),
  });
}

export async function restoreRefundedStudent(input: { studentId: string; reason: string }) {
  return run({
    operation: "restore_refunded_student", schema: refundInput.pick({ studentId:true, reason:true }),
    input, entityType:"student", entity: i => ({ studentId:i.studentId }),
    execute: (sb,i) => sb.rpc("restore_refunded_student",{ p_student_id:i.studentId, p_reason:i.reason }),
    parse: () => null,
  });
}

const dmsItemUpdate = z.object({
  id: z.uuid(), student: z.uuid(),
  changes: z.object({
    status: z.enum(["pending","in_progress","completed","not_applicable"]).optional(),
    assigned_to: z.uuid().nullable().optional(), remarks: z.string().max(10000).nullable().optional(),
  }).strict(),
});
export async function updateDmsItem(input: z.input<typeof dmsItemUpdate>) {
  return run({ operation: "update_dms_item", schema: dmsItemUpdate, input, entityType: "student_dms_item",
    entity: i => ({ studentId: i.student, entityId: i.id }),
    execute: (sb,i) => sb.rpc("edit_admission_item", { p_student: i.student, p_item: i.id, p_changes: i.changes }),
    parse: data => ({ id: z.uuid().parse(data) }),
  });
}
const dmsUpload = z.object({
  p_item:z.uuid(), p_path:z.string().min(1), p_name:z.string().trim().min(1).max(255),
  p_mime:z.enum(["application/pdf","image/png","image/jpeg","image/webp"]),
  p_size:z.number().int().positive().max(15728640), p_replace:z.uuid().nullable(), p_payment:z.uuid().nullable().default(null),
  p_role:z.enum(["receipt","swift_receipt","payment_proof","tt_copy"]).nullable().default(null),
});
export async function registerDmsFile(input: unknown) {
  return run({ operation:"register_dms_file", schema:dmsUpload, input, entityType:"student_dms_item",
    entity:i => ({entityId:i.p_item}), execute:(sb,i) => sb.rpc("register_dms_file",i), parse:data => z.uuid().parse(data),
  });
}

const nameDiversionInput = z.object({
  p_student: z.uuid(), p_parent: z.uuid(), p_person: z.enum(["Child", "Mother", "Father"]), p_selected: z.boolean(),
});
export async function changeNameDiversionPerson(input: z.input<typeof nameDiversionInput>) {
  return run({
    operation: "set_name_diversion_person", schema: nameDiversionInput, input, entityType: "student_dms_item",
    entity: value => ({ studentId: value.p_student, entityId: value.p_parent }),
    execute: (db, value) => db.rpc("set_name_diversion_person", value),
    parse: value => z.uuid().parse(value),
  });
}

// ---------------------------------------------------------------------------
// Payment management (014): category payments on the shared ledger
// ---------------------------------------------------------------------------
const paymentAmounts = {
  method: z.enum(["bank_transfer", "upi", "card", "cheque", "cash", "wire_transfer", "other"]),
  paidAt: z.iso.datetime({ offset: true, error: "Enter the payment date and time." }),
  amountUsd: z.number().positive().multipleOf(0.01, "Max 2 decimals.").nullable(),
  amountInr: z.number().positive().multipleOf(0.01, "Max 2 decimals.").nullable(),
  paidCurrency: z.enum(["INR", "USD"]),
  reference: z.string().trim().max(120).nullable(),
  remarks: z.string().trim().max(1000).nullable(),
};
const paymentChannel = {
  channel: z.enum(["wsfx", "link_payment"]).nullable().default(null),
  mode: z.string().trim().max(60).nullable().default(null),
};
export const logStudentPaymentInput = z.object({
  studentId: z.uuid(),
  category: z.enum(PAYMENT_CATEGORY_KEYS),
  ...paymentAmounts,
  ...paymentChannel,
  /** 019: payments saved from the Student Payments tab are verified on save (pass false only for a Finance-queue entry). */
  autoConfirm: z.boolean().default(true),
});
export const updateStudentPaymentInput = z.object({ paymentId: z.uuid(), ...paymentAmounts, ...paymentChannel });
const amountArgs = (i: z.infer<typeof updateStudentPaymentInput> | z.infer<typeof logStudentPaymentInput>) => ({
  p_method: i.method, p_paid_at: i.paidAt, p_amount_usd: i.amountUsd, p_amount_inr: i.amountInr,
  // 028: USD + INR are independent manual amounts; no exchange rate is ever sent.
  p_exchange_rate: null, p_paid_currency: i.paidCurrency, p_reference: i.reference || null, p_remarks: i.remarks || null,
  p_payment_channel: i.channel, p_payment_mode: i.mode || null,
});

/** Saves a payment and, by default (019), confirms it in the same transaction. paid_at is the real payment moment; logged_at/by are stamped by the DB. */
export async function logStudentPayment(input: z.input<typeof logStudentPaymentInput>) {
  return run({
    operation: "log_student_payment", schema: logStudentPaymentInput, input, entityType: "payment_transaction",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("log_student_payment", { p_student: i.studentId, p_category: i.category, ...amountArgs(i), p_auto_confirm: i.autoConfirm }),
    parse: (data) => ({ paymentId: z.uuid().parse(data) }),
  });
}
// 030: one payment covering 1..n selected components of a card group, saved as one verified record per component.
// 032: membership is per layout (payment_layout_categories), so the DB checks it; INR components carry no USD amount.
export const logCombinedPaymentInput = z.object({
  studentId: z.uuid(),
  group: z.enum(PAYMENT_GROUP_KEYS as [string, ...string[]]),
  components: z.array(z.object({
    category: z.enum(PAYMENT_CATEGORY_KEYS).refine((c) => c !== "admission_fee", "The Admission Fee is recorded on its own."),
    amountUsd: z.number().positive("Enter a USD amount greater than zero.").multipleOf(0.01, "Max 2 decimals.").nullable().default(null),
    amountInr: z.number().positive("Enter the INR amount greater than zero.").multipleOf(0.01, "Max 2 decimals."),
  })).min(1, "Select at least one component to pay.").max(8),
  method: paymentAmounts.method,
  paidAt: paymentAmounts.paidAt,
  reference: paymentAmounts.reference,
  remarks: paymentAmounts.remarks,
  ...paymentChannel,
}).refine((i) => new Set(i.components.map((c) => c.category)).size === i.components.length, { message: "Each component can be selected once.", path: ["components"] });

/** Records the selected components atomically (log_combined_payment); returns the payment ids in selection order. */
export async function logCombinedPayment(input: z.input<typeof logCombinedPaymentInput>) {
  return run({
    operation: "log_combined_payment", schema: logCombinedPaymentInput, input, entityType: "payment_transaction",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("log_combined_payment", {
      p_student: i.studentId, p_group: i.group,
      p_components: i.components.map((c) => ({ category: c.category, amount_usd: c.amountUsd, amount_inr: c.amountInr })),
      p_method: i.method, p_paid_at: i.paidAt, p_reference: i.reference || null, p_remarks: i.remarks || null,
      p_payment_channel: i.channel, p_payment_mode: i.mode || null,
    }),
    parse: (data) => ({ paymentIds: z.array(z.uuid()).min(1).parse(data) }),
  });
}
export async function updateStudentPayment(input: z.input<typeof updateStudentPaymentInput>) {
  return run({
    operation: "update_student_payment", schema: updateStudentPaymentInput, input, entityType: "payment_transaction",
    entity: (i) => ({ entityId: i.paymentId }),
    execute: (sb, i) => sb.rpc("update_student_payment", { p_payment: i.paymentId, ...amountArgs(i) }),
    parse: (data) => ({ paymentId: z.uuid().parse(data) }),
  });
}
const deletePaymentInput = z.object({ paymentId: z.uuid(), reason: z.string().trim().min(5, "A reason (min 5 characters) is required.").max(1000) });
export async function deleteStudentPayment(input: z.input<typeof deletePaymentInput>) {
  return run({
    operation: "delete_student_payment", schema: deletePaymentInput, input, entityType: "payment_transaction",
    entity: (i) => ({ entityId: i.paymentId }),
    execute: (sb, i) => sb.rpc("delete_student_payment", { p_payment: i.paymentId, p_reason: i.reason }),
    parse: () => null,
  });
}
const deleteStudentInput = z.object({ studentId: z.uuid() });
/**
 * 025: permanently delete a student and every child row in one DB transaction (super admin only, enforced by
 * delete_student_permanently). Returns the student's storage objects as "bucket/path" for the caller to purge
 * AFTER the transaction has committed.
 */
export async function deleteStudentPermanently(input: z.input<typeof deleteStudentInput>) {
  return run({
    operation: "delete_student_permanently", schema: deleteStudentInput, input, entityType: "student",
    // The student row is gone on success; a blocked attempt still references it.
    entity: (i) => ({ studentId: i.studentId, entityId: i.studentId }),
    execute: (sb, i) => sb.rpc("delete_student_permanently", { p_student_id: i.studentId }),
    parse: (data) => z.array(z.string()).parse(data ?? []),
  });
}
const rateInput = z.object({ rate: z.number().positive().max(999.9999) });
export async function setUsdToInrRate(input: z.input<typeof rateInput>) {
  return run({
    operation: "set_usd_to_inr_rate", schema: rateInput, input, entityType: "app_setting",
    entity: () => ({}),
    execute: (sb, i) => sb.rpc("set_usd_to_inr_rate", { p_rate: i.rate }),
    parse: (data) => Number(data),
  });
}

// ---------------------------------------------------------------------------
// 016: Test Schedule, Admission Fee terms and dues
// ---------------------------------------------------------------------------
const testScheduleInput = z.object({
  studentId: z.uuid(),
  status: z.enum(["pending", "passed", "rescheduled"]),
  /** 019: ISO instant with offset (entered in IST); null clears the date & time. */
  at: z.iso.datetime({ offset: true }).nullable().default(null),
});
/** Updates students.test_schedule_status + test_schedule_at and the Stage 01 task in one transaction. */
export async function setTestScheduleStatus(input: z.input<typeof testScheduleInput>) {
  return run({
    operation: "set_test_schedule_status", schema: testScheduleInput, input, entityType: "student",
    entity: (i) => ({ studentId: i.studentId, entityId: i.studentId }),
    execute: (sb, i) => sb.rpc("set_test_schedule_status", { p_student: i.studentId, p_status: i.status, p_at: i.at }),
    parse: (data) => z.enum(["pending", "passed", "rescheduled"]).parse(data),
  });
}
const feeTermsInput = z.object({
  studentId: z.uuid(),
  paymentType: z.enum(["full", "upfront"]),
  discountInr: z.number().min(0).multipleOf(0.01, "Max 2 decimals."),
  note: z.string().trim().max(500).nullable().default(null),
});
export async function setAdmissionFeeTerms(input: z.input<typeof feeTermsInput>) {
  return run({
    operation: "set_admission_fee_terms", schema: feeTermsInput, input, entityType: "student_fee",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("set_admission_fee_terms", { p_student: i.studentId, p_payment_type: i.paymentType, p_discount_inr: i.discountInr, p_note: i.note }),
    parse: (data) => ({ feeId: z.uuid().parse(data) }),
  });
}
// 045: Admission Fee dues clear automatically once the balance is settled (no manual mutation).

// ---------------------------------------------------------------------------
// 017: Admission Fee entry (terms + confirmed payment in one transaction)
// ---------------------------------------------------------------------------
const admissionPaymentInput = z.object({
  studentId: z.uuid(),
  paymentType: z.enum(["full", "upfront"]),
  discountInr: z.number().min(0).multipleOf(0.01, "Max 2 decimals."),
  amountInr: z.number().positive("Enter the amount received.").multipleOf(0.01, "Max 2 decimals."),
  paidAt: z.iso.datetime({ offset: true, error: "Enter the payment date and time." }),
  method: z.enum(["bank_transfer", "upi", "card", "cheque", "cash", "wire_transfer", "other"]),
  reference: z.string().trim().max(120).nullable(),
  remarks: z.string().trim().max(1000).nullable(),
});
/** Saves a confirmed Admission Fee payment; the DB issues the next invoice version in the same transaction. */
export async function recordAdmissionPayment(input: z.input<typeof admissionPaymentInput>) {
  return run({
    operation: "record_admission_payment", schema: admissionPaymentInput, input, entityType: "payment_transaction",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("record_admission_payment", { p_student: i.studentId, p_payment_type: i.paymentType,
      p_discount_inr: i.discountInr, p_amount_inr: i.amountInr, p_paid_at: i.paidAt, p_method: i.method,
      p_reference: i.reference || null, p_remarks: i.remarks || null }),
    parse: (data) => ({ paymentId: z.uuid().parse(data) }),
  });
}

// ---------------------------------------------------------------------------
// 029: student-specific applicable fees
// ---------------------------------------------------------------------------
const feeAmountInput = z.object({
  studentId: z.uuid(),
  category: z.enum(PAYMENT_CATEGORY_KEYS),
  amount: z.number().positive("The applicable fee must be greater than zero.").multipleOf(0.01, "Max 2 decimals.").max(999_999_999),
  reason: z.string().trim().max(500).nullable().default(null),
});
const feeBalanceSchema = z.object({
  fee_category: z.enum(PAYMENT_CATEGORY_KEYS),
  applicable_fee: z.coerce.number(),
  default_amount: z.coerce.number(),
  total_received: z.coerce.number(),
  outstanding_balance: z.coerce.number(),
  payment_status: z.enum(["paid", "partial", "pending"]),
  is_revised: z.boolean(),
});
/**
 * Sets the student's applicable fee for one category (applicable = revised ?? default). The DB refuses
 * amounts ≤ 0 or below what is already received, audits the edit and keeps every payment guard in sync.
 */
export async function setStudentFeeAmount(input: z.input<typeof feeAmountInput>) {
  return run({
    operation: "set_student_fee_amount", schema: feeAmountInput, input, entityType: "student_fee",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("set_student_fee_amount", { p_student: i.studentId, p_category: i.category, p_amount: i.amount, p_reason: i.reason || null }),
    parse: (data) => feeBalanceSchema.parse(data),
  });
}

// ---------------------------------------------------------------------------
// 033: flight-ticket / visa OCR records
// ---------------------------------------------------------------------------
const travelDocType = z.enum(["flight_ticket", "visa"]);
const textField = z.string().trim().max(300).nullable().optional();
const localDateTime = z.union([z.literal(""), z.iso.datetime({ local: true, error: "Use a valid date and time." })]).nullable().optional();
const plainDate = z.union([z.literal(""), z.iso.date({ error: "Use a valid date." })]).nullable().optional();
const iataCode = z.union([z.literal(""), z.string().trim().regex(/^[A-Za-z]{3}$/, "Use a 3-letter airport code.")]).nullable().optional();
/** 034: one flight leg (validated again by fn_flight_segments_clean). */
const flightSegmentInput = z.object({
  airline: textField, flight_number: textField,
  departure_city: textField, departure_airport_code: iataCode, departure_datetime: localDateTime, departure_terminal: textField,
  arrival_city: textField, arrival_airport_code: iataCode, arrival_datetime: localDateTime, arrival_terminal: textField,
  flight_duration: textField, layover_after: textField,
}).strict();
const flightSegmentsInput = z.array(flightSegmentInput).max(MAX_SEGMENTS, `A ticket can have at most ${MAX_SEGMENTS} flight legs.`);
const flightFieldsInput = z.object({
  passenger_name: textField, airline: textField, flight_number: textField, pnr: textField, ticket_number: textField,
  departure_city: textField, departure_airport_code: textField, departure_datetime: localDateTime,
  arrival_city: textField, arrival_airport_code: textField, arrival_datetime: localDateTime,
  terminal: textField, baggage_allowance: textField, layover_summary: textField,
  segments: flightSegmentsInput.nullable().optional(),
}).strict();
const visaFieldsInput = z.object({
  holder_name: textField, visa_number: textField, passport_number: textField, destination_country: textField,
  visa_type: textField, entries: z.union([z.literal(""), z.enum(VISA_ENTRIES)]).nullable().optional(),
  issue_date: plainDate, start_date: plainDate, expiry_date: plainDate, duration_of_stay: textField, issuing_authority: textField,
}).strict();
const travelRecordSchema = z.looseObject({ id: z.uuid(), student_id: z.uuid(), ocr_status: z.enum(["pending", "extracted", "manual", "failed"]) });
const parseTravelRecord = <T extends TravelDocType>(data: unknown) => travelRecordSchema.parse(data) as unknown as TravelDocRecord<T>;

const registerTravelDocInput = z.object({
  studentId: z.uuid(), docType: travelDocType,
  storagePath: z.string().min(1).max(500), fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"], { error: "Only PDF, JPEG, PNG or WebP files are allowed." }),
});
export type RegisterTravelDocInput = z.input<typeof registerTravelDocInput>;
/** Records an uploaded ticket / visa file (ocr_status 'pending'); re-registering the same path returns the saved row. */
export async function registerTravelDocument(input: unknown) {
  return run({
    operation: "register_travel_document", schema: registerTravelDocInput, input, entityType: "travel_document",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("register_travel_document", { p_student: i.studentId, p_doc_type: i.docType, p_path: i.storagePath, p_name: i.fileName, p_mime: i.mimeType }),
    parse: (data) => parseTravelRecord(data),
  });
}

const saveOcrInput = z.object({
  docType: travelDocType, recordId: z.uuid(), status: z.enum(["extracted", "failed", "manual"]),
  fields: z.record(z.string(), z.union([z.string().nullable(), flightSegmentsInput])).default({}), raw: z.unknown().optional(), error: z.string().max(500).nullable().optional(),
});
/** Stores an OCR outcome. Only 'extracted' writes fields (034: incl. `segments`, '[]' when absent); 'failed' / 'manual' keep what staff entered. */
export async function saveTravelDocumentOcr(input: z.input<typeof saveOcrInput>) {
  return run({
    operation: "save_travel_document_ocr", schema: saveOcrInput, input, entityType: "travel_document",
    entity: (i) => ({ entityId: i.recordId }),
    execute: (sb, i) => sb.rpc("save_travel_document_ocr", { p_doc_type: i.docType, p_record: i.recordId, p_status: i.status,
      p_fields: i.fields as Json, p_raw: (i.raw ?? null) as Json, p_error: i.error ?? null }),
    parse: (data) => parseTravelRecord(data),
  });
}

const archiveTravelDocInput = z.object({ studentId: z.uuid(), docType: travelDocType });
const archiveTravelDocResult = z.object({ archived: z.literal(true), record_id: z.uuid().nullable(), file: z.string().nullable() });
export type ArchiveTravelDocResult = z.infer<typeof archiveTravelDocResult>;
/**
 * 035: "Delete" on the ticket / visa card. Soft-archives the current record (is_current = false; row, file and history
 * kept) and logs it. Idempotent: with nothing current it still answers { archived: true, record_id: null }.
 */
export async function archiveTravelDocument(input: unknown) {
  return run({
    operation: "archive_travel_document", schema: archiveTravelDocInput, input, entityType: "travel_document",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("archive_travel_document", { p_student_id: i.studentId, p_doc_type: i.docType }),
    parse: (data) => archiveTravelDocResult.parse(data),
  });
}

const updateTravelDocInput = z.discriminatedUnion("docType", [
  z.object({ docType: z.literal("flight_ticket"), recordId: z.uuid(), fields: flightFieldsInput }),
  z.object({ docType: z.literal("visa"), recordId: z.uuid(), fields: visaFieldsInput }),
]);
export type UpdateTravelDocInput = z.input<typeof updateTravelDocInput>;
/** Staff edits of any extracted field (034: `segments` replaces the legs; omitted keeps them); logs only the fields that changed. */
export async function updateTravelDocument(input: UpdateTravelDocInput) {
  return run({
    operation: "update_travel_document", schema: updateTravelDocInput, input, entityType: "travel_document",
    entity: (i) => ({ entityId: i.recordId }),
    execute: (sb, i) => sb.rpc("update_travel_document", { p_doc_type: i.docType, p_record: i.recordId, p_fields: i.fields as Json }),
    parse: (data) => parseTravelRecord(data),
  });
}

// ---------------------------------------------------------------------------
// 038: NEET scorecard records
// ---------------------------------------------------------------------------
const neetValue = z.string().trim().max(NEET_FIELD_MAX, `At most ${NEET_FIELD_MAX} characters.`).nullable().optional();
const neetFieldsInput = z.object({
  candidate_number: neetValue, application_number: neetValue, total_marks_obtained: neetValue, all_india_rank: neetValue, category: neetValue,
}).strict();
const neetConfidenceInput = z.partialRecord(z.enum(NEET_FIELD_KEYS), z.number().min(0).max(1).nullable());
const neetRecordSchema = z.looseObject({ id: z.uuid(), student_id: z.uuid(), storage_path: z.string(), needs_review: z.boolean() });
const parseNeetRecord = (data: unknown) => neetRecordSchema.parse(data) as unknown as NeetRecord;

export const saveNeetScorecardInput = z.object({
  studentId: z.uuid(),
  storagePath: z.string().min(1).max(500),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"], { error: "Only PDF, JPEG, PNG or WebP files are allowed." }),
  fileSize: z.number().int().positive().max(15 * 1024 * 1024, "The scorecard must be 15 MB or smaller.").nullable().optional(),
  fields: neetFieldsInput,
  confidence: neetConfidenceInput.nullable().optional(),
});
export type SaveNeetScorecardInput = z.input<typeof saveNeetScorecardInput>;
/** Stores a reviewed scorecard upload: first upload ('uploaded') or a replacement ('replaced'; the previous file stays in history). */
export async function saveNeetScorecard(input: SaveNeetScorecardInput) {
  return run({
    operation: "save_neet_scorecard", schema: saveNeetScorecardInput, input, entityType: "student_neet_record",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("save_neet_scorecard", { p_student: i.studentId, p_path: i.storagePath, p_name: i.fileName, p_mime: i.mimeType,
      p_size: i.fileSize ?? null, p_fields: i.fields as Json, p_confidence: (i.confidence ?? null) as Json }),
    parse: parseNeetRecord,
  });
}

export const updateNeetRecordInput = z.object({ studentId: z.uuid(), fields: neetFieldsInput });
export type UpdateNeetRecordInput = z.input<typeof updateNeetRecordInput>;
/** Staff edits of the five NEET fields; logs an 'edited' history entry only when something changed. */
export async function updateNeetRecord(input: UpdateNeetRecordInput) {
  return run({
    operation: "update_neet_record", schema: updateNeetRecordInput, input, entityType: "student_neet_record",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("update_neet_record", { p_student: i.studentId, p_fields: i.fields as Json }),
    parse: parseNeetRecord,
  });
}

// ---------------------------------------------------------------------------
// 039: NEET Credentials (the password is encrypted here, on the server; the DB only ever sees ciphertext)
// ---------------------------------------------------------------------------
const credValue = (max: number) => z.string().trim().max(max, `At most ${max} characters.`).nullable().optional();
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const saveNeetCredentialsInput = z.object({
  studentId: z.uuid(),
  fields: z.object({
    candidate_name: credValue(NEET_CREDENTIAL_MAX.candidate_name),
    application_number: credValue(NEET_CREDENTIAL_MAX.application_number),
    email: credValue(NEET_CREDENTIAL_MAX.email).refine((v) => !v || EMAIL_RE.test(v), "Enter a valid email address."),
    registration_number: credValue(NEET_CREDENTIAL_MAX.registration_number),
  }).strict(),
  /** null / "" = keep the stored password untouched; anything else replaces it. Never trimmed, never logged. */
  password: z.string().max(NEET_PASSWORD_MAX, `At most ${NEET_PASSWORD_MAX} characters.`)
    .refine((v) => v === "" || v.trim().length > 0, "The password cannot be only spaces.").nullable().optional(),
});
export type SaveNeetCredentialsInput = z.input<typeof saveNeetCredentialsInput>;

const neetCredentialsSchema = z.looseObject({ student_id: z.uuid(), has_password: z.boolean(), updated_at: z.string() });
const parseNeetCredentials = (data: unknown) => neetCredentialsSchema.parse(data) as unknown as NeetCredentials;

/** Upserts the five NEET credentials; a new password is encrypted (AES-256-GCM, fresh IV) before it leaves this server. */
export async function saveNeetCredentials(input: SaveNeetCredentialsInput): Promise<EngineResult<NeetCredentials>> {
  const parsed = saveNeetCredentialsInput.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  let secret: EncryptedSecret | null = null;
  if (parsed.data.password) {
    try {
      secret = encryptNeetPassword(parsed.data.password, parsed.data.studentId);
    } catch (e) {
      if (e instanceof NeetCredentialsKeyError) return fail(e.code, e.message);
      console.error("[workflow-engine] save_neet_credentials: encryption failed");
      return fail("ENCRYPTION_FAILED", "The password could not be encrypted. Please retry.");
    }
  }
  return run({
    operation: "save_neet_credentials", schema: saveNeetCredentialsInput, input: parsed.data, entityType: "student_neet_credentials",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("save_neet_credentials", { p_student: i.studentId, p_fields: i.fields as Json, p_password: secret as Json | null }),
    parse: parseNeetCredentials,
  });
}

const encryptedSecretSchema = z.object({ ciphertext: z.string(), iv: z.string(), auth_tag: z.string(), key_version: z.number().int().positive() });

/**
 * Decrypts the stored NEET password for an already-verified staff member (the caller MUST have run requireStaff()).
 * The ciphertext is readable by the service role only (reveal_neet_credential_secret is not granted to signed-in
 * users), so this is the one deliberate admin-client call made for a user; the RPC itself records the actor in
 * the immutable audit ('password_revealed'). The plaintext is returned to the caller and never logged.
 */
export async function revealNeetPassword(studentId: string, actorId: string): Promise<EngineResult<string>> {
  const ids = z.object({ studentId: z.uuid(), actorId: z.uuid() }).safeParse({ studentId, actorId });
  if (!ids.success) return validationFailure(ids.error);
  // Fail before logging a reveal when the key is not configured.
  try { assertNeetKey(); } catch (e) {
    if (e instanceof NeetCredentialsKeyError) return fail(e.code, e.message);
    throw e;
  }
  let admin: ReturnType<typeof createAdminClient>;
  try { admin = createAdminClient(); } catch {
    return fail("CONFIG_MISSING", "Revealing NEET passwords needs SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) on the server.");
  }
  const { data, error } = await admin.rpc("reveal_neet_credential_secret", { p_student: ids.data.studentId, p_actor: ids.data.actorId });
  if (error) return { ok: false, error: mapDbError(error) };
  const secret = encryptedSecretSchema.safeParse(data);
  if (!secret.success) return fail("CONTRACT_MISMATCH", "The server returned an unexpected response. Refresh and retry.");
  try {
    return ok(decryptNeetPassword(secret.data, ids.data.studentId));
  } catch (e) {
    if (e instanceof NeetCredentialsKeyError) return fail(e.code, e.message);
    console.error("[workflow-engine] reveal_neet_credential_secret: decryption failed (wrong key or tampered record)");
    return fail("DECRYPT_FAILED", "The saved password could not be decrypted (the encryption key may have changed). Enter it again to replace it.");
  }
}

// ---------------------------------------------------------------------------
// 040: Courier & Document Tracking. Provider calls happen in src/lib/courier/service.ts; every database write is one
// of the RPCs below (user-scoped), except webhook pushes, which have no user and use the service role (system job).
// ---------------------------------------------------------------------------
const courierShipmentSchema = z.looseObject({
  id: z.uuid(), student_id: z.uuid(), tracking_number: z.string(), status_bucket: z.enum(COURIER_STATUS_BUCKETS),
  documents: z.array(z.unknown()), events: z.array(z.unknown()),
});
const parseCourierShipment = (data: unknown) => courierShipmentSchema.parse(data) as unknown as CourierShipmentWithDetails;
const courierText = (max: number, label: string) => z.string().trim().max(max, `${label} can be at most ${max} characters.`).nullable().optional();
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date.").refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Use a valid date.");

const courierDocumentInput = z.discriminatedUnion("isCustom", [
  z.object({ isCustom: z.literal(false), dmsItemId: z.uuid(), documentName: courierText(160, "Document name"),
    category: courierText(60, "Category"), stageName: courierText(120, "Stage") }),
  z.object({ isCustom: z.literal(true), documentName: z.string().trim().min(1, "Name each custom document.").max(160),
    category: courierText(60, "Category"), stageName: courierText(120, "Stage") }),
]);

export const createCourierShipmentInput = z.object({
  studentId: z.uuid(),
  courierSlug: z.enum(COURIER_SLUGS, { error: "Choose a courier." }),
  /** Defaults to the catalog name; required for "other". */
  courierName: courierText(80, "Courier name"),
  trackingNumber: z.string().transform(normalizeTrackingNumber)
    .pipe(z.string().regex(TRACKING_NUMBER_PATTERN, "Enter a valid tracking / AWB number (3–60 letters, digits or hyphens).")),
  dispatchDate: isoDay.nullable().optional(),
  origin: courierText(120, "Origin"),
  destination: courierText(120, "Destination"),
  notes: courierText(1000, "Notes"),
  documents: z.array(courierDocumentInput).min(1, "Add at least one document to the parcel.").max(20, "A parcel can list at most 20 documents."),
}).superRefine((i, ctx) => {
  if (i.courierSlug === "other" && !i.courierName) ctx.addIssue({ code: "custom", path: ["courierName"], message: "Enter the courier's name." });
  const ids = i.documents.filter((d) => !d.isCustom).map((d) => (d as { dmsItemId: string }).dmsItemId);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", path: ["documents"], message: "A document is listed twice in this parcel." });
});
export type CreateCourierShipmentInput = z.input<typeof createCourierShipmentInput>;

/** Saves the parcel + its documents (+ activity line). Tracking registration happens afterwards (service.ts). */
export async function createCourierShipmentRecord(input: CreateCourierShipmentInput) {
  return run({
    operation: "create_courier_shipment", schema: createCourierShipmentInput, input, entityType: "student_courier_shipment",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("create_courier_shipment", {
      p_student: i.studentId,
      p_shipment: {
        courier_slug: i.courierSlug, courier_name: i.courierName || carrierFor(i.courierSlug).name, tracking_number: i.trackingNumber,
        dispatch_date: i.dispatchDate ?? null, origin: i.origin ?? null, destination: i.destination ?? null, notes: i.notes ?? null,
        tracking_provider: "manual",
      },
      p_documents: i.documents.map((d) => ({
        is_custom: d.isCustom, student_dms_item_id: d.isCustom ? null : d.dmsItemId, document_name: d.documentName ?? null,
        document_category: d.category ?? null, stage_name: d.stageName ?? null,
      })) as Json,
    }),
    parse: parseCourierShipment,
  });
}

const beginRefreshSchema = z.object({ proceed: z.boolean(), reason: z.string().nullable(), shipment: z.unknown() });
/** 60-second cooldown + attempt stamp. proceed = false once tracking is complete (delivered): no provider call. */
export async function beginCourierRefresh(shipmentId: string) {
  return run({
    operation: "begin_courier_refresh", schema: z.object({ shipmentId: z.uuid() }), input: { shipmentId }, entityType: "student_courier_shipment",
    entity: (i) => ({ entityId: i.shipmentId }),
    execute: (sb, i) => sb.rpc("begin_courier_refresh", { p_shipment: i.shipmentId }),
    parse: (data) => {
      const r = beginRefreshSchema.parse(data);
      return { proceed: r.proceed, reason: r.reason, shipment: parseCourierShipment(r.shipment) };
    },
  });
}

const syncResultSchema = z.object({ ok: z.boolean(), inserted_events: z.number().int(), shipment: z.unknown() });
const parseSyncResult = (data: unknown) => {
  const r = syncResultSchema.parse(data);
  return { applied: r.ok, insertedEvents: r.inserted_events, shipment: parseCourierShipment(r.shipment) };
};

/** Records a provider outcome on the parcel (new events deduplicated; failures only stamp the error, history is kept). */
export async function recordCourierSync(shipmentId: string, outcome: ProviderOutcome) {
  return run({
    operation: "record_courier_sync", schema: z.object({ shipmentId: z.uuid() }), input: { shipmentId }, entityType: "student_courier_shipment",
    entity: (i) => ({ entityId: i.shipmentId }),
    execute: (sb, i) => sb.rpc("record_courier_sync", { p_shipment: i.shipmentId, p_result: toCourierSyncPayload(outcome) as Json }),
    parse: parseSyncResult,
  });
}

export const addManualCourierUpdateInput = z.object({
  shipmentId: z.uuid(),
  status: z.enum(MANUAL_STATUS_BUCKETS, { error: "Choose a status." }),
  title: z.string().trim().min(1, "Describe the update.").max(300),
  location: courierText(200, "Location"),
  /** ISO date-time (IST from IndianDateTimeInput is converted by the caller) — defaults to now. */
  eventAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Use a valid date and time.").nullable().optional(),
  note: courierText(500, "Note"),
});
export type AddManualCourierUpdateInput = z.input<typeof addManualCourierUpdateInput>;

/** Honest manual milestone (source 'manual'); never touches the provider fields. */
export async function logManualCourierUpdate(input: AddManualCourierUpdateInput) {
  return run({
    operation: "add_manual_courier_update", schema: addManualCourierUpdateInput, input, entityType: "student_courier_shipment",
    entity: (i) => ({ entityId: i.shipmentId }),
    execute: (sb, i) => sb.rpc("add_manual_courier_update", {
      p_shipment: i.shipmentId, p_status: i.status, p_title: i.title, p_location: i.location ?? null,
      p_event_at: i.eventAt ? new Date(i.eventAt).toISOString() : null, p_note: i.note ?? null,
    }),
    parse: parseCourierShipment,
  });
}

/**
 * Webhook push (system job: no user session). The route has verified the provider's signature; the service-role-only
 * apply_courier_webhook RPC finds the parcel(s) by tracker id / number and applies the result. Returns parcels updated.
 */
export async function applyCourierWebhookUpdate(update: WebhookUpdate): Promise<EngineResult<number>> {
  let admin: ReturnType<typeof createAdminClient>;
  try { admin = createAdminClient(); } catch {
    return fail("CONFIG_MISSING", "Courier webhooks need SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) on the server.");
  }
  const { data, error } = await admin.rpc("apply_courier_webhook", {
    p_provider: update.provider, p_external_id: update.externalId, p_tracking_number: update.trackingNumber,
    p_result: toCourierSyncPayload(update.result) as Json,
  });
  if (error) return { ok: false, error: mapDbError(error) };
  return ok(Number(data ?? 0));
}

// ---------------------------------------------------------------------------
// 042: Student Affidavit Generator. The document is rendered and its files uploaded by src/lib/affidavits/generator.ts
// (user-scoped storage client, insert-only policy); this records the version (append-only) + activity line.
// ---------------------------------------------------------------------------
const affidavitRecordSchema = z.looseObject({
  id: z.uuid(), student_id: z.uuid(), template_slug: z.string(), affidavit_name: z.string(), version: z.number().int().positive(),
  docx_storage_path: z.string(), docx_file_size: z.coerce.number(), pdf_storage_path: z.string().nullable(),
  pdf_file_size: z.coerce.number().nullable(), pdf_status: z.enum(["ready", "unavailable", "failed"]), pdf_error: z.string().nullable(),
  generated_by: z.string().nullable(), created_at: z.string(), input_snapshot: z.record(z.string(), z.unknown()),
});
const parseAffidavitRecord = (data: unknown) => affidavitRecordSchema.parse(data) as unknown as StudentGeneratedAffidavitRow;

export const recordStudentAffidavitInput = z.object({
  id: z.uuid(),
  studentId: z.uuid(),
  templateSlug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  affidavitName: z.string().trim().min(1).max(200),
  inputSnapshot: z.record(z.string(), z.string()),
  docxPath: z.string().min(1).max(500),
  docxSize: z.number().int().positive(),
  pdfPath: z.string().min(1).max(500).nullable(),
  pdfSize: z.number().int().positive().nullable(),
  pdfStatus: z.enum(["ready", "unavailable", "failed"]),
  pdfError: z.string().max(500).nullable(),
});
export type RecordStudentAffidavitInput = z.input<typeof recordStudentAffidavitInput>;

/** Records one generated affidavit as the next version for (student, template); never overwrites an earlier one. */
export async function recordStudentAffidavit(input: RecordStudentAffidavitInput) {
  return run({
    operation: "record_student_affidavit", schema: recordStudentAffidavitInput, input, entityType: "student_generated_affidavit",
    entity: (i) => ({ studentId: i.studentId, entityId: i.id }),
    execute: (sb, i) => sb.rpc("record_student_affidavit", {
      p_id: i.id, p_student: i.studentId, p_template_slug: i.templateSlug, p_affidavit_name: i.affidavitName,
      p_input_snapshot: i.inputSnapshot as Json, p_docx_path: i.docxPath, p_docx_size: i.docxSize,
      p_pdf_path: i.pdfPath, p_pdf_size: i.pdfSize, p_pdf_status: i.pdfStatus, p_pdf_error: i.pdfError,
    }),
    parse: parseAffidavitRecord,
  });
}

// ---------------------------------------------------------------------------
// 044: Saved Person Details — one person's (student / mother / father) details read by the affidavit generator.
// Full replace per person (blank = not recorded); only student_name_diversion_profiles is written (never `students`).
// ---------------------------------------------------------------------------
const PERSON_DETAIL_FIELDS = [
  "passport_name", "aadhaar_name", "pan_name", "bank_statement_name", "marksheet_name", "aadhaar_number", "pan_number", "nationality",
  "date_of_birth", "passport_number", "passport_issue_date", "passport_expiry_date", "passport_issuing_authority", "passport_address",
] as const;
const personText = z.string().max(400).nullable().optional()
  .transform((v) => { const t = (v ?? "").replace(/\s+/g, " ").trim(); return t ? t : null; })
  .refine((v) => v === null || !/[{}<>]/.test(v), "Remove { } < > characters.");

export const saveAffidavitPersonProfileInput = z.object({
  studentId: z.uuid(),
  personRole: z.enum(["student", "mother", "father"]),
  details: z.object(Object.fromEntries(PERSON_DETAIL_FIELDS.map((k) => [k, personText])) as Record<(typeof PERSON_DETAIL_FIELDS)[number], typeof personText>).strict(),
});
export type SaveAffidavitPersonProfileInput = z.input<typeof saveAffidavitPersonProfileInput>;

const personProfileRowSchema = z.looseObject({
  id: z.uuid(), student_id: z.uuid(), person_role: z.enum(["student", "mother", "father"]),
  ...Object.fromEntries(PERSON_DETAIL_FIELDS.map((k) => [k, z.string().nullable()])),
  updated_by: z.string().nullable(), created_at: z.string(), updated_at: z.string(),
});

/** Saves one person's details for a student (upsert per (student, person); the RPC validates and cleans every value). */
export async function saveAffidavitPersonProfile(input: SaveAffidavitPersonProfileInput) {
  return run({
    operation: "save_affidavit_person_profile", schema: saveAffidavitPersonProfileInput, input, entityType: "student_name_diversion_profile",
    entity: (i) => ({ studentId: i.studentId, entityId: null }),
    execute: (sb, i) => sb.rpc("save_affidavit_person_profile", {
      p_student: i.studentId, p_person_role: i.personRole,
      p_details: Object.fromEntries(PERSON_DETAIL_FIELDS.map((k) => [k, i.details[k] ?? null])) as Json,
    }),
    parse: (data) => personProfileRowSchema.parse(data) as unknown as StudentNameDiversionProfileRow,
  });
}

// ---------------------------------------------------------------------------
// 049 + 050 + 051: Identity OCR (Student / Mother / Father × Aadhaar / PAN / Passport + the Student's Class 12th Marksheet). The database cleans and validates every value,
// decides the status (needs_review on any low / missing field or when verified values already exist) and logs field
// NAMES only. Raw database errors are never logged for these calls (redactDbErrors).
// ---------------------------------------------------------------------------
const parentFieldValues = z.record(z.string().regex(/^[a-z_]{2,40}$/), z.string().max(400).nullable())
  .refine((r) => Object.keys(r).length <= 12, "Too many details.");
const parentExtractionSchema = z.looseObject({
  id: z.uuid(), student_id: z.uuid(), person_role: z.enum(IDENTITY_ROLES), document_type: z.enum(IDENTITY_DOC_TYPES), dms_file_id: z.uuid(),
  status: z.enum(["pending", "extracted", "needs_review", "verified", "failed"]),
  extracted_fields: z.record(z.string(), z.string().nullable()), field_confidence: z.record(z.string(), z.enum(["high", "medium", "low", "missing"])),
  low_confidence_fields: z.array(z.string()), missing_fields: z.array(z.string()),
  verified_fields: z.record(z.string(), z.string().nullable()).nullable(),
  is_latest: z.boolean(), is_active_verified: z.boolean(), verified_by: z.string().nullable(), verified_at: z.string().nullable(),
  error_code: z.string().nullable(), extracted_at: z.string().nullable(), created_at: z.string(), updated_at: z.string(),
});
export const parseParentExtraction = (data: unknown) => parentExtractionSchema.parse(data) as unknown as ParentDocExtraction;

export const beginParentDocExtractionInput = z.object({
  studentId: z.uuid(), dmsFileId: z.uuid(), personRole: z.enum(IDENTITY_ROLES), documentType: z.enum(IDENTITY_DOC_TYPES),
}).refine((i) => i.documentType !== "marksheet" || i.personRole === "student", { message: "A marksheet is read for the Student only.", path: ["documentType"] });
export type BeginParentDocExtractionInput = z.input<typeof beginParentDocExtractionInput>;
/** Starts (or restarts) reading one parent document file: returns its 'pending' extraction. A verified one is refused. */
export async function beginParentDocExtraction(input: BeginParentDocExtractionInput) {
  return run({
    operation: "begin_parent_doc_extraction", schema: beginParentDocExtractionInput, input, entityType: "student_parent_doc_extraction",
    entity: (i) => ({ studentId: i.studentId, entityId: i.dmsFileId }), redactDbErrors: true,
    execute: (sb, i) => sb.rpc("begin_parent_doc_extraction", { p_student: i.studentId, p_file: i.dmsFileId, p_person_role: i.personRole, p_document_type: i.documentType }),
    parse: parseParentExtraction,
  });
}

export const recordParentDocExtractionInput = z.object({
  extractionId: z.uuid(),
  outcome: z.enum(["extracted", "failed"]),
  fields: parentFieldValues.default({}),
  confidence: z.record(z.string().regex(/^[a-z_]{2,40}$/), z.enum(["high", "medium", "low", "missing"])).default({}),
  errorCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/).nullable().default(null),
});
export type RecordParentDocExtractionInput = z.input<typeof recordParentDocExtractionInput>;
/** Stores the OCR outcome of a pending extraction (values cleaned + status decided by the database). */
export async function recordParentDocExtraction(input: RecordParentDocExtractionInput) {
  return run({
    operation: "record_parent_doc_extraction", schema: recordParentDocExtractionInput, input, entityType: "student_parent_doc_extraction",
    entity: (i) => ({ entityId: i.extractionId }), redactDbErrors: true,
    execute: (sb, i) => sb.rpc("record_parent_doc_extraction", {
      p_extraction: i.extractionId, p_outcome: i.outcome, p_fields: i.fields as Json, p_confidence: i.confidence as Json, p_error_code: i.errorCode,
    }),
    parse: parseParentExtraction,
  });
}

export const verifyParentDocExtractionInput = z.object({ studentId: z.uuid(), extractionId: z.uuid(), fields: parentFieldValues });
export type VerifyParentDocExtractionInput = z.input<typeof verifyParentDocExtractionInput>;
/**
 * Staff review of the slot's latest extraction: saves the reviewed values, marks it verified + active and retires the
 * previous verified row of that slot. Never writes `students`, Saved Person Details or generated affidavits.
 */
export async function verifyParentDocExtraction(input: VerifyParentDocExtractionInput) {
  return run({
    operation: "verify_parent_doc_extraction", schema: verifyParentDocExtractionInput, input, entityType: "student_parent_doc_extraction",
    entity: (i) => ({ studentId: i.studentId, entityId: i.extractionId }), redactDbErrors: true,
    execute: (sb, i) => sb.rpc("verify_parent_doc_extraction", { p_student: i.studentId, p_extraction: i.extractionId, p_fields: i.fields as Json }),
    parse: parseParentExtraction,
  });
}

// ---------------------------------------------------------------------------
// 046: Departure flight itineraries (versioned; normalised + signed by the database)
// ---------------------------------------------------------------------------
const legText = z.union([z.string().trim().max(64), z.number()]).nullable().optional();
const itineraryLegInput = z.object({
  flight_number: legText, carrier_code: legText, origin_airport: legText, destination_airport: legText,
  departure_date: legText, departure_time: legText, departure_tz: legText, arrival_date: legText, arrival_time: legText, terminal: legText,
}).strip();
const itineraryLegsInput = z.array(itineraryLegInput).min(1, "Add at least one flight leg.").max(MAX_LEGS, `An itinerary can have at most ${MAX_LEGS} flight legs.`);
const itineraryRowSchema = z.looseObject({
  id: z.uuid(), student_id: z.uuid(), version: z.number().int().positive(), is_current: z.boolean(), legs: z.array(z.looseObject({})),
  extraction_source: z.enum(["ocr", "manual", "ocr_corrected"]), ocr_status: z.enum(["complete", "needs_review"]),
});
const parseItinerary = (data: unknown) => itineraryRowSchema.parse(data) as unknown as FlightItinerary;

const saveItineraryInput = z.object({
  studentId: z.uuid(), legs: itineraryLegsInput,
  source: z.enum(["manual", "ocr_corrected"]).default("manual"), documentId: z.uuid().nullable().optional(),
});
export type SaveFlightItineraryInput = z.input<typeof saveItineraryInput>;
/** Saves / replaces a student's itinerary as a new current version (earlier versions are kept). */
export async function saveFlightItinerary(input: SaveFlightItineraryInput) {
  return run({
    operation: "save_flight_itinerary", schema: saveItineraryInput, input, entityType: "student_flight_itinerary",
    entity: (i) => ({ studentId: i.studentId }),
    execute: (sb, i) => sb.rpc("save_flight_itinerary", { p_student: i.studentId, p_legs: i.legs as Json, p_source: i.source, p_document: i.documentId ?? null }),
    parse: parseItinerary,
  });
}

const updateItineraryInput = z.object({ itineraryId: z.uuid(), legs: itineraryLegsInput.nullable().optional(), verify: z.boolean().default(true) });
export type UpdateFlightItineraryInput = z.input<typeof updateItineraryInput>;
/**
 * Staff correction / verification of the CURRENT itinerary → new version ('ocr_corrected'; manual stays manual) with
 * verified_by / verified_at and the signature recomputed. `legs` omitted = verify as is.
 */
export async function updateFlightItinerary(input: UpdateFlightItineraryInput) {
  return run({
    operation: "update_flight_itinerary", schema: updateItineraryInput, input, entityType: "student_flight_itinerary",
    entity: (i) => ({ entityId: i.itineraryId }),
    execute: (sb, i) => sb.rpc("update_flight_itinerary", { p_itinerary: i.itineraryId, p_legs: (i.legs ?? null) as Json | null, p_verify: i.verify }),
    parse: parseItinerary,
  });
}

// ---------------------------------------------------------------------------
// 048: Process Timeline — persistent reminders (Done) and the Visa Duration that sets the Visa Received deadline.
// Deadlines, activations and completions are never written from here: the database derives them from payments,
// checklist steps and visa records in the same transaction (fn_sync_student_timeline).
// ---------------------------------------------------------------------------
const timelineReminderSchema = z.looseObject({
  id: z.uuid(), student_id: z.uuid(), reminder_type: z.string(), rule_code: z.string().nullable(), title: z.string(), message: z.string(),
  is_persistent_modal: z.boolean(), triggered_at: z.string(), acknowledged_at: z.string().nullable(), acknowledged_by: z.string().nullable(),
  resolved_at: z.string().nullable(),
});
export const timelineSnapshotSchema = z.looseObject({
  student_id: z.string(),
  layout: z.string().nullable(),
  configured: z.boolean(),
  today: z.iso.date(),
  steps: z.array(z.looseObject({
    id: z.uuid(), rule_code: z.string(), rule_kind: z.enum(["step", "stage_window"]), stage_number: z.number().int(), step_order: z.number().int().nullable(),
    eval_order: z.number().int(), title: z.string(), is_applicable: z.boolean(), due_date_ist: z.iso.date().nullable(),
    completed_date_ist: z.iso.date().nullable(), delay_days: z.number().int().nullable(), overdue_days: z.number().int(),
    status: z.enum(TIMELINE_STATUSES as [TimelineStatus, ...TimelineStatus[]]), visa_processing_days: z.number().int().nullable(),
  })),
  reminders: z.array(timelineReminderSchema),
  events: z.array(z.looseObject({ id: z.number().int(), event_type: z.enum(TIMELINE_EVENT_TYPES), created_at: z.string() })),
});
const parseTimelineSnapshot = (data: unknown) => timelineSnapshotSchema.parse(data) as unknown as TimelineSnapshot;

const acknowledgeReminderInput = z.object({ studentId: z.uuid(), reminderId: z.uuid() });
/** Marks a timeline reminder Done (acknowledged_at / acknowledged_by, audited). Idempotent; Done is permanent. */
export async function acknowledgeTimelineReminder(input: z.input<typeof acknowledgeReminderInput>) {
  return run({
    operation: "acknowledge_timeline_reminder", schema: acknowledgeReminderInput, input, entityType: "student_timeline_reminder",
    entity: (i) => ({ studentId: i.studentId, entityId: i.reminderId }),
    execute: (sb, i) => sb.rpc("acknowledge_timeline_reminder", { p_student: i.studentId, p_reminder: i.reminderId }),
    parse: (data) => timelineReminderSchema.parse(data) as unknown as TimelineReminder,
  });
}

const visaDurationInput = z.object({
  studentId: z.uuid(),
  days: z.union([z.literal(10), z.literal(15), z.literal(30)], { error: "Choose a visa duration of 10, 15 or 30 days." }),
});
/**
 * Stores the Visa Duration (10 | 15 | 30 days) on the student's Visa Application timeline row, (re)calculates the Visa
 * Received deadline (+N calendar days from Visa Application completion) and everything downstream, all audited.
 * Returns the student's full timeline snapshot.
 */
export async function setVisaProcessingDays(input: z.input<typeof visaDurationInput>) {
  return run({
    operation: "set_visa_processing_days", schema: visaDurationInput, input, entityType: "student",
    entity: (i) => ({ studentId: i.studentId, entityId: i.studentId }),
    execute: (sb, i) => sb.rpc("set_visa_processing_days", { p_student: i.studentId, p_days: i.days }),
    parse: parseTimelineSnapshot,
  });
}

/**
 * Daily overdue sweep (system job: no user session; /api/cron/timeline-sweep). The service-role-only
 * fn_sync_overdue_timeline_events records one task_marked_overdue per open past-due step per IST day and the
 * due-today / overdue reminders, idempotently.
 */
export async function runTimelineOverdueSweep(): Promise<EngineResult<TimelineSweepResult>> {
  let admin: ReturnType<typeof createAdminClient>;
  try { admin = createAdminClient(); } catch {
    return fail("CONFIG_MISSING", "The timeline sweep needs SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) on the server.");
  }
  const { data, error } = await admin.rpc("fn_sync_overdue_timeline_events", {});
  if (error) return { ok: false, error: mapDbError(error) };
  return ok(z.looseObject({
    today: z.string(), overdue_marked: z.number(), reminders_created: z.number(), reminders_updated: z.number(), snapshots_refreshed: z.number(),
  }).parse(data) as TimelineSweepResult);
}
export type TimelineSweepResult = {
  today: string; overdue_marked: number; reminders_created: number; reminders_updated: number; snapshots_refreshed: number;
};

// ---------------------------------------------------------------------------
// 052: Owner-only user management (crm_* RPCs re-check fn_is_crm_owner; the caller also ran requireOwner()).
// Supabase Auth account creation / banning happens in app/actions/users.ts (admin API, unavoidable there);
// every CRM-side change goes through these user-scoped RPCs so auth.uid() attribution stays intact.
// ---------------------------------------------------------------------------
const crmUserSummarySchema = z.object({
  id: z.uuid(), full_name: z.string().nullable(), email: z.string(), role: z.enum(["owner", "admin"]),
  status: z.enum(["active", "removed"]), created_at: z.string(), created_by: z.string().nullable().optional(),
  removed_at: z.string().nullable().optional(), removed_by: z.string().nullable().optional(),
});
export type CrmUserListItem = z.infer<typeof crmUserSummarySchema>;

export async function listCrmUsers() {
  return run({
    operation: "crm_list_users", schema: z.object({}), input: {}, entityType: "user", entity: () => ({}),
    execute: (sb) => sb.rpc("crm_list_users"),
    parse: (d) => z.array(crmUserSummarySchema).parse(d),
  });
}

const registerUserInput = z.object({ userId: z.uuid(), fullName: z.string().trim().min(2).max(120) });
export async function registerCrmUser(input: z.input<typeof registerUserInput>) {
  return run({
    operation: "crm_register_user", schema: registerUserInput, input, entityType: "user", entity: (i) => ({ entityId: i.userId }),
    execute: (sb, i) => sb.rpc("crm_register_user", { p_user_id: i.userId, p_full_name: i.fullName }),
    parse: (d) => crmUserSummarySchema.extend({ reactivated: z.boolean() }).parse(d),
  });
}

const removeUserInput = z.object({ userId: z.uuid() });
export async function removeCrmUser(input: z.input<typeof removeUserInput>) {
  return run({
    operation: "crm_remove_user", schema: removeUserInput, input, entityType: "user", entity: (i) => ({ entityId: i.userId }),
    execute: (sb, i) => sb.rpc("crm_remove_user", { p_user_id: i.userId }),
    parse: (d) => z.object({ id: z.uuid(), status: z.enum(["active", "removed"]), removed_at: z.string().nullable(), already_removed: z.boolean() }).parse(d),
  });
}

// 055: edit, reactivate and password reset. The password itself never reaches these calls or the database.
const updateUserInput = z.object({ userId: z.uuid(), fullName: z.string().trim().min(2).max(120) });
export async function updateCrmUser(input: z.input<typeof updateUserInput>) {
  return run({
    operation: "crm_update_user", schema: updateUserInput, input, entityType: "user", entity: (i) => ({ entityId: i.userId }),
    execute: (sb, i) => sb.rpc("crm_update_user", { p_user_id: i.userId, p_full_name: i.fullName }),
    parse: (d) => crmUserSummarySchema.parse(d),
  });
}

const userIdInput = z.object({ userId: z.uuid() });
export async function reactivateCrmUser(input: z.input<typeof userIdInput>) {
  return run({
    operation: "crm_reactivate_user", schema: userIdInput, input, entityType: "user", entity: (i) => ({ entityId: i.userId }),
    execute: (sb, i) => sb.rpc("crm_reactivate_user", { p_user_id: i.userId }),
    parse: (d) => crmUserSummarySchema.extend({ already_active: z.boolean() }).parse(d),
  });
}

/** Asked BEFORE Supabase Auth is touched. */
export async function checkCrmPasswordReset(input: z.input<typeof userIdInput>) {
  return run({
    operation: "crm_check_password_reset", schema: userIdInput, input, entityType: "user", entity: (i) => ({ entityId: i.userId }),
    execute: (sb, i) => sb.rpc("crm_check_password_reset", { p_user_id: i.userId }),
    parse: (d) => crmUserSummarySchema.parse(d),
  });
}

/** AFTER Supabase Auth accepted the new password: signs the user out everywhere and writes `user.password_reset`. */
export async function recordCrmPasswordReset(input: z.input<typeof userIdInput>) {
  return run({
    operation: "crm_record_password_reset", schema: userIdInput, input, entityType: "user", entity: (i) => ({ entityId: i.userId }),
    execute: (sb, i) => sb.rpc("crm_record_password_reset", { p_user_id: i.userId }),
    parse: (d) => crmUserSummarySchema.parse(d),
  });
}
