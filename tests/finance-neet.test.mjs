// Node unit checks (no DB): Finance Master paid-records-only ledger (sheets, Separate Payments) and 039 AES-256-GCM handling.
// Run: npm run test:unit  (node --test with TypeScript type stripping; react-server condition lets `server-only` load)
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  ALL_MASTER_CATEGORIES, COURSE_CATEGORIES, SHEET1_CATEGORIES, SHEET2_CATEGORIES,
  allSeparateTransactions, buildMasterStudents, categoryTotals, consolidatedRow, isSeparatePayer, payingStudentIds,
  rowStatus, sheetRows, studentTransactions, transactionTotals,
} from "../src/lib/finance-master-model.ts";
import {
  NeetCredentialsKeyError, assertNeetKey, decryptNeetPassword, encryptNeetPassword,
} from "../src/lib/neet-credentials.ts";

// ---------------------------------------------------------------- fixtures (raw loader rows → buildMasterStudents)
// Finance Master is a ledger of actual logged transactions: students come from v_student_overview, but only those with
// a non-rejected v_payment_records row in the master categories ever become rows.
const modeOf = (p) => p.payment_mode ?? p.payment_method;
let seq = 0;
const pay = (student_id, category, { group = null, usd = 100, inr = 0, ref = null, day = "2026-11-01", status = "confirmed" } = {}) => ({
  id: `p${String(++seq).padStart(4, "0")}`, payment_ref: `PAY-${seq}`, student_id, category, amount_usd: usd, amount_inr: inr,
  paid_on: day, paid_at: null, logged_at: `${day}T10:00:00Z`, payment_method: "bank_transfer", payment_channel: "wsfx",
  payment_mode: "SWIFT", transaction_reference: ref, remarks: null, status, payment_group_id: group,
});
const overview = (id) => ({
  id, student_code: `TRV-${id}`, full_name: id, status: "active", intake: "Sept", academic_year: "2026",
  university_id: "u1", university_name: "Uni", university_short_name: "U", country_name: "Georgia",
});
/** Fee rows for every master category (excluded ones omitted, as v_student_fee_balances does); status from the payments. */
const balances = (id, payments, { excluded = [], fee = 1000 } = {}) => ALL_MASTER_CATEGORIES.filter((c) => !excluded.includes(c)).map((c) => {
  const paid = payments.filter((p) => p.student_id === id && p.category === c && p.status === "confirmed").reduce((n, p) => n + p.amount_usd + p.amount_inr, 0);
  return { student_id: id, fee_category: c, applicable_fee: fee, total_received: paid, payment_status: paid >= fee ? "paid" : paid > 0 ? "partial" : "pending", is_optional: false };
});
/** cohort({ name: [payments…] }, { name: { excluded } }) → MasterStudent[] exactly as loadFinanceMaster builds them. */
function cohort(byStudent, opts = {}) {
  const payments = Object.entries(byStudent).flatMap(([id, list]) => list.map((make) => make(id)));
  const ids = Object.keys(byStudent);
  return buildMasterStudents(ids.map(overview), ids.flatMap((id) => balances(id, payments, opts[id])), payments);
}
const P = (category, o) => (id) => pay(id, category, o);
const names = (rows) => rows.map((r) => r.name ?? r.student.name);
const noPending = (value) => assert.ok(!JSON.stringify(value, (k, v) => (k === "student" ? undefined : v)).includes("pending"), "no Pending anywhere");

const sheet1 = (students) => sheetRows(students, SHEET1_CATEGORIES);
const sheet2 = (students) => sheetRows(students, SHEET2_CATEGORIES);
const separate = (students) => allSeparateTransactions(students, modeOf);

// ---------------------------------------------------------------- the 8 required scenarios
test("1. a student with no payment logged appears on no sheet at all", () => {
  const students = cohort({ none: [], other: [P("admission_fee", { usd: 0, inr: 50000 })] });
  assert.deepEqual(names(students), ["other"], "the loader never emits an unpaid student");
  assert.ok(!names(sheet1(students)).includes("none"));
  assert.ok(!names(sheet2(students)).includes("none"));
  assert.ok(!names(separate(students)).includes("none"));
  assert.deepEqual(payingStudentIds([pay("x", "trc_fee", { status: "rejected" })]), [], "rejected records do not make a student");
});

test("2. Admission Fee only → Sheet 1 only, the 1st Instalment slot blank, no Pending", () => {
  const students = cohort({ apf: [P("admission_fee", { usd: 0, inr: 50000 })] });
  assert.deepEqual(names(sheet1(students)), ["apf"]);
  assert.deepEqual(names(sheet2(students)), []);
  assert.deepEqual(separate(students), []);
  const [s] = students;
  assert.equal(s.cells.first_instalment.payments.length, 0, "unlogged slot → —");
  assert.deepEqual(categoryTotals(sheet1(students), ["admission_fee"]), { usd: 0, inr: 50000 });
  assert.equal(rowStatus(s, SHEET1_CATEGORIES), "partial");
  noPending(s.cells);
});

