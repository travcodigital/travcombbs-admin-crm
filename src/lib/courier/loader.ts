import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { DmsFile, Item } from "@/lib/dms";
import { classifyTrackableDocuments, type DispatchRef, type TrackableDocument } from "@/lib/courier-documents";
import type { CourierEvent, CourierShipment, CourierShipmentDocument, CourierShipmentWithDetails, TrackingProviderId } from "./model";

const SHIPMENT_COLUMNS = [
  "id", "student_id", "courier_slug", "courier_name", "tracking_number", "dispatch_date", "origin", "destination", "notes",
  "tracking_provider", "external_tracker_id", "status_bucket", "status_source", "provider_status_text", "provider_status_code",
  "latest_location", "latest_event_at", "expected_delivery_date", "delivered_at", "last_synced_at", "last_sync_attempt_at",
  "last_sync_error", "consecutive_failures", "polling_stopped", "route_origin", "route_destination", "created_by", "updated_by", "created_at", "updated_at",
].join(", ");
// The manual note is the only part of raw_event sent to the browser (provider payloads stay on the server).
const EVENT_COLUMNS = "id, shipment_id, event_fingerprint, source, status_bucket, event_title, event_code, location, event_at, created_by, created_at, note:raw_event->>note";

type DmsLists = { items: Item[]; files: DmsFile[] };

export type CourierTrackingData = {
  /** Newest parcel first; each with its documents and its timeline (newest scan first). Raw provider payloads stay on the server. */
  shipments: CourierShipmentWithDetails[];
  /** The student's courier-eligible checklist documents (with their current CRM files and earlier dispatches). */
  trackableDocuments: TrackableDocument[];
  /** Which free providers have a key (never the keys themselves). Empty = manual tracking only. */
  liveProviders: TrackingProviderId[];
};

export function liveTrackingProviders(env: Record<string, string | undefined> = process.env): TrackingProviderId[] {
  const out: TrackingProviderId[] = [];
  if (env.SHIP24_API_KEY?.trim()) out.push("ship24");
  if (env.SEVENTEENTRACK_API_KEY?.trim()) out.push("17track");
  return out;
}

/**
 * Everything a courier view needs for one student, under the caller's RLS. Pass the cockpit's DMS items / files to
 * avoid reading get_student_dms twice — or the promise of them, so the shipments are read at the same time.
 */
export async function loadCourierTracking(studentId: string, known?: DmsLists | PromiseLike<DmsLists>): Promise<CourierTrackingData> {
  const supabase = await createClient();
  const [shipmentsRes, dms] = await Promise.all([
    supabase.from("student_courier_shipments").select(SHIPMENT_COLUMNS).eq("student_id", studentId).order("created_at", { ascending: false }).throwOnError(),
    known ?? supabase.rpc("get_student_dms", { p_student: studentId }, { get: true }).throwOnError().then((r): DmsLists => ({ items: r.data?.items ?? [], files: r.data?.files ?? [] })),
  ]);
  const shipments = (shipmentsRes.data ?? []) as unknown as CourierShipment[];
  const { items, files } = dms;
  const ids = shipments.map((s) => s.id);
  const templateIds = [...new Set(items.map((i) => i.template_item_id).filter((id): id is string => Boolean(id)))];

  const [docsRes, eventsRes, templatesRes] = await Promise.all([
    ids.length ? supabase.from("student_courier_shipment_documents").select("*").in("shipment_id", ids).throwOnError() : null,
    ids.length ? supabase.from("student_courier_events").select(EVENT_COLUMNS).in("shipment_id", ids)
      .order("event_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).throwOnError() : null,
    templateIds.length ? supabase.from("dms_item_templates").select("id, code").in("id", templateIds).throwOnError() : null,
  ]);
  const documents = (docsRes?.data ?? []) as CourierShipmentDocument[];
  const events = (eventsRes?.data ?? []) as unknown as CourierEvent[];
  const templateCodes = Object.fromEntries((templatesRes?.data ?? []).map((t) => [t.id, t.code]));

  const withDetails = shipments.map((s) => ({
    ...s,
    documents: documents.filter((d) => d.shipment_id === s.id),
    events: events.filter((e) => e.shipment_id === s.id),
  }));
  const dispatches: DispatchRef[] = documents.flatMap((d) => {
    const s = shipments.find((x) => x.id === d.shipment_id);
    return s ? [{ student_dms_item_id: d.student_dms_item_id, shipment_id: s.id, courier_name: s.courier_name, tracking_number: s.tracking_number,
      status_bucket: s.status_bucket, dispatch_date: s.dispatch_date, created_at: s.created_at }] : [];
  });

  return {
    shipments: withDetails,
    trackableDocuments: classifyTrackableDocuments({ items, files, templateCodes, dispatches }),
    liveProviders: liveTrackingProviders(),
  };
}
