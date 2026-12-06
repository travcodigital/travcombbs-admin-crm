// Browser-only local event bus for CRM real-time sync (no-op on the server). A mutation made in this tab calls
// emitCrmChange(); listeners in this tab (useCrmRealtime) hear it at once through a window CustomEvent, and other tabs
// of the same browser through a BroadcastChannel — both before the Supabase Realtime event comes back. Payloads carry
// only a student id and table names, never document or payment content.
import {
  CRM_SYNC_CHANNEL, CRM_SYNC_EVENT, CRM_SYNC_MESSAGE, DOCUMENT_TABLES, PARENT_OCR_TABLES, TIMELINE_TABLES, type CrmChange, type CrmTable,
} from "@/lib/realtime-sync";

let channel: BroadcastChannel | null | undefined;
let listeners = 0;

/** Shared per-tab BroadcastChannel (null where unsupported). */
export function crmPeerChannel(): BroadcastChannel | null {
  if (typeof window === "undefined") return null;
  if (channel === undefined) channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CRM_SYNC_CHANNEL) : null;
  return channel;
}

/** useCrmRealtime registers itself so uploaders know whether someone will refresh the page for them. */
export function registerCrmListener(): () => void {
  listeners += 1;
  return () => { listeners = Math.max(0, listeners - 1); };
}
export const hasCrmListener = () => listeners > 0;

/**
 * Announce a mutation. `refreshed`: this tab's route was already revalidated by the Server Action that made it, so
 * only other tabs refresh. Returns true when a listener in this tab will handle the refresh.
 */
export function emitCrmChange(change: { studentId: string | null; tables: readonly CrmTable[]; refreshed?: boolean }): boolean {
  if (typeof window === "undefined" || !change.tables.length) return false;
  const local: CrmChange = { studentId: change.studentId, tables: [...change.tables], origin: "local", refreshed: change.refreshed };
  window.dispatchEvent(new CustomEvent<CrmChange>(CRM_SYNC_EVENT, { detail: local }));
  try {
    crmPeerChannel()?.postMessage({ type: CRM_SYNC_MESSAGE, studentId: change.studentId, tables: [...change.tables] });
  } catch { /* closed channel: Realtime still delivers */ }
  return hasCrmListener();
}

/**
 * 048: announce a Process Timeline mutation (reminder Done, Visa Duration) made through a revalidating Server Action.
 * Payment / document / visa mutations need nothing extra: the database updates the timeline rows in the same
 * transaction, and Student Profile subscribes to the timeline tables (STUDENT_PROFILE_TABLES).
 */
export const emitTimelineChange = (studentId: string, refreshed = true) => emitCrmChange({ studentId, tables: TIMELINE_TABLES, refreshed });

/**
 * 049: announce a parent identity OCR mutation (Retry read via triggerParentDocOcr, staff verification via
 * saveVerifiedParentOcr). `documents`: also refresh the checklist (a read started from an upload). Payloads carry only
 * the student id and table names — never a document value.
 */
export const emitParentOcrChange = (studentId: string, opts: { refreshed?: boolean; documents?: boolean } = {}) =>
  emitCrmChange({ studentId, tables: opts.documents ? [...PARENT_OCR_TABLES, ...DOCUMENT_TABLES] : PARENT_OCR_TABLES, refreshed: opts.refreshed ?? true });
