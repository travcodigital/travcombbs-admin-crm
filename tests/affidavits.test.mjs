// Node unit checks for the Student Affidavit Generator (042 · 044): each of the six templates is built from ITS OWN
// original PDF (wording parity with that PDF, own page setup, never a clone of another template), renders completely
// for Georgia and Russia students, pre-fills from Saved Person Details → CRM → manual, honours every review edit
// without touching the saved details, plus validation / formatting, download names / endpoints and PDF conversion.
// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import PizZip from "pizzip";
import {
  AFFIDAVIT_TEMPLATES, NAME_DIVERGENCE_NAME_KEYS, affidavitEndpoints, affidavitPresets, affidavitSelection, buildAffidavitRenderData,
  formatAffidavitValue, isAdultOn, personProfilesFrom, personValue, resolveAffidavitFields, switchAffidavitSelection,
  templateAppliesTo, validateAffidavitValues,
} from "../src/lib/affidavits/registry.ts";
import { AffidavitRenderError, documentText, inspectTemplate, renderAffidavitDocx, verifyRenderedDocx } from "../src/lib/affidavits/render.ts";
import { buildDownloadFilename } from "../src/lib/download-filename.ts";
import { convertDocxToPdf, findLibreOffice, isPdf } from "../src/lib/affidavits/pdf.ts";
import {
  ORIGINALS_DIR, ORIGINAL_TEXT_DIR, TEMPLATE_DIR, TEMPLATE_SPECS, buildDocx, extractPdfText, firstDifference, originalModeText, squash,
} from "../scripts/tokenize-affidavit-templates.mjs";

const read = (name) => fs.readFileSync(path.join(TEMPLATE_DIR, name));
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const docXml = (buf) => new PizZip(buf).file("word/document.xml").asText();
const T = Object.fromEntries(AFFIDAVIT_TEMPLATES.map((t) => [t.slug, t]));
const [FS, ND, UT, NOC, POA, LOA] = ["financial-sponsorship", "name-diversion", "undertaking", "visa-noc", "power-of-attorney", "letter-of-authority"].map((s) => T[s]);
const SPEC = Object.fromEntries(TEMPLATE_SPECS.map((s) => [s.slug, s]));

// ------------------------------------------------------------------------------------------------ Fixtures
const GEORGIA_PROFILES = [
  { person_role: "student", passport_name: "PRAGS RAMESH NAIK", aadhaar_name: "PRAGYA NAIK", bank_statement_name: "PRAGS R NAIK",
    passport_issue_date: "2023-03-01", passport_expiry_date: "2033-02-28", passport_address: "H.No. 12, Fontainhas, Panaji, Goa 403001" },
  { person_role: "mother", passport_name: "SUNITA RAMESH NAIK", aadhaar_name: "Sunita R Naik", aadhaar_number: "222233334444", nationality: "Indian",
    date_of_birth: "1978-02-14", passport_number: "M1234567", passport_issue_date: "2019-05-10", passport_issuing_authority: "Regional Passport Office, Panaji" },
  { person_role: "father", passport_name: "RAMESH VASANT NAIK", aadhaar_name: "Ramesh Vasant Naik", pan_name: "RAMESH V NAIK", pan_number: "ABCDE1234F",
    marksheet_name: "RAMESH NAIK", bank_statement_name: "R V NAIK", aadhaar_number: "123456789012", nationality: "Indian", date_of_birth: "1975-06-15",
    passport_number: "N7654321", passport_issue_date: "2018-04-02", passport_issuing_authority: "Regional Passport Office, Panaji" },
];
const GEORGIA = {
  student: { id: "11111111-1111-4111-8111-111111111111", full_name: "Prags Naik", gender: "female", date_of_birth: "2008-04-12", nationality: "Indian",
    passport_number: "Z1234567", address: "Fontainhas, Panaji", course: "MBBS", father_name: "Ramesh Naik", mother_name: "Sunita Naik",
    aadhaar_number: "999988887777", father_passport_no: null, mother_passport_no: null },
  university: { name: "SEU – Georgian National University", short_name: "SEU", city: "Tbilisi", country_code: "GE", country_name: "Georgia" },
  today: "2026-12-05",
  neetCategory: "OBC-NCL",
  profiles: personProfilesFrom(GEORGIA_PROFILES),
};
const RUSSIA = {
  student: { id: "22222222-2222-4222-8222-222222222222", full_name: "Arjun Rao", gender: "male", date_of_birth: "2007-11-03", nationality: "Indian",
    passport_number: "W7654321", address: "Flat 4, Station Road, Margao, Goa 403601", course: "MBBS", father_name: "Vikram Rao", mother_name: "Lata Rao",
    aadhaar_number: "444433332222", father_passport_no: "F1112223", mother_passport_no: null },
  university: { name: "Kursk State Medical University", short_name: "KSMU", city: "Kursk", country_code: "RU", country_name: "Russia" },
  today: "2026-11-20",
  neetCategory: null,
  // Nothing saved for Russia: every pre-fill comes from the CRM (priority 2) or is entered by hand.
  profiles: personProfilesFrom([]),
};
/** Values the CRM and saved details never hold, per student. */
const MANUAL = {
  GE: { notary_date: "2026-12-05", notary_place: "Panaji", neet_year: "2026" },
  RU: { notary_date: "2026-11-20", notary_place: "Margao", neet_year: "2025", neet_category: "General", sponsor_nationality: "Indian", sponsor_aadhaar_number: "5555 6666 7777",
    deponent_aadhaar_number: "5555 6666 7777", executant_dob: "1972-01-30", executant_nationality: "Indian", executant_passport_authority: "Passport Office, Goa",
    executant_passport_issue_date: "2016-08-01", student_passport_issue_date: "2022-01-10", student_passport_expiry_date: "2032-01-09",
    deponent_nationality: "Indian", aadhaar_number: "444433332222", name_aadhaar: "ARJUN V RAO", name_passport: "ARJUN VIKRAM RAO" },
};

