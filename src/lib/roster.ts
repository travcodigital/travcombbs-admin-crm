import "server-only";

import { createClient } from "@/lib/supabase/server";
import { indexSteps, isCountedStep, isStepLayout, liveSteps, taskOrder, type AdmissionStage, type NumberedStep } from "@/lib/dms";
import { isPassportBlocking, normalizePassportStatus, type PassportStatusKey } from "@/lib/schemas/student";
import { parseRosterPage } from "@/lib/roster-page";
import { loadStudentRows } from "@/lib/students";
import type { Database, NeetQualification, StudentFeeRow, StudentOverviewRow, StudentRow, StudentStatus, TestScheduleStatus } from "@/types/database";

type StudentDms = Database["public"]["Functions"]["get_student_dms"]["Returns"];

export type RosterStageState = "completed" | "in_progress" | "locked";
export type VisaState = "not_started" | "preparing" | "awaiting" | "approved";

/**
 * One roster row. Everything progress-, visa- and fee-related comes from the same sources as the Student
 * Profile Overview (`get_student_dms` → `indexSteps`, `student_fees`), never from the legacy
 * `v_student_overview` step counters.
 */
export type RosterStudent = {
  id: string;
  fullName: string;
  studentCode: string;
  universityId: string;
  status: StudentStatus;
  dateOfBirth: string | null;
  minorOverride: boolean;
  neet: NeetQualification;
  course: string | null;
  intake: string | null;
  /** Compact intake, e.g. "Sep 2026"; null when empty. */
  intakeShort: string | null;
  /** Upcoming stages after the active one (all stages while activation is pending); empty on the final stage / completed. */
  pendingStages: { number: number; shortName: string }[];
  /** The single step right after the current one (after activation while pending); null on the final step / completed. */
  nextAction: { title: string; stageNumber: number; stageShort: string; newStage: boolean } | null;
  academicYear: string | null;
  passportNumber: string | null;
  phone: string | null;
  email: string | null;
  externalPartnerId: string | null;
  activated: boolean;
  /** 1–6 while in progress, null when every stage is complete or activation is pending. */
  currentStage: { number: number; shortName: string; stepsDone: number; stepsTotal: number; stepName: string | null; stepNumber: number } | null;
  stages: { number: number; shortName: string; state: RosterStageState }[];
  allStagesComplete: boolean;
  stepsDone: number;
  stepsTotal: number;
  percent: number;
  visa: VisaState;
  test: { status: TestScheduleStatus; at: string | null };
  fees: { settled: number; total: number; state: "paid" | "partial" | "pending"; pendingLabels: string[] };
  /** 037: normalised Passport Status (legacy "pending" = no_passport); null = not recorded. */
  passportStatus: PassportStatusKey | null;
  /**
   * Display-only rule for the master sheet STAGE column and Stage filter: once the Admission Fee is verified
   * (activated), No Passport / Renewal Required show "No Passport" instead of the workflow stage. The workflow
   * itself (student_dms_steps / items, checklists, history) is never changed by this flag.
   */
  passportBlocked: boolean;
  hasAadhaar: boolean;
  docsRejected: number;
};

const CONCURRENCY = 8;

function shortIntake(v: string | null): string | null {
  const t = v?.trim();
  if (!t) return null;
  const m = t.match(/^([A-Za-z]{3,})\.?\s+(\d{4})$/);
  return m ? `${m[1].slice(0, 3).replace(/^./, (c) => c.toUpperCase())} ${m[2]}` : t;
}

async function mapLimit<T, R>(input: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(input.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, input.length) }, async () => {
      while (next < input.length) {
        const i = next++;
        out[i] = await fn(input[i]);
      }
    }),
  );
  return out;
}

/** 031 Georgia: stages never lock, so visa progress follows the Stage 04 / 05 steps themselves. */
function georgiaVisaState(steps: NumberedStep[]): VisaState {
  const of = (n: number) => steps.filter((s) => s.stage_number === n);
  const complete = (n: number) => of(n).length > 0 && of(n).every((s) => s.status === "completed");
  if (complete(5)) return "approved";
  if (complete(4)) return "awaiting";
  if (of(4).some((s) => s.status !== "pending")) return "preparing";
  return "not_started";
}

