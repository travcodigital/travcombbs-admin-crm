// Builds the six affidavit Word templates in templates/affidavits/<slug>.docx, EACH from its OWN original PDF in
// templates/affidavits/originals/ (read-only archive). Run: node scripts/tokenize-affidavit-templates.mjs
//
//   financial-sponsorship ← "FINANCIAL SPONSORSHIP .pdf"              visa-noc            ← "NOC Father.pdf"
//   name-diversion        ← "Affidavit of Name Divergence -Father.pdf" power-of-attorney   ← "POA FATHER.pdf"
//   undertaking           ← "UNDERTAKING .pdf"                         letter-of-authority ← "Affidavit of Authority.pdf"
//
// A PDF cannot be "tokenized" in place, so each original is transcribed below into a declarative spec. The spec holds
// that PDF's exact wording and paragraph order, page setup (A4 + margins measured from the PDF), the page-1 title page
// ("Cont'd page 2"), line spacing, alignment, indents, Word list numbering, fonts (Times New Roman / Calibri / Sylfaen /
// Arial runs where the original uses them), sizes, bold / underline / superscript, tab positions, signature block and
// photo box (geometry measured from the PDF). Vertical positions are reproduced from the measured first-line position
// of every paragraph (`y`, PDF points) with Word's line model, so blank lines become paragraph spacing. Every yellow
// fill-in is a field: `F(key, "original label")`. Only the highlight / blank fill line is stripped.
//
// Nothing is cloned from another template, and no template falls back to another: a missing original fails the build.
//
// Parity check (also run by tests/affidavits.test.mjs): the template is rendered in "original" mode — every field
// prints its ORIGINAL label and conditions take the original's branch — and its text must equal the original PDF's
// text (pdftotext -raw, stored in originals/text/<slug>.txt) character for character, ignoring whitespace only.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import PizZip from "pizzip";
import Docxtemplater from "docxtemplater";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TEMPLATE_DIR = path.join(ROOT, "templates", "affidavits");
export const ORIGINALS_DIR = path.join(TEMPLATE_DIR, "originals");
export const ORIGINAL_TEXT_DIR = path.join(ORIGINALS_DIR, "text");

// ------------------------------------------------------------------------------------------------ Units & line model
const tw = (pt) => Math.round(pt * 20);         // twips
const emu = (pt) => Math.round(pt * 12700);      // EMU
/** Word's single line height per point of font size (hhea ascender + descender + lineGap). */
const LINE = { "Times New Roman": 1.1499, Calibri: 1.2207, Arial: 1.1499, Sylfaen: 1.3 };
/** PDF text top (pdftotext yMin) minus Word's line top, per point of size (Times New Roman). */
const TOP_OFFSET = 0.0973;

// ------------------------------------------------------------------------------------------------ Spec DSL
/** Text run. f: { b, u, sup, font, size } */
const R = (text, f = {}) => ({ kind: "text", text, ...f });
const B = (text, f = {}) => R(text, { b: true, ...f });
const BU = (text, f = {}) => R(text, { b: true, u: true, ...f });
/** Field: `{key}` in the template, the original's highlighted `label` in original mode. Same formatting options. */
const F = (key, label, f = {}) => ({ kind: "field", key, label, ...f });
const FB = (key, label, f = {}) => F(key, label, { b: true, ...f });
const FBU = (key, label, f = {}) => F(key, label, { b: true, u: true, ...f });
const BR = { kind: "br" };
const TAB = { kind: "tab" };
/** Inline docxtemplater tags (a condition inside one paragraph, or a loop over runs). */
const IF = (flag) => ({ kind: "tag", tag: `{#${flag}}` });
const END = (flag) => ({ kind: "tag", tag: `{/${flag}}` });
/** A whole-paragraph condition: the tag paragraphs are removed by docxtemplater's paragraphLoop. */
const WHEN = (flag, ...paras) => ({ when: flag, paras });

const SUP = { sup: true };
const LINDA = (th) => [B("Ms. Linda Marenich (Georgian Citizen, born on: 1"), B("ST", SUP), B(" January, 2001, Personal number: 01019084967, issued by Ministry of Justice of Georgia on 12"), B(th, SUP), B(" March, 2020)")];
const BIJIN = (tail) => [B("Mr. Bijin Binu Suganthi Bai "), R("(Indian Citizen, born on 01st May, 2001, Passport number: C0020888, issued by Regional Passport Office of India on 19th August 2024)"), R(" ", { font: "Arial" }), R(tail)];

// ------------------------------------------------------------------------------------------------ The six originals
/**
 * Spec fields: original (PDF file name) · page {left,right,top,bottom} pt · size (body pt) · title {text,y} ·
 * cont {x,y,size} · numbering {text, size, left, hanging} · box {x,y,w,h,label} (outer edge of the drawn rectangle) ·
 * body: paragraphs { y (pdftotext yMin of the first line) | top, n (lines), mult (1 | 1.15 | 1.5), jc, ind {left,hanging},
 *       num, tabs [pt], size, extra (pt added to the paragraph height), box (anchor the photo box here), runs } ·
 * original: { data } — the original's branch for conditions / loops in the parity check.
 */
