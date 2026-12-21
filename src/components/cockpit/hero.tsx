"use client";

import { useRef, useTransition, type ComponentProps } from "react";
import { useRevealActiveTab } from "@/hooks/use-reveal-active-tab";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Building2, ChevronDown, Ellipsis, GraduationCap, MapPin, Link2, PauseCircle, PencilLine, PlayCircle, RefreshCw, Trash2, Undo2, UserCog } from "lucide-react";
import { CopyableChip } from "@/components/ui/copyable-chip";
import { Popover } from "@/components/ui/popover";
import { StatusBadge } from "@/components/ui/status-badge";
import { isMinor } from "@/lib/student-metrics";
import { testScheduleBadge } from "@/components/dms/workspace";
import { neetBadge } from "@/components/students/student-fields";
import { cn, initials } from "@/lib/utils";
import { isStepLayout, liveSteps, stageLabel } from "@/lib/dms";
import { formatShortDateTime } from "@/lib/utils";
import { COCKPIT_TABS, useCockpit, type CockpitTab } from "./context";

const menuItemBase = "flex h-11 sm:h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] [&_svg]:size-4";
const pill = "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors duration-150";

/** Solid blue pill CTA: Log Admission Fee until activated, then Open current stage. */
export function PrimaryCta({ className }: { className?: string }) {
  const { data, actions } = useCockpit();
  const gateFee = data.fees.find((f) => f.is_gate);
  const cta = cn(pill, "h-9 bg-blue-600 px-4 text-white shadow-[0_4px_14px_rgba(37,99,235,0.3)] hover:bg-blue-700 [&_svg]:size-4", className);

  if (!data.student.gate0_cleared_at && gateFee && data.student.status === "active") {
    const pendingSum = data.transactions.filter((t) => t.student_fee_id === gateFee.id && t.status === "pending_verification").reduce((n, t) => n + Number(t.amount), 0);
    if (Number(gateFee.amount) - Number(gateFee.amount_paid) - pendingSum > 0)
      return <button type="button" className={cta} onClick={() => actions.logPayment(gateFee)}>Log {gateFee.name} <ArrowRight /></button>;
    return <StatusBadge tone="amber" label="Awaiting verification" />;
  }
  if (isStepLayout(data.dmsLayout)) {
    // 031: open the next incomplete step's drawer directly (its number is derived, never hard-coded).
    const step = liveSteps(data.dmsSteps).find((x) => x.status !== "completed");
    return step ? <button type="button" className={cta} onClick={() => actions.openStep(step.step_item_id)}>Open Step {stageLabel(step.number)} <ArrowRight /></button> : null;
  }
  const stage = data.admissionStages.find((s) => s.status === "in_progress");
  return stage ? <button type="button" className={cta} onClick={() => actions.selectStage(stage.stage_number)}>Open current stage <ArrowRight /></button> : null;
}

/** Nationality is stored as a demonym ("Indian"); the route label needs the country ("India"). */
const DEMONYM_COUNTRY: Record<string, string> = {
  indian: "India", nepali: "Nepal", nepalese: "Nepal", bangladeshi: "Bangladesh", "sri lankan": "Sri Lanka",
  bhutanese: "Bhutan", pakistani: "Pakistan", maldivian: "Maldives", afghan: "Afghanistan",
};
export const originCountry = (residence: string | null, nationality: string | null) =>
  residence?.trim() || (nationality?.trim() ? DEMONYM_COUNTRY[nationality.trim().toLowerCase()] ?? nationality.trim() : "") || "India";

const TAG = "h-auto rounded-md border-0 px-2.5 py-1 text-[12px] font-medium";

