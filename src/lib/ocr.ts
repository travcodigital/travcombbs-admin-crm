import "server-only";

import { GoogleGenAI } from "@google/genai";
import {
  FLIGHT_FIELD_KEYS, MAX_SEGMENTS, SEGMENT_KEYS, summaryFromSegments, VISA_ENTRIES, VISA_FIELD_KEYS,
  type FlightSegment, type FlightTicketFields, type TravelDocType,
} from "@/lib/travel-docs";
import { cleanNeetValue, NEET_FIELD_KEYS, neetReviewFields, type NeetConfidence, type NeetFieldKey, type NeetFields } from "@/lib/neet";

/**
 * 033: structured extraction of flight tickets and visas with Gemini (@google/genai).
 * The file bytes go inline; the model must answer JSON matching a strict schema where every field is nullable,
 * and the prompt forbids guessing. The answer is then normalised here (dates validated, codes upper-cased),
 * so nothing malformed reaches the database.
 * 034: flight tickets also return every leg in `segments` (chronological); the summary fields are derived from them.
 * 038: NEET scorecards (extractNeetScorecard) return five fields, each with a confidence; unread / low-confidence fields
 * come back null or flagged for review — nothing is ever guessed.
 */

export const OCR_TIMEOUT_MS = 30_000;

export class OcrError extends Error {
  constructor(message: string, readonly kind: "unavailable" | "unreadable" | "timeout" | "failed") {
    super(message);
  }
}

const str = (description: string) => ({ type: ["string", "null"], description });

const SEGMENT_SCHEMA = {
  type: "object",
  properties: {
    airline: str("Airline operating / marketing THIS leg, as printed."),
    flight_number: str("Flight number of THIS leg as printed, e.g. 'FZ446'."),
    departure_city: str("City this leg departs from."),
    departure_airport_code: str("3-letter IATA code of this leg's departure airport, e.g. 'DEL'."),
    departure_datetime: str("Local departure date and time of this leg as YYYY-MM-DDTHH:MM (24h), exactly as printed, no time zone."),
    departure_terminal: str("Departure terminal of this leg ONLY if printed next to it (e.g. 'T3'), otherwise null."),
    arrival_city: str("City this leg arrives in."),
    arrival_airport_code: str("3-letter IATA code of this leg's arrival airport, e.g. 'DXB'."),
    arrival_datetime: str("Local arrival date and time of this leg as YYYY-MM-DDTHH:MM (24h), exactly as printed, no time zone."),
    arrival_terminal: str("Arrival terminal of this leg ONLY if printed next to it, otherwise null."),
    flight_duration: str("Flight time of this leg if printed, as e.g. '3h 30m'."),
    layover_after: str("Connection / layover time at this leg's arrival airport before the NEXT leg, e.g. '1h 25m'. Null on the final leg."),
  },
  required: [...SEGMENT_KEYS],
  additionalProperties: false,
} as const;

const FLIGHT_SCHEMA = {
  type: "object",
  properties: {
    passenger_name: str("Passenger full name exactly as printed (SURNAME/GIVEN NAMES is fine)."),
    airline: str("Airline name of the first flight."),
    flight_number: str("Flight number of the first flight, e.g. 'G9 463'."),
    pnr: str("Booking reference / PNR / confirmation code."),
    ticket_number: str("E-ticket number, e.g. '514-2345678901'."),
    departure_city: str("City of the first departure."),
    departure_airport_code: str("3-letter IATA code of the first departure airport."),
    departure_datetime: str("Local departure date and time of the first flight as YYYY-MM-DDTHH:MM (24h), no time zone."),
    arrival_city: str("City of the FINAL destination of this journey (outbound only)."),
    arrival_airport_code: str("3-letter IATA code of the final destination airport."),
    arrival_datetime: str("Local arrival date and time at the final destination as YYYY-MM-DDTHH:MM (24h), no time zone."),
    terminal: str("Departure terminal of the first flight."),
    baggage_allowance: str("Baggage allowance as printed, e.g. '30 kg check-in, 7 kg cabin'."),
    layover_summary: str("Connections between first departure and final arrival, e.g. '1 stop · DXB (1h 25m)'. 'Direct' for a direct flight."),
    segments: {
      type: "array",
      description: "EVERY flight leg of the outbound journey in chronological order (one item for a direct flight, two for one stop, ...).",
      items: SEGMENT_SCHEMA,
    },
  },
  required: [...FLIGHT_FIELD_KEYS, "segments"],
  additionalProperties: false,
} as const;

