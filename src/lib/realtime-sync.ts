// Plain (server + client safe, DOM-free) module: the rules of CRM real-time synchronisation. Pure, unit-tested
// (tests/realtime-sync.test.mjs). The browser side lives in src/hooks/use-crm-realtime.ts.
//
// A "change" is one of: a Postgres row event from Supabase Realtime (the 047 publication), a mutation made in this
// tab (local bus), or a mutation made in another tab of the same browser (BroadcastChannel). Every consumer reacts
// the same way — a debounced, coalesced router.refresh() — so pages re-read the same RPCs / views as on first load
// and never patch or recompute state client-side.

/** Workflow tables in the supabase_realtime publication (migration 047 §E). */
export const WORKFLOW_REALTIME_TABLES = [
  "student_dms_items", "student_dms_files", "payment_transactions", "student_fees", "student_flight_tickets", "student_visa_records",
] as const;
/** Process Timeline tables in the publication (migration 048 §F): deadlines, reminders and the audit log. */
export const TIMELINE_TABLES = ["student_timeline_steps", "student_timeline_reminders", "student_timeline_events"] as const;
/**
 * 049: parent identity OCR (Mother / Father × Aadhaar / PAN / Passport) — a read finishing after the upload (Next `after`)
 * or a staff verification refreshes Student Profile (Document Collection + Settings → Affidavit Generator).
 */
export const PARENT_OCR_TABLES = ["student_parent_doc_extractions"] as const;
/** Every published table (047 + 048 + 049). Keep in step with those migrations (pinned by tests/realtime-sync.test.mjs). */
export const CRM_REALTIME_TABLES = [...WORKFLOW_REALTIME_TABLES, ...TIMELINE_TABLES, ...PARENT_OCR_TABLES] as const;
export type CrmTable = (typeof CRM_REALTIME_TABLES)[number];

/** Student Profile: every published table (documents, payments, fees, travel, timeline, parent OCR) — scoped to the one student. */
export const STUDENT_PROFILE_TABLES: readonly CrmTable[] = CRM_REALTIME_TABLES;
/** Visa Management: readiness + journey read items / files / visa records; payment-linked steps read payments + fees. */
export const VISA_TABLES: readonly CrmTable[] = WORKFLOW_REALTIME_TABLES;
/**
 * Finance + Payment Logs: the ledger. Attaching a payment file stamps payment_transactions.*_file_id, and fee balances
 * live on student_fees, so plain document uploads elsewhere never re-fetch Finance.
 */
export const FINANCE_TABLES: readonly CrmTable[] = ["payment_transactions", "student_fees"];
/** What a document upload / replacement / status or N/A change touches. */
export const DOCUMENT_TABLES: readonly CrmTable[] = ["student_dms_files", "student_dms_items"];
/** What a payment create / edit / verify / reject / delete touches (047 syncs the linked checklist slots too). */
export const PAYMENT_TABLES: readonly CrmTable[] = ["payment_transactions", "student_fees", "student_dms_items", "student_dms_files"];
export const TRAVEL_TABLES: readonly CrmTable[] = ["student_flight_tickets", "student_visa_records", "student_dms_items"];

export type CrmChangeOrigin = "realtime" | "local" | "peer";
export type CrmChange = {
  /** Null when the event does not say (e.g. a Realtime DELETE under RLS only carries the primary key). */
  studentId: string | null;
  tables: readonly CrmTable[];
  origin: CrmChangeOrigin;
  /**
   * The tab that made the change already holds fresh data (its Server Action revalidated the route), so that tab
   * does not refresh again; other tabs still do.
   */
  refreshed?: boolean;
};
export type CrmSyncScope = {
  /** Student Profile: only this student's events. Omit for cross-student pages (Visa, Finance). */
  studentId?: string | null;
  tables: readonly CrmTable[];
};

const isTable = (value: unknown): value is CrmTable => typeof value === "string" && (CRM_REALTIME_TABLES as readonly string[]).includes(value);

/** Postgres-changes payload → change. Unknown tables yield no table (and so are never relevant). */
export function changeFromPostgres(payload: { table?: string; new?: Record<string, unknown> | null; old?: Record<string, unknown> | null }): CrmChange {
  const pick = (row: Record<string, unknown> | null | undefined) => (row && typeof row.student_id === "string" && row.student_id ? row.student_id : null);
  return { studentId: pick(payload.new) ?? pick(payload.old), tables: isTable(payload.table) ? [payload.table] : [], origin: "realtime" };
}

