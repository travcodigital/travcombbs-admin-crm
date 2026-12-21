import "server-only";

import { chunks, readAll } from "@/lib/finance-master";
import type { LogStudent, RawLogRecord } from "@/lib/payment-logs-model";
import { createClient } from "@/lib/supabase/server";

/**
 * Payment Logs (/finance/logs), read-only. Reads the actual payment records (v_payment_records, rejected excluded), the
 * students they belong to (v_student_overview) and staff names (profiles). Rows are built on the client with
 * buildPaymentLogs (combined payments grouped once, no synthetic rows); nothing is stored or recomputed.
 */
export type PaymentLogsData = { generatedAt: string; records: RawLogRecord[]; students: LogStudent[]; staff: Record<string, string> };

export async function loadPaymentLogs(): Promise<{ ok: true; data: PaymentLogsData } | { ok: false; message: string }> {
  try {
    const db = await createClient();
    const profilesRead = db.from("profiles").select("id, full_name, email");
    const [records, { data: profiles, error }] = await Promise.all([readAll<RawLogRecord>((from, to) => db.from("v_payment_records")
      .select("id, payment_ref, student_id, category, amount_usd, amount_inr, exchange_rate, paid_on, paid_at, logged_at, logged_by, payment_method, payment_channel, payment_mode, transaction_reference, remarks, status, confirmed_at, confirmed_by, receipt_path, receipt_file_name, legacy_receipt_path, payment_group_id")
      .neq("status", "rejected")
      .order("paid_on", { ascending: false }).order("logged_at", { ascending: false }).order("id").range(from, to)), profilesRead]);
    if (error) throw new Error(error.message);

    const ids = [...new Set(records.map((r) => r.student_id))];
    const parts = await Promise.all(chunks(ids).map((part) => readAll((from, to) => db.from("v_student_overview")
      .select("id, student_code, full_name, university_id, university_name, university_short_name, country_name")
      .in("id", part).order("id").range(from, to))));
    const students: LogStudent[] = parts.flat().map((s) => ({
      id: s.id, code: s.student_code, name: s.full_name, country: s.country_name, universityId: s.university_id,
      university: s.university_name, universityShort: s.university_short_name,
    }));

    const staff = Object.fromEntries((profiles ?? []).map((p) => [p.id, p.full_name || p.email || "Staff"]));

    return { ok: true, data: { generatedAt: new Date().toISOString(), records, students, staff } };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Payment Logs could not be loaded." };
  }
}
