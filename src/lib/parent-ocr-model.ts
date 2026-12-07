// Plain (server + client safe, DOM-free) module: 049 + 050 + 051 identity OCR (Student / Mother / Father) — field definitions,
// value sanity checks, the confidence rules (≡ record_parent_doc_extraction) and the per-field resolver that feeds the
// Affidavit Generator. Pure and unit-tested (tests/parent-ocr.test.mjs).
//
// Source separation (never conflated):
//   Aadhaar Card  → aadhaar_name, aadhaar_number (+ dob only when a FULL date is printed, address)
//   PAN Card      → pan_name, pan_number
//   Own Passport  → passport_holder_name (the holder's name on THEIR OWN passport), passport_number, nationality, dob,
//                   passport_issue_date, passport_expiry_date, passport_authority, passport_address
//   Student Passport only (050, printed last page): father_name_on_student_passport, mother_name_on_student_passport
//   Student Marksheet only (051, Class 12th): marksheet_name — the CANDIDATE's name exactly as printed
// 044's `passport_name` is "Name as per the STUDENT's Passport" for everyone: the Student's own passport name fills the
// student's, and the parents' names printed on the Student's Passport fill the Mother's / Father's. A parent's OWN
// passport name never fills it. The student's `marksheet_name` comes only from the marksheet (verified → unreviewed
// high-confidence → saved → blank: never a CRM / passport / Aadhaar / PAN name); `bank_statement_name` is never read.
// Each person is resolved separately — the only cross-person source is that sanctioned Student Passport → parent name mapping.
import { CRM_FALLBACK, type AffidavitStudentRow, type PersonDetailKey, type PersonProfiles } from "@/lib/affidavits/registry";

/** 050: every person whose identity documents are read (Student Passport / Aadhaar / PAN + both parents'). */
export const IDENTITY_ROLES = ["student", "mother", "father"] as const;
export type IdentityRole = (typeof IDENTITY_ROLES)[number];
export const PARENT_ROLES = ["mother", "father"] as const;
export type ParentRole = (typeof PARENT_ROLES)[number];
/** The identity cards read for every person (049 parents, 050 Student). */
export const PARENT_DOC_TYPES = ["aadhaar", "pan", "passport"] as const;
export type ParentDocType = (typeof PARENT_DOC_TYPES)[number];
/** 051: every document type identity OCR reads — the three cards plus the Student's Class 12th Marksheet (Student only). */
export const IDENTITY_DOC_TYPES = [...PARENT_DOC_TYPES, "marksheet"] as const;
export type IdentityDocType = (typeof IDENTITY_DOC_TYPES)[number];
/** The documents read for one person (≡ fn_identity_ocr_keys non-null): a marksheet only for the Student. */
export const identityDocTypesFor = (role: IdentityRole): readonly IdentityDocType[] => (role === "student" ? IDENTITY_DOC_TYPES : PARENT_DOC_TYPES);
export type ParentOcrStatus = "pending" | "extracted" | "needs_review" | "verified" | "failed";
export type FieldConfidence = "high" | "medium" | "low" | "missing";

/** Every field a document yields, in display order (≡ fn_parent_ocr_keys). */
export const PARENT_DOC_FIELDS = {
  aadhaar: ["aadhaar_name", "aadhaar_number", "dob", "address"],
  pan: ["pan_name", "pan_number"],
  passport: ["passport_holder_name", "passport_number", "nationality", "dob", "passport_issue_date", "passport_expiry_date", "passport_authority", "passport_address"],
  /** 051: Student only. */
  marksheet: ["marksheet_name"],
} as const satisfies Record<IdentityDocType, readonly string[]>;
export type ParentDocField<D extends IdentityDocType = IdentityDocType> = (typeof PARENT_DOC_FIELDS)[D][number];
export type ParentDocFieldKey = ParentDocField<IdentityDocType>;
/** 050: the Student Passport's printed last page also names both parents (optional; null on single-page / barcode-only scans). */
export const STUDENT_PASSPORT_PARENT_FIELDS = ["father_name_on_student_passport", "mother_name_on_student_passport"] as const;
export type StudentPassportParentField = (typeof STUDENT_PASSPORT_PARENT_FIELDS)[number];
export type IdentityDocFieldKey = ParentDocFieldKey | StudentPassportParentField;
/**
 * Every field one person's document yields, in display order (≡ fn_identity_ocr_keys). Role absent = the document's own
 * fields (a parent's card, or the marksheet when the row's role is not known). A parent's marksheet yields nothing.
 */
