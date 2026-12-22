import "server-only";

import { requireOwner } from "@/lib/auth";
import { ACTIVITY_PAGE_SIZE, activityFeedArgs, parseActivityFilters, type ActivityFilters } from "@/lib/activity-log-model";
import { createClient } from "@/lib/supabase/server";
import type { SystemActivityFeed } from "@/types/database";

/** `counts` = entries per category under the other filters; `actors` = everyone in the log (the "Performed by" filter). */
export type ActivityLogPage = SystemActivityFeed & { page: number; pageSize: number; filters: ActivityFilters };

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
  const { data, error } = await sb.rpc("get_system_activity_feed", activityFeedArgs(filters, safePage));
  if (error || !data) throw new Error(`Could not load the Activity Logs (${error?.code ?? "no data"}).`);
  return { ...data, page: safePage, pageSize: ACTIVITY_PAGE_SIZE, filters };
}
