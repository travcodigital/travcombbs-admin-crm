import "server-only";

import { courierEventFingerprint } from "../fingerprint";
import {
  cleanText, mapSeventeenTrackStatus, providerFailure, toIsoDate, toIsoTimestamp,
  type NormalizedCourierEvent, type ProviderFailure, type ProviderOutcome, type ProviderTrackingResult,
} from "../model";
import {
  asArray, isRecord, readJson, timedFetch,
  type CourierProvider, type FetchLike, type RefreshInput, type RegisterInput,
} from "../provider";

/**
 * 17TRACK Tracking API v2.4 (https://api.17track.net/en/doc?version=v2.4). Server-only; key from SEVENTEENTRACK_API_KEY
 * (header `17token`). register → POST /register, read → POST /gettrackinfo (reads never use a registration credit).
 * 17TRACK has no tracker id: the registration is (number, carrier), stored as external_tracker_id `"<number>"` or
 * `"<number>:<carrier>"`. API errors come back inside HTTP 200 as negative `code`s.
 */
export const SEVENTEENTRACK_BASE_URL = "https://api.17track.net/track/v2.4";

export const SEVENTEENTRACK_ERRORS = {
  ALREADY_REGISTERED: -18019901,
  DAILY_LIMIT: -18019907,
  QUOTA_EXHAUSTED: -18019908,
} as const;

export const seventeenTrackRegistrationId = (number: string, carrier: number | null | undefined) =>
  carrier ? `${number}:${carrier}` : number;

export function parseSeventeenTrackRegistrationId(id: string): { number: string; carrier: number | null } {
  const [number, carrier] = id.split(":");
  const c = Number(carrier);
  return { number, carrier: Number.isInteger(c) && c > 0 ? c : null };
}

const addressText = (address: unknown): string | null => {
  if (!isRecord(address)) return null;
  const parts = [address.city, address.state, address.country].map((p) => cleanText(p, 80)).filter(Boolean);
  return parts.length ? parts.join(", ") : null;
};

