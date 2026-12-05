"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import {
  ArrowRight, Check, ChevronDown, CircleAlert, CircleCheckBig, DollarSign, Download, Eye, FileText,
  Link2, LoaderCircle, Paperclip, PencilLine, Receipt, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { confirmStudentPaymentAction, markAdmissionDuesClearedAction } from "@/app/actions/payments";
import { sendFile } from "@/components/dms/workspace";
import { openStoredFile } from "@/components/dms/file-actions";
import { DROP_ACTIVE, useFileDrop } from "@/components/ui/use-file-drop";
import { paymentFileDownloadName } from "@/lib/dms-download-name";
import { celebrateGateUnlock } from "@/components/finance/payment-toast";
import { Button } from "@/components/ui/button";
import { CurrencyDisplay, formatCurrency } from "@/components/ui/currency-display";
import { Modal } from "@/components/ui/modal";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { StatusBadge, type BadgeTone } from "@/components/ui/status-badge";
import { Tooltip } from "@/components/ui/tooltip";
import {
  CATEGORY_FILE_ROLES, categoryChannels, categoryLabel, channelSummary, groupByKey, groupOf, PAYMENT_CHANNELS, PAYMENT_FILE_ROLES,
  type PaymentCategory, type PaymentCategoryKey, type PaymentFileRole, type PaymentGroupKey, type PaymentInvoice, type PaymentRecord,
} from "@/lib/dms";
import { buildInvoicePdf, downloadBlob } from "@/lib/invoice-pdf";
import { ACCEPT_ATTR } from "@/lib/uploads";
import type { CurrencyCode } from "@/types/database";
import { cn, formatDate, formatDateTime } from "@/lib/utils";
import { methodLabel, useCockpit, type CockpitCtx } from "./context";
import { categoryByKey, categoryStatus, countsTowardGroup, groupStatus, summarizeCategory, totalsByCurrency, type CategorySummary, type ComponentStatus } from "./payment-model";

/*
 * Payments tab (030 · 032): slim progress bar + a 2-column grid that fits one desktop viewport. The cards come from
 * the student's layout (data.paymentPlan): Georgia = Admission · First Instalment · Second Instalment · Forex;
 * Russia = Admission · First Instalment · Second Instalment (INR components + USD Documentation Fee + optional
 * Personal Expenses).
 * All four cards share one restrained look — no icons, no edit pencils:
 *   header   title · status pill · [Record Payment | Verify pending]
 *   body     1 Admission Fee · 2 First Instalment: Applicable / Received / Remaining strip
 *            3 Second Instalment · 4 Forex: one borderless row per component (name · status · amount)
 *   footer   state note or Total · Paid · Due, and History (N) →
 * Fee revisions (029) happen only inside the Record Payment drawers. Recorded payments, files, verification,
 * invoices and the fee-revision audit log live in the History drawer.
 */

// ---------------------------------------------------------------- shared look
const recordBtn = "inline-flex h-7 shrink-0 items-center justify-center rounded-full bg-blue-600 px-3 text-[12px] font-medium whitespace-nowrap text-white transition-colors duration-150 hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50";
const verifyBtn = "inline-flex h-7 shrink-0 items-center justify-center rounded-full bg-amber-500 px-3 text-[12px] font-medium whitespace-nowrap text-white transition-colors duration-150 hover:bg-amber-600";
const miniBtn = "inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 [&_svg]:size-3.5";
const cardShell = "flex min-w-0 flex-col gap-3 rounded-2xl bg-white p-4 shadow-[0_4px_20px_rgba(15,23,42,0.04)] ring-1 ring-slate-900/[0.05] transition-shadow duration-300";
const cents = (n: number) => Math.round(n * 100);

function Pill({ tone, label }: { tone: BadgeTone; label: string }) {
  return <StatusBadge size="xs" tone={tone} label={label} dot={false} className="shrink-0 rounded-md border-0" />;
}

/** Strict status colours, identical on every card: Paid green · Partial amber · Pending grey. */
const STATUS_STYLE: Record<ComponentStatus, [string, string]> = {
  paid: ["Paid", "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/15"],
  partial: ["Partial", "bg-amber-50 text-amber-700 ring-1 ring-amber-600/15"],
  pending: ["Pending", "bg-slate-100 text-slate-600 ring-1 ring-slate-500/15"],
};
const StatusPill = ({ status }: { status: ComponentStatus }) => (
  <span className={cn("inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-[11px] font-semibold leading-none", STATUS_STYLE[status][1])}>{STATUS_STYLE[status][0]}</span>
);

type HistoryTarget = { keys: PaymentCategoryKey[]; group?: PaymentGroupKey; focusId?: string };
const historyFor = (data: CockpitCtx["data"], key: PaymentCategoryKey, focusId?: string): HistoryTarget => {
  const group = groupOf(data.paymentPlan, key);
  return group ? { keys: [...group.components], group: group.key, focusId } : { keys: [key], focusId };
};
const groupParts = (data: CockpitCtx["data"], group: PaymentGroupKey) =>
  (groupByKey(data.paymentPlan, group)?.components ?? []).map((k) => categoryByKey(data, k)).filter((c): c is PaymentCategory => c !== null).map((c) => summarizeCategory(data, c));
