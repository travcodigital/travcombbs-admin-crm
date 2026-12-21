"use client";

import Link from "next/link";
import { useRef } from "react";
import { useRevealActiveTab } from "@/hooks/use-reveal-active-tab";
import { SETTINGS_TABS, USER_MANAGEMENT_ITEM, type SettingsTab } from "@/components/shell/nav";
import { cn } from "@/lib/utils";

/**
 * Settings section tabs. Phones: one horizontally scrollable strip (bleeds to the screen edge) that scrolls the
 * active tab into view without moving the page. From sm: the original wrapping pill row.
 * `isOwner` (server-verified) adds User Management (`/settings/users`, Owner-only — enforced on the server).
 */
export function SettingsTabs({ active, isOwner = false }: { active: SettingsTab | "users"; isOwner?: boolean }) {
  const strip = useRef<HTMLElement>(null);
  useRevealActiveTab(strip, active);
  const tabs = [
    ...SETTINGS_TABS.map((t) => ({ value: t.value as SettingsTab | "users", label: t.label, href: t.value === "general" ? "/settings" : `/settings?tab=${t.value}` })),
    ...(isOwner ? [{ value: "users" as const, label: USER_MANAGEMENT_ITEM.label, href: USER_MANAGEMENT_ITEM.href }] : []),
  ];

  return (
    <nav ref={strip} aria-label="Settings sections"
      className="-mx-4 flex gap-2 overflow-x-auto overscroll-x-contain px-4 text-sm [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 [&::-webkit-scrollbar]:hidden">
      {tabs.map((t) => (
        <Link key={t.value} href={t.href} aria-current={active === t.value ? "page" : undefined}
          className={cn("shrink-0 whitespace-nowrap rounded-lg px-3 py-2 transition-colors max-sm:inline-flex max-sm:h-9 max-sm:items-center max-sm:rounded-full max-sm:border max-sm:px-3.5 max-sm:text-[13px] max-sm:font-medium",
            active === t.value ? "bg-white shadow-card max-sm:border-blue-200 max-sm:bg-accent-tint max-sm:text-accent-hover max-sm:shadow-none" : "text-ink-3 hover:text-ink max-sm:border-line max-sm:bg-white max-sm:text-ink-2")}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