/** Every student action in one menu: "Action" button beside the tabs (sm+), "…" in the phone header (which adds Refresh). */
function ActionsMenu({ trigger, onRefresh }: { trigger: ComponentProps<typeof Popover>["trigger"]; onRefresh?: () => void }) {
  const { data, actions } = useCockpit();
  const s = data.student;
  const danger = cn(menuItemBase, "text-rose-700 hover:bg-rose-50 hover:text-rose-800 [&_svg]:text-rose-600");
  const menuItem = cn(menuItemBase, "text-ink-2 hover:bg-slate-50 hover:text-ink [&_svg]:text-ink-3");
  return (
    <Popover align="end" trigger={trigger}>
      {(close) => (
        <div role="menu" className="w-full sm:w-56">
          {onRefresh ? <button role="menuitem" type="button" className={menuItem} onClick={() => (close(), onRefresh())}><RefreshCw /> Refresh</button> : null}
          <button role="menuitem" type="button" className={menuItem} onClick={() => (close(), actions.openEdit())}><PencilLine /> Edit student</button>
          <button role="menuitem" type="button" className={menuItem} onClick={() => (close(), actions.openReassign())}><UserCog /> Reassign executive</button>
          <button role="menuitem" type="button" className={menuItem} onClick={() => (close(), actions.openPartner())}><Link2 /> Link partner ID</button>
          {s.status !== "completed" && s.status !== "refunded" ? (
            <button role="menuitem" type="button" className={menuItem} onClick={() => (close(), actions.openStatus())}>
              {s.status === "active" ? <PauseCircle /> : <PlayCircle />} {s.status === "active" ? "Put on hold" : "Reactivate"}
            </button>
          ) : null}
          <div className="my-1 h-px bg-line-soft" />
          {s.status !== "refunded" ? (
            <button role="menuitem" type="button" className={danger} onClick={() => (close(), actions.openRefund())}><Undo2 /> Mark as Refunded</button>
          ) : null}
          <button role="menuitem" type="button" className={cn(danger, "font-medium")} onClick={() => (close(), actions.openDelete())}><Trash2 /> Delete Student</button>
        </div>
      )}
    </Popover>
  );
}

