import "server-only";

import type { FunctionDeclaration } from "@google/genai";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { loadRoster, type RosterStudent } from "@/lib/roster";
import {
  categoryLabel, indexSteps, isCountedStep, isPaymentDocument, isStepLayout, liveSteps, paymentPlan, stageLabel,
  type DmsLayout, type FeeBalance, type Item, type PaymentCategoryKey, type PaymentLayoutEntry,
} from "@/lib/dms";
import { groupDepartures, missingFieldLabel, ITINERARY_SOURCE_LABEL, type DepartureStudent, type FlightItinerary } from "@/lib/departures-model";
import { buildProcessTimeline, istToday, type TimelineSnapshot, type TimelineStepView } from "@/lib/process-timeline-model";
import { maskSensitiveId, parentDocTitle, type IdentityDocType, type IdentityRole } from "@/lib/parent-ocr-model";
import { resolveVisaReadiness } from "@/lib/visa-readiness";
import { timelineSnapshotSchema } from "@/lib/workflow-engine";
import { flightSegments, formatPlainDate, placeLabel, splitLocalDateTime, visaValidity } from "@/lib/travel-docs";
import { normalizePassportStatus, PASSPORT_STATUSES } from "@/lib/schemas/student";
import { dayKey, formatDateTime, humanize, shiftDays } from "@/lib/utils";
import type { StudentOverviewRow, StudentStatus } from "@/types/database";

/**
 * Veco — read-only CRM toolset for Gemini function calling.
 *
 * Read-only by construction:
 *  - Every query goes through `createReadOnlyCrm`, a frozen facade over the signed-in user's server client (RLS
 *    applies). It exposes only `.from(<fixed source>).select(<fixed columns>)` builders — a PostgREST filter
 *    builder has no insert / update / upsert / delete — plus two read-only RPCs the Student Profile also uses
 *    (`get_student_dms`, `get_student_timeline`). No table name or SQL from the model ever reaches the database.
 *  - `loadRoster` (shared with the Students hub) is the only other loader used; it only selects.
 *  - The model only picks a tool name from VECO_TOOL_NAMES and arguments that are Zod-validated here.
 * Missing values are returned as NOT_RECORDED so the model states it instead of guessing.
 * A FAILED read is never "no record": every database error goes through `lookupFailed` (logged with its code) and comes
 * back as `{ lookup_failed: true, … }`. Independent sections (ticket, itinerary, visa, …) fail on their own, so one
 * broken read never hides what the others found. Every column list here is run by supabase/tests/loaders.test.mjs.
 * Identity numbers are masked; identity OCR exposes statuses only, never the extracted values.
 */

export const NOT_RECORDED = "Not recorded yet";

type Db = Awaited<ReturnType<typeof createClient>>;

const OVERVIEW_COLS = "id, student_code, full_name, first_name, phone, email, guardian_phone, passport_number, gender, date_of_birth, nationality, city, state, course, academic_year, intake, status, created_at, completed_at, gate0_cleared_at, university_id, university_code, university_name, university_short_name, country_name, assigned_executive_name, external_partner_id, docs_rejected";
const STUDENT_COLS = "id, dms_layout, neet_qualification, passport_status, passport_updated, aadhaar_number, test_schedule_status, test_schedule_at, alternate_phone, father_name, father_phone, mother_name, mother_phone, guardian_name, guardian_phone, residential_city, residential_state, residential_country, is_minor_override";
const FLIGHT_COLS = "id, student_id, file_name, ocr_status, updated_at, passenger_name, airline, flight_number, pnr, ticket_number, departure_city, departure_airport_code, departure_datetime, arrival_city, arrival_airport_code, arrival_datetime, terminal, baggage_allowance, layover_summary, segments";
const VISA_COLS = "id, student_id, file_name, ocr_status, updated_at, holder_name, visa_number, passport_number, destination_country, visa_type, entries, issue_date, start_date, expiry_date, duration_of_stay, issuing_authority";
const ITINERARY_COLS = "id, student_id, document_id, version, is_current, legs, primary_flight_number, origin_airport, destination_airport, final_destination_airport, departure_date, departure_time, departure_tz, terminal, itinerary_signature, extraction_source, ocr_status, missing_fields, verified_by, verified_at, created_by, created_at, updated_at";
const IDENTITY_OCR_COLS = "student_id, person_role, document_type, status, verified_at, extracted_at";
const PAYMENT_COLS = "payment_ref, category, amount_usd, amount_inr, currency, ledger_amount, ledger_currency, payment_method, payment_channel, paid_on, logged_at, status, rejection_reason";
const FEE_COLS = "student_id, fee_category, display_name, sort_order, student_fee_id, currency, applicable_fee, total_received, awaiting_verification, outstanding_balance, payment_status, is_optional";

/** The only database surface Veco can touch. Frozen; no `from()`, no generic `rpc()`. */
export function createReadOnlyCrm(db: Db) {
  return Object.freeze({
    overview: () => db.from("v_student_overview").select(OVERVIEW_COLS),
    students: () => db.from("students").select(STUDENT_COLS),
    flights: () => db.from("student_flight_tickets").select(FLIGHT_COLS).eq("is_current", true),
    visas: () => db.from("student_visa_records").select(VISA_COLS).eq("is_current", true),
    /** 046: the current itinerary per student — kept in step with the ticket OCR, and the only home of manual / corrected flights. */
    itineraries: () => db.from("student_flight_itineraries").select(ITINERARY_COLS).eq("is_current", true),
    visaRequirements: () => db.from("v_student_visa_requirements").select("template_item_id, code, label, readiness_order"),
    /** 049–051: status columns only; the extracted identity values are never selected. */
    identityOcr: () => db.from("student_parent_doc_extractions").select(IDENTITY_OCR_COLS).eq("is_latest", true),
    feeBalances: () => db.from("v_student_fee_balances").select(FEE_COLS),
    payments: () => db.from("v_payment_records").select(PAYMENT_COLS),
    paymentLayouts: () => db.from("payment_layout_categories").select("layout, category, group_key, label, sort_order, is_optional"),
    /** `get_student_dms` is `language sql stable security invoker` — a read, the same one the cockpit uses. */
    studentDms: (studentId: string) => db.rpc("get_student_dms", { p_student: studentId }),
    /** 048: `stable`; the same snapshot as the Timeline tab. */
    studentTimeline: (studentId: string) => db.rpc("get_student_timeline", { p_student: studentId }),
  });
}
type Crm = ReturnType<typeof createReadOnlyCrm>;
type OverviewLite = Pick<StudentOverviewRow, "id" | "student_code" | "full_name" | "first_name" | "phone" | "email" | "guardian_phone" | "passport_number" | "gender" | "date_of_birth" | "nationality" | "city" | "state" | "course" | "academic_year" | "intake" | "status" | "created_at" | "completed_at" | "gate0_cleared_at" | "university_id" | "university_code" | "university_name" | "university_short_name" | "country_name" | "assigned_executive_name" | "external_partner_id" | "docs_rejected">;