const VISA_SCHEMA = {
  type: "object",
  properties: {
    holder_name: str("Visa holder's full name exactly as printed."),
    visa_number: str("Visa number / visa sticker number / control number."),
    passport_number: str("Passport number printed on the visa."),
    destination_country: str("Country that issued the visa (the destination), in English."),
    visa_type: str("Visa category / type as printed, e.g. 'D3', 'Study', 'Student visa'."),
    entries: str("Number of entries, exactly one of: Single, Double, Multiple."),
    issue_date: str("Date of Issue (when the visa was issued) as YYYY-MM-DD. Not the valid-from date."),
    start_date: str("Valid From / Entry Valid From / Visa Start Date (first day the visa can be used) as YYYY-MM-DD. Null if not printed."),
    expiry_date: str("Valid Until / Expiry Date (last day of validity) as YYYY-MM-DD."),
    duration_of_stay: str("Duration of stay as printed, e.g. '365 days'."),
    issuing_authority: str("Issuing authority / embassy / consulate and place of issue."),
  },
  required: [...VISA_FIELD_KEYS],
  additionalProperties: false,
} as const;

const PROMPT: Record<TravelDocType, string> = {
  flight_ticket:
    "You read airline e-tickets / itineraries for a student admissions office. Extract the fields of the schema for the OUTBOUND journey " +
    "(first departure to final destination). List EVERY flight leg in `segments`, in chronological order, each with its own flight number, " +
    "airports, local departure / arrival times and terminals; put the connection time at the intermediate airport in that leg's " +
    "`layover_after` (null on the final leg). Ignore any return journey. Use only what is visibly printed on the document. If a value is " +
    "missing, cut off, illegible or ambiguous, return null for it. Never guess, infer or invent values — in particular never invent a " +
    "terminal, duration or layover time that is not printed. Times are the local airport times printed on the ticket; never convert time zones.",
  visa:
    "You read visa stickers and e-visas for a student admissions office. Extract the fields of the schema. Use only what is visibly " +
    "printed on the document (including the machine-readable zone). If a value is missing, cut off, illegible or ambiguous, return " +
    "null for it. Never guess, infer or invent values. Convert dates to YYYY-MM-DD. Keep the three dates distinct: `issue_date` is the " +
    "Date of Issue; `start_date` is Valid From / Entry Valid From / Visa Start Date; `expiry_date` is Valid Until / Expiry Date. " +
    "Never copy the issue date into `start_date` — if no valid-from date is printed, return null for it.",
};

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

function validDate(y: string, m: string, d: string) {
  const date = new Date(Date.UTC(+y, +m - 1, +d));
  return date.getUTCFullYear() === +y && date.getUTCMonth() === +m - 1 && date.getUTCDate() === +d && +y >= 1990 && +y <= 2100;
}

