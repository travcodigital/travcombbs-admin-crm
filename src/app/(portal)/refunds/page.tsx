import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { dayKey } from "@/lib/utils";
import { RefundRegister } from "@/components/students/refund-register";
import type { RefundRow } from "@/types/database";

export const metadata = { title: "Refunds" };

export default async function RefundsPage() {
  await requireStaff();
  const sb = await createClient();
  const { data } = await sb.rpc("get_current_refunds").throwOnError();
  return <RefundRegister rows={data as unknown as (RefundRow & { passport_number: string | null })[]} month={dayKey(new Date()).slice(0,7)} />;
}
