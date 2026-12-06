// Node unit checks (no DB) for Payment Logs (/finance/logs): one row per ACTUAL transaction (combined payments once,
// separate payments separate, rejected never, no synthetic Pending), filters, and the .xlsx export of the filtered rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {
  EMPTY_LOG_FILTERS, activeLogFilters, buildPaymentLogs, filterPaymentLogs, logComponentsLabel, logFilterOptions, logTotals,
} from "../src/lib/payment-logs-model.ts";
import { buildPaymentLogsSheet } from "../src/lib/payment-logs-export.ts";
import { buildXlsx } from "../src/lib/finance-master-export.ts";

let seq = 0;
const rec = (student_id, category, { usd = null, inr = null, day = "2026-11-01", group = null, status = "confirmed", mode = null, method = "bank_transfer", ref = null, by = "s1", receipt = null } = {}) => ({
  id: `r${String(++seq).padStart(4, "0")}`, payment_ref: `PAY-${seq}`, student_id, category, amount_usd: usd, amount_inr: inr, exchange_rate: null,
  paid_on: day, paid_at: `${day}T06:30:00Z`, logged_at: `${day}T07:00:${String(seq % 60).padStart(2, "0")}Z`, logged_by: by,
  payment_method: method, payment_channel: null, payment_mode: mode, transaction_reference: ref, remarks: null, status,
  confirmed_at: status === "confirmed" ? `${day}T08:00:00Z` : null, confirmed_by: status === "confirmed" ? by : null,
  receipt_path: receipt, receipt_file_name: receipt ? "receipt.pdf" : null, legacy_receipt_path: null, payment_group_id: group,
});
const students = [
  { id: "a", code: "TRV-2026-0001", name: "Aarav Shah", country: "Georgia", universityId: "u1", university: "Tbilisi State Medical University", universityShort: "TSMU" },
  { id: "b", code: "TRV-2026-0002", name: "Bhavna Rao", country: "Russia", universityId: "u2", university: "Kazan Federal University", universityShort: "KFU" },
];
const staff = { s1: "Priya (Accounts)", s2: "Rahul" };
const modeOf = (r) => r.payment_mode ?? { bank_transfer: "NEFT / RTGS", upi: "UPI", wire_transfer: "Wire Transfer" }[r.payment_method] ?? r.payment_method;

const records = [
  rec("a", "admission_fee", { inr: 25000, day: "2026-01-10", method: "upi", ref: "UTR-1", receipt: "dms/a/r1.pdf" }),
  rec("a", "admission_fee", { inr: 25000, day: "2026-02-10", method: "upi", ref: "UTR-2" }),           // second payment, same student
  rec("a", "second_instalment", { usd: 3000, day: "2026-09-01", group: "g1", mode: "SWIFT", ref: "SW-9" }),
  rec("a", "documents_processing_fee", { usd: 400, day: "2026-09-01", group: "g1", mode: "SWIFT", ref: "SW-9" }),
  rec("a", "trc_fee", { usd: 200, day: "2026-09-01", group: "g1", mode: "SWIFT", ref: "SW-9" }),       // one combined payment
  rec("b", "first_instalment", { usd: 1500, inr: 1000, day: "2026-09-01", status: "logged", by: "s2" }),
  rec("b", "hostel_fee", { usd: 250, day: "2026-10-01", status: "rejected" }),                           // never shown
];
const logs = buildPaymentLogs(records, students, staff, modeOf);

test("one row per actual transaction: combined payments once, separate payments separate, rejected never", () => {
  assert.equal(logs.length, 4);
  const combined = logs.filter((l) => l.bundled);
  assert.equal(combined.length, 1);
  assert.deepEqual(combined[0].categories, ["second_instalment", "documents_processing_fee", "trc_fee"]);
  assert.equal(combined[0].usd, 3600, "combined amounts summed exactly once");
  assert.equal(logComponentsLabel(combined[0]), "Second Course Fee + Documentation Fee + TRC Fee");
  assert.equal(combined[0].reference, "SW-9", "shared reference not repeated");
  assert.equal(logs.filter((l) => l.student.id === "a" && l.categories[0] === "admission_fee").length, 2, "two admission payments = two rows");
  const ids = logs.flatMap((l) => l.components.map((c) => c.id));
  assert.equal(new Set(ids).size, ids.length, "every record in exactly one row");
  assert.equal(ids.length, 6, "all non-rejected records present");
  assert.ok(!logs.some((l) => l.categories.includes("hostel_fee")), "rejected record excluded");
  const t = logTotals(logs);
  assert.deepEqual(t, { usd: 3600 + 1500, inr: 25000 + 25000 + 1000 }, "totals = actual recorded money, nothing invented");
});

