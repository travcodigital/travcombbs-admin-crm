import "server-only";

import { createClient } from "@/lib/supabase/server";
import { loadOnboardingOptions } from "@/lib/students";
import { groupDepartures, type DepartureBoardModel, type DepartureGroup, type DepartureStudent, type FlightItinerary } from "@/lib/departures-model";
import { buildDepartureXlsx, departureExportFileName } from "@/lib/departures-export";

export type DepartureBoard = DepartureBoardModel & { error: string | null };

const CHUNK = 120;
const chunks = <T,>(list: T[], size = CHUNK) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/**
 * 046 Departure board. Read-only, under the caller's RLS: every CURRENT itinerary (student_flight_itineraries, kept in
 * step with the 033/034 flight-ticket OCR by the database) plus the student contact columns the export needs, grouped
 * by the pure engine in departures-model.ts. Refunded students are left out (same scope as Visa Management).
 */
export async function loadDepartureBoard(): Promise<DepartureBoard> {
  const empty = (error: string): DepartureBoard => ({ error, groups: [], ungrouped: [], needsReview: [] });
  const supabase = await createClient();
  const itinRes = await supabase.from("student_flight_itineraries").select("*").eq("is_current", true).order("student_id").limit(10000);
  if (itinRes.error) return empty(itinRes.error.message);
  const itineraries = (itinRes.data ?? []) as FlightItinerary[];
  const ids = [...new Set(itineraries.map((i) => i.student_id))];

  const options = await loadOnboardingOptions();
  if (options.error) return empty(options.error);
  const countryCodeByUni = new Map(options.data.universities.map((u) => [u.id, u.countryCode]));

  const students = new Map<string, DepartureStudent>();
  for (const part of chunks(ids)) {
    const [overview, contacts] = await Promise.all([
      supabase.from("v_student_overview").select("id, student_code, full_name, status, university_id, university_short_name, country_name").in("id", part),
      supabase.from("students").select("id, phone, alternate_phone, guardian_phone, father_phone, mother_phone, passport_number, nationality").in("id", part),
    ]);
    const failed = overview.error ?? contacts.error;
    if (failed) return empty(failed.message);
    const contactBy = new Map((contacts.data ?? []).map((c) => [c.id, c]));
    for (const r of overview.data ?? []) {
      if (r.status === "refunded") continue;
      const c = contactBy.get(r.id);
      students.set(r.id, {
        id: r.id, name: r.full_name, code: r.student_code,
        phone: c?.phone ?? null,
        // 037: the Guardian field is now Alternative Number (alternate_phone; read-fallback guardian_phone).
        alternatePhone: c?.alternate_phone ?? c?.guardian_phone ?? null,
        fatherPhone: c?.father_phone ?? null, motherPhone: c?.mother_phone ?? null,
        passportNumber: c?.passport_number ?? null, nationality: c?.nationality ?? null,
        university: r.university_short_name, country: r.country_name, countryCode: countryCodeByUni.get(r.university_id) ?? "",
      });
    }
  }

  const records = itineraries.flatMap((itinerary) => {
    const student = students.get(itinerary.student_id);
    return student ? [{ student, itinerary }] : [];
  });
  return { error: null, ...groupDepartures(records) };
}

/** One Departure group's coordinator workbook, looked up by its signature on a fresh board. */
export async function exportDepartureGroup(signature: string): Promise<{ ok: true; fileName: string; bytes: Uint8Array; group: DepartureGroup } | { ok: false; error: string }> {
  const board = await loadDepartureBoard();
  if (board.error) return { ok: false, error: board.error };
  const group = board.groups.find((g) => g.signature === signature);
  if (!group) return { ok: false, error: "This departure group no longer exists. Refresh the board." };
  return { ok: true, fileName: departureExportFileName(group), bytes: await buildDepartureXlsx(group), group };
}
