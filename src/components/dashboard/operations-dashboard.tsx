"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CircleAlert } from "lucide-react";
import type { CommandCenterData } from "@/lib/command-center";
import { EmptyState } from "@/components/ui/empty-state";
import type { DashboardDocument, DashboardInterview, OperationsDashboard as Data } from "@/lib/dashboard";
import { DASHBOARD_TABS, isDashboardTab, type DashboardTab } from "@/components/shell/nav";
import { UnderlineTabs } from "@/components/ui/segmented-control";
import { HeaderDetails } from "@/components/shell/header-details";
import { dayKey } from "@/lib/utils";
import { DocumentsTab, EqeTab, InterviewsTab } from "./domain-tabs";
import { DocumentDrawer, InterviewDrawer, ScheduleInterviewDrawer } from "./drawers";
import { EmptyNotice, MetricRow } from "./overview-tab";
import { CommandCenter } from "./command-center";
import { CC_CARD } from "./cc-shared";

export function OperationsDashboard({ data, commandCenter }: {
  data: Data;
  commandCenter: { ok: true; data: CommandCenterData } | { ok: false; message: string };
}) {
  // The URL is the single source of truth for the active tab (sidebar links + shareable).
  const sp = useSearchParams();
  const raw = sp.get("tab");
  const tab: DashboardTab = isDashboardTab(raw) ? raw : "overview";

  const [doc, setDoc] = useState<DashboardDocument | null>(null);
  const [interview, setInterview] = useState<DashboardInterview | null>(null);
  const [scheduling, setScheduling] = useState(false);

  const studentsById = useMemo(() => new Map(data.students.map((s) => [s.id, s])), [data.students]);
  const now = useMemo(() => new Date(data.generated_at), [data.generated_at]);
  const today = dayKey(data.generated_at);

  function changeTab(next: DashboardTab) {
    const url = new URL(window.location.href);
    if (next === "overview") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }

  const counts: Partial<Record<DashboardTab, number>> = {
    interviews: data.kpis.interviews_scheduled,
    documents: data.kpis.docs_in_review,
  };

  return (
    <div>
      <HeaderDetails pathname="/" syncedAt={data.generated_at} />
      <div className="mb-4 flex min-w-0 items-center justify-between gap-2 border-b border-line max-sm:-mx-4 max-sm:-mt-2 max-sm:px-4 sm:mb-3">
        <UnderlineTabs className="min-w-0 flex-1 gap-5 sm:gap-3 [&>button]:h-11 max-sm:[&>button]:text-[14px] sm:[&>button]:h-8" value={tab} onChange={changeTab}
          items={DASHBOARD_TABS.map(t => ({ value: t.value, label: t.label, count: counts[t.value] || undefined }))} />
        <Link href="/finance" className="inline-flex h-10 shrink-0 items-center gap-1 max-sm:hidden sm:h-8 text-[13px] font-semibold text-accent">
          Finance <ArrowUpRight className="size-3.5" />
        </Link>
      </div>

      <div role="tabpanel" aria-label={tab} key={tab} className="animate-fade-in">
        {tab === "overview" ? (
          // One-view workspace: fills the viewport below the tab strip at lg+ (topbar 4.75rem + gutters + tabs ≈ 10rem).
          <div className="flex flex-col gap-4 sm:gap-3.5 lg:h-[calc(100dvh-10rem)] lg:min-h-[34rem] lg:overflow-hidden">
            {data.kpis.students_added === 0 ? <EmptyNotice /> : null}
            <MetricRow kpis={data.kpis} students={data.students} roster={data.kpi_roster} />
            {commandCenter.ok ? <CommandCenter data={commandCenter.data} /> : (
              <div className={`${CC_CARD} lg:flex-1`}>
                <EmptyState icon={<CircleAlert />} title="Command Center data unavailable" description={commandCenter.message} />
              </div>
            )}
          </div>
        ) : tab === "interviews" ? (
          <InterviewsTab interviews={data.interviews} studentsById={studentsById} generatedAt={data.generated_at} canSchedule onSchedule={() => setScheduling(true)} onOpen={setInterview} />
        ) : tab === "documents" ? (
          <DocumentsTab documents={data.documents} studentsById={studentsById} now={now} onOpen={setDoc} />
        ) : (
          <EqeTab students={data.students} now={now} />
        )}
      </div>

      <DocumentDrawer doc={doc} student={doc ? studentsById.get(doc.student_id) : undefined} onClose={() => setDoc(null)} />
      <InterviewDrawer interview={interview} student={interview ? studentsById.get(interview.student_id) : undefined} canEdit onClose={() => setInterview(null)} />
      <ScheduleInterviewDrawer open={scheduling} onClose={() => setScheduling(false)} students={data.students} today={today} />
    </div>
  );
}
