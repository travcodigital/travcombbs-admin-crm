import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { DashboardKpiStudent } from "@/lib/kpi";
import type {
  CurrencyCode,
  DocumentKind,
  DocumentStatus,
  InterviewKind,
  InterviewMode,
  InterviewStatus,
  PaymentMethod,
  StudentOverviewRow,
} from "@/types/database";

export type DashboardKpis = {
  students_added: number;
  refunded: number;
  paid_first: number;
  first_due: number;
  visa_received: number;
  stage_four: number;
  refund_totals: Partial<Record<import("@/types/database").RefundCurrency, number>>;
  interviews_scheduled: number;
  docs_upload_pending: number;
  docs_in_review: number;
  docs_rejected: number;
  docs_completed: number;
};

export type DashboardDocument = {
  id: string;
  student_id: string;
  code: string;
  name: string;
  kind: DocumentKind;
  tags: string[];
  status: DocumentStatus;
  stage_number: number | null;
  current_version: number;
  file_name: string | null;
  storage_path: string | null;
  mime_type: string | null;
  unlocked_at: string | null;
  uploaded_at: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  request_note: string | null;
  due_date: string | null;
  created_at: string;
  updated_at: string;
};

export type DashboardInterview = {
  id: string;
  student_id: string;
  kind: InterviewKind;
  scheduled_at: string;
  duration_minutes: number;
  mode: InterviewMode;
  location: string | null;
  notes: string | null;
  status: InterviewStatus;
  outcome_note: string | null;
  created_at: string;
};

export type DashboardPayment = {
  id: string;
  student_id: string;
  student_fee_id: string;
  amount: number;
  currency: CurrencyCode;
  payment_method: PaymentMethod;
  reference_number: string | null;
  paid_on: string;
  /** null when the receipt is attached to the payment in the student's Documents workspace (014). */
  receipt_path: string | null;
  notes: string | null;
  logged_at: string;
  logged_by: string | null;
  logged_by_name: string | null;
  fee_code: string;
  fee_name: string;
  fee_amount: number;
  fee_amount_paid: number;
  fee_is_gate: boolean;
};

export type OperationsDashboard = {
  generated_at: string;
  kpis: DashboardKpis;
  students: StudentOverviewRow[];
  kpi_roster: DashboardKpiStudent[];
  documents: DashboardDocument[];
  interviews: DashboardInterview[];
  pending_payments: DashboardPayment[];
};

/**
 * ONE round trip / ONE SQL statement (get_operations_dashboard) feeds every KPI,
 * chart, queue and tab — counts can never disagree. RLS applies (caller's session).
 */
export async function loadOperationsDashboard(): Promise<
  { ok: true; data: OperationsDashboard } | { ok: false; message: string }
> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_operations_dashboard", undefined, { get: true });
  if (error) {
    const missing = error.code === "PGRST202" || /get_operations_dashboard/.test(error.message);
    return {
      ok: false,
      message: missing
        ? "Database function get_operations_dashboard() not found — apply supabase/migrations/002_operations_dashboard.sql."
        : error.message,
    };
  }
  const dashboard = data as unknown as OperationsDashboard;
  if (!Array.isArray(dashboard?.kpi_roster)) {
    return { ok: false, message: "Apply supabase/migrations/005_kpi_drilldowns.sql to enable dashboard drill-downs." };
  }
  return { ok: true, data: dashboard };
}
