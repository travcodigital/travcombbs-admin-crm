import "server-only";

/**
 * 049 + 050 + 051: reads an identity document (Student / Mother / Father × Aadhaar / PAN / own Passport, and the Student's Class
 * 12th Marksheet → the candidate's name only) uploaded to Stage 1 →
 * Document Collection, with the SAME OCR provider and access pattern as the ticket / visa / NEET readers:
 *   begin_parent_doc_extraction (user session) → download the canonical DMS file from the private bucket with the
 *   user's session (storage RLS) → Gemini strict JSON (src/lib/ocr.ts generateJson, 30 s) → normalise + sanity-check
 *   (src/lib/parent-ocr-model.ts) → record_parent_doc_extraction (the database decides the status).
 *
 * Privacy: nothing read from a document is ever logged — only the failure kind. Error codes stored on the row are
 * generic (OCR_UNAVAILABLE, OCR_TIMEOUT, …). Values never reach `students`, Saved Person Details or past affidavits.
 */
import { createClient } from "@/lib/supabase/server";
import { generateJson, OcrError } from "@/lib/ocr";
import {
  beginParentDocExtraction, recordParentDocExtraction, type BeginParentDocExtractionInput, type EngineResult,
} from "@/lib/workflow-engine";
import {
  PARENT_DOC_LABEL, identityDocFields, normaliseParentRead, type IdentityDocType, type IdentityRole, type ParentDocExtraction, type ParentOcrRead,
} from "@/lib/parent-ocr-model";
import { dayKey } from "@/lib/utils";

const BUCKET = "student-documents";
const READABLE_MIME = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

const valued = (description: string) => ({
  type: "object",
  properties: {
    value: { type: ["string", "null"], description },
    confidence: { type: "number", description: "0 to 1: how sure you are that `value` is exactly what is printed. Below 0.9 if any character is unclear. 0 when value is null." },
  },
  required: ["value", "confidence"],
  additionalProperties: false,
});

const FIELD_HELP: Record<IdentityDocType, Record<string, string>> & { student_passport: Record<string, string> } = {
  aadhaar: {
    aadhaar_name: "The card holder's full name in English exactly as printed on the Aadhaar card (not a relative's name, not the C/O / S/O / W/O line).",
    aadhaar_number: "The 12-digit Aadhaar number as printed (digits only). Null if it is masked (XXXX XXXX 1234) or if only a 16-digit VID is printed.",
    dob: "Date of birth as YYYY-MM-DD ONLY if a full date of birth is printed. Null when only a Year of Birth is printed.",
    address: "The card holder's address in English exactly as printed, ONLY if the address side is included. Otherwise null.",
  },
  pan: {
    pan_name: "The card holder's own name exactly as printed under 'Name'. NEVER the 'Father's Name' line.",
    pan_number: "The 10-character Permanent Account Number exactly as printed (5 letters, 4 digits, 1 letter).",
  },
  passport: {
    passport_holder_name: "The passport holder's full name: Given Name(s) followed by Surname, exactly as printed on the data page.",
    passport_number: "Passport number as printed on the data page (e.g. letter + 7 digits for an Indian passport).",
    nationality: "Nationality as printed (e.g. INDIAN).",
    dob: "Holder's date of birth as YYYY-MM-DD.",
    passport_issue_date: "Date of Issue as YYYY-MM-DD.",
    passport_expiry_date: "Date of Expiry as YYYY-MM-DD.",
    passport_authority: "Place of Issue / Issuing Authority exactly as printed (e.g. PANAJI).",
    passport_address: "The holder's residential address as printed on the address (last) page, ONLY if that page is included. Otherwise null. Never a parent's or spouse's name.",
  },
  // 051: the STUDENT's Class 12th marksheet / statement of marks — the candidate's name ONLY.
  marksheet: {
    marksheet_name: "The CANDIDATE's (student's) name exactly as printed in the 'Name of the Candidate' / 'Candidate's Name' / 'Name' field " +
      "— same spelling, word order, initials, full stops and spacing as printed (e.g. 'NAIK PRAGS R.' stays 'NAIK PRAGS R.'). NEVER the Father's, " +
      "Mother's or Guardian's name printed on the marksheet, never a school, board, signatory or examiner name. Null if the candidate's name is " +
      "cut off, illegible or ambiguous.",
  },
  // 050: the STUDENT's passport — front (bio / MRZ) page + the printed last page when it is included.
  student_passport: {
    passport_holder_name: "The passport holder's (student's) full name from the front data page: Given Name(s) followed by Surname, exactly as printed.",
    passport_address: "The holder's residential address exactly as printed on the last (address) page, ONLY if that page with printed text is included. " +
      "Null for a single-page scan or a last page that shows only a barcode / no printed address.",
    father_name_on_student_passport: "The 'Name of Father / Legal Guardian' exactly as printed on the last (address) page, ONLY if that page with printed text is " +
      "included. Null for a single-page scan or a barcode-only last page. Never taken from any other line.",
    mother_name_on_student_passport: "The 'Name of Mother' exactly as printed on the last (address) page, ONLY if that page with printed text is included. " +
      "Null for a single-page scan or a barcode-only last page. Never taken from any other line.",
  },
};
const helpFor = (doc: IdentityDocType, role: IdentityRole | undefined, key: string) =>
  (role === "student" && doc === "passport" ? FIELD_HELP.student_passport[key] : undefined) ?? FIELD_HELP[doc][key];

