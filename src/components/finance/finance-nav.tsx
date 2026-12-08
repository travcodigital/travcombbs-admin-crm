"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** Finance section header: the page title and its two sub-pages (Finance sheets · Payment Logs). */
export const FINANCE_TABS = [
  { href: "/finance", label: "Finance" },
  { href: "/finance/logs", label: "Payment Logs" },
] as const;

export function FinanceNav() {
  const pathname = usePathname();
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h1 className="text-[19px] font-bold leading-tight tracking-[-0.02em] text-ink">Finance</h1>
      <nav aria-label="Finance" className="flex items-center gap-0.5 rounded-lg bg-slate-100 p-0.5 max-[399px]:w-full">
        {FINANCE_TABS.map((t) => {
          const active = pathname === t.href;
          return (
            <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined}
              className={cn("inline-flex h-9 items-center justify-center whitespace-nowrap rounded-md px-3 text-[12.5px] max-[399px]:flex-1 sm:h-7 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40",
                active ? "bg-white text-ink shadow-pill" : "text-slate-500 hover:text-ink")}>
              {t.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
