"use client";

import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Circle, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { READY_FOR_VISA_LABEL, visaDocsDisplay, type VisaReadiness } from "@/lib/visa-readiness";

const CARD_W = 232;

/**
 * Compact `X/N` visa-document counter for the Visa Management table (N from the student's workflow template: 9 for
 * Georgia, 3 for Russia, any future layout its own; all display rules in visaDocsDisplay). Muted / amber below N/N, emerald with a "Ready" hint at N/N. Hover / focus shows uploaded vs
 * missing documents (and any document missing from the student's workflow) in a card portalled to <body>, so the
 * table's rounded overflow never clips it. Informational only.
 */
export function VisaDocsCell({ readiness }: { readiness: VisaReadiness }) {
  const view = visaDocsDisplay(readiness);
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; above: boolean } | null>(null);
  const id = useId();

  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const above = window.innerHeight - r.bottom < 300 && r.top > 300;
    setPos({ top: above ? r.top - 6 : r.bottom + 6, left: Math.max(8, Math.min(r.right - CARD_W, window.innerWidth - CARD_W - 8)), above });
  };
  const hide = () => setPos(null);
  const ready = view.tone === "ready";
  const tone = ready ? "text-emerald-700" : view.tone === "empty" ? "text-ink-4" : "text-amber-700";
  const [count, total] = view.counter.split("/");

  return (
    <span ref={ref} tabIndex={0} aria-label={view.ariaLabel} aria-describedby={pos ? id : undefined}
      onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} onClick={(e) => e.stopPropagation()}
      className="inline-flex cursor-default items-center gap-1 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40">
      <span className={cn("tabular-nums text-[12.5px] font-semibold", tone)}>
        {count}<span className={cn("font-medium", ready ? "text-emerald-600/70" : "text-ink-4")}>/{total}</span>
      </span>
      {view.showReadyBadge ? <span className="rounded-full bg-emerald-50 px-1.5 py-px text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/70">Ready</span> : null}
      {view.warning ? <TriangleAlert aria-hidden className="size-3 text-amber-500" /> : null}

      {pos ? createPortal(
        <div id={id} role="tooltip" style={{ top: pos.top, left: pos.left, width: CARD_W }}
          className={cn("pointer-events-none fixed z-[70] rounded-lg bg-ink px-3 py-2.5 text-[12px] text-white shadow-lg", pos.above && "-translate-y-full")}>
          <p className="mb-1.5 flex items-center justify-between font-semibold">
            <span>Visa documents</span>
            <span className={cn("tabular-nums", ready ? "text-emerald-300" : "text-white/70")}>{view.counter}</span>
          </p>
          <ul className="space-y-0.5">
            {view.checklist.map((d) => (
              <li key={d.key} className={cn("flex items-center gap-1.5", d.state === "uploaded" ? "text-white" : d.state === "missing" ? "text-white/55" : "text-amber-300")}>
                {d.state === "uploaded" ? <Check aria-hidden className="size-3 shrink-0 text-emerald-300" strokeWidth={3} />
                  : d.state === "missing" ? <Circle aria-hidden className="size-3 shrink-0 text-white/35" />
                  : <TriangleAlert aria-hidden className="size-3 shrink-0 text-amber-300" />}
                <span className="truncate">{d.label}</span>
                <span className="sr-only">{d.stateLabel}</span>
              </li>
            ))}
          </ul>
          {ready ? <p className="mt-2 border-t border-white/10 pt-1.5 font-semibold text-emerald-300">{READY_FOR_VISA_LABEL}</p> : null}
          {view.warning ? <p className="mt-2 border-t border-white/10 pt-1.5 leading-[1.35] text-amber-200">{view.warning}</p> : null}
        </div>,
        document.body,
      ) : null}
    </span>
  );
}