const cleanText = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 300) : "") || null;
function cleanDateTime(value: string | null) {
  const m = value ? DATETIME.exec(value) : null;
  return m && validDate(m[1], m[2], m[3]) && +m[4] < 24 && +m[5] < 60 ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00` : null;
}
const cleanIata = (value: string | null) => (value && /^[A-Za-z]{3}$/.test(value) ? value.toUpperCase() : null);
/** "T3" / "Terminal 3" / "2A" → "T3" / "3" / "2A"; anything longer or odd (a gate, a sentence) is dropped. */
function cleanTerminal(value: string | null) {
  const v = value?.replace(/^terminal\s*/i, "").trim().toUpperCase() ?? "";
  return /^[A-Z0-9-]{1,5}$/.test(v) ? v : null;
}
/** "3h 30m" / "3 hrs 30 mins" / "03:30" / "1h25m" / "45m" → "3h 30m" etc.; unparseable → null (never guessed). */
export function cleanDuration(value: string | null) {
  if (!value) return null;
  const v = value.toLowerCase().replace(/\s+/g, " ").trim();
  const colon = /^(\d{1,2}):(\d{2})$/.exec(v);
  const words = /^(?:(\d{1,2}) ?h(?:ours?|rs?)?)? ?(?:(\d{1,2}) ?m(?:in(?:ute)?s?)?)?$/.exec(v);
  const [h, m] = colon ? [+colon[1], +colon[2]] : words && (words[1] || words[2]) ? [+(words[1] ?? 0), +(words[2] ?? 0)] : [NaN, NaN];
  if (!Number.isFinite(h) || !Number.isFinite(m) || m >= 60 || (h === 0 && m === 0)) return null;
  return [h ? `${h}h` : null, m ? `${m}m` : null].filter(Boolean).join(" ");
}

/** One leg with the same rules as the summary fields; null when nothing usable is left. */
function normaliseSegment(raw: unknown): FlightSegment | null {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const seg: FlightSegment = {
    airline: cleanText(s.airline),
    flight_number: cleanText(s.flight_number)?.toUpperCase() ?? null,
    departure_city: cleanText(s.departure_city),
    departure_airport_code: cleanIata(cleanText(s.departure_airport_code)),
    departure_datetime: cleanDateTime(cleanText(s.departure_datetime)),
    departure_terminal: cleanTerminal(cleanText(s.departure_terminal)),
    arrival_city: cleanText(s.arrival_city),
    arrival_airport_code: cleanIata(cleanText(s.arrival_airport_code)),
    arrival_datetime: cleanDateTime(cleanText(s.arrival_datetime)),
    arrival_terminal: cleanTerminal(cleanText(s.arrival_terminal)),
    flight_duration: cleanDuration(cleanText(s.flight_duration)),
    layover_after: cleanDuration(cleanText(s.layover_after)),
  };
  // A leg needs at least an airport or a flight number to be a leg at all.
  return seg.flight_number || seg.departure_airport_code || seg.arrival_airport_code || seg.departure_city || seg.arrival_city ? seg : null;
}

/** Legs in chronological order (re-sorted only when every leg has a departure time), final leg without a layover. */
export function normaliseSegments(raw: unknown): FlightSegment[] {
  const legs = (Array.isArray(raw) ? raw : []).slice(0, MAX_SEGMENTS).map(normaliseSegment).filter((s): s is FlightSegment => s !== null);
  if (legs.every((s) => s.departure_datetime)) legs.sort((x, y) => x.departure_datetime!.localeCompare(y.departure_datetime!));
  if (legs.length) legs[legs.length - 1] = { ...legs[legs.length - 1], layover_after: null };
  return legs;
}

export type OcrFields = Record<string, string | null | FlightSegment[]>;

/**
 * Keeps only well-formed values: trimmed strings, real dates, IATA codes, a known entries value.
 * 034: a flight ticket also gets `segments`; when there are any, the summary fields are derived from them
 * (first departure, final arrival, joined flight numbers, stop summary).
 */
export function normaliseFields(docType: TravelDocType, raw: unknown): OcrFields {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const keys: readonly string[] = docType === "flight_ticket" ? FLIGHT_FIELD_KEYS : VISA_FIELD_KEYS;
  const out: Record<string, string | null> = {};
  for (const key of keys) {
    let clean = cleanText(source[key]);
    if (clean && (key === "departure_datetime" || key === "arrival_datetime")) {
      clean = cleanDateTime(clean);
    } else if (clean && (key === "issue_date" || key === "start_date" || key === "expiry_date")) {
      const m = DATE.exec(clean);
      clean = m && validDate(m[1], m[2], m[3]) ? clean : null;
    } else if (clean && (key === "departure_airport_code" || key === "arrival_airport_code")) {
      clean = cleanIata(clean);
    } else if (clean && key === "terminal") {
      clean = cleanTerminal(clean);
    } else if (clean && key === "entries") {
      clean = VISA_ENTRIES.find((e) => e.toLowerCase() === clean!.toLowerCase()) ?? null;
    } else if (clean && (key === "pnr" || key === "flight_number" || key === "visa_number" || key === "passport_number")) {
      clean = clean.toUpperCase();
    }
    out[key] = clean;
  }
  if (docType !== "flight_ticket") return out;
  const segments = normaliseSegments(source.segments);
  const summary = summaryFromSegments(segments, out as Partial<FlightTicketFields>);
  return { ...out, ...summary, segments };
}

export function ocrConfigured() {
  return Boolean(process.env.GEMINI_API_KEY);
}
export function ocrModel() {
  return process.env.GEMINI_OCR_MODEL || "gemini-2.5-flash";
}

/**
 * Calls Gemini with the file inline and answers the parsed JSON; rejects with OcrError. 049: shared with the parent
 * identity reader (src/lib/parent-ocr.ts). Logs only the provider's error text, never the document or its answer.
 */
export async function generateJson(bytes: ArrayBuffer, mimeType: string, prompt: string, schema: object) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new OcrError("Automatic reading is not configured (GEMINI_API_KEY is missing). Enter the details manually.", "unavailable");
  const model = ocrModel();
  const ai = new GoogleGenAI({ apiKey });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OCR_TIMEOUT_MS);
  let text: string | undefined;
  try {
    const response = await ai.models.generateContent({
      model,
      contents: [{ role: "user", parts: [
        { inlineData: { mimeType, data: Buffer.from(bytes).toString("base64") } },
        { text: prompt },
      ] }],
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseJsonSchema: schema,
        abortSignal: controller.signal,
        httpOptions: { timeout: OCR_TIMEOUT_MS },
      },
    });
    text = response.text;
  } catch (cause) {
    if (controller.signal.aborted) throw new OcrError("Reading the document took longer than 30 seconds. Retry, or enter the details manually.", "timeout");
    const message = cause instanceof Error ? cause.message : String(cause);
    console.error("[ocr] Gemini request failed", message);
    if (/api key|permission|401|403/i.test(message)) throw new OcrError("The OCR service rejected the API key. Check GEMINI_API_KEY, or enter the details manually.", "unavailable");
    if (/429|quota|rate/i.test(message)) throw new OcrError("The OCR service is busy (rate limit). Retry in a minute, or enter the details manually.", "failed");
    throw new OcrError("The OCR service could not read this file. Retry, or enter the details manually.", "failed");
  } finally {
    clearTimeout(timer);
  }

  try {
    return { model, raw: JSON.parse(text ?? "") as unknown };
  } catch {
    throw new OcrError("The document could not be read. Check that the scan is clear, or enter the details manually.", "unreadable");
  }
}

/** Calls Gemini with the file inline. Resolves with normalised fields + the raw JSON; rejects with OcrError. */
export async function extractDocument(docType: TravelDocType, bytes: ArrayBuffer, mimeType: string) {
  const { model, raw } = await generateJson(bytes, mimeType, PROMPT[docType], docType === "flight_ticket" ? FLIGHT_SCHEMA : VISA_SCHEMA);
  const fields = normaliseFields(docType, raw);
  const found = Object.values(fields).filter((v) => (Array.isArray(v) ? v.length > 0 : Boolean(v))).length;
  if (found === 0) throw new OcrError("No details could be read — the scan may be blurry or not a " + (docType === "visa" ? "visa" : "flight ticket") + ". Enter the details manually or upload a clearer copy.", "unreadable");
  return { fields, raw: { model, extracted_at: new Date().toISOString(), response: raw as object }, found };
}

// ---------------------------------------------------------------- 038: NEET scorecards
const neetValue = (description: string) => ({
  type: "object",
  properties: {
    value: str(description),
    confidence: { type: "number", description: "0 to 1: how sure you are that `value` is exactly what is printed. Below 0.85 if any character is unclear. 0 when value is null." },
  },
  required: ["value", "confidence"],
  additionalProperties: false,
});

const NEET_SCHEMA = {
  type: "object",
  properties: {
    is_neet_scorecard: { type: "boolean", description: "true only if this is an NTA NEET (UG) scorecard / result document." },
    candidate_number: neetValue("NEET Roll Number / Candidate Number exactly as printed (digits only, no spaces)."),
    application_number: neetValue("Application Number exactly as printed (digits only, no spaces)."),
    total_marks_obtained: neetValue("Total marks obtained as printed, e.g. '540' or '540 / 720' (the TOTAL, not a subject score, not a percentile)."),
    all_india_rank: neetValue("NEET All India Rank (AIR) as printed, digits only. Not a category rank, not a percentile."),
    category: neetValue("Candidate category as printed, e.g. General, UR, OBC-NCL, SC, ST, EWS (include -PwD if printed)."),
  },
  required: ["is_neet_scorecard", ...NEET_FIELD_KEYS],
  additionalProperties: false,
} as const;

const NEET_PROMPT =
  "You read Indian NEET (UG) scorecards issued by the National Testing Agency for a student admissions office. Extract the five " +
  "fields of the schema. Use only what is visibly printed on the document. If a value is missing, cut off, illegible or ambiguous, " +
  "return null for it with confidence 0. Never guess, infer, compute or invent values — in particular never compute the total from " +
  "subject marks and never use the category rank or the percentile as the All India Rank. Give each value an honest confidence " +
  "between 0 and 1.";

export type NeetExtraction = { fields: NeetFields; confidence: NeetConfidence; review: NeetFieldKey[]; raw: object };

/** Normalised NEET fields: a value that is not shaped like the field (or was read with confidence 0) is dropped, never fixed up. */
export function normaliseNeet(raw: unknown): { fields: NeetFields; confidence: NeetConfidence } {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const fields = {} as NeetFields;
  const confidence: NeetConfidence = {};
  for (const key of NEET_FIELD_KEYS) {
    const item = (source[key] && typeof source[key] === "object" ? source[key] : {}) as { value?: unknown; confidence?: unknown };
    const score = typeof item.confidence === "number" && Number.isFinite(item.confidence) ? Math.min(1, Math.max(0, item.confidence)) : 0;
    const value = score > 0 ? cleanNeetValue(key, item.value) : null;
    fields[key] = value;
    confidence[key] = value ? Math.round(score * 100) / 100 : null;
  }
  return { fields, confidence };
}

/** Reads a NEET scorecard. Rejects with OcrError when nothing usable was read or the file is not a scorecard. */
export async function extractNeetScorecard(bytes: ArrayBuffer, mimeType: string): Promise<NeetExtraction> {
  const { model, raw } = await generateJson(bytes, mimeType, NEET_PROMPT, NEET_SCHEMA);
  const { fields, confidence } = normaliseNeet(raw);
  const found = NEET_FIELD_KEYS.filter((k) => fields[k]).length;
  const isScorecard = (raw as { is_neet_scorecard?: unknown } | null)?.is_neet_scorecard;
  if (found === 0) {
    throw new OcrError(isScorecard === false
      ? "This file does not look like a NEET scorecard. Check the file, or enter the details manually."
      : "No details could be read — the scan may be blurry. Enter the details manually or upload a clearer copy.", "unreadable");
  }
  return { fields, confidence, review: neetReviewFields(fields, confidence),
    raw: { model, extracted_at: new Date().toISOString(), response: raw as object } };
}
