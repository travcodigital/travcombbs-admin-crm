"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FileUp, GraduationCap, IdCard, LoaderCircle, Paperclip, Phone, Trash2, TriangleAlert, UserRound } from "lucide-react";
import { toast } from "sonner";
import type { PaymentMethod, StudentFeeRow, StudentInterviewRow } from "@/types/database";
import {
  deleteStudentAction,
  logPaymentAction,
  rescheduleInterviewAction,
  setStudentStatusAction,
  updateInterviewStatusAction,
  updateStudentAction,
} from "@/app/actions/workflow";
import { academicYearOptions, COURSES, intakeOptions, normalizePassportStatus, PASSPORT_STATUSES, type PassportStatusKey } from "@/lib/schemas/student";
import { ACCEPT_ATTR, formatBytes, safeFileName, uploadToBucket, validateFile } from "@/lib/uploads";
import { Button } from "@/components/ui/button";
import { CurrencyDisplay, formatCurrency } from "@/components/ui/currency-display";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { Modal } from "@/components/ui/modal";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { StatusBadge } from "@/components/ui/status-badge";
import { useFileDrop } from "@/components/ui/use-file-drop";
import { cn, dayKey, formatDate, formatTime, isoToIndian } from "@/lib/utils";
import { INTERVIEW_KIND_LABEL } from "@/components/dashboard/shared";
import { FormCard, LocationFields, MinorBadge, NeetToggle, ParentContactFields } from "@/components/students/student-fields";
import { PAYMENT_METHODS, useCockpit } from "./context";
import { ForexCalcButton } from "@/components/forex/in-place-forex-modal";
import { MoneyInput } from "./payment-fields";
import { emitCrmChange } from "@/lib/crm-sync-bus";
import { PAYMENT_TABLES } from "@/lib/realtime-sync";

const Spinner = () => <LoaderCircle className="animate-spin" />;

// ---------------------------------------------------------------- Delete student permanently (025)
const DELETE_SCOPE = ["Student profile and enrollment snapshot", "Stages, tasks and documents", "Every uploaded file in storage",
  "Payments, receipts, invoices and refunds", "Activity and payment audit history"];

/** Any authenticated user (026). Typing the TRV code unlocks the red button. */
export function DeleteStudentModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { data } = useCockpit();
  const { student: s, overview: o, countryCode } = data;
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const matches = typed.trim().toUpperCase() === s.student_code.toUpperCase();
  const rosterHref = countryCode ? `/students?country=${countryCode.toLowerCase()}&university=${o.university_code.toLowerCase()}` : "/students";
  const close = () => {
    if (pending) return;
    setTyped("");
    setError(null);
    onClose();
  };
  const confirm = () =>
    start(async () => {
      if (!matches) return;
      setError(null);
      const res = await deleteStudentAction(s.id);
      if (!res.ok) return void setError(res.error.message);
      toast.success(`${o.full_name} deleted permanently`, {
        description: `${s.student_code} · ${res.data.files} file${res.data.files === 1 ? "" : "s"} removed${res.data.failed ? ` · ${res.data.failed} could not be purged from storage` : ""}`,
      });
      router.replace(rosterHref);
    });

  return (
    <Modal
      open={open}
      onClose={close}
      size="sm"
      title="Delete student permanently"
      description="This action is permanent and irreversible."
      footer={<>
        <Button variant="secondary" size="sm" onClick={close} disabled={pending}>Cancel</Button>
        <Button variant="danger" size="sm" onClick={confirm} disabled={!matches || pending}>{pending ? <Spinner /> : <Trash2 />} Delete Permanently</Button>
      </>}
    >
      <div className="space-y-4">
        <div className="flex gap-3 rounded-xl bg-rose-50 p-3.5 ring-1 ring-rose-100">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-rose-600" />
          <div className="min-w-0 text-[12.5px] leading-[18px] text-rose-800">
            <p><span className="font-semibold">{o.full_name}</span> <span className="figure">({s.student_code})</span> and everything linked to them will be erased. This cannot be undone or restored.</p>
            <ul className="mt-2 list-disc space-y-0.5 pl-4 text-rose-700">
              {DELETE_SCOPE.map((line) => <li key={line}>{line}</li>)}
            </ul>
          </div>
        </div>
        <Field label={`Type ${s.student_code} to confirm`} htmlFor="delete-confirm" error={error ?? undefined}>
          <Input id="delete-confirm" value={typed} autoComplete="off" spellCheck={false} placeholder={s.student_code} className="figure"
            onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && matches) confirm(); }} />
        </Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Edit student (021 bento modal)
