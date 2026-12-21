"use client";

import type { ReactNode } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Modal } from "./modal";

/**
 * Phone filter pattern shared by every list page: one toolbar row (search · Filters button · main action), a bottom
 * sheet holding the page's own filter fields, and a slim chip strip that exists only while filters are applied.
 * Filters apply as they are picked, so the footer closes the sheet on the already-filtered list. Desktop keeps its own
 * toolbar — pages render these behind `sm:hidden`.
 */
export function FilterButton({ count, onClick, label = "Filters", iconOnly = false, className }: {
  count: number;
  onClick: () => void;
  label?: string;
  /** Icon + count only (rows that also carry a labelled main action). */
  iconOnly?: boolean;
  className?: string;
}) {
  return (
    <button type="button" onClick={onClick} aria-haspopup="dialog" aria-label={count ? `${label} (${count} active)` : label}
      className={cn(
        "relative inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border text-[13px] font-medium transition-colors active:bg-subtle",
        iconOnly ? "w-10" : "px-3",
        count ? "border-blue-200 bg-accent-tint text-accent-hover" : "border-line bg-surface text-ink-2",
        className,
      )}>
      <SlidersHorizontal className="size-4 shrink-0" strokeWidth={1.9} />
      {iconOnly ? null : label}
      {count ? (
        <span className={cn("tabular grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[10.5px] font-semibold leading-none text-white", iconOnly && "absolute -right-1.5 -top-1.5 ring-2 ring-canvas")}>{count}</span>
      ) : null}
    </button>
  );
}

export function FilterSheet({ open, onClose, count, onClear, results, children }: {
  open: boolean;
  onClose: () => void;
  count: number;
  onClear: () => void;
  /** Live result label for the primary button, e.g. "Show 12 students". */
  results: string;
  children: ReactNode;
}) {
  return (
    <Modal open={open} onClose={onClose} size="sm" title={count ? `Filters · ${count} active` : "Filters"} bodyClassName="space-y-4"
      footer={
        <div className="grid w-full grid-cols-2 gap-2">
          <button type="button" onClick={onClear} disabled={!count} className="h-11 rounded-lg border border-line bg-surface text-[14px] font-medium text-ink-2 active:bg-subtle disabled:text-ink-4">Clear all</button>
          <button type="button" onClick={onClose} className="h-11 truncate rounded-lg bg-accent px-2 text-[14px] font-semibold text-white active:bg-accent-hover">{results}</button>
        </div>
      }>
      {children}
    </Modal>
  );
}

/** Labelled row inside the sheet. */
export function SheetField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 text-[12.5px] font-medium text-ink-3">{label}</p>
      {children}
    </div>
  );
}

/** Multi- or single-choice chips inside the sheet (short option lists: every choice visible, one tap each). */
export function SheetChoices({ options, selected, onToggle }: {
  options: readonly { value: string; label: string; count?: number }[];
  selected: ReadonlySet<string>;
  onToggle: (value: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = selected.has(o.value);
        return (
          <button key={o.value} type="button" aria-pressed={on} onClick={() => onToggle(o.value)}
            className={cn("inline-flex h-9 max-w-full items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors",
              on ? "border-blue-200 bg-accent-tint text-accent-hover" : "border-line bg-surface text-ink-2 active:bg-subtle")}>
            <span className="truncate">{o.label}</span>
            {o.count !== undefined ? <span className={cn("tabular text-[12px]", on ? "text-accent-hover/70" : "text-ink-4")}>{o.count}</span> : null}
          </button>
        );
      })}
      {options.length === 0 ? <p className="text-[13px] text-ink-4">No values yet</p> : null}
    </div>
  );
}

/** Applied filters, one removable chip each. Renders nothing when no filter is applied. */
export function FilterChips({ items, className }: { items: { key: string; label: string; onRemove: () => void }[]; className?: string }) {
  if (!items.length) return null;
  return (
    <div className={cn("-mx-4 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", className)} aria-label="Applied filters">
      {items.map((i) => (
        <button key={i.key} type="button" onClick={i.onRemove} aria-label={`Remove filter: ${i.label}`}
          className="inline-flex h-8 max-w-[14rem] shrink-0 items-center gap-1 rounded-full border border-blue-200 bg-accent-tint pl-3 pr-2 text-[12.5px] font-medium text-accent-hover active:bg-blue-100">
          <span className="truncate">{i.label}</span><X className="size-3.5 shrink-0" />
        </button>
      ))}
    </div>
  );
}
