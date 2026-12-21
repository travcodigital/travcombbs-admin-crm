"use client";

import { useState, type ReactNode } from "react";
import { Check, FileText, Lock, Stamp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { bento, ProgressBar } from "@/components/cockpit/primitives";
import { useCockpit } from "@/components/cockpit/context";
import { VisaDurationField } from "@/components/cockpit/timeline-ui";
import { isPaymentDocument, stageLabel, taskOrder, visaStages, type AdmissionStage, type Item } from "@/lib/dms";
import { cn } from "@/lib/utils";
import { Checklist, MarksheetApostille, stageStatusLabel, stageTone } from "./workspace";

/** Payment rows belong to Payments only: receipts, activation and category items never show here. */
const isPaymentRow = (item: Item) => Boolean(item.payment_category) || item.is_activation_payment || isPaymentDocument(item);

/** Visa operational tasks + documents for one stage; folders left empty after filtering are dropped. */
function visaItems(items: Item[], stage: number, keepFolder: (item: Item) => boolean) {
  const scoped = items.filter((i) => i.stage_number === stage && !i.is_archived && !isPaymentRow(i));
  const hasLeaf = (id: string): boolean => scoped.some((c) => c.parent_item_id === id && (!c.is_folder || hasLeaf(c.id)));
  return scoped
    .filter((i) => !i.is_folder || keepFolder(i) || hasLeaf(i.id))
    .sort(taskOrder);
}

/**
 * One visa-side stage (Georgia 04–06, Russia 03 / 05) without payment rows. Reads and writes the same student_dms_items /
 * student_dms_files rows as Stages, Documents and Overview (no copies), so step numbers and progress match.
 */
export function VisaStagePanel({ stage, eyebrow, emptyIcon }: { stage: AdmissionStage; eyebrow: string; emptyIcon?: ReactNode }) {
  const { data, actions } = useCockpit();
  const marksheets = stage.stage_number === 4 ? data.visaApostilles : [];
  const items = visaItems(data.dmsItems, stage.stage_number, (i) => i.title === "Visa Doc" && marksheets.length > 0);
  const required = data.admissionStages.find((s) => s.status === "in_progress");
  // 048: the Visa Duration selector sits with the step that captures it (matched by checklist item id, not by code).
  const durationStep = data.timeline.visaDuration?.stepItemId;
  const showDuration = stage.status !== "locked" && Boolean(durationStep && items.some((i) => i.id === durationStep));
  return (
    <section className={cn(bento, "overflow-hidden")}>
      <header className="px-4 pb-4 pt-4 sm:px-5 sm:pt-5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <span className="figure grid size-11 max-sm:hidden shrink-0 place-items-center rounded-xl bg-violet-50 text-[14px] font-semibold text-violet-600">{stageLabel(stage.stage_number)}</span>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-ink-4 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3 max-sm:text-[12.5px]">{eyebrow} · Stage {stageLabel(stage.stage_number)}</p>
            <h3 className="break-words text-[16px] font-bold leading-6 sm:truncate sm:text-[17px] tracking-[-0.01em] text-ink">{stage.full_name}</h3>
          </div>
          <StatusBadge size="sm" tone={stageTone(stage)} label={stageStatusLabel(stage)} className="rounded-full border-0" />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <ProgressBar value={stage.progress_pct} label={`${stage.full_name} progress`} className="h-1.5 flex-1" />
          <span className="tabular shrink-0 text-[12px] text-ink-3"><span className="font-semibold text-ink">{stage.completed_items}/{stage.applicable_items}</span> steps · {stage.progress_pct}%</span>
        </div>
        {showDuration ? <VisaDurationField stepItemId={durationStep} className="mt-3.5" /> : null}
      </header>
      <div className="border-t border-slate-100">
        {stage.status === "locked" ? (
          <EmptyState compact icon={<Lock />}
            title={stage.lock_reason === "admission_dues" ? "Pre-Departure is on hold" : "Stage locked"}
            description={stage.lock_reason === "admission_dues" ? "The Admission Fee dues must be cleared in Payments first."
              : required ? `Complete Stage ${stageLabel(required.stage_number)} · ${required.short_name} to open this step.` : "Complete Enrollment Activation to open this step."}
            action={stage.lock_reason === "admission_dues"
              ? <Button variant="secondary" size="xs" onClick={() => actions.showPayments("ADMISSION_FEE")}>Open Payments →</Button>
              : required ? <Button variant="secondary" size="xs" onClick={() => actions.selectStage(required.stage_number)}>Open Stage {stageLabel(required.stage_number)} →</Button> : null} />
        ) : items.length || marksheets.length ? (
          <ul className="divide-y divide-slate-100">
            <Checklist items={items} view={{ showTag: false }} marksheets={marksheets} />
            {!items.some((i) => i.is_folder && i.title === "Visa Doc") && marksheets.map((slot) => <MarksheetApostille key={slot.grade} slot={slot} />)}
          </ul>
        ) : (
          <EmptyState compact icon={emptyIcon ?? <FileText />} title="No tasks in this stage"
            description="Tasks are configured in Settings → Document Templates." />
        )}
      </div>
    </section>
  );
}

/** Visa tab badge. No role gating (026): every signed-in user can edit. */
export function VisaAccessBadge() {
  return <StatusBadge size="xs" tone="violet" dot={false} className="rounded-full border-0 px-2.5" label="Editable" />;
}

/**
 * Visa tab: the Visa Department's workspace for the layout's visa stages (032 stage_kind): Georgia Stage 04 Visa
 * Application + Stage 05 Visa Approval, Russia Stage 03 Documentation & Visa.
 */
export function VisaProcessing() {
  const { data } = useCockpit();
  const visa = visaStages(data.admissionStages);
  const [selected, setSelected] = useState(() => visa.find((s) => s.status === "in_progress")?.stage_number ?? visa.find((s) => s.status !== "completed")?.stage_number ?? visa[0]?.stage_number ?? 4);
  const stage = visa.find((s) => s.stage_number === selected);

  return (
    <section aria-label="Visa Processing" className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2 px-1 max-sm:px-0">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">Visa Processing</h2>
          <p className="text-[12.5px] text-ink-3">Visa application &amp; approval · synced with Stages, Documents and Overview</p>
        </div>
        <span className="inline-flex max-sm:hidden"><VisaAccessBadge /></span>
      </header>

      {visa.length > 1 ? <nav aria-label="Visa stages" className={cn(bento, "grid grid-cols-1 gap-1 p-2 sm:grid-cols-2 max-sm:p-1.5")}>
        {visa.map((s) => {
          const active = s.stage_number === selected;
          const done = s.status === "completed";
          const live = s.status === "in_progress";
          const locked = s.status === "locked";
          return (
            <button key={s.stage_number} type="button" onClick={() => setSelected(s.stage_number)} aria-current={active ? "step" : undefined}
              className={cn("flex min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors duration-150",
                active ? "bg-blue-50/80 ring-1 ring-blue-100" : "hover:bg-slate-50")}>
              <span className={cn("grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold",
                done && "bg-blue-600 text-white shadow-[0_4px_12px_rgba(37,99,235,0.28)]",
                live && "border-2 border-blue-600 bg-white text-blue-600",
                locked && "border-2 border-slate-200 bg-white text-slate-400")}>
                {done ? <Check size={16} strokeWidth={3} /> : locked ? <Lock size={14} /> : s.stage_number}
              </span>
              <span className="min-w-0">
                <span className={cn("block text-[13px] font-semibold leading-[18px]", locked ? "text-ink-3" : "text-ink")}>
                  <span className="figure mr-1 text-[11px] font-medium text-ink-4">{stageLabel(s.stage_number)}</span>{s.short_name}
                </span>
                <span className={cn("block text-[11.5px] leading-4", live ? "font-medium text-blue-600" : "text-ink-3")}>
                  {stageStatusLabel(s)} · <span className="tabular">{s.completed_items}/{s.applicable_items}</span>
                </span>
              </span>
            </button>
          );
        })}
      </nav> : null}

      {stage ? <VisaStagePanel key={stage.stage_number} stage={stage} eyebrow="Visa step" emptyIcon={stage.stage_number === visa[0]?.stage_number ? <Stamp /> : <FileText />} /> : null}
    </section>
  );
}
