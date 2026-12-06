// Node unit checks (no DB): Finance Master (main sheets = Paid + Partial + Pending tracking; Separate Payments = actual
// separately logged transactions only) and 039 AES-256-GCM handling.
// Run: npm run test:unit  (node --test with TypeScript type stripping; react-server condition lets `server-only` load)
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { DOCUMENT_LINK_LABELS, paymentFileItem, paymentReceiptItem } from "../src/lib/dms.ts";
import {
  ALL_MASTER_CATEGORIES, COURSE_CATEGORIES, SHEET1_CATEGORIES, SHEET2_CATEGORIES,
  allSeparateTransactions, blockView, buildMasterStudents, categoryTotals, consolidatedRow, consolidatedView, isSeparatePayer,
  payingStudentIds, rowStatus, sheetRows, statusCounts, studentTransactions, transactionTotals,
} from "../src/lib/finance-master-model.ts";
import {
  NeetCredentialsKeyError, assertNeetKey, decryptNeetPassword, encryptNeetPassword,
} from "../src/lib/neet-credentials.ts";

// ---------------------------------------------------------------- fixtures (raw loader rows → buildMasterStudents)
const modeOf = (p) => p.payment_mode ?? p.payment_method;
let seq = 0;
const pay = (student_id, category, { group = null, usd = 100, inr = 0, ref = null, day = "2026-11-01", status = "confirmed" } = {}) => ({
  id: `p${String(++seq).padStart(4, "0")}`, payment_ref: `PAY-${seq}`, student_id, category, amount_usd: usd, amount_inr: inr,
  paid_on: day, paid_at: null, logged_at: `${day}T10:00:00Z`, payment_method: "bank_transfer", payment_channel: "wsfx",
  payment_mode: "SWIFT", transaction_reference: ref, remarks: null, status, payment_group_id: group,
});
let created = 0;
/** created_at follows fixture order (first listed = registered first), unless given. */
const overview = (id, status = "active", createdAt = null) => ({
  id, student_code: `TRV-${id}`, full_name: id, status, intake: "Sept", academic_year: "2026",
  university_id: "u1", university_name: "Uni", university_short_name: "U", country_name: "Georgia",
  created_at: createdAt ?? new Date(Date.UTC(2026, 0, 1) + (++created) * 60_000).toISOString(),
});
/**
 * v_student_fee_balances rows for every master category, as the view computes them: excluded categories omitted (025/032),
 * optional ones unbilled (032), waived ones settled with nothing received; status / outstanding from confirmed money.
 */
const balances = (id, payments, { excluded = [], optional = [], waived = [], fee = 1000 } = {}) =>
  ALL_MASTER_CATEGORIES.filter((c) => !excluded.includes(c)).map((c) => {
    const paid = payments.filter((p) => p.student_id === id && p.category === c && p.status === "confirmed").reduce((n, p) => n + p.amount_usd + p.amount_inr, 0);
    const applicable = optional.includes(c) ? null : fee;
    const isWaived = waived.includes(c);
    return {
      student_id: id, fee_category: c, currency: "USD", applicable_fee: applicable, total_received: paid,
      outstanding_balance: isWaived ? 0 : Math.max((applicable ?? 0) - paid, 0),
      payment_status: isWaived || (paid > 0 && paid >= (applicable ?? 0)) ? "paid" : paid > 0 ? "partial" : "pending",
      is_optional: optional.includes(c),
    };
  });
/** cohort({ name: [payments…] }, { name: { excluded, optional, waived, status } }) → MasterStudent[] exactly as loadFinanceMaster builds them. */
function cohort(byStudent, opts = {}) {
  const payments = Object.entries(byStudent).flatMap(([id, list]) => list.map((make) => make(id)));
  const ids = Object.keys(byStudent);
  return buildMasterStudents(ids.map((id) => overview(id, opts[id]?.status)), ids.flatMap((id) => balances(id, payments, opts[id])), payments);
}
const P = (category, o) => (id) => pay(id, category, o);
const FULL_COURSE = (g) => [P("second_instalment", { group: g, usd: 1000 }), P("documents_processing_fee", { group: g, usd: 1000 }), P("trc_fee", { group: g, usd: 1000 })];

const names = (rows) => rows.map((r) => r.name ?? r.student.name);
const ids = (payments) => payments.map((p) => p.id);
const noPending = (value) => assert.ok(!JSON.stringify(value, (k, v) => (k === "student" ? undefined : v)).includes("pending"), "no Pending anywhere");

