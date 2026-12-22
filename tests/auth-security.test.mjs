// Node unit checks for 052 Owner-based user management + auth hardening (src/lib/auth-model.ts,
// src/lib/login-rate-limit.ts, the proxy / action / loader sources): role guards, Owner protection, anti-enumeration
// copy, input validation, route classification, deleted-log filters, hashing hygiene and the server-only wiring.
// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  GENERIC_LOGIN_ERROR, GENERIC_RESET_MESSAGE, OWNER_EMAILS, OWNER_ONLY_PATHS, PASSWORD_MAX, authorize, canRemoveUser, createUserSchema,
  isApiPath, isOwnerEmail, isOwnerOnlyPath, isPublicPath, istDayBounds, lockoutMessage,
  newPasswordSchema, normalizeEmail, passwordSchema, safeNext, signInSchema,
} from "../src/lib/auth-model.ts";
import { clientIpFrom, hashIdentifier, loginAttemptKeys } from "../src/lib/login-rate-limit.ts";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const owner = { role: "owner", status: "active" };
const admin = { role: "admin", status: "active" };
const removed = { role: "admin", status: "removed" };

test("role guards: active vs owner requirements", () => {
  assert.deepEqual(authorize(owner, "owner"), { ok: true });
  assert.deepEqual(authorize(owner, "active"), { ok: true });
  assert.deepEqual(authorize(admin, "active"), { ok: true });
  const s = authorize(admin, "owner");
  assert.equal(s.ok, false); assert.equal(s.status, 403); assert.equal(s.code, "FORBIDDEN");
  const r = authorize(removed, "active");
  assert.equal(r.ok, false); assert.equal(r.status, 403); assert.equal(r.code, "ACCOUNT_REMOVED");
  assert.equal(authorize({ role: "owner", status: "removed" }, "owner").code, "ACCOUNT_REMOVED");
  const a = authorize(null, "active");
  assert.equal(a.status, 401); assert.equal(a.code, "UNAUTHENTICATED");
});

test("Owner protection: neither permanent Owner can be removed; email checks are case-insensitive", () => {
  assert.deepEqual([...OWNER_EMAILS], ["jadengomindes@gmail.com", "heisdhruv7@gmail.com"]);
  assert.ok(isOwnerEmail("  JadenGoMindes@Gmail.COM ") && isOwnerEmail(" HeisDhruv7@Gmail.com"));
  for (const near of ["heisdhruv@gmail.com", "heisdhruv77@gmail.com", "heisdhruv7@gmail.com.in", "heis.dhruv7@gmail.com", ""]) assert.ok(!isOwnerEmail(near), near);
  assert.ok(!isOwnerEmail("jadengomindes@gmail.co"));
  assert.ok(!isOwnerEmail(null));
  // Defence in depth: a row carrying the Owner address is protected even if its role were wrong.
  for (const email of OWNER_EMAILS) {
    for (const target of [{ role: "owner", email }, { role: "admin", email: email.toUpperCase() }]) {
      assert.equal(canRemoveUser(target).code, "OWNER_PROTECTED");
      assert.equal(canResetPassword({ ...target, status: "active" }).code, "OWNER_PROTECTED");
    }
    assert.ok(!createUserSchema.safeParse({ fullName: "Third Owner", email: ` ${email.toUpperCase()} `, password: "Secure123" }).success, email);
  }
  assert.equal(canRemoveUser(null).code, "NOT_FOUND");
  assert.deepEqual(canRemoveUser({ role: "admin", email: "a@travco.in" }), { ok: true });
});

