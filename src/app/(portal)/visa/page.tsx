import type { Metadata } from "next";
import { z } from "zod";
import { withStaff } from "@/lib/auth";
import { loadCockpit } from "@/lib/cockpit";
import { loadVisaBoard } from "@/lib/visa";
import { LoadError } from "@/components/ui/load-error";
import { VisaCommandCenter } from "@/components/visa/visa-command-center";

export const metadata: Metadata = { title: "Visa Management" };

export default async function VisaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const raw = typeof params.student === "string" ? params.student : "";
  const studentId = z.uuid().safeParse(raw).success ? raw : null;
  // The board is read-only and set-based; the selected student's file reuses the Student Profile loader unchanged.
  const [profile, [board, detail]] = await withStaff(Promise.all([loadVisaBoard(), studentId ? loadCockpit(studentId) : null]));
  if (board.error) {
    return <LoadError title="Visa Management unavailable" detail={board.error} />;
  }
  return (
    <VisaCommandCenter students={board.students} countries={board.countries} universities={board.universities} today={board.today}
      selectedId={detail ? studentId : null} detail={detail} viewer={{ id: profile.id, role: profile.role }} />
  );
}
