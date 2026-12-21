"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { clientIpFrom, loginAttempt } from "@/lib/login-rate-limit";
import {
  GENERIC_LOGIN_ERROR, GENERIC_RESET_MESSAGE, lockoutMessage, mfaPending, newPasswordSchema, resetRequestSchema, safeNext, signInSchema,
  totpCodeSchema,
} from "@/lib/auth-model";
import { readMyCrmStatus, type CrmStatusRead } from "@/lib/session-status";
import type { CrmMyStatus } from "@/types/database";

export type SignInState = { error?: string; email?: string; /** 053: password accepted; the authenticator code is next. */ mfa?: boolean };
export type MfaStepState = { error?: string };
export type ResetRequestState = { done?: boolean; message?: string; error?: string; email?: string };
export type NewPasswordState = { error?: string; fieldErrors?: Record<string, string> };

/**
 * 052 sign-in: DB rate limit (email + IP, hashed) → Supabase Auth (bcrypt; the password is never stored, logged or
 * echoed) → CRM status check (a removed account is signed out again at once). Every failure returns the same
 * generic message so the form never reveals whether an account exists.
 */
export async function signIn(_prev: SignInState, formData: FormData): Promise<SignInState> {
  const parsed = signInSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: formData.get("next") ?? undefined,
  });
  const email = String(formData.get("email") ?? "").slice(0, 254);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? GENERIC_LOGIN_ERROR, email };

  const ip = clientIpFrom(await headers());
  const gate = await loginAttempt(parsed.data.email, ip, "check");
  if (!gate.allowed) return { error: lockoutMessage(gate.retry_after_seconds), email };

  const supabase = await createClient();
  const { data: auth, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  let active = false;
  let read: CrmStatusRead | null = null;
  if (!error && auth.user) {
    read = await readMyCrmStatus(supabase);
    if (read.kind === "unavailable") {
      // The password was right but the database did not answer: not a failed attempt.
      await supabase.auth.signOut({ scope: "local" });
      return { error: "Sign-in is temporarily unavailable. Try again in a moment.", email };
    }
    active = read.kind === "mfa" || (read.kind === "ok" && read.status?.id === auth.user.id && read.status.status === "active");
    if (!active) await supabase.auth.signOut({ scope: "local" });
  }

  if (!active) {
    if (error && process.env.NODE_ENV === "development") {
      // Terminal only (never the email or password); the UI keeps the uniform message below.
      console.error(`[auth] signInWithPassword failed: code=${error.code ?? "n/a"} status=${error.status ?? "n/a"}`);
    }
    const after = await loginAttempt(parsed.data.email, ip, "failure");
    return { error: after.allowed ? GENERIC_LOGIN_ERROR : lockoutMessage(after.retry_after_seconds), email };
  }

  // 053: an account with a verified authenticator factor stays at aal1 (no CRM access) until the code step.
  if (read?.kind === "mfa") return { mfa: true, email };
  const me = read?.kind === "ok" ? read.status : null;
  if (mfaPending(me as CrmMyStatus | null)) return { mfa: true, email };

  await loginAttempt(parsed.data.email, ip, "success");
  redirect(safeNext(parsed.data.next));
}

/**
 * 053: second sign-in step for accounts with TOTP MFA. Uses the aal1 session from the password step (never an id
 * or email from the form), verifies the code with Supabase Auth (session → aal2), and is rate limited with the
 * same email + IP lockout as the password.
 */
export async function verifyLoginMfa(_prev: MfaStepState, formData: FormData): Promise<MfaStepState> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user?.email) redirect("/login");
  const email = auth.user.email;

  const parsed = totpCodeSchema.safeParse(String(formData.get("code") ?? ""));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };

  const ip = clientIpFrom(await headers());
  const gate = await loginAttempt(email, ip, "check");
  if (!gate.allowed) return { error: lockoutMessage(gate.retry_after_seconds) };

  const { data: factors } = await supabase.auth.mfa.listFactors();
  const factor = factors?.totp?.[0];
  if (!factor) redirect("/");

  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: parsed.data });
  if (error) {
    const after = await loginAttempt(email, ip, "failure");
    return { error: after.allowed ? "That code is not valid. Check your authenticator app and try again." : lockoutMessage(after.retry_after_seconds) };
  }
  await loginAttempt(email, ip, "success");
  redirect(safeNext(String(formData.get("next") ?? "/")));
}

/** Ends this device's session (revoked at Supabase Auth) and clears the auth cookies. */
export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login");
}

/** Always the same answer, whether or not the email has an account. */
export async function requestPasswordReset(_prev: ResetRequestState, formData: FormData): Promise<ResetRequestState> {
  const parsed = resetRequestSchema.safeParse({ email: formData.get("email") });
  const email = String(formData.get("email") ?? "").slice(0, 254);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Enter a valid email address.", email };

  const h = await headers();
  const origin = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || h.get("origin") || "";
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
      redirectTo: `${origin}/auth/confirm?next=/reset-password`,
    });
    if (error && process.env.NODE_ENV === "development") {
      console.error(`[auth] resetPasswordForEmail failed: code=${error.code ?? "n/a"} status=${error.status ?? "n/a"}`);
    }
  } catch {
    // Swallowed on purpose: the response must not differ.
  }
  return { done: true, message: GENERIC_RESET_MESSAGE };
}

/**
 * Sets a new password from a recovery session, then signs out EVERY session of the account (global), so any
 * session that existed before the reset is invalidated. Removed users cannot reset.
 */
export async function updatePassword(_prev: NewPasswordState, formData: FormData): Promise<NewPasswordState> {
  const parsed = newPasswordSchema.safeParse({ password: formData.get("password"), confirm: formData.get("confirm") });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0] ?? "password")] ??= issue.message;
    return { error: parsed.error.issues[0]?.message, fieldErrors };
  }

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { error: "This reset link has expired. Request a new one." };

  const read = await readMyCrmStatus(supabase);
  if (read.kind === "unavailable") return { error: "The password could not be changed right now. Try again in a moment." };
  const status = read.kind === "ok" ? read.status : null;
  if (status?.id !== auth.user.id || status.status !== "active") {
    await supabase.auth.signOut({ scope: "local" });
    return { error: "This reset link has expired. Request a new one." };
  }

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    if (error.code === "same_password") return { fieldErrors: { password: "Choose a password you have not used before." }, error: "Choose a password you have not used before." };
    if (error.code === "weak_password") return { fieldErrors: { password: "That password is too weak. Try a longer one." }, error: "That password is too weak." };
    return { error: "Could not update the password. Request a new reset link and try again." };
  }
  await supabase.auth.signOut({ scope: "global" });
  redirect("/login?reset=1");
}
