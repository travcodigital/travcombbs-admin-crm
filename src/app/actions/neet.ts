"use server";

import { revalidatePath } from "next/cache";
import { saveNeetScorecard, updateNeetRecord, type SaveNeetScorecardInput, type UpdateNeetRecordInput } from "@/lib/workflow-engine";

/** 038: save a reviewed NEET scorecard upload (engine → save_neet_scorecard). */
export async function saveNeetScorecardAction(input: SaveNeetScorecardInput) {
  const result = await saveNeetScorecard(input);
  if (result.ok) revalidatePath("/students", "layout");
  return result;
}

/** 038: edit the five NEET fields (engine → update_neet_record). */
export async function updateNeetRecordAction(input: UpdateNeetRecordInput) {
  const result = await updateNeetRecord(input);
  if (result.ok) revalidatePath("/students", "layout");
  return result;
}
