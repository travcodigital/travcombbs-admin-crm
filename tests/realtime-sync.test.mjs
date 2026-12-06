// Node unit checks (no DB, no browser) for CRM real-time synchronisation (src/lib/realtime-sync.ts): change parsing,
// student scoping / table filtering, and the debounce + coalesce + pause rules that stop refresh storms.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  changeFromPostgres, createRefreshCoalescer, CRM_REALTIME_TABLES, CRM_SYNC_MESSAGE, DOCUMENT_TABLES, FINANCE_TABLES, isRelevantChange,
  parsePeerChange, PAYMENT_TABLES, realtimeFilter, STUDENT_PROFILE_TABLES, VISA_TABLES,
} from "../src/lib/realtime-sync.ts";
import { readFileSync } from "node:fs";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

// ---------------------------------------------------------------- tables
test("published tables match migrations 047 §E + 048 §F + 049 §C exactly", () => {
  const published = ["047_workflow_sync_and_visa_config.sql", "048_process_timeline.sql"].flatMap((file) => {
    const sql = readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), "utf8");
    const list = /foreach t in array array\[([^\]]+)\]/.exec(sql)?.[1];
    assert.ok(list, `publication list found in ${file}`);
    return list.split(",").map((s) => s.trim().replace(/'/g, ""));
  });
  const sql049 = readFileSync(new URL("../supabase/migrations/049_parent_identity_ocr.sql", import.meta.url), "utf8");
  const added049 = [...sql049.matchAll(/alter publication supabase_realtime add table public\.(\w+)/g)].map((m) => m[1]);
  assert.deepEqual(added049, ["student_parent_doc_extractions"]);
  published.push(...added049);
  assert.deepEqual([...CRM_REALTIME_TABLES].sort(), published.sort());
  for (const t of [...STUDENT_PROFILE_TABLES, ...VISA_TABLES, ...FINANCE_TABLES, ...DOCUMENT_TABLES, ...PAYMENT_TABLES]) assert.ok(CRM_REALTIME_TABLES.includes(t), t);
});

// ---------------------------------------------------------------- parsing
test("changeFromPostgres reads student_id from the new row, falling back to the old row", () => {
  assert.deepEqual(changeFromPostgres({ table: "student_dms_files", new: { id: "f", student_id: A }, old: {} }),
    { studentId: A, tables: ["student_dms_files"], origin: "realtime" });
  assert.equal(changeFromPostgres({ table: "payment_transactions", new: {}, old: { id: "p", student_id: B } }).studentId, B);
  // A DELETE under RLS carries only the primary key: no student.
  assert.equal(changeFromPostgres({ table: "payment_transactions", new: {}, old: { id: "p" } }).studentId, null);
  assert.deepEqual(changeFromPostgres({ table: "activity_logs", new: { student_id: A } }).tables, [], "unpublished tables are ignored");
});

test("parsePeerChange accepts only well-formed BroadcastChannel messages", () => {
  assert.deepEqual(parsePeerChange({ type: CRM_SYNC_MESSAGE, studentId: A, tables: ["student_fees", "nope"] }),
    { studentId: A, tables: ["student_fees"], origin: "peer" });
  assert.equal(parsePeerChange({ type: CRM_SYNC_MESSAGE, studentId: A, tables: ["nope"] }), null);
  assert.equal(parsePeerChange({ type: "other", tables: ["student_fees"] }), null);
  assert.equal(parsePeerChange(null), null);
  assert.equal(parsePeerChange("crm-change"), null);
  assert.equal(parsePeerChange({ type: CRM_SYNC_MESSAGE, studentId: 42, tables: ["student_fees"] }).studentId, null);
});

// ---------------------------------------------------------------- scoping
test("Student Profile scope: only that student's changes, never another student's or an unnamed one", () => {
  const scope = { studentId: A, tables: STUDENT_PROFILE_TABLES };
  assert.equal(isRelevantChange({ studentId: A, tables: ["student_dms_files"], origin: "realtime" }, scope), true);
  assert.equal(isRelevantChange({ studentId: B, tables: ["student_dms_files"], origin: "realtime" }, scope), false);
  assert.equal(isRelevantChange({ studentId: null, tables: ["payment_transactions"], origin: "realtime" }, scope), false);
  assert.equal(isRelevantChange({ studentId: A, tables: ["payment_transactions"], origin: "peer" }, scope), true);
  assert.equal(isRelevantChange({ studentId: B, tables: ["payment_transactions"], origin: "peer" }, scope), false);
});

test("cross-student pages: every student, but only their tables", () => {
  const finance = { tables: FINANCE_TABLES };
  assert.equal(isRelevantChange({ studentId: B, tables: ["payment_transactions"], origin: "realtime" }, finance), true);
  assert.equal(isRelevantChange({ studentId: null, tables: ["student_fees"], origin: "realtime" }, finance), true, "a DELETE still refreshes the ledger");
  assert.equal(isRelevantChange({ studentId: A, tables: DOCUMENT_TABLES, origin: "local" }, finance), false, "plain document uploads never re-fetch Finance");
  assert.equal(isRelevantChange({ studentId: A, tables: PAYMENT_TABLES, origin: "local" }, finance), true, "payment files do");
  assert.equal(isRelevantChange({ studentId: A, tables: ["student_visa_records"], origin: "realtime" }, { tables: VISA_TABLES }), true);
});

