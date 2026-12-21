import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { signOut } from "@/app/actions/auth";
import { getStaffContext } from "@/lib/auth";
import { loadNavCounts } from "@/lib/nav-counts";
import { PortalShell } from "@/components/shell/portal-shell";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export default async function PortalLayout({ children }: { children: ReactNode }) {
  // Badge counts never throw, so they can run alongside the auth check (they used to add a round trip to every page).
  const countsRead = loadNavCounts();
  const ctx = await getStaffContext();

  if (ctx.status !== "active") {
    return (
      <main className="grid min-h-dvh place-items-center bg-canvas px-4">
        <div className="w-full max-w-md rounded-xl border border-line bg-surface shadow-card">
          <EmptyState
            icon={<Lock />}
            title="Your account is not active"
            description={`${ctx.email ?? "This account"} is signed in, but its staff profile is inactive. Contact your team to activate it.`}
            action={
              <form action={signOut}>
                <Button type="submit" variant="secondary" size="sm">
                  Sign out
                </Button>
              </form>
            }
          />
        </div>
      </main>
    );
  }

  const counts = await countsRead;
  return (
    <PortalShell profile={{ fullName: ctx.profile.fullName, email: ctx.profile.email, role: ctx.profile.role, isOwner: ctx.profile.isOwner }} counts={counts}>
      {children}
    </PortalShell>
  );
}
