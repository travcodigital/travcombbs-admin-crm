import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { CircleAlert } from "lucide-react";
import { requireStaff } from "@/lib/auth";
import { loadOperationsDashboard } from "@/lib/dashboard";
import { loadCommandCenterData } from "@/lib/command-center";
import { DashboardEnrollment } from "@/components/students/dashboard-enrollment";
import { loadOnboardingOptions } from "@/lib/students";
import { dayKey } from "@/lib/utils";
import { OperationsDashboard } from "@/components/dashboard/operations-dashboard";
import { EmptyState } from "@/components/ui/empty-state";

export const metadata: Metadata = { title: "Dashboard" };

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [, params] = await Promise.all([requireStaff(), searchParams]);
  if (params.tab === "payments") redirect("/finance");
  const [result, enrollment] = await Promise.all([loadOperationsDashboard(), loadOnboardingOptions()]);
  // Built on the same get_operations_dashboard payload as the KPI cards (students + visa flags), then its own parallel reads.
  const commandCenter = result.ok ? await loadCommandCenterData(result.data) : null;

  return (
    <>
      <DashboardEnrollment options={enrollment.data} today={dayKey(new Date())} error={enrollment.error} />
      {result.ok && commandCenter ? <OperationsDashboard data={result.data} commandCenter={commandCenter} /> : (
        <div className="rounded-xl border border-line">
          <EmptyState icon={<CircleAlert />} title="Dashboard data unavailable" description={result.ok ? "" : result.message} />
        </div>
      )}
    </>
  );
}
