"use client";

import { useState, useTransition } from "react";
import { CalendarClock } from "lucide-react";
import { toast } from "sonner";
import { useCockpit } from "./context";
import { StatusBadge, type BadgeTone } from "@/components/ui/status-badge";
import { Select } from "@/components/ui/form";
import { setVisaApplicationDuration } from "@/app/actions/timeline";
import { emitTimelineChange } from "@/lib/crm-sync-bus";
import {
  VISA_PROCESSING_DAYS, ddmmyyyy, isVisaProcessingDays, relativeDueLabel, type TimelineTone,
} from "@/lib/process-timeline-model";
import { cn, formatDateTimeIN } from "@/lib/utils";

/** 048 timeline tones → the CRM's badge palette (subtle pills only). */
export const TIMELINE_BADGE_TONE: Record<TimelineTone, BadgeTone> = {
  neutral: "slate", info: "blue", warning: "amber", danger: "rose", success: "emerald",
};

export function TimelinePill({ tone, label, className, dot = true }: { tone: TimelineTone; label: string; className?: string; dot?: boolean }) {
  return <StatusBadge size="xs" tone={TIMELINE_BADGE_TONE[tone]} label={label} dot={dot} className={cn("rounded-full", className)} />;
}

/** "04/12/2026, 05:30 PM IST" — every timeline timestamp is shown in IST. */
export const istStamp = (iso: string | null | undefined) => (iso ? `${formatDateTimeIN(iso)} IST` : "—");

/**
 * 048: Visa Duration (10 / 15 / 30 days) on the Visa Application step. Rendered wherever staff work on that step —
 * the Stages drawer and the Visa workspace (Student Profile Visa tab and Visa Management) — matched by the timeline
 * row's checklist step id, never by a hard-coded code. Saving calls set_visa_processing_days, which recalculates the
 * Visa Received deadline (and everything after it) with audit history; the page refreshes from the database.
 */
export function VisaDurationField({ stepItemId, className }: { stepItemId: string | null | undefined; className?: string }) {
  const { data, staffName } = useCockpit();
  const timeline = data.timeline;
  const visa = timeline.configured ? timeline.visaDuration : null;
  const [pending, startTransition] = useTransition();
  // The choice shows at once and stays until the refreshed row arrives (draft.base = the value it was made against).
  const [draft, setDraft] = useState<{ days: number; base: number | null } | null>(null);
  if (!visa || !visa.editable || !stepItemId || visa.stepItemId !== stepItemId) return null;

  const current = draft && draft.base === visa.days ? draft.days : visa.days;
  const dependent = visa.dependent;
  const save = (value: string) => {
    const days = Number(value);
    if (!isVisaProcessingDays(days) || days === visa.days) return;
    setDraft({ days, base: visa.days });
    startTransition(async () => {
      const result = await setVisaApplicationDuration(data.student.id, days);
      if (!result.ok) {
        setDraft(null);
        toast.error("Visa Duration not saved", { description: result.error.message });
        return;
      }
      const row = result.data.steps.find((r) => r.rule_code === dependent?.ruleCode);
      toast.success(`Visa Duration set · ${days} Days`, {
        description: row?.due_date_ist ? `${dependent?.title ?? "Visa Received"} due ${ddmmyyyy(row.due_date_ist)}`
          : `${dependent?.title ?? "Visa Received"} will be due ${days} days after ${visa.title} is completed.`,
      });
      emitTimelineChange(data.student.id);
    });
  };

  const hint = dependent?.dueDate
    ? <>{dependent.title} due <span className="figure font-semibold text-ink">{ddmmyyyy(dependent.dueDate)}</span>
        {dependent.status === "completed_on_time" || dependent.status === "completed_late" ? <> · {dependent.label}</> : <> · {relativeDueLabel(dependent.dueDate, timeline.today)}</>}</>
    : current
      ? <>{dependent?.title ?? "Visa Received"} due {current} days after {visa.title} is completed</>
      : <>Sets the {dependent?.title ?? "Visa Received"} deadline</>;

  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/80 px-3 py-2 ring-1 ring-slate-900/[0.05]", className)}>
      <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-white text-violet-600 ring-1 ring-slate-900/[0.05]"><CalendarClock className="size-3.5" /></span>
      <label htmlFor={`visa-duration-${stepItemId}`} className="text-[13px] font-semibold text-ink">Visa Duration</label>
      <Select id={`visa-duration-${stepItemId}`} value={current ?? ""} disabled={pending} onChange={(e) => save(e.target.value)}
        aria-describedby={`visa-duration-hint-${stepItemId}`} className="h-10 w-[118px] py-0 text-[13px] sm:h-8">
        {current === null ? <option value="" disabled>Select…</option> : null}
        {VISA_PROCESSING_DAYS.map((d) => <option key={d} value={d}>{d} Days</option>)}
      </Select>
      <p id={`visa-duration-hint-${stepItemId}`} aria-live="polite" className="min-w-0 flex-1 basis-full text-[12px] text-ink-3 min-[480px]:basis-0">
        {pending ? "Recalculating deadline…" : hint}
        {!pending && visa.setAt ? <span className="block text-[11.5px] text-ink-4">Set {istStamp(visa.setAt)}{staffName(visa.setBy) ? ` · ${staffName(visa.setBy)}` : ""}</span> : null}
      </p>
    </div>
  );
}
