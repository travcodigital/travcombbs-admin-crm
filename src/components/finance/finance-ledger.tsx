"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, FileText, Plus } from "lucide-react";
import { signedFileUrlAction } from "@/app/actions/workflow";
import { Avatar } from "@/components/ui/avatar";
import { Button, buttonClasses } from "@/components/ui/button";
import { CopyableChip } from "@/components/ui/copyable-chip";
import { CurrencyDisplay } from "@/components/ui/currency-display";
import { Field, Textarea } from "@/components/ui/form";
import { Modal } from "@/components/ui/modal";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { SlaAgingBadge } from "@/components/ui/sla-aging-badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { methodLabel } from "@/components/cockpit/context";
import { availableToLog, describeTotals, groupBy, isDueNow, studentPaymentsHref, totals, type FinanceFee, type FinanceStudent, type FinanceTransaction } from "@/lib/finance";
import { dayKey, formatDate, formatDateTime, formatTime } from "@/lib/utils";

function Student({ student, stage = false }: { student: FinanceStudent; stage?: boolean }) {
  return <div className="flex min-w-0 items-start gap-2">
    <Avatar name={student.full_name} />
    <div className="min-w-0">
      <Link href={studentPaymentsHref(student.id)} className="block break-words text-[13px] font-semibold text-ink hover:text-accent">
        {student.full_name}
      </Link>
      <div className="mt-1 flex flex-wrap items-center gap-1">
        <CopyableChip value={student.student_code} label="TRV code" maxWidth="100%" />
        <span className="max-w-full truncate rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700" title={student.university_name}>{student.university_short_name}</span>
      </div>
      {(stage || student.status === "refunded") && <StatusBadge size="xs" className="mt-1"
        status={student.status === "active" ? undefined : student.status}
        tone={student.status === "active" ? student.gate0_cleared_at ? "blue" : "amber" : undefined}
        label={student.status === "active" ? student.gate0_cleared_at ? `Stage ${student.current_stage_number}` : "Pending Activation" : undefined} />}
    </div>
  </div>;
}

const columns = "lg:grid-cols-[minmax(0,.85fr)_minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,.9fr)_minmax(0,1fr)_minmax(0,1fr)]";

export function FinanceLedger({ rows, students, fees, now, pendingView, grouped, busy, onDetail, onReceipt, onVerify, onReject }: {
  rows: FinanceTransaction[];
  students: Map<string, FinanceStudent>;
  fees: Map<string, FinanceFee>;
  now: string;
  pendingView: boolean;
  grouped: boolean;
  busy: boolean;
  onDetail: (id: string) => void;
  onReceipt: (id: string) => void;
  onVerify: (id: string) => void;
  onReject: (id: string) => void;
}) {
  const sections = grouped ? [...groupBy(rows, row => row.paid_on)] : [["", rows] as const];
  if (!rows.length) return <p className="p-10 text-center text-sm text-ink-3">{pendingView ? "No pending receipts match these filters." : "No transactions match these filters."}</p>;
  return <div>
    <div className={`hidden gap-2 border-b border-line bg-subtle px-3 py-2 text-[11px] font-semibold text-ink-3 lg:grid ${columns}`}>
      {["Date & time", "Student", "For what", "Method & ref", "Amount", "Status", "Actions"].map(label => <span key={label}>{label}</span>)}
    </div>
    {sections.map(([date, transactions]) => <section key={date}>
      {date && <header className="flex flex-wrap gap-x-4 gap-y-1 border-b border-line bg-indigo-50/60 px-3 py-2 text-xs">
        <h3 className="font-bold text-indigo-900">{formatDate(date)}</h3>
        {(["verified", "pending_verification", "rejected"] as const).map(status => {
          const subtotal = describeTotals(totals(transactions.filter(row => row.status === status), row => row.amount));
          return subtotal && <span key={status} className="rounded-full bg-surface px-2 py-0.5 text-ink-3">
            {status === "pending_verification" ? "Pending" : status === "verified" ? "Verified" : "Rejected"} <span className="figure text-ink">{subtotal}</span>
          </span>;
        })}
      </header>}
      {transactions.map(transaction => {
        const student = students.get(transaction.student_id);
        const fee = fees.get(transaction.student_fee_id);
        const pending = transaction.status === "pending_verification";
        const hours = Math.max(0, Math.floor((Date.parse(now) - Date.parse(transaction.logged_at)) / 3_600_000));
        return <div key={transaction.id} onClick={() => onDetail(transaction.id)}
          className={`grid cursor-pointer grid-cols-2 items-start gap-2 border-b border-line-soft px-3 py-3 last:border-b-0 hover:bg-hover ${columns}`}>
          <button type="button" onClick={event => { event.stopPropagation(); onDetail(transaction.id); }}
            className="min-w-0 text-left text-xs font-semibold text-ink hover:text-accent" title="Open transaction details">
            {formatDate(transaction.paid_on)}
            <span className="mt-1 block text-[10px] font-normal text-ink-3">Logged {transaction.paid_on === dayKey(transaction.logged_at) ? formatTime(transaction.logged_at) : formatDateTime(transaction.logged_at)} IST</span>
          </button>
          <div onClick={event => event.stopPropagation()}>{student && <Student student={student} />}</div>
          <div className="min-w-0 text-xs">
            <span className="inline-block rounded-md bg-indigo-50 px-1.5 py-1 font-medium text-indigo-800">{fee?.name ?? "Fee"}</span>
            {fee?.is_gate && <span className="mt-0.5 block text-[11px] text-ink-3">Activation</span>}
          </div>
          <div className="min-w-0 space-y-1 text-xs">
            <span className="inline-block rounded-md bg-subtle px-1.5 py-1 text-ink-2">{methodLabel(transaction.payment_method)}</span>
            {transaction.reference_number && <CopyableChip value={transaction.reference_number} label="Reference" maxWidth="100%" />}
          </div>
          <CurrencyDisplay amount={transaction.amount} currency={transaction.currency} className="whitespace-normal break-words text-[13px] font-bold text-ink" />
          <div className="min-w-0 space-y-1">
            <StatusBadge status={transaction.status} label={pending ? "Pending" : undefined} size="xs" />
            {pendingView && (hours < 24 ? <p className="figure text-[10px] text-ink-3">{hours < 1 ? "Just logged" : `${hours}h waiting`}</p> :
              <SlaAgingBadge days={Math.floor(hours / 24)} label="Waiting" />)}
          </div>
          <div className="col-span-2 flex min-w-0 flex-wrap gap-1 lg:col-span-1" onClick={event => event.stopPropagation()}>
            <Button size="xs" variant="ghost" onClick={() => onReceipt(transaction.id)} className="px-1.5" title="View receipt"><FileText /> Receipt</Button>
            {pending && <>
              <Button size="xs" variant="secondary" className="px-1.5 text-emerald-800" disabled={busy} onClick={() => onVerify(transaction.id)}>Verify</Button>
              <Button size="xs" variant="danger-outline" className="px-1.5" disabled={busy} onClick={() => onReject(transaction.id)}>Reject</Button>
            </>}
          </div>
        </div>;
      })}
    </section>)}
  </div>;
}

