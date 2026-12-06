// Node unit checks (no DB) for the 048 Process Timeline model (src/lib/process-timeline-model.ts): IST calendar-day
// boundaries, status / overdue / delay maths (parity with fn_timeline_status, pinned in supabase/tests 048), labels,
// stage grouping + the Stage 1 window, summary counts, Stages-tab badges, and the realtime table registration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TIMELINE_PARITY_CASES, TIMELINE_PARITY_TODAY, TIMELINE_STATUS_PARITY, VISA_PROCESSING_DAYS, addDays, currentTimelineStep, daysBetween, ddmmyyyy,
  delayDays, describeTimelineEvent, evaluateStep, groupTimelineByStage, isVisaProcessingDays, istDate, istToday, overdueDays, relativeDueLabel,
  stageDeadlineBadges, timelineOverallStatus, timelineStatus, timelineStatusLabel, timelineSummary,
} from "../src/lib/process-timeline-model.ts";
import { buildProcessTimeline } from "../src/lib/process-timeline-model.ts";
import { CRM_REALTIME_TABLES, STUDENT_PROFILE_TABLES, TIMELINE_TABLES, VISA_TABLES, isRelevantChange } from "../src/lib/realtime-sync.ts";

// ---------------------------------------------------------------- IST calendar days
test("istDate: Asia/Kolkata calendar day (UTC+05:30), boundaries exact", () => {
  assert.equal(istDate("2027-03-09T18:29:59Z"), "2027-03-09");
  assert.equal(istDate("2027-03-09T18:30:00Z"), "2027-03-10", "18:30 UTC is midnight IST");
  assert.equal(istDate("2027-03-10T00:00:00+05:30"), "2027-03-10");
  assert.equal(istDate("2027-03-09T23:59:59+05:30"), "2027-03-09");
  assert.equal(istDate("2026-12-31T18:30:00Z"), "2027-01-01", "year rollover");
  assert.equal(istDate("2028-02-28T19:00:00Z"), "2028-02-29", "leap day");
  assert.equal(istDate("2027-03-10"), "2027-03-10", "a bare calendar day is kept as-is");
  assert.equal(istToday(new Date("2027-03-09T20:00:00Z")), "2027-03-10");
  assert.throws(() => istDate("not a date"));
});

test("calendar-day arithmetic", () => {
  assert.equal(daysBetween("2027-03-01", "2027-03-10"), 9);
  assert.equal(daysBetween("2027-03-10", "2027-03-01"), -9);
  assert.equal(daysBetween("2027-02-27", "2027-03-01"), 2, "February");
  assert.equal(daysBetween("2028-02-28", "2028-03-01"), 2, "leap year");
  assert.equal(addDays("2027-03-28", 7), "2027-04-04");
  assert.equal(addDays("2027-12-30", 10), "2028-01-09");
  // Georgia offsets from one Initial Payment date.
  const paid = istDate("2027-01-31T20:15:00Z"); // 01/02/2027 01:45 IST
  assert.equal(paid, "2027-02-01");
  assert.deepEqual([0, 7, 9].map((d) => addDays(paid, d)), ["2027-02-01", "2027-02-08", "2027-02-10"]);
});

// ---------------------------------------------------------------- status maths
test("status matrix ≡ fn_timeline_status / fn_timeline_overdue_days (parity string pinned in the DB suite)", () => {
  const got = TIMELINE_PARITY_CASES.map(([applicable, activated, due, done]) =>
    `${timelineStatus({ applicable, activated, dueDate: due, completedDate: done, today: TIMELINE_PARITY_TODAY })}:${overdueDays(due, done, TIMELINE_PARITY_TODAY)}`).join(",");
  assert.equal(got, TIMELINE_STATUS_PARITY);
  const db = readFileSync(new URL("../supabase/tests/workflow.test.mjs", import.meta.url), "utf8");
  assert.ok(db.includes(`'${TIMELINE_STATUS_PARITY}'`), "the DB suite pins the same matrix");
  assert.ok(db.includes(`'${TIMELINE_PARITY_TODAY}'::date`), "…against the same today");
});

