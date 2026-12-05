import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getAffidavitTemplate } from "@/lib/affidavits/registry";
import { buildDownloadFilename } from "@/lib/download-filename";
import { createSignedFileUrl } from "@/lib/workflow-engine";

/**
 * GET /api/affidavits/<id>/download?format=docx|pdf&mode=preview|download
 *
 * Signed-in staff only. The affidavit row is read under the caller's RLS, then the response redirects to a
 * 60-second signed URL of the private object (storage RLS checks access again). `download` names the file with the
 * standardized student-name helper: Prags-financial-sponsorship-affidavit.docx, "-v2" from the second version on.
 * `preview` serves it inline (PDF opens in the browser; Word files are handed to the OS by the browser).
 * `stream` returns the bytes from this origin (read with the caller's storage RLS) so the in-modal DOCX preview
 * renderer can load them without a cross-origin request; never cached.
 */
const query = z.object({
  format: z.enum(["docx", "pdf"]).default("pdf"),
  mode: z.enum(["preview", "download", "stream"]).default("download"),
});
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const noStore = { "Cache-Control": "no-store" };
const error = (status: number, code: string, message: string) =>
  Response.json({ ok: false, error: { code, message } }, { status, headers: noStore });

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return error(400, "VALIDATION_FAILED", "Invalid affidavit id.");
  const url = new URL(request.url);
  const parsed = query.safeParse({ format: url.searchParams.get("format") ?? undefined, mode: url.searchParams.get("mode") ?? undefined });
  if (!parsed.success) return error(400, "VALIDATION_FAILED", "Use format=docx|pdf and mode=preview|download|stream.");
  const { format, mode } = parsed.data;

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims?.sub) return error(401, "UNAUTHENTICATED", "Sign in to download affidavits.");

  const { data: row } = await supabase.from("student_generated_affidavits")
    .select("id, student_id, template_slug, affidavit_name, version, docx_storage_path, pdf_storage_path, pdf_status, pdf_error")
    .eq("id", id).maybeSingle();
  if (!row) return error(404, "NOT_FOUND", "Affidavit not found.");
  const objectPath = format === "pdf" ? row.pdf_storage_path : row.docx_storage_path;
  if (!objectPath) {
    return error(409, row.pdf_status === "failed" ? "PDF_FAILED" : "PDF_UNAVAILABLE", row.pdf_error ?? "No PDF was produced for this affidavit. Download the DOCX instead.");
  }

  if (mode === "stream") {
    const { data: blob, error: readError } = await supabase.storage.from("student-documents").download(objectPath);
    if (readError || !blob) return error(404, "NOT_FOUND", "File not found or access denied.");
    return new Response(blob.stream(), {
      headers: {
        ...noStore,
        "Content-Type": format === "pdf" ? "application/pdf" : DOCX_MIME,
        "Content-Disposition": `inline; filename="${row.template_slug}.${format}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  let downloadName: string | false = false;
  if (mode === "download") {
    const { data: student } = await supabase.from("students").select("full_name").eq("id", row.student_id).maybeSingle();
    downloadName = buildDownloadFilename({
      studentName: student?.full_name,
      documentName: getAffidavitTemplate(row.template_slug)?.downloadName ?? row.affidavit_name,
      fileName: objectPath,
      suffix: row.version > 1 ? `v${row.version}` : null,
    });
  }
  const signed = await createSignedFileUrl("student-documents", objectPath, 60, downloadName);
  if (!signed.ok) return error(404, "NOT_FOUND", "File not found or access denied.");
  return Response.redirect(signed.data.url, 302);
}
