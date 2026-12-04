import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

const BUCKETS = ["student-documents", "payment-receipts"] as const;
type Bucket = (typeof BUCKETS)[number];
const CHUNK = 100;

/**
 * Post-commit storage cleanup for delete_student_permanently (025). Paths come from the database as
 * "bucket/path". Storage RLS lets staff upload but never delete, so this system cleanup uses the
 * service-role client — only after the authorized, audited DB transaction has committed.
 * Missing or already-deleted objects are fine; failures are reported, never thrown.
 */
export async function purgeStorageObjects(paths: string[]): Promise<{ removed: number; failed: number }> {
  const byBucket = new Map<Bucket, string[]>();
  for (const full of paths) {
    const slash = full.indexOf("/");
    const bucket = full.slice(0, slash) as Bucket;
    const path = full.slice(slash + 1);
    if (slash <= 0 || !path || !BUCKETS.includes(bucket)) continue;
    byBucket.set(bucket, [...(byBucket.get(bucket) ?? []), path]);
  }
  if (!byBucket.size) return { removed: 0, failed: 0 };

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch (e) {
    console.warn("[storage-purge] admin client unavailable; storage objects left in place", e);
    return { removed: 0, failed: paths.length };
  }

  let removed = 0;
  let failed = 0;
  for (const [bucket, list] of byBucket) {
    for (let i = 0; i < list.length; i += CHUNK) {
      const chunk = list.slice(i, i + CHUNK);
      try {
        const { data, error } = await admin.storage.from(bucket).remove(chunk);
        if (error) {
          failed += chunk.length;
          console.warn(`[storage-purge] ${bucket}: ${error.message}`);
        } else removed += data?.length ?? 0; // objects that no longer existed are simply not returned
      } catch (e) {
        failed += chunk.length;
        console.warn(`[storage-purge] ${bucket}: remove failed`, e);
      }
    }
  }
  return { removed, failed };
}
