import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { CurrencyCode, StudentOverviewRow } from "@/types/database";

export type BlueprintFee = {
  code: string;
  name: string;
  sequence: number;
  amount: number;
  currency: CurrencyCode;
  isGate: boolean;
  rule: string;
};

export type UniversityOption = {
  id: string;
  code: string;
  name: string;
  shortName: string;
  countryId: string;
  countryCode: string;
  country: string;
  defaultCourse: string;
  isActive: boolean;
  /** 025: universities.display_order — lists sort by it, then name. */
  displayOrder: number;
  workflowName: string;
  stageCount: number;
  stepCount: number;
  documentCount: number;
  stages: { number: number; name: string; steps: number; documents: number }[];
  gateFee: { name: string; amount: number; currency: CurrencyCode } | null;
  fees: BlueprintFee[];
  feeTotals: { currency: CurrencyCode; total: number }[];
};

export type CountryOption = { id: string; code: string; name: string; isActive: boolean };
export type StaffOption = { id: string; name: string; email: string };

export type OnboardingOptions = {
  countries: CountryOption[];
  universities: UniversityOption[];
  executives: StaffOption[];
};

/** Template-driven catalog for hubs + Add Student (countries, universities, blueprint, fee rules). */
export async function loadOnboardingOptions(): Promise<{ error: string | null; data: OnboardingOptions }> {
  const supabase = await createClient();
  const [countries, catalog, universities, stages, steps, docs, fees, staff] = await Promise.all([
    supabase.from("countries").select("id, code, name, is_active").order("name"),
    supabase.from("v_university_catalog").select("*").order("name"),
    supabase.from("universities").select("id, default_course, display_order"),
    supabase.from("workflow_stage_templates").select("id, workflow_template_id, stage_number, name").order("stage_number"),
    supabase.from("workflow_step_templates").select("stage_template_id, code, name"),
    supabase.from("document_templates").select("stage_template_id"),
    supabase
      .from("fee_structure_items")
      .select("fee_structure_id, code, name, sequence, amount, currency, is_gate, unlock_after_step_code, unlock_after_fee_code")
      .order("sequence"),
    supabase.from("profiles").select("id, full_name, email").eq("is_active", true).order("full_name"),
  ]);
  const firstError = [countries, catalog, universities, stages, steps, docs, fees, staff].find((r) => r.error)?.error;

  const courseById = new Map((universities.data ?? []).map((u) => [u.id, u.default_course]));
  const orderById = new Map((universities.data ?? []).map((u) => [u.id, u.display_order]));
  const stepName = new Map((steps.data ?? []).map((s) => [s.code, s.name]));

  const options: UniversityOption[] = (catalog.data ?? []).map((u) => {
    const uniStages = (stages.data ?? [])
      .filter((st) => st.workflow_template_id === u.workflow_template_id)
      .map((st) => ({
        number: st.stage_number,
        name: st.name,
        steps: (steps.data ?? []).filter((x) => x.stage_template_id === st.id).length,
        documents: (docs.data ?? []).filter((d) => d.stage_template_id === st.id).length,
      }));
    const uniFees = (fees.data ?? []).filter((f) => f.fee_structure_id === u.fee_structure_id);
    const feeName = new Map(uniFees.map((f) => [f.code, f.name]));
    const blueprintFees: BlueprintFee[] = uniFees.map((f) => {
      const parts: string[] = [];
      if (f.unlock_after_step_code) parts.push(`after ${stepName.get(f.unlock_after_step_code) ?? f.unlock_after_step_code}`);
      if (f.unlock_after_fee_code) parts.push(`after ${feeName.get(f.unlock_after_fee_code) ?? f.unlock_after_fee_code} paid`);
      return {
        code: f.code,
        name: f.name,
        sequence: f.sequence,
        amount: Number(f.amount),
        currency: f.currency,
        isGate: f.is_gate,
        rule: f.is_gate ? "Activation · due on enrollment" : parts.length ? `Unlocks ${parts.join(" + ")}` : "Due on enrollment",
      };
    });
    const gate = blueprintFees.find((f) => f.isGate);
    return {
      id: u.id,
      code: u.code,
      name: u.name,
      shortName: u.short_name,
      countryId: u.country_id,
      countryCode: u.country_code,
      country: u.country_name,
      defaultCourse: courseById.get(u.id) ?? "MBBS",
      isActive: u.is_active,
      displayOrder: orderById.get(u.id) ?? 100,
      workflowName: u.workflow_name,
      stageCount: u.stage_count,
      stepCount: u.step_count,
      documentCount: u.document_count,
      stages: uniStages,
      gateFee: gate ? { name: gate.name, amount: gate.amount, currency: gate.currency } : null,
      fees: blueprintFees,
      feeTotals: (Array.isArray(u.fee_totals) ? u.fee_totals : []) as { currency: CurrencyCode; total: number }[],
    };
  });
  // 025: curated order (display_order ASC, name ASC) for country pages, pickers and the Enroll modal.
  options.sort((a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name));

  return {
    error: firstError?.message ?? null,
    data: {
      countries: (countries.data ?? []).map((c) => ({ id: c.id, code: c.code, name: c.name, isActive: c.is_active })),
      universities: options,
      executives: (staff.data ?? []).map((p) => ({ id: p.id, name: p.full_name ?? p.email, email: p.email })),
    },
  };
}

/** Every student visible to the caller (RLS), newest first. */
export async function loadStudentRows(filter?: { universityId?: string; universityIds?: string[] }) {
  const supabase = await createClient();
  let query = supabase.from("v_student_overview").select("*", { count: "exact" }).neq("status", "refunded").order("created_at", { ascending: false }).order("id");
  if (filter?.universityId) query = query.eq("university_id", filter.universityId);
  if (filter?.universityIds) query = query.in("university_id", filter.universityIds.length ? filter.universityIds : ["00000000-0000-0000-0000-000000000000"]);
  const rows: StudentOverviewRow[] = [];
  const pageSize = 500;
  for (;;) {
    const { data, error, count } = await query.range(rows.length, rows.length + pageSize - 1);
    if (error) return { error: error.message, rows: [] };
    if (!data?.length) break;
    rows.push(...data);
    if (count !== null && rows.length >= count) break;
  }
  return { error: null, rows };
}
