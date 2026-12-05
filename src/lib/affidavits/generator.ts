import "server-only";

/**
 * Student Affidavit Generator (server-only).
 *
 *   prepareAffidavit  — the template's fields pre-filled from the student's CRM data (read under the user's RLS),
 *                       with the required fields the CRM cannot supply flagged for manual entry.
 *   generateAffidavit — validate every required value → fill the exact Word template (docxtemplater) → convert to
 *                       PDF with a real office engine when one is available → upload both to the private bucket
 *                       (affidavits/<student>/<id>/, insert-only policy) → record_student_affidavit (next version +
 *                       activity line, via the workflow engine). The student's CRM profile is never written.
 *
 * Student isolation: the student is loaded by id from the database on every call (no mutable student state is
 * cached between requests); only the immutable template files are cached.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { purgeStorageObjects } from "@/lib/storage-purge";
import { recordStudentAffidavit, type EngineResult } from "@/lib/workflow-engine";
import type { StudentGeneratedAffidavitRow } from "@/types/database";
import {
  AFFIDAVIT_TEMPLATES, affidavitEndpoints, applySavedNames, buildAffidavitRenderData, getAffidavitTemplate, nameDiversionPresets,
  nameDiversionProfilesFrom, nameDiversionRoleFrom, resolveAffidavitFields, templateAppliesTo, validateAffidavitValues,
  type AffidavitEndpoints, type AffidavitStudentContext, type AffidavitTemplate, type NameDiversionPresets, type NameDiversionProfiles,
  type ResolvedAffidavitField,
} from "@/lib/affidavits/registry";
import { dayKey } from "@/lib/utils";
import { AffidavitRenderError, DOCX_MIME, renderAffidavitDocx } from "@/lib/affidavits/render";
import { convertDocxToPdf } from "@/lib/affidavits/pdf";
import { slugifySegment } from "@/lib/download-filename";

const BUCKET = "student-documents";
export const AFFIDAVIT_TEMPLATE_DIR = path.join(process.cwd(), "templates", "affidavits");

type Fail = { ok: false; error: { code: string; message: string; fieldErrors?: Record<string, string[]> } };
const fail = (code: string, message: string, fieldErrors?: Record<string, string[]>): Fail => ({ ok: false, error: { code, message, fieldErrors } });

// ------------------------------------------------------------------------------------------------ Templates
const templateCache = new Map<string, Promise<Buffer>>();
/** The tokenized template's bytes (immutable files, so caching them never mixes student data). */
export function loadTemplateFile(template: AffidavitTemplate): Promise<Buffer> {
  let file = templateCache.get(template.templateFile);
  if (!file) {
    file = fs.readFile(path.join(AFFIDAVIT_TEMPLATE_DIR, template.templateFile));
    file.catch(() => templateCache.delete(template.templateFile));
    templateCache.set(template.templateFile, file);
  }
  return file;
}

// ------------------------------------------------------------------------------------------------ Student context
const STUDENT_COLUMNS = "id, full_name, gender, date_of_birth, nationality, passport_number, address, city, state, course, intake, academic_year, " +
  "father_name, mother_name, father_phone, mother_phone, aadhaar_number, university_id";

type LoadedStudent = { ctx: AffidavitStudentContext; countryCode: string | null; studentName: string; profiles: NameDiversionProfiles };

/** 043: this student's saved Name Diversion Details (all empty when none are saved or 043 is not applied yet). */
async function loadNameDiversionProfiles(supabase: Awaited<ReturnType<typeof createClient>>, studentId: string): Promise<NameDiversionProfiles> {
  const { data, error } = await supabase.from("student_name_diversion_profiles")
    .select("person_role, passport_name, aadhaar_name, pan_name, bank_statement_name").eq("student_id", studentId);
  if (error) console.error("[affidavits] name diversion details unavailable", error.message);
  return nameDiversionProfilesFrom(error ? [] : (data ?? []).filter(Boolean));
}

