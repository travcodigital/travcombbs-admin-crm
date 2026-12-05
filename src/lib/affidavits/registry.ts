/**
 * Affidavit template registry (pure: no server-only imports, so it runs on the server, the client and in
 * `npm run test:unit`).
 *
 * Each entry maps ONE Word template in `templates/affidavits/` to its `{placeholder}` fields. Every template is built
 * from one shared legal layout by `scripts/tokenize-affidavit-templates.mjs` (A4, Times New Roman, photo box, numbered
 * clauses, verification + signature block); the Financial Sponsorship wording is the archived master's, word for word
 * (`templates/affidavits/originals/FINANCIAL SPONSORSHIP DUPLICATE.docx`, never modified).
 * `crmResolver` reads only data the CRM already holds for the student; when the CRM has no such value it returns
 * null and the field must be entered manually — legal values are never guessed or invented. Resolved values are
 * only suggestions for one document: they are stored in that document's input_snapshot and never written back to
 * the student's profile.
 */

export type AffidavitFieldGroup = "student" | "sponsor" | "parent" | "representative" | "document";
export type AffidavitFieldType = "text" | "date" | "number" | "textarea" | "select";
/** How a cleaned value is written into the document. `date_in` = ISO yyyy-mm-dd → DD/MM/YYYY (Indian). */
export type AffidavitFieldFormat = "none" | "upper" | "date_in" | "aadhaar";

// ---------------------------------------------------------------------------------------------------------------
// 043: Name Diversion Details — each person's name exactly as recorded on four documents (saved once per student).
// ---------------------------------------------------------------------------------------------------------------
export type NameDiversionRole = "student" | "mother" | "father" | "sponsor";
export const NAME_DIVERSION_ROLES: readonly { key: NameDiversionRole; label: "Student" | "Mother" | "Father" | "Sponsor" }[] = [
  { key: "student", label: "Student" }, { key: "mother", label: "Mother" }, { key: "father", label: "Father" }, { key: "sponsor", label: "Sponsor" },
];
export type NameDiversionDocKey = "passport_name" | "aadhaar_name" | "pan_name" | "bank_statement_name";
/** The documents, in the order the affidavit's table lists them. `field` = the Name Diversion template's field key. */
export const NAME_DIVERSION_DOCUMENTS: readonly { key: NameDiversionDocKey; field: string; label: string; document: string }[] = [
  { key: "passport_name", field: "name_passport", label: "Name as per Passport", document: "Passport" },
  { key: "aadhaar_name", field: "name_aadhaar", label: "Name as per Aadhaar Card", document: "Aadhaar Card" },
  { key: "pan_name", field: "name_pan", label: "Name as per PAN Card", document: "PAN Card" },
  { key: "bank_statement_name", field: "name_bank_statement", label: "Name as per Bank Statement", document: "Bank Statement" },
];
export const NAME_DIVERSION_NAME_MAX = 120;
export type NameDiversionNames = Record<NameDiversionDocKey, string | null>;
export type NameDiversionProfiles = Record<NameDiversionRole, NameDiversionNames>;
/** One saved row as Settings reads it (student_name_diversion_profiles). */
export type NameDiversionProfileEntry = NameDiversionNames & { person_role: NameDiversionRole; updated_at: string; updated_by: string | null };