export const TEMPLATE_SPECS = [
  // ---------------------------------------------------------------------------------------- Financial Sponsorship
  {
    slug: "financial-sponsorship",
    original: "FINANCIAL SPONSORSHIP .pdf",
    page: { left: 92.15, right: 92.05, top: 72, bottom: 72 },
    size: 11,
    title: { text: "AFFIDAVIT OF FINANCIAL SUPPORT", y: 635.70 },
    cont: { x: 441.52, y: 747.95, size: 11 },
    numbering: { text: "%1.", size: 11, left: 36, hanging: 18 },
    box: { x: 108.2, y: 607, w: 83.5, h: 79, label: "PHOTO OF    PARENT" },
    body: [
      { y: 73.07, jc: "center", box: true, runs: [B("-2-")] },
      { y: 100.53, n: 4, extra: 1.15, runs: [
        R("I, ", { u: true }), FB("sponsor_name", "Fathers Name (as per Aadhar card)"), R(","), R(" ", { size: 12 }),
        FB("sponsor_nationality", "(Nationality)"), R(" National, residing at "), FB("sponsor_address", "Address (as per students passport)"),
        R(" bearing Aadhaar Card no "), FBU("sponsor_aadhaar_number", "Fathers Aadhar Card No"), R(". I am the "),
        FB("sponsor_role", "Father"), R(" of  "), FB("student_name", "(Students Name)"), B(","),
        R(" who is seeking admission to the Course "), FB("course_name", "(Course MBBS / M.D. Medical Doctor)"), R(" Program at "),
        FB("university_name", "(University)"), R(", located in "), F("university_location", "Tbilisi, Georgia"), R("."),
      ] },
      { y: 179.15, n: 5, mult: 1.5, num: true, runs: [
        R("That I hereby undertake to provide full financial support to my "), FB("child_relation", "(daughter/son)"), B(","), R(" of "),
        FB("student_name", "(Students Name)"),
        R(", towards all educational expenses, including university tuition fees, accommodation/hostel fees, living expenses, travel expenses, medical insurance, and any other costs incurred during the entire duration of "),
        FB("pronoun_possessive", "(her/his)"), R(" studies at "), FB("university_name", "(University name)"), R("."),
      ] },
      { y: 292.91, n: 3, mult: 1.5, num: true, runs: [
        R("That I possess sufficient financial means and resources to bear all such expenses necessary for "), FB("pronoun_possessive", "(her/his)"),
        R(" education, maintenance, and welfare while pursuing "), FB("pronoun_possessive", "(her/his)"), R(" studies abroad."),
      ] },
      { y: 368.75, n: 4, mult: 1.5, num: true, runs: [
        R("That this Affidavit is executed in good faith to confirm my commitment to financially support my "), FB("child_relation", "(daughter/son)"),
        R(" and is being submitted to the concerned authorities in connection with "), F("pronoun_possessive", "her"),
        R(" admission, student visa application, and any other related requirements."),
      ] },
      { y: 485.39, runs: [
        R("Solemnly affirmed and signed before me on "), FBU("notary_date", "date of the notary"), R(" at "), FBU("notary_place", "place of notary"), R("."),
      ] },
      { top: 549.6, tabs: [187.0, 312.2], runs: [
        TAB, FB("signature_name", "(Fathers  Name)", { font: "Calibri" }), TAB, R("DEPONENT"),
      ] },
    ],
  },

  // ---------------------------------------------------------------------------------------- Name Divergence
  {
    slug: "name-diversion",
    original: "Affidavit of Name Divergence -Father.pdf",
    page: { left: 99.2, right: 67.7, top: 63.8, bottom: 63.8 },
    size: 12,
    title: { text: "AFFIDAVIT OF NAME DIVERGENCE", y: 625.86 },
    cont: { x: 456.01, y: 727.41, size: 12 },
    numbering: { text: "%1.", size: 12, left: 36, hanging: 18 },
    box: { x: 115.2, y: 680, w: 83.5, h: 79, label: "PHOTO" },
    body: [
      { y: 64.77, jc: "center", box: true, runs: [R("-2-")] },
      { y: 92.37, n: 3, runs: [
        R("I, "), FB("deponent_title", "Mr."), B(" "), FB("name_aadhaar", "Fathers Name (as per fathers Aadhar card)"), R(" "),
        FB("deponent_nationality", "(Nationality)"), R(" National, R/o"), B(" "), FB("deponent_address", "Address( as per the students passport)"),
        B(", "), R("do hereby solemnly affirm and declare as follows:"),
      ] },
      { y: 147.81, n: 3, extra: 0.85, num: true, runs: [
        R("That my name is mentioned as "), FB("name_passport", "Fathers Name (as per students passport )"), R(" on the "),
        FB("passport_nationality", "(Nationality)"), R(" Passport bearing No. "),
        FB("student_passport_number", "(students passport no.)", { font: "Calibri" }),
        IF("is_parent"), R(" ", { font: "Calibri" }), R("of my "), FB("child_relation", "(daughter/son)"), R(" "), FB("student_name", "(Students Name)"), END("is_parent"),
        R("."),
      ] },
      { y: 203.73, n: 3, num: true, runs: [
        R("That my name is mentioned as "), FB("name_aadhaar", "Fathers Name (as per fathers Aadhar card)"),
        R(" on my Government Identity Document, namely Aadhaar Card bearing No"), B("."), R(" "), FB("aadhaar_number", "(Fathers Aadhar Card No.)"),
      ] },
      WHEN("has_pan", { y: 258.93, n: 2, num: true, runs: [
        R("That my name is mentioned as "), FB("name_pan", "Fathers Name (as per fathers PAN card)"), R(" on my PAN Card bearing No. "),
        FB("pan_number", "Fathers PAN Card No"), R("."),
      ] }),
      WHEN("has_marksheet", { y: 300.45, n: 4, num: true, runs: [
        R("That my name is mentioned as "), FB("name_marksheet", "Fathers name (as per Students Marksheets)"),
        R(" in the Secondary School Certificate Examination Mark Sheet and Higher Secondary School Certificate Examination Mark Sheet"),
        IF("is_parent"), R(" of my "), F("child_relation", "daughter/son"), R(" "), FB("student_name", "Students Name"), END("is_parent"), B("."),
      ] }),
      WHEN("has_bank_statement", { y: 369.33, n: 2, num: true, runs: [
        R("That my name is mentioned as "), FB("name_bank_statement", "Fathers Name (as per the Bank statement)"), R(" on the Bank Statement."),
      ] }),
      { y: 410.85, n: 8, num: true, runs: [
        R("That I hereby declare and confirm that the above-mentioned names:"),
        { kind: "tag", tag: "{#name_rows}" }, BR, { kind: "tag", tag: "{letter}" }, R(")"), B("{name}"), { kind: "tag", tag: "{/name_rows}" },
        BR, R("refer to one and the same person, that is myself, and there is no difference or discrepancy in the identity of the person mentioned under the aforesaid names."),
      ] },
      { y: 534.93, n: 3, num: true, runs: [
        R("That I further declare and confirm that henceforth, for all official, legal, and identification purposes, I shall be known and identified by my full name as per my Aadhaar Card, i.e., "),
        FB("name_aadhaar", "Fathers Name (as per fathers Aadhar card)"), B("."),
      ] },
      { y: 590.13, n: 2, num: true, runs: [
        R("That the contents of this Affidavit are true and correct to the best of my knowledge and belief, and nothing material has been concealed therein."),
      ] },
      { y: 645.57, runs: [
        B("Solemnly affirmed and signed before me on this "), FBU("notary_date", "(Date)"), B(" at "), FBU("notary_place", "(place of notary)"), BU("."),
      ] },
      { y: 701.97, ind: { left: 327.14 }, runs: [R("DEPONENT")] },
    ],
    original_data: {
      is_parent: true, has_pan: true, has_marksheet: true, has_bank_statement: true,
      name_rows: [
        { letter: "a", name: "Fathers Name (as per students passport )" },
        { letter: "b", name: "Fathers Name (as per fathers Aadhar card) and" },
        { letter: "c", name: "Fathers Name (as per fathers PAN card)" },
        { letter: "d", name: "Fathers name (as per Students Marksheets)" },
        { letter: "e", name: " Fathers Name (as per the Bank statement)" },
      ],
    },
  },

  // ---------------------------------------------------------------------------------------- Undertaking
  {
    slug: "undertaking",
    original: "UNDERTAKING .pdf",
    page: { left: 85.05, right: 72, top: 72, bottom: 72 },
    size: 11,
    title: { text: "AFFIDAVIT CUM UNDERTAKING", y: 639.7 },
    cont: { x: 461.47, y: 750.59, size: 11 },
    numbering: { text: "%1", size: 11, left: 39.2, hanging: 18 },
    pageTwoSpacer: 23.76,
    body: [
      { y: 96.93, size: 12, jc: "center", runs: [R("-2-")] },
      { y: 120.83, n: 4, mult: 1.15, jc: "both", runs: [
        R("I, "), F("student_title", "Ms"), R(" "), FB("student_name", "(Students Name)"), B(" "), FB("child_relation", "(daughter/Son)"), R(" of "),
        B("Mr. "), FB("father_name", "Fathers Name (as per Aadhar)"), R(" and Mrs "), FB("mother_name", "Mothers Name (as per Aadhar)"), R(", "),
        FB("student_nationality", "(Nationality)"), R(" National, "), FB("student_age_status", "(Major/Minor)"), R(" of age, R/O "),
        FB("student_address", "Students Address"), R(", holding "), FB("student_nationality", "(Nationality)"), R(" Passport Bearing no:"),
        F("student_passport_number", "____________"), R(", do hereby Solemnly affirm and State as under:"),
      ] },
      { y: 187.07, n: 3, mult: 1.15, jc: "both", num: true, runs: [
        R("That I am a student who appeared for the National Eligibility cum Entrance Test Examination (NEET) held by the National Testing Agency (NTA) in "),
        FB("neet_year", "(Year of Answer)"), B(","), R(" in pursuit of admission to the MBBS Program in Medical Colleges."),
      ] },
      { y: 230.75, n: 3, mult: 1.15, jc: "both", num: true, runs: [
        R("That I was unable to secure a Passing Grade/Qualifying NEET Score of Minimum "), FB("neet_percentile", "50"), B("th", SUP), B(" "),
        B("Percentile ("), FB("neet_category", "General"), B(" Category)"), R(" in the NEET Examination conducted by NTA in the year "),
        F("neet_year", "2026"),
      ] },
      { y: 274.19, n: 3, mult: 1.15, jc: "both", num: true, runs: [
        R("That I have approached Travco Educational Consultants Pvt. Ltd. for Educational Consultation with the aim of pursuing MBBS/M.D. (Medical Doctor) at "),
        FBU("university_name", "(University)"), R(" in"), B(" "), FBU("university_location", "(University Location)"),
      ] },
      { y: 317.87, n: 8, mult: 1.15, jc: "both", num: true, runs: [
        R("That I have been informed by the Management of Travco Educational Consultants Pvt. Ltd. and fully made aware that on completion of 6 years MBBS/M.D (Medical Doctor) Undergraduate Degree Programme that I will "),
        B("NOT"), R(" have ‘Eligibility Certification’ since I have not secured a passing grade in my NEET Examination "), FB("neet_year", "(Year of Answer)"), B(","),
        R(" which is mandatory requirement to apply for the Permanent Registration and Licence to Practice from Indian Medical Regulatory Board nor will I be able to pursue the Post Graduate Medical Programme in India as per the norms mentioned in The Gazette of India Ref no: CG-DL-E-22112021-231275 dated 18"),
        R("th", SUP), R(" November 2021 and the circulars published by the Indian Medical Regulatory Board."),
      ] },
      { y: 448.91, n: 7, mult: 1.15, jc: "both", num: true, runs: [
        R("That I have also understood the Eligibility and Rules & Regulations as per the norms mentioned in The Gazette of India Ref no: CG-DL-E-30062023-246874 dated 28"),
        R("th", SUP), R(" June 2023 and the circulars published by the Indian Medical Regulatory Board that are required for appearing in the Foreign Medical Graduate Examination (FMGE) / National Exit Test (NEXT) conducted by the Indian Medical Regulatory Board to obtain Permanent Registration and Licence to Practice and also pursue the Post Graduate Medical Programme in India."),
      ] },
      { y: 550.67, n: 3, mult: 1.15, jc: "both", num: true, runs: [
        R("That despite being aware of these limitations, I still wish to pursue my ambition of Medical profession by enrolling in the MBBS/M.D. (Medical Doctor) programme at "),
        FB("university_name", "(University)"), R(" in"), B(" "), FB("university_location", "(University Location)"),
      ] },
      { y: 594.35, n: 2, mult: 1.15, jc: "both", num: true, runs: [
        R("I hereby declare that all the information provided herein above is true and correct to the best of my knowledge and belief."),
      ] },
      { y: 653.87, ind: { left: 38.4 }, runs: [
        R("Solemnly affirmed on "), FB("notary_date", "(date)"), R(" at "), FB("notary_place", "(place of notary)"),
      ] },
      { y: 698.99, tabs: [41.14, 341.41], runs: [TAB, R("PHOTO"), TAB, R("DEPONENT")] },
    ],
  },

  // ---------------------------------------------------------------------------------------- Affidavit cum NOC
  {
    slug: "visa-noc",
    original: "NOC Father.pdf",
    page: { left: 72, right: 72, top: 72, bottom: 72 },
    size: 11,
    title: { text: "AFFIDAVIT CUM NOC", y: 654.7 },
    cont: { x: 461.56, y: 742.91, size: 11 },
    box: { x: 82, y: 524, w: 79, h: 73, label: "PHOTO OF    PARENT" },
    body: [
      { y: 73.07, jc: "center", box: true, runs: [R("-2-")] },
      { top: 106, n: 2, mult: 1.15, jc: "both", extra: 4.9, runs: [
        R("I, "), FB("deponent_name", "Fathers Name (as per fathers Aadhar card)"), R(" bearing Aadhaar Card no: "),
        F("deponent_aadhaar_number", "(Father Aadhar Card No)", { font: "Sylfaen" }), B(", "), R("Major of age R/o"), R(" ", { font: "Sylfaen" }),
        F("deponent_address", "(Students Address as per Passport)", { font: "Sylfaen" }), R(", ", { font: "Sylfaen" }),
        R(" do hereby Solemnly affirm and Declare as under:"),
      ] },
      { y: 158.99, n: 3, mult: 1.15, jc: "both", runs: [
        R("1. I am the Parent of "), FB("student_name", "(Student Name as Per Passport)"), B(","), R(" Minor of age, born on "),
        FB("student_dob", "(Student DOB)"), R(" "), FB("student_nationality", "(Nationality)"), R(" National with Passport No: "),
        FB("student_passport_number", "(Student Passport Number)"), R(" , Date of issue: "), FB("student_passport_issue_date", "(Student Passport Issuing Date)"),
        B(", "), R("Date of   Expiry: "), FB("student_passport_expiry_date", "(Student Passport Expiry Date)"),
      ] },
      { y: 217.07, n: 6, mult: 1.15, jc: "both", runs: [
        R("2. I state that my "), FB("child_relation", "(Daughter/Son)"), R("  "), FB("student_name", "(Student Name as Per Passport)"), B("."),
        R(" is under age and thereby authorize "), ...LINDA("th"), R(" to represent my "), FB("child_relation", "(Daughter/Son)"),
        R(" with the National Center for Educational Quality Enhancement, Ministry of Education and Science of Georgia in order to enroll "),
        FB("pronoun_object", "(her/him)"), R(" at the "), FB("university_name", "(University Name)"),
        R(" through the Ministry of Education and Science of Georgia, or with any other governmental or non-         governmental bodies, sign any necessary applications and documents, submit and collect documents  and act in my capacity."),
      ] },
      { y: 333.4, n: 4, mult: 1.15, jc: "both", runs: [
        R("3. I also authorize "), ...LINDA("TH"),
        R(" to fill Residency Permit application in Justice House, Tbilisi on behalf of me and also give authority to my "),
        FB("child_relation", "(Daughter/Son)"), R(" to take residence permit in Tbilisi, Georgia."),
      ] },
      { y: 406.19, mult: 1.15, jc: "both", runs: [
        R("4. I have no objection to my "), FB("child_relation", "(Daughter/Son)"), R("  travelling to Georgia for study."),
      ] },
      { y: 441.23, mult: 1.15, jc: "both", runs: [
        R("5. I will be responsible for my "), FB("child_relation", "(Daughter/Son)"), R("  "), FB("student_name", "(Student Name as Per Passport)"), B("."),
      ] },
      // The original stretches this single line to the right margin: justified + a trailing line break.
      { y: 478.43, n: 2, mult: 1.15, jc: "both", ind: { left: 11 }, runs: [
        R("Solemnly affirmed and signed before me on "), FB("notary_date", "(Date)"), R(" at "), FB("notary_place", "(Place of Notary)"), B("."), BR,
      ] },
      { y: 571.31, mult: 1.15, ind: { left: 280.49 }, runs: [R("1.   DEPONENT")] },
    ],
  },

  // ---------------------------------------------------------------------------------------- Power of Attorney
  {
    slug: "power-of-attorney",
    original: "POA FATHER.pdf",
    page: { left: 72, right: 72, top: 72, bottom: 72 },
    size: 11,
    title: { text: "POWER OF ATTORNEY", y: 644.34 },
    cont: { x: 461.71, y: 749.87, size: 11 },
    body: [
      { y: 73.07, jc: "center", runs: [R("-2-")] },
      { y: 100.19, n: 4, mult: 1.15, runs: [
        R("I, "), FB("executant_name", "Fathers Name (as per fathers Aadhar card)"), R(" "), F("executant_age_status", "Minor"),
        R(" of age residing at "), FB("executant_address", "(Students Address as per passport)"), R(" born on "),
        FB("executant_dob", "(Father’s DOB)"), B(", "), FB("executant_nationality", "(Nationality)"), R(" Citizen with Passport No: "),
        FB("executant_passport_number", "(Fathers Passport Number)"), R(" Issued by "), FB("executant_passport_authority", "(Fathers Passport Issuing Authority)"),
        R(", on "), FB("executant_passport_issue_date", "(Fathers Passport Issuing date)"), R(", do hereby solemnly affirm and declare as under:"),
      ] },
      { y: 172.91, n: 5, mult: 1.15, runs: [
        R("1. I am the "), FB("parent_relation", "(Father/Mother)"), R(" of "), FB("student_name", "Student Name (As per Passport)"),
        R(", who is "), F("student_age_status", "(Major/Minor)"), R(" of age born on "), FB("student_dob", "(Students DOB)"), B(","), BR,
        FB("student_nationality", "(Nationality)"), R(" Citizen with Passport No: "), FB("student_passport_number", "(Students Passport No)"), BR,
        R("Date of Issue: "), FB("student_passport_issue_date", "(Students Passport Issuing Date)"), BR,
        R("Date of Expiry : "), FB("student_passport_expiry_date", "(Students Passport Expiry Date)"),
      ] },
      { y: 260.27, n: 7, mult: 1.15, runs: [
        R("2. I state that my "), FB("child_relation", "(daughter/Son)"), B(" "), FB("student_name", "Student Name (As per Passport)"),
        R(", is under age and thereby authorize "), ...BIJIN("to represent my "), FB("child_relation", "(daughter/Son)"),
        R(" with the National Center for Educational Quality Enhancement, Ministry of Education and Science of Georgia in order to enroll "),
        F("pronoun_object", "her"), R(" at the "), FB("university_name", "(University)"),
        R(" through the Ministry of Education and Science of Georgia, or with any other governmental or non-governmental bodies, sign any necessary applications and documents, submit and collect documents and act in my "),
        F("child_relation", "daughter"), R("’s capacity."),
      ] },
      { y: 391.31, n: 6, mult: 1.15, runs: [
        R("3. I also authorize "), ...BIJIN(" to be my representative in all banks, for account opening, Bank statement, to take any kind of document/s, deposit, withdraw and transfer money, to receive and collect Plastic card, Internet and Mobile banking activation, pin and passwords, to fix blocked account, sign any necessary applications and documents and to carry out any activities related to banking on my "),
        FB("child_relation", "(daughter/son)"), R(" behalf."),
      ] },
      { y: 493.07, n: 7, mult: 1.15, runs: [
        R("4. I also authorize "), ...BIJIN("to fill and apply Temporary Residency Permit application in Public Service Hall, to apply for extension, to apply for visa, submit house owner form, to collect my Temporary Resident card, sign any necessary applications and documents, submit and collect any documents and act in my "),
        FB("child_relation", "(daughter/son)"), R(" capacity in Public Service Hall in Tbilisi, on behalf of me and also give authority to my "),
        FB("child_relation", "(daughter/son)"), R(" to take residence permit in Tbilisi, Georgia."),
      ] },
      { y: 623.87, mult: 1.15, tabs: [304.31], runs: [FB("notary_date", "(Date)"), TAB, R("Signature:")] },
      { y: 711.23, mult: 1.15, runs: [R("PHOTO")] },
    ],
  },

  // ---------------------------------------------------------------------------------------- Affidavit of Authority
  {
    slug: "letter-of-authority",
    original: "Affidavit of Authority.pdf",
    page: { left: 92.15, right: 92.05, top: 72, bottom: 72 },
    size: 11,
    title: { text: "AFFIDAVIT OF AUTHORITY", y: 624.42 },
    cont: { x: 435.86, y: 725.97, size: 12 },
    numbering: { text: "%1", size: 12, left: 36, hanging: 18 },
    box: { x: 108.2, y: 642.2, w: 83.5, h: 79, label: "PHOTO OF    STUDENT" },
    body: [
      { y: 73.17, size: 12, jc: "center", box: true, runs: [R("-2-")] },
      { y: 142.43, n: 4, mult: 1.5, jc: "both", runs: [
        R("I ,the undersigned"), B(" "), FBU("student_name", "Student Name (as per students passport)"), B(" "),
        FBU("student_age_status", "(Major/ minor)"), B(" "), R("of age, Date of Birth "), FBU("student_dob", "(DoB)"), R(", "),
        FBU("student_nationality", "(Nationality)"), R(" National, "), FBU("student_address", "Students Address (As Per Students Passport)"),
        R(", holding "), FBU("student_nationality", "(Nationality)"), R(" passport bearing no: "),
        FBU("student_passport_number", "Students Passport No (As Per Students Passport)"),
        R(" do here by solemnly affirm and state as follows would like to state as under:"),
      ] },
      { y: 232.71, n: 2, mult: 1.5, jc: "both", num: true, extra: 1.72, runs: [
        R("That I am applying for Georgian Student D3"), R(" Visa ", { font: "Calibri" }), R("to for the purpose of pursuing my studies at "),
        FBU("university_name", "(University)"), R(" located in "), FBU("university_location", "(University location)"),
      ] },
      { y: 292.19, n: 6, mult: 1.5, jc: "both", num: true, extra: 1.72, runs: [
        R("That I hereby authorise MR RAVI LUCAS PATIL holding Aadhaar Card bearing no.5850 4212 5021 "), B("OR "),
        R("Mr JADEN BRUNO GOMINDES holding Aadhaar Card bearing no.4867 0617 8696 "), B("OR "),
        R("Miss ALANCIA GONSALVES holding Aadhaar Card bearing no. 5978 0163 3716 to act on my behalf for the purpose of submitting my Georgian Student D3 Visa application along with all required supporting documents."),
      ] },
      { y: 428.51, n: 5, mult: 1.5, jc: "both", num: true, extra: 1.72, runs: [
        R("That the above-mentioned authorised persons are permitted to represent me, complete any necessary formalities, sign and submit any required documents (where applicable), communicate with the concerned authorities, and collect my processed passport from the VFS Global Visa Application Centre for Georgia in Goa, India, after completion of the visa process."),
      ] },
      { y: 550.43, mult: 1.5, ind: { left: 33.0 }, runs: [
        R("Solemnly affirmed and signed before me on  "), FBU("notary_date", "(date of the notary)"), R(" at "), FBU("notary_place", "(place of notary)"), R("."),
      ] },
      { y: 669.23, mult: 1.5, ind: { left: 353.05 }, runs: [R("DEPONENT")] },
    ],
  },
];

