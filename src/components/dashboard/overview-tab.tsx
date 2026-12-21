"use client";
import type { ReactNode } from "react";
import { GraduationCap, Inbox, Stamp, Undo2, Wallet } from "lucide-react";
import { KpiCard } from "@/components/ui/kpi-drilldown-drawer";
import { formatCurrency } from "@/components/ui/currency-display";
import type { DashboardKpiStudent, KpiStudent } from "@/lib/kpi";
import type { DashboardKpis } from "@/lib/dashboard";
import type { StudentOverviewRow } from "@/types/database";
import { PIPELINE, summarize } from "@/lib/student-metrics";
import { cn, formatDate } from "@/lib/utils";

// ---------------------------------------------------------------- metric cards
function MetricCard({ icon, iconClass, title, short, rows, tab, secondary, children }: {
  icon: ReactNode;
  iconClass: string;
  title: string;
  /** Phone label when the full title would wrap in half a screen. */
  short?: string;
  rows: KpiStudent[];
  tab?: "payments" | "documents";
  secondary?: { href: string; label: string };
  children?: ReactNode;
}) {
  return (
    <KpiCard title={title} scope="All Universities" rows={rows} tab={tab} secondary={secondary}
      className="flex flex-col rounded-2xl border-line px-3.5 py-3 shadow-card max-sm:rounded-xl max-sm:p-3.5 sm:pr-7">
      <span className="flex items-center gap-2.5">
        <span className={cn("grid size-7 shrink-0 place-items-center rounded-lg [&_svg]:size-4", iconClass)}>{icon}</span>
        <span className="min-w-0 text-[13px] font-semibold leading-4 text-ink-2 max-sm:truncate max-sm:font-medium max-sm:text-ink-3"><span className={short ? "max-sm:hidden" : undefined}>{title}</span>{short ? <span className="sm:hidden">{short}</span> : null}</span>
      </span>
      <span className="mt-3 block text-[26px] font-bold leading-none tracking-[-0.03em] tabular-nums text-ink sm:mt-1.5">{rows.length.toLocaleString("en-IN")}</span>
      <span className="mt-2 block min-w-0 break-words text-xs leading-4 text-ink-3 sm:mt-1.5">{children}</span>
    </KpiCard>
  );
}

export function MetricRow({ kpis, students, roster }: { kpis: DashboardKpis; students: StudentOverviewRow[]; roster: DashboardKpiStudent[] }) {
  const sum = summarize(students);
  const pipeTotal = PIPELINE.reduce((n, p) => n + sum[p.key], 0);
  const paid = roster.filter(student => student.paid_first).map(student => ({
    ...student, context: student.paid_at ? formatDate(student.paid_at) : "Verified paid",
    money: student.installment_currency && student.amount_paid !== null
      ? { amount: student.amount_paid, currency: student.installment_currency } : undefined,
  }));
  const visas = roster.filter(student => student.visa_received).map(student => ({
    ...student, context: student.current_stage_number >= 5 ? "Stage 5 reached" : "Visa approved",
  }));
  const refunded = roster.filter(student => student.status === "refunded").map(student => ({
    ...student, context: formatDate(student.refund_date), detail: student.refund_reason ?? undefined,
    money: student.refund_currency && student.refund_amount !== null
      ? { amount: student.refund_amount, currency: student.refund_currency } : undefined,
  }));

  return (
    <div className="grid shrink-0 grid-cols-2 gap-3 sm:gap-3.5 lg:grid-cols-4">
      <MetricCard icon={<GraduationCap />} iconClass="bg-blue-50 text-blue-600" title="Total Students" rows={roster}>
        <span className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-subtle">
          {pipeTotal > 0 && PIPELINE.map(p => sum[p.key] > 0 && <span key={p.key} className={p.bar} style={{ width: `${sum[p.key] / pipeTotal * 100}%` }} />)}
        </span>
        <span className="mt-1.5 block sm:mt-1 sm:truncate"><span className="max-sm:hidden">{students.length} non-refunded · </span>{refunded.length} refunded</span>
      </MetricCard>
      <MetricCard icon={<Wallet />} iconClass="bg-emerald-50 text-emerald-600" title="Total Paid First Installments" short="1st Instalment" rows={paid} tab="payments">
        <span className="max-sm:hidden">{kpis.first_due} currently due or partially paid</span><span className="sm:hidden">paid · {kpis.first_due} still due</span>
      </MetricCard>
      <MetricCard icon={<Stamp />} iconClass="bg-indigo-50 text-indigo-600" title="Visa Received" rows={visas}>
        {kpis.stage_four} active in Stage 4
      </MetricCard>
      <MetricCard icon={<Undo2 />} iconClass="bg-rose-50 text-rose-600" title="Refunds" rows={refunded}
        secondary={{ href: "/settings?tab=refunds", label: "Open Refunds Register →" }}>
        {refunded.length ? (["INR", "USD", "EUR"] as const).filter(c => kpis.refund_totals[c]).map(c => formatCurrency(kpis.refund_totals[c] ?? 0, c)).join(" · ") : "No refunds processed"}
      </MetricCard>
    </div>
  );
}

export function EmptyNotice() {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-dashed sm:items-center border-line-strong bg-surface/60 px-4 py-2 text-[13px] text-ink-3">
      <Inbox className="size-4 shrink-0 text-ink-4" />
      No students yet — enroll your first student and every panel below fills in automatically.
    </div>
  );
}
