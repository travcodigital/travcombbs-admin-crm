"use client";

import { useState } from "react";
import { Check, CircleAlert, History, Info } from "lucide-react";
import { useCockpit } from "./context";
import { bento } from "./primitives";
import { TimelinePill, istStamp } from "./timeline-ui";
import { stageLabel } from "@/lib/dms";
import {
  daysBetween, ddmmyyyy, isCompletedStatus, relativeDueLabel, type TimelineStageGroup, type TimelineStepView,
} from "@/lib/process-timeline-model";
import { cn } from "@/lib/utils";

/**
 * 048 Process Timeline (Student Profile → Timeline). Everything comes from data.timeline (get_student_timeline): the
 * database computes deadlines, completions and delays; this tab only lays them out. Workflows without timeline rules
 * (Russia, legacy) get a quiet note — never a Georgia step list or a false deadline.
 */
export function TimelineTab() {
  const { data } = useCockpit();
  const timeline = data.timeline;
  if (!timeline.configured) {
    return (
      <section className={cn(bento, "flex items-start gap-3 px-5 py-4")}>
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-ink-3">{timeline.error ? <CircleAlert className="size-4" /> : <Info className="size-4" />}</span>
        <div className="min-w-0">
          <h2 className="text-[14px] font-semibold text-ink">{timeline.error ? "Timeline unavailable" : "Deadline tracking not configured"}</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-3" title={timeline.error ?? undefined}>
            {timeline.error
              ? "The process timeline could not be read right now. Refresh the page to retry."
              : `Automated deadlines and reminders are not set up for the ${data.workflowName} workflow yet. Stages, documents and payments work as usual.`}
          </p>
        </div>
      </section>
    );
  }
  return (
    <div className="space-y-3">
      <OverviewStrip />
      <StageTimeline />
      <TimelineHistory />
    </div>
  );
}

const stageName = (stages: { stage_number: number; full_name: string }[], n: number) => stages.find((s) => s.stage_number === n)?.full_name ?? `Stage ${stageLabel(n)}`;

/** Day count of a stage window ("9-day"), from its own trigger and due date — never hard-coded. */
const windowLength = (w: TimelineStepView) => (w.triggerDate && w.dueDate ? daysBetween(w.triggerDate, w.dueDate) : null);

function windowLabel(w: TimelineStepView, today: string) {
  const len = windowLength(w);
  const prefix = len ? `${len}-day target` : "Stage target";
  if (isCompletedStatus(w.status) || w.status === "overdue" || w.status === "due_today") return `${prefix} · ${w.label}`;
  return `${prefix} · ${relativeDueLabel(w.dueDate, today) ?? w.label}`;
}
const windowActive = (w: TimelineStepView | null): w is TimelineStepView => Boolean(w && w.status !== "not_started" && w.status !== "not_applicable");

// ---------------------------------------------------------------- A. Overview strip

/** Phones: each fact is one label / value row. */
const CELL_PHONE = "max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)] max-sm:items-baseline max-sm:gap-x-4 max-sm:px-4 max-sm:py-2.5";

function Cell({ label, children, sub }: { label: string; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className={cn("min-w-0 px-3.5 py-3 lg:px-4 lg:first:pl-5", CELL_PHONE)}>
      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3">{label}</p>
      <div className="max-sm:mt-0 max-sm:min-w-0 max-sm:text-right mt-1 truncate text-[13.5px] font-semibold text-ink max-lg:line-clamp-2 max-lg:whitespace-normal max-lg:break-words">{children}</div>
      {sub ? <div className="max-sm:col-start-2 max-sm:text-right mt-0.5 truncate text-[12px] text-ink-3 max-lg:line-clamp-2 max-lg:whitespace-normal max-lg:break-words">{sub}</div> : null}
    </div>
  );
}

