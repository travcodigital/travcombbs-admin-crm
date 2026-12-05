// Node unit checks for the Student Affidavit Generator (042 + 043): the six templates built from one shared legal
// layout (A4, photo box, numbered clauses, verification + signature block), exact DOCX rendering for Georgia and
// Russia students, Name Diversion for all four persons (saved names → table), value validation / formatting, student
// isolation, download names / endpoints and (when LibreOffice is installed) real PDF output.
// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import PizZip from "pizzip";
import {
  AFFIDAVIT_MASTER_FILE, AFFIDAVIT_TEMPLATES, NAME_DIVERSION_DOCUMENTS, affidavitEndpoints, applySavedNames, buildAffidavitRenderData,
  formatAffidavitValue, getAffidavitTemplate, isAdultOn, nameDiversionPresets, nameDiversionProfilesFrom, resolveAffidavitFields,
  templateAppliesTo, validateAffidavitValues,
} from "../src/lib/affidavits/registry.ts";
import {
  AffidavitRenderError, documentText, inspectTemplate, listTemplatePlaceholders, renderAffidavitDocx, verifyRenderedDocx,
} from "../src/lib/affidavits/render.ts";
import { buildDownloadFilename } from "../src/lib/download-filename.ts";
import { convertDocxToPdf, findLibreOffice, isPdf } from "../src/lib/affidavits/pdf.ts";

const DIR = new URL("../templates/affidavits/", import.meta.url);
const read = (name) => fs.readFileSync(new URL(name, DIR));
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const docXml = (buf) => new PizZip(buf).file("word/document.xml").asText();
const count = (s, re) => (s.match(re) ?? []).length;
const MASTER = read(`originals/${AFFIDAVIT_MASTER_FILE}`);
const FS = getAffidavitTemplate("financial-sponsorship");
const ND = getAffidavitTemplate("name-diversion");
const EXPECTED_SLUGS = ["financial-sponsorship", "name-diversion", "undertaking", "visa-noc", "power-of-attorney", "letter-of-authority"];

// ------------------------------------------------------------------------------------------------ Fixtures
const GEORGIA = {
  student: { id: "11111111-1111-4111-8111-111111111111", full_name: "Prags Naik", gender: "female", date_of_birth: "2008-04-12", nationality: "Indian",
    passport_number: "Z1234567", address: "H.No. 12, Fontainhas, Panaji, Goa 403001", city: "Panaji", state: "Goa", course: "MBBS", intake: "2026",
    academic_year: "2026-27", father_name: "Ramesh Naik", mother_name: "Sunita Naik", father_phone: null, mother_phone: null, aadhaar_number: "999988887777" },
  university: { name: "SEU – Georgian National University", short_name: "SEU", city: "Tbilisi", country_code: "GE", country_name: "Georgia" },
  today: "2026-12-05",
  nameDiversion: { role: "student", profiles: nameDiversionProfilesFrom([
    { person_role: "student", passport_name: "PRAGS RAMESH NAIK", aadhaar_name: "PRAGYA NAIK", pan_name: null, bank_statement_name: "PRAGS R NAIK" },
    { person_role: "mother", passport_name: "SUNITA RAMESH NAIK", aadhaar_name: "SUNITA NAIK" },
    { person_role: "father", passport_name: "RAMESH VASANT NAIK", pan_name: "RAMESH V NAIK" },
    { person_role: "sponsor", aadhaar_name: "SANJAY KAMAT", bank_statement_name: "SANJAY K KAMAT", pan_name: "  " },
  ]) },
};
const RUSSIA = {
  student: { id: "22222222-2222-4222-8222-222222222222", full_name: "Arjun Rao", gender: "male", date_of_birth: "2007-11-03", nationality: "Indian",
    passport_number: "W7654321", address: "Flat 4, Station Road, Margao, Goa 403601", city: "Margao", state: "Goa", course: "MBBS", intake: "2026",
    academic_year: "2026-27", father_name: "Vikram Rao", mother_name: "Lata Rao", father_phone: null, mother_phone: null, aadhaar_number: "444433332222" },
  university: { name: "Kursk State Medical University", short_name: "KSMU", city: "Kursk", country_code: "RU", country_name: "Russia" },
  today: "2026-11-20",
  nameDiversion: { role: "student", profiles: nameDiversionProfilesFrom([
    { person_role: "student", passport_name: "ARJUN VIKRAM RAO", aadhaar_name: "ARJUN V RAO" },
    { person_role: "father", passport_name: "VIKRAM RAO", aadhaar_name: "VIKRAM S RAO", pan_name: "VIKRAM SHANKAR RAO", bank_statement_name: "V S RAO" },
  ]) },
};
/** Manual values per student (the CRM never holds these). Every manual key of every template must be listed. */
const MANUAL = {
  GE: { sponsor_nationality: "Indian", sponsor_aadhaar_number: "1234 5678 9012", deponent_nationality: "Indian", deponent_aadhaar_number: "1234 5678 9012",
    executant_nationality: "Indian", executant_aadhaar_number: "1234 5678 9012", notary_date: "2026-12-05", notary_place: "Panaji",
    undertaking_terms: "my daughter shall abide by the rules of the university", attorney_name: "Sanjay Kamat", attorney_designation: "Uncle of the student",
    attorney_id_type: "PAN Card", attorney_id_number: "ABCDE1234F", attorney_address: "Porvorim, Goa", attorney_scope: "apostille and attestation of documents",
    representative_name: "Sanjay Kamat", representative_designation: "Uncle of the student", representative_id_type: "Aadhaar Card",
    representative_id_number: "8888 7777 6666", documents_covered: "Class 10th and 12th Marksheets" },
  RU: { sponsor_nationality: "Indian", sponsor_aadhaar_number: "5555 6666 7777", deponent_nationality: "Indian", deponent_aadhaar_number: "5555 6666 7777",
    executant_nationality: "Indian", executant_aadhaar_number: "5555 6666 7777", notary_date: "2026-11-20", notary_place: "Margao",
    undertaking_terms: "my son shall return to India after completing the course", attorney_name: "Meera Shetty", attorney_designation: "Aunt of the student",
    attorney_id_type: "Passport", attorney_id_number: "K1112223", attorney_address: "Vasco, Goa", attorney_scope: "embassy submission of the visa file",
    representative_name: "Meera Shetty", representative_designation: "Aunt of the student", representative_id_type: "Passport",
    representative_id_number: "K1112223", documents_covered: "Birth Certificate and its apostille" },
};
/** Name Diversion in the generic tests: the father swears about the student's names, so every value is printed. */
const ndFather = (ctx, manual) => ({ deponent_relation: "Father", deponent_name: ctx.student.father_name, signature_name: ctx.student.father_name,
  deponent_nationality: manual.deponent_nationality, deponent_aadhaar_number: manual.deponent_aadhaar_number });