export function identityDocFields(doc: IdentityDocType, role?: IdentityRole): readonly IdentityDocFieldKey[] {
  if (doc === "marksheet" && role && role !== "student") return [];
  return role === "student" && doc === "passport" ? [...PARENT_DOC_FIELDS.passport, ...STUDENT_PASSPORT_PARENT_FIELDS] : PARENT_DOC_FIELDS[doc];
}

/** Fields a complete scan must contain (≡ fn_parent_ocr_keys(doc, true)); the rest are read only when printed. */
export const PARENT_DOC_EXPECTED: Record<IdentityDocType, readonly ParentDocFieldKey[]> = {
  aadhaar: ["aadhaar_name", "aadhaar_number"],
  pan: ["pan_name", "pan_number"],
  passport: ["passport_holder_name", "passport_number", "nationality", "dob", "passport_issue_date", "passport_expiry_date", "passport_authority"],
  marksheet: ["marksheet_name"],
};

export const PARENT_DOC_LABEL: Record<IdentityDocType, string> = { aadhaar: "Aadhaar Card", pan: "PAN Card", passport: "Passport", marksheet: "Marksheet" };
export const PARENT_ROLE_LABEL: Record<IdentityRole, "Student" | "Mother" | "Father"> = { student: "Student", mother: "Mother", father: "Father" };
/** "Student Passport" / "Aadhaar Card" / "PAN Card" (the Document Collection titles) · "Mother’s PAN Card". */
export const parentDocTitle = (role: IdentityRole, doc: IdentityDocType) =>
  role === "student" ? (doc === "passport" ? "Student Passport" : `Student’s ${PARENT_DOC_LABEL[doc]}`) : `${PARENT_ROLE_LABEL[role]}’s ${PARENT_DOC_LABEL[doc]}`;

export const PARENT_FIELD_LABEL: Record<IdentityDocFieldKey, string> = {
  aadhaar_name: "Name as per Aadhaar Card", aadhaar_number: "Aadhaar Number", dob: "Date of Birth", address: "Address as per Aadhaar Card",
  pan_name: "Name as per PAN Card", pan_number: "PAN Number",
  passport_holder_name: "Name as per own Passport", passport_number: "Passport Number", nationality: "Nationality",
  passport_issue_date: "Passport Issue Date", passport_expiry_date: "Passport Expiry Date", passport_authority: "Passport Issuing Authority",
  passport_address: "Address as per Passport",
  father_name_on_student_passport: "Father’s Name as per Student’s Passport",
  mother_name_on_student_passport: "Mother’s Name as per Student’s Passport",
  marksheet_name: "Name as per Marksheet",
};

/**
 * Document field → 044 Saved Person Details key it pre-fills for the affidavits (null = shown with its provenance, but no
 * affidavit slot reads it: the parent's own passport name is not "Name as per Student's Passport", and affidavit
 * addresses are the STUDENT's passport address).
 */
export const PARENT_FIELD_TARGET: { [D in ParentDocType]: Record<ParentDocField<D>, PersonDetailKey | null> } = {
  aadhaar: { aadhaar_name: "aadhaar_name", aadhaar_number: "aadhaar_number", dob: "date_of_birth", address: null },
  pan: { pan_name: "pan_name", pan_number: "pan_number" },
  passport: {
    passport_holder_name: null, passport_number: "passport_number", nationality: "nationality", dob: "date_of_birth",
    passport_issue_date: "passport_issue_date", passport_expiry_date: "passport_expiry_date",
    passport_authority: "passport_issuing_authority", passport_address: null,
  },
};
/**
 * 050: Student document field → the STUDENT's 044 key. The Student's own passport name IS "Name as per Passport" and its
 * address page IS the affidavits' passport address; the parent names on its last page fill the parents (below), never
 * the student.
 */
