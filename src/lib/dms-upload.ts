"use client";

import { createClient } from "@/lib/supabase/client";
import type { DmsFile, FileKind, Item, PaymentFileRole } from "@/lib/dms";
import { safeFileName, validateFile } from "@/lib/uploads";
import { emitCrmChange } from "@/lib/crm-sync-bus";
import { DOCUMENT_TABLES, PAYMENT_TABLES } from "@/lib/realtime-sync";

/**
 * DMS document upload, in two cancellable steps:
 *   1. Browser → private `student-documents` bucket over XHR (real progress events, true abort, stall timeout).
 *      Storage RLS (`dms_upload`) still decides whether the path may be written.
 *   2. POST /api/dms/files → workflow engine → `register_dms_file` RPC with the user's session.
 *
 * Registration deliberately does NOT go through a Server Action: Next runs Server Actions one at a time per
 * client and `revalidatePath` made every registration wait for a full re-render of the student page, so a slow
 * render (or a pending refresh/navigation ahead of it in the queue) left the upload spinner hanging with no
 * error. A Route Handler answers as soon as the row is written; the page refreshes afterwards in the background.
 */

export type UploadPhase = "uploading" | "registering";
export class UploadError extends Error {
  constructor(message: string, readonly phase: UploadPhase | "validation", readonly retryable = true) {
    super(message);
  }
}

const STALL_MS = 45_000;
const SESSION_MS = 15_000;
const REGISTER_MS = 30_000;

/** Some OS file pickers supply no MIME type (or a generic binary type). */
export function documentFile(file: File) {
  if (file.type && file.type !== "application/octet-stream") return file;
  const types: Record<string, string> = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
  const mime = types[file.name.split(".").pop()?.toLowerCase() ?? ""];
  return mime ? new File([file], file.name, { type: mime, lastModified: file.lastModified }) : file;
}

/** RFC 4122 v4 from getRandomValues (crypto.randomUUID is unavailable when the portal is opened over plain HTTP). */
export function uuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

/** Storage path checked by dms_path_matches(): dms/<student>/stage-<n>/<tab>/<item>/[apostille-]<uuid>-<name>. */
export function dmsPath(item: Pick<Item, "student_id" | "stage_number" | "tab_category" | "id">, file: File, kind: FileKind) {
  return `dms/${item.student_id}/stage-${item.stage_number}/${item.tab_category}/${item.id}/${kind === "apostille" ? "apostille-" : ""}${uuid()}-${safeFileName(file.name)}`;
}

function withDeadline<T>(promise: Promise<T>, ms: number, message: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new UploadError(message, "uploading")), ms); })])
    .finally(() => clearTimeout(timer));
}

async function accessToken() {
  const { data, error } = await withDeadline(createClient().auth.getSession(), SESSION_MS, "Could not confirm your sign-in. Check your connection and retry.");
  if (error || !data.session) throw new UploadError("Your session has expired. Sign in again, then retry.", "uploading", false);
  return data.session.access_token;
}

function storageMessage(status: number, body: string) {
  let message = body;
  try { const parsed = JSON.parse(body) as { message?: string; error?: string }; message = parsed.message ?? parsed.error ?? body; } catch { /* plain text */ }
  if (status === 403 || /row-level security|unauthorized/i.test(message))
    return "Upload blocked: this document is locked (Enrollment Activation pending) or not applicable.";
  if (status === 413 || /maximum allowed size|payload too large/i.test(message)) return "File is larger than the 15 MB limit.";
  if (status === 415 || /mime type/i.test(message)) return "Only PDF, JPEG, PNG or WebP files are allowed.";
  return message || `Storage error (${status}).`;
}