const singleCards = (data: CockpitCtx["data"]) => data.paymentPlan.singles.map((k) => categoryByKey(data, k)).filter((c): c is PaymentCategory => c !== null);

/** "₹4,10,000 + $2,900": one figure per currency (032 mixed-currency cards). */
function MoneyList({ items, className }: { items: { currency: CurrencyCode; amount: number }[]; className?: string }) {
  return items.map((t, i) => (
    <span key={t.currency} className="whitespace-nowrap">
      {i > 0 ? <span className="px-1 font-normal text-ink-4">+</span> : null}
      <CurrencyDisplay amount={t.amount} currency={t.currency} className={className} />
    </span>
  ));
}

/** Paid = verified money covers the applicable fee (or waived); Partial = some verified money; else Pending. */
const isCategoryComplete = (s: CategorySummary) => categoryStatus(s) === "paid";
/** Progress also needs upfront Admission Fee dues cleared (Stage 06 hold). */
function admissionComplete(a: CockpitCtx["data"]["admission"]) {
  if (!a) return false;
  return a.remaining_inr <= 0 && (a.status === "paid" || a.status === "waived") && (a.payment_type === "full" || Boolean(a.dues_cleared_at));
}
const statusPill = (s: CategorySummary) => <StatusPill status={categoryStatus(s)} />;

// ---------------------------------------------------------------- progress bar
function PaymentProgress() {
  const { data } = useCockpit();
  // 030: a grouped card counts only when every one of its (non-optional) components is Paid.
  const singles = singleCards(data);
  const groups = data.paymentPlan.groups.map((g) => groupParts(data, g.key)).filter((parts) => parts.length > 0);
  const total = singles.length + groups.length;
  const done = singles.filter((c) => c.key === "admission_fee" ? admissionComplete(data.admission) : isCategoryComplete(summarizeCategory(data, c))).length
    + groups.filter((parts) => groupStatus(parts) === "paid").length;
  const pct = total ? Math.round((100 * done) / total) : 0;
  return (
    <section className="flex items-center gap-4 rounded-xl bg-white px-4 py-2.5 ring-1 ring-slate-900/[0.05]">
      <h2 className="shrink-0 text-[13px] font-semibold text-ink">Payment Progress</h2>
      <div role="progressbar" aria-label="Payment cards completed" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="relative mx-2.5 h-5 min-w-0 flex-1">
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-slate-200/80">
          <div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-green-500 transition-all duration-700 ease-out motion-reduce:transition-none" style={{ width: `${pct}%` }} />
        </div>
        <span aria-hidden className="absolute top-1/2 grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-emerald-500 text-white shadow-[0_0_0_2.5px_rgba(255,255,255,1),0_3px_10px_rgba(16,185,129,0.35)] transition-[left] duration-700 ease-out motion-reduce:transition-none"
          style={{ left: `${pct}%` }}>
          <DollarSign className="size-3" strokeWidth={2.75} />
        </span>
      </div>
      <p className="tabular flex shrink-0 items-center gap-2 text-[12.5px] text-ink-2" aria-live="polite">
        <span><span className="font-bold text-ink">{done}</span><span className="text-ink-4"> / {total}</span> Completed</span>
        <span className={cn("rounded-full px-2 py-0.5 text-[11.5px] font-semibold", pct === 100 ? "bg-emerald-100 text-emerald-800" : "bg-emerald-50 text-emerald-700")}>{pct}%</span>
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- shared card parts
function Metric({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-4" title={hint}>{label}</dt>
      <dd className="tabular-nums mt-0.5 min-w-0 text-[15px] font-semibold text-ink">{children}</dd>
    </div>
  );
}

function HistoryButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className={cn(miniBtn, "-mr-1 whitespace-nowrap text-ink-2 hover:bg-slate-100 hover:text-ink [&_svg:last-child]:transition-transform hover:[&_svg:last-child]:translate-x-0.5")}>
      History <span className="tabular-nums text-ink-4">({count})</span> <ArrowRight />
    </button>
  );
}

function methodNote(category: PaymentCategory, a: CockpitCtx["data"]["admission"]) {
  if (category.key === "admission_fee") return `INR · ${a?.payment_type === "upfront" ? "Upfront / Partial" : "Full Payment"}`;
  return [channelSummary(categoryChannels(category)), category.coverage].filter(Boolean).join(" · ");
}

const cardFooter = "mt-auto flex min-h-8 min-w-0 items-center justify-between gap-3 border-t border-slate-100 pt-2.5 text-[12px]";

