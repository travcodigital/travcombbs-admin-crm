/**
 * 055 Activity Logs (pure; safe in Server Components, Client Components, Route Handlers and unit tests).
 * Rows are written only by database triggers (fn_activity_log_project and friends in 055) and read only through
 * get_system_activity_feed, which refuses everyone but the Owners. ACTIVITY_ACTIONS must list every action 055 can
 * write; supabase/tests/workflow.test.mjs checks that it does.
 */
import { z } from "zod";
import { istDayBounds } from "@/lib/auth-model";
import { formatDateIN, formatDateTimeIN, formatTimeIST } from "@/lib/utils";
import type { SystemActivityLogRow } from "@/types/database";

export const ACTIVITY_CATEGORIES = ["student", "user", "payment", "document", "workflow", "auth", "settings"] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];
/** `auth` is reserved: nothing writes it yet, so it has no quick filter. */
export const ACTIVITY_CATEGORY_LABEL: Record<ActivityCategory, string> = {
  student: "Students", user: "Users", payment: "Payments", document: "Documents", workflow: "Workflow", auth: "Sign-in", settings: "Settings",
};

export type ActivityTone = "green" | "red" | "amber" | "blue" | "slate";
type ActionInfo = { label: string; category: ActivityCategory; tone: ActivityTone };
export const ACTIVITY_ACTIONS = {
  "student.created": { label: "Student Added", category: "student", tone: "green" },
  "student.updated": { label: "Student Edited", category: "student", tone: "blue" },
  "student.deleted": { label: "Student Deleted", category: "student", tone: "red" },
  "student.status_changed": { label: "Status Changed", category: "student", tone: "amber" },
  "student.reassigned": { label: "Student Reassigned", category: "student", tone: "blue" },
  "student.partner_linked": { label: "Partner Link Changed", category: "student", tone: "blue" },
  "student.restored": { label: "Student Restored", category: "student", tone: "green" },
  "user.created": { label: "User Added", category: "user", tone: "green" },
  "user.updated": { label: "User Edited", category: "user", tone: "blue" },
  "user.reactivated": { label: "User Reactivated", category: "user", tone: "green" },
  "user.password_reset": { label: "Password Reset", category: "user", tone: "amber" },
  "user.removed": { label: "User Removed", category: "user", tone: "red" },
  "payment.logged": { label: "Payment Logged", category: "payment", tone: "green" },
  "payment.combined_logged": { label: "Combined Payment Logged", category: "payment", tone: "green" },
  "payment.edited": { label: "Payment Edited", category: "payment", tone: "blue" },
  "payment.verified": { label: "Payment Confirmed", category: "payment", tone: "green" },
  "payment.rejected": { label: "Payment Rejected", category: "payment", tone: "red" },
  "payment.deleted": { label: "Payment Deleted", category: "payment", tone: "red" },
  "refund.recorded": { label: "Refund Recorded", category: "payment", tone: "amber" },
  "fee.updated": { label: "Fee Updated", category: "payment", tone: "blue" },
  "document.uploaded": { label: "Document Uploaded", category: "document", tone: "green" },
  "document.replaced": { label: "Document Replaced", category: "document", tone: "blue" },
  "document.deleted": { label: "Document Removed", category: "document", tone: "red" },
  "document.details_updated": { label: "Document Details Edited", category: "document", tone: "blue" },
  "document.requested": { label: "Document Requested", category: "document", tone: "amber" },
  "document.approved": { label: "Document Approved", category: "document", tone: "green" },
  "document.rejected": { label: "Document Rejected", category: "document", tone: "red" },
  "document.ocr_verified": { label: "Document Details Verified", category: "document", tone: "green" },
  "neet.record_updated": { label: "NEET Record Edited", category: "document", tone: "blue" },
  "neet.credentials_created": { label: "NEET Login Saved", category: "document", tone: "green" },
  "neet.credentials_updated": { label: "NEET Login Changed", category: "document", tone: "blue" },
  "affidavit.generated": { label: "Affidavit Generated", category: "document", tone: "green" },
  "affidavit.details_saved": { label: "Affidavit Details Saved", category: "document", tone: "blue" },
  "courier.shipment_created": { label: "Courier Dispatched", category: "document", tone: "green" },
  "courier.manual_update": { label: "Courier Updated", category: "document", tone: "blue" },
  "student.activated": { label: "Enrollment Activated", category: "workflow", tone: "green" },
  "student.completed": { label: "Workflow Completed", category: "workflow", tone: "green" },
  "step.completed": { label: "Step Completed", category: "workflow", tone: "green" },
  "step.reopened": { label: "Step Reopened", category: "workflow", tone: "amber" },
  "step.not_applicable": { label: "Step Not Applicable", category: "workflow", tone: "slate" },
  "stage.completed": { label: "Stage Completed", category: "workflow", tone: "green" },
  "interview.scheduled": { label: "Interview Scheduled", category: "workflow", tone: "blue" },
  "interview.rescheduled": { label: "Interview Rescheduled", category: "workflow", tone: "amber" },
  "interview.completed": { label: "Interview Completed", category: "workflow", tone: "green" },
  "interview.no_show": { label: "Interview No-show", category: "workflow", tone: "red" },
  "interview.cancelled": { label: "Interview Cancelled", category: "workflow", tone: "red" },
  "test_schedule.updated": { label: "Test Schedule Updated", category: "workflow", tone: "blue" },
  "timeline.visa_duration_set": { label: "Visa Duration Set", category: "workflow", tone: "blue" },
  "departure.itinerary_saved": { label: "Itinerary Saved", category: "workflow", tone: "green" },
  "departure.itinerary_corrected": { label: "Itinerary Corrected", category: "workflow", tone: "blue" },
  "settings.exchange_rate_updated": { label: "Exchange Rate Changed", category: "settings", tone: "blue" },
} as const satisfies Record<string, ActionInfo>;
export type ActivityAction = keyof typeof ACTIVITY_ACTIONS;

