/**
 * Affidavit template registry (pure: no imports, so it runs on the server, the client and in `npm run test:unit`).
 *
 * Six templates, each built from ITS OWN original PDF (templates/affidavits/originals/, read-only) by
 * scripts/tokenize-affidavit-templates.mjs — no template is cloned from another. Every entry maps that template's
 * `{placeholder}`s (every yellow fill-in of the original) to a review field.
 *
 * Pre-fill priority for every person-related value (044 + 049 + 050 + 051):
 *   1. the person's identity document read by OCR — admin-verified values first, then unreviewed high-confidence values
 *      (src/lib/parent-ocr-model.ts `parentOcrValues`, passed in as `parentOcr`). Aadhaar fills only the Aadhaar name /
 *      number, PAN only the PAN name / number, a parent's OWN passport only their passport number / dates / authority /
 *      nationality (+ date of birth); the Student Passport fills the student's passport details and each parent's
 *      "Name as per Student's Passport"; the Student's Class 12th Marksheet (051) fills ONLY the student's marksheet name.
 *      Bank statement names never come from OCR.
 *   2. the value saved in Saved Person Details (student_name_diversion_profiles, per student × student/mother/father)
 *   3. the student's CRM column (students.*) — see CRM_FALLBACK below
 *   4. nothing → manual entry in the review step.
 * Legal values are never guessed. Suggestions are only pre-fills: every review field can be edited, the edited values
 * are stored only in that document's input_snapshot, and nothing is written back to `students` or the saved details.
 *
 * Templates sworn by "a parent or another person" carry a `selector` (FS sponsor · Name Divergence subject · NOC
 * deponent · POA parent). Choosing another option swaps every untouched pre-fill for that person's (`affidavitPresets`).
 */

export type AffidavitFieldGroup = "student" | "parent" | "university" | "document";
export type AffidavitFieldType = "text" | "date" | "textarea" | "select";
/** How a cleaned value is written into the document. `date_in` = ISO yyyy-mm-dd → DD/MM/YYYY (Indian). */
export type AffidavitFieldFormat = "none" | "upper" | "date_in" | "aadhaar";

// ---------------------------------------------------------------------------------------------------------------
// 044: Saved Person Details — per student, one row per student / mother / father.
// ---------------------------------------------------------------------------------------------------------------
export type PersonRole = "student" | "mother" | "father";
export const PERSON_ROLES: readonly { key: PersonRole; label: "Student" | "Mother" | "Father" }[] = [
  { key: "student", label: "Student" }, { key: "mother", label: "Mother" }, { key: "father", label: "Father" },
];
export const personRoleLabel = (role: PersonRole) => PERSON_ROLES.find((r) => r.key === role)!.label;

export const PERSON_DETAIL_KEYS = [
  "passport_name", "aadhaar_name", "pan_name", "bank_statement_name", "marksheet_name",
  "aadhaar_number", "pan_number", "nationality", "date_of_birth",
  "passport_number", "passport_issue_date", "passport_expiry_date", "passport_issuing_authority", "passport_address",
] as const;
export type PersonDetailKey = (typeof PERSON_DETAIL_KEYS)[number];
export type PersonProfile = Record<PersonDetailKey, string | null>;
export type PersonProfiles = Record<PersonRole, PersonProfile>;
/** One saved row as Settings reads it. */
export type PersonProfileEntry = PersonProfile & { person_role: PersonRole; updated_at: string; updated_by: string | null };

export type PersonDetail = {
  key: PersonDetailKey;
  section: "names" | "identity" | "passport";
  type: "text" | "date" | "textarea";
  maxLength: number;
  /** Roles the detail is asked for (absent = all three). */
  roles?: readonly PersonRole[];
  label: (role: PersonRole) => string;
  placeholder?: string;
};
const own = (role: PersonRole) => `${personRoleLabel(role)}’s`;
/** What Settings → Saved Person Details asks for, per person (exactly what the six templates print). */
export const PERSON_DETAILS: readonly PersonDetail[] = [
  { key: "passport_name", section: "names", type: "text", maxLength: 120,
    label: (r) => (r === "student" ? "Student’s Name as per Passport" : `${own(r)} Name as per Student’s Passport`) },
  { key: "aadhaar_name", section: "names", type: "text", maxLength: 120, label: (r) => `${own(r)} Name as per Aadhaar Card` },
  { key: "pan_name", section: "names", type: "text", maxLength: 120, label: (r) => `${own(r)} Name as per PAN Card` },
  { key: "bank_statement_name", section: "names", type: "text", maxLength: 120, label: (r) => `${own(r)} Name as per Bank Statement` },
  { key: "marksheet_name", section: "names", type: "text", maxLength: 120,
    label: (r) => (r === "student" ? "Student’s Name as per Marksheet" : `${own(r)} Name as per Student’s Marksheet`) },
  { key: "aadhaar_number", section: "identity", type: "text", maxLength: 14, label: (r) => `${own(r)} Aadhaar Number`, placeholder: "12 digits" },
  { key: "pan_number", section: "identity", type: "text", maxLength: 10, label: (r) => `${own(r)} PAN Number`, placeholder: "ABCDE1234F" },
  { key: "nationality", section: "identity", type: "text", maxLength: 60, label: (r) => `${own(r)} Nationality`, placeholder: "e.g. Indian" },
  { key: "date_of_birth", section: "identity", type: "date", maxLength: 10, label: (r) => `${own(r)} Date of Birth` },
  { key: "passport_number", section: "passport", type: "text", maxLength: 20, label: (r) => `${own(r)} Passport Number` },
  { key: "passport_issue_date", section: "passport", type: "date", maxLength: 10, label: (r) => `${own(r)} Passport Issue Date` },
  { key: "passport_expiry_date", section: "passport", type: "date", maxLength: 10, label: (r) => `${own(r)} Passport Expiry Date` },
  { key: "passport_issuing_authority", section: "passport", type: "text", maxLength: 120, label: (r) => `${own(r)} Passport Issuing Authority`,
    placeholder: "e.g. Regional Passport Office, Panaji" },
  { key: "passport_address", section: "passport", type: "textarea", maxLength: 400, roles: ["student"],
    label: () => "Address as per Student’s Passport" },
];

