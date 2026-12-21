"use client";

import { ArrowRight, ChevronRight, CircleCheckBig, Lock, Wallet } from "lucide-react";
import { useCockpit } from "./context";
import { bento, ProgressBar } from "./primitives";
import { CompactChecklist, MarksheetApostille, SLOT_GRID, StagesWorkspace } from "@/components/dms/workspace";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { StatusBadge, type BadgeTone } from "@/components/ui/status-badge";
import { categoryLabel, isStepLayout, liveSteps, PAYMENT_CHANNELS, stageLabel, stepItems, stepStatusLabel, stepTotals, type AdmissionStage, type Item, type NumberedStep, type PaymentCategoryKey, type StepStatus } from "@/lib/dms";
import { cn, formatDateIN } from "@/lib/utils";
import { formatCurrency } from "@/components/ui/currency-display";
import { categoryStatus, summarizeCategory } from "./payment-model";
import { TimelinePill, VisaDurationField } from "./timeline-ui";
import { daysBetween, ddmmyyyy, isCompletedStatus, relativeDueLabel, type StageDeadlineBadge, type TimelineStepView } from "@/lib/process-timeline-model";

/**
 * Stages tab. Georgia students (031 layout georgia_v2): six compact stage sections, each a grid of numbered step
 * cards; a card opens the step drawer with every document slot of that step. Numbers come from the student's live
 * steps (Georgia 1–22, or 1–21 where the university has no EQE Application; Russia 1–11) — never from hard-coded codes. Other layouts keep
 * the legacy stage workspace.
 */
export function StagesTab() {
  const { data } = useCockpit();
  if (!isStepLayout(data.dmsLayout)) return <StagesWorkspace />;
  return <StepLayoutStages />;
}

const STEP_TONE: Record<StepStatus, { dot: string; text: string }> = {
  completed: { dot: "bg-emerald-500", text: "text-emerald-700" },
  in_progress: { dot: "bg-blue-500", text: "text-blue-700" },
  pending: { dot: "bg-slate-300", text: "text-ink-3" },
  not_applicable: { dot: "bg-slate-200", text: "text-ink-4" },
};

/** "docs" when the step collects files, otherwise "tasks" (e.g. Test Schedule, Initial Payment). */
function countLabel(step: NumberedStep, items: Item[]) {
  const uploads = stepItems(items, step.step_item_id).some(item => !item.is_folder && item.requires_upload && !item.is_activation_payment);
  if (!step.required_items) return step.optional_items ? "Optional" : "—";
  return `${step.completed_items}/${step.required_items} ${uploads ? "docs" : step.required_items === 1 ? "task" : "tasks"}`;
}

function stageState(stage: AdmissionStage | undefined, steps: NumberedStep[], activated: boolean): [BadgeTone, string] {
  if (!activated) return ["slate", "Pending Activation"];
  const done = steps.filter(step => step.status === "completed").length;
  if (steps.length && done === steps.length) return ["emerald", "Completed"];
  if (done > 0 || steps.some(step => step.status === "in_progress") || (stage?.completed_items ?? 0) > 0) return ["blue", "In Progress"];
  return ["amber", "Pending"];
}

/** 048 deadline states worth a pill on a step card; Upcoming / Completed On Time keep the card's own status line. */
const CARD_DEADLINE = new Set(["due_today", "overdue", "completed_late"]);

