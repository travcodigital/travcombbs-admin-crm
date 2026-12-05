import "server-only";

/**
 * DOCX → PDF for generated affidavits, by a real office engine only (exact layout, tables, text boxes, signature
 * block). Never an HTML rebuild: when no engine is reachable the PDF is reported as `unavailable` (and the DOCX
 * stays fully usable) instead of producing a shifted lookalike.
 *
 * Converters, tried in this order (each only when configured / present):
 *   1. AFFIDAVIT_PDF_CONVERTER_URL — a Gotenberg LibreOffice route, e.g. https://gotenberg.internal/forms/libreoffice/convert
 *      (optional AFFIDAVIT_PDF_CONVERTER_TOKEN is sent as `Authorization: Bearer …`). Works on Vercel / serverless.
 *   2. A local LibreOffice binary (LIBREOFFICE_PATH, or `soffice` / `libreoffice` on PATH, or the usual install
 *      locations) — Render / Docker / a VM with LibreOffice installed.
 *   3. CLOUDCONVERT_API_KEY — CloudConvert's synchronous jobs API (DOCX → PDF). Works on Vercel / serverless.
 * All values are server-only environment variables; nothing here is exposed to the browser.
 */
import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export type PdfConversion =
  | { status: "ready"; pdf: Buffer; converter: PdfConverterId }
  | { status: "unavailable"; error: string }
  | { status: "failed"; error: string };

export type PdfConverterId = "gotenberg" | "libreoffice" | "cloudconvert";

const TIMEOUT_MS = 90_000;
const MAX_PDF_BYTES = 15 * 1024 * 1024;

export const PDF_UNAVAILABLE_MESSAGE =
  "PDF conversion is not configured on this server. The DOCX is ready to download. To also produce the PDF, install " +
  "LibreOffice (soffice) on the server, or set AFFIDAVIT_PDF_CONVERTER_URL (a Gotenberg /forms/libreoffice/convert " +
  "endpoint) or CLOUDCONVERT_API_KEY.";

export function isPdf(buffer: Uint8Array): boolean {
  return buffer.length > 5 && Buffer.from(buffer.subarray(0, 5)).toString("latin1") === "%PDF-";
}

function checkedPdf(buffer: Buffer, source: string): Buffer {
  if (!isPdf(buffer)) throw new Error(`${source} did not return a PDF.`);
  if (buffer.length > MAX_PDF_BYTES) throw new Error(`${source} returned a PDF larger than 15 MB.`);
  return buffer;
}

// ---------------------------------------------------------------------------------------------- 1. Gotenberg
async function viaGotenberg(url: string, docx: Buffer, fileStem: string): Promise<Buffer> {
  const form = new FormData();
  form.append("files", new Blob([new Uint8Array(docx)], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), `${fileStem}.docx`);
  const headers: Record<string, string> = {};
  const token = process.env.AFFIDAVIT_PDF_CONVERTER_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { method: "POST", body: form, headers, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`The PDF converter responded ${res.status}.`);
  return checkedPdf(Buffer.from(await res.arrayBuffer()), "The PDF converter");
}

// ---------------------------------------------------------------------------------------------- 2. Local LibreOffice
const LIBREOFFICE_CANDIDATES = [
  "/usr/bin/soffice", "/usr/bin/libreoffice", "/usr/local/bin/soffice", "/usr/lib/libreoffice/program/soffice",
  "/opt/libreoffice/program/soffice", "/snap/bin/libreoffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice",
  "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
];

