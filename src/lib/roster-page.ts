// Plain module (unit-tested): validates the get_student_roster (054) envelope.
import type { RosterSource } from "@/lib/roster";

/**
 * `{ total, rows }` or null when the answer is not a complete roster page (null body, missing keys, rows missing
 * although the database counted students). Null is an ERROR for the caller, never an empty list.
 */
export function parseRosterPage(data: unknown, offset = 0): { total: number; rows: RosterSource[] } | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { total, rows } = data as { total?: unknown; rows?: unknown };
  if (typeof total !== "number" || !Array.isArray(rows)) return null;
  if (rows.some((r) => !r || typeof r !== "object" || !("overview" in r) || !Array.isArray((r as RosterSource).dms?.stages))) return null;
  if (!rows.length && total > offset) return null;
  return { total, rows: rows as RosterSource[] };
}
