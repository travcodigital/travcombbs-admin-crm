// Builds the six tokenized affidavit templates in templates/affidavits/ from ONE shared, publication-grade legal layout
// (programmatic DOCX via the `docx` package). Run: node scripts/tokenize-affidavit-templates.mjs
//
// templates/affidavits/originals/FINANCIAL SPONSORSHIP DUPLICATE.docx is an untouched archive: it is the reference for
// the Financial Sponsorship legal wording (reproduced word for word below) and is never read or written by this build.
//
// Layout (identical for every template):
//   · A4 (210 × 297 mm); margins 1" left / right / bottom, 1.1" top. Natural pagination: keepNext / keepLines /
//     cantSplit keep headings, the name table and the verification + signature block together (no "Cont'd" text).
//   · Times New Roman. Title 15 pt bold caps, tracked, centred, 1 pt #1E293B rule. Body 11.5 pt, 1.35 line spacing,
//     justified, 7 pt after. Every `{value}` is a bold run (no highlights, no underlined blanks).
//   · Borderless 2-column header table: the deponent's / executant's declaration on the left, a fixed 35 × 45 mm photo
//     box (0.75 pt #475569, 8.5 pt muted label) on the right — a nested table, so it never floats during conversion.
//   · Numbered clauses with a hanging indent. Name Diversion adds a bordered "Official Document | Name Recorded" table
//     whose single body row is a docxtemplater loop ({#name_rows} … {/name_rows}): only recorded names are printed.
//   · VERIFICATION (EXECUTION for the POA / LOA, which are executed, not sworn) + a borderless 2-column signature table:
//     Place / Date / notary attestation on the left; signing room, signature line, role and printed name on the right.
//   · Footer: centred 9 pt muted "Page X of Y".
// Tags: `{key}` = a value (src/lib/affidavits/registry.ts field or derived key), `{#flag}` / `{^flag}` / `{/flag}` =
// docxtemplater conditions on a boolean derived key, `{#name_rows}` = the table loop. A stray brace fails the build.
import fs from "node:fs";
import path from "node:path";
import {
  AlignmentType, BorderStyle, Document, Footer, HeightRule, LevelFormat, Packer, PageNumber, Paragraph, ShadingType, Table,
  TableCell, TableLayoutType, TableRow, TextRun, VerticalAlign, WidthType,
} from "docx";
import PizZip from "pizzip";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DIR = path.join(ROOT, "templates", "affidavits");

// ------------------------------------------------------------------------------------------------ Measurements
const MM = 56.6929; // twips per millimetre
const A4 = { width: 11906, height: 16838 };
const MARGIN = { top: 1584, right: 1440, bottom: 1440, left: 1440, header: 708, footer: 600 };
const CONTENT = A4.width - MARGIN.left - MARGIN.right; // 9026 twips
const PHOTO = { width: Math.round(35 * MM), height: Math.round(45 * MM) }; // 1984 × 2551
const PHOTO_COL = PHOTO.width + 284; // the box + a 5 mm gutter
const HANG = 504; // clause hanging indent (0.35")

const FONT = "Times New Roman";
const BODY = 23; // half-points: 11.5 pt
const INK = "111827";
const MUTED = "64748B";
const LINE = { line: 324, lineRule: "auto" }; // 1.35
const AFTER = 140; // 7 pt

const NONE = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const NO_BORDERS = { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE };
const CELL_NONE = { top: NONE, bottom: NONE, left: NONE, right: NONE };
const thin = (color, size = 4) => ({ style: BorderStyle.SINGLE, size, color });

