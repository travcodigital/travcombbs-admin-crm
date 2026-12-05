import "server-only";
import { createClient } from "@/lib/supabase/server";
import { dayKey } from "@/lib/utils";
import type { RefundRow } from "@/types/database";

export type RefundRegisterRow = RefundRow & { passport_number: string | null };

/** Refunds Register data (Settings → Refunds): the current refunds RPC + this month's key for the month filter. */
export async function loadRefundRegister(): Promise<{ rows: RefundRegisterRow[]; month: string }> {
  const sb = await createClient();
  const { data } = await sb.rpc("get_current_refunds").throwOnError();
  return { rows: data as unknown as RefundRegisterRow[], month: dayKey(new Date()).slice(0, 7) };
}
