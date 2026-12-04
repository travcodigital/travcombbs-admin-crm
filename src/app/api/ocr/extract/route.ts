import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { extractDocument, extractNeetScorecard, OcrError, type OcrFields } from "@/lib/ocr";
import { NEET_FIELD_KEYS, type NeetFields } from "@/lib/neet";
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
 *
 * 038: `docType: 'neet_scorecard'` only READS the uploaded scorecard (nothing is saved here): it answers
 * `{ ok: true, data: { fields, confidence, review, warning } }` so staff review the values in the NEET tab and save
 * them with save_neet_scorecard. Fields that could not be read confidently are null and listed in `review`.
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

  if ((input as { docType?: unknown } | null)?.docType === "neet_scorecard") return neetScan(input);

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

const neetScanInput = z.object({
  studentId: z.uuid(), docType: z.literal("neet_scorecard"), storagePath: z.string().min(1).max(500),
  mimeType: z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"], { error: "Only PDF, JPEG, PNG or WebP files are allowed." }),
});
const emptyNeet = () => Object.fromEntries(NEET_FIELD_KEYS.map((k) => [k, null])) as NeetFields;

/** 038: read a NEET scorecard the browser uploaded to ocr/<student>/neet_scorecard/. Read-only; storage RLS checks access. */
async function neetScan(input: unknown) {
  const parsed = neetScanInput.safeParse(input);
  if (!parsed.success) return json({ ok: false, error: { code: "VALIDATION_FAILED", message: parsed.error.issues[0]?.message ?? "Invalid scan request." } }, 400);
  const { studentId, storagePath, mimeType } = parsed.data;
  const prefix = `ocr/${studentId}/neet_scorecard/`;
  if (!storagePath.startsWith(prefix) || storagePath.length === prefix.length || storagePath.slice(prefix.length).includes("/")) {
    return json({ ok: false, error: { code: "VALIDATION_FAILED", message: "Invalid file path." } }, 400);
  }
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) return json({ ok: false, error: { code: "UNAUTHENTICATED", message: "Your session has expired. Please sign in again." } }, 401);

  try {
    const { data: blob, error } = await supabase.storage.from("student-documents").download(storagePath);
    if (error || !blob) throw new OcrError("The uploaded scorecard could not be opened for reading. Retry, or enter the details manually.", "failed");
    const result = await extractNeetScorecard(await blob.arrayBuffer(), mimeType);
    return json({ ok: true, data: { fields: result.fields, confidence: result.confidence, review: result.review, warning: null } });
  } catch (cause) {
    const error = cause instanceof OcrError ? cause : new OcrError("Reading the scorecard failed. Retry, or enter the details manually.", "failed");
    if (!(cause instanceof OcrError)) console.error("[ocr] neet extract", cause);
    // The file is uploaded either way: staff can still type the values in and save the record.
    return json({ ok: true, data: { fields: emptyNeet(), confidence: {}, review: [...NEET_FIELD_KEYS], warning: error.message } });
  }
}
