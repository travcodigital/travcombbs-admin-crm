"use client";

import { useCallback, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronRight, Users } from "lucide-react";
import type { KpiStudent } from "@/lib/kpi";
import { plural } from "@/lib/student-metrics";
import { cn, includesQuery } from "@/lib/utils";
import { Avatar } from "./avatar";
import { CurrencyDisplay } from "./currency-display";
import { SearchInput } from "./search-input";
import { SlideOverDrawer } from "./slide-over-drawer";
import { StatusBadge } from "./status-badge";

type Drilldown = {
  title: string;
  scope: string;
  rows: readonly KpiStudent[];
  tab?: "payments" | "documents";
  secondary?: { href: string; label: string };
};

export function KpiDrilldownDrawer({ title, scope, rows, tab, secondary, open, onClose }: Drilldown & {
  open: boolean;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const matches = rows.filter(row => includesQuery(query, row.full_name, row.student_code,
    row.passport_number, row.phone, row.university_name, row.university_short_name));

  return (
    <SlideOverDrawer open={open} onClose={onClose} title={title} width="kpi"
      description={
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="blue" label={plural(rows.length, "student")} dot={false} />
            <span>{scope}</span>
          </div>
          {secondary && <Link href={secondary.href} onNavigate={onClose} className="font-semibold text-accent">{secondary.label}</Link>}
        </div>
      }
      stickyContent={
        <div className="shrink-0 border-b border-line-soft bg-canvas/65 px-4 py-3 sm:px-5">
          <SearchInput value={query} onChange={setQuery} placeholder="Name, TRV, passport, university or phone" className="max-sm:h-10" />
        </div>
      }
    >
      {matches.length ? (
        <ul className="divide-y divide-line-soft">
          {matches.map(row => (
            <li key={row.id}>
              <Link href={`/students/${row.id}${tab ? `?tab=${tab}` : ""}`} prefetch={false} onNavigate={onClose}
                className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2 rounded-lg px-2 py-3 hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent">
                <Avatar name={row.full_name} />
                <div className="grid min-w-0 gap-x-2 gap-y-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,auto)]">
                  <div className="min-w-0 space-y-1">
                    <p className="break-words text-[13px] font-semibold text-ink">{row.full_name}</p>
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="figure text-[11px] text-ink-3">{row.student_code}</span>
                      <span title={row.university_name} className="max-w-full truncate rounded bg-subtle px-1.5 text-[11px] text-ink-2">{row.university_short_name}</span>
                    </div>
                    {row.status !== "active" ? <StatusBadge status={row.status} size="xs" /> :
                      <StatusBadge tone={row.gate0_cleared_at ? "blue" : "amber"} size="xs"
                        label={row.gate0_cleared_at ? `Stage ${row.current_stage_number}` : "Pending Activation"} />}
                  </div>
                  {(row.context || row.money || row.detail) && (
                    <div className="max-w-36 self-start rounded-md bg-subtle px-2 py-1 text-[11px] text-ink-2 sm:text-right">
                      {row.money && <CurrencyDisplay {...row.money} className="block font-semibold" />}
                      {row.context && <span className="block tabular-nums">{row.context}</span>}
                      {row.detail && <span className="block break-words text-ink-3">{row.detail}</span>}
                    </div>
                  )}
                </div>
                <ChevronRight aria-hidden className="mt-1 size-4 text-ink-4" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="grid justify-items-center gap-2 py-10 text-center text-sm text-ink-3">
          <Users aria-hidden className="size-5 text-ink-4" />
          <p role="status">{rows.length ? "No students match your search." : "No students in this metric."}</p>
        </div>
      )}
    </SlideOverDrawer>
  );
}

export function KpiCard({ children, className, ...drilldown }: Drilldown & { children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-label={`${drilldown.title} · View ${plural(drilldown.rows.length, "student")}`}
        onClick={() => setOpen(true)}
        className={cn("group/kpi relative min-w-0 cursor-pointer border border-transparent bg-surface pr-7 text-left tabular-nums hover:border-indigo-300 hover:bg-slate-50/60 hover:shadow-card-hover focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent transition-all duration-150", className)}>
        {children}
        <ArrowUpRight aria-hidden className="pointer-events-none absolute right-2 top-2 size-3.5 text-ink-4 opacity-40 transition-opacity group-hover/kpi:opacity-100 group-focus-visible/kpi:opacity-100" />
      </button>
      {open && <KpiDrilldownDrawer {...drilldown} open onClose={close} />}
    </>
  );
}