test("no synthetic rows: a student with unpaid fees but nothing logged never appears", () => {
  const withIdle = [...students, { id: "c", code: "TRV-2026-0003", name: "Idle", country: "Georgia", universityId: "u1", university: "x", universityShort: "x" }];
  assert.ok(!buildPaymentLogs(records, withIdle, staff, modeOf).some((l) => l.student.id === "c"));
  assert.deepEqual(buildPaymentLogs([], withIdle, staff, modeOf), []);
});

test("original dates, modes, references, statuses and logged-by names are preserved; newest payment first", () => {
  assert.deepEqual(logs.map((l) => l.paidOn), ["2026-09-01", "2026-09-01", "2026-02-10", "2026-01-10"]);
  const pending = logs.find((l) => l.student.id === "b");
  assert.equal(pending.status, "awaiting");
  assert.equal(pending.loggedBy, "Rahul");
  assert.equal(pending.confirmedBy, null);
  const first = logs.at(-1);
  assert.equal(first.reference, "UTR-1");
  assert.equal(first.mode, "UPI");
  assert.equal(first.status, "verified");
  assert.equal(first.loggedBy, "Priya (Accounts)");
  assert.deepEqual(first.components[0].receipt, { bucket: "student-documents", path: "dms/a/r1.pdf", name: "receipt.pdf" });
});

test("filters: search by name / TRV ID, country, university, category (any component), mode and date", () => {
  const f = (patch) => filterPaymentLogs(logs, { ...EMPTY_LOG_FILTERS, ...patch });
  assert.equal(f({}).length, 4);
  assert.equal(f({ search: "bhavna" }).length, 1);
  assert.equal(f({ search: "trv-2026-0001" }).length, 3);
  assert.equal(f({ country: "Russia" }).length, 1);
  assert.equal(f({ university: "u1" }).length, 3);
  assert.equal(f({ category: "trc_fee" }).length, 1, "combined payment matches by any component");
  assert.equal(f({ category: "admission_fee" }).length, 2);
  assert.equal(f({ mode: "SWIFT" }).length, 1);
  assert.equal(f({ date: "2026-09-01" }).length, 2);
  assert.equal(f({ date: "2026-09-01", country: "Georgia" }).length, 1);
  assert.equal(activeLogFilters({ ...EMPTY_LOG_FILTERS, country: "Georgia", search: "  " }), 1);
  const opts = logFilterOptions(logs, "Georgia");
  assert.deepEqual(opts.countries.map(([v]) => v), ["Georgia", "Russia"]);
  assert.deepEqual(opts.universities.map(([v]) => v), ["u1"]);
  assert.ok(!opts.categories.some(([v]) => v === "hostel_fee"), "options only from actual rows");
});

test("Excel export: exactly the filtered rows, typed cells, DD/MM/YYYY dates and a SUM total row", async () => {
  const rows = filterPaymentLogs(logs, { ...EMPTY_LOG_FILTERS, country: "Georgia" });
  const sheet = buildPaymentLogsSheet(rows, "Filters — Country: Georgia");
  assert.equal(sheet.rows.length, 3);
  assert.deepEqual(sheet.columns.map((c) => c.header), ["Student Name", "TRV ID", "Country", "University", "Payment Category / Component",
    "Amount USD", "Amount INR", "Payment Date", "Payment Mode", "Transaction Reference", "Payment Status", "Logged By"]);
  assert.deepEqual(sheet.totals, { usd: 3600, inr: 50000 });

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await buildXlsx(sheet));
  const ws = wb.getWorksheet("Payment Logs");
  assert.equal(ws.getCell("A1").value, "Finance — Payment Logs");
  // Header on row 4, body rows 5–7, total row 8.
  assert.equal(ws.getCell("A4").value, "Student Name");
  const body = [5, 6, 7].map((r) => ws.getRow(r));
  assert.deepEqual(body.map((r) => r.getCell(5).value), ["Second Course Fee + Documentation Fee + TRC Fee", "Admission Fee", "Admission Fee"]);
  assert.equal(body[0].getCell(6).value, 3600);
  assert.equal(body[0].getCell(7).value, null, "no INR on a USD-only transfer: blank, not 0");
  assert.equal(body[1].getCell(7).value, 25000);
  assert.equal(body[1].getCell(8).numFmt, "dd/mm/yyyy");
  assert.equal(body[1].getCell(8).value.toISOString().slice(0, 10), "2026-02-10", "original payment day, never shifted");
  assert.equal(body[1].getCell(11).value, "Verified");
  assert.equal(body[1].getCell(12).value, "Priya (Accounts)");
  const total = ws.getRow(8);
  assert.equal(total.getCell(1).value, "Total");
  assert.deepEqual(total.getCell(6).value, { formula: "SUM(F5:F7)", result: 3600 });
  assert.deepEqual(total.getCell(7).value, { formula: "SUM(G5:G7)", result: 50000 });
});
