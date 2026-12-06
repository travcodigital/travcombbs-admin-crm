// Plain (server + client) module: Visa Management · visa-submission readiness (X/N). Pure.
//
// 047: WHAT is required comes from the student's own workflow template — dms_item_templates.required_for_visa_readiness
// (+ visa_readiness_order / visa_readiness_label), read per student through v_student_visa_requirements (layout
// configuration minus the student's university exceptions). Georgia (georgia_v2) = 9, Russia (russia_v1) = 3; a new
// country or exception is template data only. There is no document list in this file.
//
// WHETHER a requirement is met is read ONLY from the student's real DMS records: checklist items (student_dms_items)
// matched by their stable template code (never by id or title) and their current files (student_dms_files.is_current).
// A requirement counts when the student's item for that code is live (not archived, not Not Applicable) and holds at
// least one current, non-empty, non-payment original file. Each requirement counts at most once, however many
// versions or files it has.
//
// Workflow mismatch: a required code that the student's checklist does not contain (or that is archived / Not
// Applicable for them) is NEVER counted as done; it is listed in `workflowConfigWarning`. A student whose layout
// configures no requirement reads 0/0, never ready. Readiness is informational — it never submits anything or moves
// a visa stage.
import type { DmsFile, Item, VisaRequirement } from "@/lib/dms";

export const READY_FOR_VISA_LABEL = "Ready for Visa Submission";

/** One configured requirement (a v_student_visa_requirements row, any student). */
export type VisaRequirementDoc = Pick<VisaRequirement, "code" | "label" | "readiness_order">;
export type VisaDocState = "uploaded" | "missing" | "not_configured";
export type VisaReadiness = {
  uploadedCount: number;
  requiredCount: number;
  /** uploadedCount === requiredCount && requiredCount > 0. Informational only. */
  isReady: boolean;
  /** In configured order. `key` = the template code. */
  docs: { key: string; label: string; state: VisaDocState }[];
  uploadedDocs: string[];
  /** Every required document not yet uploaded (missing or not in the workflow). */
  missingDocs: string[];
  /**
   * Null when every requirement exists in the student's checklist. `missing` = required labels absent / archived /
   * Not Applicable in it; `noRequirements` = the layout configures no visa document at all.
   */
  workflowConfigWarning: { missing: string[]; noRequirements: boolean } | null;
};

export type ReadinessItem = Pick<Item, "id" | "student_id" | "template_item_id" | "step_code" | "is_archived" | "is_folder" | "status">;
export type ReadinessFile = Pick<DmsFile, "dms_item_id" | "is_current" | "file_size" | "payment_id"> & { file_kind?: DmsFile["file_kind"] };

export function resolveVisaReadiness({ requirements, items, files, templateCodes = {} }: {
  /** The student's configured requirements (v_student_visa_requirements). */
  requirements: readonly VisaRequirementDoc[];
  items: readonly ReadinessItem[];
  files: readonly ReadinessFile[];
  /** template_item_id → dms_item_templates.code. */
  templateCodes?: Readonly<Record<string, string | null | undefined>>;
}): VisaReadiness {
  const codeOf = (i: ReadinessItem) => (i.template_item_id ? templateCodes[i.template_item_id] ?? null : null) ?? i.step_code ?? null;
  const live = items.filter((i) => !i.is_archived && !i.is_folder && i.status !== "not_applicable");
  const withFile = new Set(files
    .filter((f) => f.is_current && !f.payment_id && Number(f.file_size) > 0 && (f.file_kind ?? "original") === "original")
    .map((f) => f.dms_item_id));

  const byCode = new Map<string, VisaRequirementDoc & { code: string }>();
  for (const r of [...requirements].sort((a, b) => a.readiness_order - b.readiness_order)) {
    if (r.code && !byCode.has(r.code)) byCode.set(r.code, { ...r, code: r.code });
  }
  const docs = [...byCode.values()].map((req) => {
    const mine = live.filter((i) => codeOf(i) === req.code);
    const state: VisaDocState = !mine.length ? "not_configured" : mine.some((i) => withFile.has(i.id)) ? "uploaded" : "missing";
    return { key: req.code, label: req.label, state };
  });
  const uploadedDocs = docs.filter((d) => d.state === "uploaded").map((d) => d.label);
  const unconfigured = docs.filter((d) => d.state === "not_configured").map((d) => d.label);
  const requiredCount = docs.length;
  return {
    uploadedCount: uploadedDocs.length,
    requiredCount,
    isReady: requiredCount > 0 && uploadedDocs.length === requiredCount,
    docs,
    uploadedDocs,
    missingDocs: docs.filter((d) => d.state !== "uploaded").map((d) => d.label),
    workflowConfigWarning: unconfigured.length || !requiredCount ? { missing: unconfigured, noRequirements: !requiredCount } : null,
  };
}

// ---------------------------------------------------------------- display (Visa Management counter, tooltip, side panel)

export type VisaDocsTone = "ready" | "partial" | "empty";
export type VisaDocsDisplay = {
  /** "X/N" — N is the student's own configured count (Georgia 9, Russia 3, any future layout its own). */
  counter: string;
  tone: VisaDocsTone;
  /** The subtle emerald "Ready" badge: uploadedCount === requiredCount && requiredCount > 0. */
  showReadyBadge: boolean;
  ariaLabel: string;
  /** Tooltip rows: ONLY this student's checklist, in configured order. */
  checklist: { key: string; label: string; state: VisaDocState; stateLabel: string }[];
  /** Footer note when the student's workflow is missing a configured document (or configures none). */
  warning: string | null;
};

const STATE_LABEL: Record<VisaDocState, string> = { uploaded: "uploaded", missing: "missing", not_configured: "not in this workflow" };

/** Everything the X/N cell and the side panel render, from one resolveVisaReadiness result. Pure. */
export function visaDocsDisplay(r: VisaReadiness): VisaDocsDisplay {
  const tone: VisaDocsTone = r.isReady ? "ready" : r.uploadedCount === 0 ? "empty" : "partial";
  const w = r.workflowConfigWarning;
  return {
    counter: `${r.uploadedCount}/${r.requiredCount}`,
    tone,
    showReadyBadge: r.isReady,
    ariaLabel: w?.noRequirements ? "No visa documents configured for this workflow"
      : `${r.uploadedCount} of ${r.requiredCount} visa documents uploaded${r.isReady ? ` · ${READY_FOR_VISA_LABEL}` : ""}${w ? ` · ${w.missing.length} not in this workflow` : ""}`,
    checklist: r.docs.map((d) => ({ ...d, stateLabel: STATE_LABEL[d.state] })),
    warning: !w ? null : w.noRequirements ? "No visa documents are configured for this student's workflow."
      : `Not in this student's workflow: ${w.missing.join(", ")}. Review the workflow configuration.`,
  };
}

/**
 * Visa documents still pending for the Pending-docs filter and the side panel — the SAME checklist as the X/N counter
 * (a Russian student can only ever list Admission Letter / Invitation Letter / HIV Report).
 */
export const pendingVisaDocs = (r: VisaReadiness): string[] => r.missingDocs;
