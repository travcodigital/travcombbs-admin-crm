// Node unit checks (no DB) for Visa Management's configuration-driven readiness counter (047: Georgia 9 · Russia 3) and the 046 Departure engine:
// normalisation + itinerary signature (parity with fn_flight_itinerary_build, see supabase/tests 046), grouping into
// Departure 1…n / ungrouped / needsReview, and the per-departure coordinator .xlsx.
import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { pendingVisaDocs, resolveVisaReadiness, visaDocsDisplay } from "../src/lib/visa-readiness.ts";
import {
  buildItinerary, carrierOf, groupDepartures, itinerarySignature, missingFieldLabel, normalizeAirport, normalizeDate, normalizeFlightNumber, normalizeTime,
} from "../src/lib/departures-model.ts";
import { buildDepartureXlsx, departureExportFileName, DEPARTURE_EXPORT_COLUMNS } from "../src/lib/departures-export.ts";

// ---------------------------------------------------------------- Visa readiness (047: requirements from the template)
// The requirement rows mirror v_student_visa_requirements for each layout (seeded by migration 047).
const GEORGIA = [["STUDENT_PASSPORT", "Student Passport"], ["CLASS_12_LEAVING_CERTIFICATE", "12th Leaving Certificate"], ["EQE_DOCUMENT", "EQE"],
  ["MINISTRY_DECREE", "Ministry Decree"], ["RECTOR", "Rector Decree"], ["INVITATION_LETTER", "Invitation Letter"], ["INSURANCE", "Insurance"],
  ["HOSTEL", "Hostel"], ["BANK_STATEMENT", "Bank Statement"]];
const RUSSIA = [["ADMISSION_LETTER", "Admission Letter"], ["INVITATION_LETTER", "Invitation Letter"], ["HIV_TEST", "HIV Report"]];
const reqs = (list) => list.map(([code, label], i) => ({ code, label, readiness_order: i + 1 }));
const GEORGIA_REQS = reqs(GEORGIA), RUSSIA_REQS = reqs(RUSSIA);
const GEORGIAN_ONLY = ["EQE", "Ministry Decree", "Rector Decree", "Insurance", "Hostel", "Bank Statement"];
// Template ids per layout (codes resolved through dms_item_templates, as in the loader).
const templateCodes = Object.fromEntries([
  ...GEORGIA.map(([c]) => [`tpl-ge-${c}`, c]),
  ...[...RUSSIA, ["STUDENT_PASSPORT"], ["CLASS_12_LEAVING_CERTIFICATE"], ["HOSTEL_RECEIPT"]].map(([c]) => [`tpl-ru-${c}`, c]),
  ["tpl-ge-EQE_APPLICATION", "EQE_APPLICATION"], ["tpl-ge-TT_COPY_BANK_STATEMENT", "TT_COPY_BANK_STATEMENT"],
]);
const item = (code, layout = "ge", extra = {}) => ({
  id: `item-${layout}-${code}${extra.suffix ?? ""}`, student_id: "s1", template_item_id: `tpl-${layout}-${code}`, step_code: null,
  is_archived: false, is_folder: false, status: "pending", ...extra,
});
const file = (itemId, extra = {}) => ({ dms_item_id: itemId, is_current: true, file_size: 2048, payment_id: null, ...extra });
const georgiaItems = () => GEORGIA.map(([c]) => item(c));
const russiaItems = () => [...RUSSIA.map(([c]) => item(c, "ru")), item("STUDENT_PASSPORT", "ru"), item("HOSTEL_RECEIPT", "ru")];

test("readiness: the module holds no document list (requirements come from the template)", async () => {
  const mod = await import("../src/lib/visa-readiness.ts");
  assert.equal(mod.VISA_READINESS_DOCS, undefined);
  assert.equal(mod.VISA_READINESS_CODES, undefined);
});

