"use server";

import { revalidatePath } from "next/cache";
import {
  acknowledgeTimelineReminder as acknowledgeReminder, setVisaProcessingDays, type EngineResult,
} from "@/lib/workflow-engine";
import type { TimelineReminder, TimelineSnapshot, VisaProcessingDays } from "@/lib/process-timeline-model";

const refresh = () => { revalidatePath("/students", "layout"); revalidatePath("/visa", "layout"); };

/**
 * 048: marks a Process Timeline reminder Done (e.g. the Ministry Decree → Bank Statement pop-up). Stores
 * acknowledged_at / acknowledged_by and logs reminder_acknowledged; the unique guard means it never re-triggers.
 * Callers emit `emitCrmChange({ studentId, tables: TIMELINE_TABLES, refreshed: true })`.
 */
export async function acknowledgeTimelineReminder(studentId: string, reminderId: string): Promise<EngineResult<TimelineReminder>> {
  const result = await acknowledgeReminder({ studentId, reminderId });
  if (result.ok) refresh();
  return result;
}

/**
 * 048: saves the Visa Duration (10 | 15 | 30 days) on the student's Visa Application and (re)calculates the Visa
 * Received deadline and everything downstream (visa_duration_selected + deadline_calculated / deadline_recalculated).
 * Returns the updated timeline snapshot.
 */
export async function setVisaApplicationDuration(studentId: string, durationDays: VisaProcessingDays): Promise<EngineResult<TimelineSnapshot>> {
  const result = await setVisaProcessingDays({ studentId, days: durationDays });
  if (result.ok) refresh();
  return result;
}
