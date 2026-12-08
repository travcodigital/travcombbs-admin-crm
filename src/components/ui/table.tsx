import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Crisp table primitives: 1px row dividers, sticky-free, horizontally scrollable wrapper. */
export function TableWrap({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("w-full overflow-x-auto", className)} {...props} />;
}

export function Table({ className, ...props }: ComponentProps<"table">) {
  return <table className={cn("w-full border-collapse text-left text-[13px]", className)} {...props} />;
}

export function THead({ className, ...props }: ComponentProps<"thead">) {
  return <thead className={cn("border-b border-line-soft bg-hover", className)} {...props} />;
}

export function Th({ className, ...props }: ComponentProps<"th">) {
  return (
    <th
      className={cn("h-9 whitespace-nowrap px-4 text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3", className)}
      {...props}
    />
  );
}

export function TBody({ className, ...props }: ComponentProps<"tbody">) {
  return <tbody className={cn("divide-y divide-line-soft", className)} {...props} />;
}

export function Tr({ className, interactive, ...props }: ComponentProps<"tr"> & { interactive?: boolean }) {
  return (
    <tr
      className={cn("transition-colors duration-100", interactive && "cursor-pointer hover:bg-hover", className)}
      {...props}
    />
  );
}

export function Td({ className, ...props }: ComponentProps<"td">) {
  return <td className={cn("h-[52px] px-4 align-middle text-ink-2", className)} {...props} />;
}

/**
 * Controlled horizontal scroll for genuinely tabular grids: bleeds to the screen edge on phones (so a wide table uses
 * the full width), sits flush from sm, and shows edge shadows only where more columns are hidden. Desktop-identical
 * when the table fits.
 */
export function TableScroll({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("scroll-shadow-x -mx-3 w-[calc(100%+1.5rem)] px-3 sm:mx-0 sm:w-full sm:px-0", className)} {...props} />;
}

/**
 * Desktop table + mobile stacked cards: render the same rows twice and let CSS pick one —
 * `<DesktopOnly><Table>…</Table></DesktopOnly><MobileOnly>{rows.map(… <Card/>)}</MobileOnly>`. `from` = first width
 * that shows the table (default md / 768px).
 */
export function DesktopOnly({ from = "md", className, ...props }: ComponentProps<"div"> & { from?: "sm" | "md" | "lg" }) {
  return <div className={cn("hidden", from === "sm" && "sm:block", from === "md" && "md:block", from === "lg" && "lg:block", className)} {...props} />;
}

export function MobileOnly({ until = "md", className, ...props }: ComponentProps<"div"> & { until?: "sm" | "md" | "lg" }) {
  return <div className={cn(until === "sm" && "sm:hidden", until === "md" && "md:hidden", until === "lg" && "lg:hidden", className)} {...props} />;
}