test("readiness: Georgia counts 0/9 → 9/9 and is ready only at 9/9", () => {
  const items = georgiaItems();
  for (let n = 0; n <= 9; n++) {
    const r = resolveVisaReadiness({ requirements: GEORGIA_REQS, items, files: items.slice(0, n).map((i) => file(i.id)), templateCodes });
    assert.equal(r.requiredCount, 9); assert.equal(r.uploadedCount, n); assert.equal(r.isReady, n === 9); assert.equal(r.workflowConfigWarning, null);
    assert.equal(r.uploadedDocs.length + r.missingDocs.length, 9);
  }
  const four = resolveVisaReadiness({ requirements: GEORGIA_REQS, items, files: items.slice(0, 4).map((i) => file(i.id)), templateCodes });
  assert.deepEqual(four.missingDocs, ["Rector Decree", "Invitation Letter", "Insurance", "Hostel", "Bank Statement"]);
  assert.deepEqual(four.docs.map((d) => d.label), GEORGIA.map(([, l]) => l));
});

test("readiness: Russia counts 0/3 → 3/3 with zero Georgian documents or warnings", () => {
  const items = russiaItems();
  const docs = items.filter((i) => RUSSIA.some(([c]) => i.template_item_id === `tpl-ru-${c}`));
  for (let n = 0; n <= 3; n++) {
    // Passport / Hostel Receipt uploads are not Russia visa requirements and never count.
    const r = resolveVisaReadiness({ requirements: RUSSIA_REQS, items, templateCodes,
      files: [...docs.slice(0, n).map((i) => file(i.id)), file("item-ru-STUDENT_PASSPORT"), file("item-ru-HOSTEL_RECEIPT")] });
    assert.equal(r.requiredCount, 3); assert.equal(r.uploadedCount, n); assert.equal(r.isReady, n === 3);
    assert.equal(r.workflowConfigWarning, null);
    assert.ok([...r.docs.map((d) => d.label), ...r.missingDocs].every((l) => !GEORGIAN_ONLY.includes(l)));
  }
  assert.deepEqual(resolveVisaReadiness({ requirements: RUSSIA_REQS, items, files: [], templateCodes }).missingDocs, ["Admission Letter", "Invitation Letter", "HIV Report"]);
});

test("readiness: replaced / multiple versions never double-count", () => {
  const items = georgiaItems();
  const passport = items[0].id;
  const files = [file(passport, { is_current: false }), file(passport), file(passport, { file_kind: "apostille" }), file(passport)];
  assert.equal(resolveVisaReadiness({ requirements: GEORGIA_REQS, items, files, templateCodes }).uploadedCount, 1);
  // Two live items for the same code (e.g. a re-provisioned checklist) and a duplicated requirement still count once.
  const dup = resolveVisaReadiness({ requirements: [...GEORGIA_REQS, GEORGIA_REQS[0]], items: [...items, item("STUDENT_PASSPORT", "ge", { suffix: "-2" })],
    files: [file(passport), file(`${passport}-2`)], templateCodes });
  assert.equal(dup.uploadedCount, 1); assert.equal(dup.requiredCount, 9);
});

test("readiness: ignores missing, replaced-only, empty, apostille-only, payment, archived, N/A and unrelated uploads", () => {
  const items = [...georgiaItems(), item("EQE_APPLICATION"), item("TT_COPY_BANK_STATEMENT")];
  const r = resolveVisaReadiness({ requirements: GEORGIA_REQS, items, templateCodes, files: [
    file("item-ge-STUDENT_PASSPORT", { is_current: false }),        // only a replaced version
    file("item-ge-CLASS_12_LEAVING_CERTIFICATE", { file_size: 0 }), // empty / failed upload
    file("item-ge-INSURANCE", { file_kind: "apostille" }),          // an apostille is not the document
    file("item-ge-BANK_STATEMENT", { payment_id: "pay-1" }),        // a payment receipt, not the document
    file("item-ge-EQE_APPLICATION"),                                // EQE Application ≠ EQE Document
    file("item-ge-TT_COPY_BANK_STATEMENT"),                         // TT copy ≠ Bank Statement
    file("item-unknown"),                                           // unrelated upload
  ] });
  assert.equal(r.uploadedCount, 0);
  assert.ok(r.docs.every((d) => d.state === "missing"));
});

