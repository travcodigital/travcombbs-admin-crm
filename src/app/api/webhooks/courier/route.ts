import { applyCourierWebhookUpdate } from "@/lib/workflow-engine";
import {
  detectWebhookProvider, parseSeventeenTrackWebhook, parseShip24Webhook, verifySeventeenTrackWebhook, verifyShip24Webhook,
} from "@/lib/courier/webhooks";

/**
 * POST /api/webhooks/courier[?provider=ship24|17track] — push updates from the free tracking providers.
 *   Ship24:  `Authorization: Bearer <SHIP24_WEBHOOK_SECRET>`; body `{ trackings: [...] }`.
 *   17TRACK: header `sign` = sha256(`<raw body>/<SEVENTEENTRACK_API_KEY>`); body `{ event: "TRACKING_UPDATED", data }`.
 * Public in src/lib/supabase/proxy.ts (no session); the signature is the authentication. Events are deduplicated by
 * fingerprint in the database, so provider retries and duplicate pushes are harmless. Delivered stops polling.
 * Answers 200 once applied (also for unknown trackers, so the provider stops retrying), 401 on a bad signature,
 * 503 when this provider's secret / the service-role key is not configured, 500 on a database error (provider retries).
 */
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  const raw = await request.text();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ ok: false, error: "Invalid JSON." }, 400);
  }

  const provider = detectWebhookProvider(body, new URL(request.url).searchParams.get("provider"));
  if (!provider) return json({ ok: false, error: "Unknown webhook payload." }, 400);

  if (provider === "ship24") {
    if (!process.env.SHIP24_WEBHOOK_SECRET?.trim()) return json({ ok: false, error: "Ship24 webhook is not configured." }, 503);
    if (!verifyShip24Webhook(request.headers.get("authorization"), process.env.SHIP24_WEBHOOK_SECRET)) {
      return json({ ok: false, error: "Invalid signature." }, 401);
    }
  } else {
    if (!process.env.SEVENTEENTRACK_API_KEY?.trim()) return json({ ok: false, error: "17TRACK webhook is not configured." }, 503);
    if (!verifySeventeenTrackWebhook(raw, request.headers.get("sign"), process.env.SEVENTEENTRACK_API_KEY)) {
      return json({ ok: false, error: "Invalid signature." }, 401);
    }
  }

  const updates = provider === "ship24" ? parseShip24Webhook(body) : parseSeventeenTrackWebhook(body);
  let applied = 0;
  for (const update of updates) {
    const result = await applyCourierWebhookUpdate(update);
    if (!result.ok) {
      console.error("[courier] webhook apply failed", provider, result.error.code);
      return json({ ok: false, error: result.error.code }, result.error.code === "CONFIG_MISSING" ? 503 : 500);
    }
    applied += result.data;
  }
  return json({ ok: true, received: updates.length, applied });
}
