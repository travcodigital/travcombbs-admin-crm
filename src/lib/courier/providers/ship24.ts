import "server-only";

import { ship24CourierCodes } from "../carriers";
import { courierEventFingerprint } from "../fingerprint";
import {
  cleanText, mapShip24Milestone, providerFailure, sharedLocalOffset, toIsoDate, toIsoTimestamp,
  type NormalizedCourierEvent, type ProviderFailure, type ProviderOutcome, type ProviderTrackingResult,
} from "../model";
import {
  asArray, isRecord, readJson, timedFetch,
  type CourierProvider, type FetchLike, type RefreshInput, type RegisterInput,
} from "../provider";

/**
 * Ship24 Tracking API (https://docs.ship24.com). Server-only; key from SHIP24_API_KEY (`Authorization: Bearer <key>`).
 *   register → POST /public/v1/trackers/track   (creates the tracker once; its trackerId is stored as external_tracker_id)
 *   refresh  → GET  /public/v1/trackers/{trackerId}/results   (reads an existing tracker: no new shipment credit)
 * The same `trackings[]` item shape ({ tracker, shipment, events, statistics }) comes from both calls and from webhooks.
 *
 * Verified against the live API (05/12/2026, Blue Dart AWB 17991319850):
 *   - With no `courierCode`, Ship24 auto-detection never matched the numeric AWB: the tracker stayed `pending`, 0 events.
 *   - POST with verified codes fetches synchronously (14 scans, delivered). Ship24 de-duplicates trackers on
 *     (trackingNumber, courierCode set), so a POST with new codes creates a new tracker; with the same codes it returns
 *     the existing one.
 *   - PATCH /trackers/{id} accepts a new `courierCode` but does NOT re-fetch the courier (still 0 events 11 min later),
 *     and afterwards a POST with those codes returns that same empty tracker. A POST can also be refused with 400
 *     `tracker_conflict` when other trackers exist for the number. GET /trackers/search/{number}/results lists every
 *     tracker of the account for the number (no credit). Recovery is therefore: adopt an existing hinted tracker that
 *     has scans, else POST a hinted tracker; then PATCH the old one to `isSubscribed: false` (no more webhooks).
 *   - `occurrenceDatetime` is the courier's local wall-clock time with `utcOffset: null`; `datetime` (deprecated) is the
 *     same digits with a fake "Z". Times are read at `utcOffset`, else the parcel's single-zone country (IN = +05:30).
 */
export const SHIP24_BASE_URL = "https://api.ship24.com/public/v1";

/** Parses one Ship24 `trackings[]` item. Fields Ship24 did not send stay null. */
export function parseShip24Tracking(tracking: unknown): ProviderTrackingResult | ProviderFailure {
  if (!isRecord(tracking)) return providerFailure("ship24", "INVALID_RESPONSE", "Ship24 returned no tracking data.");
  const tracker = isRecord(tracking.tracker) ? tracking.tracker : {};
  const shipment = isRecord(tracking.shipment) ? tracking.shipment : {};
  const delivery = isRecord(shipment.delivery) ? shipment.delivery : {};
  const statistics = isRecord(tracking.statistics) ? tracking.statistics : {};
  const timestamps = isRecord(statistics.timestamps) ? statistics.timestamps : {};
  const recipient = isRecord(shipment.recipient) ? shipment.recipient : {};
  const originCountry = cleanText(shipment.originCountryCode, 3);
  const destinationCountry = cleanText(shipment.destinationCountryCode, 3);
  // Local scan times: the event's own utcOffset, else the zone every known country of the parcel shares (else UTC).
  const parcelOffset = sharedLocalOffset(originCountry, destinationCountry);

  const events: NormalizedCourierEvent[] = [];
  for (const raw of asArray(tracking.events)) {
    if (!isRecord(raw)) continue;
    const title = cleanText(raw.status, 500);
    if (!title) continue;
    // `occurrenceDatetime` is current (local time); `datetime` is the deprecated name of the same value.
    const eventAt = raw.occurrenceDatetime != null
      ? toIsoTimestamp(raw.occurrenceDatetime, ship24UtcOffset(raw.utcOffset) ?? parcelOffset)
      : toIsoTimestamp(raw.datetime);
    const code = cleanText(raw.statusCode, 80) ?? cleanText(raw.statusMilestone, 80);
    const location = cleanText(raw.location, 200);
    events.push({
      fingerprint: courierEventFingerprint("ship24", { providerEventId: cleanText(raw.eventId, 120), eventAt, code, title, location }),
      status_bucket: mapShip24Milestone(raw.statusMilestone),
      title, code, location, event_at: eventAt, raw,
    });
  }
  const order = (e: NormalizedCourierEvent) => (e.event_at ? Date.parse(e.event_at) : -Infinity);
  events.sort((a, b) => order(b) - order(a));
  const latest = events[0] ?? null;

  const bucket = mapShip24Milestone(shipment.statusMilestone) ?? latest?.status_bucket ?? null;
  const courierEstimate = isRecord(delivery.courierEstimatedDeliveryDate) ? delivery.courierEstimatedDeliveryDate : {};
  const deliveredEvent = bucket === "delivered" ? events.find((e) => e.status_bucket === "delivered") ?? null : null;
  const deliveredAt = toIsoTimestamp(timestamps.deliveredDatetime, parcelOffset) ?? deliveredEvent?.event_at ?? null;
  // Courier-reported route: first scan location (oldest event) → delivery scan / recipient city, else the country codes.
  const firstScanLocation = [...events].reverse().find((e) => e.location)?.location ?? null;

  return {
    ok: true,
    provider: "ship24",
    external_tracker_id: cleanText(tracker.trackerId, 120),
    status_bucket: bucket,
    provider_status_text: latest?.title ?? null,
    provider_status_code: cleanText(shipment.statusCode, 80) ?? cleanText(shipment.statusMilestone, 80),
    latest_location: latest?.location ?? null,
    latest_event_at: latest?.event_at ?? null,
    expected_delivery_date: toIsoDate(delivery.estimatedDeliveryDate) ?? toIsoDate(courierEstimate.from) ?? toIsoDate(courierEstimate.to),
    delivered_at: deliveredAt,
    origin_country_code: originCountry,
    destination_country_code: destinationCountry,
    route_origin: firstScanLocation ?? originCountry,
    route_destination: deliveredEvent?.location ?? cleanText(recipient.city, 120) ?? destinationCountry,
    events,
    raw: tracking,
  };
}