const docName = (doc: IdentityDocType) => (doc === "marksheet" ? "Class 12th (Higher Secondary) Marksheet" : PARENT_DOC_LABEL[doc]);

function schemaFor(doc: IdentityDocType, role?: IdentityRole) {
  const keys = identityDocFields(doc, role) as readonly string[];
  return {
    type: "object",
    properties: {
      is_expected_document: { type: "boolean", description: doc === "marksheet"
        ? "true only if this file is an Indian school / board marksheet or statement of marks (Class 12th / HSC preferred; Class 10th / SSC also counts)."
        : `true only if this file is an Indian ${PARENT_DOC_LABEL[doc]}.` },
      ...Object.fromEntries(keys.map((k) => [k, valued(helpFor(doc, role, k))])),
    },
    required: ["is_expected_document", ...keys],
    additionalProperties: false,
  };
}

const promptFor = (doc: IdentityDocType, role?: IdentityRole) => doc === "marksheet"
  ? `You read an Indian ${docName(doc)} for a student admissions office. Extract ONLY the candidate's (student's) own name, character for ` +
    "character exactly as printed: keep its spelling, word order, initials, full stops and spacing — it is compared with the same person's " +
    "name on other documents, so never normalise, reorder, expand initials or correct it. Marksheets also print the Father's / Mother's / " +
    "Guardian's name, the school and the board: never return any of those. If the candidate's name is missing, cut off, illegible or " +
    "ambiguous, return null with confidence 0. Never guess, infer, complete, transliterate or invent a name. Give an honest confidence between 0 and 1."
  : `You read an Indian ${PARENT_DOC_LABEL[doc]} for a student admissions office. Extract only the fields of the schema, for the CARD / ` +
  "PASSPORT HOLDER only. Use only what is visibly printed on this document. If a value is missing, cut off, illegible, masked or " +
  "ambiguous, return null with confidence 0. Never guess, infer, complete, transliterate or invent values, and never copy a value " +
  "from another person printed on the document (father, mother, spouse, guardian)" +
  (role === "student" && doc === "passport"
    ? " — except the two schema fields that explicitly ask for the father's and mother's names printed on the passport's last page. " +
      "The file may hold only the front page, or a last page with only a barcode: then every last-page field is null"
    : "") +
  ". Convert dates to YYYY-MM-DD. Give each value an honest confidence between 0 and 1.";

