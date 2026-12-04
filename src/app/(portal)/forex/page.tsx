import { requireStaff } from "@/lib/auth";
import { ForexCalculator } from "@/components/forex/forex-calculator";

export const metadata = { title: "Forex Calculator" };

export default async function ForexPage() {
  await requireStaff();
  return <ForexCalculator />;
}
