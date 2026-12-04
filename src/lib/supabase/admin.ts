import "server-only";

import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { getSupabasePublicEnv } from "@/lib/env";

/**
 * SERVICE-ROLE client. Bypasses RLS entirely.
 * - Never import from a Client Component (the `server-only` import enforces this at build time).
 * - Never use it to act on behalf of a user; workflow mutations must go through
 *   src/lib/workflow-engine.ts with the user-scoped client so role checks and audit
 *   attribution (auth.uid()) stay intact.
 * Intended for system jobs: partner sync, invites, backfills.
 */
export function createAdminClient() {
  const { url } = getSupabasePublicEnv();
  const secret = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) {
    throw new Error("Missing SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) for the admin client.");
  }
  return createClient<Database>(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