// ------------------------------------------------------------------------------------------------ Text helpers
/** Derived values printed in regular weight (descriptions, not legal values). */
const PLAIN_KEYS = new Set(["subject_description"]);
const TAG = /(\{[#^/]?[a-z][a-z0-9_]*\})/;

/** "text {key} text {#flag}…{/flag}" → runs: values bold, condition tags plain (they vanish when rendered). */
function runs(line, base = {}) {
  return line.split(TAG).filter(Boolean).map((part) => {
    const m = /^\{([#^/]?)([a-z][a-z0-9_]*)\}$/.exec(part);
    const bold = !!m && !m[1] && !PLAIN_KEYS.has(m[2]);
    return new TextRun({ text: part, font: FONT, size: BODY, color: INK, ...base, ...(bold ? { bold: true } : {}) });
  });
}

const body = (line, extra = {}) => new Paragraph({
  children: runs(line), alignment: AlignmentType.JUSTIFIED, spacing: { ...LINE, after: AFTER }, ...extra,
});
const clause = (line, extra = {}) => body(line, { numbering: { reference: "clauses", level: 0 }, ...extra });
const spacer = (after = 0, size = 8) => new Paragraph({ children: [new TextRun({ text: "", size })], spacing: { before: 0, after, line: 240 } });

function title(text) {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 0, after: 320 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: "1E293B", space: 8 } },
    keepNext: true,
    children: [new TextRun({ text: text.toUpperCase(), font: FONT, size: 30, bold: true, characterSpacing: 40, color: INK })],
  });
}

// ------------------------------------------------------------------------------------------------ Blocks
/** Fixed 35 × 45 mm photo box (a nested one-cell table: its size and position never change on conversion). */
function photoBox(label) {
  const border = thin("475569", 6);
  return new Table({
    width: { size: PHOTO.width, type: WidthType.DXA },
    columnWidths: [PHOTO.width],
    layout: TableLayoutType.FIXED,
    alignment: AlignmentType.RIGHT,
    borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: NONE, insideVertical: NONE },
    rows: [new TableRow({
      height: { value: PHOTO.height, rule: HeightRule.EXACT },
      cantSplit: true,
      children: [new TableCell({
        width: { size: PHOTO.width, type: WidthType.DXA },
        verticalAlign: VerticalAlign.CENTER,
        margins: { left: 120, right: 120, top: 80, bottom: 80 },
        borders: { top: border, bottom: border, left: border, right: border },
        children: [new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 0, after: 0, line: 252, lineRule: "auto" },
          children: [new TextRun({ text: `AFFIX PASSPORT SIZE PHOTOGRAPH OF ${label}`, font: FONT, size: 17, color: MUTED, characterSpacing: 6 })],
        })],
      })],
    })],
  });
}

/** Borderless header: the declaration (left) and the photo box (right, top-aligned). */
function header(intro, photoLabel) {
  const left = CONTENT - PHOTO_COL;
  return new Table({
    width: { size: CONTENT, type: WidthType.DXA },
    columnWidths: [left, PHOTO_COL],
    layout: TableLayoutType.FIXED,
    borders: NO_BORDERS,
    rows: [new TableRow({
      cantSplit: true,
      children: [
        new TableCell({ width: { size: left, type: WidthType.DXA }, borders: CELL_NONE, margins: { left: 0, right: 284, top: 0, bottom: 0 },
          children: [body(intro, { spacing: { ...LINE, after: 0 } })] }),
        new TableCell({ width: { size: PHOTO_COL, type: WidthType.DXA }, borders: CELL_NONE, margins: { left: 0, right: 0, top: 40, bottom: 0 },
          children: [photoBox(photoLabel), spacer(0, 2)] }),
      ],
    })],
  });
}

/** Name Diversion: bordered "Official Document | Name Recorded" table; the body row repeats per recorded name. */
function nameTable() {
  const width = CONTENT - HANG;
  const cols = [Math.round(width * 0.42), width - Math.round(width * 0.42)];
  const border = thin("CBD5E1", 4);
  const borders = { top: border, bottom: border, left: border, right: border };
  const cell = (text, w, opts = {}) => new TableCell({
    width: { size: w, type: WidthType.DXA }, borders, verticalAlign: VerticalAlign.CENTER,
    margins: { top: 100, bottom: 100, left: 160, right: 160 }, ...opts.cell,
    children: [new Paragraph({ spacing: { before: 0, after: 0, line: 276, lineRule: "auto" }, keepNext: true, keepLines: true,
      children: opts.head ? [new TextRun({ text, font: FONT, size: 21, bold: true, color: "1E293B", characterSpacing: 10 })] : runs(text) })],
  });
  return new Table({
    width: { size: width, type: WidthType.DXA },
    columnWidths: cols,
    layout: TableLayoutType.FIXED,
    indent: { size: HANG, type: WidthType.DXA },
    borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
    rows: [
      new TableRow({ tableHeader: true, cantSplit: true, children: [
        cell("OFFICIAL DOCUMENT", cols[0], { head: true, cell: { shading: { fill: "F1F5F9", type: ShadingType.CLEAR, color: "auto" } } }),
        cell("NAME RECORDED", cols[1], { head: true, cell: { shading: { fill: "F1F5F9", type: ShadingType.CLEAR, color: "auto" } } }),
      ] }),
      // {document} stays regular, {name} bold: a loop row (docxtemplater repeats the whole row per entry).
      new TableRow({ cantSplit: true, children: [
        new TableCell({ width: { size: cols[0], type: WidthType.DXA }, borders, verticalAlign: VerticalAlign.CENTER,
          margins: { top: 100, bottom: 100, left: 160, right: 160 },
          children: [new Paragraph({ spacing: { before: 0, after: 0, line: 276, lineRule: "auto" }, keepLines: true,
            children: [new TextRun({ text: "{#name_rows}{document}", font: FONT, size: BODY, color: INK })] })] }),
        cell("{name}{/name_rows}", cols[1]),
      ] }),
    ],
  });
}

