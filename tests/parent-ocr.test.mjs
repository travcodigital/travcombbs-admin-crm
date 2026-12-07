// Node unit checks for 049 parent identity OCR (src/lib/parent-ocr-model.ts + the Affidavit Generator registry):
// Mother / Father × Aadhaar / PAN / own Passport mapping with zero cross-contamination, Name Divergence source separation,
// the tiered resolver (verified OCR → unreviewed high-confidence OCR → saved → CRM → blank), replacement protection,
// confidence / sanity rules, masking, immutability of generated affidavits and the log hygiene of the server reader.
// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  CONFIDENCE_HIGH, OCR_PERSON_DETAIL_KEYS, PARENT_DOC_EXPECTED, PARENT_DOC_FIELDS, PARENT_FIELD_TARGET, checkParentField, confidenceBand,
  currentParentSlots, maskSensitiveId, normaliseParentRead, parentOcrValues, resolveParentDetails, reviewOf, verhoeffCheckDigit, verhoeffValid,
  checkParentReview, parentFieldCue, parentInlineId, parentOcrChip, parentReviewDraft, parentSlot, parentVerifiedPayload,
} from "../src/lib/parent-ocr-model.ts";
import {
  STUDENT_PASSPORT_PARENT_FIELDS, identityDocFields, identityReviewLabel, ocrPersonDetailKeys, parentDocTitle,
} from "../src/lib/parent-ocr-model.ts";
import {
  AFFIDAVIT_TEMPLATES, PERSON_DETAIL_KEYS, personProfilesFrom, personValue, resolveAffidavitFields, validateAffidavitValues,
} from "../src/lib/affidavits/registry.ts";

const TODAY = "2026-12-07";
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const T = Object.fromEntries(AFFIDAVIT_TEMPLATES.map((t) => [t.slug, t]));
const aadhaar = (base11) => base11 + verhoeffCheckDigit(base11);
const FATHER_AADHAAR = aadhaar("23456789012");
const MOTHER_AADHAAR = aadhaar("34567890123");

const STUDENT = { id: S1, full_name: "Prags Naik", gender: "female", date_of_birth: "2008-04-12", nationality: "Indian", passport_number: "Z1234567",
  address: "H.No. 12, Panaji, Goa", course: "MBBS", father_name: "Ramesh Naik (CRM)", mother_name: "Sunita Naik (CRM)", aadhaar_number: null,
  father_passport_no: "CRM00001", mother_passport_no: null };