export function Receivables({ rows, students, onLog }: {
  rows: FinanceFee[];
  students: Map<string, FinanceStudent>;
  onLog: (fee: FinanceFee) => void;
}) {
  const grid = "lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.6fr)_repeat(4,minmax(0,1fr))]";
  const metrics = [
    { label: "Total due", amount: (fee: FinanceFee) => fee.amount },
    { label: "Verified paid", amount: (fee: FinanceFee) => fee.amount_paid },
    { label: "In flight", amount: (fee: FinanceFee) => fee.pending },
    { label: "Balance remaining", amount: (fee: FinanceFee) => fee.balance },
  ];
  if (!rows.length) return <p className="p-10 text-center text-sm text-ink-3">No balances match these filters.</p>;
  return <div>
    <div className={`hidden gap-2 border-b border-line bg-subtle px-3 py-2 text-[11px] font-semibold text-ink-3 lg:grid ${grid}`}>
      {["Student", "Pending fee heads", ...metrics.map(metric => metric.label)].map(label => <span key={label}>{label}</span>)}
    </div>
    {[...groupBy(rows, fee => fee.student_id)].map(([id, fees]) => {
      const student = students.get(id);
      if (!student) return null;
      return <div key={id} className={`grid grid-cols-2 items-start gap-3 border-b border-line-soft px-3 py-3 last:border-b-0 ${grid}`}>
        <Student student={student} stage />
        <ul className="space-y-1.5">
          {fees.map(fee => <li key={fee.id} className="flex flex-wrap items-center gap-1 text-xs">
            <span className="font-medium text-ink">{fee.name}</span>
            {fee.status === "locked" && <StatusBadge status="locked" size="xs" />}
            {student.status === "active" && isDueNow(fee) && availableToLog(fee) > 0 &&
              <Button size="xs" variant="secondary" className="h-6 px-1.5 text-[11px]" onClick={() => onLog(fee)}><Plus /> Log Payment</Button>}
          </li>)}
        </ul>
        {metrics.map((metric, index) => <div key={metric.label} className="min-w-0">
          <p className="text-[10px] text-ink-3 lg:hidden">{metric.label}</p>
          {[...totals(fees, metric.amount)].map(([currency, amount]) =>
            <CurrencyDisplay key={currency} amount={amount / 100} currency={currency}
              className={`block whitespace-normal break-words text-xs ${index === 3 ? "font-bold text-amber-800" : "text-ink-2"}`} />)}
        </div>)}
      </div>;
    })}
  </div>;
}

