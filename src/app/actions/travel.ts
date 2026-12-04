"use server";

import { revalidatePath } from "next/cache";
import { updateTravelDocument, type UpdateTravelDocInput } from "@/lib/workflow-engine";

/** 033: edit any field of a flight ticket / visa record (engine → update_travel_document). */
export async function updateTravelDocumentAction(input: UpdateTravelDocInput) {
  const result = await updateTravelDocument(input);
  if (result.ok) { revalidatePath("/students", "layout"); revalidatePath("/visa"); }
  return result;
}