test("readiness: a required document absent / N/A / archived in the workflow is never counted and raises the config warning", () => {
  // Russia checklist missing its HIV Test item: 2/3 at best, flagged, never ready.
  const ru = russiaItems().filter((i) => i.template_item_id !== "tpl-ru-HIV_TEST");
  const r = resolveVisaReadiness({ requirements: RUSSIA_REQS, items: ru, files: ru.map((i) => file(i.id)), templateCodes });
  assert.equal(r.uploadedCount, 2); assert.equal(r.isReady, false);
  assert.deepEqual(r.workflowConfigWarning, { missing: ["HIV Report"], noRequirements: false });

  // Georgia with EQE archived and Insurance Not Applicable, both holding files: never counted.
  const ge = georgiaItems().map((i) => i.template_item_id === "tpl-ge-EQE_DOCUMENT" ? { ...i, is_archived: true }
    : i.template_item_id === "tpl-ge-INSURANCE" ? { ...i, status: "not_applicable" } : i);
  const g = resolveVisaReadiness({ requirements: GEORGIA_REQS, items: ge, files: ge.map((i) => file(i.id)), templateCodes });
  assert.equal(g.uploadedCount, 7); assert.equal(g.isReady, false);
  assert.deepEqual(g.workflowConfigWarning?.missing, ["EQE", "Insurance"]);

  // A layout with no configured requirement (legacy checklist): 0/0, never a fake "ready".
  const legacy = resolveVisaReadiness({ requirements: [], items: [{ ...item("X"), template_item_id: null }], files: [file("item-ge-X")], templateCodes });
  assert.equal(legacy.requiredCount, 0); assert.equal(legacy.isReady, false);
  assert.deepEqual(legacy.workflowConfigWarning, { missing: [], noRequirements: true });
});

test("readiness: step_code is honoured when the template id is unknown", () => {
  const r = resolveVisaReadiness({ requirements: GEORGIA_REQS, items: [{ ...item("RECTOR"), template_item_id: null, step_code: "RECTOR" }], files: [file("item-ge-RECTOR")], templateCodes: {} });
  assert.equal(r.docs.find((d) => d.key === "RECTOR").state, "uploaded");
});

// ---------------------------------------------------------------- Normalisation (parity with SQL)
// ---------------------------------------------------------------- X/N display (Visa Management cell, tooltip, side panel)
test("display: Georgia renders 0/9 … 9/9 with the Ready badge only at 9/9", () => {
  const items = georgiaItems();
  for (let n = 0; n <= 9; n++) {
    const v = visaDocsDisplay(resolveVisaReadiness({ requirements: GEORGIA_REQS, items, files: items.slice(0, n).map((i) => file(i.id)), templateCodes }));
    assert.equal(v.counter, `${n}/9`);
    assert.equal(v.showReadyBadge, n === 9);
    assert.equal(v.tone, n === 9 ? "ready" : n === 0 ? "empty" : "partial");
    assert.equal(v.checklist.length, 9);
    assert.equal(v.warning, null);
    assert.match(v.ariaLabel, new RegExp(`^${n} of 9 visa documents uploaded`));
  }
});

test("display: Russia renders 0/3 … 3/3 and its tooltip lists only Admission Letter, Invitation Letter, HIV Report", () => {
  const items = russiaItems();
  const docs = items.filter((i) => RUSSIA.some(([c]) => i.template_item_id === `tpl-ru-${c}`));
  for (let n = 0; n <= 3; n++) {
    const r = resolveVisaReadiness({ requirements: RUSSIA_REQS, items, files: docs.slice(0, n).map((i) => file(i.id)), templateCodes });
    const v = visaDocsDisplay(r);
    assert.equal(v.counter, `${n}/3`);
    assert.equal(v.showReadyBadge, n === 3);
    assert.deepEqual(v.checklist.map((d) => d.label), ["Admission Letter", "Invitation Letter", "HIV Report"]);
    assert.equal(v.warning, null, "no Georgian-document warning for a Russian student");
    for (const g of GEORGIAN_ONLY) assert.ok(!pendingVisaDocs(r).includes(g), `Russia never pends ${g}`);
    assert.equal(pendingVisaDocs(r).length, 3 - n, "pending-docs filter = the same checklist");
  }
});

