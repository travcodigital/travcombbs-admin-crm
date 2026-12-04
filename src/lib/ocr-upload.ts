"use client";

import { prepareFile, putObject, UploadError, uuid } from "@/lib/dms-upload";
import { safeFileName } from "@/lib/uploads";
import type { TravelDocRecord, TravelDocType } from "@/lib/travel-docs";
import type { NeetConfidence, NeetFieldKey, NeetFields } from "@/lib/neet";

/**
 * 033 ticket / visa upload, same pattern as DMS files:
 *   1. Browser → private `student-documents` bucket at ocr/<student>/<type>/<uuid>-<name> (XHR progress, abort, stall timeout).
 *   2. POST /api/ocr/extract → record saved, then read by OCR. Never a Server Action (they queue behind page renders).
 */
const EXTRACT_MS = 45_000; // server allows 30 s for the model; the rest covers download + saving.

export type ScanTarget = { path: string; name: string; mime: string };
export type ScanResult<T extends TravelDocType> = { record: TravelDocRecord<T>; warning: string | null };

export function ocrPath(studentId: string, docType: TravelDocType | "neet_scorecard", file: File) {
  return `ocr/${studentId}/${docType}/${uuid()}-${safeFileName(file.name)}`;
}

/** Validates the selection (PDF / JPEG / PNG / WebP, ≤ 15 MB) and returns it with a usable MIME type. */
export const prepareScanFile = prepareFile;

export async function uploadScanFile(studentId: string, docType: TravelDocType, file: File, opts: { onProgress?: (f: number) => void; signal?: AbortSignal } = {}): Promise<ScanTarget> {
  const path = ocrPath(studentId, docType, file);
  await putObject(path, file, opts);
  return { path, name: file.name, mime: file.type };
}

export async function extractScan<T extends TravelDocType>(studentId: string, docType: T, target: ScanTarget, signal?: AbortSignal): Promise<ScanResult<T>> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), EXTRACT_MS);
  const abort = () => timeout.abort();
  signal?.addEventListener("abort", abort);
  try {
    const response = await fetch("/api/ocr/extract", {
      method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", redirect: "manual", signal: timeout.signal,
      body: JSON.stringify({ studentId, docType, storagePath: target.path, fileName: target.name, mimeType: target.mime }),
    });
    if (response.type === "opaqueredirect" || response.status === 401) throw new UploadError("Your session has expired. Sign in again, then retry.", "registering", false);
    const body = await response.json().catch(() => null) as { ok: true; data: ScanResult<T> } | { ok: false; error: { code: string; message: string } } | null;
    if (!body) throw new UploadError(`Reading the document failed (${response.status}). Retry.`, "registering");
    if (!body.ok) throw new UploadError(body.error.message, "registering", !["VALIDATION_FAILED", "NOT_FOUND", "FORBIDDEN"].includes(body.error.code));
    return body.data;
  } catch (cause) {
    if (cause instanceof UploadError) throw cause;
    if (timeout.signal.aborted) throw new UploadError(signal?.aborted ? "Scan cancelled." : "Reading the document timed out. Retry — the file is already uploaded.", "registering");
    throw new UploadError("Network error while reading the document. Retry — the file is already uploaded.", "registering");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** 035: POST /api/ocr/archive — soft-archives the current ticket / visa ("Delete" on the card). Resolves once it is archived. */
export async function archiveScan(studentId: string, docType: TravelDocType): Promise<void> {
  let response: Response;
  try {
    response = await fetch("/api/ocr/archive", {
      method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", redirect: "manual",
      body: JSON.stringify({ studentId, docType }),
    });
  } catch {
    throw new UploadError("Network error while removing the document. Retry.", "registering");
  }
  if (response.type === "opaqueredirect" || response.status === 401) throw new UploadError("Your session has expired. Sign in again, then retry.", "registering", false);
  const body = await response.json().catch(() => null) as { ok: true } | { ok: false; error: { code: string; message: string } } | null;
  if (!body) throw new UploadError(`Removing the document failed (${response.status}). Retry.`, "registering");
  if (!body.ok) throw new UploadError(body.error.message, "registering");
}

// ---------------------------------------------------------------- 038: NEET scorecards
export type NeetScanTarget = ScanTarget & { size: number };
export type NeetScan = { fields: NeetFields; confidence: NeetConfidence; review: NeetFieldKey[]; warning: string | null };

/** Browser → private bucket at ocr/<student>/neet_scorecard/<uuid>-<name>. Nothing is recorded until the reviewed values are saved. */
export async function uploadNeetScorecard(studentId: string, file: File, opts: { onProgress?: (f: number) => void; signal?: AbortSignal } = {}): Promise<NeetScanTarget> {
  const path = ocrPath(studentId, "neet_scorecard", file);
  await putObject(path, file, opts);
  return { path, name: file.name, mime: file.type, size: file.size };
}

/** POST /api/ocr/extract (docType neet_scorecard) → OCR values to review. A failed read still resolves, with a warning and empty fields. */
export async function extractNeetScan(studentId: string, target: NeetScanTarget, signal?: AbortSignal): Promise<NeetScan> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), EXTRACT_MS);
  const abort = () => timeout.abort();
  signal?.addEventListener("abort", abort);
  try {
    const response = await fetch("/api/ocr/extract", {
      method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", redirect: "manual", signal: timeout.signal,
      body: JSON.stringify({ studentId, docType: "neet_scorecard", storagePath: target.path, mimeType: target.mime }),
    });
    if (response.type === "opaqueredirect" || response.status === 401) throw new UploadError("Your session has expired. Sign in again, then retry.", "registering", false);
    const body = await response.json().catch(() => null) as { ok: true; data: NeetScan } | { ok: false; error: { code: string; message: string } } | null;
    if (!body) throw new UploadError(`Reading the scorecard failed (${response.status}). Retry.`, "registering");
    if (!body.ok) throw new UploadError(body.error.message, "registering", body.error.code !== "VALIDATION_FAILED");
    return body.data;
  } catch (cause) {
    if (cause instanceof UploadError) throw cause;
    if (timeout.signal.aborted) throw new UploadError(signal?.aborted ? "Scan cancelled." : "Reading the scorecard timed out. Retry — the file is already uploaded.", "registering");
    throw new UploadError("Network error while reading the scorecard. Retry — the file is already uploaded.", "registering");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
