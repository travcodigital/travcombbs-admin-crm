import "server-only";

import { createHash } from "node:crypto";
import { toIsoTimestamp } from "./model";

const norm = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim().toLowerCase() : "");

/**
 * Stable identity of one courier scan, so the same event read by a poll, a webhook or a retry is stored once
 * (UNIQUE (shipment_id, event_fingerprint) in 040).
 *   - A provider event id (Ship24 `eventId`) is used as is: `ship24:id:<eventId>`.
 *   - Otherwise sha256 over provider | UTC time | code | title | location, normalised (case, whitespace, time format),
 *     so cosmetic differences between a push and a pull of the same scan never create a duplicate.
 */
export function courierEventFingerprint(
  provider: string,
  event: { providerEventId?: string | null; eventAt?: string | null; code?: string | null; title?: string | null; location?: string | null },
): string {
  const id = norm(event.providerEventId);
  if (id) return `${provider}:id:${id}`.slice(0, 200);
  const at = toIsoTimestamp(event.eventAt ?? null) ?? norm(event.eventAt);
  const digest = createHash("sha256")
    .update([provider, at, norm(event.code), norm(event.title), norm(event.location)].join("|"))
    .digest("hex");
  return `${provider}:h:${digest}`;
}