export const emptyPersonProfile = (): PersonProfile => Object.fromEntries(PERSON_DETAIL_KEYS.map((k) => [k, null])) as PersonProfile;
export function personProfilesFrom(rows: readonly (Partial<Record<PersonDetailKey, string | null>> & { person_role: string })[]): PersonProfiles {
  const out: PersonProfiles = { student: emptyPersonProfile(), mother: emptyPersonProfile(), father: emptyPersonProfile() };
  for (const row of rows) {
    if (!(row.person_role in out)) continue;
    for (const k of PERSON_DETAIL_KEYS) out[row.person_role as PersonRole][k] = text(row[k]);
  }
  return out;
}

/** The student row columns the affidavits read (the CRM side of the pre-fill). */
export type AffidavitStudentRow = {
  id: string;
  full_name: string | null;
  gender: "male" | "female" | "other" | null;
  date_of_birth: string | null;
  nationality: string | null;
  passport_number: string | null;
  address: string | null;
  course: string | null;
  father_name: string | null;
  mother_name: string | null;
  aadhaar_number: string | null;
  father_passport_no: string | null;
  mother_passport_no: string | null;
};

/**
 * CRM fallbacks (priority 2), per person and detail. Anything not listed has no CRM source: parents' nationality,
 * date of birth, Aadhaar number, PAN and passport dates / authority, and every passport date of the student.
 */
export const CRM_FALLBACK: Record<PersonRole, Partial<Record<PersonDetailKey, (s: AffidavitStudentRow) => string | null>>> = {
  student: {
    passport_name: (s) => s.full_name, passport_number: (s) => s.passport_number, date_of_birth: (s) => s.date_of_birth,
    nationality: (s) => s.nationality, passport_address: (s) => s.address, aadhaar_number: (s) => s.aadhaar_number,
  },
  father: { aadhaar_name: (s) => s.father_name, passport_number: (s) => s.father_passport_no },
  mother: { aadhaar_name: (s) => s.mother_name, passport_number: (s) => s.mother_passport_no },
};

/** What a resolver may read: the student's CRM row, university, saved person details and NEET category. */
export type AffidavitStudentContext = {
  student: AffidavitStudentRow;
  university: { name: string; short_name: string | null; city: string | null; country_code: string | null; country_name: string | null } | null;
  /** 044 saved details (absent = none saved). */
  profiles?: PersonProfiles;
  /** 049–051: tier 1–2 values read from the identity documents (Aadhaar / PAN / passports / Student marksheet; absent = none). */
  parentOcr?: ParentOcrContext;
  /** student_neet_records.category, used only when it is exactly one of the NEET categories below. */
  neetCategory?: string | null;
  /** ISO day for Major / Minor (Asia/Kolkata "today"); absent = unknown. */
  today?: string;
  /** The template selector's current option (absent = the template default). */
  selection?: string;
};

/** 049: per parent, the Saved Person Details keys filled from a parent identity document. */
export type ParentOcrContext = Partial<Record<"student" | "mother" | "father", Partial<Record<PersonDetailKey, { value: string; source: "ocr_verified" | "ocr_extracted" }>>>>;
/** ocr_verified / ocr_extracted (049) → saved (044) → crm. */
export type AffidavitSource = "ocr_verified" | "ocr_extracted" | "saved" | "crm";
type Suggestion = { value: string; source: AffidavitSource } | null;
type Resolver = (ctx: AffidavitStudentContext) => Suggestion;

export type AffidavitField = {
  key: string;
  label: string;
  /** Label per selector option (e.g. "Father’s Name as per Student’s Passport"). */
  roleLabels?: Readonly<Record<string, string>>;
  group: AffidavitFieldGroup;
  type: AffidavitFieldType;
  required: boolean;
  /** For `select` fields: the only accepted values (exact text written into the document). */
  options?: readonly string[];
  maxLength: number;
  help?: string;
  /** Pre-fill (parent document OCR → saved details → CRM); null = always manual. Never fabricates a value. */
  resolve: Resolver | null;
  format: AffidavitFieldFormat;
  /** false = an input that is not printed itself (e.g. the person a document is for). */
  inDocument?: boolean;
  /** Shown and required only for these selector options (the template prints it only for them). */
  onlyFor?: readonly string[];
};

export type AffidavitSelector = {
  /** The field holding the choice. */
  key: string;
  options: readonly { value: string; role: PersonRole }[];
  default: string;
};

export type AffidavitTemplate = {
  slug: string;
  /** Exact title printed on the original. */
  name: string;
  /** Short name staff know the document by. */
  label: string;
  /** Standardized download filename (Student-<downloadName>[-vN].ext). */
  downloadName: string;
  description: string;
  /** File name inside templates/affidavits/. */
  templateFile: string;
  /** The original this template is built from (templates/affidavits/originals/). */
  originalFile: string;
  countryScope: "all" | readonly string[];
  /** georgia_v2 checklist item this document fulfils (dms_item_templates.code) and that item's automatic rule. */
  dmsCode: string;
  dmsRule: "none" | "minor_only" | "non_goa_only" | "dmd_only";
  selector?: AffidavitSelector;
  fields: readonly AffidavitField[];
  /** Extra tags computed from the cleaned values (condition flags, loop rows, derived wording). */
  derive?: (values: Record<string, string>) => AffidavitRenderData;
  /** Cross-field checks (field key → message), run after every field is individually valid. */
  validate?: (values: Record<string, string>) => Record<string, string>;
};

