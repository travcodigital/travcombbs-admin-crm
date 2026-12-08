"use client";

import type { ReactNode } from "react";
import { ListFilter, X } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { Popover } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { cn } from "@/lib/utils";

/**
 * The one compact "Filter" button shared by /finance and /finance/logs: a count pill when filters are applied, and a
 * popover holding every filter of the page plus "Clear filters". Pages pass their own fields as children.
 */
export function FilterPopover({ active, onClear, children }: { active: number; onClear: () => void; children: ReactNode }) {
  return (
    <Popover align="end" className="w-[320px] p-0"
      trigger={({ open, toggle }) => (
        <button type="button" onClick={toggle} aria-expanded={open} aria-haspopup="dialog"
          className={cn(buttonClasses("secondary", "xs"), "h-10 w-full justify-center gap-1.5 sm:h-8 sm:w-auto", (open || active > 0) && "border-accent/40 text-ink")}>
          <ListFilter className={active ? "text-accent" : undefined} /> Filter
          {active ? <span className="tabular-nums grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[10.5px] font-semibold leading-none text-white">{active}</span> : null}
        </button>
      )}>
      {() => (
        <div role="dialog" aria-label="Filters">
          <div className="space-y-2.5 p-3">{children}</div>
          <div className="flex items-center justify-between border-t border-slate-100 px-3 py-2">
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

/** A labelled row inside the popover. */
export function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">{label}</span>
      {children}
    </label>
  );
}

export function FilterSearch({ value, onChange, placeholder = "Student name or TRV ID" }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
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
