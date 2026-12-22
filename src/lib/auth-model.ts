/**
 * 052 auth model (pure; safe in Server Components, Server Actions, the proxy and unit tests).
 *
 * Authorization ALWAYS comes from the database (`profiles.crm_role` / `profiles.status` via get_my_crm_status,
 * fn_is_active_crm_user, fn_is_crm_owner and RLS). OWNER_EMAIL here is only used to refuse creating another
 * account with the Owner's address and to explain things in the UI — never to grant access.
 */
import { z } from "zod";
import type { CrmRole, CrmUserStatus } from "@/types/database";

export const OWNER_EMAIL = "jadengomindes@gmail.com";

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const isOwnerEmail = (email: string | null | undefined) => !!email && normalizeEmail(email) === OWNER_EMAIL;

// ---------------------------------------------------------------- Anti-enumeration copy (identical for every outcome)
export const GENERIC_LOGIN_ERROR = "Invalid email or password.";
export const GENERIC_RESET_MESSAGE =
  "If an account exists for that email, a password reset link is on its way. Check your inbox (and spam folder).";
export const REMOVED_ACCOUNT_MESSAGE = "Your access to Travco Ops has been removed. Contact the Owner if this is unexpected.";

/** Lockout copy. Same for existing and unknown emails (failures are counted for both). */
export function lockoutMessage(retryAfterSeconds: number) {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

// ---------------------------------------------------------------- Input validation
export const PASSWORD_MIN = 8;
/** Supabase Auth hashes with bcrypt, which only reads the first 72 bytes. */
export const PASSWORD_MAX = 72;

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`)
  .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters.`)
  .refine((v) => new TextEncoder().encode(v).length <= PASSWORD_MAX, `Use at most ${PASSWORD_MAX} bytes.`)
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), "Use letters and at least one number.")
  .refine((v) => v.trim() === v, "Remove leading or trailing spaces.");

export const emailSchema = z.string().trim().toLowerCase().max(254, "Enter a valid email address.").pipe(z.email("Enter a valid email address."));

export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Enter your password.").max(1024),
  next: z.string().optional(),
});

export const resetRequestSchema = z.object({ email: emailSchema });

export const newPasswordSchema = z
  .object({ password: passwordSchema, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "Passwords do not match.", path: ["confirm"] });

const fullNameSchema = z.string().trim().min(2, "Enter the user's full name.").max(120, "Keep the name under 120 characters.");

/**
 * Owner → create an Admin. Unknown keys (e.g. a client-sent `role`) are stripped: the role is always
 * assigned on the server (`admin`), and the Owner's address can never be (re)used.
 */
export const createUserSchema = z
  .object({
    fullName: fullNameSchema,
    email: emailSchema,
    password: passwordSchema,
  })
  .refine((v) => !isOwnerEmail(v.email), { message: "This address belongs to the permanent Owner.", path: ["email"] });

export const removeUserSchema = z.object({ userId: z.uuid() });
/** 055 Owner actions. The email is the sign-in and never changes; a role is never accepted (unknown keys are stripped). */
export const updateUserSchema = z.object({ userId: z.uuid(), fullName: fullNameSchema });
export const reactivateUserSchema = z.object({ userId: z.uuid() });
export const resetUserPasswordSchema = z.object({ userId: z.uuid(), password: passwordSchema });

/** 6-digit TOTP code (spaces / dashes from copy-paste are ignored). */
export const totpCodeSchema = z.string().transform((v) => v.replace(/[\s-]/g, "")).pipe(z.string().regex(/^\d{6}$/, "Enter the 6-digit code from your authenticator app."));

/**
 * 053: MFA state from the database (get_my_crm_status). Pending = the account has a verified factor and this
 * session has not completed it (aal1). Before 053 the fields are absent → never pending.
 */
export const mfaPending = (status: { mfa_enrolled?: boolean; mfa_satisfied?: boolean } | null | undefined) =>
  !!status && status.mfa_enrolled === true && status.mfa_satisfied === false;

