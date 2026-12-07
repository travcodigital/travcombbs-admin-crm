import { runParentDocOcr } from "@/lib/parent-ocr";

/**
 * POST /api/ocr/parent-identity — { studentId, dmsFileId, personRole: 'student' | 'mother' | 'father', documentType: 'aadhaar' | 'pan' | 'passport' | 'marksheet' (Student only) }
 *
 * 049 + 050: (re)reads one identity document (Student / Mother / Father) already uploaded to Stage 1 → Document Collection (the canonical
 * student_dms_files row; no second upload). Same OCR provider, session and storage access as /api/ocr/extract.
 * Uploads start this automatically (/api/dms/files); this route is the Retry / "read files uploaded before 049" path.
 *
 * Responds `{ ok: true, data: { extraction, warning } }` once the result is stored (a failed read is stored too, with a
 * warning, so the details can be typed in), or `{ ok: false, error }` when the read could not be started.
 * A Route Handler (not a Server Action) so it is not queued behind other actions or a page re-render.
 */
export const maxDuration = 60;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return json({ ok: false, error: { code: "VALIDATION_FAILED", message: "Invalid scan request." } }, 400);
  }
  try {
    const result = await runParentDocOcr(input as Parameters<typeof runParentDocOcr>[0]);
    if (!result.ok) {
      const code = result.error.code;
      return json(result, code === "UNAUTHENTICATED" ? 401 : code === "VALIDATION_FAILED" ? 400 : code === "NOT_FOUND" ? 404 : 422);
    }
    return json(result);
  } catch (cause) {
    // Never log the cause object: it may hold document text.
    console.error("[ocr] parent identity route", cause instanceof Error ? cause.name : "error");
    return json({ ok: false, error: { code: "INTERNAL", message: "The scan could not be completed on the server. Retry, or enter the details manually." } }, 500);
  }
}
