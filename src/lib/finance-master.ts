import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { CurrencyCode } from "@/types/database";
import {
  ALL_MASTER_CATEGORIES,
  type FinanceMasterData, type MasterCategory, type MasterCell, type MasterPayment, type MasterStudent,
} from "@/lib/finance-master-model";

/**
 * Finance Master (/finance/master): a read-only, per-student × per-category sheet built from the SAME live views
 * the student Payments tab reads (get_student_dms → v_student_fee_balances + v_payment_records), so anything
 * recorded, edited or partially paid there shows here on the next render. No state is recomputed: status,
 * applicable fee and verified total come straight from v_student_fee_balances (029).
 */

const ALL_CATEGORIES: MasterCategory[] = [...ALL_MASTER_CATEGORIES];

const PAGE = 1000;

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

const cents = (n: number | null | undefined) => Math.round(Number(n ?? 0) * 100);
const num = (n: number | string | null | undefined) => (n === null || n === undefined ? null : Number(n));

export async function loadFinanceMaster(): Promise<{ ok: true; data: FinanceMasterData } | { ok: false; message: string }> {
  try {
    const db = await createClient();
    const [students, balances, payments] = await Promise.all([
      readAll((from, to) => db.from("v_student_overview")
        .select("id, student_code, full_name, status, intake, academic_year, university_id, university_name, university_short_name, country_name")
        .order("full_name").order("id").range(from, to)),
      readAll((from, to) => db.from("v_student_fee_balances")
        .select("student_id, fee_category, currency, applicable_fee, is_revised, total_received, outstanding_balance, payment_status, is_optional")
        .in("fee_category", ALL_CATEGORIES).order("student_id").order("fee_category").range(from, to)),
      readAll((from, to) => db.from("v_payment_records")
        .select("id, payment_ref, student_id, category, amount_usd, amount_inr, ledger_amount, ledger_currency, paid_on, paid_at, logged_at, payment_method, payment_channel, payment_mode, transaction_reference, remarks, status, payment_group_id")
        .in("category", ALL_CATEGORIES).order("paid_on").order("logged_at").order("id").range(from, to)),
    ]);

    const balanceOf = new Map(balances.map((b) => [`${b.student_id}:${b.fee_category}`, b]));
    const paymentsOf = new Map<string, MasterPayment[]>();
    for (const p of payments) {
      if (!p.category) continue;
      const key = `${p.student_id}:${p.category}`;
      const list = paymentsOf.get(key) ?? [];
      list.push({
        id: p.id, category: p.category as MasterCategory, payment_ref: p.payment_ref, amount_usd: num(p.amount_usd), amount_inr: num(p.amount_inr),
        ledger_amount: Number(p.ledger_amount), ledger_currency: p.ledger_currency, paid_on: p.paid_on, paid_at: p.paid_at,
        logged_at: p.logged_at, group_id: p.payment_group_id ?? null, payment_method: p.payment_method, payment_channel: p.payment_channel, payment_mode: p.payment_mode,
        reference_number: p.transaction_reference, notes: p.remarks, status: p.status,
      });
      paymentsOf.set(key, list);
    }

    const rows: MasterStudent[] = students.map((s) => {
      const cells = {} as Record<MasterCategory, MasterCell>;
      for (const category of ALL_CATEGORIES) {
        const b = balanceOf.get(`${s.id}:${category}`);
        const list = paymentsOf.get(`${s.id}:${category}`) ?? [];
        const verified = list.filter((p) => p.status === "confirmed");
        const expected = num(b?.applicable_fee);
        const received = Number(b?.total_received ?? 0);
        const optional = Boolean(b?.is_optional);
        cells[category] = {
          category,
          applicable: Boolean(b),
          currency: (b?.currency ?? "INR") as CurrencyCode,
          expected,
          received,
          optional,
          notBilled: optional && received <= 0 && (expected === null || expected <= 0),
          outstanding: Number(b?.outstanding_balance ?? 0),
          isRevised: Boolean(b?.is_revised),
          status: b?.payment_status ?? "pending",
          receivedUsd: verified.reduce((n, p) => n + cents(p.amount_usd), 0) / 100,
          receivedInr: verified.reduce((n, p) => n + cents(p.amount_inr), 0) / 100,
          payments: [...list.filter((p) => p.status !== "rejected"), ...list.filter((p) => p.status === "rejected")],
        };
      }
      const intake = [s.intake, s.academic_year].filter(Boolean).join(" · ") || null;
      return {
        id: s.id, code: s.student_code, name: s.full_name, status: s.status, universityId: s.university_id,
        university: s.university_name, universityShort: s.university_short_name, country: s.country_name, intake, cells,
      };
    });
    return { ok: true, data: { generatedAt: new Date().toISOString(), students: rows } };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "The Finance Master sheet could not be loaded." };
  }
}