test("3. a separately logged Documentation Fee → Sheet 2 Consolidated AND Separate Payments with that exact transaction", () => {
  const students = cohort({ docs: [P("documents_processing_fee", { usd: 400, ref: "UTR-D1", day: "2026-10-05" })] });
  assert.deepEqual(names(sheet2(students)), ["docs"]);
  const row = consolidatedRow(students[0], modeOf);
  assert.deepEqual(row.course.categories, ["documents_processing_fee"]);
  assert.equal(row.course.usd, 400);
  assert.equal(row.hostel, null);
  assert.equal(row.personal, null);
  const txns = separate(students);
  assert.equal(txns.length, 1, "exactly the saved transaction, no synthetic rows");
  assert.deepEqual(txns[0].categories, ["documents_processing_fee"]);
  assert.equal(txns[0].usd, 400);
  assert.equal(txns[0].reference, "UTR-D1");
  assert.equal(txns[0].paidOn, "2026-10-05");
  assert.equal(txns[0].status, "paid");
  noPending(txns);
});

test("4. a student with no separate transaction is not in Separate Payments", () => {
  const students = cohort({
    apfOnly: [P("admission_fee", { usd: 0, inr: 50000 })],
    combined: [P("second_instalment", { group: "g1" }), P("documents_processing_fee", { group: "g1" }), P("trc_fee", { group: "g1" })],
  });
  assert.deepEqual(separate(students), []);
});

test("5. one consolidated Second Instalment transfer → Consolidated only, never Separate Payments", () => {
  const students = cohort({
    grouped: [P("second_instalment", { group: "g2", usd: 3000 }), P("documents_processing_fee", { group: "g2", usd: 400 }), P("trc_fee", { group: "g2", usd: 200 })],
    historical: [P("second_instalment", { ref: "UTR9" }), P("documents_processing_fee", { ref: "UTR9" }), P("trc_fee", { ref: "utr9" })],
    dtmu: [P("documents_processing_fee", { group: "g3" }), P("trc_fee", { group: "g3" })],
  }, { dtmu: { excluded: ["second_instalment"] } });
  assert.deepEqual(names(sheet2(students)), ["grouped", "historical", "dtmu"]);
  assert.equal(consolidatedRow(students[0], modeOf).course.usd, 3600, "bundle split across records, summed once");
  assert.deepEqual(consolidatedRow(students[0], modeOf).course.categories, [...COURSE_CATEGORIES]);
  for (const s of students) assert.equal(isSeparatePayer(s, studentTransactions(s, SHEET2_CATEGORIES, modeOf)), false, s.name);
  assert.deepEqual(separate(students), []);
});

test("6. Prags' Hostel Fee $250 is the only Sheet 2 row; the 4 unpaid students are excluded", () => {
  const students = cohort({ Prags: [P("hostel_fee", { usd: 250 })], A: [], B: [], C: [], D: [] });
  assert.deepEqual(names(students), ["Prags"]);
  assert.deepEqual(names(sheet2(students)), ["Prags"]);
  assert.deepEqual(names(sheet1(students)), []);
  const row = consolidatedRow(students[0], modeOf);
  assert.equal(row.course, null, "Course & Processing → — (never Pending)");
  assert.equal(row.personal, null);
  assert.equal(row.hostel.usd, 250);
  assert.deepEqual(categoryTotals(sheet2(students), ["hostel_fee"]), { usd: 250, inr: 0 });
  assert.deepEqual(categoryTotals(sheet2(students), COURSE_CATEGORIES), { usd: 0, inr: 0 });
  const txns = separate(students);
  assert.equal(txns.length, 1, "a separately logged Hostel Fee is a separate payment");
  assert.deepEqual(txns[0].categories, ["hostel_fee"]);
});

test("7. multiple genuine transfers: every transaction listed, Consolidated sums each record once", () => {
  const students = cohort({
    multi: [
      P("second_instalment", { group: "g4", usd: 3000, day: "2026-09-01" }), P("trc_fee", { group: "g4", usd: 200, day: "2026-09-01" }),
      P("documents_processing_fee", { usd: 400, inr: 1000, day: "2026-10-01" }),
      P("hostel_fee", { usd: 250, day: "2026-11-01" }), P("personal_expenses", { usd: 100, day: "2026-11-02", status: "logged" }),
      P("trc_fee", { usd: 999, status: "rejected" }),
    ],
  });
  const txns = separate(students);
  assert.deepEqual(txns.map((t) => t.categories), [["personal_expenses"], ["hostel_fee"], ["documents_processing_fee"], ["second_instalment", "trc_fee"]], "latest first");
  assert.equal(txns.find((t) => t.categories.length === 2).bundled, true);
  assert.equal(txns[0].status, "awaiting");
  assert.equal(new Set(txns.flatMap((t) => t.payments.map((p) => p.id))).size, 5, "each record in exactly one row; rejected excluded");
  assert.deepEqual(transactionTotals(txns), { usd: 3950, inr: 1000 });
  const row = consolidatedRow(students[0], modeOf);
  assert.equal(row.course.usd, 3600);
  assert.equal(row.course.inr, 1000);
  assert.equal(row.course.mode, "SWIFT");
  assert.equal(row.hostel.usd, 250);
  assert.equal(row.personal.usd, 100);
  const totals = categoryTotals(sheet2(students), SHEET2_CATEGORIES);
  assert.deepEqual(totals, transactionTotals(txns), "Consolidated and Separate totals agree — no duplicate totals");
});

