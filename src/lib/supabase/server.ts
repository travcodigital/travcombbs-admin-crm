import "server-only";

import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import type { Database } from "@/types/database";
import { getSupabasePublicEnv } from "@/lib/env";
import { authCookieOptions } from "@/lib/supabase/cookies";

/**
 * Per-request server client bound to the signed-in user's session cookie.
 * Use in Server Components, Server Actions and Route Handlers. RLS applies.
 * Reads cookies(), so in Server Components call it inside a <Suspense> boundary.
 */
export async function createClient() {
  const cookieStore = await cookies();
  const { url, key } = getSupabasePublicEnv();

  return createServerClient<Database>(url, key, {
    cookieOptions: authCookieOptions(),
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Called from a Server Component (read-only cookies). Safe to ignore:
          // src/proxy.ts refreshes the session on every request.
        }
      },
    },
  });
}