test("Upcoming / Due Today / Overdue by N days / Completed On Time / Completed N days late", () => {
  const today = "2027-03-10";
  const st = (dueDate, completedDate = null) => timelineStatus({ activated: true, dueDate, completedDate, today });
  assert.equal(st("2027-03-11"), "upcoming");
  assert.equal(st("2027-03-10"), "due_today");
  assert.equal(st("2027-03-09"), "overdue");
  assert.equal(overdueDays("2027-03-09", null, today), 1);
  assert.equal(overdueDays("2027-03-08", null, today), 2);
  assert.equal(overdueDays("2027-03-08", "2027-03-09", today), 0, "completed steps are never overdue");
  assert.equal(st("2027-03-10", "2027-03-10"), "completed_on_time");
  assert.equal(st("2027-03-10", "2027-03-02"), "completed_on_time", "early = on time");
  assert.equal(st("2027-03-10", "2027-03-12"), "completed_late");
  assert.equal(delayDays("2027-03-12", "2027-03-10"), 2);
  assert.equal(delayDays("2027-03-10", "2027-03-10"), 0);
  assert.equal(delayDays("2027-03-01", "2027-03-10"), 0);
  assert.equal(delayDays(null, "2027-03-10"), null);
  assert.equal(timelineStatus({ activated: false, dueDate: null, completedDate: null, today }), "not_started");
  assert.equal(timelineStatus({ activated: true, dueDate: null, completedDate: null, today }), "awaiting_input", "Visa Received before a Visa Duration");
  assert.equal(timelineStatus({ applicable: false, activated: true, dueDate: "2027-03-01", completedDate: null, today }), "not_applicable");

  assert.equal(timelineStatusLabel("upcoming"), "Upcoming");
  assert.equal(timelineStatusLabel("due_today"), "Due Today");
  assert.equal(timelineStatusLabel("overdue", { overdueDays: 1 }), "Overdue by 1 day");
  assert.equal(timelineStatusLabel("overdue", { overdueDays: 2 }), "Overdue by 2 days");
  assert.equal(timelineStatusLabel("completed_on_time", { delayDays: 0 }), "Completed On Time");
  assert.equal(timelineStatusLabel("completed_late", { delayDays: 1 }), "Completed 1 day late");
  assert.equal(timelineStatusLabel("completed_late", { delayDays: 2 }), "Completed 2 days late");
  assert.equal(timelineStatusLabel("awaiting_input"), "Awaiting Visa Duration");
  assert.equal(timelineStatusLabel("not_started"), "Not Started");
});

test("Visa Duration is 10, 15 or 30 days", () => {
  assert.deepEqual([...VISA_PROCESSING_DAYS], [10, 15, 30]);
  assert.ok(isVisaProcessingDays(15));
  assert.ok(!isVisaProcessingDays(12));
  assert.ok(!isVisaProcessingDays("15"));
});

// ---------------------------------------------------------------- rows → views
const row = (over) => ({
  id: crypto.randomUUID(), student_id: "s", layout: "georgia_v2", rule_kind: "step", stage_number: 1, step_order: 1, eval_order: 10, title: "Step",
  step_code: "X", step_item_id: null, is_applicable: true, activated_at: null, trigger_at: null, trigger_date_ist: null, offset_days: 0,
  due_date_ist: null, completed_at: null, completed_date_ist: null, delay_days: null, completion_ref: {}, visa_processing_days: null,
  visa_processing_set_at: null, visa_processing_set_by: null, anchor_rule_code: null, offset_source: "fixed", captures_visa_duration: false,
  completion_source: "dms_step", status: "not_started", overdue_days: 0, today_ist: "2027-03-10", updated_at: "", ...over,
});
const ACT = "2027-03-01T05:00:00Z";
const ROWS = [
  row({ rule_code: "INITIAL_PAYMENT", step_code: "INITIAL_PAYMENT", eval_order: 10, step_order: 1, completion_source: "payment", activated_at: ACT,
    due_date_ist: "2027-03-01", completed_at: ACT, completed_date_ist: "2027-03-01", delay_days: 0 }),
  row({ rule_code: "DOCUMENT_COLLECTION", step_code: "DOCUMENT_COLLECTION", eval_order: 20, step_order: 2, activated_at: ACT, due_date_ist: "2027-03-01" }),
  row({ rule_code: "APPLICATION_SUBMISSION", step_code: "APPLICATION_SUBMISSION", eval_order: 30, step_order: 3, activated_at: ACT, due_date_ist: "2027-03-01",
    completed_at: "2027-03-03T06:00:00Z", completed_date_ist: "2027-03-03", delay_days: 2 }),
  row({ rule_code: "TEST_SCHEDULE", step_code: "TEST_SCHEDULE", eval_order: 40, step_order: 4, activated_at: ACT, due_date_ist: "2027-03-08" }),
  row({ rule_code: "DEMAND_NOTE", step_code: "DEMAND_NOTE", eval_order: 50, step_order: 5, activated_at: ACT, due_date_ist: "2027-03-10" }),
  row({ rule_code: "STAGE_1_WINDOW", rule_kind: "stage_window", step_code: null, step_order: null, eval_order: 55, completion_source: "stage",
    activated_at: ACT, due_date_ist: "2027-03-10" }),
  row({ rule_code: "FIRST_INSTALMENT", step_code: "PAYMENT_PROCESSING", stage_number: 2, eval_order: 60, step_order: 6 }),
  row({ rule_code: "EQE_APPLICATION", step_code: "EQE_APPLICATION", stage_number: 3, eval_order: 70, step_order: 7, is_applicable: false }),
  row({ rule_code: "VISA_RECEIVED", step_code: "VISA_RECEIVED", stage_number: 5, eval_order: 140, step_order: 14, activated_at: ACT }),
];

