"use client";

import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { ArrowUpRight, ExternalLink, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import type { InterviewKind, InterviewMode, StudentOverviewRow } from "@/types/database";
import type { DashboardDocument, DashboardInterview } from "@/lib/dashboard";
import {
  reviewDocumentAction,
  scheduleInterviewAction,
  signedFileUrlAction,
  updateInterviewStatusAction,
} from "@/app/actions/workflow";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatDate, formatDateTime, formatTime, humanize, isoToIndian } from "@/lib/utils";
import { INTERVIEW_KIND_LABEL, INTERVIEW_MODE_LABEL, StudentCell, TagBadge, docSummary } from "./shared";

function DetailList({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="divide-y divide-line-soft rounded-lg border border-line">
      {rows.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-3 px-3 py-2.5 text-[13px] sm:grid-cols-[120px_minmax(0,1fr)]">
          <dt className="text-ink-3">{k}</dt>
          <dd className="min-w-0 text-ink-2">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function useOpenFile() {
  const [pending, start] = useTransition();
  const open = (bucket: "student-documents" | "payment-receipts", path: string) =>
    start(async () => {
      const res = await signedFileUrlAction(bucket, path);
      if (res.ok) window.open(res.data.url, "_blank", "noopener,noreferrer");
      else toast.error(res.error.message);
    });
  return { pending, open };
}

// ---------------------------------------------------------------------------
export function DocumentDrawer({
  doc,
  student,
  onClose,
}: {
  doc: DashboardDocument | null;
  student: StudentOverviewRow | undefined;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [pending, start] = useTransition();
  const file = useOpenFile();

  const act = (decision: "start_review" | "approved" | "rejected") =>
    start(async () => {
      if (!doc) return;
      const res = await reviewDocumentAction({ documentId: doc.id, decision, reason: decision === "rejected" ? reason : null });
      if (res.ok) {
        toast.success(decision === "approved" ? "Document approved" : decision === "rejected" ? "Document rejected" : "Moved to review", {
          description: doc.name,
        });
        setReason("");
        setRejecting(false);
        onClose();
      } else toast.error(res.error.message);
    });

  return (
    <SlideOverDrawer
      open={doc !== null}
      onClose={() => {
        setRejecting(false);
        onClose();
      }}
      title={doc?.name ?? "Document"}
      description={student ? `${student.full_name} · ${student.student_code}` : undefined}
      footer={
        doc && (doc.status === "uploaded" || doc.status === "in_review") ? (
          rejecting ? (
            <>
              <Button variant="secondary" size="sm" onClick={() => setRejecting(false)} disabled={pending}>
                Back
              </Button>
              <Button variant="danger" size="sm" onClick={() => act("rejected")} disabled={pending || reason.trim().length < 5}>
                {pending ? <LoaderCircle className="animate-spin" /> : null} Confirm rejection
              </Button>
            </>
          ) : (
            <>
              {doc.status === "uploaded" ? (
                <Button variant="secondary" size="sm" onClick={() => act("start_review")} disabled={pending}>
                  Start review
                </Button>
              ) : null}
              <Button variant="danger-outline" size="sm" onClick={() => setRejecting(true)} disabled={pending}>
                Reject
              </Button>
              <Button size="sm" onClick={() => act("approved")} disabled={pending}>
                {pending ? <LoaderCircle className="animate-spin" /> : null} Approve
              </Button>
            </>
          )
        ) : undefined
      }
    >
      {doc ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={doc.status} />
            {doc.kind === "additional_request" ? <StatusBadge tone="violet" label="Additional request" dot={false} /> : null}
            {doc.tags.map((t) => (
              <TagBadge key={t}>{t}</TagBadge>
            ))}
          </div>
          {doc.status === "rejected" && doc.rejection_reason ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-[13px] text-rose-800">
              <p className="font-medium">Rejection reason</p>
              <p className="mt-0.5">{doc.rejection_reason}</p>
            </div>
          ) : null}
          <DetailList
            rows={[
              ["Student", <StudentCell key="s" student={student} />],
              ["Stage", doc.stage_number ? `Stage ${doc.stage_number}` : "—"],
              ["Version", doc.current_version ? <span className="tabular">v{doc.current_version}</span> : "Not uploaded"],
              ["File", doc.file_name ? <span className="block truncate" title={doc.file_name}>{doc.file_name}</span> : "—"],
              ["Uploaded", formatDateTime(doc.uploaded_at)],
              ["Unlocked", formatDateTime(doc.unlocked_at)],
              ...(doc.request_note ? ([["Request note", doc.request_note]] as [string, ReactNode][]) : []),
              ...(doc.due_date ? ([["Due", formatDate(doc.due_date)]] as [string, ReactNode][]) : []),
            ]}
          />
          {doc.storage_path ? (
            <Button variant="secondary" size="sm" onClick={() => file.open("student-documents", doc.storage_path!)} disabled={file.pending}>
              {file.pending ? <LoaderCircle className="animate-spin" /> : <ExternalLink />} View file
            </Button>
          ) : null}
          {rejecting ? (
            <Field label="Rejection reason" htmlFor="reject-reason" required hint="Visible to the team; min 5 characters.">
              <Textarea id="reject-reason" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Scan is blurry — re-upload a clear colour copy." />
            </Field>
          ) : null}
          
        </div>
      ) : null}
    </SlideOverDrawer>
  );
}

// ---------------------------------------------------------------------------
export function RejectionsDrawer({
  student,
  documents,
  onClose,
  onInspect,
}: {
  student: StudentOverviewRow | null;
  documents: DashboardDocument[];
  onClose: () => void;
  onInspect: (doc: DashboardDocument) => void;
}) {
  const rejected = student ? documents.filter((d) => d.student_id === student.id && d.status === "rejected") : [];
  return (
    <SlideOverDrawer
      open={student !== null}
      onClose={onClose}
      title="Quick inspect · Rejections"
      description={student ? `${student.full_name} · ${student.student_code}` : undefined}
      footer={
        student ? (
          <Link href={`/students/${student.id}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent-hover">
            Open student <ArrowUpRight className="size-4" />
          </Link>
        ) : undefined
      }
    >
      {student ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
            <span>{student.university_name}</span>
            <span aria-hidden>·</span>
            <span>{docSummary(student)}</span>
          </div>
          <ul className="space-y-2">
            {rejected.map((d) => (
              <li key={d.id}>
                <button type="button" onClick={() => onInspect(d)} className="w-full rounded-lg border border-line px-3 py-2.5 text-left transition-colors hover:bg-hover">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-[13px] font-semibold text-ink">{d.name}</p>
                    <StatusBadge status="rejected" size="xs" />
                  </div>
                  <p className="mt-1 line-clamp-2 text-[12.5px] text-ink-3">{d.rejection_reason ?? "No reason recorded"}</p>
                  <p className="mt-1 text-[11.5px] text-ink-4">
                    v{d.current_version} · reviewed {formatDate(d.reviewed_at)}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </SlideOverDrawer>
  );
}

// ---------------------------------------------------------------------------
export function ScheduleInterviewDrawer({
  open,
  onClose,
  students,
  today,
  fixedStudentId,
}: {
  open: boolean;
  onClose: () => void;
  students: StudentOverviewRow[];
  today: string;
  /** Lock the drawer to one student (cockpit). */
  fixedStudentId?: string;
}) {
  const eligible = students.filter((s) => s.status === "active" && s.gate0_cleared_at);
  const [studentId, setStudentId] = useState(fixedStudentId ?? "");
  const [kind, setKind] = useState<InterviewKind>("interview");
  const [mode, setMode] = useState<InterviewMode>("online");
  const [date, setDate] = useState(today);
  const [time, setTime] = useState("11:00");
  const [duration, setDuration] = useState("30");
  const [location, setLocation] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const submit = () =>
    start(async () => {
      setError(null);
      const res = await scheduleInterviewAction({
        studentId,
        kind,
        mode,
        scheduledAt: `${date}T${time}:00+05:30`,
        durationMinutes: Number(duration),
        location,
        notes,
      });
      if (res.ok) {
        const s = eligible.find((x) => x.id === studentId);
        toast.success(`${INTERVIEW_KIND_LABEL[kind]} scheduled`, { description: `${s?.student_code ?? ""} · ${isoToIndian(date) ?? date} ${time} IST` });
        if (!fixedStudentId) setStudentId("");
        setLocation("");
        setNotes("");
        onClose();
      } else setError(res.error.message);
    });

  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      title="Schedule interview"
      description="Times are India Standard Time (IST)."
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button size="sm" onClick={submit} disabled={pending || !studentId}>
            {pending ? <LoaderCircle className="animate-spin" /> : null} Schedule
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Student" htmlFor="iv-student" required hint={eligible.length ? "Only active students with activated enrollment can be scheduled." : "No students have activated enrollment yet."}>
          <Select id="iv-student" value={studentId} onChange={(e) => setStudentId(e.target.value)} disabled={Boolean(fixedStudentId)}>
            <option value="">Select student…</option>
            {eligible.map((s) => (
              <option key={s.id} value={s.id}>
                {s.full_name} — {s.student_code}
              </option>
            ))}
          </Select>
        </Field>
        <div className="space-y-1.5">
          <p className="text-[12.5px] font-medium text-ink">Type</p>
          <SegmentedControl
            fullWidth
            value={kind}
            onChange={setKind}
            items={[
              { value: "interview", label: "Interview" },
              { value: "grammar_test", label: "Grammar Test" },
            ]}
          />
        </div>
        <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
          <Field label="Date" htmlFor="iv-date" required>
            <IndianDateInput id="iv-date" value={date} min={today} onChange={setDate} />
          </Field>
          <Field label="Time (IST)" htmlFor="iv-time" required>
            <Input id="iv-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
          <Field label="Duration" htmlFor="iv-duration">
            <Select id="iv-duration" value={duration} onChange={(e) => setDuration(e.target.value)}>
              {[15, 30, 45, 60, 90].map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Mode" htmlFor="iv-mode">
            <Select id="iv-mode" value={mode} onChange={(e) => setMode(e.target.value as InterviewMode)}>
              {(Object.keys(INTERVIEW_MODE_LABEL) as InterviewMode[]).map((m) => (
                <option key={m} value={m}>
                  {INTERVIEW_MODE_LABEL[m]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={mode === "in_person" ? "Venue" : "Meeting link / phone"} htmlFor="iv-location">
          <Input id="iv-location" inputMode={mode === "online" ? "url" : mode === "phone" ? "tel" : undefined} value={location} onChange={(e) => setLocation(e.target.value)} placeholder={mode === "online" ? "https://meet.google.com/…" : ""} />
        </Field>
        <Field label="Notes" htmlFor="iv-notes">
          <Textarea id="iv-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Panel, preparation notes…" />
        </Field>
        {error ? (
          <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">
            {error}
          </p>
        ) : null}
      </div>
    </SlideOverDrawer>
  );
}

// ---------------------------------------------------------------------------
export function InterviewDrawer({
  interview,
  student,
  canEdit,
  onClose,
}: {
  interview: DashboardInterview | null;
  student: StudentOverviewRow | undefined;
  canEdit: boolean;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<"completed" | "no_show" | "cancelled">("completed");
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const open = interview !== null;
  const editable = canEdit && interview?.status === "scheduled";

  const save = () =>
    start(async () => {
      if (!interview) return;
      const res = await updateInterviewStatusAction({ interviewId: interview.id, status, note });
      if (res.ok) {
        toast.success(`Marked ${humanize(status).toLowerCase()}`);
        setNote("");
        onClose();
      } else toast.error(res.error.message);
    });

  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      title={interview ? INTERVIEW_KIND_LABEL[interview.kind] : "Interview"}
      description={interview ? `${formatDate(interview.scheduled_at)} · ${formatTime(interview.scheduled_at)} IST` : undefined}
      footer={
        editable ? (
          <Button size="sm" onClick={save} disabled={pending || (status !== "completed" && note.trim().length < 3)}>
            {pending ? <LoaderCircle className="animate-spin" /> : null} Save outcome
          </Button>
        ) : undefined
      }
    >
      {interview ? (
        <div className="space-y-4">
          <StatusBadge status={interview.status} />
          <DetailList
            rows={[
              ["Student", <StudentCell key="s" student={student} />],
              ["Mode", INTERVIEW_MODE_LABEL[interview.mode]],
              ["Duration", <span key="d" className="tabular">{interview.duration_minutes} min</span>],
              ["Location", interview.location ? <span className="block truncate" title={interview.location}>{interview.location}</span> : "—"],
              ...(interview.notes ? ([["Notes", interview.notes]] as [string, ReactNode][]) : []),
              ...(interview.outcome_note ? ([["Outcome", interview.outcome_note]] as [string, ReactNode][]) : []),
            ]}
          />
          {editable ? (
            <div className="space-y-3">
              <SegmentedControl
                fullWidth
                value={status}
                onChange={setStatus}
                items={[
                  { value: "completed", label: "Completed" },
                  { value: "no_show", label: "No show" },
                  { value: "cancelled", label: "Cancelled" },
                ]}
              />
              <Field label="Note" htmlFor="iv-note" required={status !== "completed"}>
                <Textarea id="iv-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={status === "completed" ? "Optional outcome summary" : "Why? (required)"} />
              </Field>
            </div>
          ) : null}
        </div>
      ) : null}
    </SlideOverDrawer>
  );
}
