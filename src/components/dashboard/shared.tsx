"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { StudentOverviewRow } from "@/types/database";
import { Avatar } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

export type StudentMap = Map<string, StudentOverviewRow>;

export function StudentCell({
  student,
  link = true,
  className,
}: {
  student: Pick<StudentOverviewRow, "id" | "full_name" | "student_code"> | undefined;
  link?: boolean;
  className?: string;
}) {
  if (!student) return <span className="text-ink-4">Unknown student</span>;
  const body = (
    <span className="flex min-w-0 items-center gap-2.5">
      <Avatar name={student.full_name} size="xs" />
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-[13px] font-semibold text-ink" title={student.full_name}>
          {student.full_name}
        </span>
        <span className="figure block truncate text-[11.5px] text-ink-3">{student.student_code}</span>
      </span>
    </span>
  );
  return link ? (
    <Link
      href={`/students/${student.id}`}
      className={cn("block min-w-0 rounded-md hover:[&_span.font-semibold]:text-accent", className)}
      onClick={(e) => e.stopPropagation()}
    >
      {body}
    </Link>
  ) : (
    <span className={cn("block min-w-0", className)}>{body}</span>
  );
}

/** "5/7 complete · 1 to upload · 1 rejected" over unlocked documents. */
export function docSummary(s: StudentOverviewRow) {
  return [docComplete(s), docOutstanding(s)].filter(Boolean).join(" · ");
}
export function docComplete(s: StudentOverviewRow) {
  return `${s.docs_approved}/${s.docs_total - s.docs_locked} complete`;
}
export function docOutstanding(s: StudentOverviewRow) {
  const parts: string[] = [];
  if (s.docs_pending_upload) parts.push(`${s.docs_pending_upload} to upload`);
  if (s.docs_awaiting_review) parts.push(`${s.docs_awaiting_review} in review`);
  if (s.docs_rejected) parts.push(`${s.docs_rejected} rejected`);
  return parts.join(" · ");
}

/** Two-line documents cell: bold completion over muted outstanding counts (never clipped). */
export function DocSummaryCell({ student, nowrap = false }: { student: StudentOverviewRow; nowrap?: boolean }) {
  const rest = docOutstanding(student);
  return (
    <span className="block leading-tight">
      <span className="tabular block whitespace-nowrap text-[13px] font-medium text-ink">{docComplete(student)}</span>
      {rest ? <span className={cn("tabular mt-0.5 block text-[12px] text-ink-3", nowrap && "whitespace-nowrap")}>{rest}</span> : null}
    </span>
  );
}

export function ProgressBar({ value, max, tone = "blue" }: { value: number; max: number; tone?: "blue" | "emerald" | "amber" }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <span
        className={cn(
          "block h-full rounded-full transition-[width] duration-300",
          tone === "blue" && "bg-accent",
          tone === "emerald" && "bg-emerald-500",
          tone === "amber" && "bg-amber-500",
        )}
        style={{ width: `${pct}%` }}
      />
    </span>
  );
}

export function FeeProgress({ student }: { student: StudentOverviewRow }) {
  const tone = student.payment_state === "fully_paid" ? "emerald" : student.payment_state === "gate0_pending" ? "amber" : "blue";
  return (
    <span className="flex w-full min-w-28 flex-col gap-1">
      <span className="flex items-center justify-between gap-2 text-[11.5px] text-ink-3">
        <span>Fees</span>
        <span className="tabular font-medium text-ink-2">
          {student.fees_paid}/{student.fees_total}
        </span>
      </span>
      <ProgressBar value={student.fees_paid} max={student.fees_total} tone={tone} />
    </span>
  );
}

export function TagBadge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded-md border border-line bg-surface px-1.5 text-[10.5px] font-semibold uppercase tracking-[0.04em] text-ink-2">
      {children}
    </span>
  );
}

export function UniversityCell({ student }: { student: StudentOverviewRow | undefined }) {
  if (!student) return <span className="text-ink-4">—</span>;
  return (
    <span className="block max-w-44 truncate text-[13px] text-ink-2" title={student.university_name}>
      {student.university_short_name}
    </span>
  );
}

export const INTERVIEW_KIND_LABEL = { interview: "Interview", grammar_test: "Grammar Test" } as const;
export const INTERVIEW_MODE_LABEL = { online: "Online", in_person: "In person", phone: "Phone" } as const;
export function ListRow({ onClick, children, className }: { onClick?: () => void; children: ReactNode; className?: string }) {
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className={cn("flex w-full min-w-0 items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-hover", className)}
    >
      {children}
    </button>
  ) : (
    <div className={cn("flex min-w-0 items-center gap-3 px-4 py-2.5", className)}>{children}</div>
  );
}
