"use server";

import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import {
  revealNeetPassword, saveNeetCredentials, saveNeetScorecard, updateNeetRecord,
  type SaveNeetCredentialsInput, type SaveNeetScorecardInput, type UpdateNeetRecordInput,
} from "@/lib/workflow-engine";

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

/** 039: save / update the NEET credentials (engine → save_neet_credentials). Returns the safe fields only, never the password. */
export async function saveNeetCredentialsAction(input: SaveNeetCredentialsInput) {
  const result = await saveNeetCredentials(input);
  if (result.ok) revalidatePath("/students", "layout");
  return result;
}

/**
 * 039: decrypt the saved NEET password for the signed-in staff member (audited as 'password_revealed').
 * The plaintext goes only to the caller's local state; it is never cached, revalidated or logged.
 */
export async function revealNeetCredentialPassword(studentId: string) {
  const staff = await requireStaff();
  return revealNeetPassword(studentId, staff.id);
}
