"use client";

import { useEffect, useEffectEvent, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, Calculator, Lock, RefreshCw, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  PINNED_CURRENCIES,
  PROCESSING_FEE_INR,
  SWIFT_FEE_INR,
  currencySymbol,
  formatMoney,
  formatRate,
  parseDecimal,
  type ForexErrorResponse,
  type ForexPairResponse,
} from "@/lib/forex";
import { cn, formatDateTime } from "@/lib/utils";

const noop = () => () => {};
const SOURCES = PINNED_CURRENCIES.filter((c) => c !== "INR");
const round2 = (n: number) => Math.round(n * 100) / 100;

export type ForexApplyResult = {
  /** Foreign amount in USD (null when the source currency is not USD, so a USD field is never overwritten). */
  usd: number | null;
  /** INR to pay: converted amount, plus Processing/SWIFT fees when they were included. */
  inr: number;
};

type Quote = { key: string; data: ForexPairResponse | null; error: string | null };

/** Live pair quote from /api/forex/rates (server-cached; `nonce` > 0 bypasses the cache). */
function useQuote(from: string, enabled: boolean, nonce: number) {
  const [quote, setQuote] = useState<Quote>({ key: "", data: null, error: null });
  const key = `${from}:${nonce}`;
  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    (async () => {
      try {
        const qs = new URLSearchParams({ base: from, target: "INR" });
        if (nonce > 0) qs.set("refresh", "1");
        const res = await fetch(`/api/forex/rates?${qs}`, { cache: "no-store", signal: ctrl.signal });
        const body = (await res.json().catch(() => null)) as ForexPairResponse | ForexErrorResponse | null;
        if (ctrl.signal.aborted) return;
        if (!res.ok || !body || "error" in body) {
          setQuote({ key, data: null, error: body && "error" in body ? body.error.message : "Live rates are unavailable right now." });
        } else setQuote({ key, data: body, error: null });
      } catch {
        if (!ctrl.signal.aborted) setQuote({ key, data: null, error: "Could not reach the rates service." });
      }
    })();
    return () => ctrl.abort();
  }, [from, enabled, nonce, key]);
  const current = quote.key === key;
  return { data: current ? quote.data : null, error: current ? quote.error : null, loading: enabled && !current };
}

/**
 * In-place Forex calculator for payment loggers. Opens over the active payment drawer without navigation or
 * reloads; the payment form keeps every value it already holds (component, mode, reference, date, notes, files).
 * "Apply to Payment" hands the result to `onApply`, which writes only the amount field(s) it is given.
 */
