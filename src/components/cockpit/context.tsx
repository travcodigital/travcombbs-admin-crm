"use client";

import { createContext, use } from "react";
import type { AppRole, StudentFeeRow, StudentStepRow } from "@/types/database";
import type { CockpitData } from "@/lib/cockpit";
import type { StepIndex } from "@/lib/dms";

import type { CockpitTab } from "./tabs";
export { COCKPIT_TABS, isCockpitTab, type CockpitTab } from "./tabs";

export type CockpitActions = {
  selectStage: (stage: number) => void;
  /** 031: open the Stages tab with one step's drawer (Georgia layout). */
  openStep: (stepItemId: string) => void;
  closeStep: () => void;
  goTab: (tab: CockpitTab) => void;
  logPayment: (fee: StudentFeeRow) => void;
  /** Grouped components (030: Second Instalment / Forex) open the multi-component drawer with that component ticked. */
  logCategoryPayment: (category: import("@/lib/dms").PaymentCategoryKey) => void;
  /** 030: multi-component payment drawer for a card group; `preselect` ticks those components (default: every open one). */
  logGroupPayment: (group: import("@/lib/dms").PaymentGroupKey, preselect?: import("@/lib/dms").PaymentCategoryKey[]) => void;
  editPayment: (payment: import("@/lib/dms").PaymentRecord) => void;
  focusFee: (code: string) => void;
  /** Opens Payments and highlights a fee row without opening the log panel. */
  showPayments: (feeCode?: string) => void;
  openEdit: () => void;
  openReassign: () => void;
  openPartner: () => void;
  openRefund: () => void;
  openStatus: () => void;
  /** 025: permanent delete confirmation (super admin only). */
  openDelete: () => void;
};

export type CockpitCtx = {
  data: CockpitData;
  viewer: { id: string; role: AppRole };
  actions: CockpitActions;
  selectedStage: number;
  /** 031: step whose drawer is open on the Stages tab. */
  openStepId: string | null;
  highlight: string | null;
  staffName: (id: string | null | undefined) => string | null;
  stepByCode: Map<string, StudentStepRow>;
  feeByCode: Map<string, StudentFeeRow>;
  /** Global step numbers 1…N across all six stages + overall completion (020). */
  steps: StepIndex;
};

export const CockpitContext = createContext<CockpitCtx | null>(null);
export function useCockpit() {
  const ctx = use(CockpitContext);
  if (!ctx) throw new Error("useCockpit outside cockpit");
  return ctx;
}

/** Human unlock condition for a fee snapshot row. */
export function feeRule(fee: StudentFeeRow, stepByCode: Map<string, StudentStepRow>, feeByCode: Map<string, StudentFeeRow>) {
  if (fee.is_gate) return "Activation · due on enrollment";
  const parts: string[] = [];
  if (fee.unlock_after_step_code) parts.push(`after ${stepByCode.get(fee.unlock_after_step_code)?.name ?? fee.unlock_after_step_code}`);
  if (fee.unlock_after_fee_code) parts.push(`after ${feeByCode.get(fee.unlock_after_fee_code)?.name ?? fee.unlock_after_fee_code} paid`);
  if (!parts.length) return "Due on enrollment";
  return `${fee.unlock_after_fee_code && !fee.unlock_after_step_code ? "Sequential · " : ""}Unlocks ${parts.join(" + ")}`;
}

export const PAYMENT_METHODS = [
  { value: "upi", label: "UPI" },
  { value: "bank_transfer", label: "NEFT / RTGS" },
  { value: "wire_transfer", label: "Wire Transfer" },
  { value: "cash", label: "Cash" },
  { value: "card", label: "Card" },
  { value: "cheque", label: "Cheque" },
  { value: "other", label: "Other" },
] as const;
export const methodLabel = (m: string) => PAYMENT_METHODS.find((x) => x.value === m)?.label ?? m;

/** "3h ago" relative to a fixed reference (server time) — SSR-stable. */
export function relativeTime(iso: string, ref: string) {
  const s = Math.max(0, (Date.parse(ref) - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return `${Math.floor(s / (86400 * 30))}mo ago`;
}