const editPill = "inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-[13px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 max-sm:h-11 max-sm:flex-1 max-sm:rounded-lg max-sm:text-[14px] max-sm:shadow-none [&_svg]:size-4";
const formatAadhaar = (v: string) => v.replace(/\D/g, "").slice(0, 12).replace(/(\d{4})(?=\d)/g, "$1 ");

export function EditStudentDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useCockpit();
  const s = data.student;
  const init = () => ({
    fullName: [s.first_name, s.last_name].filter(Boolean).join(" "),
    gender: s.gender ?? "",
    dateOfBirth: s.date_of_birth ?? "",
    phone: s.phone ?? "",
    // Alternative Number replaces the Guardian field; older records fall back to the legacy guardian phone.
    alternatePhone: s.alternate_phone ?? s.guardian_phone ?? "",
    fatherName: s.father_name ?? "",
    fatherPhone: s.father_phone ?? "",
    motherName: s.mother_name ?? "",
    motherPhone: s.mother_phone ?? "",
    email: s.email ?? "",
    nationality: s.nationality,
    residentialCountry: s.residential_country ?? (s.state ? "India" : ""),
    residentialState: s.residential_state ?? s.state ?? "",
    residentialCity: s.residential_city ?? s.city ?? "",
    passportNumber: s.passport_number ?? "",
    passportStatus: normalizePassportStatus(s.passport_status) ?? "",
    aadhaarNumber: s.aadhaar_number ? formatAadhaar(s.aadhaar_number) : "",
    fatherPassportNo: s.father_passport_no ?? "",
    motherPassportNo: s.mother_passport_no ?? "",
    neetQualification: s.neet_qualification ?? "MD",
    course: s.course ?? "",
    academicYear: s.academic_year ?? "",
    intake: s.intake ?? "",
  });
  const [form, setForm] = useState(init);
  const [minorOverride, setMinorOverride] = useState(s.is_minor_override);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const original = init();
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const submit = () =>
    start(async () => {
      const changed = (Object.keys(form) as (keyof typeof form)[]).filter((k) => form[k] !== original[k]);
      const overrideChanged = minorOverride !== s.is_minor_override;
      const changeCount = changed.length + Number(overrideChanged);
      if (!changeCount) return onClose();
      const required = new Set(["fullName", "phone", "nationality", "neetQualification", "course", "academicYear", "intake", "dateOfBirth", "gender"]);
      const patch: Record<string, string | null> = {};
      for (const k of changed) patch[k] = form[k].trim() === "" && !required.has(k) ? null : form[k];
      const res = await updateStudentAction({ studentId: s.id, ...patch, minorOverride: overrideChanged ? minorOverride : undefined });
      if (res.ok) {
        toast.success("Student updated", { description: `${changeCount} field${changeCount > 1 ? "s" : ""} changed · audited` });
        setErrors({});
        onClose();
      } else {
        setErrors(Object.fromEntries(Object.entries(res.error.fieldErrors ?? {}).map(([k, v]) => [k, v[0]])));
        toast.error(res.error.message);
      }
    });

  const text = (k: keyof typeof form, label: string, props: Record<string, unknown> = {}) => (
    <Field label={label} htmlFor={`edit-${k}`} error={errors[k]}>
      <Input id={`edit-${k}`} value={form[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={Boolean(errors[k]) || undefined} {...props} />
    </Field>
  );
  const courses = [...new Set([form.course, ...COURSES].filter(Boolean))];

  return (
    <Modal open={open} onClose={() => !pending && onClose()} size="lg" className="rounded-2xl border-0" bodyClassName="bg-canvas px-6 py-5 max-sm:bg-white max-sm:px-4 max-sm:py-4"
      title="Edit student" description="Changes are written to the activity log."
      footer={
        <>
          <button type="button" onClick={onClose} disabled={pending} className={cn(editPill, "bg-white text-ink-2 ring-1 ring-slate-900/[0.08] hover:bg-slate-50 hover:text-ink")}>Cancel</button>
          <button type="button" onClick={submit} disabled={pending} className={cn(editPill, "bg-blue-600 text-white shadow-[0_4px_14px_rgba(37,99,235,0.3)] hover:bg-blue-700")}>
            {pending ? <Spinner /> : null} Save changes
          </button>
        </>
      }>
      {/* Phones: the sheet is the surface, so each group is a plain section. */}
      <div className="space-y-5 max-sm:space-y-0 max-sm:divide-y max-sm:divide-slate-100 max-sm:[&>section]:rounded-none max-sm:[&>section]:px-0 max-sm:[&>section]:py-5 max-sm:[&>section]:shadow-none max-sm:[&>section]:ring-0 max-sm:[&>section:first-child]:pt-0">
        <FormCard icon={<GraduationCap />} tone="blue" title="Academic & Qualification">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Course" htmlFor="edit-course" error={errors.course}>
              <Select id="edit-course" value={form.course} onChange={(e) => set("course", e.target.value)}>
                {!form.course ? <option value="">—</option> : null}
                {courses.map((c) => <option key={c}>{c}</option>)}
              </Select>
            </Field>
            <Field label="Academic year" htmlFor="edit-ay">
              <Select id="edit-ay" value={form.academicYear} onChange={(e) => set("academicYear", e.target.value)}>
                {[...new Set([form.academicYear, ...academicYearOptions(data.today)].filter(Boolean))].map((y) => <option key={y}>{y}</option>)}
              </Select>
            </Field>
            <Field label="Intake" htmlFor="edit-intake">
              <Select id="edit-intake" value={form.intake} onChange={(e) => set("intake", e.target.value)}>
                {[...new Set([form.intake, ...intakeOptions(data.today)].filter(Boolean))].map((y) => <option key={y}>{y}</option>)}
              </Select>
            </Field>
          </div>
          <NeetToggle value={form.neetQualification} onChange={(v) => set("neetQualification", v)} />
        </FormCard>

        <FormCard icon={<UserRound />} tone="violet" title="Identity & Residential Location">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            {text("fullName", "Full name")}
            {text("nationality", "Nationality")}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Gender" htmlFor="edit-gender">
              <Select id="edit-gender" value={form.gender} onChange={(e) => set("gender", e.target.value)}>
                <option value="">—</option>
                <option value="female">Female</option>
                <option value="male">Male</option>
                <option value="other">Other</option>
              </Select>
            </Field>
            <Field label="Date of birth" htmlFor="edit-dateOfBirth" error={errors.dateOfBirth}
              aside={<MinorBadge dob={form.dateOfBirth} today={data.today} override={minorOverride} />}
              hint={<label className="inline-flex items-center gap-2 font-medium text-ink-2">
                <input type="checkbox" checked={minorOverride} onChange={(e) => setMinorOverride(e.target.checked)} className="accent-blue-600" /> Mark as Minor
              </label>}>
              <IndianDateInput id="edit-dateOfBirth" max={data.today} value={form.dateOfBirth} onChange={(v) => set("dateOfBirth", v)} invalid={Boolean(errors.dateOfBirth)} />
            </Field>
          </div>
          <div className="border-t border-slate-100 pt-4">
            <LocationFields idPrefix="edit-res"
              value={{ country: form.residentialCountry, state: form.residentialState, city: form.residentialCity }}
              errors={{ country: errors.residentialCountry, state: errors.residentialState, city: errors.residentialCity }}
              onChange={(r) => setForm((f) => ({ ...f, residentialCountry: r.country, residentialState: r.state, residentialCity: r.city }))} />
          </div>
        </FormCard>

        <FormCard icon={<Phone />} tone="amber" title="Contact Details">
          <div className="grid gap-4 sm:grid-cols-2">
            {text("phone", "Mobile number", { type: "tel", className: "figure" })}
            {text("email", "Email", { type: "email" })}
          </div>
          <div className="border-t border-slate-100 pt-4">
            <p className="mb-3 text-[12px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[13.5px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-2">Parents&apos; contact &amp; alternative number</p>
            <ParentContactFields idPrefix="edit" value={form} errors={errors} onChange={(k, v) => set(k, v)} />
          </div>
        </FormCard>

        <FormCard icon={<IdCard />} tone="emerald" title="Identity Documents">
          <div className="grid gap-4 sm:grid-cols-3">
            {text("passportNumber", "Passport no.", { className: "figure uppercase" })}
            <Field label="Passport status" htmlFor="edit-pstatus">
              <Select id="edit-pstatus" value={form.passportStatus} onChange={(e) => set("passportStatus", e.target.value)}>
                <option value="" disabled>Select passport status</option>
                {(Object.keys(PASSPORT_STATUSES) as PassportStatusKey[]).map((k) => <option key={k} value={k}>{PASSPORT_STATUSES[k]}</option>)}
              </Select>
            </Field>
            <Field label="Aadhaar number" htmlFor="edit-aadhaarNumber" error={errors.aadhaarNumber}>
              <Input id="edit-aadhaarNumber" inputMode="numeric" value={form.aadhaarNumber} onChange={(e) => set("aadhaarNumber", formatAadhaar(e.target.value))} className="figure" />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {text("fatherPassportNo", "Father's passport", { className: "figure uppercase" })}
            {text("motherPassportNo", "Mother's passport", { className: "figure uppercase" })}
          </div>
        </FormCard>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Reassign / partner / status
export function ReassignModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useCockpit();
  const executives = data.staff.filter((p) => p.isActive);
  const [id, setId] = useState(data.student.assigned_executive_id ?? "");
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const res = await updateStudentAction({ studentId: data.student.id, assignedExecutiveId: id || null });
      if (res.ok) {
        toast.success("Executive reassigned");
        onClose();
      } else toast.error(res.error.message);
    });
  return (
    <Modal open={open} onClose={onClose} size="sm" title="Reassign executive" footer={<><Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button><Button size="sm" onClick={save} disabled={pending}>{pending ? <Spinner /> : null} Reassign</Button></>}>
      <Field label="Processing executive" htmlFor="reassign">
        <Select id="reassign" value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">Unassigned</option>
          {executives.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </Field>
    </Modal>
  );
}

export function PartnerModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useCockpit();
  const [value, setValue] = useState(data.student.external_partner_id ?? "");
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const res = await updateStudentAction({ studentId: data.student.id, externalPartnerId: value.trim() || null });
      if (res.ok) {
        toast.success(value.trim() ? "Partner ID linked" : "Partner ID removed");
        onClose();
      } else toast.error(res.error.message);
    });
  return (
    <Modal open={open} onClose={onClose} size="sm" title="Link partner ID" description="Used to sync with the partner CRM in a later phase." footer={<><Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button><Button size="sm" onClick={save} disabled={pending}>{pending ? <Spinner /> : null} Save</Button></>}>
      <Field label="Partner STU ID" htmlFor="partner">
        <Input id="partner" value={value} onChange={(e) => setValue(e.target.value)} placeholder="STU-10293" className="figure" />
      </Field>
    </Modal>
  );
}

