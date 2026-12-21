// Node unit checks for loading reliability: a failed read never becomes "No students", a temporary failure never signs
// anyone out, reads are retried once (writes never), and one auth check / one client is shared per request.
// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { BackendUnavailableError, classifyCrmStatus, isTransientAuthError, readMyCrmStatus } from "../src/lib/session-status.ts";
import { countWaves, createReadFetch, withTiming } from "../src/lib/supabase/read-fetch.ts";
import { parseRosterPage } from "../src/lib/roster-page.ts";
import { loadStudentRoster } from "../src/lib/roster.ts";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const overview = (id) => ({ id, full_name: `S ${id}`, student_code: id, university_id: "u", status: "active", docs_rejected: 0 });
const row = (id) => ({ overview: overview(id), student: undefined, fees: [], dms: { layout: "georgia_v2", stages: [], steps: [], items: [], progress: { activated: false }, payment_categories: [], payment_layout: [], admission: null, payments: [] } });

/** Fake Supabase client: rpc answers by name; `from()` is a thenable query builder. */
const client = ({ rpc = {}, table = { data: [], error: null, count: 0 } }) => {
  const calls = [];
  const builder = new Proxy({}, { get: (_, key) => (key === "then" ? (ok) => ok(table) : () => builder) });
  return { calls, rpc: async (name, args) => { calls.push([name, args]); const a = rpc[name]; return typeof a === "function" ? a(args) : a ?? { data: null, error: { message: `no ${name}` } }; }, from: () => builder };
};

test("/students: a failed roster read is an error, never an empty list", async () => {
  for (const error of [{ code: "57014", message: "canceling statement due to statement timeout" }, { code: "", message: "TypeError: fetch failed" },
    { code: "42501", message: "permission denied for table students" }, { code: "P0001", hint: "ACCESS_NOT_CONFIRMED", message: "Your CRM access could not be confirmed." }]) {
    const result = await loadStudentRoster(client({ rpc: { get_student_roster: { data: null, error } } }));
    assert.equal(result.error, error.message);
    assert.deepEqual(result.rows, []);
  }
});

test("/students: an incomplete answer is an error; only a confirmed zero is empty", async () => {
  for (const data of [null, [], {}, { total: 5 }, { total: 5, rows: [] }, { total: 1, rows: [{ overview: overview("a") }] }]) {
    assert.ok((await loadStudentRoster(client({ rpc: { get_student_roster: { data, error: null } } }))).error, JSON.stringify(data));
  }
  assert.deepEqual(await loadStudentRoster(client({ rpc: { get_student_roster: { data: { total: 0, rows: [] }, error: null } } })), { error: null, rows: [] });
  assert.deepEqual(parseRosterPage({ total: 100, rows: [] }, 100), { total: 100, rows: [] }, "a page past the end is a valid page");
});

test("/students: one call for the usual roster; further pages in parallel, each student once; a failed page fails the load", async () => {
  const one = client({ rpc: { get_student_roster: { data: { total: 2, rows: [row("a"), row("b")] }, error: null } } });
  assert.deepEqual((await loadStudentRoster(one)).rows.map((r) => r.id), ["a", "b"]);
  assert.equal(one.calls.length, 1);
  const pages = { 0: ["a", "b"], 100: ["b", "c"], 200: ["d"] };
  const many = client({ rpc: { get_student_roster: ({ p_offset }) => ({ data: { total: 201, rows: pages[p_offset].map(row) }, error: null }) } });
  assert.deepEqual((await loadStudentRoster(many)).rows.map((r) => r.id), ["a", "b", "c", "d"]);
  const broken = client({ rpc: { get_student_roster: ({ p_offset }) => (p_offset === 200 ? { data: null, error: { message: "down" } } : { data: { total: 201, rows: [row("a")] }, error: null }) } });
  assert.deepEqual(await loadStudentRoster(broken), { error: "down", rows: [] });
});

test("/students before 054: zero rows are only believed when the database confirms the session", async () => {
  const missing = { data: null, error: { code: "PGRST202", message: "not found" } };
  const go = (active) => loadStudentRoster(client({ rpc: { get_student_roster: missing, fn_is_active_crm_user: active } }));
  assert.ok((await go({ data: false, error: null })).error);
  assert.equal((await go({ data: null, error: { message: "down" } })).error, "down");
  assert.deepEqual(await go({ data: true, error: null }), { error: null, rows: [] });
});

test("the Students page shows LoadError (with Retry) before the hub can render", () => {
  const page = read("src/app/(portal)/students/page.tsx");
  assert.ok(page.indexOf("if (error) return <LoadError") > 0 && page.indexOf("if (error) return <LoadError") < page.indexOf("<StudentsHub"));
  assert.match(read("src/components/ui/load-error.tsx"), /Retry/);
  for (const f of ["src/app/(portal)/error.tsx", "src/app/(portal)/students/error.tsx", "src/app/error.tsx", "src/app/global-error.tsx"]) assert.match(read(f), /^"use client"/, f);
});

