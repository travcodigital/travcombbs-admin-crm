import "server-only";

import { requireOwner } from "@/lib/auth";
import {
  ACTIVITY_COUNTED_ACTIONS, ACTIVITY_PAGE_SIZE, activityFeedArgs, activityStudentId, parseActivityFilters, type ActivityCountedAction, type ActivityFilters,
} from "@/lib/activity-log-model";
import { createClient } from "@/lib/supabase/server";
import type { CrmRole, SystemActivityFeed } from "@/types/database";

/**
 * `counts` = entries per category and `actionCounts` = entries of the two student actions, both under the other filters
 * only (never narrowed by the chosen category / action), so every pill keeps its live number. `actors` = everyone in the
 * log. `liveStudentIds` = the students on this page that still exist (the only ones a row may link to).
 */
export type ActivityLogPage = Omit<SystemActivityFeed, "actors"> & {
  actors: (SystemActivityFeed["actors"][number] & { role: CrmRole })[];
  actionCounts: Record<ActivityCountedAction, number>;
  liveStudentIds: string[];
  page: number;
  pageSize: number;
  filters: ActivityFilters;
};

/**
 * 055 Owner-only Activity Logs loader. requireOwner() throws CrmAuthError (401 / 403) for anyone else before anything is
 * read; the RPC refuses non-owners again and RLS gives them zero rows. A failed read throws, so it is never shown as an
 * empty log. Filters: q (student / TRV ID / user / summary), category, action, actor, from / to (inclusive IST days).
 */
export async function loadActivityLogs(raw: Record<string, unknown> = {}, page = 1): Promise<ActivityLogPage> {
  await requireOwner();
  const filters = parseActivityFilters(raw);
  const safePage = Number.isInteger(page) && page > 0 && page <= 100_000 ? page : 1;
  const sb = await createClient();
  const read = async (f: ActivityFilters, at = 1, size = 1) => {
    const { data, error } = await sb.rpc("get_system_activity_feed", activityFeedArgs(f, at, size));
    if (error || !data) throw new Error(`Could not load the Activity Logs (${error?.code ?? "no data"}).`);
    return data;
  };

  // The feed counts per category but after the action filter, so the pills' numbers need their own (one-row) reads.
  const others: ActivityFilters = { ...filters, category: undefined, action: undefined };
  const [owners, feed, unnarrowed, ...actionFeeds] = await Promise.all([
    sb.from("profiles").select("id").eq("crm_role", "owner"),
    read(filters, safePage, ACTIVITY_PAGE_SIZE),
    filters.action ? read(others) : null,
    ...ACTIVITY_COUNTED_ACTIONS.map((action) => read({ ...others, action })),
  ]);

  if (owners.error) throw new Error(`Could not load the Activity Logs (${owners.error.code}).`);
  const ownerIds = new Set(owners.data.map((o) => o.id));

  const studentIds = [...new Set(feed.rows.map(activityStudentId).filter((id) => id !== null))];
  let liveStudentIds: string[] = [];
  if (studentIds.length) {
    const { data, error } = await sb.from("students").select("id").in("id", studentIds);
    // Links are an extra: without this answer the rows still show, just not clickable through to the profile.
    if (error) console.error("[activity-logs] student link check failed", error.code);
    liveStudentIds = (data ?? []).map((s) => s.id);
  }

  return {
    ...feed,
    counts: (unnarrowed ?? feed).counts,
    actionCounts: Object.fromEntries(ACTIVITY_COUNTED_ACTIONS.map((a, i) => [a, actionFeeds[i].total])) as Record<ActivityCountedAction, number>,
    // The person's role today; each row keeps the role they had at the time (actor_role).
    actors: feed.actors.map((a) => ({ ...a, role: ownerIds.has(a.id) ? "owner" : "admin" })),
    liveStudentIds, page: safePage, pageSize: ACTIVITY_PAGE_SIZE, filters,
  };
}
