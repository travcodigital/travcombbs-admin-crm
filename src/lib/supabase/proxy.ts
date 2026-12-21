import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import type { Database } from "@/types/database";
import { getSupabasePublicEnv, hasSupabaseEnv } from "@/lib/env";
import { isApiPath, isOwnerOnlyPath, isPublicPath, mfaPending } from "@/lib/auth-model";
import { authCookieOptions } from "@/lib/supabase/cookies";
import { isTransientAuthError, readMyCrmStatus } from "@/lib/session-status";

/**
 * Runs in src/proxy.ts (Next 16 replacement for middleware) on every request:
 *  1. refreshes the Supabase session cookie;
 *  2. no session → /login for pages, 401 JSON for /api (public: /login, /forgot-password, /reset-password, /auth/*,
 *     /api/webhooks — provider signature — and /api/cron — CRON_SECRET; see auth-model PUBLIC_PATHS);
 *  3. for /api and Owner-only paths, reads the caller's CRM status from the database (052): removed → 403 JSON or
 *     signed out; authenticator code pending (053) → 401 JSON or the /login code step; Standard User on an Owner-only path → 403 JSON or back to the Command Center.
 * A temporary backend failure (Auth or database unreachable) is never treated as "signed out" or "removed": APIs get a
 * 503, pages continue to their own requireActiveUser() check, which retries and shows a recoverable error.
 * Pages are checked again by requireActiveUser()/requireOwner(), and the database refuses removed users and
 * non-owners on its own (RLS + RPC checks) — this layer is a fast first gate, never the only one.
 */
export async function updateSession(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isPublic = isPublicPath(pathname);
  const isApi = isApiPath(pathname);

  if (!hasSupabaseEnv()) {
    // Misconfigured deployment: fail closed (only /login renders, showing the config error).
    if (isPublic) return NextResponse.next({ request });
    if (isApi) return json(503, "NOT_CONFIGURED", "Authentication is not configured.");
    return NextResponse.redirect(new URL("/login", request.url));
  }

  let response = NextResponse.next({ request });
  const { url, key } = getSupabasePublicEnv();

  const supabase = createServerClient<Database>(url, key, {
    cookieOptions: authCookieOptions(),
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
  const { data, error: claimsError } = await supabase.auth.getClaims().catch((error: Error) => ({ data: null, error }));
  const isAuthed = Boolean(data?.claims?.sub);
  const authUnavailable = !isAuthed && isTransientAuthError(claimsError);

  const withCookies = (res: NextResponse) => {
    response.cookies.getAll().forEach((c) => res.cookies.set(c));
    return res;
  };
  const redirectWithCookies = (to: URL) => withCookies(NextResponse.redirect(to));

  if (authUnavailable && !isPublic) {
    return isApi ? withCookies(json(503, "UNAVAILABLE", "Sign-in could not be checked right now. Retry in a moment.")) : response;
  }
  if (!isAuthed && !isPublic) {
    if (isApi) return withCookies(json(401, "UNAUTHENTICATED", "Sign in to continue."));
    const to = new URL("/login", request.url);
    if (pathname !== "/") to.searchParams.set("next", pathname + request.nextUrl.search);
    return redirectWithCookies(to);
  }

  const ownerOnly = isOwnerOnlyPath(pathname);
  if (isAuthed && !isPublic && (isApi || ownerOnly)) {
    const read = await readMyCrmStatus(supabase);
    if (read.kind === "unavailable") {
      return isApi ? withCookies(json(503, "UNAVAILABLE", "Your CRM access could not be checked right now. Retry in a moment.")) : response;
    }
    const me = read.kind === "ok" ? read.status : null;
    if (read.kind !== "mfa" && me?.status !== "active") {
      if (isApi) return withCookies(json(403, "ACCOUNT_REMOVED", "Your CRM access has been removed."));
      return redirectWithCookies(new URL("/auth/signout?reason=removed", request.url));
    }
    if (read.kind === "mfa" || mfaPending(me)) {
      if (isApi) return withCookies(json(401, "MFA_REQUIRED", "Enter your authenticator code to continue."));
      return redirectWithCookies(new URL("/login?mfa=1", request.url));
    }
    if (ownerOnly && me?.role !== "owner") {
      if (isApi) return withCookies(json(403, "FORBIDDEN", "Only the Owner can do this."));
      return redirectWithCookies(new URL("/", request.url));
    }
  }

  // Signed-in users skip /login, unless sent there with an error (e.g. removed account) or for the MFA code step
  // (the page itself sends a fully signed-in user on to the portal).
  const sp = request.nextUrl.searchParams;
  if (isAuthed && pathname === "/login" && !sp.has("error") && !sp.has("mfa")) {
    return redirectWithCookies(new URL("/", request.url));
  }
  return response;
}

function json(status: number, code: string, message: string) {
  return NextResponse.json({ ok: false, error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}