test("anti-enumeration copy never mentions whether an account exists", () => {
  for (const msg of [GENERIC_LOGIN_ERROR, GENERIC_RESET_MESSAGE, lockoutMessage(30), lockoutMessage(900)]) {
    assert.doesNotMatch(msg, /not found|no account|does not exist|unknown user|not registered|wrong password/i);
  }
  assert.equal(GENERIC_LOGIN_ERROR, "Invalid email or password.");
  assert.match(GENERIC_RESET_MESSAGE, /^If an account exists/);
  assert.equal(lockoutMessage(1), "Too many sign-in attempts. Try again in 1 minute.");
  assert.equal(lockoutMessage(61), "Too many sign-in attempts. Try again in 2 minutes.");
  assert.equal(lockoutMessage(0), "Too many sign-in attempts. Try again in 1 minute.");
  // The sign-in action returns only these constants for auth failures (no Supabase error text reaches the UI).
  const action = read("src/app/actions/auth.ts");
  assert.doesNotMatch(action, /error:\s*error\.message/);
  assert.match(action, /GENERIC_LOGIN_ERROR/);
  assert.match(action, /return \{ done: true, message: GENERIC_RESET_MESSAGE \}/);
});

test("input validation: passwords, emails, create-user payloads", () => {
  assert.ok(passwordSchema.safeParse("abcdefg1").success);
  assert.ok(!passwordSchema.safeParse("abc1").success, "too short");
  assert.ok(!passwordSchema.safeParse("abcdefgh").success, "needs a number");
  assert.ok(!passwordSchema.safeParse("12345678").success, "needs a letter");
  assert.ok(!passwordSchema.safeParse(" abcdefg1").success, "no edge spaces");
  assert.ok(!passwordSchema.safeParse("a1".repeat(PASSWORD_MAX)).success, "bcrypt 72-byte limit");
  assert.ok(!passwordSchema.safeParse("é1".repeat(30)).success, "multi-byte strings are measured in bytes");

  const ok = createUserSchema.safeParse({ fullName: " Riya Patel ", email: " Riya@Travco.IN ", password: "Secure123", role: "owner" });
  assert.ok(ok.success);
  assert.deepEqual(ok.data, { fullName: "Riya Patel", email: "riya@travco.in", password: "Secure123" }, "role is stripped; server assigns admin");
  const ownerAddr = createUserSchema.safeParse({ fullName: "Copy Cat", email: "JADENGOMINDES@gmail.com", password: "Secure123" });
  assert.ok(!ownerAddr.success);
  assert.deepEqual(ownerAddr.error.issues[0].path, ["email"]);
  assert.ok(!createUserSchema.safeParse({ fullName: "R", email: "riya@travco.in", password: "Secure123" }).success);
  assert.ok(!createUserSchema.safeParse({ fullName: "Riya", email: "not-an-email", password: "Secure123" }).success);

  assert.ok(signInSchema.safeParse({ email: "A@B.co", password: "x" }).success);
  assert.ok(!signInSchema.safeParse({ email: "A@B.co", password: "" }).success);
  const mismatch = newPasswordSchema.safeParse({ password: "Secure123", confirm: "Secure124" });
  assert.ok(!mismatch.success); assert.deepEqual(mismatch.error.issues[0].path, ["confirm"]);
  assert.equal(normalizeEmail("  X@Y.Z "), "x@y.z");
});

test("route classification: public, Owner-only and API paths", () => {
  for (const p of ["/login", "/forgot-password", "/reset-password", "/auth/confirm", "/auth/signout", "/api/webhooks/courier", "/api/cron/timeline-sweep"]) {
    assert.ok(isPublicPath(p), p);
  }
  for (const p of ["/", "/students", "/settings", "/api/dms/files", "/loginx", "/authority", "/api/cronjob"]) assert.ok(!isPublicPath(p), p);
  for (const p of ["/settings/users", "/settings/users/new", "/settings/deleted-students", "/deleted-students", "/activity-logs", "/api/admin/users", "/api/admin/activity-logs"]) assert.ok(isOwnerOnlyPath(p), p);
  for (const p of ["/settings", "/settings/fees", "/students", "/settings/usersx", "/api/dms/files"]) assert.ok(!isOwnerOnlyPath(p), p);
  assert.ok(isApiPath("/api/ocr/extract") && !isApiPath("/apix") && !isApiPath("/"));
  assert.ok(OWNER_ONLY_PATHS.every((p) => !isPublicPath(p)));
});

