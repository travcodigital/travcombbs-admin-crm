"use client";

import { useCallback, useMemo, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, GraduationCap, IdCard, Link2, LoaderCircle, Lock, Phone, UserRound } from "lucide-react";
import { toast } from "sonner";
import type { OnboardingOptions } from "@/lib/students";
import { createStudentAction } from "@/app/actions/workflow";
import { academicYearOptions, COURSES, intakeOptions, onboardStudentInput, PASSPORT_STATUSES, type PassportStatusKey } from "@/lib/schemas/student";
import type { NeetQualification } from "@/types/database";
import { CurrencyDisplay } from "@/components/ui/currency-display";
import { Field, Input, Select } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { Modal } from "@/components/ui/modal";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";
import { FormCard, LocationFields, MinorBadge, NeetToggle, ParentContactFields, type ParentContacts, type Residence } from "./student-fields";

type Form = {
  countryId: string;
  universityId: string;
  course: string;
  academicYear: string;
  intake: string;
  neetQualification: NeetQualification;
  fullName: string;
  gender: "" | "female" | "male" | "other";
  dateOfBirth: string;
  minorOverride: boolean;
  phone: string;
  email: string;
  nationality: string;
  residence: Residence;
  passportNumber: string;
  passportStatus: "" | PassportStatusKey;
  aadhaarNumber: string;
  fatherPassportNo: string;
  motherPassportNo: string;
  externalPartnerId: string;
} & ParentContacts;

const pill = "inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-[13px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 [&_svg]:size-4";
const formatAadhaar = (v: string) => v.replace(/\D/g, "").slice(0, 12).replace(/(\d{4})(?=\d)/g, "$1 ");