/** Exactly what generateAffidavit does: pre-fill for the chosen person, then every sent value as sent. */
function merged(t, ctx, sent = {}) {
  const selection = affidavitSelection(t, t.selector ? sent[t.selector.key] : undefined);
  const base = Object.fromEntries(resolveAffidavitFields(t, { ...ctx, selection }).map((f) => [f.key, f.value]));
  const out = { ...base };
  for (const [k, v] of Object.entries(sent)) if (k in base) out[k] = v ?? "";
  return out;
}
function render(t, values) {
  const check = validateAffidavitValues(t, values);
  assert.deepEqual(check.missingRequiredFields, [], `${t.slug}: missing ${check.missingRequiredFields.join(", ")}`);
  assert.deepEqual(check.errors, {}, `${t.slug}: ${JSON.stringify(check.errors)}`);
  const out = renderAffidavitDocx(read(t.templateFile), buildAffidavitRenderData(t, check.values));
  return { out, text: documentText(out), values: check.values };
}
const clean = (s) => s.replace(/\s+/g, " ");
const assertComplete = (slug, text) => {
  assert.doesNotMatch(text, /[{}]/, `${slug}: leftover tag`);
  assert.doesNotMatch(text, /\b(undefined|null|NaN)\b/, `${slug}: leaked value`);
};

// ------------------------------------------------------------------------------------------------ Originals & templates
test("six templates, each built from its OWN original PDF in the read-only archive (no fallback, no shared master)", () => {
  assert.deepEqual(AFFIDAVIT_TEMPLATES.map((t) => t.slug), TEMPLATE_SPECS.map((s) => s.slug));
  assert.equal(new Set(AFFIDAVIT_TEMPLATES.map((t) => t.originalFile)).size, 6, "one distinct original per template");
  for (const t of AFFIDAVIT_TEMPLATES) {
    assert.equal(t.originalFile, SPEC[t.slug].original, `${t.slug}: registry and builder name the same original`);
    assert.match(t.originalFile, /\.pdf$/);
    const file = path.join(ORIGINALS_DIR, t.originalFile);
    assert.ok(fs.existsSync(file), `${t.slug}: original missing: ${t.originalFile}`);
    assert.equal(fs.statSync(file).mode & 0o222, 0, `${t.slug}: original must be read-only`);
    assert.equal(fs.readFileSync(file).subarray(0, 5).toString(), "%PDF-");
    assert.equal(t.countryScope, "all", "offered to Georgia and Russia");
  }
});

for (const spec of TEMPLATE_SPECS) {
  test(`${spec.slug}: wording identical to “${spec.original}” (every word, in order; whitespace ignored)`, () => {
    const fixture = fs.readFileSync(path.join(ORIGINAL_TEXT_DIR, `${spec.slug}.txt`), "utf8");
    const live = extractPdfText(path.join(ORIGINALS_DIR, spec.original));
    if (live !== null) assert.equal(squash(live), squash(fixture), "the stored text is the PDF's own text");
    assert.equal(firstDifference(squash(originalModeText(spec)), squash(fixture)), null);
  });
}

