import type { Metadata } from "next";
import { withStaff } from "@/lib/auth";
import { loadDepartureBoard } from "@/lib/departures";
import { dayKey } from "@/lib/utils";
import { LoadError } from "@/components/ui/load-error";
import { DepartureManager } from "@/components/visa/departure-manager";

export const metadata: Metadata = { title: "Departure · Visa Management" };

/** 046 Departure board: current flight itineraries grouped into Departure 1…n, ungrouped and needs-review. */
export default async function DeparturePage() {
  const [, board] = await withStaff(loadDepartureBoard());
  if (board.error) {
    return <LoadError title="Departures unavailable" detail={board.error} />;
  }
  return <DepartureManager board={board} today={dayKey(new Date())} />;
}