export class VecoToolError extends Error {}
/** The database could not answer. Never the same thing as "nothing is recorded". */
class VecoLookupError extends VecoToolError {
  constructor(readonly source: string, readonly code: string) {
    super(`DATA LOOKUP FAILED while reading ${source} (code ${code}). This does NOT mean there is no record.`);
  }
}
type DbError = { message: string; code?: string | null };
/** Schema drift: the message names a column / table / function, never row data. Other messages can echo search text. */
const SCHEMA_ERROR = /^(42\w{3}|PGRST2\d\d)$/;
function lookupFailed(source: string, error: DbError | null | undefined): VecoLookupError {
  const code = error?.code || "UNKNOWN";
  console.error(`[veco] lookup failed: ${source}`, code, SCHEMA_ERROR.test(code) ? error!.message : "");
  return new VecoLookupError(source, code);
}
const failure = (e: VecoLookupError) => ({ lookup_failed: true as const, source: e.source, error_code: e.code, message: e.message });
/** One independent part of an answer: its own failure is reported in place, the other parts still come back. */
async function section<T>(work: Promise<T>): Promise<T | ReturnType<typeof failure>> {
  try { return await work; } catch (cause) {
    if (cause instanceof VecoLookupError) return failure(cause);
    throw cause;
  }
}
/** Every failed read inside a tool result (the chat route tells the user about them, whatever the model writes). */
export function lookupFailures(value: unknown): { source: string; code: string }[] {
  if (!value || typeof value !== "object") return [];
  const v = value as Record<string, unknown>;
  if (v.lookup_failed === true) return [{ source: String(v.source), code: String(v.error_code) }];
  return Object.values(v).flatMap(lookupFailures);
}

// ---------------------------------------------------------------- helpers

const rec = <T>(value: T | null | undefined): T | typeof NOT_RECORDED =>
  value === null || value === undefined || (typeof value === "string" && !value.trim()) ? NOT_RECORDED : value;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Strips PostgREST filter syntax and LIKE wildcards from user / model text. */
const cleanTerm = (value: string) => value.replace(/[%_*,()\\:"'.;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
const todayIst = () => dayKey(new Date());
const STATUS_LABEL: Record<StudentStatus, string> = { active: "Active", on_hold: "On Hold", completed: "Completed", withdrawn: "Withdrawn", refunded: "Refunded" };
const OPEN_STATUSES: StudentStatus[] = ["active", "on_hold"];

const inrFmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const usdFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
export function money(amount: number | null | undefined, currency: string) {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return NOT_RECORDED;
  return currency === "USD" ? `$${usdFmt.format(Number(amount))}` : `₹${inrFmt.format(Number(amount))}`;
}
const round2 = (n: number) => Math.round(n * 100) / 100;

async function mapLimit<T, R>(input: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(input.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, input.length) }, async () => {
    while (next < input.length) { const i = next++; out[i] = await fn(input[i]); }
  }));
  return out;
}

type Page<T> = PromiseLike<{ data: T[] | null; error: DbError | null }>;
/** Reads every row past PostgREST's 1000-row page limit (bounded by `cap`). */
async function pageAll<T>(source: string, page: (from: number, to: number) => Page<T>, cap = 5000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw lookupFailed(source, error);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}
/** `.in("student_id", ids)` in URL-safe chunks. */
async function byIds<T>(source: string, ids: string[], query: (chunk: string[]) => Page<T>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await query(ids.slice(i, i + 100));
    if (error) throw lookupFailed(source, error);
    out.push(...(data ?? []));
  }
  return out;
}

const matches = (needle: string | undefined, ...fields: (string | null | undefined)[]) => {
  const n = needle?.trim().toLowerCase();
  return !n || fields.some((f) => f?.toLowerCase().includes(n));
};
const inScope = (o: Pick<OverviewLite, "country_name" | "university_name" | "university_short_name" | "university_code">, country?: string, university?: string) =>
  matches(country, o.country_name) && matches(university, o.university_name, o.university_short_name, o.university_code);

/** Accepts a UUID, a TRV code or an unambiguous name. */
async function resolveStudent(crm: Crm, ref: string): Promise<OverviewLite> {
  const value = ref.trim();
  if (!value) throw new VecoToolError("student_id is required.");
  if (UUID.test(value)) {
    const { data, error } = await crm.overview().eq("id", value).maybeSingle();
    if (error) throw lookupFailed("the student", error);
    if (!data) throw new VecoToolError(`No student found with id ${value}.`);
    return data;
  }
  const term = cleanTerm(value);
  const { data: byCode, error } = await crm.overview().ilike("student_code", term.replace(/\s+/g, "-")).limit(1);
  if (error) throw lookupFailed("the student", error);
  if (byCode?.[0]) return byCode[0];
  const { data: byName, error: nameError } = await crm.overview().ilike("full_name", `%${term}%`).limit(5);
  if (nameError) throw lookupFailed("the student", nameError);
  if (byName?.length === 1) return byName[0];
  if (byName && byName.length > 1) {
    throw new VecoToolError(`"${value}" matches several students: ${byName.map((s) => `${s.full_name} (${s.student_code})`).join(", ")}. Ask which one.`);
  }
  throw new VecoToolError(`No student found for "${value}". Use search_students first.`);
}

async function loadDms(crm: Crm, studentId: string) {
  const { data, error } = await crm.studentDms(studentId);
  if (error || !data) throw lookupFailed("the student's checklist and workflow", error);
  return data;
}
type Dms = Awaited<ReturnType<typeof loadDms>>;

function rosterSummary(r: RosterStudent) {
  return {
    enrollment_activation: r.activated ? "Activated" : "Pending Activation",
    current_stage: r.allStagesComplete ? "All stages complete" : r.currentStage ? `Stage ${stageLabel(r.currentStage.number)} · ${r.currentStage.shortName}` : r.activated ? NOT_RECORDED : "Pending Activation",
    current_step: r.allStagesComplete ? "All steps complete"
      : r.currentStage?.stepName ? `Step ${r.currentStage.stepNumber} · ${r.currentStage.stepName}` : r.activated ? NOT_RECORDED : "Locked until Enrollment Activation",
  };
}

// ---------------------------------------------------------------- documents (shared by tool 4 and analytics)