/** Enroll Student (021/027): bento modal. Placement → identity & residence → contact → identity documents → partner. */
export function AddStudentModal({ open, onClose, options, today, defaultUniversityId, defaultCountryId }: { open: boolean; onClose: () => void; options: OnboardingOptions; today: string; defaultUniversityId?: string; defaultCountryId?: string }) {
  const router = useRouter();
  const { countries, universities } = options;
  const preset = universities.find((u) => u.id === defaultUniversityId && u.isActive);
  const presetCountry = countries.find((c) => c.id === defaultCountryId && universities.some((u) => u.countryId === c.id && u.isActive))?.id;
  const initialCountry = preset?.countryId ?? presetCountry ?? countries.find((c) => universities.some((u) => u.countryId === c.id && u.isActive))?.id ?? "";

  const initialForm = useCallback((): Form => ({
    countryId: initialCountry,
    universityId: preset?.id ?? "",
    course: preset?.defaultCourse && (COURSES as readonly string[]).includes(preset.defaultCourse) ? preset.defaultCourse : "MBBS",
    academicYear: academicYearOptions(today)[1],
    intake: intakeOptions(today)[0],
    neetQualification: "MD",
    fullName: "",
    gender: "",
    dateOfBirth: "",
    minorOverride: false,
    phone: "",
    alternatePhone: "",
    fatherName: "",
    fatherPhone: "",
    motherName: "",
    motherPhone: "",
    email: "",
    nationality: "Indian",
    residence: { country: "India", state: "", city: "" },
    passportNumber: "",
    passportStatus: "",
    aadhaarNumber: "",
    fatherPassportNo: "",
    motherPassportNo: "",
    externalPartnerId: "",
  }), [initialCountry, preset, today]);
  const [form, setForm] = useState(initialForm);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [hasStates, setHasStates] = useState(true);
  const [pending, start] = useTransition();

  const uni = useMemo(() => universities.find((u) => u.id === form.universityId), [universities, form.universityId]);
  const countryUnis = universities.filter((u) => u.countryId === form.countryId && u.isActive);

  const clear = (...keys: string[]) => setErrors((prev) => {
    if (!keys.some((k) => prev[k])) return prev;
    const next = { ...prev };
    for (const k of keys) delete next[k];
    return next;
  });
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    clear(key, ...(["passportNumber", "passportStatus", "aadhaarNumber"].includes(key) ? ["identity"] : []));
  };
  const pickCountry = (countryId: string) => setForm((f) => (f.countryId === countryId ? f : { ...f, countryId, universityId: "" }));
  const pickUniversity = (id: string) => {
    const next = universities.find((u) => u.id === id);
    setForm((f) => ({ ...f, universityId: id, course: next?.defaultCourse && (COURSES as readonly string[]).includes(next.defaultCourse) ? next.defaultCourse : f.course }));
    clear("universityId");
  };

  // Live readiness: every required field (state only when the country lists states) + one identity detail.
  const checks = [
    Boolean(form.universityId), Boolean(form.course), Boolean(form.fullName.trim().length >= 2), Boolean(form.gender),
    Boolean(form.dateOfBirth), Boolean(form.phone.trim()), Boolean(form.residence.country), !hasStates || Boolean(form.residence.state),
    Boolean(form.passportNumber.trim() || form.passportStatus || form.aadhaarNumber.trim()),
  ];
  const done = checks.filter(Boolean).length;
  const ready = done === checks.length;

  // Stable identity: Modal's open/close effect must never re-run while the user types (that stole focus).
  const close = useCallback(() => {
    if (pending) return;
    onClose();
  }, [pending, onClose]);

  function submit(e?: FormEvent) {
    e?.preventDefault();
    setFormError(null);
    const parsed = onboardStudentInput.safeParse({
      ...form,
      residentialCountry: form.residence.country,
      residentialState: form.residence.state,
      residentialCity: form.residence.city,
      passportStatus: form.passportStatus || undefined,
    });
    const next: Record<string, string> = {};
    if (hasStates && !form.residence.state) next.residentialState = "Select a state.";
    if (!parsed.success) for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= issue.message;
    if (!parsed.success || Object.keys(next).length) {
      setErrors(next);
      setFormError("Fix the highlighted fields.");
      return;
    }
    start(async () => {
      const res = await createStudentAction(parsed.data);
      if (res.ok) {
        const id = res.data.id;
        toast.success("Student enrolled", {
          description: `${res.data.student_code} · ${form.fullName.trim()}`,
          action: { label: "Open profile", onClick: () => router.push(`/students/${id}`) },
        });
        onClose();
        setForm(initialForm());
        setErrors({});
        router.refresh();
      } else {
        if (res.error.fieldErrors) setErrors(Object.fromEntries(Object.entries(res.error.fieldErrors).map(([k, v]) => [k, v[0]])));
        setFormError(res.error.message);
      }
    });
  }

  const inv = (k: string) => ({ "aria-invalid": Boolean(errors[k]) || undefined });

  return (
    <Modal open={open} onClose={close} size="lg" className="rounded-2xl border-0" bodyClassName="bg-canvas px-4 py-4 sm:px-6 sm:py-5"
      title="Enroll Student"
      description="Creates the student and snapshots their workflow, documents and fee schedule."
      footer={
        <div className="flex w-full flex-wrap items-center gap-2 sm:gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-3 max-sm:basis-full">
            <span className="relative h-1.5 w-20 shrink-0 overflow-hidden sm:w-28 rounded-full bg-slate-200/80" aria-hidden>
              <span className={cn("absolute inset-y-0 left-0 rounded-full transition-[width,background-color] duration-300", ready ? "bg-emerald-500" : "bg-blue-600")}
                style={{ width: `${Math.round((100 * done) / checks.length)}%` }} />
            </span>
            <p className="min-w-0 text-[12.5px] text-ink-3" aria-live="polite">
              {formError ? <span className="text-rose-600">{formError}</span>
                : ready ? <span className="font-medium text-emerald-700">Ready to create{uni ? ` · ${uni.stepCount} steps · ${uni.fees.length} fees` : ""}</span>
                : <><span className="tabular font-semibold text-ink">{done}/{checks.length}</span> required details</>}
            </p>
          </div>
          <button type="button" onClick={close} disabled={pending} className={cn(pill, "max-sm:h-11 max-sm:rounded-lg max-sm:text-[14px] max-sm:flex-1 bg-white text-ink-2 ring-1 ring-slate-900/[0.08] hover:bg-slate-50 hover:text-ink")}>Cancel</button>
          <button type="submit" form="enroll-student-form" disabled={pending}
            className={cn(pill, "max-sm:h-11 max-sm:rounded-lg max-sm:text-[14px] max-sm:shadow-none max-sm:flex-[2] bg-blue-600 text-white shadow-[0_4px_14px_rgba(37,99,235,0.3)] hover:bg-blue-700")}>
            {pending ? <LoaderCircle className="animate-spin" /> : null} Create Student {pending ? null : <ArrowRight />}
          </button>
        </div>
      }>
      <form id="enroll-student-form" onSubmit={submit} noValidate className="space-y-3 sm:space-y-5">
        {/* 1 · Academic placement & qualification */}
        <FormCard icon={<GraduationCap />} tone="blue" title="Academic Placement & Qualification" description="Country → university drives the workflow and fee schedule">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Destination country" htmlFor="en-country" required>
              <Select id="en-country" value={form.countryId} onChange={(e) => pickCountry(e.target.value)}>
                {countries.map((c) => {
                  const n = universities.filter((u) => u.countryId === c.id && u.isActive).length;
                  return <option key={c.id} value={c.id} disabled={n === 0}>{c.name}{n === 0 ? " — no universities yet" : ""}</option>;
                })}
              </Select>
            </Field>
            <Field label="University" htmlFor="en-university" required error={errors.universityId}>
              <Select id="en-university" value={form.universityId} onChange={(e) => pickUniversity(e.target.value)} {...inv("universityId")}>
                <option value="">Select university…</option>
                {countryUnis.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </Select>
            </Field>
          </div>
          {uni ? (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-slate-50 px-3 py-2.5 text-[12px] text-ink-3">
              <span className="font-medium text-ink-2">Fee schedule</span>
              {uni.fees.map((f) => (
                <span key={f.code} className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 ring-1 ring-slate-900/[0.06]">
                  {f.isGate ? <Lock className="size-3 text-amber-600" /> : null}{f.name}
                  <CurrencyDisplay amount={f.amount} currency={f.currency} className="font-semibold text-ink" />
                </span>
              ))}
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Course" htmlFor="en-course" required error={errors.course}>
              <Select id="en-course" value={form.course} onChange={(e) => set("course", e.target.value)} {...inv("course")}>
                {COURSES.map((c) => <option key={c}>{c}</option>)}
              </Select>
            </Field>
            <Field label="Academic year" htmlFor="en-year" required error={errors.academicYear}>
              <Select id="en-year" value={form.academicYear} onChange={(e) => set("academicYear", e.target.value)}>
                {academicYearOptions(today).map((y) => <option key={y}>{y}</option>)}
              </Select>
            </Field>
            <Field label="Intake" htmlFor="en-intake" required error={errors.intake}>
              <Select id="en-intake" value={form.intake} onChange={(e) => set("intake", e.target.value)}>
                {intakeOptions(today).map((i) => <option key={i}>{i}</option>)}
              </Select>
            </Field>
          </div>
          <NeetToggle value={form.neetQualification} onChange={(v) => set("neetQualification", v)} />
        </FormCard>

        {/* 2 · Identity & residence */}
        <FormCard icon={<UserRound />} tone="violet" title="Student Identity & Residential Location">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Field label="Full name" htmlFor="en-name" required error={errors.fullName}>
              <Input id="en-name" value={form.fullName} onChange={(e) => set("fullName", e.target.value)} placeholder="e.g. Aarav Sharma" autoComplete="off" autoCapitalize="words" {...inv("fullName")} />
            </Field>
            <Field label="Nationality" htmlFor="en-nationality" error={errors.nationality}>
              <Input id="en-nationality" value={form.nationality} onChange={(e) => set("nationality", e.target.value)} {...inv("nationality")} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <p className="text-[12.5px] font-medium text-ink">Gender<span className="ml-0.5 text-crimson">*</span></p>
              <SegmentedControl fullWidth size="sm" ariaLabel="Gender" value={form.gender} onChange={(v) => set("gender", v)}
                items={[{ value: "female", label: "Female" }, { value: "male", label: "Male" }, { value: "other", label: "Other" }]}
                className={cn(errors.gender && "ring-1 ring-rose-300")} />
              {errors.gender ? <p className="text-[12px] text-rose-600">{errors.gender}</p> : null}
            </div>
            <Field label="Date of birth" htmlFor="en-dob" required error={errors.dateOfBirth}
              aside={<MinorBadge dob={form.dateOfBirth} today={today} override={form.minorOverride} />}
              hint={<label className="flex items-start gap-2 text-ink-3" title="Adds NOC, Power of Attorney and Birth Certificate Apostille">
                <input type="checkbox" checked={form.minorOverride} onChange={(e) => set("minorOverride", e.target.checked)} className="mt-0.5 shrink-0 accent-blue-600" />
                <span><span className="font-medium text-ink-2">Mark as Minor</span> · adds minor-only visa documents</span>
              </label>}>
              <IndianDateInput id="en-dob" max={today} value={form.dateOfBirth} onChange={(v) => set("dateOfBirth", v)} invalid={Boolean(errors.dateOfBirth)} />
            </Field>
          </div>
          <div className="border-t border-slate-100 pt-4">
            <p className="mb-3 text-[12px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[13px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-2">Residential location</p>
            <LocationFields idPrefix="en-res" value={form.residence} onStatesKnown={setHasStates}
              errors={{ country: errors.residentialCountry, state: errors.residentialState, city: errors.residentialCity }}
              onChange={(residence) => { setForm((f) => ({ ...f, residence })); clear("residentialCountry", "residentialState", "residentialCity"); }} />
          </div>
        </FormCard>

        {/* 3 · Contact details */}
        <FormCard icon={<Phone />} tone="amber" title="Contact Details" description="Student numbers and parents' contacts">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Mobile number" htmlFor="en-phone" required error={errors.phone}>
              <Input id="en-phone" type="tel" inputMode="tel" autoComplete="off" value={form.phone} onChange={(e) => set("phone", e.target.value)} placeholder="+91 98765 43210" className="figure" {...inv("phone")} />
            </Field>
            <Field label="Email" htmlFor="en-email" error={errors.email}>
              <Input id="en-email" type="email" inputMode="email" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={form.email} onChange={(e) => set("email", e.target.value)} placeholder="student@email.com" {...inv("email")} />
            </Field>
          </div>
          <div className="border-t border-slate-100 pt-4">
            <p className="mb-3 text-[12px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[13px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-2">Parents&apos; contact &amp; alternative number · optional</p>
            <ParentContactFields idPrefix="en" value={form} errors={errors} onChange={(k, v) => set(k, v)} />
          </div>
        </FormCard>

        {/* 4 · Identity documents */}
        <FormCard icon={<IdCard />} tone="emerald" title="Identity Documents — Passport & Aadhaar" description="Add passport details, Aadhaar details, or both">
          {errors.identity ? <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-[12.5px] font-medium text-rose-700">{errors.identity}</p> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-4 rounded-xl bg-slate-50/80 sm:p-4 max-sm:bg-transparent">
              <p className="text-[12px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[13px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-2">Student passport</p>
              <Field label="Passport number" htmlFor="en-passport" error={errors.passportNumber}>
                <Input id="en-passport" autoCapitalize="characters" autoCorrect="off" spellCheck={false} value={form.passportNumber} onChange={(e) => set("passportNumber", e.target.value.toUpperCase())} placeholder="P1234567" className="figure uppercase bg-white" {...inv("passportNumber")} />
              </Field>
              <Field label="Passport status" htmlFor="en-pstatus" error={errors.passportStatus}>
                <Select id="en-pstatus" value={form.passportStatus} onChange={(e) => set("passportStatus", e.target.value as Form["passportStatus"])} className="bg-white">
                  <option value="" disabled>Select passport status</option>
                  {(Object.keys(PASSPORT_STATUSES) as PassportStatusKey[]).map((k) => <option key={k} value={k}>{PASSPORT_STATUSES[k]}</option>)}
                </Select>
              </Field>
            </div>
            <div className="space-y-4 rounded-xl bg-slate-50/80 sm:p-4 max-sm:bg-transparent">
              <p className="text-[12px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[13px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-2">Student Aadhaar</p>
              <Field label="Aadhaar number" htmlFor="en-aadhaar" error={errors.aadhaarNumber} hint="12 digits">
                <Input id="en-aadhaar" inputMode="numeric" value={form.aadhaarNumber} onChange={(e) => set("aadhaarNumber", formatAadhaar(e.target.value))} placeholder="1234 5678 9012" className="figure bg-white" {...inv("aadhaarNumber")} />
              </Field>
            </div>
          </div>
          <div className="border-t border-slate-100 pt-4">
            <p className="mb-3 text-[12px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[13px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-2">Parents&apos; passports · optional</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Father's passport" htmlFor="en-fpass" error={errors.fatherPassportNo}>
                <Input id="en-fpass" autoCapitalize="characters" autoCorrect="off" spellCheck={false} value={form.fatherPassportNo} onChange={(e) => set("fatherPassportNo", e.target.value.toUpperCase())} className="figure uppercase" {...inv("fatherPassportNo")} />
              </Field>
              <Field label="Mother's passport" htmlFor="en-mpass" error={errors.motherPassportNo}>
                <Input id="en-mpass" autoCapitalize="characters" autoCorrect="off" spellCheck={false} value={form.motherPassportNo} onChange={(e) => set("motherPassportNo", e.target.value.toUpperCase())} className="figure uppercase" {...inv("motherPassportNo")} />
              </Field>
            </div>
          </div>
        </FormCard>

        {/* 5 · Partner link */}
        <FormCard icon={<Link2 />} tone="slate" title="Partner Link" description="Optional partner CRM reference">
          <Field label="External partner ID" htmlFor="en-partner" error={errors.externalPartnerId} className="sm:max-w-xs">
            <Input id="en-partner" value={form.externalPartnerId} onChange={(e) => set("externalPartnerId", e.target.value)} placeholder="STU-10293" className="figure" {...inv("externalPartnerId")} />
          </Field>
        </FormCard>
      </form>
    </Modal>
  );
}
