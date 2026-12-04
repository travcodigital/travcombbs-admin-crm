import type { Metadata } from "next";
import { CircleAlert } from "lucide-react";
import { z } from "zod";
import { requireStaff } from "@/lib/auth";
import { loadCockpit } from "@/lib/cockpit";
import { loadVisaBoard } from "@/lib/visa";
import { EmptyState } from "@/components/ui/empty-state";
import { VisaCommandCenter } from "@/components/visa/visa-command-center";

export const metadata: Metadata = { title: "Visa Management" };

export default async function VisaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [profile, params] = await Promise.all([requireStaff(), searchParams]);
  const raw = typeof params.student === "string" ? params.student : "";
  const studentId = z.uuid().safeParse(raw).success ? raw : null;
  // The board is read-only and set-based; the selected student's file reuses the Student Profile loader unchanged.
  const [board, detail] = await Promise.all([loadVisaBoard(), studentId ? loadCockpit(studentId) : Promise.resolve(null)]);
  if (board.error) {
    return (
      <div className="rounded-xl border border-line">
        <EmptyState icon={<CircleAlert />} title="Visa Management unavailable" description={board.error} />
      </div>
    );
  }
  return (
    <VisaCommandCenter students={board.students} countries={board.countries} universities={board.universities} today={board.today}
      selectedId={detail ? studentId : null} detail={detail} viewer={{ id: profile.id, role: profile.role }} />
  );
}
