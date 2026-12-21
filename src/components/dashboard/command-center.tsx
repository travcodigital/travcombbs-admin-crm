"use client";

import { useMemo, useState } from "react";
import type { CommandCenterData, StepBar } from "@/lib/command-center";
import { ActionQueue } from "./action-queue";
import { OperationalAnalytics } from "./operational-analytics";
import { WorkflowInsights } from "./workflow-insights";
import type { CcScopeState } from "./cc-shared";

/** Row 2 of the Command Center: queue (left) · drill-down analytics + step insights (right), all synced to one scope. */
export function CommandCenter({ data }: { data: CommandCenterData }) {
  const [scope, setScopeState] = useState<CcScopeState>({ country: null, university: null });
  const [cohort, setCohort] = useState<StepBar | null>(null);

  const setScope = (next: CcScopeState) => {
    setScopeState(next);
    setCohort(null);
  };

  const country = scope.country ? data.countries.find((c) => c.code === scope.country) : undefined;
  const university = scope.university ? data.universities.find((u) => u.id === scope.university) : undefined;
  const scopeKey = university ? `u:${university.id}` : country ? `c:${country.code}` : "all";
  const scopeLabel = university ? `${country?.name ?? university.countryCode} › ${university.shortName}` : country ? country.name : null;

  const queue = useMemo(() => data.queue.filter((i) =>
    (!scope.country || i.countryCode === scope.country) && (!scope.university || i.universityId === scope.university)),
  [data.queue, scope]);
  const cohortFilter = useMemo(() => (cohort ? { label: `${cohort.marker} · ${cohort.label}`, ids: new Set(cohort.studentIds) } : null), [cohort]);

  return (
    <div className="grid min-h-0 grid-cols-1 gap-4 sm:gap-3.5 lg:flex-1 lg:grid-cols-12">
      <div className="flex min-h-0 min-w-0 flex-col lg:col-span-5">
        <ActionQueue items={queue} generatedAt={data.generatedAt} scopeLabel={scopeLabel}
          onClearScope={() => setScope({ country: null, university: null })} cohort={cohortFilter} onClearCohort={() => setCohort(null)} />
      </div>
      <div className="flex min-h-0 min-w-0 flex-col gap-4 sm:gap-3.5 lg:col-span-7">
        <OperationalAnalytics countries={data.countries} universities={data.universities} stageMix={data.stageMix} scope={scope} onScope={setScope} />
        <WorkflowInsights insights={data.insights[scopeKey]} scopeLabel={scopeLabel ?? "All Countries"} selected={cohort?.key ?? null} onSelect={setCohort} />
      </div>
    </div>
  );
}