const valuesFor = (t, ctx, manual, extra = {}) => {
  const resolved = Object.fromEntries(resolveAffidavitFields(t, ctx).map((f) => [f.key, f.value]));
  const values = { ...resolved, ...(t.slug === "name-diversion" ? ndFather(ctx, manual) : {}), ...extra };
  for (const f of t.fields) if (!values[f.key] && manual[f.key]) values[f.key] = manual[f.key];
  return values;
};
const render = (t, values) => {
  const check = validateAffidavitValues(t, values);
  assert.deepEqual(check.missingRequiredFields, [], `${t.slug}: missing ${check.missingRequiredFields}`);
  assert.deepEqual(check.errors, {}, `${t.slug}: invalid values`);
  return { out: renderAffidavitDocx(read(t.templateFile), buildAffidavitRenderData(t, check.values)), data: buildAffidavitRenderData(t, check.values) };
};
const CASES = [["Georgia", GEORGIA, MANUAL.GE], ["Russia", RUSSIA, MANUAL.RU]];

// ------------------------------------------------------------------------------------------------ Templates & master
test("the registry holds the six CRM affidavit types, each mapped to a real georgia_v2 checklist code", () => {
  assert.deepEqual(AFFIDAVIT_TEMPLATES.map((t) => t.slug), EXPECTED_SLUGS);
  assert.deepEqual(AFFIDAVIT_TEMPLATES.map((t) => t.dmsCode),
    ["FINANCIAL_SPONSOR", "NAME_DIVERSION", "UNDERTAKING", "VISA_NOC", "POWER_OF_ATTORNEY", "LETTER_OF_AUTHORITY"]);
  for (const t of AFFIDAVIT_TEMPLATES) {
    assert.ok(templateAppliesTo(t, "GE") && templateAppliesTo(t, "RU"), `${t.slug}: no country lockout`);
  }
});

test("every template parses with zero tag errors and its tags match the registry's printed fields + derived keys exactly", () => {
  assert.equal(listTemplatePlaceholders(MASTER).length, 0, "the archived master carries no placeholders");
  for (const t of AFFIDAVIT_TEMPLATES) {
    const tags = inspectTemplate(read(t.templateFile));
    const data = buildAffidavitRenderData(t, validateAffidavitValues(t, valuesFor(t, GEORGIA, MANUAL.GE)).values);
    const used = [...tags.values, ...tags.flags, ...Object.keys(tags.loops)].sort();
    assert.deepEqual(used, Object.keys(data).sort(), `${t.slug}: tags ↔ render data`);
    for (const f of t.fields) assert.ok(f.inDocument === false || tags.values.includes(f.key), `${t.slug}: ${f.key} printed`);
    assert.equal(new Set(t.fields.map((f) => f.key)).size, t.fields.length, `${t.slug}: unique keys`);
    assert.equal(count(docXml(read(t.templateFile)), /w:highlight/g), 0, `${t.slug}: no highlight`);
  }
  assert.deepEqual(inspectTemplate(read(ND.templateFile)).loops, { name_rows: ["document", "name"] });
  assert.deepEqual(inspectTemplate(read(ND.templateFile)).flags.sort(), ["deponent_is_student", "subject_is_deponent"]);
});

