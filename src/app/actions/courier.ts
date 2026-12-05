"use server";

import { revalidatePath } from "next/cache";
import { createShipmentAndRegister, refreshShipment } from "@/lib/courier/service";
import {
  logManualCourierUpdate,
  type AddManualCourierUpdateInput, type CreateCourierShipmentInput,
} from "@/lib/workflow-engine";

/**
 * 040: log a parcel (1..N documents) — engine → create_courier_shipment (activity logged), then registration with the
 * active free provider (Ship24 → 17TRACK). Without a key the parcel is saved and tracked manually (`tracking.mode`).
 */
export async function createCourierShipment(input: CreateCourierShipmentInput) {
  const result = await createShipmentAndRegister(input);
  if (result.ok) revalidatePath("/students", "layout");
  return result;
}

/**
 * 040/041: refresh live scans (60 s cooldown, 15 s while waiting for the first scan; reads the existing tracker — an
 * empty tracker registered without courier hints is replaced once, see Ship24Provider.refresh; delivered = not polled).
 */
export async function refreshCourierShipment(shipmentId: string) {
  const result = await refreshShipment(shipmentId);
  // A failed sync still stamps last_sync_error on the parcel, so the page is refreshed either way (except cooldown).
  if (result.ok || result.error.code !== "COOLDOWN") revalidatePath("/students", "layout");
  return result;
}

/** 040: honest manual milestone (source 'manual'), e.g. a local courier or no free API quota left. */
export async function addManualCourierUpdate(input: AddManualCourierUpdateInput) {
  const result = await logManualCourierUpdate(input);
  if (result.ok) revalidatePath("/students", "layout");
  return result;
}