test("evaluateStep re-evaluates against today (exact past midnight) and keeps the stored delay", () => {
  const dc = evaluateStep(ROWS[1], "2027-03-10");
  assert.equal(dc.status, "overdue"); assert.equal(dc.overdueDays, 9); assert.equal(dc.label, "Overdue by 9 days");
  assert.equal(evaluateStep(ROWS[1], "2027-03-11").overdueDays, 10, "tomorrow counts one more day without any write");
  const as = evaluateStep(ROWS[2]);
  assert.equal(as.status, "completed_late"); assert.equal(as.delayDays, 2); assert.equal(as.label, "Completed 2 days late");
  assert.equal(evaluateStep(ROWS[2], "2030-01-01").delayDays, 2, "a delay is preserved permanently");
  assert.equal(evaluateStep(ROWS[8]).label, "Awaiting Visa Duration");
  assert.equal(evaluateStep(ROWS[7]).status, "not_applicable");
});

test("groupTimelineByStage: workflow order, Stage 1 nine-day window separate from its steps", () => {
  const stages = groupTimelineByStage(ROWS, "2027-03-10");
  assert.deepEqual(stages.map((s) => s.stageNumber), [1, 2, 3, 5]);
  assert.deepEqual(stages[0].steps.map((s) => s.stepOrder), [1, 2, 3, 4, 5]);
  assert.equal(stages[0].window.ruleCode, "STAGE_1_WINDOW");
  assert.equal(stages[0].window.status, "due_today");
  assert.equal(stages[1].window, null);
});

test("timelineSummary counts numbered steps only and picks the most urgent open deadline", () => {
  const s = timelineSummary(ROWS, "2027-03-10");
  assert.equal(s.total, 8);
  assert.equal(s.applicable, 7);
  assert.equal(s.completed, 2); assert.equal(s.completedOnTime, 1); assert.equal(s.completedLate, 1);
  assert.equal(s.overdue, 2); assert.equal(s.dueToday, 1); assert.equal(s.notStarted, 1); assert.equal(s.awaitingInput, 1);
  assert.equal(s.totalDelayDays, 2);
  assert.equal(s.next.ruleCode, "DOCUMENT_COLLECTION", "overdue first, earliest due date first");
});

test("stageDeadlineBadges: by checklist step code, never for not-started / not-applicable steps", () => {
  const b = stageDeadlineBadges(ROWS, "2027-03-10");
  assert.deepEqual(Object.keys(b).sort(), ["APPLICATION_SUBMISSION", "DEMAND_NOTE", "DOCUMENT_COLLECTION", "INITIAL_PAYMENT", "TEST_SCHEDULE", "VISA_RECEIVED"]);
  assert.deepEqual(b.DEMAND_NOTE, { label: "Due Today", tone: "warning", status: "due_today", dueDate: "2027-03-10" });
  assert.equal(b.TEST_SCHEDULE.label, "Overdue by 2 days");
  assert.equal(b.PAYMENT_PROCESSING, undefined);
  assert.equal(b.EQE_APPLICATION, undefined);
});

