import "server-only";

import {
  beginCourierRefresh, createCourierShipmentRecord, recordCourierSync,
  type CreateCourierShipmentInput, type EngineResult,
} from "@/lib/workflow-engine";
import type { CourierShipmentWithDetails, ProviderErrorCode, TrackingProviderId } from "./model";
import { createCourierRegistry, type CourierRegistry } from "./registry";

/**
 * 040 orchestration: database writes through the workflow engine (user-scoped RPCs), provider calls through the
 * registry (Ship24 → 17TRACK → not configured). Never fabricates tracking data; a provider failure never erases history.
 */
export type TrackingState =
  | { mode: "live"; provider: TrackingProviderId; insertedEvents: number }
  | { mode: "manual"; code: "PROVIDER_NOT_CONFIGURED"; message: string }
  | { mode: "error"; code: ProviderErrorCode; message: string };

export type CreateShipmentOutcome = { shipment: CourierShipmentWithDetails; tracking: TrackingState };

/** Saves the parcel, then registers it with the first free provider that has quota. The parcel is kept either way. */
export async function createShipmentAndRegister(
  input: CreateCourierShipmentInput, registry: CourierRegistry = createCourierRegistry(),
): Promise<EngineResult<CreateShipmentOutcome>> {
  const created = await createCourierShipmentRecord(input);
  if (!created.ok) return created;
  const shipment = created.data;

  const outcome = await registry.register(shipment);
  if (!outcome.ok && outcome.code === "PROVIDER_NOT_CONFIGURED") {
    return { ok: true, data: { shipment, tracking: { mode: "manual", code: outcome.code, message: outcome.message } } };
  }
  const synced = await recordCourierSync(shipment.id, outcome);
  const latest = synced.ok ? synced.data.shipment : shipment;
  const tracking: TrackingState = outcome.ok
    ? { mode: "live", provider: outcome.provider, insertedEvents: synced.ok ? synced.data.insertedEvents : 0 }
    : { mode: "error", code: outcome.code, message: outcome.message };
  return { ok: true, data: { shipment: latest, tracking } };
}

export type RefreshOutcome = { shipment: CourierShipmentWithDetails; skipped: "tracking_complete" | null; insertedEvents: number };

/**
 * Manual refresh: 60 s cooldown (DB) → read the existing tracker (no new credit) or register a manual parcel →
 * record. Delivered parcels are not polled. Errors are returned after being stamped on the parcel (history kept).
 */
export async function refreshShipment(
  shipmentId: string, registry: CourierRegistry = createCourierRegistry(),
): Promise<EngineResult<RefreshOutcome>> {
  const begun = await beginCourierRefresh(shipmentId);
  if (!begun.ok) return begun;
  if (!begun.data.proceed) return { ok: true, data: { shipment: begun.data.shipment, skipped: "tracking_complete", insertedEvents: 0 } };

  const outcome = await registry.refresh(begun.data.shipment);
  if (!outcome.ok && outcome.code === "PROVIDER_NOT_CONFIGURED") return { ok: false, error: { code: outcome.code, message: outcome.message } };

  const synced = await recordCourierSync(shipmentId, outcome);
  if (!synced.ok) return synced;
  if (!outcome.ok) return { ok: false, error: { code: outcome.code, message: outcome.message } };
  return { ok: true, data: { shipment: synced.data.shipment, skipped: null, insertedEvents: synced.data.insertedEvents } };
}