test("a local change already refreshed by its Server Action does not refresh the same tab again", () => {
  const scope = { studentId: A, tables: STUDENT_PROFILE_TABLES };
  assert.equal(isRelevantChange({ studentId: A, tables: PAYMENT_TABLES, origin: "local", refreshed: true }, scope), false);
  assert.equal(isRelevantChange({ studentId: A, tables: PAYMENT_TABLES, origin: "local" }, scope), true);
  // Other tabs receive it as a peer change (no `refreshed` flag) and do refresh.
  assert.equal(isRelevantChange(parsePeerChange({ type: CRM_SYNC_MESSAGE, studentId: A, tables: PAYMENT_TABLES }), scope), true);
});

test("realtimeFilter subscribes server-side filtered for a student and unfiltered otherwise", () => {
  assert.equal(realtimeFilter({ studentId: A }), `student_id=eq.${A}`);
  assert.equal(realtimeFilter({}), undefined);
  assert.equal(realtimeFilter({ studentId: null }), undefined);
});

// ---------------------------------------------------------------- coalescer (fake clock)
function fakeTimers() {
  let now = 0, seq = 0;
  const queue = new Map();
  return {
    timers: {
      setTimeout: (fn, ms) => { const id = ++seq; queue.set(id, { at: now + ms, fn }); return id; },
      clearTimeout: (id) => { queue.delete(id); },
      now: () => now,
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...queue.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        queue.delete(next[0]);
        now = next[1].at;
        next[1].fn();
        await Promise.resolve(); await Promise.resolve();
      }
      now = end;
      await Promise.resolve(); await Promise.resolve();
    },
  };
}

test("a burst of changes becomes one refresh after the debounce", async () => {
  const clock = fakeTimers();
  let runs = 0;
  const c = createRefreshCoalescer({ delayMs: 300, maxWaitMs: 1500, run: () => { runs++; }, timers: clock.timers });
  for (let i = 0; i < 10; i++) { c.trigger(); await clock.advance(50); }
  assert.equal(runs, 0, "still inside the debounce window");
  await clock.advance(300);
  assert.equal(runs, 1);
  await clock.advance(5000);
  assert.equal(runs, 1, "no trailing refresh without new changes");
});

test("a steady stream still refreshes by maxWait", async () => {
  const clock = fakeTimers();
  let runs = 0;
  const c = createRefreshCoalescer({ delayMs: 300, maxWaitMs: 1000, run: () => { runs++; }, timers: clock.timers });
  for (let i = 0; i < 12; i++) { c.trigger(); await clock.advance(200); }
  assert.ok(runs >= 2, `refreshed during the stream (${runs})`);
});

test("changes during an in-flight refresh coalesce into exactly one follow-up", async () => {
  const clock = fakeTimers();
  let runs = 0, finish;
  const c = createRefreshCoalescer({ delayMs: 300, run: () => { runs++; return new Promise((r) => { finish = r; }); }, timers: clock.timers });
  c.trigger();
  await clock.advance(300);
  assert.equal(runs, 1);
  assert.equal(c.running, true);
  for (let i = 0; i < 5; i++) c.trigger();
  await clock.advance(2000);
  assert.equal(runs, 1, "never overlaps a running refresh");
  finish();
  await clock.advance(0);
  await clock.advance(300);
  assert.equal(runs, 2, "one follow-up for everything that arrived meanwhile");
  finish();
  await clock.advance(2000);
  assert.equal(runs, 2);
});

test("paused (hidden tab) defers refreshes and runs once on resume", async () => {
  const clock = fakeTimers();
  let runs = 0;
  const c = createRefreshCoalescer({ delayMs: 300, run: () => { runs++; }, timers: clock.timers });
  c.setPaused(true);
  c.trigger(); c.trigger();
  await clock.advance(5000);
  assert.equal(runs, 0);
  assert.equal(c.pending, true);
  c.setPaused(false);
  await clock.advance(300);
  assert.equal(runs, 1);
  c.setPaused(true); c.setPaused(false);
  await clock.advance(1000);
  assert.equal(runs, 1, "resuming with nothing pending does not refresh");
});

test("cancel (unmount) drops pending work and ignores later changes", async () => {
  const clock = fakeTimers();
  let runs = 0;
  const c = createRefreshCoalescer({ delayMs: 300, run: () => { runs++; }, timers: clock.timers });
  c.trigger();
  c.cancel();
  c.trigger();
  await clock.advance(5000);
  assert.equal(runs, 0);
});

test("a throwing refresh does not wedge the coalescer", async () => {
  const clock = fakeTimers();
  let runs = 0;
  const c = createRefreshCoalescer({ delayMs: 100, run: () => { runs++; throw new Error("boom"); }, timers: clock.timers });
  c.trigger(); await clock.advance(100);
  c.trigger(); await clock.advance(100);
  assert.equal(runs, 2);
});
