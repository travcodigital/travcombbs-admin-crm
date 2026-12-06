// 046: one Departure group → airport-coordinator .xlsx (exceljs, imported on demand). DOM-free and unit-tested, like
// finance-master-export.ts: buildDepartureXlsx returns the bytes; the caller downloads / streams them.
import { formatLegDate, type DepartureGroup } from "@/lib/departures-model";

const DATE_FMT = "dd/mm/yyyy";
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** ISO day → Excel date at UTC midnight (the calendar day never shifts). */
const excelDate = (iso: string | null) => {
  const m = iso ? ISO_DAY.exec(iso) : null;
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
};

type Column = { key: string; header: string; width: number; date?: boolean; center?: boolean };
export const DEPARTURE_EXPORT_COLUMNS: Column[] = [
  { key: "n", header: "#", width: 5, center: true },
  { key: "name", header: "Student Name", width: 28 },
  { key: "code", header: "TRV ID", width: 15 },
  { key: "phone", header: "Contact Number", width: 17 },
  { key: "alternate", header: "Alternative Number", width: 18 },
  { key: "father", header: "Father's Phone", width: 17 },
  { key: "mother", header: "Mother's Phone", width: 17 },
  { key: "passport", header: "Passport Number", width: 17 },
  { key: "nationality", header: "Nationality", width: 13 },
  { key: "university", header: "University", width: 24 },
  { key: "destination", header: "Destination", width: 14 },
  { key: "flight", header: "Flight Number", width: 20 },
  { key: "date", header: "Departure Date", width: 15, date: true, center: true },
  { key: "time", header: "Departure Time", width: 15, center: true },
  { key: "terminal", header: "Terminal", width: 11, center: true },
];

/** "Departure_1_AI123_10-02-2027.xlsx". */
export function departureExportFileName(group: Pick<DepartureGroup, "number" | "flights" | "departureDate">) {
  const flights = group.flights.join("-").replace(/[^A-Za-z0-9-]+/g, "");
  return `Departure_${group.number}_${flights}_${formatLegDate(group.departureDate).replace(/\//g, "-")}.xlsx`;
}

/** The workbook bytes: summary block (group, itinerary, date, time, airports, terminal, total) then the student table. */
export async function buildDepartureXlsx(group: DepartureGroup) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "Travco Ops Portal";
  wb.created = new Date();
  const ws = wb.addWorksheet(group.name.slice(0, 31), { views: [{ state: "frozen", ySplit: 12 }] });
  const cols = DEPARTURE_EXPORT_COLUMNS;
  ws.columns = cols.map((c) => ({ key: c.key, width: c.width }));
  const lastCol = cols.length;

  const thin = { style: "thin" as const, color: { argb: "FFCBD5E1" } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };

  // Title
  ws.mergeCells(1, 1, 1, lastCol);
  ws.getCell(1, 1).value = `${group.name} · Airport Coordinator Sheet`;
  ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: "FF0F172A" } };
  ws.getRow(1).height = 22;

  // Summary block (label in A:B, value in C:end)
  const itinerary = group.legs.map((l) => `${l.flight_number} ${l.origin_airport} → ${l.destination_airport} · ${formatLegDate(l.departure_date)} ${l.departure_time}`).join("   |   ");
  const summary: [string, string][] = [
    ["Departure Group", group.name],
    ["Flight Number(s)", group.legs.length > 1 ? `${group.flights.join(" → ")}  (${itinerary})` : group.flights[0]],
    ["Departure Date", formatLegDate(group.departureDate)],
    ["Departure Time", `${group.departureTime} (local)`],
    ["Origin Airport", group.origin],
    ["Destination Airport", group.legs.length > 1 ? `${group.finalDestination} (via ${group.legs.slice(0, -1).map((l) => l.destination_airport).join(", ")})` : group.finalDestination],
    ["Terminal", group.terminal ?? "—"],
    ["Total Students", String(group.members.length)],
  ];
  summary.forEach(([label, value], i) => {
    const r = 3 + i;
    ws.mergeCells(r, 1, r, 2);
    ws.mergeCells(r, 3, r, lastCol);
    const l = ws.getCell(r, 1);
    l.value = label;
    l.font = { bold: true, size: 10.5, color: { argb: "FF334155" } };
    l.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
    l.border = border;
    const v = ws.getCell(r, 3);
    v.value = value;
    v.font = { size: 10.5, bold: label === "Departure Group" || label === "Total Students", color: { argb: "FF0F172A" } };
    v.border = border;
    v.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
  });

  // Student table
  const head = 12;
  const headRow = ws.getRow(head);
  headRow.height = 20;
  cols.forEach((c, i) => {
    const cell = headRow.getCell(i + 1);
    cell.value = c.header;
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
    cell.font = { bold: true, size: 10.5, color: { argb: "FFFFFFFF" } };
    cell.border = border;
    cell.alignment = { vertical: "middle", horizontal: c.center ? "center" : "left" };
  });
  const flights = group.flights.join(" → ");
  group.members.forEach((m, idx) => {
    const s = m.student;
    const values: Record<string, string | number | Date | null> = {
      n: idx + 1, name: s.name, code: s.code, phone: s.phone, alternate: s.alternatePhone, father: s.fatherPhone, mother: s.motherPhone,
      passport: s.passportNumber, nationality: s.nationality, university: s.university, destination: s.country,
      flight: flights, date: excelDate(group.departureDate), time: group.departureTime, terminal: m.legs[0]?.terminal ?? group.terminal,
    };
    const row = ws.getRow(head + 1 + idx);
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      const v = values[c.key];
      cell.value = v === null || v === undefined || v === "" ? null : v;
      if (c.date && v) cell.numFmt = DATE_FMT;
      cell.border = { bottom: { style: "hair", color: { argb: "FFE2E8F0" } }, left: thin, right: thin };
      cell.alignment = { vertical: "middle", horizontal: c.center ? "center" : "left" };
      if (idx % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
    });
  });
  ws.autoFilter = { from: { row: head, column: 1 }, to: { row: head + Math.max(group.members.length, 1), column: lastCol } };
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  return new Uint8Array(await wb.xlsx.writeBuffer());
}
