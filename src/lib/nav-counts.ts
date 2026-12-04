import "server-only";

import { createClient } from "@/lib/supabase/server";

export type NavCounts = { payments: number; refunds: number };

/** Cheap RLS-scoped head counts for the sidebar badges (read-only; zeros on any error). */
export async function loadNavCounts(): Promise<NavCounts> {
  try {
    const supabase = await createClient();
    const [payments, refunds] = await Promise.all([
      supabase.from("payment_transactions").select("id", { count: "exact", head: true }).eq("status", "pending_verification"),
      supabase.from("students").select("id", { count: "exact", head: true }).eq("status", "refunded"),
    ]);
    return { payments: payments.count ?? 0, refunds: refunds.count ?? 0 };
  } catch {
    return { payments: 0, refunds: 0 };
  }
}
