"use client";

import { createClient } from "@/lib/supabase/client";

export const ACCEPTED_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
export const ACCEPT_ATTR = ".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp";
const LIMITS = { "student-documents": 15 * 1024 * 1024, "payment-receipts": 10 * 1024 * 1024 } as const;

export type Bucket = keyof typeof LIMITS;

export function validateFile(file: File, bucket: Bucket): string | null {
  if (!(ACCEPTED_MIME as readonly string[]).includes(file.type)) return "Only PDF, JPEG, PNG or WebP files are allowed.";
  if (file.size > LIMITS[bucket]) return `File is larger than ${LIMITS[bucket] / 1024 / 1024} MB.`;
  if (file.size === 0) return "File is empty.";
  return null;
}

export function safeFileName(name: string) {
  const dot = name.lastIndexOf(".");
  const base = (dot > 0 ? name.slice(0, dot) : name).normalize("NFKD").replace(/[^a-zA-Z0-9-_]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "file";
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "bin";
  return `${base}.${ext}`;
}

/**
 * Direct browser → private bucket upload. Storage RLS only accepts the path while the
 * document is pending_upload/rejected (or the fee is due/partial), so locks hold here too.
 */
export async function uploadToBucket(bucket: Bucket, path: string, file: File) {
  const supabase = createClient();
  const { error } = await supabase.storage.from(bucket).upload(path, file, { contentType: file.type, upsert: false, cacheControl: "60" });
  if (error) {
    const msg = /row-level security|unauthorized|403/i.test(error.message)
      ? `Upload blocked: this item is locked or you don't have access. (${error.message})`
      : error.message;
    return { ok: false as const, message: msg };
  }
  return { ok: true as const };
}

export function formatBytes(n: number | null | undefined) {
  if (!n) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
