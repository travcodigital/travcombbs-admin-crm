import type { Metadata } from "next";
import { PaymentLogs } from "@/components/finance/payment-logs";
import { LoadError } from "@/components/ui/load-error";
import { withStaff } from "@/lib/auth";
import { loadPaymentLogs } from "@/lib/payment-logs";

export const metadata: Metadata = { title: "Payment Logs" };
// Always the live ledger: a payment saved on any student's Payments tab appears on the next visit.
export const dynamic = "force-dynamic";

export default async function PaymentLogsPage() {
  const [, result] = await withStaff(loadPaymentLogs());
  if (!result.ok) return <LoadError title="Payment Logs unavailable" detail={result.message} />;
  return <PaymentLogs data={result.data} />;
}