// ------------------------------------------------------------------------------------------------ OOXML writer
const xmlText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fontXml = (font) => `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>`;

/** <w:rPr> in schema order: rFonts, b, bCs, sz, szCs, u, vertAlign. */
function rPr(spec, f) {
  const size = f.size ?? spec.size;
  return `<w:rPr>${fontXml(f.font ?? "Times New Roman")}${f.b ? "<w:b/><w:bCs/>" : ""}<w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/>`
    + `${f.u ? '<w:u w:val="single"/>' : ""}${f.sup ? '<w:vertAlign w:val="superscript"/>' : ""}</w:rPr>`;
}

function runsXml(spec, runs, mode) {
  return runs.map((r) => {
    switch (r.kind) {
      case "br": return "<w:r><w:br/></w:r>";
      case "tab": return `<w:r>${rPr(spec, {})}<w:tab/></w:r>`;
      case "tag": return `<w:r>${rPr(spec, {})}<w:t xml:space="preserve">${r.tag}</w:t></w:r>`;
      case "field": return `<w:r>${rPr(spec, r)}<w:t xml:space="preserve">${mode === "original" ? xmlText(r.label) : `{${r.key}}`}</w:t></w:r>`;
      default: return `<w:r>${rPr(spec, r)}<w:t xml:space="preserve">${xmlText(r.text)}</w:t></w:r>`;
    }
  }).join("");
}