// ---------------------------------------------------------------- realtime registration
test("timeline tables are published by 048 and part of the Student Profile subscription", () => {
  const sql = readFileSync(new URL("../supabase/migrations/048_process_timeline.sql", import.meta.url), "utf8");
  const list = /foreach t in array array\[([^\]]+)\]/.exec(sql)?.[1];
  assert.deepEqual([...TIMELINE_TABLES].sort(), list.split(",").map((s) => s.trim().replace(/'/g, "")).sort());
  for (const t of TIMELINE_TABLES) {
    assert.ok(CRM_REALTIME_TABLES.includes(t), t);
    assert.ok(STUDENT_PROFILE_TABLES.includes(t), t);
    assert.ok(!VISA_TABLES.includes(t), "Visa Management does not refetch on timeline traffic");
  }
  const A = "11111111-1111-4111-8111-111111111111";
  assert.equal(isRelevantChange({ studentId: A, tables: ["student_timeline_reminders"], origin: "realtime" }, { studentId: A, tables: STUDENT_PROFILE_TABLES }), true);
  assert.equal(isRelevantChange({ studentId: "other", tables: ["student_timeline_steps"], origin: "realtime" }, { studentId: A, tables: STUDENT_PROFILE_TABLES }), false);
});

// ---------------------------------------------------------------- UI helpers (Timeline tab, Stages, Visa Duration)
test("ddmmyyyy: calendar days reordered as-is, timestamps read as their IST day", () => {
  assert.equal(ddmmyyyy("2027-03-10"), "10/03/2027");
  assert.equal(ddmmyyyy("2027-03-09T18:30:00Z"), "10/03/2027", "midnight IST");
  assert.equal(ddmmyyyy("2027-03-09T18:29:59Z"), "09/03/2027");
  assert.equal(ddmmyyyy(null), "—");
});

test("relativeDueLabel: Due Today · In N days · Overdue by N days", () => {
  assert.equal(relativeDueLabel("2027-03-10", "2027-03-10"), "Due Today");
  assert.equal(relativeDueLabel("2027-03-11", "2027-03-10"), "In 1 day");
  assert.equal(relativeDueLabel("2027-03-13", "2027-03-10"), "In 3 days");
  assert.equal(relativeDueLabel("2027-03-09", "2027-03-10"), "Overdue by 1 day");
  assert.equal(relativeDueLabel("2027-03-08", "2027-03-10"), "Overdue by 2 days");
  assert.equal(relativeDueLabel(null, "2027-03-10"), null);
});

test("timelineOverallStatus: Completed › Overdue › Due Today › On Track; Not Started before the trigger", () => {
  const base = { applicable: 15, completed: 3, overdue: 0, dueToday: 0, notStarted: 10 };
  assert.deepEqual(timelineOverallStatus(base), { key: "on_track", label: "On Track", tone: "success" });
  assert.equal(timelineOverallStatus({ ...base, dueToday: 1 }).label, "Due Today");
  assert.equal(timelineOverallStatus({ ...base, dueToday: 1, overdue: 2 }).label, "Overdue");
  assert.equal(timelineOverallStatus({ ...base, completed: 15, notStarted: 0 }).label, "Completed");
  assert.equal(timelineOverallStatus({ ...base, completed: 0, notStarted: 15 }).label, "Not Started");
  assert.equal(timelineOverallStatus({ applicable: 0, completed: 0, overdue: 0, dueToday: 0, notStarted: 0 }).label, "Not Started");
});

test("currentTimelineStep: first open step in workflow order (not the most urgent), else the first not started", () => {
  const steps = groupTimelineByStage(ROWS, "2027-03-10").flatMap((g) => g.steps);
  assert.equal(currentTimelineStep(steps).ruleCode, "DOCUMENT_COLLECTION");
  const done = steps.map((v) => (v.stageNumber === 1 ? { ...v, status: "completed_on_time" } : v));
  assert.equal(currentTimelineStep(done).ruleCode, "VISA_RECEIVED", "awaiting a Visa Duration counts as open");
  assert.equal(currentTimelineStep(done.filter((v) => v.ruleCode !== "VISA_RECEIVED")).ruleCode, "FIRST_INSTALMENT");
  assert.equal(currentTimelineStep([]), null);
});

test("describeTimelineEvent: factual details in DD/MM/YYYY", () => {
  const d = (event_type, metadata) => describeTimelineEvent({ event_type, metadata });
  assert.equal(d("deadline_recalculated", { previous_due_date: "2027-03-01", new_due_date: "2027-03-05" }), "01/03/2027 → 05/03/2027");
  assert.equal(d("deadline_calculated", { due_date: "2027-03-08" }), "Due 08/03/2027");
  assert.equal(d("task_marked_overdue", { due_date: "2027-03-08", overdue_days: 2 }), "Overdue by 2 days · due 08/03/2027");
  assert.equal(d("step_completed_late", { completed_at: "2027-03-12T05:00:00Z", delay_days: 2 }), "Completed 12/03/2027 · 2 days late");
  assert.equal(d("visa_duration_selected", { previous_days: null, new_days: 15 }), "15 Days");
  assert.equal(d("visa_duration_selected", { previous_days: 15, new_days: 30 }), "15 Days → 30 Days");
  assert.equal(d("step_reopened", { reason: "source_record_changed" }), "Source record changed");
  assert.equal(d("reminder_generated", {}), "");
});

test("buildProcessTimeline: overall + current + badges + Visa Duration with its dependent deadline + labelled history", () => {
  const visa = row({ rule_code: "VISA_APPLICATION", step_code: "VISA_APPLICATION", step_item_id: "item-va", stage_number: 4, eval_order: 130, step_order: 13,
    captures_visa_duration: true, visa_processing_days: 15, activated_at: ACT, due_date_ist: "2027-03-02", completed_at: "2027-03-02T05:00:00Z",
    completed_date_ist: "2027-03-02", delay_days: 0 });
  const received = { ...ROWS[8], anchor_rule_code: "VISA_APPLICATION", offset_source: "anchor_visa_processing_days", due_date_ist: "2027-03-17" };
  const snapshot = {
    student_id: "s", layout: "georgia_v2", configured: true, today: "2027-03-10",
    steps: [...ROWS.slice(0, 8), visa, received],
    reminders: [{ id: "r1", student_id: "s", reminder_type: "ministry_decree_bank_statement", rule_code: "MINISTRY_DECREE", dedupe_key: "MINISTRY_DECREE",
      title: "Ministry Decree Received", message: "…", is_persistent_modal: true, triggered_at: ACT, acknowledged_at: null, acknowledged_by: null,
      resolved_at: null, metadata: {}, updated_at: ACT }],
    events: [{ id: 2, student_id: "s", rule_code: "TEST_SCHEDULE", event_type: "deadline_recalculated", actor_id: null,
      metadata: { previous_due_date: "2027-03-08", new_due_date: "2027-03-09" }, dedupe_key: null, created_at: ACT }],
  };
  const t = buildProcessTimeline(snapshot, "2027-03-10");
  assert.equal(t.overall.label, "Overdue");
  assert.equal(t.current.ruleCode, "DOCUMENT_COLLECTION");
  assert.equal(t.badges.DOCUMENT_COLLECTION.label, "Overdue by 9 days");
  assert.equal(t.visaDuration.stepItemId, "item-va");
  assert.equal(t.visaDuration.days, 15);
  assert.equal(t.visaDuration.dependent.ruleCode, "VISA_RECEIVED");
  assert.equal(t.visaDuration.dependent.dueDate, "2027-03-17");
  assert.equal(t.visaDuration.dependent.label, "Upcoming");
  assert.deepEqual(t.reminders.persistent.map((r) => r.title), ["Ministry Decree Received"]);
  assert.equal(t.history[0].label, "Deadline recalculated");
  assert.equal(t.history[0].stepTitle, "Step");
  assert.equal(t.history[0].detail, "08/03/2027 → 09/03/2027");
  const ru = buildProcessTimeline({ ...snapshot, layout: "russia_v1", configured: false, steps: [], reminders: [], events: [] }, "2027-03-10");
  assert.deepEqual([ru.stages.length, Object.keys(ru.badges).length, ru.reminders.persistent.length, ru.visaDuration], [0, 0, 0, null],
    "Russia: zero steps, zero badges, zero reminders");
});
