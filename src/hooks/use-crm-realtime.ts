"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { crmPeerChannel, registerCrmListener } from "@/lib/crm-sync-bus";
import {
  changeFromPostgres, createRefreshCoalescer, CRM_SYNC_EVENT, isRelevantChange, parsePeerChange, realtimeFilter,
  type CrmChange, type CrmTable,
} from "@/lib/realtime-sync";

/** Longest a refresh is treated as in flight if the transition never reports back (keeps the coalescer moving). */
const REFRESH_SETTLE_MS = 10_000;

/**
 * Global real-time synchronisation for one page. Listens to three sources and turns every relevant change into ONE
 * debounced, coalesced `router.refresh()` (the page re-reads the same RPCs / views as on first load):
 *   1. Supabase Realtime `postgres_changes` on the 047 publication — other users, other devices. A Student Profile
 *      subscribes filtered by `student_id=eq.<id>`, so other students' rows never even reach the browser.
 *   2. The local bus (window event) — mutations made in this tab, before the Realtime echo returns.
 *   3. BroadcastChannel — mutations made in another tab of this browser.
 * Refreshes are deferred while the tab is hidden (run once on return), re-run after a dropped socket reconnects (to
 * catch missed events), and every channel / listener is removed on unmount. RLS applies to every Realtime event.
 */
export function useCrmRealtime({ studentId = null, tables, delayMs = 300, enabled = true }: {
  studentId?: string | null;
  tables: readonly CrmTable[];
  delayMs?: number;
  enabled?: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const waiters = useRef<(() => void)[]>([]);

  // A refresh is "in flight" until its transition settles; the coalescer holds further changes until then.
  useEffect(() => {
    if (isPending || !waiters.current.length) return;
    for (const done of waiters.current.splice(0)) done();
  }, [isPending]);

  const tableKey = [...tables].sort().join(",");
  useEffect(() => {
    if (!enabled || !tableKey) return;
    const scope = { studentId, tables: tableKey.split(",") as CrmTable[] };
    const pending = waiters.current;

    const coalescer = createRefreshCoalescer({
      delayMs,
      run: () => new Promise<void>((resolve) => {
        const done = () => { clearTimeout(safety); resolve(); };
        const safety = setTimeout(() => { const i = pending.indexOf(done); if (i >= 0) pending.splice(i, 1); resolve(); }, REFRESH_SETTLE_MS);
        pending.push(done);
        startTransition(() => router.refresh());
      }),
    });
    const handle = (change: CrmChange) => { if (isRelevantChange(change, scope)) coalescer.trigger(); };

    // 2. Same tab.
    const onLocal = (event: Event) => { const detail = (event as CustomEvent<CrmChange>).detail; if (detail) handle(detail); };
    window.addEventListener(CRM_SYNC_EVENT, onLocal);
    // 3. Other tabs of this browser.
    const peer = crmPeerChannel();
    const onPeer = (event: MessageEvent) => { const change = parsePeerChange(event.data); if (change) handle(change); };
    peer?.addEventListener("message", onPeer);
    const unregister = registerCrmListener();

    // 1. Supabase Realtime.
    const supabase = createClient();
    const filter = realtimeFilter(scope);
    const channel = supabase.channel(`crm-sync:${studentId ?? "all"}:${Math.random().toString(36).slice(2, 10)}`);
    for (const table of scope.tables) {
      channel.on("postgres_changes", { event: "*", schema: "public", table, ...(filter ? { filter } : {}) },
        (payload) => handle(changeFromPostgres({ table: payload.table, new: payload.new as Record<string, unknown>, old: payload.old as Record<string, unknown> })));
    }
    let subscribed = false, dropped = false;
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") {
        // Back after a dropped connection: events may have been missed, so re-read once.
        if (dropped) coalescer.trigger();
        subscribed = true; dropped = false;
      } else if (subscribed && (status === "CHANNEL_ERROR" || status === "TIMED_OUT")) {
        dropped = true;
      }
    });

    // Hidden tabs do not refresh; whatever arrived meanwhile runs once when the tab is visible again.
    const onVisibility = () => coalescer.setPaused(document.visibilityState === "hidden");
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      coalescer.cancel();
      window.removeEventListener(CRM_SYNC_EVENT, onLocal);
      peer?.removeEventListener("message", onPeer);
      document.removeEventListener("visibilitychange", onVisibility);
      unregister();
      void supabase.removeChannel(channel);
      for (const done of pending.splice(0)) done();
    };
  }, [enabled, studentId, tableKey, delayMs, router]);
}

/** Drop-in for pages: `<CrmRealtimeSync studentId={…} tables={…} />` renders nothing and keeps the page live. */
export function CrmRealtimeSync(props: Parameters<typeof useCrmRealtime>[0]) {
  useCrmRealtime(props);
  return null;
}