/** pPr in schema order: pageBreakBefore, numPr, tabs, spacing, ind, jc. */
function pPr(p) {
  return "<w:pPr>"
    + (p.pageBreakBefore ? "<w:pageBreakBefore/>" : "")
    + (p.num ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : "")
    + (p.tabs?.length ? `<w:tabs>${p.tabs.map((t) => `<w:tab w:val="left" w:pos="${tw(t)}"/>`).join("")}</w:tabs>` : "")
    + `<w:spacing w:before="${tw(p.before ?? 0)}" w:after="0" ${p.exact ? `w:line="${tw(p.exact)}" w:lineRule="exact"` : `w:line="${Math.round(240 * (p.mult ?? 1))}" w:lineRule="auto"`}/>`
    + (p.ind ? `<w:ind w:left="${tw(p.ind.left ?? 0)}"${p.ind.hanging ? ` w:hanging="${tw(p.ind.hanging)}"` : ""}/>` : "")
    + `<w:jc w:val="${p.jc ?? "left"}"/>`
    + "</w:pPr>";
}

/**
 * The photo box: a page-anchored rectangle with the original's label, vertically centred (wps shape — what Word and
 * LibreOffice render). The VML fallback (old Word, and the in-app docx-preview) is a stroked rectangle plus a text box
 * at the same spot. Anchored in the "-2-" paragraph: the original's text stream has the label just before "-2-".
 */