/** Fresh read of one student (and their university) under the caller's RLS. null = not found / not visible. */
async function loadStudentContext(supabase: Awaited<ReturnType<typeof createClient>>, studentId: string): Promise<LoadedStudent | null> {
  const { data: student, error } = await supabase.from("students").select(STUDENT_COLUMNS).eq("id", studentId).maybeSingle();
  if (error || !student) return null;
  const row = student as unknown as AffidavitStudentContext["student"] & { university_id: string };
  const { data: uni } = await supabase.from("v_university_catalog").select("name, short_name, city, country_code, country_name")
    .eq("id", row.university_id).maybeSingle();
  const { university_id: _u, ...studentFields } = row;
  void _u;
  const profiles = await loadNameDiversionProfiles(supabase, studentId);
  return {
    ctx: { student: studentFields, university: uni ?? null, today: dayKey(new Date()), nameDiversion: { role: "student", profiles } },
    countryCode: uni?.country_code ?? null,
    studentName: row.full_name ?? "",
    profiles,
  };
}

// ------------------------------------------------------------------------------------------------ Prepare
export type AffidavitTemplateSummary = Pick<AffidavitTemplate, "slug" | "name" | "description" | "dmsCode" | "dmsRule"> & { applicable: boolean };

export type PreparedAffidavit = {
  template: Pick<AffidavitTemplate, "slug" | "name" | "description" | "countryScope">;
  studentId: string;
  /** All fields in template order, with the CRM suggestion (value "" + source "manual" when the CRM has none). */
  fields: ResolvedAffidavitField[];
  /** Required fields still empty after CRM pre-fill (must be entered before generating). */
  missingRequiredFields: string[];
  optionalFields: string[];
  /** Earlier versions of this template for the student, newest first. */
  history: AffidavitVersionSummary[];
  /** 043, Name Diversion only: the saved names and every person's / deponent's suggestions. */
  nameDiversion: NameDiversionPresets | null;
};

export type AffidavitVersionSummary = Omit<StudentGeneratedAffidavitRow, "input_snapshot" | "docx_storage_path" | "pdf_storage_path"> & {
  endpoints: AffidavitEndpoints;
};
export { affidavitEndpoints, type AffidavitEndpoints } from "@/lib/affidavits/registry";

function summarize(row: StudentGeneratedAffidavitRow): AffidavitVersionSummary {
  const { input_snapshot: _s, docx_storage_path: _d, pdf_storage_path: _p, ...rest } = row;
  void _s; void _d; void _p;
  return { ...rest, docx_file_size: Number(rest.docx_file_size), pdf_file_size: rest.pdf_file_size === null ? null : Number(rest.pdf_file_size),
    endpoints: affidavitEndpoints(row) };
}

const prepareInput = z.object({ studentId: z.uuid(), templateSlug: z.string().min(1).max(80) });

/** Templates offered for the student (applicable = the template's fixed text fits the student's country). */
export async function listAffidavitTemplates(studentId: string): Promise<EngineResult<AffidavitTemplateSummary[]>> {
  if (!z.uuid().safeParse(studentId).success) return fail("VALIDATION_FAILED", "Invalid student.");
  const supabase = await createClient();
  const loaded = await loadStudentContext(supabase, studentId);
  if (!loaded) return fail("NOT_FOUND", "Student not found.");
  return { ok: true, data: AFFIDAVIT_TEMPLATES.map((t) => ({ slug: t.slug, name: t.name, description: t.description, dmsCode: t.dmsCode, dmsRule: t.dmsRule, applicable: templateAppliesTo(t, loaded.countryCode) })) };
}

