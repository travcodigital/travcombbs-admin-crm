"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ChevronRight, CircleCheck, FileText, Filter, Stamp, Wallet, X } from "lucide-react";
import type { QueueItem, QueueKind } from "@/lib/command-center";
import { formatCurrency } from "@/components/ui/currency-display";
import { SearchInput } from "@/components/ui/search-input";
import { cn, formatDate, includesQuery } from "@/lib/utils";
import { CC_CARD, Pill } from "./cc-shared";

const TABS: { value: QueueKind; label: string; icon: typeof FileText; tab: string; empty: string }[] = [
  { value: "documents", label: "Documents", icon: FileText, tab: "documents", empty: "No open document steps in this scope." },
  { value: "visa", label: "Visa", icon: Stamp, tab: "visa", empty: "No visa-stage work or expiring visas in this scope." },
  { value: "payments", label: "Payments", icon: Wallet, tab: "payments", empty: "No outstanding balances in this scope." },
];

function ago(iso: string | null, now: number) {
  if (!iso) return null;
  const d = Math.floor((now - new Date(iso).getTime()) / 86_400_000);
  return d <= 0 ? "Today" : d === 1 ? "1d" : `${d}d`;
}

export function ActionQueue({ items, generatedAt, scopeLabel, onClearScope, cohort, onClearCohort }: {
  items: QueueItem[];
  generatedAt: string;
  /** Active analytics scope ("Georgia › SEU"); null = all countries. */
  scopeLabel: string | null;
  onClearScope: () => void;
  cohort: { label: string; ids: Set<string> } | null;
  onClearCohort: () => void;
}) {
  const [tab, setTab] = useState<QueueKind>("documents");
  const [q, setQ] = useState("");
  const now = useMemo(() => new Date(generatedAt).getTime(), [generatedAt]);

  const scoped = useMemo(() => items.filter((i) => (!cohort || cohort.ids.has(i.studentId)) && includesQuery(q, i.name, i.code, i.university, i.countryName, i.detail)), [items, cohort, q]);
  const counts = useMemo(() => {
    const c: Record<QueueKind, number> = { documents: 0, visa: 0, payments: 0 };
    for (const i of scoped) c[i.kind]++;
    return c;
  }, [scoped]);
  const rows = scoped.filter((i) => i.kind === tab);
  const active = TABS.find((t) => t.value === tab)!;

  return (
    <section className={cn(CC_CARD, "flex min-h-[22rem] min-w-0 flex-col overflow-hidden lg:min-h-0 lg:flex-1")}>
      <header className="flex shrink-0 flex-wrap items-center gap-2 px-3.5 pt-3 sm:flex-nowrap sm:px-4">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[14px] font-bold leading-5 text-ink">Operational Action Queue</h2>
          <p className="truncate text-[11.5px] leading-4 text-ink-3">Live work by domain · tap a row to open the student</p>
        </div>
        <SearchInput value={q} onChange={setQ} placeholder="Name, TRV, university" className="h-9 w-full sm:h-8 sm:w-40 xl:w-48" />
      </header>

      <div role="tablist" aria-label="Queue category" className="mx-3.5 mt-2.5 grid shrink-0 grid-cols-3 gap-1 rounded-xl bg-slate-100/80 p-1 sm:mx-4">
        {TABS.map((t) => {
          const on = t.value === tab;
          const Icon = t.icon;
          return (
            <button key={t.value} type="button" role="tab" aria-selected={on} onClick={() => setTab(t.value)}
              className={cn("flex h-9 min-w-0 items-center justify-center gap-1 rounded-lg sm:h-8 sm:gap-1.5 text-[12.5px] font-semibold transition-all duration-150",
                on ? "bg-white text-ink shadow-[0_1px_3px_rgba(15,23,42,0.08)]" : "text-ink-3 hover:text-ink-2")}>
              <Icon className={cn("size-3.5 shrink-0 max-[399px]:hidden", on ? "text-accent" : "text-ink-4")} />
              <span className="truncate">{t.label}</span>
              <span className={cn("tabular-nums shrink-0 rounded-full px-1.5 text-[11px] leading-[18px]", on ? "bg-accent text-white" : "bg-white/70 text-ink-3")}>{counts[t.value]}</span>
            </button>
          );
        })}
      </div>

      {scopeLabel || cohort ? (
        <div className="mx-3.5 mt-2 flex shrink-0 flex-wrap sm:mx-4 items-center gap-1.5 text-[11.5px] text-ink-3">
          <Filter className="size-3 text-ink-4" aria-hidden />
          {scopeLabel ? (
            <button type="button" onClick={onClearScope} className="inline-flex h-5 items-center gap-1 rounded-md bg-indigo-50 px-1.5 font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200/70 hover:bg-indigo-100" title="Synced with analytics scope · clear">
              {scopeLabel} <X className="size-3" />
            </button>
          ) : null}
          {cohort ? (
            <button type="button" onClick={onClearCohort} className="inline-flex h-5 max-w-full items-center sm:max-w-[16rem] gap-1 rounded-md bg-amber-50 px-1.5 font-semibold text-amber-800 ring-1 ring-inset ring-amber-200/70 hover:bg-amber-100" title="Cohort from step insights · clear">
              <span className="truncate">{cohort.label}</span> <X className="size-3 shrink-0" />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="mt-2 max-h-[28rem] min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line-soft lg:max-h-none">
        {rows.length ? (
          <ul className="divide-y divide-line-soft">
            {rows.map((i) => {
              const since = ago(i.since, now);
              return (
                <li key={i.key}>
                  <Link href={`/students/${i.studentId}?tab=${active.tab}`}
                    className="group flex min-w-0 items-start gap-2.5 px-3.5 py-2.5 transition-colors sm:gap-3 sm:px-4 sm:py-2 duration-150 hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none">
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="truncate text-[13px] font-semibold text-ink group-hover:text-accent" title={i.name}>{i.name}</span>
                        <span className="figure shrink-0 text-[11px] text-ink-4">{i.code}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-[11.5px] text-ink-3" title={[`${i.countryName} · ${i.university}`, i.stage, i.step].filter(Boolean).join(" › ")}>
                        <span className="font-medium text-ink-2">{i.countryCode} · {i.university}</span>
                        {i.stage ? <> <span className="text-ink-4">›</span> {i.stage}</> : null}
                        {i.step ? <> <span className="text-ink-4">›</span> {i.step}</> : null}
                      </span>
                      {i.detail ? <span className="mt-0.5 block truncate text-[11px] text-ink-4" title={i.detail}>{i.detail}</span> : null}
                    </span>
                    <span className="flex max-w-[45%] shrink-0 flex-col items-end gap-1 pt-px">
                      <Pill tone={i.tone} title={i.action}>{i.action}</Pill>
                      {i.money.length ? (
                        <span className="figure tabular-nums text-[11.5px] font-semibold text-ink">{i.money.map((m) => formatCurrency(m.amount, m.currency)).join(" · ")}</span>
                      ) : since ? (
                        <span className="tabular-nums text-[11px] text-ink-4" title={`${i.sinceLabel} ${formatDate(i.since)}`}>{i.sinceLabel} · {since}</span>
                      ) : null}
                    </span>
                    <ChevronRight className="mt-1 size-3.5 shrink-0 text-ink-4 opacity-0 transition-opacity group-hover:opacity-100 touch:opacity-100" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="flex items-center gap-3 px-4 py-6">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-emerald-50 text-emerald-600"><CircleCheck className="size-4" /></span>
            <div>
              <p className="text-[13px] font-semibold text-ink">All clear</p>
              <p className="text-[12px] text-ink-3">{q ? "No matches for this search." : active.empty}</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