async function isExecutable(file: string): Promise<boolean> {
  try {
    await fs.access(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The LibreOffice binary to use, or null when none is installed (e.g. Vercel). */
export async function findLibreOffice(): Promise<string | null> {
  const explicit = process.env.LIBREOFFICE_PATH;
  if (explicit) return (await isExecutable(explicit)) ? explicit : null;
  const fromPath = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)
    .flatMap((dir) => ["soffice", "libreoffice"].map((bin) => path.join(/*turbopackIgnore: true*/ dir, bin)));
  for (const candidate of [...fromPath, ...LIBREOFFICE_CANDIDATES]) {
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}

async function viaLibreOffice(binary: string, docx: Buffer, fileStem: string): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "travco-affidavit-"));
  try {
    const input = path.join(/*turbopackIgnore: true*/ dir, `${fileStem}.docx`);
    await fs.writeFile(input, docx);
    // A private profile per conversion: concurrent conversions never fight over LibreOffice's profile lock.
    const profile = pathToFileURL(path.join(/*turbopackIgnore: true*/ dir, "profile")).href;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(binary, [`-env:UserInstallation=${profile}`, "--headless", "--norestore", "--nolockcheck",
        "--convert-to", "pdf", "--outdir", dir, input], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HOME: dir } });
      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-500); });
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("LibreOffice timed out.")); }, TIMEOUT_MS);
      child.on("error", (e) => { clearTimeout(timer); reject(e); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`LibreOffice exited with code ${code}${stderr ? `: ${stderr.trim()}` : ""}.`));
      });
    });
    return checkedPdf(await fs.readFile(path.join(/*turbopackIgnore: true*/ dir, `${fileStem}.pdf`)), "LibreOffice");
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------------- 3. CloudConvert
type CloudConvertTask = { name?: string; status?: string; message?: string | null; result?: { files?: { url?: string }[] } };

async function viaCloudConvert(apiKey: string, docx: Buffer, fileStem: string): Promise<Buffer> {
  const res = await fetch("https://sync.api.cloudconvert.com/v2/jobs", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      tasks: {
        "import-docx": { operation: "import/base64", file: docx.toString("base64"), filename: `${fileStem}.docx` },
        "convert-pdf": { operation: "convert", input: "import-docx", input_format: "docx", output_format: "pdf" },
        "export-pdf": { operation: "export/url", input: "convert-pdf" },
      },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`CloudConvert responded ${res.status}.`);
  const body = (await res.json()) as { data?: { status?: string; tasks?: CloudConvertTask[] } };
  const tasks = body.data?.tasks ?? [];
  const failed = tasks.find((t) => t.status === "error");
  if (failed) throw new Error(`CloudConvert failed: ${failed.message ?? "conversion error"}.`);
  const url = tasks.find((t) => t.name === "export-pdf")?.result?.files?.[0]?.url;
  if (!url) throw new Error("CloudConvert returned no PDF.");
  const file = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!file.ok) throw new Error(`Downloading the CloudConvert PDF failed (${file.status}).`);
  return checkedPdf(Buffer.from(await file.arrayBuffer()), "CloudConvert");
}

// ---------------------------------------------------------------------------------------------- Entry point
/** Which converters this runtime can use right now (no secrets, ids only). */
export async function availablePdfConverters(): Promise<PdfConverterId[]> {
  const list: PdfConverterId[] = [];
  if (process.env.AFFIDAVIT_PDF_CONVERTER_URL) list.push("gotenberg");
  if (await findLibreOffice()) list.push("libreoffice");
  if (process.env.CLOUDCONVERT_API_KEY) list.push("cloudconvert");
  return list;
}

/**
 * Converts the generated DOCX with the first working converter. `fileStem` is a safe ASCII stem (no path).
 * Never throws: returns `unavailable` when nothing is configured, `failed` (with the reason) when every configured
 * converter failed.
 */
export async function convertDocxToPdf(docx: Buffer, fileStem: string): Promise<PdfConversion> {
  const stem = fileStem.replace(/[^a-z0-9-]/gi, "-").slice(0, 80) || "affidavit";
  const attempts: [PdfConverterId, () => Promise<Buffer>][] = [];
  const url = process.env.AFFIDAVIT_PDF_CONVERTER_URL;
  if (url) attempts.push(["gotenberg", () => viaGotenberg(url, docx, stem)]);
  const binary = await findLibreOffice();
  if (binary) attempts.push(["libreoffice", () => viaLibreOffice(binary, docx, stem)]);
  const cloudKey = process.env.CLOUDCONVERT_API_KEY;
  if (cloudKey) attempts.push(["cloudconvert", () => viaCloudConvert(cloudKey, docx, stem)]);
  if (!attempts.length) return { status: "unavailable", error: PDF_UNAVAILABLE_MESSAGE };

  const errors: string[] = [];
  for (const [id, convert] of attempts) {
    try {
      return { status: "ready", pdf: await convert(), converter: id };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.warn(`[affidavits] PDF conversion via ${id} failed: ${message}`);
      errors.push(message);
    }
  }
  return { status: "failed", error: `The PDF could not be produced (${errors.join(" ")}) The DOCX is ready to download.`.slice(0, 500) };
}
