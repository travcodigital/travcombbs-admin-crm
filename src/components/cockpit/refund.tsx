"use client";

import { useCallback, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ReceiptText, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { markRefundAction, restoreRefundAction } from "@/app/actions/workflow";
import { Button, buttonClasses } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { Modal } from "@/components/ui/modal";
import { formatCurrency } from "@/components/ui/currency-display";
import { DROP_ACTIVE, useFileDrop } from "@/components/ui/use-file-drop";
import { ACCEPT_ATTR, safeFileName, uploadToBucket, validateFile } from "@/lib/uploads";
import { cn, formatDate } from "@/lib/utils";
import type { RefundCurrency, RefundRow } from "@/types/database";
import { useCockpit } from "./context";

const currencies = ["INR", "USD", "EUR"] as const;
const methods = ["UPI", "NEFT/RTGS", "Bank Transfer", "Cash", "Other"] as const;

export function RefundDrawer({ onClose }: { onClose: () => void }) {
  const { data } = useCockpit();
  const router = useRouter();
  const paidFees = data.fees.filter(f => f.amount_paid > 0);
  const total = (currency: RefundCurrency) => paidFees.filter(f => f.currency === currency)
    .reduce((sum, f) => sum + Math.round(Number(f.amount_paid) * 100), 0) / 100;
  const [currency, setCurrency] = useState<RefundCurrency>(() => currencies.find(c => total(c) > 0) ?? "INR");
  const [amount, setAmount] = useState(() => String(total(currency) || ""));
  const [pending, start] = useTransition();
  // Dropping a file onto the receipt field fills the same native input, so submit() validates and uploads it as before.
  const receiptInput = useRef<HTMLInputElement>(null);
  const receiptDrop = useFileDrop((files) => {
    if (!receiptInput.current) return;
    const transfer = new DataTransfer();
    transfer.items.add(files[0]);
    receiptInput.current.files = transfer.files;
  }, { disabled: pending });

  const closeDrawer = useCallback(() => { if (!pending) onClose(); }, [pending, onClose]);

  function submit(form: FormData) {
    const text = (key: string) => String(form.get(key) ?? "").trim();
    const file = form.get("receipt");
    const method = methods.find(m => m === text("method"));
    if (!method || !text("reason")) return void toast.error("Enter a refund method and reason.");
    start(async () => {
      try {
        let receipt: string | null = null;
        if (file instanceof File && file.name) {
          const error = validateFile(file, "payment-receipts");
          if (error) return void toast.error(error);
          receipt = data.student.id + "/refunds/" + crypto.randomUUID() + "-" + safeFileName(file.name);
          const upload = await uploadToBucket("payment-receipts", receipt, file);
          if (!upload.ok) return void toast.error(upload.message);
        }
        const result = await markRefundAction({ studentId: data.student.id, amount, currency, date: text("date"),
          method, reference: text("reference"), reason: text("reason"), notes: text("notes"), receipt });
        if (!result.ok) return void toast.error(result.error.message);
        toast.success("Student marked as refunded", { action: { label: "View in Refunds →", onClick: () => router.push("/settings?tab=refunds") } });
        onClose();
      } catch {
        toast.error("Unable to confirm refund. Refresh the profile before retrying.");
      }
    });
  }

  return <SlideOverDrawer open onClose={closeDrawer} width="form" title="Mark as Refunded"
    description={data.student.full_name + " · " + data.student.student_code}
    footer={<Button form="refund-form" type="submit" variant="danger" disabled={pending}>{pending ? "Processing…" : "Mark as Refunded"}</Button>}>
    <form id="refund-form" onSubmit={e => { e.preventDefault(); submit(new FormData(e.currentTarget)); }} className="space-y-4">
      <section className="rounded-xl border border-line bg-subtle p-4 max-sm:rounded-none max-sm:border-x-0 max-sm:border-t-0 max-sm:bg-transparent max-sm:px-0 max-sm:pt-0">
        <h3 className="micro-label mb-2">Verified payments</h3>
        {paidFees.length ? paidFees.map(f => <p key={f.id} className="flex justify-between gap-3 py-0.5 text-sm"><span>{f.name}</span>
          <span className="figure">{formatCurrency(f.amount_paid, f.currency)} paid</span></p>) : <p className="text-sm text-ink-3">No verified payments</p>}
      </section>
      <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
        <Field label="Refund amount" htmlFor="refund-amount" required><Input id="refund-amount" type="number" inputMode="decimal" min="0.01" max="9999999999.99" step="0.01" required value={amount} onChange={e => setAmount(e.target.value)} /></Field>
        <Field label="Currency" htmlFor="refund-currency"><Select id="refund-currency" value={currency} onChange={e => {
          const next = e.target.value as RefundCurrency; setCurrency(next); setAmount(String(total(next) || ""));
        }}>{currencies.map(c => <option key={c}>{c}</option>)}</Select></Field>
        <Field label="Refund date" htmlFor="refund-date" required><IndianDateInput id="refund-date" name="date" defaultValue={data.today} required /></Field>
        <Field label="Refund method" htmlFor="refund-method"><Select id="refund-method" name="method">{methods.map(m => <option key={m}>{m}</option>)}</Select></Field>
      </div>
      <Field label="Reference / UTR no." htmlFor="reference"><Input id="reference" name="reference" maxLength={150}/></Field>
      <Field label="Reason" htmlFor="refund-reason" required><Textarea required id="refund-reason" name="reason" maxLength={1000}/></Field>
      <Field label="Notes" htmlFor="refund-notes"><Textarea id="refund-notes" name="notes" maxLength={2000}/></Field>
      <Field label="Refund receipt" htmlFor="refund-receipt" hint="Optional · PDF, JPEG, PNG or WebP up to 10 MB"><Input ref={receiptInput} type="file" id="refund-receipt" name="receipt" accept={ACCEPT_ATTR} {...receiptDrop.handlers} className={cn("transition-colors duration-150", receiptDrop.active && DROP_ACTIVE)}/></Field>
    </form>
  </SlideOverDrawer>;
}

export function RefundBanner({ refund }: { refund: RefundRow }) {
  const [open,setOpen] = useState(false);
  const [reason,setReason] = useState("");
  const [pending,start] = useTransition();
  const closeModal = useCallback(() => { if (!pending) setOpen(false); }, [pending]);
  return <section className="mb-4 rounded-xl border border-rose-200 bg-rose-50/60 px-4 py-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 text-[14px] font-semibold text-rose-900"><Undo2 size={16}/> Student Refunded</h2>
      <div className="flex flex-wrap gap-2">{refund.receipt_path && <a href={'/refunds/'+refund.id+'/receipt'} target="_blank" rel="noreferrer" className={buttonClasses("secondary","sm")}><ReceiptText/>View Refund Receipt</a>}
        <Button variant="danger-outline" size="sm" onClick={() => setOpen(true)}>Restore to Active</Button></div>
    </div>
    <dl className="mt-2.5 flex flex-wrap gap-x-8 gap-y-2 max-sm:block max-sm:divide-y max-sm:divide-rose-100">
      {Object.entries({Amount: formatCurrency(refund.refund_amount,refund.currency), Date:formatDate(refund.refund_date),
        Method:refund.refund_method, Reference:refund.reference_no ?? "—", "Processed by":refund.processed_by,
        Reason:refund.reason}).map(([key,value]) => <div key={key} className="min-w-0 max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:gap-4 max-sm:py-2"><dt className="micro-label max-sm:shrink-0 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal">{key}</dt><dd className="mt-0.5 min-w-0 break-words text-[13px] font-medium text-ink max-sm:mt-0 max-sm:text-right max-sm:text-[14px]">{value}</dd></div>)}
    </dl>
    <Modal open={open} onClose={closeModal} title="Restore to Active?" description="The student will return to regular queues. The refund and your correction stay in the activity log."
      footer={<Button disabled={pending || !reason.trim()} onClick={() => start(async () => {
        const res = await restoreRefundAction({studentId:refund.student_id,reason});
        if (!res.ok) return void toast.error(res.error.message);
        setOpen(false); toast.success("Student restored to active");
      })}>Confirm restoration</Button>}>
      <Field label="Reason for restoration" htmlFor="restore-reason" required><Textarea id="restore-reason" maxLength={1000} value={reason} onChange={e => setReason(e.target.value)}/></Field>
    </Modal>
  </section>;
}
