// Node unit checks (no DB): Finance Master "Separate Payments" qualification and 039 AES-256-GCM handling.
// Run: npm run test:unit  (node --test with TypeScript type stripping; react-server condition lets `server-only` load)
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  SHEET2_CATEGORIES, allTransactions, isSeparatePayer, paidTransactionTotals, studentTransactions,
} from "../src/lib/finance-master-model.ts";
import {
  NeetCredentialsKeyError, assertNeetKey, decryptNeetPassword, encryptNeetPassword,
} from "../src/lib/neet-credentials.ts";

// ---------------------------------------------------------------- fixtures
const modeOf = (p) => p.payment_mode ?? p.payment_method;
let seq = 0;
const pay = (category, { group = null, usd = 100, inr = 0, ref = null, day = "2026-11-01", status = "confirmed" } = {}) => ({
  id: `p${++seq}`, category, payment_ref: `PAY-${seq}`, amount_usd: usd, amount_inr: inr, ledger_amount: usd, ledger_currency: "USD",
  paid_on: day, paid_at: null, logged_at: `${day}T10:00:00Z`, payment_method: "bank_transfer", payment_channel: "swift",
  payment_mode: "SWIFT", reference_number: ref, notes: null, group_id: group, status,
});
const cell = (category, payments = [], { applicable = true, expected = 1000 } = {}) => {
  const received = payments.filter((p) => p.status === "confirmed").reduce((n, p) => n + (p.amount_usd ?? 0), 0);
  return {
    category, applicable, currency: "USD", expected, received, outstanding: Math.max(0, expected - received), isRevised: false,
    status: received >= expected ? "paid" : received > 0 ? "partial" : "pending", optional: false, notBilled: false,
    receivedUsd: received, receivedInr: 0, payments,
  };
};
const student = (name, byCat = {}, excluded = []) => {
  const cells = {};
  for (const c of ["admission_fee", "first_instalment", ...SHEET2_CATEGORIES, "hostel_fee", "personal_expenses"]) {
    cells[c] = cell(c, byCat[c] ?? [], { applicable: !excluded.includes(c) });
  }
  return { id: name, code: `TRV-${name}`, name, status: "active", universityId: "u", university: "U", universityShort: "U", country: "Georgia", intake: null, cells };
};
const qualifies = (s) => isSeparatePayer(s, SHEET2_CATEGORIES, studentTransactions(s, SHEET2_CATEGORIES, modeOf));

// ---------------------------------------------------------------- Separate Payments
test("no Second Instalment payment at all → excluded (no Pending-only row)", () => {
  const s = student("none");
  assert.equal(qualifies(s), false);
  assert.deepEqual(allTransactions([s], SHEET2_CATEGORIES, modeOf), []);
});

test("one combined transfer covering every applicable component → excluded", () => {
  const s = student("combined", {
    second_instalment: [pay("second_instalment", { group: "g1", usd: 1000 })],
    documents_processing_fee: [pay("documents_processing_fee", { group: "g1", usd: 1000 })],
    trc_fee: [pay("trc_fee", { group: "g1", usd: 1000 })],
  });
  assert.equal(qualifies(s), false);
  assert.deepEqual(allTransactions([s], SHEET2_CATEGORIES, modeOf), []);
});

test("historical (no group id) combined transfer with the same reference → excluded", () => {
  const s = student("historical", {
    second_instalment: [pay("second_instalment", { ref: "UTR9", usd: 1000 })],
    documents_processing_fee: [pay("documents_processing_fee", { ref: "UTR9", usd: 1000 })],
    trc_fee: [pay("trc_fee", { ref: "utr9", usd: 1000 })],
  });
  assert.equal(qualifies(s), false);
});

test("combined transfer covering every APPLICABLE component (university exception 025) → excluded", () => {
  const s = student("dtmu", {
    documents_processing_fee: [pay("documents_processing_fee", { group: "g2", usd: 1000 })],
    trc_fee: [pay("trc_fee", { group: "g2", usd: 1000 })],
  }, ["second_instalment"]);
  assert.equal(qualifies(s), false);
});

test("one payment covering only a subset (Documentation Fee alone) → included with its row + the open components", () => {
  const s = student("subset", { documents_processing_fee: [pay("documents_processing_fee", { usd: 1000 })] });
  assert.equal(qualifies(s), true);
  const rows = allTransactions([s], SHEET2_CATEGORIES, modeOf);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].categories, ["documents_processing_fee"]);
  assert.equal(rows[0].status, "paid");
  assert.equal(rows[1].status, "pending");
  assert.deepEqual(rows[1].categories, ["second_instalment", "trc_fee"]);
});

test("bundled subset (Second Course Fee + TRC) without Documentation Fee → included, bundle kept as one row", () => {
  const s = student("bundle-subset", {
    second_instalment: [pay("second_instalment", { group: "g3", usd: 1000 })],
    trc_fee: [pay("trc_fee", { group: "g3", usd: 1000 })],
  });
  assert.equal(qualifies(s), true);
  const rows = allTransactions([s], SHEET2_CATEGORIES, modeOf).filter((r) => r.status !== "pending");
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].categories, ["second_instalment", "trc_fee"]);
  assert.equal(rows[0].bundled, true);
  assert.equal(rows[0].usd, 2000);
});

test("two or more distinct transactions → included with every transaction row, each record once", () => {
  const s = student("multi", {
    second_instalment: [pay("second_instalment", { group: "g4", usd: 1000, day: "2026-10-01" })],
    trc_fee: [pay("trc_fee", { group: "g4", usd: 1000, day: "2026-10-01" })],
    documents_processing_fee: [pay("documents_processing_fee", { usd: 1000, day: "2026-11-15" })],
  });
  assert.equal(qualifies(s), true);
  const rows = allTransactions([s], SHEET2_CATEGORIES, modeOf);
  assert.equal(rows.length, 2, "two transactions, nothing pending");
  assert.deepEqual(rows.map((r) => r.categories), [["documents_processing_fee"], ["second_instalment", "trc_fee"]], "latest first");
  assert.deepEqual(paidTransactionTotals(rows), { usd: 3000, inr: 0 });
});

test("rejected records do not count as transactions", () => {
  const s = student("rejected", {
    second_instalment: [pay("second_instalment", { group: "g5", usd: 1000 })],
    documents_processing_fee: [pay("documents_processing_fee", { group: "g5", usd: 1000 })],
    trc_fee: [pay("trc_fee", { group: "g5", usd: 1000 }), pay("trc_fee", { usd: 5, status: "rejected" })],
  });
  assert.equal(qualifies(s), false);
});

test("mixed cohort: only separate payers produce rows; zero qualifying students → empty dataset", () => {
  const none = student("none");
  const combined = student("combined", {
    second_instalment: [pay("second_instalment", { group: "g6" })],
    documents_processing_fee: [pay("documents_processing_fee", { group: "g6" })],
    trc_fee: [pay("trc_fee", { group: "g6" })],
  });
  const separate = student("separate", { trc_fee: [pay("trc_fee", { usd: 1000 })] });
  const rows = allTransactions([none, combined, separate], SHEET2_CATEGORIES, modeOf);
  assert.deepEqual([...new Set(rows.map((r) => r.student.id))], ["separate"]);
  assert.deepEqual(allTransactions([none, combined], SHEET2_CATEGORIES, modeOf), [], "empty state: No separate payments recorded yet.");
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