export const STUDENT_FIELD_TARGET: { [D in IdentityDocType]: Record<D extends "passport" ? ParentDocField<D> | StudentPassportParentField : ParentDocField<D>, PersonDetailKey | null> } = {
  aadhaar: { aadhaar_name: "aadhaar_name", aadhaar_number: "aadhaar_number", dob: "date_of_birth", address: null },
  pan: { pan_name: "pan_name", pan_number: "pan_number" },
  passport: {
    passport_holder_name: "passport_name", passport_number: "passport_number", nationality: "nationality", dob: "date_of_birth",
    passport_issue_date: "passport_issue_date", passport_expiry_date: "passport_expiry_date",
    passport_authority: "passport_issuing_authority", passport_address: "passport_address",
    father_name_on_student_passport: null, mother_name_on_student_passport: null,
  },
  /** 051: the ONLY source of the student's marksheet name (Name Divergence keeps every document's spelling). */
  marksheet: { marksheet_name: "marksheet_name" },
};
/** 050: the Student Passport field holding each parent's "Name as per Student's Passport". */
export const STUDENT_PASSPORT_PARENT_NAME: Record<ParentRole, StudentPassportParentField> = {
  father: "father_name_on_student_passport", mother: "mother_name_on_student_passport",
};
/** When two documents fill the same detail (Date of Birth), the earlier document wins within a tier. */
const DOC_PRIORITY: readonly ParentDocType[] = ["passport", "aadhaar", "pan"];
const STUDENT_DOC_PRIORITY: readonly IdentityDocType[] = [...DOC_PRIORITY, "marksheet"];

/** Details a parent's OWN documents can fill (the PARENT_FIELD_TARGET targets), in Saved Person Details order. */
export const OCR_PERSON_DETAIL_KEYS: readonly PersonDetailKey[] = [
  "aadhaar_name", "pan_name", "aadhaar_number", "pan_number", "nationality", "date_of_birth",
  "passport_number", "passport_issue_date", "passport_expiry_date", "passport_issuing_authority",
];
/**
 * 050: every detail OCR can fill for a person: the student's own three documents (incl. passport name + address), a
 * parent's own documents plus their name as printed on the Student Passport.
 */
export function ocrPersonDetailKeys(role: IdentityRole): readonly PersonDetailKey[] {
  return role === "student" ? ["passport_name", ...OCR_PERSON_DETAIL_KEYS, "passport_address", "marksheet_name"] : ["passport_name", ...OCR_PERSON_DETAIL_KEYS];
}
/** One OCR source of a person's detail: whose document, which document and which field. */
export type OcrSourceRef = { role: IdentityRole; doc: IdentityDocType; field: IdentityDocFieldKey };
/** The documents (in tier-internal priority) that can fill `key` for `role` (≡ the mapping documented above). */
export function ocrSourcesFor(role: IdentityRole, key: PersonDetailKey): OcrSourceRef[] {
  const out: OcrSourceRef[] = [];
  if (role !== "student" && key === "passport_name") out.push({ role: "student", doc: "passport", field: STUDENT_PASSPORT_PARENT_NAME[role] });
  for (const doc of role === "student" ? STUDENT_DOC_PRIORITY : DOC_PRIORITY) {
    const map = (role === "student" ? STUDENT_FIELD_TARGET[doc] : PARENT_FIELD_TARGET[doc as ParentDocType]) as Record<string, PersonDetailKey | null>;
    for (const [field, target] of Object.entries(map)) if (target === key) out.push({ role, doc, field: field as IdentityDocFieldKey });
  }
  return out;
}
/** Values read from a document that no affidavit field uses (shown in the review card only). */
export const PARENT_OWN_KEYS = ["passport_holder_name", "aadhaar_address", "passport_address"] as const;
export type ParentOwnKey = (typeof PARENT_OWN_KEYS)[number];
const OWN_SOURCE: Record<ParentOwnKey, { doc: ParentDocType; field: ParentDocFieldKey }> = {
  passport_holder_name: { doc: "passport", field: "passport_holder_name" },
  aadhaar_address: { doc: "aadhaar", field: "address" },
  passport_address: { doc: "passport", field: "passport_address" },
};

// ---------------------------------------------------------------------------------------------------------------
// Value sanity (OCR output): never "fix" a value — a value of the wrong shape is dropped and flagged.
// ---------------------------------------------------------------------------------------------------------------
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
const VERHOEFF_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
/** Verhoeff check (UIDAI's Aadhaar check digit). */
export function verhoeffValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let c = 0;
  [...digits].reverse().forEach((ch, i) => { c = VERHOEFF_D[c][VERHOEFF_P[i % 8][Number(ch)]]; });
  return c === 0;
}
/** The check digit to append to `digits` (test fixtures). */
export function verhoeffCheckDigit(digits: string): string {
  let c = 0;
  [...digits].reverse().forEach((ch, i) => { c = VERHOEFF_D[c][VERHOEFF_P[(i + 1) % 8][Number(ch)]]; });
  return String(VERHOEFF_INV[c]);
}

const squash = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
function realDay(v: string): boolean {
  const m = ISO.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[1] >= 1900 && +m[1] <= 2100;
}