/** Parses one accepted item ({ number, carrier, track_info }) from /gettrackinfo or a TRACKING_UPDATED push. */
export function parseSeventeenTrackInfo(item: unknown): ProviderTrackingResult | ProviderFailure {
  if (!isRecord(item)) return providerFailure("17track", "INVALID_RESPONSE", "17TRACK returned no tracking data.");
  const number = cleanText(item.number, 60);
  const carrier = typeof item.carrier === "number" && item.carrier > 0 ? item.carrier : null;
  const info = isRecord(item.track_info) ? item.track_info : {};
  const latestStatus = isRecord(info.latest_status) ? info.latest_status : {};
  const latestEvent = isRecord(info.latest_event) ? info.latest_event : null;
  const timeMetrics = isRecord(info.time_metrics) ? info.time_metrics : {};
  const estimate = isRecord(timeMetrics.estimated_delivery_date) ? timeMetrics.estimated_delivery_date : {};
  const shipping = isRecord(info.shipping_info) ? info.shipping_info : {};
  const shipper = isRecord(shipping.shipper_address) ? shipping.shipper_address : {};
  const recipient = isRecord(shipping.recipient_address) ? shipping.recipient_address : {};
  const tracking = isRecord(info.tracking) ? info.tracking : {};

  const events: NormalizedCourierEvent[] = [];
  for (const provider of asArray(tracking.providers)) {
    if (!isRecord(provider)) continue;
    for (const raw of asArray(provider.events)) {
      if (!isRecord(raw)) continue;
      const title = cleanText(raw.description, 500);
      if (!title) continue;
      const eventAt = toIsoTimestamp(raw.time_iso) ?? toIsoTimestamp(raw.time_utc);
      const code = cleanText(raw.sub_status, 80) ?? cleanText(raw.stage, 80);
      const location = cleanText(raw.location, 200) ?? addressText(raw.address);
      events.push({
        fingerprint: courierEventFingerprint("17track", { eventAt, code, title, location }),
        status_bucket: mapSeventeenTrackStatus(raw.stage) ?? mapSeventeenTrackStatus(typeof raw.sub_status === "string" ? raw.sub_status.split("_")[0] : null),
        title, code, location, event_at: eventAt, raw,
      });
    }
  }
  // One scan can be listed by two providers (first / last mile): keep it once.
  const unique = [...new Map(events.map((e) => [e.fingerprint, e])).values()];
  const order = (e: NormalizedCourierEvent) => (e.event_at ? Date.parse(e.event_at) : -Infinity);
  unique.sort((a, b) => order(b) - order(a));

  const bucket = mapSeventeenTrackStatus(latestStatus.status);
  const latestAt = (latestEvent && (toIsoTimestamp(latestEvent.time_iso) ?? toIsoTimestamp(latestEvent.time_utc))) ?? unique[0]?.event_at ?? null;
  const deliveredMilestone = asArray(info.milestone).find((m) => isRecord(m) && String(m.key_stage).toLowerCase() === "delivered");
  const deliveredAt = isRecord(deliveredMilestone) ? (toIsoTimestamp(deliveredMilestone.time_iso) ?? toIsoTimestamp(deliveredMilestone.time_utc)) : null;

  return {
    ok: true,
    provider: "17track",
    external_tracker_id: number ? seventeenTrackRegistrationId(number, carrier) : null,
    status_bucket: bucket,
    provider_status_text: (latestEvent && cleanText(latestEvent.description, 300)) ?? cleanText(latestStatus.sub_status_descr, 300) ?? unique[0]?.title ?? null,
    provider_status_code: cleanText(latestStatus.sub_status, 80) ?? cleanText(latestStatus.status, 80),
    latest_location: (latestEvent && (cleanText(latestEvent.location, 200) ?? addressText(latestEvent.address))) ?? unique[0]?.location ?? null,
    latest_event_at: latestAt,
    expected_delivery_date: toIsoDate(estimate.from) ?? toIsoDate(estimate.to),
    delivered_at: deliveredAt ?? (bucket === "delivered" ? latestAt : null),
    origin_country_code: cleanText(shipper.country, 3),
    destination_country_code: cleanText(recipient.country, 3),
    // Courier-reported route: first scan location → delivery scan location, else the country codes.
    route_origin: [...unique].reverse().find((e) => e.location)?.location ?? cleanText(shipper.country, 3),
    route_destination: (bucket === "delivered" ? unique.find((e) => e.status_bucket === "delivered")?.location : null) ?? cleanText(recipient.country, 3),
    events: unique,
    raw: item,
  };
}

/** Maps a 17TRACK error code (from `code` or `data.rejected[].error.code`). */
export function seventeenTrackCodeFailure(code: number, message: string | null): ProviderFailure {
  if (code === SEVENTEENTRACK_ERRORS.QUOTA_EXHAUSTED) return providerFailure("17track", "QUOTA_EXCEEDED", "17TRACK free quota is used up.", { quotaExceeded: true });
  if (code === SEVENTEENTRACK_ERRORS.DAILY_LIMIT) return providerFailure("17track", "QUOTA_EXCEEDED", "17TRACK daily limit reached.", { quotaExceeded: true, transient: true });
  return providerFailure("17track", "TRACKING_REJECTED", message ?? `17TRACK rejected the request (${code}).`);
}

function rejectedFailure(body: Record<string, unknown>): ProviderFailure | null {
  const data = isRecord(body.data) ? body.data : {};
  const rejected = asArray(data.rejected)[0];
  if (!isRecord(rejected)) return null;
  const error = isRecord(rejected.error) ? rejected.error : {};
  return seventeenTrackCodeFailure(Number(error.code), cleanText(error.message, 200));
}

export class SeventeenTrackProvider implements CourierProvider {
  readonly id = "17track" as const;
  readonly #apiKey: string;
  readonly #fetch: FetchLike;
  readonly #baseUrl: string;

  constructor(apiKey: string, fetchImpl: FetchLike = fetch, baseUrl = SEVENTEENTRACK_BASE_URL) {
    this.#apiKey = apiKey;
    this.#fetch = fetchImpl;
    this.#baseUrl = baseUrl;
  }

