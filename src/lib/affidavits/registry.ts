/**
 * Affidavit template registry (pure: no server-only imports, so it runs on the server, the client and in
 * `npm run test:unit`).
 *
 * Each entry maps ONE Word template in `templates/affidavits/` to its `{placeholder}` fields. Every template is built
 * from the same master package, `templates/affidavits/originals/FINANCIAL SPONSORSHIP DUPLICATE.docx`, by
 * `scripts/tokenize-affidavit-templates.mjs` (identical styles, numbering, fonts, page setup, signature line and photo box).
 * `crmResolver` reads only data the CRM already holds for the student; when the CRM has no such value it returns
 * null and the field must be entered manually — legal values are never guessed or invented. Resolved values are
 * only suggestions for one document: they are stored in that document's input_snapshot and never written back to
 * the student's profile.
 */

export type AffidavitFieldGroup = "student" | "sponsor" | "parent" | "representative" | "document";
export type AffidavitFieldType = "text" | "date" | "number" | "textarea" | "select";
/** How a cleaned value is written into the document. `date_in` = ISO yyyy-mm-dd → DD/MM/YYYY (Indian). */
export type AffidavitFieldFormat = "none" | "upper" | "date_in" | "aadhaar";

/** What a resolver may read: the student row's CRM fields and the student's university (snapshotted at load). */
export type AffidavitStudentContext = {
  student: {
    id: string;
    full_name: string | null;
    gender: "male" | "female" | "other" | null;
    date_of_birth: string | null;
    nationality: string | null;
    passport_number: string | null;
    address: string | null;
    city: string | null;
    state: string | null;
    course: string | null;
    intake: string | null;
    academic_year: string | null;
    father_name: string | null;
    mother_name: string | null;
    father_phone: string | null;
    mother_phone: string | null;
    aadhaar_number: string | null;
  };
  university: { name: string; short_name: string | null; city: string | null; country_code: string | null; country_name: string | null } | null;
};

export type AffidavitField = {
  key: string;
  label: string;
  group: AffidavitFieldGroup;
  type: AffidavitFieldType;
  required: boolean;
  /** For `select` fields: the only accepted values (exact text written into the document). */
  options?: readonly string[];
  maxLength: number;
  /** Short hint for the form (what the template expects here). */
  help?: string;
  /** Reads existing CRM data; null = not in the CRM (manual entry). Never fabricates a value. */
  crmResolver: ((ctx: AffidavitStudentContext) => string | null) | null;
  format: AffidavitFieldFormat;
};

export type AffidavitTemplate = {
  slug: string;
  /** Exact title printed on the template (title case). */
  name: string;
  /** Short name staff know the document by (cards, history, modal). */
  label: string;
  /** Used for the standardized download filename (Student-<downloadName>[-vN].ext). */
  downloadName: string;
  description: string;
  /** File name inside templates/affidavits/. */
  templateFile: string;
  /** The master package every template is built from (templates/affidavits/originals/). */
  originalFile: string;
  /** Country codes the template's fixed text applies to, or "all". */
  countryScope: "all" | readonly string[];
  /** georgia_v2 checklist item this document fulfils (dms_item_templates.code) and that item's automatic rule. */
  dmsCode: string;
  dmsRule: "none" | "minor_only" | "non_goa_only" | "dmd_only";
  /** Who signs, as printed on the signature line and in the photo box ("PHOTO OF    <label>"). */
  signatureLabel: "DEPONENT" | "EXECUTANT";
  photoLabel: "PARENT" | "DEPONENT" | "EXECUTANT";
  fields: readonly AffidavitField[];
};

/** Every template is built from this one Word package (scripts/tokenize-affidavit-templates.mjs). */
export const AFFIDAVIT_MASTER_FILE = "FINANCIAL SPONSORSHIP DUPLICATE.docx";

