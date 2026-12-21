import type { Metadata } from "next";
import { withStaff } from "@/lib/auth";
import { loadOnboardingOptions } from "@/lib/students";
import { loadStudentRoster } from "@/lib/roster";
import { dayKey } from "@/lib/utils";
import { LoadError } from "@/components/ui/load-error";
import { StudentsHub } from "@/components/students/students-hub";

export const metadata: Metadata = { title: "Students" };

export default async function StudentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [, [params, options, roster]] = await withStaff(Promise.all([searchParams, loadOnboardingOptions(), loadStudentRoster()]));
  // A failed read is an error with Retry. The hub (and its "No students yet") only ever sees a confirmed list.
  const error = roster.error ?? options.error;
  if (error) return <LoadError title="Students could not be loaded" detail={error} />;

  const one = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : "");
  const initial = { q: one("q"), country: one("country"), university: one("university"), kpi: one("kpi"), stage: one("stage") };
  return (
    // Keyed by the link's filters: following a link with other filters (or none) starts from those, not the old ones.
    <StudentsHub
      key={JSON.stringify(initial)}
      countries={options.data.countries}
      universities={options.data.universities}
      students={roster.rows}
      options={options.data}
      today={dayKey(new Date())}
      initial={initial}
    />
  );
}
