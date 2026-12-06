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
    <nav aria-label="Visa sections" className="flex w-fit items-center gap-0.5 rounded-lg bg-slate-100 p-0.5">
      {VISA_TABS.map((t) => {
        const active = pathname === t.href;
        return (
          <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined}
            className={cn("inline-flex h-7 items-center rounded-md px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40",
              active ? "bg-white text-ink shadow-pill" : "text-slate-500 hover:text-ink")}>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