const text = (value: string | null | undefined): string | null => {
  const v = (value ?? "").replace(/\s+/g, " ").trim();
  return v ? v : null;
};
const byGender = (female: string, male: string) => (ctx: AffidavitStudentContext) =>
  ctx.student.gender === "female" ? female : ctx.student.gender === "male" ? male : null;
/** "Tbilisi, Georgia" — only when the CRM holds both the university's city and country. */
const universityLocation = (c: AffidavitStudentContext) => {
  const city = text(c.university?.city), country = text(c.university?.country_name);
  return city && country ? `${city}, ${country}` : null;
};

type Resolver = AffidavitField["crmResolver"];
const field = (key: string, label: string, group: AffidavitFieldGroup, crmResolver: Resolver,
  extra: Partial<Omit<AffidavitField, "key" | "label" | "group" | "crmResolver">> = {}): AffidavitField =>
  ({ key, label, group, crmResolver, type: "text", required: true, maxLength: 120, format: "none", ...extra });

const PARENT_RELATIONS = ["Father", "Mother", "Guardian"] as const;
const ID_TYPES = ["Aadhaar Card", "PAN Card", "Passport", "Voter ID", "Driving Licence"] as const;

/**
 * The parent / guardian who swears or executes the document (`prefix` = deponent | executant | sponsor).
 * The CRM holds the parents' names but never their nationality or Aadhaar number (only the student's own Aadhaar),
 * so those two are always entered manually. The father is the suggestion because the master is written for him.
 */
function parentFields(prefix: string, role: string, group: AffidavitFieldGroup): AffidavitField[] {
  return [
    field(`${prefix}_name`, `${role}'s full name (as per Aadhaar)`, group, (c) => text(c.student.father_name),
      { help: "Suggested from the father's name in the CRM; change it if the mother or a guardian signs." }),
    field(`${prefix}_relation`, `${role}'s relation to the student`, group, (c) => (text(c.student.father_name) ? "Father" : null),
      { type: "select", options: PARENT_RELATIONS, maxLength: 20, help: "“I am the … of <student>”." }),
    field(`${prefix}_nationality`, `${role}'s nationality`, group, null,
      { maxLength: 40, help: "Written before “National”, e.g. Indian. The CRM does not store the parent's nationality." }),
    field(`${prefix}_address`, "Residential address (as per the student's passport)", group, (c) => text(c.student.address),
      { type: "textarea", maxLength: 300 }),
    field(`${prefix}_aadhaar_number`, `${role}'s Aadhaar number`, group, null,
      { maxLength: 14, format: "aadhaar", help: "12 digits. The CRM stores only the student's own Aadhaar, never the parent's." }),
  ];
}

const student = {
  name: field("student_name", "Student's full name", "student", (c) => text(c.student.full_name)),
  childRelation: field("child_relation", "Student is the parent's", "student", byGender("daughter", "son"),
    { type: "select", options: ["daughter", "son"], maxLength: 10, help: "From the student's gender in the CRM." }),
  pronoun: field("pronoun_possessive", "Student's pronoun", "student", byGender("her", "his"),
    { type: "select", options: ["her", "his"], maxLength: 5, help: "From the student's gender in the CRM." }),
  passport: field("student_passport_number", "Student's passport number", "student", (c) => text(c.student.passport_number), { maxLength: 20 }),
  dob: field("student_dob", "Student's date of birth", "student", (c) => text(c.student.date_of_birth),
    { type: "date", maxLength: 10, format: "date_in" }),
  course: field("course_name", "Course", "student", (c) => text(c.student.course), { maxLength: 80 }),
  university: field("university_name", "University", "student", (c) => text(c.university?.name), { maxLength: 160 }),
  location: field("university_location", "University city, country", "student", universityLocation,
    { maxLength: 120, help: "e.g. “Tbilisi, Georgia” — from the university's city and country in the CRM." }),
  country: field("university_country", "Country of study", "student", (c) => text(c.university?.country_name), { maxLength: 60 }),
};

