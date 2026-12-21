"use client";

import type { ReactNode } from "react";
import { ListFilter, X } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { FilterButton } from "@/components/ui/filter-sheet";
import { Select } from "@/components/ui/form";
import { Popover } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { cn } from "@/lib/utils";

/**
 * The one compact "Filter" button shared by /finance and /finance/logs: a count pill when filters are applied, and a
 * popover holding every filter of the page plus "Clear filters". Pages pass their own fields as children.
 * Phones: search sits in the toolbar itself (`ToolbarSearch`), so the button is icon + count of the other filters and the
 * panel is a titled bottom sheet with Clear all / Show results pinned at the bottom.
 */
export function FilterPopover({ active, search, onSearch, results, onClear, children }: {
  active: number; search: string; onSearch: (v: string) => void;
  /** Phone sheet's primary button, e.g. "Show 12 students". */
  results: string; onClear: () => void; children: ReactNode;
}) {
  const others = active - (search.trim() ? 1 : 0);
  return (
    <Popover align="end" className="w-[320px] p-0 max-sm:pb-0"
      trigger={({ open, toggle }) => (<>
        <FilterButton iconOnly count={others} onClick={toggle} className="sm:hidden" />
        <button type="button" onClick={toggle} aria-expanded={open} aria-haspopup="dialog"
          className={cn(buttonClasses("secondary", "xs"), "hidden h-8 justify-center gap-1.5 sm:inline-flex", (open || active > 0) && "border-accent/40 text-ink")}>
          <ListFilter className={active ? "text-accent" : undefined} /> Filter
          {active ? <span className="tabular-nums grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[10.5px] font-semibold leading-none text-white">{active}</span> : null}
        </button>
      </>)}>
      {(close) => (
        <div role="dialog" aria-label="Filters">
          <div className="sticky top-0 z-10 flex h-14 items-center border-b border-line-soft bg-surface pl-4 pr-2 sm:hidden">
            <p className="flex-1 text-[16px] font-semibold text-ink">{others ? `Filters · ${others} active` : "Filters"}</p>
            <button type="button" onClick={close} aria-label="Close filters" className="grid size-10 place-items-center rounded-lg text-ink-3 active:bg-subtle"><X className="size-4" /></button>
          </div>
          <div className="space-y-2.5 p-3 max-sm:space-y-4 max-sm:p-4">
            <div className="max-sm:hidden"><FilterSearch value={search} onChange={onSearch} /></div>
            {children}
          </div>
          <div className="sticky bottom-0 grid grid-cols-2 gap-2 border-t border-line-soft bg-surface px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:hidden">
            <button type="button" onClick={onClear} disabled={!active} className="h-11 rounded-lg border border-line text-[14px] font-medium text-ink-2 active:bg-subtle disabled:text-ink-4">Clear all</button>
            <button type="button" onClick={close} className="h-11 truncate rounded-lg bg-accent px-2 text-[14px] font-semibold text-white active:bg-accent-hover">{results}</button>
          </div>
          <div className="hidden items-center justify-between border-t sm:flex border-slate-100 px-3 py-2">
            <span className="text-[11.5px] text-slate-400">{active ? `${active} filter${active === 1 ? "" : "s"} applied` : "No filters applied"}</span>
            <button type="button" onClick={onClear} disabled={!active}
              className="inline-flex h-9 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-accent sm:h-7 hover:bg-accent-tint/50 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent">
              <X className="size-3.5" /> Clear filters
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}

/** Phones: the always-visible search of the toolbar row (sm+ keeps it inside the popover). */
export function ToolbarSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <SearchInput value={value} onChange={onChange} placeholder="Name or TRV ID" className="h-10 flex-1 sm:hidden" />;
}

/** A labelled row inside the popover. */
export function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-400 max-sm:mb-1.5 max-sm:text-[12.5px] max-sm:font-medium max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3">{label}</span>
      {children}
    </label>
  );
}

function FilterSearch({ value, onChange, placeholder = "Student name or TRV ID" }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return <FilterField label="Search"><SearchInput value={value} onChange={onChange} placeholder={placeholder} className="w-full" /></FilterField>;
}

export function FilterSelect({ label, value, onChange, options, all }: {
  label: string; value: string; onChange: (v: string) => void; options: readonly (readonly [string, string])[]; all: string;
}) {
  return (
    <FilterField label={label}>
      <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}
        className={cn("h-10 w-full text-[12.5px] sm:h-8", value && "border-accent/40 bg-accent-tint/40 text-ink")}>
        <option value="">{all}</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </Select>
    </FilterField>
  );
}