test("8. empty state: zero rows and zero Pending entries when nothing is logged or nothing matches", () => {
  const empty = cohort({ A: [], B: [], C: [P("trc_fee", { status: "rejected" })] });
  assert.deepEqual(empty, []);
  assert.deepEqual(sheet1(empty), []);
  assert.deepEqual(sheet2(empty), []);
  assert.deepEqual(separate(empty), [], "No separate payments recorded yet.");
  assert.deepEqual(transactionTotals([]), { usd: 0, inr: 0 });
  // Filters hiding existing rows (e.g. a payment date nobody paid on) leave an empty, Pending-free result.
  const some = cohort({ X: [P("hostel_fee", { day: "2026-11-01" })] });
  assert.deepEqual(sheet2(some).filter((s) => s.cells.hostel_fee.payments.some((p) => p.paid_on === "2026-01-01")), []);
});

// ---------------------------------------------------------------- qualification edge cases
test("bundled subset (Second Course Fee + TRC, no Documentation Fee) → separate, bundle kept as one row", () => {
  const students = cohort({ s: [P("second_instalment", { group: "g5", usd: 1000 }), P("trc_fee", { group: "g5", usd: 1000 })] });
  const txns = separate(students);
  assert.equal(txns.length, 1);
  assert.deepEqual(txns[0].categories, ["second_instalment", "trc_fee"]);
  assert.equal(txns[0].usd, 2000);
});

test("one consolidated course transfer + a Hostel Fee transfer → both actual transfers listed", () => {
  const students = cohort({
    s: [P("second_instalment", { group: "g6" }), P("documents_processing_fee", { group: "g6" }), P("trc_fee", { group: "g6" }), P("hostel_fee", { usd: 250 })],
  });
  assert.equal(separate(students).length, 2);
});

test("a record awaiting verification is shown (Awaiting), a rejected one never", () => {
  const students = cohort({ s: [P("first_instalment", { status: "logged", usd: 500 }), P("admission_fee", { status: "rejected" })] });
  assert.deepEqual(names(sheet1(students)), ["s"]);
  assert.equal(students[0].cells.admission_fee.payments.length, 0);
  assert.equal(rowStatus(students[0], SHEET1_CATEGORIES), "awaiting");
});

// ---------------------------------------------------------------- 039 AES-256-GCM
const env = { NEET_CREDENTIALS_KEY: randomBytes(32).toString("hex") };
const sid = "6f1c2d3e-0000-4000-8000-000000000001";

test("encrypt → decrypt round-trip, fresh 12-byte IV and 16-byte tag every time", () => {
  const a = encryptNeetPassword("S3cret-pässwörd!", sid, env);
  const b = encryptNeetPassword("S3cret-pässwörd!", sid, env);
  assert.equal(Buffer.from(a.iv, "base64").length, 12);
  assert.equal(Buffer.from(a.auth_tag, "base64").length, 16);
  assert.equal(a.key_version, 1);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);
  assert.ok(!a.ciphertext.includes("S3cret"));
  assert.equal(decryptNeetPassword(a, sid, env), "S3cret-pässwörd!");
  assert.equal(decryptNeetPassword(encryptNeetPassword("x", sid, env), sid, env), "x");
});

test("tampered ciphertext, IV or tag is rejected", () => {
  const e = encryptNeetPassword("hunter22", sid, env);
  const flip = (b64) => { const buf = Buffer.from(b64, "base64"); buf[0] ^= 1; return buf.toString("base64"); };
  assert.throws(() => decryptNeetPassword({ ...e, ciphertext: flip(e.ciphertext) }, sid, env));
  assert.throws(() => decryptNeetPassword({ ...e, iv: flip(e.iv) }, sid, env));
  assert.throws(() => decryptNeetPassword({ ...e, auth_tag: flip(e.auth_tag) }, sid, env));
});

test("a ciphertext moved to another student, or read with another key, is rejected", () => {
  const e = encryptNeetPassword("hunter22", sid, env);
  assert.throws(() => decryptNeetPassword(e, "6f1c2d3e-0000-4000-8000-000000000002", env));
  assert.throws(() => decryptNeetPassword(e, sid, { NEET_CREDENTIALS_KEY: randomBytes(32).toString("hex") }));
});

test("a missing or malformed key fails cleanly — never a plaintext fallback", () => {
  for (const bad of [{}, { NEET_CREDENTIALS_KEY: "" }, { NEET_CREDENTIALS_KEY: "abc" }, { NEET_CREDENTIALS_KEY: "z".repeat(64) }]) {
    assert.throws(() => encryptNeetPassword("pw", sid, bad), NeetCredentialsKeyError);
    assert.throws(() => assertNeetKey(bad), NeetCredentialsKeyError);
  }
  const e = encryptNeetPassword("pw", sid, env);
  assert.throws(() => decryptNeetPassword(e, sid, {}), NeetCredentialsKeyError);
});