function documentReport(d: Dms) {
  const activated = Boolean(d.progress?.activated);
  const layout: DmsLayout = d.layout ?? "legacy";
  const live = d.items.filter((i) => !i.is_archived);
  const byId = new Map(live.map((i) => [i.id, i]));
  const steps = isStepLayout(layout) ? liveSteps(d.steps ?? []) : [];
  const stepByRoot = new Map(steps.map((s) => [s.step_item_id, s]));
  const rootOf = (item: Item) => { let cur = item; while (cur.parent_item_id && byId.has(cur.parent_item_id)) cur = byId.get(cur.parent_item_id)!; return cur; };
  const filesOf = (id: string) => (d.files ?? []).filter((f) => f.is_current && f.dms_item_id === id).length;

  const docs = live.filter((i) => !i.is_folder && i.requires_upload && !isPaymentDocument(i) && i.status !== "not_applicable");
  const required = docs.filter((i) => !i.is_optional);
  const describe = (i: Item) => {
    const step = stepByRoot.get(rootOf(i).id);
    return {
      document: i.person ? `${i.title} (${i.person})` : i.title,
      stage: `Stage ${stageLabel(i.stage_number)} · ${i.stage_short_name}`,
      ...(step ? { step: `Step ${step.number} · ${step.title}` } : {}),
      status: i.status === "in_progress" ? "In Progress" : i.status === "completed" ? "Completed" : "Pending",
      files_uploaded: filesOf(i.id),
    };
  };
  const pendingDocs = required.filter((i) => i.status !== "completed");

  let stepSummary: { completed: number; pending: number; total: number; pending_steps: { step: string; stage: string; status: string; progress: string }[] };
  if (isStepLayout(layout)) {
    const done = steps.filter((s) => s.status === "completed");
    stepSummary = {
      completed: done.length, pending: steps.length - done.length, total: steps.length,
      pending_steps: steps.filter((s) => s.status !== "completed").map((s) => ({
        step: `Step ${s.number} · ${s.title}`,
        stage: `Stage ${stageLabel(s.stage_number)} · ${d.stages.find((st) => st.stage_number === s.stage_number)?.short_name ?? ""}`.trim(),
        status: humanize(s.status),
        progress: s.required_items ? `${s.completed_items}/${s.required_items}` : s.optional_items ? "Optional" : "—",
      })),
    };
  } else {
    const index = indexSteps(d.items, activated);
    const counted = live.filter(isCountedStep).sort((a, b) => (index.numbers.get(a.id) ?? 0) - (index.numbers.get(b.id) ?? 0));
    const open = counted.filter((i) => i.status !== "completed" || (i.is_activation_payment && !activated));
    stepSummary = {
      completed: index.done, pending: index.total - index.done, total: index.total,
      pending_steps: open.map((i) => ({ step: `Step ${index.numbers.get(i.id)} · ${i.title}`, stage: `Stage ${stageLabel(i.stage_number)} · ${i.stage_short_name}`,
        status: humanize(i.status), progress: i.status === "completed" ? "Done" : "Open" })),
    };
  }

  const stages = [...d.stages].sort((a, b) => a.stage_number - b.stage_number).map((s) => {
    const own = steps.filter((st) => st.stage_number === s.stage_number);
    const done = own.filter((st) => st.status === "completed").length;
    const status = !activated ? "Pending Activation"
      : isStepLayout(layout) ? (own.length && done === own.length ? "Completed" : done > 0 || own.some((st) => st.status === "in_progress") ? "In Progress" : "Pending")
      : humanize(s.status);
    return { stage: `Stage ${stageLabel(s.stage_number)} · ${s.full_name}`, status, ...(isStepLayout(layout) ? { steps: `${done}/${own.length}` } : { items: `${s.completed_items}/${s.applicable_items}` }) };
  });

  return {
    activated,
    layout,
    counts: {
      documents_total: required.length,
      documents_completed: required.length - pendingDocs.length,
      documents_pending: pendingDocs.length,
      documents_awaiting_review: pendingDocs.filter((i) => i.status === "in_progress").length,
      optional_documents_pending: docs.filter((i) => i.is_optional && i.status !== "completed").length,
      steps_total: stepSummary.total,
      steps_completed: stepSummary.completed,
      steps_pending: stepSummary.pending,
    },
    stages,
    pendingSteps: stepSummary.pending_steps,
    pendingDocuments: pendingDocs.map(describe),
    completedDocuments: required.filter((i) => i.status === "completed").map(describe),
  };
}

// ---------------------------------------------------------------- payments (shared by tool 5 and analytics)

type FeeLite = Pick<FeeBalance, "student_id" | "fee_category" | "display_name" | "sort_order" | "student_fee_id" | "currency" | "applicable_fee" | "total_received" | "awaiting_verification" | "outstanding_balance" | "payment_status" | "is_optional">;

/** Categories on the student's Payments tab (032 layout; legacy fallback), in order, with their card label. */
function planCategories(layout: PaymentLayoutEntry[], available: PaymentCategoryKey[]) {
  const plan = paymentPlan(layout.length ? layout : null, available);
  const out: { key: PaymentCategoryKey; group: string | null }[] = plan.singles.map((key) => ({ key, group: null }));
  for (const g of plan.groups) for (const key of g.components) out.push({ key, group: g.label });
  return out;
}

const statusLabel = (s: string) => (s === "paid" ? "Paid" : s === "partial" ? "Partial" : "Pending");

// ---------------------------------------------------------------- tool argument schemas

const ref = z.string().trim().min(1).max(120);
const SearchArgs = z.object({
  query: z.string().max(120).optional(), country: z.string().max(60).optional(), university: z.string().max(80).optional(),
  status: z.enum(["active", "on_hold", "completed", "withdrawn", "refunded"]).optional(), limit: z.coerce.number().int().min(1).max(25).optional(),
});
const StudentArgs = z.object({ student_id: ref });
const DocArgs = z.object({ student_id: ref, only_pending: z.boolean().optional() });
const METRICS = ["expiring_visas", "upcoming_flights", "pending_documents_summary", "pending_payments_summary", "student_counts"] as const;
const AnalyticsArgs = z.object({
  metric: z.enum(METRICS), country: z.string().max(60).optional(), university: z.string().max(80).optional(),
  days_ahead: z.coerce.number().int().min(1).max(365).optional(),
});

// ---------------------------------------------------------------- tools

async function searchStudents(crm: Crm, args: z.infer<typeof SearchArgs>) {
  const limit = args.limit ?? 10;
  const term = cleanTerm(args.query ?? "");
  const base = () => {
    let q = crm.overview();
    if (args.status) q = q.eq("status", args.status);
    if (args.country) q = q.ilike("country_name", `%${cleanTerm(args.country)}%`);
    if (args.university) {
      const u = cleanTerm(args.university);
      q = q.or(`university_name.ilike.*${u}*,university_short_name.ilike.*${u}*,university_code.ilike.*${u}*`);
    }
    return q.order("full_name").limit(limit);
  };
  let rows: OverviewLite[] = [];
  if (term) {
    const { data, error } = await base().or(["full_name", "student_code", "phone", "passport_number", "university_name", "university_short_name", "country_name", "email"]
      .map((col) => `${col}.ilike.*${term}*`).join(","));
    if (error) throw lookupFailed("the student search", error);
    rows = data ?? [];
    // Fuzzy fallback: every word of the name somewhere in full_name ("aris sharma" → "Aris Kumar Sharma").
    const words = term.split(" ").filter((w) => w.length > 1);
    if (!rows.length && words.length > 1) {
      let q = base();
      for (const w of words) q = q.ilike("full_name", `%${w}%`);
      const fallback = await q;
      if (fallback.error) throw lookupFailed("the student search", fallback.error);
      rows = fallback.data ?? [];
    }
  } else {
    const { data, error } = await base();
    if (error) throw lookupFailed("the student search", error);
    rows = data ?? [];
  }
  if (!rows.length) return { count: 0, students: [], note: "No students match these filters." };
  const roster = await loadRoster(rows as StudentOverviewRow[]);
  if (roster.error) throw lookupFailed("workflow progress", { message: roster.error });
  return {
    count: rows.length,
    students: roster.rows.map((r, i) => ({
      id: r.id, trv_id: r.studentCode, full_name: r.fullName, country: rows[i].country_name, university: rows[i].university_short_name,
      course: rec(r.course), intake: rec(r.intake), status: STATUS_LABEL[r.status], ...rosterSummary(r),
      progress: `${r.stepsDone}/${r.stepsTotal} steps (${r.percent}%)`,
    })),
  };
}

