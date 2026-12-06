import type { Metadata } from "next";
import { CircleAlert } from "lucide-react";
import { requireStaff } from "@/lib/auth";
import { loadDepartureBoard } from "@/lib/departures";
import { dayKey } from "@/lib/utils";
import { EmptyState } from "@/components/ui/empty-state";
import { DepartureManager } from "@/components/visa/departure-manager";

export const metadata: Metadata = { title: "Departure · Visa Management" };

/** 046 Departure board: current flight itineraries grouped into Departure 1…n, ungrouped and needs-review. */
export default async function DeparturePage() {
  await requireStaff();
  const board = await loadDepartureBoard();
  if (board.error) {
    return (
      <div className="rounded-xl border border-line">
        <EmptyState icon={<CircleAlert />} title="Departures unavailable" description={board.error} />
      </div>
    );
  }
  return <DepartureManager board={board} today={dayKey(new Date())} />;
}
