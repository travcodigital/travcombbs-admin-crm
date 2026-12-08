"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, ChevronDown, Circle, CircleAlert, ExternalLink, FileCheck2, Lock, Plane, Sparkles, Stamp, TriangleAlert, Wallet } from "lucide-react";
import type { AppRole } from "@/types/database";
import type { CockpitData } from "@/lib/cockpit";
import { indexSteps } from "@/lib/dms";
import { deriveVisa, phaseLabel, summarizeVisaRecord, type JourneyNode } from "@/lib/visa-model";
import { cn, formatDate } from "@/lib/utils";
import { READY_FOR_VISA_LABEL, visaDocsDisplay, type VisaReadiness } from "@/lib/visa-readiness";
import { CockpitContext, type CockpitActions, type CockpitCtx } from "@/components/cockpit/context";
import { TravelDocOcrCard } from "@/components/cockpit/travel-doc-ocr";
import { UploadProvider } from "@/components/dms/upload-manager";
import { VisaProcessing } from "@/components/dms/visa-workspace";
import { Avatar } from "@/components/ui/avatar";
import { PHASE_STYLE, PhasePill, Ring, CountUp } from "./visa-ui";
import { useCrmRealtime } from "@/hooks/use-crm-realtime";
import { TIMELINE_TABLES } from "@/lib/realtime-sync";

/**
 * Hosts the existing Student Profile visa components (document checklist, uploads, visa OCR record) on this page.
 * They read and write the same student_dms_items / student_dms_files / student_visa_records rows through the same
 * Server Actions and upload route as the profile, so nothing is duplicated; navigation-style actions deep-link
 * into the profile instead.
 */
function VisaCockpitHost({ data, viewer, children }: { data: CockpitData; viewer: { id: string; role: AppRole }; children: React.ReactNode }) {
  const router = useRouter();
  // 048: the board listens to the workflow tables; the open student's Process Timeline (Visa Duration, deadlines) is
  // scoped to that student only, so other students' timeline traffic never re-fetches Visa Management.
  useCrmRealtime({ studentId: data.student.id, tables: TIMELINE_TABLES });
  const ctx = useMemo<CockpitCtx>(() => {
    const go = (tab: string) => router.push(`/students/${data.student.id}?tab=${tab}`);
    const actions: CockpitActions = {
      selectStage: () => go("stages"), openStep: () => go("stages"), closeStep: () => {}, goTab: (tab) => go(tab),
      logPayment: () => go("payments"), logCategoryPayment: () => go("payments"), logGroupPayment: () => go("payments"), editPayment: () => go("payments"),
      focusFee: () => go("payments"), showPayments: () => go("payments"),
      openEdit: () => go("overview"), openReassign: () => go("settings"), openPartner: () => go("settings"), openRefund: () => go("settings"),
      openStatus: () => go("settings"), openDelete: () => go("settings"),
    };
    const staff = new Map(data.staff.map((p) => [p.id, p.name]));
    return {
      data, viewer, actions, selectedStage: data.admissionStages.find((s) => s.stage_kind === "visa")?.stage_number ?? 1, openStepId: null, highlight: null,
      staffName: (id) => (id ? staff.get(id) ?? null : null),
      stepByCode: new Map(data.steps.map((s) => [s.code, s])), feeByCode: new Map(data.fees.map((f) => [f.code, f])),
      steps: indexSteps(data.dmsItems, data.admissionProgress.activated),
    };
  }, [data, viewer, router]);
  return (
    <CockpitContext value={ctx}>
      <UploadProvider serverFiles={data.dmsFiles}>{children}</UploadProvider>
    </CockpitContext>
  );
}

