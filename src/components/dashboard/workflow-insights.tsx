"use client";

import { AlertTriangle, ArrowRight, Activity } from "lucide-react";
import type { StepBar, StepInsights } from "@/lib/command-center";
import { cn } from "@/lib/utils";
import { CC_CARD, Pill, pct } from "./cc-shared";

const BAR: Record<StepBar["tier"], string> = {
  bottleneck: "bg-rose-500",
  elevated: "bg-amber-400",
  normal: "bg-blue-500",
};

export function WorkflowInsights({ insights, scopeLabel, selected, onSelect }: {
  insights: StepInsights | undefined;
  scopeLabel: string;
  selected: string | null;
  onSelect: (bar: StepBar | null) => void;
}) {
  const data = insights ?? { mode: "stages" as const, bars: [], inFlight: 0, pendingActivation: 0, completed: 0 };
  const max = Math.max(1, ...data.bars.map((b) => b.count));
  const busiest = data.bars.reduce<StepBar | null>((m, b) => (!m || b.count > m.count ? b : m), null);
  const focus = (selected ? data.bars.find((b) => b.key === selected) : null) ?? busiest;
  const unit = data.mode === "stages" ? "stage" : "step";

  return (
    <section className={cn(CC_CARD, "flex min-w-0 sm:min-h-[18rem] flex-col overflow-hidden lg:min-h-0 lg:flex-[45]")}>
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-3 px-4 pt-4 sm:flex-nowrap sm:gap-2 sm:pt-3">
        <span className="hidden size-7 shrink-0 place-items-center rounded-lg sm:grid bg-slate-100 text-slate-600"><Activity className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold leading-5 text-ink sm:text-[14px] sm:font-bold"><span className="sm:hidden">Workflow load</span><span className="max-sm:hidden">Current-Step & Next-Step Insights</span></h2>
          <p className="truncate text-[12.5px] leading-[18px] text-ink-3 sm:text-[11.5px] sm:leading-4">
            {scopeLabel} · {data.mode === "stages" ? "grouped by major stage" : "exact workflow steps"}
          </p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-1.5 text-[11px] tabular-nums sm:w-auto sm:shrink-0 sm:flex-nowrap">
          <Pill tone="blue" title="Activated students with an open step">{data.inFlight} in flight</Pill>
          <Pill tone="slate">{data.pendingActivation} pending activation</Pill>
          <Pill tone="emerald">{data.completed} completed</Pill>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 gap-4 px-4 pt-3 pb-4 max-sm:flex-col sm:gap-3 sm:pt-2 sm:pb-3">
        <ul className="min-h-0 min-w-0 flex-1 space-y-0.5 max-sm:-mx-2 sm:max-h-[22rem] sm:overflow-y-auto sm:overscroll-contain sm:pr-1 lg:max-h-none" aria-label={`Students per ${unit}`}>
          {data.bars.map((b) => {
            const on = selected === b.key;
            return (
              <li key={b.key}>
                <button type="button" onClick={() => onSelect(on ? null : b)} aria-pressed={on}
                  title={`${b.label}${b.context ? ` · ${b.context}` : ""}: ${b.count} student${b.count === 1 ? "" : "s"}${b.next ? ` · next ${b.next}` : ""} — tap to filter the queue`}
                  className={cn("grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 rounded-lg px-2 py-2.5 text-left active:bg-slate-50 sm:grid-cols-[2.25rem_minmax(0,11rem)_minmax(0,1fr)_1.75rem] sm:gap-2 sm:px-1.5 sm:py-1 text-[13px] sm:text-[12px] transition-colors duration-150",
                    on ? "bg-amber-50 ring-1 ring-inset ring-amber-200" : "hover:bg-slate-50",
                    selected && !on && "opacity-55")}>
                  <span className={cn("figure rounded-md px-1 text-center text-[10.5px] font-semibold leading-[18px] max-sm:hidden",
                    b.visa ? "bg-indigo-50 text-indigo-700" : "bg-slate-100 text-slate-600")}>{b.marker}</span>
                  <span className="min-w-0 leading-tight">
                    <span className="block truncate font-medium text-ink">{b.label}</span>
                    {b.context ? <span className="block truncate text-[10.5px] text-ink-4 max-sm:mt-0.5 max-sm:text-[11.5px]">{b.context}</span> : null}
                  </span>
                  <span className="relative h-2 overflow-hidden rounded-full bg-slate-100 max-sm:order-last max-sm:col-span-2 max-sm:h-1.5">
                    <span className={cn("absolute inset-y-0 left-0 rounded-full transition-[width] duration-500 ease-out", BAR[b.tier])} style={{ width: `${(b.count / max) * 100}%` }} />
                  </span>
                  <span className="flex items-center justify-end gap-0.5 tabular-nums font-semibold text-ink">
                    {b.tier === "bottleneck" ? <AlertTriangle className="size-3 text-rose-500" aria-label="Bottleneck" /> : null}
                    {b.count}
                  </span>
                </button>
              </li>
            );
          })}
          {!data.bars.length ? <li className="px-1.5 py-4 text-[12.5px] text-ink-3">No activated students with an open {unit} in this scope.</li> : null}
        </ul>

        <aside className="grid w-full shrink-0 grid-cols-2 gap-2 sm:flex sm:w-52 sm:flex-col xl:w-56">
          {focus ? (
            <>
              <div className={cn("rounded-xl px-3 py-2 ring-1 ring-inset",
                focus.tier === "bottleneck" ? "bg-rose-50/70 ring-rose-200/70" : focus.tier === "elevated" ? "bg-amber-50/70 ring-amber-200/70" : "bg-slate-50 ring-slate-200/70")}>
                <p className={cn("flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-[0.06em]",
                  focus.tier === "bottleneck" ? "text-rose-700" : focus.tier === "elevated" ? "text-amber-800" : "text-slate-600")}>
                  {focus.tier === "bottleneck" ? <><AlertTriangle className="size-3" /> Bottleneck</> : focus.tier === "elevated" ? "Elevated load" : selected ? "Selected cohort" : "Normal progress"}
                </p>
                <p className="mt-0.5 line-clamp-2 text-[12.5px] font-semibold leading-4 text-ink" title={focus.label}>{focus.label}</p>
                <p className="mt-0.5 tabular-nums text-[11px] text-ink-3">
                  {focus.count} student{focus.count === 1 ? "" : "s"} · {pct(focus.count, data.inFlight)}% of in-flight
                </p>
              </div>
              <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-inset ring-slate-200/80">
                <p className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-blue-700">Next required step</p>
                <p className="mt-0.5 flex items-start gap-1 text-[12px] font-medium leading-4 text-ink" title={focus.next ?? undefined}>
                  <ArrowRight className="mt-px size-3.5 shrink-0 text-blue-500" />
                  <span className="line-clamp-2">{focus.next ?? "—"}</span>
                </p>
              </div>
            </>
          ) : (
            <p className="col-span-2 rounded-xl bg-slate-50 px-3 py-3 text-[12px] text-ink-3">Nothing in flight here yet.</p>
          )}
        </aside>
      </div>
    </section>
  );
}
