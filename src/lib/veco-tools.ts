import "server-only";

import type { FunctionDeclaration } from "@google/genai";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { loadRoster, type RosterStudent } from "@/lib/roster";
import {
  categoryLabel, indexSteps, isCountedStep, isPaymentDocument, isStepLayout, liveSteps, paymentPlan, stageLabel,
  type DmsLayout, type FeeBalance, type Item, type PaymentCategoryKey, type PaymentLayoutEntry,
} from "@/lib/dms";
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
 *    builder has no insert / update / upsert / delete — plus `get_student_dms`, which is `stable security invoker`
 *    (a pure SELECT). No other RPC, no table name or SQL from the model ever reaches the database.
 *  - `loadRoster` (shared with the Students hub) is the only other loader used; it only selects.
 *  - The model only picks a tool name from VECO_TOOL_NAMES and arguments that are Zod-validated here.
 * Missing values are returned as NOT_RECORDED so the model states it instead of guessing.
 */

export const NOT_RECORDED = "Not recorded yet";

type Db = Awaited<ReturnType<typeof createClient>>;

const OVERVIEW_COLS = "id, student_code, full_name, first_name, phone, email, guardian_phone, passport_number, gender, date_of_birth, nationality, city, state, course, academic_year, intake, status, created_at, completed_at, gate0_cleared_at, university_id, university_code, university_name, university_short_name, country_name, assigned_executive_name, external_partner_id, docs_rejected";
const STUDENT_COLS = "id, dms_layout, neet_qualification, passport_status, passport_updated, aadhaar_number, test_schedule_status, test_schedule_at, alternate_phone, father_name, father_phone, mother_name, mother_phone, guardian_name, guardian_phone, residential_city, residential_state, residential_country, is_minor_override";
const FLIGHT_COLS = "id, student_id, file_name, ocr_status, updated_at, passenger_name, airline, flight_number, pnr, ticket_number, departure_city, departure_airport_code, departure_datetime, arrival_city, arrival_airport_code, arrival_datetime, terminal, baggage_allowance, layover_summary, segments";
const VISA_COLS = "id, student_id, file_name, ocr_status, updated_at, holder_name, visa_number, passport_number, destination_country, visa_type, entries, issue_date, start_date, expiry_date, duration_of_stay, issuing_authority";
const PAYMENT_COLS = "payment_ref, category, amount_usd, amount_inr, currency, ledger_amount, ledger_currency, payment_method, payment_channel, paid_on, logged_at, status, rejection_reason";
const FEE_COLS = "student_id, fee_category, display_name, sort_order, student_fee_id, currency, applicable_fee, total_received, awaiting_verification, outstanding_balance, payment_status, is_optional";

/** The only database surface Veco can touch. Frozen; no `from()`, no generic `rpc()`. */
export function createReadOnlyCrm(db: Db) {
  return Object.freeze({
    overview: () => db.from("v_student_overview").select(OVERVIEW_COLS),
    students: () => db.from("students").select(STUDENT_COLS),
    flights: () => db.from("student_flight_tickets").select(FLIGHT_COLS).eq("is_current", true),
    visas: () => db.from("student_visa_records").select(VISA_COLS).eq("is_current", true),
    feeBalances: () => db.from("v_student_fee_balances").select(FEE_COLS),
    payments: () => db.from("v_payment_records").select(PAYMENT_COLS),
    paymentLayouts: () => db.from("payment_layout_categories").select("layout, category, group_key, label, sort_order, is_optional"),
    /** `get_student_dms` is `language sql stable security invoker` — a read, the same one the cockpit uses. */
    studentDms: (studentId: string) => db.rpc("get_student_dms", { p_student: studentId }),
  });
}
type Crm = ReturnType<typeof createReadOnlyCrm>;
type OverviewLite = Pick<StudentOverviewRow, "id" | "student_code" | "full_name" | "first_name" | "phone" | "email" | "guardian_phone" | "passport_number" | "gender" | "date_of_birth" | "nationality" | "city" | "state" | "course" | "academic_year" | "intake" | "status" | "created_at" | "completed_at" | "gate0_cleared_at" | "university_id" | "university_code" | "university_name" | "university_short_name" | "country_name" | "assigned_executive_name" | "external_partner_id" | "docs_rejected">;

export class VecoToolError extends Error {}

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

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
/** Reads every row past PostgREST's 1000-row page limit (bounded by `cap`). */
async function pageAll<T>(page: (from: number, to: number) => Page<T>, cap = 5000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new VecoToolError(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}
/** `.in("student_id", ids)` in URL-safe chunks. */
async function byIds<T>(ids: string[], query: (chunk: string[]) => Page<T>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await query(ids.slice(i, i + 100));
    if (error) throw new VecoToolError(error.message);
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
    if (error) throw new VecoToolError(error.message);
    if (!data) throw new VecoToolError(`No student found with id ${value}.`);
    return data;
  }
  const term = cleanTerm(value);
  const { data: byCode, error } = await crm.overview().ilike("student_code", term.replace(/\s+/g, "-")).limit(1);
  if (error) throw new VecoToolError(error.message);
  if (byCode?.[0]) return byCode[0];
  const { data: byName } = await crm.overview().ilike("full_name", `%${term}%`).limit(5);
  if (byName?.length === 1) return byName[0];
  if (byName && byName.length > 1) {
    throw new VecoToolError(`"${value}" matches several students: ${byName.map((s) => `${s.full_name} (${s.student_code})`).join(", ")}. Ask which one.`);
  }
  throw new VecoToolError(`No student found for "${value}". Use search_students first.`);
}

