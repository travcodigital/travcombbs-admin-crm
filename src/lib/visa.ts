import "server-only";

import { createClient } from "@/lib/supabase/server";
import { dayKey } from "@/lib/utils";
import { loadOnboardingOptions } from "@/lib/students";
import type { AdmissionStage, DmsStep, Item } from "@/lib/dms";
import type { VisaRecord } from "@/lib/travel-docs";
import { deriveVisa, summarizeVisaRecord, type VisaStudent } from "@/lib/visa-model";

export type VisaBoard = {
  error: string | null;
  students: VisaStudent[];
  countries: { code: string; name: string }[];
  universities: { id: string; short: string; countryCode: string }[];
  today: string;
};

const CHUNK = 120;
const chunks = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/**
 * Visa Operations board. Read-only and set-based: a handful of bulk queries over the same views the Student Profile
 * reads (stage progress, numbered steps, checklist items, current visa records) — never a copy of any of them.
 */
export async function loadVisaBoard(): Promise<VisaBoard> {
  const supabase = await createClient();
  const today = dayKey(new Date());
  const empty = (error: string): VisaBoard => ({ error, students: [], countries: [], universities: [], today });

  const [options, overview] = await Promise.all([
    loadOnboardingOptions(),
    supabase.from("v_student_overview").select("id, student_code, full_name, status, course, intake, university_id, university_short_name, country_name, created_at").neq("status", "refunded").order("created_at", { ascending: false }).limit(5000),
  ]);
  if (options.error) return empty(options.error);
  if (overview.error) return empty(overview.error.message);
  const rows = overview.data ?? [];
  const ids = rows.map((r) => r.id);

  const stages: AdmissionStage[] = [];
  const steps: DmsStep[] = [];
  const visaRecords: VisaRecord[] = [];

  for (const part of chunks(ids, CHUNK)) {
    const [st, sp, vr] = await Promise.all([
      supabase.from("student_stage_progress").select("*").in("student_id", part),
      supabase.from("student_dms_steps").select("*").in("student_id", part),
      supabase.from("student_visa_records").select("*").in("student_id", part).eq("is_current", true),
    ]);
    const failed = [st, sp, vr].find((r) => r.error)?.error;
    if (failed) return empty(failed.message);
    stages.push(...(st.data ?? []));
    steps.push(...(sp.data ?? []));
    visaRecords.push(...((vr.data ?? []) as unknown as VisaRecord[]));
  }

  // Items only for the stages that matter here (visa + departure), per student layout.
  const wanted = new Map<string, Set<number>>();
  for (const s of stages) if (s.stage_kind === "visa" || s.stage_kind === "departure") wanted.set(s.student_id, (wanted.get(s.student_id) ?? new Set()).add(s.stage_number));
  const stageNumbers = [...new Set([...wanted.values()].flatMap((set) => [...set]))];
  const items: Item[] = [];
  for (const part of chunks(ids, CHUNK)) {
    const pageSize = 1000;
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await supabase.from("student_dms_items").select("*").in("student_id", part).in("stage_number", stageNumbers)
        .eq("is_archived", false).order("id").range(from, from + pageSize - 1);
      if (error) return empty(error.message);
      items.push(...(data ?? []));
      if ((data?.length ?? 0) < pageSize) break;
    }
  }

  const group = <T extends { student_id: string }>(list: T[]) => {
    const map = new Map<string, T[]>();
    for (const row of list) { const bucket = map.get(row.student_id); if (bucket) bucket.push(row); else map.set(row.student_id, [row]); }
    return map;
  };
  const stagesBy = group(stages), stepsBy = group(steps), itemsBy = group(items);
  const recordBy = new Map(visaRecords.map((r) => [r.student_id, r]));
  const uniById = new Map(options.data.universities.map((u) => [u.id, u]));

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
    });
  }

  return {
    error: null, students, today,
    countries: options.data.countries.filter((c) => c.isActive).map((c) => ({ code: c.code, name: c.name })),
    universities: options.data.universities.filter((u) => u.isActive).map((u) => ({ id: u.id, short: u.shortName, countryCode: u.countryCode })),
  };
}
