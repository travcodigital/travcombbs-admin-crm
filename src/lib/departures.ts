import "server-only";

import { createClient } from "@/lib/supabase/server";
import { loadOnboardingOptions } from "@/lib/students";
import { groupDepartures, type DepartureBoardModel, type DepartureGroup, type DepartureStudent, type FlightItinerary } from "@/lib/departures-model";
import { buildDepartureXlsx, departureExportFileName } from "@/lib/departures-export";

/** The 033 flight-ticket file an itinerary version was read from (opened through a 60 s signed URL). */
export type DepartureTicket = { id: string; fileName: string; storagePath: string; mimeType: string; uploadedAt: string };
export type DepartureBoard = DepartureBoardModel & {
  error: string | null;
  /** document_id → ticket file (current and replaced tickets alike). */
  tickets: Record<string, DepartureTicket>;
  /** student_id → earlier (non-current) itinerary versions, newest first — read-only history. */
  history: Record<string, FlightItinerary[]>;
};

const CHUNK = 120;
const chunks = <T,>(list: T[], size = CHUNK) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/**
 * 046 Departure board. Read-only, under the caller's RLS: every CURRENT itinerary (student_flight_itineraries, kept in
 * step with the 033/034 flight-ticket OCR by the database) plus the student contact columns the export needs, grouped
 * by the pure engine in departures-model.ts. Refunded students are left out (same scope as Visa Management).
 */
export async function loadDepartureBoard(): Promise<DepartureBoard> {
  const empty = (error: string): DepartureBoard => ({ error, groups: [], ungrouped: [], needsReview: [], tickets: {}, history: {} });
  const supabase = await createClient();
  const itineraries: FlightItinerary[] = [];
  for (let from = 0, page = 1000; ; from += page) {
    const { data, error } = await supabase.from("student_flight_itineraries").select("*").eq("is_current", true).order("id").range(from, from + page - 1);
    if (error) return empty(error.message);
    itineraries.push(...((data ?? []) as FlightItinerary[]));
    if ((data?.length ?? 0) < page) break;
  }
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

  // Earlier versions (history) and every ticket file any version points at.
  const history: Record<string, FlightItinerary[]> = {};
  const older: FlightItinerary[] = [];
  for (const part of chunks([...students.keys()])) {
    const { data, error } = await supabase.from("student_flight_itineraries").select("*").in("student_id", part).eq("is_current", false)
      .order("version", { ascending: false });
    if (error) return empty(error.message);
    older.push(...((data ?? []) as FlightItinerary[]));
  }
  for (const v of older) (history[v.student_id] ??= []).push(v);
  const docIds = [...new Set([...itineraries, ...older].map((i) => i.document_id).filter((id): id is string => Boolean(id)))];
  const tickets: Record<string, DepartureTicket> = {};
  for (const part of chunks(docIds)) {
    const { data, error } = await supabase.from("student_flight_tickets").select("id, file_name, storage_path, mime_type, created_at").in("id", part);
    if (error) return empty(error.message);
    for (const t of data ?? []) tickets[t.id] = { id: t.id, fileName: t.file_name, storagePath: t.storage_path, mimeType: t.mime_type, uploadedAt: t.created_at };
  }

  const records = itineraries.flatMap((itinerary) => {
    const student = students.get(itinerary.student_id);
    return student ? [{ student, itinerary }] : [];
  });
  return { error: null, ...groupDepartures(records), tickets, history };
}

/** One Departure group's coordinator workbook, looked up by its signature on a fresh board. */
export async function exportDepartureGroup(signature: string): Promise<{ ok: true; fileName: string; bytes: Uint8Array; group: DepartureGroup } | { ok: false; error: string }> {
  const board = await loadDepartureBoard();
  if (board.error) return { ok: false, error: board.error };
  const group = board.groups.find((g) => g.signature === signature);
  if (!group) return { ok: false, error: "This departure group no longer exists. Refresh the board." };
  return { ok: true, fileName: departureExportFileName(group), bytes: await buildDepartureXlsx(group), group };
}