export function InPlaceForexModal({ open, onClose, initialAmount, onApply, applyUsd = true }: {
  open: boolean;
  onClose: () => void;
  /** Prefills the foreign amount (e.g. the logger's current USD amount). */
  initialAmount?: string;
  onApply: (result: ForexApplyResult) => void;
  /** false = the logger has no USD field (INR-only fee): only INR is applied. */
  applyUsd?: boolean;
}) {
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [from, setFrom] = useState("USD");
  const [amountInput, setAmountInput] = useState("");
  const [rateInput, setRateInput] = useState<string | null>(null);
  const [markupOn, setMarkupOn] = useState(false);
  const [markupInput, setMarkupInput] = useState("1.00");
  const [feesOn, setFeesOn] = useState(false);
  const [nonce, setNonce] = useState(0);
  const quote = useQuote(from, open, nonce);

  // Fresh calculation each time it opens (prefilled from the logger); never touches the logger's own state.
  useEffect(() => {
    if (!open) return;
    const prefill = initialAmount && parseDecimal(initialAmount) !== null ? initialAmount : "";
    /* eslint-disable react-hooks/set-state-in-effect -- reset the calculator each time it opens */
    setFrom("USD"); setAmountInput(prefill); setRateInput(null); setMarkupOn(false); setMarkupInput("1.00"); setFeesOn(false);
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [open]);

  // Esc / Tab are handled on window capture so they never reach the drawer underneath (Esc there would close it).
  // Depends on `open` only (callers pass inline onClose arrows; re-running would steal focus while typing).
  const requestClose = useEffectEvent(() => onClose());
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => panel.current?.querySelector<HTMLElement>("#ifx-amount")?.focus(), 20);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); requestClose(); return; }
      if (e.key !== "Tab" || !panel.current) return;
      e.stopPropagation();
      const nodes = [...panel.current.querySelectorAll<HTMLElement>("button:not([disabled]),input:not([disabled]),select:not([disabled])")];
      if (!nodes.length) return;
      const i = nodes.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? nodes.length - 1 : i - 1) : (i === nodes.length - 1 ? 0 : i + 1);
      e.preventDefault();
      nodes[next].focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => { clearTimeout(t); window.removeEventListener("keydown", onKey, true); prev?.focus?.(); };
  }, [open]);

  if (!mounted || !open) return null;

  const live = quote.data?.rate;
  const custom = rateInput !== null;
  const customValue = custom ? parseDecimal(rateInput) : null;
  const customInvalid = custom && (customValue === null || customValue <= 0);
  const baseRate = custom ? (customInvalid ? undefined : customValue!) : live;
  const markup = markupOn ? parseDecimal(markupInput) : 0;
  const markupInvalid = markupOn && markup === null;
  const rate = baseRate !== undefined && !markupInvalid ? baseRate + (markup ?? 0) : undefined;
  const amount = parseDecimal(amountInput);
  const amountInvalid = amountInput.trim() !== "" && (amount === null || amount <= 0);
  const converted = rate !== undefined && rate > 0 && amount !== null && amount > 0 ? round2(amount * rate) : undefined;
  const fees = feesOn ? PROCESSING_FEE_INR + SWIFT_FEE_INR : 0;
  const total = converted !== undefined ? round2(converted + fees) : undefined;
  const writesUsd = applyUsd && from === "USD";

  const apply = () => {
    if (total === undefined || amount === null) return;
    onApply({ usd: writesUsd ? round2(amount) : null, inr: total });
    onClose();
  };

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center pt-[max(1rem,env(safe-area-inset-top))] sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-slate-950/25 backdrop-blur-[2px] animate-fade-in" onClick={onClose} />
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-2xl bg-surface max-sm:rounded-b-none sm:max-h-[calc(100dvh-2rem)] sm:max-w-[440px] shadow-overlay ring-1 ring-slate-900/[0.08] animate-pop-in">
        <header className="flex shrink-0 items-center gap-3 border-b border-line-soft px-4 py-3.5 sm:px-5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-600 ring-1 ring-blue-100"><Calculator className="size-4" /></span>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-[14.5px] font-semibold text-ink">Forex calculator</h2>
            <p className="truncate text-[12px] text-ink-3">Your payment entry stays exactly as it is</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close calculator" className="-mr-1.5 grid size-10 shrink-0 place-items-center sm:size-8 rounded-lg text-ink-3 hover:bg-subtle hover:text-ink"><X className="size-4" /></button>
        </header>

        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
            <label className="min-w-0 space-y-1.5">
              <span className="block text-[12.5px] font-medium text-ink">Amount</span>
              <span className="relative block">
                <span className="figure pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-ink-3">{currencySymbol(from)}</span>
                <input id="ifx-amount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={amountInput} aria-invalid={amountInvalid || undefined}
                  onChange={(e) => setAmountInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } }}
                  className={cn(inputClass, "figure h-9 font-semibold", currencySymbol(from).length > 1 ? "pl-11" : "pl-7")} />
              </span>
            </label>
            <label className="space-y-1.5">
              <span className="block text-[12.5px] font-medium text-ink">From</span>
              <select value={from} onChange={(e) => { setFrom(e.target.value); setRateInput(null); }} className={cn(inputClass, "h-9 pr-2 font-medium")} aria-label="Source currency">
                {SOURCES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
          </div>

          {/* Rate: live quote, or a custom bank rate (e.g. 93.03) */}
          <div className="space-y-1.5 rounded-xl bg-slate-50 px-3 py-2.5 ring-1 ring-slate-900/[0.05]">
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="font-medium text-ink">Rate</span>
              <span className="figure text-ink-3">1 {from} =</span>
              <span className="relative">
                <span className="figure pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[12px] text-ink-3">₹</span>
                <input aria-label={`INR per 1 ${from}`} inputMode="decimal" autoComplete="off"
                  value={custom ? rateInput : live !== undefined ? String(Number(live.toFixed(4))) : ""}
                  placeholder={quote.loading ? "…" : "0.0000"} aria-invalid={customInvalid || undefined}
                  onChange={(e) => setRateInput(e.target.value)}
                  className={cn(inputClass, "figure h-8 w-28 pl-5 text-[13px] font-semibold", custom && "border-blue-300 bg-blue-50/50")} />
              </span>
              {custom ? (
                <button type="button" onClick={() => setRateInput(null)} className="ml-auto inline-flex items-center gap-1 text-[12px] font-medium text-blue-600 hover:text-blue-700">
                  <RotateCcw className="size-3.5" /> Live
                </button>
              ) : (
                <button type="button" onClick={() => setNonce((n) => n + 1)} disabled={quote.loading} aria-label="Refresh live rate" title="Fetch a fresh rate"
                  className="ml-auto grid size-9 place-items-center rounded-md text-ink-3 hover:bg-white sm:size-7 hover:text-ink disabled:opacity-60">
                  <RefreshCw className={cn("size-3.5", quote.loading && "animate-spin")} />
                </button>
              )}
            </div>
            <p className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-3">
              {custom ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-1.5 py-px font-semibold text-blue-700 ring-1 ring-blue-200"><Lock className="size-2.5" /> Custom rate</span>
              ) : quote.data ? (
                <>
                  <span className={cn("rounded-full px-1.5 py-px font-semibold ring-1", quote.data.live ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-amber-50 text-amber-700 ring-amber-200")}>{quote.data.live ? "Live" : "Daily reference"}</span>
                  <span className="figure">Updated {formatDateTime(quote.data.updatedAt)} IST</span>
                </>
              ) : quote.loading ? <Skeleton className="h-3.5 w-40" /> : <span className="text-rose-600">{quote.error ?? "Rate unavailable"} · type a custom rate</span>}
              {customInvalid ? <span className="text-rose-600">Enter a rate above zero.</span> : null}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className={cn("flex items-center gap-2 rounded-xl px-3 py-2 ring-1", markupOn ? "bg-emerald-50/60 ring-emerald-200" : "ring-slate-900/[0.06]")}>
              <Switch checked={markupOn} onChange={setMarkupOn} label="+1 rate markup" />
              <span className="text-[12.5px] font-medium text-ink">Markup +</span>
              <input aria-label="Markup per unit" inputMode="decimal" value={markupInput} disabled={!markupOn} aria-invalid={markupInvalid || undefined}
                onChange={(e) => setMarkupInput(e.target.value)} className={cn(inputClass, "figure ml-auto h-9 w-20 px-2 text-[12.5px] sm:h-7 sm:w-16")} />
            </div>
            <label className={cn("flex cursor-pointer items-center gap-2 rounded-xl px-3 py-2 ring-1", feesOn ? "bg-blue-50/60 ring-blue-200" : "ring-slate-900/[0.06]")}>
              <Switch checked={feesOn} onChange={setFeesOn} label="Add Processing and SWIFT fees" />
              <span className="min-w-0 text-[12.5px] leading-4"><span className="block font-medium text-ink">Add fees</span>
                <span className="figure block text-[11px] text-ink-3">₹{PROCESSING_FEE_INR} + ₹{SWIFT_FEE_INR.toLocaleString("en-IN")} SWIFT</span></span>
            </label>
          </div>

          {/* Result */}
          <dl className="overflow-hidden rounded-xl ring-1 ring-slate-900/[0.06]">
            <div className="flex items-baseline justify-between gap-3 px-3.5 py-2 text-[12.5px]">
              <dt className="text-ink-3">Applied rate</dt>
              <dd className="figure font-semibold text-ink">{rate !== undefined ? `1 ${from} = ${formatRate(rate, "INR")}` : "—"}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 border-t border-line-soft px-3.5 py-2 text-[12.5px]">
              <dt className="text-ink-3">{from} amount</dt>
              <dd className="figure font-semibold text-ink">{amount !== null && amount > 0 ? formatMoney(amount, from) : "—"}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 border-t border-line-soft px-3.5 py-2 text-[12.5px]">
              <dt className="text-ink-3">Converted (INR)</dt>
              <dd className="figure font-semibold text-ink">{converted !== undefined ? formatMoney(converted, "INR") : "—"}</dd>
            </div>
            {feesOn ? (
              <div className="flex items-baseline justify-between gap-3 border-t border-line-soft px-3.5 py-2 text-[12.5px]">
                <dt className="text-ink-3">Processing + SWIFT</dt>
                <dd className="figure font-semibold text-ink">{formatMoney(fees, "INR")}</dd>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-3 bg-[#EEF5FF] px-3.5 py-3">
              <dt className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-3">INR to apply</dt>
              <dd className="figure min-w-0 truncate text-[18px] font-semibold tracking-tight text-ink min-[400px]:text-[20px]">{total !== undefined ? formatMoney(total, "INR") : "—"}</dd>
            </div>
          </dl>
          <p className="text-[11.5px] leading-4 text-ink-4">
            Applies {writesUsd ? <>the <span className="font-medium text-ink-3">USD</span> and <span className="font-medium text-ink-3">INR</span> amounts</> : <>the <span className="font-medium text-ink-3">INR</span> amount</>} to this payment only. Reference rate; WSFX / bank executable rates may differ.
          </p>
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line-soft bg-canvas/60 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:pb-3">
          <Button variant="secondary" size="sm" onClick={onClose} className="max-sm:h-10 max-sm:flex-1">Cancel</Button>
          <Button size="sm" className="max-sm:h-10 max-sm:flex-[2]" onClick={apply} disabled={total === undefined || amountInvalid}>Apply to Payment <ArrowRight /></Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** Compact calculator icon button + modal, for a payment logger's USD / INR row. */
export function ForexCalcButton({ amount, onApply, applyUsd = true, className }: {
  amount?: string; onApply: (result: ForexApplyResult) => void; applyUsd?: boolean; className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Open forex calculator" title="Forex calculator · converts and fills the amount here"
        className={cn("inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-blue-600 ring-1 ring-blue-200/80 transition-colors hover:bg-blue-50 hover:text-blue-700 [&_svg]:size-3.5", className)}>
        <Calculator /> Forex
      </button>
      <InPlaceForexModal open={open} onClose={() => setOpen(false)} initialAmount={amount} onApply={onApply} applyUsd={applyUsd} />
    </>
  );
}
