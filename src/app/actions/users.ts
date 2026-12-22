"use server";

import { revalidatePath } from "next/cache";
import { CrmAuthError, requireOwner } from "@/lib/auth";
import { canRemoveUser, canResetPassword, createUserSchema, reactivateUserSchema, removeUserSchema, resetUserPasswordSchema, updateUserSchema } from "@/lib/auth-model";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  checkCrmPasswordReset, listCrmUsers, reactivateCrmUser, recordCrmPasswordReset, registerCrmUser, removeCrmUser, updateCrmUser,
  type CrmUserListItem, type EngineResult,
} from "@/lib/workflow-engine";

/**
 * 052 + 055 Owner-only user management. Every action: requireOwner() (database role, never the client) BEFORE the
 * service-role client is touched; the crm_* RPCs check fn_is_crm_owner() again. Passwords are only ever passed
 * to Supabase Auth (bcrypt) — never stored, logged or returned. Roles are never accepted from the client:
 * a created user is always `admin`. Every change is written to the Activity Logs by the database.
 */
type Fail = { ok: false; error: { code: string; message: string; fieldErrors?: Record<string, string[]> } };
const fail = (code: string, message: string, fieldErrors?: Record<string, string[]>): Fail => ({ ok: false, error: { code, message, fieldErrors } });
const BAN_FOREVER = "876000h";

async function ownerGuard(): Promise<Fail | null> {
  try {
    await requireOwner();
    return null;
  } catch (e) {
    if (e instanceof CrmAuthError) return fail(e.code, e.message);
    throw e;
  }
}

export async function listUsersAction(): Promise<EngineResult<CrmUserListItem[]>> {
  return (await ownerGuard()) ?? listCrmUsers();
}

/**
 * Creates a Supabase Auth account (email pre-confirmed) + an Admin CRM user. If the address belongs to a
 * REMOVED user, that account is re-activated instead (new password, ban lifted) so their history stays linked.
 * An address already in use by an active user is refused.
 */
export async function createUserAction(input: { fullName: string; email: string; password: string }): Promise<EngineResult<CrmUserListItem & { reactivated: boolean }>> {
  const denied = await ownerGuard();
  if (denied) return denied;
  const parsed = createUserSchema.safeParse({ fullName: input?.fullName, email: input?.email, password: input?.password });
  if (!parsed.success) return invalid(parsed.error);
  const { fullName, email, password } = parsed.data;

  const users = await listCrmUsers();
  if (!users.ok) return users;
  const existing = users.data.find((u) => u.email.trim().toLowerCase() === email);
  if (existing?.role === "owner") return fail("OWNER_PROTECTED", "This address belongs to the permanent Owner.", { email: ["This address belongs to the permanent Owner."] });
  if (existing?.status === "active") return fail("DUPLICATE", "A user with this email already exists.", { email: ["A user with this email already exists."] });

  const admin = createAdminClient();
  if (existing) {
    const { error } = await admin.auth.admin.updateUserById(existing.id, {
      password, ban_duration: "none", email_confirm: true, user_metadata: { full_name: fullName },
    });
    if (error) return authFailure(error);
    const registered = await registerCrmUser({ userId: existing.id, fullName });
    if (!registered.ok) await admin.auth.admin.updateUserById(existing.id, { ban_duration: BAN_FOREVER });
    else revalidatePath("/settings", "layout");
    return registered;
  }

  const { data, error } = await admin.auth.admin.createUser({
    email, password, email_confirm: true, user_metadata: { full_name: fullName },
  });
  if (error || !data.user) return authFailure(error);
  const registered = await registerCrmUser({ userId: data.user.id, fullName });
  if (!registered.ok) {
    // Never leave a half-created login behind.
    await admin.auth.admin.deleteUser(data.user.id);
    return registered;
  }
  revalidatePath("/settings", "layout");
  return registered;
}

/**
 * Removes an Admin: CRM status → removed (database blocks them at once; every record they created stays),
 * then the Auth account is banned so the password and refresh tokens stop working. The RPC also deletes their
 * Auth sessions / refresh tokens where the database can reach them. (auth.admin.signOut needs the user's own JWT,
 * so it cannot revoke another user's sessions — the ban + session purge + database block do.)
 */
