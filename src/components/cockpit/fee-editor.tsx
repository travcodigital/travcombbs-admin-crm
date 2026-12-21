"use client";

import { useState, useTransition } from "react";
import { Check, LoaderCircle, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { setStudentFeeAmountAction } from "@/app/actions/payments";
import { Button } from "@/components/ui/button";
import { CurrencyDisplay, formatCurrency } from "@/components/ui/currency-display";
import { categoryLabel } from "@/lib/dms";
import { cn } from "@/lib/utils";
import { useCockpit } from "./context";
import type { CategorySummary } from "./payment-model";

const cents = (n: number) => Math.round(n * 100);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Applicable-fee editor (029, set_student_fee_amount). Lives inside the Record Payment drawers, never on the cards. */
function FeeEditor({ summary, close }: { summary: CategorySummary; close: () => void }) {
  const { data } = useCockpit();
  const { category, currency } = summary;
  const [value, setValue] = useState(String(summary.expected));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const floor = round2(summary.confirmed + summary.logged);
  const amount = Number(value);
  const valid = /^\d+(?:\.\d{1,2})?$/.test(value.trim());
  const problem = !value.trim() ? "Enter the applicable fee."
    : !valid ? "Enter an amount with up to two decimals."
      : amount <= 0 ? "The fee must be greater than zero."
        : cents(amount) < cents(floor) ? `Cannot be lower than ${formatCurrency(floor, currency)} already received${summary.logged > 0 ? " (incl. awaiting verification)" : ""}.`
          : null;
  const remaining = valid ? Math.max(0, cents(amount) - cents(summary.confirmed)) / 100 : null;
  const unchanged = valid && cents(amount) === cents(summary.expected);

  const save = () => {
    if (problem) return setError(problem);
    if (unchanged) return close();
    setError(null);
    start(async () => {
      const res = await setStudentFeeAmountAction({ studentId: data.student.id, category: category.key, amount: round2(amount), reason: reason.trim() || null });
      if (!res.ok) return void setError(res.error.message);
      toast.success(`${categoryLabel(category)} fee updated`, {
        description: `${formatCurrency(summary.expected, currency)} → ${formatCurrency(res.data.applicable_fee, currency)} · ${res.data.outstanding_balance > 0 ? `${formatCurrency(res.data.outstanding_balance, currency)} remaining` : "fully settled"}`,
      });
      close();
    });
  };

  return (
    <div className="space-y-2.5 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-900/[0.05]">
      <p className="text-[12.5px] font-semibold text-ink">
        Applicable fee · {categoryLabel(category)}
        <span className="ml-1.5 font-normal text-ink-3">this student only · default <CurrencyDisplay amount={summary.defaultAmount} currency={currency} className="text-ink-2" /></span>
      </p>
      <div className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-2">
        <label className="flex h-10 sm:h-9 items-center gap-1.5 rounded-lg bg-white px-2.5 ring-1 ring-slate-900/[0.12] focus-within:ring-2 focus-within:ring-blue-500">
          <span className="text-[12px] font-semibold text-ink-3">{currency}</span>
          <input autoFocus inputMode="decimal" autoComplete="off" aria-label={`Applicable ${categoryLabel(category)} (${currency})`} value={value}
            onChange={(e) => { setValue(e.target.value); setError(null); }}
            className="figure h-full min-w-0 flex-1 bg-transparent text-[14px] font-semibold text-ink outline-none" />
        </label>
        <p className="flex items-center justify-end gap-1.5 text-[12px] text-ink-3">
          Remaining
          {remaining === null || problem ? <span className="text-ink-4">—</span>
            : <CurrencyDisplay amount={remaining} currency={currency} className={cn("font-semibold", remaining > 0 ? "text-amber-700" : "text-emerald-700")} />}
        </p>
      </div>
      <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional, kept in the audit log)" aria-label="Reason"
        className="h-10 w-full rounded-lg bg-white px-2.5 text-[12px] text-ink ring-1 sm:h-8 ring-slate-900/[0.1] outline-none placeholder:text-ink-4 focus:ring-2 focus:ring-blue-500" />
      {(error ?? (value.trim() ? problem : null)) ? <p role="alert" className="text-[11.5px] leading-4 text-rose-600">{error ?? problem}</p> : null}
      <div className="flex items-center gap-1.5">
        {cents(summary.defaultAmount) !== cents(amount) && cents(summary.defaultAmount) >= cents(floor) ? (
          <button type="button" onClick={() => { setValue(String(summary.defaultAmount)); setError(null); }}
            className="inline-flex h-7 max-sm:h-9 items-center gap-1 rounded-full px-2 text-[12px] font-medium text-ink-3 hover:bg-slate-100 hover:text-ink [&_svg]:size-3.5">
            <RotateCcw /> Default
          </button>
        ) : null}
        <span className="flex-1" />
        <Button type="button" variant="secondary" size="xs" onClick={close} disabled={pending}>Cancel</Button>
        <Button type="button" size="xs" onClick={save} disabled={pending || Boolean(problem)}>{pending ? <LoaderCircle className="animate-spin" /> : <Check />} Save fee</Button>
      </div>
    </div>
  );
}

/** Unobtrusive "Revise applicable fee" link + inline editor for the given components (029). */
export function ReviseFee({ summaries }: { summaries: CategorySummary[] }) {
  const [open, setOpen] = useState(false);
  const [which, setWhich] = useState(0);
  const list = summaries.filter((s) => s.fee?.status !== "waived" && s.remaining > 0);
  if (!list.length) return null;
  const current = list[Math.min(which, list.length - 1)];
  return (
    <div className="space-y-2">
      {!open ? (
        <button type="button" onClick={() => setOpen(true)} className="text-[12px] font-medium text-blue-600 max-sm:min-h-9 max-sm:text-[13px] hover:text-blue-700 hover:underline">
          Revise applicable fee
        </button>
      ) : (
        <>
          {list.length > 1 ? (
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Component to revise">
              {list.map((s, i) => (
                <button key={s.category.key} type="button" role="tab" aria-selected={i === which} onClick={() => setWhich(i)}
                  className={cn("h-7 max-sm:h-9 max-sm:px-3 rounded-full px-2.5 text-[12px] font-medium", i === which ? "bg-slate-900 text-white" : "bg-slate-100 text-ink-2 hover:bg-slate-200")}>
                  {categoryLabel(s.category)}
                </button>
              ))}
            </div>
          ) : null}
          <FeeEditor key={`${current.category.key}:${current.expected}`} summary={current} close={() => setOpen(false)} />
        </>
      )}
    </div>
  );
}