/** VERIFICATION / EXECUTION heading + clause, then the signature table — all kept on one page. */
function closing(doc) {
  const heading = new Paragraph({
    alignment: AlignmentType.CENTER, keepNext: true, keepLines: true, spacing: { before: 280, after: 120 },
    children: [new TextRun({ text: doc.closingHeading, font: FONT, size: BODY, bold: true, characterSpacing: 60, color: INK })],
  });
  const text = body(doc.closingText, { keepNext: true, keepLines: true, spacing: { ...LINE, after: 200 } });
  const half = Math.round(CONTENT / 2);
  const line = (t, extra = {}) => new Paragraph({ children: runs(t, extra.run), spacing: { before: 0, after: extra.after ?? 60, line: 276, lineRule: "auto" },
    alignment: extra.align ?? AlignmentType.LEFT, keepNext: true, keepLines: true });
  const leftCell = new TableCell({
    width: { size: half, type: WidthType.DXA }, borders: CELL_NONE, verticalAlign: VerticalAlign.BOTTOM, margins: { left: 0, right: 200, top: 0, bottom: 0 },
    children: [
      line("Place: {notary_place}"),
      line("Date: {notary_date}", { after: 360 }),
      line(doc.attestation, { run: { italics: true }, after: 0 }),
    ],
  });
  const rightCell = new TableCell({
    width: { size: CONTENT - half, type: WidthType.DXA }, borders: CELL_NONE, verticalAlign: VerticalAlign.BOTTOM, margins: { left: 200, right: 0, top: 0, bottom: 0 },
    children: [
      spacer(0), spacer(0), spacer(0), spacer(720),
      line("________________________________", { align: AlignmentType.CENTER, after: 40 }),
      new Paragraph({ alignment: AlignmentType.CENTER, keepNext: true, keepLines: true, spacing: { before: 0, after: 40 },
        children: [new TextRun({ text: doc.signatureLabel, font: FONT, size: BODY, bold: true, characterSpacing: 40, color: INK })] }),
      line("{signature_name}", { align: AlignmentType.CENTER, after: 0 }),
    ],
  });
  const signatures = new Table({
    width: { size: CONTENT, type: WidthType.DXA }, columnWidths: [half, CONTENT - half], layout: TableLayoutType.FIXED, borders: NO_BORDERS,
    rows: [new TableRow({ cantSplit: true, children: [leftCell, rightCell] })],
  });
  return [heading, text, signatures];
}

function footer() {
  return new Footer({ children: [new Paragraph({
    alignment: AlignmentType.CENTER, spacing: { before: 0, after: 0 },
    children: [new TextRun({ children: ["Page ", PageNumber.CURRENT, " of ", PageNumber.TOTAL_PAGES], font: FONT, size: 18, color: MUTED })],
  })] });
}

function buildDocument(doc) {
  const clauses = doc.clauses.flatMap((c, i) => {
    const isLast = i === doc.clauses.length - 1;
    const p = clause(c, doc.tableAfterClause === i ? { keepNext: true, keepLines: true } : isLast ? { keepLines: true } : {});
    return doc.tableAfterClause === i ? [p, nameTable(), spacer(AFTER)] : [p];
  });
  return new Document({
    creator: "Travco Ops Portal",
    title: doc.title,
    description: "Affidavit template (docxtemplater placeholders).",
    styles: {
      default: {
        document: { run: { font: FONT, size: BODY, color: INK }, paragraph: { spacing: { ...LINE, after: AFTER } } },
      },
    },
    numbering: {
      config: [{
        reference: "clauses",
        levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: HANG, hanging: HANG } }, run: { font: FONT, size: BODY, bold: true } } }],
      }],
    },
    sections: [{
      properties: { page: { size: A4, margin: MARGIN } },
      footers: { default: footer() },
      children: [
        title(doc.title),
        header(doc.intro, doc.photoLabel),
        spacer(200),
        ...clauses,
        ...closing(doc),
      ],
    }],
  });
}

