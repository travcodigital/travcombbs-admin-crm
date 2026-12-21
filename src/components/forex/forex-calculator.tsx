"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeftRight, Check, Copy, Info, Lock, PencilLine, RefreshCw, RotateCcw, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, inputClass } from "@/components/ui/form";
import { SearchSelect, type SearchOption } from "@/components/ui/search-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  FIXED_FEES_INR,
  PINNED_CURRENCIES,
  PROCESSING_FEE_INR,
  SWIFT_FEE_INR,
  currencyName,
  currencySymbol,
  formatMoney,
  formatRate,
  parseDecimal,
  type ForexErrorResponse,
  type ForexPairResponse,
  type ForexRatesResponse,
} from "@/lib/forex";
import { cn, dayKey, formatDateTime, formatShortDateTime, formatTime } from "@/lib/utils";

/** Re-fetch when the tab regains focus after this long idle (quotes are minute-level). */
const IDLE_REFRESH_MS = 60_000;

type FetchState = {
  key: string;
  data: ForexPairResponse | null;
  error: ForexErrorResponse["error"] | null;
};


const istStamp = (iso: string | null | undefined) => (iso ? `${formatDateTime(iso)} IST` : "—");
/** "5:35 PM" for today's quotes, "03/12/2026, 05:35 PM" for older ones (daily reference), always IST. */
const updatedLabel = (iso: string) => (dayKey(iso) === dayKey(new Date()) ? formatTime(iso) : formatShortDateTime(iso));

