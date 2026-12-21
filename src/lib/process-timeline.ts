import "server-only";

import { createClient } from "@/lib/supabase/server";
import { timelineSnapshotSchema } from "@/lib/workflow-engine";
import {
  buildProcessTimeline, istToday, stageDeadlineBadges, timelineOverallStatus,
  type ProcessTimeline, type StageDeadlineBadge, type TimelineSnapshot, type TimelineSummary,
} from "@/lib/process-timeline-model";

// The view model and its builder are pure (process-timeline-model.ts); this module only reads the database.
export type { ProcessTimeline, StageOneWindow, VisaDurationState } from "@/lib/process-timeline-model";

const emptySummary: TimelineSummary = {
  total: 0, applicable: 0, completed: 0, completedOnTime: 0, completedLate: 0, overdue: 0, dueToday: 0, upcoming: 0, notStarted: 0,
  awaitingInput: 0, totalDelayDays: 0, next: null,
};

async function readSnapshot(studentId: string): Promise<{ data: TimelineSnapshot | null; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_student_timeline", { p_student: studentId }, { get: true });
  if (error) return { data: null, error: error.message };
  const parsed = timelineSnapshotSchema.safeParse(data);
  if (!parsed.success) {
    console.error("[process-timeline] unexpected get_student_timeline shape", parsed.error.issues[0]);
    return { data: null, error: "The timeline could not be read. Refresh and retry." };
  }
  return { data: parsed.data as unknown as TimelineSnapshot, error: null };
}

/**
 * 048: a student's complete Process Timeline under the caller's RLS — overview counts, stage-grouped steps with live IST
 * status / delay, the Stage 1 nine-day window, active persistent reminders and the chronological audit history.
 * Everything comes from get_student_timeline (the same rows the database keeps in sync); nothing is recomputed from
 * payments or documents here.
 */
export async function loadProcessTimeline(studentId: string): Promise<ProcessTimeline> {
  const { data, error } = await readSnapshot(studentId);
  if (!data) {
    return {
      error, studentId, configured: false, layout: null, today: istToday(), summary: emptySummary, stages: [], stage1: null,
      overall: timelineOverallStatus(emptySummary), current: null, badges: {}, visaDuration: null,
      reminders: { persistent: [], active: [], all: [] }, history: [],
    };
  }
  return buildProcessTimeline(data, istToday());
}

/** 048: DMS step code → deadline badge for the Stages tab (tab-stages.tsx). Empty for workflows without a timeline. */
export async function loadStageDeadlineBadges(studentId: string): Promise<Record<string, StageDeadlineBadge>> {
  const { data } = await readSnapshot(studentId);
  return data?.configured ? stageDeadlineBadges(data.steps, istToday()) : {};
}