/** One cleaned value + the most confidence its shape allows (null value = not usable). */
type Checked = { value: string | null; cap: FieldConfidence };
const NAME = /^[A-Za-z][A-Za-z .'-]{0,118}[A-Za-z.]$/;

/** Shape checks per field. `today` = ISO day (dates in the future are not a date of birth / issue). */
export function checkParentField(field: IdentityDocFieldKey, raw: unknown, today: string): Checked {
  const v = squash(raw);
  if (!v || /^(null|undefined|n\/?a|-+)$/i.test(v)) return { value: null, cap: "missing" };
  if (/[{}<>]/.test(v)) return { value: null, cap: "low" };
  switch (field) {
    case "aadhaar_name": case "pan_name": case "passport_holder_name":
    case "father_name_on_student_passport": case "mother_name_on_student_passport": case "marksheet_name":
      return v.length <= 120 && NAME.test(v) && !/\d/.test(v) ? { value: v, cap: "high" } : { value: null, cap: "low" };
    case "aadhaar_number": {
      const d = v.replace(/[\s-]/g, "");
      if (/x/i.test(d)) return { value: null, cap: "low" };                // a masked Aadhaar is not the number
      if (!/^\d{12}$/.test(d) || /^[01]/.test(d)) return { value: null, cap: "low" };
      return verhoeffValid(d) ? { value: d, cap: "high" } : { value: null, cap: "low" };
    }
    case "pan_number": {
      const p = v.replace(/\s/g, "").toUpperCase();
      if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(p)) return { value: null, cap: "low" };
      // 4th letter = holder type; a student / parent is an individual (P). Another valid type is kept but reviewed.
      if (p[3] === "P") return { value: p, cap: "high" };
      return "CHFATBLJG".includes(p[3]) ? { value: p, cap: "medium" } : { value: null, cap: "low" };
    }
    case "passport_number": {
      const p = v.replace(/\s/g, "").toUpperCase();
      if (/^[A-Z]\d{7}$/.test(p)) return { value: p, cap: "high" };        // Indian passport
      return /^[A-Z0-9]{5,20}$/.test(p) ? { value: p, cap: "medium" } : { value: null, cap: "low" };
    }
    case "dob": case "passport_issue_date": case "passport_expiry_date": {
      if (/^\d{4}$/.test(v)) return { value: null, cap: "missing" };       // "Year of Birth" only: no full date printed
      if (!realDay(v)) return { value: null, cap: "low" };
      if (field !== "passport_expiry_date" && v > today) return { value: null, cap: "low" };
      return { value: v, cap: "high" };
    }
    case "nationality":
      return v.length <= 60 && /^[A-Za-z][A-Za-z ]*$/.test(v) ? { value: v, cap: "high" } : { value: null, cap: "low" };
    case "passport_authority":
      return v.length <= 120 ? { value: v, cap: "high" } : { value: null, cap: "low" };
    case "address": case "passport_address":
      return v.length <= 400 ? { value: v, cap: "high" } : { value: null, cap: "low" };
  }
}

/** Model score (0–1) → band. Below MEDIUM the value is treated as unreadable. */
export const CONFIDENCE_HIGH = 0.9;
export const CONFIDENCE_MEDIUM = 0.75;
export function confidenceBand(score: unknown, hasValue: boolean): FieldConfidence {
  if (!hasValue) return "missing";
  const s = typeof score === "number" && Number.isFinite(score) ? score : 0;
  return s >= CONFIDENCE_HIGH ? "high" : s >= CONFIDENCE_MEDIUM ? "medium" : "low";
}
const RANK: Record<FieldConfidence, number> = { missing: 0, low: 1, medium: 2, high: 3 };
const lower = (a: FieldConfidence, b: FieldConfidence) => (RANK[a] <= RANK[b] ? a : b);

export type ParentOcrRead = {
  fields: Record<string, string | null>;
  confidence: Record<string, FieldConfidence>;
};

/**
 * Model answer `{ <field>: { value, confidence } }` → cleaned values + confidence per field. The confidence is the
 * lower of the model's own score and what the value's shape allows; a low value is dropped (null). Cross-field: a
 * passport whose expiry is not after its issue date has both dates downgraded to low.
 */
