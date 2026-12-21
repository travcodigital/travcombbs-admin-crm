import "server-only";

import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { authorize, mfaPending, type AuthDecision, type CrmUser } from "@/lib/auth-model";
import { BackendUnavailableError, isTransientAuthError, readMyCrmStatus } from "@/lib/session-status";
import type { AppRole } from "@/types/database";

export type { CrmUser } from "@/lib/auth-model";

export type StaffProfile = {
  id: string;
  email: string;
  fullName: string | null;
  /** Legacy department role (audit only). */
  role: AppRole;
  /** 052: owner | standard — from the database, never from the client. */
  crmRole: CrmUser["role"];
  /** Server-verified (database role). For navigation visibility only — every Owner feature re-checks on the server. */
  isOwner: boolean;
  mfaEnrolled: boolean;
  isActive: boolean;
  createdAt: string;
};

export type StaffContext =
  | { status: "active"; profile: StaffProfile }
  | { status: "inactive"; email: string | null };

type CurrentUser =
  | { kind: "anonymous" }
  | { kind: "unknown"; email: string | null }
  /** 053: the database refused the session until the authenticator code is entered. */
  | { kind: "mfa" }
  | { kind: "user"; user: CrmUser; legacyRole: AppRole };

/**
 * 052: the ONE server-side identity check. Verifies the session with Supabase Auth (`auth.getUser()` — a round trip
 * to the Auth server, so a forged or revoked token is rejected; `getSession()` is never trusted) and then reads the
 * caller's CRM status from the database (get_my_crm_status, SECURITY DEFINER, keyed by auth.uid()), both at once.
 * Deduped per request via React cache().
 *
 * A temporary failure of either read (network, 5xx, rate limit, timeout) THROWS BackendUnavailableError → the error
 * boundary with Retry. It must never look like "signed out" or "removed": that used to sign valid users out.
 */
const loadCurrentUser = cache(async (): Promise<CurrentUser> => {
  const supabase = await createClient();
  const [{ data: auth, error }, read] = await Promise.all([supabase.auth.getUser(), readMyCrmStatus(supabase)]);
  if (isTransientAuthError(error)) throw new BackendUnavailableError("Your session", error);
  if (error || !auth.user) return { kind: "anonymous" };

  if (read.kind === "unavailable") {
    console.error("[auth] CRM status unavailable:", read.message);
    throw new BackendUnavailableError("Your CRM access");
  }
  if (read.kind === "mfa") return { kind: "mfa" };
  if (read.kind === "removed") return { kind: "unknown", email: auth.user.email ?? null };
  const status = read.status;
  if (!status || status.id !== auth.user.id) return { kind: "unknown", email: auth.user.email ?? null };
  return {
    kind: "user",
    legacyRole: status.legacy_role,
    user: {
      id: status.id,
      email: status.email,
      fullName: status.full_name,
      role: status.role,
      status: status.status,
      createdAt: status.created_at,
      mfaEnrolled: status.mfa_enrolled === true,
      mfaPending: mfaPending(status),
    },
  };
});

/** The signed-in CRM user (active OR removed), or null when there is no verified session / profile. */
export async function getCurrentCrmUser(): Promise<CrmUser | null> {
  const current = await loadCurrentUser();
  return current.kind === "user" ? current.user : null;
}

/** Route used to clear the cookies of a removed user (Server Components cannot write cookies). */
const REMOVED_SIGNOUT = "/auth/signout?reason=removed";
/** 053: password accepted, authenticator code still required. */
const MFA_STEP = "/login?mfa=1";

/**
 * Pages / layouts: guarantees an ACTIVE CRM user. No session → /login; removed → signed out and sent to /login.
 */
export async function requireActiveUser(): Promise<CrmUser> {
  const current = await loadCurrentUser();
  if (current.kind === "anonymous") redirect("/login");
  if (current.kind === "mfa") redirect(MFA_STEP);
  if (current.kind === "unknown") redirect(REMOVED_SIGNOUT);
  if (current.user.status !== "active") redirect(REMOVED_SIGNOUT);
  if (current.user.mfaPending) redirect(MFA_STEP);
  return current.user;
}

export class CrmAuthError extends Error {
  constructor(readonly decision: Extract<AuthDecision, { ok: false }>) {
    super(decision.message);
    this.name = "CrmAuthError";
  }
  get status() { return this.decision.status; }
  get code() { return this.decision.code; }
}

/** Server Actions / Route Handlers: a typed decision instead of a redirect. */
export async function checkAccess(need: "active" | "owner"): Promise<{ ok: true; user: CrmUser } | Extract<AuthDecision, { ok: false }>> {
  const current = await loadCurrentUser();
  if (current.kind === "mfa") return { ok: false, status: 401, code: "MFA_REQUIRED", message: "Enter your authenticator code to continue." };
  const user = current.kind === "user" ? current.user : null;
  const decision = authorize(current.kind === "unknown" ? { role: "standard", status: "removed" } : user, need);
  if (!decision.ok) return decision;
  return { ok: true, user: user! };
}

/** Pages that are Owner-only: non-owners are sent to the Command Center (the proxy already does this). */
export async function requireOwnerPage(): Promise<CrmUser> {
  const user = await requireActiveUser();
  if (user.role !== "owner") redirect("/");
  return user;
}

/**
 * Owner-only work. Throws CrmAuthError (401 / 403) for anyone else — the caller maps it to a response.
 * The database enforces the same rule again (fn_is_crm_owner / fn_require_crm_owner).
 */
export async function requireOwner(): Promise<CrmUser> {
  const result = await checkAccess("owner");
  if (!result.ok) throw new CrmAuthError(result);
  return result.user;
}

/**
 * Compatibility entry point for the existing portal (layout, pages, actions). Active users only; a removed user is
 * signed out immediately.
 */
export const getStaffContext = cache(async (): Promise<StaffContext> => {
  const current = await loadCurrentUser();
  if (current.kind === "anonymous") redirect("/login");
  if (current.kind === "mfa") redirect(MFA_STEP);
  if (current.kind === "unknown" || current.user.status !== "active") redirect(REMOVED_SIGNOUT);
  if (current.user.mfaPending) redirect(MFA_STEP);
  const u = current.user;
  return {
    status: "active",
    profile: {
      id: u.id, email: u.email, fullName: u.fullName, role: current.legacyRole, crmRole: u.role, isOwner: u.role === "owner",
      mfaEnrolled: u.mfaEnrolled, isActive: true, createdAt: u.createdAt,
    },
  };
});

/** Like getStaffContext but returns the profile directly (redirects otherwise). */
export async function requireStaff(): Promise<StaffProfile> {
  const ctx = await getStaffContext();
  if (ctx.status !== "active") redirect(REMOVED_SIGNOUT);
  return ctx.profile;
}

/**
 * Pages: run the auth check and the page's reads at the same time (RLS guards the reads on their own) but always
 * settle the auth answer FIRST, so a signed-out or removed user gets the redirect, never a data error, and nothing is
 * rendered before the check passes.
 */
export async function withStaff<T>(work: Promise<T>): Promise<[StaffProfile, T]> {
  work.catch(() => {});
  const profile = await requireStaff();
  return [profile, await work];
}
