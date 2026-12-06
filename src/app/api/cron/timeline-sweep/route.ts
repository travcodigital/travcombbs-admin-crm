import { createHash, timingSafeEqual } from "node:crypto";
import { runTimelineOverdueSweep } from "@/lib/workflow-engine";

/**
 * GET|POST /api/cron/timeline-sweep — 048 daily Process Timeline sweep (vercel.json: 02:30 UTC = 08:00 IST).
 * `Authorization: Bearer <CRON_SECRET>` (Vercel Cron sends it automatically when CRON_SECRET is set). Public in
 * src/lib/supabase/proxy.ts (no session); the secret is the authentication. Records one `task_marked_overdue` per open
 * past-due step per IST day plus the due-today / overdue reminders — idempotent, so a retry or a second call the same
 * day changes nothing. Status / overdue days never depend on this job (they are computed against today in IST).
 * 401 bad secret · 503 CRON_SECRET or the service-role key missing · 500 database error.
 */
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

function authorized(header: string | null, secret: string): boolean {
  if (!header) return false;
  return timingSafeEqual(digest(header.trim()), digest(`Bearer ${secret}`));
}

async function handle(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return json({ ok: false, error: "CRON_SECRET is not configured." }, 503);
  if (!authorized(request.headers.get("authorization"), secret)) return json({ ok: false, error: "Unauthorized." }, 401);
  const result = await runTimelineOverdueSweep();
  if (!result.ok) {
    console.error("[timeline-sweep] failed", result.error.code);
    return json({ ok: false, error: result.error.code }, result.error.code === "CONFIG_MISSING" ? 503 : 500);
  }
  return json({ ok: true, ...result.data });
}

export const GET = handle;
export const POST = handle;