function OverviewStrip() {
  const { data } = useCockpit();
  const t = data.timeline;
  const { current, summary, overall } = t;
  const next = summary.next;
  const relative = next ? relativeDueLabel(next.dueDate, t.today) : null;
  const stageWindow = t.stage1?.view ?? null;
  return (
    <section aria-label="Timeline overview" className={cn(bento, "grid grid-cols-2 divide-slate-100 max-sm:grid-cols-1 max-sm:divide-y sm:max-lg:[&>*:nth-child(n+3)]:border-t sm:max-lg:[&>*:nth-child(odd)]:border-r max-lg:[&>*]:border-slate-100 lg:grid-cols-4 lg:divide-x")}>
      <Cell label="Current Stage" sub={current ? `Stage ${stageLabel(current.stageNumber)}` : undefined}>
        {current ? stageName(data.admissionStages, current.stageNumber) : overall.key === "completed" ? "All stages complete" : "—"}
      </Cell>
      <Cell label="Current Step" sub={current ? current.label : undefined}>
        {current ? <><span className="figure mr-1.5 text-ink-4">{stageLabel(current.stepOrder ?? 0)}</span>{current.title}</> : "—"}
      </Cell>
      <Cell label="Next Deadline" sub={next ? <span className={cn(next.status === "overdue" ? "font-medium text-rose-700" : next.status === "due_today" ? "font-medium text-amber-800" : "")}>{relative} · {next.title}</span>
        : summary.awaitingInput ? "Awaiting Visa Duration" : undefined}>
        {next ? <span className="figure">{ddmmyyyy(next.dueDate)}</span> : <span className="text-ink-3">No open deadline</span>}
      </Cell>
      <div className={cn("min-w-0 px-3.5 py-3 lg:px-4", CELL_PHONE)}>
        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3">Overall Status</p>
        <div className="max-sm:mt-0 max-sm:justify-end mt-1 flex min-w-0 flex-wrap items-center gap-1.5">
          <TimelinePill tone={overall.tone} label={overall.label} />
          {windowActive(stageWindow) && !isCompletedStatus(stageWindow.status) ? <TimelinePill dot={false} tone={stageWindow.tone === "info" ? "neutral" : stageWindow.tone} label={windowLabel(stageWindow, t.today)} /> : null}
        </div>
        <p className="mt-1 truncate text-[12px] text-ink-3 max-sm:col-start-2 max-sm:text-right">
          <span className="tabular">{summary.completed}/{summary.applicable}</span> steps done{summary.completedLate ? ` · ${summary.completedLate} late` : ""}
        </p>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- B. Stage-based vertical timeline

/** Phone pill: "14 days late" / "On time" (the tick already says completed). */
const shortLabel = (label: string) => label.replace(/^Completed (?=\d)/, "").replace(/^Completed On Time$/i, "On time");

const NODE: Record<string, string> = {
  completed_on_time: "bg-emerald-500 text-white ring-emerald-100",
  completed_late: "bg-amber-500 text-white ring-amber-100",
  overdue: "bg-white ring-rose-200 after:bg-rose-500",
  due_today: "bg-white ring-amber-200 after:bg-amber-500",
  upcoming: "bg-white ring-blue-200 after:bg-blue-500",
  awaiting_input: "bg-white ring-blue-200 after:bg-blue-300",
  not_started: "bg-white ring-slate-200 after:bg-slate-300",
  not_applicable: "bg-white ring-slate-100 after:bg-slate-200",
};

function StepRow({ step, last }: { step: TimelineStepView; last: boolean }) {
  const { actions } = useCockpit();
  const done = isCompletedStatus(step.status);
  const muted = step.status === "not_applicable";
  const due = step.dueDate
    ? <span className="figure text-ink-2">{ddmmyyyy(step.dueDate)}</span>
    : <span className="text-ink-4">{step.status === "awaiting_input" ? "Needs Visa Duration" : "—"}</span>;
  return (
    <li className="relative grid grid-cols-[28px_minmax(0,1fr)] gap-x-2.5">
      {!last ? <span aria-hidden className="absolute top-6 -bottom-2 left-[13px] w-px bg-slate-200" /> : null}
      <span aria-hidden className={cn("relative z-[1] mt-2 grid size-[18px] place-items-center justify-self-center rounded-full ring-4",
        "after:absolute after:size-2 after:rounded-full", done && "after:hidden", NODE[step.status])}>
        {done ? <Check className="size-3" strokeWidth={3} /> : null}
      </span>
      <div className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2 md:grid-cols-[minmax(0,1fr)_80px_180px_146px] md:gap-x-3 lg:grid-cols-[minmax(0,1fr)_104px_200px_172px] lg:gap-x-4 md:gap-y-0.5 md:py-1.5",
        "hover:bg-slate-50/80 max-sm:items-start max-sm:gap-y-0 max-sm:px-0", muted && "opacity-60")}>
        <div className="col-span-2 flex min-w-0 items-center gap-2 max-sm:col-span-1 md:col-span-1">
          <span className="max-sm:hidden figure w-5 shrink-0 text-[11.5px] text-ink-4">{stageLabel(step.stepOrder ?? 0)}</span>
          {step.stepItemId ? (
            <button type="button" onClick={() => actions.openStep(step.stepItemId!)} title={`Open ${step.title} in Stages`}
              className="min-w-0 py-1 text-left text-[13px] font-medium text-ink max-sm:text-[14.5px] max-sm:leading-5 hover:text-blue-700 md:truncate md:py-0">{step.title}</button>
          ) : <span className="min-w-0 text-[13px] font-medium text-ink max-sm:py-1 max-sm:text-[14.5px] max-sm:leading-5 md:truncate">{step.title}</span>}
          {step.capturesVisaDuration && step.visaProcessingDays ? (
            <span className="figure shrink-0 rounded-full bg-violet-50 px-1.5 text-[11px] leading-5 font-semibold text-violet-700" title="Visa Duration">{step.visaProcessingDays} Days</span>
          ) : null}
        </div>
        {/* Phones: line 2 — due date, then the completion time in IST. */}
        <p className="tabular order-last col-span-2 relative flex min-w-0 flex-wrap gap-x-1 text-[12.5px] leading-[18px] max-[379px]:text-[12px] text-ink-3 sm:hidden">
          <span>{step.dueDate ? `Due ${ddmmyyyy(step.dueDate)}` : step.status === "awaiting_input" ? "Needs Visa Duration" : "No due date yet"}</span>
          {step.completedAt ? <span><span aria-hidden>· </span><span className="sr-only">Completed </span>{istStamp(step.completedAt)}</span> : null}
        </p>
        <p className="min-w-0 pl-7 text-[12.5px] max-sm:hidden md:pl-0"><span className="mr-1 text-ink-4 md:hidden">Due</span>{due}</p>
        <p className="max-sm:hidden order-last col-span-2 min-w-0 pl-7 text-[12.5px] md:order-none md:col-span-1 md:pl-0">
          <span className="mr-1 text-ink-4 md:hidden">Completed</span>
          {step.completedAt ? <span className="figure text-ink-2">{istStamp(step.completedAt)}</span> : <span className="text-ink-4">—</span>}
        </p>
        <div className="flex justify-end">
          <TimelinePill tone={step.tone} label={muted ? "Not Applicable" : step.label} dot={!done} className="max-sm:hidden" />
          <TimelinePill tone={step.tone} label={muted ? "Not applicable" : shortLabel(step.label)} dot={false} className="mt-1 sm:hidden" />
        </div>
      </div>
    </li>
  );
}

