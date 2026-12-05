// Builds every affidavit template in templates/affidavits/ from ONE master Word package:
// templates/affidavits/originals/FINANCIAL SPONSORSHIP DUPLICATE.docx. Run: node scripts/tokenize-affidavit-templates.mjs
//
// 1. financial-sponsorship.docx — the master's exact wording. Only the yellow-highlighted fill-in runs are touched:
//    each slot's consecutive runs collapse into ONE run that keeps the main run's exact <w:rPr> (yellow highlight
//    removed) with a `{placeholder}`. Two non-highlighted student-specific spots are also split out with the SAME rPr:
//    clause 3's "her admission" and "located in Tbilisi, Georgia" (→ {university_location}, so Russia students work).
// 2. Every other template is a clone of that package: identical styles, numbering, theme, settings, fonts, page
//    setup, page-1 stamp-paper space, "Cont'd page 2" / "-2-", verification line, signature line and photo text box.
//    Only the title text, the opening paragraph and the numbered clauses are swapped, and they are written with the
//    master's OWN paragraph properties and run properties (plain runs = the master's plain body run; values = the
//    master's emphasised value runs: bold + underline in the opening paragraph, bold in the clauses). The
//    verification wording, signature label and photo label change only where the document type requires it.
// Every replacement asserts its exact occurrence count, so a changed master fails loudly.
import fs from "node:fs";
import path from "node:path";
import PizZip from "pizzip";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DIR = path.join(ROOT, "templates", "affidavits");
export const MASTER = "FINANCIAL SPONSORSHIP DUPLICATE.docx";

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const xmlText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const RPR = "(<w:rPr>(?:(?!</w:rPr>).)*</w:rPr>)?";
const run = (text) => `<w:r>${RPR}<w:t(?: xml:space="preserve")?>${esc(text)}</w:t></w:r>`;
const stripHighlight = (rPr) => (rPr ?? "").replace(/<w:highlight w:val="yellow"\/>/g, "");
const textRun = (rPr, text) => `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;

function applySlot(xml, slot) {
  const re = new RegExp(slot.texts.map(run).join(""), "g");
  let i = 0;
  const out = xml.replace(re, (...m) => {
    const key = slot.keys[i++];
    return key ? textRun(stripHighlight(m[1 + slot.keep]), `{${key}}`) : m[0];
  });
  if (i !== slot.keys.length) throw new Error(`Slot ${JSON.stringify(slot.texts)}: expected ${slot.keys.length} occurrence(s), found ${i}`);
  return out;
}

function replaceExact(xml, from, to, count = 1) {
  const n = xml.split(from).length - 1;
  if (n !== count) throw new Error(`Expected ${count} occurrence(s) of ${JSON.stringify(from.slice(0, 80))}, found ${n}`);
  return xml.split(from).join(to);
}

/** Splits one plain run (exact text) into before / {key} / after runs that share its rPr. */
function splitRun(xml, fullText, inner, key, keep = "") {
  const m = new RegExp(`<w:r>${RPR}<w:t(?: xml:space="preserve")?>${esc(fullText)}</w:t></w:r>`).exec(xml);
  if (!m) throw new Error(`Run not found: ${fullText}`);
  const at = fullText.indexOf(inner);
  if (at < 0 || fullText.indexOf(inner, at + 1) >= 0) throw new Error(`"${inner}" must occur once in "${fullText}"`);
  // `keep`: the delimiters around `inner` (e.g. spaces of " her ") stay in the neighbouring runs.
  const before = fullText.slice(0, at) + keep, after = keep + fullText.slice(at + inner.length);
  const runs = (before ? textRun(m[1], xmlText(before)) : "") + textRun(m[1], `{${key}}`) + (after ? textRun(m[1], xmlText(after)) : "");
  return replaceExact(xml, m[0], runs);
}

// ------------------------------------------------------------------------------------------------ 1. Financial Sponsorship
function tokenizeFinancialSponsorship(xml) {
  const slots = [
    { texts: ["Fathers ", "Name", " (as per Aadhar card", ")"], keep: 0, keys: ["sponsor_name"] },
    { texts: ["(", "Nationality)"], keep: 1, keys: ["sponsor_nationality"] },
    { texts: ["Address ", "(as per students passport)"], keep: 0, keys: ["sponsor_address"] },
    { texts: ["Fathers ", "Aadhar Card No "], keep: 0, keys: ["sponsor_aadhaar_number"] },
    { texts: ["Father"], keep: 0, keys: ["sponsor_relation"] },
    { texts: ["(", "Students Name", ")"], keep: 1, keys: ["student_name"] },
    { texts: ["Course", " ", "(", "MBBS / M.D. Medical Doctor)"], keep: 0, keys: ["course_name"] },
    { texts: ["(University)"], keep: 0, keys: ["university_name"] },
    { texts: ["daughter/son"], keep: 0, keys: ["child_relation", "child_relation"] },
    // Clause 1 and the signature line (identical runs; document order).
    { texts: ["(", "Students Name)"], keep: 1, keys: ["student_name", "signature_name"] },
    { texts: ["her/his"], keep: 0, keys: ["pronoun_possessive", "pronoun_possessive", "pronoun_possessive"] },
    { texts: ["(University name)"], keep: 0, keys: ["university_name"] },
    { texts: ["date of the notary"], keep: 0, keys: ["notary_date"] },
    { texts: ["place of notary"], keep: 0, keys: ["notary_place"] },
  ];
  let out = slots.reduce(applySlot, xml);
  out = splitRun(out, " and is being submitted to the concerned authorities in connection with her admission, student visa application, and any other related requirements.", " her ", "pronoun_possessive", " ");
  out = splitRun(out, ", located in Tbilisi, Georgia.", "Tbilisi, Georgia", "university_location");
  // The highlighted blank between "Father" and "of" keeps its space but not the yellow fill-in marker.
  out = out.replace(new RegExp(`<w:r>${RPR}<w:t xml:space="preserve"> </w:t></w:r>`, "g"),
    (whole, rPr) => (rPr && rPr.includes('<w:highlight w:val="yellow"/>') ? textRun(stripHighlight(rPr), " ") : whole));
  if (/<w:highlight w:val="yellow"\/>/.test(out.replace(/<w:pPr>(?:(?!<\/w:pPr>).)*<\/w:pPr>/g, ""))) {
    throw new Error("A yellow fill-in run was left untokenized");
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ 2. Master-shell clones
/** The master's building blocks, cut from the tokenized Financial Sponsorship XML. */
function shellParts(fs) {
  const introAt = fs.indexOf("{sponsor_name}");
  const introStart = fs.lastIndexOf("<w:p>", introAt);
  const introEnd = fs.indexOf("</w:p>", introAt) + 6;
  const intro = fs.slice(introStart, introEnd);
  const verifyStart = fs.lastIndexOf("<w:p>", fs.indexOf("Solemnly affirmed"));
  const tailStart = fs.lastIndexOf("<w:p>", verifyStart - 1); // the empty paragraph after the last clause
  const clauses = fs.slice(introEnd, tailStart);
  const clause1 = clauses.slice(0, clauses.indexOf("</w:p>") + 6);
  if ((clauses.match(/<w:numPr>/g) ?? []).length !== 3 || /<w:numPr>/.test(intro)) throw new Error("Unexpected master clause structure");

  const pPr = (p) => p.match(/^<w:p>(<w:pPr>.*?<\/w:pPr>)/)[1];
  const rPrOf = (p, text) => {
    const m = new RegExp(`<w:r>(<w:rPr>(?:(?!</w:rPr>).)*</w:rPr>)<w:t(?: xml:space="preserve")?>${esc(text)}</w:t></w:r>`).exec(p);
    if (!m) throw new Error(`Run not found in master: ${text}`);
    return m[1];
  };
  const brRun = (p) => p.match(/<w:r><w:rPr>(?:(?!<\/w:rPr>).)*<\/w:rPr><w:br w:type="textWrapping"\/><\/w:r>(?=<\/w:p>$)/)[0];
  return {
    head: fs.slice(0, introStart),
    tail: fs.slice(tailStart),
    intro: { pPr: pPr(intro), plain: rPrOf(intro, " National, residing at "), value: rPrOf(intro, "{sponsor_name}"), br: brRun(intro) },
    clause: {
      pPr: pPr(clause1),
      plain: rPrOf(clause1, "That I hereby undertake to provide full financial support to my "),
      value: rPrOf(clause1, "{student_name}"),
      br: brRun(clause1),
    },
  };
}

/** One paragraph from segments: plain strings, and `{key}` value placeholders (emphasised). */
function paragraph(style, segments, withBreak) {
  const runs = segments.map((s) => (/^\{[a-z_0-9]+\}$/.test(s) ? textRun(style.value, s) : textRun(style.plain, xmlText(s)))).join("");
  return `<w:p>${style.pPr}${runs}${withBreak ? style.br : ""}</w:p>`;
}

/** Splits "text {key} text" into segments. */
const seg = (line) => line.split(/(\{[a-z_0-9]+\})/).filter(Boolean);

function cloneFromMaster(fsXml, doc) {
  const parts = shellParts(fsXml);
  let head = replaceExact(parts.head, ">AFFIDAVIT OF FINANCIAL SUPPORT<", `>${xmlText(doc.title)}<`);
  let tail = parts.tail;
  if (doc.verification) tail = replaceExact(tail, ">Solemnly affirmed and signed before me on <", `>${xmlText(doc.verification)}<`);
  if (doc.signatureLabel) {
    tail = replaceExact(tail, ">                                                         DEPONENT<",
      `>${" ".repeat(57 + "DEPONENT".length - doc.signatureLabel.length)}${xmlText(doc.signatureLabel)}<`);
  }
  if (doc.photoLabel) tail = replaceExact(tail, ">PHOTO OF    PARENT<", `>PHOTO OF    ${xmlText(doc.photoLabel)}<`, 2);
  const clauses = doc.clauses.map((c, i) => paragraph(parts.clause, seg(c), i < doc.clauses.length - 1)).join("");
  return head + paragraph(parts.intro, seg(doc.intro), true) + clauses + tail;
}

// The common closing clause of the master ("… is being submitted to the concerned authorities in connection with …").
const SUBMITTED = "student visa application, and any other related requirements.";
const AFFIRMATION = "do hereby solemnly affirm and declare as under:";

/** Document text of the master-shell templates. Values are `{field_key}` (see src/lib/affidavits/registry.ts). */
const CLONES = [
  {
    output: "name-diversion.docx",
    title: "AFFIDAVIT OF ONE AND THE SAME PERSON",
    photoLabel: "DEPONENT",
    intro: `I, {deponent_name}, {deponent_nationality} National, residing at {deponent_address} bearing Aadhaar Card no {deponent_aadhaar_number}, the {deponent_relation} of {student_name}, holder of Passport No. {student_passport_number}, ${AFFIRMATION}`,
    clauses: [
      "That the name of {subject_name} is recorded as {name_variant_1} in {name_variant_1_documents}, and as {name_variant_2} in {name_variant_2_documents}.",
      "That the names {name_variant_1} and {name_variant_2} belong to one and the same person, namely {subject_name}, and not to two different persons; the difference has arisen only from the way the name was spelt or recorded.",
      "That this Affidavit is executed in good faith to confirm the above facts and is being submitted to the concerned authorities in connection with the admission, student visa application, and any other related requirements of {student_name}.",
    ],
  },
  {
    output: "undertaking.docx",
    title: "AFFIDAVIT CUM UNDERTAKING",
    photoLabel: "DEPONENT",
    intro: `I, {deponent_name}, {deponent_nationality} National, residing at {deponent_address} bearing Aadhaar Card no {deponent_aadhaar_number}. I am the {deponent_relation} of {student_name}, holder of Passport No. {student_passport_number}, who is seeking admission to the {course_name} Program at {university_name}, located in {university_location}.`,
    clauses: [
      "That I hereby undertake that {undertaking_terms}.",
      "That I have read and understood the contents of this undertaking, and that it is true and correct to the best of my knowledge and belief.",
      `That this Affidavit is executed in good faith and is being submitted to the concerned authorities in connection with {pronoun_possessive} admission, ${SUBMITTED}`,
    ],
  },
  {
    output: "visa-noc.docx",
    title: "AFFIDAVIT OF NO OBJECTION",
    intro: "I, {deponent_name}, {deponent_nationality} National, residing at {deponent_address} bearing Aadhaar Card no {deponent_aadhaar_number}. I am the {deponent_relation} of {student_name}, born on {student_dob}, holder of Passport No. {student_passport_number}, who is seeking admission to the {course_name} Program at {university_name}, located in {university_location}.",
    clauses: [
      "That I have no objection to my {child_relation}, {student_name}, applying for and obtaining a student visa for {university_country}.",
      "That I have no objection to my {child_relation} travelling to {university_country} and residing there for the entire duration of {pronoun_possessive} studies at {university_name}.",
      `That this No Objection is given voluntarily and in good faith, and this Affidavit is being submitted to the concerned authorities in connection with {pronoun_possessive} admission, ${SUBMITTED}`,
    ],
  },
  {
    output: "power-of-attorney.docx",
    title: "POWER OF ATTORNEY",
    verification: "Signed and executed before me on ",
    signatureLabel: "EXECUTANT",
    photoLabel: "EXECUTANT",
    intro: "I, {executant_name}, {executant_nationality} National, residing at {executant_address} bearing Aadhaar Card no {executant_aadhaar_number}. I am the {executant_relation} of {student_name}, holder of Passport No. {student_passport_number}, who is seeking admission to the {course_name} Program at {university_name}, located in {university_location}.",
    clauses: [
      "That I hereby appoint {attorney_name}, {attorney_designation}, bearing {attorney_id_type} No. {attorney_id_number}, residing at {attorney_address}, as my true and lawful attorney.",
      "That my said attorney is authorised to do the following acts on my behalf and on behalf of my {child_relation}: {attorney_scope}.",
      "That I shall ratify and confirm all acts lawfully done by my said attorney within the scope of this Power of Attorney, which is executed in connection with the admission, student visa application, and any other related requirements of {student_name}.",
    ],
  },
  {
    output: "letter-of-authority.docx",
    title: "LETTER OF AUTHORITY",
    verification: "Signed and executed before me on ",
    signatureLabel: "EXECUTANT",
    photoLabel: "EXECUTANT",
    intro: "I, {executant_name}, {executant_nationality} National, residing at {executant_address} bearing Aadhaar Card no {executant_aadhaar_number}, holder of Passport No. {student_passport_number}, who is seeking admission to the {course_name} Program at {university_name}, located in {university_location}.",
    clauses: [
      "That I hereby authorise {representative_name}, {representative_designation}, bearing {representative_id_type} No. {representative_id_number}, to act on my behalf.",
      "That {representative_name} is authorised to submit and collect the following original documents on my behalf: {documents_covered}.",
      `That any submission or collection of the above documents made by {representative_name} shall be binding on me, and this Letter of Authority is issued in connection with my admission, ${SUBMITTED}`,
    ],
  },
];

// ------------------------------------------------------------------------------------------------ Build
function write(zipSource, xml, output) {
  const zip = new PizZip(zipSource);
  zip.file("word/document.xml", xml);
  fs.writeFileSync(path.join(DIR, output), zip.generate({ type: "nodebuffer", compression: "DEFLATE" }));
  const keys = [...new Set(xml.match(/\{[a-z_0-9]+\}/g))];
  if (/[{}]/.test(xml.replace(/\{[a-z_0-9]+\}/g, ""))) throw new Error(`${output}: stray brace`);
  console.log(`${output}: ${keys.length} placeholders → ${keys.join(" ")}`);
}

const source = fs.readFileSync(path.join(DIR, "originals", MASTER));
const fsXml = tokenizeFinancialSponsorship(new PizZip(source).file("word/document.xml").asText());
write(source, fsXml, "financial-sponsorship.docx");
for (const doc of CLONES) write(source, cloneFromMaster(fsXml, doc), doc.output);