async function studentOverview(crm: Crm, args: z.infer<typeof StudentArgs>) {
  const o = await resolveStudent(crm, args.student_id);
  const [{ data: s, error }, roster] = await Promise.all([crm.students().eq("id", o.id).maybeSingle(), loadRoster([o as StudentOverviewRow])]);
  if (error || !s) throw lookupFailed("the student record", error);
  if (roster.error || !roster.rows[0]) throw lookupFailed("workflow progress", { message: roster.error ?? "" });
  const r = roster.rows[0];
  const contact = (name: string | null, phone: string | null) => ({ name: rec(name), phone: rec(phone) });
  return {
    student: {
      id: o.id, trv_id: o.student_code, full_name: o.full_name, status: STATUS_LABEL[o.status],
      country: o.country_name, university: `${o.university_name} (${o.university_short_name})`,
      course: rec(o.course), intake: rec(o.intake), academic_year: rec(o.academic_year),
      date_of_birth: o.date_of_birth ? formatPlainDate(o.date_of_birth) : NOT_RECORDED, gender: o.gender ? humanize(o.gender) : NOT_RECORDED,
      nationality: rec(o.nationality), phone: rec(o.phone), alternate_phone: rec(s.alternate_phone ?? s.guardian_phone), email: rec(o.email),
      residence: [s.residential_city, s.residential_state, s.residential_country].filter(Boolean).join(", ") || NOT_RECORDED,
      assigned_executive: rec(o.assigned_executive_name), external_partner_id: rec(o.external_partner_id),
      enrolled_on: formatDateTime(o.created_at),
      neet: s.neet_qualification === "MD" ? "MD · NEET qualified" : "DMD · not NEET qualified",
      passport: { number_masked: o.passport_number ? maskSensitiveId(o.passport_number, "passport") : NOT_RECORDED, status: normalizePassportStatus(s.passport_status) ? PASSPORT_STATUSES[normalizePassportStatus(s.passport_status)!] : NOT_RECORDED },
      aadhaar_on_file: Boolean(s.aadhaar_number),
      test_schedule: { status: humanize(s.test_schedule_status), scheduled_at_ist: s.test_schedule_at ? formatDateTime(s.test_schedule_at) : NOT_RECORDED },
    },
    parents: { father: contact(s.father_name, s.father_phone), mother: contact(s.mother_name, s.mother_phone), guardian: contact(s.guardian_name, s.guardian_phone ?? o.guardian_phone) },
    workflow: {
      ...rosterSummary(r),
      steps_completed: r.stepsDone, steps_total: r.stepsTotal, percent_complete: r.percent,
      pending_stages: r.pendingStages.map((p) => `Stage ${stageLabel(p.number)} · ${p.shortName}`),
      stages: r.stages.map((st) => ({ stage: `Stage ${stageLabel(st.number)} · ${st.shortName}`, status: r.activated ? humanize(st.state) : "Pending Activation" })),
      visa_progress: humanize(r.visa),
    },
    fees_summary: { categories_settled: `${r.fees.settled}/${r.fees.total}`, state: statusLabel(r.fees.state), unsettled: r.fees.pendingLabels },
    documents_rejected: o.docs_rejected,
  };
}

const localTime = (value: unknown) => {
  const dt = splitLocalDateTime(typeof value === "string" ? value : null);
  return dt ? `${dt.date}${dt.time ? ` ${dt.time}` : ""}` : NOT_RECORDED;
};

function flightView(t: { [k: string]: unknown } & { departure_datetime: string | null; arrival_datetime: string | null }) {
  const v = (k: string) => rec(t[k] as string | null);
  // 034: every leg of a connecting itinerary, so "second flight number" / "when does she land in Dubai" are answerable.
  const legs = flightSegments(t);
  return {
    airline: v("airline"), flight_number: v("flight_number"), pnr: v("pnr"), ticket_number: v("ticket_number"), passenger_name: v("passenger_name"),
    from: `${t.departure_city ?? NOT_RECORDED}${t.departure_airport_code ? ` (${t.departure_airport_code})` : ""}`,
    to: `${t.arrival_city ?? NOT_RECORDED}${t.arrival_airport_code ? ` (${t.arrival_airport_code})` : ""}`,
    departure_local_airport_time: localTime(t.departure_datetime),
    arrival_local_airport_time: localTime(t.arrival_datetime),
    terminal: v("terminal"), baggage: v("baggage_allowance"),
    layover: t.layover_summary ? String(t.layover_summary) : legs.length === 1 ? "Direct" : "Direct / not recorded",
    stops: legs.length > 1 ? legs.length - 1 : legs.length === 1 ? 0 : "Not recorded (legs not itemised on this ticket)",
    ...(legs.length ? {
      legs: legs.map((s, i) => ({
        leg: i + 1, airline: rec(s.airline), flight_number: rec(s.flight_number),
        from: placeLabel(s.departure_city, s.departure_airport_code) ?? NOT_RECORDED,
        to: placeLabel(s.arrival_city, s.arrival_airport_code) ?? NOT_RECORDED,
        departure_local_airport_time: localTime(s.departure_datetime), departure_terminal: rec(s.departure_terminal),
        arrival_local_airport_time: localTime(s.arrival_datetime), arrival_terminal: rec(s.arrival_terminal),
        flight_duration: rec(s.flight_duration),
        layover_after: i === legs.length - 1 ? "Final leg (no layover)"
          : `${s.layover_after ?? "duration not recorded"} at ${placeLabel(s.arrival_city, s.arrival_airport_code) ?? "connecting airport"}`,
      })),
    } : {}),
  };
}

type ItineraryRow = FlightItinerary;
function itineraryView(it: ItineraryRow) {
  const legs = it.legs ?? [];
  const date = (d: string | null) => (d ? formatPlainDate(d) : NOT_RECORDED);
  return {
    flight_number: rec(it.primary_flight_number),
    departure_date: date(it.departure_date), departure_local_airport_time: rec(it.departure_time), departure_terminal: rec(it.terminal),
    route: legs.length ? [legs[0].origin_airport, ...legs.map((l) => l.destination_airport)].map((c) => c ?? "?").join(" → ") : NOT_RECORDED,
    stops: legs.length ? legs.length - 1 : NOT_RECORDED,
    legs: legs.map((l) => ({
      leg: l.leg_index, flight_number: rec(l.flight_number), from: rec(l.origin_airport), to: rec(l.destination_airport),
      departure_date: date(l.departure_date), departure_local_airport_time: rec(l.departure_time),
      arrival_date: date(l.arrival_date), arrival_local_airport_time: rec(l.arrival_time), terminal: rec(l.terminal),
    })),
    details_source: ITINERARY_SOURCE_LABEL[it.extraction_source] ?? it.extraction_source,
    review_status: it.ocr_status === "complete" ? "Complete" : "Needs review: some flight details are missing",
    ...(it.missing_fields?.length ? { missing_details: it.missing_fields.map((f) => missingFieldLabel(f, legs.length)) } : {}),
    verified_by_staff: it.verified_at ? `Yes, on ${formatDateTime(it.verified_at)}` : "Not yet",
  };
}

/** The Departure board's own grouping (046 groupDepartures over every current itinerary, refunded students left out). */
async function departureBoard(crm: Crm) {
  const itineraries = await pageAll<ItineraryRow>("flight itineraries", (from, to) => crm.itineraries().order("id").range(from, to));
  const people = await byIds("students", [...new Set(itineraries.map((i) => i.student_id))], (chunk) => crm.overview().in("id", chunk));
  const students = new Map(people.filter((o) => o.status !== "refunded").map((o) => [o.id, o]));
  const board = groupDepartures(itineraries.flatMap((itinerary) => {
    const o = students.get(itinerary.student_id);
    const student: DepartureStudent | null = o ? {
      id: o.id, name: o.full_name, code: o.student_code, phone: null, alternatePhone: null, fatherPhone: null, motherPhone: null,
      passportNumber: null, nationality: null, university: o.university_short_name, country: o.country_name, countryCode: "",
    } : null;
    return student ? [{ student, itinerary }] : [];
  }));
  const nameOf = new Map(board.groups.flatMap((g) => g.members.map((m) => [m.student.id, g] as const)));
  return { itineraries: itineraries.filter((i) => students.has(i.student_id)), students, nameOf };
}

