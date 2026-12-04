"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, LoaderCircle, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { inputClass } from "./form";

export type SearchOption = { value: string; label: string };

const LIMIT = 150;

/**
 * Searchable single-select (combobox + listbox). Type to filter, ↑/↓ to move, Enter to pick, Esc to close.
 * Long lists (cities) render the first matches only, so typing narrows them instantly.
 */
export function SearchSelect({ id, value, options, onChange, placeholder = "Select…", disabled, loading, invalid, emptyText = "No matches" }: {
  id: string;
  value: string;
  options: SearchOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  loading?: boolean;
  invalid?: boolean;
  emptyText?: string;
}) {
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const selected = options.find((o) => o.value === value);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
    // Prefix matches first ("Go" → Goa before Chicago).
    return (q ? [...all].sort((a, b) => Number(!a.label.toLowerCase().startsWith(q)) - Number(!b.label.toLowerCase().startsWith(q))) : all).slice(0, LIMIT);
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, open, listId]);

  const openList = () => {
    if (disabled) return;
    setQuery("");
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const pick = (option: SearchOption) => {
    onChange(option.value);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={root} className="relative">
      <div className="relative">
        {open ? <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-ink-4" /> : null}
        <input
          ref={input}
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-invalid={invalid || undefined}
          aria-activedescendant={open && matches[active] ? `${listId}-${active}` : undefined}
          autoComplete="off"
          disabled={disabled}
          value={open ? query : selected?.label ?? value}
          placeholder={open ? `Search ${selected?.label ?? ""}`.trim() : placeholder}
          onFocus={openList}
          onClick={() => !open && openList()}
          onChange={(e) => { setQuery(e.target.value); setActive(0); setOpen(true); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); if (!open) openList(); else setActive((i) => Math.min(i + 1, matches.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
            else if (e.key === "Enter" && open) { e.preventDefault(); if (matches[active]) pick(matches[active]); }
            else if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
            else if (e.key === "Tab") setOpen(false);
          }}
          className={cn(inputClass, "cursor-pointer pr-9", open && "cursor-text pl-8")}
        />
        <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-4">
          {loading ? <LoaderCircle className="size-4 animate-spin" /> : <ChevronDown className={cn("size-4 transition-transform duration-150", open && "rotate-180")} />}
        </span>
      </div>
      {open ? (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1.5 max-h-64 w-full overflow-y-auto rounded-xl bg-white p-1 shadow-[0_12px_32px_rgba(15,23,42,0.14)] ring-1 ring-slate-900/[0.06]">
          {matches.length ? matches.map((o, i) => (
            <li key={o.value} id={`${listId}-${i}`} role="option" aria-selected={o.value === value}
              onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setActive(i)}
              className={cn("flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] text-ink", i === active && "bg-slate-100")}>
              <span className="min-w-0 flex-1">{o.label}</span>
              {o.value === value ? <Check className="size-3.5 shrink-0 text-blue-600" /> : null}
            </li>
          )) : <li className="px-2.5 py-2 text-[12.5px] text-ink-3">{loading ? "Loading…" : emptyText}</li>}
          {matches.length === LIMIT ? <li className="px-2.5 py-1.5 text-[11.5px] text-ink-4">Type to narrow the list…</li> : null}
        </ul>
      ) : null}
    </div>
  );
}
