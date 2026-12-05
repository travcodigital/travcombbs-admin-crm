/**
 * Standardized download filenames: `Student-name-document-name[-n].ext` — only the very first letter (the student
 * name's) is capitalised; everything else stays lowercase and hyphen-separated.
 * Applied ONLY when a file is downloaded (signed-URL `download` option / Content-Disposition); storage objects and
 * `file_name` columns are never renamed. Pure and dependency-free so it runs on the client, the server and in
 * `npm run test:unit`.
 */

const MIME_EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/gif": "gif",
};

/** Lowercase ASCII letters/digits joined by single hyphens; accents are folded, everything else is dropped. */
export function slugifySegment(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['\u2018\u2019`"]/g, "") // Mother's → mothers (no stray hyphen inside a word)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Uppercases only the first character when it is an ASCII letter ("prags-10th" → "Prags-10th"). */
export function capitalizeFirstLetter(value: string): string {
  return /^[a-z]/.test(value) ? value[0].toUpperCase() + value.slice(1) : value;
}

const baseName = (value: string) => value.split(/[\\/]/).pop() ?? value;

function extensionOf(name: string | null | undefined): string | null {
  if (!name) return null;
  const file = baseName(name);
  const dot = file.lastIndexOf(".");
  if (dot <= 0 || dot === file.length - 1) return null;
  const ext = file.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "");
  return ext && ext.length <= 5 ? ext : null;
}

/** Lowercase extension from the original name, then the storage path, then the MIME type; "bin" as a last resort. */
export function resolveExtension(fileName?: string | null, storagePath?: string | null, mimeType?: string | null): string {
  return extensionOf(fileName) ?? extensionOf(storagePath) ?? (mimeType ? MIME_EXTENSIONS[mimeType.toLowerCase()] : undefined) ?? "bin";
}

/** Original basename without extension or the upload prefixes our storage paths carry (uuid / timestamp). */
function originalStem(fileName?: string | null, storagePath?: string | null): string {
  const raw = baseName(fileName || storagePath || "");
  const dot = raw.lastIndexOf(".");
  const stem = dot > 0 ? raw.slice(0, dot) : raw;
  return stem
    .replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-?/i, "")
    .replace(/^\d{10,}-/, "");
}

export type DownloadNameInput = {
  studentName: string | null | undefined;
  /** Clean document title (e.g. "Class 10th Marksheet", "NEET Scorecard"). Empty → original basename is used. */
  documentName?: string | null;
  /** Original uploaded name, e.g. "IMG_20261205_103455.PDF". */
  fileName?: string | null;
  storagePath?: string | null;
  mimeType?: string | null;
  /** 1-based position among files of the same document; 2+ appends "-2", "-3"… */
  index?: number;
  /** Extra suffix for older versions, e.g. "v1". */
  suffix?: string | null;
};

const MAX_STEM = 120;

export function buildDownloadFilename(input: DownloadNameInput): string {
  const student = slugifySegment(input.studentName) || "student";
  const document = slugifySegment(input.documentName) || slugifySegment(originalStem(input.fileName, input.storagePath)) || "document";
  const parts = [student, document];
  if (input.index && input.index > 1) parts.push(String(Math.floor(input.index)));
  const suffix = slugifySegment(input.suffix);
  if (suffix) parts.push(suffix);
  const stem = parts.join("-").replace(/-+/g, "-").slice(0, MAX_STEM).replace(/-$/, "");
  return `${capitalizeFirstLetter(stem)}.${resolveExtension(input.fileName, input.storagePath, input.mimeType)}`;
}

/** 1-based position of `target` in `siblings` after a stable sort (unknown target → 1). */
export function siblingIndex<T>(siblings: readonly T[], target: (item: T) => boolean, order: (a: T, b: T) => number): number {
  const index = [...siblings].sort(order).findIndex(target);
  return index < 0 ? 1 : index + 1;
}

/**
 * Server-side guard for a client-supplied download name: keeps it a single, plain `stem.ext` (no paths, quotes or
 * control characters) so it is safe in a signed-URL `download` option or a Content-Disposition header. A leading
 * capital (the standardized student-name initial) is kept, so the server never lowercases it back.
 */
export function safeDownloadName(name: string | null | undefined): string | null {
  if (!name) return null;
  const file = baseName(name);
  const dot = file.lastIndexOf(".");
  const rawStem = dot > 0 ? file.slice(0, dot) : file;
  const slug = slugifySegment(rawStem).slice(0, MAX_STEM);
  if (!slug) return null;
  const stem = /^[^A-Za-z0-9]*[A-Z]/.test(rawStem) ? capitalizeFirstLetter(slug) : slug;
  return `${stem}.${extensionOf(file) ?? "bin"}`;
}