function CardAction({ s, onRecord, onVerify }: { s: CategorySummary; onRecord: () => void; onVerify: (paymentId: string) => void }) {
  const { data } = useCockpit();
  if (s.remaining <= 0) return null;
  if (s.loggable > 0) return data.student.status === "active" ? <button type="button" className={recordBtn} onClick={onRecord}>Record Payment</button> : null;
  const unverified = s.records.find((p) => p.status === "logged");
  if (!unverified) return null;
  return <button type="button" onClick={() => onVerify(unverified.id)} title={`Review ${unverified.payment_ref}`} className={verifyBtn}>Verify pending</button>;
}

function FeeCard({ category, onHistory }: { category: PaymentCategory; onHistory: (key: PaymentCategoryKey, focusId?: string) => void }) {
  const { data, actions, highlight, staffName } = useCockpit();
  const [clearing, startClear] = useTransition();
  const s = summarizeCategory(data, category);
  const a = category.key === "admission_fee" ? data.admission : null;
  const currency = s.currency;
  const live = s.records.filter((p) => p.status !== "rejected");
  const unverified = s.records.filter((p) => p.status === "logged").length;
  const last = live[0];

  const clearDues = () => startClear(async () => {
    const res = await markAdmissionDuesClearedAction({ studentId: data.student.id, note: null });
    if (!res.ok) return void toast.error(res.error.message);
    toast.success("Admission Fee dues cleared", { description: "Stage 06 · Pre-Departure is no longer held." });
  });

  const footer: ReactNode = a?.dues_cleared_at ? (
    <span className="truncate font-medium text-emerald-700" title={`Cleared by ${staffName(a.dues_cleared_by) ?? "—"} · ${formatDateTime(a.dues_cleared_at)} IST`}>
      Dues Cleared · <span className="tabular-nums">{formatDate(a.dues_cleared_at)}</span>
    </span>
  ) : a && s.remaining <= 0 && s.confirmed > 0 ? (
    <span className="flex min-w-0 items-center gap-2">
      <button type="button" disabled={clearing} onClick={clearDues}
        className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-emerald-600 px-2.5 text-[11.5px] font-medium whitespace-nowrap text-white hover:bg-emerald-700 disabled:opacity-60">
        {clearing ? <LoaderCircle className="size-3 animate-spin" /> : null} Mark Dues Cleared
      </button>
      <span className="truncate text-ink-3">{a.payment_type === "upfront" ? "Releases Stage 06" : "Balance ₹0"}</span>
    </span>
  ) : !live.length ? (
    <span className="truncate text-ink-4">No payments recorded yet</span>
  ) : unverified > 0 ? (
    <span className="truncate font-medium text-amber-700">{unverified} awaiting verification</span>
  ) : isCategoryComplete(s) ? (
    <span className="truncate font-medium text-emerald-700">Settled · <span className="tabular-nums">{formatDate(last.paid_at ?? last.paid_on)}</span></span>
  ) : (
    <span className="truncate text-ink-3">
      {a?.payment_type === "upfront" ? "Clear before Stage 06 · " : ""}Last paid <span className="tabular-nums">{formatDate(last.paid_at ?? last.paid_on)}</span>
    </span>
  );

  return (
    <article id={`fee-${category.fee_code}`} className={cn(cardShell, highlight === category.fee_code && "ring-2 ring-amber-300")}>
      <header className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="whitespace-nowrap text-[14px] font-semibold text-ink">{category.display_name}</h2>
          {statusPill(s)}
        </div>
        <CardAction s={s} onRecord={() => actions.logCategoryPayment(category.key)} onVerify={(id) => onHistory(category.key, id)} />
      </header>

      <dl className="grid grid-cols-3 gap-3 py-1">
        <Metric label="Applicable" hint={s.isRevised ? `Revised · default ${formatCurrency(s.defaultAmount, currency)}` : undefined}>
          <CurrencyDisplay amount={s.expected} currency={currency} className="whitespace-nowrap" />
        </Metric>
        <Metric label="Received"><CurrencyDisplay amount={s.confirmed} currency={currency} className="whitespace-nowrap" /></Metric>
        <Metric label="Remaining">
          <CurrencyDisplay amount={s.remaining} currency={currency} className={cn("whitespace-nowrap", s.remaining > 0 ? "text-amber-700" : "text-emerald-700")} />
        </Metric>
      </dl>

      <footer className={cardFooter}>
        <div className="flex min-w-0 flex-1 items-center">{footer}</div>
        <HistoryButton count={s.records.length} onClick={() => onHistory(category.key)} />
      </footer>
    </article>
  );
}

