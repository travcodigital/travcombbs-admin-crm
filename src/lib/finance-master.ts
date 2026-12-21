import "server-only";

import { createClient } from "@/lib/supabase/server";
import {
  ALL_MASTER_CATEGORIES, buildMasterStudents, byCreatedAsc, isRelevantStudent, payingStudentIds,
  type FinanceMasterData, type MasterCategory, type RawBalance, type RawPayment, type RawStudent,
} from "@/lib/finance-master-model";

/**
 * Finance (/finance; /finance/master redirects here), read-only. Reads (1) the actual non-rejected payment records (v_payment_records),
 * (2) every relevant student (v_student_overview: tracked statuses, plus any student owning a record) and (3) their fee
 * balances (v_student_fee_balances, 029/032). Main sheets show Paid / Partial / Pending from those balances; money is
 * only ever the actual records — no record is fabricated for an unpaid fee and nothing is recomputed or stored.
 */

const ALL_CATEGORIES: MasterCategory[] = [...ALL_MASTER_CATEGORIES];
const PAGE = 1000;
/** Student ids per `in.(…)` filter, so the request URL stays well under PostgREST / proxy limits. */
const CHUNK = 150;

/** Reads every row of a PostgREST query in pages (the API caps one response at 1000 rows). */
export async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

export const chunks = <T,>(list: T[]) => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK));

export async function loadFinanceMaster(): Promise<{ ok: true; data: FinanceMasterData } | { ok: false; message: string }> {
  try {
    const db = await createClient();
    // 1. The actual logged transactions (logged = awaiting verification, confirmed = verified; rejected never).
    const paymentsRead: Promise<RawPayment[]> = readAll((from, to) => db.from("v_payment_records")
      .select("id, payment_ref, student_id, category, amount_usd, amount_inr, paid_on, paid_at, logged_at, payment_method, payment_channel, payment_mode, transaction_reference, remarks, status, payment_group_id")
      .in("category", ALL_CATEGORIES).neq("status", "rejected")
      .order("paid_on").order("logged_at").order("id").range(from, to));

    // 2. Every relevant student: tracked statuses (Pending shown) + any student owning an actual record.
    const overviewRead: Promise<RawStudent[]> = readAll((from, to) => db.from("v_student_overview")
      .select("id, student_code, full_name, status, intake, academic_year, university_id, university_name, university_short_name, country_name, created_at")
      .order("created_at").order("id").range(from, to));
    const [payments, overview] = await Promise.all([paymentsRead, overviewRead]);
    const paying = new Set(payingStudentIds(payments));
    // Oldest registration first (created_at ASC) — buildMasterStudents keeps this order for every sheet.
    const students = overview.filter((s) => isRelevantStudent(s.status, paying.has(s.id))).sort(byCreatedAsc);

    // 3. Their fee balances (applicability, settled state, remaining balance) — the only source of "Pending".
    const parts = await Promise.all(chunks(students.map((s) => s.id)).map((part) => readAll((from, to) => db.from("v_student_fee_balances")
      .select("student_id, fee_category, currency, applicable_fee, total_received, outstanding_balance, payment_status, is_optional")
      .in("student_id", part).in("fee_category", ALL_CATEGORIES).order("student_id").order("fee_category").range(from, to))));
    const balances = parts.flat() as RawBalance[];

    return { ok: true, data: { generatedAt: new Date().toISOString(), students: buildMasterStudents(students, balances, payments) } };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "The Finance sheets could not be loaded." };
  }
}