test("every template uses the shared legal layout: A4, margins, Times New Roman, photo box, numbered clauses, verification + signature, footer", () => {
  for (const t of AFFIDAVIT_TEMPLATES) {
    const zip = new PizZip(read(t.templateFile));
    const x = docXml(read(t.templateFile));
    const sect = x.match(/<w:sectPr[ >].*<\/w:sectPr>/s)[0];
    assert.match(sect, /<w:pgSz w:w="11906" w:h="16838"/, `${t.slug}: A4`);
    assert.match(sect, /<w:pgMar w:top="1584" w:right="1440" w:bottom="1440" w:left="1440"/, `${t.slug}: margins`);
    assert.ok(!x.includes("Cont’d") && !x.includes("-2-"), `${t.slug}: no manual continuation text`);
    // Typography: Times New Roman everywhere, 11.5 pt body, 15 pt bold title with a 1 pt rule, justified body.
    const fonts = new Set([...zip.file("word/styles.xml").asText().matchAll(/w:ascii="([^"]+)"/g), ...x.matchAll(/w:ascii="([^"]+)"/g)].map((m) => m[1]));
    assert.ok(fonts.has("Times New Roman") && [...fonts].every((f) => f === "Times New Roman" || f === "Calibri" || f === "Cambria"), `${t.slug}: fonts ${[...fonts]}`);
    assert.ok(x.includes('<w:sz w:val="23"/>') && x.includes('<w:sz w:val="30"/>') && x.includes('<w:jc w:val="both"/>'));
    assert.match(x, /<w:bottom w:val="single" w:color="1E293B" w:sz="8"/, `${t.slug}: title rule`);
    assert.ok(x.includes(t.name.toUpperCase()), `${t.slug}: title`);
    // Photo box: exactly 35 × 45 mm, 0.75 pt #475569 border, muted 8.5 pt label.
    assert.match(x, /<w:trHeight w:val="2551" w:hRule="exact"\/>/, `${t.slug}: 45 mm box`);
    assert.match(x, /<w:tcW w:type="dxa" w:w="1984"\/>/, `${t.slug}: 35 mm box`);
    assert.match(x, /w:color="475569" w:sz="6"/, `${t.slug}: box border`);
    assert.ok(x.includes(`AFFIX PASSPORT SIZE PHOTOGRAPH OF ${t.photoLabel}`), `${t.slug}: photo label`);
    // Numbered clauses with a hanging indent, the closing block kept together, page numbers in the footer.
    assert.ok(count(x, /<w:numPr>/g) >= 3, `${t.slug}: numbered clauses`);
    assert.match(zip.file("word/numbering.xml").asText(), /<w:ind w:left="504" w:hanging="504"\/>/);
    assert.ok(x.includes(t.signatureLabel === "DEPONENT" ? ">VERIFICATION<" : ">EXECUTION<"), `${t.slug}: closing heading`);
    assert.ok(x.includes("<w:cantSplit/>") && x.includes("<w:keepNext/>"), `${t.slug}: kept together`);
    assert.ok(x.includes(`>${t.signatureLabel}<`) && x.includes(">Place: <") && x.includes(">Date: <"), `${t.slug}: signature block`);
    const footer = Object.keys(zip.files).filter((n) => /^word\/footer\d*\.xml$/.test(n)).map((n) => zip.file(n).asText()).join("");
    assert.ok(footer.includes("PAGE") && footer.includes("NUMPAGES") && footer.includes('<w:sz w:val="18"/>'), `${t.slug}: page numbers`);
  }
  assert.deepEqual(AFFIDAVIT_TEMPLATES.map((t) => `${t.slug}:${t.photoLabel}/${t.signatureLabel}`), [
    "financial-sponsorship:PARENT/DEPONENT", "name-diversion:DEPONENT/DEPONENT", "undertaking:DEPONENT/DEPONENT",
    "visa-noc:PARENT/DEPONENT", "power-of-attorney:EXECUTANT/EXECUTANT", "letter-of-authority:EXECUTANT/EXECUTANT"]);
  // Name Diversion's bordered table: shaded header, thin slate borders, a single loop row.
  const nd = docXml(read(ND.templateFile));
  assert.ok(nd.includes(">OFFICIAL DOCUMENT<") && nd.includes(">NAME RECORDED<") && nd.includes('w:fill="F1F5F9"') && nd.includes('w:color="CBD5E1"'));
  assert.ok(nd.includes("{#name_rows}{document}") && nd.includes("{/name_rows}") && nd.includes("<w:tblHeader/>"));
});

