"use client";

import { useState, useTransition, type ReactNode } from "react";
import { ArrowRight, CircleCheckBig, Contact, PencilLine, Plus, ShieldCheck, Wallet } from "lucide-react";
import { toast } from "sonner";
import { updateStudentAction } from "@/app/actions/workflow";
import { CopyableChip } from "@/components/ui/copyable-chip";
import { CurrencyDisplay } from "@/components/ui/currency-display";
import { categoryLabel, groupOf, isPaymentDocument, isStepLayout, liveSteps, progress, stageLabel, stepItems, stepTotals, visaStages, type Item } from "@/lib/dms";
import { ageOn, cn, formatDate } from "@/lib/utils";
import { useCockpit } from "./context";
import { PrimaryCta } from "./hero";
import { NextStepArt } from "./hero-illustration";
import { normalizePassportStatus, PASSPORT_STATUSES, PASSPORT_TONE } from "@/lib/schemas/student";

const CARD = "rounded-2xl bg-white shadow-[0_6px_28px_rgba(15,23,42,0.05)] ring-1 ring-slate-900/[0.04]";
const BLOCK = "grid grid-cols-2 gap-x-5 gap-y-3 rounded-2xl bg-slate-50/75 p-3.5 ring-1 ring-slate-900/[0.04] sm:grid-cols-4";
const LABEL = "text-[11px] font-semibold uppercase tracking-wider text-slate-400";

function Field({ label, children, className }: { label: string; children?: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className={LABEL}>{label}</dt>
      <dd className="mt-1 flex min-h-6 min-w-0 flex-wrap items-center gap-1.5 text-sm font-medium text-slate-900">
        {children ?? <span className="font-normal text-slate-400">—</span>}
      </dd>
    </div>
  );
}

const GENDER = { male: "Male", female: "Female", other: "Other" } as const;
const phoneChip = (value: string | null | undefined, label: string) =>
  value ? <CopyableChip value={value} label={label} className="h-6 rounded-full" maxWidth="100%" /> : null;

/** Payment rows never count as visa documents (receipts live in Payments). */
const isPaymentRow = (i: Item) => Boolean(i.payment_category) || i.is_activation_payment || isPaymentDocument(i);

