import type { RosterStudent } from "@/lib/roster";

/** One predicate set shared by the University roster KPIs and the Country overview, so numbers match 1:1. */
export const isPending = (s: RosterStudent) => s.status === "active" && !s.activated;
export const isProcessing = (s: RosterStudent) => s.status === "active" && s.activated && !s.allStagesComplete;
export const isVisaApproved = (s: RosterStudent) => s.visa === "approved";

export type RosterSummary = {
  total: number;
  pending: number;
  processing: number;
  visa: number;
  rejected: number;
  departed: number;
  /** Mutually exclusive buckets for the pipeline bar. */
  bar: { pending: number; processing: number; visa: number; departed: number };
  /** Index 0..5 = students currently in admission stage 1..6. */
  perStage: number[];
};

export function summarizeRoster(students: RosterStudent[]): RosterSummary {
  const perStage = [0, 0, 0, 0, 0, 0];
  for (const s of students) {
    if (isProcessing(s) && s.currentStage && s.currentStage.number >= 1 && s.currentStage.number <= 6) perStage[s.currentStage.number - 1]++;
  }
  const isDeparted = (s: RosterStudent) => s.status === "completed" || s.allStagesComplete;
  const departed = students.filter(isDeparted).length;
  const visaOnly = students.filter((s) => isVisaApproved(s) && !isDeparted(s)).length;
  const procOnly = students.filter((s) => isProcessing(s) && !isVisaApproved(s)).length;
  return {
    total: students.length,
    pending: students.filter(isPending).length,
    processing: students.filter(isProcessing).length,
    visa: students.filter(isVisaApproved).length,
    rejected: students.filter((s) => s.docsRejected > 0 && s.status === "active").length,
    departed,
    bar: { pending: students.filter(isPending).length, processing: procOnly, visa: visaOnly, departed },
    perStage,
  };
}