function StepCard({ step, items, deadline, onOpen }: { step: NumberedStep; items: Item[]; deadline?: StageDeadlineBadge; onOpen: () => void }) {
  const tone = STEP_TONE[step.status];
  const pill = deadline && CARD_DEADLINE.has(deadline.status) ? deadline : null;
  const pct = step.required_items ? Math.round(100 * step.completed_items / step.required_items) : 0;
  return <button type="button" onClick={onOpen} aria-haspopup="dialog"
    aria-label={`Step ${stageLabel(step.number)} · ${step.title} · ${stepStatusLabel[step.status]}${deadline ? ` · ${deadline.label}` : ""} · ${countLabel(step, items)}`}
    title={deadline?.dueDate ? `Due ${ddmmyyyy(deadline.dueDate)} · ${deadline.label}` : undefined}
    className={cn("group flex h-full min-h-[104px] w-full flex-col justify-between gap-2.5 rounded-xl bg-white p-3.5 text-left ring-1 transition-[box-shadow,background-color] duration-150",
      "hover:shadow-[0_4px_16px_rgba(15,23,42,0.08)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500",
      "max-sm:min-h-[60px] max-sm:flex-row max-sm:items-center max-sm:gap-3 max-sm:rounded-none max-sm:px-4 max-sm:py-2.5 max-sm:ring-0 max-sm:hover:shadow-none max-sm:active:bg-slate-50 max-sm:focus-visible:-outline-offset-2",
      step.status === "completed" ? "ring-emerald-200/70" : "ring-slate-900/[0.07] hover:ring-blue-200")}>
    {/* Phones: one flat row — number / tick · title over its state · count · chevron. */}
    <span className={cn("figure grid size-7 shrink-0 place-items-center rounded-full text-[12px] font-semibold tabular-nums sm:hidden",
      step.status === "completed" ? "bg-emerald-50 text-emerald-600" : step.status === "in_progress" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-500")}>
      {step.status === "completed" ? <CircleCheckBig className="size-4" /> : stageLabel(step.number)}
    </span>
    <span className="min-w-0 flex-1 sm:hidden">
      <span className="block break-words text-[14.5px] font-medium leading-5 text-ink">{step.title}</span>
      <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12.5px] leading-[18px] text-ink-3">
        {pill ? <span className={cn("font-medium", pill.tone === "danger" ? "text-rose-700" : pill.tone === "warning" ? "text-amber-700" : tone.text)}>{pill.label}</span> : <span>{stepStatusLabel[step.status]}</span>}
        <span aria-hidden className="text-ink-4">·</span><span className="tabular">{countLabel(step, items)}</span>
      </span>
    </span>
    <ChevronRight aria-hidden className="size-4 shrink-0 text-slate-300 sm:hidden" />
    <div className="flex min-w-0 items-start gap-2.5 max-sm:hidden">
      <span className={cn("figure grid h-6 min-w-7 shrink-0 place-items-center rounded-md px-1 text-[11.5px] font-semibold tabular-nums",
        step.status === "completed" ? "bg-emerald-50 text-emerald-700" : step.status === "in_progress" ? "bg-blue-50 text-blue-700" : "bg-slate-100 text-slate-600")}>
        {stageLabel(step.number)}
      </span>
      <span className="line-clamp-2 min-w-0 flex-1 text-[13.5px] font-semibold leading-[18px] text-ink group-hover:text-blue-700" title={step.title}>{step.title}</span>
    </div>
    <div className="space-y-1.5 max-sm:hidden">
      <div className="flex items-center justify-between gap-2 text-[11.5px]">
        {pill ? <TimelinePill tone={pill.tone} label={pill.label} className="min-w-0" /> : <span className={cn("inline-flex items-center gap-1.5 font-medium", tone.text)}>
          {step.status === "completed" ? <CircleCheckBig className="size-3.5" /> : <span aria-hidden className={cn("size-1.5 rounded-full", tone.dot)} />}
          {stepStatusLabel[step.status]}
        </span>}
        <span className="tabular shrink-0 text-ink-3">{countLabel(step, items)}</span>
      </div>
      <ProgressBar value={pct} label={`${step.title} progress`} tone={step.status === "completed" ? "emerald" : "accent"} />
    </div>
  </button>;
}

function StepLayoutStages() {
  const { data, actions, openStepId } = useCockpit();
  const steps = liveSteps(data.dmsSteps);
  const totals = stepTotals(data.dmsSteps);
  const activated = data.admissionProgress.activated;
  const stages = [...data.admissionStages].sort((a, b) => a.stage_number - b.stage_number);
  const open = steps.find(step => step.step_item_id === openStepId) ?? null;

  return <div className="space-y-3">
    <section className={cn(bento, "flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3.5 sm:px-5 sm:py-4")}>
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] font-semibold text-ink">Admission Progress</h2>
        <p className="mt-0.5 text-[12.5px] text-ink-3">
          {totals.total} steps across {stages.length} stages{data.requiresEqe ? "" : " · EQE Application not required for this university"}
        </p>
      </div>
      <div className="flex w-full min-w-0 items-center gap-3 sm:w-80 sm:min-w-[240px]">
        <ProgressBar value={totals.percent} label="Overall admission progress" className="h-1.5 flex-1" />
        <p className="tabular shrink-0 text-[13px] text-ink-2" aria-live="polite">
          <span className="text-[17px] font-bold tracking-[-0.02em] text-ink">{totals.done}</span><span className="text-ink-4">/{totals.total}</span>
          <span className={cn("ml-2 rounded-full px-2 py-0.5 text-[12px] font-semibold", totals.total && totals.done >= totals.total ? "bg-emerald-50 text-emerald-700" : "bg-blue-50 text-blue-700")}>{totals.percent}%</span>
        </p>
      </div>
    </section>

    {!activated && <section role="status" className="flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3.5 sm:px-5 ring-1 ring-amber-200/70">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-amber-100 text-amber-700"><Lock className="size-4" /></span>
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-semibold text-ink">Pending Activation</p>
        <p className="text-[12.5px] text-ink-2">Verify the Admission Fee to complete Enrollment Activation. Documents can be uploaded to any step after that.</p>
      </div>
      <button type="button" onClick={() => actions.showPayments("ADMISSION_FEE")} className="inline-flex h-10 items-center max-sm:ml-11 sm:h-8 gap-1 rounded-full bg-white px-3 text-[12.5px] font-semibold text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100 [&_svg]:size-3.5">Open Payments <ArrowRight /></button>
    </section>}

    {stages.map(stage => {
      const mine = steps.filter(step => step.stage_number === stage.stage_number);
      if (!mine.length) return null;
      const done = mine.filter(step => step.status === "completed").length;
      const [tone, label] = stageState(stage, mine, activated);
      return <section key={stage.stage_number} id={`stage-${stage.stage_number}`} aria-labelledby={`stage-${stage.stage_number}-title`} className={cn(bento, "scroll-mt-16 p-3 sm:p-4 lg:scroll-mt-4 max-sm:overflow-hidden max-sm:p-0")}>
        <header className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 max-sm:mb-0 max-sm:gap-x-2 max-sm:gap-y-1 max-sm:border-b max-sm:border-slate-100 max-sm:px-4 max-sm:py-3">
          <span className="figure grid size-8 shrink-0 place-items-center rounded-lg bg-blue-50 text-[12.5px] font-semibold text-blue-600 max-sm:hidden">{stageLabel(stage.stage_number)}</span>
          <h3 id={`stage-${stage.stage_number}-title`} className="min-w-0 flex-1 break-words text-[14.5px] font-semibold text-ink sm:truncate max-sm:text-[15px]"><span className="figure mr-1.5 font-medium text-ink-4 sm:hidden">{stageLabel(stage.stage_number)}</span>{stage.full_name}</h3>
          <span className="tabular text-[12px] text-ink-3"><span className="font-semibold text-ink">{done}/{mine.length}</span><span className="max-sm:sr-only"> steps</span></span>
          <ProgressBar value={mine.length ? 100 * done / mine.length : 0} label={`${stage.full_name} progress`} className="w-20 max-sm:hidden" />
          <StageWindowPill window={data.timeline.stages.find(g => g.stageNumber === stage.stage_number)?.window ?? null} today={data.timeline.today} />
          <StatusBadge size="xs" tone={tone} label={label} className="rounded-full border-0" />
        </header>
        <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100">
          {mine.map(step => <li key={step.step_item_id} className="min-w-0"><StepCard step={step} items={data.dmsItems}
            deadline={step.step_code ? data.timeline.badges[step.step_code] : undefined} onOpen={() => actions.openStep(step.step_item_id)} /></li>)}
        </ol>
      </section>;
    })}

    <StepDrawer step={open} total={steps.length} onClose={actions.closeStep} />
  </div>;
}