/** Unified hero card: sky-gradient identity banner + attached underline tab strip. */
export function StudentHeader({ tab, counts }: { tab: CockpitTab; counts: Partial<Record<CockpitTab, number>> }) {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const { data, actions } = useCockpit();
  const { student: s, overview: o } = data;
  const minor = isMinor(s.date_of_birth, data.today);
  const neet = neetBadge(s.neet_qualification);
  const ts = testScheduleBadge(s.test_schedule_status);
  const origin = originCountry(s.residential_country, s.nationality);

  // Current step (step layouts) or current stage, derived from the student's own workflow.
  const numbered = isStepLayout(data.dmsLayout) ? liveSteps(data.dmsSteps) : [];
  const nextStep = numbered.find((x) => x.status !== "completed");
  const stage = data.admissionStages.find((x) => x.status === "in_progress");
  const progressLabel = !data.admissionProgress.activated ? null
    : numbered.length ? (nextStep ? `Step ${stageLabel(nextStep.number)} of ${numbered.length}` : "All steps complete")
    : stage ? `Stage ${stageLabel(stage.stage_number)} of ${data.admissionStages.length}` : "All stages complete";
  const route = [origin, o.country_name].filter(Boolean).join(" → ");
  const strip = useRef<HTMLElement>(null);
  useRevealActiveTab(strip, tab);
  const course = [o.course, o.intake].filter(Boolean).join(" · ");

  return (
    <header className="flex shrink-0 flex-col lg:max-h-[360px] lg:shrink lg:grow rounded-2xl bg-white shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-slate-900/[0.04] max-sm:-mx-4 max-sm:-mt-4 max-sm:rounded-none max-sm:shadow-none max-sm:ring-0 max-sm:border-b max-sm:border-line">
      {/* Phones: name · one status · one line of facts · "…" menu. NEET, test and course details sit in Overview. */}
      <div className="flex items-start gap-3 px-4 pb-0.5 pt-4 sm:hidden">
        <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-full bg-blue-50 text-[15px] font-semibold text-blue-700">{initials(o.full_name)}</span>
        <div className="min-w-0 flex-1">
          <h1 className="break-words text-[18px] font-semibold leading-6 tracking-[-0.015em] text-ink">{o.full_name}</h1>
          <p className="mt-0.5 flex min-w-0 items-center text-[13px] text-ink-3">
            <span className="truncate">{o.university_name}</span>
            {o.country_name ? <span className="shrink-0">{o.university_name ? <span aria-hidden className="px-1 text-ink-4">·</span> : null}{o.country_name}</span> : null}
          </p>
          <div className="flex min-w-0 items-center gap-2.5">
            <CopyableChip value={o.student_code} label="Student ID" className="h-9 shrink-0 border-0 bg-transparent px-0 text-[12.5px] text-ink-3 active:bg-transparent" />
            <StatusBadge status={s.status} size="xs" className="shrink-0 rounded-full border-0" />
          </div>
        </div>
        <ActionsMenu onRefresh={() => start(() => router.refresh())} trigger={({ open, toggle }) => (
          <button type="button" onClick={toggle} aria-expanded={open} aria-haspopup="menu" aria-label="Student actions"
            className="-mr-2 -mt-1.5 grid size-10 shrink-0 place-items-center rounded-lg text-ink-2 active:bg-slate-100">
            {refreshing ? <RefreshCw className="size-5 animate-spin" /> : <Ellipsis className="size-5" />}
          </button>
        )} />
      </div>

      <div className="max-sm:hidden relative flex flex-col overflow-hidden rounded-t-2xl border-b border-slate-200/80 bg-white px-4 pb-4 pt-3 antialiased sm:px-7 sm:pb-5 sm:pt-4 lg:min-h-[190px] lg:flex-1">
        {/* ultra-subtle monochrome line-art, right edge only */}
        <svg aria-hidden viewBox="0 0 360 200" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" className="pointer-events-none absolute bottom-0 right-0 h-full max-h-[200px] w-auto text-slate-900 opacity-[0.12] max-sm:opacity-[0.06]">
          <path d="M20 200V140h70v60M35 140V120h40v20M55 120V104M105 200V90h60v110M120 110h30M120 130h30M120 150h30M120 170h30M180 200V120h50v80" />
          <path d="M240 200C250 150 280 120 330 118M240 200C280 190 320 170 350 130M300 200V150" />
          <circle cx="300" cy="62" r="34" /><path d="M266 62h68M300 28c-16 18-16 50 0 68M300 28c16 18 16 50 0 68" />
        </svg>

        <div className="relative mb-3 flex items-center justify-between gap-3">
          <Link href="/students" className="inline-flex h-9 items-center text-[13px] font-medium text-slate-500 sm:h-auto transition-colors hover:text-slate-800">← Back to List</Link>
          <button type="button" onClick={() => start(() => router.refresh())} disabled={refreshing} aria-label="Refresh"
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[13px] sm:h-auto sm:px-3.5 sm:py-2 font-medium text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-70">
            <RefreshCw className={cn("size-4", refreshing && "animate-spin")} /> Refresh
          </button>
        </div>

        <div className="relative my-auto flex items-start gap-3 sm:items-center sm:gap-5">
          <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-full border-2 border-slate-200/90 bg-white text-[17px] min-[400px]:size-14 min-[400px]:text-[20px] sm:size-[92px] sm:text-[28px] font-bold text-[#1D4ED8] shadow-xs">{initials(o.full_name)}</span>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
              <h1 className="min-w-0 break-words text-[21px] font-bold leading-tight sm:truncate sm:text-[32px] sm:leading-none tracking-[-0.02em] text-slate-900" title={o.full_name}>{o.full_name}</h1>
              <CopyableChip value={o.student_code} label="Student ID" className="h-auto max-w-full gap-2 rounded-lg border border-slate-200 bg-slate-50/60 px-2.5 py-1.5 font-mono text-[12.5px] sm:px-3 sm:text-[13px] font-medium text-slate-600" />
            </div>
            <div className="mt-2.5 space-y-1.5 text-[13px] font-normal text-slate-600 sm:text-[14px]">
              <p className="flex min-w-0 items-center gap-2">
                <Building2 className="size-4 shrink-0 text-slate-400" />
                <span className="min-w-0 max-sm:line-clamp-2 sm:truncate" title={o.university_name ?? undefined}>{o.university_name}</span>
              </p>
              <p className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                {course ? <span className="inline-flex min-w-0 items-center gap-2"><GraduationCap className="size-4 shrink-0 text-slate-400" />{course}</span> : null}
                <span className="inline-flex min-w-0 items-center gap-2"><MapPin className="size-4 shrink-0 text-slate-400" /><span className="min-w-0 break-words">{route}</span></span>
              </p>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-1.5 max-sm:-ml-[calc(3rem+0.75rem)] min-[400px]:max-sm:-ml-[calc(3.5rem+0.75rem)] sm:gap-2">
              <StatusBadge status={s.status} size="xs" className={TAG} />
              {minor ? <StatusBadge tone="amber" size="xs" label="Minor (U18)" className={TAG} /> : null}
              <span className={cn(TAG, "inline-flex items-center", neet.label.startsWith("MD") ? "bg-purple-50 text-purple-700" : neet.className)}>{"⇄ "}{neet.label}</span>
              {progressLabel ? <span className={cn(TAG, "inline-flex items-center bg-blue-50 text-blue-700")}>{progressLabel}</span> : null}
              <button type="button" onClick={() => actions.selectStage(1)} title={`Test Schedule · managed in Stage 01 · Onboarding${s.test_schedule_at ? ` · ${formatShortDateTime(s.test_schedule_at)}` : ""}`} className="inline-flex">
                <StatusBadge size="xs" dot={false} tone={ts.tone} label={`Test · ${ts.label}`} className={TAG} />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="flex h-12 shrink-0 items-center justify-between gap-2 rounded-b-2xl bg-white pl-3 pr-2 max-sm:h-11 max-sm:rounded-none max-sm:p-0 sm:gap-4 sm:px-7">
        <nav ref={strip} role="tablist" aria-label="Student views" className="flex h-full min-w-0 items-center gap-3.5 max-sm:gap-5 max-sm:px-4 max-sm:scroll-px-4 overflow-x-auto overscroll-x-contain [scrollbar-width:none] min-[1440px]:gap-6 [&::-webkit-scrollbar]:hidden">
          {COCKPIT_TABS.map((t) => {
            const active = t.value === tab;
            return (
              <button key={t.value} type="button" role="tab" aria-selected={active} onClick={() => actions.goTab(t.value)}
                className={cn("flex h-full shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-0.5 text-[14px] font-medium transition-colors",
                  active ? "border-blue-600 text-blue-600" : "border-transparent text-slate-600 max-sm:text-ink-3 hover:text-slate-900")}>
                {t.label}
                {counts[t.value] ? <span className="tabular rounded-full bg-slate-100 px-1.5 text-[10.5px] leading-4 text-slate-500">{counts[t.value]}</span> : null}
              </button>
            );
          })}
        </nav>
        <div aria-hidden className="ml-auto h-5 w-px shrink-0 bg-slate-200 max-sm:hidden sm:mr-4" />
        <div className="flex max-sm:hidden">
          <ActionsMenu trigger={({ open, toggle }) => (
            <button type="button" onClick={toggle} aria-expanded={open} aria-haspopup="menu"
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 text-[13px] sm:h-auto sm:px-3.5 sm:py-1.5 font-medium text-slate-700 hover:bg-slate-50">
              Action <ChevronDown className={cn("size-3.5 transition-transform duration-150", open && "rotate-180")} />
            </button>
          )} />
        </div>
      </div>
    </header>
  );
}
