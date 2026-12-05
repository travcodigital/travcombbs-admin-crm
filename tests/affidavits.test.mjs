// Node unit checks for the Student Affidavit Generator (042): every template built from the one master Word package,
// exact DOCX rendering for Georgia and Russia students, value validation / formatting, student isolation, download
// names and (when LibreOffice is installed) real PDF output.
// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import PizZip from "pizzip";
import {
  AFFIDAVIT_MASTER_FILE, AFFIDAVIT_TEMPLATES, buildAffidavitRenderData, formatAffidavitValue, getAffidavitTemplate,
  resolveAffidavitFields, templateAppliesTo, validateAffidavitValues,
} from "../src/lib/affidavits/registry.ts";
import { AffidavitRenderError, documentText, listTemplatePlaceholders, renderAffidavitDocx, verifyRenderedDocx } from "../src/lib/affidavits/render.ts";
import { buildDownloadFilename } from "../src/lib/download-filename.ts";
import { convertDocxToPdf, findLibreOffice, isPdf } from "../src/lib/affidavits/pdf.ts";

const DIR = new URL("../templates/affidavits/", import.meta.url);
const read = (name) => fs.readFileSync(new URL(name, DIR));
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const docXml = (buf) => new PizZip(buf).file("word/document.xml").asText();
const count = (s, re) => (s.match(re) ?? []).length;
const MASTER = read(`originals/${AFFIDAVIT_MASTER_FILE}`);
const MASTER_XML = docXml(MASTER);
const FS = getAffidavitTemplate("financial-sponsorship");
const EXPECTED_SLUGS = ["financial-sponsorship", "name-diversion", "undertaking", "visa-noc", "power-of-attorney", "letter-of-authority"];

// ------------------------------------------------------------------------------------------------ Fixtures
const GEORGIA = {
  student: { id: "11111111-1111-4111-8111-111111111111", full_name: "Prags Naik", gender: "female", date_of_birth: "2008-04-12", nationality: "Indian",
    passport_number: "Z1234567", address: "H.No. 12, Fontainhas, Panaji, Goa 403001", city: "Panaji", state: "Goa", course: "MBBS", intake: "2026",
    academic_year: "2026-27", father_name: "Ramesh Naik", mother_name: "Sunita Naik", father_phone: null, mother_phone: null, aadhaar_number: "999988887777" },
  university: { name: "SEU – Georgian National University", short_name: "SEU", city: "Tbilisi", country_code: "GE", country_name: "Georgia" },
};
const RUSSIA = {
  student: { id: "22222222-2222-4222-8222-222222222222", full_name: "Arjun Rao", gender: "male", date_of_birth: "2007-11-03", nationality: "Indian",
    passport_number: "W7654321", address: "Flat 4, Station Road, Margao, Goa 403601", city: "Margao", state: "Goa", course: "MBBS", intake: "2026",
    academic_year: "2026-27", father_name: "Vikram Rao", mother_name: "Lata Rao", father_phone: null, mother_phone: null, aadhaar_number: "444433332222" },
  university: { name: "Kursk State Medical University", short_name: "KSMU", city: "Kursk", country_code: "RU", country_name: "Russia" },
};
/** Manual values per student (the CRM never holds these). Every manual key of every template must be listed. */
const MANUAL = {
  GE: { sponsor_nationality: "Indian", sponsor_aadhaar_number: "1234 5678 9012", deponent_nationality: "Indian", deponent_aadhaar_number: "1234 5678 9012",
    executant_nationality: "Indian", executant_aadhaar_number: "1234 5678 9012", notary_date: "2026-12-05", notary_place: "Panaji",
    name_variant_1: "PRAGS RAMESH NAIK", name_variant_1_documents: "Passport No. Z1234567", name_variant_2: "PRAGYA NAIK", name_variant_2_documents: "Class 10th and 12th Marksheets",
    undertaking_terms: "my daughter shall abide by the rules of the university", attorney_name: "Sanjay Kamat", attorney_designation: "Uncle of the student",
    attorney_id_type: "PAN Card", attorney_id_number: "ABCDE1234F", attorney_address: "Porvorim, Goa", attorney_scope: "apostille and attestation of documents",
    representative_name: "Sanjay Kamat", representative_designation: "Uncle of the student", representative_id_type: "Aadhaar Card",
    representative_id_number: "8888 7777 6666", documents_covered: "Class 10th and 12th Marksheets" },
  RU: { sponsor_nationality: "Indian", sponsor_aadhaar_number: "5555 6666 7777", deponent_nationality: "Indian", deponent_aadhaar_number: "5555 6666 7777",
    executant_nationality: "Indian", executant_aadhaar_number: "5555 6666 7777", notary_date: "2026-11-20", notary_place: "Margao",
    name_variant_1: "ARJUN VIKRAM RAO", name_variant_1_documents: "Passport No. W7654321", name_variant_2: "ARJUN V. RAO", name_variant_2_documents: "Birth Certificate",
    undertaking_terms: "my son shall return to India after completing the course", attorney_name: "Meera Shetty", attorney_designation: "Aunt of the student",
    attorney_id_type: "Passport", attorney_id_number: "K1112223", attorney_address: "Vasco, Goa", attorney_scope: "embassy submission of the visa file",
    representative_name: "Meera Shetty", representative_designation: "Aunt of the student", representative_id_type: "Passport",
    representative_id_number: "K1112223", documents_covered: "Birth Certificate and its apostille" },
};
const valuesFor = (t, ctx, manual, extra = {}) => {
  const resolved = Object.fromEntries(resolveAffidavitFields(t, ctx).map((f) => [f.key, f.value]));
  const values = { ...resolved, ...extra };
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
    assert.equal(t.originalFile, AFFIDAVIT_MASTER_FILE);
    assert.ok(templateAppliesTo(t, "GE") && templateAppliesTo(t, "RU"), `${t.slug}: no country lockout`);
  }
});