let seq = 0;
/** One stored extraction row (as the database returns it). */
function row(role, doc, fields, opts = {}) {
  const keys = identityDocFields(doc, role);
  const extracted = Object.fromEntries(keys.map((k) => [k, fields[k] ?? null]));
  const confidence = Object.fromEntries(keys.map((k) => [k, opts.confidence?.[k] ?? (extracted[k] ? "high" : "missing")]));
  const verified = opts.verified ? Object.fromEntries(keys.map((k) => [k, opts.verified[k] ?? null])) : null;
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`, student_id: opts.student ?? S1, person_role: role, document_type: doc,
    dms_file_id: `10000000-0000-4000-8000-${String(seq).padStart(12, "0")}`, status: opts.status ?? (verified ? "verified" : "extracted"),
    extracted_fields: extracted, field_confidence: confidence, low_confidence_fields: [], missing_fields: [], verified_fields: verified,
    is_latest: opts.latest ?? true, is_active_verified: opts.active ?? !!verified, verified_by: verified ? "u" : null, verified_at: verified ? "2026-12-01T00:00:00Z" : null,
    error_code: null, extracted_at: "2026-12-01T00:00:00Z", created_at: `2026-12-0${Math.min(seq, 9)}T00:00:00Z`, updated_at: "2026-12-01T00:00:00Z",
  };
}

/** All six documents, every one with its own distinct spelling. */
const SIX = [
  row("father", "aadhaar", { aadhaar_name: "Ramesh Krishna Naik", aadhaar_number: FATHER_AADHAAR, dob: "1975-06-14", address: "Margao, Goa" }),
  row("father", "pan", { pan_name: "RAMESH K NAIK", pan_number: "ABCPN1234K" }),
  row("father", "passport", { passport_holder_name: "RAMESH KRISHNA NAIK", passport_number: "N1234567", nationality: "INDIAN", dob: "1975-06-15",
    passport_issue_date: "2018-04-02", passport_expiry_date: "2028-04-01", passport_authority: "PANAJI", passport_address: "H No 12, Margao" }),
  row("mother", "aadhaar", { aadhaar_name: "Sunita Shetty Naik", aadhaar_number: MOTHER_AADHAAR }),
  row("mother", "pan", { pan_name: "SUNITA R NAIK", pan_number: "BCDPN2345L" }),
  row("mother", "passport", { passport_holder_name: "SUNITA NAIK", passport_number: "M7654321", nationality: "INDIAN", dob: "1978-02-14",
    passport_issue_date: "2019-05-10", passport_expiry_date: "2029-05-09", passport_authority: "MUMBAI" }),
];

// ------------------------------------------------------------------------------------------------ parity with 049
test("field lists match fn_parent_ocr_keys in migration 049 exactly", () => {
  const sql = fs.readFileSync(new URL("../supabase/migrations/049_parent_identity_ocr.sql", import.meta.url), "utf8");
  const body = sql.slice(sql.indexOf("function public.fn_parent_ocr_keys"), sql.indexOf("$$;", sql.indexOf("function public.fn_parent_ocr_keys")));
  const arrays = [...body.matchAll(/array\[([^\]]+)\]/g)].map((m) => m[1].split(",").map((s) => s.trim().replace(/'/g, "")));
  // aadhaar expected, aadhaar all, pan, passport expected, passport all
  assert.deepEqual(arrays, [PARENT_DOC_EXPECTED.aadhaar, PARENT_DOC_FIELDS.aadhaar, PARENT_DOC_FIELDS.pan, PARENT_DOC_EXPECTED.passport, PARENT_DOC_FIELDS.passport]
    .map((a) => [...a]));
  assert.deepEqual([...PARENT_DOC_EXPECTED.pan], [...PARENT_DOC_FIELDS.pan]);
});

test("the six DMS codes 049 tags are the existing Document Collection items (no duplicates added)", () => {
  const sql = fs.readFileSync(new URL("../supabase/migrations/049_parent_identity_ocr.sql", import.meta.url), "utf8");
  const tags = [...sql.matchAll(/\('((?:MOTHER|FATHER)_[A-Z_]+)','(?:[^']|'')+','(mother|father)','(aadhaar|pan|passport)'\)/g)].map((m) => `${m[1]}=${m[2]}/${m[3]}`);
  assert.deepEqual(tags, ["MOTHER_AADHAAR_CARD=mother/aadhaar", "MOTHER_PAN_CARD=mother/pan", "MOTHER_PASSPORT=mother/passport",
    "FATHER_AADHAAR_CARD=father/aadhaar", "FATHER_PAN_CARD=father/pan", "FATHER_PASSPORT=father/passport"]);
  for (const m of ["031_georgia_workflow_rebuild.sql", "032_georgia_eqe_fix_and_russia_workflow.sql"]) {
    const seed = fs.readFileSync(new URL(`../supabase/migrations/${m}`, import.meta.url), "utf8");
    for (const t of tags) assert.ok(seed.includes(`('${t.split("=")[0]}',1,'DOCUMENT_COLLECTION'`), `${t} seeded in ${m}`);
  }
  assert.doesNotMatch(sql, /insert into public\.dms_item_templates/i, "049 adds no checklist template");
  // The only student item insert is the provisioning snapshot (dms_provision), which runs for NEW students only.
  assert.equal([...sql.matchAll(/insert into public\.student_dms_items/gi)].length, 1);
  assert.ok(sql.indexOf("insert into public.student_dms_items") > sql.indexOf("function public.dms_provision"));
});

// ------------------------------------------------------------------------------------------------ sanity + confidence
test("Aadhaar: 12 digits with a valid Verhoeff check digit; masked, short or mistyped numbers are dropped", () => {
  assert.ok(verhoeffValid(FATHER_AADHAAR));
  assert.ok(!verhoeffValid(FATHER_AADHAAR.slice(0, 11) + String((Number(FATHER_AADHAAR[11]) + 1) % 10)));
  assert.deepEqual(checkParentField("aadhaar_number", `${FATHER_AADHAAR.slice(0, 4)} ${FATHER_AADHAAR.slice(4, 8)} ${FATHER_AADHAAR.slice(8)}`, TODAY), { value: FATHER_AADHAAR, cap: "high" });
  for (const bad of ["XXXX XXXX 1234", "1234 5678", "0234567890123", aadhaar("13456789012"), FATHER_AADHAAR.slice(0, 11) + String((Number(FATHER_AADHAAR[11]) + 3) % 10)]) {
    assert.equal(checkParentField("aadhaar_number", bad, TODAY).value, null, bad);
  }
  assert.deepEqual(checkParentField("dob", "1975", TODAY), { value: null, cap: "missing" }, "Year of Birth only is not a date of birth");
  assert.equal(checkParentField("dob", "2030-01-01", TODAY).value, null, "a future birth date is not passed through");
  assert.equal(checkParentField("aadhaar_name", "R4mesh Naik", TODAY).value, null, "digits in a name = misread");
});

test("PAN: pattern + holder type (individual P = high, other types reviewed); passport: Indian pattern high, other alphanumerics reviewed", () => {
  assert.deepEqual(checkParentField("pan_number", "abcpn 1234k", TODAY), { value: "ABCPN1234K", cap: "high" });
  assert.deepEqual(checkParentField("pan_number", "ABCCN1234K", TODAY), { value: "ABCCN1234K", cap: "medium" });
  assert.equal(checkParentField("pan_number", "ABCDE12345", TODAY).value, null);
  assert.equal(checkParentField("pan_number", "ABCXN1234K", TODAY).value, null, "unknown holder type");
  assert.deepEqual(checkParentField("passport_number", "n 1234567", TODAY), { value: "N1234567", cap: "high" });
  assert.deepEqual(checkParentField("passport_number", "AB12345", TODAY), { value: "AB12345", cap: "medium" });
  assert.equal(checkParentField("passport_number", "N12-34567!", TODAY).value, null);
});

test("normaliseParentRead: confidence = min(model score, shape); low → null (never passed through); bad date order → both dropped", () => {
  const read = normaliseParentRead("passport", {
    passport_holder_name: { value: "RAMESH NAIK", confidence: 0.97 },
    passport_number: { value: "N1234567", confidence: 0.8 },
    nationality: { value: "INDIAN", confidence: 0.4 },
    dob: { value: "1975-06-15", confidence: 0.95 },
    passport_issue_date: { value: "2019-04-02", confidence: 0.99 },
    passport_expiry_date: { value: "2018-04-01", confidence: 0.99 },
    passport_authority: { value: null, confidence: 0 },
    passport_address: { value: "AB12345", confidence: 0.6 },
  }, TODAY);
  assert.equal(read.fields.passport_holder_name, "RAMESH NAIK");
  assert.equal(read.confidence.passport_holder_name, "high");
  assert.equal(read.fields.passport_number, "N1234567");
  assert.equal(read.confidence.passport_number, "medium");
  assert.equal(read.fields.nationality, null);
  assert.equal(read.confidence.nationality, "low");
  assert.equal(read.fields.passport_issue_date, null, "expiry before issue: neither date is trusted");
  assert.equal(read.fields.passport_expiry_date, null);
  assert.equal(normaliseParentRead("passport", { passport_issue_date: { value: "2027-01-01", confidence: 0.99 } }, TODAY).fields.passport_issue_date, null,
    "an issue date in the future is a misread");
  assert.equal(read.confidence.passport_authority, "missing");
  assert.equal(read.fields.passport_address, null);
  const review = reviewOf("passport", read, false);
  assert.equal(review.status, "needs_review");
  assert.deepEqual(review.low_confidence_fields, ["passport_number", "nationality", "passport_issue_date", "passport_expiry_date", "passport_address"]);
  assert.deepEqual(review.missing_fields, ["passport_authority"]);
  assert.equal(confidenceBand(CONFIDENCE_HIGH, true), "high");
  assert.equal(confidenceBand(0.99, false), "missing");
  assert.equal(confidenceBand("0.99", true), "low", "a non-number score is not trusted");
});

test("reviewOf mirrors record_parent_doc_extraction: clean → extracted; a verified slot → needs_review; optional fields never flagged", () => {
  const clean = normaliseParentRead("aadhaar", { aadhaar_name: { value: "Sunita Naik", confidence: 0.95 }, aadhaar_number: { value: MOTHER_AADHAAR, confidence: 0.99 },
    dob: { value: null, confidence: 0 }, address: { value: null, confidence: 0 } }, TODAY);
  assert.deepEqual(reviewOf("aadhaar", clean, false), { low_confidence_fields: [], missing_fields: [], status: "extracted" });
  assert.equal(reviewOf("aadhaar", clean, true).status, "needs_review", "a replacement of a verified document always waits for review");
  const noName = normaliseParentRead("pan", { pan_name: { value: null, confidence: 0 }, pan_number: { value: "ABCPN1234K", confidence: 0.99 } }, TODAY);
  assert.deepEqual(reviewOf("pan", noName, false).missing_fields, ["pan_name"]);
});

// ------------------------------------------------------------------------------------------------ mapping + isolation
test("each parent document fills only its own fields; Mother and Father never cross", () => {
  const v = parentOcrValues(SIX, S1);
  assert.equal(v.father.aadhaar_name.value, "Ramesh Krishna Naik");
  assert.equal(v.father.pan_name.value, "RAMESH K NAIK");
  assert.equal(v.father.aadhaar_number.value, FATHER_AADHAAR);
  assert.equal(v.father.pan_number.value, "ABCPN1234K");
  assert.equal(v.father.passport_number.value, "N1234567");
  assert.equal(v.father.passport_issuing_authority.value, "PANAJI");
  assert.equal(v.father.nationality.value, "INDIAN");
  assert.equal(v.mother.aadhaar_name.value, "Sunita Shetty Naik");
  assert.equal(v.mother.pan_name.value, "SUNITA R NAIK");
  assert.equal(v.mother.passport_number.value, "M7654321");
  assert.equal(v.mother.passport_issuing_authority.value, "MUMBAI");
  const motherText = JSON.stringify(v.mother), fatherText = JSON.stringify(v.father);
  for (const fatherValue of ["Ramesh", "RAMESH", FATHER_AADHAAR, "ABCPN1234K", "N1234567", "PANAJI"]) assert.ok(!motherText.includes(fatherValue), fatherValue);
  for (const motherValue of ["Sunita", "SUNITA", MOTHER_AADHAAR, "BCDPN2345L", "M7654321", "MUMBAI"]) assert.ok(!fatherText.includes(motherValue), motherValue);
});

test("own passport name never becomes 'Name as per Student's Passport'; parents' bank statement / marksheet names are never filled", () => {
  const v = parentOcrValues(SIX, S1);
  for (const role of ["mother", "father"]) {
    assert.equal(v[role].passport_name, undefined);
    assert.equal(v[role].bank_statement_name, undefined);
    assert.equal(v[role].marksheet_name, undefined);
    assert.equal(v[role].passport_address, undefined, "affidavit addresses are the student's passport address");
  }
  assert.equal(PARENT_FIELD_TARGET.passport.passport_holder_name, null);
  assert.ok(!OCR_PERSON_DETAIL_KEYS.includes("passport_name"));
  const resolved = resolveParentDetails({ extractions: SIX, studentId: S1, keys: PERSON_DETAIL_KEYS,
    profiles: personProfilesFrom([{ person_role: "father", passport_name: "RAMESH NAIK", bank_statement_name: "R K NAIK" }]) });
  assert.deepEqual(resolved.father.details.passport_name, { value: "RAMESH NAIK", source: "manual", document: null, extractionId: null });
  assert.equal(resolved.father.details.bank_statement_name.value, "R K NAIK");
  assert.equal(resolved.father.own.passport_holder_name.value, "RAMESH KRISHNA NAIK");
  assert.equal(resolved.father.own.passport_holder_name.document, "passport");
  assert.equal(resolved.father.own.aadhaar_address.value, "Margao, Goa");
  assert.equal(resolved.mother.own.passport_address.source, "empty");
});

test("date of birth: the passport wins over Aadhaar within the same tier; a verified Aadhaar wins over an unreviewed passport", () => {
  assert.equal(parentOcrValues(SIX, S1).father.date_of_birth.value, "1975-06-15");
  const rows = [
    row("father", "aadhaar", { aadhaar_name: "Ramesh Naik", dob: "1975-06-14" }, { verified: { aadhaar_name: "Ramesh Naik", dob: "1975-06-14" } }),
    row("father", "passport", { dob: "1975-06-15" }),
  ];
  assert.deepEqual(parentOcrValues(rows, S1).father.date_of_birth, { value: "1975-06-14", source: "ocr_verified" });
});

test("Name Divergence keeps the differently spelled names apart (Aadhaar / PAN from OCR, passport name from the student's passport)", () => {
  const profiles = personProfilesFrom([{ person_role: "father", passport_name: "RAMESH NAIK", bank_statement_name: "R K NAIK" }]);
  const ctx = { student: STUDENT, university: null, today: TODAY, profiles, parentOcr: parentOcrValues(SIX, S1), selection: "Father" };
  const fields = Object.fromEntries(resolveAffidavitFields(T["name-diversion"], ctx).map((f) => [f.key, f]));
  assert.equal(fields.name_aadhaar.value, "Ramesh Krishna Naik");
  assert.equal(fields.name_aadhaar.source, "ocr_extracted");
  assert.equal(fields.name_pan.value, "RAMESH K NAIK");
  assert.equal(fields.pan_number.value, "ABCPN1234K");
  assert.equal(fields.name_passport.value, "RAMESH NAIK", "Father's name as per the STUDENT's passport, not his own passport");
  assert.equal(fields.name_passport.source, "saved");
  assert.equal(fields.name_bank_statement.value, "R K NAIK");
  const values = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.value]));
  const check = validateAffidavitValues(T["name-diversion"], { ...values, notary_date: "2026-12-07", notary_place: "Panaji", student_relation: "daughter" });
  assert.equal(check.errors.subject_role, undefined, "the differing spellings are a real divergence");
  // Mother selected → only the mother's documents.
  const mother = Object.fromEntries(resolveAffidavitFields(T["name-diversion"], { ...ctx, selection: "Mother" }).map((f) => [f.key, f.value]));
  assert.equal(mother.name_aadhaar, "Sunita Shetty Naik");
  assert.equal(mother.name_pan, "SUNITA R NAIK");
  assert.equal(mother.name_passport, "", "no saved Mother's name as per Student's Passport → manual");
});

// ------------------------------------------------------------------------------------------------ tiers
test("exact priority: verified OCR > unreviewed high-confidence OCR > saved > CRM > blank", () => {
  const profiles = personProfilesFrom([{ person_role: "father", aadhaar_name: "Saved Father", passport_number: "SAVED123", nationality: "Saved" },
    { person_role: "mother", aadhaar_name: "Saved Mother" }]);
  const keys = ["aadhaar_name", "pan_name", "passport_number", "nationality", "passport_issue_date"];
  const tier = (rows) => resolveParentDetails({ extractions: rows, profiles, student: STUDENT, studentId: S1, keys });
  // 1. verified
  let r = tier([row("father", "aadhaar", { aadhaar_name: "OCR Father" }, { verified: { aadhaar_name: "Verified Father" } })]);
  assert.deepEqual([r.father.details.aadhaar_name.value, r.father.details.aadhaar_name.source], ["Verified Father", "ocr_verified"]);
  // 2. unreviewed high confidence
  r = tier([row("father", "aadhaar", { aadhaar_name: "OCR Father" })]);
  assert.deepEqual([r.father.details.aadhaar_name.value, r.father.details.aadhaar_name.source], ["OCR Father", "ocr_extracted"]);
  // medium / low / failed / pending never pre-fill → 3. saved
  for (const opts of [{ confidence: { aadhaar_name: "medium" }, status: "needs_review" }, { status: "failed" }, { status: "pending" }]) {
    r = tier([row("father", "aadhaar", { aadhaar_name: "OCR Father" }, opts)]);
    assert.deepEqual([r.father.details.aadhaar_name.value, r.father.details.aadhaar_name.source], ["Saved Father", "manual"], JSON.stringify(opts));
  }
  // 4. CRM (father_passport_no) when nothing saved / read — mother has no saved passport and no CRM value → 5. blank
  r = tier([]);
  assert.deepEqual([r.father.details.passport_number.value, r.father.details.passport_number.source], ["SAVED123", "manual"]);
  const noSaved = resolveParentDetails({ extractions: [], profiles: null, student: STUDENT, studentId: S1, keys });
  assert.deepEqual([noSaved.father.details.passport_number.value, noSaved.father.details.passport_number.source], ["CRM00001", "crm"]);
  assert.deepEqual([noSaved.mother.details.aadhaar_name.value, noSaved.mother.details.aadhaar_name.source], ["Sunita Naik (CRM)", "crm"]);
  assert.deepEqual(noSaved.mother.details.passport_issue_date, { value: null, source: "empty", document: null, extractionId: null });
  // The affidavit registry applies the same order.
  const ctx = { student: STUDENT, university: null, profiles, parentOcr: parentOcrValues([row("father", "passport", { passport_number: "N1234567" })], S1) };
  assert.deepEqual(personValue(ctx, "father", "passport_number"), { value: "N1234567", source: "ocr_extracted" });
  assert.deepEqual(personValue(ctx, "mother", "passport_number"), null, "mother: no OCR, no saved, no CRM");
  assert.deepEqual(personValue(ctx, "father", "nationality"), { value: "Saved", source: "saved" });
  assert.deepEqual(personValue({ ...ctx, parentOcr: { father: { passport_number: { value: "X1", source: "ocr_verified" } } } }, "student", "passport_number"),
    { value: "Z1234567", source: "crm" }, "OCR of a parent never fills the student");
});

test("an unreviewed replacement never overrides (or fills in around) verified values", () => {
  const verifiedOld = row("father", "aadhaar", { aadhaar_name: "Ramesh Krishna Naik", aadhaar_number: FATHER_AADHAAR },
    { verified: { aadhaar_name: "Ramesh K Naik", aadhaar_number: FATHER_AADHAAR, dob: null }, latest: false, active: true });
  const replacement = row("father", "aadhaar", { aadhaar_name: "RAMESH NEW SPELLING", aadhaar_number: aadhaar("45678901234"), dob: "1975-06-14" },
    { status: "needs_review" });
  const v = parentOcrValues([verifiedOld, replacement], S1);
  assert.deepEqual(v.father.aadhaar_name, { value: "Ramesh K Naik", source: "ocr_verified" });
  assert.equal(v.father.aadhaar_number.value, FATHER_AADHAAR);
  assert.equal(v.father.date_of_birth, undefined, "the verified record had no date of birth: the unreviewed upload does not add one");
  const slots = currentParentSlots([verifiedOld, replacement]);
  const slot = slots.find((s) => s.role === "father" && s.doc === "aadhaar");
  assert.equal(slot.latest.id, replacement.id);
  assert.equal(slot.verified.id, verifiedOld.id);
  assert.equal(slot.needsReview, true);
  // Approving the replacement switches the values.
  const approved = { ...replacement, status: "verified", is_active_verified: true, verified_fields: { aadhaar_name: "RAMESH NEW SPELLING", aadhaar_number: replacement.extracted_fields.aadhaar_number, dob: null, address: null } };
  const after = parentOcrValues([{ ...verifiedOld, is_active_verified: false }, approved], S1);
  assert.equal(after.father.aadhaar_name.value, "RAMESH NEW SPELLING");
  assert.equal(currentParentSlots([{ ...verifiedOld, is_active_verified: false }, approved]).find((s) => s.role === "father" && s.doc === "aadhaar").needsReview, false);
});

test("missing documents are handled gracefully and other students' rows are ignored", () => {
  assert.deepEqual(parentOcrValues([], S1), { student: {}, mother: {}, father: {} });
  const other = row("father", "aadhaar", { aadhaar_name: "Someone Else" }, { student: S2 });
  assert.deepEqual(parentOcrValues([other], S1), { student: {}, mother: {}, father: {} });
  const r = resolveParentDetails({ extractions: [other], studentId: S1, keys: PERSON_DETAIL_KEYS });
  assert.ok(Object.values(r.father.details).every((d) => d.source === "empty"));
  assert.equal(currentParentSlots([]).length, 10, "050 + 051: Student × Aadhaar / PAN / Passport / Marksheet + Mother / Father × Aadhaar / PAN / Passport");
  assert.ok(currentParentSlots([]).every((s) => !s.latest && !s.verified && !s.needsReview));
});

test("POA / NOC / Financial Sponsorship pre-fill from the chosen parent's documents", () => {
  const ctx = { student: STUDENT, university: null, today: TODAY, parentOcr: parentOcrValues(SIX, S1) };
  const poa = Object.fromEntries(resolveAffidavitFields(T["power-of-attorney"], { ...ctx, selection: "Mother" }).map((f) => [f.key, f]));
  assert.equal(poa.executant_name.value, "Sunita Shetty Naik");
  assert.equal(poa.executant_passport_number.value, "M7654321");
  assert.equal(poa.executant_passport_authority.value, "MUMBAI");
  assert.equal(poa.executant_passport_issue_date.value, "2019-05-10");
  assert.equal(poa.executant_dob.value, "1978-02-14");
  assert.equal(poa.executant_passport_number.source, "ocr_extracted");
  const noc = Object.fromEntries(resolveAffidavitFields(T["visa-noc"], { ...ctx, selection: "Father" }).map((f) => [f.key, f.value]));
  assert.equal(noc.deponent_name, "Ramesh Krishna Naik");
  assert.equal(noc.deponent_aadhaar_number, FATHER_AADHAAR);
  assert.equal(noc.deponent_address, STUDENT.address, "addresses stay the student's passport address");
  const fs1 = Object.fromEntries(resolveAffidavitFields(T["financial-sponsorship"], { ...ctx, selection: "Mother" }).map((f) => [f.key, f.value]));
  assert.equal(fs1.sponsor_name, "Sunita Shetty Naik");
  assert.equal(fs1.sponsor_aadhaar_number, MOTHER_AADHAAR);
});

// ------------------------------------------------------------------------------------------------ immutability
test("generated affidavits never change retroactively: their snapshot is used as sent, whatever OCR later reads", () => {
  const ctxBefore = { student: STUDENT, university: null, today: TODAY };
  const before = Object.fromEntries(resolveAffidavitFields(T["visa-noc"], { ...ctxBefore, selection: "Father" }).map((f) => [f.key, f.value]));
  const snapshot = Object.freeze({ ...before, notary_date: "2026-11-01", notary_place: "Panaji", student_relation: "Daughter", pronoun_object: "her" });
  const copy = JSON.stringify(snapshot);
  // A parent document is uploaded and verified afterwards.
  const ctxAfter = { ...ctxBefore, parentOcr: parentOcrValues([row("father", "aadhaar", { aadhaar_name: "Ramesh Krishna Naik" }, { verified: { aadhaar_name: "Ramesh Krishna Naik" } })], S1) };
  const after = Object.fromEntries(resolveAffidavitFields(T["visa-noc"], { ...ctxAfter, selection: "Father" }).map((f) => [f.key, f.value]));
  assert.equal(before.deponent_name, "Ramesh Naik (CRM)");
  assert.equal(after.deponent_name, "Ramesh Krishna Naik", "new affidavits pick up the verified document");
  const regenerated = validateAffidavitValues(T["visa-noc"], snapshot);
  assert.equal(regenerated.values.deponent_name, "Ramesh Naik (CRM)", "an earlier version's values are its own snapshot");
  assert.equal(JSON.stringify(snapshot), copy);
});

// ------------------------------------------------------------------------------------------------ masking
test("maskSensitiveId keeps only the last characters of Aadhaar, PAN and passport numbers", () => {
  assert.equal(maskSensitiveId("2345 6789 0123", "aadhaar"), "XXXX XXXX 0123");
  assert.equal(maskSensitiveId("abcpn1234k", "pan"), "XXXXXX234K");
  assert.equal(maskSensitiveId("N1234567", "passport"), "XXXXX567");
  assert.equal(maskSensitiveId("", "pan"), "");
  assert.equal(maskSensitiveId(null, "aadhaar"), "");
  assert.equal(maskSensitiveId("AB12", "passport"), "XXXX", "too short to show anything");
  for (const [v, t] of [[FATHER_AADHAAR, "aadhaar"], ["ABCPN1234K", "pan"], ["N1234567", "passport"]]) {
    const masked = maskSensitiveId(v, t);
    assert.ok(!masked.replace(/\s/g, "").startsWith(v.slice(0, 3)), `${t} prefix hidden`);
  }
});

// ------------------------------------------------------------------------------------------------ review UI (chip · drawer)
test("Document Collection chip: one state per slot, Review changes on a replaced verified document, Retry only after a failed read", () => {
  const none = parentOcrChip({ latest: null, verified: null });
  assert.deepEqual([none.state, none.label, none.review, none.retry], ["none", "", null, "Read details"], "a file uploaded before any read");
  assert.equal(parentOcrChip({ latest: null, verified: null }, false).retry, null, "no file → nothing to read");
  const pending = row("father", "pan", {}, { status: "pending" });
  assert.deepEqual(pick(parentOcrChip({ latest: pending, verified: null })), ["pending", "Extracting…", null, null]);
  const failed = row("father", "pan", {}, { status: "failed" });
  assert.deepEqual(pick(parentOcrChip({ latest: failed, verified: null })), ["failed", "OCR unavailable", "Enter details", "Retry OCR"]);
  const read = row("father", "pan", { pan_name: "Ramesh Naik", pan_number: "ABCPN1234K" });
  assert.deepEqual(pick(parentOcrChip({ latest: read, verified: null })), ["extracted", "Extracted", "Review", null]);
  const review = row("father", "pan", { pan_name: "Ramesh Naik" }, { status: "needs_review" });
  assert.deepEqual(pick(parentOcrChip({ latest: review, verified: null })), ["needs_review", "Needs review", "Review", null]);
  const verified = row("father", "pan", {}, { verified: { pan_name: "Ramesh Naik", pan_number: "ABCPN1234K" }, active: true });
  assert.deepEqual(pick(parentOcrChip({ latest: verified, verified })), ["verified", "Verified", "Review", null]);
  const replaced = parentOcrChip({ latest: review, verified });
  assert.deepEqual([...pick(replaced), replaced.replaced, replaced.tone], ["needs_review", "Needs review", "Review changes", null, true, "amber"]);
  assert.equal(parentOcrChip({ latest: failed, verified }).replaced, true, "a failed re-scan of a replacement keeps the verified record");
  function pick(c) { return [c.state, c.label, c.review, c.retry]; }
});

test("inline row value is the masked identity number only — the verified one once verified, never a full number", () => {
  const verified = row("mother", "aadhaar", {}, { verified: { aadhaar_name: "Sunita Shetty Naik", aadhaar_number: MOTHER_AADHAAR }, active: true });
  assert.equal(parentInlineId({ latest: verified, verified }, "aadhaar"), `XXXX XXXX ${MOTHER_AADHAAR.slice(8)}`);
  const fresh = row("mother", "aadhaar", { aadhaar_number: FATHER_AADHAAR }, { status: "needs_review" });
  assert.equal(parentInlineId({ latest: fresh, verified }, "aadhaar"), `XXXX XXXX ${FATHER_AADHAAR.slice(8)}`, "the new read is what is being reviewed");
  assert.equal(parentInlineId({ latest: row("mother", "aadhaar", {}, { status: "pending" }), verified }, "aadhaar"), `XXXX XXXX ${MOTHER_AADHAAR.slice(8)}`, "while reading: the verified number");
  assert.equal(parentInlineId({ latest: row("father", "passport", {}, { status: "failed" }), verified: null }, "passport"), "");
  for (const v of [parentInlineId({ latest: fresh, verified }, "aadhaar"), parentInlineId({ latest: verified, verified }, "aadhaar")]) {
    assert.doesNotMatch(v.replace(/\s/g, ""), /\d{5,}/, "never more than the last four digits");
  }
});

test("review drawer: draft = what was read (verified values once verified, blank after a failed read); cues never invent values", () => {
  const read = row("father", "passport", { passport_holder_name: "RAMESH NAIK", passport_number: "N1234567", nationality: "INDIAN" }, {
    status: "needs_review", confidence: { passport_number: "medium" } });
  read.low_confidence_fields = ["passport_number", "passport_authority"];
  read.missing_fields = ["dob", "passport_issue_date"];
  const draft = parentReviewDraft("passport", read);
  assert.deepEqual(Object.keys(draft), [...PARENT_DOC_FIELDS.passport], "every passport field, in order");
  assert.equal(draft.passport_holder_name, "RAMESH NAIK");
  assert.equal(draft.dob, "", "nothing invented for a field that was not read");
  assert.equal(parentFieldCue(read, "passport_number"), "Check this field");
  assert.equal(parentFieldCue(read, "passport_authority"), "Not detected", "a low read was dropped → not detected");
  assert.equal(parentFieldCue(read, "dob"), "Not detected");
  assert.equal(parentFieldCue(read, "nationality"), null);
  const verified = row("father", "passport", { passport_number: "N0000000" }, { verified: { passport_number: "N7654321" }, active: true });
  assert.equal(parentReviewDraft("passport", verified).passport_number, "N7654321");
  assert.equal(parentFieldCue(verified, "dob"), null, "no cues once verified");
  assert.deepEqual(Object.values(parentReviewDraft("pan", row("father", "pan", { pan_name: "X Y" }, { status: "failed" }))), ["", ""]);
  const older = row("father", "passport", {}, { verified: { passport_number: "N7654321" }, active: true, latest: false });
  const slots = parentSlot([read, older, row("mother", "passport", {})], "father", "passport");
  assert.deepEqual([slots.latest.id, slots.verified.id], [read.id, older.id], "latest upload + verified record in force, this person only");
});

test("review drawer checks match fn_parent_ocr_clean; the payload sends every field of the document (blank = null)", () => {
  const ok = checkParentReview("aadhaar", { aadhaar_name: "Ramesh Naik", aadhaar_number: "2345 6789 0123", dob: "", address: "" }, TODAY);
  assert.equal(ok.valid, true);
  assert.equal(checkParentReview("aadhaar", { aadhaar_number: "12345" }, TODAY).errors.aadhaar_number, "12 digits.");
  assert.equal(checkParentReview("pan", { pan_number: "ABC123" }, TODAY).errors.pan_number, "Format ABCDE1234F.");
  assert.equal(checkParentReview("pan", { pan_number: "abcpn1234k" }, TODAY).valid, true, "lower case is upper-cased by the database");
  assert.equal(checkParentReview("passport", { passport_number: "N-1234567" }, TODAY).errors.passport_number, "Letters and digits only (5–20).");
  assert.equal(checkParentReview("passport", { dob: "2030-01-01" }, TODAY).errors.dob, "Cannot be in the future.");
  assert.equal(checkParentReview("passport", { passport_issue_date: "2020-01-01", passport_expiry_date: "2019-01-01" }, TODAY).errors.passport_expiry_date, "Must be after the Date of Issue.");
  assert.equal(checkParentReview("pan", { pan_name: "<b>" }, TODAY).errors.pan_name, "Remove { } < > characters.");
  const empty = checkParentReview("pan", { pan_name: " ", pan_number: "" }, TODAY);
  assert.deepEqual([empty.empty, empty.valid], [true, false], "at least one value (≡ verify_parent_doc_extraction)");
  assert.deepEqual(parentVerifiedPayload("pan", { pan_name: "  Ramesh   Naik ", pan_number: "" }), { pan_name: "Ramesh Naik", pan_number: null });
});

test("the Document Collection and Settings UI never print a full identity number or log values", () => {
  for (const file of ["src/components/dms/parent-ocr-review-drawer.tsx", "src/components/dms/workspace.tsx", "src/components/cockpit/person-details.tsx"]) {
    const src = fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    for (const call of src.match(/console\.\w+\([^;]*\);/g) ?? []) assert.doesNotMatch(call, /value|draft|fields|extraction|verified/, `${file}: ${call}`);
  }
  const drawer = fs.readFileSync(new URL("../src/components/dms/parent-ocr-review-drawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /parentInlineId\(/, "the row shows the masked number");
  assert.match(drawer, /maskSensitiveId\(before, sensitive\)/, "earlier verified numbers are masked");
  assert.match(drawer, /value=\{masked \? maskSensitiveId\(value, type\) : value\}/, "inputs are masked until revealed");
  const settings = fs.readFileSync(new URL("../src/components/cockpit/person-details.tsx", import.meta.url), "utf8");
  assert.ok((settings.match(/<SensitiveInput /g) ?? []).length >= 2, "Settings masks saved and document numbers");
});

// ------------------------------------------------------------------------------------------------ log hygiene
test("the server reader and its routes never log document values", () => {
  for (const file of ["src/lib/parent-ocr.ts", "src/app/api/ocr/parent-identity/route.ts", "src/app/api/dms/files/route.ts", "src/app/actions/parent-ocr.ts"]) {
    const src = fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    for (const call of src.match(/console\.\w+\([^;]*\);/g) ?? []) {
      assert.doesNotMatch(call, /fields|read\.|raw|value|extraction\b|input|blob|cause\)|, e\)/, `${file}: ${call}`);
    }
  }
  const engine = fs.readFileSync(new URL("../src/lib/workflow-engine.ts", import.meta.url), "utf8");
  for (const op of ["begin_parent_doc_extraction", "record_parent_doc_extraction", "verify_parent_doc_extraction"]) {
    const at = engine.indexOf(`operation: "${op}"`);
    assert.ok(at > 0 && engine.slice(at, at + 400).includes("redactDbErrors: true"), `${op} redacts database errors`);
  }
});

// ------------------------------------------------------------------------------------------------ 050 Student identity OCR
const STUDENT_AADHAAR = aadhaar("45678901234");
const SQL050 = fs.readFileSync(new URL("../supabase/migrations/050_student_identity_ocr.sql", import.meta.url), "utf8");
const STUDENT_DOCS = [
  row("student", "aadhaar", { aadhaar_name: "Prags Ramesh Naik", aadhaar_number: STUDENT_AADHAAR, dob: "2008-04-12", address: "Panaji, Goa" }),
  row("student", "pan", { pan_name: "PRAGS R NAIK", pan_number: "CDEPN3456M" }),
  row("student", "passport", { passport_holder_name: "PRAGS NAIK", passport_number: "Z7654321", nationality: "INDIAN", dob: "2008-04-12",
    passport_issue_date: "2022-01-10", passport_expiry_date: "2032-01-09", passport_authority: "PANAJI", passport_address: "H No 12, Altinho, Panaji, Goa",
    father_name_on_student_passport: "RAMESH NAIK", mother_name_on_student_passport: "SUNITA NAIK" }),
];

test("050: Student field lists match fn_identity_ocr_keys; the three tagged codes are the existing Document Collection items", () => {
  assert.deepEqual([...identityDocFields("passport", "student")], [...PARENT_DOC_FIELDS.passport, ...STUDENT_PASSPORT_PARENT_FIELDS]);
  assert.deepEqual([...identityDocFields("passport", "father")], [...PARENT_DOC_FIELDS.passport], "parents' passports keep the 049 fields");
  assert.deepEqual([...identityDocFields("aadhaar", "student")], [...PARENT_DOC_FIELDS.aadhaar]);
  const extra = /array\['father_name_on_student_passport','mother_name_on_student_passport'\]/;
  assert.match(SQL050.slice(SQL050.indexOf("function public.fn_identity_ocr_keys")), extra);
  const tags = [...SQL050.matchAll(/\('([A-Z_]+)','(?:[^']|'')+','(aadhaar|pan|passport)',\d+\)/g)].map((m) => `${m[1]}=${m[2]}`);
  assert.deepEqual(tags, ["STUDENT_PASSPORT=passport", "AADHAAR_CARD=aadhaar", "PAN_CARD=pan"]);
  for (const m of ["031_georgia_workflow_rebuild.sql", "032_georgia_eqe_fix_and_russia_workflow.sql"]) {
    const seed = fs.readFileSync(new URL(`../supabase/migrations/${m}`, import.meta.url), "utf8");
    for (const t of tags) assert.ok(seed.includes(`('${t.split("=")[0]}',1,'DOCUMENT_COLLECTION'`), `${t} seeded in ${m}`);
  }
  assert.doesNotMatch(SQL050, /insert into public\.student_dms_items/i, "050 never adds items to existing students");
  assert.match(SQL050, /disable trigger touch[\s\S]+enable trigger touch/, "tags are backfilled without touching updated_at");
});

test("050: Student Passport front page + printed last page; barcode-only / single-page scans → clean nulls, never flagged", () => {
  const front = { passport_holder_name: { value: "PRAGS NAIK", confidence: 0.98 }, passport_number: { value: "Z7654321", confidence: 0.99 },
    nationality: { value: "INDIAN", confidence: 0.99 }, dob: { value: "2008-04-12", confidence: 0.97 }, passport_issue_date: { value: "2022-01-10", confidence: 0.97 },
    passport_expiry_date: { value: "2032-01-09", confidence: 0.97 }, passport_authority: { value: "PANAJI", confidence: 0.95 } };
  const both = normaliseParentRead("passport", { ...front, passport_address: { value: "H No 12, Altinho, Panaji", confidence: 0.93 },
    father_name_on_student_passport: { value: "RAMESH NAIK", confidence: 0.96 }, mother_name_on_student_passport: { value: "SUNITA NAIK", confidence: 0.95 } }, TODAY, "student");
  assert.equal(both.fields.father_name_on_student_passport, "RAMESH NAIK");
  assert.equal(both.fields.mother_name_on_student_passport, "SUNITA NAIK");
  assert.equal(both.fields.passport_address, "H No 12, Altinho, Panaji");
  assert.equal(reviewOf("passport", both, false, "student").status, "extracted");
  const barcodeOnly = normaliseParentRead("passport", { ...front, passport_address: { value: null, confidence: 0 },
    father_name_on_student_passport: { value: null, confidence: 0 }, mother_name_on_student_passport: { value: "", confidence: 0 } }, TODAY, "student");
  for (const k of ["passport_address", ...STUDENT_PASSPORT_PARENT_FIELDS]) {
    assert.equal(barcodeOnly.fields[k], null, k);
    assert.equal(barcodeOnly.confidence[k], "missing", k);
  }
  assert.deepEqual(reviewOf("passport", barcodeOnly, false, "student"), { low_confidence_fields: [], missing_fields: [], status: "extracted" },
    "a missing last page never flags the read");
  const guessed = normaliseParentRead("passport", { ...front, father_name_on_student_passport: { value: "R4MESH", confidence: 0.99 } }, TODAY, "student");
  assert.equal(guessed.fields.father_name_on_student_passport, null, "a misread name is dropped, not guessed");
  assert.equal(normaliseParentRead("passport", { father_name_on_student_passport: { value: "X Y", confidence: 1 } }, TODAY, "father").fields.father_name_on_student_passport,
    undefined, "a parent's own passport never yields the Student-passport fields");
});

test("050: Student Aadhaar / PAN reuse 049's checks (Verhoeff, masked numbers, individual PAN)", () => {
  const a = normaliseParentRead("aadhaar", { aadhaar_name: { value: "Prags Ramesh Naik", confidence: 0.95 }, aadhaar_number: { value: "XXXX XXXX 1234", confidence: 0.99 } }, TODAY, "student");
  assert.equal(a.fields.aadhaar_number, null);
  assert.equal(normaliseParentRead("aadhaar", { aadhaar_number: { value: STUDENT_AADHAAR, confidence: 0.99 } }, TODAY, "student").fields.aadhaar_number, STUDENT_AADHAAR);
  assert.equal(normaliseParentRead("pan", { pan_number: { value: "cdepn3456m", confidence: 0.99 } }, TODAY, "student").confidence.pan_number, "high");
});

test("050: Student documents fill the Student's details; distinct names stay apart for Name Divergence", () => {
  const v = parentOcrValues([...SIX, ...STUDENT_DOCS], S1);
  assert.deepEqual(v.student.passport_name, { value: "PRAGS NAIK", source: "ocr_extracted" });
  assert.equal(v.student.aadhaar_name.value, "Prags Ramesh Naik");
  assert.equal(v.student.pan_name.value, "PRAGS R NAIK");
  assert.equal(v.student.aadhaar_number.value, STUDENT_AADHAAR);
  assert.equal(v.student.pan_number.value, "CDEPN3456M");
  assert.equal(v.student.passport_number.value, "Z7654321");
  assert.equal(v.student.passport_address.value, "H No 12, Altinho, Panaji, Goa");
  assert.equal(v.student.bank_statement_name, undefined, "bank statement names are never read");
  assert.equal(v.student.marksheet_name, undefined);
  assert.ok(ocrPersonDetailKeys("student").includes("passport_address") && !ocrPersonDetailKeys("father").includes("passport_address"));
  const studentText = JSON.stringify(v.student);
  for (const parentValue of ["Ramesh Krishna", "RAMESH K NAIK", FATHER_AADHAAR, MOTHER_AADHAAR, "ABCPN1234K", "N1234567", "M7654321"]) assert.ok(!studentText.includes(parentValue), parentValue);
  const profiles = personProfilesFrom([{ person_role: "student", bank_statement_name: "PRAGS NAIK BANK" }]);
  const ctx = { student: STUDENT, university: null, today: TODAY, profiles, parentOcr: v, selection: "Student" };
  const nd = Object.fromEntries(resolveAffidavitFields(T["name-diversion"], ctx).map((f) => [f.key, f]));
  assert.equal(nd.name_passport.value, "PRAGS NAIK");
  assert.equal(nd.name_aadhaar.value, "Prags Ramesh Naik");
  assert.equal(nd.name_pan.value, "PRAGS R NAIK");
  assert.equal(nd.name_bank_statement.value, "PRAGS NAIK BANK");
  assert.equal(nd.name_passport.source, "ocr_extracted");
});

test("050: names on the Student Passport fill each parent's 'Name as per Student's Passport' — never their Aadhaar / PAN / own passport name", () => {
  const v = parentOcrValues([...SIX, ...STUDENT_DOCS], S1);
  assert.deepEqual(v.father.passport_name, { value: "RAMESH NAIK", source: "ocr_extracted" });
  assert.deepEqual(v.mother.passport_name, { value: "SUNITA NAIK", source: "ocr_extracted" });
  assert.equal(v.father.aadhaar_name.value, "Ramesh Krishna Naik");
  assert.equal(v.father.pan_name.value, "RAMESH K NAIK");
  const resolved = resolveParentDetails({ extractions: [...SIX, ...STUDENT_DOCS], studentId: S1, keys: PERSON_DETAIL_KEYS });
  assert.equal(resolved.father.own.passport_holder_name.value, "RAMESH KRISHNA NAIK", "the father's own passport name is untouched");
  assert.equal(resolved.father.details.passport_name.document, "passport");
  assert.equal(resolved.father.details.passport_name.extractionId, STUDENT_DOCS[2].id, "sourced from the Student Passport row");
  // Same tiers: a saved value wins over an UNREVIEWED low-confidence read; a verified read wins over the saved value.
  const unsure = row("student", "passport", { father_name_on_student_passport: "RAMESH NAIK" }, { confidence: { father_name_on_student_passport: "medium" } });
  const saved = personProfilesFrom([{ person_role: "father", passport_name: "RAMESH N" }]);
  assert.equal(resolveParentDetails({ extractions: [unsure], studentId: S1, keys: PERSON_DETAIL_KEYS, profiles: saved }).father.details.passport_name.source, "manual");
  const verified = row("student", "passport", {}, { verified: { father_name_on_student_passport: "RAMESH K. NAIK" } });
  assert.deepEqual(resolveParentDetails({ extractions: [verified], studentId: S1, keys: PERSON_DETAIL_KEYS, profiles: saved }).father.details.passport_name.value, "RAMESH K. NAIK");
  assert.equal(resolveParentDetails({ extractions: [verified], studentId: S1, keys: PERSON_DETAIL_KEYS }).mother.details.passport_name.source, "empty",
    "the father's name never fills the mother");
  const fs1 = Object.fromEntries(resolveAffidavitFields(T["name-diversion"], { student: STUDENT, university: null, today: TODAY,
    parentOcr: parentOcrValues([verified], S1), selection: "Father" }).map((f) => [f.key, f]));
  assert.equal(fs1.name_passport.value, "RAMESH K. NAIK");
});

test("050: review drawer + labels for the Student", () => {
  assert.equal(parentDocTitle("student", "passport"), "Student Passport");
  assert.equal(parentDocTitle("student", "pan"), "Student’s PAN Card");
  assert.equal(identityReviewLabel("student", "passport_holder_name"), "Name as per Passport");
  assert.equal(identityReviewLabel("student", "passport_address"), "Residential Address as per Passport");
  assert.equal(identityReviewLabel("student", "father_name_on_student_passport"), "Father’s Name as per Student’s Passport");
  assert.equal(identityReviewLabel("father", "passport_holder_name"), "Passport Holder Name");
  const latest = STUDENT_DOCS[2];
  const draft = parentReviewDraft("passport", latest, "student");
  assert.equal(draft.mother_name_on_student_passport, "SUNITA NAIK");
  const payload = parentVerifiedPayload("passport", { ...draft, father_name_on_student_passport: "" }, "student");
  assert.equal(payload.father_name_on_student_passport, null);
  assert.equal(Object.keys(payload).length, 10);
  assert.equal(checkParentReview("passport", { ...draft, mother_name_on_student_passport: "<x>" }, TODAY, "student").errors.mother_name_on_student_passport,
    "Remove { } < > characters.");
  assert.equal(parentInlineId(parentSlot(STUDENT_DOCS, "student", "aadhaar"), "aadhaar"), maskSensitiveId(STUDENT_AADHAAR, "aadhaar"));
  assert.deepEqual(parentOcrChip({ latest: null, verified: null }, true).retry, "Read details", "files uploaded before 050 are read in one click");
});

test("050: Document Collection keeps Student documents out of the parents' group", () => {
  const src = fs.readFileSync(new URL("../src/components/dms/workspace.tsx", import.meta.url), "utf8");
  assert.match(src, /parent_identity_role !== "student"/);
});

// ------------------------------------------------------------------------------------------------ 051 · Student Class 12th Marksheet
const SQL051 = fs.readFileSync(new URL("../supabase/migrations/051_student_marksheet_ocr.sql", import.meta.url), "utf8");
const MARKSHEET = row("student", "marksheet", { marksheet_name: "NAIK PRAGS R." });

test("051: marksheet field list matches fn_identity_ocr_keys; Student only; the tagged item is the existing CLASS_12_MARKSHEET", async () => {
  const { IDENTITY_DOC_TYPES, identityDocTypesFor } = await import("../src/lib/parent-ocr-model.ts");
  assert.deepEqual([...identityDocFields("marksheet", "student")], ["marksheet_name"]);
  assert.deepEqual([...PARENT_DOC_EXPECTED.marksheet], ["marksheet_name"]);
  assert.deepEqual([...identityDocFields("marksheet", "father")], [], "a parent's marksheet yields nothing");
  assert.ok(identityDocTypesFor("student").includes("marksheet") && !identityDocTypesFor("mother").includes("marksheet"));
  assert.deepEqual([...IDENTITY_DOC_TYPES], ["aadhaar", "pan", "passport", "marksheet"]);
  const keys = SQL051.slice(SQL051.indexOf("function public.fn_identity_ocr_keys"));
  assert.match(keys, /when p_doc='marksheet' then case when p_role='student' then array\['marksheet_name'\] end/);
  assert.match(SQL051, /t\.code='CLASS_12_MARKSHEET'/);
  assert.match(SQL051, /t\.title='Class 12th Marksheet'/);
  assert.doesNotMatch(SQL051, /code='CLASS_10_MARKSHEET'|code='CLASS_12_LEAVING_CERTIFICATE'/, "Class 10th / Leaving Certificate are never tagged");
  for (const m of ["031_georgia_workflow_rebuild.sql", "032_georgia_eqe_fix_and_russia_workflow.sql"]) {
    const seed = fs.readFileSync(new URL(`../supabase/migrations/${m}`, import.meta.url), "utf8");
    assert.ok(seed.includes("('CLASS_12_MARKSHEET',1,'DOCUMENT_COLLECTION'"), `CLASS_12_MARKSHEET seeded in ${m}`);
  }
  assert.doesNotMatch(SQL051, /insert into public\.(dms_item_templates|student_dms_items)/i, "051 adds no checklist item");
  assert.match(SQL051, /disable trigger touch[\s\S]+enable trigger touch/, "tags are backfilled without touching updated_at");
  assert.match(SQL051, /document_type <> 'marksheet' or person_role = 'student'/, "parents never accept a marksheet");
  assert.doesNotMatch(SQL051, /add column/i, "044 already holds marksheet_name");
});

test("051: marksheet OCR keeps the exact printed spelling; unreadable / misread names are dropped, never guessed", () => {
  const read = normaliseParentRead("marksheet", { marksheet_name: { value: "  NAIK   PRAGS R. ", confidence: 0.97 } }, TODAY, "student");
  assert.deepEqual(read, { fields: { marksheet_name: "NAIK PRAGS R." }, confidence: { marksheet_name: "high" } }, "only whitespace collapsed");
  assert.equal(reviewOf("marksheet", read, false, "student").status, "extracted");
  assert.equal(reviewOf("marksheet", read, true, "student").status, "needs_review", "a replaced verified marksheet is always reviewed");
  const medium = normaliseParentRead("marksheet", { marksheet_name: { value: "Prags Naik", confidence: 0.8 } }, TODAY, "student");
  assert.equal(medium.confidence.marksheet_name, "medium");
  assert.deepEqual(reviewOf("marksheet", medium, false, "student"), { low_confidence_fields: ["marksheet_name"], missing_fields: [], status: "needs_review" });
  for (const bad of ["PR4GS NAIK", "<Prags>", "", null]) {
    assert.equal(normaliseParentRead("marksheet", { marksheet_name: { value: bad, confidence: 0.99 } }, TODAY, "student").fields.marksheet_name, null, String(bad));
  }
  assert.equal(normaliseParentRead("marksheet", { marksheet_name: { value: "Prags Naik", confidence: 0.4 } }, TODAY, "student").fields.marksheet_name, null);
  const missing = normaliseParentRead("marksheet", {}, TODAY, "student");
  assert.deepEqual(reviewOf("marksheet", missing, false, "student").missing_fields, ["marksheet_name"]);
  assert.deepEqual(normaliseParentRead("marksheet", { marksheet_name: { value: "X Y", confidence: 1 } }, TODAY, "father").fields, {}, "no parent marksheet");
});

test("051: Passport / Aadhaar / PAN / Marksheet spellings all stay apart; the marksheet fills only the student's marksheet_name", () => {
  const rows = [...SIX, ...STUDENT_DOCS, MARKSHEET];
  const v = parentOcrValues(rows, S1);
  assert.deepEqual(v.student.marksheet_name, { value: "NAIK PRAGS R.", source: "ocr_extracted" });
  assert.equal(v.student.passport_name.value, "PRAGS NAIK");
  assert.equal(v.student.aadhaar_name.value, "Prags Ramesh Naik");
  assert.equal(v.student.pan_name.value, "PRAGS R NAIK");
  assert.equal(v.mother.marksheet_name, undefined);
  assert.equal(v.father.marksheet_name, undefined);
  for (const role of ["student", "mother", "father"]) {
    for (const [key, val] of Object.entries(v[role])) if (key !== "marksheet_name") assert.notEqual(val.value, "NAIK PRAGS R.", `${role}.${key}`);
  }
  assert.ok(ocrPersonDetailKeys("student").includes("marksheet_name") && !ocrPersonDetailKeys("father").includes("marksheet_name"));
  const ctx = { student: STUDENT, university: null, today: TODAY, parentOcr: v, selection: "Student" };
  const nd = Object.fromEntries(resolveAffidavitFields(T["name-diversion"], ctx).map((f) => [f.key, f]));
  assert.deepEqual([nd.name_passport.value, nd.name_aadhaar.value, nd.name_pan.value, nd.name_marksheet.value],
    ["PRAGS NAIK", "Prags Ramesh Naik", "PRAGS R NAIK", "NAIK PRAGS R."]);
  assert.equal(nd.name_marksheet.source, "ocr_extracted");
});

test("051: marksheet_name priority — verified → unreviewed high-confidence (no verified row) → saved → blank; never CRM / other documents", () => {
  const saved = personProfilesFrom([{ person_role: "student", marksheet_name: "PRAGS NAIK (SAVED)" }]);
  const resolve = (extractions, profiles) => resolveParentDetails({ extractions, studentId: S1, keys: PERSON_DETAIL_KEYS, profiles, student: STUDENT }).student.details.marksheet_name;
  const verified = row("student", "marksheet", { marksheet_name: "NAIK PRAGS R." }, { verified: { marksheet_name: "NAIK PRAGS R" } });
  assert.deepEqual(resolve([verified], saved), { value: "NAIK PRAGS R", source: "ocr_verified", document: "marksheet", extractionId: verified.id });
  assert.equal(resolve([MARKSHEET], saved).source, "ocr_extracted");
  const unsure = row("student", "marksheet", { marksheet_name: "Prags Naik" }, { confidence: { marksheet_name: "medium" }, status: "needs_review" });
  assert.deepEqual(resolve([unsure], saved), { value: "PRAGS NAIK (SAVED)", source: "manual", document: null, extractionId: null });
  // Blank: the CRM full name, passport, Aadhaar and PAN names never fill it.
  assert.deepEqual(resolve([...STUDENT_DOCS], null), { value: null, source: "empty", document: null, extractionId: null });
  // Replacement protection: an unreviewed new read never overrides the verified name.
  const old = row("student", "marksheet", {}, { verified: { marksheet_name: "NAIK PRAGS R" }, latest: false });
  const fresh = row("student", "marksheet", { marksheet_name: "PRAGS RAMESH NAIK" }, { status: "needs_review" });
  assert.equal(resolve([old, fresh], saved).value, "NAIK PRAGS R");
  assert.equal(parentOcrValues([old, fresh], S1).student.marksheet_name.value, "NAIK PRAGS R");
  const chip = parentOcrChip(parentSlot([old, fresh], "student", "marksheet"));
  assert.deepEqual([chip.state, chip.review, chip.replaced], ["needs_review", "Review changes", true]);
});

test("051: review drawer + chip + Settings labels for Student · Marksheet (no identity number to mask)", () => {
  assert.equal(parentDocTitle("student", "marksheet"), "Student’s Marksheet");
  assert.equal(identityReviewLabel("student", "marksheet_name"), "Name as per Marksheet");
  assert.equal(parentInlineId(parentSlot([MARKSHEET], "student", "marksheet"), "marksheet"), "");
  assert.deepEqual(parentReviewDraft("marksheet", MARKSHEET, "student"), { marksheet_name: "NAIK PRAGS R." });
  assert.deepEqual(parentVerifiedPayload("marksheet", { marksheet_name: "  " }, "student"), { marksheet_name: null });
  assert.equal(checkParentReview("marksheet", { marksheet_name: "" }, TODAY, "student").empty, true);
  assert.equal(checkParentReview("marksheet", { marksheet_name: "x".repeat(121) }, TODAY, "student").errors.marksheet_name, "At most 120 characters.");
  assert.equal(parentOcrChip({ latest: null, verified: null }, true).retry, "Read details", "marksheets uploaded before 051 are read in one click");
  assert.equal(parentOcrChip({ latest: row("student", "marksheet", {}, { status: "pending" }), verified: null }).label, "Extracting…");
  assert.equal(parentOcrChip({ latest: row("student", "marksheet", {}, { status: "failed" }), verified: null }).retry, "Retry OCR");
  assert.equal(currentParentSlots([]).length, 10, "Student × 4 (incl. marksheet) + Mother / Father × 3");
  assert.ok(PERSON_DETAIL_KEYS.includes("marksheet_name"));
  const drawer = fs.readFileSync(new URL("../src/components/dms/parent-ocr-review-drawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /active\.doc === "marksheet"/, "the drawer explains the marksheet read");
});
