// Plain (server + client) module: Visa Management read-model. Derives everything from the SAME rows the Student Profile
// uses (student_stage_progress, student_dms_steps, student_dms_items, student_visa_records). No state is stored here.
import { isCountedStep, isPaymentDocument, stepItems, type AdmissionStage, type DmsStep, type Item } from "@/lib/dms";
import { visaValidity, type VisaRecord } from "@/lib/travel-docs";
import type { VisaReadiness } from "@/lib/visa-readiness";

export type VisaPhase = "pending_activation" | "not_started" | "preparing" | "awaiting" | "approved";

export const PHASES: { key: VisaPhase; label: string; short: string; hint: string }[] = [
  { key: "pending_activation", label: "Pending Activation", short: "Locked", hint: "Enrollment Activation not complete" },
  { key: "not_started", label: "Not Started", short: "Queued", hint: "Visa work has not begun" },
  { key: "preparing", label: "Preparing Documents", short: "Preparing", hint: "Collecting visa documents" },
  { key: "awaiting", label: "Awaiting Visa", short: "Awaiting", hint: "Filed · waiting for the decision" },
  { key: "approved", label: "Visa Approved", short: "Approved", hint: "Visa received" },
];
export const phaseLabel = (phase: VisaPhase) => PHASES.find((p) => p.key === phase)!.label;

export type NodeState = "done" | "current" | "upcoming";
export type JourneyNode = {
  key: string;
  label: string;
  state: NodeState;
  /** Required documents completed / required, 0/0 for milestones. */
  done: number;
  total: number;
  kind: "step" | "milestone" | "departure";
  stageNumber: number | null;
  stepItemId: string | null;
  pending: PendingDoc[];
};
export type PendingDoc = { id: string; title: string; stepTitle: string; status: Item["status"]; payment: boolean };

export type VisaDerived = {
  phase: VisaPhase;
  nodes: JourneyNode[];
  /** First unfinished node, null when everything is complete or activation is pending. */
  current: JourneyNode | null;
  currentStage: { number: number; shortName: string } | null;
  currentStep: { number: number; of: number; title: string } | null;
  done: number;
  total: number;
  percent: number;
  pending: PendingDoc[];
  nextAction: string;
  approved: boolean;
};

export type DeriveInput = {
  activated: boolean;
  stages: Pick<AdmissionStage, "stage_number" | "short_name" | "full_name" | "stage_kind" | "status">[];
  steps: DmsStep[];
  items: Item[];
  visaRecord: Pick<VisaRecord, "visa_number" | "expiry_date"> | null;
};

const byNumber = <T extends { stage_number: number }>(a: T, b: T) => a.stage_number - b.stage_number;

/**
 * Layout-driven (032): visa stages are those with stage_kind = 'visa', the departure stage is stage_kind = 'departure'.
 * Nodes are the visa stages' numbered steps (or the stages themselves for a legacy layout), then a synthetic
 * "Visa Issued" milestone when the layout has a single visa stage (Russia), then the departure stage.
 */