  async #post(path: string, payload: unknown): Promise<{ ok: true; body: Record<string, unknown> } | ProviderFailure> {
    const response = await timedFetch(this.#fetch, `${this.#baseUrl}${path}`, {
      method: "POST",
      headers: { "17token": this.#apiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
    });
    if (response instanceof Error) return providerFailure("17track", "NETWORK_ERROR", "Could not reach 17TRACK.", { transient: true });
    const body = await readJson(response);
    if (response.status === 429) return providerFailure("17track", "RATE_LIMITED", "17TRACK rate limit reached. Try again shortly.", { transient: true, quotaExceeded: true });
    if (response.status === 401 || response.status === 403) return providerFailure("17track", "AUTH_FAILED", "17TRACK rejected the API key.");
    if (!response.ok) return providerFailure("17track", "PROVIDER_ERROR", `17TRACK answered HTTP ${response.status}.`, { transient: response.status >= 500 });
    if (!isRecord(body)) return providerFailure("17track", "INVALID_RESPONSE", "17TRACK returned an unreadable response.");
    const code = Number(body.code);
    if (Number.isFinite(code) && code !== 0) {
      const message = isRecord(body.data) && Array.isArray(body.data.errors) && isRecord(body.data.errors[0]) ? cleanText(body.data.errors[0].message, 200) : null;
      return seventeenTrackCodeFailure(code, message);
    }
    return { ok: true, body };
  }

  async #read(number: string, carrier: number | null): Promise<ProviderOutcome> {
    const res = await this.#post("/gettrackinfo", [carrier ? { number, carrier } : { number }]);
    if (!res.ok) return res;
    const body = res.body;
    const data = isRecord(body.data) ? body.data : {};
    const accepted = asArray(data.accepted)[0];
    if (accepted) return parseSeventeenTrackInfo(accepted);
    return rejectedFailure(body) ?? providerFailure("17track", "TRACKING_NOT_FOUND", "17TRACK has no data for this parcel yet.");
  }

  async register(input: RegisterInput): Promise<ProviderOutcome> {
    const carrier = input.carrier.seventeenTrackCode;
    const entry: Record<string, unknown> = { number: input.trackingNumber };
    if (carrier) entry.carrier = carrier;
    if (input.dispatchDate) entry.ship_date = input.dispatchDate;
    const res = await this.#post("/register", [entry]);
    if (!res.ok) return res;
    const body = res.body;
    const data = isRecord(body.data) ? body.data : {};
    const accepted = asArray(data.accepted)[0];
    let registeredCarrier: number | null = carrier;
    if (isRecord(accepted)) {
      if (typeof accepted.carrier === "number" && accepted.carrier > 0) registeredCarrier = accepted.carrier;
    } else {
      const rejected = asArray(data.rejected)[0];
      const error = isRecord(rejected) && isRecord(rejected.error) ? rejected.error : {};
      // Already registered (e.g. a retried request): read it — no new credit is spent.
      if (Number(error.code) !== SEVENTEENTRACK_ERRORS.ALREADY_REGISTERED) {
        return rejectedFailure(body) ?? providerFailure("17track", "INVALID_RESPONSE", "17TRACK did not confirm the registration.");
      }
    }
    const result = await this.#read(input.trackingNumber, registeredCarrier);
    if (!result.ok && result.code === "TRACKING_NOT_FOUND") {
      // Registered, but 17TRACK has not fetched the carrier yet: a real, empty result (status stays Pending Sync).
      return emptySeventeenTrackResult(input.trackingNumber, registeredCarrier);
    }
    return result;
  }

  refresh(input: RefreshInput): Promise<ProviderOutcome> {
    const id = parseSeventeenTrackRegistrationId(input.externalTrackerId);
    return this.#read(id.number || input.trackingNumber, id.carrier);
  }
}

export const emptySeventeenTrackResult = (number: string, carrier: number | null): ProviderTrackingResult => ({
  ok: true, provider: "17track", external_tracker_id: seventeenTrackRegistrationId(number, carrier), status_bucket: null,
  provider_status_text: null, provider_status_code: null, latest_location: null, latest_event_at: null, expected_delivery_date: null,
  delivered_at: null, origin_country_code: null, destination_country_code: null, route_origin: null, route_destination: null, events: [], raw: null,
});
