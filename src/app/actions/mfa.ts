"use server";

import { revalidatePath } from "next/cache";
import { CrmAuthError, requireOwner } from "@/lib/auth";
import { totpCodeSchema } from "@/lib/auth-model";
import { createClient } from "@/lib/supabase/server";

/**
 * 053 Owner TOTP MFA (optional). Every action runs requireOwner() first (database role; at aal2 once enrolled) and
 * then talks to Supabase Auth with the Owner's OWN session (user-scoped client — never the service role). The TOTP
 * secret / QR code is returned only to the enrolling Owner and is never logged or stored by the app.
 */
type Result<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
const fail = (code: string, message: string): Result<never> => ({ ok: false, error: { code, message } });
const FRIENDLY_NAME = "Travco Ops";

async function guard(): Promise<Result<never> | null> {
  try {
    await requireOwner();
    return null;
  } catch (e) {
    if (e instanceof CrmAuthError) return fail(e.code, e.message);
    throw e;
  }
}

export type MfaStatus = { enrolled: boolean; factorId: string | null; since: string | null };

export async function getOwnerMfaStatus(): Promise<Result<MfaStatus>> {
  const denied = await guard();
  if (denied) return denied;
  const { data, error } = await (await createClient()).auth.mfa.listFactors();
  if (error) return fail("AUTH_ERROR", "Could not read two-factor settings.");
  const factor = data.totp[0] ?? null;
  return { ok: true, data: { enrolled: !!factor, factorId: factor?.id ?? null, since: factor?.updated_at ?? factor?.created_at ?? null } };
}

/** Starts TOTP enrollment (clears any abandoned, unverified attempt first). */
export async function startOwnerMfaEnrollment(): Promise<Result<{ factorId: string; qrCode: string; secret: string }>> {
  const denied = await guard();
  if (denied) return denied;
  const supabase = await createClient();
  const { data: list, error: listError } = await supabase.auth.mfa.listFactors();
  if (listError) return fail("AUTH_ERROR", "Could not read two-factor settings.");
  if (list.totp.length) return fail("ALREADY_ENABLED", "Two-factor authentication is already on.");
  for (const f of list.all.filter((f) => f.factor_type === "totp" && f.status !== "verified")) {
    await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: FRIENDLY_NAME });
  if (error || !data) return fail("AUTH_ERROR", "Could not start two-factor setup. Please retry.");
  const svg = data.totp.qr_code;
  const qrCode = svg.startsWith("data:") ? svg : `data:image/svg+xml;utf-8,${encodeURIComponent(svg)}`;
  return { ok: true, data: { factorId: data.id, qrCode, secret: data.totp.secret } };
}

/** Confirms enrollment with a code from the app; this session becomes aal2. */
export async function verifyOwnerMfaEnrollment(input: { factorId: string; code: string }): Promise<Result<MfaStatus>> {
  const denied = await guard();
  if (denied) return denied;
  const code = totpCodeSchema.safeParse(input?.code ?? "");
  if (!code.success) return fail("VALIDATION_FAILED", code.error.issues[0]?.message ?? "Enter the 6-digit code.");
  const supabase = await createClient();
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: String(input.factorId), code: code.data });
  if (error) return fail("INVALID_CODE", "That code is not valid. Check the time on your phone and try again.");
  revalidatePath("/settings/users");
  return getOwnerMfaStatus();
}

/** Abandons a setup that was never verified. */
export async function cancelOwnerMfaEnrollment(input: { factorId: string }): Promise<Result<null>> {
  const denied = await guard();
  if (denied) return denied;
  const supabase = await createClient();
  const { data } = await supabase.auth.mfa.listFactors();
  const pending = data?.all.find((f) => f.id === input?.factorId && f.status !== "verified");
  if (pending) await supabase.auth.mfa.unenroll({ factorId: pending.id });
  return { ok: true, data: null };
}

/** Turns MFA off. Requires a current code, so an unattended signed-in screen cannot switch it off. */
export async function disableOwnerMfa(input: { code: string }): Promise<Result<MfaStatus>> {
  const denied = await guard();
  if (denied) return denied;
  const code = totpCodeSchema.safeParse(input?.code ?? "");
  if (!code.success) return fail("VALIDATION_FAILED", code.error.issues[0]?.message ?? "Enter the 6-digit code.");
  const supabase = await createClient();
  const { data } = await supabase.auth.mfa.listFactors();
  const factor = data?.totp[0];
  if (!factor) return getOwnerMfaStatus();
  const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.data });
  if (verifyError) return fail("INVALID_CODE", "That code is not valid. Check your authenticator app and try again.");
  const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
  if (error) return fail("AUTH_ERROR", "Could not turn off two-factor authentication. Please retry.");
  revalidatePath("/settings/users");
  return { ok: true, data: { enrolled: false, factorId: null, since: null } };
}