const isKnownAction = (action: string): action is ActivityAction => Object.hasOwn(ACTIVITY_ACTIONS, action);
const sentence = (v: string) => { const s = v.replace(/[._]+/g, " ").trim(); return s.charAt(0).toUpperCase() + s.slice(1); };

/** Label + tone for a badge. An action newer than this build still reads as words. */
export const activityActionLabel = (action: string) => (isKnownAction(action) ? ACTIVITY_ACTIONS[action].label : sentence(action));
export const activityActionTone = (action: string): ActivityTone => (isKnownAction(action) ? ACTIVITY_ACTIONS[action].tone : "slate");
/** The Action filter's options, narrowed to the chosen category. */
export const activityActionOptions = (category?: ActivityCategory) =>
  (Object.keys(ACTIVITY_ACTIONS) as ActivityAction[])
    .filter((a) => !category || ACTIVITY_ACTIONS[a].category === category)
    .map((value) => ({ value, label: ACTIVITY_ACTIONS[value].label }));

/** "22/12/2026, 03:04 PM IST" */
export const formatActivityTime = (iso: string) => `${formatDateIN(iso)}, ${formatTimeIST(iso)}`;
/** metadata.changed_fields as words: ["full_name"] → "Full name". */
export const activityChangedFields = (metadata: Record<string, unknown>) =>
  Array.isArray(metadata.changed_fields) ? metadata.changed_fields.filter((f): f is string => typeof f === "string").map(sentence).join(", ") : "";

// ---------------------------------------------------------------- One entry in full (detail pop-up)
type Meta = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Metadata keys in display order. Internal ids and codes are never listed. */
const DETAIL_LABEL: Record<string, string> = {
  trv_id: "TRV ID", country: "Country", university: "University", target_email: "User email", target_role: "User role",
  fee: "Fee", categories: "Fees", payments: "Payments", previous_amount: "Previous amount", amount: "Amount", amount_usd: "Amount (USD)", amount_inr: "Amount (INR)",
  discount_inr: "Discount", payment_type: "Payment type", method: "Method", refund_date: "Refund date",
  document: "Document", affidavit: "Affidavit", version: "Version", person: "Person", courier: "Courier", documents: "Documents",
  stage: "Stage", stage_number: "Stage number", step: "Step", kind: "Interview", from: "From", to: "To", assigned_to: "Assigned to",
  previous_at: "Previously", scheduled_at: "Scheduled for", changed_fields: "Fields changed",
};
const HIDDEN = new Set(["currency", "step_code", "template", "backfilled"]);
/** Free text (names, titles) keeps its spelling; these hold codes such as "bank_transfer". */
const CODED = new Set(["target_role", "categories", "payment_type", "method", "kind", "person"]);

const moneyText = (amount: unknown, currency: unknown) => {
  const n = typeof amount === "number" || (typeof amount === "string" && amount.trim() !== "") ? Number(amount) : NaN;
  if (!Number.isFinite(n)) return "";
  const text = n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  return currency === "INR" ? `₹${text}` : currency === "USD" ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : [currency, text].filter((p) => typeof p === "string" && p).join(" ");
};
const plainText = (key: string, value: unknown): string => {
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value !== "string" || UUID.test(value)) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDateIN(value);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return `${formatDateTimeIN(value)} IST`;
  return CODED.has(key) || /^[a-z]+(_[a-z0-9]+)*$/.test(value) ? sentence(value) : value;
};
const detailText = (key: string, value: unknown, meta: Meta): string => {
  if (key === "amount" || key === "previous_amount") return moneyText(value, meta.currency);
  if (key === "amount_inr" || key === "discount_inr") return moneyText(value, "INR");
  if (key === "amount_usd") return moneyText(value, "USD");
  if (key === "changed_fields") return activityChangedFields(meta);
  if (key === "payments") return Array.isArray(value)
    ? value.map((p: Meta) => [plainText("categories", p?.category), moneyText(p?.amount, p?.currency)].filter(Boolean).join(" ")).filter(Boolean).join(", ") : "";
  if (Array.isArray(value)) return value.map((v) => plainText(key, v)).filter(Boolean).join(", ");
  return plainText(key, value);
};