test("the committed templates are exactly what the builder produces from the originals (deterministic, up to date)", () => {
  for (const spec of TEMPLATE_SPECS) assert.equal(sha(read(`${spec.slug}.docx`)), sha(buildDocx(spec)), `${spec.slug}: run node scripts/tokenize-affidavit-templates.mjs`);
});

test("each template keeps its own original's page setup — none is a clone of another", () => {
  const margins = (buf) => /<w:pgMar ([^/]*)\/>/.exec(docXml(buf))[1];
  const tw = (pt) => Math.round(pt * 20);
  for (const t of AFFIDAVIT_TEMPLATES) {
    const p = SPEC[t.slug].page, m = margins(read(t.templateFile));
    assert.match(m, new RegExp(`w:top="${tw(p.top)}" w:right="${tw(p.right)}" w:bottom="${tw(p.bottom)}" w:left="${tw(p.left)}"`), t.slug);
    assert.match(docXml(read(t.templateFile)), new RegExp(SPEC[t.slug].title.text), `${t.slug}: own title`);
  }
  assert.equal(new Set(AFFIDAVIT_TEMPLATES.map((t) => sha(Buffer.from(docXml(read(t.templateFile)))))).size, 6);
  assert.equal(new Set(AFFIDAVIT_TEMPLATES.map((t) => margins(read(t.templateFile)))).size >= 4, true, "different originals, different margins");
  // Photo boxes exactly where the original has one (POA and Undertaking print a plain "PHOTO" line).
  const photo = Object.fromEntries(AFFIDAVIT_TEMPLATES.map((t) => [t.slug, (docXml(read(t.templateFile)).match(/<wps:wsp>/g) ?? []).length]));
  assert.deepEqual(photo, { "financial-sponsorship": 1, "name-diversion": 1, undertaking: 0, "visa-noc": 1, "power-of-attorney": 0, "letter-of-authority": 1 });
});

test("every template parses and its tags are exactly the registry's printed fields + derived keys", () => {
  for (const t of AFFIDAVIT_TEMPLATES) {
    const tags = inspectTemplate(read(t.templateFile));
    const printed = t.fields.filter((f) => f.inDocument !== false).map((f) => f.key);
    const derived = Object.keys(t.derive?.(merged(t, GEORGIA, MANUAL.GE)) ?? {});
    const templateKeys = [...tags.values, ...tags.flags, ...Object.keys(tags.loops)].sort();
    assert.deepEqual(templateKeys, [...new Set([...printed, ...derived])].sort(), t.slug);
  }
});

// ------------------------------------------------------------------------------------------------ Rendering
for (const t of AFFIDAVIT_TEMPLATES) {
  test(`${t.slug}: renders completely for a Georgia and a Russia student, with no leftover tag or "undefined", and never mixes them`, () => {
    const ge = render(t, merged(t, GEORGIA, MANUAL.GE));
    const ru = render(t, merged(t, RUSSIA, MANUAL.RU));
    assertComplete(`${t.slug} GE`, ge.text);
    assertComplete(`${t.slug} RU`, ru.text);
    verifyRenderedDocx(ge.out);
    assert.ok(!ge.text.includes("Rao") && !ge.text.includes("Kursk"), `${t.slug}: Russia data in a Georgia document`);
    // (NOC / POA print "Tbilisi" as fixed wording of the original — the residence-permit clauses.)
    assert.ok(!ru.text.includes("Naik") && !ru.text.includes("SEU") && !ru.text.includes("Panaji"), `${t.slug}: Georgia data in a Russia document`);
    assert.ok(ge.text.includes("05/12/2026") && ru.text.includes("20/11/2026"), "notary date as DD/MM/YYYY");
  });
}

test("pre-fill: with Saved Person Details, only the notary date / place (and the NEET year) are left to type", () => {
  const left = Object.fromEntries(AFFIDAVIT_TEMPLATES.map((t) => [t.slug, validateAffidavitValues(t, merged(t, GEORGIA)).missingRequiredFields]));
  assert.deepEqual(left, {
    "financial-sponsorship": ["notary_date", "notary_place"],
    "name-diversion": ["notary_date", "notary_place"],
    undertaking: ["neet_year", "notary_date", "notary_place"],
    "visa-noc": ["notary_date", "notary_place"],
    "power-of-attorney": ["notary_date"],
    "letter-of-authority": ["notary_date", "notary_place"],
  });
});

