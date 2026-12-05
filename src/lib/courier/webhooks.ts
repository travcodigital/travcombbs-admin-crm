import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import type { ProviderTrackingResult, TrackingProviderId } from "./model";
import { asArray, isRecord } from "./provider";
import { parseShip24Tracking } from "./providers/ship24";
import { parseSeventeenTrackInfo } from "./providers/seventeen-track";

/**
 * Courier webhook verification + parsing (used by /api/webhooks/courier).
 *   Ship24  — every request carries `Authorization: Bearer <SHIP24_WEBHOOK_SECRET>` (https://docs.ship24.com/webhooks/authentication).
 *   17TRACK — header `sign` = lowercase hex SHA-256 of `<raw body>/<security key>` (SEVENTEENTRACK_API_KEY, the `17token`).
 * Comparisons are constant-time. A provider whose secret is not configured is always refused.
 */

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function verifyShip24Webhook(authorization: string | null, secret: string | undefined): boolean {
  const s = secret?.trim();
  if (!s || !authorization) return false;
  return safeEqual(authorization.trim(), `Bearer ${s}`);
}

export const seventeenTrackSignature = (rawBody: string, key: string) => createHash("sha256").update(`${rawBody}/${key}`, "utf8").digest("hex");

export function verifySeventeenTrackWebhook(rawBody: string, sign: string | null, key: string | undefined): boolean {
  const k = key?.trim();
  if (!k || !sign) return false;
  return safeEqual(sign.trim().toLowerCase(), seventeenTrackSignature(rawBody, k));
}

export type WebhookUpdate = { provider: TrackingProviderId; externalId: string | null; trackingNumber: string | null; result: ProviderTrackingResult };

/** Which provider sent this body (the route also accepts ?provider=ship24|17track to make it explicit). */
export function detectWebhookProvider(body: unknown, hint: string | null): TrackingProviderId | null {
  if (hint === "ship24" || hint === "17track") return hint;
  if (isRecord(body) && Array.isArray(body.trackings)) return "ship24";
  if (isRecord(body) && typeof body.event === "string" && "data" in body) return "17track";
  return null;
}

/** Ship24 push: `{ trackings: [{ tracker, shipment, events, statistics }] }` → one update per tracking. */
export function parseShip24Webhook(body: unknown): WebhookUpdate[] {
  const updates: WebhookUpdate[] = [];
  for (const tracking of asArray(isRecord(body) ? body.trackings : null)) {
    const result = parseShip24Tracking(tracking);
    if (!result.ok) continue;
    const tracker = isRecord(tracking) && isRecord(tracking.tracker) ? tracking.tracker : {};
    updates.push({
      provider: "ship24",
      externalId: result.external_tracker_id,
      trackingNumber: typeof tracker.trackingNumber === "string" ? tracker.trackingNumber : null,
      result,
    });
  }
  return updates;
}

/** 17TRACK push: `{ event: "TRACKING_UPDATED", data: { number, carrier, track_info } }`. Other events are acknowledged, not applied. */
export function parseSeventeenTrackWebhook(body: unknown): WebhookUpdate[] {
  if (!isRecord(body) || body.event !== "TRACKING_UPDATED" || !isRecord(body.data)) return [];
  const result = parseSeventeenTrackInfo(body.data);
  if (!result.ok) return [];
  return [{
    provider: "17track",
    externalId: result.external_tracker_id,
    trackingNumber: typeof body.data.number === "string" ? body.data.number : null,
    result,
  }];
}