const sheet1 = (students) => sheetRows(students, SHEET1_CATEGORIES);
const sheet2 = (students) => sheetRows(students, SHEET2_CATEGORIES);
const separate = (students) => allSeparateTransactions(students, modeOf);

// ================================================================ Half 1 · main sheets = Paid + Partial + Pending
test("main sheets: an unpaid active student is a Pending row on both sheets — with zero fabricated records", () => {
  const students = cohort({ unpaid: [] });
  assert.deepEqual(names(sheet1(students)), ["unpaid"]);
  assert.deepEqual(names(sheet2(students)), ["unpaid"]);
  const [s] = students;
  assert.equal(rowStatus(s, SHEET1_CATEGORIES), "pending");
  assert.equal(rowStatus(s, SHEET2_CATEGORIES), "pending");
  for (const c of ALL_MASTER_CATEGORIES) {
    assert.equal(s.cells[c].status, "pending", c);
    assert.deepEqual(s.cells[c].payments, [], "no fake record for an unpaid fee");
    assert.equal(s.cells[c].outstanding, 1000, "remaining balance straight from v_student_fee_balances");
  }
  const course = blockView(s, COURSE_CATEGORIES, modeOf);
  assert.equal(course.status, "pending");
  assert.equal(course.sum, null, "nothing logged → no money shown");
  assert.deepEqual(course.pending, [...COURSE_CATEGORIES]);
  assert.deepEqual(categoryTotals(sheet2(students), SHEET2_CATEGORIES), { usd: 0, inr: 0 }, "Pending never adds to the Filtered Total");
});

test("main sheets: relevance — refunded / withdrawn students only appear with actual money; rejected records count for nothing", () => {
  const students = cohort({
    active: [], onHold: [], refundedPaid: [P("admission_fee", { usd: 0, inr: 50000 })], refundedNone: [], withdrawn: [P("trc_fee", { status: "rejected" })],
  }, { onHold: { status: "on_hold" }, refundedPaid: { status: "refunded" }, refundedNone: { status: "refunded" }, withdrawn: { status: "withdrawn" } });
  assert.deepEqual(names(students), ["active", "onHold", "refundedPaid"]);
  assert.deepEqual(payingStudentIds([pay("x", "trc_fee", { status: "rejected" })]), []);
});

test("Sheet 1: Paid, Partial (APF only) and Pending students, each slot honest", () => {
  const students = cohort({
    paid: [P("admission_fee", { usd: 0, inr: 1000 }), P("first_instalment", { usd: 1000 })],
    apfOnly: [P("admission_fee", { usd: 0, inr: 1000, day: "2026-10-01" })],
    half: [P("admission_fee", { usd: 0, inr: 400 })],
    none: [],
  });
  assert.deepEqual(names(sheet1(students)), ["paid", "apfOnly", "half", "none"]);
  const [paid, apfOnly, half, none] = students;
  assert.equal(rowStatus(paid, SHEET1_CATEGORIES), "paid");
  assert.equal(rowStatus(apfOnly, SHEET1_CATEGORIES), "partial");
  assert.equal(apfOnly.cells.admission_fee.status, "paid");
  assert.equal(apfOnly.cells.first_instalment.status, "pending", "unlogged, due slot → Pending");
  assert.equal(blockView(apfOnly, ["admission_fee"], modeOf).sum.lastPaidOn, "2026-10-01");
  assert.equal(half.cells.admission_fee.status, "partial");
  assert.deepEqual(blockView(half, ["admission_fee"], modeOf).remaining, [{ category: "admission_fee", status: "partial", amount: 600, currency: "USD" }]);
  assert.equal(rowStatus(none, SHEET1_CATEGORIES), "pending");
  assert.deepEqual(statusCounts(sheet1(students), SHEET1_CATEGORIES), { paid: 1, partial: 2, awaiting: 0, pending: 1 });
  assert.deepEqual(categoryTotals(sheet1(students), ["admission_fee"]), { usd: 0, inr: 2400 }, "actual received only");
  assert.deepEqual(categoryTotals(sheet1(students), ["first_instalment"]), { usd: 1000, inr: 0 });
});

