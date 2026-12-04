"use client";

import { useState } from "react";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { formatCurrency } from "@/components/ui/currency-display";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { groupBy, moneyCents, totals, type FinanceFee, type FinanceRefund, type FinanceTransaction } from "@/lib/finance";
import { plural } from "@/lib/student-metrics";
import { cn, formatDate, shiftDays } from "@/lib/utils";

type Currency = "INR" | "USD";
type AnalyticsView = "breakdown" | "cashflow";
type BreakdownAction = "verified" | "pending" | "receivables";

type CollectionAnalyticsProps = {
  currency: Currency;
  onCurrencyChange: (currency: Currency) => void;
  transactions: FinanceTransaction[];
  pending: FinanceTransaction[];
  due: FinanceFee[];
  refunds: FinanceRefund[];
  from: string;
  to: string;
  today: string;
  invalidRange: boolean;
  month: string;
  onMonth: (month: string) => void;
  selectedDay: string;
  onDay: (day: string) => void;
  onBreakdownAction: (action: BreakdownAction) => void;
};

const categoryDetails = {
  verified: { label: "Verified Collected", color: "#4F46E5" },
  pending: { label: "Pending Verification", color: "#F59E0B" },
  receivables: { label: "Pending Receivables (Due)", color: "#94A3B8" },
  refunded: { label: "Refunded", color: "#F43F5E" },
} as const;

export function CollectionAnalytics(props: CollectionAnalyticsProps) {
  const [view, setView] = useState<AnalyticsView>("breakdown");
  const { currency, onCurrencyChange } = props;

  return (
    <section className="min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5 xl:col-span-8">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 className="font-bold text-ink">Collection Analytics</h2>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<AnalyticsView> size="sm" ariaLabel="Analytics view" value={view} onChange={setView}
            items={[{ value: "breakdown", label: "Breakdown" }, { value: "cashflow", label: "Cashflow" }]} />
          <SegmentedControl<Currency> size="sm" ariaLabel="Analytics currency" value={currency} onChange={onCurrencyChange}
            items={[{ value: "INR", label: "INR ₹" }, { value: "USD", label: "USD $" }]} />
        </div>
      </header>
      {view === "breakdown" ? <CollectionBreakdown {...props} /> : <CashflowTrend {...props} />}
    </section>
  );
}