async function loadDms(crm: Crm, studentId: string) {
  const { data, error } = await crm.studentDms(studentId);
  if (error || !data) throw new VecoToolError(error?.message ?? "The student's workflow could not be read.");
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
    if (error) throw new VecoToolError(error.message);
    rows = data ?? [];
    // Fuzzy fallback: every word of the name somewhere in full_name ("aris sharma" → "Aris Kumar Sharma").
    const words = term.split(" ").filter((w) => w.length > 1);
    if (!rows.length && words.length > 1) {
      let q = base();
      for (const w of words) q = q.ilike("full_name", `%${w}%`);
      const fallback = await q;
      if (fallback.error) throw new VecoToolError(fallback.error.message);
      rows = fallback.data ?? [];
    }
  } else {
    const { data, error } = await base();
    if (error) throw new VecoToolError(error.message);
    rows = data ?? [];
  }
  if (!rows.length) return { count: 0, students: [], note: "No students match these filters." };
  const roster = await loadRoster(rows as StudentOverviewRow[]);
  if (roster.error) throw new VecoToolError(roster.error);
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
  if (error || !s) throw new VecoToolError(error?.message ?? "Student record not readable.");
  if (roster.error || !roster.rows[0]) throw new VecoToolError(roster.error ?? "Workflow progress not readable.");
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
      passport: { number: rec(o.passport_number), status: normalizePassportStatus(s.passport_status) ? PASSPORT_STATUSES[normalizePassportStatus(s.passport_status)!] : NOT_RECORDED },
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

async function travelAndVisa(crm: Crm, args: z.infer<typeof StudentArgs>) {
  const o = await resolveStudent(crm, args.student_id);
  const [{ data: ticket, error: tErr }, { data: visa, error: vErr }] = await Promise.all([
    crm.flights().eq("student_id", o.id).maybeSingle(), crm.visas().eq("student_id", o.id).maybeSingle(),
  ]);
  if (tErr || vErr) throw new VecoToolError((tErr ?? vErr)!.message);
  const today = todayIst();
  const scan = (s: string) => (s === "extracted" ? "Read by OCR" : s === "manual" ? "Entered manually" : s === "failed" ? "OCR failed — details may be incomplete" : "Scan pending");
  const validity = visa ? visaValidity(visa, today) : null;
  const daysLeft = visa?.expiry_date ? Math.round((Date.parse(visa.expiry_date.slice(0, 10)) - Date.parse(today)) / 86_400_000) : null;
  return {
    student: `${o.full_name} (${o.student_code})`,
    today_ist: formatPlainDate(today),
    flight_ticket: ticket ? { uploaded_file: ticket.file_name, record_source: scan(ticket.ocr_status), ...flightView(ticket) }
      : "No flight ticket uploaded yet (Travel tab).",
    visa: visa ? {
      uploaded_file: visa.file_name, record_source: scan(visa.ocr_status),
      holder_name: rec(visa.holder_name), visa_number: rec(visa.visa_number), passport_number: rec(visa.passport_number),
      destination_country: rec(visa.destination_country), visa_type: rec(visa.visa_type), entries: rec(visa.entries),
      issue_date: visa.issue_date ? formatPlainDate(visa.issue_date) : NOT_RECORDED,
      start_date_valid_from: visa.start_date ? formatPlainDate(visa.start_date) : NOT_RECORDED,
      expiry_date: visa.expiry_date ? formatPlainDate(visa.expiry_date) : NOT_RECORDED,
      days_until_expiry: daysLeft ?? NOT_RECORDED, validity: validity?.label ?? NOT_RECORDED,
      duration_of_stay: rec(visa.duration_of_stay), issuing_authority: rec(visa.issuing_authority),
    } : "No visa uploaded yet (Visa tab).",
  };
}

async function documentsAndSteps(crm: Crm, args: z.infer<typeof DocArgs>) {
  const o = await resolveStudent(crm, args.student_id);
  const report = documentReport(await loadDms(crm, o.id));
  return {
    student: `${o.full_name} (${o.student_code})`,
    enrollment_activation: report.activated ? "Activated" : "Pending Activation — stages and documents stay locked until the Admission Fee is verified.",
    counts: report.counts,
    stages: report.stages,
    pending_steps: report.pendingSteps.slice(0, 40),
    pending_documents: report.pendingDocuments.slice(0, 60),
    ...(args.only_pending ? {} : { completed_documents: report.completedDocuments.slice(0, 60).map((d) => d.document) }),
  };
}

