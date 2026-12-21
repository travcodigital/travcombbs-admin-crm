"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Check, FileText, LoaderCircle, Lock, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { logCombinedPaymentAction, logStudentPaymentAction, recordAdmissionPaymentAction } from "@/app/actions/payments";
import { sendFile } from "@/components/dms/workspace";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/components/ui/currency-display";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IndianDateInput, IndianDateTimeInput } from "@/components/ui/indian-date-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { categoryChannels, categoryLabel, channelSummary, groupByKey, PAYMENT_CHANNELS, PAYMENT_FILE_ROLES, paymentFileItem, type Item, type PaymentCategory, type PaymentCategoryKey, type PaymentChannel, type PaymentFileRole, type PaymentGroupKey } from "@/lib/dms";
import { ACCEPT_ATTR, validateFile } from "@/lib/uploads";
import type { PaymentMethod } from "@/types/database";
import { cn } from "@/lib/utils";
import { PAYMENT_METHODS, useCockpit } from "./context";
import { ReviseFee } from "./fee-editor";
import { categoryByKey, categoryStatus, istInputToIso, istLocalInput, summarizeCategory, type CategorySummary } from "./payment-model";
import { ForexCalcButton } from "@/components/forex/in-place-forex-modal";
import { DROP_ACTIVE, useFileDrop } from "@/components/ui/use-file-drop";
import { MoneyInput, RemainingBreakdown, UsdInrRow, type BreakdownRow } from "./payment-fields";
import { emitCrmChange } from "@/lib/crm-sync-bus";
import { PAYMENT_TABLES } from "@/lib/realtime-sync";

const money = (value: string) => /^\d+(?:\.\d{1,2})?$/.test(value.trim());
const round2 = (n: number) => Math.round(n * 100) / 100;
const cents = (n: number) => Math.round(n * 100);

const STATUS_PILL = {
  paid: ["Paid", "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/15"],
  partial: ["Partial", "bg-amber-50 text-amber-700 ring-1 ring-amber-600/15"],
  pending: ["Pending", "bg-slate-100 text-slate-600 ring-1 ring-slate-500/15"],
} as const;

