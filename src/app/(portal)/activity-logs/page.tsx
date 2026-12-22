import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft, ChevronRight, Lock } from "lucide-react";
import { requireOwnerPage } from "@/lib/auth";
import { loadActivityLogs } from "@/lib/activity-logs";
import { ActivityLogFilters } from "@/components/activity-logs/activity-log-filters";
import { ActivityLogList } from "@/components/activity-logs/activity-log-list";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Activity Logs" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * 055 Owner only: proxy-guarded, requireOwnerPage() here, requireOwner() in the loader, then the RPC and RLS. Filters
 * live in the URL (q, category | action, actor, from, to, page) and are validated again by the loader.
 */
export default async function ActivityLogsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireOwnerPage();
  const sp = await searchParams;
  const log = await loadActivityLogs(sp, Number.parseInt(typeof sp.page === "string" ? sp.page : "1", 10));
  const pages = Math.max(1, Math.ceil(log.total / log.pageSize));
  const pageHref = (p: number) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(log.filters)) if (v) qs.set(k, v);
    if (p > 1) qs.set("page", String(p));
    const s = qs.toString();
    return s ? `/activity-logs?${s}` : "/activity-logs";
  };
  if (log.page > pages) redirect(pageHref(pages)); // e.g. a bookmarked page that no longer exists under these filters

  const { q, category, action, actor, from, to } = log.filters;
  const first = (log.page - 1) * log.pageSize + 1;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-[22px] font-semibold leading-7 text-ink max-sm:sr-only">Activity Logs</h1>
        <p className="mt-0.5 flex items-start gap-1.5 text-[13px] leading-5 text-ink-3">
          <Lock aria-hidden className="mt-[3px] size-3.5 shrink-0" />
          <span>Owner only. Every change made in the CRM and who made it. Entries can never be edited or deleted.</span>
        </p>
      </div>

      <ActivityLogFilters counts={log.counts} actionCounts={log.actionCounts} actors={log.actors} total={log.total} />

      <Card>
        <ActivityLogList rows={log.rows} liveStudentIds={log.liveStudentIds} filtered={Boolean(q || category || action || actor || from || to)} />
        {log.total ? (
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-4 py-2.5 text-[12.5px] text-ink-3">
            <span className="tabular">{first.toLocaleString("en-IN")}–{(first + log.rows.length - 1).toLocaleString("en-IN")} of {log.total.toLocaleString("en-IN")}</span>
            {pages > 1 ? (
              <nav aria-label="Pages" className="flex items-center gap-1.5">
                <PageLink href={pageHref(log.page - 1)} disabled={log.page <= 1} label="Previous page"><ChevronLeft /></PageLink>
                <span className="tabular px-1">Page {log.page} of {pages}</span>
                <PageLink href={pageHref(log.page + 1)} disabled={log.page >= pages} label="Next page"><ChevronRight /></PageLink>
              </nav>
            ) : null}
          </footer>
        ) : null}
      </Card>
    </div>
  );
}

function PageLink({ href, disabled, label, children }: { href: string; disabled: boolean; label: string; children: React.ReactNode }) {
  const cls = cn(buttonClasses("secondary", "icon"), "max-sm:size-10", disabled && "pointer-events-none opacity-45");
  return disabled ? <span aria-disabled className={cls} aria-label={label}>{children}</span> : <Link href={href} aria-label={label} className={cls}>{children}</Link>;
}
