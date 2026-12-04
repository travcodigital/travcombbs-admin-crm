import { createClient } from "@/lib/supabase/server";
import { registerDmsFile } from "@/lib/workflow-engine";

/**
 * POST /api/dms/files — register an object already uploaded to `student-documents` (register_dms_file via the
 * workflow engine: Zod → signed-in check → RPC with the user's session). Returns the new file row so the uploader
 * can show it at once.
 *
 * A Route Handler rather than a Server Action on purpose: actions are queued one at a time per browser tab and
 * `revalidatePath` made each one wait for a full student-page render, which is what left uploads spinning. The
 * client refreshes the page itself after the file is saved.
 */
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
  const { data: file } = await supabase.from("student_dms_files").select("*").eq("id", result.data).maybeSingle();
  return Response.json({ ok: true, data: { id: result.data, file: file ?? null } }, { headers: { "Cache-Control": "no-store" } });
}