async function flightSection(crm: Crm, studentId: string) {
  const [ticketPart, itineraryPart] = await Promise.all([
    section((async () => {
      const { data, error } = await crm.flights().eq("student_id", studentId).maybeSingle();
      if (error) throw lookupFailed("the flight ticket", error);
      return { row: data };
    })()),
    section((async () => {
      const { data, error } = await crm.itineraries().eq("student_id", studentId).maybeSingle();
      if (error) throw lookupFailed("the flight itinerary", error);
      return { row: data as ItineraryRow | null };
    })()),
  ]);
  const ticket = "row" in ticketPart ? ticketPart.row : null;
  const itinerary = "row" in itineraryPart ? itineraryPart.row : null;
  const group = itinerary ? await section(departureBoard(crm).then(({ nameOf, students }) => {
    if (!students.has(studentId)) return "Not on the Departure board (refunded student).";
    const g = nameOf.get(studentId);
    if (g) return { departure: g.name, students_travelling_together: g.members.length, companions: g.members.filter((m) => m.student.id !== studentId).slice(0, 30).map((m) => `${m.student.name} (${m.student.code})`) };
    return itinerary.itinerary_signature ? "Travelling individually: no other student has the same itinerary." : "Not grouped yet: the itinerary needs review.";
  })) : null;
  return {
    current_itinerary: "row" in itineraryPart ? (itinerary ? itineraryView(itinerary) : "No flight itinerary recorded yet (Travel tab).") : itineraryPart,
    ...(group ? { departure_group: group } : {}),
    flight_ticket: "row" in ticketPart
      ? ticket ? { uploaded_file: ticket.file_name, record_source: scanLabel(ticket.ocr_status), ...flightView(ticket) }
        : itinerary ? "No ticket file uploaded; see current_itinerary for the flight details on record." : "No flight ticket uploaded yet (Travel tab)."
      : ticketPart,
  };
}

const scanLabel = (s: string) => (s === "extracted" ? "Read by OCR" : s === "manual" ? "Entered manually" : s === "failed" ? "OCR failed — details may be incomplete" : "Scan pending");

async function visaSection(crm: Crm, studentId: string, today: string) {
  const { data: visa, error } = await crm.visas().eq("student_id", studentId).maybeSingle();
  if (error) throw lookupFailed("the visa record", error);
  if (!visa) return "No visa uploaded yet (Visa tab).";
  const daysLeft = visa.expiry_date ? Math.round((Date.parse(visa.expiry_date.slice(0, 10)) - Date.parse(today)) / 86_400_000) : null;
  return {
    uploaded_file: visa.file_name, record_source: scanLabel(visa.ocr_status),
    holder_name: rec(visa.holder_name), visa_number: rec(visa.visa_number),
    passport_number_masked: visa.passport_number ? maskSensitiveId(visa.passport_number, "passport") : NOT_RECORDED,
    destination_country: rec(visa.destination_country), visa_type: rec(visa.visa_type), entries: rec(visa.entries),
    issue_date: visa.issue_date ? formatPlainDate(visa.issue_date) : NOT_RECORDED,
    start_date_valid_from: visa.start_date ? formatPlainDate(visa.start_date) : NOT_RECORDED,
    expiry_date: visa.expiry_date ? formatPlainDate(visa.expiry_date) : NOT_RECORDED,
    days_until_expiry: daysLeft ?? NOT_RECORDED, validity: visaValidity(visa, today)?.label ?? NOT_RECORDED,
    duration_of_stay: rec(visa.duration_of_stay), issuing_authority: rec(visa.issuing_authority),
  };
}

/** 047: the same X/N as Visa Management (resolveVisaReadiness over the student's configured requirements). */
async function visaReadinessSection(crm: Crm, studentId: string) {
  const [{ data: requirements, error }, d] = await Promise.all([crm.visaRequirements().eq("student_id", studentId).order("readiness_order"), loadDms(crm, studentId)]);
  if (error || !requirements) throw lookupFailed("the visa document requirements", error);
  const r = resolveVisaReadiness({ requirements, items: d.items, files: d.files ?? [], templateCodes: Object.fromEntries(requirements.map((q) => [q.template_item_id, q.code])) });
  if (!r.requiredCount) return "No visa-submission documents are configured for this student's workflow.";
  return { uploaded: `${r.uploadedCount}/${r.requiredCount}`, ready_for_visa_submission: r.isReady, uploaded_documents: r.uploadedDocs, missing_documents: r.missingDocs };
}

async function travelAndVisa(crm: Crm, args: z.infer<typeof StudentArgs>) {
  const o = await resolveStudent(crm, args.student_id);
  const today = todayIst();
  const [flight, visa, readiness] = await Promise.all([
    flightSection(crm, o.id), section(visaSection(crm, o.id, today)), section(visaReadinessSection(crm, o.id)),
  ]);
  return { student: `${o.full_name} (${o.student_code})`, today_ist: formatPlainDate(today), ...flight, visa, visa_document_readiness: readiness };
}

async function studentTimeline(crm: Crm, args: z.infer<typeof StudentArgs>) {
  const o = await resolveStudent(crm, args.student_id);
  const { data, error } = await crm.studentTimeline(o.id);
  const parsed = timelineSnapshotSchema.safeParse(data);
  if (error || !parsed.success) throw lookupFailed("the process timeline", error ?? { message: "", code: "UNEXPECTED_SHAPE" });
  const student = `${o.full_name} (${o.student_code})`;
  const t = buildProcessTimeline(parsed.data as unknown as TimelineSnapshot, istToday());
  if (!t.configured) return { student, timeline: "This student's workflow has no configured deadlines (deadlines currently apply to Georgia only)." };
  const step = (v: TimelineStepView) => ({
    step: v.title, stage: `Stage ${stageLabel(v.stageNumber)}`, status: v.label, due_date: v.dueDate ? formatPlainDate(v.dueDate) : NOT_RECORDED,
    ...(v.completedDate ? { completed_on: formatPlainDate(v.completedDate) } : {}), ...(v.overdueDays > 0 ? { days_overdue: v.overdueDays } : {}),
  });
  const steps = t.stages.flatMap((g) => g.steps);
  return {
    student, today_ist: formatPlainDate(t.today), overall: t.overall.label,
    current_step: t.current ? step(t.current) : NOT_RECORDED,
    counts: { completed: t.summary.completed, applicable: t.summary.applicable, overdue: t.summary.overdue, due_today: t.summary.dueToday, completed_late: t.summary.completedLate },
    overdue_steps: steps.filter((v) => v.status === "overdue").map(step),
    all_steps: steps.map(step),
    visa_processing_days: steps.find((v) => v.capturesVisaDuration)?.visaProcessingDays ?? NOT_RECORDED,
    active_reminders: t.reminders.active.map((m) => m.title),
  };
}

const OCR_STATUS: Record<string, string> = { pending: "Not read yet", extracted: "Read by OCR, not reviewed", needs_review: "Needs review", verified: "Verified by staff", failed: "OCR failed" };

