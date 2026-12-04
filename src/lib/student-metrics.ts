import type { StudentOverviewRow } from "@/types/database";
import { ageOn } from "@/lib/utils";

export type PipelineBucket = "gate0" | "processing" | "visa" | "departed" | "inactive";

export const PIPELINE: { key: Exclude<PipelineBucket, "inactive">; label: string; bar: string; dot: string }[] = [
  { key: "gate0", label: "Activation", bar: "bg-amber-400", dot: "bg-amber-400" },
  { key: "processing", label: "Active Processing", bar: "bg-accent", dot: "bg-accent" },
  { key: "visa", label: "Visa Approved", bar: "bg-violet-500", dot: "bg-violet-500" },
  { key: "departed", label: "Departed", bar: "bg-emerald-500", dot: "bg-emerald-500" },
];

/**
 * Pipeline bucket. "Visa Approved" = the student has reached the final (travel) stage,
 * i.e. the visa stage is complete. Completed workflow = departed.
 */
export function pipelineBucket(s: Pick<StudentOverviewRow, "status" | "gate0_cleared_at" | "current_stage_number" | "total_steps">, finalStage = 5): PipelineBucket {
  if (s.status === "completed") return "departed";
  if (s.status === "on_hold" || s.status === "withdrawn") return "inactive";
  if (!s.gate0_cleared_at) return "gate0";
  if (s.current_stage_number >= finalStage) return "visa";
  return "processing";
}

export function summarize(rows: StudentOverviewRow[]) {
  const out = { total: rows.length, gate0: 0, processing: 0, visa: 0, departed: 0, inactive: 0, docsRejected: 0, withRejections: 0 };
  for (const s of rows) {
    out[pipelineBucket(s)] += 1;
    out.docsRejected += s.docs_rejected;
    if (s.docs_rejected > 0) out.withRejections += 1;
  }
  return out;
}

export function isMinor(dob: string | null, today: string) {
  return !!dob && ageOn(dob, today) < 18;
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
}