// ------------------------------------------------------------------------------------------------ Rendering
for (const t of AFFIDAVIT_TEMPLATES) {
  for (const [country, ctx, manual] of CASES) {
    test(`${t.slug} · ${country}: every value lands in the document, emphasised, with nothing left over`, () => {
      const { out, data } = render(t, valuesFor(t, ctx, manual));
      verifyRenderedDocx(out, Object.values(data));
      const text = documentText(out);
      assert.ok(!/[{}]/.test(text) && !/\bundefined\b/.test(text) && !/\bnull\b/.test(text));
      for (const [key, value] of Object.entries(data)) {
        if (typeof value === "string") assert.ok(text.includes(value), `${t.slug}: ${key} = "${value}" missing`);
      }
      if ("university_location" in data) assert.ok(text.includes(`${ctx.university.city}, ${ctx.university.country_name}`), "university location resolved");
      assert.ok(text.includes(t.name.toUpperCase()), "title");
      const x = docXml(out);
      assert.ok(!x.includes("{") && !x.includes("}"), "no tag left in the XML");
      // The student's name is written in a bold run.
      if (data.student_name) assert.ok(new RegExp(`<w:rPr>(?:(?!</w:rPr>).)*<w:b/>(?:(?!</w:rPr>).)*</w:rPr><w:t xml:space="preserve">${data.student_name}</w:t>`).test(x));
    });
  }

  test(`${t.slug}: refuses every missing required field with its exact key`, () => {
    const full = valuesFor(t, GEORGIA, MANUAL.GE);
    for (const f of t.fields.filter((x) => x.required)) {
      const check = validateAffidavitValues(t, { ...full, [f.key]: "  " });
      assert.deepEqual(check.missingRequiredFields, [f.key]);
    }
    const data = buildAffidavitRenderData(t, validateAffidavitValues(t, full).values);
    delete data.notary_place;
    assert.throws(() => renderAffidavitDocx(read(t.templateFile), data),
      (e) => e instanceof AffidavitRenderError && e.code === "PLACEHOLDER_UNRESOLVED" && e.keys.includes("notary_place"));
  });

  test(`${t.slug}: a Georgia and a Russia student never share data`, () => {
    const ge = documentText(render(t, valuesFor(t, GEORGIA, MANUAL.GE)).out);
    const ru = documentText(render(t, valuesFor(t, RUSSIA, MANUAL.RU)).out);
    for (const leak of ["Prags", "Ramesh", "Fontainhas", "Z1234567", "Tbilisi", "Georgia", "1234 5678 9012", "Panaji"]) assert.ok(!ru.includes(leak), `RU leaked ${leak}`);
    for (const leak of ["Arjun", "Vikram", "Margao", "W7654321", "Kursk", "Russia", "5555 6666 7777"]) assert.ok(!ge.includes(leak), `GE leaked ${leak}`);
  });
}

test("every manual field of every template is entered by staff: the CRM never invents legal data", () => {
  const neverFromCrm = ["sponsor_nationality", "sponsor_aadhaar_number", "deponent_nationality", "deponent_aadhaar_number",
    "executant_nationality", "notary_date", "notary_place", "undertaking_terms", "attorney_name", "attorney_designation", "attorney_id_type", "attorney_id_number",
    "attorney_address", "attorney_scope", "representative_name", "representative_designation", "representative_id_type",
    "representative_id_number", "documents_covered"];
  for (const t of AFFIDAVIT_TEMPLATES) {
    for (const f of resolveAffidavitFields(t, GEORGIA)) {
      // The Letter of Authority's executant is the student: their own nationality / Aadhaar come from the CRM.
      if (t.slug === "letter-of-authority" && f.key.startsWith("executant_")) continue;
      // Name Diversion's deponent follows the chosen person (an adult student swears for themself): tested below.
      if (t.slug === "name-diversion" && f.key.startsWith("deponent_")) continue;
      if (neverFromCrm.includes(f.key)) assert.equal(f.source, "manual", `${t.slug}.${f.key} must be manual`);
      else if (!f.required) continue;
      else assert.ok(f.key in MANUAL.GE || f.source === "crm", `${t.slug}.${f.key}: neither CRM nor a manual fixture`);
    }
  }
  // The student's own Aadhaar is never used as a parent's.
  for (const t of AFFIDAVIT_TEMPLATES.filter((x) => x.slug !== "letter-of-authority" && x.slug !== "name-diversion")) {
    assert.ok(!resolveAffidavitFields(t, GEORGIA).some((f) => f.value === "999988887777"), t.slug);
  }
  const loa = Object.fromEntries(resolveAffidavitFields(getAffidavitTemplate("letter-of-authority"), GEORGIA).map((f) => [f.key, f.value]));
  assert.equal(loa.executant_aadhaar_number, "999988887777");
  assert.equal(loa.executant_nationality, "Indian");
  // Missing CRM data stays empty (manual) instead of being guessed.
  const bare = { ...GEORGIA, student: { ...GEORGIA.student, gender: null, father_name: null, passport_number: null, date_of_birth: null },
    university: { ...GEORGIA.university, city: null } };
  const noc = Object.fromEntries(resolveAffidavitFields(getAffidavitTemplate("visa-noc"), bare).map((f) => [f.key, f.value]));
  for (const key of ["child_relation", "pronoun_possessive", "deponent_name", "deponent_relation", "student_passport_number", "student_dob", "university_location", "signature_name"]) {
    assert.equal(noc[key], "", `${key} stays manual`);
  }
});