export const emptyNameDiversionNames = (): NameDiversionNames => ({ passport_name: null, aadhaar_name: null, pan_name: null, bank_statement_name: null });
export function nameDiversionProfilesFrom(rows: readonly (Partial<NameDiversionNames> & { person_role: string })[]): NameDiversionProfiles {
  const out = { student: emptyNameDiversionNames(), mother: emptyNameDiversionNames(), father: emptyNameDiversionNames(), sponsor: emptyNameDiversionNames() };
  for (const row of rows) {
    if (!(row.person_role in out)) continue;
    for (const d of NAME_DIVERSION_DOCUMENTS) out[row.person_role as NameDiversionRole][d.key] = text(row[d.key]);
  }
  return out;
}
/** The non-blank saved names of one person, in document order. */
export const savedNames = (names: NameDiversionNames) => NAME_DIVERSION_DOCUMENTS.filter((d) => text(names[d.key])).map((d) => ({ ...d, name: text(names[d.key])! }));
export const nameDiversionRoleLabel = (role: NameDiversionRole) => NAME_DIVERSION_ROLES.find((r) => r.key === role)!.label;
export const nameDiversionRoleFrom = (label: string | null | undefined): NameDiversionRole | null =>
  NAME_DIVERSION_ROLES.find((r) => r.label === label || r.key === label)?.key ?? null;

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
  /** 043: saved Name Diversion Details and the person the Name Diversion affidavit is for (default: the student). */
  nameDiversion?: { role: NameDiversionRole; profiles: NameDiversionProfiles };
  /** ISO day used for the adult / minor default (Asia/Kolkata "today"); absent = the student is treated as a minor. */
  today?: string;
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
  /** false = an input of the form that is not printed as a `{placeholder}` (it feeds a derived value instead). */
  inDocument?: boolean;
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
  /** Country codes the template's fixed text applies to, or "all". */
  countryScope: "all" | readonly string[];
  /** georgia_v2 checklist item this document fulfils (dms_item_templates.code) and that item's automatic rule. */
  dmsCode: string;
  dmsRule: "none" | "minor_only" | "non_goa_only" | "dmd_only";
  /** Who signs, as printed on the signature line and in the photo box ("PHOTO OF    <label>"). */
  signatureLabel: "DEPONENT" | "EXECUTANT";
  photoLabel: "PARENT" | "DEPONENT" | "EXECUTANT";
  fields: readonly AffidavitField[];
  /** Extra tags computed from the cleaned values (condition flags, loop rows, wording that depends on a choice). */
  derive?: (values: Record<string, string>) => Record<string, string | boolean | Record<string, string>[]>;
  /** Cross-field checks (field key → message), run after every field is individually valid. */
  validate?: (values: Record<string, string>) => Record<string, string>;
};

/** Archived original (read-only): the reference for the Financial Sponsorship legal wording. */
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

const SHELL = { countryScope: "all" as const };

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

// ------------------------------------------------------------------------------------------------ Name Diversion (043)
/**
 * Who swears vs. whose name differs. The SUBJECT is the person chosen in "Name Discrepancy For"; the DEPONENT is the
 * person who swears the affidavit (`deponent_relation`):
 *   · Student → the student's names. Deponent: the student ("Self") when 18 or older on `today`, otherwise the Father
 *     (Mother when the CRM has no father's name) — a minor cannot swear an affidavit. Staff may switch it.
 *   · Mother / Father / Sponsor → that person's own names; that person is the deponent (relation Mother / Father /
 *     Sponsor), so the affidavit reads "my name is recorded …".
 * Names come from the saved Name Diversion Details (043): the passport name is the person's name in the declaration,
 * falling back to the CRM's father / mother / student name. Nationality and Aadhaar are only filled for the student
 * (their own CRM values); a parent's or sponsor's are always typed. Nothing is ever written back.
 */
const DEPONENT_RELATIONS = ["Self", "Father", "Mother", "Guardian", "Sponsor"] as const;
type DeponentRelation = (typeof DEPONENT_RELATIONS)[number];
const RELATION_ROLE: Partial<Record<DeponentRelation, NameDiversionRole>> = { Self: "student", Father: "father", Mother: "mother", Sponsor: "sponsor" };
const ROLE_RELATION: Record<NameDiversionRole, DeponentRelation> = { student: "Self", father: "Father", mother: "Mother", sponsor: "Sponsor" };

/** 18 or older on `today` (ISO days; false when either is unknown). */
export function isAdultOn(dob: string | null | undefined, today: string | null | undefined): boolean {
  const b = ISO_DAY.exec(dob ?? ""), t = ISO_DAY.exec(today ?? "");
  if (!b || !t) return false;
  return `${Number(t[1]) - 18}-${t[2]}-${t[3]}` >= `${b[1]}-${b[2]}-${b[3]}`;
}
const ndRole = (c: AffidavitStudentContext): NameDiversionRole => c.nameDiversion?.role ?? "student";
const ndNames = (c: AffidavitStudentContext, role: NameDiversionRole) => c.nameDiversion?.profiles[role] ?? emptyNameDiversionNames();

