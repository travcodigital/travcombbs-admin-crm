import { createClient } from "@/lib/supabase/server";
import { exportDepartureGroup } from "@/lib/departures";

/**
 * GET /api/departures/export?group=<itinerary signature> — one Departure group's airport-coordinator .xlsx.
 * Signed-in staff only. The board is rebuilt under the caller's RLS on every request, so the sheet always holds the
 * latest current (verified / corrected) itineraries; a group that no longer exists answers 404.
 */
const noStore = { "Cache-Control": "no-store" };
const error = (status: number, code: string, message: string) => Response.json({ ok: false, error: { code, message } }, { status, headers: noStore });

export async function GET(request: Request) {
  const signature = new URL(request.url).searchParams.get("group")?.trim() ?? "";
  if (!signature || signature.length > 1000) return error(400, "VALIDATION_FAILED", "Choose a departure group.");
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims?.sub) return error(401, "UNAUTHENTICATED", "Sign in to download departure sheets.");

  const result = await exportDepartureGroup(signature);
  if (!result.ok) return error(404, "NOT_FOUND", result.error);
  return new Response(Buffer.from(result.bytes), {
    headers: {
      ...noStore,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${result.fileName}"`,
    },
  });
}