/** File picker slot: the file is uploaded after the payment is saved and linked to that payment record. */
function FileSlot({ role, file, onChange, required }: { role: PaymentFileRole; file: File | null; onChange: (f: File | null) => void; required?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const label = PAYMENT_FILE_ROLES[role];
  const pick = (f: File | undefined) => {
    if (!f) return;
    const error = validateFile(f, "student-documents");
    if (error) { setProblem(error); return; }
    setProblem(null);
    onChange(f);
  };
  const drop = useFileDrop((files) => pick(files[0]));
  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-[12.5px] font-medium text-ink">{label}{required ? <span className="text-rose-600"> *</span> : <span className="font-normal text-ink-4"> · optional</span>}</p>
      {file ? (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/50 px-3 py-2.5">
          <FileText className="size-4 shrink-0 text-emerald-700" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12.5px] font-medium text-ink" title={file.name}>{file.name}</span>
            <span className="tabular-nums block text-[11px] text-ink-3">{file.size >= 1048576 ? `${(file.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(file.size / 1024))} KB`} · ready</span>
          </span>
          <button type="button" onClick={() => onChange(null)} aria-label={`Remove ${label}`} className="grid size-6 max-sm:size-9 max-sm:-mr-1.5 place-items-center rounded-md text-ink-3 hover:bg-white hover:text-ink"><X className="size-3.5" /></button>
        </div>
      ) : (
        <button type="button" onClick={() => input.current?.click()}
          {...drop.handlers}
          className={cn("flex w-full items-center justify-center gap-2 rounded-xl border border-dashed bg-white px-3 py-3 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-blue-400 hover:bg-blue-50/40 hover:text-blue-700",
            problem ? "border-rose-300" : "border-line-strong", drop.active && DROP_ACTIVE)}>
          <Upload className="size-4" /> Upload {label}
        </button>
      )}
      {problem ? <p role="alert" className="mt-1 text-[11.5px] leading-4 text-rose-600">{problem}</p> : null}
      <input ref={input} type="file" hidden accept={ACCEPT_ATTR} onChange={(e) => { pick(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} />
    </div>
  );
}

/**
 * Saves the attached files against the new payment, each on its canonical checklist slot (047: Georgia Stage 02
 * Payment Proof / TT Copy have their own; otherwise the category's receipt item). Returns how many failed (the payment
 * itself is already saved).
 */
async function uploadPaymentFiles(items: Item[], key: PaymentCategoryKey, paymentId: string, files: [PaymentFileRole, File | null][]) {
  const queue = files.filter((f): f is [PaymentFileRole, File] => f[1] !== null);
  if (!queue.length) return 0;
  let failed = 0;
  for (const [role, file] of queue) {
    const item = paymentFileItem(items, key, role);
    if (!item) { toast.error("No checklist item for this payment file; attach it from the payment record."); failed++; continue; }
    if (await sendFile(item, file, "original", null, paymentId, role)) failed++;
  }
  return failed;
}

/** Steps 9–10: compact final summary directly above the full-width primary CTA, with validation errors. */
function DrawerFooter({ rows, error, label, pending, disabled, onSubmit }: {
  rows: [string, ReactNode, string?][]; error: string | null; label: string; pending: boolean; disabled?: boolean; onSubmit: () => void;
}) {
  return (
    <div className="w-full space-y-2.5">
      <dl className="divide-y divide-line-soft overflow-hidden rounded-xl bg-slate-50 ring-1 ring-slate-900/[0.05] max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-4 max-sm:gap-y-1.5 max-sm:divide-y-0 max-sm:rounded-none max-sm:bg-transparent max-sm:ring-0" aria-live="polite">
        {rows.map(([name, value, tone]) => (
          <div key={name} className="flex items-baseline justify-between gap-3 px-3.5 py-1.5 max-sm:block max-sm:min-w-0 max-sm:p-0">
            <dt className="shrink-0 text-[12px] text-ink-3">{name}</dt>
            <dd className={cn("tabular-nums min-w-0 truncate text-right text-[13px] font-semibold text-ink max-sm:text-left max-sm:text-[14px]", tone)}>{value}</dd>
          </div>
        ))}
      </dl>
      {error ? <p role="alert" className="break-words text-[12px] leading-4 text-rose-600">{error}</p> : null}
      <Button className="w-full max-sm:h-11" size="md" onClick={onSubmit} disabled={pending || disabled}>
        {pending ? <LoaderCircle className="animate-spin" /> : null} {pending ? "Recording…" : label}
      </Button>
    </div>
  );
}

const sectionLabel = "text-[12.5px] font-medium text-ink";

const AmountInput = MoneyInput;
/** 032: Russian universities get the live Applicable → Previously Paid → Receiving → Remaining breakdown. */
const isRussia = (countryCode: string | null) => countryCode?.toUpperCase() === "RU";
const breakdownRow = (s: CategorySummary, receiving: number): BreakdownRow => ({
  label: categoryLabel(s.category), currency: s.currency, applicable: s.expected,
  previous: (cents(s.confirmed) + cents(s.logged)) / 100, receiving: Math.max(0, receiving),
});

// ---------------------------------------------------------------- Admission Fee
export function AdmissionPaymentDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useCockpit();
  const router = useRouter();
  const a = data.admission;
  const termsLocked = Boolean(a && (a.received_inr > 0 || a.pending_inr > 0));
  // 029: a student-specific Admission Fee is the price itself; discounts are refused by the DB.
  const feeRevised = Boolean(data.feeBalances.find((b) => b.fee_category === "admission_fee")?.revised_at);
  const [type, setType] = useState<"full" | "upfront">("full");
  const [discount, setDiscount] = useState("");
  const [amount, setAmount] = useState("");
  const [paidAt, setPaidAt] = useState("");
  const [maxPaidAt, setMaxPaidAt] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("upi");
  const [reference, setReference] = useState("");
  const [remarks, setRemarks] = useState("");
  const [swift, setSwift] = useState<File | null>(null);
  const [proof, setProof] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!open || !a) return;
    const now = istLocalInput();
    /* eslint-disable react-hooks/set-state-in-effect -- reset the form each time the drawer opens */
    setType(a.payment_type); setDiscount(a.discount_inr ? String(a.discount_inr) : ""); setAmount("");
    setPaidAt(now); setMaxPaidAt(now); setMethod("upi"); setReference(""); setRemarks(""); setSwift(null); setProof(null); setError(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the drawer opens
  }, [open]);

  if (!a) return null;
  const admission = categoryByKey(data, "admission_fee");
  const admissionSummary = admission ? summarizeCategory(data, admission) : null;
  const canRevise = data.student.status === "active" && !a.dues_cleared_at && admissionSummary !== null;
  const total = a.original_inr;
  const disc = feeRevised || discount.trim() === "" ? 0 : Number(discount);
  const revised = round2(total - (Number.isFinite(disc) ? disc : 0));
  const payable = round2(revised - a.received_inr - a.pending_inr);
  const received = type === "full" ? payable : Number(amount) || 0;
  const after = round2(payable - received);
  const methodName = PAYMENT_METHODS.find((m) => m.value === method)?.label ?? method;

  const submit = () => {
    if (!feeRevised && discount.trim() && (!money(discount) || disc >= total)) return setError(`Enter a discount below ${formatCurrency(total, "INR")} (max 2 decimals).`);
    if (payable <= 0) return setError("Nothing is left to collect on the Admission Fee.");
    if (type === "upfront" && (!money(amount) || received <= 0)) return setError("Enter the amount received.");
    if (received > payable + 0.001) return setError(`Amount exceeds the remaining payable (${formatCurrency(payable, "INR")}).`);
    if (!paidAt || paidAt > maxPaidAt) return setError("Enter a payment date and time that is not in the future.");
    setError(null);
    start(async () => {
      const res = await recordAdmissionPaymentAction({ studentId: data.student.id, paymentType: type, discountInr: disc, amountInr: round2(received),
        paidAt: istInputToIso(paidAt), method, reference: reference.trim() || null, remarks: remarks.trim() || null });
      if (!res.ok) return void setError(res.error.message);
      const failed = await uploadPaymentFiles(data.dmsItems, "admission_fee", res.data.paymentId, [["swift_receipt", swift], ["payment_proof", proof]]);
      toast.success("Admission Fee payment verified", {
        description: `${formatCurrency(received, "INR")} · invoice generated${after > 0 ? ` · ${formatCurrency(after, "INR")} outstanding` : ""}${failed ? " · retry failed uploads from the payment record" : ""}`,
      });
      // The action already refreshed this tab; attached files announced themselves. Other tabs / pages sync via the bus.
      if (!emitCrmChange({ studentId: data.student.id, tables: PAYMENT_TABLES, refreshed: true })) router.refresh();
      onClose();
    });
  };

  return (
    <SlideOverDrawer open={open} onClose={() => !pending && onClose()} width="form" title="Record Admission Fee payment"
      description="Saved as verified immediately · a new invoice version is generated"
      footer={
        <DrawerFooter pending={pending} disabled={payable <= 0} error={error} label="Record Payment" onSubmit={submit}
          rows={[
            ["Component", "Admission Fee"],
            ["Amount (INR)", formatCurrency(received, "INR")],
            ["Payment method", methodName],
            ["Remaining balance", formatCurrency(Math.max(after, 0), "INR"), after > 0 ? "text-amber-700" : "text-emerald-700"],
          ]} />
      }>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="space-y-1.5">
          <p className={sectionLabel}>Payment Type</p>
          <div className={cn(termsLocked && "pointer-events-none opacity-60")}>
            <SegmentedControl fullWidth ariaLabel="Payment type" value={type} onChange={setType}
              items={[{ value: "full", label: "Full Payment" }, { value: "upfront", label: "Upfront / Partial Payment" }]} />
          </div>
          {termsLocked ? <p className="text-[11.5px] text-ink-3">Payment type and discount are fixed after the first payment. Record the balance below.</p> : null}
        </div>
        <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
          <Field label={feeRevised ? "Applicable Admission Fee" : "Total Admission Fee"} htmlFor="af-total" hint={feeRevised ? "Student-specific fee" : undefined}>
            <Input id="af-total" className="figure" value={formatCurrency(total, "INR")} readOnly disabled />
          </Field>
          <Field label="Discount Amount (INR)" htmlFor="af-discount" hint={feeRevised ? "Revise the fee instead" : termsLocked ? "Fixed" : "Optional"}>
            <Input id="af-discount" inputMode="decimal" className="figure" placeholder="0" value={feeRevised ? "" : discount} disabled={termsLocked || feeRevised} onChange={(e) => setDiscount(e.target.value)} />
          </Field>
        </div>
        {canRevise && admissionSummary ? <ReviseFee summaries={[admissionSummary]} /> : null}

        <Field label="Amount Received (INR)" htmlFor="af-amount" required hint={type === "full" ? "Full Payment collects the full remaining payable" : `Up to ${formatCurrency(Math.max(payable, 0), "INR")}`}
          aside={type === "upfront" ? <ForexCalcButton applyUsd={false} onApply={(r) => setAmount(String(r.inr))} /> : undefined}>
          <AmountInput id="af-amount" currency="INR" value={type === "full" ? String(Math.max(payable, 0)) : amount} readOnly={type === "full"} onChange={setAmount} />
        </Field>
        {after > 0 ? <p className="rounded-xl bg-amber-50 px-3.5 py-2.5 text-[12.5px] font-medium text-amber-800">Outstanding balance must be cleared before departure (Stage 06).</p> : null}

        <Field label="Payment Method" htmlFor="af-method" required>
          <Select id="af-method" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </Select>
        </Field>
        <Field label="Payment Date & Time (IST)" htmlFor="af-at" required>
          <IndianDateTimeInput id="af-at" value={paidAt} max={maxPaidAt} onChange={setPaidAt} />
        </Field>
        <FileSlot role="payment_proof" file={proof} onChange={setProof} />
        <FileSlot role="swift_receipt" file={swift} onChange={setSwift} />
        <Field label="Transaction Reference" htmlFor="af-ref" hint="UTR or receipt number">
          <Input id="af-ref" className="figure" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} />
        </Field>
        <Field label="Remarks" htmlFor="af-remarks">
          <Textarea id="af-remarks" maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional" />
        </Field>
        <button type="submit" hidden />
      </form>
    </SlideOverDrawer>
  );
}