/** The default deponent for the chosen subject (see above); null when the CRM cannot tell (e.g. a minor with no parent names). */
export function defaultDeponentRelation(c: AffidavitStudentContext): DeponentRelation | null {
  const role = ndRole(c);
  if (role !== "student") return ROLE_RELATION[role];
  if (isAdultOn(c.student.date_of_birth, c.today)) return "Self";
  return text(c.student.father_name) ? "Father" : text(c.student.mother_name) ? "Mother" : null;
}

/** A person's name for the declaration: the saved passport name, else the CRM name, else any other saved name. */
function personName(c: AffidavitStudentContext, relation: DeponentRelation | null): string | null {
  const role = relation ? RELATION_ROLE[relation] : undefined;
  if (!role) return null;
  const names = ndNames(c, role);
  const crm = role === "student" ? c.student.full_name : role === "father" ? c.student.father_name : role === "mother" ? c.student.mother_name : null;
  return text(names.passport_name) ?? text(crm) ?? savedNames(names)[0]?.name ?? null;
}

/** The deponent's details for one relation (only what the CRM / saved details actually hold). */
export function deponentDefaults(c: AffidavitStudentContext, relation: DeponentRelation | null) {
  const self = relation === "Self";
  return {
    deponent_name: personName(c, relation),
    deponent_nationality: self ? text(c.student.nationality) : null,
    // The parents' address is the one in the student's passport (as in every parent affidavit); a sponsor's is typed.
    deponent_address: relation === "Self" || relation === "Father" || relation === "Mother" ? text(c.student.address) : null,
    deponent_aadhaar_number: self ? text(c.student.aadhaar_number) : null,
  };
}

const deponent = (key: keyof ReturnType<typeof deponentDefaults>): Resolver => (c) => deponentDefaults(c, defaultDeponentRelation(c))[key];

const NAME_DIVERSION: AffidavitTemplate = {
  ...SHELL,
  slug: "name-diversion",
  label: "Name Diversion",
  name: "Affidavit of One and the Same Person",
  downloadName: "Name Diversion Affidavit",
  description: "Name Diversion: the different names recorded on one person's Passport, Aadhaar Card, PAN Card and Bank Statement belong to one and the same person.",
  templateFile: "name-diversion.docx",
  dmsCode: "NAME_DIVERSION", dmsRule: "none", signatureLabel: "DEPONENT", photoLabel: "DEPONENT",
  fields: [
    field("subject_role", "Name Discrepancy For", "document", (c) => nameDiversionRoleLabel(ndRole(c)),
      { type: "select", options: NAME_DIVERSION_ROLES.map((r) => r.label), maxLength: 10, inDocument: false,
        help: "The person whose name differs across their documents." }),
    field("subject_name", "Correct full name of that person", "document", (c) => personName(c, ROLE_RELATION[ndRole(c)]),
      { help: "Declared as the correct name — the saved passport name by default." }),
    ...NAME_DIVERSION_DOCUMENTS.map((d) => field(d.field, d.label, "document", (c) => text(ndNames(c, ndRole(c))[d.key]),
      { required: false, maxLength: NAME_DIVERSION_NAME_MAX, inDocument: false })),
    field("deponent_name", "Deponent's full name", "parent", deponent("deponent_name"),
      { help: "The person who swears this affidavit." }),
    field("deponent_relation", "Deponent is the student's", "parent", (c) => defaultDeponentRelation(c),
      { type: "select", options: DEPONENT_RELATIONS, maxLength: 10, help: "“Self” = the student swears it (18 or older)." }),
    field("deponent_nationality", "Deponent's nationality", "parent", deponent("deponent_nationality"),
      { maxLength: 40, help: "Written before “National”, e.g. Indian." }),
    field("deponent_address", "Deponent's residential address", "parent", deponent("deponent_address"), { type: "textarea", maxLength: 300 }),
    field("deponent_aadhaar_number", "Deponent's Aadhaar number", "parent", deponent("deponent_aadhaar_number"),
      { maxLength: 14, format: "aadhaar", help: "12 digits. Only the student's own Aadhaar is in the CRM." }),
    student.name, student.passport,
    ...notary("Solemnly affirmed and signed"),
    signature("DEPONENT", deponent("deponent_name"), "The deponent (the person who swears this affidavit)."),
  ],
  validate: (v): Record<string, string> => {
    const role = nameDiversionRoleFrom(v.subject_role);
    if (!role) return {};
    const names = NAME_DIVERSION_DOCUMENTS.map((d) => v[d.field]).filter(Boolean);
    const who = nameDiversionRoleLabel(role);
    if (names.length < 2) {
      return { subject_role: `Save at least two document names for the ${who} in Name Diversion Details (${names.length} saved).` };
    }
    if (new Set(names.map((n) => n.toUpperCase())).size < 2) {
      return { subject_role: `The ${who}’s saved names are identical on every document — there is no name discrepancy to declare.` };
    }
    return {};
  },
  derive: (v) => {
    const role = nameDiversionRoleFrom(v.subject_role) ?? "student";
    const relation = v.deponent_relation as DeponentRelation;
    return {
      deponent_is_student: relation === "Self",
      subject_is_deponent: RELATION_ROLE[relation] === role,
      subject_description: role === "student" ? "the student" : relation === "Self" ? `my ${role}` : `the student’s ${role}`,
      name_rows: NAME_DIVERSION_DOCUMENTS.filter((d) => v[d.field]).map((d) => ({ document: d.document, name: v[d.field] })),
    };
  },
};

