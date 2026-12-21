"use client";

import { cn } from "@/lib/utils";

export type SegmentItem<T extends string> = { value: T; label: string; count?: number };

/** Track `bg-subtle` with a white elevated active pill. */
export function SegmentedControl<T extends string>({
  items,
  value,
  onChange,
  fullWidth = false,
  size = "md",
  ariaLabel,
  className,
}: {
  items: SegmentItem<T>[];
  value: T;
  onChange: (value: T) => void;
  fullWidth?: boolean;
  size?: "sm" | "md";
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn("rounded-lg bg-subtle p-1", fullWidth ? "flex w-full" : "inline-flex max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", className)}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={cn(
              "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-[background-color,color,box-shadow] duration-150",
              size === "sm" ? "h-8 px-3 text-[12.5px] sm:h-7 sm:px-2.5" : "h-8 px-3.5 text-[13px]",
              fullWidth && "flex-1",
              active ? "bg-surface text-ink shadow-pill" : "text-ink-3 hover:text-ink",
            )}
          >
            {item.label}
            {item.count !== undefined ? (
              <span className={cn("tabular text-[11.5px]", active ? "text-ink-3" : "text-ink-4")}>{item.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** Underlined sub-tabs used inside cards. */
export function UnderlineTabs<T extends string>({
  items,
  value,
  onChange,
  className,
}: {
  items: SegmentItem<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="tablist" className={cn("flex items-center gap-4 overflow-x-auto max-lg:[scrollbar-width:none] max-lg:[&::-webkit-scrollbar]:hidden", className)}>
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={cn(
              "relative inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap text-[13px] font-medium transition-colors duration-150",
              active ? "text-ink" : "text-ink-3 hover:text-ink-2",
            )}
          >
            {item.label}
            {item.count !== undefined ? (
              <span
                className={cn(
                  "tabular rounded-full px-1.5 text-[11px] font-medium leading-[18px] transition-colors duration-150",
                  active ? "bg-ink/[0.07] text-ink" : "bg-subtle text-ink-3",
                )}
              >
                {item.count}
              </span>
            ) : null}
            <span
              aria-hidden
              className={cn(
                "absolute inset-x-0 bottom-0 h-[2px] origin-center rounded-full bg-ink transition-[transform,opacity] duration-200 ease-[var(--ease-snappy)]",
                active ? "scale-x-100 opacity-100" : "scale-x-50 opacity-0",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}