function visaState(stages: AdmissionStage[]): VisaState {
  const by = (n: number) => stages.find((s) => s.stage_number === n)?.status;
  if (by(5) === "completed") return "approved";
  if (by(5) === "in_progress" || by(4) === "completed") return "awaiting";
  if (by(4) === "in_progress") return "preparing";
  return "not_started";
}

type RosterDms = Pick<StudentDms, "layout" | "stages" | "steps" | "items" | "progress" | "payment_categories" | "payment_layout" | "admission" | "payments">;
type RosterDetails = Pick<StudentRow, "neet_qualification" | "is_minor_override" | "passport_status" | "aadhaar_number" | "test_schedule_status" | "test_schedule_at">;
/** Everything one roster row is built from. */
export type RosterSource = { overview: StudentOverviewRow; student: RosterDetails | undefined; fees: StudentFeeRow[]; dms: RosterDms };

type ServerClient = Awaited<ReturnType<typeof createClient>>;
const ROSTER_PAGE = 100;

/**
 * Students page: the whole roster from get_student_roster (054) in ONE round trip per 100 students. The function raises
 * when the caller's access is not confirmed, so `rows: []` without an error always means "no students exist"; any
 * failure or unexpected shape is an error, never an empty list. Before 054 is applied it falls back to the older reads.
 */
export async function loadStudentRoster(client?: ServerClient): Promise<{ error: string | null; rows: RosterStudent[] }> {
  const supabase = client ?? await createClient();
  const page = async (offset: number) => {
    const { data, error } = await supabase.rpc("get_student_roster", { p_limit: ROSTER_PAGE, p_offset: offset }, { get: true });
    return { error, page: error ? null : parseRosterPage(data, offset) };
  };
  const first = await page(0);
  if (first.error?.code === "PGRST202") {
    const students = await loadStudentRows(supabase);
    return students.error ? { error: students.error, rows: [] } : loadRoster(students.rows);
  }
  const rest = first.page && first.page.total > ROSTER_PAGE
    ? await Promise.all(Array.from({ length: Math.ceil(first.page.total / ROSTER_PAGE) - 1 }, (_, i) => page((i + 1) * ROSTER_PAGE)))
    : [];
  const sources: RosterSource[] = [];
  for (const part of [first, ...rest]) {
    if (part.error) return { error: part.error.message, rows: [] };
    if (!part.page) return { error: "The student list came back incomplete.", rows: [] };
    sources.push(...part.page.rows);
  }
  // A student enrolled between two pages can shift one row onto both: keep each student once.
  const seen = new Set<string>();
  return { error: null, rows: sources.filter((r) => !seen.has(r.overview.id) && seen.add(r.overview.id)).map(buildRosterRow) };
}

/** Live roster metrics for a set of students (RLS-scoped, user client). */
export async function loadRoster(overview: StudentOverviewRow[]): Promise<{ error: string | null; rows: RosterStudent[] }> {
  if (!overview.length) return { error: null, rows: [] };
  const supabase = await createClient();
  const ids = overview.map((s) => s.id);
  const [students, fees, dms] = await Promise.all([
    supabase.from("students").select("id, neet_qualification, is_minor_override, passport_status, aadhaar_number, test_schedule_status, test_schedule_at").in("id", ids),
    supabase.from("student_fees").select("*").in("student_id", ids).is("retired_at", null),
    mapLimit(ids, CONCURRENCY, async (id) => await supabase.rpc("get_student_dms", { p_student: id }, { get: true })),
  ]);
  const failed = students.error ?? fees.error ?? dms.find((r) => r.error)?.error;
  if (failed) return { error: failed.message, rows: [] };

  const studentById = new Map((students.data ?? []).map((s) => [s.id, s]));
  const feesByStudent = new Map<string, StudentFeeRow[]>();
  for (const f of fees.data ?? []) feesByStudent.set(f.student_id, [...(feesByStudent.get(f.student_id) ?? []), f]);
  return { error: null, rows: overview.map((o, i) => buildRosterRow({ overview: o, student: studentById.get(o.id), fees: feesByStudent.get(o.id) ?? [], dms: dms[i].data! })) };
}

