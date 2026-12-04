import type { Metadata } from "next";
import { CircleAlert } from "lucide-react";
import { FinanceMaster } from "@/components/finance/finance-master";
import { EmptyState } from "@/components/ui/empty-state";
import { requireStaff } from "@/lib/auth";
import { loadFinanceMaster } from "@/lib/finance-master";

export const metadata: Metadata = { title: "Finance Master" };
// Always read the live ledger: a payment saved on any student's Payments tab shows on the next visit.
export const dynamic = "force-dynamic";

export default async function FinanceMasterPage() {
  await requireStaff();
  const result = await loadFinanceMaster();
  if (!result.ok) {
    return <EmptyState icon={<CircleAlert />} title="Finance Master unavailable" description={result.message} />;
  }
  return <FinanceMaster data={result.data} />;
}
