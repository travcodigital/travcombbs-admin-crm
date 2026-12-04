// Plain (server + client) module: 038 NEET scorecard records — types, field definitions and value normalisers.

export const NEET_FIELD_KEYS = ["candidate_number", "application_number", "total_marks_obtained", "all_india_rank", "category"] as const;
export type NeetFieldKey = (typeof NEET_FIELD_KEYS)[number];
export type NeetFields = { [K in NeetFieldKey]: string | null };
/** OCR confidence per field (0–1), null when the field was not read. */
export type NeetConfidence = Partial<Record<NeetFieldKey, number | null>>;

export const NEET_FIELDS: { key: NeetFieldKey; label: string; short: string; placeholder: string; mono?: boolean }[] = [
  { key: "candidate_number", label: "Candidate Number", short: "Candidate No.", placeholder: "Roll / candidate number", mono: true },
  { key: "application_number", label: "Application Number", short: "Application No.", placeholder: "e.g. 240411234567", mono: true },
  { key: "total_marks_obtained", label: "Total Marks Obtained", short: "Total Marks", placeholder: "e.g. 540 or 540 / 720", mono: true },
  { key: "all_india_rank", label: "All India NEET Rank", short: "All India Rank", placeholder: "e.g. 125430", mono: true },
  { key: "category", label: "Category", short: "Category", placeholder: "General · OBC-NCL · SC · ST · EWS" },
];

/** Suggestions for the Category field (free text is still accepted: the value printed on the scorecard wins). */
export const NEET_CATEGORIES = ["General", "UR", "OBC-NCL", "SC", "ST", "EWS", "General-EWS", "General-PwD", "OBC-NCL-PwD", "SC-PwD", "ST-PwD", "EWS-PwD"] as const;

/** A field below this OCR confidence (or not read at all) is flagged "Needs review". */
export const NEET_REVIEW_THRESHOLD = 0.85;

export type NeetRecord = NeetFields & {
  id: string; student_id: string; storage_path: string; file_name: string; mime_type: string; file_size: number | null;
  ocr_confidence: NeetConfidence; needs_review: boolean; uploaded_by: string | null; updated_by: string | null;
  created_at: string; updated_at: string;
};
export type NeetRecordRow = NeetRecord & { ocr_raw_json: unknown };

export type NeetHistoryAction = "uploaded" | "replaced" | "edited";
export type NeetHistoryEntry = NeetFields & {
  id: string; student_id: string; record_id: string | null; action: NeetHistoryAction; changed_fields: NeetFieldKey[];
  storage_path: string | null; file_name: string | null; mime_type: string | null; file_size: number | null;
  previous_storage_path: string | null; previous_file_name: string | null; previous_mime_type: string | null; previous_file_size: number | null;
  actor_id: string | null; created_at: string;
};

export const NEET_FIELD_MAX = 60;

const CATEGORY_ALIASES: Record<string, string> = {
  general: "General", gen: "General", ur: "UR", unreserved: "UR", "general (ur)": "General", "general/ur": "General",
  obc: "OBC-NCL", "obc-ncl": "OBC-NCL", "obc ncl": "OBC-NCL", "obc (ncl)": "OBC-NCL", "obc-(ncl)": "OBC-NCL",
  sc: "SC", st: "ST", ews: "EWS", "gen-ews": "General-EWS", "general-ews": "General-EWS", "general ews": "General-EWS",
};

const squash = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/**
 * Cleans one OCR / typed value. Never invents anything: a value that does not have the expected shape
 * becomes null (and is then flagged for review) instead of being "corrected".
 */
export function cleanNeetValue(key: NeetFieldKey, value: unknown): string | null {
  const v = squash(value);
  if (!v || v.length > NEET_FIELD_MAX) return null;
  switch (key) {
    case "candidate_number":
    case "application_number": {
      const compact = v.replace(/[\s-]/g, "").toUpperCase();
      return /^[A-Z0-9]{4,20}$/.test(compact) ? compact : null;
    }
    case "total_marks_obtained": {
      // "540", "540 / 720", "540/720", "540 out of 720" → "540" | "540 / 720"; anything else is not a mark.
      const m = /^(-?\d{1,3}(?:\.\d+)?)(?:\s*(?:\/|out of)\s*(\d{3}))?$/i.exec(v);
      return m ? (m[2] ? `${m[1]} / ${m[2]}` : m[1]) : null;
    }
    case "all_india_rank": {
      const digits = v.replace(/^(air|rank)\s*[:\-]?\s*/i, "").replace(/[,\s]/g, "");
      return /^\d{1,8}$/.test(digits) ? String(Number(digits)) : null;
    }
    case "category":
      return CATEGORY_ALIASES[v.toLowerCase()] ?? v;
  }
}

/** Field names that need a human look: blank, or read with low confidence. */
export function neetReviewFields(fields: Partial<NeetFields>, confidence: NeetConfidence | null | undefined): NeetFieldKey[] {
  return NEET_FIELD_KEYS.filter((k) => !fields[k] || (confidence?.[k] ?? 1) < NEET_REVIEW_THRESHOLD);
}

export const NEET_ACTION_LABEL: Record<NeetHistoryAction, string> = {
  uploaded: "Scorecard uploaded",
  replaced: "Scorecard replaced",
  edited: "Details edited",
};