test("Sheet 2 Consolidated: actual paid amount + exactly which Course / Docs / TRC components are still pending", () => {
  const students = cohort({ docs: [P("documents_processing_fee", { usd: 400, ref: "UTR-D1", day: "2026-10-05" })] });
  const [s] = students;
  assert.deepEqual(names(sheet2(students)), ["docs"]);
  assert.equal(rowStatus(s, SHEET2_CATEGORIES), "partial");
  const view = consolidatedView(s, modeOf);
  assert.equal(view.course.status, "partial");
  assert.equal(view.course.sum.usd, 400, "actual logged amount");
  assert.deepEqual(view.course.sum.categories, ["documents_processing_fee"]);
  assert.deepEqual(view.course.pending, ["second_instalment", "trc_fee"], "Pending: Course, TRC");
  assert.deepEqual(view.course.partial, ["documents_processing_fee"], "$400 of $1000 logged");
  assert.deepEqual(view.course.remaining.map((r) => [r.category, r.amount]), [["second_instalment", 1000], ["documents_processing_fee", 600], ["trc_fee", 1000]]);
  assert.equal(view.hostel.status, "pending");
  assert.equal(view.hostel.sum, null);
  assert.equal(view.personal.status, "pending");
});

test("Sheet 2 Consolidated: N/A for excluded components, Optional for Russia Personal Expenses, Waived never Pending", () => {
  const students = cohort({
    dtmu: [P("documents_processing_fee", { group: "g3", usd: 1000 }), P("trc_fee", { group: "g3", usd: 1000 })],
    russia: [...FULL_COURSE("gr"), P("hostel_fee", { usd: 1000 })],
    waived: [...FULL_COURSE("gw")],
  }, {
    dtmu: { excluded: ["second_instalment"] },
    russia: { optional: ["personal_expenses"] },
    waived: { waived: ["hostel_fee", "personal_expenses"] },
  });
  const [dtmu, russia, waived] = students;
  assert.equal(dtmu.cells.second_instalment.status, "na");
  assert.equal(consolidatedView(dtmu, modeOf).course.status, "paid", "excluded component never makes the block Pending");
  assert.deepEqual(consolidatedView(dtmu, modeOf).course.pending, []);
  assert.equal(russia.cells.personal_expenses.status, "optional");
  assert.equal(consolidatedView(russia, modeOf).personal.status, "optional");
  assert.equal(rowStatus(russia, SHEET2_CATEGORIES), "paid", "an unbilled optional component is not Pending");
  assert.equal(consolidatedView(waived, modeOf).hostel.status, "waived");
  assert.equal(rowStatus(waived, SHEET2_CATEGORIES), "paid");
});

test("Sheet 2 Consolidated: bundled payments are summed once; totals equal the actual records (no duplicates)", () => {
  const students = cohort({
    multi: [
      P("second_instalment", { group: "g4", usd: 3000, day: "2026-09-01" }), P("trc_fee", { group: "g4", usd: 200, day: "2026-09-01" }),
      P("documents_processing_fee", { usd: 400, inr: 1000, day: "2026-10-01" }),
      P("hostel_fee", { usd: 250, day: "2026-11-01" }), P("personal_expenses", { usd: 100, day: "2026-11-02", status: "logged" }),
      P("trc_fee", { usd: 999, status: "rejected" }),
    ],
    unpaid: [],
  });
  const row = consolidatedRow(students[0], modeOf);
  assert.equal(row.course.usd, 3600);
  assert.equal(row.course.inr, 1000);
  assert.equal(row.course.mode, "SWIFT");
  assert.equal(row.hostel.usd, 250);
  assert.equal(row.personal.usd, 100);
  assert.equal(consolidatedView(students[0], modeOf).personal.status, "awaiting");
  const totals = categoryTotals(sheet2(students), SHEET2_CATEGORIES);
  assert.deepEqual(totals, { usd: 3950, inr: 1000 }, "the unpaid row adds nothing; rejected excluded");
  assert.deepEqual(totals, transactionTotals(separate(students)), "Consolidated and Separate totals agree");
});

test("a record awaiting verification → Awaiting; a rejected one never shows", () => {
  const students = cohort({ s: [P("first_instalment", { status: "logged", usd: 500 }), P("admission_fee", { status: "rejected" })] });
  assert.equal(students[0].cells.admission_fee.payments.length, 0);
  assert.equal(students[0].cells.admission_fee.status, "pending");
  assert.equal(rowStatus(students[0], SHEET1_CATEGORIES), "awaiting");
});

// ================================================================ Half 2 · Separate Payments = actual separate transactions only
test("Separate Payments: unpaid students never appear and no Pending row is ever generated", () => {
  const students = cohort({ A: [], B: [], C: [P("trc_fee", { status: "rejected" })] });
  assert.equal(sheet2(students).length, 3, "they ARE Pending on the main sheet…");
  assert.deepEqual(separate(students), [], "…but never in Separate Payments (empty state: No separate payments recorded yet.)");
  assert.deepEqual(transactionTotals([]), { usd: 0, inr: 0 });
});