export async function removeUserAction(input: { userId: string }): Promise<EngineResult<{ id: string; banned: boolean; alreadyRemoved: boolean }>> {
  const denied = await ownerGuard();
  if (denied) return denied;
  const parsed = removeUserSchema.safeParse(input);
  if (!parsed.success) return fail("VALIDATION_FAILED", "Choose a user to remove.");

  const users = await listCrmUsers();
  if (!users.ok) return users;
  const target = users.data.find((u) => u.id === parsed.data.userId) ?? null;
  const allowed = canRemoveUser(target);
  if (!allowed.ok) return fail(allowed.code, allowed.message);

  const removed = await removeCrmUser({ userId: parsed.data.userId });
  if (!removed.ok) return removed;

  const { error } = await createAdminClient().auth.admin.updateUserById(parsed.data.userId, { ban_duration: BAN_FOREVER });
  if (error) console.error("[users] ban after removal failed", error.code ?? error.status);
  revalidatePath("/settings", "layout");
  return { ok: true, data: { id: parsed.data.userId, banned: !error, alreadyRemoved: removed.data.already_removed } };
}

/** Edits a user's display name (the Owner's own included). Email and role cannot be changed. */
export async function updateUserAction(input: { userId: string; fullName: string }): Promise<EngineResult<CrmUserListItem>> {
  const denied = await ownerGuard();
  if (denied) return denied;
  const parsed = updateUserSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const updated = await updateCrmUser(parsed.data);
  if (updated.ok) revalidatePath("/", "layout"); // names appear across the portal
  return updated;
}

/**
 * Gives a removed user their access back with the password they had. The Auth ban is lifted first: until the RPC
 * succeeds the database still refuses them, and if it fails the ban is put back.
 */
export async function reactivateUserAction(input: { userId: string }): Promise<EngineResult<CrmUserListItem>> {
  const denied = await ownerGuard();
  if (denied) return denied;
  const parsed = reactivateUserSchema.safeParse(input);
  if (!parsed.success) return fail("VALIDATION_FAILED", "Choose a user to reactivate.");
  const { userId } = parsed.data;

  const users = await listCrmUsers();
  if (!users.ok) return users;
  const target = users.data.find((u) => u.id === userId);
  if (!target) return fail("NOT_FOUND", "User not found.");
  if (target.status === "active") return { ok: true, data: target };

  const admin = createAdminClient();
  const { error } = await admin.auth.admin.updateUserById(userId, { ban_duration: "none" });
  if (error) return authFailure(error);
  const reactivated = await reactivateCrmUser({ userId });
  if (!reactivated.ok) await admin.auth.admin.updateUserById(userId, { ban_duration: BAN_FOREVER });
  else revalidatePath("/settings", "layout");
  return reactivated;
}

/**
 * Sets a new password for an active Admin. Database check → Supabase Auth → sign-out everywhere + log entry. If only the
 * last step fails (tried twice) the Owner is told exactly that: the new password is already in force.
 */
export async function resetUserPasswordAction(input: { userId: string; password: string }): Promise<EngineResult<{ id: string }>> {
  const denied = await ownerGuard();
  if (denied) return denied;
  const parsed = resetUserPasswordSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { userId, password } = parsed.data;

  const target = await checkCrmPasswordReset({ userId });
  if (!target.ok) return target;
  const allowed = canResetPassword(target.data);
  if (!allowed.ok) return fail(allowed.code, allowed.message);

  const { error } = await createAdminClient().auth.admin.updateUserById(userId, { password });
  if (error) return authFailure(error);

  let recorded = await recordCrmPasswordReset({ userId });
  if (!recorded.ok) recorded = await recordCrmPasswordReset({ userId });
  if (!recorded.ok) {
    return fail("RESET_NOT_RECORDED", "The new password is set, but the reset could not be logged and the user may still be signed in on other devices. Reset it again to finish.");
  }
  revalidatePath("/settings", "layout");
  return { ok: true, data: { id: userId } };
}

function invalid(error: { issues: { path: PropertyKey[]; message: string }[] }): Fail {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of error.issues) (fieldErrors[String(issue.path[0] ?? "_")] ??= []).push(issue.message);
  return fail("VALIDATION_FAILED", error.issues[0]?.message ?? "Invalid input.", fieldErrors);
}

function authFailure(error: { code?: string; status?: number } | null): Fail {
  if (error?.code === "email_exists" || error?.code === "user_already_exists") {
    return fail("DUPLICATE", "A user with this email already exists.", { email: ["A user with this email already exists."] });
  }
  if (error?.code === "weak_password") return fail("VALIDATION_FAILED", "That password is too weak.", { password: ["That password is too weak."] });
  console.error("[users] auth admin call failed", error?.code ?? error?.status ?? "unknown");
  return fail("AUTH_ERROR", "Could not save the account. Please retry.");
}