/** Overview: 8/4 two-column single-screen layout — Student Details master card | Next Step + Visa Documents / Next Payment. */
export function OverviewTab() {
  const { data, actions } = useCockpit();
  const { student: s, admissionStages: stages, admissionProgress: ap } = data;
  const [passportUpdated, setPassportUpdated] = useState(s.passport_updated);
  const [saving, start] = useTransition();

  const current = stages.find((st) => st.status === "in_progress");
  // 031/032 (step layouts): the next step is the first incomplete numbered step (Georgia 1–22 / 1–21, Russia 1–11).
  const stepLayout = isStepLayout(data.dmsLayout);
  const numbered = stepLayout ? liveSteps(data.dmsSteps) : [];
  const next = numbered.find((step) => step.status !== "completed") ?? null;
  const nextStage = next ? stages.find((st) => st.stage_number === next.stage_number) : undefined;
  const totals = stepTotals(data.dmsSteps);
  const nextUnit = next && stepItems(data.dmsItems, next.step_item_id).some((i) => !i.is_folder && i.requires_upload && !i.is_activation_payment) ? "docs" : "tasks";
  const passportStatus = normalizePassportStatus(s.passport_status);
  // Alternative Number replaced the Guardian field: older records show their guardian phone here (never lost).
  const altNumber = s.alternate_phone ?? s.guardian_phone;
  const legacyGuardianName = s.guardian_name && s.guardian_phone && s.guardian_phone === altNumber ? s.guardian_name : null;
  const cityState = [s.residential_city ?? s.city, s.residential_state ?? s.state].filter(Boolean).join(", ");
  const age = s.date_of_birth && s.date_of_birth <= data.today ? ageOn(s.date_of_birth, data.today) : null;
  const parents = [
    { relation: "Father", name: s.father_name, phone: s.father_phone, passport: s.father_passport_no },
    { relation: "Mother", name: s.mother_name, phone: s.mother_phone, passport: s.mother_passport_no },
    // Legacy only: a guardian phone that differs from the Alternative Number stays visible (read-only).
    ...((s.guardian_phone && s.guardian_phone !== altNumber) || (s.guardian_name && !s.guardian_phone) ? [{ relation: "Guardian", name: s.guardian_name, phone: s.guardian_phone, passport: null }] : []),
  ].filter((p) => p.name || p.phone || p.passport);

  // Visa documents: counted steps of the layout's visa stages (Georgia 04–05, Russia 03); minor-only items are N/A
  // for adults, so never counted. Visa is approved once the last visa stage is complete.
  const visa = visaStages(stages).map((st) => st.stage_number);
  const visaDocs = progress(data.dmsItems.filter((i) => visa.includes(i.stage_number) && !isPaymentRow(i)));
  const visaApproved = stages.find((st) => st.stage_number === visa.at(-1))?.status === "completed";

  // Next payment, straight from the student's fee ledger.
  const fees = data.fees.filter((f) => !f.retired_at).sort((a, b) => a.sequence - b.sequence);
  const nextFee = fees.find((f) => f.status !== "paid" && f.status !== "waived" && Number(f.amount) > Number(f.amount_paid));
  // 030: Payments-tab names (e.g. "Second Course Fee · Second Instalment", "Personal Expenses · Forex").
  const nextCategory = nextFee ? data.paymentCategories.find((c) => c.fee_code === nextFee.code) : undefined;
  const nextGroup = groupOf(data.paymentPlan, nextCategory?.key);
  const nextName = nextCategory ? categoryLabel(nextCategory) : nextFee?.name ?? "";
  const nextTitle = nextGroup ? `${nextName} · ${nextGroup.label}` : nextName;

  const togglePassport = () => {
    const next = !passportUpdated;
    setPassportUpdated(next);
    start(async () => {
      const res = await updateStudentAction({ studentId: s.id, passportUpdated: next });
      if (res.ok) toast.success(`Passport marked ${next ? "updated" : "not updated"}`);
      else {
        setPassportUpdated(!next);
        toast.error(res.error.message);
      }
    });
  };

  return (
    <div className="grid grid-cols-1 items-stretch gap-3.5 lg:grid-cols-12">
      {/* Left · Student Details master card */}
      <section className={cn(CARD, "flex min-w-0 flex-col gap-3 p-4 lg:col-span-8")}>
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold text-slate-900">Student Details</h2>
          </div>
          <button type="button" onClick={actions.openEdit} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-slate-50 px-3 text-[12.5px] font-medium text-ink-2 ring-1 ring-slate-900/[0.06] transition-colors hover:bg-slate-100 [&_svg]:size-3.5"><PencilLine /> Edit Details</button>
        </header>

        <dl className={BLOCK}>
          <Field label="Full Name"><span className="break-words">{s.full_name || null}</span></Field>
          <Field label="Gender">{s.gender ? GENDER[s.gender] : null}</Field>
          <Field label="Date of Birth">{s.date_of_birth ? <span className="tabular whitespace-nowrap">{formatDate(s.date_of_birth)}</span> : null}</Field>
          <Field label="Age">
            {age !== null ? <>
              <span className="tabular whitespace-nowrap">{age} yrs</span>
              {age < 18
                ? <span className="inline-flex h-5 items-center rounded-full bg-amber-50 px-1.5 text-[10.5px] font-semibold text-amber-700" title="Under 18">Minor</span>
                : <span className="inline-flex h-5 items-center rounded-full bg-emerald-50 px-1.5 text-[10.5px] font-semibold text-emerald-700" title="18 or older">Major</span>}
            </> : null}
          </Field>
          <Field label="Mobile Number">{phoneChip(s.phone, "Mobile number")}</Field>
          <Field label="Alternative Number">
            {altNumber ? <span className="flex min-w-0 flex-col items-start gap-0.5">
              {phoneChip(altNumber, "Alternative number")}
              {legacyGuardianName ? <span className="truncate text-[11.5px] font-normal text-ink-3" title="Saved earlier as the guardian contact">{legacyGuardianName}</span> : null}
            </span> : null}
          </Field>
          <Field label="Nationality">{s.nationality || null}</Field>
          <Field label="Country">{s.residential_country || null}</Field>
        </dl>

        <dl className={BLOCK}>
          <Field label="Passport Details">
            <div className="flex flex-col items-start gap-1.5">
              {s.passport_number ? <span className="figure break-all text-sm text-ink">{s.passport_number}</span> : <span className="font-normal text-slate-400">—</span>}
              <button type="button" disabled={saving} onClick={togglePassport} title={`Passport copy ${passportUpdated ? "updated" : "not updated"} · click to toggle`}
                className={cn("inline-flex h-[22px] w-fit shrink-0 items-center rounded-full px-2 text-[11.5px] font-medium transition-all duration-200 disabled:opacity-60", passportUpdated ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100" : "bg-amber-50 text-amber-700 hover:bg-amber-100")}>
                {passportUpdated ? "Updated" : "Not updated"}
              </button>
            </div>
          </Field>
          <Field label="Passport Status">
            {passportStatus ? <span className={cn("inline-flex h-[22px] w-fit items-center rounded-full px-2 text-[11.5px] font-semibold", PASSPORT_TONE[passportStatus])}>{PASSPORT_STATUSES[passportStatus]}</span> : null}
          </Field>
          <Field label="Aadhaar Details">{s.aadhaar_number ? <span className="figure text-sm text-ink">•••• •••• {s.aadhaar_number.slice(-4)}</span> : null}</Field>
          <Field label="City & State"><span className="break-words">{cityState || null}</span></Field>

          <div className="col-span-2 border-t border-slate-200/70 pt-3 sm:col-span-4">
            <p className={LABEL}>Parents&apos; Contact Details</p>
            {parents.length ? (
              <ul className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
                {parents.map((p) => (
                  <li key={p.relation} className="flex min-w-0 flex-col gap-1.5 rounded-xl bg-white p-3 ring-1 ring-slate-900/[0.04]">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex h-[18px] shrink-0 items-center rounded-full bg-amber-50 px-1.5 text-[10.5px] font-semibold text-amber-700">{p.relation}</span>
                      <p className={cn("truncate text-sm font-medium", p.name ? "text-slate-900" : "font-normal text-slate-400")} title={p.name ?? undefined}>{p.name ?? "—"}</p>
                    </div>
                    <div className="flex">{phoneChip(p.phone, `${p.relation} phone`) ?? <span className="text-[12px] text-slate-400">No phone</span>}</div>
                    {p.passport ? <span className="text-[11.5px] text-ink-3" title={`${p.relation}'s passport`}>Passport <span className="figure text-ink-2">{p.passport}</span></span> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="mt-2 flex items-center justify-between gap-3">
                <p className="flex min-w-0 items-center gap-2 text-[13px] text-slate-400"><Contact className="size-4 shrink-0 text-slate-300" /> No parent contacts added yet</p>
                <button type="button" onClick={actions.openEdit} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-blue-600 transition-colors hover:bg-blue-50 [&_svg]:size-3.5"><Plus /> Add parent contact</button>
              </div>
            )}
          </div>
        </dl>
      </section>

      {/* Right · Next Step + Visa / Payment */}
      <div className="flex min-w-0 flex-col gap-3 lg:col-span-4">
        <section className="relative isolate flex min-w-0 flex-1 flex-col justify-center overflow-hidden rounded-2xl bg-gradient-to-br from-[#E8F1FF] to-[#D6E6FF] p-4 shadow-[0_4px_24px_rgba(15,23,42,0.05)]">
          <NextStepArt />
          <div className="flex h-full max-w-[62%] min-w-0 flex-col justify-center gap-3 max-sm:max-w-full">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-blue-700">Next step</p>
              <p className="mt-1 text-balance text-[18px] font-bold leading-6 tracking-[-0.02em] text-ink">
                {!ap.activated ? "Enrollment Activation" : stepLayout ? (next ? next.title : "All steps complete") : current ? current.full_name : "All stages complete"}
              </p>
              <p className="mt-1 text-[12.5px] leading-[18px] text-ink-2">
                {!ap.activated ? "Verify the Admission Fee to unlock Stage 01." : stepLayout ? (next
                  ? <>Step <span className="figure">{stageLabel(next.number)}</span> of {numbered.length} · {nextStage?.full_name ?? `Stage ${stageLabel(next.stage_number)}`}{next.required_items ? <> · <span className="tabular">{next.completed_items}/{next.required_items}</span> {nextUnit}</> : null}</>
                  : `${totals.done}/${totals.total} steps complete`) : current ? <>Stage {stageLabel(current.stage_number)} of {stages.length} · <span className="tabular">{current.completed_items}/{current.applicable_items}</span> tasks done</> : `${ap.progress_pct}% of all tasks complete`}
              </p>
            </div>
            <div><PrimaryCta /></div>
          </div>
        </section>

        <div className="grid flex-1 grid-cols-2 gap-3">
          <section className="flex h-full min-w-0 flex-col justify-between gap-2.5 rounded-2xl bg-[#ECFDF5] p-4 shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-emerald-100">
            <span className="grid size-9 place-items-center rounded-xl bg-emerald-100 text-emerald-600 [&_svg]:size-[18px]"><ShieldCheck /></span>
            <div className="min-w-0">
              <div className="tabular text-[22px] font-bold leading-7 tracking-[-0.02em] text-ink">{visaDocs.done}<span className="text-ink-4">/{visaDocs.count}</span></div>
              <p className="text-[12.5px] font-medium leading-4 text-ink-2">Visa Documents</p>
            </div>
            <button type="button" onClick={() => actions.goTab("visa")}
              className={cn("inline-flex h-6 w-fit items-center gap-1 rounded-full px-2 text-[11px] font-semibold transition-colors [&_svg]:size-3",
                visaApproved ? "bg-emerald-100/80 text-emerald-700 hover:bg-emerald-200/70" : "bg-amber-100/80 text-amber-700 hover:bg-amber-200/70")}>
              {visaApproved ? "Visa Approved" : "Visa Pending"} <ArrowRight />
            </button>
          </section>

          <section className="flex h-full min-w-0 flex-col justify-between gap-2.5 rounded-2xl bg-[#FFFBEB] p-4 shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-amber-100">
            <span className="grid size-9 place-items-center rounded-xl bg-amber-100 text-amber-600 [&_svg]:size-[18px]"><Wallet /></span>
            <div className="min-w-0">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-amber-700">Next payment</p>
              {nextFee ? (
                <>
                  <p className="mt-0.5 truncate text-[13px] font-semibold leading-5 text-ink" title={nextTitle}>{nextName}</p>
                  <CurrencyDisplay amount={Number(nextFee.amount) - Number(nextFee.amount_paid)} currency={nextFee.currency} className="text-[15px] font-bold leading-5 text-ink" />
                </>
              ) : <p className="mt-0.5 inline-flex items-center gap-1 text-[13px] font-semibold leading-5 text-emerald-700"><CircleCheckBig className="size-3.5" /> All Settled</p>}
            </div>
            <button type="button" onClick={() => actions.goTab("payments")} aria-label="Open Payments"
              className="grid size-6 place-items-center rounded-full bg-amber-100 text-amber-600 transition-transform duration-150 hover:translate-x-0.5 [&_svg]:size-3.5"><ArrowRight /></button>
          </section>
        </div>
      </div>
    </div>
  );
}
