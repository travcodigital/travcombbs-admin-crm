import type { KpiStudent } from "@/lib/kpi";
import type { CurrencyCode, PaymentTransactionRow, StudentFeeRow } from "@/types/database";
import { formatCurrency } from "@/components/ui/currency-display";

export type FinanceStudent = KpiStudent & {
  university_id: string;
  country_id: string;
  country_name: string;
};

export type FinanceFee = Pick<StudentFeeRow, "id" | "student_id" | "code" | "name" | "sequence" |
  "amount" | "amount_paid" | "currency" | "is_gate" | "status"> & { pending: number; balance: number; due_now: boolean };

export type FinanceTransaction = Omit<PaymentTransactionRow, "created_at" | "updated_at" | "logged_by" | "verified_by"> & {
  logged_by_name: string | null;
  verified_by_name: string | null;
};

export type FinanceRefund = { student_id: string; amount: number; currency: CurrencyCode; refund_date: string; reason: string };
export type FinanceSnapshot = {
  generated_at: string;
  students: FinanceStudent[];
  fees: FinanceFee[];
  transactions: FinanceTransaction[];
  refunds: FinanceRefund[];
};

export const moneyCents = (amount: number) => Math.round(amount * 100);

export function groupBy<T>(rows: readonly T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

export function totals<T extends { currency: CurrencyCode }>(rows: readonly T[], amount: (row: T) => number) {
  const cents = new Map<CurrencyCode, number>();
  for (const row of rows) cents.set(row.currency, (cents.get(row.currency) ?? 0) + moneyCents(amount(row)));
  return cents;
}

export function describeTotals(values: Map<CurrencyCode, number>) {
  return [...values].map(([currency, cents]) => formatCurrency(cents / 100, currency)).join(" · ");
}

export const isDueNow = (fee: FinanceFee) => fee.due_now;
export const availableToLog = (fee: FinanceFee) => Math.max(0, moneyCents(fee.balance) - moneyCents(fee.pending)) / 100;
export const studentPaymentsHref = (id: string) => `/students/${id}?tab=payments`;