// ---------------------------------------------------------------------------------------------------------------
// Resolvers
// ---------------------------------------------------------------------------------------------------------------
function text(value: string | null | undefined): string | null {
  const v = (value ?? "").replace(/\s+/g, " ").trim();
  return v ? v : null;
}
const crm = (value: string | null | undefined): Suggestion => { const v = text(value); return v ? { value: v, source: "crm" } : null; };
const fixed = (value: string | null): Suggestion => (value ? { value, source: "crm" } : null);

/** 049 + 050: a person's value read from their identity documents (verified first). */
function ocrValue(ctx: AffidavitStudentContext, role: PersonRole, key: PersonDetailKey): Suggestion {
  const hit = ctx.parentOcr?.[role]?.[key];
  const value = text(hit?.value);
  return value && hit ? { value, source: hit.source } : null;
}
/** Parent document OCR (1) → saved value (2) → CRM column (3) → null (4). */
export function personValue(ctx: AffidavitStudentContext, role: PersonRole, key: PersonDetailKey): Suggestion {
  const ocr = ocrValue(ctx, role, key);
  if (ocr) return ocr;
  const saved = text(ctx.profiles?.[role]?.[key]);
  if (saved) return { value: saved, source: "saved" };
  return crm(CRM_FALLBACK[role][key]?.(ctx.student));
}
/**
 * Document-sourced values only (Name Divergence document names): the parent's document OCR, else the saved value. A CRM
 * name is never presented as a name "as per" a document.
 */
