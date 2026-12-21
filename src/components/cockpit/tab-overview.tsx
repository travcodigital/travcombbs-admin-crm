"use client";

import { type ReactNode } from "react";
import { ArrowRight, CircleCheckBig, Contact, PencilLine, Plus, ShieldCheck, Wallet } from "lucide-react";
import { CopyableChip } from "@/components/ui/copyable-chip";
import { CurrencyDisplay } from "@/components/ui/currency-display";
import { categoryLabel, groupOf, isPaymentDocument, isStepLayout, liveSteps, progress, stageLabel, stepItems, stepTotals, visaStages, type Item } from "@/lib/dms";
import { ageOn, cn, formatDate, formatShortDateTime } from "@/lib/utils";
import { testScheduleBadge } from "@/components/dms/workspace";
import { neetBadge } from "@/components/students/student-fields";
import { useCockpit } from "./context";
import { PrimaryCta } from "./hero";
import { NextStepArt } from "./hero-illustration";
import { normalizePassportStatus, PASSPORT_STATUSES, PASSPORT_TONE } from "@/lib/schemas/student";

const CARD = "rounded-2xl bg-white shadow-[0_6px_28px_rgba(15,23,42,0.05)] ring-1 ring-slate-900/[0.04] max-sm:shadow-card max-sm:ring-0";
/** Phones: flat label / value rows instead of boxed blocks. */
const BLOCK = "grid grid-cols-2 gap-x-3 gap-y-3 rounded-2xl bg-slate-50/75 p-3 sm:gap-x-5 sm:p-3.5 ring-1 ring-slate-900/[0.04] sm:grid-cols-4 max-sm:grid-cols-1 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100 max-sm:rounded-none max-sm:bg-transparent max-sm:px-4 max-sm:py-0 max-sm:ring-0";
const LABEL = "text-[11px] font-semibold uppercase tracking-wider text-slate-400 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3";

function Field({ label, children, className }: { label: string; children?: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 max-sm:flex max-sm:min-h-11 max-sm:items-center max-sm:justify-between max-sm:gap-4 max-sm:py-2", className)}>
      <dt className={cn(LABEL, "max-sm:shrink-0")}>{label}</dt>
      <dd className="mt-1 flex min-h-6 min-w-0 flex-wrap items-center gap-1.5 text-sm font-medium text-slate-900 max-sm:mt-0 max-sm:justify-end max-sm:text-right">
        {children ?? <span className="font-normal text-slate-400">—</span>}
      </dd>
    </div>
  );
}

const GENDER = { male: "Male", female: "Female", other: "Other" } as const;
const phoneChip = (value: string | null | undefined, label: string) =>
  value ? <CopyableChip value={value} label={label} className="h-6 rounded-full max-sm:h-8 max-sm:border-0 max-sm:bg-transparent max-sm:px-0 max-sm:text-[13.5px]" maxWidth="100%" /> : null;

/** Payment rows never count as visa documents (receipts live in Payments). */
const isPaymentRow = (i: Item) => Boolean(i.payment_category) || i.is_activation_payment || isPaymentDocument(i);

