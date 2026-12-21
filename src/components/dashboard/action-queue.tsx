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

/** Rows shown on phones before "Show all". */
const PHONE_ROWS = 6;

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
  // Phones: the first few, then one tap for the rest — never a scroll area inside the page scroll.
  const [allOn, setAllOn] = useState<QueueKind | null>(null);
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
    <section className={cn(CC_CARD, "flex min-w-0 sm:min-h-[22rem] flex-col overflow-hidden lg:min-h-0 lg:flex-1")}>
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-3 px-4 pt-4 sm:flex-nowrap sm:gap-2 sm:pt-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold leading-5 text-ink sm:text-[14px] sm:font-bold"><span className="max-sm:hidden">Operational </span>Action Queue</h2>
          <p className="truncate text-[11.5px] leading-4 text-ink-3 max-sm:hidden">Live work by domain · tap a row to open the student</p>
        </div>
        <SearchInput value={q} onChange={setQ} placeholder="Name, TRV, university" className="h-10 w-full sm:h-8 sm:w-40 xl:w-48" />
      </header>

      <div role="tablist" aria-label="Queue category" className="mx-4 mt-3 grid shrink-0 grid-cols-3 gap-1 rounded-xl bg-slate-100/80 p-1 sm:mt-2.5">
        {TABS.map((t) => {
          const on = t.value === tab;
          const Icon = t.icon;
          return (
            <button key={t.value} type="button" role="tab" aria-selected={on} onClick={() => setTab(t.value)}
              className={cn("flex h-9 min-w-0 items-center justify-center gap-1 rounded-lg sm:h-8 sm:gap-1.5 text-[12.5px] font-semibold transition-all duration-150",
                on ? "bg-white text-ink shadow-[0_1px_3px_rgba(15,23,42,0.08)]" : "text-ink-3 hover:text-ink-2")}>
              <Icon className={cn("size-3.5 shrink-0 max-sm:hidden", on ? "text-accent" : "text-ink-4")} />
              <span className="truncate">{t.label}</span>
              <span className={cn("tabular-nums shrink-0 rounded-full px-1.5 text-[11px] leading-[18px] max-sm:bg-transparent max-sm:px-0.5", on ? "bg-accent text-white max-sm:text-accent" : "bg-white/70 text-ink-3")}>{counts[t.value]}</span>
            </button>
          );
        })}
      </div>

      {scopeLabel || cohort ? (
        <div className="mx-4 mt-2.5 flex shrink-0 flex-wrap sm:mt-2 items-center gap-1.5 text-[11.5px] text-ink-3">
          <Filter className="size-3 text-ink-4" aria-hidden />
          {scopeLabel ? (
            <button type="button" onClick={onClearScope} className="inline-flex h-8 items-center gap-1 rounded-md bg-indigo-50 px-2 sm:h-5 sm:px-1.5 font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200/70 hover:bg-indigo-100" title="Synced with analytics scope · clear">
              {scopeLabel} <X className="size-3" />
            </button>
          ) : null}
          {cohort ? (
            <button type="button" onClick={onClearCohort} className="inline-flex h-8 max-w-full items-center sm:max-w-[16rem] gap-1 rounded-md bg-amber-50 px-2 sm:h-5 sm:px-1.5 font-semibold text-amber-800 ring-1 ring-inset ring-amber-200/70 hover:bg-amber-100" title="Cohort from step insights · clear">
              <span className="truncate">{cohort.label}</span> <X className="size-3 shrink-0" />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="mt-3 min-h-0 sm:mt-2 flex-1 sm:max-h-[28rem] sm:overflow-y-auto sm:overscroll-contain border-t border-line-soft lg:max-h-none">
        {rows.length ? (
          <ul className="divide-y divide-line-soft">
            {rows.map((i, index) => {
              const since = ago(i.since, now);
              return (
                <li key={i.key} className={index >= PHONE_ROWS && allOn !== tab ? "max-sm:hidden" : undefined}>
                  <Link href={`/students/${i.studentId}?tab=${active.tab}`}
                    className="group flex min-w-0 items-start gap-3 px-4 py-3 transition-colors active:bg-slate-50 sm:py-2 duration-150 hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none">
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="truncate text-[14px] font-semibold text-ink group-hover:text-accent sm:text-[13px]" title={i.name}>{i.name}</span>
                        <span className="figure shrink-0 text-[11px] text-ink-4 max-sm:hidden">{i.code}</span>
                      </span>
                      <span className="mt-1 block truncate text-[12.5px] text-ink-3 sm:mt-0.5 sm:text-[11.5px]" title={[`${i.countryName} · ${i.university}`, i.stage, i.step].filter(Boolean).join(" › ")}>
                        <span className="font-medium text-ink-2"><span className="max-sm:hidden">{i.countryCode} · </span>{i.university}</span>
                        {i.stage ? <> <span className="text-ink-4">›</span> {i.stage}</> : null}
                        {i.step ? <span className="max-sm:hidden"> <span className="text-ink-4">›</span> {i.step}</span> : null}
                      </span>
                      {i.detail ? <span className="mt-0.5 block truncate text-[11px] text-ink-4 max-sm:hidden" title={i.detail}>{i.detail}</span> : null}
                    </span>
                    <span className="flex max-w-[45%] shrink-0 flex-col items-end gap-1 pt-px">
                      <Pill tone={i.tone} title={i.action}>{i.action}</Pill>
                      {i.money.length ? (
                        <span className="figure tabular-nums text-[11.5px] font-semibold text-ink">{i.money.map((m) => formatCurrency(m.amount, m.currency)).join(" · ")}</span>
                      ) : since ? (
                        <span className="tabular-nums text-[11px] text-ink-4" title={`${i.sinceLabel} ${formatDate(i.since)}`}>{i.sinceLabel} · {since}</span>
                      ) : null}
                    </span>
                    <ChevronRight className="mt-1 size-3.5 shrink-0 text-ink-4 opacity-0 transition-opacity group-hover:opacity-100 max-sm:hidden touch:opacity-100" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : null}
        {rows.length > PHONE_ROWS && allOn !== tab ? (
          <button type="button" onClick={() => setAllOn(tab)} className="h-12 w-full border-t border-line-soft text-[13.5px] font-semibold text-accent active:bg-slate-50 sm:hidden">
            Show all <span className="tabular-nums">{rows.length}</span>
          </button>
        ) : null}
        {rows.length ? null : (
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
