import "server-only";

import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import type { AppRole } from "@/types/database";

export type StaffProfile = {
  id: string;
  email: string;
  fullName: string | null;
  role: AppRole;
  isActive: boolean;
  createdAt: string;
};

export type StaffContext =
  | { status: "active"; profile: StaffProfile }
  | { status: "inactive"; email: string | null };

/**
 * Data Access Layer entry point: verifies the JWT (getClaims) and loads the
 * staff profile. Deduped per request via React cache(). Redirects to /login
 * when there is no session. Reads cookies — call inside a <Suspense> boundary.
 */
export const getStaffContext = cache(async (): Promise<StaffContext> => {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  const userId = auth?.claims?.sub;
  if (!userId) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, email, full_name, role, is_active, created_at")
    .eq("id", userId)
    .maybeSingle();

  if (!profile) {
    return { status: "inactive", email: (auth?.claims?.email as string | undefined) ?? null };
  }
  return {
    status: "active",
    profile: {
      id: profile.id,
      email: profile.email,
      fullName: profile.full_name,
      role: profile.role,
      isActive: profile.is_active,
      createdAt: profile.created_at,
    },
  };
});

/** Like getStaffContext but guarantees an active profile (redirects otherwise). */
export async function requireStaff(): Promise<StaffProfile> {
  const ctx = await getStaffContext();
  if (ctx.status !== "active") redirect("/login?error=inactive");
  return ctx.profile;
}
