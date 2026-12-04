import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Command Center card surface. */
export const CC_CARD = "rounded-2xl bg-white ring-1 ring-slate-900/[0.05] shadow-[0_4px_20px_rgba(15,23,42,0.04)]";

export type CcScopeState = { country: string | null; university: string | null };

export function PanelHeader({ title, subtitle, children, className }: { title: ReactNode; subtitle?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <header className={cn("flex min-w-0 shrink-0 items-center gap-2 px-4 pt-3", className)}>
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[14px] font-bold leading-5 text-ink">{title}</h2>
        {subtitle ? <p className="truncate text-[11.5px] leading-4 text-ink-3">{subtitle}</p> : null}
      </div>
      {children}
    </header>
  );
}

const TONE: Record<"rose" | "amber" | "blue" | "slate" | "emerald" | "indigo", string> = {
  rose: "bg-rose-50 text-rose-700 ring-rose-200/70",
  amber: "bg-amber-50 text-amber-800 ring-amber-200/70",
  blue: "bg-blue-50 text-blue-700 ring-blue-200/70",
  slate: "bg-slate-100 text-slate-700 ring-slate-200",
  emerald: "bg-emerald-50 text-emerald-700 ring-emerald-200/70",
  indigo: "bg-indigo-50 text-indigo-700 ring-indigo-200/70",
};

export function Pill({ tone = "slate", children, className, title }: { tone?: keyof typeof TONE; children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex h-5 max-w-full shrink-0 items-center gap-1 truncate rounded-md px-1.5 text-[11px] font-semibold ring-1 ring-inset", TONE[tone], className)}>
      {children}
    </span>
  );
}

export const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