/** Validates a message from another tab (BroadcastChannel data is untyped). */
export function parsePeerChange(data: unknown): CrmChange | null {
  if (!data || typeof data !== "object") return null;
  const raw = data as { type?: unknown; studentId?: unknown; tables?: unknown };
  if (raw.type !== CRM_SYNC_MESSAGE || !Array.isArray(raw.tables)) return null;
  const tables = raw.tables.filter(isTable);
  if (!tables.length) return null;
  return { studentId: typeof raw.studentId === "string" && raw.studentId ? raw.studentId : null, tables, origin: "peer" };
}
export const CRM_SYNC_MESSAGE = "crm-change";
export const CRM_SYNC_CHANNEL = "travco-crm-sync";
export const CRM_SYNC_EVENT = "crm:change";

/**
 * Should this page refresh for this change? Tables must overlap; a student-scoped page needs the same student (an
 * event that names no student never refreshes a Student Profile, so other students' traffic never re-fetches it);
 * a change this tab already refreshed for is skipped locally.
 */
export function isRelevantChange(change: CrmChange, scope: CrmSyncScope): boolean {
  if (change.origin === "local" && change.refreshed) return false;
  if (!change.tables.some((t) => scope.tables.includes(t))) return false;
  if (scope.studentId) return change.studentId === scope.studentId;
  return true;
}

/**
 * Realtime filter for one table. Student pages subscribe server-side filtered (`student_id=eq.<id>`), so other
 * students' rows never reach the browser at all; cross-student pages take every row RLS lets them see.
 */
export function realtimeFilter(scope: Pick<CrmSyncScope, "studentId">): string | undefined {
  return scope.studentId ? `student_id=eq.${scope.studentId}` : undefined;
}

// ---------------------------------------------------------------- refresh coalescer

export type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
};
const defaultTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export type RefreshCoalescer = {
  /** A change arrived: (re)start the debounce. */
  trigger: () => void;
  /** Pause while the page is hidden: triggers are remembered and run once on resume. */
  setPaused: (paused: boolean) => void;
  /** Drop any pending run (unmount). */
  cancel: () => void;
  readonly pending: boolean;
  readonly running: boolean;
};

/**
 * Debounce + coalesce. A burst of changes (a 10-file upload, a payment touching 4 tables) becomes ONE run `delayMs`
 * after the last change, but never later than `maxWaitMs` after the first, so a steady stream still refreshes. While
 * a run is in flight further changes only mark it dirty: exactly one follow-up run happens after it settles, so
 * refreshes never overlap or storm.
 */
export function createRefreshCoalescer({ delayMs = 300, maxWaitMs = 1500, run, timers = defaultTimers }: {
  delayMs?: number;
  maxWaitMs?: number;
  /** The refresh. A returned promise marks it in flight until it settles. */
  run: () => void | Promise<unknown>;
  timers?: Timers;
}): RefreshCoalescer {
  let timer: unknown = null;
  let firstAt: number | null = null;
  let running = false;
  let dirty = false;
  let paused = false;
  let cancelled = false;

  const fire = () => {
    timer = null;
    firstAt = null;
    if (cancelled) return;
    if (paused) { dirty = true; return; }
    if (running) { dirty = true; return; }
    running = true;
    dirty = false;
    let result: void | Promise<unknown>;
    try { result = run(); } catch { result = undefined; }
    const settle = () => {
      running = false;
      if (dirty && !cancelled && !paused) { dirty = false; schedule(); }
    };
    if (result && typeof (result as Promise<unknown>).then === "function") (result as Promise<unknown>).then(settle, settle);
    else settle();
  };
  const schedule = () => {
    if (cancelled) return;
    const now = timers.now();
    firstAt ??= now;
    if (timer !== null) timers.clearTimeout(timer);
    const wait = Math.max(0, Math.min(delayMs, firstAt + maxWaitMs - now));
    timer = timers.setTimeout(fire, wait);
  };

  return {
    trigger: () => {
      if (cancelled) return;
      if (paused || running) { dirty = true; return; }
      schedule();
    },
    setPaused: (next) => {
      paused = next;
      if (!next && dirty && !running && !cancelled) { dirty = false; schedule(); }
    },
    cancel: () => {
      cancelled = true;
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
    },
    get pending() { return timer !== null || dirty; },
    get running() { return running; },
  };
}