/** Strong random password that satisfies passwordSchema (letters + digits + symbols, no ambiguous characters). */
export function generateStrongPassword(length = 16, random: (n: number) => Uint32Array = (n) => crypto.getRandomValues(new Uint32Array(n))) {
  const lower = "abcdefghijkmnpqrstuvwxyz", upper = "ABCDEFGHJKLMNPQRSTUVWXYZ", digits = "23456789", symbols = "!@#$%*+-=?";
  const all = lower + upper + digits + symbols;
  const size = Math.min(Math.max(length, 12), PASSWORD_MAX);
  const r = random(size * 2);
  const chars = [lower, upper, digits, symbols].map((set, i) => set[r[i] % set.length]);
  for (let i = chars.length; i < size; i++) chars.push(all[r[i] % all.length]);
  for (let i = chars.length - 1; i > 0; i--) { const j = r[size + i] % (i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join("");
}

// ---------------------------------------------------------------- Role guards (DB values in, decision out)
/** 055: the only two roles. Both work on every student and department; user management and the logs are Owner-only. */
export const CRM_ROLES = ["owner", "admin"] as const satisfies readonly CrmRole[];
export const CRM_ROLE_LABEL: Record<CrmRole, string> = { owner: "Owner", admin: "Admin" };
export const crmRoleLabel = (role: string | null | undefined) => (role === "owner" || role === "admin" ? CRM_ROLE_LABEL[role] : "—");

export type CrmUser = {
  id: string;
  email: string;
  fullName: string | null;
  role: CrmRole;
  status: CrmUserStatus;
  createdAt: string;
  /** 053: has a verified TOTP factor / this session still needs the code (aal1). From the database. */
  mfaEnrolled: boolean;
  mfaPending: boolean;
};

export type AuthRequirement = "active" | "owner";
export type AuthDecision =
  | { ok: true }
  | { ok: false; status: 401 | 403; code: "UNAUTHENTICATED" | "ACCOUNT_REMOVED" | "MFA_REQUIRED" | "FORBIDDEN"; message: string };

export function authorize(user: (Pick<CrmUser, "role" | "status"> & { mfaPending?: boolean }) | null, need: AuthRequirement): AuthDecision {
  if (!user) return { ok: false, status: 401, code: "UNAUTHENTICATED", message: "Sign in to continue." };
  if (user.status !== "active") return { ok: false, status: 403, code: "ACCOUNT_REMOVED", message: REMOVED_ACCOUNT_MESSAGE };
  if (user.mfaPending) return { ok: false, status: 401, code: "MFA_REQUIRED", message: "Enter your authenticator code to continue." };
  if (need === "owner" && user.role !== "owner") {
    return { ok: false, status: 403, code: "FORBIDDEN", message: "Only the Owner can do this." };
  }
  return { ok: true };
}

/** The Owner row can never be removed (also refused by the database). */
export function canRemoveUser(target: Pick<CrmUser, "role" | "email"> | null): { ok: true } | { ok: false; code: string; message: string } {
  if (!target) return { ok: false, code: "NOT_FOUND", message: "User not found." };
  if (target.role === "owner" || isOwnerEmail(target.email)) {
    return { ok: false, code: "OWNER_PROTECTED", message: "The permanent Owner can never be removed." };
  }
  return { ok: true };
}

/** 055: password reset / reactivation target. The Owner uses "Forgot password"; a removed user is reactivated first. */
export function canResetPassword(target: Pick<CrmUser, "role" | "email" | "status"> | null): { ok: true } | { ok: false; code: string; message: string } {
  if (!target) return { ok: false, code: "NOT_FOUND", message: "User not found." };
  if (target.role === "owner" || isOwnerEmail(target.email)) {
    return { ok: false, code: "OWNER_PROTECTED", message: "The Owner changes their own password from the sign-in page (Forgot password)." };
  }
  if (target.status !== "active") return { ok: false, code: "INVALID_STATE", message: "Reactivate this user before resetting their password." };
  return { ok: true };
}

// ---------------------------------------------------------------- Routes
/** No session required (each /api/webhooks and /api/cron route authenticates itself: signature / CRON_SECRET). */
export const PUBLIC_PATHS = ["/login", "/forgot-password", "/reset-password", "/auth", "/api/webhooks", "/api/cron"] as const;
/** Owner only — enforced in the proxy, again in each page/action (requireOwner) and by RLS / RPC checks. */
export const OWNER_ONLY_PATHS = ["/settings/users", "/settings/deleted-students", "/deleted-students", "/activity-logs", "/api/admin"] as const;

const matches = (pathname: string, prefixes: readonly string[]) =>
  prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
export const isPublicPath = (pathname: string) => matches(pathname, PUBLIC_PATHS);
export const isOwnerOnlyPath = (pathname: string) => matches(pathname, OWNER_ONLY_PATHS);
export const isApiPath = (pathname: string) => matches(pathname, ["/api"]);

/** Only same-origin relative redirects (no open redirects, no protocol-relative or backslash tricks). */
export function safeNext(next: string | null | undefined) {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\") || /[\r\n]/.test(next)) return "/";
  return next;
}

// ---------------------------------------------------------------- Deleted Students Log filters
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

export const deletedLogFiltersSchema = z.object({
  q: z.string().trim().max(100).optional(),
  deletedBy: z.uuid().optional(),
  from: isoDay.optional(),
  to: isoDay.optional(),
});
export type DeletedLogFilters = z.infer<typeof deletedLogFiltersSchema>;

/**
 * Inclusive IST calendar-day range → half-open UTC instants (`deleted_at >= gte` and `< lt`).
 * Asia/Kolkata has no DST, so a day starts at 00:00+05:30. Swapped bounds are put in order.
 */
export function istDayBounds(from?: string, to?: string): { gte?: string; lt?: string } {
  let [a, b] = [from, to];
  if (a && b && a > b) [a, b] = [b, a];
  const start = (day: string) => new Date(`${day}T00:00:00+05:30`);
  const out: { gte?: string; lt?: string } = {};
  if (a) out.gte = start(a).toISOString();
  if (b) out.lt = new Date(start(b).getTime() + 86_400_000).toISOString();
  return out;
}

/** Search text safe for a PostgREST `or=(…ilike…)` filter: drops the characters that carry filter syntax. */
export function sanitizeLogSearch(q: string | undefined) {
  const cleaned = (q ?? "").replace(/[,()*%\\:"'_]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.length ? cleaned : null;
}

/** Pure mirror of the loader's filters (used by the unit tests to pin the semantics). */
export function matchesDeletedLogFilters(
  row: { student_name: string; trv_id: string | null; deleted_by_user_id: string | null; deleted_at: string },
  filters: DeletedLogFilters,
) {
  const q = sanitizeLogSearch(filters.q)?.toLowerCase();
  if (q && !row.student_name.toLowerCase().includes(q) && !(row.trv_id ?? "").toLowerCase().includes(q)) return false;
  if (filters.deletedBy && row.deleted_by_user_id !== filters.deletedBy) return false;
  const { gte, lt } = istDayBounds(filters.from, filters.to);
  const at = new Date(row.deleted_at).getTime();
  if (gte && at < new Date(gte).getTime()) return false;
  if (lt && at >= new Date(lt).getTime()) return false;
  return true;
}