/** Every current upload: checklist files, payment files, and the Travel / Visa tab uploads (kept in their own tables). */
async function uploadedDocuments(crm: Crm, studentId: string, d: Dms) {
  const items = new Map(d.items.map((i) => [i.id, i]));
  const checklist = (d.files ?? []).filter((f) => f.is_current).map((f) => {
    const i = items.get(f.dms_item_id);
    return { document: i ? (i.person ? `${i.title} (${i.person})` : i.title) : "Checklist document", ...(i ? { stage: `Stage ${stageLabel(i.stage_number)}` } : {}),
      file: f.file_name, version: f.version_number, uploaded_on: formatDateTime(f.uploaded_at), ...(f.payment_id ? { payment_file: true } : {}), ...(f.file_kind === "apostille" ? { apostille: true } : {}) };
  });
  const travel = async (what: string, tab: string, read: PromiseLike<{ data: { file_name: string; ocr_status: string } | null; error: DbError | null }>) => {
    const { data, error } = await read;
    if (error) throw lookupFailed(`the ${what.toLowerCase()}`, error);
    return data ? { document: what, tab, file: data.file_name, ocr_status: scanLabel(data.ocr_status) } : "Not uploaded";
  };
  const [ticket, visa, identity] = await Promise.all([
    section(travel("Flight ticket", "Travel tab", crm.flights().eq("student_id", studentId).maybeSingle())),
    section(travel("Visa record", "Visa tab", crm.visas().eq("student_id", studentId).maybeSingle())),
    section((async () => {
      const { data, error } = await crm.identityOcr().eq("student_id", studentId);
      if (error) throw lookupFailed("identity document OCR statuses", error);
      return (data ?? []).map((x) => ({ document: parentDocTitle(x.person_role as IdentityRole, x.document_type as IdentityDocType), ocr_status: OCR_STATUS[x.status] ?? x.status }));
    })()),
  ]);
  return { checklist_files_total: checklist.length, checklist_files: checklist.slice(0, 80), flight_ticket: ticket, visa, identity_document_ocr: identity };
}

async function documentsAndSteps(crm: Crm, args: z.infer<typeof DocArgs>) {
  const o = await resolveStudent(crm, args.student_id);
  const d = await loadDms(crm, o.id);
  const report = documentReport(d);
  const uploads = args.only_pending ? null : await uploadedDocuments(crm, o.id, d);
  return {
    student: `${o.full_name} (${o.student_code})`,
    enrollment_activation: report.activated ? "Activated" : "Pending Activation — stages and documents stay locked until the Admission Fee is verified.",
    counts: report.counts,
    stages: report.stages,
    pending_steps: report.pendingSteps.slice(0, 40),
    pending_documents: report.pendingDocuments.slice(0, 60),
    ...(args.only_pending ? {} : { completed_documents: report.completedDocuments.slice(0, 60).map((x) => x.document) }),
    ...(uploads ? { uploaded_documents: uploads } : {}),
  };
}

async function studentPayments(crm: Crm, args: z.infer<typeof StudentArgs>) {
  const o = await resolveStudent(crm, args.student_id);
  const [fees, records, d] = await Promise.all([
    crm.feeBalances().eq("student_id", o.id).order("sort_order"),
    crm.payments().eq("student_id", o.id).order("logged_at", { ascending: false }).limit(12),
    loadDms(crm, o.id),
  ]);
  if (fees.error || records.error) throw lookupFailed("payments and fee balances", fees.error ?? records.error);
  const rows = (fees.data ?? []) as FeeLite[];
  const layout = d.payment_layout ?? [];
  const available = (d.payment_categories ?? []).map((c) => c.key);
  const plan = planCategories(layout, available);
  const labelOf = (key: PaymentCategoryKey) => {
    const cat = d.payment_categories.find((c) => c.key === key);
    return layout.find((l) => l.category === key)?.label ?? (cat ? categoryLabel(cat) : humanize(key));
  };

  const totals = new Map<string, { applicable: number; received: number; remaining: number; awaiting: number }>();
  const components = plan.map(({ key, group }) => {
    const row = rows.find((r) => r.fee_category === key);
    if (key === "admission_fee" && d.admission) {
      const a = d.admission;
      const paid = Number(a.remaining_inr) <= 0 && (a.status === "paid" || a.status === "waived") && (a.payment_type === "full" || Boolean(a.dues_cleared_at));
      const t = totals.get("INR") ?? { applicable: 0, received: 0, remaining: 0, awaiting: 0 };
      totals.set("INR", { applicable: t.applicable + Number(a.net_inr), received: t.received + Number(a.received_inr), remaining: t.remaining + Number(a.remaining_inr), awaiting: t.awaiting + Number(a.pending_inr) });
      return {
        component: labelOf(key), group, currency: "INR",
        applicable: money(Number(a.net_inr), "INR"), received: money(Number(a.received_inr), "INR"), remaining: money(Number(a.remaining_inr), "INR"),
        awaiting_verification: money(Number(a.pending_inr), "INR"),
        status: paid ? "Paid" : Number(a.received_inr) > 0 ? "Partial" : "Pending",
        terms: `${a.payment_type === "full" ? "Full payment" : "Upfront"}${Number(a.discount_inr) > 0 ? ` · discount ${money(Number(a.discount_inr), "INR")} on ${money(Number(a.original_inr), "INR")}` : ""}`,
      };
    }
    if (!row) return { component: labelOf(key), group, status: NOT_RECORDED };
    if (row.applicable_fee === null) {
      return { component: labelOf(key), group, currency: row.currency, applicable: "Not set (optional)", received: money(row.total_received, row.currency), status: "Optional — no amount set" };
    }
    const t = totals.get(row.currency) ?? { applicable: 0, received: 0, remaining: 0, awaiting: 0 };
    totals.set(row.currency, { applicable: t.applicable + Number(row.applicable_fee), received: t.received + Number(row.total_received),
      remaining: t.remaining + Number(row.outstanding_balance), awaiting: t.awaiting + Number(row.awaiting_verification) });
    return {
      component: labelOf(key), group, currency: row.currency,
      applicable: money(row.applicable_fee, row.currency), received: money(row.total_received, row.currency),
      remaining: money(row.outstanding_balance, row.currency), awaiting_verification: money(row.awaiting_verification, row.currency),
      status: statusLabel(row.payment_status),
    };
  });

  const recent = (records.data ?? []).map((p) => ({
    ref: p.payment_ref, component: p.category ? labelOf(p.category) : "—",
    amount_paid: p.currency === "USD" ? money(p.amount_usd, "USD") : p.currency === "INR" ? money(p.amount_inr, "INR") : money(p.ledger_amount, p.ledger_currency),
    credited: money(p.ledger_amount, p.ledger_currency), method: humanize(p.payment_method),
    channel: p.payment_channel === "wsfx" ? "WSFX" : p.payment_channel === "link_payment" ? "Link Transfer" : undefined,
    paid_on: formatPlainDate(p.paid_on) ?? p.paid_on,
    status: p.status === "confirmed" ? "Verified" : p.status === "logged" ? "Awaiting verification" : `Rejected${p.rejection_reason ? ` (${p.rejection_reason})` : ""}`,
  }));

  return {
    student: `${o.full_name} (${o.student_code})`,
    note: "Received = verified money only. INR and USD are never added together.",
    components,
    totals_by_currency: [...totals].map(([cur, t]) => ({ currency: cur, applicable: money(t.applicable, cur), received: money(t.received, cur), remaining: money(t.remaining, cur), awaiting_verification: money(t.awaiting, cur) })),
    recent_payments: recent.length ? recent : "No payments recorded yet.",
  };
}

// ---------------------------------------------------------------- analytics

async function scopedStudents(crm: Crm, country?: string, university?: string, statuses?: StudentStatus[]) {
  const all = await pageAll<OverviewLite>("students", (from, to) => {
    let q = crm.overview();
    if (statuses) q = q.in("status", statuses);
    return q.order("full_name").range(from, to);
  });
  return all.filter((o) => inScope(o, country, university));
}