/** Form keys that change with the person chosen in "Name Discrepancy For" (the rest keep what staff typed). */
export const NAME_DIVERSION_ROLE_KEYS = ["subject_role", "subject_name", ...NAME_DIVERSION_DOCUMENTS.map((d) => d.field),
  "deponent_name", "deponent_relation", "deponent_nationality", "deponent_address", "deponent_aadhaar_number", "signature_name"] as const;
/** Form keys that change with the deponent relation. */
export const NAME_DIVERSION_DEPONENT_KEYS = ["deponent_name", "deponent_nationality", "deponent_address", "deponent_aadhaar_number"] as const;

export type NameDiversionPresets = {
  profiles: NameDiversionProfiles;
  /** Per person: the values of NAME_DIVERSION_ROLE_KEYS ("" = nothing to suggest). */
  roles: Record<NameDiversionRole, Record<string, string>>;
  /** Per deponent relation: the values of NAME_DIVERSION_DEPONENT_KEYS. */
  relations: Record<string, Record<string, string>>;
};

/** Every role's and relation's suggestions, so the form can switch person without another server round trip. */
export function nameDiversionPresets(ctx: AffidavitStudentContext, profiles: NameDiversionProfiles): NameDiversionPresets {
  const roles = Object.fromEntries(NAME_DIVERSION_ROLES.map((r) => {
    const fields = resolveAffidavitFields(NAME_DIVERSION, { ...ctx, nameDiversion: { role: r.key, profiles } });
    return [r.key, Object.fromEntries(fields.filter((f) => (NAME_DIVERSION_ROLE_KEYS as readonly string[]).includes(f.key)).map((f) => [f.key, f.value]))];
  })) as NameDiversionPresets["roles"];
  const relations = Object.fromEntries(DEPONENT_RELATIONS.map((rel) => [rel, Object.fromEntries(
    Object.entries(deponentDefaults({ ...ctx, nameDiversion: { role: "student", profiles } }, rel)).map(([k, v]) => [k, v ?? ""]))]));
  return { profiles, roles, relations };
}

/** The server's word on the document names: always the SAVED names of the chosen person (never typed in the modal). */
export function applySavedNames(template: AffidavitTemplate, values: Record<string, unknown>, profiles: NameDiversionProfiles): Record<string, unknown> {
  if (template.slug !== NAME_DIVERSION.slug) return values;
  const role = nameDiversionRoleFrom(typeof values.subject_role === "string" ? values.subject_role : null);
  if (!role) return values;
  const out = { ...values };
  for (const d of NAME_DIVERSION_DOCUMENTS) out[d.field] = profiles[role][d.key] ?? "";
  return out;
}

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
  // Cross-field checks always run (e.g. "save at least two names" shows even while other fields are still empty).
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