function StageBlock({ group, today }: { group: TimelineStageGroup; today: string }) {
  const { data } = useCockpit();
  const done = group.steps.filter((s) => isCompletedStatus(s.status)).length;
  const applicable = group.steps.filter((s) => s.status !== "not_applicable").length;
  const w = group.window;
  return (
    <section aria-labelledby={`tl-stage-${group.stageNumber}`} className="px-3 py-3 sm:px-4 max-sm:pl-3 max-sm:pr-4">
      <header className="max-sm:pl-1 mb-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <h3 id={`tl-stage-${group.stageNumber}`} className="min-w-0 break-words text-[13.5px] font-semibold text-ink sm:truncate max-sm:flex-1 max-sm:text-[15px]">
          Stage {group.stageNumber} – {stageName(data.admissionStages, group.stageNumber)}
        </h3>
        <span className="tabular text-[12px] text-ink-3"><span className="font-semibold text-ink">{done}/{applicable}</span> done</span>
        {windowActive(w) ? (
          <span className="ml-auto max-sm:ml-0 max-sm:basis-full max-sm:justify-start flex max-w-full flex-wrap items-center justify-end gap-2 text-[12px] text-ink-3">
            <span className="hidden sm:inline">Target <span className="figure text-ink-2">{ddmmyyyy(w.dueDate)}</span>{w.completedAt ? <> · done <span className="figure text-ink-2">{ddmmyyyy(w.completedAt)}</span></> : null}</span>
            <TimelinePill tone={w.tone} label={windowLabel(w, today)} dot={!isCompletedStatus(w.status)} />
          </span>
        ) : null}
      </header>
      <ol>
        {group.steps.map((step, i) => <StepRow key={step.ruleCode} step={step} last={i === group.steps.length - 1} />)}
      </ol>
    </section>
  );
}

