import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { registerDmsFile } from "@/lib/workflow-engine";
import { runParentDocOcr } from "@/lib/parent-ocr";

/**
 * POST /api/dms/files — register an object already uploaded to `student-documents` (register_dms_file via the
 * workflow engine: Zod → signed-in check → RPC with the user's session). Returns the new file row so the uploader
 * can show it at once.
 *
 * A Route Handler rather than a Server Action on purpose: actions are queued one at a time per browser tab and
 * `revalidatePath` made each one wait for a full student-page render, which is what left uploads spinning. The
 * client refreshes the page itself after the file is saved.
 *
 * 049 + 050 + 051: an upload / replacement of an identity document (Student / Mother / Father × Aadhaar / PAN / Passport, and the
 * Student's Class 12th Marksheet) gets a
 * 'pending' extraction in the same transaction (database trigger); the OCR read then runs after the response (`after`,
 * same user session), so the upload itself never waits for OCR. `parentOcr` tells the uploader a read has started.
 */
export const maxDuration = 60;

export async function POST(request: Request) {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return Response.json({ ok: false, error: { code: "VALIDATION_FAILED", message: "Invalid upload request." } }, { status: 400 });
  }
  const result = await registerDmsFile(input);
  if (!result.ok) {
    const status = result.error.code === "UNAUTHENTICATED" ? 401 : result.error.code === "VALIDATION_FAILED" ? 400 : 422;
    return Response.json(result, { status, headers: { "Cache-Control": "no-store" } });
  }
  const supabase = await createClient();
  const [{ data: file }, { data: pending }] = await Promise.all([
    supabase.from("student_dms_files").select("*").eq("id", result.data).maybeSingle(),
    supabase.from("student_parent_doc_extractions").select("id, student_id, person_role, document_type, status")
      .eq("dms_file_id", result.data).eq("status", "pending").maybeSingle(),
  ]);
  if (pending) {
    after(async () => {
      const outcome = await runParentDocOcr({ studentId: pending.student_id, dmsFileId: result.data, personRole: pending.person_role,
        documentType: pending.document_type }).catch(() => null);
      if (!outcome?.ok) console.error("[parent-ocr] background read did not complete", outcome ? outcome.error.code : "error");
    });
  }
  return Response.json({ ok: true, data: { id: result.data, file: file ?? null,
    parentOcr: pending ? { extractionId: pending.id, status: "pending" as const } : null } }, { headers: { "Cache-Control": "no-store" } });
}
