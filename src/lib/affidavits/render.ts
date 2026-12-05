/**
 * Exact template rendering for affidavits (pure; no server-only imports so `npm run test:unit` drives it directly).
 *
 * The tokenized Word template is filled in place with docxtemplater: only the `{placeholder}` runs change, so every
 * font, size, bold/underline, numbering, spacing, text box and page setting of the original document is kept.
 * Nothing is ever rebuilt from HTML. A placeholder with no value is an error (never "undefined" or a raw `{tag}`),
 * and the generated package is re-opened and checked before it is returned.
 */
import Docxtemplater from "docxtemplater";
import PizZip from "pizzip";

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type AffidavitRenderErrorCode = "TEMPLATE_INVALID" | "PLACEHOLDER_UNRESOLVED" | "OUTPUT_INVALID";
export class AffidavitRenderError extends Error {
  readonly code: AffidavitRenderErrorCode;
  readonly keys: string[];
  constructor(code: AffidavitRenderErrorCode, message: string, keys: string[] = []) {
    super(message);
    this.name = "AffidavitRenderError";
    this.code = code;
    this.keys = keys;
  }
}

const PLACEHOLDER = /\{([a-z][a-z0-9_]*)\}/g;

function compile(template: Uint8Array, nullGetter?: (tag: string) => never): Docxtemplater<PizZip> {
  let zip: PizZip;
  try {
    zip = new PizZip(template);
  } catch {
    throw new AffidavitRenderError("TEMPLATE_INVALID", "The affidavit template is not a valid .docx file.");
  }
  try {
    return new Docxtemplater(zip, {
      paragraphLoop: true,
      linebreaks: false,
      nullGetter: nullGetter ? (part) => nullGetter(String(part.value)) : undefined,
    });
  } catch (e) {
    const detail = describeDocxtemplaterError(e);
    throw new AffidavitRenderError("TEMPLATE_INVALID", `The affidavit template has invalid placeholders: ${detail}`);
  }
}

function describeDocxtemplaterError(e: unknown): string {
  const errors = (e as { properties?: { errors?: { properties?: { explanation?: string } }[] } })?.properties?.errors;
  if (errors?.length) return errors.map((x) => x.properties?.explanation ?? "unknown").join("; ");
  return e instanceof Error ? e.message : String(e);
}

/** Visible text of the main document part (all runs joined), used for checks and tests. */
export function documentText(docx: Uint8Array): string {
  return compile(docx).getFullText();
}

/** The distinct `{placeholder}` keys of a template, in first-appearance order. Throws if the template does not parse. */
export function listTemplatePlaceholders(template: Uint8Array): string[] {
  const text = documentText(template);
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]))];
}

/**
 * Fills the template with `data` (placeholder → final document text). Every placeholder must have a non-empty
 * value; the output must be a valid, re-openable .docx whose text contains no leftover tag or "undefined".
 */
export function renderAffidavitDocx(template: Uint8Array, data: Record<string, string>): Buffer {
  const placeholders = listTemplatePlaceholders(template);
  const missing = placeholders.filter((k) => typeof data[k] !== "string" || data[k].trim() === "");
  if (missing.length) {
    throw new AffidavitRenderError("PLACEHOLDER_UNRESOLVED", `No value for: ${missing.join(", ")}.`, missing);
  }
  const doc = compile(template, (tag) => {
    throw new AffidavitRenderError("PLACEHOLDER_UNRESOLVED", `No value for: ${tag}.`, [tag]);
  });
  try {
    doc.render(Object.fromEntries(placeholders.map((k) => [k, data[k]])));
  } catch (e) {
    if (e instanceof AffidavitRenderError) throw e;
    throw new AffidavitRenderError("TEMPLATE_INVALID", `The affidavit could not be rendered: ${describeDocxtemplaterError(e)}`);
  }
  const output = doc.getZip().generate({ type: "nodebuffer", compression: "DEFLATE" }) as Buffer;
  verifyRenderedDocx(output, Object.values(data));
  return output;
}

/** Re-opens the generated package: required parts present, XML text free of tags and of "undefined"/"null" leaks. */
export function verifyRenderedDocx(docx: Uint8Array, values: readonly string[] = []): void {
  let zip: PizZip;
  try {
    zip = new PizZip(docx);
  } catch {
    throw new AffidavitRenderError("OUTPUT_INVALID", "The generated affidavit is not a valid .docx file.");
  }
  for (const part of ["[Content_Types].xml", "_rels/.rels", "word/document.xml"]) {
    if (!zip.file(part)) throw new AffidavitRenderError("OUTPUT_INVALID", `The generated affidavit is missing ${part}.`);
  }
  const text = documentText(docx);
  if (/[{}]/.test(text)) throw new AffidavitRenderError("OUTPUT_INVALID", "The generated affidavit still contains a placeholder.");
  const joined = values.join("\n");
  for (const leak of ["undefined", "null", "[object Object]", "NaN"]) {
    const present = /^\w+$/.test(leak) ? new RegExp(`\\b${leak}\\b`).test(text) : text.includes(leak);
    if (present && !joined.includes(leak)) {
      throw new AffidavitRenderError("OUTPUT_INVALID", `The generated affidavit contains “${leak}”.`);
    }
  }
}
