"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronRight, History, Lock } from "lucide-react";
import { ActionBadge } from "@/components/activity-logs/action-badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/modal";
import { RoleBadge } from "@/components/ui/role-badge";
import { Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { ACTIVITY_CATEGORY_LABEL, activityActionLabel, activityDetails, activityStudentId, formatActivityTime } from "@/lib/activity-log-model";
import { cn, formatDateIN, formatTimeIST } from "@/lib/utils";
import type { SystemActivityLogRow } from "@/types/database";

/** One page of the Activity Logs: table (xl+: five columns need the width beside the sidebar) / flat rows (below), each opening the full entry. Read-only. */
export function ActivityLogList({ rows, liveStudentIds, filtered }: { rows: SystemActivityLogRow[]; liveStudentIds: string[]; filtered: boolean }) {
  const [open, setOpen] = useState<SystemActivityLogRow | null>(null);
  const live = new Set(liveStudentIds);
  const hrefOf = (r: SystemActivityLogRow) => {
    const id = activityStudentId(r);
    return id && live.has(id) ? `/students/${id}` : null;
  };

  if (!rows.length) {
    return (
      <EmptyState icon={<History />} title={filtered ? "No activity matches these filters" : "No activity yet"}
        description={filtered ? "Try a different event, name, user or date range." : "Every change made in the CRM will be recorded here with who made it and when."} />
    );
  }

  return (
    <>
      <div className="hidden xl:block">
        <TableWrap>
          <Table className="table-fixed">
            <THead>
              <tr>
                <Th className="w-[15.5rem]">Action</Th>
                <Th>Details</Th>
                <Th className="w-[24%]">Performed by</Th>
                <Th className="w-[7rem]">Date</Th>
                <Th className="w-[8.5rem]">Time</Th>
                <Th className="w-12"><span className="sr-only">Open</span></Th>
              </tr>
            </THead>
            <TBody>
              {rows.map((r) => (
                <Tr key={r.id} interactive onClick={() => setOpen(r)}>
                  <Td className="pr-2"><ActionBadge action={r.action} /></Td>
                  <Td className="py-2">
                    <EntityName row={r} href={hrefOf(r)} className="block max-w-full truncate font-medium text-ink" />
                    <span className="mt-0.5 block truncate text-[12.5px] text-ink-3" title={r.summary}>{r.summary}</span>
                  </Td>
                  <Td className="py-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="min-w-0 truncate font-medium text-ink" title={r.actor_name}>{r.actor_name}</span>
                      <RoleBadge role={r.actor_role} />
                    </span>
                    {r.actor_email === r.actor_name ? null : <span className="mt-0.5 block truncate text-[12px] text-ink-3" title={r.actor_email}>{r.actor_email}</span>}
                  </Td>
                  <Td className="tabular whitespace-nowrap">{formatDateIN(r.created_at)}</Td>
                  <Td className="tabular whitespace-nowrap">{formatTimeIST(r.created_at)}</Td>
                  <Td className="px-2">
                    <button type="button" aria-label={`Open entry: ${activityActionLabel(r.action)}, ${r.entity_label}`} aria-haspopup="dialog"
                      onClick={(e) => { e.stopPropagation(); setOpen(r); }} className="grid size-8 place-items-center rounded-lg text-ink-4 hover:bg-subtle hover:text-ink">
                      <ChevronRight className="size-4" />
                    </button>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </div>
      <div className="xl:hidden">
        <ul className="divide-y divide-line-soft">
          {rows.map((r) => (
            <li key={r.id} className="relative px-4 py-3.5 active:bg-hover">
              {/* The whole row opens the entry; the student link sits above this button. */}
              <button type="button" onClick={() => setOpen(r)} aria-haspopup="dialog" aria-label={`Open entry: ${activityActionLabel(r.action)}, ${r.entity_label}`} className="absolute inset-0" />
              <div className="flex min-w-0 items-center justify-between gap-3">
                <span className="min-w-0"><ActionBadge action={r.action} /></span>
                <span className="tabular shrink-0 text-right text-[12px] leading-4 text-ink-3">
                  <span className="block text-ink-2">{formatDateIN(r.created_at)}</span>
                  <span className="block">{formatTimeIST(r.created_at)}</span>
                </span>
              </div>
              <p className="mt-1.5 min-w-0">
                <EntityName row={r} href={hrefOf(r)} className="relative inline-block max-w-full break-words text-[15px] font-semibold leading-5 tracking-[-0.01em] text-ink" />
              </p>
              <p className="mt-0.5 break-words text-[12.5px] leading-[18px] text-ink-2">{r.summary}</p>
              <p className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[12.5px] text-ink-3">
                <span className="min-w-0 truncate">By <span className="font-medium text-ink-2">{r.actor_name}</span>{r.actor_email === r.actor_name ? "" : ` · ${r.actor_email}`}</span>
                <RoleBadge role={r.actor_role} />
              </p>
            </li>
          ))}
        </ul>
      </div>
      <ActivityDetailModal row={open} href={open ? hrefOf(open) : null} onClose={() => setOpen(null)} />
    </>
  );
}

function EntityName({ row, href, className }: { row: SystemActivityLogRow; href: string | null; className: string }) {
  return href
    ? <Link href={href} prefetch={false} onClick={(e) => e.stopPropagation()} title={row.entity_label} className={cn(className, "w-fit hover:text-accent hover:underline")}>{row.entity_label}</Link>
    : <span className={className} title={row.entity_label}>{row.entity_label}</span>;
}

function ActivityDetailModal({ row, href, onClose }: { row: SystemActivityLogRow | null; href: string | null; onClose: () => void }) {
  return (
    <Modal open={!!row} onClose={onClose} title="Activity entry"
      footer={
        <>
          {href ? <Link href={href} className={cn(buttonClasses("secondary"), "max-sm:h-10 max-sm:flex-1")}>Open student <ArrowUpRight /></Link> : null}
          <Button onClick={onClose} className="max-sm:h-10 max-sm:flex-1">Close</Button>
        </>
      }>
      {row ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <ActionBadge action={row.action} />
            <span className="inline-flex items-center gap-1 text-[12px] text-ink-3"><Lock aria-hidden className="size-3" /> Permanent record</span>
          </div>
          <p className="mt-3 break-words text-[16px] font-semibold leading-6 text-ink">{row.entity_label}</p>
          <p className="mt-0.5 break-words text-[13px] leading-5 text-ink-2">{row.summary}</p>
          <dl className="mt-4 divide-y divide-line-soft border-y border-line-soft">
            <DetailRow label="Date and time"><span className="tabular">{formatActivityTime(row.created_at)}</span></DetailRow>
            <DetailRow label="Performed by">
              <span className="flex flex-wrap items-center gap-1.5">{row.actor_name}<RoleBadge role={row.actor_role} /></span>
              {row.actor_email === row.actor_name ? null : <span className="block break-all text-[12.5px] font-normal text-ink-3">{row.actor_email}</span>}
            </DetailRow>
            <DetailRow label="Category">{ACTIVITY_CATEGORY_LABEL[row.category] ?? row.category}</DetailRow>
            {activityDetails(row).map((d) => <DetailRow key={d.key} label={d.label}>{d.value}</DetailRow>)}
          </dl>
        </>
      ) : null}
    </Modal>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-baseline gap-3 py-2 sm:grid-cols-[9rem_minmax(0,1fr)]">
      <dt className="text-[12.5px] text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-[13.5px] font-medium text-ink">{children}</dd>
    </div>
  );
}
