import type { Metadata } from "next";
import { CircleAlert } from "lucide-react";
import { PaymentLogs } from "@/components/finance/payment-logs";
import { EmptyState } from "@/components/ui/empty-state";
import { requireStaff } from "@/lib/auth";
import { loadPaymentLogs } from "@/lib/payment-logs";

export const metadata: Metadata = { title: "Payment Logs" };
// Always the live ledger: a payment saved on any student's Payments tab appears on the next visit.
export const dynamic = "force-dynamic";

export default async function PaymentLogsPage() {
  await requireStaff();
  const result = await loadPaymentLogs();
  if (!result.ok) return <EmptyState icon={<CircleAlert />} title="Payment Logs unavailable" description={result.message} />;
  return <PaymentLogs data={result.data} />;
}