test("priority: saved value → CRM column → manual (and Name Divergence document names come from saved details only)", () => {
  assert.deepEqual(personValue(GEORGIA, "student", "passport_name"), { value: "PRAGS RAMESH NAIK", source: "saved" });
  assert.deepEqual(personValue(RUSSIA, "student", "passport_name"), { value: "Arjun Rao", source: "crm" });
  assert.deepEqual(personValue(GEORGIA, "student", "passport_number"), { value: "Z1234567", source: "crm" });
  assert.deepEqual(personValue(RUSSIA, "father", "passport_number"), { value: "F1112223", source: "crm" });
  assert.deepEqual(personValue(RUSSIA, "father", "aadhaar_name"), { value: "Vikram Rao", source: "crm" });
  assert.equal(personValue(RUSSIA, "father", "nationality"), null, "a parent's nationality is never guessed");
  assert.equal(personValue(RUSSIA, "student", "passport_issue_date"), null);
  const nd = Object.fromEntries(resolveAffidavitFields(ND, { ...RUSSIA, selection: "Father" }).map((f) => [f.key, f]));
  assert.equal(nd.name_aadhaar.value, "", "no CRM name presented as a name “as per Aadhaar”");
  assert.equal(nd.name_passport.label, "Father’s Name as per Student’s Passport");
  const ndS = Object.fromEntries(resolveAffidavitFields(ND, { ...GEORGIA, selection: "Student" }).map((f) => [f.key, f]));
  assert.equal(ndS.name_passport.label, "Student’s Name as per Passport");
  assert.equal(ndS.name_passport.source, "saved");
});

// ------------------------------------------------------------------------------------------------ Financial Sponsorship
for (const [role, name, other] of [["Father", "Ramesh Vasant Naik", "Sunita"], ["Mother", "Sunita R Naik", "Ramesh Vasant"]]) {
  test(`Financial Sponsorship · ${role}: that parent's saved details, “I am the ${role} of”, signed by them`, () => {
    const { text } = render(FS, merged(FS, GEORGIA, { ...MANUAL.GE, sponsor_role: role }));
    const t = clean(text);
    assert.ok(t.includes(`I, ${name}, Indian National, residing at H.No. 12, Fontainhas, Panaji, Goa 403001 bearing Aadhaar Card no ${role === "Father" ? "1234 5678 9012" : "2222 3333 4444"}. I am the ${role} of PRAGS RAMESH NAIK, who is seeking admission`), t);
    assert.ok(t.includes("Program at SEU – Georgian National University, located in Tbilisi, Georgia."));
    assert.ok(t.includes("full financial support to my daughter, of PRAGS RAMESH NAIK") && t.includes("duration of her studies"));
    assert.ok(t.includes(`${name}DEPONENT`) || t.includes(`${name} DEPONENT`), "signature line");
    assert.ok(!t.includes(other));
  });
}

// ------------------------------------------------------------------------------------------------ Name Divergence
test("Name Divergence · Father: “of my daughter <student>” kept; the father's five names listed a)–e)", () => {
  const { text } = render(ND, merged(ND, GEORGIA, { ...MANUAL.GE, subject_role: "Father" }));
  const t = clean(text);
  assert.ok(t.includes("I, Mr. Ramesh Vasant Naik Indian National, R/o H.No. 12, Fontainhas, Panaji, Goa 403001, do hereby solemnly affirm"), t);
  assert.ok(t.includes("That my name is mentioned as RAMESH VASANT NAIK on the Indian Passport bearing No. Z1234567 of my daughter PRAGS RAMESH NAIK."));
  assert.ok(t.includes("namely Aadhaar Card bearing No. 1234 5678 9012"));
  assert.ok(t.includes("That my name is mentioned as RAMESH V NAIK on my PAN Card bearing No. ABCDE1234F."));
  assert.ok(t.includes("Higher Secondary School Certificate Examination Mark Sheet of my daughter PRAGS RAMESH NAIK."));
  assert.ok(t.includes("a)RAMESH VASANT NAIKb)Ramesh Vasant Naik andc)RAMESH V NAIKd)RAMESH NAIKe)R V NAIK"), t);
  assert.ok(t.includes("by my full name as per my Aadhaar Card, i.e., Ramesh Vasant Naik."));
});