// ------------------------------------------------------------------------------------------------ Financial Sponsorship (master wording)
test("Financial Sponsorship keeps the master's exact wording (Georgia) and only the location changes for Russia", () => {
  const ge = documentText(render(FS, valuesFor(FS, GEORGIA, MANUAL.GE)).out);
  assert.ok(ge.includes("I, Ramesh Naik, Indian National, residing at H.No. 12, Fontainhas, Panaji, Goa 403001 bearing Aadhaar Card no 1234 5678 9012. I am the Father of Prags Naik, who is seeking admission to the MBBS Program at SEU – Georgian National University, located in Tbilisi, Georgia."));
  assert.ok(ge.includes("to my daughter, of Prags Naik, towards all educational expenses"));
  assert.ok(ge.includes("necessary for her education, maintenance, and welfare while pursuing her studies abroad."));
  assert.ok(ge.includes("in connection with her admission, student visa application, and any other related requirements."));
  assert.ok(ge.includes("VERIFICATION") && ge.includes("Verified at Panaji on this 05/12/2026 that the contents of paragraphs 1 to 3 of the above Affidavit are true and correct"));
  assert.ok(ge.includes("Place: Panaji") && ge.includes("Date: 05/12/2026") && ge.includes("Solemnly affirmed and signed before me"));
  assert.ok(/_{20,}DEPONENTPrags Naik/.test(ge) && ge.includes("AFFIX PASSPORT SIZE PHOTOGRAPH OF PARENT"));
  const ru = documentText(render(FS, valuesFor(FS, RUSSIA, MANUAL.RU)).out);
  assert.ok(ru.includes("Program at Kursk State Medical University, located in Kursk, Russia."));
  assert.ok(ru.includes("to my son, of Arjun Rao,") && ru.includes("in connection with his admission"));
  // The archived master's wording is reproduced word for word.
  const strip = (s) => s.replace(/\{[a-z_]+\}/g, "");
  const masterText = documentText(MASTER);
  for (const fixed of ["That I possess sufficient financial means and resources to bear all such expenses necessary for ",
    "That this Affidavit is executed in good faith to confirm my commitment to financially support my ",
    " and is being submitted to the concerned authorities in connection with ",
    "That I hereby undertake to provide full financial support to my ",
    "towards all educational expenses, including university tuition fees, accommodation/hostel fees, living expenses, travel expenses, medical insurance, and any other costs incurred during the entire duration of "]) {
    assert.ok(masterText.includes(fixed) && strip(documentText(read(FS.templateFile))).includes(fixed));
  }
});

test("POA and LOA are executed (not sworn); the signature line names the executant", () => {
  for (const slug of ["power-of-attorney", "letter-of-authority"]) {
    const t = getAffidavitTemplate(slug);
    const text = documentText(render(t, valuesFor(t, GEORGIA, MANUAL.GE)).out);
    assert.ok(text.includes("EXECUTION") && text.includes("Executed at Panaji on this 05/12/2026.") && text.includes("Signed and executed before me"));
    assert.ok(!text.includes("Solemnly affirmed") && !text.includes("VERIFICATION"));
    assert.ok(/_{20,}EXECUTANT/.test(text) && !text.includes("DEPONENT") && text.includes("AFFIX PASSPORT SIZE PHOTOGRAPH OF EXECUTANT"));
  }
});

// ------------------------------------------------------------------------------------------------ Helpers
test("refuses invalid values (bad option, date, Aadhaar, braces, unknown keys)", () => {
  const bad = validateAffidavitValues(FS, { ...valuesFor(FS, GEORGIA, MANUAL.GE), sponsor_aadhaar_number: "1234", notary_date: "2026-02-30",
    child_relation: "nephew", sponsor_name: "{student_name}", sponsor_relation: "undefined", extra_field: "x" });
  assert.deepEqual(Object.keys(bad.errors).sort(), ["child_relation", "notary_date", "sponsor_aadhaar_number", "sponsor_name", "sponsor_relation"]);
  assert.deepEqual(bad.unknownKeys, ["extra_field"]);
  assert.throws(() => verifyRenderedDocx(read(FS.templateFile)), (e) => e.code === "OUTPUT_INVALID");
});