test("temporary auth failures are never read as signed out or removed", async () => {
  for (const e of [{ name: "AuthRetryableFetchError", status: 0 }, { name: "AuthApiError", status: 500 }, { name: "AuthApiError", status: 429 }, { name: "AuthUnknownError" }]) assert.ok(isTransientAuthError(e), JSON.stringify(e));
  for (const e of [null, { name: "AuthSessionMissingError", status: 400 }, { name: "AuthApiError", status: 403 }, { name: "AuthApiError", status: 400 }]) assert.ok(!isTransientAuthError(e), JSON.stringify(e));
  assert.equal(classifyCrmStatus(null, { hint: "ACCOUNT_REMOVED" }).kind, "removed");
  assert.equal(classifyCrmStatus(null, { hint: "MFA_REQUIRED" }).kind, "mfa");
  assert.equal(classifyCrmStatus(null, { code: "PGRST303", message: "JWT issued at future" }).kind, "unavailable");
  assert.deepEqual(classifyCrmStatus(null, null), { kind: "ok", status: null });

  let n = 0;
  const flaky = { rpc: async () => (n++ ? { data: { id: "1", status: "active" }, error: null } : { data: null, error: { message: "502" } }) };
  assert.equal((await readMyCrmStatus(flaky, 0)).kind, "ok");
  n = 0;
  assert.equal((await readMyCrmStatus({ rpc: async () => { n++; return { data: null, error: { message: "down" } }; } }, 0)).kind, "unavailable");
  assert.equal(n, 2);
  n = 0;
  await readMyCrmStatus({ rpc: async () => { n++; return { data: null, error: { hint: "ACCOUNT_REMOVED" } }; } }, 0);
  assert.equal(n, 1, "a definitive answer is never retried");
  assert.match(new BackendUnavailableError("X").message, /retry/i);
});

test("reads are retried once with their own signal (React memoises identical GETs); writes never", async () => {
  const run = async (init, statuses, body = "{}") => {
    const seen = [];
    const f = createReadFetch(async (_, i) => { seen.push(i); return new Response(body, { status: statuses[Math.min(seen.length, statuses.length) - 1] }); }, 0);
    const status = (await f("http://x/rest/v1/t", init)).status;
    return { status, seen };
  };
  const ok = await run({ method: "GET" }, [500, 200]);
  assert.equal(ok.status, 200);
  assert.equal(ok.seen.length, 2);
  assert.ok(ok.seen[0].signal && ok.seen[1].signal && ok.seen[0].signal !== ok.seen[1].signal);
  assert.equal((await run({ method: "GET" }, [500, 500, 200])).seen.length, 2);
  assert.equal((await run({ method: "POST" }, [500, 200])).seen.length, 1);
  assert.equal((await run({ method: "PATCH" }, [500, 200])).seen.length, 1);
  assert.equal((await run({ method: "GET" }, [401, 200])).seen.length, 1);
  assert.equal((await run({ method: "GET" }, [401, 200], '{"code":"PGRST303","message":"JWT issued at future"}')).status, 200);
  assert.equal((await run({ method: "GET" }, [404, 200])).seen.length, 1);
});

test("one client and one auth check per request; auth answers before data errors", () => {
  assert.match(read("src/lib/supabase/server.ts"), /export const createClient = cache\(async/);
  const auth = read("src/lib/auth.ts");
  assert.match(auth, /const loadCurrentUser = cache\(async/);
  assert.match(auth, /Promise\.all\(\[supabase\.auth\.getUser\(\), readMyCrmStatus\(supabase\)\]\)/);
  assert.ok(auth.indexOf("await requireStaff();\n  return [profile, await work]") > 0);
  for (const p of ["page", "students/page", "students/[id]/page", "visa/page", "visa/departure/page", "finance/page", "finance/logs/page"]) {
    const src = read(`src/app/(portal)/${p}.tsx`);
    assert.match(src, /await withStaff\(/, p);
    assert.doesNotMatch(src, /auth\.getUser|get_my_crm_status/, p);
  }
  const cockpit = read("src/lib/cockpit.ts");
  assert.match(cockpit, /required\("Student", student\)/, "a failed read is not a 404");
});

test("server timing counts waves and logs names only", async () => {
  assert.equal(countWaves([]), 0);
  assert.equal(countWaves([{ name: "a", start: 0, end: 10 }, { name: "b", start: 1, end: 9 }]), 1);
  assert.equal(countWaves([{ name: "a", start: 0, end: 10 }, { name: "b", start: 11, end: 20 }, { name: "c", start: 21, end: 30 }]), 3);
  const lines = [];
  const f = withTiming(async () => new Response("{}"), (l) => lines.push(l));
  await f("http://x/rest/v1/students?passport_number=eq.SECRET");
  await new Promise((r) => setTimeout(r, 300));
  assert.match(lines[0], /1 queries · 1 waves .* students/);
  assert.doesNotMatch(lines[0], /SECRET/);
});
