// Plain (server + client) module: 040 Courier & Document Tracking — status buckets, provider result shapes, row types
// and the provider-status → bucket mappings. No I/O, no secrets.

export const COURIER_STATUS_BUCKETS = ["awaiting_pickup", "in_transit", "out_for_delivery", "delivered", "tracking_issue", "pending_sync"] as const;
export type CourierStatusBucket = (typeof COURIER_STATUS_BUCKETS)[number];
/** Buckets staff may log by hand ('pending_sync' only means "no tracking data yet"). */
export const MANUAL_STATUS_BUCKETS = ["awaiting_pickup", "in_transit", "out_for_delivery", "delivered", "tracking_issue"] as const satisfies readonly CourierStatusBucket[];
export type ManualStatusBucket = (typeof MANUAL_STATUS_BUCKETS)[number];

export const COURIER_STATUS_LABEL: Record<CourierStatusBucket, string> = {
  awaiting_pickup: "Awaiting Pickup",
  in_transit: "In Transit",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  tracking_issue: "Tracking Issue",
  pending_sync: "Pending Sync",
};

export const TRACKING_PROVIDERS = ["ship24", "17track"] as const;
export type TrackingProviderId = (typeof TRACKING_PROVIDERS)[number];
export type TrackingProviderKind = TrackingProviderId | "manual";
export type CourierStatusSource = "api" | "manual" | "none";
export const TRACKING_PROVIDER_LABEL: Record<TrackingProviderKind, string> = { ship24: "Ship24", "17track": "17TRACK", manual: "Manual" };

/** One scan as a provider reported it, normalised. `fingerprint` is stable across polls, webhooks and retries. */
export type NormalizedCourierEvent = {
  fingerprint: string;
  status_bucket: CourierStatusBucket | null;
  title: string;
  code: string | null;
  location: string | null;
  /** ISO-8601 with offset, or null when the provider gave no usable time. */
  event_at: string | null;
  raw: unknown;
};

/** A successful provider read. Every field is the provider's own value or null — nothing is inferred or invented. */
export type ProviderTrackingResult = {
  ok: true;
  provider: TrackingProviderId;
  external_tracker_id: string | null;
  /** null = the provider has no status yet (the parcel keeps / gets 'pending_sync'). */
  status_bucket: CourierStatusBucket | null;
  provider_status_text: string | null;
  provider_status_code: string | null;
  latest_location: string | null;
  latest_event_at: string | null;
  /** YYYY-MM-DD */
  expected_delivery_date: string | null;
  delivered_at: string | null;
  origin_country_code: string | null;
  destination_country_code: string | null;
  /** Courier-reported route (first scan / delivery scan location, else the country code); shown when staff left Origin / Destination blank. */
  route_origin: string | null;
  route_destination: string | null;
  events: NormalizedCourierEvent[];
  raw: unknown;
};

export type ProviderErrorCode =
  | "PROVIDER_NOT_CONFIGURED"
  | "QUOTA_EXCEEDED"
  | "RATE_LIMITED"
  | "AUTH_FAILED"
  | "TRACKING_NOT_FOUND"
  | "TRACKING_REJECTED"
  | "NETWORK_ERROR"
  | "PROVIDER_ERROR"
  | "INVALID_RESPONSE";

export type ProviderFailure = {
  ok: false;
  provider: TrackingProviderId | null;
  code: ProviderErrorCode;
  message: string;
  /** Worth retrying later (network, 5xx, rate limit). History is never touched on any failure. */
  transient: boolean;
  /** The free plan's credits / quota are used up (or rate-limited): the registry tries the next provider. */
  quotaExceeded: boolean;
};

export type ProviderOutcome = ProviderTrackingResult | ProviderFailure;

export const providerFailure = (
  provider: TrackingProviderId | null, code: ProviderErrorCode, message: string,
  opts: { transient?: boolean; quotaExceeded?: boolean } = {},
): ProviderFailure => ({ ok: false, provider, code, message, transient: opts.transient ?? false, quotaExceeded: opts.quotaExceeded ?? false });

