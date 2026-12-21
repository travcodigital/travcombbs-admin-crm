"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * Visa section switch (Visa Management · Departure) — the Finance sub-nav pattern, without a heading: the section
 * title is already the shell command bar's breadcrumb, so it appears once.
 */
export const VISA_TABS = [
  { href: "/visa", label: "Visa Management" },
  { href: "/visa/departure", label: "Departure" },
] as const;

export function VisaNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Visa sections" className="flex w-fit max-w-full items-center gap-0.5 overflow-x-auto rounded-lg bg-slate-100 p-0.5 [scrollbar-width:none] max-sm:-mx-4 max-sm:-mt-4 max-sm:w-auto max-sm:gap-6 max-sm:rounded-none max-sm:border-b max-sm:border-line max-sm:bg-transparent max-sm:px-4 max-sm:py-0 max-sm:max-w-none [&::-webkit-scrollbar]:hidden">
      {VISA_TABS.map((t) => {
        const active = pathname === t.href;
        return (
          <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined}
            className={cn("inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-md px-3 text-[12.5px] max-sm:-mb-px max-sm:h-12 max-sm:rounded-none max-sm:border-b-2 max-sm:px-0 max-sm:text-[14px] sm:h-7 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40",
              active ? "bg-white text-ink shadow-pill max-sm:border-ink max-sm:bg-transparent max-sm:shadow-none" : "text-slate-500 hover:text-ink max-sm:border-transparent")}>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