test("safeNext blocks open redirects", () => {
  assert.equal(safeNext("/students?x=1"), "/students?x=1");
  for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "evil", "", null, undefined, "/a\r\nSet-Cookie: x"]) assert.equal(safeNext(bad), "/");
});

test("log date filters: inclusive IST day bounds", () => {
  assert.deepEqual(istDayBounds("2026-12-01", "2026-12-01"), { gte: "2026-11-30T18:30:00.000Z", lt: "2026-12-01T18:30:00.000Z" });
  assert.deepEqual(istDayBounds("2026-12-05", "2026-12-01"), istDayBounds("2026-12-01", "2026-12-05"), "swapped bounds are ordered");
  assert.deepEqual(istDayBounds(undefined, undefined), {});
  assert.deepEqual(istDayBounds("2026-12-01"), { gte: "2026-11-30T18:30:00.000Z" });
});

test("login rate limiting: only SHA-256 hashes, normalised email, trusted IP header", () => {
  const keys = loginAttemptKeys(" Victim@Travco.IN ", "203.0.113.9");
  assert.match(keys.p_email_hash, /^[0-9a-f]{64}$/);
  assert.match(keys.p_ip_hash, /^[0-9a-f]{64}$/);
  assert.equal(keys.p_email_hash, loginAttemptKeys("victim@travco.in", "1.1.1.1").p_email_hash, "email is normalised");
  assert.notEqual(hashIdentifier("email", "x"), hashIdentifier("ip", "x"), "kinds are domain-separated");
  assert.ok(!JSON.stringify(keys).includes("victim") && !JSON.stringify(keys).includes("203.0.113.9"));
  const h = (o) => ({ get: (n) => o[n] ?? null });
  assert.equal(clientIpFrom(h({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "10.0.0.1" })), "203.0.113.9");
  assert.equal(clientIpFrom(h({ "x-forwarded-for": " 198.51.100.7 , 10.0.0.1" })), "198.51.100.7");
  assert.equal(clientIpFrom(h({})), "unknown");
});

