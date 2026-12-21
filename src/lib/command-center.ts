import "server-only";

import { createClient } from "@/lib/supabase/server";
import { liveSteps, stageLabel, type DmsLayout, type DmsStep, type FeeBalance, type StageKind } from "@/lib/dms";
import type { OperationsDashboard } from "@/lib/dashboard";
import type { StudentOverviewRow, StudentStatus } from "@/types/database";
import { dayKey } from "@/lib/utils";

/**
 * Operations Command Center (dashboard Overview, below the KPI cards).
 *
 * Reads only — the signed-in user's client, RLS applies. The student list and the "visa received" flag come from the
 * same `get_operations_dashboard` payload as the KPI cards (never recomputed). Workflow position comes from
 * `student_dms_steps` + `dms_layout_stages` (per-layout stage names, so Georgia's steps are never shown for Russia),
 * money from `v_student_fee_balances`, visa validity from `student_visa_records`. Every aggregate the client renders
 * (country / university stats, step distributions, the action queue) is computed here.
 */

// ---------------------------------------------------------------- public types

export type CcScope = "all" | `c:${string}` | `u:${string}`;
export type QueueKind = "documents" | "visa" | "payments";
export type QueueTone = "rose" | "amber" | "blue" | "slate";
export type Money = { currency: "INR" | "USD"; amount: number };

export type QueueItem = {
  key: string;
  kind: QueueKind;
  studentId: string;
  name: string;
  code: string;
  countryCode: string;
  countryName: string;
  universityId: string;
  university: string;
  /** "S03 Documentation" — null before activation. */
  stage: string | null;
  /** "Step 7 · Apostille" — null when no live step. */
  step: string | null;
  action: string;
  tone: QueueTone;
  /** Exact pending documents / components, comma-joined. */
  detail: string | null;
  money: Money[];
  since: string | null;
  sinceLabel: string;
  /** Sort weight: lower = more urgent. */
  rank: number;
};

export type StatusMix = { total: number; pendingActivation: number; processing: number; completed: number; onHold: number; withdrawn: number; visaApproved: number };

export type CcCountry = StatusMix & { code: string; name: string; layout: DmsLayout | null; color: string; share: number };
export type CcUniversity = StatusMix & { id: string; countryCode: string; name: string; shortName: string; pendingActions: number };

export type StepBar = {
  key: string;
  /** "07" / "S03" chip. */
  marker: string;
  label: string;
  /** Stage context for step rows ("S02 Documents"); null on stage rows. */
  context: string | null;
  count: number;
  /** Students currently on this step / stage (for cohort filtering). */
  studentIds: string[];
  /** Most common immediately-following step for this cohort. */
  next: string | null;
  tier: "bottleneck" | "elevated" | "normal";
  visa: boolean;
};

export type StepInsights = {
  mode: "stages" | "steps";
  bars: StepBar[];
  inFlight: number;
  pendingActivation: number;
  completed: number;
};

export type StageSlice = { key: string; label: string; count: number; kind: StageKind | null };

export type CommandCenterData = {
  generatedAt: string;
  countries: CcCountry[];
  universities: CcUniversity[];
  queue: QueueItem[];
  /** Keyed by CcScope. */
  insights: Record<string, StepInsights>;
  /** Per university: its layout's stage distribution (Level 3). */
  stageMix: Record<string, StageSlice[]>;
};

// ---------------------------------------------------------------- internals

/** Validated categorical order (blue, teal, amber, purple); assigned by country code so colour follows the entity. */
const COUNTRY_COLORS = ["#2563EB", "#0D9488", "#D97706", "#9333EA"];
const OTHER_COLOR = "#94A3B8";
const OPEN: StudentStatus[] = ["active", "on_hold"];
const CHUNK = 25;
const ITEM_CHUNK = 12;
const PARALLEL = 6;

type Db = Awaited<ReturnType<typeof createClient>>;
type LayoutStage = { layout: DmsLayout; stage_number: number; short_name: string; full_name: string; stage_kind: StageKind | null };
type ItemLite = { id: string; student_id: string; parent_item_id: string | null; title: string; person: string | null; status: string; is_folder: boolean; is_optional: boolean; is_activation_payment: boolean; is_archived: boolean; updated_at: string };
type VisaLite = { student_id: string; expiry_date: string | null; updated_at: string };