test("Name Divergence · Mother: only the clauses she has names for (PAN / marksheet clauses dropped, list renumbered)", () => {
  const { out, text } = render(ND, merged(ND, GEORGIA, { ...MANUAL.GE, subject_role: "Mother" }));
  const t = clean(text);
  assert.ok(t.includes("I, Mrs. Sunita R Naik Indian National"));
  assert.ok(t.includes("SUNITA RAMESH NAIK on the Indian Passport bearing No. Z1234567 of my daughter PRAGS RAMESH NAIK."));
  assert.ok(!t.includes("PAN Card") && !t.includes("Mark Sheet") && !t.includes("Bank Statement"));
  assert.ok(t.includes("a)SUNITA RAMESH NAIK andb)Sunita R Naik"), t);
  assert.equal((docXml(out).match(/<w:numPr>/g) ?? []).length, 5, "Word renumbers the remaining clauses 1–5");
});

test("Name Divergence · Student: the student swears; the “of my daughter …” phrases are dropped and nothing else", () => {
  const { text } = render(ND, merged(ND, GEORGIA, { ...MANUAL.GE, subject_role: "Student" }));
  const t = clean(text);
  assert.ok(t.includes("I, Ms. PRAGYA NAIK Indian National"));
  assert.ok(t.includes("That my name is mentioned as PRAGS RAMESH NAIK on the Indian Passport bearing No. Z1234567."), t);
  assert.ok(!t.includes("of my daughter"));
  assert.ok(t.includes("That my name is mentioned as PRAGS R NAIK on the Bank Statement."));
  assert.ok(t.includes("a)PRAGS RAMESH NAIKb)PRAGYA NAIK andc)PRAGS R NAIK"), t);
});

test("Name Divergence: identical names, or a PAN name without its number, are caught (never invented)", () => {
  const same = validateAffidavitValues(ND, { ...merged(ND, GEORGIA, { ...MANUAL.GE, subject_role: "Student" }), name_aadhaar: "PRAGS RAMESH NAIK", name_bank_statement: "" });
  assert.match(same.errors.subject_role, /identical/);
  const pan = validateAffidavitValues(ND, { ...merged(ND, GEORGIA, { ...MANUAL.GE, subject_role: "Father" }), pan_number: "" });
  assert.match(pan.errors.pan_number, /PAN Card No/);
  assert.equal(ND.fields.filter((f) => NAME_DIVERGENCE_NAME_KEYS.includes(f.key)).length, 5);
});

test("051 · Name Divergence · Student: the marksheet name comes from the Class 12th Marksheet (verified OCR → unreviewed → saved → blank, never a CRM name)", () => {
  // Every document keeps its own spelling: passport (saved) · Aadhaar (saved) · PAN · marksheet (OCR) · bank statement (saved).
  const parentOcr = { student: { marksheet_name: { value: "NAIK PRAGS R.", source: "ocr_verified" }, pan_name: { value: "PRAGS R NAIK", source: "ocr_extracted" } } };
  const sent = { ...MANUAL.GE, subject_role: "Student", pan_number: "CDEPN3456M" };
  const fields = Object.fromEntries(resolveAffidavitFields(ND, { ...GEORGIA, parentOcr, selection: "Student" }).map((f) => [f.key, f]));
  assert.deepEqual([fields.name_marksheet.value, fields.name_marksheet.source], ["NAIK PRAGS R.", "ocr_verified"]);
  assert.equal(fields.name_marksheet.label, "Student’s Name as per Marksheet");
  const { text } = render(ND, merged(ND, { ...GEORGIA, parentOcr }, sent));
  const t = clean(text);
  assert.ok(t.includes("NAIK PRAGS R.") && t.includes("Mark Sheet"), t);
  assert.ok(t.includes("a)PRAGS RAMESH NAIKb)PRAGYA NAIK andc)PRAGS R NAIKd)NAIK PRAGS R.e)PRAGS R NAIK"), t);
  // Inline edit applies to this affidavit only.
  const edited = render(ND, merged(ND, { ...GEORGIA, parentOcr }, { ...sent, name_marksheet: "PRAGS NAIK (HSC)" }));
  assert.ok(clean(edited.text).includes("PRAGS NAIK (HSC)") && !clean(edited.text).includes("NAIK PRAGS R."));
  // No marksheet read and nothing saved → blank (the clause is dropped); the CRM full name is never used.
  const none = Object.fromEntries(resolveAffidavitFields(ND, { ...RUSSIA, selection: "Student" }).map((f) => [f.key, f]));
  assert.equal(none.name_marksheet.value, "");
  assert.equal(none.name_marksheet.source, "manual");
  // Saved value is the manual tier when no scan exists.
  const saved = Object.fromEntries(resolveAffidavitFields(ND, { ...GEORGIA, profiles: personProfilesFrom([...GEORGIA_PROFILES.slice(1),
    { ...GEORGIA_PROFILES[0], marksheet_name: "PRAGS NAIK" }]), selection: "Student" }).map((f) => [f.key, f]));
  assert.deepEqual([saved.name_marksheet.value, saved.name_marksheet.source], ["PRAGS NAIK", "saved"]);
  // A Father subject never takes the student's marksheet read.
  const father = Object.fromEntries(resolveAffidavitFields(ND, { ...GEORGIA, parentOcr, selection: "Father" }).map((f) => [f.key, f]));
  assert.equal(father.name_marksheet.value, "RAMESH NAIK", "the father's own saved value");
});

