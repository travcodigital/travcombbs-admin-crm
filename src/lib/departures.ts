import "server-only";

import { createClient } from "@/lib/supabase/server";
import { readAll, chunks } from "@/lib/finance-master";
import { loadUniversityDirectory } from "@/lib/students";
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

/**
 * 046 Departure board. Read-only, under the caller's RLS: every CURRENT itinerary (student_flight_itineraries, kept in
 * step with the 033/034 flight-ticket OCR by the database) plus the student contact columns the export needs, grouped
 * by the pure engine in departures-model.ts. Refunded students are left out (same scope as Visa Management).
 */
export async function loadDepartureBoard(): Promise<DepartureBoard> {
  const empty = (error: string): DepartureBoard => ({ error, groups: [], ungrouped: [], needsReview: [], tickets: {}, history: {} });
  const supabase = await createClient();
  try {
    // Every version (current + history) and the university directory, then the students and ticket files they point at.
    const [versions, options] = await Promise.all([
      readAll<FlightItinerary>((from, to) => supabase.from("student_flight_itineraries").select("*").order("version", { ascending: false }).order("id").range(from, to)),
      loadUniversityDirectory(),
    ]);
    if (options.error) return empty(options.error);
    const itineraries = versions.filter((v) => v.is_current).sort((a, b) => (a.id < b.id ? -1 : 1));
    const countryCodeByUni = new Map(options.universities.map((u) => [u.id, u.countryCode]));
    const docIds = [...new Set(versions.map((i) => i.document_id).filter((id): id is string => Boolean(id)))];

    const [people, files] = await Promise.all([
      Promise.all(chunks([...new Set(itineraries.map((i) => i.student_id))]).map((part) => Promise.all([
        supabase.from("v_student_overview").select("id, student_code, full_name, status, university_id, university_short_name, country_name").in("id", part),
        supabase.from("students").select("id, phone, alternate_phone, guardian_phone, father_phone, mother_phone, passport_number, nationality").in("id", part),
      ]))),
      Promise.all(chunks(docIds).map((part) => supabase.from("student_flight_tickets").select("id, student_id, file_name, storage_path, mime_type, created_at").in("id", part))),
    ]);

    const students = new Map<string, DepartureStudent>();
    for (const [overview, contacts] of people) {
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

    // Earlier versions (history, newest first) and the ticket files, of the students on the board only.
    const history: Record<string, FlightItinerary[]> = {};
    for (const v of versions) if (!v.is_current && students.has(v.student_id)) (history[v.student_id] ??= []).push(v);
    const tickets: Record<string, DepartureTicket> = {};
    for (const { data, error } of files) {
      if (error) return empty(error.message);
      for (const t of data ?? []) if (students.has(t.student_id)) tickets[t.id] = { id: t.id, fileName: t.file_name, storagePath: t.storage_path, mimeType: t.mime_type, uploadedAt: t.created_at };
    }

    const records = itineraries.flatMap((itinerary) => {
      const student = students.get(itinerary.student_id);
      return student ? [{ student, itinerary }] : [];
    });
    return { error: null, ...groupDepartures(records), tickets, history };
  } catch (cause) {
    return empty(cause instanceof Error ? cause.message : "Departures could not be loaded.");
  }
}

/** One Departure group's coordinator workbook, looked up by its signature on a fresh board. */
export async function exportDepartureGroup(signature: string): Promise<{ ok: true; fileName: string; bytes: Uint8Array; group: DepartureGroup } | { ok: false; error: string }> {
  const board = await loadDepartureBoard();
  if (board.error) return { ok: false, error: board.error };
  const group = board.groups.find((g) => g.signature === signature);
  if (!group) return { ok: false, error: "This departure group no longer exists. Refresh the board." };
  return { ok: true, fileName: departureExportFileName(group), bytes: await buildDepartureXlsx(group), group };
}
