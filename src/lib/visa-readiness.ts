// Plain (server + client) module: Visa Management · 9-document readiness counter (0/9 – 9/9). Pure.
//
// Reads ONLY the student's real DMS records: checklist items (student_dms_items) matched by their stable template code
// (031/032; never by id or title) and their current files (student_dms_files.is_current). A slot counts when the
// student's item for that code is live (not archived, not Not Applicable) and holds at least one current, non-empty,
// non-payment file. Each slot counts at most once, however many versions or files it has.
//
// Workflow mismatch: a code that the student's snapshotted checklist does not contain (or that is archived / Not
// Applicable for them) is NEVER counted as done; it is listed in `workflowConfigWarning` so staff can review the
// layout. 9/9 is informational ("Ready for Visa Submission") — it never submits anything or moves a visa stage.
import type { DmsFile, Item } from "@/lib/dms";

export type VisaReadinessKey =
  | "student_passport" | "leaving_certificate" | "eqe" | "ministry_decree" | "rector_decree"
  | "invitation_letter" | "insurance" | "hostel" | "bank_statement";

/**
 * The nine visa documents → template codes. Verified against 031 (georgia_v2) and 032 (russia_v1):
 * georgia_v2 has all nine; russia_v1 has STUDENT_PASSPORT, CLASS_12_LEAVING_CERTIFICATE and INVITATION_LETTER only.
 * EQE = EQE_DOCUMENT (applies to every Georgia university, 032 — EQE_APPLICATION is a separate, excludable step).
 */
export const VISA_READINESS_DOCS: readonly { key: VisaReadinessKey; label: string; codes: readonly string[] }[] = [
  { key: "student_passport", label: "Student Passport", codes: ["STUDENT_PASSPORT"] },
  { key: "leaving_certificate", label: "12th Leaving Certificate", codes: ["CLASS_12_LEAVING_CERTIFICATE"] },
  { key: "eqe", label: "EQE", codes: ["EQE_DOCUMENT"] },
  { key: "ministry_decree", label: "Ministry Decree", codes: ["MINISTRY_DECREE"] },
  { key: "rector_decree", label: "Rector Decree", codes: ["RECTOR"] },
  { key: "invitation_letter", label: "Invitation Letter", codes: ["INVITATION_LETTER"] },
  { key: "insurance", label: "Insurance", codes: ["INSURANCE"] },
  { key: "hostel", label: "Hostel", codes: ["HOSTEL"] },
  { key: "bank_statement", label: "Bank Statement", codes: ["BANK_STATEMENT"] },
];
export const VISA_READINESS_TOTAL = VISA_READINESS_DOCS.length;
export const VISA_READINESS_CODES = [...new Set(VISA_READINESS_DOCS.flatMap((d) => d.codes))];
export const READY_FOR_VISA_LABEL = "Ready for Visa Submission";

export type VisaDocState = "uploaded" | "missing" | "not_configured";
export type VisaReadiness = {
  count: number;
  total: number;
  /** count === total. Informational only. */
  ready: boolean;
  docs: { key: VisaReadinessKey; label: string; state: VisaDocState }[];
  /** Null when all nine documents exist in the student's checklist; else the labels that do not. */
  workflowConfigWarning: { missing: string[] } | null;
};

export type ReadinessItem = Pick<Item, "id" | "student_id" | "template_item_id" | "step_code" | "is_archived" | "is_folder" | "status">;
export type ReadinessFile = Pick<DmsFile, "dms_item_id" | "is_current" | "file_size" | "payment_id">;

export function resolveVisaReadiness({ items, files, templateCodes = {} }: {
  items: readonly ReadinessItem[];
  files: readonly ReadinessFile[];
  /** template_item_id → dms_item_templates.code. */
  templateCodes?: Readonly<Record<string, string | null | undefined>>;
}): VisaReadiness {
  const codeOf = (i: ReadinessItem) => (i.template_item_id ? templateCodes[i.template_item_id] ?? null : null) ?? i.step_code ?? null;
  const live = items.filter((i) => !i.is_archived && !i.is_folder && i.status !== "not_applicable");
  const withFile = new Set(files.filter((f) => f.is_current && !f.payment_id && Number(f.file_size) > 0).map((f) => f.dms_item_id));

  const docs = VISA_READINESS_DOCS.map((doc) => {
    const mine = live.filter((i) => { const c = codeOf(i); return c !== null && doc.codes.includes(c); });
    const state: VisaDocState = !mine.length ? "not_configured" : mine.some((i) => withFile.has(i.id)) ? "uploaded" : "missing";
    return { key: doc.key, label: doc.label, state };
  });
  const count = docs.filter((d) => d.state === "uploaded").length;
  const unconfigured = docs.filter((d) => d.state === "not_configured").map((d) => d.label);
  return { count, total: VISA_READINESS_TOTAL, ready: count === VISA_READINESS_TOTAL, docs,
    workflowConfigWarning: unconfigured.length ? { missing: unconfigured } : null };
}