/** Overview: 8/4 two-column single-screen layout — Student Details master card | Next Step + Visa Documents / Next Payment. */
export function OverviewTab() {
  const { data, actions } = useCockpit();
  const { student: s, admissionStages: stages, admissionProgress: ap } = data;

  const current = stages.find((st) => st.status === "in_progress");
  // 031/032 (step layouts): the next step is the first incomplete numbered step (Georgia 1–22 / 1–21, Russia 1–11).
  const stepLayout = isStepLayout(data.dmsLayout);
  const numbered = stepLayout ? liveSteps(data.dmsSteps) : [];
  const next = numbered.find((step) => step.status !== "completed") ?? null;
  const nextStage = next ? stages.find((st) => st.stage_number === next.stage_number) : undefined;
  const totals = stepTotals(data.dmsSteps);
  const nextUnit = next && stepItems(data.dmsItems, next.step_item_id).some((i) => !i.is_folder && i.requires_upload && !i.is_activation_payment) ? "docs" : "tasks";
  const passportStatus = normalizePassportStatus(s.passport_status);
  // Alternative Number replaced the Guardian field (shown in Parents' Contact Details): older records show their
  // guardian phone there (never lost).
  const altNumber = s.alternate_phone ?? s.guardian_phone;
  const legacyGuardianName = s.guardian_name && s.guardian_phone && s.guardian_phone === altNumber ? s.guardian_name : null;
  const stateCity = [s.residential_state ?? s.state, s.residential_city ?? s.city].filter(Boolean).join(", ");
  const age = s.date_of_birth && s.date_of_birth <= data.today ? ageOn(s.date_of_birth, data.today) : null;
  const parents = [
    { relation: "Father", name: s.father_name, phone: s.father_phone, passport: s.father_passport_no },
    { relation: "Mother", name: s.mother_name, phone: s.mother_phone, passport: s.mother_passport_no },
    ...(altNumber ? [{ relation: "Alternative", name: legacyGuardianName, phone: altNumber, passport: null }] : []),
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

  return (
    <div className="grid grid-cols-1 items-stretch gap-3.5 lg:grid-cols-12">
      {/* Left · Student Details master card */}
      <section className={cn(CARD, "flex min-w-0 flex-col gap-3 p-3 sm:p-4 lg:col-span-8 max-sm:gap-0 max-sm:p-0 max-sm:pb-1")}>
        <header className="flex flex-wrap items-center justify-between gap-3 max-sm:border-b max-sm:border-slate-100 max-sm:py-2 max-sm:pl-4 max-sm:pr-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold text-slate-900">Student Details</h2>
          </div>
          <button type="button" onClick={actions.openEdit} className="inline-flex h-9 items-center sm:h-8 gap-1.5 rounded-full bg-slate-50 px-3 text-[12.5px] font-medium text-ink-2 ring-1 ring-slate-900/[0.06] transition-colors hover:bg-slate-100 max-sm:bg-transparent max-sm:px-2.5 max-sm:text-[13px] max-sm:text-blue-600 max-sm:ring-0 [&_svg]:size-3.5"><PencilLine /> <span>Edit<span className="max-sm:sr-only"> Details</span></span></button>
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
          <Field label="Nationality">{s.nationality || null}</Field>
          <Field label="Country">{s.residential_country || null}</Field>
          <Field label="State & City"><span className="break-words">{stateCity || null}</span></Field>
          {/* Phones: the header keeps one status, so these facts from the desktop header are listed here. */}
          <Field label="Course" className="sm:hidden">{[data.overview.course, data.overview.intake].filter(Boolean).join(" · ") || null}</Field>
          <Field label="NEET" className="sm:hidden">{neetBadge(s.neet_qualification).label}</Field>
          <Field label="Test schedule" className="sm:hidden">
            <button type="button" onClick={() => actions.selectStage(1)} className="flex min-h-8 items-center gap-1 text-right text-blue-600">
              {testScheduleBadge(s.test_schedule_status).label}{s.test_schedule_at ? ` · ${formatShortDateTime(s.test_schedule_at)}` : ""}
            </button>
          </Field>
        </dl>

        <dl className={cn(BLOCK, "max-sm:border-t max-sm:border-slate-100")}>
          <Field label="Passport Details">{s.passport_number ? <span className="figure break-all text-sm text-ink">{s.passport_number}</span> : null}</Field>
          <Field label="Passport Status">
            {passportStatus ? <span className={cn("inline-flex h-[22px] w-fit items-center rounded-full px-2 text-[11.5px] font-semibold", PASSPORT_TONE[passportStatus])}>{PASSPORT_STATUSES[passportStatus]}</span> : null}
          </Field>
          <Field label="Aadhaar Details" className="sm:col-span-2">{s.aadhaar_number ? <span className="figure break-all text-sm text-ink">{s.aadhaar_number}</span> : null}</Field>

          <div className="col-span-2 border-t border-slate-200/70 pt-3 sm:col-span-4 max-sm:col-span-1 max-sm:border-slate-100 max-sm:pt-3.5">
            <p className={cn(LABEL, "max-sm:font-semibold max-sm:text-ink")}>Parents&apos; Contact Details</p>
            {parents.length ? (
              <ul className={cn("mt-2 grid grid-cols-1 gap-3 max-sm:mt-0.5 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100", parents.length > 3 ? "sm:grid-cols-2 xl:grid-cols-4" : "sm:grid-cols-3")}>
                {parents.map((p) => (
                  <li key={p.relation} className="flex min-w-0 flex-col gap-1.5 rounded-xl bg-white p-3 ring-1 ring-slate-900/[0.04] max-sm:flex-row max-sm:flex-wrap max-sm:items-center max-sm:justify-between max-sm:gap-x-3 max-sm:gap-y-0.5 max-sm:rounded-none max-sm:px-0 max-sm:py-2.5 max-sm:ring-0">
                    <div className="flex min-w-0 items-center gap-2 max-sm:flex-1 max-sm:flex-col max-sm:items-start max-sm:gap-0">
                      <span className="inline-flex h-[18px] shrink-0 items-center rounded-full bg-amber-50 px-1.5 text-[10.5px] font-semibold text-amber-700 max-sm:bg-transparent max-sm:px-0 max-sm:text-[12.5px] max-sm:font-normal max-sm:text-ink-3">{p.relation}</span>
                      {p.relation === "Alternative"
                        ? <p className={cn("truncate text-sm max-sm:whitespace-normal", p.name ? "font-medium text-slate-900" : "text-ink-3 max-sm:hidden")} title={p.name ? "Saved earlier as the guardian contact" : undefined}>{p.name ?? "Alternative Number"}</p>
                        : <p className={cn("truncate text-sm font-medium max-sm:whitespace-normal", p.name ? "text-slate-900" : "font-normal text-slate-400")} title={p.name ?? undefined}>{p.name ?? "—"}</p>}
                    </div>
                    <div className="flex max-sm:shrink-0">{phoneChip(p.phone, p.relation === "Alternative" ? "Alternative number" : `${p.relation} phone`) ?? <span className="text-[12px] text-slate-400">No phone</span>}</div>
                    {p.passport ? <span className="text-[11.5px] text-ink-3 max-sm:basis-full max-sm:text-[12.5px]" title={`${p.relation}'s passport`}>Passport <span className="figure text-ink-2">{p.passport}</span></span> : null}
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
      <div className="flex min-w-0 flex-col gap-3 max-lg:order-first lg:col-span-4">
        <section className="relative isolate flex min-w-0 flex-1 flex-col justify-center overflow-hidden rounded-2xl bg-gradient-to-br from-[#E8F1FF] to-[#D6E6FF] p-4 shadow-[0_4px_24px_rgba(15,23,42,0.05)] max-sm:bg-none max-sm:bg-white max-sm:shadow-card">
          <div className="max-sm:hidden"><NextStepArt /></div>
          <div className="flex h-full max-w-[62%] min-w-0 flex-col justify-center gap-3 max-sm:max-w-full">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-blue-700 max-sm:text-[13px] max-sm:font-medium max-sm:normal-case max-sm:tracking-normal">Next step</p>
              <p className="mt-1 text-balance text-[18px] font-bold leading-6 tracking-[-0.02em] text-ink">
                {!ap.activated ? "Enrollment Activation" : stepLayout ? (next ? next.title : "All steps complete") : current ? current.full_name : "All stages complete"}
              </p>
              <p className="mt-1 text-[12.5px] leading-[18px] text-ink-2">
                {!ap.activated ? "Verify the Admission Fee to unlock Stage 01." : stepLayout ? (next
                  ? <>Step <span className="figure">{stageLabel(next.number)}</span> of {numbered.length} · {nextStage?.full_name ?? `Stage ${stageLabel(next.stage_number)}`}{next.required_items ? <> · <span className="tabular">{next.completed_items}/{next.required_items}</span> {nextUnit}</> : null}</>
                  : `${totals.done}/${totals.total} steps complete`) : current ? <>Stage {stageLabel(current.stage_number)} of {stages.length} · <span className="tabular">{current.completed_items}/{current.applicable_items}</span> tasks done</> : `${ap.progress_pct}% of all tasks complete`}
              </p>
            </div>
            <div><PrimaryCta className="max-sm:h-11 max-sm:w-full max-sm:rounded-lg max-sm:text-[14px] max-sm:shadow-none" /></div>
          </div>
        </section>

        <div className="grid flex-1 grid-cols-1 gap-3 min-[360px]:grid-cols-2">
          <section className="flex h-full min-w-0 flex-col justify-between gap-2.5 rounded-2xl bg-[#ECFDF5] p-3 sm:p-4 shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-emerald-100 max-sm:gap-1.5 max-sm:bg-white max-sm:p-4 max-sm:pb-2 max-sm:shadow-card max-sm:ring-0">
            <span className="max-sm:hidden grid size-9 place-items-center rounded-xl bg-emerald-100 text-emerald-600 [&_svg]:size-[18px]"><ShieldCheck /></span>
            <div className="min-w-0 max-sm:flex max-sm:flex-col-reverse max-sm:gap-0.5">
              <div className="tabular text-[22px] font-bold leading-7 tracking-[-0.02em] text-ink">{visaDocs.done}<span className="text-ink-4">/{visaDocs.count}</span></div>
              <p className="text-[12.5px] font-medium leading-4 text-ink-2 max-sm:font-normal max-sm:text-ink-3">Visa Documents</p>
            </div>
            <button type="button" onClick={() => actions.goTab("visa")}
              className={cn("inline-flex h-6 w-fit items-center gap-1 rounded-full px-2 text-[11px] font-semibold transition-colors max-sm:h-9 max-sm:bg-transparent max-sm:px-0 max-sm:text-[13px] max-sm:font-medium [&_svg]:size-3",
                visaApproved ? "bg-emerald-100/80 text-emerald-700 hover:bg-emerald-200/70" : "bg-amber-100/80 text-amber-700 hover:bg-amber-200/70")}>
              {visaApproved ? "Visa Approved" : "Visa Pending"} <ArrowRight />
            </button>
          </section>

          <section className="flex h-full min-w-0 flex-col justify-between gap-2.5 rounded-2xl bg-[#FFFBEB] p-3 sm:p-4 shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-amber-100 max-sm:gap-1.5 max-sm:bg-white max-sm:p-4 max-sm:pb-2 max-sm:shadow-card max-sm:ring-0">
            <span className="max-sm:hidden grid size-9 place-items-center rounded-xl bg-amber-100 text-amber-600 [&_svg]:size-[18px]"><Wallet /></span>
            <div className="min-w-0">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-amber-700 max-sm:text-[12.5px] max-sm:font-normal max-sm:normal-case max-sm:leading-4 max-sm:tracking-normal max-sm:text-ink-3">Next payment</p>
              {nextFee ? (
                <>
                  <p className="mt-0.5 truncate text-[13px] font-semibold leading-5 text-ink" title={nextTitle}>{nextName}</p>
                  <CurrencyDisplay amount={Number(nextFee.amount) - Number(nextFee.amount_paid)} currency={nextFee.currency} className="text-[15px] font-bold leading-5 text-ink" />
                </>
              ) : <p className="mt-0.5 inline-flex items-center gap-1 text-[13px] font-semibold leading-5 text-emerald-700"><CircleCheckBig className="size-3.5" /> All Settled</p>}
            </div>
            <button type="button" onClick={() => actions.goTab("payments")} aria-label="Open Payments"
              className="grid size-9 place-items-center rounded-full bg-amber-100 text-amber-600 transition-transform sm:size-6 duration-150 hover:translate-x-0.5 max-sm:flex max-sm:w-fit max-sm:gap-1 max-sm:rounded-none max-sm:bg-transparent max-sm:text-[13px] max-sm:font-medium max-sm:text-blue-600 [&_svg]:size-3.5 max-sm:[&_svg]:size-3"><span className="sm:hidden">Payments</span><ArrowRight /></button>
          </section>
        </div>
      </div>
    </div>
  );
}
