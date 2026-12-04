import { archiveTravelDocument } from "@/lib/workflow-engine";

/**
 * POST /api/ocr/archive — { studentId, docType: 'flight_ticket' | 'visa' }
 *
 * "Delete" on the Travel & Flight / Visa cards (035). Soft-archives the student's current record through
 * archive_travel_document (user-scoped, via the workflow engine: Zod → signed-in check → RPC): the row becomes
 * is_current = false, its file stays in storage and the removal is logged. Nothing is hard-deleted.
 *
 * Responds `{ ok: true, data: { archived, record_id, file } }` — also when nothing was current (idempotent) —
 * or `{ ok: false, error }` with 400 / 401 / 404 / 422.
 */
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return json({ ok: false, error: { code: "VALIDATION_FAILED", message: "Invalid request." } }, 400);
  }
  try {
    const result = await archiveTravelDocument(input);
    if (!result.ok) {
      const code = result.error.code;
      return json(result, code === "UNAUTHENTICATED" ? 401 : code === "VALIDATION_FAILED" ? 400 : code === "NOT_FOUND" ? 404 : 422);
    }
    return json(result);
  } catch (cause) {
    console.error("[ocr] archive route", cause);
    return json({ ok: false, error: { code: "INTERNAL", message: "The document could not be removed. Retry." } }, 500);
  }
}