// ------------------------------------------------------------------------------------------------ Wording
const SUBMITTED = "student visa application, and any other related requirements.";
const AFFIRM = "do hereby solemnly affirm and declare as under:";
const SWORN = "Solemnly affirmed and signed before me";
const EXECUTED = "Signed and executed before me";
const verified = (n) => `Verified at {notary_place} on this {notary_date} that the contents of paragraphs 1 to ${n} of the above Affidavit are true and correct to the best of my knowledge and belief, and that nothing material has been concealed therefrom.`;
const executed = (what) => `Executed at {notary_place} on this {notary_date}. I confirm that the contents of this ${what} have been read over and explained to me, that I have understood them, and that I have signed it of my own free will.`;

const affidavit = (doc) => ({ signatureLabel: "DEPONENT", closingHeading: "VERIFICATION", closingText: verified(doc.clauses.length), attestation: SWORN, ...doc });
const deed = (doc, what) => ({ signatureLabel: "EXECUTANT", photoLabel: "EXECUTANT", closingHeading: "EXECUTION", closingText: executed(what), attestation: EXECUTED, ...doc });

/** Document text per template. Keys are src/lib/affidavits/registry.ts fields (+ the template's derived keys). */
const TEMPLATES = [
  affidavit({
    // The archived master's wording, word for word (only the fill-in blanks became {values}).
    output: "financial-sponsorship.docx",
    title: "Affidavit of Financial Support",
    photoLabel: "PARENT",
    intro: "I, {sponsor_name}, {sponsor_nationality} National, residing at {sponsor_address} bearing Aadhaar Card no {sponsor_aadhaar_number}. I am the {sponsor_relation} of {student_name}, who is seeking admission to the {course_name} Program at {university_name}, located in {university_location}.",
    clauses: [
      "That I hereby undertake to provide full financial support to my {child_relation}, of {student_name}, towards all educational expenses, including university tuition fees, accommodation/hostel fees, living expenses, travel expenses, medical insurance, and any other costs incurred during the entire duration of {pronoun_possessive} studies at {university_name}.",
      "That I possess sufficient financial means and resources to bear all such expenses necessary for {pronoun_possessive} education, maintenance, and welfare while pursuing {pronoun_possessive} studies abroad.",
      "That this Affidavit is executed in good faith to confirm my commitment to financially support my {child_relation} and is being submitted to the concerned authorities in connection with {pronoun_possessive} admission, student visa application, and any other related requirements.",
    ],
  }),
  affidavit({
    output: "name-diversion.docx",
    title: "Affidavit of One and the Same Person",
    photoLabel: "DEPONENT",
    intro: `I, {deponent_name}, {deponent_nationality} National, residing at {deponent_address}, bearing Aadhaar Card no {deponent_aadhaar_number}, {#deponent_is_student}the student, holder of Passport No. {student_passport_number}{/deponent_is_student}{^deponent_is_student}the {deponent_relation} of {student_name}, holder of Passport No. {student_passport_number}{/deponent_is_student}, ${AFFIRM}`,
    clauses: [
      "That {#subject_is_deponent}my name is{/subject_is_deponent}{^subject_is_deponent}the name of {subject_description}, {subject_name}, is{/subject_is_deponent} recorded in the following official documents as stated against each:",
      "That all the names stated above refer to one and the same person, namely {subject_name}, and not to two or more different persons. The variation has arisen only on account of the manner in which the name was spelt or recorded in the respective documents.",
      "That {subject_name} is the correct and full name, and the names stated above may be read and treated as one and the same for all official purposes.",
      "That this Affidavit is executed in good faith to confirm the above facts and is being submitted to the concerned authorities in connection with {#deponent_is_student}my{/deponent_is_student}{^deponent_is_student}the{/deponent_is_student} admission, student visa application, and any other related requirements{^deponent_is_student} of {student_name}{/deponent_is_student}.",
    ],
    tableAfterClause: 0,
  }),
  affidavit({
    output: "undertaking.docx",
    title: "Affidavit cum Undertaking",
    photoLabel: "DEPONENT",
    intro: "I, {deponent_name}, {deponent_nationality} National, residing at {deponent_address} bearing Aadhaar Card no {deponent_aadhaar_number}. I am the {deponent_relation} of {student_name}, holder of Passport No. {student_passport_number}, who is seeking admission to the {course_name} Program at {university_name}, located in {university_location}.",
    clauses: [
      "That I hereby undertake that {undertaking_terms}.",
      "That I have read and understood the contents of this undertaking, and that it is true and correct to the best of my knowledge and belief.",
      `That this Affidavit is executed in good faith and is being submitted to the concerned authorities in connection with {pronoun_possessive} admission, ${SUBMITTED}`,
    ],
  }),
  affidavit({
    output: "visa-noc.docx",
    title: "Affidavit of No Objection",
    photoLabel: "PARENT",
    intro: "I, {deponent_name}, {deponent_nationality} National, residing at {deponent_address} bearing Aadhaar Card no {deponent_aadhaar_number}. I am the {deponent_relation} of {student_name}, born on {student_dob}, holder of Passport No. {student_passport_number}, who is seeking admission to the {course_name} Program at {university_name}, located in {university_location}.",
    clauses: [
      "That I have no objection to my {child_relation}, {student_name}, applying for and obtaining a student visa for {university_country}.",
      "That I have no objection to my {child_relation} travelling to {university_country} and residing there for the entire duration of {pronoun_possessive} studies at {university_name}.",
      `That this No Objection is given voluntarily and in good faith, and this Affidavit is being submitted to the concerned authorities in connection with {pronoun_possessive} admission, ${SUBMITTED}`,
    ],
  }),
  deed({
    output: "power-of-attorney.docx",
    title: "Power of Attorney",
    intro: "I, {executant_name}, {executant_nationality} National, residing at {executant_address} bearing Aadhaar Card no {executant_aadhaar_number}. I am the {executant_relation} of {student_name}, holder of Passport No. {student_passport_number}, who is seeking admission to the {course_name} Program at {university_name}, located in {university_location}.",
    clauses: [
      "That I hereby appoint {attorney_name}, {attorney_designation}, bearing {attorney_id_type} No. {attorney_id_number}, residing at {attorney_address}, as my true and lawful attorney.",
      "That my said attorney is authorised to do the following acts on my behalf and on behalf of my {child_relation}: {attorney_scope}.",
      "That I shall ratify and confirm all acts lawfully done by my said attorney within the scope of this Power of Attorney, which is executed in connection with the admission, student visa application, and any other related requirements of {student_name}.",
    ],
  }, "Power of Attorney"),
  deed({
    output: "letter-of-authority.docx",
    title: "Letter of Authority",
    intro: "I, {executant_name}, {executant_nationality} National, residing at {executant_address} bearing Aadhaar Card no {executant_aadhaar_number}, holder of Passport No. {student_passport_number}, who is seeking admission to the {course_name} Program at {university_name}, located in {university_location}.",
    clauses: [
      "That I hereby authorise {representative_name}, {representative_designation}, bearing {representative_id_type} No. {representative_id_number}, to act on my behalf.",
      "That {representative_name} is authorised to submit and collect the following original documents on my behalf: {documents_covered}.",
      `That any submission or collection of the above documents made by {representative_name} shall be binding on me, and this Letter of Authority is issued in connection with my admission, ${SUBMITTED}`,
    ],
  }, "Letter of Authority"),
];

// ------------------------------------------------------------------------------------------------ Build
for (const doc of TEMPLATES) {
  const buffer = await Packer.toBuffer(buildDocument(doc));
  const xml = new PizZip(buffer).file("word/document.xml").asText();
  const text = [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
  const tags = [...text.matchAll(/\{[#^/]?[a-z][a-z0-9_]*\}/g)].map((m) => m[0]);
  if (/[{}]/.test(text.replace(/\{[#^/]?[a-z][a-z0-9_]*\}/g, ""))) throw new Error(`${doc.output}: stray brace`);
  for (const t of tags.filter((x) => x[1] === "#" || x[1] === "^")) {
    if (!tags.includes(`{/${t.slice(2)}`)) throw new Error(`${doc.output}: unclosed ${t}`);
  }
  fs.writeFileSync(path.join(DIR, doc.output), buffer);
  const keys = [...new Set(tags.filter((t) => /^\{[a-z]/.test(t)).map((t) => t.slice(1, -1)))];
  console.log(`${doc.output}: ${keys.length} placeholders → ${keys.join(" ")}`);
}
