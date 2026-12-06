// Plain (server + client) module: 046 Departure grouping engine. Pure and deterministic — no I/O.
//
// A student's CURRENT flight itinerary (student_flight_itineraries, versioned) is normalised leg by leg and turned into
// an itinerary signature: every leg in order as FLIGHT/ORIG-DEST/DATE/TIME joined by '|'. The signature is identical
// to the one 046_departure_itineraries.sql stores (fn_flight_itinerary_build; parity pinned by both test suites).
//   · 2+ students with the same signature → "Departure 1", "Departure 2", … in chronological order
//   · exactly 1 student with a complete itinerary → ungrouped (joins a group as soon as a 2nd match is saved)
//   · any required field missing on any leg → needsReview (never grouped)
// Times are the LOCAL airport times printed on the ticket; nothing is ever converted to UTC, so a 23:30 departure
// can never slide to the next day.

export const MAX_LEGS = 8;
export const REQUIRED_LEG_FIELDS = ["flight_number", "origin_airport", "destination_airport", "departure_date", "departure_time"] as const;
export type RequiredLegField = (typeof REQUIRED_LEG_FIELDS)[number];

export type FlightLeg = {
  leg_index: number;
  flight_number: string | null;
  carrier_code: string | null;
  origin_airport: string | null;
  destination_airport: string | null;
  /** YYYY-MM-DD (local airport date). */
  departure_date: string | null;
  /** HH:MM, 24 h (local airport time). */
  departure_time: string | null;
  departure_tz: string | null;
  arrival_date: string | null;
  arrival_time: string | null;
  terminal: string | null;
};
/** Leg as typed by staff / read by OCR, before normalisation. */
export type RawLeg = Partial<Record<Exclude<keyof FlightLeg, "leg_index">, string | number | null>>;

export type ItinerarySource = "ocr" | "manual" | "ocr_corrected";
export type ItineraryStatus = "complete" | "needs_review";
export const ITINERARY_SOURCE_LABEL: Record<ItinerarySource, string> = { ocr: "Read from ticket", manual: "Entered manually", ocr_corrected: "Corrected by staff" };

/** One student_flight_itineraries row. */
export type FlightItinerary = {
  id: string;
  student_id: string;
  /** The 033 flight-ticket record (student_flight_tickets.id) this version was read from; null = manual. */
  document_id: string | null;
  version: number;
  is_current: boolean;
  legs: FlightLeg[];
  primary_flight_number: string | null;
  origin_airport: string | null;
  destination_airport: string | null;
  final_destination_airport: string | null;
  departure_date: string | null;
  departure_time: string | null;
  departure_tz: string | null;
  terminal: string | null;
  itinerary_signature: string | null;
  extraction_source: ItinerarySource;
  ocr_status: ItineraryStatus;
  missing_fields: string[];
  verified_by: string | null;
  verified_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// ---------------------------------------------------------------- normalisation (same rules as the SQL)
const clean = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() || null : null);

/** "ai 123" / "AI-0123" → "AI123". 3-letter ICAO prefixes are kept; anything else → null. */
export function normalizeFlightNumber(value: unknown): string | null {
  const v = (clean(value) ?? "").replace(/[\s-]+/g, "").toUpperCase();
  if (!v) return null;
  const m = /^([A-Z]{2}|[A-Z][0-9]|[0-9][A-Z])0*([0-9]{1,4})([A-Z]?)$/.exec(v);
  if (m) return m[1] + m[2] + m[3];
  return /^[A-Z]{3}[0-9]{1,4}[A-Z]?$/.test(v) ? v : null;
}

/** Airline designator of a normalised flight number ("G9463" → "G9"). */
export function carrierOf(flight: string | null): string | null {
  if (!flight) return null;
  return /^([A-Z]{2}|[A-Z][0-9]|[0-9][A-Z])[0-9]/.exec(flight)?.[1] ?? /^([A-Z]{3})[0-9]/.exec(flight)?.[1] ?? null;
}

/** 3-letter IATA code, upper-cased; anything else → null. */
export function normalizeAirport(value: unknown): string | null {
  const v = (clean(value) ?? "").toUpperCase();
  return /^[A-Z]{3}$/.test(v) ? v : null;
}