const notary = (verb: string): AffidavitField[] => [
  field("notary_date", "Date of notarisation", "document", null,
    { type: "date", maxLength: 10, format: "date_in", help: `“${verb} before me on …”.` }),
  field("notary_place", "Place of notarisation", "document", null, { maxLength: 80, help: "City where the notary signs, e.g. Panaji." }),
];
const signature = (label: string, resolver: Resolver, help: string) =>
  field("signature_name", `Name on the ${label} signature line`, "document", resolver, { help });
const fatherName: Resolver = (c) => text(c.student.father_name);

/** The authorised person of a POA / LOA (`prefix` = attorney | representative): never in the CRM, always manual. */
function representativeFields(prefix: string, role: string, withAddress: boolean): AffidavitField[] {
  return [
    field(`${prefix}_name`, `${role}'s full name`, "representative", null),
    field(`${prefix}_designation`, `${role}'s relationship / designation`, "representative", null,
      { help: "e.g. “Uncle of the student” or “Authorised Representative, <organisation>”." }),
    field(`${prefix}_id_type`, `${role}'s ID document`, "representative", null, { type: "select", options: ID_TYPES, maxLength: 20 }),
    field(`${prefix}_id_number`, `${role}'s ID number`, "representative", null, { maxLength: 30 }),
    ...(withAddress ? [field(`${prefix}_address`, `${role}'s address`, "representative", null, { type: "textarea", maxLength: 300 })] : []),
  ];
}

const SHELL = { originalFile: AFFIDAVIT_MASTER_FILE, countryScope: "all" as const };

const FINANCIAL_SPONSORSHIP: AffidavitTemplate = {
  ...SHELL,
  slug: "financial-sponsorship",
  label: "Affidavit of Financial Support",
  name: "Affidavit of Financial Support",
  downloadName: "Financial Sponsorship Affidavit",
  description: "The parent's sworn undertaking to fund the student's full programme (tuition, hostel, living, travel, insurance). The master document's exact wording.",
  templateFile: "financial-sponsorship.docx",
  dmsCode: "FINANCIAL_SPONSOR", dmsRule: "none", signatureLabel: "DEPONENT", photoLabel: "PARENT",
  fields: [
    ...parentFields("sponsor", "Sponsor", "sponsor"),
    student.name, student.course, student.university, student.location, student.childRelation, student.pronoun,
    ...notary("Solemnly affirmed and signed"),
    signature("DEPONENT", (c) => text(c.student.full_name),
      "The master prints “(Students Name)” on this line; change it if the deponent's (parent's) name should appear instead."),
  ],
};

const NAME_DIVERSION: AffidavitTemplate = {
  ...SHELL,
  slug: "name-diversion",
  label: "Name Diversion",
  name: "Affidavit of One and the Same Person",
  downloadName: "Name Diversion Affidavit",
  description: "Name Diversion: a parent affirms that two spellings of a name in different records (e.g. passport vs. marksheets or parent IDs) belong to one and the same person.",
  templateFile: "name-diversion.docx",
  dmsCode: "NAME_DIVERSION", dmsRule: "none", signatureLabel: "DEPONENT", photoLabel: "DEPONENT",
  fields: [
    ...parentFields("deponent", "Deponent", "parent"),
    student.name, student.passport,
    field("subject_name", "Person whose name differs", "document", (c) => text(c.student.full_name),
      { help: "Suggested: the student. Enter the father / mother / deponent instead if it is their name that differs." }),
    field("name_variant_1", "Name as written in the first record(s)", "document", null),
    field("name_variant_1_documents", "First record(s)", "document", null, { type: "textarea", maxLength: 200, help: "e.g. Passport No. Z1234567" }),
    field("name_variant_2", "Name as written in the other record(s)", "document", null),
    field("name_variant_2_documents", "Other record(s)", "document", null, { type: "textarea", maxLength: 200, help: "e.g. Class 10th and 12th Marksheets" }),
    ...notary("Solemnly affirmed and signed"),
    signature("DEPONENT", fatherName, "The deponent (the parent who swears this affidavit)."),
  ],
};