// ------------------------------------------------------------------------------------------------ Undertaking · NOC · POA · LOA
test("Undertaking: student's details, parents' Aadhaar names, NEET year in clauses 1/2/4 and the NMC percentile for the category", () => {
  const { text } = render(UT, merged(UT, GEORGIA, MANUAL.GE));
  const t = clean(text);
  assert.ok(t.includes("I, Ms PRAGS RAMESH NAIK daughter of Mr. Ramesh Vasant Naik and Mrs Sunita R Naik, Indian National, Major of age, R/O H.No. 12, Fontainhas, Panaji, Goa 403001, holding Indian Passport Bearing no:Z1234567, do hereby"), t);
  assert.equal((t.match(/2026/g) ?? []).length >= 3, true);
  assert.ok(t.includes("Minimum 40th Percentile (OBC-NCL Category)"), "OBC-NCL → 40th");
  const general = clean(render(UT, merged(UT, GEORGIA, { ...MANUAL.GE, neet_category: "General-PwD" })).text);
  assert.ok(general.includes("Minimum 45th Percentile (General-PwD Category)"));
  assert.ok(t.includes("at SEU – Georgian National University in Tbilisi, Georgia"));
});

for (const role of ["Father", "Mother"]) {
  test(`NOC · ${role}: that parent swears; the student's passport dates print as DD/MM/YYYY`, () => {
    const { text } = render(NOC, merged(NOC, GEORGIA, { ...MANUAL.GE, person_role: role }));
    const t = clean(text);
    const name = role === "Father" ? "Ramesh Vasant Naik" : "Sunita R Naik";
    assert.ok(t.includes(`I, ${name} bearing Aadhaar Card no: ${role === "Father" ? "1234 5678 9012" : "2222 3333 4444"}, Major of age R/o`), t);
    assert.ok(t.includes("Date of issue: 01/03/2023, Date of Expiry: 28/02/2033"));
    assert.ok(t.includes("I state that my Daughter PRAGS RAMESH NAIK."), t);
    assert.ok(t.includes("enroll her at the SEU – Georgian National University"));
  });
}
test("NOC · Student: refused with a clear message (the original is sworn by a parent)", () => {
  const check = validateAffidavitValues(NOC, merged(NOC, GEORGIA, { ...MANUAL.GE, person_role: "Student" }));
  assert.match(check.errors.person_role, /sworn by a parent/);
});

test("Power of Attorney: executant's passport issuing authority AND issue date, student's passport dates, Mother option", () => {
  const t = clean(render(POA, merged(POA, GEORGIA, MANUAL.GE)).text);
  assert.ok(t.includes("I, Ramesh Vasant Naik Major of age residing at H.No. 12, Fontainhas, Panaji, Goa 403001 born on 15/06/1975, Indian Citizen with Passport No: N7654321 Issued by Regional Passport Office, Panaji, on 02/04/2018, do hereby"), t);
  assert.ok(t.includes("I am the Father of PRAGS RAMESH NAIK, who is Major of age born on 12/04/2008,"));
  assert.ok(t.includes("Date of Issue: 01/03/2023") && t.includes("Date of Expiry : 28/02/2033"));
  assert.ok(t.includes("act in my daughter’s capacity"));
  const m = clean(render(POA, merged(POA, GEORGIA, { ...MANUAL.GE, parent_relation: "Mother" })).text);
  assert.ok(m.includes("I, Sunita R Naik Major of age") && m.includes("Passport No: M1234567 Issued by Regional Passport Office, Panaji, on 10/05/2019") && m.includes("I am the Mother of"));
});