type Position = {
  s: StudentOverviewRow;
  countryCode: string;
  countryName: string;
  layout: DmsLayout | null;
  activated: boolean;
  /** Every live step complete (or status completed). */
  finished: boolean;
  current: { stageNumber: number; stageName: string; kind: StageKind | null; stepKey: string; stepNumber: number | null; stepTitle: string; stepItemId: string | null; required: number; done: number } | null;
  following: string | null;
  visaReceived: boolean;
};

async function mapLimit<T, R>(input: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(input.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, input.length) }, async () => {
    while (next < input.length) { const i = next++; out[i] = await fn(input[i]); }
  }));
  return out;
}

const chunks = <T,>(list: T[], size = CHUNK) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

type Res<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
async function inChunks<T>(ids: string[], query: (chunk: string[]) => Res<T>): Promise<T[]> {
  const parts = await mapLimit(chunks(ids), PARALLEL, async (chunk) => {
    const { data, error } = await query(chunk);
    if (error) throw new Error(error.message);
    return data ?? [];
  });
  return parts.flat();
}

const pad = stageLabel;
const stageTitle = (n: number, name: string) => `S${pad(n)} ${name}`;
const emptyMix = (): StatusMix => ({ total: 0, pendingActivation: 0, processing: 0, completed: 0, onHold: 0, withdrawn: 0, visaApproved: 0 });

function addToMix(mix: StatusMix, p: Position) {
  mix.total++;
  if (p.visaReceived) mix.visaApproved++;
  if (p.s.status === "completed") mix.completed++;
  else if (p.s.status === "on_hold") mix.onHold++;
  else if (p.s.status === "withdrawn") mix.withdrawn++;
  else if (!p.activated) mix.pendingActivation++;
  else mix.processing++;
}

function mostCommon(values: (string | null)[]): string | null {
  const tally = new Map<string, number>();
  for (const v of values) if (v) tally.set(v, (tally.get(v) ?? 0) + 1);
  let best: string | null = null;
  let n = 0;
  for (const [k, c] of tally) if (c > n) { best = k; n = c; }
  return best;
}

function tierBars(bars: Omit<StepBar, "tier">[]): StepBar[] {
  const max = Math.max(0, ...bars.map((b) => b.count));
  return bars.map((b) => ({
    ...b,
    tier: max >= 2 && b.count === max ? "bottleneck" : max >= 2 && b.count >= 2 && b.count >= max * 0.6 ? "elevated" : "normal",
  }));
}

/** All-countries view groups by major stage; a single-country / single-university scope uses that workflow's exact steps. */
function insightsFor(group: Position[], mode: "stages" | "steps"): StepInsights {
  const flying = group.filter((p) => p.current && p.s.status === "active");
  const map = new Map<string, Omit<StepBar, "tier"> & { order: number[]; nexts: (string | null)[] }>();
  for (const p of flying) {
    const c = p.current!;
    const key = mode === "stages" ? `${p.countryCode}:${c.stageNumber}` : c.stepKey;
    const row = map.get(key) ?? {
      key,
      marker: mode === "stages" ? `S${pad(c.stageNumber)}` : c.stepNumber !== null ? pad(c.stepNumber) : `S${pad(c.stageNumber)}`,
      label: mode === "stages" ? c.stageName : c.stepTitle,
      context: mode === "stages" ? p.countryName : stageTitle(c.stageNumber, c.stageName),
      count: 0,
      studentIds: [],
      next: null,
      visa: c.kind === "visa",
      order: mode === "stages" ? [0, c.stageNumber] : [c.stageNumber, c.stepNumber ?? 0],
      nexts: [],
    };
    row.count++;
    row.studentIds.push(p.s.id);
    row.nexts.push(p.following);
    map.set(key, row);
  }
  const rows = [...map.values()]
    .sort((a, b) => mode === "stages"
      ? (a.context ?? "").localeCompare(b.context ?? "") || a.order[1] - b.order[1]
      : a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.label.localeCompare(b.label))
    .map((row) => ({ key: row.key, marker: row.marker, label: row.label, context: row.context, count: row.count, studentIds: row.studentIds, visa: row.visa, next: mostCommon(row.nexts) }));
  return {
    mode,
    bars: tierBars(rows),
    inFlight: flying.length,
    pendingActivation: group.filter((p) => p.s.status === "active" && !p.activated).length,
    completed: group.filter((p) => p.s.status === "completed" || p.finished).length,
  };
}

