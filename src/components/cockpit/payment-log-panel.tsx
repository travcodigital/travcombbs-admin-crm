"use client";

import { useEffect, useState, useTransition } from "react";
import { LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { logStudentPaymentAction, updateStudentPaymentAction } from "@/app/actions/payments";
import { Button } from "@/components/ui/button";
import { CurrencyDisplay, formatCurrency } from "@/components/ui/currency-display";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IndianDateTimeInput } from "@/components/ui/indian-date-input";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { categoryChannels, channelSummary, PAYMENT_CHANNELS, type PaymentCategoryKey, type PaymentChannel, type PaymentRecord } from "@/lib/dms";
import type { PaymentMethod } from "@/types/database";
import { cn } from "@/lib/utils";
import { PAYMENT_METHODS, useCockpit } from "./context";
import { categoryByKey, istInputToIso, istLocalInput, summarizeCategory } from "./payment-model";
import { ForexCalcButton } from "@/components/forex/in-place-forex-modal";
import { MoneyInput, RemainingBreakdown, UsdInrRow } from "./payment-fields";
import { categoryLabel } from "@/lib/dms";
import { emitCrmChange } from "@/lib/crm-sync-bus";
import { PAYMENT_TABLES } from "@/lib/realtime-sync";

const decimal = (value: string, places: number) => new RegExp(`^\\d+(?:\\.\\d{1,${places}})?$`).test(value.trim());