export function StatusModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useCockpit();
  const target = data.student.status === "active" ? "on_hold" : "active";
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const res = await setStudentStatusAction({ studentId: data.student.id, status: target, note });
      if (res.ok) {
        toast.success(target === "active" ? "Student reactivated" : "Student put on hold");
        setNote("");
        onClose();
      } else toast.error(res.error.message);
    });
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={target === "active" ? "Reactivate student" : "Put student on hold"}
      description={target === "active" ? "Workflow actions resume immediately." : "All workflow actions freeze until reactivated."}
      footer={<><Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button><Button size="sm" variant={target === "active" ? "primary" : "danger"} onClick={save} disabled={pending || note.trim().length < 5}>{pending ? <Spinner /> : null} Confirm</Button></>}
    >
      <Field label="Reason" htmlFor="status-reason" required hint="Min 5 characters · recorded in the activity log">
        <Textarea id="status-reason" value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- Log payment
export function LogPaymentDrawer({ fee, onClose }: { fee: StudentFeeRow | null; onClose: () => void }) {
  const { data } = useCockpit();
  const pendingSum = fee ? data.transactions.filter(t => t.student_fee_id === fee.id && t.status === "pending_verification")
    .reduce((sum, t) => sum + Number(t.amount), 0) : 0;
  return <PaymentEntryDrawer fee={fee} open={fee !== null} today={data.today} pendingSum={pendingSum} onClose={onClose} />;
}

