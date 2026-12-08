import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/auth-model";

const OTP_TYPES = new Set<EmailOtpType>(["recovery", "email", "invite", "magiclink", "email_change", "signup"]);

/**
 * 052: email-link landing (password recovery). Accepts either a `token_hash` + `type` (recommended email template:
 * `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password`) or a PKCE `code`.
 * The session cookies are written on this response; failures go to /forgot-password with a generic error.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const next = safeNext(url.searchParams.get("next") ?? "/reset-password");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  const code = url.searchParams.get("code");

  const supabase = await createClient();
  let ok = false;
  if (tokenHash && type && OTP_TYPES.has(type)) {
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    ok = !error;
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    ok = !error;
  }

  const to = request.nextUrl.clone();
  to.search = "";
  if (ok) {
    to.pathname = next;
  } else {
    to.pathname = "/forgot-password";
    to.searchParams.set("error", "expired");
  }
  return NextResponse.redirect(to);
}
