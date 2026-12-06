// Plain (server + client safe, DOM-free) module: the Process Timeline rules of migration 048. Pure and unit-tested
// (tests/process-timeline.test.mjs). Every date is an IST calendar day ("YYYY-MM-DD", Asia/Kolkata); deadlines are
// whole calendar days. The database (fn_ist_date / fn_timeline_status / fn_timeline_overdue_days, migration 048) applies
// the identical rules — the status matrix in TIMELINE_STATUS_PARITY is pinned in both test suites. Rules themselves
// (which steps, anchors, offsets) are workflow configuration in workflow_timeline_rules, never TypeScript.

export const TIMELINE_TIME_ZONE = "Asia/Kolkata";
/** IST is a fixed +05:30 (no daylight saving), so a calendar day is UTC + 330 minutes. */
const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 86_400_000;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export const VISA_PROCESSING_DAYS = [10, 15, 30] as const;
export type VisaProcessingDays = (typeof VISA_PROCESSING_DAYS)[number];
export const isVisaProcessingDays = (value: unknown): value is VisaProcessingDays =>
  typeof value === "number" && (VISA_PROCESSING_DAYS as readonly number[]).includes(value);

export type TimelineStatus =
  | "not_applicable" | "not_started" | "awaiting_input" | "upcoming" | "due_today" | "overdue" | "completed_on_time" | "completed_late";
export const TIMELINE_STATUSES: readonly TimelineStatus[] = [
  "not_applicable", "not_started", "awaiting_input", "upcoming", "due_today", "overdue", "completed_on_time", "completed_late",
];

export const TIMELINE_EVENT_TYPES = [
  "step_activated", "deadline_calculated", "deadline_recalculated", "reminder_generated", "reminder_acknowledged", "task_marked_overdue",
  "document_received", "payment_logged", "visa_duration_selected", "step_completed", "step_completed_late",
  "completion_corrected", "step_reopened", "timeline_backfilled",
] as const;
export type TimelineEventType = (typeof TIMELINE_EVENT_TYPES)[number];

export const TIMELINE_EVENT_LABELS: Record<TimelineEventType, string> = {
  step_activated: "Step activated",
  deadline_calculated: "Deadline calculated",
  deadline_recalculated: "Deadline recalculated",
  reminder_generated: "Reminder generated",
  reminder_acknowledged: "Reminder acknowledged",
  task_marked_overdue: "Task marked overdue",
  document_received: "Document received",
  payment_logged: "Payment logged",
  visa_duration_selected: "Visa duration selected",
  step_completed: "Step completed",
  step_completed_late: "Step completed late",
  completion_corrected: "Completion date corrected",
  step_reopened: "Step reopened",
  timeline_backfilled: "Timeline initialised from history",
};

// ---------------------------------------------------------------- IST calendar days

