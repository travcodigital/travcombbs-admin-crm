"use client";

import { ArrowDownLeft, Clock3, Undo2, Wallet } from "lucide-react";
import type { CurrencyCode } from "@/types/database";
import { CurrencyDisplay, formatCurrency } from "@/components/ui/currency-display";
import { KpiCard } from "@/components/ui/kpi-drilldown-drawer";
import { cn } from "@/lib/utils";
import { plural } from "@/lib/student-metrics";
import { describeTotals, groupBy, moneyCents, totals, type FinanceFee, type FinanceRefund, type FinanceStudent, type FinanceTransaction } from "@/lib/finance";

type MoneyRow = { student_id: string; currency: CurrencyCode; amount: number };
type CurrencyFilter = "all" | "INR" | "USD";

export function FinanceMetrics({ verified, pending, due, refunds, students, currency, period }: {
  verified: FinanceTransaction[];
  pending: FinanceTransaction[];
  due: FinanceFee[];
  refunds: FinanceRefund[];
  students: Map<string, FinanceStudent>;
  currency: CurrencyFilter;
  period: string;
}) {
  const cards = [
    { title: "Verified Collected", icon: ArrowDownLeft, source: verified, scope: period, subtitle: plural(verified.length, "verified transaction") },
    { title: "Pending Verification", icon: Clock3, source: pending, scope: "Live queue · all dates", subtitle: pending.length ? plural(pending.length, "pending receipt") : "All verified" },
    { title: "Pending Receivables (Due Now)", icon: Wallet, source: due.map(fee => ({ ...fee, amount: fee.balance })), scope: "Active students · unlocked fees", subtitle: plural(new Set(due.map(fee => fee.student_id)).size, "student") + " with balance due" },
    { title: "Total Refunded", icon: Undo2, source: refunds, scope: period, subtitle: plural(new Set(refunds.map(refund => refund.student_id)).size, "refunded student") },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map(({ title, icon: Icon, source, scope, subtitle }, index) => {
        const balances = totals<MoneyRow>(source, row => row.amount);
        const rows = Array.from(groupBy<MoneyRow>(source, row => row.student_id)).flatMap(([id, members]) => {
          const student = students.get(id);
          return student ? [{ ...student, context: describeTotals(totals(members, row => row.amount)),
            detail: plural(members.length, ["transaction", "receipt", "fee item", "refund"][index]) }] : [];
        });
        const currencies: CurrencyCode[] = currency === "all" ? ["INR", "USD", ...[...balances.keys()].filter(code => code !== "INR" && code !== "USD")] : [currency];
        return <KpiCard key={title} title={title} scope={scope} rows={rows} tab="payments"
          secondary={index === 3 ? { href: "/settings?tab=refunds", label: "Open Refunds Register →" } : undefined}
          className={cn("rounded-xl border-line py-4 pl-4 shadow-card", index === 1 && pending.length > 0 && "border-amber-200 bg-amber-50/60")}>
          <span className="flex items-center gap-2 text-[13px] font-bold text-ink">
            <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg bg-indigo-50 text-indigo-700", index === 1 && (pending.length ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-700"))}><Icon size={16} /></span>
            {title}
          </span>
          <span className="mt-3 grid gap-0.5">
            {currencies.map(code => <CurrencyDisplay key={code} amount={(balances.get(code) ?? 0) / 100} currency={code} showCode className="whitespace-normal break-words text-lg font-semibold text-ink" />)}
          </span>
          <span className={cn("mt-2 block text-xs text-ink-3", index === 1 && !pending.length && "text-emerald-700")}>
            {subtitle}{index < 2 ? ` · ${plural(rows.length, "student")}` : ""}
          </span>
        </KpiCard>;
      })}
    </div>
  );
}

export function FeeBreakdown({ fees }: { fees: FinanceFee[] }) {
  const heads = new Map<string, { name: string; currency: CurrencyCode; total: number; paid: number }>();
  for (const fee of fees) {
    if (fee.status === "waived") continue;
    const key = JSON.stringify([fee.name, fee.currency]);
    const head = heads.get(key) ?? { name: fee.name, currency: fee.currency, total: 0, paid: 0 };
    head.total += moneyCents(fee.amount);
    head.paid += moneyCents(fee.amount_paid);
    heads.set(key, head);
  }
  return <section className="min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card xl:col-span-4">
    <h2 className="font-bold text-ink">Collection by Fee Head</h2>
    <p className="mt-0.5 text-xs text-ink-3">Verified against the current fee schedule</p>
    <ul className="mt-4 max-h-56 space-y-3 overflow-y-auto pr-1">
      {[...heads].map(([key, head]) => {
        const percent = head.total ? Math.round(head.paid / head.total * 100) : 0;
        return <li key={key} className="space-y-1">
          <div className="flex justify-between gap-2 text-xs"><span className="font-semibold text-ink">{head.name} · {head.currency}</span><span className="figure shrink-0 text-ink-3">{percent}%</span></div>
          <div role="progressbar" aria-label={head.name + " " + head.currency} aria-valuenow={percent} className="h-1.5 rounded-full bg-indigo-50">
            <div className="h-full rounded-full bg-indigo-500 transition-[width] duration-300" style={{ width: `${percent}%` }} />
          </div>
          <p className="figure break-words text-[11px] text-ink-3">{formatCurrency(head.paid / 100, head.currency)} / {formatCurrency(head.total / 100, head.currency)}</p>
        </li>;
      })}
    </ul>
    {!heads.size && <p className="text-sm text-ink-3">No scheduled fees for these filters.</p>}
  </section>;
}
