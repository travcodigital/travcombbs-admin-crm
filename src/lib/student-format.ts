import type { StudentOverviewRow } from "@/types/database";
import type { BadgeTone } from "@/components/ui/status-badge";

/** "Activation Fee Pending" | "Stage 2 · 7/23" | "Completed · 23/23" */
export function stageGate(s: Pick<StudentOverviewRow, "status" | "gate0_cleared_at" | "current_stage_number" | "completed_steps" | "total_steps">): {
  label: string;
  tone: BadgeTone;
  key: string;
} {
  if (s.status === "completed") return { label: `Completed · ${s.completed_steps}/${s.total_steps}`, tone: "emerald", key: "completed" };
  if (!s.gate0_cleared_at) return { label: "Activation Fee Pending", tone: "amber", key: "gate0" };
  return { label: `Stage ${s.current_stage_number} · ${s.completed_steps}/${s.total_steps}`, tone: "blue", key: String(s.current_stage_number) };
}
