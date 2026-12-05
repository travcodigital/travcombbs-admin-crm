import { createClient } from "@/lib/supabase/server";
import { createSignedFileUrl } from "@/lib/workflow-engine";
import { requireStaff } from "@/lib/auth";
import { buildDownloadFilename } from "@/lib/download-filename";

/**
 * GET /refunds/:id/receipt → 302 to a 60-second signed URL. Inline preview by default ("View Receipt");
 * `?download=1` serves it as an attachment named "<student>-refund-receipt.<ext>" (storage is never renamed).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  const { id } = await params;
  const download = new URL(request.url).searchParams.has("download");
  const sb = await createClient();
  const { data } = await sb.from("student_refunds").select("receipt_path, student_id").eq("id", id).maybeSingle();
  if (!data?.receipt_path) return new Response("Receipt unavailable", { status: 404 });
  let name: string | false = false;
  if (download) {
    const { data: student } = await sb.from("students").select("full_name").eq("id", data.student_id).maybeSingle();
    name = buildDownloadFilename({ studentName: student?.full_name, documentName: "Refund Receipt", storagePath: data.receipt_path });
  }
  const signed = await createSignedFileUrl("payment-receipts", data.receipt_path, 60, name);
  if (!signed.ok) return new Response("Receipt unavailable", { status: 404 });
  return new Response(null, { status: 302, headers: { Location: signed.data.url, "Cache-Control": "private, no-store" } });
}
