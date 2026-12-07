"use server";

import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import { runParentDocOcr } from "@/lib/parent-ocr";
import { verifyParentDocExtraction } from "@/lib/workflow-engine";
import type { IdentityDocType, IdentityRole } from "@/lib/parent-ocr-model";

/**
 * 049 + 050 + 051: (re)reads one identity document (Student / Mother / Father; the Student's marksheet too) (the canonical DMS file already uploaded to Stage 1 → Document
 * Collection) and stores the result for review. A failed read is stored as well, with a warning, so the details can be
 * entered by hand. Uploads start this automatically; use it for Retry and files uploaded before 049.
 * Client: call emitParentOcrChange(studentId) after it resolves.
 */
export async function triggerParentDocOcr(studentId: string, dmsFileId: string, personRole: IdentityRole, documentType: IdentityDocType) {
  await requireStaff();
  const result = await runParentDocOcr({ studentId, dmsFileId, personRole, documentType });
  if (result.ok) revalidatePath("/students", "layout");
  return result;
}

/**
 * 049: saves staff-reviewed values for the latest extraction of a parent document (every field of that document type;
 * blank = not on the document). The extraction becomes the verified record in force and retires the previous one for
 * that person × document. Activity lists changed field NAMES only. Never writes the student's CRM fields, Saved Person
 * Details or generated affidavits (earlier versions keep their own input snapshot).
 */
export async function saveVerifiedParentOcr(studentId: string, extractionId: string, verifiedFields: Record<string, string | null>) {
  await requireStaff();
  const result = await verifyParentDocExtraction({ studentId, extractionId, fields: verifiedFields });
  if (result.ok) revalidatePath("/students", "layout");
  return result;
}
