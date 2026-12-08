"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { Database } from "@/types/database";
import { authCookieOptions } from "@/lib/supabase/cookies";

let browserClient: ReturnType<typeof createBrowserClient<Database>> | undefined;

/** Browser client (anon/publishable key + user session cookie). RLS always applies. */
export function createClient() {
  if (!browserClient) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const key =
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
    browserClient = createBrowserClient<Database>(url, key, { cookieOptions: authCookieOptions() });
  }
  return browserClient;
}
