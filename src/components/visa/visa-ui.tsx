"use client";

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import type { JourneyNode, VisaPhase } from "@/lib/visa-model";

/** One palette for the whole module: slate → blue → amber → emerald follows the visa pipeline left to right. */
export const PHASE_STYLE: Record<VisaPhase, { bar: string; dot: string; pill: string; text: string; glow: string }> = {
  pending_activation: { bar: "bg-slate-400", dot: "bg-slate-400", pill: "border-slate-200 bg-slate-100 text-slate-600", text: "text-slate-500", glow: "#94a3b8" },
  not_started: { bar: "bg-sky-400", dot: "bg-sky-400", pill: "border-sky-200 bg-sky-50 text-sky-700", text: "text-sky-600", glow: "#38bdf8" },
  preparing: { bar: "bg-blue-600", dot: "bg-blue-600", pill: "border-blue-200 bg-blue-50 text-blue-700", text: "text-blue-600", glow: "#2563eb" },
  awaiting: { bar: "bg-amber-400", dot: "bg-amber-500", pill: "border-amber-200 bg-amber-50 text-amber-800", text: "text-amber-600", glow: "#f59e0b" },
  approved: { bar: "bg-emerald-500", dot: "bg-emerald-500", pill: "border-emerald-200 bg-emerald-50 text-emerald-700", text: "text-emerald-600", glow: "#10b981" },
};

export function PhasePill({ phase, label, className }: { phase: VisaPhase; label: string; className?: string }) {
  const s = PHASE_STYLE[phase];
  return (
    <span className={cn("inline-flex h-[22px] max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-[11.5px] font-semibold", s.pill, className)}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", s.dot)} />
      <span className="truncate">{label}</span>
    </span>
  );
}

/** Eased count-up; renders the final value immediately for reduced-motion users and on the server. */
export function useCountUp(target: number, duration = 700) {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || from.current === target) { from.current = target; return void setValue(target); }
    const start = performance.now();
    const origin = from.current;
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      setValue(Math.round(origin + (target - origin) * (1 - Math.pow(1 - t, 3))));
      if (t < 1) raf = requestAnimationFrame(tick); else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return value;
}

export function CountUp({ value, className }: { value: number; className?: string }) {
  return <span className={cn("tabular", className)}>{useCountUp(value).toLocaleString("en-IN")}</span>;
}

/** Circular gauge with an animated sweep. `track` / `stroke` are CSS colours so it works on dark and light surfaces. */
export function Ring({ value, size = 64, stroke = 6, color, track, children, label }: {
  value: number; size?: number; stroke?: number; color: string; track: string; children?: React.ReactNode; label: string;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, value));
  const [shown, setShown] = useState(0);
  useEffect(() => { const id = requestAnimationFrame(() => setShown(pct)); return () => cancelAnimationFrame(id); }, [pct]);
  return (
    <div role="img" aria-label={`${label}: ${pct}%`} className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - shown / 100)} style={{ transition: "stroke-dashoffset 900ms cubic-bezier(0.2,0,0,1)" }} />
      </svg>
      <div className="absolute inset-0 grid place-items-center">{children}</div>
    </div>
  );
}

/**
 * Compact journey track for list rows: one node per step, connectors fill as steps complete, the current node
 * pulses and its connector carries a moving flow. Every node carries its label for hover / screen readers.
 */
export function MiniTrack({ nodes, approved }: { nodes: JourneyNode[]; approved: boolean }) {
  return (
    <ol className="flex w-full max-w-[210px] items-center" aria-label="Visa journey">
      {nodes.map((n, i) => {
        const done = n.state === "done";
        const current = n.state === "current";
        const tone = approved ? "bg-emerald-500" : "bg-blue-600";
        return (
          <li key={n.key} className={cn("flex items-center", i < nodes.length - 1 && "flex-1")} title={`${n.label} · ${done ? "Completed" : current ? "In progress" : "Upcoming"}${n.total > 1 ? ` (${n.done}/${n.total})` : ""}`}>
            <span className="relative grid size-3.5 shrink-0 place-items-center">
              {current ? <span aria-hidden className="visa-ring absolute inset-0 rounded-full bg-blue-500/40" /> : null}
              <span className={cn("relative grid size-3.5 place-items-center rounded-full transition-colors duration-300",
                done ? tone : current ? "border-2 border-blue-600 bg-white" : "border-[1.5px] border-slate-300 bg-white")}>
                {done ? <Check className="size-2.5 text-white" strokeWidth={4} /> : null}
              </span>
              <span className="sr-only">{n.label}: {n.state}</span>
            </span>
            {i < nodes.length - 1 ? (
              <span aria-hidden className="relative mx-0.5 h-[3px] min-w-2 flex-1 overflow-hidden rounded-full bg-slate-200">
                {done ? <span className={cn("visa-grow-x absolute inset-0 rounded-full", tone)} /> : null}
                {current ? <span className="visa-flow absolute inset-y-0 left-0 w-1/2 rounded-full bg-blue-500" /> : null}
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
