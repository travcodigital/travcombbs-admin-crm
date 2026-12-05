/**
 * Exact template rendering for affidavits (pure; no server-only imports so `npm run test:unit` drives it directly).
 *
 * The tokenized Word template (built by scripts/tokenize-affidavit-templates.mjs) is filled in place with
 * docxtemplater: only the tag runs change, so every font, size, numbering, table, spacing and page setting is kept.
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

/**
 * Tags in a template: `{key}` value · `{#flag}` / `{^flag}` / `{/flag}` condition on a boolean · `{#name_rows}` …
 * `{/name_rows}` loop over an array of rows (section names ending in `_rows`; tags inside it are the row's keys).
 */
const TAG = /\{([#^/]?)([a-z][a-z0-9_]*)\}/g;
const isLoop = (name: string) => name.endsWith("_rows");

/** Data for one render: values (strings), condition flags (booleans) and loop rows (arrays of string records). */
export type { AffidavitRenderData } from "@/lib/affidavits/registry";
import type { AffidavitRenderData } from "@/lib/affidavits/registry";

type Condition = { flag: string; inverted: boolean };
type TemplateTags = {
  values: string[];
  flags: string[];
  loops: Record<string, string[]>;
  /** Per value: the conditions around each of its occurrences ([] = printed unconditionally). */
  occurrences: Record<string, Condition[][]>;
};

function templateTags(text: string): TemplateTags {
  const values = new Set<string>(), flags = new Set<string>(), loops: Record<string, Set<string>> = {};
  const occurrences: Record<string, Condition[][]> = {};
  const stack: { name: string; inverted: boolean }[] = [];
  for (const [, kind, name] of text.matchAll(TAG)) {
    if (kind === "#" || kind === "^") {
      if (isLoop(name)) loops[name] ??= new Set();
      else flags.add(name);
      stack.push({ name, inverted: kind === "^" });
    } else if (kind === "/") {
      if (stack.pop()?.name !== name) throw new AffidavitRenderError("TEMPLATE_INVALID", `The affidavit template has an unbalanced {/${name}} tag.`);
    } else {
      const loop = [...stack].reverse().find((s) => isLoop(s.name));
      if (loop) loops[loop.name].add(name);
      else {
        values.add(name);
        (occurrences[name] ??= []).push(stack.map((s) => ({ flag: s.name, inverted: s.inverted })));
      }
    }
  }
  if (stack.length) throw new AffidavitRenderError("TEMPLATE_INVALID", `The affidavit template leaves {#${stack.at(-1)!.name}} open.`);
  return { values: [...values], flags: [...flags], loops: Object.fromEntries(Object.entries(loops).map(([k, v]) => [k, [...v]])), occurrences };
}

/** A value is needed when at least one of its occurrences is printed with these flags. */
const printed = (tags: TemplateTags, data: AffidavitRenderData, key: string) =>
  (tags.occurrences[key] ?? [[]]).some((conds) => conds.every((c) => data[c.flag] === !c.inverted));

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

/** The distinct `{value}` keys of a template (outside loops), in first-appearance order. Throws if it does not parse. */
export function listTemplatePlaceholders(template: Uint8Array): string[] {
  return templateTags(documentText(template)).values;
}

/** Every tag of a template: values, condition flags and loops (with each loop's row keys). */
export function inspectTemplate(template: Uint8Array): TemplateTags {
  return templateTags(documentText(template));
}

/** Every string that may legitimately appear in the output (for the leak check). */
const flatValues = (data: AffidavitRenderData) => Object.values(data).flatMap((v) =>
  typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap((row) => Object.values(row)) : []);

/**
 * Fills the template with `data`. Every flag must be a boolean; every value that is printed (outside a condition, or
 * inside one that is on) must be a non-empty string; every loop row a record with a non-empty string for each of the
 * loop's keys. The output must be a valid, re-openable .docx whose text contains no leftover tag or "undefined".
 */
export function renderAffidavitDocx(template: Uint8Array, data: AffidavitRenderData): Buffer {
  const tags = inspectTemplate(template);
  const badFlags = tags.flags.filter((k) => typeof data[k] !== "boolean");
  const missing = [
    ...tags.values.filter((k) => !badFlags.length && printed(tags, data, k) && (typeof data[k] !== "string" || (data[k] as string).trim() === "")),
    ...badFlags,
    ...Object.entries(tags.loops).filter(([k, keys]) => {
      const rows = data[k];
      return !Array.isArray(rows) || rows.some((row) => keys.some((key) => typeof row[key] !== "string" || row[key].trim() === ""));
    }).map(([k]) => k),
  ];
  if (missing.length) {
    throw new AffidavitRenderError("PLACEHOLDER_UNRESOLVED", `No value for: ${missing.join(", ")}.`, missing);
  }
  const doc = compile(template, (tag) => {
    throw new AffidavitRenderError("PLACEHOLDER_UNRESOLVED", `No value for: ${tag}.`, [tag]);
  });
  // A value that is not printed (its condition is off) is passed as "" so docxtemplater never sees undefined.
  const used = [...tags.values, ...tags.flags, ...Object.keys(tags.loops)];
  try {
    doc.render(Object.fromEntries(used.map((k) => [k, data[k] ?? ""])));
  } catch (e) {
    if (e instanceof AffidavitRenderError) throw e;
    throw new AffidavitRenderError("TEMPLATE_INVALID", `The affidavit could not be rendered: ${describeDocxtemplaterError(e)}`);
  }
  const output = doc.getZip().generate({ type: "nodebuffer", compression: "DEFLATE" }) as Buffer;
  verifyRenderedDocx(output, flatValues(data));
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