// ---------------------------------------------------------------- shared method / date / reference block
function MethodBlock({ idp, allowed, method, setChannel, categoryNames }: {
  idp: string; allowed: PaymentChannel[]; method: PaymentChannel | null; setChannel: (c: PaymentChannel) => void; categoryNames: string;
}) {
  return (
    <div className="space-y-1.5">
      <p className={sectionLabel}>Payment Method</p>
      {allowed.length > 1 ? (
        <SegmentedControl fullWidth ariaLabel="Payment method" value={method ?? allowed[0]} onChange={setChannel}
          items={allowed.map((c) => ({ value: c, label: PAYMENT_CHANNELS[c] }))} />
      ) : method ? (
        <p id={`${idp}-method`} className="flex h-9 items-center gap-2 rounded-xl bg-slate-50 px-3 text-[13px] font-medium text-ink ring-1 ring-slate-900/[0.05]">
          <Lock className="size-3.5 text-ink-4" /> {PAYMENT_CHANNELS[method]}
          <span className="truncate font-normal text-ink-3">· the only method for {categoryNames}</span>
        </p>
      ) : (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-[12.5px] text-amber-800">The selected components accept different methods · record them separately.</p>
      )}
    </div>
  );
}

function DateBlock({ idp, wsfx, paidAt, maxPaidAt, setPaidAt }: { idp: string; wsfx: boolean; paidAt: string; maxPaidAt: string; setPaidAt: (v: string) => void }) {
  return wsfx ? (
    <Field label="Payment Date" htmlFor={`${idp}-date`} required hint="Auto-filled with today">
      <IndianDateInput id={`${idp}-date`} value={paidAt.slice(0, 10)} max={maxPaidAt.slice(0, 10)} onChange={(v) => setPaidAt(v ? `${v}T12:00` : "")} />
    </Field>
  ) : (
    <Field label="Payment Date & Time (IST)" htmlFor={`${idp}-at`} required hint="Auto-filled with now">
      <IndianDateTimeInput id={`${idp}-at`} value={paidAt} max={maxPaidAt} onChange={setPaidAt} />
    </Field>
  );
}