function photoBoxXml(box) {
  // The measured box is the OUTER edge of a 1 pt line: the shape geometry sits half a line inside it.
  const x = box.x + 0.5, y = box.y + 0.5, w = box.w - 1, h = box.h - 1;
  const label = `<w:r><w:rPr>${fontXml("Calibri")}<w:color w:val="000000"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr><w:t xml:space="preserve">${xmlText(box.label)}</w:t></w:r>`;
  const para = `<w:p><w:pPr><w:spacing w:before="0" w:after="160" w:line="259" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>${label}</w:p>`;
  const lines = box.label.includes("OF") ? 2 : 1;
  const fallbackPara = `<w:p><w:pPr><w:spacing w:before="${tw((h - lines * 18.4) / 2 - 3.6)}" w:after="0" w:line="259" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>${label}</w:p>`;
  // left/top 0 + page-relative margins: Word adds nothing for the zeros; docx-preview (whose page <section> is the
  // positioned box) would otherwise start from the centred "-2-" line.
  const vmlStyle = `position:absolute;left:0;top:0;margin-left:${x}pt;margin-top:${y}pt;width:${w}pt;height:${h}pt;`
    + "z-index:-251657216;mso-position-horizontal-relative:page;mso-position-vertical-relative:page";
  return "<w:r><mc:AlternateContent><mc:Choice Requires=\"wps\"><w:drawing>"
    + `<wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="251659264" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1">`
    + `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${emu(x)}</wp:posOffset></wp:positionH>`
    + `<wp:positionV relativeFrom="page"><wp:posOffset>${emu(y)}</wp:posOffset></wp:positionV><wp:extent cx="${emu(w)}" cy="${emu(h)}"/>`
    + `<wp:effectExtent l="6350" t="6350" r="6350" b="6350"/><wp:wrapNone/><wp:docPr id="1" name="Photo box"/><wp:cNvGraphicFramePr/>`
    + `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">`
    + `<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`
    + `<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:miter lim="800000"/></a:ln></wps:spPr>`
    + `<wps:txbx><w:txbxContent>${para}</w:txbxContent></wps:txbx>`
    + `<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="ctr" anchorCtr="0"><a:noAutofit/></wps:bodyPr>`
    + "</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict>"
    + `<v:rect style="${vmlStyle}" fillcolor="#FFFFFF" stroked="t"><v:stroke color="#000000" weight="1pt"/></v:rect>`
    + `<v:shape style="${vmlStyle}" coordsize="21600,21600" path="m,l,21600r21600,l21600,xe" filled="f" stroked="f">`
    + `<v:textbox><w:txbxContent>${fallbackPara}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
}

const lineHeight = (font, size, mult) => (LINE[font] ?? LINE["Times New Roman"]) * size * mult;
const paragraphTop = (spec, p) => p.top ?? p.y - TOP_OFFSET * (p.size ?? spec.size);
const paragraphHeight = (spec, p) => (p.n ?? 1) * lineHeight("Times New Roman", p.size ?? spec.size, p.mult ?? 1) + (p.extra ?? 0);

/** The document body: page-1 title page, then page 2 with every paragraph placed at the original's position. */
function documentXml(spec, mode) {
  const { page } = spec;
  const out = [];
  // Page 1: the title and "Cont'd page 2", at the original positions (paragraph spacing from the top margin).
  const titleTop = spec.title.y - TOP_OFFSET * 16;
  out.push(`<w:p>${pPr({ before: titleTop - page.top, jc: "center" })}${runsXml({ size: 16 }, [BU(spec.title.text)], mode)}</w:p>`);
  const contTop = spec.cont.y - TOP_OFFSET * spec.cont.size;
  const contBefore = contTop - (titleTop + lineHeight("Times New Roman", 16, 1));
  out.push(`<w:p>${pPr({ before: contBefore, ind: { left: spec.cont.x - 0.59 - page.left } })}${runsXml({ size: spec.cont.size }, [R("Cont’d page 2")], mode)}</w:p>`);

  // Page 2.
  let bottom = page.top;
  if (spec.pageTwoSpacer) {
    out.push(`<w:p>${pPr({ pageBreakBefore: true, exact: spec.pageTwoSpacer })}</w:p>`);
    bottom += spec.pageTwoSpacer;
  }
  const paragraphs = spec.body.flatMap((p) => (p.when ? [{ tag: `{#${p.when}}` }, ...p.paras, { tag: `{/${p.when}}` }] : [p]));
  let first = !spec.pageTwoSpacer;
  for (const p of paragraphs) {
    if (p.tag) {
      out.push(`<w:p>${pPr({})}${runsXml(spec, [{ kind: "tag", tag: p.tag }], mode)}</w:p>`);
      continue;
    }
    const top = paragraphTop(spec, p);
    const before = first ? 0 : Math.max(0, top - bottom);
    const ind = p.num ? { left: spec.numbering.left, hanging: spec.numbering.hanging } : p.ind;
    const props = pPr({ ...p, before, ind, pageBreakBefore: first });
    const box = p.box && spec.box ? photoBoxXml(spec.box) : "";
    out.push(`<w:p>${props}${box}${runsXml({ ...spec, size: p.size ?? spec.size }, p.runs, mode)}</w:p>`);
    bottom = (first ? page.top : top) + paragraphHeight(spec, p);
    first = false;
  }
  const sect = `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="${tw(page.top)}" w:right="${tw(page.right)}" w:bottom="${tw(page.bottom)}" `
    + `w:left="${tw(page.left)}" w:header="708" w:footer="708" w:gutter="0"/><w:cols w:space="708"/></w:sectPr>`;
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
    + 'xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:v="urn:schemas-microsoft-com:vml" '
    + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:w10="urn:schemas-microsoft-com:office:word" '
    + 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" '
    + 'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" mc:Ignorable="w14">'
    + `<w:body>${out.join("")}${sect}</w:body></w:document>`;
}

function stylesXml(spec) {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + `<w:docDefaults><w:rPrDefault><w:rPr>${fontXml("Times New Roman")}<w:sz w:val="${spec.size * 2}"/><w:szCs w:val="${spec.size * 2}"/><w:lang w:val="en-IN" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>`
    + '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>'
    + "</w:styles>";
}

function numberingXml(spec) {
  const n = spec.numbering;
  const lvl = n ? `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${n.text}"/><w:lvlJc w:val="left"/>`
    + `<w:pPr><w:ind w:left="${tw(n.left)}" w:hanging="${tw(n.hanging)}"/></w:pPr><w:rPr>${fontXml("Times New Roman")}<w:sz w:val="${n.size * 2}"/><w:szCs w:val="${n.size * 2}"/></w:rPr></w:lvl>` : "";
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + (n ? `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/>${lvl}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>` : "")
    + "</w:numbering>";
}

const SETTINGS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
  + '<w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/>'
  + '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>';
const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
  + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
  + '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'
  + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
  + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>';
const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
  + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>';
const DOC_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
  + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>'
  + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>';
const coreXml = (spec) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
  + 'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
  + `<dc:title>${xmlText(spec.title.text)}</dc:title><dc:description>Built from templates/affidavits/originals/${xmlText(spec.original)}</dc:description></cp:coreProperties>`;

const FIXED_DATE = new Date(Date.UTC(2026, 0, 1));
/** The Word package for one spec. mode "template" = `{key}` tags; "original" = the original's labels. Deterministic bytes. */
export function buildDocx(spec, mode = "template") {
  const zip = new PizZip();
  const add = (name, data) => zip.file(name, data, { date: FIXED_DATE, createFolders: false });
  add("[Content_Types].xml", CONTENT_TYPES);
  add("_rels/.rels", ROOT_RELS);
  add("docProps/core.xml", coreXml(spec));
  add("word/document.xml", documentXml(spec, mode));
  add("word/styles.xml", stylesXml(spec));
  add("word/settings.xml", SETTINGS);
  add("word/numbering.xml", numberingXml(spec));
  add("word/_rels/document.xml.rels", DOC_RELS);
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

// ------------------------------------------------------------------------------------------------ Parity check
/**
 * Visible text of a package's main document, as printed: Word list numbers ("1.", "2." … from numbering.xml) are
 * included, and the VML fallback copy of the photo box label is not counted twice.
 */
export function visibleText(docx) {
  const zip = new PizZip(docx);
  const lvlText = /<w:lvlText w:val="([^"]*)"\/>/.exec(zip.file("word/numbering.xml")?.asText() ?? "")?.[1] ?? "%1.";
  let n = 0;
  const xml = zip.file("word/document.xml").asText().replace(/<mc:Fallback>.*?<\/mc:Fallback>/gs, "")
    .replace(/(<w:pPr>(?:(?!<\/w:pPr>).)*<w:numPr>(?:(?!<\/w:pPr>).)*<\/w:pPr>)/gs, (pPrXml) => `${pPrXml}<w:t>${lvlText.replace("%1", String(++n))}</w:t>`);
  return [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** The original reproduced by the spec: original labels in place of fields, the original's conditions / loop rows. */
export function originalModeDocx(spec) {
  const doc = new Docxtemplater(new PizZip(buildDocx(spec, "original")), { paragraphLoop: true, linebreaks: false });
  doc.render(spec.original_data ?? {});
  return doc.getZip().generate({ type: "nodebuffer", compression: "DEFLATE" });
}
export const originalModeText = (spec) => visibleText(originalModeDocx(spec));

export const squash = (s) => s.replace(/\s+/g, "");

/** pdftotext -raw of an original (null when poppler is not installed). */
export function extractPdfText(file) {
  try {
    return execFileSync("pdftotext", ["-raw", "-enc", "UTF-8", file, "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

/** First difference between two whitespace-free strings, with context (for a readable failure). */
export function firstDifference(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i === a.length && i === b.length ? null : { at: i, expected: b.slice(Math.max(0, i - 40), i + 40), actual: a.slice(Math.max(0, i - 40), i + 40) };
}

// ------------------------------------------------------------------------------------------------ Build
function main() {
  const missing = TEMPLATE_SPECS.filter((s) => !fs.existsSync(path.join(ORIGINALS_DIR, s.original)));
  if (missing.length) {
    console.error("Original template(s) missing from templates/affidavits/originals/ — nothing was built (no template ever falls back to another):");
    for (const s of missing) console.error(`  ${s.slug}: "${s.original}"`);
    process.exit(1);
  }
  fs.mkdirSync(ORIGINAL_TEXT_DIR, { recursive: true });
  let failed = false;
  for (const spec of TEMPLATE_SPECS) {
    const pdf = path.join(ORIGINALS_DIR, spec.original);
    const textFile = path.join(ORIGINAL_TEXT_DIR, `${spec.slug}.txt`);
    const extracted = extractPdfText(pdf);
    if (extracted !== null) fs.writeFileSync(textFile, extracted);
    else if (!fs.existsSync(textFile)) throw new Error(`pdftotext is not installed and ${textFile} does not exist`);
    const diff = firstDifference(squash(originalModeText(spec)), squash(fs.readFileSync(textFile, "utf8")));
    if (diff) {
      failed = true;
      console.error(`${spec.slug}: wording differs from "${spec.original}" at character ${diff.at}\n  original: …${diff.expected}…\n  template: …${diff.actual}…`);
      continue;
    }
    const docx = buildDocx(spec);
    const keys = [...new Set([...new PizZip(docx).file("word/document.xml").asText().matchAll(/\{([a-z][a-z_0-9]*)\}/g)].map((m) => m[1]))];
    fs.writeFileSync(path.join(TEMPLATE_DIR, `${spec.slug}.docx`), docx);
    console.log(`${spec.slug}.docx ← "${spec.original}" · wording identical · ${keys.length} fields: ${keys.join(" ")}`);
  }
  if (failed) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