/** Ship24 event `utcOffset` ("+05:30" / "+0530") → "+05:30", else null. */
function ship24UtcOffset(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(value.trim());
  return m ? `${m[1]}${m[2]}:${m[3]}` : null;
}

/** The `courierCode`s a tracking item's tracker was created / patched with. */
export function ship24TrackerCourierCodes(tracking: unknown): string[] {
  const tracker = isRecord(tracking) && isRecord(tracking.tracker) ? tracking.tracker : {};
  return asArray(tracker.courierCode).filter((c): c is string => typeof c === "string");
}

/** The first `data.trackings[]` item of a tracker / results response. */
export function parseShip24Response(body: unknown): ProviderTrackingResult | ProviderFailure {
  const data = isRecord(body) && isRecord(body.data) ? body.data : null;
  const first = data ? asArray(data.trackings)[0] : undefined;
  return first ? parseShip24Tracking(first) : providerFailure("ship24", "INVALID_RESPONSE", "Ship24 returned no tracking data.");
}

/** Maps a non-2xx Ship24 response. 402 / 403 quota / 422 no subscription / 429 = quota or rate limit → next provider. */
export function ship24HttpFailure(status: number, body: unknown): ProviderFailure {
  const errors = isRecord(body) ? asArray(body.errors) : [];
  const first = isRecord(errors[0]) ? errors[0] : {};
  const code = typeof first.code === "string" ? first.code : "";
  const message = cleanText(first.message, 200);
  if (status === 429) return providerFailure("ship24", "RATE_LIMITED", "Ship24 rate limit reached. Try again shortly.", { transient: true, quotaExceeded: true });
  if (status === 402 || /quota|limit_reached|no_active_subscription/i.test(code) || (status === 422 && /subscription/i.test(code))) {
    return providerFailure("ship24", "QUOTA_EXCEEDED", "Ship24 free-plan quota is used up.", { quotaExceeded: true });
  }
  if (status === 401 || (status === 403 && /auth|key/i.test(code))) return providerFailure("ship24", "AUTH_FAILED", "Ship24 rejected the API key.");
  if (status === 403) return providerFailure("ship24", "QUOTA_EXCEEDED", message ?? "Ship24 refused the request (plan limit).", { quotaExceeded: true });
  if (status === 404) return providerFailure("ship24", "TRACKING_NOT_FOUND", "Ship24 has no tracker for this parcel.");
  if (status === 400 && code === "tracker_conflict") {
    return providerFailure("ship24", "TRACKING_REJECTED", "Ship24 already has a conflicting tracker for this AWB. Add the dispatch date to the parcel, or log updates manually.");
  }
  if (status === 400) return providerFailure("ship24", "TRACKING_REJECTED", message ?? "Ship24 rejected this tracking number.");
  if (status >= 500) return providerFailure("ship24", "PROVIDER_ERROR", "Ship24 is unavailable right now.", { transient: true });
  return providerFailure("ship24", "PROVIDER_ERROR", message ?? `Ship24 answered HTTP ${status}.`, { transient: true });
}

