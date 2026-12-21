import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { withStaff } from "@/lib/auth";
import { loadOperationsDashboard } from "@/lib/dashboard";
import { loadCommandCenterData, loadCommandCenterReference } from "@/lib/command-center";
import { DashboardEnrollment } from "@/components/students/dashboard-enrollment";
import { loadOnboardingOptions } from "@/lib/students";
import { dayKey } from "@/lib/utils";
import { OperationsDashboard } from "@/components/dashboard/operations-dashboard";
import { LoadError } from "@/components/ui/load-error";

export const metadata: Metadata = { title: "Dashboard" };

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  if (params.tab === "payments") redirect("/finance");
  const [, [result, enrollment, reference]] = await withStaff(Promise.all([loadOperationsDashboard(), loadOnboardingOptions(), loadCommandCenterReference()]));
  // Built on the same get_operations_dashboard payload as the KPI cards (students + visa flags), then its own parallel reads.
  const commandCenter = result.ok ? await loadCommandCenterData(result.data, reference) : null;

  return (
    <>
      <DashboardEnrollment options={enrollment.data} today={dayKey(new Date())} error={enrollment.error} />
      {result.ok && commandCenter ? <OperationsDashboard data={result.data} commandCenter={commandCenter} /> : (
        <LoadError title="Dashboard data unavailable" detail={result.ok ? null : result.message} />
      )}
    </>
  );
}
