"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Circle, TriangleAlert, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { pushOverlay } from "@/components/ui/overlay-stack";
import { READY_FOR_VISA_LABEL, visaDocsDisplay, type VisaDocsDisplay, type VisaReadiness } from "@/lib/visa-readiness";

type VisaChecklistEntry = VisaDocsDisplay["checklist"][number];

const CARD_W = 232;
/** Phones and touch screens get a tap-to-open bottom sheet instead of the hover card. */
const SHEET_QUERY = "(hover: none), (max-width: 639.98px)";

/**
 * Compact `X/N` visa-document counter for the Visa Management table (N from the student's workflow template: 9 for
 * Georgia, 3 for Russia, any future layout its own; all display rules in visaDocsDisplay). Muted / amber below N/N,
 * emerald with a "Ready" hint at N/N. Hover / focus shows uploaded vs missing documents (and any document missing from
 * the student's workflow) in a card portalled to <body>, so the table's rounded overflow never clips it. On touch /
 * phones a tap opens the same checklist as a viewport-safe bottom sheet (Esc, backdrop or × closes). Informational only.
 */
export function VisaDocsCell({ readiness }: { readiness: VisaReadiness }) {
  const view = visaDocsDisplay(readiness);
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; above: boolean } | null>(null);
  const [sheet, setSheet] = useState(false);
  const id = useId();

  const show = () => {
    if (sheet || window.matchMedia(SHEET_QUERY).matches) return;
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const above = window.innerHeight - r.bottom < 300 && r.top > 300;
    setPos({ top: above ? r.top - 6 : r.bottom + 6, left: Math.max(8, Math.min(r.right - CARD_W, window.innerWidth - CARD_W - 8)), above });
  };
  const hide = () => setPos(null);
  const openSheet = () => { if (window.matchMedia(SHEET_QUERY).matches) { setPos(null); setSheet(true); } };
  const ready = view.tone === "ready";
  const tone = ready ? "text-emerald-700" : view.tone === "empty" ? "text-ink-4" : "text-amber-700";
  const [count, total] = view.counter.split("/");

  return (
    <span ref={ref} tabIndex={0} role="button" aria-label={view.ariaLabel} aria-describedby={pos ? id : undefined} aria-haspopup="dialog" aria-expanded={sheet}
      onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}
      onClick={(e) => { e.stopPropagation(); openSheet(); }}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openSheet(); } }}
      className="-m-1.5 inline-flex cursor-default items-center gap-1 rounded-md p-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 touch:cursor-pointer max-sm:cursor-pointer">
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
          <Checklist items={view.checklist} />
          {ready ? <p className="mt-2 border-t border-white/10 pt-1.5 font-semibold text-emerald-300">{READY_FOR_VISA_LABEL}</p> : null}
          {view.warning ? <p className="mt-2 border-t border-white/10 pt-1.5 leading-[1.35] text-amber-200">{view.warning}</p> : null}
        </div>,
        document.body,
      ) : null}
      {sheet ? createPortal(<DocsSheet view={view} ready={ready} onClose={() => { setSheet(false); ref.current?.focus({ preventScroll: true }); }} />, document.body) : null}
    </span>
  );
}

function Checklist({ items, sheet = false }: { items: VisaChecklistEntry[]; sheet?: boolean }) {
  return (
    <ul className={sheet ? "divide-y divide-slate-100" : "space-y-0.5"}>
      {items.map((d) => (
        <li key={d.key} className={cn("flex min-w-0 items-center gap-1.5", sheet && "gap-3 py-3 text-[14px]",
          d.state === "uploaded" ? (sheet ? "text-ink" : "text-white") : d.state === "missing" ? (sheet ? "text-ink-3" : "text-white/55") : (sheet ? "text-amber-800" : "text-amber-300"))}>
          {d.state === "uploaded" ? <Check aria-hidden className={cn("shrink-0", sheet ? "size-4 text-emerald-600" : "size-3 text-emerald-300")} strokeWidth={3} />
            : d.state === "missing" ? <Circle aria-hidden className={cn("shrink-0", sheet ? "size-4 text-slate-300" : "size-3 text-white/35")} />
            : <TriangleAlert aria-hidden className={cn("shrink-0", sheet ? "size-4 text-amber-500" : "size-3 text-amber-300")} />}
          <span className={sheet ? "min-w-0 flex-1 break-words" : "truncate"}>{d.label}</span>
          {sheet ? <span className="shrink-0 text-[12px] text-ink-4">{d.stateLabel}</span> : <span className="sr-only">{d.stateLabel}</span>}
        </li>
      ))}
    </ul>
  );
}

function DocsSheet({ view, ready, onClose }: { view: VisaDocsDisplay; ready: boolean; onClose: () => void }) {
  const close = useEffectEvent(onClose);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const layer = pushOverlay();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && layer.isTop()) { e.stopPropagation(); close(); } };
    document.addEventListener("keydown", onKey);
    panel.current?.focus({ preventScroll: true });
    return () => { document.removeEventListener("keydown", onKey); layer.pop(); };
  }, []);
  return (
    <div className="fixed inset-0 z-[80]" onClick={(e) => e.stopPropagation()}>
      <div aria-hidden onClick={onClose} className="absolute inset-0 bg-slate-950/45 animate-fade-in" />
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="absolute inset-x-0 bottom-0 flex max-h-[80dvh] flex-col rounded-t-2xl bg-surface pb-[env(safe-area-inset-bottom)] shadow-overlay outline-none animate-pop-in sm:bottom-2 sm:rounded-2xl sm:inset-x-auto sm:left-1/2 sm:w-[24rem] sm:-translate-x-1/2">
        <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
          <p id={titleId} className="min-w-0 flex-1 text-[16px] font-semibold text-ink sm:text-[14px]">Visa documents</p>
          <span className={cn("tabular-nums text-[13px] font-semibold", ready ? "text-emerald-700" : "text-ink-3")}>{view.counter}</span>
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-1 grid size-10 place-items-center rounded-full text-ink-3 hover:bg-slate-100"><X className="size-4" /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-3">
          <Checklist items={view.checklist} sheet />
          {ready ? <p className="mt-1 rounded-lg bg-emerald-50 px-3 py-2 text-[12.5px] font-semibold text-emerald-700">{READY_FOR_VISA_LABEL}</p> : null}
          {view.warning ? <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] leading-[1.4] text-amber-800">{view.warning}</p> : null}
        </div>
      </div>
    </div>
  );
}
