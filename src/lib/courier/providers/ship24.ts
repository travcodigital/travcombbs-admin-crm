import "server-only";

import { courierEventFingerprint } from "../fingerprint";
import {
  cleanText, mapShip24Milestone, providerFailure, toIsoDate, toIsoTimestamp,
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

  const events: NormalizedCourierEvent[] = [];
  for (const raw of asArray(tracking.events)) {
    if (!isRecord(raw)) continue;
    const title = cleanText(raw.status, 500);
    if (!title) continue;
    // `occurrenceDatetime` is current; `datetime` is the deprecated name of the same value.
    const eventAt = toIsoTimestamp(raw.occurrenceDatetime ?? raw.datetime);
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
  const deliveredAt = toIsoTimestamp(timestamps.deliveredDatetime)
    ?? (bucket === "delivered" ? events.find((e) => e.status_bucket === "delivered")?.event_at ?? null : null);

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
    origin_country_code: cleanText(shipment.originCountryCode, 3),
    destination_country_code: cleanText(shipment.destinationCountryCode, 3),
    events,
    raw: tracking,
  };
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

  async #call(path: string, init: RequestInit): Promise<ProviderOutcome> {
    const response = await timedFetch(this.#fetch, `${this.#baseUrl}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.#apiKey}`, "Content-Type": "application/json; charset=utf-8", Accept: "application/json" },
    });
    if (response instanceof Error) return providerFailure("ship24", "NETWORK_ERROR", "Could not reach Ship24.", { transient: true });
    const body = await readJson(response);
    if (!response.ok) return ship24HttpFailure(response.status, body);
    return parseShip24Response(body);
  }

  register(input: RegisterInput): Promise<ProviderOutcome> {
    const body: Record<string, unknown> = { trackingNumber: input.trackingNumber };
    if (input.carrier.ship24Code) body.courierCode = [input.carrier.ship24Code];
    if (input.dispatchDate) body.shippingDate = `${input.dispatchDate}T00:00:00.000Z`;
    if (input.originCountryCode) body.originCountryCode = input.originCountryCode;
    if (input.destinationCountryCode) body.destinationCountryCode = input.destinationCountryCode;
    return this.#call("/trackers/track", { method: "POST", body: JSON.stringify(body) });
  }

  refresh(input: RefreshInput): Promise<ProviderOutcome> {
    return this.#call(`/trackers/${encodeURIComponent(input.externalTrackerId)}/results`, { method: "GET" });
  }
}