function StageTimeline() {
  const { data } = useCockpit();
  const t = data.timeline;
  return (
    <section aria-label="Process timeline" className={cn(bento, "overflow-hidden")}>
      <div aria-hidden className="hidden grid-cols-[28px_minmax(0,1fr)] gap-x-2.5 border-b border-slate-100 px-4 py-2 md:grid">
        <span />
        <div className="grid grid-cols-[minmax(0,1fr)_80px_180px_146px] gap-x-3 lg:grid-cols-[minmax(0,1fr)_104px_200px_172px] lg:gap-x-4 px-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4">
          <span>Step</span><span>Due</span><span>Completed</span><span className="text-right">Status</span>
        </div>
      </div>
      <div className="divide-y divide-slate-100">
        {t.stages.map((group) => <StageBlock key={group.stageNumber} group={group} today={t.today} />)}
      </div>
      <p className="border-t border-slate-100 px-4 py-2 text-[11.5px] text-ink-4 sm:px-5 max-sm:py-3 max-sm:text-[12.5px] max-sm:text-ink-3">
        Deadlines in IST calendar days · Hostel and Insurance are tracked in Stages without deadlines.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- C. Activity & deadline history

const HISTORY_PAGE = 12;

function TimelineHistory() {
  const { data, staffName } = useCockpit();
  const history = data.timeline.history;
  const [all, setAll] = useState(false);
  const shown = all ? history : history.slice(0, HISTORY_PAGE);
  return (
    <section aria-labelledby="tl-history" className={cn(bento, "overflow-hidden")}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-slate-100 px-4 py-2.5 sm:px-5">
        <History className="size-4 text-ink-4 max-sm:hidden" />
        <h3 id="tl-history" className="min-w-0 flex-1 text-[13.5px] font-semibold text-ink max-sm:text-[15px]">Activity &amp; Deadline History</h3>
        <span className="tabular text-[12px] text-ink-3">{history.length} {history.length === 1 ? "event" : "events"}<span className="max-sm:hidden"> · newest first</span></span>
      </header>
      {history.length ? (
        <ol className="divide-y divide-slate-100/80">
          {shown.map((e) => (
            <li key={e.id} className="grid grid-cols-1 gap-x-4 gap-y-0.5 px-4 py-2.5 text-[12.5px] max-sm:flex max-sm:flex-wrap max-sm:gap-x-1.5 sm:px-5 md:py-2 md:grid-cols-[190px_minmax(0,1fr)_160px] md:items-center">
              <span className="figure text-[12px] text-ink-3 max-sm:font-sans max-sm:text-[12.5px]">{istStamp(e.created_at)}</span>
              <p className="min-w-0 break-words max-sm:order-first max-sm:basis-full max-sm:text-[13.5px] max-sm:leading-5 md:truncate">
                <span className={cn("font-medium", e.event_type === "task_marked_overdue" || e.event_type === "step_completed_late" ? "text-rose-700"
                  : e.event_type === "step_completed" ? "text-emerald-700" : "text-ink")}>{e.label}</span>
                {e.stepTitle ? <span className="text-ink-2"> · {e.stepTitle}</span> : null}
                {e.detail ? <span className="tabular text-ink-3"> · {e.detail}</span> : null}
              </p>
              <span className="truncate text-ink-3 md:text-right"><span aria-hidden className="mr-1.5 sm:hidden">·</span>{staffName(e.actor_id) ?? "System"}</span>
            </li>
          ))}
        </ol>
      ) : <p className="px-4 py-4 text-[12.5px] text-ink-3 sm:px-5">No timeline activity yet. Events appear once the Initial Payment is verified.</p>}
      {history.length > HISTORY_PAGE ? (
        <button type="button" onClick={() => setAll((v) => !v)} className="w-full border-t border-slate-100 px-4 py-3 text-left text-[12.5px] font-medium text-blue-600 hover:bg-slate-50 sm:px-5 md:py-2">
          {all ? "Show fewer" : `Show all ${history.length} events`}
        </button>
      ) : null}
    </section>
  );
}
