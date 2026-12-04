// Plain (server + client) module: 033 flight-ticket / visa OCR records — types, editable fields and formatters.

export type TravelDocType = "flight_ticket" | "visa";
export type OcrStatus = "pending" | "extracted" | "manual" | "failed";

type RecordMeta = {
  id: string; student_id: string; storage_path: string; file_name: string; mime_type: string; is_current: boolean;
  ocr_status: OcrStatus; ocr_error: string | null; created_by: string | null; updated_by: string | null;
  created_at: string; updated_at: string;
};

export const FLIGHT_FIELD_KEYS = [
  "passenger_name", "airline", "flight_number", "pnr", "ticket_number", "departure_city", "departure_airport_code",
  "departure_datetime", "arrival_city", "arrival_airport_code", "arrival_datetime", "terminal", "baggage_allowance", "layover_summary",
] as const;
export const VISA_FIELD_KEYS = [
  "holder_name", "visa_number", "passport_number", "destination_country", "visa_type", "entries", "issue_date", "start_date", "expiry_date",
  "duration_of_stay", "issuing_authority",
] as const;
export const VISA_ENTRIES = ["Single", "Double", "Multiple"] as const;

/** 034: one flight leg. Times are local airport times ('YYYY-MM-DDTHH:MM:SS', no zone); the final leg has no layover. */
export const SEGMENT_KEYS = [
  "airline", "flight_number", "departure_city", "departure_airport_code", "departure_datetime", "departure_terminal",
  "arrival_city", "arrival_airport_code", "arrival_datetime", "arrival_terminal", "flight_duration", "layover_after",
] as const;
export type FlightSegment = { [K in (typeof SEGMENT_KEYS)[number]]: string | null };
export const MAX_SEGMENTS = 8;

export type FlightTicketFields = { [K in (typeof FLIGHT_FIELD_KEYS)[number]]: string | null };
export type VisaFields = { [K in (typeof VISA_FIELD_KEYS)[number]]: string | null };
/**
 * Row as returned by the 033 RPCs (raw OCR payload omitted). Flight times are local airport times, no zone.
 * 034: `segments` holds every leg; the 033 columns stay the journey summary (first departure → final arrival).
 */
export type FlightTicket = RecordMeta & FlightTicketFields & { segments: FlightSegment[] };
export type VisaRecord = RecordMeta & VisaFields;
export type TravelDocRecord<T extends TravelDocType> = T extends "flight_ticket" ? FlightTicket : VisaRecord;
/** Table rows also carry the raw OCR JSON. */
export type FlightTicketRow = FlightTicket & { ocr_raw_json: unknown };
export type VisaRecordRow = VisaRecord & { ocr_raw_json: unknown };

export type FieldKind = "text" | "code" | "datetime" | "date" | "entries";
export type FieldDef<K extends string> = { key: K; label: string; kind: FieldKind; placeholder?: string; wide?: boolean };