export function normaliseParentRead(doc: IdentityDocType, raw: unknown, today: string, role?: IdentityRole): ParentOcrRead {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const fields: Record<string, string | null> = {};
  const confidence: Record<string, FieldConfidence> = {};
  for (const key of identityDocFields(doc, role)) {
    const item = (source[key] && typeof source[key] === "object" ? source[key] : {}) as { value?: unknown; confidence?: unknown };
    const checked = checkParentField(key, item.value, today);
    let band = checked.value === null ? checked.cap : lower(confidenceBand(item.confidence, true), checked.cap);
    if (checked.value === null && band !== "low") band = "missing";
    fields[key] = band === "low" || band === "missing" ? null : checked.value;
    confidence[key] = band;
  }
  if (doc === "passport" && fields.passport_issue_date && fields.passport_expiry_date && fields.passport_expiry_date <= fields.passport_issue_date) {
    for (const k of ["passport_issue_date", "passport_expiry_date"]) { fields[k] = null; confidence[k] = "low"; }
  }
  return { fields, confidence };
}

/** The review lists and status the database derives for a stored read (≡ record_parent_doc_extraction). */
export function reviewOf(doc: IdentityDocType, read: ParentOcrRead, slotHasVerified: boolean, role?: IdentityRole) {
  const keys = identityDocFields(doc, role);
  const low = keys.filter((k) => read.confidence[k] === "low" || read.confidence[k] === "medium");
  const missing = PARENT_DOC_EXPECTED[doc].filter((k) => !read.fields[k] && read.confidence[k] !== "low");
  const status: ParentOcrStatus = low.length || missing.length || slotHasVerified ? "needs_review" : "extracted";
  return { low_confidence_fields: low, missing_fields: missing, status };
}

// ---------------------------------------------------------------------------------------------------------------
// Stored extractions → affidavit values (3-tier per field, per person).
// ---------------------------------------------------------------------------------------------------------------
export type ParentDocExtraction = {
  id: string;
  student_id: string;
  person_role: IdentityRole;
  document_type: IdentityDocType;
  dms_file_id: string;
  status: ParentOcrStatus;
  extracted_fields: Record<string, string | null>;
  field_confidence: Record<string, FieldConfidence>;
  low_confidence_fields: string[];
  missing_fields: string[];
  verified_fields: Record<string, string | null> | null;
  is_latest: boolean;
  is_active_verified: boolean;
  verified_by: string | null;
  verified_at: string | null;
  error_code: string | null;
  extracted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ParentProvenance = "ocr_verified" | "ocr_extracted" | "manual" | "crm" | "empty";
export type ParentOcrSource = Extract<ParentProvenance, "ocr_verified" | "ocr_extracted">;
export type ParentFieldValue = { value: string | null; source: ParentProvenance; document: IdentityDocType | null; extractionId: string | null };
/** What the affidavit registry reads: OCR-derived values only (tiers 1–2), per person and Saved Person Details key. */
export type ParentOcrValues = Record<IdentityRole, Partial<Record<PersonDetailKey, { value: string; source: ParentOcrSource }>>>;

type Candidate = { value: string; source: ParentOcrSource; document: IdentityDocType; extractionId: string };
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim() : null);

/**
 * Tier 1 / tier 2 candidates of one slot (person × document):
 *   1. the ACTIVE VERIFIED row's verified_fields;
 *   2. the LATEST row's high-confidence extracted_fields — only while the slot has no verified row at all, so an
 *      unreviewed replacement upload never overrides (or fills in around) values staff already verified.
 * Failed / pending reads contribute nothing.
 */
function slotCandidates(rows: readonly ParentDocExtraction[], role: IdentityRole, doc: IdentityDocType, field: IdentityDocFieldKey): Candidate | null {
  const slot = rows.filter((r) => r.person_role === role && r.document_type === doc);
  const verified = slot.find((r) => r.is_active_verified && r.status === "verified" && r.verified_fields);
  if (verified) {
    const v = text(verified.verified_fields?.[field]);
    return v ? { value: v, source: "ocr_verified", document: doc, extractionId: verified.id } : null;
  }
  const latest = slot.find((r) => r.is_latest && (r.status === "extracted" || r.status === "needs_review"));
  if (!latest || latest.field_confidence?.[field] !== "high") return null;
  const v = text(latest.extracted_fields?.[field]);
  return v ? { value: v, source: "ocr_extracted", document: doc, extractionId: latest.id } : null;
}

/** Best OCR value for one Saved Person Details key of one person: tier 1 from any source document, else tier 2. */
function ocrCandidate(rows: readonly ParentDocExtraction[], role: IdentityRole, key: PersonDetailKey): Candidate | null {
  const found: Candidate[] = [];
  for (const source of ocrSourcesFor(role, key)) {
    const c = slotCandidates(rows, source.role, source.doc, source.field);
    if (c) found.push(c);
  }
  return found.find((c) => c.source === "ocr_verified") ?? found.find((c) => c.source === "ocr_extracted") ?? null;
}