test("Separate Payments: a separately logged Documentation Fee → exactly that transaction", () => {
  const students = cohort({ docs: [P("documents_processing_fee", { usd: 400, ref: "UTR-D1", day: "2026-10-05" })], unpaid: [] });
  const txns = separate(students);
  assert.equal(txns.length, 1, "exactly the saved transaction, no synthetic rows");
  assert.deepEqual(names(txns), ["docs"]);
  assert.deepEqual(txns[0].categories, ["documents_processing_fee"]);
  assert.equal(txns[0].usd, 400);
  assert.equal(txns[0].reference, "UTR-D1");
  assert.equal(txns[0].paidOn, "2026-10-05");
  assert.equal(txns[0].status, "paid");
  noPending(txns);
});

test("Separate Payments: one combined course transfer (grouped, historical or DTMU subset) is excluded", () => {
  const students = cohort({
    grouped: [P("second_instalment", { group: "g2", usd: 3000 }), P("documents_processing_fee", { group: "g2", usd: 400 }), P("trc_fee", { group: "g2", usd: 200 })],
    historical: [P("second_instalment", { ref: "UTR9" }), P("documents_processing_fee", { ref: "UTR9" }), P("trc_fee", { ref: "utr9" })],
    dtmu: [P("documents_processing_fee", { group: "g3" }), P("trc_fee", { group: "g3" })],
    apfOnly: [P("admission_fee", { usd: 0, inr: 50000 })],
  }, { dtmu: { excluded: ["second_instalment"] } });
  assert.equal(consolidatedRow(students[0], modeOf).course.usd, 3600, "bundle split across records, summed once");
  for (const s of students.slice(0, 3)) assert.equal(isSeparatePayer(s, studentTransactions(s, SHEET2_CATEGORIES, modeOf)), false, s.name);
  assert.deepEqual(separate(students), []);
});

test("Separate Payments: Hostel Fee alone, bundled subset, and combined + hostel are actual separate transfers", () => {
  const students = cohort({
    hostel: [P("hostel_fee", { usd: 250 })],
    subset: [P("second_instalment", { group: "g5", usd: 1000 }), P("trc_fee", { group: "g5", usd: 1000 })],
    both: [...FULL_COURSE("g6"), P("hostel_fee", { usd: 250 })],
    pendingOnly: [],
  });
  const txns = separate(students);
  assert.deepEqual([...new Set(names(txns))].sort(), ["both", "hostel", "subset"]);
  assert.equal(txns.filter((t) => t.student.name === "subset").length, 1, "bundle kept as one row");
  assert.equal(txns.filter((t) => t.student.name === "both").length, 2);
  noPending(txns);
});

test("Separate Payments: multiple genuine transfers — each record in exactly one row, oldest payment first", () => {
  const students = cohort({
    multi: [
      P("second_instalment", { group: "g7", usd: 3000, day: "2026-09-01" }), P("trc_fee", { group: "g7", usd: 200, day: "2026-09-01" }),
      P("documents_processing_fee", { usd: 400, inr: 1000, day: "2026-10-01" }),
      P("hostel_fee", { usd: 250, day: "2026-11-01" }), P("personal_expenses", { usd: 100, day: "2026-11-02", status: "logged" }),
    ],
  });
  const txns = separate(students);
  assert.deepEqual(txns.map((t) => t.categories), [["second_instalment", "trc_fee"], ["documents_processing_fee"], ["hostel_fee"], ["personal_expenses"]]);
  assert.equal(txns[3].status, "awaiting");
  assert.equal(txns.find((t) => t.categories.length === 2).bundled, true);
  assert.deepEqual(new Set(txns.flatMap((t) => ids(t.payments))).size, 5);
  assert.ok(txns.every((t) => t.status === "paid" || t.status === "awaiting"), "only real transaction statuses");
});