async function analytics(crm: Crm, args: z.infer<typeof AnalyticsArgs>) {
  const today = todayIst();
  const scope = { country: args.country ?? "All", university: args.university ?? "All" };

  if (args.metric === "student_counts") {
    const rows = await scopedStudents(crm, args.country, args.university);
    const group = (key: (o: OverviewLite) => string) => {
      const m = new Map<string, Record<string, number>>();
      for (const o of rows) {
        const g = m.get(key(o)) ?? { total: 0 };
        g.total += 1; g[STATUS_LABEL[o.status]] = (g[STATUS_LABEL[o.status]] ?? 0) + 1;
        m.set(key(o), g);
      }
      return [...m].sort((a, b) => b[1].total - a[1].total).map(([name, counts]) => ({ name, ...counts }));
    };
    return { scope, total: rows.length, by_country: group((o) => o.country_name), by_university: group((o) => `${o.university_short_name} · ${o.country_name}`) };
  }

  if (args.metric === "upcoming_flights") {
    const days = args.days_ahead ?? 30;
    const until = shiftDays(today, days);
    const { itineraries, students, nameOf } = await departureBoard(crm);
    const scoped = itineraries.filter((i) => inScope(students.get(i.student_id)!, args.country, args.university));
    const flights = scoped.filter((i) => i.departure_date && i.departure_date >= today && i.departure_date <= until)
      .sort((x, y) => `${x.departure_date} ${x.departure_time ?? ""}`.localeCompare(`${y.departure_date} ${y.departure_time ?? ""}`));
    const undated = scoped.filter((i) => !i.departure_date);
    const who = (i: ItineraryRow) => { const o = students.get(i.student_id)!; return { student: o.full_name, trv_id: o.student_code, student_id: o.id, university: o.university_short_name }; };
    return { scope, today_ist: formatPlainDate(today), window: `next ${days} days (until ${formatPlainDate(until)})`, count: flights.length,
      flights: flights.slice(0, 50).map((i) => ({ ...who(i), departure_group: nameOf.get(i.student_id)?.name ?? "Individual", ...itineraryView(i) })),
      departure_date_not_read_count: undated.length, departure_date_not_read: undated.slice(0, 20).map(who),
      note: "Times are local airport times as printed on the ticket. Only students with a flight itinerary are included; departure_date_not_read lists tickets on file whose date still needs review." };
  }

  if (args.metric === "expiring_visas") {
    const days = args.days_ahead ?? 30;
    const until = shiftDays(today, days);
    const list = await pageAll("visa records", (from, to) => crm.visas().not("expiry_date", "is", null).lte("expiry_date", until).order("expiry_date").range(from, to));
    const ids = [...new Set(list.map((r) => r.student_id))];
    const students = new Map((await byIds("students", ids, (chunk) => crm.overview().in("id", chunk))).map((o) => [o.id, o]));
    const who = (id: string) => students.get(id);
      const visas = (list as { student_id: string; expiry_date: string | null; visa_number: string | null; visa_type: string | null; destination_country: string | null }[])
        .filter((v) => { const o = who(v.student_id); return o && inScope(o, args.country, args.university) && OPEN_STATUSES.concat("completed").includes(o.status); });
      const row = (v: (typeof visas)[number]) => {
        const o = who(v.student_id)!;
        const left = Math.round((Date.parse(v.expiry_date!.slice(0, 10)) - Date.parse(today)) / 86_400_000);
        return { student: o.full_name, trv_id: o.student_code, student_id: o.id, university: o.university_short_name, country: o.country_name,
          visa_number: rec(v.visa_number), visa_type: rec(v.visa_type), expiry_date: formatPlainDate(v.expiry_date), days_left: left };
      };
      const expired = visas.filter((v) => v.expiry_date! < today);
      const soon = visas.filter((v) => v.expiry_date! >= today);
      return { scope, today_ist: formatPlainDate(today), window: `next ${days} days (until ${formatPlainDate(until)})`,
        expiring_count: soon.length, expiring: soon.slice(0, 50).map(row), already_expired_count: expired.length, already_expired: expired.slice(-20).map(row),
        note: "Only students whose visa record (Visa tab) has an expiry date are included." };
  }

  if (args.metric === "pending_documents_summary") {
    const CAP = 120;
    const rows = await scopedStudents(crm, args.country, args.university, OPEN_STATUSES);
    const scanned = rows.slice(0, CAP);
    const reports = await mapLimit(scanned, 8, async (o) => ({ o, r: documentReport(await loadDms(crm, o.id)) }));
    const pending = reports.filter(({ r }) => r.counts.documents_pending > 0).sort((a, b) => b.r.counts.documents_pending - a.r.counts.documents_pending);
    return {
      scope, students_checked: scanned.length, ...(rows.length > CAP ? { note: `Only the first ${CAP} of ${rows.length} open students (alphabetical) were checked; narrow by country or university.` } : {}),
      students_with_pending_documents: pending.length,
      total_pending_documents: pending.reduce((n, { r }) => n + r.counts.documents_pending, 0),
      total_awaiting_review: pending.reduce((n, { r }) => n + r.counts.documents_awaiting_review, 0),
      pending_activation: reports.filter(({ r }) => !r.activated).length,
      students: pending.slice(0, 40).map(({ o, r }) => ({ student: o.full_name, trv_id: o.student_code, student_id: o.id, university: o.university_short_name,
        country: o.country_name, activation: r.activated ? "Activated" : "Pending Activation", pending: r.counts.documents_pending,
        awaiting_review: r.counts.documents_awaiting_review, of_total: r.counts.documents_total,
        next_pending: r.pendingDocuments.slice(0, 3).map((d) => d.document) })),
    };
  }

  // pending_payments_summary
  const rows = await scopedStudents(crm, args.country, args.university, OPEN_STATUSES);
  const ids = rows.map((o) => o.id);
  const [fees, layoutsRes, studentRows] = await Promise.all([
    byIds("fee balances", ids, (chunk) => crm.feeBalances().in("student_id", chunk)) as Promise<FeeLite[]>,
    crm.paymentLayouts(),
    byIds("students", ids, (chunk) => crm.students().in("id", chunk)),
  ]);
  if (layoutsRes.error) throw lookupFailed("the payment layout", layoutsRes.error);
  const layoutOf = new Map(studentRows.map((s) => [s.id, s.dms_layout]));
  const feesBy = new Map<string, FeeLite[]>();
  for (const f of fees) feesBy.set(f.student_id, [...(feesBy.get(f.student_id) ?? []), f]);

  type Sum = Record<string, number>;
  const add = (m: Map<string, Sum>, key: string, cur: string, n: number) => { const s = m.get(key) ?? {}; s[cur] = round2((s[cur] ?? 0) + n); m.set(key, s); };
  const byCountry = new Map<string, Sum>(); const byUni = new Map<string, Sum>(); const totals = new Map<string, Sum>();
  const perStudent: { o: OverviewLite; owed: Sum; open: string[] }[] = [];
  for (const o of rows) {
    const own = feesBy.get(o.id) ?? [];
    const layoutRows = (layoutsRes.data ?? []).filter((l) => l.layout === layoutOf.get(o.id));
    const entries = layoutRows.map((l): PaymentLayoutEntry => ({ category: l.category, group_key: l.group_key as PaymentLayoutEntry["group_key"], group_label: null, label: l.label, sort_order: l.sort_order, is_optional: l.is_optional }));
    const keys = new Set(planCategories(entries, own.map((f) => f.fee_category)).map((c) => c.key));
    const owed: Sum = {}; const open: string[] = [];
    for (const f of own) {
      if (!keys.has(f.fee_category) || f.applicable_fee === null || Number(f.outstanding_balance) <= 0) continue;
      owed[f.currency] = round2((owed[f.currency] ?? 0) + Number(f.outstanding_balance));
      open.push(f.display_name);
      add(byCountry, o.country_name, f.currency, Number(f.outstanding_balance));
      add(byUni, `${o.university_short_name} · ${o.country_name}`, f.currency, Number(f.outstanding_balance));
      add(totals, "all", f.currency, Number(f.outstanding_balance));
    }
    if (open.length) perStudent.push({ o, owed, open });
  }
  const fmt = (s: Sum) => Object.entries(s).map(([cur, n]) => money(n, cur)).join(" + ") || money(0, "INR");
  const weight = (s: Sum) => (s.INR ?? 0) + (s.USD ?? 0) * 90;
  return {
    scope, students_checked: rows.length, students_with_balance: perStudent.length,
    total_outstanding: fmt(totals.get("all") ?? {}),
    by_country: [...byCountry].map(([name, s]) => ({ name, outstanding: fmt(s) })),
    by_university: [...byUni].map(([name, s]) => ({ name, outstanding: fmt(s) })),
    top_students: perStudent.sort((a, b) => weight(b.owed) - weight(a.owed)).slice(0, 25).map(({ o, owed, open }) => ({
      student: o.full_name, trv_id: o.student_code, student_id: o.id, university: o.university_short_name, outstanding: fmt(owed), open_components: open })),
    note: "Outstanding = applicable fee − verified receipts (v_student_fee_balances). INR and USD are reported separately, never converted.",
  };
}

