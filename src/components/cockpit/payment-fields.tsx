"use client";

import type { ReactNode } from "react";
import { formatCurrency } from "@/components/ui/currency-display";
import { currencySymbol } from "@/lib/forex";
import type { CurrencyCode } from "@/types/database";
import { cn } from "@/lib/utils";

const cents = (n: number) => Math.round(n * 100);

/** Compact (h-9) money field with an aligned currency prefix ($ / ₹). */
export function MoneyInput({ id, currency, value, onChange, placeholder, readOnly, autoFocus }: {
  id: string; currency: string; value: string; onChange?: (v: string) => void; placeholder?: string; readOnly?: boolean; autoFocus?: boolean;
}) {
  const symbol = currencySymbol(currency);
  return (
    <label className={cn("flex h-9 max-sm:h-11 min-w-0 items-center gap-2 rounded-lg px-3 ring-1 transition-shadow focus-within:ring-2 focus-within:ring-blue-500",
      readOnly ? "bg-slate-50 ring-slate-900/[0.06]" : "bg-white ring-slate-900/[0.12]")}>
      <span className={cn("figure shrink-0 text-center text-[13px] font-semibold text-ink-3", symbol.length > 1 ? "min-w-6" : "w-3")} aria-hidden>{symbol}</span>
      <input id={id} inputMode="decimal" autoComplete="off" readOnly={readOnly} placeholder={placeholder ?? "0.00"} value={value} autoFocus={autoFocus}
        aria-label={`Amount in ${currency}`} onChange={(e) => onChange?.(e.target.value)}
        className="figure tabular-nums h-full min-w-0 flex-1 bg-transparent text-[13.5px] font-semibold text-ink outline-none placeholder:font-normal placeholder:text-ink-4" />
    </label>
  );
}

/** USD on the left, INR on the right, on one row (stacks only on narrow screens). */
export function UsdInrRow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("grid grid-cols-1 gap-3 sm:grid-cols-2", className)}>{children}</div>;
}

export type BreakdownRow = {
  label: string;
  currency: CurrencyCode;
  /** Applicable fee for the component. */
  applicable: number;
  /** Already recorded for the component before this entry (verified + awaiting verification). */
  previous: number;
  /** This entry's amount for the component (0 when not yet entered). */
  receiving: number;
};

/** max(0, applicable − previous − receiving), in cents so rounding never leaves a 0.01 balance. */
export const remainingOf = (r: BreakdownRow) => Math.max(0, cents(r.applicable) - cents(r.previous) - cents(r.receiving)) / 100;
/** Paid only when nothing remains; Partially Paid once any money is recorded; else Pending. */
export const breakdownStatus = (r: BreakdownRow) => remainingOf(r) <= 0 ? "paid" : r.previous + r.receiving > 0 ? "partial" : "pending";

const STATUS = {
  paid: ["Paid", "bg-emerald-50 text-emerald-700 ring-emerald-600/15"],
  partial: ["Partially Paid", "bg-amber-50 text-amber-700 ring-amber-600/15"],
  pending: ["Pending", "bg-slate-100 text-slate-600 ring-slate-500/15"],
} as const;

/**
 * Russia only: live Applicable → Previously Paid → Amount Being Received → Remaining box for each component the
 * entry covers. Every entry is saved as a new payment record (earlier records are never overwritten), and the
 * component becomes Paid only when its remaining amount reaches zero.
 */
export function RemainingBreakdown({ rows }: { rows: BreakdownRow[] }) {
  if (!rows.length) return null;
  return (
    <section aria-label="Remaining amount" aria-live="polite" className="space-y-2">
      {rows.map((r) => {
        const remaining = remainingOf(r);
        const [label, tone] = STATUS[breakdownStatus(r)];
        const line = (name: string, value: number, cls?: string) => (
          <div className="flex items-baseline justify-between gap-3 px-3.5 py-1.5">
            <dt className="text-[12px] text-ink-3">{name}</dt>
            <dd className={cn("figure tabular-nums text-[13px] font-semibold text-ink", cls)}>{formatCurrency(value, r.currency, { decimals: 2 })}</dd>
          </div>
        );
        return (
          <div key={r.label} className="overflow-hidden rounded-xl bg-slate-50/80 ring-1 ring-slate-900/[0.06]">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 px-3.5 py-2">
              <p className="min-w-0 truncate text-[12.5px] font-semibold text-ink" title={r.label}>{r.label}</p>
              <span className={cn("inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-[11px] font-semibold ring-1", tone)} title="Status once this payment is recorded">{label}</span>
            </div>
            <dl className="divide-y divide-slate-200/60">
              {line("Applicable Payment Amount", r.applicable)}
              {r.previous > 0 ? line("Previously Paid", r.previous) : null}
              {line("Amount Being Received", r.receiving, "text-blue-700")}
              {line("Remaining Amount", remaining, remaining > 0 ? "text-amber-700" : "text-emerald-700")}
            </dl>
          </div>
        );
      })}
    </section>
  );
}
