"use client";

import { activationMessage } from "@/lib/activation-copy";

import { useState, useTransition, type ReactNode } from "react";
import { Activity, Check, History, Link2, LoaderCircle, NotebookPen, Settings2, Trash2, Undo2, UserCog } from "lucide-react";
import { toast } from "sonner";
import type { ActivityLogRow, AppRole, Json } from "@/types/database";
import { setStudentStatusAction, updateStudentAction } from "@/app/actions/workflow";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, Input, Textarea } from "@/components/ui/form";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusBadge } from "@/components/ui/status-badge";
import { cn, formatDate, formatDateTime, formatTime, humanize, initials, ROLE_LABELS } from "@/lib/utils";
import { relativeTime, useCockpit } from "./context";
import { BentoCard } from "./primitives";
import { AffidavitGeneratorSection } from "./affidavit-generator-section";

// ---------------------------------------------------------------- Activity
function describe(a: ActivityLogRow): string {
  const d = (a.details ?? {}) as Record<string, Json>;
  const str = (k: string) => (typeof d[k] === "string" || typeof d[k] === "number" ? String(d[k]) : "");
  switch (a.action) {
    case "student.created": return `Student created (${str("student_code")}) · ${str("steps")} steps, ${str("fees")} fees snapshotted`;
    case "gate0.cleared": return "Enrollment activated — Admission Fee verified";
    case "stage.unlocked": return `Stage ${str("stage_number")} · ${str("stage_name")} unlocked (${str("documents_unlocked")} documents)`;
    case "stage.completed": return `Stage ${str("stage_number")} · ${str("stage_name")} completed`;
    case "step.completed": return `${str("name")} completed`;
    case "step.not_applicable": return `${str("name")} marked N/A${str("note") ? ` — ${str("note")}` : ""}`;
    case "fee.unlocked": return `${str("name")} unlocked`;
    case "fee.paid": return `${str("name")} fully paid`;
    case "payment.logged": return `${str("fee_name") || str("fee_code")} payment ${d.auto_confirm === true ? "logged and confirmed" : "logged"}`;
    case "payment.verified": return `${str("fee_code")} payment verified`;
    case "payment.rejected": return `${str("fee_code")} payment rejected — ${str("reason")}`;
    case "dms.uploaded": return `${str("title")} · Uploaded ${str("file")}`;
    case "student.test_schedule_updated": return `Test Schedule ${humanize(str("from"))} → ${humanize(str("to"))}${str("at_to") ? ` · ${formatDateTime(str("at_to"))} IST` : str("at_from") ? " · date & time cleared" : ""}`;
    case "fee.terms_updated": return `${str("name")} terms: ${humanize(str("payment_type"))} · discount ₹${str("discount_inr")}${str("note") ? ` — ${str("note")}` : ""}`;
    case "fee.amount_revised": return `${str("name")} fee revised · ${str("currency")} ${str("previous_amount")} → ${str("revised_amount")}${str("reason") ? ` — ${str("reason")}` : ""}`;
    case "fee.dues_cleared": return `${str("name")} dues cleared${str("note") ? ` — ${str("note")}` : ""}`;
    case "invoice.issued": return `Invoice v${str("version")} issued · ₹${str("remaining_inr")} remaining`;
    case "dms.replaced": return `${str("title")} · Replaced with ${str("file")}`;
    case "dms.status_updated": return `${str("title")} · ${humanize(str("from"))} → ${humanize(str("to"))}`;
    case "document.uploaded": return `${str("name")} uploaded (v${str("version")})`;
    case "document.approved": return `${str("name")} approved`;
    case "document.rejected": return `${str("name")} rejected — ${str("reason")}`;
    case "document.start_review": return `${str("name")} moved to review`;
    case "document.requested": return `Additional document requested: ${str("name")}`;
    case "student.refunded": return `Refunded ${d.refund_amount} ${str("currency")} · ${str("reason")}`;
    case "student.restored": return `Restored to active · ${str("restore_reason")}`;
    case "student.updated": return `Profile updated (${Array.isArray(d.fields) ? (d.fields as string[]).map((f) => humanize(f).toLowerCase()).join(", ") : "fields"})`;
    case "student.reassigned": return `Reassigned to ${str("to_name") || "another executive"}`;
    case "student.partner_linked": return `Partner ID ${str("to") ? `linked: ${str("to")}` : "removed"}`;
    case "student.status_changed": return `Status ${str("from").replace("_", " ")} → ${str("to").replace("_", " ")} — ${str("note")}`;
    case "travel.ticket_uploaded": return `Flight ticket ${d.replaced === true ? "replaced with" : "uploaded"} ${str("file")}`;
    case "travel.ticket_scanned": return d.status === "extracted" ? `Flight ticket read by OCR (${str("fields")} fields)` : d.status === "manual" ? "Flight ticket saved for manual entry (OCR unavailable)" : "Flight ticket OCR failed — details to be entered manually";
    case "travel.ticket_updated": return `Flight details edited (${Array.isArray(d.fields) ? (d.fields as string[]).map((f) => humanize(f).toLowerCase()).join(", ") : "fields"})`;
    case "travel.ticket_removed": return `Removed current flight ticket${str("file") ? ` (${str("file")})` : ""}`;
    case "visa.document_uploaded": return `Visa ${d.replaced === true ? "replaced with" : "uploaded"} ${str("file")}`;
    case "visa.document_scanned": return d.status === "extracted" ? `Visa read by OCR (${str("fields")} fields)` : d.status === "manual" ? "Visa saved for manual entry (OCR unavailable)" : "Visa OCR failed — details to be entered manually";
    case "visa.document_updated": return `Visa details edited (${Array.isArray(d.fields) ? (d.fields as string[]).map((f) => humanize(f).toLowerCase()).join(", ") : "fields"})`;
    case "visa.document_removed": return `Removed current visa record${str("file") ? ` (${str("file")})` : ""}`;
    case "neet.scorecard_uploaded": return `NEET scorecard uploaded ${str("file")}`;
    case "neet.scorecard_replaced": return `NEET scorecard replaced with ${str("file")}${str("previous_file") ? ` (was ${str("previous_file")})` : ""}`;
    case "neet.record_updated": return `NEET details edited (${Array.isArray(d.fields) ? (d.fields as string[]).map((f) => humanize(f).toLowerCase()).join(", ") : "fields"})`;
    case "neet.credentials_created":
    case "neet.credentials_updated": return `NEET credentials ${a.action.endsWith("created") ? "saved" : "updated"} (${Array.isArray(d.fields) ? (d.fields as string[]).map((f) => humanize(f).toLowerCase()).join(", ") : "fields"})`;
    case "courier.shipment_created": return `Courier logged: ${str("courier")} ${str("tracking_number")}${Array.isArray(d.documents) ? ` (${(d.documents as string[]).join(", ")})` : ""}`;
    case "courier.status_changed": return `Courier ${str("tracking_number")}: ${humanize(str("from"))} → ${humanize(str("to"))} (live tracking)`;
    case "courier.manual_update": return `Courier ${str("tracking_number")}: ${humanize(str("to"))} — ${str("title")} (manual update)`;
    case "affidavit.generated": return `${str("name") || "Affidavit"} generated (v${str("version") || "1"})${d.pdf_status === "ready" ? " — DOCX + PDF" : " — DOCX only"}`;
    case "name_diversion.saved":
    case "affidavit_profile.saved": return `${humanize(str("person")) || "Person"} details saved for affidavits (${Array.isArray(d.fields) ? (d.fields as string[]).map((f) => humanize(f).toLowerCase()).join(", ") : "fields"})`;
    case "guardrail.blocked": return `Blocked: ${activationMessage(str("message"))}`;
    default: return humanize(a.action.replace(".", " "));
  }
}