test("display: any future layout renders its own N; no requirements reads 0/0, never Ready", () => {
  const reqs5 = reqs([["A", "Doc A"], ["B", "Doc B"], ["C", "Doc C"], ["D", "Doc D"], ["E", "Doc E"]]);
  const codes = Object.fromEntries(["A", "B", "C", "D", "E"].map((c) => [`tpl-x-${c}`, c]));
  const items = ["A", "B", "C", "D", "E"].map((c) => item(c, "x"));
  const v = visaDocsDisplay(resolveVisaReadiness({ requirements: reqs5, items, files: items.slice(0, 2).map((i) => file(i.id)), templateCodes: codes }));
  assert.equal(v.counter, "2/5");
  assert.equal(v.tone, "partial");
  const none = visaDocsDisplay(resolveVisaReadiness({ requirements: [], items: [], files: [], templateCodes: {} }));
  assert.equal(none.counter, "0/0");
  assert.equal(none.showReadyBadge, false);
  assert.match(none.warning, /No visa documents are configured/);
  assert.equal(none.ariaLabel, "No visa documents configured for this workflow");
});

test("display: a requirement missing from the workflow is flagged in the tooltip, never counted", () => {
  const ru = russiaItems().filter((i) => i.template_item_id !== "tpl-ru-HIV_TEST");
  const r = resolveVisaReadiness({ requirements: RUSSIA_REQS, items: ru, files: ru.map((i) => file(i.id)), templateCodes });
  const v = visaDocsDisplay(r);
  assert.equal(v.counter, "2/3");
  assert.equal(v.showReadyBadge, false);
  assert.deepEqual(v.checklist.map((d) => d.stateLabel), ["uploaded", "uploaded", "not in this workflow"]);
  assert.match(v.warning, /HIV Report/);
  assert.deepEqual(pendingVisaDocs(r), ["HIV Report"]);
});

test("normalise: flight numbers, airports, dates and times", () => {
  for (const v of ["ai 123", "AI-123", "AI0123", " ai 0123 "]) assert.equal(normalizeFlightNumber(v), "AI123");
  assert.equal(normalizeFlightNumber("6E 0201"), "6E201");
  assert.equal(normalizeFlightNumber("G9-463"), "G9463");
  assert.equal(normalizeFlightNumber("IGO123"), "IGO123");
  assert.equal(normalizeFlightNumber("Air India"), null);
  assert.equal(carrierOf("G9463"), "G9");
  assert.equal(normalizeAirport(" del "), "DEL");
  assert.equal(normalizeAirport("Delhi"), null);
  assert.equal(normalizeDate("10/02/2027"), "2027-02-10");
  assert.equal(normalizeDate("2027-02-10"), "2027-02-10");
  assert.equal(normalizeDate("2027-02-31"), null);
  assert.equal(normalizeTime("10:30 AM"), "10:30");
  assert.equal(normalizeTime("10:30"), "10:30");
  assert.equal(normalizeTime("12:05 AM"), "00:05");
  assert.equal(normalizeTime("12:05 pm"), "12:05");
  assert.equal(normalizeTime("2:05 pm"), "14:05");
  assert.equal(normalizeTime("0415"), "04:15");
  assert.equal(normalizeTime("23:30:00"), "23:30");
  assert.equal(normalizeTime("25:00"), null);
});

