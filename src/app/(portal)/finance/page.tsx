import type { Metadata } from "next";
import { FinanceMaster } from "@/components/finance/finance-master";
import { LoadError } from "@/components/ui/load-error";
import { withStaff } from "@/lib/auth";
import { loadFinanceMaster } from "@/lib/finance-master";

export const metadata: Metadata = { title: "Finance" };
// Always read the live ledger: a payment saved on any student's Payments tab shows on the next visit.
export const dynamic = "force-dynamic";

export default async function FinancePage() {
  const [, result] = await withStaff(loadFinanceMaster());
  if (!result.ok) {
    return <LoadError title="Finance unavailable" detail={result.message} />;
  }
  return <FinanceMaster data={result.data} />;
}
