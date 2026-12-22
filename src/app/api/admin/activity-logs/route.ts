import { CrmAuthError } from "@/lib/auth";
import { loadActivityLogs } from "@/lib/activity-logs";

/**
 * GET /api/admin/activity-logs?q=&category=&action=&actor=&from=&to=&page= — Owner only, read-only (055).
 * Checked by the proxy (/api/admin), by requireOwner() in the loader and by the database.
 */
const noStore = { "Cache-Control": "no-store" };
const fail = (status: number, code: string, message: string) => Response.json({ ok: false, error: { code, message } }, { status, headers: noStore });

export async function GET(request: Request) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  try {
    return Response.json({ ok: true, data: await loadActivityLogs(params, Number(params.page ?? 1)) }, { headers: noStore });
  } catch (e) {
    if (e instanceof CrmAuthError) return fail(e.status, e.code, e.message);
    console.error("[activity-logs]", e instanceof Error ? e.message : "read failed");
    return fail(503, "UNAVAILABLE", "The Activity Logs could not be loaded. Retry in a moment.");
  }
}
