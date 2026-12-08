"use client";

import Link from "next/link";
import { useRef } from "react";
import { useRevealActiveTab } from "@/hooks/use-reveal-active-tab";
import { SETTINGS_TABS, type SettingsTab } from "@/components/shell/nav";
import { cn } from "@/lib/utils";

/**
 * Settings section tabs. Phones: one horizontally scrollable strip (bleeds to the screen edge) that scrolls the
 * active tab into view without moving the page. From sm: the original wrapping pill row.
 */
export function SettingsTabs({ active }: { active: SettingsTab }) {
  const strip = useRef<HTMLElement>(null);
  useRevealActiveTab(strip, active);

  return (
    <nav ref={strip} aria-label="Settings sections"
      className="-mx-3 flex gap-2 overflow-x-auto overscroll-x-contain px-3 text-sm [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 [&::-webkit-scrollbar]:hidden">
      {SETTINGS_TABS.map((t) => (
        <Link key={t.value} href={t.value === "general" ? "/settings" : `/settings?tab=${t.value}`} aria-current={active === t.value ? "page" : undefined}
          className={cn("shrink-0 whitespace-nowrap rounded-lg px-3 py-2.5 transition-colors sm:py-2", active === t.value ? "bg-white shadow-card" : "text-ink-3 hover:text-ink")}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
