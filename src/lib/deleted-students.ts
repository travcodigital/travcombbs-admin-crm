import "server-only";

import { requireOwner } from "@/lib/auth";
import { deletedLogFiltersSchema, istDayBounds, sanitizeLogSearch, type DeletedLogFilters } from "@/lib/auth-model";
import { createClient } from "@/lib/supabase/server";
import type { DeletedStudentLogRow } from "@/types/database";

export type DeletedStudentsLog = {
  rows: DeletedStudentLogRow[];
  total: number;
  page: number;
  pageSize: number;
  filters: DeletedLogFilters;
  /** Everyone who has deleted a student (for the "Deleted by" filter), from the log itself. */
  deleters: { id: string; name: string; email: string }[];
};

const PAGE_SIZE = 50;

/**
 * 052 Owner-only Deleted Students Log loader. requireOwner() throws CrmAuthError (401/403) for anyone else, and RLS
 * returns zero rows to non-owners regardless. Filters: search (student name / TRV ID), deleting user, IST date range
 * (inclusive calendar days). Invalid filter values are ignored rather than failing the page.
 */
export async function loadDeletedStudentsLog(raw: Record<string, unknown> = {}, page = 1): Promise<DeletedStudentsLog> {
  await requireOwner();
  const filters: DeletedLogFilters = {};
  for (const key of ["q", "deletedBy", "from", "to"] as const) {
    const one = deletedLogFiltersSchema.shape[key].safeParse(typeof raw[key] === "string" && raw[key] !== "" ? raw[key] : undefined);
    if (one.success && one.data !== undefined) filters[key] = one.data;
  }
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;

  const sb = await createClient();
  let query = sb.from("deleted_students_log").select("*", { count: "exact" });
  const term = sanitizeLogSearch(filters.q);
  if (term) query = query.or(`student_name.ilike."*${term}*",trv_id.ilike."*${term}*"`);
  if (filters.deletedBy) query = query.eq("deleted_by_user_id", filters.deletedBy);
  const { gte, lt } = istDayBounds(filters.from, filters.to);
  if (gte) query = query.gte("deleted_at", gte);
  if (lt) query = query.lt("deleted_at", lt);

  const from = (safePage - 1) * PAGE_SIZE;
  const [{ data, count, error }, people] = await Promise.all([
    query.order("deleted_at", { ascending: false }).order("id").range(from, from + PAGE_SIZE - 1),
    sb.from("deleted_students_log").select("deleted_by_user_id, deleted_by_name, deleted_by_email").limit(5000),
  ]);
  const failed = error ?? people.error;
  if (failed) throw new Error(`Could not load the Deleted Students Log (${failed.code}).`);

  const deleters = new Map<string, { id: string; name: string; email: string }>();
  for (const p of people.data ?? []) {
    if (p.deleted_by_user_id && !deleters.has(p.deleted_by_user_id)) {
      deleters.set(p.deleted_by_user_id, { id: p.deleted_by_user_id, name: p.deleted_by_name, email: p.deleted_by_email });
    }
  }
  return {
    rows: (data ?? []) as DeletedStudentLogRow[], total: count ?? 0, page: safePage, pageSize: PAGE_SIZE, filters,
    deleters: [...deleters.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}
