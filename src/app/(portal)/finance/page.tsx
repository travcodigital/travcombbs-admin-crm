import type { Metadata } from "next";
import { CircleAlert } from "lucide-react";
import { FinanceHub } from "@/components/finance/finance-hub";
import { EmptyState } from "@/components/ui/empty-state";
import { requireStaff } from "@/lib/auth";
import type { FinanceSnapshot } from "@/lib/finance";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Finance" };

export default async function FinancePage() {
  await requireStaff();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_finance_dashboard");
  if (error || !data) {
    return <EmptyState icon={<CircleAlert />} title="Finance unavailable"
      description={error?.code === "PGRST202" ? "Apply migration 006_finance_hub.sql to enable Finance." : "The financial snapshot could not be loaded."} />;
  }
  return <FinanceHub snapshot={data as unknown as FinanceSnapshot} />;
}
