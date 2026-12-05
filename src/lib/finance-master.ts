import "server-only";

import { createClient } from "@/lib/supabase/server";
import {
  ALL_MASTER_CATEGORIES, buildMasterStudents, payingStudentIds,
  type FinanceMasterData, type MasterCategory, type RawBalance, type RawPayment, type RawStudent,
} from "@/lib/finance-master-model";

/**
 * Finance Master (/finance/master): a read-only LEDGER of actual logged payment transactions. It starts from the saved
 * records (v_payment_records, rejected ones excluded) and only then reads the students who own them; a student with no
 * logged payment is never fetched, so it can never become a row. Applicability / settled state comes from
 * v_student_fee_balances (029) for those students only — nothing is recomputed or stored separately.
 */

const ALL_CATEGORIES: MasterCategory[] = [...ALL_MASTER_CATEGORIES];
const PAGE = 1000;
/** Student ids per `in.(…)` filter, so the request URL stays well under PostgREST / proxy limits. */
const CHUNK = 150;

/** Reads every row of a PostgREST query in pages (the API caps one response at 1000 rows). */
async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

const chunks = <T,>(list: T[]) => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK));

export async function loadFinanceMaster(): Promise<{ ok: true; data: FinanceMasterData } | { ok: false; message: string }> {
  try {
    const db = await createClient();
    // 1. The actual logged transactions (logged = awaiting verification, confirmed = verified; rejected never).
    const payments: RawPayment[] = await readAll((from, to) => db.from("v_payment_records")
      .select("id, payment_ref, student_id, category, amount_usd, amount_inr, paid_on, paid_at, logged_at, payment_method, payment_channel, payment_mode, transaction_reference, remarks, status, payment_group_id")
      .in("category", ALL_CATEGORIES).neq("status", "rejected")
      .order("paid_on").order("logged_at").order("id").range(from, to));

    // 2. Only the students who own at least one of them.
    const ids = payingStudentIds(payments);
    const parts = await Promise.all(chunks(ids).map((part) => Promise.all([
      readAll((from, to) => db.from("v_student_overview")
        .select("id, student_code, full_name, status, intake, academic_year, university_id, university_name, university_short_name, country_name")
        .in("id", part).order("id").range(from, to)),
      readAll((from, to) => db.from("v_student_fee_balances")
        .select("student_id, fee_category, applicable_fee, total_received, payment_status, is_optional")
        .in("student_id", part).in("fee_category", ALL_CATEGORIES).order("student_id").order("fee_category").range(from, to)),
    ])));
    const students = (parts.flatMap(([s]) => s) as RawStudent[])
      .sort((a, b) => a.full_name.localeCompare(b.full_name) || a.id.localeCompare(b.id));
    const balances = parts.flatMap(([, b]) => b) as RawBalance[];

    return { ok: true, data: { generatedAt: new Date().toISOString(), students: buildMasterStudents(students, balances, payments) } };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "The Finance Master sheet could not be loaded." };
  }
}