export function deriveVisa({ activated, stages, steps, items, visaRecord }: DeriveInput): VisaDerived {
  const visa = stages.filter((s) => s.stage_kind === "visa").sort(byNumber);
  const departure = stages.find((s) => s.stage_kind === "departure") ?? null;
  const visaNumbers = new Set(visa.map((s) => s.stage_number));
  const live = items.filter((i) => !i.is_archived);
  const isPaymentRow = (i: Item) => Boolean(i.payment_category) || i.is_activation_payment || isPaymentDocument(i);
  const pendingOf = (pool: Item[], stepTitle: string): PendingDoc[] =>
    pool.filter((i) => isCountedStep(i) && i.status !== "completed")
      .map((i) => ({ id: i.id, title: i.title, stepTitle, status: i.status, payment: isPaymentRow(i) }));

  const nodes: JourneyNode[] = [];
  const visaSteps = steps.filter((s) => visaNumbers.has(s.stage_number) && s.status !== "not_applicable").sort((a, b) => a.display_number - b.display_number);
  if (visaSteps.length) {
    for (const s of visaSteps) {
      const pending = pendingOf(stepItems(live, s.step_item_id), s.title);
      nodes.push({ key: s.step_item_id, label: s.title, state: s.status === "completed" ? "done" : "upcoming", done: s.completed_items, total: s.required_items,
        kind: "step", stageNumber: s.stage_number, stepItemId: s.step_item_id, pending });
    }
  } else {
    for (const st of visa) {
      const pool = live.filter((i) => i.stage_number === st.stage_number);
      const counted = pool.filter(isCountedStep);
      const doneCount = counted.filter((i) => i.status === "completed").length;
      nodes.push({ key: `stage-${st.stage_number}`, label: st.short_name, state: st.status === "completed" ? "done" : "upcoming", done: doneCount, total: counted.length,
        kind: "step", stageNumber: st.stage_number, stepItemId: null, pending: pendingOf(pool, st.short_name) });
    }
  }

  const lastVisaStage = visa.at(-1);
  const issued = Boolean(visaRecord) || (visa.length > 1 && lastVisaStage?.status === "completed");
  if (visa.length === 1) {
    nodes.push({ key: "visa-issued", label: "Visa Issued", state: issued ? "done" : "upcoming", done: issued ? 1 : 0, total: 1, kind: "milestone",
      stageNumber: null, stepItemId: null, pending: [] });
  }
  const documentNodes = nodes.filter((n) => n.kind !== "milestone");
  const prepNodes = visa.length > 1 && lastVisaStage ? documentNodes.filter((n) => n.stageNumber !== lastVisaStage.stage_number) : documentNodes;
  const prepDone = prepNodes.length > 0 && prepNodes.every((n) => n.state === "done");
  const anyProgress = documentNodes.some((n) => n.done > 0 || n.pending.some((p) => p.status === "in_progress"));
  const approved = issued;

  const phase: VisaPhase = !activated ? "pending_activation" : approved ? "approved" : prepDone ? "awaiting" : anyProgress ? "preparing" : "not_started";

  if (departure) {
    const depSteps = steps.filter((s) => s.stage_number === departure.stage_number && s.status !== "not_applicable");
    const doneSteps = depSteps.filter((s) => s.status === "completed").length;
    nodes.push({ key: "departure", label: departure.short_name, state: departure.status === "completed" ? "done" : "upcoming", done: doneSteps, total: depSteps.length,
      kind: "departure", stageNumber: departure.stage_number, stepItemId: null, pending: [] });
  }

  // The visa step an executive should work on now: first unfinished node (departure only once the visa is in hand).
  const firstOpen = nodes.findIndex((n) => n.state !== "done" && (n.kind !== "departure" || approved));
  const current = activated && firstOpen >= 0 ? nodes[firstOpen] : null;
  for (const [i, n] of nodes.entries()) if (n.state !== "done" && i === firstOpen && activated) n.state = "current";

  const pending = nodes.filter((n) => n.kind === "step").flatMap((n) => n.pending);
  const trackNodes = nodes.filter((n) => n.kind !== "departure");
  const done = trackNodes.filter((n) => n.state === "done").length;
  const total = trackNodes.length;
  // Progress is document-weighted so a half-finished step still moves the ring.
  const weightTotal = trackNodes.reduce((n, t) => n + t.total, 0);
  const weightDone = trackNodes.reduce((n, t) => n + (t.state === "done" ? t.total : Math.min(t.done, t.total)), 0);
  const stepNodes = nodes.filter((n) => n.kind === "step");
  const currentStage = current && current.stageNumber !== null ? stages.find((s) => s.stage_number === current.stageNumber) ?? null
    : approved ? null : visa.find((s) => s.status !== "completed") ?? visa[0] ?? null;

  const firstPending = pending.find((p) => !p.payment) ?? pending[0];
  const nextAction = !activated ? "Verify the Admission Fee to activate enrollment"
    : phase === "approved" ? (departure && departure.status !== "completed" ? `Hand over to ${departure.short_name}` : "Visa complete · no action")
    : firstPending ? (firstPending.payment ? `Attach ${firstPending.title} in Payments` : `${firstPending.status === "in_progress" ? "Finish" : "Upload"} ${firstPending.title}`)
    : visa.length === 1 || phase === "awaiting" ? "Record the issued visa once received"
    : current ? `Complete ${current.label}` : "Review visa file";

  return {
    phase, nodes, current, currentStage: currentStage ? { number: currentStage.stage_number, shortName: currentStage.short_name } : null,
    currentStep: current && current.kind === "step" ? { number: Math.max(1, stepNodes.indexOf(current) + 1), of: stepNodes.length, title: current.label } : null,
    done, total, percent: weightTotal ? Math.round(100 * weightDone / weightTotal) : total && done === total ? 100 : 0, pending, nextAction, approved,
  };
}

export type VisaStudent = {
  id: string;
  name: string;
  code: string;
  status: string;
  countryCode: string;
  country: string;
  universityId: string;
  university: string;
  course: string | null;
  intake: string | null;
  derived: VisaDerived;
  visa: { number: string | null; type: string | null; expiry: string | null; validity: { tone: "emerald" | "amber" | "rose" | "blue"; label: string } | null } | null;
  /** 047: visa-submission readiness (X/N from the student's workflow template) from their real DMS records (visa-readiness.ts). */
  readiness: VisaReadiness;
};

export function summarizeVisaRecord(record: Pick<VisaRecord, "visa_number" | "visa_type" | "issue_date" | "start_date" | "expiry_date"> | null, today: string): VisaStudent["visa"] {
  if (!record) return null;
  return { number: record.visa_number, type: record.visa_type, expiry: record.expiry_date,
    validity: visaValidity({ issue_date: record.issue_date, expiry_date: record.expiry_date, start_date: record.start_date }, today) };
}
