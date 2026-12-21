"use client";

import { Search, X } from "lucide-react";
import { cn } from "@/lib/utils";

export function SearchInput({
  value,
  onChange,
  placeholder = "Search…",
  className,
  autoFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
}) {
  return (
    <label className={cn("relative flex h-8 min-w-0 items-center", className)}>
      <Search aria-hidden className="pointer-events-none absolute left-3 size-4 sm:left-2.5 sm:size-[15px] text-ink-4" />
      <input
        type="search"
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-full w-full min-w-0 rounded-lg border border-line bg-surface pl-9 pr-9 sm:pl-8 sm:pr-7 text-[13px] text-ink outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-ink-4 hover:border-line-strong focus:border-accent focus:ring-3 focus:ring-accent/10 [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear search"
          className="absolute right-1 grid size-8 sm:right-1.5 sm:size-5 place-items-center rounded text-ink-4 hover:bg-subtle hover:text-ink"
        >
          <X className="size-3.5" />
        </button>
      ) : null}
    </label>
  );
}