export class Ship24Provider implements CourierProvider {
  readonly id = "ship24" as const;
  readonly #apiKey: string;
  readonly #fetch: FetchLike;
  readonly #baseUrl: string;

  constructor(apiKey: string, fetchImpl: FetchLike = fetch, baseUrl = SHIP24_BASE_URL) {
    this.#apiKey = apiKey;
    this.#fetch = fetchImpl;
    this.#baseUrl = baseUrl;
  }

  #fetchJson(path: string, init: RequestInit): Promise<Response | Error> {
    return timedFetch(this.#fetch, `${this.#baseUrl}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.#apiKey}`, "Content-Type": "application/json; charset=utf-8", Accept: "application/json" },
    });
  }

  async #call(path: string, init: RequestInit): Promise<ProviderOutcome> {
    const response = await this.#fetchJson(path, init);
    if (response instanceof Error) return providerFailure("ship24", "NETWORK_ERROR", "Could not reach Ship24.", { transient: true });
    const body = await readJson(response);
    if (!response.ok) return ship24HttpFailure(response.status, body);
    return parseShip24Response(body);
  }

  register(input: RegisterInput): Promise<ProviderOutcome> {
    const body: Record<string, unknown> = { trackingNumber: input.trackingNumber };
    const codes = ship24CourierCodes(input.carrier);
    if (codes.length) body.courierCode = codes;
    if (input.dispatchDate) body.shippingDate = `${input.dispatchDate}T00:00:00.000Z`;
    // An Indian domestic carrier's parcel starts in India (a fact of the carrier, not a guess); staff values win.
    const origin = input.originCountryCode ?? (input.carrier.domestic && codes.length ? "IN" : null);
    if (origin) body.originCountryCode = origin;
    if (input.destinationCountryCode) body.destinationCountryCode = input.destinationCountryCode;
    return this.#call("/trackers/track", { method: "POST", body: JSON.stringify(body) });
  }

  /** Every tracker of this account for the number (GET /trackers/search/{n}/results — reads only, no credit). */
  async #search(trackingNumber: string): Promise<ProviderTrackingResult[]> {
    const response = await this.#fetchJson(`/trackers/search/${encodeURIComponent(trackingNumber)}/results`, { method: "GET" });
    if (response instanceof Error || !response.ok) return [];
    const body = await readJson(response);
    const data = isRecord(body) && isRecord(body.data) ? body.data : {};
    return asArray(data.trackings).map(parseShip24Tracking).filter((r): r is ProviderTrackingResult => r.ok);
  }

  #setSubscribed(trackerId: string, isSubscribed: boolean) {
    // Best effort: never affects the result.
    return this.#fetchJson(`/trackers/${encodeURIComponent(trackerId)}`, { method: "PATCH", body: JSON.stringify({ isSubscribed }) });
  }

  /**
   * Reads the stored tracker (no new credit). A tracker that has no scans AND was created without our verified
   * courier codes (auto-detect failed, e.g. parcels logged before the codes were filled in) is replaced once: by an
   * existing tracker for the same number that was hinted with one of our codes and has scans (no credit), else by a
   * newly registered hinted tracker (Ship24 fetches it synchronously). The old tracker is unsubscribed; the new
   * trackerId comes back as external_tracker_id (041 lets a parcel with no courier scans adopt it).
   * A tracker already hinted with our codes is never replaced: the courier simply has not scanned yet.
   */
  async refresh(input: RefreshInput): Promise<ProviderOutcome> {
    const current = await this.#call(`/trackers/${encodeURIComponent(input.externalTrackerId)}/results`, { method: "GET" });
    if (!current.ok || current.events.length > 0) return current;
    const codes = ship24CourierCodes(input.carrier);
    const trackerCodes = ship24TrackerCourierCodes(current.raw);
    if (codes.length === 0 || codes.every((c) => trackerCodes.includes(c))) return current;

    const existing = (await this.#search(input.trackingNumber))
      .filter((r) => r.external_tracker_id && r.external_tracker_id !== input.externalTrackerId && r.events.length > 0
        && ship24TrackerCourierCodes(r.raw).some((c) => codes.includes(c)))
      .sort((a, b) => b.events.length - a.events.length)[0];
    const replacement = existing ?? await this.register({ trackingNumber: input.trackingNumber, carrier: input.carrier, dispatchDate: input.dispatchDate ?? null });
    if (!replacement.ok) return replacement;
    if (replacement.external_tracker_id && replacement.external_tracker_id !== input.externalTrackerId) {
      const raw = isRecord(replacement.raw) && isRecord(replacement.raw.tracker) ? replacement.raw.tracker : {};
      if (existing && raw.isSubscribed === false) await this.#setSubscribed(replacement.external_tracker_id, true);
      await this.#setSubscribed(input.externalTrackerId, false);
    }
    return replacement;
  }
}