/** Tier 1–2 values for the affidavit context (`AffidavitStudentContext.parentOcr`). Rows of other students are ignored. */
export function parentOcrValues(rows: readonly ParentDocExtraction[], studentId?: string): ParentOcrValues {
  const own = studentId ? rows.filter((r) => r.student_id === studentId) : rows;
  const out: ParentOcrValues = { student: {}, mother: {}, father: {} };
  for (const role of IDENTITY_ROLES) {
    for (const key of ocrPersonDetailKeys(role)) {
      const c = ocrCandidate(own, role, key);
      if (c) out[role][key] = { value: c.value, source: c.source };
    }
  }
  return out;
}

export type ResolvedParentDetails = Record<IdentityRole, {
  /** Every Saved Person Details key with its value and where it came from (4 tiers: verified OCR → OCR → saved → CRM → empty). */
  details: Record<PersonDetailKey, ParentFieldValue>;
  /** Document values no affidavit reads (own passport name, Aadhaar / passport address) — tiers 1–2 only. */
  own: Record<ParentOwnKey, ParentFieldValue>;
}>;

const EMPTY: ParentFieldValue = { value: null, source: "empty", document: null, extractionId: null };

/**
 * Full per-field resolution for the review card and cockpit:
 *   1. admin-verified OCR (active verified row)  2. unreviewed high-confidence OCR (no verified row in that slot)
 *   3. Saved Person Details (044)  4. the student's CRM column (CRM_FALLBACK)  5. empty (typed in the review step).
 * A parent's own passport name and every bank_statement_name never come from OCR; the student's marksheet_name comes only
 * from the marksheet (051) and has no CRM fallback.
 */
export function resolveParentDetails(input: {
  extractions: readonly ParentDocExtraction[];
  profiles?: PersonProfiles | null;
  student?: AffidavitStudentRow | null;
  studentId?: string;
  keys: readonly PersonDetailKey[];
}): ResolvedParentDetails {
  const rows = input.studentId ? input.extractions.filter((r) => r.student_id === input.studentId) : input.extractions;
  const resolve = (role: IdentityRole) => {
    const details = {} as Record<PersonDetailKey, ParentFieldValue>;
    for (const key of input.keys) {
      const ocr = ocrPersonDetailKeys(role).includes(key) ? ocrCandidate(rows, role, key) : null;
      if (ocr) { details[key] = { value: ocr.value, source: ocr.source, document: ocr.document, extractionId: ocr.extractionId }; continue; }
      const saved = text(input.profiles?.[role]?.[key]);
      if (saved) { details[key] = { value: saved, source: "manual", document: null, extractionId: null }; continue; }
      const crm = input.student ? text(CRM_FALLBACK[role][key]?.(input.student)) : null;
      details[key] = crm ? { value: crm, source: "crm", document: null, extractionId: null } : EMPTY;
    }
    const own = {} as Record<ParentOwnKey, ParentFieldValue>;
    for (const key of PARENT_OWN_KEYS) {
      const c = slotCandidates(rows, role, OWN_SOURCE[key].doc, OWN_SOURCE[key].field);
      own[key] = c ? { value: c.value, source: c.source, document: c.document, extractionId: c.extractionId } : EMPTY;
    }
    return { details, own };
  };
  return { student: resolve("student"), mother: resolve("mother"), father: resolve("father") };
}

/** The slot rows that matter now: the latest upload and the verified record in force (may be the same row). */
export function currentParentSlots(rows: readonly ParentDocExtraction[]) {
  return IDENTITY_ROLES.flatMap((role) => identityDocTypesFor(role).map((doc) => {
    const slot = rows.filter((r) => r.person_role === role && r.document_type === doc);
    const latest = slot.find((r) => r.is_latest) ?? null;
    const verified = slot.find((r) => r.is_active_verified) ?? null;
    return { role, doc, latest, verified, needsReview: !!latest && latest.id !== verified?.id && latest.status !== "pending" && latest.status !== "failed" };
  }));
}

// ---------------------------------------------------------------------------------------------------------------
// Masking (lists, toasts, previews: never show a full identity number where it is not being edited).
// ---------------------------------------------------------------------------------------------------------------
export type SensitiveIdType = "aadhaar" | "pan" | "passport";
/**
 * aadhaar → "XXXX XXXX 9012" · pan → "XXXXXX234F" · passport → "XXXXX567". Blank → "". A value too short to keep
 * anything hidden is fully masked.
 */
