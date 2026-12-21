import "server-only";

import { cache } from "react";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import type { Database } from "@/types/database";
import { getSupabasePublicEnv } from "@/lib/env";
import { authCookieOptions } from "@/lib/supabase/cookies";
import { createReadFetch, withTiming } from "@/lib/supabase/read-fetch";

/**
 * Per-request server client bound to the signed-in user's session cookie.
 * Use in Server Components, Server Actions and Route Handlers. RLS applies.
 * Reads cookies(), so in Server Components call it inside a <Suspense> boundary.
 *
 * React cache(): the layout, the page and every loader of one render share ONE client, so a token that is about to
 * expire is refreshed once, not once per loader with rotated tokens this render could not save (outside a render —
 * Server Actions, Route Handlers — each call still gets its own client).
 */
export const createClient = cache(async () => {
  const cookieStore = await cookies();
  const { url, key } = getSupabasePublicEnv();

  return createServerClient<Database>(url, key, {
    cookieOptions: authCookieOptions(),
    global: { fetch: process.env.CRM_SERVER_TIMING === "1" ? withTiming(createReadFetch()) : createReadFetch() },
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
});
