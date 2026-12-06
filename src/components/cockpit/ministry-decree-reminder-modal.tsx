"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { createPortal } from "react-dom";
import { BellRing, FileCheck2 } from "lucide-react";
import { toast } from "sonner";
import { useCockpit, type CockpitTab } from "./context";
import { istStamp } from "./timeline-ui";
import { Button } from "@/components/ui/button";
import { acknowledgeTimelineReminder } from "@/app/actions/timeline";
import { emitTimelineChange } from "@/lib/crm-sync-bus";

const noop = () => () => {};

/**
 * 048: persistent admin reminder (e.g. Ministry Decree received → collect the parents' Bank Statement), mounted once in
 * the Student Profile so it shows on every tab. It appears as soon as an unacknowledged persistent reminder exists
 * (Realtime refreshes the profile in the same moment the decree is received) and cannot be dismissed silently:
 * backdrop clicks and Esc do nothing, and "Remind me later on this screen" only minimises it to a top-centre chip until the next
 * tab change or page load. Only "Mark as Done" ends it — acknowledge_timeline_reminder stores the time + staff member,
 * logs reminder_acknowledged, and the unique guard means it never comes back. Copy (title + message) is the reminder's
 * own, configured on the workflow rule.
 */
export function MinistryDecreeReminderModal({ tab }: { tab: CockpitTab }) {
  const { data } = useCockpit();
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set());
  // Minimised for one reminder on one tab only: a tab change or a reload brings it back.
  const [minimizedOn, setMinimizedOn] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const reminder = data.timeline.configured
    ? data.timeline.reminders.persistent.filter((r) => !done.has(r.id)).sort((a, b) => a.triggered_at.localeCompare(b.triggered_at))[0] ?? null
    : null;
  const minimized = reminder !== null && minimizedOn === `${reminder.id}:${tab}`;
  const open = reminder !== null && !minimized;

  const markDone = () => {
    if (!reminder) return;
    startTransition(async () => {
      const result = await acknowledgeTimelineReminder(data.student.id, reminder.id);
      if (!result.ok) {
        toast.error("Could not mark as Done", { description: result.error.message });
        return;
      }
      setDone((prev) => new Set(prev).add(reminder.id));
      emitTimelineChange(data.student.id);
      toast.success("Marked as Done", { description: `${reminder.title} · recorded in the timeline history.` });
    });
  };

  if (!mounted || !reminder) return null;
  return createPortal(
    open
      ? <ReminderDialog title={reminder.title} message={reminder.message} triggeredAt={reminder.triggered_at} studentName={data.overview.full_name}
          pending={pending} onDone={markDone} onMinimize={() => setMinimizedOn(`${reminder.id}:${tab}`)} />
      : (
        <button type="button" onClick={() => setMinimizedOn(null)} aria-label={`${reminder.title}: open reminder`}
          className="fixed top-3 left-1/2 z-[55] inline-flex -translate-x-1/2 max-w-[min(420px,calc(100vw-2rem))] items-center gap-2 rounded-full bg-white py-1.5 pr-3.5 pl-2 text-[12.5px] font-semibold text-ink shadow-[0_8px_24px_rgba(15,23,42,0.14)] ring-1 ring-amber-200 animate-fade-in hover:bg-amber-50">
          <span className="relative grid size-6 shrink-0 place-items-center rounded-full bg-amber-100 text-amber-700">
            <BellRing className="size-3.5" />
            <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2 animate-pulse rounded-full bg-amber-500" />
          </span>
          <span className="truncate">{reminder.title}</span>
          <span className="shrink-0 font-medium text-blue-600">Open</span>
        </button>
      ),
    document.body,
  );
}

function ReminderDialog({ title, message, triggeredAt, studentName, pending, onDone, onMinimize }: {
  title: string; message: string; triggeredAt: string; studentName: string; pending: boolean; onDone: () => void; onMinimize: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    const t = setTimeout(() => doneRef.current?.focus(), 10);
    const onKey = (e: KeyboardEvent) => {
      // Esc never dismisses this reminder (and must not close a drawer behind it).
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); return; }
      if (e.key !== "Tab" || !ref.current) return;
      const focusable = [...ref.current.querySelectorAll<HTMLElement>("button:not([disabled])")];
      if (!focusable.length) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      else if (!ref.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center p-4">
      {/* The backdrop deliberately has no click handler: the reminder ends only with Mark as Done. */}
      <div aria-hidden className="absolute inset-0 bg-slate-950/35 backdrop-blur-[3px] animate-fade-in" />
      <div ref={ref} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}
        className="relative w-full max-w-[440px] overflow-hidden rounded-2xl bg-white shadow-overlay ring-1 ring-slate-900/[0.06] animate-pop-in">
        <div className="px-6 pt-6 pb-5">
          <span className="grid size-10 place-items-center rounded-xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100"><FileCheck2 className="size-5" /></span>
          <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-4">Reminder · {studentName}</p>
          <h2 id={titleId} className="mt-1 text-[17px] font-bold tracking-[-0.01em] text-ink">{title}</h2>
          <p id={bodyId} className="mt-2 text-[13.5px] leading-[1.55] text-ink-2">{message}</p>
          <p className="mt-3 text-[12px] text-ink-4">Received <span className="figure">{istStamp(triggeredAt)}</span></p>
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/60 px-6 py-3">
          <Button type="button" variant="ghost" size="sm" onClick={onMinimize} disabled={pending}>Remind me later on this screen</Button>
          <Button ref={doneRef} type="button" size="sm" onClick={onDone} disabled={pending}>{pending ? "Saving…" : "Mark as Done"}</Button>
        </footer>
      </div>
    </div>
  );
}