export function maskSensitiveId(value: string | null | undefined, type: SensitiveIdType): string {
  const v = (value ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (!v) return "";
  const show = type === "aadhaar" ? 4 : type === "pan" ? 4 : 3;
  if (v.length <= show + 1) return "X".repeat(v.length);
  const masked = "X".repeat(v.length - show) + v.slice(-show);
  return type === "aadhaar" && v.length === 12 ? `${masked.slice(0, 4)} ${masked.slice(4, 8)} ${masked.slice(8)}` : masked;
}

// ---------------------------------------------------------------------------------------------------------------
// Review UI helpers (Document Collection chip, review drawer, Settings provenance). Pure; never log values.
// ---------------------------------------------------------------------------------------------------------------
/** The identity number each document carries (masked everywhere except while it is being edited). */
export const PARENT_DOC_ID_FIELD: Record<ParentDocType, "aadhaar_number" | "pan_number" | "passport_number"> = {
  aadhaar: "aadhaar_number", pan: "pan_number", passport: "passport_number",
};
/** Document fields / Saved Person Details keys that hold an identity number → how to mask them. */
export const SENSITIVE_FIELD_TYPE: Partial<Record<string, SensitiveIdType>> = {
  aadhaar_number: "aadhaar", pan_number: "pan", passport_number: "passport",
};
export const PARENT_DATE_FIELDS: ReadonlySet<string> = new Set(["dob", "passport_issue_date", "passport_expiry_date"]);
export const PARENT_LONG_FIELDS: ReadonlySet<string> = new Set(["address", "passport_address"]);
/** Review-drawer labels (the parent's OWN passport name is never "Name as per Student's Passport"). */
export const PARENT_REVIEW_LABEL: Record<IdentityDocFieldKey, string> = {
  ...PARENT_FIELD_LABEL,
  aadhaar_name: "Full Name", pan_name: "Full Name", passport_holder_name: "Passport Holder Name",
  passport_authority: "Issuing Authority / Place of Issue", passport_address: "Residential Address",
  passport_issue_date: "Date of Issue", passport_expiry_date: "Date of Expiry",
};
/** Review-drawer label of one person's field (050: the Student Passport's own names read as "as per Passport"). */
export function identityReviewLabel(role: IdentityRole, field: string): string {
  if (role === "student" && field === "passport_holder_name") return "Name as per Passport";
  if (role === "student" && field === "passport_address") return "Residential Address as per Passport";
  return PARENT_REVIEW_LABEL[field as IdentityDocFieldKey] ?? field;
}

/** Provenance cue text (≡ the Affidavit Generator review card). Empty = no cue. */
export const PARENT_PROVENANCE_LABEL: Record<ParentProvenance, string> = {
  ocr_verified: "Verified document", ocr_extracted: "Read from document · unreviewed", manual: "Manual", crm: "From profile", empty: "",
};

export type ParentSlotRows = { latest: ParentDocExtraction | null; verified: ParentDocExtraction | null };
/** The latest upload's read and the verified record in force for one person × document. */
export function parentSlot(rows: readonly ParentDocExtraction[], role: IdentityRole, doc: IdentityDocType): ParentSlotRows {
  const slot = rows.filter((r) => r.person_role === role && r.document_type === doc);
  return { latest: slot.find((r) => r.is_latest) ?? null, verified: slot.find((r) => r.is_active_verified) ?? null };
}

export type ParentChipState = "none" | "pending" | "extracted" | "needs_review" | "verified" | "failed";
export type ParentOcrChip = {
  state: ParentChipState;
  label: string;
  tone: "slate" | "emerald" | "amber" | "blue";
  /** Review button text (null = nothing to review yet). */
  review: "Review" | "Review changes" | "Enter details" | null;
  /** Offer Retry OCR (failed read) / Read details (a file uploaded before any read). */
  retry: "Retry OCR" | "Read details" | null;
  /** A newer upload has an unreviewed read while an older verified record is still in force. */
  replaced: boolean;
};

/** Document Collection status chip of one slot (≡ the drawer header). */
export function parentOcrChip({ latest, verified }: ParentSlotRows, hasFile = true): ParentOcrChip {
  const replaced = !!latest && !!verified && verified.id !== latest.id;
  if (!latest) {
    if (verified) return { state: "verified", label: "Verified", tone: "emerald", review: "Review", retry: null, replaced: false };
    return { state: "none", label: "", tone: "slate", review: null, retry: hasFile ? "Read details" : null, replaced: false };
  }
  switch (latest.status) {
    case "pending": return { state: "pending", label: "Extracting…", tone: "slate", review: null, retry: null, replaced };
    case "failed": return { state: "failed", label: "OCR unavailable", tone: "slate", review: "Enter details", retry: "Retry OCR", replaced };
    case "verified": return { state: "verified", label: "Verified", tone: "emerald", review: "Review", retry: null, replaced: false };
    case "needs_review": return { state: "needs_review", label: "Needs review", tone: "amber", review: replaced ? "Review changes" : "Review", retry: null, replaced };
    case "extracted": return { state: "extracted", label: "Extracted", tone: "blue", review: replaced ? "Review changes" : "Review", retry: null, replaced };
  }
}

/** The masked identity number shown beside the chip (never the full value). Empty when there is none (a marksheet has none). */
export function parentInlineId(rows: ParentSlotRows, doc: IdentityDocType): string {
  if (doc === "marksheet") return "";
  const field = PARENT_DOC_ID_FIELD[doc];
  const { latest, verified } = rows;
  const value = latest?.status === "verified" ? latest.verified_fields?.[field]
    : latest && (latest.status === "extracted" || latest.status === "needs_review") ? latest.extracted_fields?.[field]
      : verified?.verified_fields?.[field];
  return maskSensitiveId(value ?? "", doc);
}

/** Initial drawer values of the latest read: its verified values once verified, else what was read (blank = not read). */
export function parentReviewDraft(doc: IdentityDocType, latest: ParentDocExtraction | null, role?: IdentityRole): Record<string, string> {
  const source = latest?.status === "verified" ? latest.verified_fields ?? {} : latest?.status === "failed" ? {} : latest?.extracted_fields ?? {};
  return Object.fromEntries(identityDocFields(doc, role ?? latest?.person_role).map((k) => [k, text(source[k]) ?? ""]));
}

/** Quiet per-field cue of an unreviewed read: "Check this field" (medium / low confidence) or "Not detected". */
export function parentFieldCue(latest: ParentDocExtraction | null, field: string): "Check this field" | "Not detected" | null {
  if (!latest || latest.status === "verified" || latest.status === "pending" || latest.status === "failed") return null;
  if (latest.low_confidence_fields?.includes(field)) return text(latest.extracted_fields?.[field]) ? "Check this field" : "Not detected";
  if (latest.missing_fields?.includes(field)) return "Not detected";
  return null;
}

/** Client checks matching fn_parent_ocr_clean / verify_parent_doc_extraction (the database stays the authority). */
export function checkParentReview(doc: IdentityDocType, draft: Record<string, string>, today: string, role?: IdentityRole) {
  const errors: Record<string, string> = {};
  const keys = identityDocFields(doc, role);
  for (const k of keys) {
    const v = (draft[k] ?? "").replace(/\s+/g, " ").trim();
    if (!v) continue;
    const max = PARENT_LONG_FIELDS.has(k) ? 400 : k === "nationality" ? 60 : 120;
    if (/[{}<>]/.test(v)) errors[k] = "Remove { } < > characters.";
    else if (!PARENT_DATE_FIELDS.has(k) && v.length > max) errors[k] = `At most ${max} characters.`;
    else if (k === "aadhaar_number" && !/^\d{12}$/.test(v.replace(/[\s-]/g, ""))) errors[k] = "12 digits.";
    else if (k === "pan_number" && !/^[A-Z]{5}\d{4}[A-Z]$/.test(v.replace(/\s/g, "").toUpperCase())) errors[k] = "Format ABCDE1234F.";
    else if (k === "passport_number" && !/^[A-Z0-9]{5,20}$/.test(v.replace(/\s/g, "").toUpperCase())) errors[k] = "Letters and digits only (5–20).";
    else if (PARENT_DATE_FIELDS.has(k) && !realDay(v)) errors[k] = "Enter a valid date.";
    else if (k === "dob" && v > today) errors[k] = "Cannot be in the future.";
  }
  const issue = draft.passport_issue_date, expiry = draft.passport_expiry_date;
  if (doc === "passport" && issue && expiry && !errors.passport_issue_date && !errors.passport_expiry_date && expiry <= issue) {
    errors.passport_expiry_date = "Must be after the Date of Issue.";
  }
  const empty = keys.every((k) => !(draft[k] ?? "").trim());
  return { errors, empty, valid: !empty && Object.keys(errors).length === 0 };
}

/** Drawer values → saveVerifiedParentOcr payload: every field of the document, blank = null. */
export function parentVerifiedPayload(doc: IdentityDocType, draft: Record<string, string>, role?: IdentityRole): Record<string, string | null> {
  return Object.fromEntries(identityDocFields(doc, role).map((k) => [k, text(draft[k])]));
}