test("signature: every leg in order, identical to fn_flight_itinerary_build", () => {
  const b = buildItinerary([
    { flight_number: "ai 0123", origin_airport: " del ", destination_airport: "dxb", departure_date: "10/02/2027", departure_time: "10:30 AM" },
    { flight_number: "FZ-721", origin_airport: "DXB", destination_airport: "TBS", departure_date: "2027-02-10", departure_time: "2:05 pm" },
  ]);
  assert.equal(b.signature, "AI123/DEL-DXB/2027-02-10/10:30|FZ721/DXB-TBS/2027-02-10/14:05");
  assert.deepEqual(b.legs.map((l) => l.leg_index), [1, 2]);
  assert.equal(b.legs[0].carrier_code, "AI");
  // 10:30 AM and 10:30 match; a late-night time never shifts to another day.
  assert.equal(itinerarySignature([{ flight_number: "AI123", origin_airport: "DEL", destination_airport: "TBS", departure_date: "2027-02-10", departure_time: "10:30 AM" }]),
    itinerarySignature([{ flight_number: "AI 123", origin_airport: "del", destination_airport: "tbs", departure_date: "10/02/2027", departure_time: "10:30" }]));
  assert.equal(itinerarySignature([{ flight_number: "AI1", origin_airport: "DEL", destination_airport: "TBS", departure_date: "2027-02-10", departure_time: "11:45 PM" }]),
    "AI1/DEL-TBS/2027-02-10/23:45");
});

test("signature: any missing required field → null + exact missing fields", () => {
  const b = buildItinerary([{ flight_number: "AI123", origin_airport: "DEL", destination_airport: "DXB", departure_date: "2027-02-10" }]);
  assert.equal(b.signature, null);
  assert.deepEqual(b.missing, ["leg1.departure_time"]);
  const two = buildItinerary([
    { flight_number: "AI123", origin_airport: "DEL", destination_airport: "DXB", departure_date: "2027-02-10", departure_time: "04:15" },
    { flight_number: "??", origin_airport: "DXB", departure_date: "2027-02-10", departure_time: "09:00" },
  ]);
  assert.deepEqual(two.missing, ["leg2.flight_number", "leg2.destination_airport"]);
  assert.deepEqual(buildItinerary([]).missing, ["legs"]);
  assert.deepEqual(buildItinerary([{}, { terminal: " " }]).missing, ["legs"], "empty legs are dropped");
  assert.equal(missingFieldLabel("leg2.departure_time", 2), "Leg 2 · Departure time");
  assert.equal(missingFieldLabel("leg1.flight_number"), "Flight number");
});

// ---------------------------------------------------------------- Grouping
let seq = 0;
const student = (name, extra = {}) => ({ id: `stu-${name}`, name, code: `TRV-2026-${String(++seq).padStart(4, "0")}`, phone: "+91 90000 00000",
  alternatePhone: null, fatherPhone: "+91 91111 11111", motherPhone: null, passportNumber: `P${seq}234567`, nationality: "Indian",
  university: "SEU", country: "Georgia", countryCode: "GE", ...extra });
const itin = (s, legs, extra = {}) => ({ student: s, itinerary: { id: `it-${s.id}-${extra.version ?? 1}`, student_id: s.id, document_id: null, version: 1,
  is_current: true, legs, itinerary_signature: null, extraction_source: "ocr", ocr_status: "complete", missing_fields: [], verified_by: null, verified_at: null,
  created_by: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", primary_flight_number: null, origin_airport: null,
  destination_airport: null, final_destination_airport: null, departure_date: null, departure_time: null, departure_tz: null, terminal: null, ...extra } });
const leg = (flight, o, d, date, time, terminal = null) => ({ flight_number: flight, origin_airport: o, destination_airport: d, departure_date: date, departure_time: time, terminal });
const DEL_TBS = [leg("AI 123", "DEL", "TBS", "2027-02-10", "04:15", "T3")];
const DEL_DXB_TBS = [leg("FZ446", "DEL", "DXB", "2027-02-10", "04:15"), leg("FZ721", "DXB", "TBS", "2027-02-10", "09:00")];
const BOM_DXB_TBS = [leg("EK501", "BOM", "DXB", "2027-02-10", "01:00"), leg("FZ721", "DXB", "TBS", "2027-02-10", "09:00")];