/** Vertical journey: the connector fills down to the current step, the current node pulses, upcoming steps stay quiet. */
function Timeline({ nodes, approved, studentId }: { nodes: JourneyNode[]; approved: boolean; studentId: string }) {
  const firstCurrent = nodes.findIndex((n) => n.state === "current");
  const [open, setOpen] = useState<string | null>(nodes[firstCurrent]?.key ?? null);
  return (
    <ol className="relative">
      {nodes.map((n, i) => {
        const done = n.state === "done", current = n.state === "current";
        const last = i === nodes.length - 1;
        const expandable = n.pending.length > 0;
        const isOpen = open === n.key;
        const Icon = n.kind === "departure" ? Plane : n.kind === "milestone" ? Stamp : FileCheck2;
        return (
          <li key={n.key} className="visa-rise relative flex gap-3.5 pb-1" style={{ animationDelay: `${i * 70}ms` }}>
            <div className="flex w-9 shrink-0 flex-col items-center">
              <span className="relative grid size-9 place-items-center">
                {current ? <span aria-hidden className="visa-ring absolute inset-0 rounded-full bg-blue-500/30" /> : null}
                <span className={cn("relative grid size-9 place-items-center rounded-full transition-all duration-300",
                  done && (approved ? "bg-emerald-500 text-white shadow-[0_6px_16px_-4px_rgba(16,185,129,0.6)]" : "bg-blue-600 text-white shadow-[0_6px_16px_-4px_rgba(37,99,235,0.6)]"),
                  current && "border-2 border-blue-600 bg-white text-blue-600 shadow-[0_6px_16px_-6px_rgba(37,99,235,0.5)]",
                  !done && !current && "border-2 border-slate-200 bg-white text-slate-400")}>
                  {done ? <Check size={16} strokeWidth={3} /> : n.state === "upcoming" && n.kind !== "step" ? <Lock size={13} /> : <Icon size={15} />}
                </span>
              </span>
              {!last ? (
                <span aria-hidden className="relative mt-1 w-[3px] flex-1 overflow-hidden rounded-full bg-slate-200">
                  {done ? <span className={cn("visa-grow-y absolute inset-0", approved ? "bg-emerald-500" : "bg-blue-600")} /> : null}
                  {current ? <span className="visa-flow-y absolute inset-x-0 top-0 h-1/2 rounded-full bg-blue-500" /> : null}
                </span>
              ) : null}
            </div>
            <div className={cn("min-w-0 flex-1 pb-4", last && "pb-1")}>
              <button type="button" disabled={!expandable} onClick={() => setOpen(isOpen ? null : n.key)} aria-expanded={expandable ? isOpen : undefined}
                className={cn("group flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left transition-colors",
                  current ? "bg-blue-50/70 ring-1 ring-blue-100" : expandable ? "hover:bg-slate-50" : "", !expandable && "cursor-default")}>
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-[13.5px] font-semibold", done || current ? "text-ink" : "text-ink-3")}>{n.label}</span>
                  <span className="block text-[11.5px] text-ink-3">
                    {done ? "Completed" : current ? "In progress — work here now" : n.kind === "departure" ? "Unlocks once the visa is issued" : "Upcoming"}
                    {n.kind === "step" && n.total > 0 ? <> · <span className="tabular font-medium text-ink-2">{n.done}/{n.total}</span> required</> : null}
                  </span>
                </span>
                {n.pending.length ? <span className="tabular rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200">{n.pending.length} pending</span> : null}
                {expandable ? <ChevronDown className={cn("size-4 shrink-0 text-ink-4 transition-transform duration-200", isOpen && "rotate-180")} /> : null}
              </button>
              {expandable ? (
                <div className={cn("grid transition-[grid-template-rows,opacity] duration-300 ease-[var(--ease-snappy)]", isOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
                  <ul className="min-h-0 space-y-1 overflow-hidden px-3">
                    {n.pending.map((p) => (
                      <li key={p.id} className="mt-1 flex items-center gap-2 rounded-lg bg-white px-2.5 py-1.5 text-[12.5px] text-ink-2 ring-1 ring-slate-900/[0.05]">
                        <span className={cn("size-1.5 shrink-0 rounded-full", p.status === "in_progress" ? "bg-blue-500" : "bg-amber-400")} />
                        <span className="min-w-0 flex-1 truncate font-medium">{p.title}</span>
                        <span className="shrink-0 text-[11px] text-ink-4">{p.payment ? "via Payments" : p.status === "in_progress" ? "In progress" : "Missing"}</span>
                        {p.payment ? <Link href={`/students/${studentId}?tab=payments`} className="text-blue-600 hover:text-blue-700" aria-label="Open Payments"><Wallet className="size-3.5" /></Link> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The student's visa-submission checklist (047: their own workflow template — Georgia 9, Russia 3), from the same
 * resolveVisaReadiness result as the board's X/N counter, so the panel and the table can never disagree.
 */
function ReadinessChecklist({ readiness }: { readiness: VisaReadiness }) {
  const view = visaDocsDisplay(readiness);
  const ready = view.tone === "ready";
  return (
    <section aria-label="Visa submission documents" className="rounded-2xl bg-white p-4 shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-slate-900/[0.04]">
      <header className="mb-2.5 flex items-center gap-2">
        <h3 className="min-w-0 flex-1 text-[13px] font-bold text-ink">Visa submission documents</h3>
        {view.showReadyBadge ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200/70">Ready</span> : null}
        <span className={cn("tabular text-[12.5px] font-semibold", ready ? "text-emerald-700" : view.tone === "empty" ? "text-ink-4" : "text-amber-700")} aria-label={view.ariaLabel}>{view.counter}</span>
      </header>
      {view.checklist.length ? (
        <ul className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
          {view.checklist.map((d) => (
            <li key={d.key} className={cn("flex min-w-0 items-center gap-2 text-[12.5px]", d.state === "uploaded" ? "text-ink" : d.state === "missing" ? "text-ink-3" : "text-amber-700")}>
              {d.state === "uploaded" ? <Check aria-hidden className="size-3.5 shrink-0 text-emerald-600" strokeWidth={3} />
                : d.state === "missing" ? <Circle aria-hidden className="size-3.5 shrink-0 text-slate-300" />
                : <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-amber-500" />}
              <span className="min-w-0 break-words sm:truncate">{d.label}</span>
              <span className="sr-only">{d.stateLabel}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {ready ? <p className="mt-2.5 text-[12px] font-medium text-emerald-700">{READY_FOR_VISA_LABEL}</p> : null}
      {view.warning ? <p className="mt-2.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[12px] leading-[1.4] text-amber-800 ring-1 ring-amber-200/70">{view.warning}</p> : null}
    </section>
  );
}

export function VisaDetail({ data, viewer, today, readiness = null }: { data: CockpitData; viewer: { id: string; role: AppRole }; today: string;
  /** The board's readiness for this student (same resolver, same records); null hides the checklist. */
  readiness?: VisaReadiness | null }) {
  const derived = useMemo(() => deriveVisa({
    activated: data.admissionProgress.activated, stages: data.admissionStages, steps: data.dmsSteps,
    items: data.dmsItems, visaRecord: data.visaRecord,
  }), [data]);
  const style = PHASE_STYLE[derived.phase];
  const record = summarizeVisaRecord(data.visaRecord, today);
  const o = data.overview;
  // Pending = the student's own visa-submission checklist (same as the X/N counter), not every visa-stage item.
  const docPending = readiness ? readiness.missingDocs.length : derived.pending.filter((p) => !p.payment).length;

  return (
    <VisaCockpitHost data={data} viewer={viewer}>
      <div className="space-y-4 pb-2">
        {/* Identity + live status */}
        <section className="relative overflow-hidden rounded-2xl bg-[#131726] p-4 text-white">
          <div aria-hidden className="visa-drift pointer-events-none absolute -right-10 -top-16 size-52 rounded-full opacity-40 blur-3xl" style={{ background: style.glow }} />
          <div className="relative flex items-center gap-3.5">
            <Avatar name={o.full_name} size="md" className="ring-2 ring-white/20" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[16px] font-bold leading-6 tracking-[-0.01em]">{o.full_name}</p>
              <p className="truncate text-[12px] text-white/60"><span className="figure">{o.student_code}</span> · {o.country_name} · {o.university_short_name}{o.course ? ` · ${o.course}` : ""}{o.intake ? ` · ${o.intake}` : ""}</p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <PhasePill phase={derived.phase} label={phaseLabel(derived.phase)} className="border-white/20 bg-white/10 text-white [&>span:first-child]:bg-white" />
                {derived.currentStage ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11.5px] font-medium text-white/80">{derived.currentStage.shortName}</span> : null}
              </div>
            </div>
            <Ring value={derived.percent} size={64} stroke={6} color={style.glow} track="rgba(255,255,255,0.14)" label="Visa journey progress">
              <span className="text-[15px] font-bold leading-none"><CountUp value={derived.percent} /><span className="text-[10px] font-semibold text-white/60">%</span></span>
            </Ring>
          </div>
          <div className="relative mt-3.5 flex flex-wrap items-center gap-2.5 rounded-xl bg-white/[0.08] px-3 py-2.5 ring-1 ring-white/10">
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-white/15"><Sparkles className="size-3.5" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-white/50">Next action</p>
              <p className="break-words text-[13px] font-semibold sm:truncate">{derived.nextAction}</p>
            </div>
            <span className="tabular shrink-0 text-[11.5px] text-white/60 max-[399px]:basis-full max-[399px]:pl-[2.375rem]">{docPending} {docPending === 1 ? "document" : "documents"} pending</span>
          </div>
        </section>

        {/* Visa outcome */}
        <section className={cn("flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 ring-1", data.visaRecord ? "bg-emerald-50/70 ring-emerald-200" : "bg-white ring-slate-900/[0.06]")}>
          <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl", data.visaRecord ? "bg-emerald-500 text-white" : "bg-slate-100 text-slate-400")}><Stamp className="size-[18px]" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold text-ink">{data.visaRecord ? "Visa on file" : derived.approved ? "Visa approved" : "Visa not issued yet"}</p>
            <p className="text-[12px] text-ink-3 sm:truncate">
              {data.visaRecord
                ? <>{record?.type ?? "Visa"} · <span className="figure">{record?.number ?? "number pending"}</span>{record?.expiry ? ` · valid until ${formatDate(record.expiry)}` : ""}</>
                : "Upload the issued visa below — dates are read automatically and stay editable."}
            </p>
          </div>
          {record?.validity ? <span className={cn("rounded-full px-2.5 py-1 text-[11.5px] font-semibold ring-1",
            record.validity.tone === "emerald" && "bg-white text-emerald-700 ring-emerald-200", record.validity.tone === "amber" && "bg-amber-50 text-amber-800 ring-amber-200",
            record.validity.tone === "rose" && "bg-rose-50 text-rose-700 ring-rose-200", record.validity.tone === "blue" && "bg-blue-50 text-blue-700 ring-blue-200")}>{record.validity.label}</span> : null}
        </section>

        {readiness ? <ReadinessChecklist readiness={readiness} /> : null}

        {/* Journey */}
        <section className="rounded-2xl bg-white p-4 shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-slate-900/[0.04]">
          <header className="mb-3 flex items-center justify-between">
            <h3 className="text-[13px] font-bold text-ink">Visa journey</h3>
            <span className="tabular text-[11.5px] text-ink-3">{derived.done}/{derived.total} milestones</span>
          </header>
          {derived.nodes.length ? <Timeline nodes={derived.nodes} approved={derived.approved} studentId={data.student.id} />
            : <p className="flex items-center gap-2 text-[12.5px] text-ink-3"><CircleAlert className="size-4" /> No visa steps are configured for this workflow.</p>}
        </section>

        {/* Work area: the SAME components as the Student Profile Visa tab */}
        <section aria-label="Visa documents" className="space-y-3">
          <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1">
            <div className="min-w-0">
              <h3 className="text-[13px] font-bold text-ink">Documents & uploads</h3>
              <p className="text-[12px] text-ink-3">Stored in the student&apos;s central repository · synced with the profile</p>
            </div>
            <Link href={`/students/${data.student.id}?tab=visa`} className="inline-flex min-h-10 items-center gap-1 text-[12.5px] sm:min-h-0 font-medium text-blue-600 hover:text-blue-700">
              Open profile <ExternalLink className="size-3.5" />
            </Link>
          </header>
          <TravelDocOcrCard docType="visa" initial={data.visaRecord} />
          <VisaProcessing />
        </section>

        <Link href={`/students/${data.student.id}`} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 text-[12.5px] font-medium text-ink-2 ring-1 ring-slate-900/[0.04] transition-colors hover:bg-slate-100">
          Full student profile, payments &amp; activity <ArrowRight className="size-4 text-ink-4" />
        </Link>
      </div>
    </VisaCockpitHost>
  );
}

export function VisaDetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading visa file" className="space-y-4">
      <div className="skeleton h-40 rounded-2xl" />
      <div className="skeleton h-16 rounded-2xl" />
      <div className="skeleton h-72 rounded-2xl" />
    </div>
  );
}
