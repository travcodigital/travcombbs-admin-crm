/**
 * 055 Activity Logs (pure; safe in Server Components, Client Components, Route Handlers and unit tests).
 * Rows are written only by database triggers (fn_activity_log_project and friends in 055) and read only through
 * get_system_activity_feed, which refuses everyone but the Owner. ACTIVITY_ACTIONS must list every action 055 can
 * write; supabase/tests/workflow.test.mjs checks that it does.
 */
import { z } from "zod";
import { istDayBounds } from "@/lib/auth-model";
import { formatDateIN, formatTimeIST } from "@/lib/utils";

export const ACTIVITY_CATEGORIES = ["student", "user", "payment", "document", "workflow", "auth", "settings"] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];
/** `auth` is reserved: nothing writes it yet, so screens can hide a category whose count is zero. */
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

// ---------------------------------------------------------------- Filters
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

export const ACTIVITY_PAGE_SIZE = 50;
/** get_system_activity_feed arguments. From / To are IST calendar days, both inclusive. */
export function activityFeedArgs(filters: ActivityFilters, page = 1, pageSize = ACTIVITY_PAGE_SIZE) {
  const { gte, lt } = istDayBounds(filters.from, filters.to);
  return {
    p_category: filters.category ?? null, p_action: filters.action ?? null, p_actor: filters.actor ?? null,
    p_from: gte ?? null, p_until: lt ?? null, p_search: filters.q ?? null, p_limit: pageSize, p_offset: (page - 1) * pageSize,
  };
}