function ReferenceBlock({ idp, wsfx, mode, setMode, reference, setReference }: {
  idp: string; wsfx: boolean; mode: string; setMode: (v: string) => void; reference: string; setReference: (v: string) => void;
}) {
  return (
    <div className={cn("grid grid-cols-1 gap-3", wsfx && "sm:grid-cols-2")}>
      <Field label="Transaction Reference" htmlFor={`${idp}-ref`} hint="Optional">
        <Input id={`${idp}-ref`} className="figure" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} />
      </Field>
      {wsfx ? (
        <Field label="Payment Mode" htmlFor={`${idp}-mode`} required>
          <Input id={`${idp}-mode`} list={`${idp}-modes`} maxLength={60} value={mode} onChange={(e) => setMode(e.target.value)} />
          <datalist id={`${idp}-modes`}><option value="TT" /><option value="Wire Transfer" /><option value="Bank Transfer" /><option value="Forex Card" /></datalist>
        </Field>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- single categories (022 · 032 currency-aware)
/**
 * Records a single-category payment (First Instalment). Only the channels the category allows for this student are
 * offered (the DB rejects anything else): WSFX → date, mode, Payment Proof, TT Copy; Link Transfer → date & time,
 * Payment Proof. USD fees take the USD amount and the INR actually paid; INR fees (032, e.g. Russia) take the INR
 * amount only. Saved as verified; files link to the payment record.
 */
export function CategoryPaymentDrawer({ categoryKey, onClose }: { categoryKey: Exclude<PaymentCategoryKey, "admission_fee"> | null; onClose: () => void }) {
  const { data } = useCockpit();
  const router = useRouter();
  const open = categoryKey !== null;
  const category = categoryKey ? categoryByKey(data, categoryKey) : null;
  const summary = category ? summarizeCategory(data, category) : null;
  const channels = categoryChannels(category);
  const [channel, setChannel] = useState<PaymentChannel>(channels[0]);
  // USD and INR are two independent manual entries: neither is ever derived from the other or from a forex rate.
  // `amountEdit` null = follow the open balance (so a fee revision updates it).
  const [amountEdit, setAmountEdit] = useState<string | null>(null);
  const [amountInr, setAmountInr] = useState("");
  const [paidAt, setPaidAt] = useState("");
  const [maxPaidAt, setMaxPaidAt] = useState("");
  const [mode, setMode] = useState("TT");
  const [reference, setReference] = useState("");
  const [proof, setProof] = useState<File | null>(null);
  const [tt, setTt] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!open || !summary) return;
    const now = istLocalInput();
    /* eslint-disable react-hooks/set-state-in-effect -- reset the form each time the drawer opens */
    setChannel(categoryChannels(category)[0]); setAmountEdit(null); setAmountInr("");
    setPaidAt(now); setMaxPaidAt(now); setMode("TT"); setReference(""); setProof(null); setTt(null); setError(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the drawer opens
  }, [open, categoryKey]);

  if (!category || !summary || !categoryKey) return null;
  const inrFee = summary.currency === "INR";
  const amount = amountEdit ?? (summary.loggable > 0 ? String(summary.loggable) : "");
  const value = Number(amount);
  const inr = inrFee ? value : Number(amountInr);
  const wsfx = channel === "wsfx";
  const active = data.student.status === "active";
  const russia = isRussia(data.countryCode);
  // WSFX records the payment date (time taken from now for today); Link Payment records date and time.
  const paidIso = () => {
    if (!wsfx) return istInputToIso(paidAt);
    const day = paidAt.slice(0, 10);
    return day === maxPaidAt.slice(0, 10) ? istInputToIso(maxPaidAt) : `${day}T12:00:00+05:30`;
  };

  const submit = () => {
    if (!channels.includes(channel)) return setError(`${category.display_name} accepts ${channelSummary(channels)}.`);
    if (!money(amount) || value <= 0) return setError(`Enter a ${summary.currency} amount with up to two decimals.`);
    if (value > summary.loggable + 0.001) return setError(`Amount exceeds what is still open (${formatCurrency(summary.loggable, summary.currency)}).`);
    if (!inrFee && (!money(amountInr) || inr <= 0)) return setError("Enter the INR amount with up to two decimals.");
    if (!paidAt || (wsfx ? paidAt.slice(0, 10) > maxPaidAt.slice(0, 10) : paidAt > maxPaidAt)) return setError("Payment date cannot be in the future.");
    if (!proof) return setError("Upload the payment proof.");
    if (wsfx && !mode.trim()) return setError("Enter the payment mode.");
    setError(null);
    start(async () => {
      const res = await logStudentPaymentAction({
        studentId: data.student.id, category: categoryKey, method: wsfx ? "wire_transfer" : "other", paidAt: paidIso(),
        amountUsd: inrFee ? null : value, amountInr: round2(inr), paidCurrency: inrFee ? "INR" : "USD", reference: reference.trim() || null, remarks: null,
        channel, mode: wsfx ? mode.trim() : null, autoConfirm: true,
      });
      if (!res.ok) return void setError(res.error.message);
      const failed = await uploadPaymentFiles(data.dmsItems, categoryKey, res.data.paymentId,
        wsfx ? [["payment_proof", proof], ["tt_copy", tt]] : [["payment_proof", proof]]);
      toast.success(`${category.display_name} verified`, {
        description: `${inrFee ? formatCurrency(inr, "INR", { decimals: 2 }) : `${formatCurrency(value, "USD")} · ${formatCurrency(inr, "INR", { decimals: 2 })}`} via ${PAYMENT_CHANNELS[channel]}${failed ? " · retry failed uploads from the payment record" : ""}`,
      });
      // The action already refreshed this tab; attached files announced themselves. Other tabs / pages sync via the bus.
      if (!emitCrmChange({ studentId: data.student.id, tables: PAYMENT_TABLES, refreshed: true })) router.refresh();
      onClose();
    });
  };

  return (
    <SlideOverDrawer open={open} onClose={() => !pending && onClose()} width="form" title={`Record ${category.display_name}`}
      description={[formatCurrency(summary.expected, summary.currency), category.coverage, "saved as verified"].filter(Boolean).join(" · ")}
      footer={
        <DrawerFooter pending={pending} disabled={summary.loggable <= 0} error={error} label="Record Payment" onSubmit={submit}
          rows={[
            ["Component", category.display_name],
            ...(inrFee ? [] : [["Amount (USD)", money(amount) ? formatCurrency(value, "USD") : "—"] as [string, ReactNode]]),
            ["Amount (INR)", (inrFee ? money(amount) : money(amountInr)) ? formatCurrency(inr, "INR", { decimals: 2 }) : "—"],
            ["Payment method", PAYMENT_CHANNELS[channel]],
          ]} />
      }>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {inrFee ? (
          <Field label="Payment Amount (INR)" htmlFor="fi-amount" required hint={`Open: ${formatCurrency(summary.loggable, summary.currency)}`}
            aside={<ForexCalcButton applyUsd={false} onApply={(r) => setAmountEdit(String(r.inr))} />}>
            <AmountInput id="fi-amount" currency="INR" value={amount} onChange={setAmountEdit} />
          </Field>
        ) : (
          <UsdInrRow>
            <Field label={`Amount (${summary.currency})`} htmlFor="fi-amount" required hint={`Open: ${formatCurrency(summary.loggable, summary.currency)}`}>
              <AmountInput id="fi-amount" currency={summary.currency} value={amount} onChange={setAmountEdit} />
            </Field>
            <Field label="Amount (INR)" htmlFor="fi-inr" required hint="INR actually paid"
              aside={<ForexCalcButton amount={amount} applyUsd={summary.currency === "USD"} onApply={(r) => { if (r.usd !== null) setAmountEdit(String(r.usd)); setAmountInr(String(r.inr)); }} />}>
              <AmountInput id="fi-inr" currency="INR" value={amountInr} onChange={setAmountInr} />
            </Field>
          </UsdInrRow>
        )}
        {russia ? <RemainingBreakdown rows={[breakdownRow(summary, money(amount) ? value : 0)]} /> : null}
        {active ? <ReviseFee summaries={[summary]} /> : null}
        <MethodBlock idp="fi" allowed={channels} method={channels.includes(channel) ? channel : channels[0] ?? null} setChannel={setChannel} categoryNames={category.display_name} />
        <DateBlock idp="fi" wsfx={wsfx} paidAt={paidAt} maxPaidAt={maxPaidAt} setPaidAt={setPaidAt} />
        <FileSlot role="payment_proof" file={proof} onChange={setProof} required />
        {wsfx ? <FileSlot role="tt_copy" file={tt} onChange={setTt} /> : null}
        <ReferenceBlock idp="fi" wsfx={wsfx} mode={mode} setMode={setMode} reference={reference} setReference={setReference} />
        <button type="submit" hidden />
      </form>
    </SlideOverDrawer>
  );
}

// ---------------------------------------------------------------- Multi-component payments (030 · 032)
/** A component that can be ticked: open balance left, or an optional component whose amount is entered here. */
const selectable = (s: CategorySummary) => s.loggable > 0 || s.unset;

function ComponentRow({ s, checked, onToggle, amount, onAmount }: { s: CategorySummary; checked: boolean; onToggle: () => void; amount: string; onAmount: (v: string) => void }) {
  const status = categoryStatus(s);
  const label = categoryLabel(s.category);
  const can = selectable(s);
  const [pillLabel, pillTone] = s.unset ? ["Optional", "bg-slate-100 text-slate-600 ring-1 ring-slate-500/15"] as const : STATUS_PILL[status];
  return (
    <li className={cn("rounded-xl ring-1 transition-colors duration-150",
      checked ? "bg-blue-50/50 ring-blue-500/60" : can ? "bg-white ring-slate-900/[0.07] hover:ring-blue-300" : "bg-slate-50/70 ring-slate-900/[0.05]")}>
      <button type="button" role="checkbox" aria-checked={checked} disabled={!can} onClick={onToggle}
        title={status === "paid" && !s.unset ? "Settled · cannot be selected again" : !can ? "Awaiting verification · verify it from History" : undefined}
        className="flex w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left disabled:cursor-not-allowed">
        <span aria-hidden className={cn("grid size-5 shrink-0 place-items-center rounded-md ring-1",
          checked ? "bg-blue-600 text-white ring-blue-600" : can ? "bg-white ring-slate-300" : "bg-slate-100 ring-slate-200")}>
          {checked || (status === "paid" && !s.unset) ? <Check className={cn("size-3.5", !checked && "text-emerald-600")} strokeWidth={3} /> : null}
        </span>
        <span className={cn("min-w-0 flex-1 truncate text-[13px] font-semibold", can ? "text-ink" : "text-ink-3")}>{label}</span>
        <span className="tabular-nums shrink-0 text-[12px] text-ink-3">
          {s.unset ? "Set amount" : s.loggable > 0 ? `${formatCurrency(s.loggable, s.currency)} open` : null}
        </span>
        <span className={cn("inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-[11px] font-semibold", pillTone)}>{pillLabel}</span>
      </button>
      {checked && s.unset ? (
        <div className="px-3 pb-2.5 pl-11">
          <AmountInput id={`gp-opt-${s.category.key}`} currency={s.currency} placeholder={`${label} amount`} value={amount} onChange={onAmount} />
          <p className="mt-1 text-[11px] text-ink-3">Optional · this amount becomes the applicable {label} fee</p>
        </div>
      ) : null}
    </li>
  );
}

type Alloc = { s: CategorySummary; usd: number | null; inr: number };
/**
 * Spreads a combined amount over the ticked components in card order: each component is filled up to its open
 * balance before the next one starts, so a partial amount settles components one by one instead of leaving all of
 * them half-paid. `open(s)` is the component's open balance in the amount's currency.
 */
function fill(selected: CategorySummary[], total: number, open: (s: CategorySummary) => number) {
  let left = cents(total);
  return selected.flatMap((s) => {
    const take = Math.min(left, cents(open(s)));
    left -= take;
    return take > 0 ? [{ s, c: take }] : [];
  });
}
/** USD components: the USD amount is filled in order; the INR actually paid follows the USD split (last absorbs rounding). */
function allocateUsd(selected: CategorySummary[], totalUsd: number, totalInr: number, open: (s: CategorySummary) => number): Alloc[] {
  const parts = fill(selected, totalUsd, open);
  const usdSum = parts.reduce((n, p) => n + p.c, 0);
  let inrLeft = cents(totalInr);
  return parts.map((p, i) => {
    const inrC = i === parts.length - 1 ? inrLeft : Math.round((cents(totalInr) * p.c) / usdSum);
    inrLeft -= inrC;
    return { s: p.s, usd: p.c / 100, inr: inrC / 100 };
  });
}
const allocateInr = (selected: CategorySummary[], totalInr: number, open: (s: CategorySummary) => number): Alloc[] =>
  fill(selected, totalInr, open).map((p) => ({ s: p.s, usd: null, inr: p.c / 100 }));

/**
 * 030 · 032: one card's components (from the student's layout: Georgia Second Instalment / Forex; Russia Second
 * Instalment with INR and USD components). Tick 1..n components; USD components share one USD amount plus the INR
 * actually paid for them, INR components share one INR amount (partial allowed). An optional component without an
 * amount (Russia Personal Expenses) takes its amount here. Saved as ONE log_combined_payment call (atomic, one
 * verified record per funded component); the shared files are linked to each of those records.
 */
export function GroupPaymentDrawer({ group, preselect, onClose }: { group: PaymentGroupKey | null; preselect: PaymentCategoryKey[] | null; onClose: () => void }) {
  const { data } = useCockpit();
  const router = useRouter();
  const open = group !== null;
  const plan = group ? groupByKey(data.paymentPlan, group) : null;
  const summaries = (plan?.components ?? []).map((k) => categoryByKey(data, k)).filter((c): c is PaymentCategory => c !== null).map((c) => summarizeCategory(data, c));
  const [picked, setPicked] = useState<Partial<Record<PaymentCategoryKey, boolean>>>({});
  const [optional, setOptional] = useState<Partial<Record<PaymentCategoryKey, string>>>({});
  // null = follow the sum of the ticked components' open balances; a string = the user's own (partial) amount.
  const [usdEdit, setUsdEdit] = useState<string | null>(null);
  const [inrEdit, setInrEdit] = useState<string | null>(null);
  const [inrForUsd, setInrForUsd] = useState("");
  const [channel, setChannel] = useState<PaymentChannel>("wsfx");
  const [paidAt, setPaidAt] = useState("");
  const [maxPaidAt, setMaxPaidAt] = useState("");
  const [mode, setMode] = useState("TT");
  const [reference, setReference] = useState("");
  const [proof, setProof] = useState<File | null>(null);
  const [tt, setTt] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!open) return;
    const now = istLocalInput();
    const openOnes = summaries.filter((s) => s.loggable > 0);
    const wanted = preselect?.filter((k) => summaries.some((s) => s.category.key === k && selectable(s)));
    const chosen = wanted?.length ? wanted : openOnes.map((s) => s.category.key);
    /* eslint-disable react-hooks/set-state-in-effect -- reset the form each time the drawer opens */
    setPicked(Object.fromEntries(summaries.filter(selectable).map((s) => [s.category.key, chosen.includes(s.category.key)])));
    setOptional({}); setUsdEdit(null); setInrEdit(null); setInrForUsd(""); setChannel("wsfx"); setPaidAt(now); setMaxPaidAt(now);
    setMode("TT"); setReference(""); setProof(null); setTt(null); setError(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the drawer opens
  }, [open, group]);

  if (!group || !plan) return null;
  const choosable = summaries.filter(selectable);
  const selected = choosable.filter((s) => picked[s.category.key]);
  const active = data.student.status === "active";
  const russia = isRussia(data.countryCode);
  // Open balance in the component's currency; an unset optional component is open for the amount typed for it.
  const openOf = (s: CategorySummary) => s.unset ? (money(optional[s.category.key] ?? "") ? Number(optional[s.category.key]) : 0) : s.loggable;
  const usdSel = selected.filter((s) => s.currency === "USD");
  const inrSel = selected.filter((s) => s.currency === "INR");
  const openUsd = usdSel.reduce((n, s) => n + cents(openOf(s)), 0) / 100;
  const openInr = inrSel.reduce((n, s) => n + cents(openOf(s)), 0) / 100;
  // Every ticked component must accept the method (channel rules are enforced per component by the DB).
  const allowed = (["wsfx", "link_payment"] as PaymentChannel[]).filter((c) => (selected.length ? selected : choosable).every((s) => categoryChannels(s.category).includes(c)));
  const method: PaymentChannel | null = allowed.includes(channel) ? channel : allowed[0] ?? null;
  const wsfx = method === "wsfx";
  const usdText = usdEdit ?? (usdSel.length && openUsd > 0 ? String(openUsd) : "");
  const inrText = inrEdit ?? (inrSel.length && openInr > 0 ? String(openInr) : "");
  const usdOk = money(usdText) && Number(usdText) > 0;
  const inrOk = money(inrText) && Number(inrText) > 0;
  const inrForUsdOk = money(inrForUsd) && Number(inrForUsd) > 0;
  const allocUsd = usdSel.length && usdOk && inrForUsdOk && cents(Number(usdText)) <= cents(openUsd) ? allocateUsd(usdSel, Number(usdText), Number(inrForUsd), openOf) : [];
  const allocInr = inrSel.length && inrOk && cents(Number(inrText)) <= cents(openInr) ? allocateInr(inrSel, Number(inrText), openOf) : [];
  const receiving = [
    ...(usdSel.length && usdOk ? fill(usdSel, Number(usdText), openOf) : []),
    ...(inrSel.length && inrOk ? fill(inrSel, Number(inrText), openOf) : []),
  ];
  const combinedInr = round2((inrSel.length && inrOk ? Number(inrText) : 0) + (usdSel.length && inrForUsdOk ? Number(inrForUsd) : 0));
  const paidIso = () => {
    if (!wsfx) return istInputToIso(paidAt);
    const day = paidAt.slice(0, 10);
    return day === maxPaidAt.slice(0, 10) ? istInputToIso(maxPaidAt) : `${day}T12:00:00+05:30`;
  };
  const toggle = (k: PaymentCategoryKey) => { setPicked((p) => ({ ...p, [k]: !p[k] })); setUsdEdit(null); setInrEdit(null); setInrForUsd(""); setError(null); };
  const setOptionalAmount = (k: PaymentCategoryKey, v: string) => { setOptional((o) => ({ ...o, [k]: v })); setUsdEdit(null); setInrEdit(null); setError(null); };

  const submit = () => {
    if (!selected.length) return setError("Tick at least one component to pay.");
    const missing = selected.find((s) => s.unset && !(openOf(s) > 0));
    if (missing) return setError(`Enter the ${categoryLabel(missing.category)} amount (up to two decimals).`);
    if (!method) return setError("The selected components have no payment method in common · record them separately.");
    let parts: Alloc[] = [];
    if (usdSel.length) {
      if (!usdOk) return setError("Enter the combined USD amount with up to two decimals.");
      if (cents(Number(usdText)) > cents(openUsd)) return setError(`USD amount exceeds what is still open on the USD components (${formatCurrency(openUsd, "USD")}).`);
      if (!inrForUsdOk) return setError("Enter the INR actually paid for the USD components.");
      const usdParts = allocateUsd(usdSel, Number(usdText), Number(inrForUsd), openOf);
      if (usdParts.some((p) => p.inr <= 0)) return setError("The INR amount is too small to split across the selected USD components.");
      parts = parts.concat(usdParts);
    }
    if (inrSel.length) {
      if (!inrOk) return setError("Enter the combined INR amount for the INR components.");
      if (cents(Number(inrText)) > cents(openInr)) return setError(`INR amount exceeds what is still open on the INR components (${formatCurrency(openInr, "INR")}).`);
      parts = parts.concat(allocateInr(inrSel, Number(inrText), openOf));
    }
    // Keep the card order so payment ids line up with the components that were sent.
    parts.sort((a, b) => summaries.indexOf(a.s) - summaries.indexOf(b.s));
    if (!parts.length) return setError("Enter an amount for the selected components.");
    if (!paidAt || (wsfx ? paidAt.slice(0, 10) > maxPaidAt.slice(0, 10) : paidAt > maxPaidAt)) return setError("Payment date cannot be in the future.");
    if (!proof) return setError("Upload the payment proof.");
    if (wsfx && !mode.trim()) return setError("Enter the payment mode.");
    setError(null);
    start(async () => {
      const res = await logCombinedPaymentAction({
        studentId: data.student.id, group, method: wsfx ? "wire_transfer" : "other", paidAt: paidIso(),
        components: parts.map((p) => ({ category: p.s.category.key, amountUsd: p.usd === null ? null : round2(p.usd), amountInr: round2(p.inr) })),
        reference: reference.trim() || null, remarks: null, channel: method, mode: wsfx ? mode.trim() : null,
      });
      if (!res.ok) return void setError(res.error.message);
      // The shared Payment Proof / TT Copy is linked to every component record it covers.
      let failed = 0;
      for (const [i, p] of parts.entries()) {
        failed += await uploadPaymentFiles(data.dmsItems, p.s.category.key, res.data.paymentIds[i], wsfx ? [["payment_proof", proof], ["tt_copy", tt]] : [["payment_proof", proof]]);
      }
      const usdTotal = parts.reduce((n, p) => n + cents(p.usd ?? 0), 0) / 100;
      toast.success(`${plan.label} · ${parts.length} component${parts.length > 1 ? "s" : ""} verified`, {
        description: `${parts.map((p) => categoryLabel(p.s.category)).join(" · ")}${usdTotal ? ` · ${formatCurrency(usdTotal, "USD")}` : ""} · ${formatCurrency(combinedInr, "INR", { decimals: 2 })}${failed ? " · retry failed uploads from History" : ""}`,
      });
      // The action already refreshed this tab; attached files announced themselves. Other tabs / pages sync via the bus.
      if (!emitCrmChange({ studentId: data.student.id, tables: PAYMENT_TABLES, refreshed: true })) router.refresh();
      onClose();
    });
  };

  const splitNote = [...allocInr, ...allocUsd].length > 1
    ? [...allocInr, ...allocUsd].sort((a, b) => summaries.indexOf(a.s) - summaries.indexOf(b.s))
      .map((p) => `${categoryLabel(p.s.category)} ${p.usd === null ? formatCurrency(p.inr, "INR") : formatCurrency(p.usd, "USD")}`).join(" · ")
    : null;

  return (
    <SlideOverDrawer open={open} onClose={() => !pending && onClose()} width="form" title={`Record ${plan.label} payment`}
      description="Select the components this payment covers · each is saved as its own verified record"
      footer={
        <DrawerFooter pending={pending} disabled={!selected.length} error={error} label="Record Payment" onSubmit={submit}
          rows={[
            ["Components", selected.length ? selected.map((s) => categoryLabel(s.category)).join(" + ") : "None selected"],
            ...(inrSel.length ? [["INR components", inrOk ? formatCurrency(Number(inrText), "INR", { decimals: 2 }) : "—"] as [string, ReactNode]] : []),
            ...(usdSel.length ? [["USD components", usdOk ? `${formatCurrency(Number(usdText), "USD")}${inrForUsdOk ? ` · ${formatCurrency(Number(inrForUsd), "INR", { decimals: 2 })}` : ""}` : "—"] as [string, ReactNode]] : []),
            ["Combined INR", combinedInr > 0 ? formatCurrency(combinedInr, "INR", { decimals: 2 }) : "—"],
            ["Payment method", method ? PAYMENT_CHANNELS[method] : "—"],
          ]} />
      }>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <section className="space-y-2">
          <p className={sectionLabel}>Selected Payment Components</p>
          <ul className="space-y-2">
            {summaries.map((s) => <ComponentRow key={s.category.key} s={s} checked={Boolean(picked[s.category.key]) && selectable(s)} onToggle={() => toggle(s.category.key)}
              amount={optional[s.category.key] ?? ""} onAmount={(v) => setOptionalAmount(s.category.key, v)} />)}
          </ul>
        </section>

        {inrSel.length ? (
          <Field label="INR Components Amount (INR)" htmlFor="gp-inr-components" required
            aside={<ForexCalcButton applyUsd={false} onApply={(r) => setInrEdit(String(r.inr))} />}
            hint={`${inrSel.map((s) => categoryLabel(s.category)).join(" + ")} · open ${formatCurrency(openInr, "INR")}${inrEdit !== null && cents(Number(inrText)) !== cents(openInr) ? " · partial" : ""}`}>
            <AmountInput id="gp-inr-components" currency="INR" value={inrText} onChange={setInrEdit} />
          </Field>
        ) : null}
        {usdSel.length ? (
          <UsdInrRow>
            <Field label={inrSel.length ? "USD Components (USD)" : "Combined Amount (USD)"} htmlFor="gp-usd" required
              hint={`${usdSel.map((s) => categoryLabel(s.category)).join(" + ")} · open ${formatCurrency(openUsd, "USD")}${usdEdit !== null && cents(Number(usdText)) !== cents(openUsd) ? " · partial" : ""}`}>
              <AmountInput id="gp-usd" currency="USD" value={usdText} onChange={setUsdEdit} />
            </Field>
            <Field label={inrSel.length ? "INR Paid for USD" : "Combined Amount (INR)"} htmlFor="gp-inr" required hint="Total INR actually paid"
              aside={<ForexCalcButton amount={usdText} onApply={(r) => { if (r.usd !== null) setUsdEdit(String(r.usd)); setInrForUsd(String(r.inr)); }} />}>
              <AmountInput id="gp-inr" currency="INR" value={inrForUsd} onChange={setInrForUsd} />
            </Field>
          </UsdInrRow>
        ) : null}
        {russia && selected.length ? <RemainingBreakdown rows={selected.map((s) => {
          // Live split of what is typed so far, in each component's own currency (same fill order as the save).
          const part = receiving.find((p) => p.s === s);
          return breakdownRow(s.unset ? { ...s, expected: openOf(s) } : s, part ? part.c / 100 : 0);
        })} /> : null}
        {!selected.length ? <p className="text-[12px] text-ink-3">Select a component to enter amounts.</p> : null}
        {splitNote ? <p className="tabular-nums -mt-2 text-[11.5px] leading-4 text-ink-3">Split: {splitNote}</p> : null}
        {active ? <ReviseFee summaries={selected.filter((s) => !s.unset)} /> : null}

        <MethodBlock idp="gp" allowed={allowed} method={method} setChannel={setChannel} categoryNames={plan.label} />
        <DateBlock idp="gp" wsfx={wsfx} paidAt={paidAt} maxPaidAt={maxPaidAt} setPaidAt={setPaidAt} />
        <FileSlot role="payment_proof" file={proof} onChange={setProof} required />
        {wsfx ? <FileSlot role="tt_copy" file={tt} onChange={setTt} /> : null}
        <ReferenceBlock idp="gp" wsfx={wsfx} mode={mode} setMode={setMode} reference={reference} setReference={setReference} />
        <button type="submit" hidden />
      </form>
    </SlideOverDrawer>
  );
}