/** Upload one object with progress. Resolves when Storage has stored it; rejects with a readable UploadError. */
export async function putObject(path: string, file: File, opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {}) {
  const token = await accessToken();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  const target = `${url}/storage/v1/object/student-documents/${path.split("/").map(encodeURIComponent).join("/")}`;
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let stall: ReturnType<typeof setTimeout> | undefined;
    const done = (fn: () => void) => { clearTimeout(stall); opts.signal?.removeEventListener("abort", onAbort); fn(); };
    const arm = () => { clearTimeout(stall); stall = setTimeout(() => { xhr.abort(); done(() => reject(new UploadError("The upload stalled. Check your connection and retry.", "uploading"))); }, STALL_MS); };
    const onAbort = () => { xhr.abort(); done(() => reject(new UploadError("Upload cancelled.", "uploading"))); };
    if (opts.signal?.aborted) return onAbort();
    opts.signal?.addEventListener("abort", onAbort);
    xhr.open("POST", target);
    xhr.setRequestHeader("authorization", `Bearer ${token}`);
    xhr.setRequestHeader("apikey", key);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.setRequestHeader("cache-control", "max-age=60");
    xhr.setRequestHeader("content-type", file.type);
    xhr.upload.onprogress = event => { arm(); if (event.lengthComputable) opts.onProgress?.(event.loaded / event.total); };
    xhr.onload = () => done(() => {
      // 409: this unique path is already stored (an earlier attempt finished after the connection dropped).
      if ((xhr.status >= 200 && xhr.status < 300) || xhr.status === 409) { opts.onProgress?.(1); resolve(); }
      else reject(new UploadError(storageMessage(xhr.status, xhr.responseText), "uploading", xhr.status !== 403));
    });
    xhr.onerror = () => done(() => reject(new UploadError("Network error while uploading. Check your connection and retry.", "uploading")));
    arm();
    xhr.send(file);
  });
}

export type RegisterInput = { p_item: string; p_path: string; p_name: string; p_mime: string; p_size: number; p_replace: string | null; p_payment?: string | null; p_role?: PaymentFileRole | null };

/** Register an uploaded object. Returns the new file row (current version) for immediate display. */
export async function registerObject(input: RegisterInput, signal?: AbortSignal): Promise<{ id: string; file: DmsFile | null }> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), REGISTER_MS);
  const abort = () => timeout.abort();
  signal?.addEventListener("abort", abort);
  try {
    const response = await fetch("/api/dms/files", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
      signal: timeout.signal, cache: "no-store", redirect: "manual",
    });
    if (response.type === "opaqueredirect" || response.status === 401) throw new UploadError("Your session has expired. Sign in again, then retry.", "registering", false);
    const body = await response.json().catch(() => null) as { ok: true; data: { id: string; file: DmsFile | null } } | { ok: false; error: { code: string; message: string } } | null;
    if (!body) throw new UploadError(`Saving the file record failed (${response.status}). Retry.`, "registering");
    if (!body.ok) throw new UploadError(body.error.message, "registering", !["STAGE_LOCKED", "FORBIDDEN", "NOT_FOUND", "VALIDATION_FAILED", "FILE_REQUIRED", "NOT_APPLICABLE"].includes(body.error.code));
    // Real-time sync: every section of this student (and Visa / Finance for payment files) refreshes, in this tab
    // through the local bus and in other tabs through BroadcastChannel, ahead of the Supabase Realtime event.
    emitCrmChange({ studentId: body.data.file?.student_id ?? null, tables: body.data.file?.payment_id ? PAYMENT_TABLES : DOCUMENT_TABLES });
    return body.data;
  } catch (cause) {
    if (cause instanceof UploadError) throw cause;
    if (timeout.signal.aborted) throw new UploadError(signal?.aborted ? "Upload cancelled." : "Saving the file record timed out. Retry.", "registering");
    throw new UploadError("Network error while saving the file record. Retry.", "registering");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** Validate a selection and normalise its MIME type. Throws a non-retryable UploadError when it is not acceptable. */
export function prepareFile(selection: File) {
  const file = documentFile(selection);
  const error = validateFile(file, "student-documents");
  if (error) throw new UploadError(error, "validation", false);
  return file;
}
