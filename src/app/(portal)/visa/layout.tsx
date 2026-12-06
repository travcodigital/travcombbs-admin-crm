import type { ReactNode } from "react";
import { VisaNav } from "@/components/visa/visa-nav";

/** /visa (Visa Management) and /visa/departure (Departure) share one compact section switch. No heading here. */
export default function VisaLayout({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-2.5">
      <VisaNav />
      {children}
    </div>
  );
}