/** "2027-02-10" / "10/02/2027" / "10-02-2027" / "10.02.2027" → "2027-02-10" (real calendar days only). */
export function normalizeDate(value: unknown): string | null {
  const v = clean(value) ?? "";
  let y: number, mo: number, d: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  if (iso) [y, mo, d] = [+iso[1], +iso[2], +iso[3]];
  else if (dmy) [y, mo, d] = [+dmy[3], +dmy[2], +dmy[1]];
  else return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "04:15" / "4.15" / "04:15:00" / "0415" / "10:30 AM" / "10 PM" → "HH:MM" (24 h). No zone conversion, ever. */
export function normalizeTime(value: unknown): string | null {
  const v = (clean(value) ?? "").replace(/\s+/g, " ").toUpperCase();
  if (!v) return null;
  let h: number, mi: number;
  const ampm = /^(\d{1,2})(?:[:.](\d{2}))? ?([AP])\.? ?M\.?$/.exec(v);
  if (ampm) {
    h = +ampm[1]; mi = +(ampm[2] ?? "0");
    if (h < 1 || h > 12 || mi > 59) return null;
    h = ampm[3] === "A" ? h % 12 : (h % 12) + 12;
  } else {
    const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?$/.exec(v) ?? /^(\d{2})(\d{2})$/.exec(v);
    if (!m) return null;
    h = +m[1]; mi = +m[2];
    if (h > 23 || mi > 59) return null;
  }
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}

export type BuiltItinerary = { legs: FlightLeg[]; missing: string[]; signature: string | null };

/** Raw legs → normalised legs (re-indexed 1…n, empty legs dropped), missing required fields and the signature. */
export function buildItinerary(raw: readonly (RawLeg | null | undefined)[] | null | undefined): BuiltItinerary {
  const legs: FlightLeg[] = [];
  const missing: string[] = [];
  const parts: string[] = [];
  for (const r of (raw ?? []).slice(0, MAX_LEGS)) {
    if (!r || typeof r !== "object") continue;
    const text = (k: keyof RawLeg) => clean(r[k]);
    if (!(["flight_number", "carrier_code", "origin_airport", "destination_airport", "departure_date", "departure_time", "departure_tz",
      "arrival_date", "arrival_time", "terminal"] as const).some((k) => text(k))) continue;
    const flight = normalizeFlightNumber(r.flight_number);
    const carrier = (text("carrier_code") ?? "").toUpperCase();
    const leg: FlightLeg = {
      leg_index: legs.length + 1,
      flight_number: flight,
      carrier_code: /^[A-Z0-9]{2,3}$/.test(carrier) ? carrier : carrierOf(flight),
      origin_airport: normalizeAirport(r.origin_airport),
      destination_airport: normalizeAirport(r.destination_airport),
      departure_date: normalizeDate(r.departure_date),
      departure_time: normalizeTime(r.departure_time),
      departure_tz: text("departure_tz")?.slice(0, 64) ?? null,
      arrival_date: normalizeDate(r.arrival_date),
      arrival_time: normalizeTime(r.arrival_time),
      terminal: text("terminal")?.slice(0, 30) ?? null,
    };
    legs.push(leg);
    for (const f of REQUIRED_LEG_FIELDS) if (!leg[f]) missing.push(`leg${leg.leg_index}.${f}`);
    parts.push(`${leg.flight_number}/${leg.origin_airport}-${leg.destination_airport}/${leg.departure_date}/${leg.departure_time}`);
  }
  if (!legs.length) missing.push("legs");
  return { legs, missing, signature: missing.length ? null : parts.join("|") };
}

/** The matching key of an itinerary: every leg in order; null when anything required is missing. */
export const itinerarySignature = (legs: readonly (RawLeg | null | undefined)[] | null | undefined) => buildItinerary(legs).signature;

/** "leg2.departure_time" → "Leg 2 · Departure time" (single-leg itineraries drop the leg number). */
export function missingFieldLabel(key: string, legCount = 1) {
  if (key === "legs") return "Flight details";
  const m = /^leg(\d+)\.(\w+)$/.exec(key);
  if (!m) return key;
  const label = { flight_number: "Flight number", origin_airport: "Origin airport", destination_airport: "Destination airport",
    departure_date: "Departure date", departure_time: "Departure time" }[m[2]] ?? m[2];
  return legCount > 1 ? `Leg ${m[1]} · ${label}` : label;
}

// ---------------------------------------------------------------- grouping
export type DepartureStudent = {
  id: string;
  name: string;
  code: string;
  phone: string | null;
  alternatePhone: string | null;
  fatherPhone: string | null;
  motherPhone: string | null;
  passportNumber: string | null;
  nationality: string | null;
  university: string;
  country: string;
  countryCode: string;
};

export type DepartureEntry = {
  student: DepartureStudent;
  itinerary: FlightItinerary;
  /** Normalised legs (re-derived from the stored legs, so the grouping never trusts a stale column). */
  legs: FlightLeg[];
  signature: string | null;
  missing: string[];
};

export type DepartureGroup = {
  /** Stable key = the itinerary signature. */
  key: string;
  /** 1-based, chronological. */
  number: number;
  name: string;
  signature: string;
  legs: FlightLeg[];
  flights: string[];
  departureDate: string;
  departureTime: string;
  origin: string;
  /** First leg's arrival. */
  destination: string;
  finalDestination: string;
  /** Common departure terminal, or every distinct one joined (terminal is not part of the match). */
  terminal: string | null;
  members: DepartureEntry[];
};

export type DepartureBoardModel = {
  groups: DepartureGroup[];
  /** Complete itinerary, no other student on it yet. */
  ungrouped: DepartureEntry[];
  /** Incomplete / ambiguous OCR or missing details — never grouped. */
  needsReview: DepartureEntry[];
};

const chrono = (a: FlightLeg | undefined, b: FlightLeg | undefined) =>
  `${a?.departure_date ?? "9999-99-99"}T${a?.departure_time ?? "99:99"}`.localeCompare(`${b?.departure_date ?? "9999-99-99"}T${b?.departure_time ?? "99:99"}`);
const byStudent = (a: DepartureEntry, b: DepartureEntry) => a.student.name.localeCompare(b.student.name) || a.student.code.localeCompare(b.student.code);

/**
 * Groups current itineraries. Each student appears exactly once (highest current version wins; non-current rows are
 * ignored), so a student can never sit in two groups or twice in one.
 */
export function groupDepartures(records: readonly { student: DepartureStudent; itinerary: FlightItinerary }[]): DepartureBoardModel {
  const latest = new Map<string, { student: DepartureStudent; itinerary: FlightItinerary }>();
  for (const r of records) {
    if (!r.itinerary.is_current || r.itinerary.student_id !== r.student.id) continue;
    const prev = latest.get(r.student.id);
    if (!prev || r.itinerary.version > prev.itinerary.version) latest.set(r.student.id, r);
  }

  const bySignature = new Map<string, DepartureEntry[]>();
  const needsReview: DepartureEntry[] = [];
  for (const { student, itinerary } of latest.values()) {
    const built = buildItinerary(itinerary.legs);
    const entry: DepartureEntry = { student, itinerary, legs: built.legs, signature: built.signature, missing: built.missing };
    if (!built.signature) { needsReview.push(entry); continue; }
    const bucket = bySignature.get(built.signature);
    if (bucket) bucket.push(entry); else bySignature.set(built.signature, [entry]);
  }

  const ungrouped: DepartureEntry[] = [];
  const formed: Omit<DepartureGroup, "number" | "name">[] = [];
  for (const [signature, members] of bySignature) {
    if (members.length < 2) { ungrouped.push(...members); continue; }
    members.sort(byStudent);
    const legs = members[0].legs;
    const first = legs[0];
    const last = legs[legs.length - 1];
    const terminals = [...new Set(members.map((m) => m.legs[0]?.terminal).filter((t): t is string => Boolean(t)))].sort();
    formed.push({
      key: signature, signature, legs, members,
      flights: legs.map((l) => l.flight_number as string),
      departureDate: first.departure_date as string, departureTime: first.departure_time as string,
      origin: first.origin_airport as string, destination: first.destination_airport as string, finalDestination: last.destination_airport as string,
      terminal: terminals.length ? terminals.join(" / ") : null,
    });
  }
  formed.sort((a, b) => chrono(a.legs[0], b.legs[0]) || a.signature.localeCompare(b.signature));
  ungrouped.sort((a, b) => chrono(a.legs[0], b.legs[0]) || byStudent(a, b));
  needsReview.sort(byStudent);

  return { groups: formed.map((g, i) => ({ ...g, number: i + 1, name: `Departure ${i + 1}` })), ungrouped, needsReview };
}

// ---------------------------------------------------------------- display helpers
/** "2027-02-10" → "10/02/2027" (calendar day, no zone shift). */
export const formatLegDate = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");
/** "FZ446 DEL→DXB · FZ721 DXB→TBS". */
export const routeLabel = (legs: FlightLeg[]) =>
  legs.map((l) => `${l.flight_number ?? "?"} ${l.origin_airport ?? "?"}→${l.destination_airport ?? "?"}`).join(" · ");
/** "AI123" → "AI 123" (designator + number, as printed on tickets). Unreadable values are shown as typed. */
export function displayFlight(flight: string | null | undefined) {
  if (!flight) return "";
  const carrier = carrierOf(flight);
  return carrier ? `${carrier} ${flight.slice(carrier.length)}` : flight;
}
/** "AI 123 → FZ 711". */
export const flightChain = (legs: Pick<FlightLeg, "flight_number">[]) => legs.map((l) => displayFlight(l.flight_number) || "—").join(" → ");
/** Full leg chain for tooltips: "FZ 446 DEL→DXB 10/02/2027 04:15 · FZ 721 DXB→TBS 10/02/2027 09:00". */
export const legChain = (legs: FlightLeg[]) =>
  legs.map((l) => [displayFlight(l.flight_number) || "—", `${l.origin_airport ?? "?"}→${l.destination_airport ?? "?"}`, formatLegDate(l.departure_date), l.departure_time ?? ""]
    .filter(Boolean).join(" ")).join(" · ");