const UNDERTAKING: AffidavitTemplate = {
  ...SHELL,
  slug: "undertaking",
  label: "Undertaking",
  name: "Affidavit cum Undertaking",
  downloadName: "Undertaking Affidavit",
  description: "A parent's sworn undertaking for the student's admission (e.g. the DMD / NEET undertaking). The undertaking itself is entered by staff — never pre-written.",
  templateFile: "undertaking.docx",
  dmsCode: "UNDERTAKING", dmsRule: "dmd_only", signatureLabel: "DEPONENT", photoLabel: "DEPONENT",
  fields: [
    ...parentFields("deponent", "Deponent", "parent"),
    student.name, student.passport, student.course, student.university, student.location, student.pronoun,
    field("undertaking_terms", "What the deponent undertakes", "document", null, { type: "textarea", maxLength: 800,
      help: "Completes “That I hereby undertake that …”, exactly as required by the university / authority." }),
    ...notary("Solemnly affirmed and signed"),
    signature("DEPONENT", fatherName, "The deponent (the parent who swears this affidavit)."),
  ],
};

const VISA_NOC: AffidavitTemplate = {
  ...SHELL,
  slug: "visa-noc",
  label: "Visa NOC",
  name: "Affidavit of No Objection",
  downloadName: "Visa NOC Affidavit",
  description: "Visa & Travel NOC: a parent / guardian has no objection to the student's visa application, travel abroad and overseas medical studies (minors).",
  templateFile: "visa-noc.docx",
  dmsCode: "VISA_NOC", dmsRule: "minor_only", signatureLabel: "DEPONENT", photoLabel: "PARENT",
  fields: [
    ...parentFields("deponent", "Deponent", "parent"),
    student.name, student.dob, student.passport, student.course, student.university, student.location, student.country,
    student.childRelation, student.pronoun,
    ...notary("Solemnly affirmed and signed"),
    signature("DEPONENT", fatherName, "The deponent (the parent who swears this affidavit)."),
  ],
};

const POWER_OF_ATTORNEY: AffidavitTemplate = {
  ...SHELL,
  slug: "power-of-attorney",
  label: "Power of Attorney",
  name: "Power of Attorney",
  downloadName: "Power of Attorney",
  description: "A parent authorises a named attorney to handle apostille, attestation, embassy submission or university formalities on their and the student's behalf (minors).",
  templateFile: "power-of-attorney.docx",
  dmsCode: "POWER_OF_ATTORNEY", dmsRule: "minor_only", signatureLabel: "EXECUTANT", photoLabel: "EXECUTANT",
  fields: [
    ...parentFields("executant", "Executant", "parent"),
    student.name, student.passport, student.course, student.university, student.location, student.childRelation,
    ...representativeFields("attorney", "Attorney", true),
    field("attorney_scope", "Acts the attorney may perform", "representative", null, { type: "textarea", maxLength: 800,
      help: "Completes “… authorised to do the following acts on my behalf …: ”, e.g. apostille and attestation of documents, embassy submission." }),
    ...notary("Signed and executed"),
    signature("EXECUTANT", fatherName, "The executant (the parent who grants this power)."),
  ],
};