export async function prepareAffidavit(studentId: string, templateSlug: string): Promise<EngineResult<PreparedAffidavit>> {
  const parsed = prepareInput.safeParse({ studentId, templateSlug });
  if (!parsed.success) return fail("VALIDATION_FAILED", "Invalid student or template.");
  const template = getAffidavitTemplate(parsed.data.templateSlug);
  if (!template) return fail("NOT_FOUND", "Unknown affidavit template.");
  const supabase = await createClient();
  const loaded = await loadStudentContext(supabase, parsed.data.studentId);
  if (!loaded) return fail("NOT_FOUND", "Student not found.");
  if (!templateAppliesTo(template, loaded.countryCode)) {
    return fail("TEMPLATE_NOT_APPLICABLE", `${template.name} is only for students of ${scopeLabel(template)}.`);
  }
  const fields = resolveAffidavitFields(template, loaded.ctx);
  const { data: history } = await supabase.from("student_generated_affidavits").select("*")
    .eq("student_id", parsed.data.studentId).eq("template_slug", template.slug).order("version", { ascending: false });
  return {
    ok: true,
    data: {
      template: { slug: template.slug, name: template.name, description: template.description, countryScope: template.countryScope },
      studentId: parsed.data.studentId,
      fields,
      missingRequiredFields: fields.filter((f) => f.required && !f.value).map((f) => f.key),
      optionalFields: fields.filter((f) => !f.required).map((f) => f.key),
      history: ((history ?? []) as StudentGeneratedAffidavitRow[]).map(summarize),
      nameDiversion: template.slug === "name-diversion" ? nameDiversionPresets(loaded.ctx, loaded.profiles) : null,
    },
  };
}

const scopeLabel = (t: AffidavitTemplate) => (t.countryScope === "all" ? "every country" : t.countryScope.join(", "));

// ------------------------------------------------------------------------------------------------ Generate
export const generateAffidavitInput = z.object({
  studentId: z.uuid(),
  templateSlug: z.string().min(1).max(80),
  values: z.record(z.string(), z.union([z.string().max(2000), z.null()])),
});
export type GenerateAffidavitInput = z.input<typeof generateAffidavitInput>;

export type GeneratedAffidavit = AffidavitVersionSummary & { pdfMessage: string | null };