test("every template parses with zero tag errors and its placeholders match the registry fields exactly", () => {
  assert.equal(listTemplatePlaceholders(MASTER).length, 0, "the master carries no placeholders");
  for (const t of AFFIDAVIT_TEMPLATES) {
    const keys = listTemplatePlaceholders(read(t.templateFile));
    assert.deepEqual([...keys].sort(), t.fields.map((f) => f.key).sort(), `${t.slug}: placeholders ↔ fields`);
    assert.equal(new Set(t.fields.map((f) => f.key)).size, t.fields.length, `${t.slug}: unique keys`);
    assert.equal(count(docXml(read(t.templateFile)), /w:val="yellow"/g), 0, `${t.slug}: no fill-in highlight`);
  }
});

test("every template is the master package: only word/document.xml differs, and its page/clause/photo/signature XML is the master's", () => {
  const masterZip = new PizZip(MASTER);
  const sect = (x) => x.match(/<w:sectPr>.*<\/w:sectPr>/s)[0];
  const box = (x) => x.match(/<mc:AlternateContent>.*<\/mc:AlternateContent>/s)[0].replace(/PHOTO OF {4}[A-Z]+/g, "PHOTO OF    X");
  const pPrs = (x) => (x.match(/<w:pPr>.*?<\/w:pPr>/g) ?? []).join("\n");
  for (const t of AFFIDAVIT_TEMPLATES) {
    const zip = new PizZip(read(t.templateFile));
    assert.deepEqual(Object.keys(zip.files).sort(), Object.keys(masterZip.files).sort());
    for (const name of Object.keys(masterZip.files)) {
      if (masterZip.files[name].dir || name === "word/document.xml") continue;
      assert.equal(sha(zip.file(name).asUint8Array()), sha(masterZip.file(name).asUint8Array()), `${t.slug}: ${name} changed`);
    }
    const x = docXml(read(t.templateFile));
    assert.equal(count(x, /<w:p[ >]/g), count(MASTER_XML, /<w:p[ >]/g), `${t.slug}: same paragraphs`);
    assert.equal(pPrs(x), pPrs(MASTER_XML), `${t.slug}: identical paragraph properties (styles, numbering, spacing, alignment)`);
    assert.equal(count(x, /<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="1"\/><\/w:numPr>/g), 3, `${t.slug}: three numbered clauses`);
    assert.equal(sect(x), sect(MASTER_XML), `${t.slug}: page size and margins`);
    assert.equal(box(x), box(MASTER_XML), `${t.slug}: photo box XML`);
    assert.ok(x.includes(`PHOTO OF    ${t.photoLabel}<`) && x.includes(`${t.signatureLabel}</w:t>`), `${t.slug}: photo / signature labels`);
    // Every run property used is one of the master's (fonts, sizes, bold / underline) minus the yellow marker.
    const masterRPr = new Set((MASTER_XML.match(/<w:r><w:rPr>.*?<\/w:rPr>/g) ?? []).map((r) => r.replace(/<w:highlight w:val="yellow"\/>/g, "")));
    for (const r of new Set(x.match(/<w:r><w:rPr>.*?<\/w:rPr>/g))) assert.ok(masterRPr.has(r), `${t.slug}: run formatting not from the master: ${r}`);
    for (const text of ["Cont’d page 2 ", "-2-", " before me on "]) assert.ok(x.includes(text), `${t.slug}: keeps "${text}"`);
  }
  // Labels: PARENT stays on the parent affidavits, DEPONENT / EXECUTANT on the others.
  assert.deepEqual(AFFIDAVIT_TEMPLATES.map((t) => `${t.slug}:${t.photoLabel}/${t.signatureLabel}`), [
    "financial-sponsorship:PARENT/DEPONENT", "name-diversion:DEPONENT/DEPONENT", "undertaking:DEPONENT/DEPONENT",
    "visa-noc:PARENT/DEPONENT", "power-of-attorney:EXECUTANT/EXECUTANT", "letter-of-authority:EXECUTANT/EXECUTANT"]);
});

