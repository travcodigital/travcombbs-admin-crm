import type { Metadata } from "next";
import Link from "next/link";
import { ArchiveX, ChevronLeft, ChevronRight } from "lucide-react";
import { requireOwnerPage } from "@/lib/auth";
import { loadDeletedStudentsLog } from "@/lib/deleted-students";
import { DeletedLogFilters } from "@/components/deleted-students/deleted-log-filters";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { DesktopOnly, MobileOnly, Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { cn, formatDateIN, formatTimeIST } from "@/lib/utils";
import type { DeletedStudentLogRow } from "@/types/database";

export const metadata: Metadata = { title: "Deleted Students Log" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/**
 * 052 Owner only: proxy-guarded, requireOwnerPage() here, requireOwner() in the loader, and RLS (fn_is_crm_owner)
 * on deleted_students_log. Rows are immutable snapshots written by delete_student_permanently.
 */
export default async function DeletedStudentsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireOwnerPage();
  const sp = await searchParams;
  const page = Number.parseInt(one(sp.page) ?? "1", 10);
  const log = await loadDeletedStudentsLog({ q: one(sp.q), deletedBy: one(sp.deletedBy), from: one(sp.from), to: one(sp.to) }, page);
  const filtered = Boolean(log.filters.q || log.filters.deletedBy || log.filters.from || log.filters.to);
  const pages = Math.max(1, Math.ceil(log.total / log.pageSize));
  const firstRow = log.total ? (log.page - 1) * log.pageSize + 1 : 0;
  const lastRow = Math.min(log.page * log.pageSize, log.total);
  const pageHref = (p: number) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(log.filters)) if (v) qs.set(k, String(v));
    if (p > 1) qs.set("page", String(p));
    const s = qs.toString();
    return s ? `/deleted-students?${s}` : "/deleted-students";
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-[22px] font-semibold leading-7 text-ink max-sm:sr-only">Deleted Students Log</h1>
        <p className="mt-0.5 text-[13px] text-ink-3">Permanent record of every student deletion · Owner only</p>
      </div>

      <DeletedLogFilters deleters={log.deleters} />

      <Card>
        {log.rows.length === 0 ? (
          <EmptyState
            icon={<ArchiveX />}
            title={filtered ? "No deletions match these filters" : "No students have been deleted"}
            description={filtered ? "Try a different name, TRV ID, user or date range." : "Every permanent deletion will be recorded here with who deleted it and when."}
          />
        ) : (
          <>
            <DesktopOnly from="lg">
              <TableWrap>
                <Table className="min-w-[960px]">
                  <THead>
                    <tr>
                      <Th>Student Name</Th>
                      <Th>TRV ID</Th>
                      <Th>Country</Th>
                      <Th>University</Th>
                      <Th>Deleted By</Th>
                      <Th>Deletion Date</Th>
                      <Th>Deletion Time</Th>
                    </tr>
                  </THead>
                  <TBody>
                    {log.rows.map((r) => (
                      <Tr key={r.id}>
                        <Td className="max-w-56"><span className="block truncate font-medium text-ink" title={r.student_name}>{r.student_name}</span></Td>
                        <Td><span className="figure text-[12.5px]">{r.trv_id ?? "—"}</span></Td>
                        <Td className="max-w-36"><span className="block truncate" title={r.country_name ?? undefined}>{r.country_name ?? "—"}</span></Td>
                        <Td className="max-w-64">
                          <span className="block truncate" title={r.university_name ?? undefined}>{r.university_name ?? "—"}</span>
                          {r.university_code ? <span className="figure text-[11.5px] text-ink-3">{r.university_code}</span> : null}
                        </Td>
                        <Td className="max-w-60"><DeletedBy row={r} /></Td>
                        <Td className="tabular whitespace-nowrap">{formatDateIN(r.deleted_at)}</Td>
                        <Td className="tabular whitespace-nowrap">{formatTimeIST(r.deleted_at)}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              </TableWrap>
            </DesktopOnly>
            <MobileOnly until="lg">
              <ul className="divide-y divide-line-soft">
                {log.rows.map((r) => (
                  <li key={r.id} className="space-y-2 px-4 py-3.5">
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="break-words text-[15px] font-semibold tracking-[-0.01em] text-ink">{r.student_name}</p>
                        <p className="mt-0.5 text-[12.5px] tabular-nums text-ink-3">{r.trv_id ?? "—"}</p>
                      </div>
                      <p className="shrink-0 text-right text-[12.5px] leading-[18px] text-ink-2">
                        <span className="tabular block">{formatDateIN(r.deleted_at)}</span>
                        <span className="tabular block text-ink-3">{formatTimeIST(r.deleted_at)}</span>
                      </p>
                    </div>
                    <p className="text-[12.5px] text-ink-2">
                      {[r.country_name, r.university_name].filter(Boolean).join(" · ") || "—"}
                    </p>
                    <div className="text-[12.5px]">
                      <span className="text-ink-3">Deleted by </span><DeletedBy row={r} inline />
                    </div>
                  </li>
                ))}
              </ul>
            </MobileOnly>
            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-4 py-2.5 text-[12.5px] text-ink-3">
              <span className="tabular">{firstRow}–{lastRow} of {log.total}</span>
              {pages > 1 ? (
                <span className="flex items-center gap-1.5">
                  <PageLink href={pageHref(log.page - 1)} disabled={log.page <= 1} label="Previous page"><ChevronLeft /></PageLink>
                  <span className="tabular px-1">Page {log.page} of {pages}</span>
                  <PageLink href={pageHref(log.page + 1)} disabled={log.page >= pages} label="Next page"><ChevronRight /></PageLink>
                </span>
              ) : null}
            </footer>
          </>
        )}
      </Card>
    </div>
  );
}

function DeletedBy({ row, inline = false }: { row: DeletedStudentLogRow; inline?: boolean }) {
  const sameAsEmail = row.deleted_by_name === row.deleted_by_email;
  if (inline) {
    return (
      <span className="break-words">
        <span className="font-medium text-ink">{row.deleted_by_name}</span>
        {sameAsEmail ? null : <span className="break-all text-ink-3"> · {row.deleted_by_email}</span>}
      </span>
    );
  }
  return (
    <span className="block min-w-0">
      <span className="block truncate font-medium text-ink" title={row.deleted_by_name}>{row.deleted_by_name}</span>
      {sameAsEmail ? null : <span className="block truncate text-[11.5px] text-ink-3" title={row.deleted_by_email}>{row.deleted_by_email}</span>}
    </span>
  );
}

function PageLink({ href, disabled, label, children }: { href: string; disabled: boolean; label: string; children: React.ReactNode }) {
  const cls = cn(buttonClasses("secondary", "icon"), "max-sm:size-10", disabled && "pointer-events-none opacity-45");
  return disabled ? <span aria-disabled className={cls} aria-label={label}>{children}</span> : <Link href={href} aria-label={label} className={cls} scroll={false}>{children}</Link>;
}