export function PaymentEntryDrawer({ fee, open, today, pendingSum, onClose, picker, onLogged }: {
  fee: Pick<StudentFeeRow, "id" | "student_id" | "name" | "amount" | "amount_paid" | "currency" | "is_gate"> | null;
  open: boolean;
  today: string;
  pendingSum: number;
  onClose: () => void;
  picker?: React.ReactNode;
  onLogged?: () => void;
}) {
  const outstanding = fee ? Math.max(0, Math.round(Number(fee.amount) * 100) - Math.round(Number(fee.amount_paid) * 100) - Math.round(pendingSum * 100)) / 100 : 0;
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("upi");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(today);
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const feeId = fee?.id;
  const close = useCallback(() => { if (!pending) onClose(); }, [pending, onClose]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the form whenever a different fee is opened
    setAmount(outstanding ? String(outstanding) : "");
    setFile(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on fee change
  }, [feeId]);

  const pick = (f: File | undefined) => {
    if (!f) return;
    const invalid = validateFile(f, "payment-receipts");
    if (invalid) return setError(invalid);
    setError(null);
    setFile(f);
  };
  const drop = useFileDrop((files) => pick(files[0]), { disabled: pending });

  const submit = () =>
    start(async () => {
      if (!fee) return;
      const value = Number(amount);
      if (!(value > 0)) return setError("Enter an amount greater than zero.");
      if (value > outstanding) return setError(`Amount exceeds the outstanding ${formatCurrency(outstanding, fee.currency)}.`);
      if (!/^\d+(?:\.\d{1,2})?$/.test(amount)) return setError("Use up to two decimal places.");
      if (!paidOn || paidOn > today) return setError("Enter a payment date on or before today.");
      if (!file) return setError("Attach the payment receipt.");
      setError(null);
      try {
        setStage("Uploading receipt…");
        const path = `${fee.student_id}/${fee.id}/${crypto.randomUUID()}-${safeFileName(file.name)}`;
        const up = await uploadToBucket("payment-receipts", path, file);
        if (!up.ok) return setError(up.message);

        setStage("Logging payment…");
        const res = await logPaymentAction({ studentFeeId: fee.id, amount: value, paymentMethod: method, paidOn, receiptPath: path, referenceNumber: reference || null, notes: notes || null });
        if (!res.ok) return setError(res.error.message);
        emitCrmChange({ studentId: fee.student_id, tables: PAYMENT_TABLES, refreshed: true });
        toast.success("Payment logged", { description: `${formatCurrency(value, fee.currency)} · ${fee.name} · awaiting verification` });
        setReference("");
        setNotes("");
        onClose();
        onLogged?.();
      } catch {
        setError("The payment could not be confirmed. Refresh before retrying.");
      } finally {
        setStage(null);
      }
    });

  return (
    <SlideOverDrawer
      open={open}
      onClose={close}
      width="form"
      title={fee ? `Log payment · ${fee.name}` : "Log payment"}
      description="Partial payments are supported. Only verified amounts count toward the fee."
      footer={
        <div className="flex w-full items-center gap-3">
          <p className="min-w-0 flex-1 break-words text-[12px]">{error ? <span className="text-rose-600">{error}</span> : <span className="text-ink-3">{stage ?? "Receipt is stored privately (payment-receipts)."}</span>}</p>
          <Button variant="secondary" size="sm" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button size="sm" onClick={submit} disabled={pending || !fee}>
            {pending ? <Spinner /> : null} Log payment
          </Button>
        </div>
      }
    >
      {picker && <fieldset disabled={pending}>{picker}</fieldset>}
      {fee ? (
        <div className="space-y-4">
          <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-line bg-line-soft">
            {[
              ["Fee total", Number(fee.amount)],
              ["Verified", Number(fee.amount_paid)],
              ["Outstanding", outstanding],
            ].map(([label, value]) => (
              <div key={label as string} className="min-w-0 bg-surface px-2.5 py-2.5 sm:px-3">
                <dt className="micro-label">{label}</dt>
                <dd>
                  <CurrencyDisplay amount={value as number} currency={fee.currency} className="text-[13px] font-semibold text-ink min-[400px]:text-[15px]" />
                </dd>
              </div>
            ))}
          </dl>
          {pendingSum > 0 ? (
            <p className="text-[12px] text-amber-700">
              <CurrencyDisplay amount={pendingSum} currency={fee.currency} /> already logged and awaiting verification.
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={`Amount (${fee.currency})`} htmlFor="pay-amount" required
              aside={<ForexCalcButton amount={fee.currency === "USD" ? amount : undefined} applyUsd={fee.currency === "USD"}
                onApply={(r) => { const next = fee.currency === "USD" ? r.usd : fee.currency === "INR" ? r.inr : null; if (next !== null) setAmount(String(next)); }} />}>
              <MoneyInput id="pay-amount" currency={fee.currency} value={amount} onChange={setAmount} />
            </Field>
            <Field label="Paid on" htmlFor="pay-date" required>
              <IndianDateInput id="pay-date" max={today} value={paidOn} onChange={setPaidOn} />
            </Field>
          </div>
          <div className="space-y-1.5">
            <p className="text-[12.5px] font-medium text-ink">Payment method</p>
            <SegmentedControl fullWidth size="sm" value={method} onChange={setMethod} items={PAYMENT_METHODS.slice(0, 5).map((m) => ({ value: m.value, label: m.label }))} />
          </div>
          <Field label="Reference / UTR no." htmlFor="pay-ref">
            <Input id="pay-ref" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. 448812300771" className="figure" />
          </Field>
          <div className="space-y-1.5">
            <p className="text-[12.5px] font-medium text-ink">
              Receipt<span className="ml-0.5 text-crimson">*</span>
            </p>
            <button
              type="button"
              onClick={() => input.current?.click()}
              {...drop.handlers}
              className={cn("flex w-full flex-col items-center gap-1 rounded-lg border border-dashed px-4 py-5 text-center transition-colors", drop.active ? "border-accent bg-accent-tint" : "border-line-strong hover:bg-hover")}
            >
              {file ? (
                <>
                  <Paperclip className="size-5 text-accent" />
                  <span className="break-all text-[13px] font-medium text-ink">{file.name}</span>
                  <span className="text-[12px] text-ink-3">{formatBytes(file.size)} · click to replace</span>
                </>
              ) : (
                <>
                  <FileUp className="size-5 text-ink-4" />
                  <span className="text-[13px] font-medium text-ink-2">Drop receipt or click to browse</span>
                  <span className="text-[12px] text-ink-3">PDF, JPEG, PNG or WebP · max 10 MB</span>
                </>
              )}
            </button>
            <input ref={input} type="file" accept={ACCEPT_ATTR} className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
          </div>
          <Field label="Notes" htmlFor="pay-notes">
            <Textarea id="pay-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
      ) : null}
    </SlideOverDrawer>
  );
}

// ---------------------------------------------------------------- Interview outcome / reschedule
export function InterviewManageModal({ interview, onClose }: { interview: StudentInterviewRow | null; onClose: () => void }) {
  const { data } = useCockpit();
  const [action, setAction] = useState<"completed" | "rescheduled" | "no_show" | "cancelled">("completed");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(data.today);
  const [time, setTime] = useState("11:00");
  const [pending, start] = useTransition();
  const editable = interview?.status === "scheduled";

  useEffect(() => {
    if (!interview) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- prefill reschedule fields per interview
    setDate(dayKey(interview.scheduled_at));
    setTime(new Date(interview.scheduled_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }));
  }, [interview]);

  const save = () =>
    start(async () => {
      if (!interview) return;
      const res =
        action === "rescheduled"
          ? await rescheduleInterviewAction({ interviewId: interview.id, scheduledAt: `${date}T${time}:00+05:30`, note })
          : await updateInterviewStatusAction({ interviewId: interview.id, status: action, note });
      if (res.ok) {
        toast.success(action === "rescheduled" ? `Rescheduled to ${isoToIndian(date) ?? date} ${time} IST` : `Marked ${action.replace("_", " ")}`);
        setNote("");
        onClose();
      } else toast.error(res.error.message);
    });

  return (
    <Modal
      open={interview !== null}
      onClose={onClose}
      size="md"
      title={interview ? INTERVIEW_KIND_LABEL[interview.kind] : "Interview"}
      description={interview ? `${formatDate(interview.scheduled_at)} · ${formatTime(interview.scheduled_at)} IST` : undefined}
      footer={
        editable ? (
          <Button size="sm" onClick={save} disabled={pending || ((action === "no_show" || action === "cancelled") && note.trim().length < 3)}>
            {pending ? <Spinner /> : null} Save
          </Button>
        ) : undefined
      }
    >
      {interview ? (
        <div className="space-y-4">
          <StatusBadge status={interview.status} />
          {interview.notes ? <p className="text-[13px] text-ink-2">{interview.notes}</p> : null}
          {editable ? (
            <>
              <SegmentedControl
                fullWidth
                size="sm"
                value={action}
                onChange={setAction}
                items={[
                  { value: "completed", label: "Completed" },
                  { value: "rescheduled", label: "Rescheduled" },
                  { value: "no_show", label: "No Show" },
                  { value: "cancelled", label: "Cancelled" },
                ]}
              />
              {action === "rescheduled" ? (
                <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
                  <Field label="New date" htmlFor="rs-date">
                    <IndianDateInput id="rs-date" min={data.today} value={date} onChange={setDate} />
                  </Field>
                  <Field label="Time (IST)" htmlFor="rs-time">
                    <Input id="rs-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                  </Field>
                </div>
              ) : null}
              <Field label="Note" htmlFor="iv-note" required={action === "no_show" || action === "cancelled"}>
                <Textarea id="iv-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={action === "completed" ? "Optional outcome summary" : "Reason"} />
              </Field>
            </>
          ) : interview.outcome_note ? (
            <p className="text-[13px] text-ink-2">Outcome: {interview.outcome_note}</p>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
