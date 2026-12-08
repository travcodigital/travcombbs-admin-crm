"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, CircleAlert, Users } from "lucide-react";
import type { StudentOverviewRow } from "@/types/database";
import { Avatar } from "@/components/ui/avatar";
import { CopyableChip } from "@/components/ui/copyable-chip";
import { EmptyState } from "@/components/ui/empty-state";
import { SearchInput } from "@/components/ui/search-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { stageGate } from "@/lib/student-format";
import { isMinor, plural } from "@/lib/student-metrics";
import { cn, includesQuery } from "@/lib/utils";

type Segment = "active" | "completed" | "inactive";
const inSegment = (s: StudentOverviewRow, seg: Segment) =>
  seg === "active" ? s.status === "active" : seg === "completed" ? s.status === "completed" : s.status === "on_hold" || s.status === "withdrawn";

/** Stages 1–5 at a glance: done = emerald, current = blue ring, ahead = slate. */
function StageDots({ s }: { s: StudentOverviewRow }) {
  return (
    <span className="flex items-center gap-1" aria-label={`Stage ${s.current_stage_number} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => {
        const done = s.status === "completed" || (s.gate0_cleared_at && n < s.current_stage_number);
        const current = s.status !== "completed" && s.gate0_cleared_at && n === s.current_stage_number;
        return (
          <span
            key={n}
            className={cn("size-2 rounded-full", done ? "bg-emerald-500" : current ? "bg-accent ring-[3px] ring-blue-100" : "bg-line-strong/70")}
          />
        );
      })}
    </span>
  );
}

/** Level-3 University Student Sheet: no horizontal scroll at 1280+. */
export function StudentSheet({ students, today }: { students: StudentOverviewRow[]; today: string }) {
  const router = useRouter();
  const [segment, setSegment] = useState<Segment>("active");
  const [q, setQ] = useState("");
  const rows = useMemo(
    () => students.filter((s) => inSegment(s, segment) && includesQuery(q, s.full_name, s.student_code, s.passport_number, s.phone, s.email, s.external_partner_id)),
    [students, segment, q],
  );
  const count = (seg: Segment) => students.filter((s) => inSegment(s, seg)).length;

  return (
    <section className="min-w-0 rounded-xl border border-line bg-surface shadow-card">
      <div className="flex flex-wrap items-center gap-3 border-b border-line-soft px-3 py-3">
        <SegmentedControl
          value={segment}
          onChange={setSegment}
          ariaLabel="Student status"
          items={[
            { value: "active", label: "Active", count: count("active") },
            { value: "completed", label: "Completed", count: count("completed") },
            { value: "inactive", label: "On Hold / Withdrawn", count: count("inactive") },
          ]}
        />
        <SearchInput value={q} onChange={setQ} placeholder="Search name, TRV code, passport, phone..." className="ml-auto w-[22rem] max-md:w-full" />
      </div>

      {rows.length === 0 ? (
        <EmptyState icon={<Users />} title={students.length ? "No students match" : "No students yet"} description={students.length ? "Try another tab or search." : "Add the first student for this university."} />
      ) : (
        <TableWrap>
          <Table className="min-w-[900px] table-fixed [&_td]:px-3 [&_th]:px-3">
            <colgroup>
              <col className="w-[24%]" />
              <col className="w-[11%]" />
              <col className="w-[18%]" />
              <col className="w-[11%]" />
              <col className="w-[15%]" />
              <col className="w-[18%]" />
              <col className="w-[3%]" />
            </colgroup>
            <THead>
              <tr>
                <Th>Student</Th>
                <Th>Passport</Th>
                <Th>Stage & Activation</Th>
                <Th>Documents</Th>
                <Th>Fees</Th>
                <Th>Assigned</Th>
                <Th aria-label="Open" />
              </tr>
            </THead>
            <TBody>
              {rows.map((s) => {
                const sg = stageGate(s);
                const unlocked = s.docs_total - s.docs_locked;
                const pct = s.total_steps ? Math.round((s.completed_steps / s.total_steps) * 100) : 0;
                return (
                  <Tr key={s.id} interactive onClick={() => router.push(`/students/${s.id}`)} className="group h-[62px]">
                    <Td>
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Avatar name={s.full_name} size="sm" />
                        <div className="min-w-0">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-[13.5px] font-semibold text-ink" title={s.full_name}>
                              {s.full_name}
                            </span>
                            {isMinor(s.date_of_birth, today) ? <span className="shrink-0 rounded bg-amber-50 px-1 text-[10px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">U18</span> : null}
                          </div>
                          <CopyableChip value={s.student_code} label="Student ID" className="mt-1 h-5 border-line bg-hover pl-1.5 text-[11px] text-ink-3" />
                        </div>
                      </div>
                    </Td>
                    <Td>
                      {s.passport_number ? (
                        <span className="figure inline-flex h-6 max-w-full items-center truncate rounded-md bg-subtle px-2 text-[12px] text-ink-2">{s.passport_number}</span>
                      ) : (
                        <span className="text-[12.5px] text-ink-4">N/A</span>
                      )}
                    </Td>
                    <Td>
                      <div className="min-w-0 space-y-1.5" title={s.next_step_name ? `Next: ${s.next_step_name}` : undefined}>
                        <StatusBadge tone={sg.tone} label={sg.label} />
                        <span className="flex items-center gap-2">
                          <StageDots s={s} />
                          <span className="tabular text-[11px] text-ink-4">{pct}%</span>
                        </span>
                      </div>
                    </Td>
                    <Td>
                      <div className="flex items-center gap-1.5">
                        <span className="tabular text-[13px] font-medium text-ink">
                          {s.docs_approved}/{s.docs_total}
                        </span>
                        {s.docs_rejected ? (
                          <span className="tabular inline-flex items-center gap-0.5 rounded-full bg-rose-50 px-1.5 text-[11px] font-semibold text-crimson ring-1 ring-inset ring-rose-200" title={`${s.docs_rejected} rejected`}>
                            <CircleAlert className="size-3" />
                            {s.docs_rejected}
                          </span>
                        ) : null}
                      </div>
                      <span className="mt-1 block h-1 w-20 overflow-hidden rounded-full bg-subtle" title={`${unlocked} unlocked`}>
                        <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${s.docs_total ? (s.docs_approved / s.docs_total) * 100 : 0}%` }} />
                      </span>
                    </Td>
                    <Td>
                      <StatusBadge status={s.payment_state} size="xs" />
                      <span className="tabular mt-1 block text-[11.5px] text-ink-3">
                        {s.fees_paid}/{s.fees_total} fees paid
                      </span>
                    </Td>
                    <Td>
                      {s.assigned_executive_name ? (
                        <span className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-full bg-hover py-0.5 pl-0.5 pr-2.5 ring-1 ring-inset ring-line" title={s.assigned_executive_name}>
                          <Avatar name={s.assigned_executive_name} size="xs" />
                          <span className="truncate text-[12.5px] text-ink-2">{s.assigned_executive_name}</span>
                        </span>
                      ) : (
                        <span className="text-[12.5px] text-ink-4">Unassigned</span>
                      )}
                    </Td>
                    <Td className="pl-0 pr-3">
                      <ChevronRight className="size-4 text-ink-4 opacity-0 transition-opacity group-hover:opacity-100 touch:opacity-100" />
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
      )}
      {rows.length ? (
        <div className="border-t border-line-soft px-4 py-2.5 text-[12.5px] text-ink-3">
          Showing <span className="tabular">{rows.length}</span> of {plural(count(segment), "student")}
        </div>
      ) : null}
    </section>
  );
}
