import { redirect } from "next/navigation";

/** Refunds now live under Settings → Refunds; old links land there (receipts stay at /refunds/:id/receipt). */
export default function RefundsPage() {
  redirect("/settings?tab=refunds");
}