test("Letter of Authority: the student's own details; D3 visa wording kept", () => {
  const t = clean(render(LOA, merged(LOA, RUSSIA, MANUAL.RU)).text);
  assert.ok(t.includes("I ,the undersigned Arjun Rao Major of age, Date of Birth 03/11/2007, Indian National, Flat 4, Station Road, Margao, Goa 403601, holding Indian passport bearing no: W7654321 do here by"), t);
  assert.ok(t.includes("studies at Kursk State Medical University located in Kursk, Russia"));
});

// ------------------------------------------------------------------------------------------------ Review edits
test("review edits override every pre-fill and never mutate the saved details or the CRM row", () => {
  const before = JSON.stringify(GEORGIA);
  for (const t of AFFIDAVIT_TEMPLATES) {
    const base = merged(t, GEORGIA, MANUAL.GE);
    const edits = {};
    for (const f of t.fields) {
      if (f.inDocument === false || f.type !== "text" || !base[f.key] || f.format === "aadhaar" || f.key === "neet_year" || f.key === "pan_number") continue;
      edits[f.key] = `EDITED ${f.key.toUpperCase()}`.slice(0, f.maxLength);
    }
    const { text, values } = render(t, merged(t, GEORGIA, { ...MANUAL.GE, ...edits }));
    for (const [k, v] of Object.entries(edits)) {
      assert.equal(values[k], v);
      if (t.fields.find((f) => f.key === k).onlyFor?.length) continue;
      assert.ok(text.includes(v), `${t.slug}: edit of ${k} not printed`);
    }
  }
  assert.equal(JSON.stringify(GEORGIA), before);
});

test("switching person swaps untouched pre-fills, keeps what staff typed", () => {
  const presets = affidavitPresets(FS, GEORGIA);
  const start = merged(FS, GEORGIA, { sponsor_role: "Father" });
  const typed = { ...start, sponsor_nationality: "Indian (typed)" };
  const next = switchAffidavitSelection(presets, typed, "Mother");
  assert.equal(next.sponsor_role, "Mother");
  assert.equal(next.sponsor_name, "Sunita R Naik");
  assert.equal(next.sponsor_aadhaar_number, "222233334444");
  assert.equal(next.signature_name, "Sunita R Naik");
  assert.equal(next.sponsor_nationality, "Indian (typed)");
  assert.equal(presets.options.Mother.labels.sponsor_name, "Mother’s Name (as per Aadhaar Card)");
  assert.equal(affidavitPresets(LOA, GEORGIA), null, "no selector, no presets");
  const nd = affidavitPresets(ND, GEORGIA);
  assert.equal(nd.options.Student.active.child_relation, false);
  assert.equal(nd.options.Father.active.child_relation, true);
});

// ------------------------------------------------------------------------------------------------ Helpers
test("refuses invalid values (bad option, date, Aadhaar, braces, unknown keys)", () => {
  const bad = validateAffidavitValues(FS, { ...merged(FS, GEORGIA, MANUAL.GE), sponsor_aadhaar_number: "1234", notary_date: "2026-02-30",
    child_relation: "nephew", sponsor_name: "{student_name}", sponsor_nationality: "undefined", extra_field: "x" });
  assert.deepEqual(Object.keys(bad.errors).sort(), ["child_relation", "notary_date", "sponsor_aadhaar_number", "sponsor_name", "sponsor_nationality"]);
  assert.deepEqual(bad.unknownKeys, ["extra_field"]);
  assert.throws(() => verifyRenderedDocx(read(FS.templateFile)), (e) => e.code === "OUTPUT_INVALID");
});

test("render: a value inside a switched-off condition is not required; a printed one is", () => {
  const data = buildAffidavitRenderData(ND, validateAffidavitValues(ND, merged(ND, GEORGIA, { ...MANUAL.GE, subject_role: "Student", student_name: "", child_relation: "" })).values);
  assert.doesNotThrow(() => renderAffidavitDocx(read(ND.templateFile), data));
  assert.throws(() => renderAffidavitDocx(read(ND.templateFile), { ...data, is_parent: true }),
    (e) => e instanceof AffidavitRenderError && e.code === "PLACEHOLDER_UNRESOLVED" && e.keys.includes("student_name"));
});

