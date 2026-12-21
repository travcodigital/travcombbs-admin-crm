import { Suspense, type ReactNode } from "react";
import type { NavCounts } from "@/lib/nav-counts";
import { FooterGate, TopbarGate } from "./chrome-gate";
import { CommandPalette } from "./command-palette";
import { ShellProvider } from "./shell-context";
import { Sidebar, type SidebarProfile } from "./sidebar";
import { Topbar } from "./topbar";
import { VecoDrawer } from "@/components/veco/veco-drawer";

export type ShellProfile = SidebarProfile;

/** Dark executive sidebar + 64px command bar + porcelain canvas. */
export function PortalShell({ profile, counts, children }: { profile: ShellProfile; counts: NavCounts; children: ReactNode }) {
  return (
    <ShellProvider role={profile.role} isOwner={profile.isOwner} counts={counts}>
      {/* overflow-x: clip (not hidden) guards against horizontal page scroll without creating a scroll container, so sticky headers keep pinning. */}
      <div className="flex min-h-dvh overflow-x-clip bg-canvas">
        <Suspense fallback={<><div aria-hidden className="hidden w-[264px] shrink-0 rail-collapsed:w-[88px] lg:block" /><div className="fixed bottom-3 left-3 top-3 hidden w-[252px] rounded-2xl bg-[#131726] rail-collapsed:w-[76px] lg:block" /></>}>
          <Sidebar profile={profile} />
        </Suspense>
        <div className="flex min-w-0 flex-1 flex-col">
          <Suspense fallback={<div className="h-14 border-b border-line lg:mt-3 lg:h-16" />}>
            <TopbarGate><Topbar /></TopbarGate>
          </Suspense>
          <main className="min-w-0 flex-1 px-4 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:pt-3 md:px-6 xl:px-8">
            <div className="mx-auto w-full max-w-[1440px]">{children}</div>
          </main>
          <FooterGate><footer className="border-t border-line px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-[12px] text-ink-4 max-sm:hidden md:px-6 xl:px-8">
            <span className="tabular">{new Date().getFullYear()}</span> © Travco Education · Travco Ops · Admission Processing Platform
          </footer></FooterGate>
        </div>
      </div>
      <CommandPalette />
      <Suspense fallback={null}><VecoDrawer /></Suspense>
    </ShellProvider>
  );
}