/** Reads one identity document. Rejects with OcrError (and a generic code) when nothing usable is read. */
export async function extractParentDocument(doc: IdentityDocType, bytes: ArrayBuffer, mimeType: string, today = dayKey(new Date()),
  role?: IdentityRole): Promise<ParentOcrRead> {
  const { raw } = await generateJson(bytes, mimeType, promptFor(doc, role), schemaFor(doc, role));
  if ((raw as { is_expected_document?: unknown } | null)?.is_expected_document === false) {
    throw new ParentOcrError(`This file does not look like a ${docName(doc)}. Check the upload, or enter the details manually.`, "WRONG_DOCUMENT");
  }
  const read = normaliseParentRead(doc, raw, today, role);
  if (!Object.values(read.fields).some(Boolean) && !Object.values(read.confidence).some((c) => c === "low")) {
    throw new ParentOcrError("No details could be read — the scan may be blurry. Enter the details manually or upload a clearer copy.", "OCR_UNREADABLE");
  }
  return read;
}

export class ParentOcrError extends Error {
  constructor(message: string, readonly code: string) { super(message); }
}
const OCR_KIND_CODE: Record<OcrError["kind"], string> = { unavailable: "OCR_UNAVAILABLE", timeout: "OCR_TIMEOUT", unreadable: "OCR_UNREADABLE", failed: "OCR_FAILED" };

export type ParentOcrRun = { extraction: ParentDocExtraction; warning: string | null };

/**
 * Reads one parent document file end to end (see the module comment). Resolves with the stored extraction — a failed
 * read is stored too (status 'failed' + warning) so staff can type the values in the review card. Errors only when the
 * extraction could not be started (wrong file / person, already verified, signed out).
 */
export async function runParentDocOcr(input: BeginParentDocExtractionInput): Promise<EngineResult<ParentOcrRun>> {
  const started = await beginParentDocExtraction(input);
  if (!started.ok) return started;
  const extraction = started.data;
  const doc = extraction.document_type;

  let outcome: { outcome: "extracted"; read: ParentOcrRead } | { outcome: "failed"; code: string; message: string };
  try {
    const supabase = await createClient();
    const { data: file } = await supabase.from("student_dms_files").select("storage_path, mime_type")
      .eq("id", extraction.dms_file_id).eq("student_id", extraction.student_id).maybeSingle();
    if (!file) throw new ParentOcrError("The uploaded file could not be found. Retry, or enter the details manually.", "FILE_UNREADABLE");
    if (!READABLE_MIME.has(file.mime_type ?? "")) throw new ParentOcrError("Only PDF, JPEG, PNG or WebP files can be read automatically. Enter the details manually.", "UNSUPPORTED_FILE");
    const { data: blob, error } = await supabase.storage.from(BUCKET).download(file.storage_path);
    if (error || !blob) throw new ParentOcrError("The uploaded file could not be opened for reading. Retry, or enter the details manually.", "FILE_UNREADABLE");
    outcome = { outcome: "extracted", read: await extractParentDocument(doc, await blob.arrayBuffer(), file.mime_type ?? "application/pdf", undefined,
      extraction.person_role) };
  } catch (cause) {
    if (cause instanceof ParentOcrError) outcome = { outcome: "failed", code: cause.code, message: cause.message };
    else if (cause instanceof OcrError) outcome = { outcome: "failed", code: OCR_KIND_CODE[cause.kind], message: cause.message };
    else {
      console.error("[parent-ocr] read failed", cause instanceof Error ? cause.name : "error");
      outcome = { outcome: "failed", code: "OCR_FAILED", message: "Reading the document failed. Retry, or enter the details manually." };
    }
  }

  const saved = await recordParentDocExtraction(outcome.outcome === "extracted"
    ? { extractionId: extraction.id, outcome: "extracted", fields: outcome.read.fields, confidence: outcome.read.confidence, errorCode: null }
    : { extractionId: extraction.id, outcome: "failed", fields: {}, confidence: {}, errorCode: outcome.code });
  if (!saved.ok) {
    // Another reader stored this file's result first (upload hook + manual retry): answer with the stored row.
    if (saved.error.code === "INVALID_STATE") {
      const supabase = await createClient();
      const { data } = await supabase.from("student_parent_doc_extractions").select("*").eq("id", extraction.id).maybeSingle();
      if (data) return { ok: true, data: { extraction: data, warning: null } };
    }
    return saved;
  }
  const warning = outcome.outcome === "failed" ? outcome.message
    : saved.data.status === "needs_review" ? "Some details need review before they are used." : null;
  return { ok: true, data: { extraction: saved.data, warning } };
}