function CollectionBreakdown({ transactions, pending, due, refunds, currency, onBreakdownAction }: CollectionAnalyticsProps) {
  const [highlighted, setHighlighted] = useState<string>();
  const segments = [
    { key: "verified", cents: totals(transactions.filter(row => row.status === "verified"), row => row.amount).get(currency) ?? 0 },
    { key: "pending", cents: totals(pending, row => row.amount).get(currency) ?? 0 },
    { key: "receivables", cents: totals(due, fee => fee.balance).get(currency) ?? 0 },
    { key: "refunded", cents: totals(refunds, row => row.amount).get(currency) ?? 0 },
  ] as const;
  const volume = segments[0].cents + segments[1].cents + segments[2].cents;
  const refundCents = segments[3].cents;
  const ringTotal = volume + refundCents;
  let offset = 0;
  const slices = segments.filter(segment => segment.cents > 0).map(segment => {
    const share = segment.cents / ringTotal * 100;
    const slice = { ...segment, share, offset };
    offset += share;
    return slice;
  });

  return (
    <div className="mt-4 grid items-center gap-x-5 gap-y-3 sm:grid-cols-[192px_minmax(0,1fr)]">
      <div className="relative mx-auto grid size-48 place-items-center">
        <svg viewBox="0 0 192 192" className="absolute inset-0 size-full" role="img"
          aria-label={ringTotal ? `${currency} breakdown. ${slices.map(slice => `${categoryDetails[slice.key].label} ${formatCurrency(slice.cents / 100, currency)}`).join(". ")}` : `No ${currency} volume`}>
          <circle cx="96" cy="96" r="81" fill="none" stroke="#EEF2F7" strokeWidth="16" />
          {slices.map(slice => {
            const spacing = slices.length === 1 ? 0 : Math.min(slice.share / 3, 0.9);
            return <circle key={slice.key} cx="96" cy="96" r="81" pathLength="100" fill="none"
              transform="rotate(-90 96 96)" stroke={categoryDetails[slice.key].color}
              strokeWidth={highlighted === slice.key ? 21 : 16}
              strokeDasharray={`${slice.share - spacing} ${100 - slice.share + spacing}`}
              strokeDashoffset={-slice.offset} opacity={highlighted && highlighted !== slice.key ? 0.5 : 1}
              className="transition-[stroke-width,opacity,stroke-dasharray,stroke-dashoffset] duration-200 motion-reduce:transition-none"
              onPointerEnter={() => setHighlighted(slice.key)} onPointerLeave={() => setHighlighted(undefined)} />;
          })}
        </svg>
        <div className="pointer-events-none relative w-36 text-center">
          <p className="figure break-words text-xl font-bold leading-tight tracking-tight text-ink">{formatCurrency(volume / 100, currency)}</p>
          <p className="mt-1 micro-label">Total {currency}</p>
        </div>
      </div>
      <div className="min-w-0">
        <ul className="divide-y divide-line-soft">
          {segments.filter(segment => segment.key !== "refunded" || segment.cents > 0).map(segment => {
            const { key, cents } = segment;
            const { label, color } = categoryDetails[key];
            const percent = ringTotal ? cents / ringTotal * 100 : 0;
            const formattedShare = percent > 0 && percent < 0.1 ? "<0.1%" : `${Number(percent.toFixed(1))}%`;
            const content = <>
              <span aria-hidden className="size-2.5 rounded-full" style={{ backgroundColor: color }} />
              <span className="min-w-0 text-xs font-semibold text-ink-2">{label}</span>
              <span className="figure break-words text-right text-xs font-semibold text-ink">{formatCurrency(cents / 100, currency)}</span>
              <span className="figure min-w-10 text-right text-[11px] text-ink-3">{formattedShare}</span>
            </>;
            const rowClass = "grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 rounded-lg py-2.5 pl-1.5 pr-5 text-left sm:gap-x-2.5";
            return (
              <li key={key} onPointerEnter={() => setHighlighted(key)} onPointerLeave={() => setHighlighted(undefined)}>
                {key === "refunded" ? <div className={rowClass}>{content}</div> :
                  <button type="button" onClick={() => onBreakdownAction(key)} onFocus={() => setHighlighted(key)} onBlur={() => setHighlighted(undefined)}
                    className={cn(rowClass, "group/row relative cursor-pointer transition-colors hover:bg-indigo-50/70 focus-visible:outline-2 focus-visible:outline-indigo-500")}>
                    {content}
                    <ArrowUpRight aria-hidden className="absolute right-0.5 size-3 text-ink-4 opacity-50 transition-opacity group-hover/row:opacity-100 group-focus-visible/row:opacity-100" />
                  </button>}
              </li>
            );
          })}
        </ul>
        {refundCents > 0 && <p className="px-1.5 pt-2 text-[11px] text-ink-3">Ring shares include refunds. Total volume covers verified, pending, and due amounts.</p>}
      </div>
    </div>
  );
}

const monthLabel = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

