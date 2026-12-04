import type { Metadata } from "next";
import { CircleAlert } from "lucide-react";
import { requireStaff } from "@/lib/auth";
import { loadOnboardingOptions, loadStudentRows } from "@/lib/students";
import { loadRoster } from "@/lib/roster";
import { dayKey } from "@/lib/utils";
import { EmptyState } from "@/components/ui/empty-state";
import { StudentsHub } from "@/components/students/students-hub";

export const metadata: Metadata = { title: "Students" };

export default async function StudentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [, params, options, students] = await Promise.all([requireStaff(), searchParams, loadOnboardingOptions(), loadStudentRows()]);
  const roster = options.error || students.error ? null : await loadRoster(students.rows);
  const error = options.error ?? students.error ?? roster?.error;
  if (error || !roster) {
    return (
      <div className="rounded-xl border border-line">
        <EmptyState icon={<CircleAlert />} title="Students unavailable" description={error ?? "Unable to load students."} />
      </div>
    );
  }

  const one = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : "");
  return (
    <StudentsHub
      countries={options.data.countries}
      universities={options.data.universities}
      students={roster.rows}
      options={options.data}
      today={dayKey(new Date())}
      initial={{ q: one("q"), country: one("country"), university: one("university"), kpi: one("kpi"), stage: one("stage") }}
    />
  );
}