/** The JSON record_courier_sync / apply_courier_webhook expect (see fn_courier_apply in 040). */
export function toCourierSyncPayload(outcome: ProviderOutcome): Record<string, unknown> {
  if (!outcome.ok) return { ok: false, provider: outcome.provider, error_code: outcome.code, error_message: outcome.message };
  return {
    ok: true,
    provider: outcome.provider,
    external_tracker_id: outcome.external_tracker_id,
    status_bucket: outcome.status_bucket,
    provider_status_text: outcome.provider_status_text,
    provider_status_code: outcome.provider_status_code,
    latest_location: outcome.latest_location,
    latest_event_at: outcome.latest_event_at,
    expected_delivery_date: outcome.expected_delivery_date,
    delivered_at: outcome.delivered_at,
    route_origin: outcome.route_origin,
    route_destination: outcome.route_destination,
    events: outcome.events.map((e) => ({
      fingerprint: e.fingerprint, status_bucket: e.status_bucket, title: e.title, code: e.code, location: e.location, event_at: e.event_at, raw: e.raw ?? null,
    })),
    raw: outcome.raw ?? null,
  };
}

// ---------------------------------------------------------------- provider status → bucket

/** Ship24 `statusMilestone` → bucket (https://docs.ship24.com/status/). Unknown / missing → null. */
export function mapShip24Milestone(milestone: unknown): CourierStatusBucket | null {
  switch (typeof milestone === "string" ? milestone.trim().toLowerCase() : "") {
    case "pending": return "pending_sync";
    case "info_received": return "awaiting_pickup";
    case "in_transit": return "in_transit";
    case "out_for_delivery":
    case "available_for_pickup": return "out_for_delivery";
    case "delivered": return "delivered";
    case "failed_attempt":
    case "exception": return "tracking_issue";
    default: return null;
  }
}

/** 17TRACK v2.4 `latest_status.status` / event `stage` → bucket. Unknown / missing → null. */
export function mapSeventeenTrackStatus(status: unknown): CourierStatusBucket | null {
  switch (typeof status === "string" ? status.trim().toLowerCase() : "") {
    case "notfound": return "pending_sync";
    case "inforeceived": return "awaiting_pickup";
    case "intransit":
    case "pickedup":
    case "departure":
    case "arrival": return "in_transit";
    case "outfordelivery":
    case "availableforpickup": return "out_for_delivery";
    case "delivered": return "delivered";
    case "deliveryfailure":
    case "exception":
    case "expired":
    case "returning":
    case "returned": return "tracking_issue";
    default: return null;
  }
}

// ---------------------------------------------------------------- value normalisers (never invent)

const ISO_NO_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Provider timestamp → ISO-8601 (UTC) or null. A time without an offset is read at `localOffset` (e.g. "+05:30") when
 * the caller knows the scan's timezone, else as UTC (never as this machine's local time, so the result does not depend
 * on where the server runs). Anything unparseable is null.
 */
export function toIsoTimestamp(value: unknown, localOffset: string | null = null): string | null {
  if (typeof value !== "string") return null;
  const offset = localOffset && /^[+-]\d{2}:\d{2}$/.test(localOffset) ? localOffset : "Z";
  let v = value.trim().replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) v = `${v}T00:00:00${offset}`;
  else if (ISO_NO_OFFSET.test(v)) v = `${v}${offset}`;
  else if (!ISO_WITH_OFFSET.test(v)) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/**
 * UTC offsets of the single-timezone countries our parcels move within. A provider scan time without an offset is the
 * courier's local wall-clock time (Ship24 `occurrenceDatetime`, `utcOffset: null`); when every known country of the
 * parcel shares one of these zones, that is the zone. Multi-zone or unknown → null (read as UTC, never guessed).
 */
const SINGLE_ZONE_OFFSETS: Record<string, string> = { IN: "+05:30", GE: "+04:00" };
export function sharedLocalOffset(...countryCodes: (string | null | undefined)[]): string | null {
  const known = countryCodes.filter((c): c is string => Boolean(c)).map((c) => c.toUpperCase());
  if (known.length === 0) return null;
  const zones = new Set(known.map((c) => SINGLE_ZONE_OFFSETS[c] ?? `?${c}`));
  const [only] = zones;
  return zones.size === 1 && !only.startsWith("?") ? only : null;
}