/** Pure: one roster row from the canonical reads. */
export function buildRosterRow({ overview: o, student: st, fees: myFees, dms: d }: RosterSource): RosterStudent {
  const stages = [...d.stages].sort((a, b) => a.stage_number - b.stage_number);
  const activated = Boolean(d.progress?.activated);
  const steps = indexSteps(d.items, activated);
  // 031/032 step layouts: numbered steps (Georgia 1–22 / 1–21, Russia 1–11) from student_dms_steps.
  const georgia = isStepLayout(d.layout);
  const numbered = georgia ? liveSteps(d.steps ?? []) : [];
  const next = numbered.find((s) => s.status !== "completed") ?? null;
  const current = georgia
    ? (activated && next ? stages.find((s) => s.stage_number === next.stage_number) ?? null : null)
    : stages.find((s) => s.status === "in_progress") ?? null;
  // Exact current step: first incomplete counted step of the active stage, from the items get_student_dms already returned.
  const stageSteps = current && !georgia
    ? d.items.filter((i) => !i.is_archived && i.stage_number === current.stage_number && isCountedStep(i)).sort((a, b) => (steps.numbers.get(a.id) ?? 0) - (steps.numbers.get(b.id) ?? 0) || taskOrder(a, b))
    : [];
  const nextIdx = stageSteps.findIndex((i) => i.status !== "completed");
  const allStagesComplete = georgia
    ? numbered.length > 0 && activated && !next
    : stages.length > 0 && stages.every((s) => s.status === "completed");
  const georgiaDone = numbered.filter((s) => s.status === "completed").length;
  const stageNumbered = current ? numbered.filter((s) => s.stage_number === current.stage_number) : [];

  const pendingStages = o.status === "completed" || allStagesComplete
    ? []
    : stages.filter((s) => (current ? s.stage_number > current.stage_number : !activated) && s.status !== "completed").map((s) => ({ number: s.stage_number, shortName: s.short_name }));

  const stageShort = (n: number) => stages.find((x) => x.stage_number === n)?.short_name ?? "";
  const itemSteps = (n: number) => georgia ? [] : d.items.filter((i) => !i.is_archived && i.stage_number === n && isCountedStep(i))
    .sort((a, b) => (steps.numbers.get(a.id) ?? 0) - (steps.numbers.get(b.id) ?? 0) || taskOrder(a, b));
  let nextAction: RosterStudent["nextAction"] = null;
  if (o.status !== "completed" && o.status !== "on_hold" && o.status !== "withdrawn" && !allStagesComplete) {
    const curStage = current?.stage_number ?? null;
    const pick = (title: string, stageNumber: number) => { nextAction = { title, stageNumber, stageShort: stageShort(stageNumber), newStage: curStage !== null && stageNumber !== curStage }; };
    if (georgia) {
      const idx = !activated ? numbered.findIndex((s) => s.status !== "completed") : next ? numbered.indexOf(next) + 1 : -1;
      const t = idx >= 0 ? numbered[idx] : undefined;
      if (t) pick(t.title, t.stage_number);
    } else if (!activated) {
      for (const st of stages) { const t = itemSteps(st.stage_number).find((i) => i.status !== "completed"); if (t) { pick(t.title, st.stage_number); break; } }
    } else if (current) {
      const after = stageSteps.slice(nextIdx + 1).find((i) => i.status !== "completed");
      if (nextIdx >= 0 && after) pick(after.title, current.stage_number);
      else for (const st of stages.filter((x) => x.stage_number > current.stage_number)) {
        const t = itemSteps(st.stage_number).find((i) => i.status !== "completed");
        if (t) { pick(t.title, st.stage_number); break; }
      }
    }
  }

  // 032: an optional component (Russia Personal Expenses) with no amount set never counts as owed.
  const categories = (d.payment_categories ?? []).filter((c) =>
    !(d.payment_layout ?? []).some((l) => l.category === c.key && l.is_optional) || myFees.some((f) => f.code === c.fee_code));
  // Mirrors the Payments tab (tab-payments.tsx isCategoryComplete / admissionComplete): verified money only.
  const cents = (n: number) => Math.round(n * 100);
  let verifiedAny = false;
  const settledFlags = categories.map((c) => {
    if (c.key === "admission_fee") {
      const a = d.admission;
      if (!a) return false;
      if (Number(a.received_inr) > 0) verifiedAny = true;
      return Number(a.remaining_inr) <= 0 && (a.status === "paid" || a.status === "waived") && (a.payment_type === "full" || Boolean(a.dues_cleared_at));
    }
    const fee = myFees.find((f) => f.code === c.fee_code);
    const expected = fee ? Number(fee.amount) : Number(c.expected_usd ?? c.expected_inr ?? 0);
    const confirmed = fee
      ? Number(fee.amount_paid)
      : (d.payments ?? []).filter((p) => p.category === c.key && p.status === "confirmed").reduce((n, p) => n + cents(Number(p.ledger_amount)), 0) / 100;
    if (confirmed > 0) verifiedAny = true;
    const paidUp = fee?.status === "paid" || fee?.status === "waived";
    const remaining = paidUp ? 0 : Math.max(0, cents(expected) - cents(confirmed)) / 100;
    return remaining <= 0 && (confirmed > 0 || fee?.status === "waived");
  });
  const settled = settledFlags.filter(Boolean).length;

  return {
    id: o.id,
    fullName: o.full_name,
    studentCode: o.student_code,
    universityId: o.university_id,
    status: o.status,
    dateOfBirth: o.date_of_birth,
    minorOverride: st?.is_minor_override ?? false,
    neet: st?.neet_qualification ?? "MD",
    course: o.course,
    intake: o.intake,
    intakeShort: shortIntake(o.intake),
    pendingStages,
    nextAction,
    academicYear: o.academic_year,
    passportNumber: o.passport_number,
    phone: o.phone,
    email: o.email,
    externalPartnerId: o.external_partner_id,
    activated,
    currentStage: !current ? null : georgia
      ? { number: current.stage_number, shortName: current.short_name, stepsDone: stageNumbered.filter((s) => s.status === "completed").length, stepsTotal: stageNumbered.length,
          stepName: next ? next.title : null, stepNumber: next ? next.number : numbered.length }
      : { number: current.stage_number, shortName: current.short_name, stepsDone: current.completed_items, stepsTotal: stageSteps.length || current.applicable_items, stepName: nextIdx >= 0 ? stageSteps[nextIdx].title : null, stepNumber: nextIdx >= 0 ? nextIdx + 1 : stageSteps.length },
    stages: stages.map((s) => ({ number: s.stage_number, shortName: s.short_name, state: s.status })),
    allStagesComplete,
    stepsDone: georgia ? georgiaDone : steps.done,
    stepsTotal: georgia ? numbered.length : steps.total,
    percent: georgia ? (numbered.length ? Math.round(100 * georgiaDone / numbered.length) : 0) : steps.percent,
    visa: georgia ? georgiaVisaState(numbered) : visaState(stages),
    test: { status: st?.test_schedule_status ?? "pending", at: st?.test_schedule_at ?? null },
    fees: {
      settled,
      total: categories.length,
      state: categories.length > 0 && settled === categories.length ? "paid" : verifiedAny || settled > 0 ? "partial" : "pending",
      pendingLabels: categories.filter((_, k) => !settledFlags[k]).map((c) => c.display_name),
    },
    passportStatus: normalizePassportStatus(st?.passport_status),
    passportBlocked: activated && isPassportBlocking(st?.passport_status),
    hasAadhaar: Boolean(st?.aadhaar_number),
    docsRejected: o.docs_rejected,
  };
}
