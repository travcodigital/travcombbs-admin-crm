import { redirect } from "next/navigation";
import { requireOwnerPage } from "@/lib/auth";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The former Deleted Students Log: old bookmarks open Activity Logs on "Student Deleted", keeping their filters. Owner only. */
export default async function DeletedStudentsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireOwnerPage();
  const sp = await searchParams;
  const next = new URLSearchParams({ action: "student.deleted" });
  for (const [from, to] of [["q", "q"], ["deletedBy", "actor"], ["from", "from"], ["to", "to"]] as const) {
    const value = sp[from];
    if (typeof value === "string" && value) next.set(to, value);
  }
  redirect(`/activity-logs?${next}`);
}