function monthKey(index: number) {
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String(index % 12 + 1).padStart(2, "0")}`;
}

function CashflowTrend({ transactions, from, to, today, invalidRange, currency, month, onMonth, onDay, selectedDay }: CollectionAnalyticsProps) {
  const [hovered, setHovered] = useState("");
  const eligible = transactions.filter(row => row.currency === currency && row.status !== "rejected");
  const earliest = from || eligible.at(-1)?.paid_on || to || today;
  const latest = to || [eligible[0]?.paid_on ?? "", today, earliest].sort().at(-1)!;
  const monthly = !month && ((!from && !to) || shiftDays(earliest, 61) < latest);
  const groups = groupBy(eligible, row => monthly ? row.paid_on.slice(0, 7) : row.paid_on);
  const keys: string[] = [];
  if (!invalidRange && monthly) {
    const end = monthIndex(latest);
    for (let index = Math.min(monthIndex(earliest), end - 5); index <= end; index++) keys.push(monthKey(index));
  } else if (!invalidRange) {
    const first = month ? month + "-01" : [earliest, shiftDays(latest, -6)].sort()[0];
    const last = month ? shiftDays(monthKey(monthIndex(month) + 1) + "-01", -1) : latest;
    for (let date = first; date <= last; date = shiftDays(date, 1)) keys.push(date);
  }

  const bars = keys.map(key => {
    const rows = groups.get(key) ?? [];
    let verified = 0;
    let pending = 0;
    for (const row of rows) {
      if (row.status === "verified") verified += moneyCents(row.amount);
      else pending += moneyCents(row.amount);
    }
    return { key, verified, pending, count: rows.length };
  });
  const maximum = bars.reduce((peak, bar) => Math.max(peak, bar.verified + bar.pending), 0);
  const magnitude = 10 ** Math.floor(Math.log10(maximum ? Math.max(1, maximum / 4) : 100));
  const step = [1, 2, 2.5, 5, 10].find(multiplier => multiplier * magnitude >= maximum / 4) ?? 10;
  const tick = step * magnitude;
  const ceiling = tick * 4;
  const axisFormatter = new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
    style: "currency", currency, notation: "compact", maximumFractionDigits: 2,
  });
  const dateLabel = (key: string) => monthly ? monthLabel.format(new Date(key + "-01T00:00:00Z")) : formatDate(key);
  const highlighted = bars.find(bar => bar.key === hovered);

  return (
    <div className="mt-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
        <span>{monthly ? "Select a month to see its daily trend" : "Select a day to filter the ledger"}</span>
        {month && <button type="button" onClick={() => { setHovered(""); onMonth(""); }} className="inline-flex items-center gap-1 font-semibold text-accent">
          <ArrowLeft size={13} /> Back to months
        </button>}
      </div>
      {bars.length ? <>
        <div className="relative grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
          <div className="figure flex h-36 flex-col justify-between pb-0.5 text-right text-[10px] text-ink-4" aria-hidden>
            {[4, 3, 2, 1, 0].map(level => <span key={level}>{axisFormatter.format(level * tick / 100)}</span>)}
          </div>
          <div className="relative flex h-36 items-end gap-px border-b border-slate-200 sm:gap-0.5">
            <div aria-hidden className="pointer-events-none absolute inset-0 flex flex-col justify-between pb-0">
              {[4, 3, 2, 1].map(level => <span key={level} className="w-full border-t border-dashed border-slate-100" />)}
              <span />
            </div>
            {highlighted && <div role="tooltip" className="pointer-events-none absolute inset-x-0 top-0 z-10 mx-auto w-fit max-w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11px] text-ink-2 shadow-card">
              <strong>{dateLabel(highlighted.key)}</strong> · {plural(highlighted.count, "payment")}
              <span className="mt-0.5 block text-indigo-800">Verified {formatCurrency(highlighted.verified / 100, currency)}</span>
              <span className="block text-amber-800">Pending {formatCurrency(highlighted.pending / 100, currency)}</span>
            </div>}
            {bars.map(bar => {
              const amount = bar.verified + bar.pending;
              const isSelected = !monthly && selectedDay === bar.key;
              const label = `${dateLabel(bar.key)} · Verified ${formatCurrency(bar.verified / 100, currency)} · Pending ${formatCurrency(bar.pending / 100, currency)} · ${plural(bar.count, "payment")}`;
              const outOfRange = !monthly && ((!!from && bar.key < from) || (!!to && bar.key > to) || bar.key > latest);
              return <button type="button" key={bar.key} disabled={outOfRange} aria-label={label} aria-pressed={monthly ? undefined : isSelected}
                onPointerEnter={() => setHovered(bar.key)} onPointerLeave={() => setHovered("")}
                onFocus={() => setHovered(bar.key)} onBlur={() => setHovered("")}
                onClick={() => { setHovered(""); if (monthly) onMonth(bar.key); else onDay(bar.key); }}
                className={cn("group/bar relative flex h-full min-w-0 flex-1 items-end justify-center rounded-t-md outline-offset-0 enabled:hover:bg-indigo-50/70 enabled:focus-visible:outline-indigo-500", isSelected && "bg-indigo-50")}>
                <span aria-hidden className="flex w-full max-w-[28px] flex-col justify-end overflow-hidden rounded-t-md transition-[height,opacity] duration-200 group-hover/bar:opacity-80 motion-reduce:transition-none"
                  style={{ height: amount ? `${amount / ceiling * 100}%` : "2px", minHeight: amount ? "2px" : undefined }}>
                  {bar.pending > 0 && <span className="w-full bg-[#F59E0B]" style={{ height: `${bar.pending / amount * 100}%` }} />}
                  {bar.verified > 0 && <span className="w-full bg-[#4F46E5]" style={{ height: `${bar.verified / amount * 100}%` }} />}
                  {!amount && <span className="h-full bg-slate-100" />}
                </span>
              </button>;
            })}
          </div>
          <div className="col-start-2 mt-2 flex justify-between gap-2 text-[10px] text-ink-3">
            <span>{dateLabel(keys[0])}</span><span>{dateLabel(keys[keys.length - 1])}</span>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-3">
          <span><span className="mr-1.5 inline-block size-2 rounded-sm bg-[#4F46E5]" />Verified</span>
          <span><span className="mr-1.5 inline-block size-2 rounded-sm bg-[#F59E0B]" />Pending</span>
          {!maximum && <span className="text-ink-4">No collections for this period</span>}
        </div>
      </> : <p className="grid min-h-36 place-items-center text-sm text-ink-3">Select a valid date range to see cashflow.</p>}
    </div>
  );
}
