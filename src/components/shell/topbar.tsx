"use client";

import Link from "next/link";
import { useSyncExternalStore, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Bell, ChevronRight, Menu, Plus, RefreshCw, Search } from "lucide-react";
import { APP_TIME_ZONE, cn } from "@/lib/utils";
import { BrandMark } from "./brand";
import { crumbsFor } from "./nav";
import { useShell } from "./shell-context";

/** Below lg: borderless 40px ghost buttons; the desktop command bar keeps its bordered 36px controls. */
const utilityButton = "grid size-10 lg:size-9 shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-slate-500 max-lg:border-transparent max-lg:bg-transparent max-lg:text-slate-600 max-lg:active:bg-slate-200/60 transition-colors hover:border-slate-300 hover:text-slate-900";
const syncTime = new Intl.DateTimeFormat("en-GB", { timeZone: APP_TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const subscribeToHydration = () => () => {};

export function Topbar() {
  const pathname = usePathname();
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const { headerContent, setEnrollmentOpen, setCommandOpen, setMobileNavOpen } = useShell();
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const current = hydrated && headerContent?.pathname === pathname ? headerContent : null;
  const crumbs = current?.crumbs ?? crumbsFor(pathname);
  const synced = current?.syncedAt ? syncTime.format(new Date(current.syncedAt)) : null;

  return (
    <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-1 border-b lg:h-16 border-line bg-canvas max-lg:bg-canvas/90 max-lg:backdrop-blur-md px-2 sm:gap-3 sm:px-4 md:px-6 lg:top-3 lg:mt-3 lg:before:absolute lg:before:inset-x-0 lg:before:-top-3 lg:before:h-3 lg:before:bg-canvas xl:px-8">
      <button type="button" onClick={() => setMobileNavOpen(true)} aria-label="Open navigation" aria-haspopup="dialog"
        className="grid size-10 shrink-0 place-items-center rounded-lg text-ink-2 active:bg-slate-200/60 sm:-ml-1 lg:hidden">
        <Menu className="size-5" />
      </button>
      {/* Tablet brand → Command Center (the desktop rail carries it from lg). Phones: the drawer carries it, the title gets the room. */}
      <Link href="/" aria-label="Travco Ops · Command Center" className="hidden shrink-0 rounded-[10px] sm:block lg:hidden">
        <BrandMark className="size-8 rounded-[9px]" />
      </Link>

      {pathname === "/" ? (
        <div className="flex min-w-0 flex-1 items-center gap-2 xl:gap-3">
          <h1 className="min-w-0 truncate text-[16px] font-semibold leading-tight tracking-tight text-slate-900 sm:text-lg sm:font-bold lg:line-clamp-2 lg:whitespace-normal lg:text-xl" title="Operations Command Center">
            <span className="max-sm:sr-only">Operations </span>Command Center
          </h1>
          {(synced || refreshing) && (
            <span role="status"
              className={cn("hidden shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-medium sm:inline-flex", refreshing ? "border-amber-100 bg-amber-50 text-amber-800" : "border-emerald-100 bg-emerald-50 text-emerald-800")}
              title={synced ? `Last synced at ${synced} IST` : undefined}>
              <span aria-hidden className={cn("size-1.5 rounded-full", refreshing ? "animate-pulse bg-amber-500" : "bg-emerald-500")} />
              {refreshing ? "Syncing" : "Live"}
              {!refreshing && synced && <span className="hidden tabular-nums lg:inline">· synced {synced}</span>}
            </span>
          )}
        </div>
      ) : (
        <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
          <ol className="flex min-w-0 items-center gap-1 text-[13px] sm:gap-1.5 sm:text-sm">
            {crumbs.map((crumb, index) => (
              <li key={index} className={cn("flex min-w-0 items-center gap-1 sm:gap-1.5", index > 0 && index < crumbs.length - 1 && "max-sm:hidden", crumbs.length > 2 && index === 0 && "max-sm:shrink-0")}>
                {index > 0 && <ChevronRight aria-hidden className="size-3 shrink-0 text-slate-400" />}
                {crumb.href ? (
                  <Link href={crumb.href} title={crumb.label} className="truncate font-medium text-slate-500 hover:text-slate-900">{crumb.label}</Link>
                ) : (
                  <span aria-current="page" title={crumb.label} className="truncate font-semibold text-slate-900 max-sm:text-[16px] max-sm:tracking-tight">{crumb.label}</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}

      <div className="flex shrink-0 items-center gap-0.5 sm:gap-2.5">
        <button type="button" onClick={() => setCommandOpen(true)} aria-label="Search students (⌘K)"
          className="flex size-10 shrink-0 items-center justify-center gap-2 rounded-lg lg:size-9 border border-slate-200 bg-white text-xs text-slate-500 max-lg:border-transparent max-lg:bg-transparent max-lg:text-slate-600 max-lg:active:bg-slate-200/60 transition-colors hover:border-slate-300 hover:text-slate-900 lg:w-auto xl:w-60 xl:justify-start xl:px-2.5 min-[1440px]:w-72">
          <Search className="size-[18px] shrink-0 lg:size-4" />
          <span className="hidden min-w-0 flex-1 truncate text-left xl:block">Search students, TRV, passport…</span>
          <kbd className="hidden shrink-0 rounded border border-line bg-subtle px-1.5 text-[11px] font-semibold xl:inline-block">⌘K</kbd>
        </button>
        <button type="button" onClick={() => start(() => router.refresh())} disabled={refreshing} aria-label="Refresh data" title="Refresh" className={cn(utilityButton, "max-sm:hidden")}>
          <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
        </button>
        <button type="button" aria-label="Notifications" title="Notifications — coming soon" className={cn(utilityButton, "max-sm:hidden")}>
          <Bell className="size-4" />
        </button>
        {pathname === "/" && <button type="button" aria-label="Enroll Student" onClick={() => setEnrollmentOpen(true)}
          className="ml-1 inline-flex size-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r max-sm:bg-accent max-sm:bg-none from-blue-600 to-indigo-600 max-sm:mr-1 sm:ml-0 sm:h-10 text-sm font-medium text-white shadow-xs transition-[filter] hover:brightness-110 sm:w-auto sm:px-3.5 lg:h-9">
          <Plus className="size-4" />
          <span className="hidden whitespace-nowrap sm:inline">Enroll Student</span>
        </button>}
      </div>
    </header>
  );
}
