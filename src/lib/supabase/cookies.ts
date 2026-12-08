import type { CookieOptionsWithName } from "@supabase/ssr";

/**
 * 052: Supabase session cookie options, shared by the proxy and the server client.
 * - SameSite=Lax (no cross-site POSTs carry the session), Path=/, Secure in production (HTTPS only).
 * - NOT HttpOnly, deliberately: the browser client (Realtime sync, direct-to-Storage uploads, command palette) reads
 *   the session from document.cookie; @supabase/ssr does not support HttpOnly session cookies. The tokens are
 *   short-lived and every request is re-checked by Supabase Auth + the database (RLS, removed-user block), so a
 *   copied cookie of a removed user is useless.
 */
export function authCookieOptions(): CookieOptionsWithName {
  return { path: "/", sameSite: "lax", secure: process.env.NODE_ENV === "production", httpOnly: false };
}
