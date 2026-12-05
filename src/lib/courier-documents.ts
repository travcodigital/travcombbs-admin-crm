// Plain (server + client) module: 040 — which of a student's DMS checklist items are PHYSICAL documents that travel by
// courier (originals, apostilles, notarised affidavits, authority letters, embassy / visa originals, passports, original
// invitations, residence cards), as opposed to purely digital uploads (payment receipts, scans of ID cards, e-forms,
// tickets, university e-letters).
//
// Classification order for each item (first hit wins):
//   1. its template CODE (georgia_v2 / russia_v1 templates, 031/032) — the stable cross-reference;
//   2. its snapshotted TITLE (legacy layout templates have no codes, 007–020) — exact, case/dash-insensitive;
//   3. keywords in the title, for templates added later (exclusions are checked before inclusions).
// Never hardcodes item ids. Archived and Not Applicable items are never offered (e.g. minor-only NOC for an adult).

import type { DmsFile, Item, Person } from "@/lib/dms";

export const TRACKABLE_CATEGORIES = {
  passport: "Passport",
  academic_original: "Original Academic Document",
  civil_original: "Original Civil Document",
  apostille: "Apostilled Document",
  affidavit_notarised: "Affidavit / Notarised Document",
  financial_original: "Financial Sponsor Original",
  legal_authorisation: "NOC / Authority Letter",
  visa_embassy: "Visa / Embassy Document",
  university_original: "Original University Document",
  residence_card: "Residence Card",
  custom: "Custom Document",
} as const;
export type TrackableCategory = keyof typeof TRACKABLE_CATEGORIES;

/** Trackable template codes (georgia_v2 + russia_v1). Codes not listed here are digital uploads. */
export const TRACKABLE_CODE_RULES: Record<string, TrackableCategory> = {
  STUDENT_PASSPORT: "passport",
  CLASS_10_MARKSHEET: "academic_original",
  CLASS_12_MARKSHEET: "academic_original",
  CLASS_12_LEAVING_CERTIFICATE: "academic_original",
  BIRTH_CERTIFICATE: "civil_original",
  INVITATION_LETTER: "university_original",
  FINANCIAL_SPONSOR: "financial_original",
  NAME_DIVERSION: "affidavit_notarised",
  UNDERTAKING: "affidavit_notarised",
  VISA_NOC: "legal_authorisation",
  POWER_OF_ATTORNEY: "legal_authorisation",
  LETTER_OF_AUTHORITY: "legal_authorisation",
  NOC_UNIVERSITY: "legal_authorisation",
  BIRTH_CERTIFICATE_APOSTILLE: "apostille",
  CLASS_10_MARKSHEET_APOSTILLE: "apostille",
  CLASS_12_MARKSHEET_APOSTILLE: "apostille",
  VISA_RECEIVED: "visa_embassy",
  HIV_TEST: "visa_embassy",
  TRC: "residence_card",
};

/** Codes known to be digital-only (documented so a reviewer can see every template was decided, not forgotten). */
export const DIGITAL_ONLY_CODES = [
  "ADMISSION_FEE", "ADMISSION_FEE_RECEIPT", "TEST_SCHEDULE", "APPLICATION_SUBMISSION", "DEMAND_NOTE",
  "AADHAAR_CARD", "PAN_CARD", "MOTHER_AADHAAR_CARD", "MOTHER_PAN_CARD", "FATHER_AADHAAR_CARD", "FATHER_PAN_CARD", "MOTHER_PASSPORT", "FATHER_PASSPORT",
  "FIRST_INSTALMENT_RECEIPT", "PAYMENT_PROOF", "TT_COPY_BANK_STATEMENT",
  "EQE_APPLICATION", "APPLICATION_LETTER", "EQE_DOCUMENT", "MINISTRY_DECREE", "RECTOR", "HOSTEL", "INSURANCE", "BANK_STATEMENT",
  "VISA_APPLICATION_FORM", "VISA_PAYMENT_RECEIPT", "VISA_APPLICATION", "ADMISSION_LETTER",
  "HOSTEL_RECEIPT", "SECOND_INSTALMENT_RECEIPT", "TRC_PAYMENT_RECEIPT", "PERSONAL_EXPENSES_RECEIPT", "DOCUMENTATION_PAYMENT_RECEIPT",
  "MEDICAL_CHARGE_RECEIPT", "ENDORSEMENT_LETTER", "FLIGHT_TICKET",
] as const;