test("every render starts from the untouched template file", () => {
  const before = AFFIDAVIT_TEMPLATES.map((t) => sha(read(t.templateFile)));
  for (const t of AFFIDAVIT_TEMPLATES) render(t, merged(t, GEORGIA, MANUAL.GE));
  assert.deepEqual(AFFIDAVIT_TEMPLATES.map((t) => sha(read(t.templateFile))), before);
});

test("formatting: Indian dates, grouped Aadhaar numbers, adult on the 18th birthday", () => {
  assert.equal(formatAffidavitValue({ format: "date_in" }, "2026-01-09"), "09/01/2026");
  assert.equal(formatAffidavitValue({ format: "aadhaar" }, "123456789012"), "1234 5678 9012");
  assert.equal(formatAffidavitValue({ format: "aadhaar" }, "1234-5678-9012"), "1234 5678 9012");
  assert.equal(formatAffidavitValue({ format: "upper" }, "abcde1234f"), "ABCDE1234F");
  assert.equal(isAdultOn("2008-12-05", "2026-12-05"), true);
  assert.equal(isAdultOn("2008-12-06", "2026-12-05"), false);
  assert.equal(templateAppliesTo(FS, "RU") && templateAppliesTo(FS, "GE"), true);
});

test("download names use the capitalised student-name helper, with -v2 from the second version", () => {
  const name = (t, format, version) => buildDownloadFilename({ studentName: "Prags", documentName: t.downloadName,
    fileName: `affidavits/x/y/${t.slug}.${format}`, suffix: version > 1 ? `v${version}` : null });
  assert.equal(name(FS, "docx", 1), "Prags-financial-sponsorship-affidavit.docx");
  assert.equal(name(FS, "docx", 2), "Prags-financial-sponsorship-affidavit-v2.docx");
  assert.deepEqual(AFFIDAVIT_TEMPLATES.slice(1).map((t) => name(t, "pdf", 1)), ["Prags-name-diversion-affidavit.pdf", "Prags-undertaking-affidavit.pdf",
    "Prags-visa-noc-affidavit.pdf", "Prags-power-of-attorney.pdf", "Prags-letter-of-authority.pdf"]);
});

test("PDF: no converter configured → 'unavailable' (never a rebuilt lookalike); LibreOffice, when installed, gives a real PDF", async (t) => {
  const saved = { url: process.env.AFFIDAVIT_PDF_CONVERTER_URL, cc: process.env.CLOUDCONVERT_API_KEY };
  delete process.env.AFFIDAVIT_PDF_CONVERTER_URL; delete process.env.CLOUDCONVERT_API_KEY;
  try {
    const soffice = await findLibreOffice();
    for (const tpl of soffice ? AFFIDAVIT_TEMPLATES : [FS]) {
      const result = await convertDocxToPdf(render(tpl, merged(tpl, RUSSIA, MANUAL.RU)).out, tpl.slug);
      if (!soffice) {
        assert.equal(result.status, "unavailable");
        assert.match(result.error, /LibreOffice|AFFIDAVIT_PDF_CONVERTER_URL|CLOUDCONVERT_API_KEY/);
        t.diagnostic("LibreOffice is not installed here: real-PDF check skipped.");
        return;
      }
      assert.equal(result.status, "ready", result.error);
      assert.ok(result.pdf.length > 1000 && isPdf(result.pdf));
    }
  } finally {
    if (saved.url !== undefined) process.env.AFFIDAVIT_PDF_CONVERTER_URL = saved.url;
    if (saved.cc !== undefined) process.env.CLOUDCONVERT_API_KEY = saved.cc;
  }
});

test("download / preview endpoints keep their routes (DOCX always, PDF only when ready)", () => {
  assert.deepEqual(affidavitEndpoints({ id: "abc", pdf_status: "ready" }), {
    docx: { preview: "/api/affidavits/abc/download?format=docx&mode=preview", download: "/api/affidavits/abc/download?format=docx&mode=download",
      stream: "/api/affidavits/abc/download?format=docx&mode=stream" },
    pdf: { preview: "/api/affidavits/abc/download?format=pdf&mode=preview", download: "/api/affidavits/abc/download?format=pdf&mode=download" },
  });
  assert.equal(affidavitEndpoints({ id: "abc", pdf_status: "unavailable" }).pdf, null);
});