const AVATAR_TONE: Record<AppRole | "system", string> = {
  super_admin: "bg-blue-100 text-blue-700",
  processing_manager: "bg-indigo-100 text-indigo-700",
  processing_executive: "bg-sky-100 text-sky-700",
  accounts_finance: "bg-amber-100 text-amber-800",
  payment_department: "bg-amber-100 text-amber-800",
  visa_department: "bg-violet-100 text-violet-700",
  system: "bg-slate-100 text-slate-500",
};

export function ActivityTab() {
  const { data, staffName } = useCockpit();
  if (!data.activity.length)
    return (
      <BentoCard>
        <EmptyState compact icon={<History />} title="No activity yet" description="Workflow, payment, visa and document events appear here." />
      </BentoCard>
    );
  // Group consecutive entries by IST calendar day (the log is newest-first).
  const today = formatDate(data.generatedAt);
  const days: { day: string; rows: ActivityLogRow[] }[] = [];
  for (const a of data.activity) {
    const day = formatDate(a.created_at);
    const last = days.at(-1);
    if (last && last.day === day) last.rows.push(a);
    else days.push({ day, rows: [a] });
  }
  return (
    <BentoCard className="overflow-hidden">
      <header className="flex items-center gap-3 px-4 pb-2 pt-4 sm:px-5 sm:pt-5">
        <span className="max-sm:hidden grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-100 text-emerald-600 [&_svg]:size-5"><History /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold text-ink">Activity</h2>
          <p className="text-[12.5px] text-ink-3">Newest first · times in IST</p>
        </div>
        <span className="tabular rounded-full bg-emerald-50 px-2.5 py-0.5 text-[12px] font-semibold text-emerald-700">{data.activity.length}</span>
      </header>
      <div className="pb-3">
        {days.map(({ day, rows }) => (
          <section key={day} aria-label={day}>
            <h3 className="px-4 pb-1 pt-4 text-[11px] sm:px-5 font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[13px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3">
              {day === today ? "Today" : <span className="tabular">{day}</span>}
            </h3>
            <ol>
              {rows.map((a) => {
                const actor = staffName(a.actor_id) ?? "System";
                const tone = AVATAR_TONE[a.actor_role ?? (a.actor_id ? "processing_executive" : "system")];
                return (
                  <li key={a.id} className="flex items-start gap-3 px-4 py-2.5 max-sm:py-3 sm:px-5 transition-colors duration-150 hover:bg-slate-50/60">
                    <span aria-hidden className={cn("grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold", tone)}>{initials(actor)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-[13px] leading-5 text-ink max-sm:text-[14px] max-sm:[overflow-wrap:anywhere]">{describe(a)}</p>
                      <p className="mt-0.5 text-[12px] text-ink-3 max-sm:text-[12.5px]">
                        <span className="tabular sm:hidden">{formatTime(a.created_at)} · </span>
                        <span className="font-medium text-ink-2">{actor}</span>
                        {a.actor_role ? <> · {ROLE_LABELS[a.actor_role]}</> : null}
                      </p>
                    </div>
                    <time dateTime={a.created_at} title={`${formatDateTime(a.created_at)} IST · ${relativeTime(a.created_at, data.generatedAt)}`}
                      className="tabular shrink-0 pt-0.5 text-[12px] text-ink-4 max-sm:hidden">{formatTime(a.created_at)}</time>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </BentoCard>
  );
}

// ---------------------------------------------------------------- Settings
function ConfigRow({ icon, title, description, aside, children }: { icon: ReactNode; title: string; description: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="@container">
      <div className="grid gap-4 px-4 py-4 max-sm:gap-3 sm:px-5 sm:py-5 @[40rem]:grid-cols-[15rem_minmax(0,1fr)] @[40rem]:gap-8">
        <div className="flex min-w-0 items-start gap-3">
          <span className="max-sm:hidden grid size-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 [&_svg]:size-4">{icon}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><h3 className="text-[13.5px] font-semibold text-ink max-sm:text-[14.5px]">{title}</h3>{aside}</div>
            <p className="mt-0.5 text-[12px] leading-[18px] text-ink-3 max-sm:text-[12.5px]">{description}</p>
          </div>
        </div>
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}

export function SettingsTab() {
  const { data, actions, staffName } = useCockpit();
  const s = data.student;
  const [status, setStatus] = useState<"active" | "on_hold" | "withdrawn">(s.status === "completed" || s.status === "refunded" ? "active" : s.status);
  const [note, setNote] = useState("");
  const [partner, setPartner] = useState(s.external_partner_id ?? "");
  const [notes, setNotes] = useState(s.notes ?? "");
  const [pending, start] = useTransition();

  const applyStatus = () =>
    start(async () => {
      const res = await setStudentStatusAction({ studentId: s.id, status, note });
      if (res.ok) {
        toast.success(`Status set to ${humanize(status)}`);
        setNote("");
      } else toast.error(res.error.message);
    });
  const save = (patch: { externalPartnerId?: string | null; notes?: string | null }, label: string) =>
    start(async () => {
      const res = await updateStudentAction({ studentId: s.id, ...patch });
      if (res.ok) toast.success(label);
      else toast.error(res.error.message);
    });

  return (
    <div className="space-y-5">
      <BentoCard className="overflow-hidden">
        <header className="flex items-center gap-3 px-4 pb-1 pt-4 sm:px-5 sm:pt-5">
          <span className="max-sm:hidden grid size-10 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-600 [&_svg]:size-5"><Settings2 /></span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-ink">Student Configuration</h2>
            <p className="text-[12.5px] text-ink-3">Status, ownership, partner link and notes · every change is logged to Activity</p>
          </div>
        </header>
        <div className="divide-y divide-slate-100">
          <ConfigRow icon={<Activity />} title="Student status" aside={<StatusBadge status={s.status} size="xs" />}
            description="On hold or withdrawn freezes all workflow actions.">
            {s.status === "refunded" ? (
              <p className="text-[13px] text-ink-3">Use Restore to Active in the refund summary above.</p>
            ) : s.status === "completed" ? (
              <p className="text-[13px] text-ink-2">This student’s enrollment record is marked completed.</p>
            ) : (
              <div className="space-y-3">
                <SegmentedControl size="sm" value={status} onChange={setStatus} ariaLabel="Status"
                  items={[{ value: "active", label: "Active" }, { value: "on_hold", label: "On Hold" }, { value: "withdrawn", label: "Withdrawn" }]} />
                <Field label="Reason" htmlFor="status-note" required hint="Minimum 5 characters.">
                  <Textarea id="status-note" value={note} onChange={(e) => setNote(e.target.value)} className="min-h-16" placeholder="e.g. Family requested a pause until March" />
                </Field>
                <Button size="sm" onClick={applyStatus} disabled={pending || status === s.status || note.trim().length < 5}>
                  {pending ? <LoaderCircle className="animate-spin" /> : <Check />} Apply status
                </Button>
              </div>
            )}
          </ConfigRow>

          <ConfigRow icon={<UserCog />} title="Case ownership" description="The executive accountable for this student.">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50/70 px-3.5 py-2.5 max-sm:bg-transparent max-sm:p-0">
              <span className="min-w-0 truncate text-[13.5px] font-medium text-ink">{staffName(s.assigned_executive_id) ?? <span className="font-normal text-ink-4">Unassigned</span>}</span>
              <Button variant="secondary" size="sm" onClick={actions.openReassign}>Reassign</Button>
            </div>
          </ConfigRow>

          <ConfigRow icon={<Link2 />} title="External partner link" description="Partner CRM student ID used for future sync.">
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Partner STU ID" htmlFor="partner-id" className="w-64 max-w-full max-sm:w-auto max-sm:flex-1">
                <Input id="partner-id" value={partner} onChange={(e) => setPartner(e.target.value)} placeholder="STU-10293" className="figure" />
              </Field>
              <Button variant="secondary" size="sm" className="mb-0.5 max-sm:mb-0 max-sm:h-11" disabled={pending || partner.trim() === (s.external_partner_id ?? "")} onClick={() => save({ externalPartnerId: partner.trim() || null }, partner.trim() ? "Partner ID linked" : "Partner ID removed")}>
                <Link2 /> Save link
              </Button>
            </div>
          </ConfigRow>

          <ConfigRow icon={<NotebookPen />} title="Internal notes" description="Context for the processing team. Not visible to students.">
            <div className="space-y-2">
              <Textarea aria-label="Internal notes" value={notes} onChange={(e) => setNotes(e.target.value)} className="min-h-24" placeholder="Context for the processing team…" />
              <Button variant="secondary" size="sm" disabled={pending || notes === (s.notes ?? "")} onClick={() => save({ notes: notes.trim() || null }, "Notes saved")}>
                <NotebookPen /> Save notes
              </Button>
            </div>
          </ConfigRow>
        </div>
      </BentoCard>

      <AffidavitGeneratorSection />

      {s.status !== "refunded" ? (
        <section className="flex flex-wrap items-center gap-4 rounded-2xl bg-[#FFF5F6] p-4 sm:p-5 shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-rose-100">
          <span className="max-sm:hidden grid size-10 shrink-0 place-items-center rounded-xl bg-rose-100 text-rose-600 [&_svg]:size-5"><Undo2 /></span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] font-semibold text-rose-800">Mark as Refunded</h2>
            <p className="text-[12.5px] text-rose-700/80">Removes the student from regular queues. Restorable later with a reason.</p>
          </div>
          <Button size="sm" variant="danger-outline" onClick={actions.openRefund}><Undo2 /> Mark as Refunded</Button>
        </section>
      ) : null}

      <section aria-labelledby="danger-zone" className="overflow-hidden rounded-2xl bg-white shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-rose-200">
          <header className="border-b border-rose-100 bg-rose-50/60 px-5 py-2.5">
            <h2 id="danger-zone" className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-rose-700">Danger Zone</h2>
          </header>
          <div className="flex flex-wrap items-center gap-4 p-5 max-sm:gap-3 max-sm:p-4">
            <span className="max-sm:hidden grid size-10 shrink-0 place-items-center rounded-xl bg-rose-100 text-rose-600 [&_svg]:size-5"><Trash2 /></span>
            <div className="min-w-0 flex-1 basis-64">
              <h3 className="text-[14px] font-semibold text-ink">Delete Student</h3>
              <p className="text-[12.5px] text-ink-3">Permanently erases the profile, documents, uploaded files, payments and activity history. This cannot be undone.</p>
            </div>
            <Button size="sm" variant="danger" onClick={actions.openDelete}><Trash2 /> Delete Student</Button>
          </div>
        </section>
    </div>
  );
}