const normTitle = (title: string) => title.toLowerCase().replace(/[–—-]/g, " ").replace(/['’]/g, "").replace(/\s+/g, " ").trim();

/** Legacy-layout titles (no template codes) → category. Keys are normalised titles. */
export const TRACKABLE_TITLE_RULES: Record<string, TrackableCategory> = {
  "student passport": "passport",
  "class 10th marksheet": "academic_original",
  "class 12th marksheet": "academic_original",
  "class 12th leaving certificate": "academic_original",
  "birth certificate": "civil_original",
  "invitation letter": "university_original",
  "financial sponsor": "financial_original",
  "name diversion": "affidavit_notarised",
  "affidavit": "affidavit_notarised",
  "undertaking": "affidavit_notarised",
  "noc": "legal_authorisation",
  "noc university": "legal_authorisation",
  "power of attorney": "legal_authorisation",
  "letter of authority": "legal_authorisation",
  "birth certificate apostille": "apostille",
  "class 10th marksheet apostille": "apostille",
  "class 12th marksheet apostille": "apostille",
  "visa received": "visa_embassy",
  "hiv test": "visa_embassy",
  "trc": "residence_card",
};

const DIGITAL_KEYWORDS = /\b(receipt|payment|proof|photo|photograph|screenshot|ticket|aadhaar|pan card|demand note|schedule|submission|form|tt copy|statement|insurance|hostel|e ?visa)\b/;
const KEYWORD_RULES: [RegExp, TrackableCategory][] = [
  [/\bapostill/, "apostille"],
  [/\b(affidavit|notari[sz]ed|undertaking|name diversion)\b/, "affidavit_notarised"],
  [/\b(power of attorney|letter of authority|noc|no objection)\b/, "legal_authorisation"],
  [/\bsponsor/, "financial_original"],
  [/\b(embassy|consulate|visa received|stamped visa)\b/, "visa_embassy"],
  [/\b(original|marksheet|leaving certificate|degree|transcript)\b/, "academic_original"],
  [/\binvitation\b/, "university_original"],
  [/\bbirth certificate\b/, "civil_original"],
  [/^(student )?passport$/, "passport"],
  [/\b(residence (card|permit)|trc)\b/, "residence_card"],
];

export type TrackableMatch = { category: TrackableCategory; matchedBy: "code" | "title" | "keyword" };

/** Classifies one checklist item by code → title → keywords. null = digital upload / not a courier document. */
export function classifyItem(item: Pick<Item, "title" | "is_folder" | "special_kind">, templateCode: string | null | undefined): TrackableMatch | null {
  if (item.is_folder) return null;
  if (templateCode) {
    const byCode = TRACKABLE_CODE_RULES[templateCode];
    if (byCode) return { category: byCode, matchedBy: "code" };
    if ((DIGITAL_ONLY_CODES as readonly string[]).includes(templateCode)) return null;
  }
  if (item.special_kind === "name_diversion") return { category: "affidavit_notarised", matchedBy: "code" };
  const title = normTitle(item.title);
  const byTitle = TRACKABLE_TITLE_RULES[title];
  if (byTitle) return { category: byTitle, matchedBy: "title" };
  if (DIGITAL_KEYWORDS.test(title)) return null;
  for (const [pattern, category] of KEYWORD_RULES) if (pattern.test(title)) return { category, matchedBy: "keyword" };
  return null;
}

export type TrackableFile = Pick<DmsFile, "id" | "file_name" | "mime_type" | "file_size" | "storage_path" | "file_kind" | "uploaded_at" | "version_number">;

/** Minimal parcel info for "already dispatched" hints (from student_courier_shipment_documents + shipments). */
export type DispatchRef = { student_dms_item_id: string | null; shipment_id: string; courier_name: string; tracking_number: string; status_bucket: string; dispatch_date: string | null; created_at: string };

export type TrackableDocument = {
  /** Stable key: the template code (+ `:<person>` for Name Diversion people), else `title:<normalised title>`. */
  key: string;
  dms_item_id: string;
  document_name: string;
  category: TrackableCategory;
  category_label: string;
  matched_by: TrackableMatch["matchedBy"];
  stage_number: number;
  stage_name: string;
  person: Person | null;
  status: Item["status"];
  /** The checklist item is marked apostilled, or an apostille file is on it. */
  apostilled: boolean;
  /** Current CRM files of the item (preview / download through the existing signed-URL route; never re-uploaded). */
  files: TrackableFile[];
  /** Parcels that already carried this document, newest first (a re-dispatch is a new parcel). */
  dispatches: DispatchRef[];
  is_custom: false;
};

export type ClassifyInput = {
  items: Item[];
  files: DmsFile[];
  /** template_item_id → template code (dms_item_templates.code); legacy templates map to null. */
  templateCodes?: Record<string, string | null | undefined>;
  dispatches?: DispatchRef[];
};

/**
 * Every courier-eligible document of one student, in checklist order (stage, then sort order). Name Diversion: the
 * per-person items (Child / Mother / Father) are offered; the parent only when no person is selected.
 */
export function classifyTrackableDocuments({ items, files, templateCodes = {}, dispatches = [] }: ClassifyInput): TrackableDocument[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const hasPersonChildren = new Set(items.filter((i) => i.person && !i.is_archived && i.parent_item_id).map((i) => i.parent_item_id as string));
  const codeOf = (item: Item | undefined): string | null => (item?.template_item_id ? templateCodes[item.template_item_id] ?? null : null);

  const docs: TrackableDocument[] = [];
  for (const item of items) {
    if (item.is_archived || item.is_folder || item.status === "not_applicable") continue;
    const parent = item.parent_item_id ? byId.get(item.parent_item_id) : undefined;
    // Per-person Name Diversion items have no template of their own: classify through their parent.
    const viaParent = Boolean(item.person && parent);
    const code = viaParent ? codeOf(parent) : codeOf(item);
    const match = viaParent && parent ? classifyItem(parent, code) : classifyItem(item, code);
    if (!match) continue;
    if (item.special_kind === "name_diversion" && hasPersonChildren.has(item.id)) continue;

    const itemFiles = files
      .filter((f) => f.dms_item_id === item.id && f.is_current)
      .map(({ id, file_name, mime_type, file_size, storage_path, file_kind, uploaded_at, version_number }) =>
        ({ id, file_name, mime_type, file_size, storage_path, file_kind, uploaded_at, version_number }));
    const keyBase = code ?? `title:${normTitle(viaParent && parent ? parent.title : item.title).replace(/ /g, "_")}`;
    docs.push({
      key: item.person ? `${keyBase}:${item.person.toLowerCase()}` : keyBase,
      dms_item_id: item.id,
      document_name: item.title,
      category: match.category,
      category_label: TRACKABLE_CATEGORIES[match.category],
      matched_by: match.matchedBy,
      stage_number: item.stage_number,
      stage_name: item.stage_short_name,
      person: item.person,
      status: item.status,
      apostilled: item.apostille_status === "apostille" || itemFiles.some((f) => f.file_kind === "apostille"),
      files: itemFiles,
      dispatches: dispatches.filter((d) => d.student_dms_item_id === item.id).sort((a, b) => b.created_at.localeCompare(a.created_at)),
      is_custom: false,
    });
  }
  // Checklist order: stage → root position (the item's parent, or itself) → position inside the folder.
  const rank = (d: TrackableDocument): [number, number, number] => {
    const item = byId.get(d.dms_item_id);
    const root = item?.parent_item_id ? byId.get(item.parent_item_id) : item;
    return [d.stage_number, root?.sort_order ?? 0, item?.parent_item_id ? item.sort_order : -1];
  };
  return docs.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
}