const pad = (n: number) => String(n).padStart(2, "0");
const isoOfUtc = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
const dayMs = (iso: string) => {
  const m = ISO_DAY.exec(iso.slice(0, 10));
  if (!m) throw new RangeError(`Not an ISO calendar day: ${iso}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};

/** The IST calendar day of an instant (timestamp string or Date). A bare "YYYY-MM-DD" is already a day and returned as-is. */
export function istDate(at: string | Date): string {
  if (typeof at === "string" && ISO_DAY.test(at)) return at;
  const ms = (typeof at === "string" ? new Date(at) : at).getTime();
  if (Number.isNaN(ms)) throw new RangeError(`Invalid timestamp: ${String(at)}`);
  return isoOfUtc(ms + IST_OFFSET_MS);
}
/** Today in IST. */
export const istToday = (now: Date = new Date()) => istDate(now);
/** Whole calendar days from `from` to `to` (positive when `to` is later). */
export const daysBetween = (from: string, to: string) => Math.round((dayMs(to) - dayMs(from)) / DAY_MS);
export const addDays = (iso: string, days: number) => isoOfUtc(dayMs(iso) + days * DAY_MS);

// ---------------------------------------------------------------- status (≡ fn_timeline_status)

export type TimelineStatusInput = {
  applicable?: boolean | null;
  activated: boolean;
  dueDate: string | null;
  completedDate: string | null;
  today: string;
};

export function timelineStatus({ applicable, activated, dueDate, completedDate, today }: TimelineStatusInput): TimelineStatus {
  if (applicable === false) return "not_applicable";
  if (completedDate) return dueDate && daysBetween(dueDate, completedDate) > 0 ? "completed_late" : "completed_on_time";
  if (!activated) return "not_started";
  if (!dueDate) return "awaiting_input";
  const d = daysBetween(dueDate, today);
  return d < 0 ? "upcoming" : d === 0 ? "due_today" : "overdue";
}
/** ≡ fn_timeline_overdue_days: days past the due date while open, else 0. */
export const overdueDays = (dueDate: string | null, completedDate: string | null, today: string) =>
  !completedDate && dueDate && daysBetween(dueDate, today) > 0 ? daysBetween(dueDate, today) : 0;
/** 0 when completed on / before the due date (or with no deadline), else completed − due. Null while open. */
export const delayDays = (completedDate: string | null, dueDate: string | null) =>
  completedDate ? Math.max(dueDate ? daysBetween(dueDate, completedDate) : 0, 0) : null;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "Upcoming" · "Due Today" · "Overdue by 2 days" · "Completed On Time" · "Completed 2 days late" · … */
export function timelineStatusLabel(status: TimelineStatus, days: { overdueDays?: number | null; delayDays?: number | null } = {}): string {
  switch (status) {
    case "not_applicable": return "Not Applicable";
    case "not_started": return "Not Started";
    case "awaiting_input": return "Awaiting Visa Duration";
    case "upcoming": return "Upcoming";
    case "due_today": return "Due Today";
    case "overdue": return `Overdue by ${plural(Math.max(days.overdueDays ?? 0, 1), "day")}`;
    case "completed_on_time": return "Completed On Time";
    case "completed_late": return `Completed ${plural(Math.max(days.delayDays ?? 0, 1), "day")} late`;
  }
}

export type TimelineTone = "neutral" | "info" | "warning" | "danger" | "success";
export const TIMELINE_STATUS_TONE: Record<TimelineStatus, TimelineTone> = {
  not_applicable: "neutral", not_started: "neutral", awaiting_input: "info", upcoming: "info", due_today: "warning",
  overdue: "danger", completed_on_time: "success", completed_late: "warning",
};
export const isCompletedStatus = (s: TimelineStatus) => s === "completed_on_time" || s === "completed_late";
export const isOpenDeadline = (s: TimelineStatus) => s === "upcoming" || s === "due_today" || s === "overdue";

/**
 * Parity matrix with the database (supabase/tests 048: `fn_timeline_status / overdue_days matrix`). Each case is
 * [applicable, activated, due, completed]; today = TIMELINE_PARITY_TODAY. Joined as `status:overdue_days`.
 */
export const TIMELINE_PARITY_TODAY = "2027-03-10";
export const TIMELINE_PARITY_CASES: readonly [boolean, boolean, string | null, string | null][] = [
  [false, true, "2027-03-10", null], [true, false, null, null], [true, true, null, null], [true, true, "2027-03-11", null],
  [true, true, "2027-03-10", null], [true, true, "2027-03-09", null], [true, true, "2027-03-08", null],
  [true, true, "2027-03-10", "2027-03-10"], [true, true, "2027-03-10", "2027-03-12"], [true, true, "2027-03-10", "2027-03-01"],
  [true, true, null, "2027-03-05"],
];
export const TIMELINE_STATUS_PARITY =
  "not_applicable:0,not_started:0,awaiting_input:0,upcoming:0,due_today:0,overdue:1,overdue:2,completed_on_time:0,completed_late:0,completed_on_time:0,completed_on_time:0";

// ---------------------------------------------------------------- rows (get_student_timeline / v_student_timeline_steps)

export type TimelineRuleKind = "step" | "stage_window";
export type TimelineCompletionSource = "payment" | "dms_step" | "stage";

/** One v_student_timeline_steps row (status / overdue_days computed by the database against today in IST). */
export type TimelineStepRow = {
  id: string;
  student_id: string;
  layout: string;
  rule_code: string;
  rule_kind: TimelineRuleKind;
  stage_number: number;
  step_order: number | null;
  eval_order: number;
  title: string;
  step_code: string | null;
  step_item_id: string | null;
  is_applicable: boolean;
  activated_at: string | null;
  trigger_at: string | null;
  trigger_date_ist: string | null;
  offset_days: number | null;
  due_date_ist: string | null;
  completed_at: string | null;
  completed_date_ist: string | null;
  delay_days: number | null;
  completion_ref: Record<string, unknown>;
  visa_processing_days: VisaProcessingDays | null;
  visa_processing_set_at: string | null;
  visa_processing_set_by: string | null;
  anchor_rule_code: string | null;
  offset_source: "fixed" | "anchor_visa_processing_days";
  captures_visa_duration: boolean;
  completion_source: TimelineCompletionSource;
  status: TimelineStatus;
  overdue_days: number;
  today_ist: string;
  updated_at: string;
};

export type TimelineReminder = {
  id: string;
  student_id: string;
  reminder_type: string;
  rule_code: string | null;
  dedupe_key: string;
  title: string;
  message: string;
  is_persistent_modal: boolean;
  triggered_at: string;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  resolved_at: string | null;
  metadata: Record<string, unknown>;
  updated_at: string;
};

export type TimelineEvent = {
  id: number;
  student_id: string;
  rule_code: string | null;
  event_type: TimelineEventType;
  actor_id: string | null;
  metadata: Record<string, unknown>;
  dedupe_key: string | null;
  created_at: string;
};

/** get_student_timeline(p_student). */
export type TimelineSnapshot = {
  student_id: string;
  layout: string | null;
  configured: boolean;
  today: string;
  steps: TimelineStepRow[];
  reminders: TimelineReminder[];
  events: TimelineEvent[];
};

export const isActiveReminder = (r: Pick<TimelineReminder, "acknowledged_at" | "resolved_at">) => !r.acknowledged_at && !r.resolved_at;

// ---------------------------------------------------------------- derived views

export type TimelineStepView = {
  ruleCode: string;
  kind: TimelineRuleKind;
  stepOrder: number | null;
  stageNumber: number;
  title: string;
  stepCode: string | null;
  /** The checklist step (student_dms_items root) this rule follows, for opening its Stages drawer. */
  stepItemId: string | null;
  status: TimelineStatus;
  label: string;
  tone: TimelineTone;
  dueDate: string | null;
  triggerDate: string | null;
  completedAt: string | null;
  completedDate: string | null;
  overdueDays: number;
  delayDays: number | null;
  visaProcessingDays: VisaProcessingDays | null;
  capturesVisaDuration: boolean;
};

/** Re-evaluates a row against `today` (the database already did for its own today; this keeps the UI exact past midnight). */
export function evaluateStep(row: TimelineStepRow, today: string = row.today_ist): TimelineStepView {
  const status = timelineStatus({
    applicable: row.is_applicable, activated: row.activated_at !== null, dueDate: row.due_date_ist, completedDate: row.completed_date_ist, today,
  });
  const over = row.is_applicable ? overdueDays(row.due_date_ist, row.completed_date_ist, today) : 0;
  const delay = row.completed_date_ist ? (row.delay_days ?? delayDays(row.completed_date_ist, row.due_date_ist)) : null;
  return {
    ruleCode: row.rule_code, kind: row.rule_kind, stepOrder: row.step_order, stageNumber: row.stage_number, title: row.title, stepCode: row.step_code, stepItemId: row.step_item_id,
    status, label: timelineStatusLabel(status, { overdueDays: over, delayDays: delay }), tone: TIMELINE_STATUS_TONE[status],
    dueDate: row.due_date_ist, triggerDate: row.trigger_date_ist, completedAt: row.completed_at, completedDate: row.completed_date_ist,
    overdueDays: over, delayDays: delay, visaProcessingDays: row.visa_processing_days, capturesVisaDuration: row.captures_visa_duration,
  };
}

export type TimelineStageGroup = {
  stageNumber: number;
  /** The stage's overall target window (Georgia Stage 1: 9 days from the Initial Payment), when configured. */
  window: TimelineStepView | null;
  steps: TimelineStepView[];
};

/** Rows → stages in workflow order (steps by step_order; a stage_window row becomes the stage's `window`). */
export function groupTimelineByStage(rows: readonly TimelineStepRow[], today?: string): TimelineStageGroup[] {
  const byStage = new Map<number, TimelineStageGroup>();
  for (const row of [...rows].sort((a, b) => a.eval_order - b.eval_order)) {
    const group = byStage.get(row.stage_number) ?? { stageNumber: row.stage_number, window: null, steps: [] };
    const view = evaluateStep(row, today);
    if (row.rule_kind === "stage_window") group.window = view;
    else group.steps.push(view);
    byStage.set(row.stage_number, group);
  }
  return [...byStage.values()].sort((a, b) => a.stageNumber - b.stageNumber);
}

export type TimelineSummary = {
  total: number;
  applicable: number;
  completed: number;
  completedOnTime: number;
  completedLate: number;
  overdue: number;
  dueToday: number;
  upcoming: number;
  notStarted: number;
  awaitingInput: number;
  /** Sum of the preserved delays of every completed step. */
  totalDelayDays: number;
  /** The open deadline that needs attention first (overdue → due today → upcoming, earliest due date). */
  next: TimelineStepView | null;
};

/** Counts over the numbered steps only (stage windows are reported on their stage). */
export function timelineSummary(rows: readonly TimelineStepRow[], today?: string): TimelineSummary {
  const steps = rows.filter((r) => r.rule_kind === "step").map((r) => evaluateStep(r, today));
  const count = (s: TimelineStatus) => steps.filter((v) => v.status === s).length;
  const rank: Partial<Record<TimelineStatus, number>> = { overdue: 0, due_today: 1, upcoming: 2 };
  const next = steps.filter((v) => isOpenDeadline(v.status))
    .sort((a, b) => (rank[a.status]! - rank[b.status]!) || (a.dueDate ?? "").localeCompare(b.dueDate ?? "") || (a.stepOrder ?? 0) - (b.stepOrder ?? 0))[0] ?? null;
  return {
    total: steps.length,
    applicable: steps.filter((v) => v.status !== "not_applicable").length,
    completed: count("completed_on_time") + count("completed_late"),
    completedOnTime: count("completed_on_time"),
    completedLate: count("completed_late"),
    overdue: count("overdue"),
    dueToday: count("due_today"),
    upcoming: count("upcoming"),
    notStarted: count("not_started"),
    awaitingInput: count("awaiting_input"),
    totalDelayDays: steps.reduce((sum, v) => sum + (v.delayDays ?? 0), 0),
    next,
  };
}

export type StageDeadlineBadge = { label: string; tone: TimelineTone; status: TimelineStatus; dueDate: string | null };

/**
 * Lightweight checklist-step badges for the Stages tab: DMS step code (student_dms_items.step_code) → badge. Steps not
 * started or not applicable get none, so the Stages tab never shows a false deadline.
 */
export function stageDeadlineBadges(rows: readonly TimelineStepRow[], today?: string): Record<string, StageDeadlineBadge> {
  const out: Record<string, StageDeadlineBadge> = {};
  for (const row of rows) {
    if (row.rule_kind !== "step" || !row.step_code) continue;
    const v = evaluateStep(row, today);
    if (v.status === "not_started" || v.status === "not_applicable") continue;
    out[row.step_code] = { label: v.label, tone: v.tone, status: v.status, dueDate: v.dueDate };
  }
  return out;
}

// ---------------------------------------------------------------- display helpers (Timeline tab, Stages, Visa Duration)

/** "2027-03-10" or an ISO timestamp → "10/03/2027" (a timestamp is read as its IST calendar day). */
export function ddmmyyyy(value: string | null | undefined): string {
  if (!value) return "—";
  const day = ISO_DAY.test(value.slice(0, 10)) && value.length === 10 ? value : istDate(value);
  return `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
}

/** Relative hint for a due date: "Due Today" · "In 3 days" · "Overdue by 2 days" (null without a date). */
export function relativeDueLabel(dueDate: string | null, today: string): string | null {
  if (!dueDate) return null;
  const diff = daysBetween(today, dueDate);
  if (diff === 0) return "Due Today";
  return diff > 0 ? `In ${plural(diff, "day")}` : `Overdue by ${plural(-diff, "day")}`;
}

export type TimelineOverall = { key: "not_started" | "on_track" | "due_today" | "overdue" | "completed"; label: string; tone: TimelineTone };

/** One status for the whole timeline: Completed › Overdue › Due Today › On Track; Not Started before the first trigger. */
export function timelineOverallStatus(summary: Pick<TimelineSummary, "applicable" | "completed" | "overdue" | "dueToday" | "notStarted">): TimelineOverall {
  if (summary.applicable > 0 && summary.completed >= summary.applicable) return { key: "completed", label: "Completed", tone: "success" };
  if (summary.overdue > 0) return { key: "overdue", label: "Overdue", tone: "danger" };
  if (summary.dueToday > 0) return { key: "due_today", label: "Due Today", tone: "warning" };
  if (summary.applicable === 0 || summary.notStarted >= summary.applicable) return { key: "not_started", label: "Not Started", tone: "neutral" };
  return { key: "on_track", label: "On Track", tone: "success" };
}

/** The step being worked on: first started-but-open step in workflow order, else the first not started (null when all done). */
export function currentTimelineStep(steps: readonly TimelineStepView[]): TimelineStepView | null {
  const ordered = steps.filter((s) => s.kind === "step").sort((a, b) => (a.stepOrder ?? 0) - (b.stepOrder ?? 0));
  return ordered.find((s) => isOpenDeadline(s.status) || s.status === "awaiting_input") ?? ordered.find((s) => s.status === "not_started") ?? null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Short, factual detail for one audit event (dates DD/MM/YYYY); "" when the label says it all. */
export function describeTimelineEvent(event: Pick<TimelineEvent, "event_type" | "metadata">): string {
  const m = event.metadata ?? {};
  switch (event.event_type) {
    case "step_activated": return str(m.trigger_date) ? `Started ${ddmmyyyy(str(m.trigger_date))}` : "";
    case "deadline_calculated": return str(m.due_date) ? `Due ${ddmmyyyy(str(m.due_date))}` : "";
    case "deadline_recalculated": return `${ddmmyyyy(str(m.previous_due_date))} → ${ddmmyyyy(str(m.new_due_date))}`;
    case "task_marked_overdue": {
      const days = num(m.overdue_days);
      return days ? `Overdue by ${plural(days, "day")}${str(m.due_date) ? ` · due ${ddmmyyyy(str(m.due_date))}` : ""}` : "";
    }
    case "step_completed": return str(m.completed_at) ? `Completed ${ddmmyyyy(str(m.completed_at))}${str(m.due_date) ? ` · due ${ddmmyyyy(str(m.due_date))}` : ""}` : "";
    case "step_completed_late": {
      const days = num(m.delay_days);
      return `${str(m.completed_at) ? `Completed ${ddmmyyyy(str(m.completed_at))}` : "Completed"}${days ? ` · ${plural(days, "day")} late` : ""}`;
    }
    case "completion_corrected": return `${ddmmyyyy(str(m.previous_completed_at))} → ${ddmmyyyy(str(m.new_completed_at))}`;
    case "step_reopened": return m.reason === "not_applicable" ? "No longer applicable" : "Source record changed";
    case "visa_duration_selected": {
      const prev = num(m.previous_days);
      const next = num(m.new_days);
      return next ? (prev ? `${prev} Days → ${next} Days` : `${next} Days`) : "";
    }
    case "payment_logged": return str(m.paid_at) ? `Paid ${ddmmyyyy(str(m.paid_at))}` : "";
    case "document_received": return str(m.received_at) ? `Received ${ddmmyyyy(str(m.received_at))}` : "";
    case "timeline_backfilled": {
      const steps = num(m.steps);
      return steps ? `${plural(steps, "step")} from existing records · ${num(m.completed) ?? 0} already completed` : "";
    }
    default: return "";
  }
}

// ---------------------------------------------------------------- view model (get_student_timeline → Process Timeline UI)

/** The Stage 1 nine-day window (048: STAGE_1_WINDOW), in the names the Process Timeline UI uses. */
export type StageOneWindow = {
  stage1DueDateIst: string | null;
  stage1CompletedAt: string | null;
  stage1DelayDays: number | null;
  view: TimelineStepView;
};

export type VisaDurationState = {
  ruleCode: string;
  /** The checklist step (Visa Application) the selector belongs to. */
  stepItemId: string | null;
  title: string;
  days: VisaProcessingDays | null;
  setAt: string | null;
  setBy: string | null;
  editable: boolean;
  /** The step whose deadline is Visa Application + duration (Visa Received). */
  dependent: TimelineStepView | null;
};

export type ProcessTimeline = {
  error: string | null;
  studentId: string;
  /** False for a workflow without timeline rules (e.g. russia_v1): show nothing, never a false deadline. */
  configured: boolean;
  layout: string | null;
  today: string;
  summary: TimelineSummary;
  stages: TimelineStageGroup[];
  stage1: StageOneWindow | null;
  /** Overall timeline status (On Track / Due Today / Overdue / Completed / Not Started). */
  overall: TimelineOverall;
  /** The step being worked on (first open step in workflow order). */
  current: TimelineStepView | null;
  /** Checklist step code → deadline badge for Stages (never for not-started / not-applicable steps). */
  badges: Record<string, StageDeadlineBadge>;
  /** The Visa Application row that stores the Visa Duration (captures_visa_duration), when the workflow has one. */
  visaDuration: VisaDurationState | null;
  reminders: {
    /** Persistent pop-ups to show until marked Done (e.g. Ministry Decree → Bank Statement). */
    persistent: TimelineReminder[];
    /** Every reminder that is neither Done nor resolved. */
    active: TimelineReminder[];
    all: TimelineReminder[];
  };
  /** Newest first, with a display label, the step title and a short factual detail. */
  history: (TimelineEvent & { label: string; stepTitle: string | null; detail: string })[];
};


/** Shapes get_student_timeline into the Process Timeline view model (pure: shared by the loader, the UI types and tests). */
export function buildProcessTimeline(snapshot: TimelineSnapshot, today: string = snapshot.today): ProcessTimeline {
  const stages = groupTimelineByStage(snapshot.steps, today);
  const windowRow = snapshot.steps.find((r) => r.rule_kind === "stage_window" && r.stage_number === 1) ?? null;
  const visaRow = snapshot.steps.find((r) => r.captures_visa_duration) ?? null;
  const dependentRow = visaRow ? snapshot.steps.find((r) => r.anchor_rule_code === visaRow.rule_code && r.offset_source === "anchor_visa_processing_days") ?? null : null;
  const titles = new Map(snapshot.steps.map((r) => [r.rule_code, r.title]));
  const summary = timelineSummary(snapshot.steps, today);
  return {
    error: null,
    studentId: snapshot.student_id,
    configured: snapshot.configured,
    layout: snapshot.layout,
    today,
    summary,
    stages,
    overall: timelineOverallStatus(summary),
    current: currentTimelineStep(stages.flatMap((g) => g.steps)),
    badges: snapshot.configured ? stageDeadlineBadges(snapshot.steps, today) : {},
    stage1: windowRow ? {
      stage1DueDateIst: windowRow.due_date_ist, stage1CompletedAt: windowRow.completed_at, stage1DelayDays: windowRow.delay_days,
      view: evaluateStep(windowRow, today),
    } : null,
    visaDuration: visaRow ? {
      ruleCode: visaRow.rule_code, stepItemId: visaRow.step_item_id, title: visaRow.title, days: visaRow.visa_processing_days,
      setAt: visaRow.visa_processing_set_at, setBy: visaRow.visa_processing_set_by, editable: visaRow.is_applicable,
      dependent: dependentRow ? evaluateStep(dependentRow, today) : null,
    } : null,
    reminders: {
      persistent: snapshot.reminders.filter((r) => r.is_persistent_modal && isActiveReminder(r)),
      active: snapshot.reminders.filter(isActiveReminder),
      all: snapshot.reminders,
    },
    history: snapshot.events.map((e) => ({
      ...e, label: TIMELINE_EVENT_LABELS[e.event_type] ?? e.event_type, stepTitle: e.rule_code ? titles.get(e.rule_code) ?? null : null,
      detail: describeTimelineEvent(e),
    })),
  };
}

