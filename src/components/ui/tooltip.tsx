import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Lightweight CSS tooltip (hover + keyboard focus; tap on touch — tabIndex -1 lets a tap focus it without adding a Tab stop). */
export function Tooltip({
  content,
  side = "top",
  className,
  children,
}: {
  content: ReactNode;
  side?: "top" | "right" | "bottom";
  className?: string;
  children: ReactNode;
}) {
  return (
    <span tabIndex={-1} className="group/tt relative inline-flex outline-none">
      {children}
      <span
        role="tooltip"
        className={cn(
          "pointer-events-none absolute z-50 max-w-[calc(100vw-1rem)] whitespace-nowrap rounded-md max-sm:whitespace-normal bg-ink px-2 py-1 text-[12px] font-medium text-white opacity-0 transition-opacity duration-150",
          "group-hover/tt:opacity-100 group-focus-within/tt:opacity-100",
          side === "top" && "bottom-full left-1/2 mb-2 -translate-x-1/2",
          side === "bottom" && "left-1/2 top-full mt-2 -translate-x-1/2",
          side === "right" && "left-full top-1/2 ml-3 -translate-y-1/2",
          className,
        )}
      >
        {content}
      </span>
    </span>
  );
}