// ================================================================ default order: student created_at ASC (oldest first)
test("Finance sheets: students are ordered by registration (created_at ASC) — not by name or payment date", () => {
  const raw = [
    overview("Zara", "active", "2026-01-05T09:00:00Z"), overview("Aman", "active", "2026-03-01T09:00:00Z"),
    overview("Mira", "active", "2025-11-20T09:00:00Z"), overview("Bela", "active", "2026-01-05T09:00:00Z"),
  ];
  const payments = [pay("Aman", "admission_fee", { inr: 50000, usd: 0, day: "2026-01-01" }), pay("Mira", "admission_fee", { inr: 50000, usd: 0, day: "2026-12-01" })];
  const students = buildMasterStudents(raw, raw.flatMap((s) => balances(s.id, payments)), payments);
  // Same timestamp → id breaks the tie (Bela < Zara), so the order is always stable.
  assert.deepEqual(names(students), ["Mira", "Bela", "Zara", "Aman"]);
  assert.deepEqual(names(sheet1(students)), ["Mira", "Bela", "Zara", "Aman"], "filters keep the order (sheet rows are a stable subset)");
  assert.deepEqual(names(sheet1(students).filter((s) => rowStatus(s, SHEET1_CATEGORIES) === "pending")), ["Bela", "Zara"]);
  // Pagination slices the same ordered list.
  const page = (n, size) => sheet1(students).slice((n - 1) * size, n * size);
  assert.deepEqual([...names(page(1, 2)), ...names(page(2, 2))], names(sheet1(students)));
});

test("Separate Payments: rows follow the student's registration order, then each student's payment dates", () => {
  const raw = [overview("late", "active", "2026-06-01T00:00:00Z"), overview("early", "active", "2025-06-01T00:00:00Z")];
  const payments = [
    pay("late", "hostel_fee", { usd: 100, day: "2026-01-01" }),
    pay("early", "hostel_fee", { usd: 100, day: "2026-12-01" }), pay("early", "trc_fee", { usd: 50, day: "2026-02-01" }),
  ];
  const txns = separate(buildMasterStudents(raw, raw.flatMap((s) => balances(s.id, payments)), payments));
  assert.deepEqual(txns.map((t) => `${t.student.name}:${t.paidOn}`), ["early:2026-02-01", "early:2026-12-01", "late:2026-01-01"]);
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

// ---------------------------------------------------------------- 047 canonical payment documents (slot routing)

const slotItem = (id, category, role, extra = {}) => ({ id, payment_category: category, payment_file_role: role, is_archived: false, is_folder: false, ...extra });
// Georgia Stage 02 First Instalment: a receipt slot + dedicated Payment Proof / TT Copy slots (047 template config).
const georgiaFI = [
  slotItem("fi-folder", null, null, { is_folder: true }),
  slotItem("fi-receipt", "first_instalment", "receipt"),
  slotItem("fi-proof", "first_instalment", "payment_proof"),
  slotItem("fi-tt", "first_instalment", "tt_copy"),
  slotItem("hostel-receipt", "hostel_fee", null),
];

test("047: a Payment Proof / TT Copy logged in Payments is stored on its Stage 02 slot (one canonical record)", () => {
  assert.equal(paymentFileItem(georgiaFI, "first_instalment", "payment_proof").id, "fi-proof");
  assert.equal(paymentFileItem(georgiaFI, "first_instalment", "tt_copy").id, "fi-tt");
  assert.equal(paymentFileItem(georgiaFI, "first_instalment", "receipt").id, "fi-receipt");
  assert.equal(paymentReceiptItem(georgiaFI, "first_instalment").id, "fi-receipt");
});

test("047: layouts without role slots keep the single receipt item (Russia, Georgia Stage 06, legacy)", () => {
  assert.equal(paymentFileItem(georgiaFI, "hostel_fee", "payment_proof").id, "hostel-receipt");
  const russia = [slotItem("ru-fi-receipt", "first_instalment", null)];
  for (const role of ["payment_proof", "tt_copy", "receipt", "swift_receipt"]) assert.equal(paymentFileItem(russia, "first_instalment", role).id, "ru-fi-receipt");
  assert.equal(paymentFileItem(russia, "trc_fee", "receipt"), null);
});

test("047: archived slots and folders are never upload targets", () => {
  const items = [slotItem("old-proof", "first_instalment", "payment_proof", { is_archived: true }), slotItem("fi-receipt", "first_instalment", "receipt")];
  assert.equal(paymentFileItem(items, "first_instalment", "payment_proof").id, "fi-receipt");
  assert.equal(paymentReceiptItem([slotItem("f", "first_instalment", null, { is_folder: true })], "first_instalment"), null);
});

test("047: every derived slot state has a UI label (never a re-upload prompt for an uploaded proof)", () => {
  assert.deepEqual(Object.keys(DOCUMENT_LINK_LABELS).sort(), ["awaiting_payment", "balance_due", "missing", "not_required", "uploaded"]);
  assert.equal(DOCUMENT_LINK_LABELS.uploaded, "Uploaded");
});