const LETTER_OF_AUTHORITY: AffidavitTemplate = {
  ...SHELL,
  slug: "letter-of-authority",
  label: "Letter of Authority",
  name: "Letter of Authority",
  downloadName: "Letter of Authority",
  description: "The student authorises a named representative to submit and collect original academic, apostille or visa documents on their behalf (students outside Goa).",
  templateFile: "letter-of-authority.docx",
  dmsCode: "LETTER_OF_AUTHORITY", dmsRule: "non_goa_only", signatureLabel: "EXECUTANT", photoLabel: "EXECUTANT",
  fields: [
    // The executant is the student: these are the student's own CRM values (including the student's own Aadhaar).
    field("executant_name", "Executant's full name (the student)", "student", (c) => text(c.student.full_name)),
    field("executant_nationality", "Student's nationality", "student", (c) => text(c.student.nationality), { maxLength: 40 }),
    field("executant_address", "Student's residential address (as per passport)", "student", (c) => text(c.student.address),
      { type: "textarea", maxLength: 300 }),
    field("executant_aadhaar_number", "Student's Aadhaar number", "student", (c) => text(c.student.aadhaar_number),
      { maxLength: 14, format: "aadhaar" }),
    student.passport, student.course, student.university, student.location,
    ...representativeFields("representative", "Representative", false),
    field("documents_covered", "Original documents covered", "representative", null, { type: "textarea", maxLength: 600,
      help: "e.g. Class 10th and 12th Marksheets, Birth Certificate and their apostilles." }),
    ...notary("Signed and executed"),
    signature("EXECUTANT", (c) => text(c.student.full_name), "The executant (the student)."),
  ],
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
  /** Values used for that version (pre-fills Regenerate). Absent right after generating (the form state is used). */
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
// Values: clean → validate → format. Shared by the form (prepare) and the generator.
// ---------------------------------------------------------------------------------------------------------------
export type ResolvedAffidavitField = Omit<AffidavitField, "crmResolver"> & {
  value: string;
  /** Where the suggested value came from: the CRM, or nothing (manual entry). */
  source: "crm" | "manual";
};

/** Every field with its CRM suggestion ("" when the CRM has nothing). Serializable (no functions). */
export function resolveAffidavitFields(template: AffidavitTemplate, ctx: AffidavitStudentContext): ResolvedAffidavitField[] {
  return template.fields.map(({ crmResolver, ...field }) => {
    const value = crmResolver ? crmResolver(ctx) : null;
    return { ...field, value: value ?? "", source: value ? "crm" : "manual" };
  });
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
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
  /** Cleaned raw values for every template field ("" for an empty optional field). */
  values: Record<string, string>;
  /** Required fields that are empty, in template order. */
  missingRequiredFields: string[];
  /** Per-field problems other than "missing" (bad option, too long, invalid date / Aadhaar, braces). */
  errors: Record<string, string>;
  /** Keys that are not fields of this template. */
  unknownKeys: string[];
};

export function validateAffidavitValues(template: AffidavitTemplate, input: Record<string, unknown>): AffidavitValidation {
  const known = new Set(template.fields.map((f) => f.key));
  const values: Record<string, string> = {};
  const missingRequiredFields: string[] = [];
  const errors: Record<string, string> = {};
  for (const field of template.fields) {
    const value = cleanAffidavitValue(input[field.key]);
    values[field.key] = value;
    if (!value) {
      if (field.required) missingRequiredFields.push(field.key);
      continue;
    }
    if (value.length > field.maxLength) errors[field.key] = `${field.label}: at most ${field.maxLength} characters.`;
    else if (/[{}]/.test(value)) errors[field.key] = `${field.label}: curly braces are not allowed.`;
    else if (/^(undefined|null)$/i.test(value)) errors[field.key] = `${field.label}: enter a real value.`;
    else if (field.type === "select" && !field.options?.includes(value)) errors[field.key] = `${field.label}: choose one of ${field.options?.join(", ")}.`;
    else if (field.type === "date" && !isRealDay(value)) errors[field.key] = `${field.label}: use a valid date.`;
    else if (field.type === "number" && !/^-?\d+(\.\d+)?$/.test(value)) errors[field.key] = `${field.label}: enter a number.`;
    else if (field.format === "aadhaar" && !/^\d{12}$/.test(value.replace(/[\s-]/g, ""))) errors[field.key] = `${field.label}: enter the 12-digit Aadhaar number.`;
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

/** Placeholder → document text for every field of the template (validated values only). */
export function buildAffidavitRenderData(template: AffidavitTemplate, values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(template.fields.map((f) => [f.key, formatAffidavitValue(f, values[f.key] ?? "")]));
}