// ---------------------------------------------------------------- grouped card (030): Second Instalment · Forex
function ComponentLine({ s, onPay }: { s: CategorySummary; onPay: (() => void) | null }) {
  const { highlight } = useCockpit();
  const label = categoryLabel(s.category);
  const status = categoryStatus(s);
  const detail = s.unset ? "Optional · no amount set · enter it when recording a payment"
    : status === "partial" ? `${formatCurrency(s.confirmed, s.currency)} received · ${formatCurrency(s.remaining, s.currency)} remaining`
    : status === "paid" ? `${formatCurrency(s.confirmed, s.currency)} received` : `Nothing received yet${s.optional ? " · optional" : ""}`;
  return (
    <li id={`fee-${s.category.fee_code}`}
      className={cn("flex min-w-0 items-center justify-between gap-3 rounded-md py-1 ring-1 ring-transparent transition-shadow duration-300", highlight === s.category.fee_code && "ring-2 ring-amber-300")}>
      <div className="flex min-w-0 items-center gap-2">
        {onPay ? (
          <button type="button" onClick={onPay} title={`Record ${label}`} className="whitespace-nowrap text-left text-[13px] font-medium text-ink hover:text-blue-700">{label}</button>
        ) : <span className="whitespace-nowrap text-[13px] font-medium text-ink">{label}</span>}
        <Tooltip content={detail}><span tabIndex={0} className="shrink-0 outline-none">
          {s.unset ? <span className="inline-flex h-5 shrink-0 items-center rounded-md bg-slate-50 px-1.5 text-[11px] font-semibold leading-none text-ink-3 ring-1 ring-slate-500/15">Optional</span> : <StatusPill status={status} />}
        </span></Tooltip>
      </div>
      {s.unset ? <span className="shrink-0 whitespace-nowrap text-[12.5px] text-ink-4">Not set</span>
        : <CurrencyDisplay amount={s.expected} currency={s.currency} className="tabular-nums shrink-0 whitespace-nowrap text-[13.5px] font-semibold text-ink" />}
    </li>
  );
}

function GroupCard({ group, onHistory }: { group: PaymentGroupKey; onHistory: (target: HistoryTarget) => void }) {
  const { data, actions } = useCockpit();
  const meta = groupByKey(data.paymentPlan, group);
  const parts = groupParts(data, group);
  if (!meta || !parts.length) return null;
  const active = data.student.status === "active";
  const status = groupStatus(parts);
  // 032: totals per currency over the components that count (an optional component without an amount does not).
  const counted = parts.filter(countsTowardGroup);
  const records = parts.flatMap((p) => p.records);
  const unverified = records.find((p) => p.status === "logged");
  const canRecord = active && parts.some((p) => p.loggable > 0 || p.unset);
  const target: HistoryTarget = { keys: parts.map((p) => p.category.key), group };
  const due = totalsByCurrency(counted, (p) => p.remaining);
  const dueAny = due.some((t) => t.amount > 0);

  return (
    <article className={cardShell}>
      <header className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="whitespace-nowrap text-[14px] font-semibold text-ink">{meta.label}</h2>
          <StatusPill status={status} />
        </div>
        {canRecord ? <button type="button" className={recordBtn} onClick={() => actions.logGroupPayment(group)}>Record Payment</button>
          : unverified ? <button type="button" onClick={() => onHistory({ ...target, focusId: unverified.id })} title={`Review ${unverified.payment_ref}`} className={verifyBtn}>Verify pending</button>
            : null}
      </header>

      <ul className="space-y-0.5">
        {parts.map((p) => (
          <ComponentLine key={p.category.key} s={p} onPay={active && (p.loggable > 0 || p.unset) ? () => actions.logGroupPayment(group, [p.category.key]) : null} />
        ))}
      </ul>

      <footer className={cardFooter}>
        <dl className="tabular-nums flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 gap-y-0.5">
          {([["Total", totalsByCurrency(counted, (p) => p.expected), "text-ink"], ["Paid", totalsByCurrency(counted, (p) => p.confirmed), "text-ink"],
            ["Due", due, dueAny ? "text-amber-700" : "text-emerald-700"]] as const).map(([label, value, tone]) => (
            <div key={label} className="flex items-baseline gap-1.5">
              <dt className="text-ink-3">{label}</dt>
              <dd className="flex flex-wrap items-baseline"><MoneyList items={value} className={cn("text-[12.5px] font-semibold", tone)} /></dd>
            </div>
          ))}
        </dl>
        <HistoryButton count={records.length} onClick={() => onHistory(target)} />
      </footer>
    </article>
  );
}

// ---------------------------------------------------------------- History drawer: payments, files, verification, invoices, fee revisions
const ROLE_FILE_ID: Record<Exclude<PaymentFileRole, "receipt">, keyof PaymentRecord> = {
  swift_receipt: "swift_receipt_file_id", payment_proof: "payment_proof_file_id", tt_copy: "tt_copy_file_id",
};

