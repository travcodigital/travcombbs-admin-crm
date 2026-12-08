import "server-only";

import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { normalizeEmail } from "@/lib/auth-model";
import type { LoginAttemptState } from "@/types/database";

/**
 * 052 login rate limiting, stored in Postgres (auth_login_attempts) so it holds across serverless instances and
 * cold starts. Only SHA-256 hashes of the normalised email and client IP leave this module — never the plaintext
 * email, IP or password. The RPC is service-role only (there is no signed-in user yet; this is a system check,
 * not an action on behalf of a user).
 */

type HeaderBag = { get(name: string): string | null };

/** Client IP as set by the hosting edge (Vercel sets x-real-ip / x-forwarded-for itself). */
export function clientIpFrom(headers: HeaderBag): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}

const pepper = () => process.env.LOGIN_RATE_LIMIT_PEPPER ?? "travco-ops";

export function hashIdentifier(kind: "email" | "ip", value: string): string {
  return createHash("sha256").update(`travco-login:v1:${pepper()}:${kind}:${value}`).digest("hex");
}

export function loginAttemptKeys(email: string, ip: string) {
  return { p_email_hash: hashIdentifier("email", normalizeEmail(email)), p_ip_hash: hashIdentifier("ip", ip.trim().toLowerCase()) };
}

const OPEN: LoginAttemptState = { allowed: true, failures: 0, retry_after_seconds: 0 };
let warned = false;

/**
 * Records / reads one sign-in outcome. If the limiter itself is unavailable (no service-role key configured or the
 * RPC errors) sign-in is NOT blocked — Supabase Auth's own rate limits still apply — and the problem is logged
 * (without the email or IP) so a misconfiguration can never lock the whole team out.
 */
export async function loginAttempt(email: string, ip: string, outcome: "check" | "failure" | "success"): Promise<LoginAttemptState> {
  if (!process.env.SUPABASE_SECRET_KEY && !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    if (!warned) console.error("[auth] login rate limiting is disabled: SUPABASE_SERVICE_ROLE_KEY is not configured.");
    warned = true;
    return OPEN;
  }
  try {
    const { data, error } = await createAdminClient().rpc("fn_check_and_record_login_attempt", { ...loginAttemptKeys(email, ip), p_outcome: outcome });
    if (error) {
      console.error("[auth] login rate limiter failed", error.code);
      return OPEN;
    }
    return (data as LoginAttemptState | null) ?? OPEN;
  } catch (e) {
    console.error("[auth] login rate limiter unavailable", e instanceof Error ? e.name : "error");
    return OPEN;
  }
}