async function studentPayments(crm: Crm, args: z.infer<typeof StudentArgs>) {
  const o = await resolveStudent(crm, args.student_id);
  const [fees, records, d] = await Promise.all([
    crm.feeBalances().eq("student_id", o.id).order("sort_order"),
    crm.payments().eq("student_id", o.id).order("logged_at", { ascending: false }).limit(12),
    loadDms(crm, o.id),
  ]);
  if (fees.error || records.error) throw new VecoToolError((fees.error ?? records.error)!.message);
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
  const all = await pageAll<OverviewLite>((from, to) => {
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

  if (args.metric === "expiring_visas" || args.metric === "upcoming_flights") {
    const days = args.days_ahead ?? 30;
    const until = shiftDays(today, days);
    const isVisa = args.metric === "expiring_visas";
    const list = isVisa
      ? await pageAll((from, to) => crm.visas().not("expiry_date", "is", null).lte("expiry_date", until).order("expiry_date").range(from, to))
      : await pageAll((from, to) => crm.flights().gte("departure_datetime", today).lte("departure_datetime", `${until}T23:59:59`).order("departure_datetime").range(from, to));
    const ids = [...new Set(list.map((r) => r.student_id))];
    const students = new Map((await byIds(ids, (chunk) => crm.overview().in("id", chunk))).map((o) => [o.id, o]));
    const who = (id: string) => students.get(id);
    if (isVisa) {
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
    const flights = (list as Parameters<typeof flightView>[0][]).filter((f) => { const o = who(f.student_id as string); return o && inScope(o, args.country, args.university); });
    return { scope, today_ist: formatPlainDate(today), window: `next ${days} days (until ${formatPlainDate(until)})`, count: flights.length,
      flights: flights.slice(0, 50).map((f) => { const o = who(f.student_id as string)!; return { student: o.full_name, trv_id: o.student_code, student_id: o.id,
        university: o.university_short_name, ...flightView(f) }; }),
      note: "Times are local airport times as printed on the ticket. Only students with an uploaded flight ticket are included." };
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
    byIds(ids, (chunk) => crm.feeBalances().in("student_id", chunk)) as Promise<FeeLite[]>,
    crm.paymentLayouts(),
    byIds(ids, (chunk) => crm.students().in("id", chunk)),
  ]);
  if (layoutsRes.error) throw new VecoToolError(layoutsRes.error.message);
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
    description: "Current flight ticket (airline, flight number, PNR, local airport departure/arrival times, airports, terminal, baggage, layover, and for connecting itineraries every leg in order with its own flight number, airports, local times, terminals, duration and layover) and visa record (number, type, entries, issue/expiry date, days left, duration, issuing authority) of one student.",
    parametersJsonSchema: { type: "object", properties: { student_id: studentIdParam }, required: ["student_id"] },
  },
  {
    name: "get_student_documents_and_steps",
    description: "One student's live workflow: stage statuses, completed vs pending steps, completed vs pending required documents (exact counts) and the names of pending documents.",
    parametersJsonSchema: {
      type: "object",
      properties: { student_id: studentIdParam, only_pending: { type: "boolean", description: "Omit the list of completed documents." } },
      required: ["student_id"],
    },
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

/** Runs one tool call. Never throws: errors come back as `{ error }` for the model to report. */
export async function runVecoTool(crm: Crm, name: string, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = rawArgs ?? {};
  try {
    switch (name) {
      case "search_students": return await searchStudents(crm, SearchArgs.parse(args));
      case "get_student_overview": return await studentOverview(crm, StudentArgs.parse(args));
      case "get_student_travel_and_visa": return await travelAndVisa(crm, StudentArgs.parse(args));
      case "get_student_documents_and_steps": return await documentsAndSteps(crm, DocArgs.parse(args));
      case "get_student_payments": return await studentPayments(crm, StudentArgs.parse(args));
      case "get_crm_analytics": return await analytics(crm, AnalyticsArgs.parse(args));
      default: return { error: `Unknown tool "${name}". Veco is read-only and only has: ${VECO_TOOL_NAMES.join(", ")}.` };
    }
  } catch (cause) {
    if (cause instanceof z.ZodError) return { error: `Invalid arguments: ${cause.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` };
    if (cause instanceof VecoToolError) return { error: cause.message };
    console.error(`[veco] tool ${name} failed`, cause);
    return { error: "The CRM data could not be read right now." };
  }
}

/** Name + TRV code of the student the user is looking at (server-verified, RLS-scoped). */
export async function describeActiveStudent(crm: Crm, studentId: string) {
  if (!UUID.test(studentId)) return null;
  const { data } = await crm.overview().eq("id", studentId).maybeSingle();
  return data ? { id: data.id, name: data.full_name, code: data.student_code, university: data.university_short_name, country: data.country_name } : null;
}
