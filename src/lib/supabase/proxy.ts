import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import type { Database } from "@/types/database";
import { getSupabasePublicEnv, hasSupabaseEnv } from "@/lib/env";

// /api/webhooks: provider push endpoints with no user session — each route verifies the provider's signature itself.
// /api/cron: scheduled system jobs with no user session — each route checks `Authorization: Bearer <CRON_SECRET>` itself.
const PUBLIC_PATHS = ["/login", "/api/webhooks", "/api/cron"];

/**
 * Refreshes the Supabase session cookie on every request and enforces
 * "no session -> /login". Runs in src/proxy.ts (Next 16 replacement for middleware).
 */
export async function updateSession(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  if (!hasSupabaseEnv()) {
    // Misconfigured deployment: fail closed (only /login renders, showing the config error).
    if (isPublic) return NextResponse.next({ request });
    return NextResponse.redirect(new URL("/login", request.url));
  }

  let response = NextResponse.next({ request });
  const { url, key } = getSupabasePublicEnv();

  const supabase = createServerClient<Database>(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        if (headers) {
          Object.entries(headers).forEach(([k, v]) => response.headers.set(k, v));
        }
      },
    },
  });

  // IMPORTANT: no code between createServerClient and getClaims (session refresh).
  const { data } = await supabase.auth.getClaims();
  const isAuthed = Boolean(data?.claims?.sub);

  const redirectWithCookies = (to: URL) => {
    const res = NextResponse.redirect(to);
    response.cookies.getAll().forEach((c) => res.cookies.set(c));
    return res;
  };

  if (!isAuthed && !isPublic) {
    const to = new URL("/login", request.url);
    if (pathname !== "/") to.searchParams.set("next", pathname + request.nextUrl.search);
    return redirectWithCookies(to);
  }
  // Signed-in users skip /login, unless sent there with an error (e.g. inactive profile).
  if (isAuthed && pathname === "/login" && !request.nextUrl.searchParams.has("error")) {
    return redirectWithCookies(new URL("/", request.url));
  }
  return response;
}
