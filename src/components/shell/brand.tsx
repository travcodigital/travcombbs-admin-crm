import { cn } from "@/lib/utils";

/** Travco Ops geometric mark: two offset chevrons forming a forward "T" path. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span className={cn("bg-gradient-to-r from-blue-600 to-indigo-600 grid size-9 shrink-0 place-items-center rounded-[10px] text-white ring-1 ring-white/15", className)}>
      <svg viewBox="0 0 24 24" aria-hidden className="size-[18px]" fill="none">
        <path d="M4 7h16" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M12 7v11" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M15.5 14.5 19 18l-3.5 3.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" opacity=".7" />
      </svg>
    </span>
  );
}