export async function generateAffidavit(input: GenerateAffidavitInput): Promise<EngineResult<GeneratedAffidavit>> {
  const parsed = generateAffidavitInput.safeParse(input);
  if (!parsed.success) return fail("VALIDATION_FAILED", parsed.error.issues[0]?.message ?? "Invalid input.");
  const { studentId, values } = parsed.data;
  const template = getAffidavitTemplate(parsed.data.templateSlug);
  if (!template) return fail("NOT_FOUND", "Unknown affidavit template.");

  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) return fail("UNAUTHENTICATED", "Your session has expired. Please sign in again.");

  // Always a fresh, server-side read of THIS student (the values below may only fill fields of this template).
  const loaded = await loadStudentContext(supabase, studentId);
  if (!loaded) return fail("NOT_FOUND", "Student not found.");
  if (!templateAppliesTo(template, loaded.countryCode)) {
    return fail("TEMPLATE_NOT_APPLICABLE", `${template.name} is only for students of ${scopeLabel(template)}.`);
  }

  // A key that is not sent falls back to the CRM suggestion; a key sent as "" / null stays empty (staff cleared it).
  // Name Diversion: suggestions follow the chosen person, and the document names are always that person's SAVED names.
  const role = nameDiversionRoleFrom(typeof values.subject_role === "string" ? values.subject_role : null) ?? "student";
  const ctx: AffidavitStudentContext = { ...loaded.ctx, nameDiversion: { role, profiles: loaded.profiles } };
  const resolved = Object.fromEntries(resolveAffidavitFields(template, ctx).map((f) => [f.key, f.value]));
  let merged: Record<string, unknown> = { ...resolved };
  for (const [key, value] of Object.entries(values)) merged[key] = value ?? "";
  merged = applySavedNames(template, merged, loaded.profiles);
  const check = validateAffidavitValues(template, merged);
  if (check.unknownKeys.length) {
    return fail("VALIDATION_FAILED", `Unknown fields for ${template.name}: ${check.unknownKeys.join(", ")}.`,
      Object.fromEntries(check.unknownKeys.map((k) => [k, ["Not a field of this affidavit."]])));
  }
  if (check.missingRequiredFields.length || Object.keys(check.errors).length) {
    const fieldErrors: Record<string, string[]> = {};
    const labels = new Map(template.fields.map((f) => [f.key, f.label]));
    for (const key of check.missingRequiredFields) fieldErrors[key] = [`${labels.get(key)} is required.`];
    for (const [key, message] of Object.entries(check.errors)) fieldErrors[key] = [message];
    return check.missingRequiredFields.length
      ? fail("REQUIRED_FIELDS_MISSING", `Fill in every required field before generating: ${check.missingRequiredFields.join(", ")}.`, fieldErrors)
      : fail("VALIDATION_FAILED", Object.values(check.errors)[0], fieldErrors);
  }

  // 1. DOCX from the exact template.
  let docx: Buffer;
  try {
    docx = renderAffidavitDocx(await loadTemplateFile(template), buildAffidavitRenderData(template, check.values));
  } catch (e) {
    if (e instanceof AffidavitRenderError) {
      console.error(`[affidavits] ${template.slug}: ${e.code} ${e.message}`);
      return fail(e.code === "PLACEHOLDER_UNRESOLVED" ? "REQUIRED_FIELDS_MISSING" : "TEMPLATE_ERROR", e.message,
        e.keys.length ? Object.fromEntries(e.keys.map((k) => [k, ["Required."]])) : undefined);
    }
    console.error(`[affidavits] ${template.slug}: template could not be read`, e);
    return fail("TEMPLATE_ERROR", "The affidavit template could not be loaded on the server.");
  }

  // 2. PDF (exact engine only; DOCX stays the source of truth when no engine is available).
  const stem = slugifySegment(template.slug) || "affidavit";
  const pdf = await convertDocxToPdf(docx, stem);

  // 3. Upload into a new, never-used folder (insert-only; a recorded version's folder can never be written again).
  const id = randomUUID();
  const folder = `affidavits/${studentId}/${id}/`;
  const docxPath = `${folder}${stem}.docx`;
  const pdfPath = pdf.status === "ready" ? `${folder}${stem}.pdf` : null;
  const uploaded: string[] = [];
  const upload = async (objectPath: string, body: Buffer, contentType: string) => {
    const { error } = await supabase.storage.from(BUCKET).upload(objectPath, body, { contentType, upsert: false, cacheControl: "0" });
    if (error) throw new Error(error.message);
    uploaded.push(`${BUCKET}/${objectPath}`);
  };
  try {
    await upload(docxPath, docx, DOCX_MIME);
    if (pdf.status === "ready" && pdfPath) await upload(pdfPath, pdf.pdf, "application/pdf");
  } catch (e) {
    console.error(`[affidavits] upload failed: ${e instanceof Error ? e.message : e}`);
    await purgeStorageObjects(uploaded);
    return fail("UPLOAD_FAILED", "The generated affidavit could not be saved to storage. Please retry.");
  }

  // 4. Version + activity line (one transaction in the database).
  const recorded = await recordStudentAffidavit({
    id, studentId, templateSlug: template.slug, affidavitName: template.name, inputSnapshot: check.values,
    docxPath, docxSize: docx.length, pdfPath, pdfSize: pdf.status === "ready" ? pdf.pdf.length : null,
    pdfStatus: pdf.status, pdfError: pdf.status === "ready" ? null : pdf.error,
  });
  if (!recorded.ok) {
    // Nothing references the uploaded files: remove them (system cleanup, like deleteStudentAction).
    await purgeStorageObjects(uploaded);
    return recorded;
  }
  return { ok: true, data: { ...summarize(recorded.data), pdfMessage: pdf.status === "ready" ? null : pdf.error } };
}