/** 048: a stage's target window (Georgia Stage 1: 9 days from the Initial Payment) as one quiet pill, once it has started. */
function StageWindowPill({ window: w, today }: { window: TimelineStepView | null; today: string }) {
  if (!w || w.status === "not_started" || w.status === "not_applicable") return null;
  const days = w.triggerDate && w.dueDate ? daysBetween(w.triggerDate, w.dueDate) : null;
  const state = isCompletedStatus(w.status) || w.status === "overdue" || w.status === "due_today" ? w.label : relativeDueLabel(w.dueDate, today) ?? w.label;
  return <span className="max-sm:order-last max-sm:basis-full" title={`Stage target ${ddmmyyyy(w.dueDate)}`}><TimelinePill tone={w.tone === "info" ? "neutral" : w.tone} dot={!isCompletedStatus(w.status)}
    label={`${days ? `${days}-day target` : "Target"} · ${state}`} /></span>;
}

/** A step with at least this many document slots renders them as a two-column grid. */
const GRID_MIN_SLOTS = 6;

/** Every document slot of one step, using the shared uploader (progress, Retry, immediate file display). */
function StepDrawer({ step, total, onClose }: { step: NumberedStep | null; total: number; onClose: () => void }) {
  const { data } = useCockpit();
  const items = data.dmsItems.filter(item => !item.is_archived);
  const root = step ? items.find(item => item.id === step.step_item_id) : undefined;
  const tree = step ? stepItems(data.dmsItems, step.step_item_id) : [];
  // Marksheet apostilles belong with the visa documents (the step holding Name Diversion), as before 031.
  const withApostilles = tree.some(item => item.special_kind === "name_diversion");
  const stage = step ? data.admissionStages.find(s => s.stage_number === step.stage_number) : undefined;
  // Document-heavy steps (e.g. Stage 01 · Document Collection) lay their slots out in two equal columns.
  // 047: a payment step (e.g. Stage 02 · First Instalment) shows the logged transactions it is synced from.
  const paymentCategories = [...new Set(tree.filter(item => !item.is_archived && !item.is_activation_payment && item.payment_category)
    .map(item => item.payment_category as PaymentCategoryKey))];
  const grid = Boolean(root?.is_folder) && items.filter(item => item.parent_item_id === root?.id && !item.is_folder && item.status !== "not_applicable").length >= GRID_MIN_SLOTS;
  return <SlideOverDrawer open={Boolean(step && root)} onClose={onClose} width={grid ? "xl" : "lg"}
    title={step ? <span className="flex min-w-0 items-center gap-2"><span className="figure rounded-md bg-blue-50 px-1.5 py-0.5 text-[12px] font-semibold text-blue-700">{stageLabel(step.number)}</span><span className="truncate">{step.title}</span></span> : ""}
    description={step ? <><span className="max-sm:hidden">Step {stageLabel(step.number)} of {total} · Stage {stageLabel(step.stage_number)} </span>{stage?.full_name ?? ""} · {stepStatusLabel[step.status]}{step.required_items ? ` · ${step.completed_items}/${step.required_items} complete` : ""}</> : undefined}>
    {step && root && <div className="space-y-3">
      {!data.admissionProgress.activated && <p className="rounded-xl bg-amber-50 px-3.5 py-2.5 text-[12.5px] text-amber-800 ring-1 ring-amber-200/70">Pending Activation: uploads open once the Admission Fee is verified.</p>}
      {paymentCategories.map(key => <StepPaymentSummary key={key} categoryKey={key} />)}
      {/* 048: Visa Duration lives on the step whose timeline row captures it (Georgia: Visa Application). */}
      <VisaDurationField stepItemId={step.step_item_id} />
      {/* 032: compact document slots so 6–8 documents fit without scrolling; progress / Retry stay inline. */}
      <ul className={grid ? SLOT_GRID : "space-y-1.5"}>
        {root.is_folder
          ? <CompactChecklist items={items} parent={root.id} grid={grid} />
          : <CompactChecklist items={[{ ...root, parent_item_id: null }]} />}
        {withApostilles && data.visaApostilles.map(slot => <li key={slot.grade} className={cn("list-none overflow-hidden rounded-xl border border-slate-200/80 bg-white max-sm:-mx-4 max-sm:rounded-none max-sm:border-0 max-sm:border-b max-sm:border-slate-100", grid && "md:col-span-2")}><ul><MarksheetApostille slot={slot} /></ul></li>)}
      </ul>
      <p className="text-[11.5px] text-ink-3">Files are stored once and also listed in Documents. PDF, JPG, PNG or WebP · up to 15 MB each.</p>
    </div>}
  </SlideOverDrawer>;
}

