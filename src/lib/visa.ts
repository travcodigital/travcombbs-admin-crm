import "server-only";

import { createClient } from "@/lib/supabase/server";
import { dayKey } from "@/lib/utils";
import { loadUniversityDirectory } from "@/lib/students";
import { chunks as chunk, readAll } from "@/lib/finance-master";
import type { AdmissionStage, DmsStep, Item, VisaRequirement } from "@/lib/dms";
import type { VisaRecord } from "@/lib/travel-docs";
import { deriveVisa, summarizeVisaRecord, type VisaStudent } from "@/lib/visa-model";
import { resolveVisaReadiness, type ReadinessFile, type ReadinessItem } from "@/lib/visa-readiness";

export type VisaBoard = {
  error: string | null;
  students: VisaStudent[];
  countries: { code: string; name: string }[];
  universities: { id: string; short: string; countryCode: string }[];
  today: string;
};

/** The board never shows the OCR payload, file or audit columns. */
type BoardVisa = Pick<VisaRecord, "student_id" | "visa_number" | "visa_type" | "issue_date" | "start_date" | "expiry_date">;

/**
 * Visa Operations board. Read-only and set-based: a handful of bulk queries over the same views the Student Profile
 * reads (stage progress, numbered steps, checklist items, current visa records) — never a copy of any of them.
 */
export async function loadVisaBoard(): Promise<VisaBoard> {
  const supabase = await createClient();
  const today = dayKey(new Date());
  const empty = (error: string): VisaBoard => ({ error, students: [], countries: [], universities: [], today });

  try {
    const [options, rows] = await Promise.all([
      loadUniversityDirectory(),
      readAll((from, to) => supabase.from("v_student_overview").select("id, student_code, full_name, status, course, intake, university_id, university_short_name, country_name, created_at")
        .neq("status", "refunded").order("created_at", { ascending: false }).order("id").range(from, to)),
    ]);
    if (options.error) return empty(options.error);
    const parts = chunk(rows.map((r) => r.id));
    const perPart = async <T,>(read: (part: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) =>
      (await Promise.all(parts.map((part) => readAll<T>((from, to) => read(part, from, to))))).flat();

    // Everything keyed by student id, at once. Files: ids and flags of current files only (matched to items below).
    const [stages, steps, visaRecords, requirements, readinessFiles] = await Promise.all([
      perPart<AdmissionStage>((part, from, to) => supabase.from("student_stage_progress").select("*").in("student_id", part).order("student_id").order("stage_number").range(from, to)),
      perPart<DmsStep>((part, from, to) => supabase.from("student_dms_steps").select("*").in("student_id", part).order("student_id").order("display_number").range(from, to)),
      perPart<BoardVisa>((part, from, to) => supabase.from("student_visa_records").select("id, student_id, visa_number, visa_type, issue_date, start_date, expiry_date").in("student_id", part).eq("is_current", true).order("id").range(from, to)),
      // 047: each student's required documents come from their own workflow template.
      perPart<VisaRequirement>((part, from, to) => supabase.from("v_student_visa_requirements").select("*").in("student_id", part).order("student_id").order("readiness_order").range(from, to)),
      perPart<ReadinessFile>((part, from, to) => supabase.from("student_dms_files").select("id, dms_item_id, is_current, file_size, payment_id, file_kind").in("student_id", part).eq("is_current", true).order("id").range(from, to)),
    ]);

    // Items: the visa + departure stages (journey), and — in ANY stage, archived included, so an excluded document reads as
    // "not in this workflow" — the items carrying a readiness template code. Matched by code only.
    const stageNumbers = [...new Set(stages.filter((s) => s.stage_kind === "visa" || s.stage_kind === "departure").map((s) => s.stage_number))];
    const templateCodes = Object.fromEntries(requirements.map((r) => [r.template_item_id, r.code]));
    const templateIds = Object.keys(templateCodes);
    const codes = [...new Set(requirements.map((r) => r.code).filter((c): c is string => Boolean(c)))];
    const codeFilter = [templateIds.length ? `template_item_id.in.(${templateIds.join(",")})` : null, codes.length ? `step_code.in.(${codes.join(",")})` : null].filter(Boolean).join(",");
    const [items, readinessItems] = await Promise.all([
      stageNumbers.length ? perPart<Item>((part, from, to) => supabase.from("student_dms_items").select("*").in("student_id", part).in("stage_number", stageNumbers)
        .eq("is_archived", false).order("id").range(from, to)) : [],
      codeFilter ? perPart<ReadinessItem>((part, from, to) => supabase.from("student_dms_items").select("id, student_id, template_item_id, step_code, is_archived, is_folder, status")
        .in("student_id", part).or(codeFilter).order("id").range(from, to)) : [],
    ]);

    const group = <T extends { student_id: string }>(list: T[]) => {
      const map = new Map<string, T[]>();
      for (const row of list) { const bucket = map.get(row.student_id); if (bucket) bucket.push(row); else map.set(row.student_id, [row]); }
      return map;
    };
    const stagesBy = group(stages), stepsBy = group(steps), itemsBy = group(items);
    const readinessItemsBy = group(readinessItems), requirementsBy = group(requirements);
    const filesByItem = new Map<string, ReadinessFile[]>();
    for (const f of readinessFiles) filesByItem.set(f.dms_item_id, [...(filesByItem.get(f.dms_item_id) ?? []), f]);
    const recordBy = new Map(visaRecords.map((r) => [r.student_id, r]));
    const uniById = new Map(options.universities.map((u) => [u.id, u]));

    const students: VisaStudent[] = [];
    for (const r of rows) {
      const myStages = (stagesBy.get(r.id) ?? []).sort((a, b) => a.stage_number - b.stage_number);
      // A student whose layout has no visa stage (should not happen) simply has no visa track.
      if (!myStages.some((s) => s.stage_kind === "visa")) continue;
      const uni = uniById.get(r.university_id);
      const record = recordBy.get(r.id) ?? null;
      students.push({
        id: r.id, name: r.full_name, code: r.student_code, status: r.status,
        countryCode: uni?.countryCode ?? "", country: r.country_name, universityId: r.university_id, university: r.university_short_name,
        course: r.course, intake: r.intake,
        derived: deriveVisa({ activated: myStages.some((s) => s.activated), stages: myStages, steps: stepsBy.get(r.id) ?? [], items: itemsBy.get(r.id) ?? [], visaRecord: record }),
        visa: summarizeVisaRecord(record, today),
        readiness: (() => {
          const mine = readinessItemsBy.get(r.id) ?? [];
          return resolveVisaReadiness({ requirements: requirementsBy.get(r.id) ?? [], items: mine, files: mine.flatMap((i) => filesByItem.get(i.id) ?? []), templateCodes });
        })(),
      });
    }

    return {
      error: null, students, today,
      countries: options.countries.filter((c) => c.isActive).map((c) => ({ code: c.code, name: c.name })),
      universities: options.universities.filter((u) => u.isActive).map((u) => ({ id: u.id, short: u.shortName, countryCode: u.countryCode })),
    };
  } catch (cause) {
    return empty(cause instanceof Error ? cause.message : "The visa board could not be loaded.");
  }
}
