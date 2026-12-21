"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState, useTransition, type RefObject } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, ChevronLeft, LogOut, RefreshCw, X } from "lucide-react";
import { signOut } from "@/app/actions/auth";
import type { AppRole } from "@/types/database";
import { cn, initials } from "@/lib/utils";
import { BrandMark } from "./brand";
import { isActiveItem, mobileNavGroupsFor, navGroupsFor, type NavItem } from "./nav";
import { pushOverlay } from "@/components/ui/overlay-stack";
import { useShell } from "./shell-context";
import { useVecoShortcut } from "@/components/veco/veco-drawer";
import { VecoOrb } from "@/components/veco/veco-orb";

/** `isOwner` comes from the server (database role); it only decides which links are shown. */
export type SidebarProfile = { fullName: string | null; email: string; role: AppRole; isOwner: boolean };

const EASE = "duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]";
/** Labels fade + collapse width (no wrapping glitch mid-animation). */
const FADE = cn("overflow-hidden whitespace-nowrap transition-[opacity,max-width]", EASE);

function NavLink({ item, collapsible, onNavigate }: { item: NavItem; collapsible: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { counts } = useShell();
  const active = isActiveItem(item, pathname, search);
  const count = item.count ? counts[item.count] : 0;
  const Icon = item.icon;
  const c = (cls: string) => (collapsible ? cls : "");
  // Drawer: folded sections (Settings) open with their page or by the chevron; the choice sticks while the shell lives.
  const [unfolded, setUnfolded] = useState<boolean | null>(null);
  const showChildren = Boolean(item.children?.length) && (collapsible ? active : item.folded ? unfolded ?? active : true);

  return (
    <li>
      <div className="group/nav relative">
      <Link
        href={item.href}
        onClick={onNavigate}
        aria-current={active && !item.children?.some((child) => isActiveItem(child, pathname, search)) ? "page" : undefined}
        aria-label={item.label}
        className={cn(
          "relative flex h-10 items-center gap-3 rounded-lg px-3 text-[13.5px] font-medium transition-all duration-200",
          !collapsible && "h-10 text-[14px]",
          !collapsible && item.folded && "pr-11",
          active ? "bg-[#1F253D] text-white" : "text-slate-300 hover:bg-white/[0.06] hover:text-white",
          c("rail-collapsed:mx-auto rail-collapsed:size-11 rail-collapsed:justify-center rail-collapsed:gap-0 rail-collapsed:rounded-xl rail-collapsed:px-0"),
          active && c("rail-collapsed:bg-gradient-to-br rail-collapsed:from-blue-600 rail-collapsed:to-indigo-600 rail-collapsed:shadow-lg rail-collapsed:shadow-indigo-500/30"),
        )}
      >
        {active ? (
          <span
            aria-hidden
            className={cn("absolute -left-3 top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-r-full bg-indigo-500 shadow-[0_0_12px_rgba(99,102,241,0.75)] transition-opacity duration-200", c("rail-collapsed:opacity-0"))}
          />
        ) : null}
        <Icon
          className={cn("size-[18px] shrink-0 transition-transform duration-200 group-hover/nav:translate-x-0.5", active ? "text-indigo-300" : "text-slate-400 group-hover/nav:text-white", active && c("rail-collapsed:text-white"))}
          strokeWidth={1.9}
        />
        <span className={cn("min-w-0 flex-1 max-w-[160px] opacity-100", FADE, c("rail-collapsed:max-w-0 rail-collapsed:flex-none rail-collapsed:opacity-0"))}>{item.label}</span>
        {count > 0 ? (
          <>
            <span className={cn("tabular rounded-full border border-indigo-400/20 bg-indigo-500/20 px-1.5 text-[11px] font-semibold leading-[18px] text-indigo-200", c("rail-collapsed:hidden"))}>{count}</span>
            {collapsible ? <span aria-hidden className="absolute right-1 top-1 hidden size-2 rounded-full bg-indigo-400 ring-2 ring-[#131726] rail-collapsed:block" /> : null}
          </>
        ) : null}
      </Link>
      {!collapsible && item.folded ? (
        <button type="button" onClick={() => setUnfolded(!showChildren)} aria-expanded={showChildren} aria-label={`${showChildren ? "Hide" : "Show"} ${item.label} pages`}
          className="absolute right-0 top-0 grid size-10 place-items-center rounded-lg text-slate-400 active:bg-white/[0.08] active:text-white">
          <ChevronDown className={cn("size-4 transition-transform duration-200", showChildren && "rotate-180")} />
        </button>
      ) : null}
      {collapsible ? (
        <span
          role="tooltip"
          className="pointer-events-none absolute left-full top-1/2 z-50 ml-4 hidden -translate-y-1/2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0B0F1A] px-2.5 py-1.5 text-[12px] font-medium text-white opacity-0 shadow-xl transition-opacity duration-150 rail-collapsed:block group-hover/nav:opacity-100"
        >
          {item.label}
          {count > 0 ? <span className="tabular ml-1.5 text-indigo-300">{count}</span> : null}
        </span>
      ) : null}
      </div>
      {/* Desktop rail: sub-pages under the open section. Mobile drawer: always, except folded sections. */}
      {item.children && showChildren ? (
        <ul className={cn("mt-1 space-y-0.5 pl-[22px]", !collapsible && "mt-0.5", c("rail-collapsed:mt-1.5 rail-collapsed:pl-0"))}>
          {item.children.map((child) => (
            <SubNavLink key={child.href} item={child} collapsible={collapsible} onNavigate={onNavigate} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** Nested sub-page under an open section: a hairline tree rail when expanded, a compact icon when collapsed. */
function SubNavLink({ item, collapsible, onNavigate }: { item: NavItem; collapsible: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const active = isActiveItem(item, pathname, useSearchParams());
  const Icon = item.icon;
  const c = (cls: string) => (collapsible ? cls : "");
  return (
    <li className="group/sub relative">
      <span aria-hidden className={cn("absolute bottom-0 left-0 top-0 w-px bg-white/10", c("rail-collapsed:hidden"))} />
      <Link
        href={item.href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        aria-label={item.label}
        className={cn(
          "relative ml-3 flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors duration-200",
          !collapsible && "h-9 text-[13.5px]",
          active ? "bg-white/[0.07] text-white" : "text-slate-400 hover:bg-white/[0.05] hover:text-white",
          c("rail-collapsed:mx-auto rail-collapsed:size-9 rail-collapsed:justify-center rail-collapsed:gap-0 rail-collapsed:rounded-lg rail-collapsed:px-0"),
          active && c("rail-collapsed:bg-white/[0.12] rail-collapsed:ring-1 rail-collapsed:ring-indigo-400/40"),
        )}
      >
        {active ? <span aria-hidden className={cn("absolute -left-3 top-1/2 h-4 w-px -translate-y-1/2 bg-indigo-400", c("rail-collapsed:hidden"))} /> : null}
        <Icon className={cn("size-[15px] shrink-0", active ? "text-indigo-300" : "text-slate-500 group-hover/sub:text-white")} strokeWidth={1.9} />
        <span className={cn("min-w-0 flex-1 max-w-[150px] opacity-100", FADE, !collapsible && "max-w-none", c("rail-collapsed:max-w-0 rail-collapsed:flex-none rail-collapsed:opacity-0"))}>{item.label}</span>
      </Link>
      {collapsible ? (
        <span
          role="tooltip"
          className="pointer-events-none absolute left-full top-1/2 z-50 ml-4 hidden -translate-y-1/2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0B0F1A] px-2.5 py-1.5 text-[12px] font-medium text-white opacity-0 shadow-xl transition-opacity duration-150 rail-collapsed:block group-hover/sub:opacity-100"
        >
          {item.label}
        </span>
      ) : null}
    </li>
  );
}

/** Opens the global Veco drawer (also ⌘J / Ctrl+J). */
function VecoButton({ collapsible, onNavigate }: { collapsible: boolean; onNavigate?: () => void }) {
  const { vecoOpen, setVecoOpen } = useShell();
  const shortcut = useVecoShortcut();
  const c = (cls: string) => (collapsible ? cls : "");
  return (
    <div className={cn("group/nav relative shrink-0 px-3 pb-2", c("rail-collapsed:px-0"))}>
      <button
        type="button"
        onClick={() => { setVecoOpen((o) => !o); onNavigate?.(); }}
        aria-pressed={vecoOpen}
        aria-label="Veco AI assistant"
        className={cn(
          "flex h-10 w-full items-center gap-3 rounded-lg border border-white/[0.08] px-3 text-[13.5px] font-medium transition-colors duration-200",
          vecoOpen ? "bg-[#1F253D] text-white" : "bg-white/[0.03] text-slate-300 hover:bg-white/[0.06] hover:text-white",
          c("rail-collapsed:mx-auto rail-collapsed:size-11 rail-collapsed:justify-center rail-collapsed:gap-0 rail-collapsed:rounded-xl rail-collapsed:px-0"),
        )}
      >
        <VecoOrb size="xs" tone="light" />
        <span className={cn("min-w-0 flex-1 max-w-[160px] text-left opacity-100", FADE, c("rail-collapsed:max-w-0 rail-collapsed:flex-none rail-collapsed:opacity-0"))}>Veco</span>
        <kbd className={cn("relative rounded-md border border-white/10 border-b-2 bg-white/[0.06] px-1.5 font-sans text-[10.5px] font-semibold leading-[16px] text-slate-400", c("rail-collapsed:hidden"), !collapsible && "hidden")}>{shortcut}</kbd>
      </button>
      {collapsible ? (
        <span role="tooltip" className="pointer-events-none absolute left-full top-1/2 z-50 ml-4 hidden -translate-y-1/2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0B0F1A] px-2.5 py-1.5 text-[12px] font-medium text-white opacity-0 shadow-xl transition-opacity duration-150 rail-collapsed:block group-hover/nav:opacity-100">
          Veco <span className="ml-1.5 text-slate-400">{shortcut}</span>
        </span>
      ) : null}
    </div>
  );
}

/** Phones: Refresh lives in the drawer (the header keeps menu · title · search · main action only). */
function DrawerRefresh({ onNavigate }: { onNavigate?: () => void }) {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  return (
    <button type="button" disabled={refreshing} onClick={() => { start(() => router.refresh()); onNavigate?.(); }}
      className="mx-3 mb-1 flex h-10 shrink-0 items-center gap-3 rounded-lg px-3 text-[14px] font-medium text-slate-300 transition-colors active:bg-white/[0.06] sm:hidden">
      <RefreshCw className={cn("size-[18px] text-slate-400", refreshing && "animate-spin")} strokeWidth={1.9} /> Refresh data
    </button>
  );
}

function SidebarBody({ profile, collapsible, onNavigate }: { profile: SidebarProfile; collapsible: boolean; onNavigate?: () => void }) {
  const { toggleRail, setMobileNavOpen } = useShell();
  const onDashboard = usePathname() === "/";
  const name = profile.fullName?.trim() || profile.email;
  const c = (cls: string) => (collapsible ? cls : "");

  return (
    <div className="flex h-full flex-col text-white">
      {/* Brand */}
      <div className={cn("flex h-16 shrink-0 items-center gap-2.5 px-4", !collapsible && "h-14 border-b border-white/[0.07] pr-2", c("rail-collapsed:justify-center rail-collapsed:px-0"))}>
        {/* Brand → Command Center (the dashboard is no longer a sidebar item). */}
        <Link
          href="/"
          onClick={onNavigate}
          aria-label="Travco Ops · Command Center"
          aria-current={onDashboard ? "page" : undefined}
          title="Command Center"
          className={cn(
            "group/brand -mx-1.5 flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1.5 py-1 outline-none transition-colors duration-200 hover:bg-white/[0.06] focus-visible:ring-2 focus-visible:ring-indigo-400/70",
            c("rail-collapsed:mx-0 rail-collapsed:flex-none rail-collapsed:px-1"),
          )}
        >
          <BrandMark className={cn("transition-[transform,box-shadow] duration-200 group-hover/brand:scale-[1.04]", onDashboard && "shadow-[0_0_0_3px_rgba(99,102,241,0.35)]")} />
          <div className={cn("min-w-0 max-w-[150px] flex-1 opacity-100", FADE, c("rail-collapsed:max-w-0 rail-collapsed:flex-none rail-collapsed:opacity-0"))}>
            <p className="text-[14.5px] font-bold leading-4 tracking-[-0.01em] text-white">Travco Ops</p>
            <p className="mt-1 text-[9.5px] font-semibold tracking-[0.2em] text-indigo-300 transition-colors duration-200 group-hover/brand:text-indigo-200">ADMISSIONS</p>
          </div>
        </Link>
        {!collapsible ? (
          <button type="button" data-nav-close onClick={() => setMobileNavOpen(false)} aria-label="Close navigation" className="grid size-10 shrink-0 place-items-center rounded-lg text-slate-400 active:bg-white/[0.08] active:text-white">
            <X className="size-[18px]" />
          </button>
        ) : null}
      </div>

      {/* Navigation */}
      <nav aria-label="Primary" className={cn("min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-3 py-2 [scrollbar-color:#2a3150_transparent]", !collapsible && "py-4", c("rail-collapsed:overflow-visible"))}>
        {(collapsible ? navGroupsFor(profile.isOwner) : mobileNavGroupsFor(profile.isOwner)).map((group) => {
          const items = group.items;
          if (!items.length) return null;
          return (
            <div key={group.label}>
              <p className={cn("mb-1.5 h-4 px-3 text-[10.5px] font-semibold tracking-[0.16em] text-slate-500", FADE, "max-w-[200px] opacity-100", c("rail-collapsed:mx-auto rail-collapsed:h-px rail-collapsed:w-6 rail-collapsed:max-w-6 rail-collapsed:bg-white/10 rail-collapsed:p-0 rail-collapsed:text-transparent"))}>
                {group.label.toUpperCase()}
              </p>
              <ul className={collapsible ? "space-y-1" : "space-y-0.5"}>
                {items.map((item) => (
                  <NavLink key={item.href} item={item} collapsible={collapsible} onNavigate={onNavigate} />
                ))}
              </ul>
            </div>
          );
        })}
      </nav>

      {collapsible ? null : <DrawerRefresh onNavigate={onNavigate} />}
      <VecoButton collapsible={collapsible} onNavigate={onNavigate} />

      {/* User + sign out */}
      <div className={cn("shrink-0 border-t border-white/[0.08] p-3", c("rail-collapsed:px-0"))}>
        <div className={cn("flex items-center gap-2.5", c("rail-collapsed:flex-col rail-collapsed:gap-2"))}>
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-blue-600 to-indigo-600 text-[11.5px] font-bold text-white ring-2 ring-white/10" title={`${name} · ${profile.email}`}>
            {initials(name)}
          </span>
          <div className={cn("min-w-0 max-w-[150px] flex-1 opacity-100", FADE, c("rail-collapsed:max-w-0 rail-collapsed:flex-none rail-collapsed:opacity-0"), !collapsible && "max-w-none")}>
            <p className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[13px] font-semibold text-white" title={name}>{name}</span>
              {profile.isOwner ? (
                <span className="shrink-0 rounded-full border border-amber-300/25 bg-amber-400/15 px-1.5 text-[10px] font-semibold leading-[16px] text-amber-200">Owner</span>
              ) : null}
            </p>
            <p className="mt-0.5 truncate text-[11.5px] text-slate-400" title={profile.email}>{profile.email}</p>
          </div>
          <form action={signOut}>
            <button type="submit" aria-label="Sign out" title="Sign out" className={cn("grid size-9 place-items-center rounded-lg bg-white/[0.08] text-white transition-colors duration-150 hover:bg-white/[0.15]", !collapsible && "size-10 bg-transparent text-slate-400")}>
              <LogOut className="size-4" />
            </button>
          </form>
        </div>
      </div>

      {collapsible ? (
        <button
          type="button"
          onClick={toggleRail}
          aria-label="Toggle sidebar"
          className="absolute -right-3 top-[22px] z-20 grid size-6 place-items-center rounded-full border border-white/15 bg-[#1E2438] text-slate-300 shadow-md transition-colors duration-150 hover:text-white"
        >
          <ChevronLeft className={cn("size-3.5 transition-transform", EASE, "rail-collapsed:rotate-180")} />
        </button>
      ) : null}
    </div>
  );
}

/**
 * Mobile / tablet (< lg) navigation drawer lifecycle: registers on the overlay stack (only the topmost overlay handles
 * Esc), locks body scroll, moves focus in and restores it, and closes on navigation or when the viewport reaches lg.
 */
function useMobileNavLifecycle(open: boolean, close: () => void, panel: RefObject<HTMLElement | null>) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const requestClose = useEffectEvent(close);

  // Any route change (link tap, back button, palette) closes the drawer.
  useEffect(() => {
    requestClose();
  }, [pathname, search]);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const layer = pushOverlay();
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    const t = setTimeout(() => panel.current?.querySelector<HTMLElement>("[data-nav-close]")?.focus(), 10);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && layer.isTop()) {
        e.stopPropagation();
        requestClose();
      }
    };
    // Rotating / resizing to desktop shows the permanent rail: never leave a hidden drawer holding the scroll lock.
    const desktop = window.matchMedia("(min-width: 1024px)");
    const onDesktop = () => desktop.matches && requestClose();
    document.addEventListener("keydown", onKey);
    desktop.addEventListener("change", onDesktop);
    return () => {
      clearTimeout(t);
      layer.pop();
      document.removeEventListener("keydown", onKey);
      desktop.removeEventListener("change", onDesktop);
      document.body.style.overflow = overflow;
      previouslyFocused?.focus?.();
    };
  }, [open, panel]);
}

export function Sidebar({ profile }: { profile: SidebarProfile }) {
  const { mobileNavOpen, setMobileNavOpen } = useShell();
  const panel = useRef<HTMLElement>(null);
  useMobileNavLifecycle(mobileNavOpen, () => setMobileNavOpen(false), panel);
  return (
    <>
      {/* Width spacer keeps the content offset; the rail itself is viewport-fixed (top-3 / bottom-3). */}
      <div aria-hidden className={cn("hidden shrink-0 transition-[width] lg:block w-[264px] rail-collapsed:w-[88px]", EASE)} />
      <aside
        className={cn(
          "fixed bottom-3 left-3 top-3 z-30 hidden w-[252px] rounded-2xl border border-white/[0.08] bg-[#131726] shadow-[0_18px_40px_-16px_rgba(15,23,42,0.55)] transition-[width] lg:block rail-collapsed:w-[76px]",
          EASE,
        )}
      >
        <SidebarBody profile={profile} collapsible />
      </aside>
      {/* Mobile / tablet drawer: 100dvh, safe-area aware, never wider than the viewport. */}
      <div className={cn("fixed inset-x-0 top-0 z-50 h-dvh lg:hidden", !mobileNavOpen && "pointer-events-none")} inert={!mobileNavOpen} aria-hidden={!mobileNavOpen}>
        <div className={cn("absolute inset-0 bg-slate-950/50 backdrop-blur-sm transition-opacity duration-200", mobileNavOpen ? "opacity-100" : "opacity-0")} onClick={() => setMobileNavOpen(false)} />
        <aside
          ref={panel}
          role="dialog"
          aria-modal="true"
          aria-label="Navigation"
          className={cn(
            "absolute inset-y-0 left-0 w-[calc(272px+env(safe-area-inset-left))] max-w-[calc(100vw-3rem)] overflow-hidden bg-[#131726] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pt-[env(safe-area-inset-top)] shadow-2xl transition-transform duration-200 ease-out will-change-transform",
            mobileNavOpen ? "translate-x-0" : "-translate-x-[110%]",
          )}
        >
          <SidebarBody profile={profile} collapsible={false} onNavigate={() => setMobileNavOpen(false)} />
        </aside>
      </div>
    </>
  );
}