export const FLIGHT_FIELDS: FieldDef<keyof FlightTicketFields>[] = [
  { key: "passenger_name", label: "Passenger name", kind: "text", placeholder: "As printed on the ticket", wide: true },
  { key: "airline", label: "Airline", kind: "text", placeholder: "Air Arabia" },
  { key: "flight_number", label: "Flight no.", kind: "code", placeholder: "G9 463" },
  { key: "pnr", label: "PNR", kind: "code", placeholder: "ABC123" },
  { key: "ticket_number", label: "Ticket no.", kind: "code", placeholder: "514-2345678901" },
  { key: "departure_city", label: "Departure city", kind: "text", placeholder: "New Delhi" },
  { key: "departure_airport_code", label: "From (IATA)", kind: "code", placeholder: "DEL" },
  { key: "departure_datetime", label: "Departure (local time)", kind: "datetime" },
  { key: "arrival_city", label: "Arrival city", kind: "text", placeholder: "Tbilisi" },
  { key: "arrival_airport_code", label: "To (IATA)", kind: "code", placeholder: "TBS" },
  { key: "arrival_datetime", label: "Arrival (local time)", kind: "datetime" },
  { key: "terminal", label: "Terminal", kind: "text", placeholder: "T3" },
  { key: "baggage_allowance", label: "Baggage", kind: "text", placeholder: "30 kg check-in · 7 kg cabin" },
  { key: "layover_summary", label: "Layover", kind: "text", placeholder: "Sharjah (SHJ) · 2h 10m", wide: true },
];
export const VISA_FIELDS: FieldDef<keyof VisaFields>[] = [
  { key: "holder_name", label: "Holder name", kind: "text", placeholder: "As printed on the visa", wide: true },
  { key: "visa_number", label: "Visa number", kind: "code", placeholder: "D1234567" },
  { key: "passport_number", label: "Passport number", kind: "code", placeholder: "P1234567" },
  { key: "destination_country", label: "Destination country", kind: "text", placeholder: "Georgia" },
  { key: "visa_type", label: "Visa type", kind: "text", placeholder: "D3 · Study" },
  { key: "entries", label: "Entries", kind: "entries" },
  { key: "duration_of_stay", label: "Duration of stay", kind: "text", placeholder: "365 days" },
  { key: "issue_date", label: "Issue date", kind: "date" },
  { key: "start_date", label: "Start Date (Valid From)", kind: "date" },
  { key: "expiry_date", label: "Expiry date", kind: "date" },
  { key: "issuing_authority", label: "Issuing authority", kind: "text", placeholder: "Embassy of Georgia, New Delhi", wide: true },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LOCAL_DT = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/;

/** "2027-02-10T04:15:00" → { date: "10 Feb 2027", time: "04:15" } — printed as on the ticket (no time-zone shift). */
export function splitLocalDateTime(value: string | null | undefined) {
  const m = value ? LOCAL_DT.exec(value) : null;
  if (!m) return null;
  return { date: `${m[3]} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`, time: m[4] ? `${m[4]}:${m[5]}` : null };
}
/** "2027-01-05" → "05 Jan 2027" (calendar date, no time-zone shift). */
export function formatPlainDate(value: string | null | undefined) {
  return splitLocalDateTime(value)?.date ?? null;
}
/** Value for <input type="datetime-local"> / <input type="date">. */
export function toInputValue(kind: FieldKind, value: string | null) {
  if (!value) return "";
  if (kind === "datetime") return LOCAL_DT.exec(value)?.[4] ? value.slice(0, 16).replace(" ", "T") : value.slice(0, 10) + "T00:00";
  if (kind === "date") return value.slice(0, 10);
  return value;
}

// ---------------------------------------------------------------- 034 flight legs
/** The ticket's legs (an older row or a partial payload may lack the column — treated as direct). */
export function flightSegments(t: object | null | undefined): FlightSegment[] {
  const segments = (t as { segments?: unknown } | null | undefined)?.segments;
  return Array.isArray(segments) ? (segments as FlightSegment[]).filter((s) => s && typeof s === "object") : [];
}

export const emptySegment = (): FlightSegment =>
  Object.fromEntries(SEGMENT_KEYS.map((k) => [k, null])) as FlightSegment;

const IATA = /^[A-Za-z]{3}$/;

/**
 * Legs rebuilt from the 033 summary columns when `segments` is empty although the summary says the ticket connects
 * (e.g. `flight_number` "FZ446 / FZ721" + `layover_summary` "1 stop · DXB (1h 25m)" — written by summaryFromSegments,
 * but the legs themselves were not stored). Uses only stored values: an intermediate time or city that is not in the
 * summary stays null. A "Direct" ticket (codeshare numbers included) never splits.
 */
export function segmentsFromSummary(t: Partial<FlightTicketFields>): FlightSegment[] {
  const summary = t.layover_summary?.trim() ?? "";
  if (/^direct$/i.test(summary)) return [];
  const numbers = (t.flight_number ?? "").split("/").map((n) => n.trim()).filter(Boolean);
  const match = /^(\d+)\s*stops?\b\s*(?:·\s*(.+))?$/i.exec(summary);
  const stopCount = match ? Number(match[1]) : numbers.length - 1;
  if (!Number.isInteger(stopCount) || stopCount < 1 || stopCount + 1 > MAX_SEGMENTS) return [];
  const parsed = (match?.[2] ?? "").split(",").map((part) => {
    const m = /^(.*?)\s*(?:\(([^)]*)\))?$/.exec(part.trim());
    return { place: m?.[1]?.trim() || null, wait: m?.[2]?.trim() || null };
  }).filter((s) => s.place || s.wait);
  const stops = parsed.length === stopCount ? parsed : [];
  const code = (place: string | null | undefined) => (place && IATA.test(place) ? place.toUpperCase() : null);
  const city = (place: string | null | undefined) => (place && !IATA.test(place) ? place : null);
  const n = stopCount + 1;
  return Array.from({ length: n }, (_, i): FlightSegment => {
    const before = stops[i - 1];
    const after = stops[i];
    const first = i === 0;
    const last = i === n - 1;
    return {
      ...emptySegment(),
      flight_number: numbers.length === n ? numbers[i] : null,
      departure_city: first ? t.departure_city ?? null : city(before?.place),
      departure_airport_code: first ? t.departure_airport_code ?? null : code(before?.place),
      departure_datetime: first ? t.departure_datetime ?? null : null,
      departure_terminal: first ? t.terminal ?? null : null,
      arrival_city: last ? t.arrival_city ?? null : city(after?.place),
      arrival_airport_code: last ? t.arrival_airport_code ?? null : code(after?.place),
      arrival_datetime: last ? t.arrival_datetime ?? null : null,
      layover_after: last ? null : after?.wait ?? null,
    };
  });
}