function savedValue(ctx: AffidavitStudentContext, role: PersonRole, key: PersonDetailKey): Suggestion {
  const ocr = ocrValue(ctx, role, key);
  if (ocr) return ocr;
  const saved = text(ctx.profiles?.[role]?.[key]);
  return saved ? { value: saved, source: "saved" } : null;
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** 18 or older on `today` (ISO days; false when either is unknown). */
export function isAdultOn(dob: string | null | undefined, today: string | null | undefined): boolean {
  const b = ISO_DAY.exec(dob ?? ""), t = ISO_DAY.exec(today ?? "");
  if (!b || !t) return false;
  return `${Number(t[1]) - 18}-${t[2]}-${t[3]}` >= `${b[1]}-${b[2]}-${b[3]}`;
}
const byGender = (female: string, male: string): Resolver => (c) =>
  fixed(c.student.gender === "female" ? female : c.student.gender === "male" ? male : null);

const SELECTION_ROLE: Readonly<Record<string, PersonRole>> = { Student: "student", Father: "father", Mother: "mother" };
/** Resolver on the person chosen in the template's selector. */
const chosen = (pick: (c: AffidavitStudentContext, role: PersonRole) => Suggestion, fallbackRole: PersonRole): Resolver => (c) =>
  pick(c, SELECTION_ROLE[c.selection ?? ""] ?? fallbackRole);
const selectionOr = (fallback: string): Resolver => (c) => fixed(c.selection ?? fallback);

// ---------------------------------------------------------------------------------------------------------------
// Shared fields
// ---------------------------------------------------------------------------------------------------------------
type Extra = Partial<Omit<AffidavitField, "key" | "label" | "group" | "resolve">>;
const field = (key: string, label: string, group: AffidavitFieldGroup, resolve: Resolver | null, extra: Extra = {}): AffidavitField =>
  ({ key, label, group, resolve, type: "text", required: true, maxLength: 120, format: "none", ...extra });

const studentAge: Resolver = (c) => {
  const dob = personValue(c, "student", "date_of_birth")?.value;
  if (!dob || !c.today) return null;
  return fixed(isAdultOn(dob, c.today) ? "Major" : "Minor");
};
const universityLocation: Resolver = (c) => {
  const city = text(c.university?.city), country = text(c.university?.country_name);
  return city && country ? fixed(`${city}, ${country}`) : null;
};
const PASSPORT_ADDRESS_HELP = "The address printed on the student’s passport (Saved Person Details → Student, else the CRM address).";
const DATE: Extra = { type: "date", maxLength: 10, format: "date_in" };
const AADHAAR: Extra = { maxLength: 14, format: "aadhaar" };

const S = {
  name: field("student_name", "Student’s Name (as per Passport)", "student", (c) => personValue(c, "student", "passport_name")),
  dob: field("student_dob", "Student’s Date of Birth", "student", (c) => personValue(c, "student", "date_of_birth"), DATE),
  nationality: field("student_nationality", "Student’s Nationality", "student", (c) => personValue(c, "student", "nationality"), { maxLength: 60 }),
  passport: field("student_passport_number", "Student’s Passport Number", "student", (c) => personValue(c, "student", "passport_number"), { maxLength: 20 }),
  passportIssue: field("student_passport_issue_date", "Student’s Passport Issue Date", "student", (c) => personValue(c, "student", "passport_issue_date"), DATE),
  passportExpiry: field("student_passport_expiry_date", "Student’s Passport Expiry Date", "student", (c) => personValue(c, "student", "passport_expiry_date"), DATE),
  address: field("student_address", "Student’s Address (as per Passport)", "student", (c) => personValue(c, "student", "passport_address"),
    { type: "textarea", maxLength: 400, help: PASSPORT_ADDRESS_HELP }),
  age: field("student_age_status", "Student is (Major / Minor) of age", "student", studentAge,
    { type: "select", options: ["Major", "Minor"], maxLength: 5, help: "From the student’s date of birth (18 or older = Major)." }),
  relation: (options: readonly [string, string], extra: Extra = {}) => field("child_relation", "Student is the parent’s", "student",
    byGender(options[0], options[1]), { type: "select", options, maxLength: 8, help: "From the student’s gender in the CRM.", ...extra }),
  course: field("course_name", "Course", "student", (c) => crm(c.student.course), { maxLength: 80, help: "e.g. MBBS / M.D. Medical Doctor." }),
  university: field("university_name", "University", "university", (c) => crm(c.university?.name), { maxLength: 160 }),
  location: field("university_location", "University Location (city, country)", "university", universityLocation,
    { maxLength: 120, help: "e.g. “Tbilisi, Georgia” — from the university’s city and country in the CRM." }),
};
const notaryDate = field("notary_date", "Date of Notarisation", "document", null, DATE);
const notaryPlace = field("notary_place", "Place of Notary", "document", null, { maxLength: 80, help: "City where the notary signs, e.g. Panaji." });

const PARENT_OPTIONS = [{ value: "Father", role: "father" }, { value: "Mother", role: "mother" }] as const;
const parentLabels = (label: (who: "Father" | "Mother") => string) => ({ Father: label("Father"), Mother: label("Mother") });

// ---------------------------------------------------------------------------------------------------------------
// The six templates
// ---------------------------------------------------------------------------------------------------------------
const FINANCIAL_SPONSORSHIP: AffidavitTemplate = {
  slug: "financial-sponsorship",
  name: "Affidavit of Financial Support",
  label: "Affidavit of Financial Support",
  downloadName: "Financial Sponsorship Affidavit",
  description: "The Father or Mother swears to fund the student’s full programme (tuition, hostel, living, travel, insurance).",
  templateFile: "financial-sponsorship.docx",
  originalFile: "FINANCIAL SPONSORSHIP .pdf",
  countryScope: "all",
  dmsCode: "FINANCIAL_SPONSOR", dmsRule: "none",
  selector: { key: "sponsor_role", options: PARENT_OPTIONS, default: "Father" },
  fields: [
    field("sponsor_role", "Sponsor", "parent", selectionOr("Father"),
      { type: "select", options: ["Father", "Mother"], maxLength: 6, help: "Printed in “I am the … of”. Switching swaps in that parent’s saved details." }),
    field("sponsor_name", "Sponsor’s Name (as per Aadhaar Card)", "parent", chosen((c, r) => personValue(c, r, "aadhaar_name"), "father"),
      { roleLabels: parentLabels((w) => `${w}’s Name (as per Aadhaar Card)`) }),
    field("sponsor_nationality", "Sponsor’s Nationality", "parent", chosen((c, r) => personValue(c, r, "nationality"), "father"),
      { maxLength: 60, roleLabels: parentLabels((w) => `${w}’s Nationality`), help: "Printed before “National”, e.g. Indian." }),
    field("sponsor_address", "Address (as per Student’s Passport)", "parent", (c) => personValue(c, "student", "passport_address"),
      { type: "textarea", maxLength: 400, help: PASSPORT_ADDRESS_HELP }),
    field("sponsor_aadhaar_number", "Sponsor’s Aadhaar Card No.", "parent", chosen((c, r) => personValue(c, r, "aadhaar_number"), "father"),
      { ...AADHAAR, roleLabels: parentLabels((w) => `${w}’s Aadhaar Card No.`) }),
    S.name, S.course, S.university, S.location,
    S.relation(["daughter", "son"]),
    field("pronoun_possessive", "Student’s pronoun (her / his)", "student", byGender("her", "his"),
      { type: "select", options: ["her", "his"], maxLength: 3, help: "From the student’s gender in the CRM." }),
    notaryDate, notaryPlace,
    field("signature_name", "Name on the DEPONENT line", "document", chosen((c, r) => personValue(c, r, "aadhaar_name"), "father"),
      { roleLabels: parentLabels((w) => `${w}’s Name on the DEPONENT line`), help: "The sponsor signs as DEPONENT." }),
  ],
};

// Name Divergence: the chosen person (Student / Mother / Father) swears that their differing names are one person.
// Document names are read from the saved details only. Choosing Student drops the original's "of my (daughter/son)
// (Student)" phrases and nothing else.
const ND_OPTIONS = [{ value: "Student", role: "student" }, { value: "Father", role: "father" }, { value: "Mother", role: "mother" }] as const;
const ndLabels = (label: (who: string, role: PersonRole) => string) =>
  Object.fromEntries(ND_OPTIONS.map((o) => [o.value, label(o.value, o.role)]));
/** The names listed in clause 6, in the original's order: passport, Aadhaar, PAN, marksheets, bank statement. */
export const NAME_DIVERGENCE_NAME_KEYS = ["name_passport", "name_aadhaar", "name_pan", "name_marksheet", "name_bank_statement"] as const;

const NAME_DIVERSION: AffidavitTemplate = {
  slug: "name-diversion",
  name: "Affidavit of Name Divergence",
  label: "Name Diversion",
  downloadName: "Name Diversion Affidavit",
  description: "The Student, Mother or Father declares that the different names on their Passport, Aadhaar, PAN, marksheets and bank statement are one and the same person.",
  templateFile: "name-diversion.docx",
  originalFile: "Affidavit of Name Divergence -Father.pdf",
  countryScope: "all",
  dmsCode: "NAME_DIVERSION", dmsRule: "none",
  selector: { key: "subject_role", options: ND_OPTIONS, default: "Student" },
  fields: [
    field("subject_role", "Name Discrepancy For", "parent", selectionOr("Student"),
      { type: "select", options: ["Student", "Father", "Mother"], maxLength: 7, inDocument: false,
        help: "The person whose names differ. That person swears and signs the affidavit." }),
    field("deponent_title", "Title", "parent", (c) => {
      const role = SELECTION_ROLE[c.selection ?? "Student"] ?? "student";
      if (role === "father") return fixed("Mr.");
      if (role === "mother") return fixed("Mrs.");
      return fixed(c.student.gender === "male" ? "Mr." : c.student.gender === "female" ? "Ms." : null);
    }, { type: "select", options: ["Mr.", "Mrs.", "Ms.", "Miss"], maxLength: 4, help: "Printed in bold before the name (“I, Mr. …”)." }),
    field("name_aadhaar", "Name as per Aadhaar Card", "parent", chosen((c, r) => savedValue(c, r, "aadhaar_name"), "student"),
      { roleLabels: ndLabels((w) => `${w}’s Name as per Aadhaar Card`), help: "Also the name the person will be known by (clause 7)." }),
    field("deponent_nationality", "Nationality", "parent", chosen((c, r) => personValue(c, r, "nationality"), "student"),
      { maxLength: 60, roleLabels: ndLabels((w) => `${w}’s Nationality`) }),
    field("deponent_address", "Address (as per Student’s Passport)", "parent", (c) => personValue(c, "student", "passport_address"),
      { type: "textarea", maxLength: 400, help: PASSPORT_ADDRESS_HELP }),
    field("name_passport", "Name as per Passport", "parent", chosen((c, r) => savedValue(c, r, "passport_name"), "student"),
      { roleLabels: ndLabels((w, r) => (r === "student" ? "Student’s Name as per Passport" : `${w}’s Name as per Student’s Passport`)) }),
    field("passport_nationality", "Passport Nationality", "student", (c) => personValue(c, "student", "nationality"),
      { maxLength: 60, help: "“… on the (Nationality) Passport” — the student’s passport." }),
    S.passport,
    S.relation(["daughter", "son"], { onlyFor: ["Father", "Mother"] }),
    { ...S.name, onlyFor: ["Father", "Mother"] },
    field("aadhaar_number", "Aadhaar Card No.", "parent", chosen((c, r) => personValue(c, r, "aadhaar_number"), "student"),
      { ...AADHAAR, roleLabels: ndLabels((w) => `${w}’s Aadhaar Card No.`) }),
    field("name_pan", "Name as per PAN Card", "parent", chosen((c, r) => savedValue(c, r, "pan_name"), "student"),
      { required: false, roleLabels: ndLabels((w) => `${w}’s Name as per PAN Card`), help: "Leave blank to omit the PAN clause." }),
    field("pan_number", "PAN Card No.", "parent", chosen((c, r) => savedValue(c, r, "pan_number"), "student"),
      { required: false, maxLength: 10, format: "upper", roleLabels: ndLabels((w) => `${w}’s PAN Card No.`) }),
    field("name_marksheet", "Name as per Marksheet", "parent", chosen((c, r) => savedValue(c, r, "marksheet_name"), "student"),
      { required: false, roleLabels: ndLabels((w, r) => (r === "student" ? "Student’s Name as per Marksheet" : `${w}’s Name as per Student’s Marksheet`)),
        help: "SSC / HSC mark sheets (the Student’s is read from the Class 12th Marksheet). Leave blank to omit the clause." }),
    field("name_bank_statement", "Name as per Bank Statement", "parent", chosen((c, r) => savedValue(c, r, "bank_statement_name"), "student"),
      { required: false, roleLabels: ndLabels((w) => `${w}’s Name as per Bank Statement`), help: "Leave blank to omit the clause." }),
    notaryDate, notaryPlace,
  ],
  validate: (v) => {
    const out: Record<string, string> = {};
    if (v.name_pan && !v.pan_number) out.pan_number = "Enter the PAN Card No. (or clear the Name as per PAN Card).";
    if (v.pan_number && !v.name_pan) out.name_pan = "Enter the Name as per PAN Card (or clear the PAN Card No.).";
    if (v.pan_number && !/^[A-Za-z]{5}\d{4}[A-Za-z]$/.test(v.pan_number)) out.pan_number = "PAN Card No.: format ABCDE1234F.";
    const names = NAME_DIVERGENCE_NAME_KEYS.map((k) => v[k]).filter(Boolean);
    if (v.name_aadhaar && v.name_passport && new Set(names.map((n) => n.toUpperCase())).size < 2) {
      out.subject_role = "Every name is identical — there is no name divergence to declare. Check the saved names.";
    }
    return out;
  },
  derive: (v) => {
    const names = NAME_DIVERGENCE_NAME_KEYS.filter((k) => v[k]);
    // The original lists a) … e) and joins with " and" after b): after the 2nd name, or after the 1st of only two.
    const andAfter = names.length === 2 ? 0 : 1;
    return {
      is_parent: v.subject_role === "Father" || v.subject_role === "Mother",
      has_pan: !!v.name_pan,
      has_marksheet: !!v.name_marksheet,
      has_bank_statement: !!v.name_bank_statement,
      name_rows: names.map((k, i) => ({ letter: String.fromCharCode(97 + i), name: i === andAfter && names.length > 1 ? `${v[k]} and` : v[k] })),
    };
  },
};

/** The NEET categories the CRM records (src/lib/neet.ts NEET_CATEGORIES) and their NMC qualifying percentile. */
export const NEET_CATEGORY_PERCENTILE: Readonly<Record<string, string>> = {
  General: "50", UR: "50", EWS: "50", "General-EWS": "50",
  "General-PwD": "45", "EWS-PwD": "45",
  "OBC-NCL": "40", SC: "40", ST: "40", "OBC-NCL-PwD": "40", "SC-PwD": "40", "ST-PwD": "40",
};
const NEET_CATEGORY_OPTIONS = Object.keys(NEET_CATEGORY_PERCENTILE);

const UNDERTAKING: AffidavitTemplate = {
  slug: "undertaking",
  name: "Affidavit cum Undertaking",
  label: "Undertaking",
  downloadName: "Undertaking Affidavit",
  description: "The student (DMD — NEET not qualified) affirms being informed of the NMC eligibility rules and still wishes to study at the university.",
  templateFile: "undertaking.docx",
  originalFile: "UNDERTAKING .pdf",
  countryScope: "all",
  dmsCode: "UNDERTAKING", dmsRule: "dmd_only",
  fields: [
    field("student_title", "Student’s Title", "student", byGender("Ms", "Mr"), { type: "select", options: ["Ms", "Mr"], maxLength: 2 }),
    S.name,
    S.relation(["daughter", "son"]),
    field("father_name", "Father’s Name (as per Aadhaar Card)", "parent", (c) => personValue(c, "father", "aadhaar_name"), { help: "Printed after “Mr.”." }),
    field("mother_name", "Mother’s Name (as per Aadhaar Card)", "parent", (c) => personValue(c, "mother", "aadhaar_name"), { help: "Printed after “Mrs”." }),
    S.nationality, S.age, S.address, S.passport,
    field("neet_year", "NEET Year", "student", null,
      { maxLength: 4, help: "The NEET year the student appeared in (printed in clauses 1, 2 and 4)." }),
    field("neet_category", "NEET Category", "student", (c) => fixed(NEET_CATEGORY_OPTIONS.includes(text(c.neetCategory) ?? "") ? text(c.neetCategory) : null),
      { type: "select", options: NEET_CATEGORY_OPTIONS, maxLength: 12,
        help: "From the NEET tab when recorded. Sets the qualifying percentile: General/UR/EWS 50 · General/EWS-PwD 45 · OBC/SC/ST 40." }),
    S.university, S.location,
    notaryDate, notaryPlace,
  ],
  validate: (v): Record<string, string> => (v.neet_year && !/^(19|20)\d{2}$/.test(v.neet_year) ? { neet_year: "Enter the 4-digit year, e.g. 2026." } : {}),
  derive: (v) => ({ neet_percentile: NEET_CATEGORY_PERCENTILE[v.neet_category] ?? "" }),
};

// Affidavit cum NOC: sworn by a parent ("I am the Parent of …"); Student is offered but refused with a clear message.
const NOC_OPTIONS = [{ value: "Father", role: "father" }, { value: "Mother", role: "mother" }, { value: "Student", role: "student" }] as const;
const VISA_NOC: AffidavitTemplate = {
  slug: "visa-noc",
  name: "Affidavit cum NOC",
  label: "Visa NOC",
  downloadName: "Visa NOC Affidavit",
  description: "A parent of the minor student authorises the university representative and has no objection to the student travelling to Georgia for study.",
  templateFile: "visa-noc.docx",
  originalFile: "NOC Father.pdf",
  countryScope: "all",
  dmsCode: "VISA_NOC", dmsRule: "minor_only",
  selector: { key: "person_role", options: NOC_OPTIONS, default: "Father" },
  fields: [
    field("person_role", "Deponent", "parent", selectionOr("Father"),
      { type: "select", options: ["Father", "Mother", "Student"], maxLength: 7, inDocument: false, help: "The parent who swears the NOC." }),
    field("deponent_name", "Deponent’s Name (as per Aadhaar Card)", "parent", chosen((c, r) => personValue(c, r, "aadhaar_name"), "father"),
      { roleLabels: parentLabels((w) => `${w}’s Name (as per Aadhaar Card)`) }),
    field("deponent_aadhaar_number", "Deponent’s Aadhaar Card No.", "parent", chosen((c, r) => personValue(c, r, "aadhaar_number"), "father"),
      { ...AADHAAR, roleLabels: parentLabels((w) => `${w}’s Aadhaar Card No.`) }),
    field("deponent_address", "Address (as per Student’s Passport)", "parent", (c) => personValue(c, "student", "passport_address"),
      { type: "textarea", maxLength: 400, help: PASSPORT_ADDRESS_HELP }),
    S.name, S.dob, S.nationality, S.passport, S.passportIssue, S.passportExpiry,
    S.relation(["Daughter", "Son"]),
    field("pronoun_object", "Student’s pronoun (her / him)", "student", byGender("her", "him"),
      { type: "select", options: ["her", "him"], maxLength: 3, help: "“… in order to enroll her / him”." }),
    S.university,
    notaryDate, notaryPlace,
  ],
  validate: (v): Record<string, string> => (v.person_role === "Student"
    ? { person_role: "The original NOC is sworn by a parent (“I am the Parent of …”) — choose Father or Mother." }
    : {}),
};

const POWER_OF_ATTORNEY: AffidavitTemplate = {
  slug: "power-of-attorney",
  name: "Power of Attorney",
  label: "Power of Attorney",
  downloadName: "Power of Attorney",
  description: "The Father or Mother authorises the university representative to act for the minor student (enrolment, banking, residence permit).",
  templateFile: "power-of-attorney.docx",
  originalFile: "POA FATHER.pdf",
  countryScope: "all",
  dmsCode: "POWER_OF_ATTORNEY", dmsRule: "minor_only",
  selector: { key: "parent_relation", options: PARENT_OPTIONS, default: "Father" },
  fields: [
    field("parent_relation", "Executant", "parent", selectionOr("Father"),
      { type: "select", options: ["Father", "Mother"], maxLength: 6, help: "Printed in “I am the … of”. Switching swaps in that parent’s saved details." }),
    field("executant_name", "Executant’s Name (as per Aadhaar Card)", "parent", chosen((c, r) => personValue(c, r, "aadhaar_name"), "father"),
      { roleLabels: parentLabels((w) => `${w}’s Name (as per Aadhaar Card)`) }),
    field("executant_age_status", "Executant is (Major / Minor) of age", "parent", () => fixed("Major"),
      { type: "select", options: ["Major", "Minor"], maxLength: 5 }),
    field("executant_address", "Address (as per Student’s Passport)", "parent", (c) => personValue(c, "student", "passport_address"),
      { type: "textarea", maxLength: 400, help: PASSPORT_ADDRESS_HELP }),
    field("executant_dob", "Executant’s Date of Birth", "parent", chosen((c, r) => personValue(c, r, "date_of_birth"), "father"),
      { ...DATE, roleLabels: parentLabels((w) => `${w}’s Date of Birth`) }),
    field("executant_nationality", "Executant’s Nationality", "parent", chosen((c, r) => personValue(c, r, "nationality"), "father"),
      { maxLength: 60, roleLabels: parentLabels((w) => `${w}’s Nationality`), help: "Printed before “Citizen”, e.g. Indian." }),
    field("executant_passport_number", "Executant’s Passport Number", "parent", chosen((c, r) => personValue(c, r, "passport_number"), "father"),
      { maxLength: 20, roleLabels: parentLabels((w) => `${w}’s Passport Number`) }),
    field("executant_passport_authority", "Executant’s Passport Issuing Authority", "parent", chosen((c, r) => personValue(c, r, "passport_issuing_authority"), "father"),
      { roleLabels: parentLabels((w) => `${w}’s Passport Issuing Authority`), help: "“Issued by …”, e.g. Regional Passport Office, Panaji." }),
    field("executant_passport_issue_date", "Executant’s Passport Issue Date", "parent", chosen((c, r) => personValue(c, r, "passport_issue_date"), "father"),
      { ...DATE, roleLabels: parentLabels((w) => `${w}’s Passport Issue Date`) }),
    S.name, S.age, S.dob, S.nationality, S.passport, S.passportIssue, S.passportExpiry,
    S.relation(["daughter", "son"]),
    field("pronoun_object", "Student’s pronoun (her / him)", "student", byGender("her", "him"),
      { type: "select", options: ["her", "him"], maxLength: 3, help: "“… in order to enroll her / him”." }),
    S.university,
    { ...notaryDate, help: "Printed above “Signature:”." },
  ],
};

const LETTER_OF_AUTHORITY: AffidavitTemplate = {
  slug: "letter-of-authority",
  name: "Affidavit of Authority",
  label: "Letter of Authority",
  downloadName: "Letter of Authority",
  description: "The student authorises the named Travco staff to submit the Georgian D3 visa application and collect the passport from VFS Goa.",
  templateFile: "letter-of-authority.docx",
  originalFile: "Affidavit of Authority.pdf",
  countryScope: "all",
  dmsCode: "LETTER_OF_AUTHORITY", dmsRule: "non_goa_only",
  fields: [S.name, S.age, S.dob, S.nationality, S.address, S.passport, S.university, S.location, notaryDate, notaryPlace],
};

export const AFFIDAVIT_TEMPLATES: readonly AffidavitTemplate[] = [
  FINANCIAL_SPONSORSHIP, NAME_DIVERSION, UNDERTAKING, VISA_NOC, POWER_OF_ATTORNEY, LETTER_OF_AUTHORITY,
];
export const AFFIDAVIT_SLUGS = AFFIDAVIT_TEMPLATES.map((t) => t.slug) as [string, ...string[]];

/** Short pill for a checklist rule (informational only: staff may generate any template for any student). */
export const AFFIDAVIT_RULE_LABELS: Record<AffidavitTemplate["dmsRule"], { label: string; hint: string } | null> = {
  none: null,
  minor_only: { label: "Minors", hint: "The checklist asks for this for minor students." },
  non_goa_only: { label: "Non-Goa", hint: "The checklist asks for this for students residing outside Goa." },
  dmd_only: { label: "DMD", hint: "The checklist asks for this for DMD (not NEET-qualified) students." },
};

// ---------------------------------------------------------------------------------------------------------------
// Generated versions (client-safe shapes: no storage paths).
// ---------------------------------------------------------------------------------------------------------------
export type AffidavitEndpoints = {
  docx: { preview: string; download: string; stream: string };
  pdf: { preview: string; download: string } | null;
};

/** Same-origin routes for one generated version (the route signs a 60 s URL or streams the bytes). */
export function affidavitEndpoints(record: { id: string; pdf_status: string }): AffidavitEndpoints {
  const base = `/api/affidavits/${record.id}/download`;
  return {
    docx: { preview: `${base}?format=docx&mode=preview`, download: `${base}?format=docx&mode=download`, stream: `${base}?format=docx&mode=stream` },
    pdf: record.pdf_status === "ready" ? { preview: `${base}?format=pdf&mode=preview`, download: `${base}?format=pdf&mode=download` } : null,
  };
}

/** One generated version as the Settings history and the preview read it (never the storage paths). */
export type AffidavitHistoryEntry = {
  id: string;
  template_slug: string;
  affidavit_name: string;
  version: number;
  pdf_status: "ready" | "unavailable" | "failed";
  pdf_error: string | null;
  docx_file_size: number;
  pdf_file_size: number | null;
  generated_by: string | null;
  created_at: string;
  /** Values used for that version (pre-fills Regenerate). */
  input_snapshot?: Record<string, string>;
  endpoints: AffidavitEndpoints;
};

export function getAffidavitTemplate(slug: string): AffidavitTemplate | null {
  return AFFIDAVIT_TEMPLATES.find((t) => t.slug === slug) ?? null;
}

export function templateAppliesTo(template: AffidavitTemplate, countryCode: string | null | undefined): boolean {
  return template.countryScope === "all" || (!!countryCode && template.countryScope.includes(countryCode));
}

// ---------------------------------------------------------------------------------------------------------------
// Values: resolve → (edit) → clean → validate → format.
// ---------------------------------------------------------------------------------------------------------------
export type ResolvedAffidavitField = Omit<AffidavitField, "resolve" | "roleLabels"> & {
  value: string;
  /** Where the pre-fill came from: a parent document (049), Saved Person Details, the CRM, or nothing (manual entry). */
  source: AffidavitSource | "manual";
  /** false = not used for the current selector option (hidden, not required). */
  active: boolean;
};

/** The selector option in force: a valid value, else the template default (undefined = no selector). */
export function affidavitSelection(template: AffidavitTemplate, value?: string | null): string | undefined {
  if (!template.selector) return undefined;
  return template.selector.options.some((o) => o.value === value) ? value! : template.selector.default;
}

const isActive = (f: Pick<AffidavitField, "onlyFor">, selection: string | undefined) => !f.onlyFor || (!!selection && f.onlyFor.includes(selection));
export const fieldLabel = (f: Pick<AffidavitField, "label" | "roleLabels">, selection: string | undefined) => (selection && f.roleLabels?.[selection]) || f.label;

/** Every field with its pre-fill for the selector option (`ctx.selection`, else the default). Serializable. */
export function resolveAffidavitFields(template: AffidavitTemplate, ctx: AffidavitStudentContext): ResolvedAffidavitField[] {
  const selection = affidavitSelection(template, ctx.selection);
  const c = { ...ctx, selection };
  return template.fields.map(({ resolve, roleLabels, ...f }) => {
    const s = resolve ? resolve(c) : null;
    return { ...f, label: fieldLabel({ label: f.label, roleLabels }, selection), value: s?.value ?? "", source: s?.source ?? "manual", active: isActive(f, selection) };
  });
}

/** Per selector option: the pre-fills, their sources, labels and active flags (switch person without a round trip). */
export type AffidavitPresets = {
  key: string;
  options: Record<string, {
    values: Record<string, string>;
    sources: Record<string, ResolvedAffidavitField["source"]>;
    labels: Record<string, string>;
    active: Record<string, boolean>;
  }>;
};
export function affidavitPresets(template: AffidavitTemplate, ctx: AffidavitStudentContext): AffidavitPresets | null {
  if (!template.selector) return null;
  return {
    key: template.selector.key,
    options: Object.fromEntries(template.selector.options.map((o) => {
      const fields = resolveAffidavitFields(template, { ...ctx, selection: o.value });
      return [o.value, {
        values: Object.fromEntries(fields.map((f) => [f.key, f.value])),
        sources: Object.fromEntries(fields.map((f) => [f.key, f.source])),
        labels: Object.fromEntries(fields.map((f) => [f.key, f.label])),
        active: Object.fromEntries(fields.map((f) => [f.key, f.active])),
      }];
    })),
  };
}

/**
 * Form values after the selector changes from `prev[selector]` to `next`: every value still equal to the old option's
 * pre-fill (or empty) takes the new option's pre-fill; anything staff typed is kept.
 */
export function switchAffidavitSelection(presets: AffidavitPresets, prev: Record<string, string>, next: string): Record<string, string> {
  const before = presets.options[prev[presets.key]]?.values ?? {};
  const after = presets.options[next]?.values;
  const out = { ...prev, [presets.key]: next };
  if (!after) return out;
  for (const [key, value] of Object.entries(after)) {
    if (key === presets.key) continue;
    if (!prev[key] || prev[key] === before[key]) out[key] = value;
  }
  return out;
}

function isRealDay(value: string): boolean {
  const m = ISO_DAY.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** Collapses whitespace (including line breaks: every slot is inline text in the template). */
export function cleanAffidavitValue(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

export type AffidavitValidation = {
  /** Cleaned values for every template field ("" for an empty field). */
  values: Record<string, string>;
  /** Required (active) fields that are empty, in template order. */
  missingRequiredFields: string[];
  /** Per-field problems other than "missing". */
  errors: Record<string, string>;
  /** Keys that are not fields of this template. */
  unknownKeys: string[];
};

export function validateAffidavitValues(template: AffidavitTemplate, input: Record<string, unknown>): AffidavitValidation {
  const known = new Set(template.fields.map((f) => f.key));
  const selection = template.selector ? cleanAffidavitValue(input[template.selector.key]) || undefined : undefined;
  const values: Record<string, string> = {};
  const missingRequiredFields: string[] = [];
  const errors: Record<string, string> = {};
  for (const field of template.fields) {
    const value = cleanAffidavitValue(input[field.key]);
    values[field.key] = value;
    if (!isActive(field, selection)) continue;
    const label = fieldLabel(field, selection);
    if (!value) {
      if (field.required) missingRequiredFields.push(field.key);
      continue;
    }
    if (value.length > field.maxLength && field.format !== "aadhaar") errors[field.key] = `${label}: at most ${field.maxLength} characters.`;
    else if (/[{}<>]/.test(value)) errors[field.key] = `${label}: remove { } < > characters.`;
    else if (/^(undefined|null)$/i.test(value)) errors[field.key] = `${label}: enter a real value.`;
    else if (field.type === "select" && !field.options?.includes(value)) errors[field.key] = `${label}: choose one of ${field.options?.join(", ")}.`;
    else if (field.type === "date" && !isRealDay(value)) errors[field.key] = `${label}: use a valid date.`;
    else if (field.format === "aadhaar" && !/^\d{12}$/.test(value.replace(/[\s-]/g, ""))) errors[field.key] = `${label}: enter the 12-digit Aadhaar number.`;
  }
  for (const [key, message] of Object.entries(template.validate?.(values) ?? {})) {
    if (!errors[key] && !missingRequiredFields.includes(key)) errors[key] = message;
  }
  const unknownKeys = Object.keys(input).filter((k) => !known.has(k));
  return { values, missingRequiredFields, errors, unknownKeys };
}

/** The text written into the document for one cleaned value. */
export function formatAffidavitValue(field: Pick<AffidavitField, "format">, value: string): string {
  if (!value) return "";
  switch (field.format) {
    case "upper": return value.toUpperCase();
    case "date_in": {
      const m = ISO_DAY.exec(value);
      return m ? `${m[3]}/${m[2]}/${m[1]}` : value;
    }
    case "aadhaar": {
      const digits = value.replace(/[\s-]/g, "");
      return /^\d{12}$/.test(digits) ? `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8)}` : value;
    }
    default: return value;
  }
}

/** Tag → document data for the template (validated values only): every printed field, plus the derived tags. */
export function buildAffidavitRenderData(template: AffidavitTemplate, values: Record<string, string>): AffidavitRenderData {
  const printed = Object.fromEntries(template.fields.filter((f) => f.inDocument !== false).map((f) => [f.key, formatAffidavitValue(f, values[f.key] ?? "")]));
  return { ...printed, ...(template.derive?.(values) ?? {}) };
}

/** Same shape as render.ts's AffidavitRenderData (kept here so the registry stays import-free). */
export type AffidavitRenderData = Record<string, string | boolean | Record<string, string>[]>;