test("every render starts from the untouched template file", () => {
  const before = AFFIDAVIT_TEMPLATES.map((t) => sha(read(t.templateFile)));
  for (const t of AFFIDAVIT_TEMPLATES) render(t, valuesFor(t, GEORGIA, MANUAL.GE));
  assert.deepEqual(AFFIDAVIT_TEMPLATES.map((t) => sha(read(t.templateFile))), before);
});

test("formatting: Indian dates and grouped Aadhaar numbers", () => {
  assert.equal(formatAffidavitValue({ format: "date_in" }, "2026-01-09"), "09/01/2026");
  assert.equal(formatAffidavitValue({ format: "aadhaar" }, "123456789012"), "1234 5678 9012");
  assert.equal(formatAffidavitValue({ format: "aadhaar" }, "1234-5678-9012"), "1234 5678 9012");
  assert.equal(formatAffidavitValue({ format: "upper" }, "Prags"), "PRAGS");
  assert.equal(formatAffidavitValue({ format: "none" }, ""), "");
});

test("download names use the capitalised student-name helper, with -v2 from the second version", () => {
  const name = (t, format, version) => buildDownloadFilename({ studentName: "Prags", documentName: t.downloadName,
    fileName: `affidavits/x/y/${t.slug}.${format}`, suffix: version > 1 ? `v${version}` : null });
  assert.equal(name(FS, "docx", 1), "Prags-financial-sponsorship-affidavit.docx");
  assert.equal(name(FS, "pdf", 1), "Prags-financial-sponsorship-affidavit.pdf");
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
      const result = await convertDocxToPdf(render(tpl, valuesFor(tpl, RUSSIA, MANUAL.RU)).out, tpl.slug);
      if (!soffice) {
        assert.equal(result.status, "unavailable");
        assert.match(result.error, /LibreOffice|AFFIDAVIT_PDF_CONVERTER_URL|CLOUDCONVERT_API_KEY/);
        t.diagnostic("LibreOffice is not installed here: real-PDF check skipped.");
        return;
      }
      assert.equal(result.status, "ready", result.error);
      assert.ok(result.pdf.length > 1000 && isPdf(result.pdf) && result.pdf.subarray(0, 5).toString() === "%PDF-");
    }
  } finally {
    if (saved.url !== undefined) process.env.AFFIDAVIT_PDF_CONVERTER_URL = saved.url;
    if (saved.cc !== undefined) process.env.CLOUDCONVERT_API_KEY = saved.cc;
  }
});

// ------------------------------------------------------------------------------------------------ Name Diversion (043)
const withRole = (ctx, role, extra = {}) => ({ ...ctx, ...extra, nameDiversion: { role, profiles: ctx.nameDiversion.profiles } });
const resolvedFor = (ctx) => Object.fromEntries(resolveAffidavitFields(ND, ctx).map((f) => [f.key, f.value]));
/** Exactly what the server does: suggestions for the chosen person, then that person's SAVED names forced in. */
const ndValues = (ctx, manual, extra = {}) => {
  const values = { ...resolvedFor(ctx), ...extra };
  for (const k of ["deponent_nationality", "deponent_aadhaar_number", "deponent_address", "notary_date", "notary_place"]) values[k] ||= manual[k] ?? "Sponsor Lane, Panaji";
  return applySavedNames(ND, values, ctx.nameDiversion.profiles);
};
const ndRender = (values) => {
  const check = validateAffidavitValues(ND, values);
  assert.deepEqual([check.missingRequiredFields, check.errors], [[], {}]);
  const out = renderAffidavitDocx(read(ND.templateFile), buildAffidavitRenderData(ND, check.values));
  return { text: documentText(out), xml: docXml(out), values: check.values };
};
const rowsOf = (xml) => count(xml, /<w:tr[ >]/g) - 4; // header table, photo box, name-table header, signature table