const PAY_TONE: Record<"paid" | "partial" | "pending", [BadgeTone, string]> = { paid: ["emerald", "Paid"], partial: ["amber", "Partial"], pending: ["slate", "Pending"] };

/**
 * 047: the payment a step is synced from — every logged, non-rejected transaction of the category straight from the
 * Payments ledger (the same records, never a copy), and only what is genuinely still open: the remaining balance or
 * "nothing logged yet", each with the one action that fixes it. Proof / TT Copy files render on their slots below.
 */
function StepPaymentSummary({ categoryKey }: { categoryKey: PaymentCategoryKey }) {
  const { data, actions } = useCockpit();
  const category = data.paymentCategories.find(c => c.key === categoryKey);
  if (!category) return null;
  const summary = summarizeCategory(data, category);
  const status = categoryStatus(summary);
  const [tone, label] = PAY_TONE[status];
  const records = data.payments.filter(p => p.category === categoryKey && p.status !== "rejected")
    .sort((a, b) => (a.paid_at ?? a.paid_on).localeCompare(b.paid_at ?? b.paid_on));
  const amount = (p: (typeof records)[number]) => p.amount_usd !== null && p.currency === "USD"
    ? `${formatCurrency(p.amount_usd, "USD")}${p.amount_inr !== null ? ` · ${formatCurrency(p.amount_inr, "INR", { decimals: 2 })}` : ""}`
    : formatCurrency(p.amount_inr ?? p.ledger_amount, "INR", { decimals: 2 });
  return <section aria-label={`${categoryLabel(category)} payments`} className="rounded-xl bg-slate-50/80 p-3 ring-1 ring-slate-900/[0.05] max-sm:rounded-none max-sm:border-b max-sm:border-slate-100 max-sm:bg-transparent max-sm:p-0 max-sm:pb-2 max-sm:ring-0">
    <header className="flex flex-wrap items-center gap-2">
      <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-white text-blue-600 ring-1 ring-slate-900/[0.05] max-sm:hidden [&_svg]:size-3.5"><Wallet /></span>
      <p className="min-w-0 flex-1 break-words text-[13px] font-semibold text-ink sm:truncate max-sm:text-[14.5px]">{categoryLabel(category)} · Payments</p>
      <StatusBadge size="xs" tone={tone} label={label} className="rounded-full border-0" />
      <button type="button" onClick={() => actions.showPayments(category.fee_code)} className="inline-flex h-9 items-center gap-1 rounded-full px-2.5 text-[12px] font-semibold text-blue-600 hover:bg-blue-50 max-sm:-mr-2.5 max-sm:text-[13px] sm:h-7 [&_svg]:size-3.5"><span className="max-sm:sr-only">Open Payments</span><span aria-hidden className="sm:hidden">Open</span> <ArrowRight /></button>
    </header>
    {records.length ? <ul className="mt-2 space-y-1 max-sm:mt-0.5 max-sm:space-y-0 max-sm:divide-y max-sm:divide-slate-100">
      {records.map(p => <li key={p.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg bg-white px-2.5 py-1.5 text-[12px] ring-1 ring-slate-900/[0.04] max-sm:rounded-none max-sm:px-0 max-sm:py-2.5 max-sm:text-[12.5px] max-sm:ring-0">
        <span className="figure text-[11.5px] text-ink-3 max-sm:order-2 max-sm:text-[12.5px]">{p.payment_ref}</span>
        <span className="figure font-semibold text-ink max-sm:min-w-0 max-sm:flex-1 max-sm:text-[14.5px]">{amount(p)}</span>
        <span aria-hidden className="order-1 basis-full sm:hidden" />
        <span className="tabular text-ink-3 max-sm:order-2">{formatDateIN(p.paid_at ?? p.paid_on)}</span>
        {p.payment_channel ? <span className="text-ink-3 max-sm:order-2">{PAYMENT_CHANNELS[p.payment_channel]}</span> : null}
        <StatusBadge size="xs" tone={p.status === "confirmed" ? "emerald" : "amber"} label={p.status === "confirmed" ? "Verified" : "Awaiting verification"} className="ml-auto rounded-full border-0" />
      </li>)}
    </ul> : null}
    {summary.remaining > 0 || !records.length ? <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
      <span className={cn("font-medium", records.length ? "text-amber-800" : "text-ink-2")}>
        {records.length ? <>Remaining balance due · <span className="figure">{formatCurrency(summary.remaining, summary.currency, { decimals: 2 })}</span></> : "No payment logged yet"}
      </span>
      {summary.loggable > 0 || !records.length ? <button type="button" onClick={() => actions.logCategoryPayment(categoryKey)}
        className="ml-auto inline-flex h-9 items-center gap-1 rounded-full bg-blue-600 px-3 sm:h-7 sm:px-2.5 text-[12px] font-semibold text-white shadow-sm hover:bg-blue-700 [&_svg]:size-3.5"><Wallet /> Log payment</button> : null}
    </div> : null}
  </section>;
}
