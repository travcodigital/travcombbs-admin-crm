import type { CurrencyCode, RefundCurrency, RefundRow, StudentOverviewRow } from "@/types/database";
import { formatDate } from "@/lib/utils";

export type KpiStudent = Pick<StudentOverviewRow,
  "id" | "full_name" | "student_code" | "passport_number" | "phone" | "university_name" |
  "university_short_name" | "status" | "current_stage_number" | "gate0_cleared_at"
> & {
  context?: string;
  detail?: string;
  money?: { amount: number; currency: CurrencyCode };
};

export type DashboardKpiStudent = KpiStudent & {
  visa_received: boolean;
  paid_first: boolean;
  amount_paid: number | null;
  installment_currency: CurrencyCode | null;
  paid_at: string | null;
  refund_amount: number | null;
  refund_currency: RefundCurrency | null;
  refund_date: string | null;
  refund_reason: string | null;
};

export function refundKpiStudent(row: RefundRow & { passport_number: string | null }): KpiStudent {
  return {
    id: row.student_id, full_name: row.full_name, student_code: row.student_code,
    phone: row.phone, passport_number: row.passport_number, university_name: row.university_name,
    university_short_name: row.university_short_name, status: "refunded",
    current_stage_number: 0, gate0_cleared_at: null,
    money: { amount: row.refund_amount, currency: row.currency },
    context: formatDate(row.refund_date), detail: row.reason,
  };
}