function relDays(iso: string | null, now: Date) {
  if (!iso) return null;
  return Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000);
}

// ---------------------------------------------------------------- loader

type ReferenceReads = Awaited<ReturnType<typeof loadCommandCenterReference>>;

/** Countries, universities and layout stages: independent of the dashboard, so the page reads them alongside it. */
export async function loadCommandCenterReference() {
  const db = await createClient();
  return Promise.all([
    db.from("countries").select("id, code, name, dms_layout, is_active"),
    db.from("universities").select("id, country_id, name, short_name, display_order, is_active"),
    db.from("dms_layout_stages").select("layout, stage_number, short_name, full_name, stage_kind"),
  ]);
}

export async function loadCommandCenterData(dashboard: OperationsDashboard, reference: ReferenceReads): Promise<{ ok: true; data: CommandCenterData } | { ok: false; message: string }> {
  try {
    return { ok: true, data: await build(await createClient(), dashboard, reference) };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Command Center data could not be loaded." };
  }
}

async function build(db: Db, dashboard: OperationsDashboard, [countriesRes, universitiesRes, stagesRes]: ReferenceReads): Promise<CommandCenterData> {
  const now = new Date(dashboard.generated_at);
  const today = dayKey(now);
  const students = dashboard.students;
  const openIds = students.filter((s) => OPEN.includes(s.status)).map((s) => s.id);
  const allIds = students.map((s) => s.id);
  const visaReceived = new Set(dashboard.kpi_roster.filter((r) => r.visa_received).map((r) => r.id));

  // Wave 1 — everything in parallel.
  const [layouts, steps, fees, visas] = await Promise.all([
    inChunks(allIds, (c) => db.from("students").select("id, dms_layout").in("id", c)),
    inChunks(openIds, (c) => db.from("student_dms_steps")
      .select("student_id, step_item_id, step_code, stage_number, title, sort_order, is_folder, required_items, completed_items, optional_items, current_files, status, display_number")
      .in("student_id", c).range(0, 999)),
    inChunks(openIds, (c) => db.from("v_student_fee_balances")
      .select("student_id, fee_category, fee_code, display_name, sort_order, student_fee_id, currency, applicable_fee, total_received, awaiting_verification, outstanding_balance, payment_status, is_optional")
      .in("student_id", c).or("outstanding_balance.gt.0,awaiting_verification.gt.0").range(0, 999)),
    inChunks(allIds, (c) => db.from("student_visa_records").select("student_id, expiry_date, updated_at").eq("is_current", true).in("student_id", c)),
  ]);
  for (const r of [countriesRes, universitiesRes, stagesRes]) if (r.error) throw new Error(r.error.message);

  const countryById = new Map((countriesRes.data ?? []).map((c) => [c.id, c]));
  const uniById = new Map((universitiesRes.data ?? []).map((u) => [u.id, u]));
  const layoutStages = (stagesRes.data ?? []) as LayoutStage[];
  const stageOf = (layout: DmsLayout | null, n: number) => layoutStages.find((s) => s.layout === layout && s.stage_number === n) ?? null;
  const layoutOf = new Map(layouts.map((l) => [l.id, l.dms_layout as DmsLayout]));
  const stepsBy = new Map<string, DmsStep[]>();
  for (const st of steps as DmsStep[]) stepsBy.set(st.student_id, [...(stepsBy.get(st.student_id) ?? []), st]);
  const visaBy = new Map((visas as VisaLite[]).map((v) => [v.student_id, v]));

  // ---- per-student position
  const positions: Position[] = students.map((s) => {
    const uni = uniById.get(s.university_id);
    const country = uni ? countryById.get(uni.country_id) : undefined;
    const layout = layoutOf.get(s.id) ?? country?.dms_layout ?? null;
    const activated = Boolean(s.gate0_cleared_at);
    const live = liveSteps(stepsBy.get(s.id) ?? []);
    let current: Position["current"] = null;
    let following: string | null = null;
    let finished = s.status === "completed";
    if (live.length) {
      const idx = live.findIndex((st) => st.status !== "completed");
      if (idx < 0) finished = finished || activated;
      else if (activated) {
        const st = live[idx];
        const ls = stageOf(layout, st.stage_number);
        current = {
          stageNumber: st.stage_number, stageName: ls?.short_name ?? `Stage ${st.stage_number}`, kind: ls?.stage_kind ?? null,
          stepKey: st.step_code ?? `${st.stage_number}:${st.title}`, stepNumber: st.number, stepTitle: st.title, stepItemId: st.step_item_id,
          required: st.required_items, done: st.completed_items,
        };
        const nx = live[idx + 1];
        following = nx ? `${pad(nx.number)} · ${nx.title}` : "Final step";
      }
    } else if (activated && s.next_step_name && s.next_step_stage_number) {
      // Legacy checklist layouts: overview's own next-step columns.
      const ls = stageOf(layout, s.next_step_stage_number);
      current = {
        stageNumber: s.next_step_stage_number, stageName: ls?.short_name ?? s.current_stage_name ?? `Stage ${s.next_step_stage_number}`, kind: ls?.stage_kind ?? null,
        stepKey: s.next_step_code ?? `${s.next_step_stage_number}:${s.next_step_name}`, stepNumber: s.next_step_number, stepTitle: s.next_step_name, stepItemId: null,
        required: 0, done: 0,
      };
    }
    return {
      s, layout, activated, finished, current, following,
      countryCode: country?.code ?? "—", countryName: country?.name ?? s.country_name,
      visaReceived: visaReceived.has(s.id),
    };
  });
  const posById = new Map(positions.map((p) => [p.s.id, p]));

  // ---- Wave 2: the current step's checklist items (exact pending document names + last activity).
  const docCandidates = positions.filter((p) => p.s.status === "active" && p.current?.stepItemId && p.current.kind !== "visa");
  const byStage = new Map<number, string[]>();
  for (const p of docCandidates) byStage.set(p.current!.stageNumber, [...(byStage.get(p.current!.stageNumber) ?? []), p.s.id]);
  const itemJobs = [...byStage].flatMap(([stage, ids]) => chunks(ids, ITEM_CHUNK).map((chunk) => ({ stage, chunk })));
  const itemParts = await mapLimit(itemJobs, PARALLEL, async ({ stage, chunk }) => {
    const { data, error } = await db.from("student_dms_items")
      .select("id, student_id, parent_item_id, title, person, status, is_folder, is_optional, is_activation_payment, is_archived, updated_at")
      .in("student_id", chunk).eq("stage_number", stage).eq("is_archived", false).range(0, 999);
    if (error) throw new Error(error.message);
    return (data ?? []) as ItemLite[];
  });
  const items = itemParts.flat();
  const itemById = new Map(items.map((i) => [i.id, i]));
  /** Mirrors student_dms_steps: root = grandparent ?? parent ?? self. */
  const rootOf = (i: ItemLite) => {
    const p = i.parent_item_id ? itemById.get(i.parent_item_id) : undefined;
    const g = p?.parent_item_id ? itemById.get(p.parent_item_id) : undefined;
    return g?.id ?? p?.id ?? i.id;
  };
  const stepItems = new Map<string, ItemLite[]>();
  for (const i of items) {
    const p = posById.get(i.student_id);
    if (!p?.current?.stepItemId || rootOf(i) !== p.current.stepItemId) continue;
    stepItems.set(i.student_id, [...(stepItems.get(i.student_id) ?? []), i]);
  }

  // ---- Action queue
  const queue: QueueItem[] = [];
  const base = (p: Position, kind: QueueKind) => ({
    kind, studentId: p.s.id, name: p.s.full_name, code: p.s.student_code,
    countryCode: p.countryCode, countryName: p.countryName, universityId: p.s.university_id, university: p.s.university_short_name,
    stage: p.current ? stageTitle(p.current.stageNumber, p.current.stageName) : p.activated ? null : "Pending Activation",
    step: p.current ? `${p.current.stepNumber !== null ? `Step ${p.current.stepNumber} · ` : ""}${p.current.stepTitle}` : null,
  });

  // Documents
  for (const p of positions) {
    if (p.s.status !== "active" || !p.activated) continue;
    const c = p.current;
    const list = stepItems.get(p.s.id) ?? [];
    const pending = list.filter((i) => !i.is_folder && !i.is_optional && i.status !== "completed" && (i.is_activation_payment || i.status !== "not_applicable"));
    const names = pending.map((i) => (i.person ? `${i.title} (${i.person})` : i.title));
    const touched = list.filter((i) => i.status !== "pending").map((i) => i.updated_at).sort().at(-1) ?? null;
    const rejected = p.s.docs_rejected;
    const stepOpen = c && c.kind !== "visa" && c.kind !== "departure" && (c.required - c.done > 0 || (!c.stepItemId && p.s.docs_pending_upload > 0));
    if (!rejected && !stepOpen) continue;
    const left = c?.stepItemId ? Math.max(0, c.required - c.done) : p.s.docs_pending_upload;
    const days = relDays(touched ?? p.s.gate0_cleared_at, now);
    queue.push({
      ...base(p, "documents"), key: `d:${p.s.id}`,
      action: rejected ? `${rejected} rejected · re-upload` : `${left} pending upload${left === 1 ? "" : "s"}`,
      tone: rejected ? "rose" : days !== null && days >= 7 ? "amber" : "blue",
      detail: names.length ? names.join(", ") : null,
      money: [],
      since: touched ?? p.s.gate0_cleared_at, sinceLabel: touched ? "Last activity" : "Activated",
      rank: (rejected ? 0 : 1) * 1e6 - (days ?? 0),
    });
  }

  // Visa
  for (const p of positions) {
    if (!OPEN.includes(p.s.status)) continue;
    const c = p.current;
    const record = visaBy.get(p.s.id);
    const left = record?.expiry_date ? Math.round((new Date(record.expiry_date.slice(0, 10)).getTime() - new Date(today).getTime()) / 86_400_000) : null;
    if (record && left !== null && left <= 30) {
      queue.push({
        ...base(p, "visa"), key: `v:x:${p.s.id}`,
        action: left < 0 ? "Visa expired · renew" : left === 0 ? "Visa expires today" : `Visa expires in ${left}d`,
        tone: left <= 7 ? "rose" : "amber", detail: `Expiry ${record.expiry_date!.slice(0, 10)}`, money: [],
        since: record.updated_at, sinceLabel: "Record updated", rank: left,
      });
      continue;
    }
    if (c?.kind === "visa" && p.s.status === "active") {
      const touched = (stepItems.get(p.s.id) ?? []).filter((i) => i.status !== "pending").map((i) => i.updated_at).sort().at(-1) ?? null;
      queue.push({
        ...base(p, "visa"), key: `v:s:${p.s.id}`,
        action: `Complete · ${c.stepTitle}`, tone: "blue",
        detail: p.following ? `Next: ${p.following}` : null, money: [],
        since: touched, sinceLabel: "Last activity", rank: 1000 - (relDays(touched, now) ?? 0),
      });
      continue;
    }
    if (p.visaReceived && !record && p.s.status === "active") {
      queue.push({
        ...base(p, "visa"), key: `v:m:${p.s.id}`,
        action: "Attach visa record", tone: "amber", detail: "Visa received but no current visa record on file", money: [],
        since: null, sinceLabel: "", rank: 500,
      });
    }
  }

  // Payments — grouped per student; currencies kept apart (₹ vs $), never summed across.
  const feesBy = new Map<string, FeeBalance[]>();
  for (const f of fees as FeeBalance[]) {
    if (f.is_optional && !f.student_fee_id) continue;
    feesBy.set(f.student_id, [...(feesBy.get(f.student_id) ?? []), f]);
  }
  for (const [id, rows] of feesBy) {
    const p = posById.get(id);
    if (!p || !OPEN.includes(p.s.status)) continue;
    const owed = rows.filter((r) => Number(r.outstanding_balance) > 0).sort((a, b) => a.sort_order - b.sort_order);
    const verifying = rows.filter((r) => Number(r.awaiting_verification) > 0);
    if (!owed.length && !verifying.length) continue;
    const sum = (list: FeeBalance[], field: "outstanding_balance" | "awaiting_verification") =>
      (["INR", "USD"] as const).map((currency) => ({ currency, amount: list.filter((r) => r.currency === currency).reduce((n, r) => n + Number(r[field]), 0) })).filter((m) => m.amount > 0);
    const gate = owed.some((r) => r.fee_category === "admission_fee");
    queue.push({
      ...base(p, "payments"), key: `p:${id}`,
      action: gate ? "Activation fee due" : verifying.length ? `Verify ${verifying.length} payment${verifying.length === 1 ? "" : "s"}` : `${owed.length} component${owed.length === 1 ? "" : "s"} due`,
      tone: gate ? "rose" : verifying.length ? "amber" : "slate",
      detail: (owed.length ? owed : verifying).map((r) => r.display_name).join(", "),
      money: owed.length ? sum(owed, "outstanding_balance") : sum(verifying, "awaiting_verification"),
      since: null, sinceLabel: "", rank: gate ? 0 : verifying.length ? 1 : 2,
    });
  }
  queue.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));

  // ---- Country / university aggregates
  const pendingByUni = new Map<string, number>();
  for (const q of queue) pendingByUni.set(q.universityId, (pendingByUni.get(q.universityId) ?? 0) + 1);

  const countryCodes = [...new Set([
    ...(countriesRes.data ?? []).filter((c) => c.is_active).map((c) => c.code),
    ...positions.map((p) => p.countryCode),
  ])].sort();
  const colorFor = (code: string) => COUNTRY_COLORS[countryCodes.indexOf(code)] ?? OTHER_COLOR;
  const countryByCode = new Map((countriesRes.data ?? []).map((c) => [c.code, c]));

  const countries: CcCountry[] = countryCodes.map((code) => {
    const mix = emptyMix();
    for (const p of positions) if (p.countryCode === code) addToMix(mix, p);
    const row = countryByCode.get(code);
    return { ...mix, code, name: row?.name ?? positions.find((p) => p.countryCode === code)?.countryName ?? code, layout: row?.dms_layout ?? null, color: colorFor(code), share: 0 };
  }).filter((c) => c.total > 0 || countryByCode.get(c.code)?.is_active);
  const grand = countries.reduce((n, c) => n + c.total, 0);
  for (const c of countries) c.share = grand ? c.total / grand : 0;
  countries.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  const uniIds = new Set([
    ...(universitiesRes.data ?? []).filter((u) => u.is_active).map((u) => u.id),
    ...positions.map((p) => p.s.university_id),
  ]);
  const universities: CcUniversity[] = [...uniIds].map((id) => {
    const row = uniById.get(id);
    const sample = positions.find((p) => p.s.university_id === id);
    const mix = emptyMix();
    for (const p of positions) if (p.s.university_id === id) addToMix(mix, p);
    return {
      ...mix, id,
      countryCode: (row && countryById.get(row.country_id)?.code) ?? sample?.countryCode ?? "—",
      name: row?.name ?? sample?.s.university_name ?? "University",
      shortName: row?.short_name ?? sample?.s.university_short_name ?? "—",
      pendingActions: pendingByUni.get(id) ?? 0,
    };
  }).sort((a, b) => b.total - a.total || (uniById.get(a.id)?.display_order ?? 999) - (uniById.get(b.id)?.display_order ?? 999) || a.shortName.localeCompare(b.shortName));

  // ---- Step insights per scope
  const insights: Record<string, StepInsights> = { all: insightsFor(positions, "stages") };
  for (const c of countries) insights[`c:${c.code}`] = insightsFor(positions.filter((p) => p.countryCode === c.code), "steps");
  for (const u of universities) insights[`u:${u.id}`] = insightsFor(positions.filter((p) => p.s.university_id === u.id), "steps");

  // ---- Level 3 stage distribution (that university's own layout stages)
  const stageMix: Record<string, StageSlice[]> = {};
  for (const u of universities) {
    const group = positions.filter((p) => p.s.university_id === u.id);
    const layout = group[0]?.layout ?? countryByCode.get(u.countryCode)?.dms_layout ?? null;
    const stages = layoutStages.filter((s) => s.layout === layout).sort((a, b) => a.stage_number - b.stage_number);
    const live = group.filter((p) => p.s.status === "active");
    stageMix[u.id] = [
      { key: "activation", label: "Pending Activation", count: live.filter((p) => !p.activated).length, kind: null },
      ...stages.map((s) => ({ key: `s${s.stage_number}`, label: stageTitle(s.stage_number, s.short_name), kind: s.stage_kind, count: live.filter((p) => p.current?.stageNumber === s.stage_number).length })),
      { key: "done", label: "Completed", count: group.filter((p) => p.s.status === "completed" || p.finished).length, kind: null },
    ];
  }

  return { generatedAt: dashboard.generated_at, countries, universities, queue, insights, stageMix };
}