/** `embedded` (Settings → Forex Calculator): the title becomes an h2 under the page's own h1. */
export function ForexCalculator({ embedded = false }: { embedded?: boolean } = {}) {
  const [amountInput, setAmountInput] = useState("1000");
  const [from, setFrom] = useState("USD");
  const [to, setTo] = useState("INR");
  const [adjustOn, setAdjustOn] = useState(false);
  const [adjustInput, setAdjustInput] = useState("1.00");
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<FetchState>({ key: "", data: null, error: null });
  const [knownCodes, setKnownCodes] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  /** Custom bank/RBI rate typed by staff; null = use the live market rate. Cleared when the pair changes. */
  const [overrideInput, setOverrideInput] = useState<string | null>(null);
  const overrideRef = useRef<HTMLInputElement>(null);
  const lastFetchedAt = useRef(0);
  /** Last nonce whose fetch completed: a newer nonce means a manual refresh, which must bypass the server cache. */
  const completedNonce = useRef(0);

  const requestKey = `${from}:${to}:${nonce}`;
  const loading = state.key !== requestKey;

  // Full currency list for both pickers (ExchangeRate-API, falling back to the runtime's ISO 4217 list).
  useEffect(() => {
    const ctrl = new AbortController();
    (async () => {
      let codes: string[] = [];
      try {
        const res = await fetch("/api/forex/rates?base=USD", { cache: "no-store", signal: ctrl.signal });
        const body = (await res.json().catch(() => null)) as ForexRatesResponse | ForexErrorResponse | null;
        if (res.ok && body && !("error" in body)) codes = [body.base, ...Object.keys(body.rates)];
      } catch {
        if (ctrl.signal.aborted) return;
      }
      if (!codes.length) {
        try {
          codes = Intl.supportedValuesOf("currency");
        } catch {
          codes = [];
        }
      }
      if (!ctrl.signal.aborted) setKnownCodes(codes);
    })();
    return () => ctrl.abort();
  }, []);

  // Live pair quote. Every refresh (manual, currency change, swap, focus-after-idle) bumps the key.
  useEffect(() => {
    const ctrl = new AbortController();
    const key = `${from}:${to}:${nonce}`;
    const force = nonce !== completedNonce.current;
    (async () => {
      try {
        const qs = new URLSearchParams({ base: from, target: to });
        if (force) qs.set("refresh", "1");
        const res = await fetch(`/api/forex/rates?${qs}`, { cache: "no-store", signal: ctrl.signal });
        const body = (await res.json().catch(() => null)) as ForexPairResponse | ForexErrorResponse | null;
        if (ctrl.signal.aborted) return;
        completedNonce.current = nonce;
        if (!res.ok || !body || "error" in body) {
          const error = body && "error" in body ? body.error : { code: "HTTP_" + res.status, message: "Live rates are unavailable right now." };
          setState({ key, data: null, error });
          return;
        }
        lastFetchedAt.current = Date.now();
        setState({ key, data: body, error: null });
      } catch {
        if (ctrl.signal.aborted) return;
        completedNonce.current = nonce;
        setState({ key, data: null, error: { code: "NETWORK", message: "Could not reach the rates service. Check your connection." } });
      }
    })();
    return () => ctrl.abort();
  }, [from, to, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  // Subtle auto-refresh when the tab comes back after being idle.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && lastFetchedAt.current && Date.now() - lastFetchedAt.current > IDLE_REFRESH_MS) refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refresh]);

  const options = useMemo<SearchOption[]>(() => {
    const all = new Set<string>([...PINNED_CURRENCIES, ...knownCodes, from, to]);
    const pinned: string[] = PINNED_CURRENCIES.filter((c) => all.has(c));
    const rest = [...all].filter((c) => !pinned.includes(c)).sort();
    return [...pinned, ...rest].map((code) => ({ value: code, label: `${code} — ${currencyName(code)}` }));
  }, [knownCodes, from, to]);

  // Only a quote for the selected pair is ever used; a previous pair's rate is never shown as current.
  const data = state.data && state.data.base === from && state.data.target === to && !state.error ? state.data : null;
  const liveRate = data ? data.rate : undefined;
  // A staff-entered rate replaces the live one for this calculation only (never saved anywhere).
  const overridden = overrideInput !== null;
  const overrideValue = overridden ? parseDecimal(overrideInput) : null;
  const overrideInvalid = overridden && (overrideValue === null || overrideValue <= 0);
  const marketRate = overridden ? (overrideInvalid ? undefined : overrideValue!) : liveRate;

  const amount = parseDecimal(amountInput);
  const amountInvalid = amountInput.trim() !== "" && (amount === null || amount < 0);
  const adjustValue = parseDecimal(adjustInput);
  const adjustInvalid = adjustOn && adjustValue === null;
  const appliedAdjustment = adjustOn && adjustValue !== null ? adjustValue : 0;
  const finalRate = marketRate !== undefined ? marketRate + appliedAdjustment : undefined;
  const finalRateInvalid = finalRate !== undefined && finalRate <= 0;
  const converted = finalRate !== undefined && !finalRateInvalid && amount !== null && amount >= 0 ? amount * finalRate : undefined;
  const adjusted = adjustOn && appliedAdjustment !== 0;
  // Fees are INR; they are only added to the converted amount when the target currency is INR too.
  const toInr = to === "INR";
  const finalPayable = converted !== undefined ? (toInr ? converted + FIXED_FEES_INR : converted) : undefined;
  const feesNote = `+ ${formatMoney(FIXED_FEES_INR, "INR")} fixed fees (${formatMoney(PROCESSING_FEE_INR, "INR")} Processing + ${formatMoney(SWIFT_FEE_INR, "INR")} SWIFT)`;

  const changePair = (nextFrom: string, nextTo: string) => {
    if (nextFrom === from && nextTo === to) return;
    setOverrideInput(null); // a custom rate belongs to one pair
    setFrom(nextFrom);
    setTo(nextTo);
  };
  const swap = () => changePair(to, from);

  const startOverride = () => {
    setOverrideInput(liveRate !== undefined ? String(Number(liveRate.toFixed(4))) : "");
    requestAnimationFrame(() => overrideRef.current?.select());
  };
  const resetToLive = () => setOverrideInput(null);

  const copy = async () => {
    if (finalPayable === undefined) return;
    const text = toInr ? formatMoney(finalPayable, to) : `${formatMoney(finalPayable, to)} ${feesNote}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("Final payable amount copied", { description: text, duration: 1800 });
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Clipboard unavailable");
    }
  };

  const signedAdj = `${appliedAdjustment < 0 ? "−" : "+"}${formatRate(Math.abs(appliedAdjustment), to)}`;
  const errorMessage = state.error && !loading ? state.error.message : null;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-3 sm:space-y-5 sm:py-2">
      {/* Header */}
      <header className="flex items-center justify-between gap-3 sm:flex-wrap sm:gap-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <div className="hidden size-11 shrink-0 place-items-center rounded-xl sm:grid bg-gradient-to-br from-blue-50 to-emerald-50 text-blue-600 ring-1 ring-blue-100">
            <ArrowLeftRight className="size-5" />
          </div>
          <div className="min-w-0">
            {embedded
              ? <h2 className="text-[20px] font-semibold tracking-tight text-ink max-sm:sr-only">Forex Calculator</h2>
              : <h1 className="text-[20px] font-semibold tracking-tight text-ink">Forex Calculator</h1>}
            <p className="text-[13px] text-ink-3">Live market reference rates <span className="max-sm:hidden">with optional rate markup</span></p>
          </div>
        </div>
        <Button variant="secondary" size="sm" onClick={refresh} disabled={loading} aria-label="Refresh live rate" className="max-sm:h-10">
          <RefreshCw className={cn(loading && "animate-spin")} />
          {loading ? "Refreshing…" : <span>Refresh<span className="max-sm:hidden"> Rate</span></span>}
        </Button>
      </header>

      {/* Calculator card */}
      <section className="rounded-2xl bg-white p-4 sm:p-6 max-sm:shadow-card sm:shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-slate-900/[0.04]">
        {/* 1. Amount & currencies */}
        <div className="space-y-4">
          <Field label="Amount" htmlFor="fx-amount" error={amountInvalid ? "Enter a valid positive amount." : undefined}>
            <div className="relative">
              <span className="figure pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[14px] font-medium text-ink-3">
                {currencySymbol(from)}
              </span>
              <input
                id="fx-amount"
                inputMode="decimal"
                autoComplete="off"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                aria-invalid={amountInvalid || undefined}
                placeholder="0.00"
                className={cn(inputClass, "figure h-11 pl-10 text-[16px] font-medium max-sm:h-12", currencySymbol(from).length > 2 && "pl-14")}
              />
            </div>
          </Field>

          <div className="grid items-end gap-3 max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
            <Field label="From" htmlFor="fx-from">
              <SearchSelect id="fx-from" value={from} options={options} onChange={(v) => changePair(v, to)} placeholder="Currency" emptyText="No currency matches" />
            </Field>
            <button
              type="button"
              onClick={swap}
              aria-label={`Swap ${from} and ${to}`}
              title="Swap currencies"
              className="group mx-auto grid size-10 place-items-center rounded-full sm:size-9 max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1 max-sm:rotate-90 bg-white text-ink-2 shadow-[0_2px_8px_rgba(15,23,42,0.08)] ring-1 ring-slate-900/[0.08] transition-[transform,background-color,color] duration-200 hover:bg-blue-50 hover:text-blue-600 active:scale-95"
            >
              <ArrowLeftRight className="size-4 transition-transform duration-300 group-hover:rotate-180" />
            </button>
            <Field label="To" htmlFor="fx-to">
              <SearchSelect id="fx-to" value={to} options={options} onChange={(v) => changePair(from, v)} placeholder="Currency" emptyText="No currency matches" />
            </Field>
          </div>
        </div>

        {/* Market rate line: live quote with freshness, or a locked custom rate */}
        <div className="mt-4 flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] text-ink-3">
          <TrendingUp className={cn("size-4 max-sm:hidden", overridden ? "text-blue-600" : "text-emerald-600")} />
          <label htmlFor={overridden ? "fx-rate-override" : undefined}>Market rate</label>
          {overridden ? (
            <>
              <span className="figure font-medium text-ink">1 {from} =</span>
              <div className="relative">
                <span className="figure pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-3">{currencySymbol(to)}</span>
                <input
                  ref={overrideRef}
                  id="fx-rate-override"
                  inputMode="decimal"
                  autoComplete="off"
                  value={overrideInput}
                  onChange={(e) => setOverrideInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && resetToLive()}
                  aria-invalid={overrideInvalid || undefined}
                  aria-label={`Custom rate, ${to} per 1 ${from}`}
                  placeholder="0.0000"
                  className={cn(inputClass, "figure h-8 w-32 text-[13px] font-medium", currencySymbol(to).length > 1 ? "pl-10" : "pl-6")}
                />
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-blue-200" title="Custom rate locked for this calculation; live updates are ignored until you reset.">
                <Lock className="size-2.5" /> Custom rate
              </span>
              <button type="button" onClick={resetToLive} className="inline-flex items-center gap-1 text-[12.5px] font-medium text-blue-600 hover:text-blue-700 hover:underline">
                <RotateCcw className="size-3.5" />
                Reset to live{liveRate !== undefined ? <span className="figure font-normal text-ink-3">({formatRate(liveRate, to)})</span> : null}
              </button>
              {overrideInvalid ? <span className="w-full pl-6 text-[12px] text-rose-600">Enter a rate greater than zero.</span> : null}
            </>
          ) : (
            <>
              {liveRate !== undefined && data ? (
                <>
                  <span className="figure font-medium text-ink">1 {from} = {formatRate(liveRate, to)}</span>
                  {data.live ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                      <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" /> Live
                    </span>
                  ) : (
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-amber-200" title="Live quote unavailable for this pair; showing the provider's daily reference rate.">
                      Daily reference
                    </span>
                  )}
                  <span className="figure text-[12px] text-ink-4" title={`Rate updated ${istStamp(data.updatedAt)} · fetched ${istStamp(data.fetchedAt)} from ${data.source}`}>
                    Updated {updatedLabel(data.updatedAt)}
                  </span>
                </>
              ) : loading && !errorMessage ? (
                <Skeleton className="h-4 w-32" />
              ) : (
                <span className="text-ink-4">—</span>
              )}
              <button
                type="button"
                onClick={refresh}
                disabled={loading}
                aria-label="Refresh market rate"
                title="Fetch a fresh rate now"
                className="grid size-9 place-items-center rounded-md text-ink-4 transition-colors hover:bg-slate-100 sm:size-6 hover:text-ink-2 disabled:opacity-60"
              >
                <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
              </button>
              <button type="button" onClick={startOverride} className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-2 sm:py-0.5 text-[12.5px] font-medium text-blue-600 transition-colors hover:bg-blue-50 hover:text-blue-700">
                <PencilLine className="size-3.5" /> Edit rate
              </button>
            </>
          )}
        </div>

        {/* 2. Rate adjustment */}
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-slate-200/70 bg-slate-50/80 px-3 py-3 sm:px-4">
          <label htmlFor="fx-adjust-toggle" className="flex cursor-pointer items-center gap-2.5">
            <Switch id="fx-adjust-toggle" checked={adjustOn} onChange={setAdjustOn} label="+1 Rate Adjustment" />
            <span className="text-[13px] font-medium text-ink">+1 Rate Adjustment</span>
          </label>
          <div className="flex items-center gap-1.5">
            <span className="text-[12px] text-ink-3">Markup</span>
            <div className="relative">
              <span className="figure pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-3">+</span>
              <input
                aria-label="Rate markup per unit"
                inputMode="decimal"
                autoComplete="off"
                value={adjustInput}
                disabled={!adjustOn}
                onChange={(e) => setAdjustInput(e.target.value)}
                onBlur={() => adjustValue !== null && setAdjustInput(adjustValue.toFixed(2))}
                aria-invalid={adjustInvalid || undefined}
                className={cn(inputClass, "figure h-8 w-24 pl-6 text-[13px]")}
              />
            </div>
          </div>
          {adjustOn && marketRate !== undefined && finalRate !== undefined && !adjustInvalid ? (
            <span className="figure ml-auto inline-flex max-w-full flex-wrap items-center rounded-full bg-emerald-50 px-2.5 py-1 text-[12px] font-medium text-emerald-700 ring-1 ring-emerald-200">
              {formatRate(marketRate, to)} {appliedAdjustment < 0 ? "−" : "+"} {formatRate(Math.abs(appliedAdjustment), to)} = {formatRate(finalRate, to)}
            </span>
          ) : adjustInvalid ? (
            <span className="ml-auto text-[12px] text-rose-600">Enter a valid decimal markup.</span>
          ) : null}
        </div>

        {/* Error / unavailable */}
        {errorMessage ? (
          <div role="alert" className="mt-4 flex flex-wrap items-start gap-3 rounded-xl bg-rose-50 px-3 py-3 ring-1 ring-rose-200 sm:flex-nowrap sm:px-4">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-600" />
            <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-1.75rem)]">
              <p className="text-[13px] font-medium text-rose-800">Live rate unavailable</p>
              <p className="text-[12.5px] text-rose-700">
                {errorMessage} {overridden ? "Your custom rate is being used." : "No rate is shown until a live rate is fetched, or use Edit rate to enter one."}
              </p>
            </div>
            <Button variant="danger-outline" size="xs" onClick={refresh} className="max-sm:ml-7 max-sm:h-9">
              <RefreshCw /> Retry
            </Button>
          </div>
        ) : null}

        {/* 3. Cost breakdown */}
        {/* Phones: the payable amount comes first, its breakdown below. */}
        <div className="mt-4 flex flex-col overflow-hidden rounded-2xl ring-1 ring-slate-900/[0.06] max-sm:flex-col-reverse max-sm:rounded-xl">
          <dl className="divide-y divide-slate-100 bg-white">
            <BreakdownRow index={1} label="Market Exchange Rate"
              tag={overridden ? <span className="rounded-full bg-blue-100 px-1.5 py-px text-[10.5px] font-semibold text-blue-700">Custom</span> : null}
              value={marketRate !== undefined ? `1 ${from} = ${formatRate(marketRate, to)}` : undefined} loading={loading && !errorMessage} />
            <BreakdownRow index={2} label="Adjusted Exchange Rate"
              tag={adjusted ? <span className="rounded-full bg-emerald-100 px-1.5 py-px text-[10.5px] font-semibold text-emerald-700">Adjusted</span> : null}
              value={finalRate !== undefined && !finalRateInvalid ? (
                <>
                  1 {from} = {formatRate(finalRate, to)}
                  {adjusted ? <span className="ml-1.5 text-[12.5px] text-emerald-700">({signedAdj})</span> : <span className="ml-1.5 text-[12px] font-normal text-ink-4">(no adjustment)</span>}
                </>
              ) : undefined}
              loading={loading && !errorMessage} error={finalRateInvalid ? "The markup makes the applied rate zero or negative." : undefined} />
            <BreakdownRow index={3} label="Converted Amount"
              sub={converted !== undefined && amount !== null ? `${formatMoney(amount, from)} × ${formatRate(finalRate!, to)}` : undefined}
              value={converted !== undefined ? formatMoney(converted, to) : undefined} loading={loading && !errorMessage} />
            <BreakdownRow index={4} label="Processing Fee" tag={<FixedTag />} value={formatMoney(PROCESSING_FEE_INR, "INR")} />
            <BreakdownRow index={5} label="SWIFT Fee" tag={<FixedTag />} value={formatMoney(SWIFT_FEE_INR, "INR")} />
          </dl>

          {/* 6. Final payable */}
          <div className={cn("flex flex-wrap items-start justify-between gap-3 px-4 py-4 transition-colors sm:flex-nowrap sm:px-5 duration-200", adjusted ? "bg-emerald-50" : "bg-[#EEF5FF]")}>
            <div className="min-w-0">
              <p className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-3">Final Payable Amount</p>
              {finalPayable !== undefined ? (
                <p className="figure mt-1 break-all text-[28px] font-semibold leading-tight tracking-tight tabular-nums text-ink sm:truncate sm:break-normal sm:text-[30px]" title={formatMoney(finalPayable, to)}>
                  {formatMoney(finalPayable, to)}
                </p>
              ) : loading && !errorMessage ? (
                <Skeleton className="mt-2 h-9 w-56 max-w-full" />
              ) : (
                <p className="figure mt-1 text-[24px] font-semibold leading-tight text-ink-4 sm:text-[30px]">—</p>
              )}
              <p className="figure mt-1 text-[12.5px] text-ink-3">
                {toInr
                  ? `Converted Amount + ${formatMoney(PROCESSING_FEE_INR, "INR")} + ${formatMoney(SWIFT_FEE_INR, "INR")}`
                  : <span className="font-medium text-amber-700">{feesNote}</span>}
              </p>
              {!toInr ? <p className="mt-0.5 text-[11.5px] text-ink-4">Fixed fees are charged in INR and are not added to {to} amounts.</p> : null}
            </div>
            <Button variant="secondary" size="sm" onClick={copy} disabled={finalPayable === undefined} aria-label="Copy final payable amount" className="max-sm:h-10 max-sm:w-full">
              {copied ? <Check className="text-emerald-600" /> : <Copy />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>

        {/* 4. Metadata & disclosure */}
        <footer className="mt-5 border-t border-slate-100 pt-4 sm:mt-6">
          <dl className="grid gap-x-6 gap-y-2 text-[12.5px] sm:grid-cols-3">
            <div>
              <dt className="text-ink-4">Source</dt>
              <dd className="font-medium text-ink-2">{overridden ? "Custom rate (entered by staff)" : (data?.source ?? "—")}</dd>
            </div>
            <div>
              <dt className="text-ink-4">Rate Updated</dt>
              <dd className="font-medium text-ink-2">{data ? istStamp(data.updatedAt) : "—"}</dd>
            </div>
            <div>
              <dt className="text-ink-4">Last Fetched</dt>
              <dd className="font-medium text-ink-2">{data ? istStamp(data.fetchedAt) : "—"}</dd>
            </div>
          </dl>
          <p className="mt-3 flex items-start gap-1.5 text-[12px] leading-relaxed text-ink-4">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            {overridden
              ? "Calculated with a custom rate entered by staff, not the live market rate."
              : `${data?.live ? "Live" : "Indicative"} mid-market reference rate.`}{" "}
            Actual executable rates offered by banks or forex providers (e.g., WSFX) may differ.
          </p>
        </footer>
      </section>
    </div>
  );
}

function FixedTag() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-1.5 py-px text-[10.5px] font-semibold text-ink-3" title="Fixed fee · cannot be edited">
      <Lock className="size-2.5" /> Fixed
    </span>
  );
}

function BreakdownRow({ index, label, value, sub, tag, loading, error }: {
  index: number;
  label: string;
  value?: React.ReactNode;
  sub?: string;
  tag?: React.ReactNode;
  loading?: boolean;
  error?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 sm:flex-nowrap sm:px-5">
      <dt className="flex min-w-0 items-center gap-2.5">
        <span className="figure hidden size-5 shrink-0 place-items-center sm:grid rounded-full bg-slate-100 text-[10.5px] font-semibold text-ink-3">{index}</span>
        <span className="text-[13px] font-medium text-ink-2 max-sm:font-normal max-sm:text-ink-3">{label}</span>
        {tag}
      </dt>
      <dd className="ml-auto min-w-0 max-w-full text-right">
        {value !== undefined ? (
          <span className="figure block truncate text-[14px] font-semibold text-ink">{value}</span>
        ) : loading ? (
          <Skeleton className="ml-auto h-4 w-28" />
        ) : (
          <span className="figure text-[14px] text-ink-4">—</span>
        )}
        {sub ? <span className="figure block text-[11.5px] text-ink-4">{sub}</span> : null}
        {error ? <span className="block text-[11.5px] text-rose-600">{error}</span> : null}
      </dd>
    </div>
  );
}
