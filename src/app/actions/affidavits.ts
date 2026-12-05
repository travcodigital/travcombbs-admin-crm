"use server";

import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import {
  generateAffidavit, listAffidavitTemplates, prepareAffidavit, type GenerateAffidavitInput,
} from "@/lib/affidavits/generator";
import { saveAffidavitPersonProfile, type SaveAffidavitPersonProfileInput } from "@/lib/workflow-engine";

/** 042: the affidavit templates and whether each applies to this student's country. */
export async function listAffidavitTemplatesAction(studentId: string) {
  await requireStaff();
  return listAffidavitTemplates(studentId);
}

/**
 * 042: the template's fields pre-filled from the student's CRM data, the required fields still missing
 * (manual entry) and the optional ones, plus earlier versions of this affidavit.
 */
export async function prepareAffidavitData(studentId: string, templateSlug: string) {
  await requireStaff();
  return prepareAffidavit(studentId, templateSlug);
}

/**
 * 042: validate → fill the exact Word template → PDF (when a converter is available) → upload → record the next
 * version (+ activity). Returns the version's metadata and its preview / download endpoints.
 */
export async function generateStudentAffidavit(input: GenerateAffidavitInput) {
  await requireStaff();
  const result = await generateAffidavit(input);
  if (result.ok) revalidatePath("/students", "layout");
  return result;
}

/**
 * 044: saves one person's Saved Person Details (student / mother / father) for this student. Blank fields are saved
 * as null. Only student_name_diversion_profiles is written — never the student's CRM fields.
 */
export async function saveAffidavitPersonProfileAction(input: SaveAffidavitPersonProfileInput) {
  await requireStaff();
  const result = await saveAffidavitPersonProfile(input);
  if (result.ok) revalidatePath("/students", "layout");
  return result;
}
