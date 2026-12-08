"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Checkbox } from "@/components/ui/form";
import { Popover } from "@/components/ui/popover";
import { cn, includesQuery } from "@/lib/utils";

export type FilterOption = { value: string; label: string; count?: number };

/** "+ Stage" dashed pill → popover checklist; becomes a solid pill with a clear (×) when active. */
export function FilterPill({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: FilterOption[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [q, setQ] = useState("");
  const active = selected.size > 0;
  const summary =
    selected.size === 1 ? options.find((o) => selected.has(o.value))?.label ?? "1 selected" : `${selected.size} selected`;

  const toggle = (value: string) => {
    const next = new Set(selected);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    onChange(next);
  };

  return (
    <Popover
      trigger={({ open, toggle: toggleOpen }) => (
        <span
          className={cn(
            "inline-flex h-8 items-center rounded-lg border text-[12.5px] font-medium transition-colors duration-150",
            active ? "border-blue-200 bg-accent-tint text-accent-hover" : "border-dashed border-line-strong text-ink-3 hover:bg-hover hover:text-ink",
            open && !active && "bg-hover text-ink",
          )}
        >
          <button type="button" onClick={toggleOpen} aria-expanded={open} className="inline-flex h-full items-center gap-1.5 pl-2.5 pr-2.5">
            {active ? (
              <>
                <span className="text-accent-hover/70">{label}:</span>
                <span className="max-w-36 truncate">{summary}</span>
              </>
            ) : (
              <>
                <Plus className="size-3.5" /> {label}
              </>
            )}
          </button>
          {active ? (
            <button
              type="button"
              aria-label={`Clear ${label} filter`}
              onClick={() => onChange(new Set())}
              className="mr-1 grid size-7 place-items-center rounded hover:bg-blue-100 sm:size-5"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </span>
      )}
    >
      {() => (
        <div className="w-full sm:w-60">
          {options.length > 7 ? (
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={`Filter ${label.toLowerCase()}…`}
              className="mb-1 h-10 w-full rounded-md border sm:h-8 border-line px-2.5 text-[12.5px] outline-none focus:border-accent"
            />
          ) : null}
          <ul className="max-h-[60dvh] overflow-y-auto overscroll-contain sm:max-h-64">
            {options.filter((o) => includesQuery(q, o.label)).map((o) => (
              <li key={o.value}>
                <label className="flex h-11 cursor-pointer items-center sm:h-8 gap-2.5 rounded-md px-2 text-[13px] text-ink-2 hover:bg-hover">
                  <Checkbox checked={selected.has(o.value)} onChange={() => toggle(o.value)} />
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {o.count !== undefined ? <span className="tabular text-[12px] text-ink-4">{o.count}</span> : null}
                </label>
              </li>
            ))}
            {options.length === 0 ? <li className="px-2 py-3 text-[12.5px] text-ink-4">No values yet</li> : null}
          </ul>
        </div>
      )}
    </Popover>
  );
}