test("grouping: 2+ matching students form Departure groups in chronological order", () => {
  const [a, b, c, d, e] = ["Asha", "Bala", "Chitra", "Dev", "Esha"].map((n) => student(n));
  const board = groupDepartures([
    itin(a, DEL_DXB_TBS), itin(b, DEL_TBS), itin(c, [leg("ai-0123", "del", "tbs", "10/02/2027", "4:15 AM", "T3")]), itin(d, DEL_DXB_TBS),
    itin(e, [leg("G9 463", "GOI", "SHJ", "2027-02-09", "23:30")]),
  ]);
  assert.equal(board.groups.length, 2);
  // Same date + time: ordered by signature for determinism; names sorted inside a group.
  assert.deepEqual(board.groups.map((g) => g.name), ["Departure 1", "Departure 2"]);
  assert.deepEqual(board.groups.map((g) => g.members.map((m) => m.student.name)), [["Bala", "Chitra"], ["Asha", "Dev"]]);
  assert.deepEqual(board.groups[1].flights, ["FZ446", "FZ721"]);
  assert.equal(board.groups[1].finalDestination, "TBS");
  assert.equal(board.groups[0].terminal, "T3");
  assert.deepEqual(board.ungrouped.map((x) => x.student.name), ["Esha"], "exactly 1 student with complete details stays ungrouped");
  assert.equal(board.needsReview.length, 0);
});

test("grouping: earlier departures are numbered first", () => {
  const [a, b, c, d] = ["A", "B", "C", "D"].map((n) => student(n));
  const late = [leg("AI1", "DEL", "TBS", "2027-03-01", "08:00")];
  const early = [leg("AI2", "DEL", "TBS", "2027-02-01", "23:00")];
  const board = groupDepartures([itin(a, late), itin(b, early), itin(c, late), itin(d, early)]);
  assert.deepEqual(board.groups.map((g) => [g.name, g.departureDate, g.flights[0]]), [["Departure 1", "2027-02-01", "AI2"], ["Departure 2", "2027-03-01", "AI1"]]);
});

test("grouping: students sharing only one connecting leg are NOT grouped", () => {
  const [a, b] = [student("Mira"), student("Nina")];
  const board = groupDepartures([itin(a, DEL_DXB_TBS), itin(b, BOM_DXB_TBS)]);
  assert.equal(board.groups.length, 0);
  assert.equal(board.ungrouped.length, 2);
});

test("grouping: incomplete OCR goes to needsReview, never into a group", () => {
  const [a, b, c] = [student("Omar"), student("Pia"), student("Ravi")];
  const board = groupDepartures([itin(a, DEL_TBS), itin(b, [leg("AI123", "DEL", "TBS", "2027-02-10", null)], { ocr_status: "needs_review" }), itin(c, [])]);
  assert.equal(board.groups.length, 0);
  assert.deepEqual(board.ungrouped.map((x) => x.student.name), ["Omar"]);
  assert.deepEqual(board.needsReview.map((x) => [x.student.name, x.missing]), [["Pia", ["leg1.departure_time"]], ["Ravi", ["legs"]]]);
});

test("grouping: an OCR correction moves a student into / out of a group immediately", () => {
  const [a, b] = [student("Sana"), student("Tara")];
  const before = groupDepartures([itin(a, DEL_TBS), itin(b, [leg("AI123", "DEL", "TBS", "2027-02-10", null)])]);
  assert.equal(before.groups.length, 0);
  assert.equal(before.needsReview.length, 1);
  // Correction = a new current version (v2) with the time filled in.
  const corrected = groupDepartures([itin(a, DEL_TBS), itin(b, [leg("AI123", "DEL", "TBS", "2027-02-10", "4:15 am")], { version: 2, extraction_source: "ocr_corrected" })]);
  assert.equal(corrected.groups.length, 1);
  assert.deepEqual(corrected.groups[0].members.map((m) => m.student.name), ["Sana", "Tara"]);
  // A later correction to a different flight takes Tara out again; Sana falls back to ungrouped.
  const moved = groupDepartures([itin(a, DEL_TBS), itin(b, [leg("AI125", "DEL", "TBS", "2027-02-10", "04:15")], { version: 3 })]);
  assert.equal(moved.groups.length, 0);
  assert.equal(moved.ungrouped.length, 2);
});