// ------------------------------------------------------------------------------------------------ Rendering
for (const t of AFFIDAVIT_TEMPLATES) {
  for (const [country, ctx, manual] of CASES) {
    test(`${t.slug} · ${country}: every value lands in the document, emphasised, with nothing left over`, () => {
      const { out, data } = render(t, valuesFor(t, ctx, manual));
      verifyRenderedDocx(out, Object.values(data));
      const text = documentText(out);
      assert.ok(!/[{}]/.test(text) && !/\bundefined\b/.test(text) && !/\bnull\b/.test(text));
      for (const [key, value] of Object.entries(data)) assert.ok(text.includes(value), `${t.slug}: ${key} = "${value}" missing`);
      if ("university_location" in data) assert.ok(text.includes(`${ctx.university.city}, ${ctx.university.country_name}`), "university location resolved");
      assert.ok(text.includes(t.name.toUpperCase()), "title");
      const x = docXml(out);
      assert.equal(count(x, /<w:p[ >]/g), count(MASTER_XML, /<w:p[ >]/g));
      // The student's name is written in a bold run (as in the master).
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
    "executant_nationality", "notary_date", "notary_place", "name_variant_1", "name_variant_1_documents", "name_variant_2",
    "name_variant_2_documents", "undertaking_terms", "attorney_name", "attorney_designation", "attorney_id_type", "attorney_id_number",
    "attorney_address", "attorney_scope", "representative_name", "representative_designation", "representative_id_type",
    "representative_id_number", "documents_covered"];
  for (const t of AFFIDAVIT_TEMPLATES) {
    for (const f of resolveAffidavitFields(t, GEORGIA)) {
      // The Letter of Authority's executant is the student: their own nationality / Aadhaar come from the CRM.
      if (t.slug === "letter-of-authority" && f.key.startsWith("executant_")) continue;
      if (neverFromCrm.includes(f.key)) assert.equal(f.source, "manual", `${t.slug}.${f.key} must be manual`);
      else assert.ok(f.key in MANUAL.GE || f.source === "crm", `${t.slug}.${f.key}: neither CRM nor a manual fixture`);
    }
  }
  // The student's own Aadhaar is never used as a parent's.
  for (const t of AFFIDAVIT_TEMPLATES.filter((x) => x.slug !== "letter-of-authority")) {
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
  assert.ok(ge.includes("I, Ramesh Naik, Indian National, residing at H.No. 12, Fontainhas, Panaji, Goa 403001 bearing Aadhaar Card no 1234 5678 9012. I am the Father of  Prags Naik, who is seeking admission to the MBBS Program at SEU – Georgian National University, located in Tbilisi, Georgia."));
  assert.ok(ge.includes("to my daughter, of Prags Naik, towards all educational expenses"));
  assert.ok(ge.includes("necessary for her education, maintenance, and welfare while pursuing her studies abroad."));
  assert.ok(ge.includes("in connection with her admission, student visa application, and any other related requirements."));
  assert.ok(ge.includes("Solemnly affirmed and signed before me on 05/12/2026 at Panaji."));
  assert.ok(/Prags Naik\s+DEPONENT/.test(ge) && ge.includes("PHOTO OF    PARENT"));
  const ru = documentText(render(FS, valuesFor(FS, RUSSIA, MANUAL.RU)).out);
  assert.ok(ru.includes("Program at Kursk State Medical University, located in Kursk, Russia."));
  assert.ok(ru.includes("to my son, of Arjun Rao,") && ru.includes("in connection with his admission"));
  // Master text outside the slots is untouched.
  const strip = (s) => s.replace(/\{[a-z_]+\}/g, "");
  const masterText = documentText(MASTER);
  for (const fixed of ["That I possess sufficient financial means and resources to bear all such expenses necessary for ",
    "towards all educational expenses, including university tuition fees, accommodation/hostel fees, living expenses, travel expenses, medical insurance, and any other costs incurred during the entire duration of "]) {
    assert.ok(masterText.includes(fixed) && strip(documentText(read(FS.templateFile))).includes(fixed));
  }
});

test("POA and LOA are executed (not sworn); the signature line names the executant", () => {
  for (const slug of ["power-of-attorney", "letter-of-authority"]) {
    const t = getAffidavitTemplate(slug);
    const text = documentText(render(t, valuesFor(t, GEORGIA, MANUAL.GE)).out);
    assert.ok(text.includes("Signed and executed before me on 05/12/2026 at Panaji.") && !text.includes("Solemnly affirmed"));
    assert.ok(/\s+EXECUTANT/.test(text) && !text.includes("DEPONENT"));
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