// ---------------------------------------------------------------- Gemini declarations + dispatcher

const studentIdParam = { type: "string", description: "The student's id (UUID from search_students or the page context). A TRV ID like TRV-2026-0001 also works." };

export const VECO_TOOLS: FunctionDeclaration[] = [
  {
    name: "search_students",
    description: "Find students by name (partial / fuzzy), TRV ID, phone, passport number, email, country or university. Returns ids plus current stage and step. Use first whenever a student is named.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Name, TRV ID, phone, passport or email fragment." },
        country: { type: "string", description: "Country name filter, e.g. Georgia, Russia." },
        university: { type: "string", description: "University name, short name or code filter, e.g. TSMU." },
        status: { type: "string", enum: ["active", "on_hold", "completed", "withdrawn", "refunded"] },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
    },
  },
  {
    name: "get_student_overview",
    description: "Full profile of one student: contact details, university, course, intake, NEET status, passport status, test schedule, parents' contacts, workflow progress (current stage/step, steps done/total, pending stages) and a fees summary.",
    parametersJsonSchema: { type: "object", properties: { student_id: studentIdParam }, required: ["student_id"] },
  },
  {
    name: "get_student_travel_and_visa",
    description: "When / how one student is flying, and their visa. current_itinerary = the flight on record (date, local time, every leg, route, terminal, review and verification status; includes flights entered or corrected by staff). departure_group = the students on the same departure. visa_document_readiness = X/N documents ready for visa submission. flight_ticket = the uploaded ticket as printed (airline, flight number, PNR, local airport departure/arrival times, airports, terminal, baggage, layover, and for connecting itineraries every leg in order with its own flight number, airports, local times, terminals, duration and layover) and visa record (number, type, entries, issue/expiry date, days left, duration, issuing authority) of one student.",
    parametersJsonSchema: { type: "object", properties: { student_id: studentIdParam }, required: ["student_id"] },
  },
  {
    name: "get_student_documents_and_steps",
    description: "One student's live workflow and uploads: every uploaded document (checklist files, flight ticket, visa) with OCR status, stage statuses, completed vs pending steps, completed vs pending required documents (exact counts) and the names of pending documents.",
    parametersJsonSchema: {
      type: "object",
      properties: { student_id: studentIdParam, only_pending: { type: "boolean", description: "Only what is still pending: omits completed and uploaded documents." } },
      required: ["student_id"],
    },
  },
  {
    name: "get_student_timeline",
    description: "One student's process timeline: current step, deadlines, overdue steps with days overdue, late completions, visa processing days and active reminders.",
    parametersJsonSchema: { type: "object", properties: { student_id: studentIdParam }, required: ["student_id"] },
  },
  {
    name: "get_student_payments",
    description: "One student's fees per payment component: applicable, received (verified), remaining, awaiting verification and status (Paid / Partial / Pending) in the component's own currency (₹ INR or $ USD), plus recent payments.",
    parametersJsonSchema: { type: "object", properties: { student_id: studentIdParam }, required: ["student_id"] },
  },
  {
    name: "get_crm_analytics",
    description: "Cross-student live reports. expiring_visas: visas expiring within days_ahead (default 30) plus already expired. upcoming_flights: departures within days_ahead (default 30). pending_documents_summary: open students with pending documents. pending_payments_summary: outstanding balances by country / university. student_counts: students by status per country and university.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        metric: { type: "string", enum: [...METRICS] },
        country: { type: "string" },
        university: { type: "string" },
        days_ahead: { type: "integer", minimum: 1, maximum: 365 },
      },
      required: ["metric"],
    },
  },
];

export const VECO_TOOL_NAMES = VECO_TOOLS.map((t) => t.name!) as readonly string[];

/** Runs one tool call. Never throws: errors come back as `{ error }` (plus `lookup_failed` for a failed read) for the model to report. */
export async function runVecoTool(crm: Crm, name: string, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = rawArgs ?? {};
  try {
    switch (name) {
      case "search_students": return await searchStudents(crm, SearchArgs.parse(args));
      case "get_student_overview": return await studentOverview(crm, StudentArgs.parse(args));
      case "get_student_travel_and_visa": return await travelAndVisa(crm, StudentArgs.parse(args));
      case "get_student_documents_and_steps": return await documentsAndSteps(crm, DocArgs.parse(args));
      case "get_student_timeline": return await studentTimeline(crm, StudentArgs.parse(args));
      case "get_student_payments": return await studentPayments(crm, StudentArgs.parse(args));
      case "get_crm_analytics": return await analytics(crm, AnalyticsArgs.parse(args));
      default: return { error: `Unknown tool "${name}". Veco is read-only and only has: ${VECO_TOOL_NAMES.join(", ")}.` };
    }
  } catch (cause) {
    if (cause instanceof z.ZodError) return { error: `Invalid arguments: ${cause.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` };
    if (cause instanceof VecoLookupError) return { error: cause.message, ...failure(cause) };
    if (cause instanceof VecoToolError) return { error: cause.message };
    console.error(`[veco] tool ${name} failed`, cause);
    return failure(new VecoLookupError(name, "UNEXPECTED"));
  }
}

/** Name + TRV code of the student the user is looking at (server-verified, RLS-scoped). */
export async function describeActiveStudent(crm: Crm, studentId: string) {
  if (!UUID.test(studentId)) return null;
  const { data, error } = await crm.overview().eq("id", studentId).maybeSingle();
  if (error) {
    // The tools can still be called with the id; they report their own failures.
    lookupFailed("the open student page", error);
    return { id: studentId, name: "the student on screen (name could not be read)", code: "TRV ID unknown", university: "—", country: "—" };
  }
  return data ? { id: data.id, name: data.full_name, code: data.student_code, university: data.university_short_name, country: data.country_name } : null;
}
