import type { ReactNode } from "react";
import { FinanceNav } from "@/components/finance/finance-nav";

/** /finance (payment sheets) and /finance/logs (Payment Logs) share one compact header + sub-nav. */
export default function FinanceLayout({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-3">
      <FinanceNav />
      {children}
    </div>
  );
}