function FileSlot({ payment, role, onPreview }: { payment: PaymentRecord; role: PaymentFileRole; onPreview: (title: string, url: string) => void }) {
  const { data } = useCockpit();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const label = PAYMENT_FILE_ROLES[role];
  const item = data.dmsItems.find((i) => i.id === payment.receipt_item_id)
    ?? data.dmsItems.find((i) => i.payment_category === payment.category && !i.is_archived && !i.is_folder);
  const linked = role === "receipt"
    ? (payment.receipt_path ? { bucket: "student-documents" as const, path: payment.receipt_path, name: payment.receipt_file_name ?? "receipt", mime: null }
      : payment.legacy_receipt_path ? { bucket: "payment-receipts" as const, path: payment.legacy_receipt_path, name: "receipt", mime: null } : null)
    : (() => { const f = data.dmsFiles.find((x) => x.id === payment[ROLE_FILE_ID[role]]); return f ? { bucket: "student-documents" as const, path: f.storage_path, name: f.file_name, mime: f.mime_type } : null; })();
  const attach = async (file: File | undefined) => {
    if (!file || busy || !item) return;
    setBusy(true);
    const failure = await sendFile(item, file, "original", null, payment.id, role).finally(() => setBusy(false));
    if (!failure) router.refresh();
  };
  const drop = useFileDrop((files) => void attach(files[0]), { disabled: busy || Boolean(linked) || payment.status === "rejected" || !item });

  if (linked) {
    const downloadName = paymentFileDownloadName({ studentName: data.student.full_name, ...data }, payment, role,
      { fileName: linked.name === "receipt" ? null : linked.name, storagePath: linked.path, mimeType: linked.mime });
    const preview = async () => { const url = await openStoredFile(linked.bucket, linked.path, false); if (url) onPreview(`${label} · ${payment.payment_ref}`, url); };
    return (
      <div className="flex min-w-0 items-center gap-2 rounded-xl bg-white px-3 py-2 ring-1 ring-slate-900/[0.05]">
        <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-emerald-50 text-emerald-600 [&_svg]:size-3.5"><FileText /></span>
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] font-medium text-ink">{label}</p>
          <p className="truncate text-[11.5px] text-ink-3" title={linked.name}>{linked.name}</p>
        </div>
        <button type="button" onClick={preview} className={cn(miniBtn, "text-ink-2 hover:bg-slate-100 hover:text-ink")}><Eye /> Preview</button>
        <button type="button" onClick={() => openStoredFile(linked.bucket, linked.path, true, downloadName)} aria-label={`Download ${label}`} className={cn(miniBtn, "text-ink-2 hover:bg-slate-100 hover:text-ink")}><Download /></button>
      </div>
    );
  }
  if (payment.status === "rejected" || !item) return null;
  return (
    <>
      <button type="button" disabled={busy} onClick={() => input.current?.click()} {...drop.handlers}
        className={cn("flex min-w-0 items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white/60 px-3 py-2 text-left transition-colors duration-150 hover:border-blue-400 hover:bg-blue-50/40 disabled:opacity-60", drop.active && DROP_ACTIVE)}>
        <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-slate-100 text-ink-3 [&_svg]:size-3.5">{busy ? <LoaderCircle className="animate-spin" /> : <Paperclip />}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[12.5px] font-medium text-ink-2">{label}</span>
          <span className="block text-[11.5px] text-blue-600">{busy ? "Uploading…" : "Attach file"}</span>
        </span>
      </button>
      <input ref={input} type="file" hidden accept={ACCEPT_ATTR} onChange={(e) => { void attach(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} />
    </>
  );
}

function downloadInvoice(data: CockpitCtx["data"], v: PaymentInvoice) {
  const p = v.payment_id ? data.payments.find((x) => x.id === v.payment_id) : undefined;
  const blob = buildInvoicePdf({
    invoiceNumber: v.invoice_number, version: v.version, invoiceDate: formatDateTime(v.created_at),
    studentName: data.overview.full_name, studentCode: data.overview.student_code, university: data.overview.university_name,
    category: "Admission Fee", paymentType: v.payment_type, originalFee: v.original_fee_inr, discount: v.discount_inr,
    amountReceived: v.amount_received_inr, remaining: v.remaining_balance_inr, notice: v.notice_text,
    payment: p ? { ref: p.payment_ref, amount: p.amount_inr ?? p.ledger_amount, method: methodLabel(p.payment_method),
      paidAt: p.paid_at ? formatDateTime(p.paid_at) : formatDate(p.paid_on), reference: p.transaction_reference, channel: p.payment_channel } : null,
  });
  downloadBlob(blob, `${v.invoice_number}.pdf`);
}

function PaymentEntry({ payment, invoice, focused, onEdit }: { payment: PaymentRecord; invoice?: PaymentInvoice; focused: boolean; onEdit: () => void }) {
  const { data, staffName } = useCockpit();
  // 030: sibling component records saved in the same combined payment.
  const siblings = payment.payment_group_id ? data.payments.filter((p) => p.payment_group_id === payment.payment_group_id && p.id !== payment.id) : [];
  const [open, setOpen] = useState(focused);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (focused) row.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }, [focused]);
  const [preview, setPreview] = useState<{ title: string; url: string } | null>(null);
  const [pending, start] = useTransition();
  const roles = payment.category ? CATEGORY_FILE_ROLES[payment.category] : (["receipt"] as PaymentFileRole[]);
  const attached = roles.filter((r) => r === "receipt" ? Boolean(payment.receipt_path || payment.legacy_receipt_path) : Boolean(payment[ROLE_FILE_ID[r]])).length + (invoice ? 1 : 0);
  const verified = payment.status === "confirmed";
  const rejected = payment.status === "rejected";
  const paidAt = payment.paid_at ? formatDateTime(payment.paid_at) : formatDate(payment.paid_on);
  const how = [payment.payment_channel ? PAYMENT_CHANNELS[payment.payment_channel] : null, payment.payment_mode, methodLabel(payment.payment_method)].filter(Boolean).join(" · ");

  // Payments logged without confirmation (pre-019 or Finance-queue entries) are verified here.
  const verify = () => start(async () => {
    const before = Boolean(data.student.gate0_cleared_at);
    const res = await confirmStudentPaymentAction(payment.id);
    if (!res.ok) return void toast.error(res.error.message);
    if (!celebrateGateUnlock(before, res.data.gate0_cleared, data.admissionStages[0]?.full_name)) toast.success("Payment verified", { description: payment.payment_ref });
  });

  return (
    <li ref={row} className={cn("rounded-xl ring-1 ring-slate-900/[0.05] transition-colors duration-150", open ? "bg-slate-50/80" : "bg-white hover:bg-slate-50/60", focused && payment.status === "logged" && "ring-2 ring-amber-300")}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left">
        <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg [&_svg]:size-4", rejected ? "bg-rose-50 text-rose-600" : verified ? "bg-emerald-50 text-emerald-600" : "bg-amber-50 text-amber-600")}>
          {verified ? <CircleCheckBig /> : rejected ? <CircleAlert /> : <Wallet />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 text-[13px] font-semibold text-ink">
            <span className="figure text-[12px] font-medium text-ink-3">{payment.payment_ref}</span>
            {payment.amount_usd !== null
              ? <>
                  <CurrencyDisplay amount={payment.amount_usd} currency="USD" className={cn(rejected && "line-through")} />
                  {payment.amount_inr !== null ? <span className="text-[12px] font-medium text-ink-3">· <CurrencyDisplay amount={payment.amount_inr} currency="INR" className={cn("text-ink-2", rejected && "line-through")} /></span> : null}
                </>
              : <CurrencyDisplay amount={payment.amount_inr ?? payment.ledger_amount} currency={payment.amount_inr !== null ? "INR" : (payment.ledger_currency as CurrencyCode)} className={cn(rejected && "line-through")} />}
          </span>
          <span className="block text-[12px] leading-[18px] text-ink-3">{how} · <span className="tabular">{paidAt}</span> IST</span>
          {siblings.length ? (
            <span className="mt-0.5 inline-flex max-w-full items-center gap-1 rounded-md bg-blue-50 px-1.5 text-[11px] font-medium text-blue-700" title="Saved together as one combined payment; each component keeps its own record">
              <Link2 className="size-3 shrink-0" /><span className="truncate">Combined with {siblings.map((p) => { const c = categoryByKey(data, p.category); return c ? categoryLabel(c) : p.payment_ref; }).join(", ")}</span>
            </span>
          ) : null}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-ink-3"><Paperclip className="size-3" /><span className="tabular">{attached}</span></span>
        <Pill tone={verified ? "emerald" : rejected ? "rose" : "amber"} label={verified ? "Verified" : rejected ? "Rejected" : "Unverified"} />
        <ChevronDown className={cn("size-4 shrink-0 text-ink-4 transition-transform duration-150", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="space-y-3 px-3 pb-3 sm:pl-[56px]">
          <p className="text-[12px] leading-5 text-ink-3">
            {payment.amount_usd !== null && payment.exchange_rate !== null ? <>Recorded rate <span className="figure text-ink-2">₹{payment.exchange_rate}</span> · </> : null}
            {payment.transaction_reference ? <>Ref <span className="figure text-ink-2">{payment.transaction_reference}</span> · </> : null}
            Recorded by {staffName(payment.logged_by) ?? "—"} · <span className="tabular">{formatDateTime(payment.logged_at)}</span> IST
            {verified && payment.confirmed_at ? <> · verified <span className="tabular">{formatDateTime(payment.confirmed_at)}</span></> : null}
            {payment.remarks ? <> · “{payment.remarks}”</> : null}
            {rejected && payment.rejection_reason ? <span className="text-rose-700"> · Rejected: {payment.rejection_reason}</span> : null}
          </p>
          <div className="grid grid-cols-1 gap-2 @[30rem]:grid-cols-2">
            {roles.map((role) => <FileSlot key={role} payment={payment} role={role} onPreview={(title, url) => setPreview({ title, url })} />)}
            {invoice ? (
              <div className="flex min-w-0 items-center gap-2 rounded-xl bg-white px-3 py-2 ring-1 ring-slate-900/[0.05]">
                <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-600 [&_svg]:size-3.5"><Receipt /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-[12.5px] font-medium text-ink">Invoice PDF</p>
                  <p className="figure truncate text-[11.5px] text-ink-3">{invoice.invoice_number} · v{invoice.version}</p>
                </div>
                <button type="button" onClick={() => downloadInvoice(data, invoice)} className={cn(miniBtn, "text-ink-2 hover:bg-slate-100 hover:text-ink")}><Download /> Download</button>
              </div>
            ) : null}
          </div>
          {payment.status === "logged" ? (
            <div className="flex flex-wrap gap-2">
              <Button size="xs" onClick={verify} disabled={pending}>{pending ? <LoaderCircle className="animate-spin" /> : <Check />} Verify payment</Button>
              <Button size="xs" variant="secondary" onClick={onEdit} disabled={pending}><PencilLine /> Edit payment</Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <Modal open={preview !== null} onClose={() => setPreview(null)} title={preview?.title ?? ""} size="xl">
        {preview ? <iframe className="h-[65vh] w-full" title={preview.title} src={preview.url} /> : null}
      </Modal>
    </li>
  );
}

function SectionTitle({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4">
      {children}{count !== undefined ? <span className="tabular font-medium">· {count}</span> : null}
    </p>
  );
}

function RevisionLog({ s, titled }: { s: CategorySummary; titled?: boolean }) {
  const { data, staffName } = useCockpit();
  const revisions = data.feeRevisions.filter((r) => r.fee_category === s.category.key);
  return (
    <section>
      <SectionTitle count={revisions.length}>Fee revision audit log{titled ? ` · ${categoryLabel(s.category)}` : ""}</SectionTitle>
      {revisions.length ? (
        <ol className="space-y-1.5">
          {revisions.map((r) => (
            <li key={r.id} className="flex min-w-0 items-start gap-2.5 rounded-xl bg-white px-3 py-2 ring-1 ring-slate-900/[0.05]">
              <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-violet-50 text-violet-600 [&_svg]:size-3.5"><PencilLine /></span>
              <div className="min-w-0 flex-1 text-[12px] leading-[18px]">
                <p className="flex flex-wrap items-center gap-x-1.5 font-semibold text-ink">
                  <CurrencyDisplay amount={r.previous_amount} currency={r.currency} className="text-ink-3 line-through decoration-slate-300" />
                  <ArrowRight className="size-3 text-ink-4" />
                  <CurrencyDisplay amount={r.revised_amount} currency={r.currency} />
                  {cents(r.revised_amount) === cents(r.default_amount) ? <span className="rounded bg-slate-100 px-1 text-[10px] font-semibold text-ink-3">Default</span> : null}
                </p>
                <p className="text-ink-3">{staffName(r.changed_by) ?? "—"} · <span className="tabular">{formatDateTime(r.changed_at)}</span> IST</p>
                {r.reason ? <p className="text-ink-2">“{r.reason}”</p> : null}
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="rounded-xl bg-slate-50/70 px-3 py-2 text-[12px] text-ink-3">
          No revisions · the default fee of <CurrencyDisplay amount={s.defaultAmount} currency={s.currency} className="text-ink-2" /> applies.
        </p>
      )}
    </section>
  );
}

function PaymentList({ s, focusId, onClose }: { s: CategorySummary; focusId?: string; onClose: () => void }) {
  const { data, actions } = useCockpit();
  const isAdmission = s.category.key === "admission_fee";
  if (!s.records.length) return <p className="rounded-xl bg-slate-50/70 px-3 py-2 text-[12px] text-ink-3">No payments recorded yet.</p>;
  return (
    <ul className="space-y-1.5">
      {s.records.map((p) => (
        <PaymentEntry key={`${p.id}:${focusId === p.id}`} payment={p} focused={focusId === p.id}
          invoice={isAdmission ? data.invoices.find((v) => v.payment_id === p.id) : undefined}
          onEdit={() => { onClose(); actions.editPayment(p); }} />
      ))}
    </ul>
  );
}

function SummaryStrip({ expected, confirmed, remaining, currency, revised }: { expected: number; confirmed: number; remaining: number; currency: CurrencyCode; revised?: boolean }) {
  return (
    <dl className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50/80 px-3 py-2.5">
      <Metric label="Applicable" hint={revised ? "Revised for this student" : undefined}>
        <CurrencyDisplay amount={expected} currency={currency} />
      </Metric>
      <Metric label="Received"><CurrencyDisplay amount={confirmed} currency={currency} /></Metric>
      <Metric label="Remaining"><CurrencyDisplay amount={remaining} currency={currency} className={remaining > 0 ? "text-amber-700" : "text-emerald-700"} /></Metric>
    </dl>
  );
}

function HistoryDrawer({ open, onClose }: { open: HistoryTarget | null; onClose: () => void }) {
  const { data, actions } = useCockpit();
  const parts = (open?.keys ?? []).map((k) => categoryByKey(data, k)).filter((c): c is PaymentCategory => c !== null).map((c) => summarizeCategory(data, c));
  const group = open?.group ?? null;
  const single = !group ? parts[0] ?? null : null;
  const isAdmission = single?.category.key === "admission_fee";
  const looseInvoices = isAdmission && single ? data.invoices.filter((v) => !v.payment_id || !single.records.some((p) => p.id === v.payment_id)) : [];
  const counted = parts.filter(countsTowardGroup);
  const loggable = totalsByCurrency(counted, (p) => p.loggable).filter((t) => t.amount > 0);
  const title = group ? `${groupByKey(data.paymentPlan, group)?.label ?? "Payments"} · History` : single ? `${single.category.display_name} · History` : "History";
  const record = () => {
    onClose();
    if (group) actions.logGroupPayment(group);
    else if (single) actions.logCategoryPayment(single.category.key);
  };

  return (
    <SlideOverDrawer open={open !== null} onClose={onClose} width="form" title={title}
      description={group ? parts.map((p) => categoryLabel(p.category)).join(" · ") : single ? methodNote(single.category, data.admission) : undefined}
      footer={parts.length && loggable.length && data.student.status === "active" ? (
        <div className="flex w-full items-center gap-3">
          <p className="min-w-0 flex-1 text-[12px] text-ink-3"><MoneyList items={loggable} className="text-ink-2" /> open to record</p>
          <button type="button" className={recordBtn} onClick={record}>Record Payment</button>
        </div>
      ) : undefined}>
      {single ? (
        <div className="@container space-y-5">
          <SummaryStrip expected={single.expected} confirmed={single.confirmed} remaining={single.remaining} currency={single.currency} revised={single.isRevised} />
          <section>
            <SectionTitle count={single.records.length}>Recorded payments</SectionTitle>
            <PaymentList s={single} focusId={open?.focusId} onClose={onClose} />
          </section>
          {looseInvoices.length ? (
            <section>
              <SectionTitle count={looseInvoices.length}>Other invoices</SectionTitle>
              <div className="flex flex-wrap gap-1.5">
                {looseInvoices.map((v) => (
                  <button key={v.id} type="button" onClick={() => downloadInvoice(data, v)} className={cn(miniBtn, "bg-slate-50 text-ink-2 ring-1 ring-slate-900/[0.05] hover:bg-slate-100")}>
                    <Download /> <span className="figure">{v.invoice_number}</span> v{v.version}
                  </button>
                ))}
              </div>
            </section>
          ) : null}
          <RevisionLog s={single} />
        </div>
      ) : group && parts.length ? (
        <div className="@container space-y-5">
          {counted.length && counted.every((p) => p.currency === counted[0].currency) ? (
            <SummaryStrip expected={counted.reduce((n, p) => n + cents(p.expected), 0) / 100} confirmed={counted.reduce((n, p) => n + cents(p.confirmed), 0) / 100}
              remaining={counted.reduce((n, p) => n + cents(p.remaining), 0) / 100} currency={counted[0].currency} />
          ) : (
            <dl className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50/80 px-3 py-2.5">
              <Metric label="Applicable"><span className="flex flex-col text-[13.5px]"><MoneyList items={totalsByCurrency(counted, (p) => p.expected)} /></span></Metric>
              <Metric label="Received"><span className="flex flex-col text-[13.5px]"><MoneyList items={totalsByCurrency(counted, (p) => p.confirmed)} /></span></Metric>
              <Metric label="Remaining"><span className="flex flex-col text-[13.5px]"><MoneyList items={totalsByCurrency(counted, (p) => p.remaining)} className="text-amber-700" /></span></Metric>
            </dl>
          )}
          {parts.map((p) => (
            <section key={p.category.key} className="space-y-2">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="truncate text-[13px] font-semibold text-ink">{categoryLabel(p.category)}</h3>
                {statusPill(p)}
                <span className="ml-auto shrink-0 text-[11.5px] text-ink-3">
                  {p.unset ? <>Optional · not set</> : <><CurrencyDisplay amount={p.confirmed} currency={p.currency} className="text-ink-2" /> of <CurrencyDisplay amount={p.expected} currency={p.currency} className="text-ink-2" /></>}
                  <span className="tabular"> · {p.records.length} payment{p.records.length === 1 ? "" : "s"}</span>
                </span>
              </div>
              <PaymentList s={p} focusId={open?.focusId} onClose={onClose} />
            </section>
          ))}
          {parts.map((p) => <RevisionLog key={`rev-${p.category.key}`} s={p} titled />)}
        </div>
      ) : null}
    </SlideOverDrawer>
  );
}

// ---------------------------------------------------------------- tab
export function PaymentsTab() {
  const { data } = useCockpit();
  const [history, setHistory] = useState<HistoryTarget | null>(null);
  const singles = singleCards(data);
  return (
    <div className="space-y-3">
      <PaymentProgress />
      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
        {singles.map((c) => <FeeCard key={c.key} category={c} onHistory={(key, focusId) => setHistory(historyFor(data, key, focusId))} />)}
        {data.paymentPlan.groups.map((g) => <GroupCard key={g.key} group={g.key} onHistory={setHistory} />)}
      </div>
      <HistoryDrawer open={history} onClose={() => setHistory(null)} />
    </div>
  );
}