function ReceiptPreview({ path }: { path: string | null }) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ url?: string; error?: string } | null>(null);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    signedFileUrlAction("payment-receipts", path).then(response => {
      if (!cancelled) setResult(response.ok ? { url: response.data.url } : { error: response.error.message });
    }).catch(() => { if (!cancelled) setResult({ error: "Receipt preview could not be loaded." }); });
    return () => { cancelled = true; };
  }, [path, attempt]);
  if (!path) return <p role="status" className="rounded-lg border border-line bg-subtle p-6 text-sm text-ink-3">
    The receipt for this payment is linked in the student&apos;s Documents workspace.</p>;
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="micro-label">Private receipt</p>
      <div className="flex gap-2">
        {result?.url && <a className={buttonClasses("secondary", "xs")} href={result.url} target="_blank" rel="noreferrer">Open in new tab <ArrowUpRight /></a>}
        <Button size="xs" variant="ghost" onClick={() => { setResult(null); retry(value => value + 1); }}>Refresh link</Button>
      </div>
    </div>
    {result?.url ? <iframe title="Payment receipt preview" className="h-[min(52vh,440px)] w-full rounded-lg border border-line bg-subtle" src={result.url} /> :
      <p role="status" className="rounded-lg border border-line bg-subtle p-6 text-sm text-ink-3">{result?.error ?? "Loading secure preview…"}</p>}
  </div>;
}

export function ReceiptModal({ transaction, onClose }: { transaction: FinanceTransaction; onClose: () => void }) {
  return <Modal open onClose={onClose} size="xl" title="Payment receipt" description={formatDate(transaction.paid_on)}>
    <ReceiptPreview key={transaction.id} path={transaction.receipt_path} />
  </Modal>;
}

export function TransactionDetail({ transaction, student, fee, rejecting, setRejecting, busy, onClose, onDecision }: {
  transaction: FinanceTransaction;
  student: FinanceStudent | undefined;
  fee: FinanceFee | undefined;
  rejecting: boolean;
  setRejecting: (value: boolean) => void;
  busy: boolean;
  onClose: () => void;
  onDecision: (status: "verified" | "rejected", reason?: string) => void;
}) {
  const [reason, setReason] = useState("");
  const pending = transaction.status === "pending_verification";
  const metadata = [
    ["Paid on", formatDate(transaction.paid_on)],
    ["Method", methodLabel(transaction.payment_method)],
    ["Reference / UTR", transaction.reference_number],
    ["Logged by", transaction.logged_by_name],
    ["Logged at", formatDateTime(transaction.logged_at) + " IST"],
    [transaction.status === "rejected" ? "Rejected by" : "Verified by", transaction.verified_by_name],
    ["Reviewed at", transaction.verified_at && formatDateTime(transaction.verified_at) + " IST"],
    ["Notes", transaction.notes],
    ["Rejection reason", transaction.rejection_reason],
  ];

  return <SlideOverDrawer open width="form" title="Transaction details" description={fee?.name} onClose={onClose}
    footer={<div className="flex w-full flex-wrap items-center justify-between gap-2">
      <Link href={studentPaymentsHref(transaction.student_id)} className={buttonClasses("secondary", "sm")} onNavigate={onClose}>Student payments <ArrowUpRight /></Link>
      {pending && <div className="flex items-center gap-2">
        {rejecting ? <>
          <Button size="sm" variant="ghost" onClick={() => setRejecting(false)} disabled={busy}>Back</Button>
          <Button size="sm" variant="danger" disabled={busy || reason.trim().length < 5} onClick={() => onDecision("rejected", reason)}>Confirm rejection</Button>
        </> : <>
          <Button size="sm" variant="danger-outline" disabled={busy} onClick={() => setRejecting(true)}>Reject</Button>
          <Button size="sm" disabled={busy} onClick={() => onDecision("verified")}><Check /> Verify</Button>
        </>}
      </div>}
    </div>}>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-canvas p-3">
        {student && <Student student={student} />}
        <div className="space-y-1">
          <CurrencyDisplay amount={transaction.amount} currency={transaction.currency} className="block text-lg font-bold" />
          <StatusBadge status={transaction.status} />
        </div>
      </div>
      {rejecting && pending && <Field label="Rejection reason" htmlFor="finance-reason" required hint="Enter at least 5 characters.">
        <Textarea id="finance-reason" value={reason} maxLength={1000} onChange={event => setReason(event.target.value)} />
      </Field>}
      <ReceiptPreview key={transaction.id} path={transaction.receipt_path} />
      <dl className="grid grid-cols-2 gap-3 rounded-lg border border-line p-3">
        {metadata.map(([label, value]) => <div key={label} className="min-w-0">
          <dt className="micro-label">{label}</dt>
          <dd className="whitespace-pre-wrap break-words text-sm text-ink-2">{value || "—"}</dd>
        </div>)}
      </dl>
    </div>
  </SlideOverDrawer>;
}