/** Provider date / datetime → YYYY-MM-DD (the date as the provider wrote it, no timezone shift) or null. */
export function toIsoDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  if (!m) return null;
  return Number.isNaN(Date.parse(`${m[1]}T00:00:00Z`)) ? null : m[1];
}

/** Trimmed, whitespace-collapsed string or null. */
export function cleanText(value: unknown, max = 500): string | null {
  if (typeof value !== "string") return null;
  const v = value.replace(/\s+/g, " ").trim();
  return v ? v.slice(0, max) : null;
}

/** Tracking / AWB number as stored: whitespace removed, upper-case. */
export const normalizeTrackingNumber = (value: string) => value.replace(/\s+/g, "").toUpperCase();
export const TRACKING_NUMBER_PATTERN = /^[A-Z0-9-]{3,60}$/;

// ---------------------------------------------------------------- rows (as fn_courier_row returns them)

export type CourierShipmentDocument = {
  id: string; shipment_id: string; student_dms_item_id: string | null; document_name: string; document_category: string | null;
  stage_name: string | null; is_custom: boolean; created_at: string;
};
export type CourierEvent = {
  id: string; shipment_id: string; event_fingerprint: string; source: "api" | "manual"; status_bucket: CourierStatusBucket | null;
  event_title: string; event_code: string | null; location: string | null; event_at: string | null; created_by: string | null; created_at: string;
  /** Manual updates only: the staff note (read as raw_event->>note; absent on freshly returned RPC rows). */
  note?: string | null;
};
export type CourierShipment = {
  id: string; student_id: string; courier_slug: string; courier_name: string; tracking_number: string; dispatch_date: string | null;
  origin: string | null; destination: string | null; notes: string | null; tracking_provider: TrackingProviderKind;
  external_tracker_id: string | null; status_bucket: CourierStatusBucket; status_source: CourierStatusSource;
  provider_status_text: string | null; provider_status_code: string | null; latest_location: string | null; latest_event_at: string | null;
  expected_delivery_date: string | null; delivered_at: string | null; last_synced_at: string | null; last_sync_attempt_at: string | null;
  /** 041: courier-reported route (provider data only; staff-entered origin / destination always win on screen). */
  route_origin: string | null; route_destination: string | null;
  last_sync_error: string | null; consecutive_failures: number; polling_stopped: boolean;
  created_by: string | null; updated_by: string | null; created_at: string; updated_at: string;
};
export type CourierShipmentWithDetails = CourierShipment & { documents: CourierShipmentDocument[]; events: CourierEvent[] };

/** Seconds between two manual refreshes of one parcel (enforced by begin_courier_refresh). */
export const COURIER_REFRESH_COOLDOWN_SECONDS = 60;
/** 041: shorter cooldown while a parcel is still waiting for its first courier scan (async trackers fill in quickly). */
export const COURIER_PENDING_REFRESH_COOLDOWN_SECONDS = 15;
/** The cooldown begin_courier_refresh applies to this parcel: 15 s while Pending Sync with no courier scan, else 60 s. */
export const courierRefreshCooldownSeconds = (s: Pick<CourierShipmentWithDetails, "status_bucket" | "events">): number =>
  s.status_bucket === "pending_sync" && !s.events.some((e) => e.source === "api")
    ? COURIER_PENDING_REFRESH_COOLDOWN_SECONDS : COURIER_REFRESH_COOLDOWN_SECONDS;

/** Synced with the provider, but the courier has not published a scan yet (never shown as a successful scan update). */
export const isAwaitingFirstScan = (s: Pick<CourierShipmentWithDetails, "tracking_provider" | "last_synced_at" | "events">): boolean =>
  s.tracking_provider !== "manual" && Boolean(s.last_synced_at) && !s.events.some((e) => e.source === "api");

/** Route shown for a parcel: what staff typed, else what the courier reported (flagged so the UI can say so). */
export function courierRoute(s: Pick<CourierShipment, "origin" | "destination" | "route_origin" | "route_destination">) {
  return {
    origin: s.origin ?? s.route_origin ?? null, originFromCourier: !s.origin && Boolean(s.route_origin),
    destination: s.destination ?? s.route_destination ?? null, destinationFromCourier: !s.destination && Boolean(s.route_destination),
  };
}
