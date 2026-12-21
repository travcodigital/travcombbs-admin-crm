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
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 max-sm:block">
      <h1 className="text-[19px] font-bold leading-tight tracking-[-0.02em] text-ink max-sm:sr-only">Finance</h1>
      <nav aria-label="Finance" className="flex items-center gap-0.5 rounded-lg bg-slate-100 p-0.5 max-sm:-mx-4 max-sm:-mt-4 max-sm:w-auto max-sm:gap-6 max-sm:rounded-none max-sm:border-b max-sm:border-line max-sm:bg-transparent max-sm:px-4 max-sm:py-0">
        {FINANCE_TABS.map((t) => {
          const active = pathname === t.href;
          return (
            <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined}
              className={cn("inline-flex h-9 items-center justify-center whitespace-nowrap rounded-md px-3 text-[12.5px] max-sm:-mb-px max-sm:h-12 max-sm:rounded-none max-sm:border-b-2 max-sm:px-0 max-sm:text-[14px] sm:h-7 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40",
                active ? "bg-white text-ink shadow-pill max-sm:border-ink max-sm:bg-transparent max-sm:shadow-none" : "text-slate-500 hover:text-ink max-sm:border-transparent")}>
              {t.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