/** Legs to render / edit: the stored `segments`, else legs rebuilt from a connecting summary (see segmentsFromSummary). */
export function displaySegments(t: object | null | undefined): FlightSegment[] {
  const stored = flightSegments(t);
  return stored.length > 0 || !t ? stored : segmentsFromSummary(t as Partial<FlightTicketFields>);
}

/** "1 stop · DXB (1h 25m)" / "2 stops · DXB (1h 25m), IST (2h)" / "Direct". */
export function layoverSummaryFor(segments: FlightSegment[]) {
  if (segments.length <= 1) return "Direct";
  const stops = segments.slice(0, -1).map((s, i) => {
    const place = s.arrival_airport_code ?? segments[i + 1]?.departure_airport_code ?? s.arrival_city;
    return [place, s.layover_after ? `(${s.layover_after})` : null].filter(Boolean).join(" ");
  }).filter(Boolean);
  const count = segments.length - 1;
  return `${count} stop${count === 1 ? "" : "s"}${stops.length ? ` · ${stops.join(", ")}` : ""}`;
}

/**
 * The 033 summary columns implied by the legs: departure_* ← first leg, arrival_* ← last leg, joined flight numbers,
 * layover summary. A value missing on the legs falls back to `fallback` (what was printed / typed at the top level).
 */
export function summaryFromSegments(segments: FlightSegment[], fallback: Partial<FlightTicketFields> = {}): Partial<FlightTicketFields> {
  if (segments.length === 0) return {};
  const first = segments[0];
  const last = segments[segments.length - 1];
  const numbers = segments.map((s) => s.flight_number).filter(Boolean);
  return {
    airline: fallback.airline ?? first.airline,
    flight_number: numbers.length ? numbers.join(" / ") : fallback.flight_number ?? null,
    departure_city: first.departure_city ?? fallback.departure_city ?? null,
    departure_airport_code: first.departure_airport_code ?? fallback.departure_airport_code ?? null,
    departure_datetime: first.departure_datetime ?? fallback.departure_datetime ?? null,
    terminal: first.departure_terminal ?? fallback.terminal ?? null,
    arrival_city: last.arrival_city ?? fallback.arrival_city ?? null,
    arrival_airport_code: last.arrival_airport_code ?? fallback.arrival_airport_code ?? null,
    arrival_datetime: last.arrival_datetime ?? fallback.arrival_datetime ?? null,
    layover_summary: layoverSummaryFor(segments),
  };
}

/** "Dubai (DXB)" / "DXB" / "Dubai". */
export function placeLabel(city: string | null, code: string | null) {
  return city && code ? `${city} (${code})` : city ?? code ?? null;
}

/** Days between two YYYY-MM-DD calendar dates. */
function dayDiff(from: string, to: string) {
  return Math.round((Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10)) - Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))) / 86_400_000);
}
/**
 * Validity badge for a visa against today's IST date (YYYY-MM-DD). 036: the window opens on `start_date` (Valid From);
 * records read before it existed fall back to `issue_date`, which used to hold that value.
 */
export function visaValidity(record: Pick<VisaFields, "issue_date" | "expiry_date"> & { start_date?: string | null }, today: string):
  { tone: "emerald" | "amber" | "rose" | "blue"; label: string } | null {
  if (!record.expiry_date) return null;
  const left = dayDiff(today, record.expiry_date.slice(0, 10));
  const from = record.start_date ?? record.issue_date;
  if (from && dayDiff(today, from.slice(0, 10)) > 0) return { tone: "blue", label: "Not yet valid" };
  if (left < 0) return { tone: "rose", label: "Expired" };
  if (left <= 30) return { tone: "amber", label: left === 0 ? "Expires today" : `Expires in ${left}d` };
  return { tone: "emerald", label: `Valid · ${left}d left` };
}

export const DOC_LABEL: Record<TravelDocType, { noun: string; short: string }> = {
  flight_ticket: { noun: "flight ticket", short: "Ticket" },
  visa: { noun: "visa", short: "Visa" },
};