test("Name Diversion · Student (adult): the student swears for themself — “my name is recorded …”", () => {
  assert.ok(isAdultOn("2008-04-12", "2026-12-05") && !isAdultOn("2008-12-06", "2026-12-05") && isAdultOn("2008-12-05", "2026-12-05"));
  const v = resolvedFor(withRole(GEORGIA, "student"));
  assert.deepEqual([v.subject_role, v.subject_name, v.deponent_relation, v.deponent_name, v.signature_name],
    ["Student", "PRAGS RAMESH NAIK", "Self", "PRAGS RAMESH NAIK", "PRAGS RAMESH NAIK"]);
  // The student's own CRM values (never a parent's).
  assert.deepEqual([v.deponent_nationality, v.deponent_aadhaar_number, v.deponent_address], ["Indian", "999988887777", GEORGIA.student.address]);
  const { text, xml } = ndRender(ndValues(withRole(GEORGIA, "student"), MANUAL.GE));
  assert.ok(text.includes("bearing Aadhaar Card no 9999 8888 7777, the student, holder of Passport No. Z1234567, do hereby solemnly affirm"));
  assert.ok(text.includes("That my name is recorded in the following official documents as stated against each:"));
  assert.ok(text.includes("in connection with my admission, student visa application, and any other related requirements."));
  assert.ok(!text.includes("the Self of") && !text.includes("requirements of Prags"));
  // Only the three saved names (no PAN row).
  assert.equal(rowsOf(xml), 3);
  assert.ok(text.includes("PassportPRAGS RAMESH NAIK") && text.includes("Aadhaar CardPRAGYA NAIK") && text.includes("Bank StatementPRAGS R NAIK"));
  assert.ok(!text.includes("PAN Card"));
  assert.ok(text.includes("namely PRAGS RAMESH NAIK, and not to two or more different persons"));
});

test("Name Diversion · Student (minor): the father swears; the student is the subject", () => {
  const minor = withRole({ ...GEORGIA, student: { ...GEORGIA.student, date_of_birth: "2010-06-01" } }, "student");
  const v = resolvedFor(minor);
  assert.deepEqual([v.deponent_relation, v.deponent_name, v.subject_name], ["Father", "RAMESH VASANT NAIK", "PRAGS RAMESH NAIK"]);
  assert.deepEqual([v.deponent_nationality, v.deponent_aadhaar_number], ["", ""], "a parent's nationality / Aadhaar are typed, never the student's");
  const { text } = ndRender(ndValues(minor, MANUAL.GE));
  assert.ok(text.includes("the Father of Prags Naik, holder of Passport No. Z1234567, do hereby solemnly affirm"));
  assert.ok(text.includes("That the name of the student, PRAGS RAMESH NAIK, is recorded in the following official documents"));
  assert.ok(text.includes("any other related requirements of Prags Naik."));
  // No father's name in the CRM or saved details → the mother; neither → left for staff.
  const noFather = { ...minor, student: { ...minor.student, father_name: null }, nameDiversion: { role: "student", profiles: nameDiversionProfilesFrom([]) } };
  assert.equal(resolvedFor(noFather).deponent_relation, "Mother");
  assert.equal(resolvedFor({ ...noFather, student: { ...noFather.student, mother_name: null } }).deponent_relation, "");
  assert.equal(resolvedFor({ ...minor, today: undefined }).deponent_relation, "Father", "unknown today → treated as a minor");
});

for (const [role, label, expectedName, docs] of [
  ["mother", "Mother", "SUNITA RAMESH NAIK", ["Passport", "Aadhaar Card"]],
  ["father", "Father", "RAMESH VASANT NAIK", ["Passport", "PAN Card"]],
  ["sponsor", "Sponsor", "SANJAY KAMAT", ["Aadhaar Card", "Bank Statement"]],
]) {
  test(`Name Diversion · ${label}: that person is the subject AND the deponent, with their saved names`, () => {
    const ctx = withRole(GEORGIA, role);
    const v = resolvedFor(ctx);
    assert.deepEqual([v.subject_role, v.deponent_relation, v.subject_name, v.deponent_name, v.signature_name],
      [label, label, expectedName, expectedName, expectedName]);
    assert.deepEqual([v.deponent_nationality, v.deponent_aadhaar_number], ["", ""], "never the student's own values");
    assert.equal(v.deponent_address, role === "sponsor" ? "" : GEORGIA.student.address, "a sponsor's address is typed");
    const { text, xml, values } = ndRender(ndValues(ctx, MANUAL.GE));
    assert.ok(text.includes(`I, ${expectedName}, Indian National`) && text.includes(`the ${label} of Prags Naik, holder of Passport No. Z1234567`));
    assert.ok(text.includes("That my name is recorded in the following official documents"));
    assert.equal(rowsOf(xml), docs.length);
    for (const d of NAME_DIVERSION_DOCUMENTS) {
      assert.equal(xml.includes(`>${d.document}<`), docs.includes(d.document), `${label}: ${d.document} row`);
      assert.equal(values[d.field], GEORGIA.nameDiversion.profiles[role][d.key] ?? "");
    }
    assert.ok(text.includes(`any other related requirements of Prags Naik.`) && text.includes(`DEPONENT${expectedName}`));
  });
}

