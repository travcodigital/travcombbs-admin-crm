"use server";

import { revalidatePath } from "next/cache";
import { saveFlightItinerary, updateFlightItinerary, type SaveFlightItineraryInput, type UpdateFlightItineraryInput } from "@/lib/workflow-engine";

const refresh = () => { revalidatePath("/students", "layout"); revalidatePath("/visa", "layout"); };

/**
 * 046: staff verify / correct a student's current flight itinerary (flight numbers, dates, times, airports, terminal,
 * legs). Engine → update_flight_itinerary: a new version ('ocr_corrected', verified_by / verified_at) with the
 * itinerary signature recomputed, so the student moves into / out of a Departure group immediately.
 */
export async function updateStudentFlightItinerary(input: UpdateFlightItineraryInput) {
  const result = await updateFlightItinerary(input);
  if (result.ok) refresh();
  return result;
}

/** 046: save / replace a student's itinerary (engine → save_flight_itinerary). Earlier versions stay as history. */
export async function saveStudentFlightItinerary(input: SaveFlightItineraryInput) {
  const result = await saveFlightItinerary(input);
  if (result.ok) refresh();
  return result;
}