test("wiring: server-only modules, Owner checks before the service-role client, no client-trusted identity", () => {
  for (const f of ["src/lib/auth.ts", "src/lib/login-rate-limit.ts", "src/lib/activity-logs.ts", "src/lib/supabase/admin.ts"]) {
    assert.match(read(f), /^import "server-only";/m, f);
  }
  const users = read("src/app/actions/users.ts");
  assert.match(users, /^"use server";/);
  for (const fn of ["createUserAction", "removeUserAction", "listUsersAction", "updateUserAction", "reactivateUserAction", "resetUserPasswordAction"]) {
    const body = users.slice(users.indexOf(`export async function ${fn}`));
    const guard = body.indexOf("ownerGuard()");
    const admin = body.indexOf("createAdminClient()");
    assert.ok(guard > 0 && (admin < 0 || guard < admin), `${fn}: requireOwner before the service-role client`);
  }
  assert.doesNotMatch(users, /role:\s*input|input\.role|crm_role/, "the client never chooses a role");
  assert.match(users, /ban_duration: BAN_FOREVER/);
  assert.match(users, /BAN_FOREVER = "876000h"/);
  assert.doesNotMatch(users, /auth\.admin\.signOut\(/, "admin.signOut needs the user's JWT, not an id");
  const auth = read("src/lib/auth.ts");
  assert.match(auth, /auth\.getUser\(\)/);
  assert.doesNotMatch(auth, /\.auth\.getSession\(/);
  const proxy = read("src/lib/supabase/proxy.ts");
  assert.match(proxy, /await readMyCrmStatus\(supabase\)/);
  assert.match(read("src/lib/session-status.ts"), /rpc\("get_my_crm_status"/);
  assert.match(proxy, /json\(401, "UNAUTHENTICATED"/);
  assert.match(proxy, /json\(403, "FORBIDDEN"/);
  const cookies = read("src/lib/supabase/cookies.ts");
  assert.match(cookies, /sameSite: "lax"/);
  assert.match(cookies, /secure: process\.env\.NODE_ENV === "production"/);
  // No public sign-up anywhere in the app.
  const walk = (d) => fs.readdirSync(new URL(`../${d}`, import.meta.url), { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${d}/${e.name}`] : []);
  for (const f of walk("src")) assert.doesNotMatch(read(f), /auth\.signUp\(|inviteUserByEmail\(/, f);
  // The deletion log is written only by the database: no app code inserts into it.
  for (const f of walk("src")) assert.doesNotMatch(read(f), /from\("(deleted_students_log|system_activity_logs)"\)\s*\.(insert|update|delete|upsert)/, f);
});

test("migration 052 pins the Owner and keeps the deletion log server-side", () => {
  const sql = read("supabase/migrations/052_owner_user_management_and_deletion_log.sql");
  assert.match(sql, /select 'jadengomindes@gmail\.com'::text/);
  assert.match(sql, /create unique index if not exists profiles_single_owner_key on public\.profiles \(\(crm_role\)\) where crm_role = 'owner'/);
  assert.match(sql, /before insert or update or delete on public\.profiles/);
  assert.match(sql, /create policy deleted_students_log_select_owner on public\.deleted_students_log for select to authenticated\s+using \(\(select public\.fn_is_crm_owner\(\)\)\)/);
  assert.doesNotMatch(sql, /policy \w+ on public\.deleted_students_log for (insert|update|delete|all)/);
  assert.match(sql, /create or replace function public\.delete_student_permanently\(p_student_id uuid\)/);
  assert.match(sql, /grant execute on function public\.fn_check_and_record_login_attempt\(text, text, text\) to service_role;/);
});

test("migration 056: one allow-list of two Owners, the same in SQL and TS; nothing else names an Owner", () => {
  const sql = read("supabase/migrations/056_two_permanent_owners.sql");
  const list = /select lower\(btrim\(coalesce\(p_email, ''\)\)\) in \(([^)]+)\)/.exec(sql)[1];
  assert.deepEqual([...list.matchAll(/'([^']+)'/g)].map((m) => m[1]), [...OWNER_EMAILS]);
  assert.match(sql, /drop index if exists public\.profiles_single_owner_key/);
  assert.match(sql, /check \(crm_role <> 'owner' or public\.fn_is_permanent_owner_email\(email\)\)/);
  assert.match(sql, /drop function if exists public\.fn_crm_owner_email\(\)/);
  const walk = (d) => fs.readdirSync(new URL(`../${d}`, import.meta.url), { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${d}/${e.name}`] : []);
  for (const f of walk("src")) if (f !== "src/lib/auth-model.ts") assert.doesNotMatch(read(f), /jadengomindes|heisdhruv7|OWNER_EMAILS|fn_crm_owner_email/i, f);
  assert.doesNotMatch(read("src/lib/auth.ts"), /isOwnerEmail/, "access comes from the database role, never the address");
  assert.match(read("src/lib/activity-logs.ts"), /\.eq\("crm_role", "owner"\)/, "both Owners are grouped as Owners, not only the viewer");
});

// ---------------------------------------------------------------- 053 MFA + Owner navigation + UI helpers
import { execFileSync } from "node:child_process";
import { generateStrongPassword, mfaPending, totpCodeSchema } from "../src/lib/auth-model.ts";
import { formatTimeIST, formatDateIN } from "../src/lib/utils.ts";

// nav.ts imports lucide-react, which cannot load under the `react-server` condition this suite runs with: read the
// navigation in a plain Node child process (same TS path hooks) and compare hrefs only.
function navSnapshot() {
  const script = [
    'import("./src/components/shell/nav.ts").then((n) => {',
    '  const hrefs = (groups) => groups.flatMap((g) => g.items.flatMap((i) => [i.href, ...(i.children ?? []).map((c) => c.href)]));',
    '  const out = {};',
    '  for (const owner of [true, false]) out[owner] = { rail: hrefs(n.navGroupsFor(owner)), drawer: hrefs(n.mobileNavGroupsFor(owner)), palette: n.paletteNavItems(owner).map((i) => i.href) };',
    '  out.crumbs = { log: n.crumbsFor("/activity-logs"), users: n.crumbsFor("/settings/users") };',
    '  process.stdout.write(JSON.stringify(out));',
    '});',
  ].join("\n");
  return JSON.parse(execFileSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./tests/ts-paths.mjs", "--input-type=module", "-e", script],
    { cwd: new URL("..", import.meta.url), encoding: "utf8" }));
}

test("MFA: pending only when a verified factor exists and the session has not passed it", () => {
  assert.equal(mfaPending({ mfa_enrolled: true, mfa_satisfied: false }), true);
  assert.equal(mfaPending({ mfa_enrolled: true, mfa_satisfied: true }), false);
  assert.equal(mfaPending({ mfa_enrolled: false, mfa_satisfied: true }), false);
  assert.equal(mfaPending({}), false, "before 053 the fields are absent");
  assert.equal(mfaPending(null), false);
  const d = authorize({ role: "owner", status: "active", mfaPending: true }, "owner");
  assert.equal(d.ok, false); assert.equal(d.code, "MFA_REQUIRED"); assert.equal(d.status, 401);
  assert.equal(authorize({ role: "admin", status: "removed", mfaPending: true }, "active").code, "ACCOUNT_REMOVED", "removal wins");
  assert.equal(totpCodeSchema.parse(" 123 456 "), "123456");
  assert.equal(totpCodeSchema.parse("123-456"), "123456");
  for (const bad of ["12345", "1234567", "abcdef", ""]) assert.ok(!totpCodeSchema.safeParse(bad).success, bad);
});

test("generated passwords always satisfy the password policy", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const p = generateStrongPassword();
    assert.ok(passwordSchema.safeParse(p).success, p);
    assert.equal(p.length, 16);
    assert.match(p, /[a-z]/); assert.match(p, /[A-Z]/); assert.match(p, /[2-9]/); assert.match(p, /[!@#$%*+\-=?]/);
    assert.doesNotMatch(p, /[O0Il1]/, "no ambiguous characters");
    seen.add(p);
  }
  assert.equal(seen.size, 200);
  assert.equal(generateStrongPassword(4).length, 12, "minimum length 12");
  assert.equal(generateStrongPassword(500).length, PASSWORD_MAX);
});

test("navigation: Owner-only links appear only for the Owner (visibility; the server still enforces)", () => {
  const nav = navSnapshot();
  for (const forOwner of [true, false]) {
    const { rail, drawer, palette } = nav[forOwner];
    for (const list of [rail, drawer, palette]) { assert.equal(list.includes("/activity-logs"), forOwner); assert.ok(!list.includes("/deleted-students")); }
    assert.equal(drawer.includes("/settings/users"), forOwner);
    assert.equal(palette.includes("/settings/users"), forOwner);
    assert.ok(!rail.includes("/settings/users"), "the rail shows Settings; User Management is a Settings tab");
    for (const list of [rail, drawer, palette]) assert.ok(list.includes("/students") && list.some((h) => h.startsWith("/settings")));
  }
  assert.ok(OWNER_ONLY_PATHS.includes("/settings/users") && OWNER_ONLY_PATHS.includes("/activity-logs"), "nav targets match the proxy-guarded routes");
  assert.deepEqual(nav.crumbs.log, [{ label: "Activity Logs" }]);
  assert.deepEqual(nav.crumbs.users.map((c) => c.label), ["Settings & Fees", "User Management"]);
});

test("deletion date / time display: DD/MM/YYYY and hh:mm AM/PM IST", () => {
  assert.equal(formatDateIN("2026-12-01T18:29:59Z"), "01/12/2026");
  assert.equal(formatTimeIST("2026-12-01T18:29:59Z"), "11:59 PM IST");
  assert.equal(formatDateIN("2026-12-01T18:30:00Z"), "02/12/2026");
  assert.equal(formatTimeIST("2026-12-01T18:30:00Z"), "12:00 AM IST");
  assert.equal(formatTimeIST("2026-12-01T03:35:00Z"), "09:05 AM IST");
  assert.equal(formatTimeIST(null), "—");
});

test("Owner screens are server-guarded and never trust client role state", () => {
  for (const f of ["src/app/(portal)/settings/users/page.tsx", "src/app/(portal)/activity-logs/page.tsx", "src/app/(portal)/deleted-students/page.tsx"]) {
    assert.match(read(f), /await requireOwnerPage\(\);/, f);
  }
  const mfa = read("src/app/actions/mfa.ts");
  for (const fn of ["getOwnerMfaStatus", "startOwnerMfaEnrollment", "verifyOwnerMfaEnrollment", "cancelOwnerMfaEnrollment", "disableOwnerMfa"]) {
    const body = mfa.slice(mfa.indexOf(`export async function ${fn}`));
    assert.ok(body.indexOf("await guard()") > 0 && body.indexOf("await guard()") < body.indexOf("createClient()"), `${fn}: requireOwner first`);
  }
  assert.doesNotMatch(mfa, /createAdminClient/, "MFA uses the Owner's own session");
  const login = read("src/app/actions/auth.ts");
  assert.match(login, /mfaPending\(me as CrmMyStatus \| null\)\) return \{ mfa: true/);
  assert.match(login, /challengeAndVerify/);
  // Client components only use isOwner for visibility; the mutations they call re-check on the server.
  for (const f of ["src/components/settings/user-management.tsx", "src/components/settings/owner-mfa-card.tsx", "src/components/activity-logs/activity-log-filters.tsx", "src/components/activity-logs/activity-log-list.tsx"]) {
    assert.doesNotMatch(read(f), /isOwner|OWNER_EMAIL|jadengomindes|heisdhruv7/, f);
  }
  assert.doesNotMatch(read("src/app/login/login-form.tsx"), /sign ?up|create account|register/i, "no public sign-up UI");
});

// ---------------------------------------------------------------- 055 Owner / Admin + Activity Logs
import { CRM_ROLES, canResetPassword, crmRoleLabel, resetUserPasswordSchema, updateUserSchema } from "../src/lib/auth-model.ts";
import {
  ACTIVITY_ACTIONS, ACTIVITY_CATEGORIES, activityActionLabel, activityActionOptions, activityActionTone, activityChangedFields, activityDetails, activityStudentId, activeActivityPill, ACTIVITY_PILLS, activityFeedArgs, formatActivityTime, parseActivityFilters,
} from "../src/lib/activity-log-model.ts";

const ID = "11111111-1111-4111-8111-111111111111";

test("055 roles: only owner and admin; labels; no department or service anywhere", () => {
  assert.deepEqual([...CRM_ROLES], ["owner", "admin"]);
  assert.equal(crmRoleLabel("owner"), "Owner"); assert.equal(crmRoleLabel("admin"), "Admin");
  for (const old of ["standard", "staff", null, undefined, ""]) assert.equal(crmRoleLabel(old), "—");
  assert.deepEqual(authorize({ role: "admin", status: "active" }, "active"), { ok: true });
  assert.equal(authorize({ role: "admin", status: "active" }, "owner").status, 403);
  for (const f of ["src/lib/auth-model.ts", "src/lib/auth.ts", "src/app/actions/users.ts", "src/lib/workflow-engine.ts"]) assert.doesNotMatch(read(f), /"standard"|assigned_service/, f);
});

test("055 user actions: roles and emails are stripped; passwords validated; Owner and removed users refused", () => {
  assert.deepEqual(updateUserSchema.parse({ userId: ID, fullName: " Riya Patel ", role: "owner", email: "x@y.z" }), { userId: ID, fullName: "Riya Patel" });
  assert.ok(!updateUserSchema.safeParse({ userId: ID, fullName: "R" }).success);
  assert.ok(!resetUserPasswordSchema.safeParse({ userId: ID, password: "short1" }).success);
  assert.ok(resetUserPasswordSchema.safeParse({ userId: ID, password: "Secure123" }).success);
  assert.deepEqual(canResetPassword({ role: "admin", status: "active", email: "a@travco.in" }), { ok: true });
  assert.equal(canResetPassword({ role: "owner", status: "active", email: OWNER_EMAILS[0] }).code, "OWNER_PROTECTED");
  assert.equal(canResetPassword({ role: "admin", status: "removed", email: "a@travco.in" }).code, "INVALID_STATE");
  assert.equal(canResetPassword(null).code, "NOT_FOUND");
  const users = read("src/app/actions/users.ts");
  const reset = users.slice(users.indexOf("export async function resetUserPasswordAction"), users.indexOf("function invalid("));
  assert.ok(reset.indexOf("checkCrmPasswordReset") < reset.indexOf("createAdminClient()") && reset.indexOf("createAdminClient()") < reset.indexOf("recordCrmPasswordReset"), "check → Auth → record");
  assert.doesNotMatch(users, /console\.\w+\([^)]*password/i, "passwords are never logged");
});

test("055 Activity Logs: labels, tones, options", () => {
  assert.equal(activityActionLabel("student.created"), "Student Added");
  assert.equal(activityActionTone("student.deleted"), "red");
  assert.equal(activityActionLabel("visa.new_thing"), "Visa new thing"); assert.equal(activityActionTone("visa.new_thing"), "slate");
  assert.equal(activityActionLabel("toString"), "ToString", "inherited names are not actions");
  for (const [name, a] of Object.entries(ACTIVITY_ACTIONS)) { assert.match(name, /^[a-z_]+\.[a-z_]+$/); assert.ok(ACTIVITY_CATEGORIES.includes(a.category), name); }
  assert.deepEqual(activityActionOptions("user").map((o) => o.value), ["user.created", "user.updated", "user.reactivated", "user.password_reset", "user.removed"]);
  assert.equal(activityActionOptions().length, Object.keys(ACTIVITY_ACTIONS).length);
  assert.equal(formatActivityTime("2026-12-01T18:30:00Z"), "02/12/2026, 12:00 AM IST");
  assert.equal(activityChangedFields({ changed_fields: ["full_name", "phone", 3] }), "Full name, Phone");
  assert.equal(activityChangedFields({}), "");
});

test("055 Activity Logs: filters are validated one by one and become feed arguments (IST days)", () => {
  assert.deepEqual(parseActivityFilters({ q: " Asha ", category: "payment", action: "payment.logged", actor: ID, from: "2026-12-01", to: "2026-12-02", role: "x" }),
    { q: "Asha", category: "payment", action: "payment.logged", actor: ID, from: "2026-12-01", to: "2026-12-02" });
  assert.deepEqual(parseActivityFilters({ q: "", category: "staff", action: "drop table", actor: "me", from: "01/12/2026", to: "2026-02-31" }), {});
  assert.deepEqual(parseActivityFilters({ q: ["a", "b"] }), {}, "repeated URL values are ignored");
  assert.deepEqual(activityFeedArgs({ q: "TRV", from: "2026-12-01", to: "2026-12-01" }, 3), { p_category: null, p_action: null, p_actor: null,
    p_from: "2026-11-30T18:30:00.000Z", p_until: "2026-12-01T18:30:00.000Z", p_search: "TRV", p_limit: 25, p_offset: 50 });
});

test("055 Activity Logs: the detail pop-up shows readable values and never an id", () => {
  const show = (metadata) => Object.fromEntries(activityDetails({ metadata }).map((d) => [d.label, d.value]));
  assert.deepEqual(show({ student_id: ID, trv_id: "TRV-2026-0001", fee: "Admission Fee", amount: "50000", currency: "INR", amount_usd: 512.5, method: "bank_transfer", payment_ids: [ID] }),
    { "TRV ID": "TRV-2026-0001", Fee: "Admission Fee", Amount: "₹50,000", "Amount (USD)": "$512.5", Method: "Bank transfer" });
  assert.deepEqual(show({ categories: ["hostel_fee", "trc"], payments: [{ category: "hostel_fee", amount: 900, currency: "USD" }, { category: "trc", amount: 100, currency: "USD" }] }),
    { Fees: "Hostel fee, Trc", Payments: "Hostel fee $900, Trc $100" });
  assert.deepEqual(show({ scheduled_at: "2026-12-01T18:30:00Z", refund_date: "2026-12-01", from: "in_progress", to: "completed", changed_fields: ["full_name"] }),
    { "Refund date": "01/12/2026", From: "In progress", To: "Completed", "Scheduled for": "02/12/2026, 12:00 AM IST", "Fields changed": "Full name" });
  assert.deepEqual(show({ something_new: ID, other_id: "x", new_note: "Kept as typed", backfilled: true, step_code: "X" }), { "New note": "Kept as typed", Source: "Copied from the earlier Deleted Students Log" });
  assert.deepEqual(show({}), {});
  assert.equal(activityStudentId({ action: "payment.logged", metadata: { student_id: ID } }), ID);
  assert.equal(activityStudentId({ action: "student.deleted", metadata: { student_id: ID } }), null, "a deleted student is never linked");
  assert.equal(activityStudentId({ action: "user.created", metadata: {} }), null);
});

test("055 Activity Logs: one pill matches the filters", () => {
  assert.equal(activeActivityPill({}), "all");
  assert.equal(activeActivityPill({ action: "student.deleted" }), "student.deleted");
  assert.equal(activeActivityPill({ category: "payment" }), "payment");
  assert.equal(activeActivityPill({ action: "payment.edited" }), null);
  for (const c of ACTIVITY_CATEGORIES) if (c !== "auth") assert.ok(ACTIVITY_PILLS.some((p) => p.category === c), c);
});

test("roles in the UI: Owner and Admin only, no service or department assignment", () => {
  const walk = (d) => fs.readdirSync(new URL(`../${d}`, import.meta.url), { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${d}/${e.name}`] : []);
  for (const f of walk("src")) assert.doesNotMatch(read(f), /standard user|assigned_services?|department assignment/i, f);
  const ui = read("src/components/settings/user-management.tsx");
  assert.match(ui, /New accounts receive Admin access across all students, departments, and CRM operations\./);
  assert.match(ui, /RESET_NOT_RECORDED/);
  const old = read("src/app/(portal)/deleted-students/page.tsx");
  assert.ok(old.indexOf("await requireOwnerPage();") > 0 && old.indexOf("await requireOwnerPage();") < old.indexOf("redirect(`/activity-logs"), "Owner check before the redirect");
});

test("055 wiring: the loader checks the Owner first; the log has no client write path", () => {
  const loader = read("src/lib/activity-logs.ts");
  assert.ok(loader.indexOf("await requireOwner()") > 0 && loader.indexOf("await requireOwner()") < loader.indexOf("createClient();"));
  assert.match(read("src/app/api/admin/activity-logs/route.ts"), /CrmAuthError\) return fail\(e\.status/);
  const sql = read("supabase/migrations/055_user_management_and_activity_logs.sql");
  assert.match(sql, /create policy system_activity_logs_select_owner on public\.system_activity_logs for select to authenticated\s+using \(\(select public\.fn_is_crm_owner\(\)\)\)/);
  assert.doesNotMatch(sql, /policy \w+ on public\.system_activity_logs for (insert|update|delete|all)/);
  assert.match(sql, /before truncate on public\.system_activity_logs/);
});