test("grouping: a student never appears twice (history and duplicates collapse to the newest current version)", () => {
  const [a, b] = [student("Uma"), student("Vik")];
  const board = groupDepartures([
    itin(a, DEL_TBS, { version: 1, is_current: false }), itin(a, DEL_TBS, { version: 2 }), itin(a, DEL_TBS, { version: 2 }),
    itin(b, DEL_TBS), itin(b, DEL_DXB_TBS, { version: 1, is_current: false }),
  ]);
  assert.equal(board.groups.length, 1);
  assert.deepEqual(board.groups[0].members.map((m) => m.student.id), ["stu-Uma", "stu-Vik"]);
  const all = [...board.groups.flatMap((g) => g.members), ...board.ungrouped, ...board.needsReview].map((m) => m.student.id);
  assert.equal(new Set(all).size, all.length);
});

// ---------------------------------------------------------------- Excel
test("export: one Departure group → coordinator workbook (summary block + student table)", async () => {
  const [a, b] = [student("Zara", { alternatePhone: "+91 92222 22222" }), student("Yash")];
  const board = groupDepartures([itin(a, DEL_DXB_TBS), itin(b, DEL_DXB_TBS)]);
  const group = board.groups[0];
  assert.equal(departureExportFileName(group), "Departure_1_FZ446-FZ721_10-02-2027.xlsx");

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await buildDepartureXlsx(group));
  const ws = wb.getWorksheet("Departure 1");
  assert.ok(ws, "sheet named after the group");
  const summary = Object.fromEntries([3, 4, 5, 6, 7, 8, 9, 10].map((r) => [ws.getCell(r, 1).value, ws.getCell(r, 3).value]));
  assert.equal(summary["Departure Group"], "Departure 1");
  assert.match(summary["Flight Number(s)"], /^FZ446 → FZ721/);
  assert.match(summary["Flight Number(s)"], /DXB → TBS · 10\/02\/2027 09:00/);
  assert.equal(summary["Departure Date"], "10/02/2027");
  assert.equal(summary["Departure Time"], "04:15 (local)");
  assert.equal(summary["Origin Airport"], "DEL");
  assert.equal(summary["Destination Airport"], "TBS (via DXB)");
  assert.equal(summary["Terminal"], "—");
  assert.equal(summary["Total Students"], "2");

  const headers = DEPARTURE_EXPORT_COLUMNS.map((_, i) => ws.getCell(12, i + 1).value);
  for (const h of ["#", "Student Name", "TRV ID", "Contact Number", "Passport Number", "Nationality", "University", "Destination", "Flight Number", "Departure Date", "Departure Time", "Terminal"]) {
    assert.ok(headers.includes(h), `column ${h}`);
  }
  const col = (h) => headers.indexOf(h) + 1;
  assert.deepEqual([13, 14].map((r) => ws.getCell(r, col("Student Name")).value), ["Yash", "Zara"]);
  assert.equal(ws.getCell(13, col("#")).value, 1);
  assert.equal(ws.getCell(14, col("Alternative Number")).value, "+91 92222 22222");
  assert.equal(ws.getCell(13, col("Flight Number")).value, "FZ446 → FZ721");
  assert.equal(ws.getCell(13, col("Departure Date")).numFmt, "dd/mm/yyyy");
  assert.equal(ws.getCell(13, col("Departure Date")).value.toISOString().slice(0, 10), "2027-02-10", "calendar day never shifted");
  assert.equal(ws.getCell(13, col("Departure Time")).value, "04:15");
  assert.equal(ws.getCell(15, col("Student Name")).value, null, "exactly the group's students");
});
