import { createClient } from "@/lib/supabase/server";
import { createSignedFileUrl } from "@/lib/workflow-engine";
import { requireStaff } from "@/lib/auth";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  const { id } = await params;
  const sb = await createClient();
  const { data } = await sb.from("student_refunds").select("receipt_path").eq("id", id).maybeSingle();
  if (!data?.receipt_path) return new Response("Receipt unavailable", { status: 404 });
  const signed = await createSignedFileUrl("payment-receipts", data.receipt_path, 60);
  if (!signed.ok) return new Response("Receipt unavailable", { status: 404 });
  return new Response(null, { status: 302, headers: { Location: signed.data.url, "Cache-Control": "private, no-store" } });
}