test("Name Diversion · the student (Self) swearing about a parent's names reads “the name of my mother …”", () => {
  const { text } = ndRender(ndValues(withRole(GEORGIA, "mother"), MANUAL.GE, { deponent_relation: "Self", deponent_name: "Prags Naik", signature_name: "Prags Naik" }));
  assert.ok(text.includes("That the name of my mother, SUNITA RAMESH NAIK, is recorded"));
  const byFather = ndRender(ndValues(withRole(GEORGIA, "mother"), MANUAL.GE, { deponent_relation: "Father", deponent_name: "Ramesh Naik" })).text;
  assert.ok(byFather.includes("That the name of the student’s mother, SUNITA RAMESH NAIK, is recorded"));
});

test("Name Diversion · missing or identical saved names are caught before generating (never invented)", () => {
  const profiles = nameDiversionProfilesFrom([
    { person_role: "student", passport_name: "PRAGS NAIK" },
    { person_role: "mother", passport_name: "Sunita  Naik", aadhaar_name: "SUNITA NAIK" },
  ]);
  const ctx = (role) => ({ ...GEORGIA, nameDiversion: { role, profiles } });
  const one = validateAffidavitValues(ND, ndValues(ctx("student"), MANUAL.GE));
  assert.match(one.errors.subject_role, /at least two document names for the Student.*\(1 saved\)/);
  const none = validateAffidavitValues(ND, ndValues(ctx("sponsor"), MANUAL.GE));
  assert.match(none.errors.subject_role, /Sponsor.*\(0 saved\)/);
  assert.equal(resolvedFor(ctx("sponsor")).deponent_name, "", "no sponsor name is ever made up");
  const same = validateAffidavitValues(ND, ndValues(ctx("mother"), MANUAL.GE));
  assert.match(same.errors.subject_role, /identical/);
  // Typed names in the request are replaced by the saved ones (the modal never edits them).
  const forced = applySavedNames(ND, { subject_role: "Father", name_passport: "FAKE NAME", name_pan: "OTHER" }, GEORGIA.nameDiversion.profiles);
  assert.deepEqual([forced.name_passport, forced.name_aadhaar, forced.name_pan, forced.name_bank_statement], ["RAMESH VASANT NAIK", "", "RAMESH V NAIK", ""]);
  assert.equal(applySavedNames(FS, { name_passport: "x" }, GEORGIA.nameDiversion.profiles).name_passport, "x", "other templates untouched");
  // The render itself refuses an empty table row.
  const data = buildAffidavitRenderData(ND, validateAffidavitValues(ND, ndValues(withRole(GEORGIA, "father"), MANUAL.GE)).values);
  assert.throws(() => renderAffidavitDocx(read(ND.templateFile), { ...data, name_rows: [{ document: "Passport", name: " " }] }),
    (e) => e instanceof AffidavitRenderError && e.code === "PLACEHOLDER_UNRESOLVED" && e.keys.includes("name_rows"));
});

test("Name Diversion presets: every person's and deponent's suggestions, for switching in the form", () => {
  const p = nameDiversionPresets(GEORGIA, GEORGIA.nameDiversion.profiles);
  assert.deepEqual(Object.keys(p.roles), ["student", "mother", "father", "sponsor"]);
  assert.deepEqual(Object.keys(p.relations), ["Self", "Father", "Mother", "Guardian", "Sponsor"]);
  assert.equal(p.roles.father.deponent_relation, "Father");
  assert.equal(p.roles.sponsor.name_bank_statement, "SANJAY K KAMAT");
  assert.equal(p.relations.Self.deponent_aadhaar_number, "999988887777");
  assert.deepEqual([p.relations.Guardian.deponent_name, p.relations.Father.deponent_aadhaar_number], ["", ""]);
  // Russia: the father's four names, no data from the Georgia student.
  const ru = nameDiversionPresets(RUSSIA, RUSSIA.nameDiversion.profiles);
  assert.equal(ru.roles.father.subject_name, "VIKRAM RAO");
  assert.ok(!JSON.stringify(ru).includes("NAIK"));
  const { xml } = ndRender(ndValues(withRole(RUSSIA, "father"), MANUAL.RU));
  assert.equal(rowsOf(xml), 4);
});

test("download / preview endpoints keep their routes (DOCX always, PDF only when ready)", () => {
  assert.deepEqual(affidavitEndpoints({ id: "abc", pdf_status: "ready" }), {
    docx: { preview: "/api/affidavits/abc/download?format=docx&mode=preview", download: "/api/affidavits/abc/download?format=docx&mode=download",
      stream: "/api/affidavits/abc/download?format=docx&mode=stream" },
    pdf: { preview: "/api/affidavits/abc/download?format=pdf&mode=preview", download: "/api/affidavits/abc/download?format=pdf&mode=download" },
  });
  assert.equal(affidavitEndpoints({ id: "abc", pdf_status: "unavailable" }).pdf, null);
});