/** Side panel to log (or, for payment managers, edit) a payment in one of the five categories. */
export function PaymentLogPanel({ categoryKey, payment, onClose }: {
  categoryKey: PaymentCategoryKey | null;
  payment?: PaymentRecord | null;
  onClose: () => void;
}) {
  const { data } = useCockpit();
  const manage = true; // 026: every authenticated user can confirm on save
  const open = categoryKey !== null;
  const category = categoryByKey(data, categoryKey);
  const summary = category ? summarizeCategory(data, category) : null;
  const isUsd = category ? category.expected_usd !== null : false;
  const editing = Boolean(payment);
  // USD categories take two independent manual amounts (USD + INR); no exchange rate is fetched or applied.
  const [amount, setAmount] = useState("");
  const [amountInr, setAmountInr] = useState("");
  const [paidCurrency, setPaidCurrency] = useState<"INR" | "USD">("INR");
  const [paidAt, setPaidAt] = useState("");
  const [maxPaidAt, setMaxPaidAt] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("upi");
  const [reference, setReference] = useState("");
  const [remarks, setRemarks] = useState("");
  const [channel, setChannel] = useState<PaymentChannel | "">("");
  const [mode, setMode] = useState("");
  const [autoConfirm, setAutoConfirm] = useState(false);
  const showChannel = Boolean(categoryKey && categoryKey !== "admission_fee");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // Reset whenever a different category / record is opened.
  const openKey = `${categoryKey ?? ""}:${payment?.id ?? ""}`;
  useEffect(() => {
    if (!category || !summary) return;
    const now = istLocalInput();
    /* eslint-disable react-hooks/set-state-in-effect -- reset the form when a different category or record opens */
    setMaxPaidAt(now);
    setError(null);
    if (payment) {
      setAmount(String(isUsd ? payment.amount_usd ?? "" : payment.amount_inr ?? ""));
      setAmountInr(isUsd && payment.amount_inr !== null ? String(payment.amount_inr) : "");
      setPaidCurrency(payment.currency ?? (isUsd ? "USD" : "INR"));
      setPaidAt(payment.paid_at ? istLocalInput(new Date(payment.paid_at)) : now);
      setMethod(payment.payment_method as PaymentMethod);
      setReference(payment.transaction_reference ?? "");
      setRemarks(payment.remarks ?? "");
      setChannel(payment.payment_channel ?? "");
      setMode(payment.payment_mode ?? "");
      setAutoConfirm(false);
    } else {
      const suggested = summary.loggable > 0 ? summary.loggable : isUsd ? category.expected_usd ?? 0 : category.expected_inr ?? 0;
      setAmount(suggested ? String(suggested) : "");
      setAmountInr("");
      setPaidCurrency(isUsd ? "USD" : "INR");
      setPaidAt(now);
      setMethod(isUsd ? "wire_transfer" : "upi");
      setReference("");
      setRemarks("");
      setChannel("");
      setMode("");
      setAutoConfirm(manage);
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a different category / record opens
  }, [openKey]);

  const close = () => { if (!pending) onClose(); };
  const russia = data.countryCode?.toUpperCase() === "RU";
  // Live ledger amount of this entry in the component's currency (mirrors submit()).
  const ledgerPreview = summary?.currency === "USD" ? Number(amount) || 0 : isUsd ? Number(amountInr) || 0 : Number(amount) || 0;

  const submit = () => {
    if (!category || !summary) return;
    const value = Number(amount);
    if (!(value > 0) || !decimal(amount, 2)) return setError(`Enter a ${isUsd ? "USD" : "INR"} amount with up to two decimals.`);
    const inrValue = Number(amountInr);
    if (isUsd && (!(inrValue > 0) || !decimal(amountInr, 2))) return setError("Enter the INR amount with up to two decimals.");
    if (!paidAt) return setError("Enter the actual payment date and time.");
    if (paidAt > maxPaidAt) return setError("Payment date and time cannot be in the future.");
    const headroom = editing && payment ? summary.loggable + payment.ledger_amount : summary.loggable;
    const ledgerValue = summary.currency === "USD" ? value : isUsd ? inrValue : value;
    if (ledgerValue > headroom + 0.001) return setError(`Amount exceeds what is still open (${formatCurrency(headroom, summary.currency)}).`);
    setError(null);
    const fields = {
      method,
      paidAt: istInputToIso(paidAt),
      amountUsd: isUsd ? value : null,
      amountInr: isUsd ? inrValue : value,
      paidCurrency,
      reference: reference.trim() || null,
      remarks: remarks.trim() || null,
      channel: showChannel && channel ? channel : null,
      mode: showChannel ? mode.trim() || null : null,
    };
    start(async () => {
      const res = payment
        ? await updateStudentPaymentAction({ paymentId: payment.id, ...fields })
        : await logStudentPaymentAction({ studentId: data.student.id, category: category.key, ...fields, autoConfirm: manage && autoConfirm });
      if (!res.ok) return void setError(res.error.message);
      emitCrmChange({ studentId: data.student.id, tables: PAYMENT_TABLES, refreshed: true });
      toast.success(editing ? "Payment updated" : "Payment logged", {
        description: `${isUsd ? formatCurrency(value, "USD") : formatCurrency(value, "INR")} · ${category.display_name}${editing ? "" : manage && autoConfirm ? " · confirmed" : " · awaiting confirmation"}`,
      });
      onClose();
    });
  };

  return (
    <SlideOverDrawer
      open={open}
      onClose={close}
      width="form"
      title={editing ? `Edit payment · ${category?.display_name ?? ""}` : `Log payment · ${category?.display_name ?? ""}`}
      description={editing ? payment?.payment_ref : manage ? "Payment managers can save straight as Confirmed." : "Saved as Logged. A payment manager confirms it separately."}
      footer={
        <div className="flex w-full items-center gap-3">
          <p role={error ? "alert" : undefined} className="min-w-0 flex-1 break-words text-[12px]">
            {error ? <span className="text-rose-600">{error}</span> : <span className="text-ink-3">Logged time and your name are recorded automatically.</span>}
          </p>
          <Button variant="secondary" size="sm" onClick={close} disabled={pending}>Cancel</Button>
          <Button size="sm" onClick={submit} disabled={pending || !category}>
            {pending ? <LoaderCircle className="animate-spin" /> : null} {editing ? "Save changes" : manage && autoConfirm ? "Save as confirmed" : "Log payment"}
          </Button>
        </div>
      }
    >
      {category && summary ? (
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line-soft">
            <div className="bg-surface px-3 py-2.5">
              <dt className="micro-label">Student</dt>
              <dd className="mt-0.5 truncate text-[13.5px] font-semibold text-ink">{data.overview.full_name}</dd>
            </div>
            <div className="bg-surface px-3 py-2.5">
              <dt className="micro-label">Category</dt>
              <dd className="mt-0.5 truncate text-[13.5px] font-semibold text-ink">{category.display_name}</dd>
            </div>
            <div className="bg-surface px-3 py-2.5">
              <dt className="micro-label">Expected</dt>
              <dd><CurrencyDisplay amount={summary.expected} currency={summary.currency} className="text-[13.5px] font-semibold text-ink" /></dd>
            </div>
            <div className="bg-surface px-3 py-2.5">
              <dt className="micro-label">Open to log</dt>
              <dd><CurrencyDisplay amount={editing && payment ? summary.loggable + payment.ledger_amount : summary.loggable} currency={summary.currency} className="text-[13.5px] font-semibold text-ink" /></dd>
            </div>
          </dl>

          {isUsd ? (
            <div className="space-y-3 rounded-xl border border-line p-3.5">
              <UsdInrRow>
                <Field label="Amount (USD)" htmlFor="pay-usd" required>
                  <MoneyInput id="pay-usd" currency="USD" value={amount} onChange={setAmount} autoFocus />
                </Field>
                <Field label="Amount (INR)" htmlFor="pay-inr-manual" required hint="INR actually paid"
                  aside={<ForexCalcButton amount={amount} onApply={(r) => { if (r.usd !== null) setAmount(String(r.usd)); setAmountInr(String(r.inr)); }} />}>
                  <MoneyInput id="pay-inr-manual" currency="INR" value={amountInr} onChange={setAmountInr} />
                </Field>
              </UsdInrRow>
              <div role="radiogroup" aria-label="Paid in" className="grid grid-cols-2 gap-1 rounded-lg bg-subtle p-1">
                {(["USD", "INR"] as const).map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={paidCurrency === c} onClick={() => setPaidCurrency(c)}
                    className={cn("rounded-md py-1.5 text-[12.5px] transition", paidCurrency === c ? "bg-surface font-semibold text-accent-hover shadow-sm" : "text-ink-3")}>
                    Paid in {c}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <Field label="Amount (INR)" htmlFor="pay-inr" required hint={category.key === "admission_fee" ? "Admission Fee is collected in INR." : undefined}
              aside={<ForexCalcButton applyUsd={false} onApply={(r) => setAmount(String(r.inr))} />}>
              <MoneyInput id="pay-inr" currency="INR" value={amount} onChange={setAmount} autoFocus />
            </Field>
          )}
          {russia ? (
            <RemainingBreakdown rows={[{
              label: categoryLabel(category), currency: summary.currency, applicable: summary.expected,
              // Editing: this record's current amount is not "previous" — it is the amount being received.
              previous: Math.max(0, Math.round((summary.confirmed + summary.logged - (editing && payment && payment.status !== "rejected" ? payment.ledger_amount : 0)) * 100) / 100),
              receiving: Number.isFinite(ledgerPreview) ? Math.max(0, ledgerPreview) : 0,
            }]} />
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Paid at (IST)" htmlFor="pay-at" required hint="Actual date and time of the payment">
              <IndianDateTimeInput id="pay-at" value={paidAt} max={maxPaidAt} onChange={setPaidAt} />
            </Field>
            <Field label="Payment method" htmlFor="pay-method" required>
              <Select id="pay-method" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
                {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </Select>
            </Field>
          </div>
          {showChannel ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Payment channel" htmlFor="pay-channel" hint={channelSummary(categoryChannels(category))}>
                <Select id="pay-channel" value={channel} onChange={(e) => setChannel(e.target.value as PaymentChannel | "")}>
                  <option value="">Not specified</option>
                  {categoryChannels(category).map((v) => <option key={v} value={v}>{PAYMENT_CHANNELS[v]}</option>)}
                </Select>
              </Field>
              <Field label="Payment mode" htmlFor="pay-mode" hint="e.g. TT, card, net banking">
                <Input id="pay-mode" value={mode} maxLength={60} onChange={(e) => setMode(e.target.value)} />
              </Field>
            </div>
          ) : null}
          <Field label="Transaction reference" htmlFor="pay-ref" hint="UTR, wire reference or receipt number">
            <Input id="pay-ref" className="figure" value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} />
          </Field>
          <Field label="Remarks" htmlFor="pay-remarks">
            <Textarea id="pay-remarks" value={remarks} maxLength={1000} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional" />
          </Field>
          {manage && !editing ? (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line px-3 py-2.5">
              <input type="checkbox" className="mt-0.5 accent-blue-600" checked={autoConfirm} onChange={(e) => setAutoConfirm(e.target.checked)} />
              <span className="text-[12.5px] leading-[18px] text-ink-2">
                <span className="font-semibold text-ink">Save as confirmed</span> — skips the Finance queue. Still recorded in the payment audit log with your name.
              </span>
            </label>
          ) : null}
          <p className="rounded-lg border border-dashed border-line px-3 py-2.5 text-[12px] text-ink-3">
            Attach the receipt{showChannel ? ", TT copy or Swift receipt" : category.key === "admission_fee" ? ", payment proof or Swift receipt" : ""} afterwards from the payment record. Files appear in Documents automatically.
          </p>
          <button type="submit" hidden />
        </form>
      ) : null}
    </SlideOverDrawer>
  );
}
