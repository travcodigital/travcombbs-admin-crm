import { createClient } from "@/lib/supabase/server";
import { extractDocument, OcrError, type OcrFields } from "@/lib/ocr";
import { registerTravelDocument, saveTravelDocumentOcr } from "@/lib/workflow-engine";
import { flightSegments, type TravelDocType } from "@/lib/travel-docs";

/**
 * POST /api/ocr/extract — { studentId, docType: 'flight_ticket' | 'visa', storagePath, fileName, mimeType }
 *
 * 1. Records the file the browser already uploaded to the private `student-documents` bucket (register_travel_document,
 *    user-scoped). From here on the file is saved whatever happens to the scan; posting the same path again (Retry)
 *    returns the same record and scans it again.
 * 2. Downloads the bytes with the user's session (storage RLS) and asks Gemini for strict JSON (30-second limit).
 *    034: flight tickets come back with every leg in `segments`; the summary fields are derived from the legs.
 * 3. Saves the outcome (save_travel_document_ocr): 'extracted', or 'failed' / 'manual' with a readable reason.
 *
 * Responds `{ ok: true, data: { record, warning } }` once the record is saved — `warning` is set when the details
 * must be entered by hand — or `{ ok: false, error }` when the file could not be recorded at all.
 * A Route Handler (not a Server Action) so the request is not queued behind other actions or a page re-render.
 */
export const maxDuration = 60;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Always answers JSON: an unexpected throw becomes a readable error the card shows with Retry (never an HTML 500). */
export async function POST(request: Request) {
  try {
    return await scan(request);
  } catch (cause) {
    console.error("[ocr] extract route", cause);
    return json({ ok: false, error: { code: "INTERNAL", message: "The scan could not be completed on the server. Retry, or enter the details manually." } }, 500);
  }
}

async function scan(request: Request) {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return json({ ok: false, error: { code: "VALIDATION_FAILED", message: "Invalid scan request." } }, 400);
  }

  const registered = await registerTravelDocument(input);
  if (!registered.ok) {
    const code = registered.error.code;
    return json(registered, code === "UNAUTHENTICATED" ? 401 : code === "VALIDATION_FAILED" ? 400 : 422);
  }
  const record = registered.data;
  const docType = (input as { docType: TravelDocType }).docType;

  let outcome: { status: "extracted" | "failed" | "manual"; fields?: OcrFields; raw?: unknown; error?: string };
  try {
    const supabase = await createClient();
    const { data: blob, error } = await supabase.storage.from("student-documents").download(record.storage_path);
    if (error || !blob) throw new OcrError("The uploaded file could not be opened for reading. Retry, or enter the details manually.", "failed");
    const result = await extractDocument(docType, await blob.arrayBuffer(), record.mime_type);
    outcome = { status: "extracted", fields: result.fields, raw: result.raw };
  } catch (cause) {
    const error = cause instanceof OcrError ? cause : new OcrError("Reading the document failed. Retry, or enter the details manually.", "failed");
    if (!(cause instanceof OcrError)) console.error("[ocr] extract", cause);
    outcome = { status: error.kind === "unavailable" ? "manual" : "failed", error: error.message,
      raw: { error: error.kind, at: new Date().toISOString() } };
  }

  const saved = await saveTravelDocumentOcr({ docType, recordId: record.id, status: outcome.status, fields: outcome.fields ?? {},
    raw: outcome.raw, error: outcome.error ?? null });
  if (!saved.ok) {
    // The file and its record exist; only the scan result was not stored. Show the record so details can be typed in.
    return json({ ok: true, data: { record, warning: `The file is saved, but the scan result could not be stored (${saved.error.message}). Retry the scan or enter the details manually.` } });
  }
  // 034: the legs must come back on the saved row. If the database dropped them (e.g. a database without
  // 034_flight_ticket_segments, whose writer keeps only text fields), say so instead of silently showing a direct flight.
  const readLegs = Array.isArray(outcome.fields?.segments) ? outcome.fields.segments.length : 0;
  if (docType === "flight_ticket" && outcome.status === "extracted" && readLegs > 1 && flightSegments(saved.data).length === 0) {
    console.error(`[ocr] ${readLegs} flight legs were read but the saved record has none — is migration 034_flight_ticket_segments applied?`);
    return json({ ok: true, data: { record: saved.data, warning: `${readLegs} flight legs were read, but the database did not store them. `
      + "The route is shown from the ticket summary; open Edit Flight to complete the legs, or ask an admin to apply the 034 flight-legs migration." } });
  }
  return json({ ok: true, data: { record: saved.data, warning: outcome.status === "extracted" ? null : outcome.error ?? null } });
}
