"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { CalendarClock, CalendarPlus, FileSearch, GraduationCap } from "lucide-react";
import type { DashboardDocument, DashboardInterview } from "@/lib/dashboard";
import type { StudentOverviewRow } from "@/types/database";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { SearchInput } from "@/components/ui/search-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SlaAgingBadge } from "@/components/ui/sla-aging-badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { DesktopOnly, MobileOnly, Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate, formatTime, includesQuery } from "@/lib/utils";
import { DocSummaryCell, INTERVIEW_KIND_LABEL, INTERVIEW_MODE_LABEL, StudentCell, TagBadge, UniversityCell, type StudentMap } from "./shared";

function Toolbar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2.5 border-b border-line-soft px-4 py-3 sm:gap-2">{children}</div>;
}

/** Below md the tables render as these tappable cards (same rows, same order, same click target). */
const MOBILE_LIST = "divide-y divide-line-soft";
const MOBILE_CARD = "flex w-full min-w-0 flex-col gap-2 px-4 py-3.5 text-left transition-colors active:bg-hover";
function CardMeta({ children }: { children: ReactNode }) {
  return <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3">{children}</span>;
}

function Empty({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return <EmptyState icon={icon} title={title} description={description} />;
}

const studentMatches = (q: string, s: StudentOverviewRow | undefined) =>
  !!s && includesQuery(q, s.full_name, s.student_code, s.passport_number, s.phone, s.university_name);

// ---------------------------------------------------------------------------
export function InterviewsTab({
  interviews,
  studentsById,
  generatedAt,
  canSchedule,
  onSchedule,
  onOpen,
}: {
  interviews: DashboardInterview[];
  studentsById: StudentMap;
  generatedAt: string;
  canSchedule: boolean;
  onSchedule: () => void;
  onOpen: (i: DashboardInterview) => void;
}) {
  const [view, setView] = useState<"upcoming" | "past" | "all">("upcoming");
  const [q, setQ] = useState("");
  const upcoming = interviews.filter((i) => i.status === "scheduled");
  const past = interviews.filter((i) => i.status !== "scheduled");
  const base = view === "upcoming" ? upcoming : view === "past" ? [...past].reverse() : interviews;
  const rows = base.filter((i) => studentMatches(q, studentsById.get(i.student_id)));

  return (
    <Card>
      <CardHeader
        title="Interviews & Grammar Tests"
        description="Scheduled sessions plus the last 60 days of outcomes"
        action={
          canSchedule ? (
            <Button size="sm" onClick={onSchedule}>
              <CalendarPlus /> Schedule
            </Button>
          ) : null
        }
      />
      <Toolbar>
        <SegmentedControl
          size="sm"
          value={view}
          onChange={setView}
          items={[
            { value: "upcoming", label: "Scheduled", count: upcoming.length },
            { value: "past", label: "Outcomes", count: past.length },
            { value: "all", label: "All", count: interviews.length },
          ]}
        />
        <SearchInput value={q} onChange={setQ} placeholder="Search name, TRV code…" className="ml-auto h-10 w-64 max-sm:w-full sm:h-8" />
      </Toolbar>
      {rows.length === 0 ? (
        <Empty icon={<CalendarClock />} title="No interviews" description="Schedule interviews and grammar tests for students whose enrollment is activated." />
      ) : (
        <>
        <MobileOnly>
          <ul className={MOBILE_LIST}>
            {rows.map((i) => {
              const s = studentsById.get(i.student_id);
              const overdue = i.status === "scheduled" && i.scheduled_at < generatedAt;
              return (
                <li key={i.id}>
                  <button type="button" onClick={() => onOpen(i)} className={MOBILE_CARD}>
                    <span className="flex min-w-0 items-start justify-between gap-2">
                      <StudentCell student={s} link={false} className="flex-1" />
                      {overdue ? <StatusBadge tone="amber" label="Outcome due" /> : <StatusBadge status={i.status} />}
                    </span>
                    <span className="block text-[13px]">
                      <span className="tabular block font-semibold text-ink">{formatDate(i.scheduled_at)} · {formatTime(i.scheduled_at)}</span>
                      <span className="tabular mt-0.5 block truncate text-[12.5px] text-ink-3" title={s?.university_name}>
                        {[INTERVIEW_KIND_LABEL[i.kind], INTERVIEW_MODE_LABEL[i.mode], `${i.duration_minutes} min`, s?.university_short_name].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </MobileOnly>
        <DesktopOnly>
        <TableWrap>
          <Table className="min-w-[760px]">
            <THead>
              <tr>
                <Th>When (IST)</Th>
                <Th>Student</Th>
                <Th>Type</Th>
                <Th>Mode</Th>
                <Th>University</Th>
                <Th className="text-right">Status</Th>
              </tr>
            </THead>
            <TBody>
              {rows.map((i) => {
                const s = studentsById.get(i.student_id);
                const overdue = i.status === "scheduled" && i.scheduled_at < generatedAt;
                return (
                  <Tr key={i.id} interactive onClick={() => onOpen(i)}>
                    <Td className="whitespace-nowrap">
                      <span className="tabular block text-[13px] font-semibold text-ink">{formatTime(i.scheduled_at)}</span>
                      <span className="tabular block text-[12px] text-ink-3">{formatDate(i.scheduled_at)}</span>
                    </Td>
                    <Td className="max-w-56">
                      <StudentCell student={s} />
                    </Td>
                    <Td>
                      <StatusBadge tone={i.kind === "interview" ? "violet" : "blue"} label={INTERVIEW_KIND_LABEL[i.kind]} size="xs" />
                    </Td>
                    <Td className="text-[12.5px]">
                      {INTERVIEW_MODE_LABEL[i.mode]}
                      <span className="tabular text-ink-4"> · {i.duration_minutes}m</span>
                    </Td>
                    <Td>
                      <UniversityCell student={s} />
                    </Td>
                    <Td className="text-right">
                      {overdue ? <StatusBadge tone="amber" label="Outcome due" /> : <StatusBadge status={i.status} />}
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
        </DesktopOnly>
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
type DocFilter = "all" | "pending_upload" | "review" | "rejected";

export function DocumentsTab({
  documents,
  studentsById,
  now,
  onOpen,
}: {
  documents: DashboardDocument[];
  studentsById: StudentMap;
  now: Date;
  onOpen: (d: DashboardDocument) => void;
}) {
  const [filter, setFilter] = useState<DocFilter>("review");
  const [q, setQ] = useState("");
  const match = (d: DashboardDocument, f: DocFilter) =>
    f === "all" ||
    (f === "pending_upload" && d.status === "pending_upload") ||
    (f === "review" && (d.status === "uploaded" || d.status === "in_review")) ||
    (f === "rejected" && d.status === "rejected");
  const count = (f: DocFilter) => documents.filter((d) => match(d, f)).length;
  const rows = documents.filter(
    (d) => match(d, filter) && (studentMatches(q, studentsById.get(d.student_id)) || includesQuery(q, d.name, ...d.tags)),
  );

  return (
    <Card>
      <CardHeader title="Documents" description="Every actionable document across your students" />
      <Toolbar>
        <SegmentedControl
          size="sm"
          value={filter}
          onChange={setFilter}
          items={[
            { value: "review", label: "Awaiting Review", count: count("review") },
            { value: "rejected", label: "Rejected", count: count("rejected") },
            { value: "pending_upload", label: "Upload Pending", count: count("pending_upload") },
            { value: "all", label: "All", count: documents.length },
          ]}
        />
        <SearchInput value={q} onChange={setQ} placeholder="Search student or document…" className="ml-auto h-10 w-64 max-sm:w-full sm:h-8" />
      </Toolbar>
      {rows.length === 0 ? (
        <Empty icon={<FileSearch />} title="Nothing in this queue" description="Documents unlock stage by stage after enrollment is activated." />
      ) : (
        <>
        <MobileOnly>
          <ul className={MOBILE_LIST}>
            {rows.map((d) => {
              const since = d.status === "pending_upload" ? d.unlocked_at ?? d.created_at : d.status === "rejected" ? d.reviewed_at : d.uploaded_at;
              return (
                <li key={d.id}>
                  <button type="button" onClick={() => onOpen(d)} className={MOBILE_CARD}>
                    <span className="flex min-w-0 items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block break-words text-[14px] font-semibold text-ink">{d.name}</span>
                        {d.kind === "additional_request" ? <span className="block text-[11.5px] text-violet-600">Additional request</span> : null}
                      </span>
                      <StatusBadge status={d.status} />
                    </span>
                    <span className="block truncate text-[13px] text-ink-2">{studentsById.get(d.student_id)?.full_name ?? "Unknown student"}<span className="figure text-[11.5px] text-ink-4"> · {studentsById.get(d.student_id)?.student_code}</span></span>
                    <CardMeta>
                      {d.tags.slice(0, 2).map((t) => <TagBadge key={t}>{t}</TagBadge>)}
                      <span className="tabular">{d.stage_number ? `Stage ${d.stage_number}` : "—"}</span>
                      {d.current_version ? <span className="tabular">v{d.current_version}</span> : null}
                      <SlaAgingBadge since={since} now={now} />
                    </CardMeta>
                  </button>
                </li>
              );
            })}
          </ul>
        </MobileOnly>
        <DesktopOnly>
        <TableWrap>
          <Table className="min-w-[820px]">
            <THead>
              <tr>
                <Th>Document</Th>
                <Th>Student</Th>
                <Th>Stage</Th>
                <Th>Waiting</Th>
                <Th>Version</Th>
                <Th className="text-right">Status</Th>
              </tr>
            </THead>
            <TBody>
              {rows.map((d) => {
                const since = d.status === "pending_upload" ? d.unlocked_at ?? d.created_at : d.status === "rejected" ? d.reviewed_at : d.uploaded_at;
                return (
                  <Tr key={d.id} interactive onClick={() => onOpen(d)}>
                    <Td className="max-w-64">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-medium text-ink" title={d.name}>
                          {d.name}
                        </span>
                        {d.tags.slice(0, 2).map((t) => (
                          <TagBadge key={t}>{t}</TagBadge>
                        ))}
                      </span>
                      {d.kind === "additional_request" ? <span className="block text-[11.5px] text-violet-600">Additional request</span> : null}
                    </Td>
                    <Td className="max-w-56">
                      <StudentCell student={studentsById.get(d.student_id)} />
                    </Td>
                    <Td className="tabular whitespace-nowrap text-[12.5px]">{d.stage_number ? `Stage ${d.stage_number}` : "—"}</Td>
                    <Td>
                      <SlaAgingBadge since={since} now={now} />
                    </Td>
                    <Td className="tabular text-[12.5px] text-ink-3">{d.current_version ? `v${d.current_version}` : "—"}</Td>
                    <Td className="text-right">
                      <StatusBadge status={d.status} />
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
        </DesktopOnly>
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
export function EqeTab({ students, now }: { students: StudentOverviewRow[]; now: Date }) {
  const [filter, setFilter] = useState<"stage3" | "not_started" | "in_progress" | "completed">("stage3");
  const [q, setQ] = useState("");
  const pool = students.filter((s) => s.gate0_cleared_at && s.eqe_status !== "not_applicable");
  const match = (s: StudentOverviewRow) => (filter === "stage3" ? s.current_stage_number === 3 && s.status === "active" : s.eqe_status === filter);
  const count = (f: typeof filter) =>
    pool.filter((s) => (f === "stage3" ? s.current_stage_number === 3 && s.status === "active" : s.eqe_status === f)).length;
  const rows = pool.filter((s) => match(s) && studentMatches(q, s));

  return (
    <Card>
      <CardHeader title="EQE Tracker" description="Regulatory clearance (Stage 3): EQE eligibility, degree recognition and ministry approval" />
      <Toolbar>
        <SegmentedControl
          size="sm"
          value={filter}
          onChange={setFilter}
          items={[
            { value: "stage3", label: "In Stage 3", count: count("stage3") },
            { value: "not_started", label: "Not Started", count: count("not_started") },
            { value: "in_progress", label: "EQE In Progress", count: count("in_progress") },
            { value: "completed", label: "EQE Cleared", count: count("completed") },
          ]}
        />
        <SearchInput value={q} onChange={setQ} placeholder="Search students…" className="ml-auto h-10 w-64 max-sm:w-full sm:h-8" />
      </Toolbar>
      {rows.length === 0 ? (
        <Empty icon={<GraduationCap />} title="No students in this view" description="Students enter Stage 3 after Enrollment Confirmed." />
      ) : (
        <>
        <MobileOnly>
          <ul className={MOBILE_LIST}>
            {rows.map((s) => (
              <li key={s.id}>
                <Link href={`/students/${s.id}`} className={MOBILE_CARD}>
                  <span className="flex min-w-0 items-start justify-between gap-2">
                    <StudentCell student={s} link={false} className="flex-1" />
                    <StatusBadge status={s.eqe_status} label={s.eqe_status === "completed" ? "Cleared" : undefined} />
                  </span>
                  {s.next_step_name ? (
                    <span className="block min-w-0 text-[12.5px] text-ink">
                      <span className="tabular text-ink-3">{s.next_step_stage_number}.{s.next_step_number} · </span>{s.next_step_name}
                    </span>
                  ) : null}
                  <CardMeta>
                    <span className="truncate" title={s.university_name}>{s.university_short_name}</span>
                    <DocSummaryCell student={s} />
                    {s.next_step_unlocked_at ? <SlaAgingBadge since={s.next_step_unlocked_at} now={now} /> : null}
                  </CardMeta>
                </Link>
              </li>
            ))}
          </ul>
        </MobileOnly>
        <DesktopOnly>
        <TableWrap>
          <Table className="min-w-[860px]">
            <THead>
              <tr>
                <Th>Student</Th>
                <Th>University</Th>
                <Th>Current step</Th>
                <Th>Documents</Th>
                <Th>Waiting</Th>
                <Th className="text-right">EQE</Th>
              </tr>
            </THead>
            <TBody>
              {rows.map((s) => (
                <Tr key={s.id}>
                  <Td className="max-w-56">
                    <StudentCell student={s} />
                  </Td>
                  <Td>
                    <UniversityCell student={s} />
                  </Td>
                  <Td className="max-w-56">
                    {s.next_step_name ? (
                      <>
                        <span className="tabular block text-[11.5px] text-ink-3">
                          {s.next_step_stage_number}.{s.next_step_number}
                        </span>
                        <span className="block truncate text-[13px] text-ink" title={s.next_step_name}>
                          {s.next_step_name}
                        </span>
                      </>
                    ) : (
                      <span className="text-ink-4">—</span>
                    )}
                  </Td>
                  <Td>
                    <DocSummaryCell student={s} />
                  </Td>
                  <Td>{s.next_step_unlocked_at ? <SlaAgingBadge since={s.next_step_unlocked_at} now={now} /> : <span className="text-ink-4">—</span>}</Td>
                  <Td className="text-right">
                    <StatusBadge status={s.eqe_status} label={s.eqe_status === "completed" ? "Cleared" : undefined} />
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableWrap>
        </DesktopOnly>
        </>
      )}
    </Card>
  );
}