/**
 * The entry's metadata as label / value rows for the detail pop-up. Ids are never shown: known id keys are not listed,
 * and an unlisted key is shown only when it is not an id and its value is not a UUID.
 */
export function activityDetails(row: Pick<SystemActivityLogRow, "metadata">): { key: string; label: string; value: string }[] {
  const meta: Meta = row.metadata ?? {};
  const extra = Object.keys(meta).filter((k) => !Object.hasOwn(DETAIL_LABEL, k) && !HIDDEN.has(k) && !/(^|_)ids?$/.test(k));
  const rows = [...Object.keys(DETAIL_LABEL).filter((k) => Object.hasOwn(meta, k)), ...extra]
    .map((key) => ({ key, label: DETAIL_LABEL[key] ?? sentence(key), value: detailText(key, meta[key], meta) }))
    .filter((r) => r.value !== "");
  if (meta.backfilled === true) rows.push({ key: "backfilled", label: "Source", value: "Copied from the earlier Deleted Students Log" });
  return rows;
}

/** The student an entry is about, or null (user / settings entries, deletions). */
export function activityStudentId(row: Pick<SystemActivityLogRow, "action" | "metadata">): string | null {
  const id = row.metadata?.student_id;
  return row.action !== "student.deleted" && typeof id === "string" && UUID.test(id) ? id : null;
}

// ---------------------------------------------------------------- Filters
/** Quick-filter pills, in order. Each one is a whole category or a single action; `counts` come from loadActivityLogs. */
export const ACTIVITY_COUNTED_ACTIONS = ["student.created", "student.deleted"] as const satisfies readonly ActivityAction[];
export type ActivityCountedAction = (typeof ACTIVITY_COUNTED_ACTIONS)[number];
export type ActivityPill = { key: string; label: string; tone?: ActivityTone; category?: ActivityCategory; action?: ActivityCountedAction };
export const ACTIVITY_PILLS: readonly ActivityPill[] = [
  { key: "all", label: "All" },
  { key: "student.created", label: "Student Added", tone: "green", action: "student.created" },
  { key: "student.deleted", label: "Student Deleted", tone: "red", action: "student.deleted" },
  { key: "student", label: "All Student Changes", tone: "blue", category: "student" },
  { key: "user", label: "User Management", tone: "amber", category: "user" },
  { key: "payment", label: "Payments", tone: "green", category: "payment" },
  { key: "document", label: "Documents", tone: "blue", category: "document" },
  { key: "workflow", label: "Workflow", tone: "slate", category: "workflow" },
  { key: "settings", label: "Settings", tone: "slate", category: "settings" },
];
/** The pill that matches the filters; null when they hold an action without a pill of its own (only from a typed URL). */
export const activeActivityPill = (f: Pick<ActivityFilters, "category" | "action">): string | null =>
  f.action ? (ACTIVITY_PILLS.find((p) => p.action === f.action)?.key ?? null) : (f.category ?? "all");

const isoDay = z.iso.date("Use YYYY-MM-DD.");
const actionNames = Object.keys(ACTIVITY_ACTIONS) as [ActivityAction, ...ActivityAction[]];
export const activityFiltersSchema = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  category: z.enum(ACTIVITY_CATEGORIES).optional(),
  action: z.enum(actionNames).optional(),
  actor: z.uuid().optional(),
  from: isoDay.optional(),
  to: isoDay.optional(),
});
export type ActivityFilters = z.infer<typeof activityFiltersSchema>;

/** URL values → filters. An invalid or empty value is ignored rather than failing the page. */
export function parseActivityFilters(raw: Record<string, unknown>): ActivityFilters {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(activityFiltersSchema.shape) as (keyof ActivityFilters)[]) {
    if (raw[key] === undefined || raw[key] === "") continue;
    const one = activityFiltersSchema.shape[key].safeParse(raw[key]);
    if (one.success) out[key] = one.data;
  }
  return out as ActivityFilters;
}

export const ACTIVITY_PAGE_SIZE = 25;
/** get_system_activity_feed arguments. From / To are IST calendar days, both inclusive. */
export function activityFeedArgs(filters: ActivityFilters, page = 1, pageSize = ACTIVITY_PAGE_SIZE) {
  const { gte, lt } = istDayBounds(filters.from, filters.to);
  return {
    p_category: filters.category ?? null, p_action: filters.action ?? null, p_actor: filters.actor ?? null,
    p_from: gte ?? null, p_until: lt ?? null, p_search: filters.q ?? null, p_limit: pageSize, p_offset: (page - 1) * pageSize,
  };
}
