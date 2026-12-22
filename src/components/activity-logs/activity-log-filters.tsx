"use client";

import { useEffect, useEffectEvent, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { FilterButton, FilterChips, FilterSheet, SheetChoices, SheetField } from "@/components/ui/filter-sheet";
import { SearchInput } from "@/components/ui/search-input";
import { useRevealActiveTab } from "@/hooks/use-reveal-active-tab";
import {
  ACTIVITY_PILLS, activeActivityPill, activityActionLabel, parseActivityFilters, type ActivityCategory, type ActivityCountedAction, type ActivityPill, type ActivityTone,
} from "@/lib/activity-log-model";
import { CRM_ROLES, CRM_ROLE_GROUP_LABEL } from "@/lib/auth-model";
import { cn, formatDateIN } from "@/lib/utils";
import type { CrmRole } from "@/types/database";

type Actor = { id: string; name: string; email: string; role: CrmRole };
const DOT: Record<ActivityTone, string> = { green: "bg-emerald-500", red: "bg-rose-500", amber: "bg-amber-500", blue: "bg-accent", slate: "bg-ink-4" };

/** Quick-filter pills + filter bar for Activity Logs. State lives in the URL; the server loader validates every value again. */
export function ActivityLogFilters({ counts, actionCounts, actors, total }: {
  counts: Partial<Record<ActivityCategory, number>>;
  actionCounts: Record<ActivityCountedAction, number>;
  actors: Actor[];
  total: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const [sheet, setSheet] = useState(false);
  const [resets, setResets] = useState(0);
  const strip = useRef<HTMLDivElement>(null);

  const filters = parseActivityFilters(Object.fromEntries(params));
  const { actor = "", from = "", to = "" } = filters;
  const urlQ = params.get("q") ?? "";
  const pill = activeActivityPill(filters);
  useRevealActiveTab(strip, pill, '[aria-pressed="true"]');

  // The newest intended query: a second change made before the first one lands must build on it, not on the old URL.
  const url = params.toString();
  const [latest, setLatest] = useState({ query: url, url });
  if (latest.url !== url) setLatest({ query: url, url });
  const go = (next: URLSearchParams) => {
    const qs = next.toString();
    setLatest({ query: qs, url });
    start(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };
  const apply = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(latest.query);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    next.delete("page");
    go(next);
  };

  const [q, setQ] = useState(urlQ);
  const [sentQ, setSentQ] = useState(urlQ);
  const [seenQ, setSeenQ] = useState(urlQ);
  if (seenQ !== urlQ) {
    setSeenQ(urlQ);
    // Cleared from outside (the sidebar link opens the page without filters), not by typing.
    if (!urlQ && sentQ) { setQ(""); setSentQ(""); }
  }
  const search = useEffectEvent((term: string) => { setSentQ(term); apply({ q: term }); });
  useEffect(() => {
    const term = q.trim();
    if (term === sentQ) return;
    const t = setTimeout(() => search(term), 300);
    return () => clearTimeout(t);
  }, [q, sentQ]);

  const reset = () => {
    setQ(""); setSentQ("");
    setResets((n) => n + 1);
    go(new URLSearchParams());
  };

  const allCount = Object.values(counts).reduce((sum, n) => sum + (n ?? 0), 0);
  const countOf = (p: ActivityPill) => (p.action ? actionCounts[p.action] : p.category ? (counts[p.category] ?? 0) : allCount);

  const chips = [
    ...(actor ? [{ key: "actor", label: `By ${actors.find((a) => a.id === actor)?.name ?? "one user"}`, onRemove: () => apply({ actor: "" }) }] : []),
    ...(from ? [{ key: "from", label: `From ${formatDateIN(from)}`, onRemove: () => apply({ from: "" }) }] : []),
    ...(to ? [{ key: "to", label: `To ${formatDateIN(to)}`, onRemove: () => apply({ to: "" }) }] : []),
  ];
  const filtered = Boolean(q || pill !== "all" || chips.length);
  const label = (a: Actor) => (a.name === a.email ? a.email : `${a.name} · ${a.email}`);
  // An action without its own pill can only come from a typed URL: say so instead of showing no active filter.
  const oneAction = pill === null && filters.action ? [{ key: "action", label: activityActionLabel(filters.action), onRemove: () => apply({ action: "" }) }] : [];

  return (
    <div className={cn("space-y-3", pending && "opacity-80")} aria-busy={pending}>
      <div ref={strip} role="group" aria-label="Event type"
        className="-mx-4 flex gap-1.5 overflow-x-auto overscroll-x-contain px-4 [scrollbar-width:none] sm:mx-0 sm:px-0 lg:flex-wrap lg:overflow-visible [&::-webkit-scrollbar]:hidden">
        {ACTIVITY_PILLS.map((p) => {
          const on = pill === p.key;
          return (
            <button key={p.key} type="button" aria-pressed={on} onClick={() => apply({ category: p.category, action: p.action })}
              className={cn("inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[13px] font-medium transition-colors sm:h-8",
                on ? "border-blue-200 bg-accent-tint text-accent-hover" : "border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink")}>
              {p.tone ? <span aria-hidden className={cn("size-1.5 rounded-full", DOT[p.tone])} /> : null}
              {p.label}
              <span className={cn("tabular text-[12px]", on ? "text-accent-hover/75" : "text-ink-3")}>{countOf(p).toLocaleString("en-IN")}</span>
            </button>
          );
        })}
      </div>
      <FilterChips items={oneAction} />

      {/* Phones: search + Filters in one row; the user and date range live in the sheet. */}
      <div className="space-y-3 sm:hidden">
        <div className="flex items-center gap-2">
          <SearchInput value={q} onChange={setQ} placeholder="Student, TRV ID or user" className="h-10 flex-1" />
          <FilterButton count={chips.length} onClick={() => setSheet(true)} />
        </div>
        <FilterChips items={chips} />
        <FilterSheet open={sheet} onClose={() => setSheet(false)} count={chips.length} results={`Show ${total.toLocaleString("en-IN")} ${total === 1 ? "entry" : "entries"}`}
          onClear={() => { setResets((n) => n + 1); apply({ actor: "", from: "", to: "" }); }}>
          {CRM_ROLES.map((role) => {
            const people = actors.filter((a) => a.role === role);
            return people.length ? (
              <SheetField key={role} label={`Performed by · ${CRM_ROLE_GROUP_LABEL[role]}`}>
                <SheetChoices options={people.map((a) => ({ value: a.id, label: a.name }))} selected={new Set([actor])} onToggle={(v) => apply({ actor: v === actor ? "" : v })} />
              </SheetField>
            ) : null;
          })}
          <div className="grid grid-cols-2 gap-3">
            <SheetField label="From"><DateFilter key={resets} label="From date" value={from} max={to} onApply={(v) => apply({ from: v })} inputClassName="h-11" /></SheetField>
            <SheetField label="To"><DateFilter key={resets} label="To date" value={to} min={from} onApply={(v) => apply({ to: v })} inputClassName="h-11" /></SheetField>
          </div>
        </FilterSheet>
      </div>

      <div className="hidden gap-2 sm:grid sm:grid-cols-[minmax(0,1fr)_21rem] lg:flex lg:flex-wrap lg:items-center">
        <SearchInput value={q} onChange={setQ} placeholder="Student, TRV ID, user or summary" className="h-9 lg:w-72" />
        <div className="relative min-w-0 sm:max-lg:order-1 lg:w-52">
        <Select aria-label="Performed by" value={actor} onChange={(e) => apply({ actor: e.target.value })} className="h-9 bg-surface">
          <option value="">Performed by anyone</option>
          {CRM_ROLES.map((role) => {
            const people = actors.filter((a) => a.role === role);
            return people.length ? (
              <optgroup key={role} label={CRM_ROLE_GROUP_LABEL[role]}>
                {people.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}
              </optgroup>
            ) : null;
          })}
        </Select>
        <ChevronDown aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-4" />
        </div>
        <div className="grid grid-cols-2 gap-2 sm:max-lg:order-1 lg:flex lg:items-center">
          <DateFilter key={`from-${resets}`} label="From" value={from} max={to} onApply={(v) => apply({ from: v })} inputClassName="h-9 pl-12" className="lg:w-44" prefix />
          <DateFilter key={`to-${resets}`} label="To" value={to} min={from} onApply={(v) => apply({ to: v })} inputClassName="h-9 pl-12" className="lg:w-44" prefix />
        </div>
        <Button variant="ghost" size="sm" disabled={!filtered} onClick={reset} className="h-9 justify-self-start">
          <RotateCcw /> Reset
        </Button>
      </div>
    </div>
  );
}

/**
 * One date bound. The field reports "" while a date is half typed, so a complete date applies at once and an emptied
 * field only after a pause; otherwise correcting a date would drop the filter (or snap the old text back) mid-edit.
 */
function DateFilter({ label, value, min, max, onApply, className, inputClassName, prefix = false }: {
  label: string; value: string; min?: string; max?: string; onApply: (iso: string) => void; className?: string; inputClassName?: string;
  /** Shows the label inside the field (inline bar). */
  prefix?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) { setSeen(value); setDraft(value); }
  const clear = useEffectEvent(() => onApply(""));
  useEffect(() => {
    if (draft || !value) return;
    const t = setTimeout(() => clear(), 900);
    return () => clearTimeout(t);
  }, [draft, value]);
  const change = (iso: string) => {
    setDraft(iso);
    if (iso && iso !== value) onApply(iso);
  };
  return (
    <div className={cn("relative min-w-0", className)}>
      {prefix ? <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-[12px] font-medium text-ink-3">{label}</span> : null}
      <IndianDateInput aria-label={prefix ? `${label} date` : label} value={draft} min={min || undefined} max={max || undefined} onChange={change} inputClassName={inputClassName} />
    </div>
  );
}
