// Finance sheets / Payment Logs → formatted .xlsx. exceljs is imported on demand so the pages stay light.
// The caller passes the exact filtered rows and their totals; this module only formats them. buildXlsx is DOM-free
// (unit-tested); downloadXlsx is the browser wrapper.

export type XlsxKind = "text" | "usd" | "inr" | "date";
export type XlsxColumn = {
  key: string;
  header: string;
  /** Group band label (two-row header); columns without a group span both header rows. */
  group?: string;
  kind: XlsxKind;
  width: number;
};
/** Cell value: number for money, ISO day (YYYY-MM-DD) for dates, text for anything else; null = blank (unlogged). */
export type XlsxValue = string | number | null;
export type XlsxSheet = {
  /** Worksheet name (≤ 31 chars). */
  name: string;
  /** Title row above the table. */
  title: string;
  /** e.g. "Filters: Country = Georgia · Status = Paid" (empty when unfiltered). */
  subtitle: string;
  columns: XlsxColumn[];
  rows: Record<string, XlsxValue>[];
  /** The displayed Filtered Total per money column key (also written as a SUM formula result). */
  totals: Record<string, number>;
  totalLabel: string;
};

const USD_FMT = '"$"#,##0.00';
// Indian lakh/crore grouping (₹3,00,000 · ₹1,25,00,000); paise kept in the value.
const INR_FMT = '[>=10000000]"₹"##\\,##\\,##\\,##0;[>=100000]"₹"##\\,##\\,##0;"₹"#,##0';
const DATE_FMT = "dd/mm/yyyy";

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** ISO day → Excel date (written as UTC midnight so the calendar day never shifts). */
function excelDate(iso: string) {
  const m = ISO_DAY.exec(iso.slice(0, 10));
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
}

function colLetter(n: number) {
  let s = "";
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

/** "Finance_Second_Instalment_05-12-2026.xlsx" (today in IST); `prefix` names the page (e.g. "Payment_Logs"). */
export function exportFileName(sheetLabel: string, prefix = "Finance") {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Asia/Kolkata" })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  const slug = sheetLabel.replace(/&/g, "and").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return [prefix, slug, `${p.day}-${p.month}-${p.year}`].filter(Boolean).join("_") + ".xlsx";
}

/** The workbook bytes (no DOM): title, filter line, grouped header, typed body cells and the SUM total row. */
export async function buildXlsx(sheet: XlsxSheet) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "Travco Ops Portal";
  wb.created = new Date();
  const ws = wb.addWorksheet(sheet.name.slice(0, 31));
  const cols = sheet.columns;
  const last = colLetter(cols.length);
  const grouped = cols.some((c) => c.group);

  ws.columns = cols.map((c) => ({ key: c.key, width: c.width }));

  // Title + filter line
  ws.mergeCells(`A1:${last}1`);
  ws.getCell("A1").value = sheet.title;
  ws.getCell("A1").font = { bold: true, size: 14, color: { argb: "FF0F172A" } };
  ws.getRow(1).height = 22;
  ws.mergeCells(`A2:${last}2`);
  ws.getCell("A2").value = sheet.subtitle;
  ws.getCell("A2").font = { size: 10, italic: true, color: { argb: "FF64748B" } };

  // Header (row 4, plus row 5 when grouped)
  const headTop = 4;
  const headBottom = grouped ? 5 : 4;
  const bandFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FF1E293B" } };
  const subFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFE2E8F0" } };
  const thin = { style: "thin" as const, color: { argb: "FFCBD5E1" } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };

  for (let i = 0; i < cols.length; ) {
    const c = cols[i];
    const col = i + 1;
    if (grouped && c.group) {
      let end = i;
      while (end + 1 < cols.length && cols[end + 1].group === c.group) end += 1;
      if (end > i) ws.mergeCells(headTop, col, headTop, end + 1);
      ws.getCell(headTop, col).value = c.group.toUpperCase();
      for (let j = i; j <= end; j += 1) ws.getCell(headBottom, j + 1).value = cols[j].header;
      i = end + 1;
    } else {
      if (grouped) ws.mergeCells(headTop, col, headBottom, col);
      ws.getCell(headTop, col).value = c.header;
      i += 1;
    }
  }
  for (let r = headTop; r <= headBottom; r += 1) {
    const row = ws.getRow(r);
    row.height = 20;
    for (let col = 1; col <= cols.length; col += 1) {
      const cell = row.getCell(col);
      const band = r === headTop;
      cell.fill = band ? bandFill : subFill;
      cell.font = { bold: true, size: band ? 10.5 : 10, color: { argb: band ? "FFFFFFFF" : "FF334155" } };
      cell.border = border;
      const kind = cols[col - 1].kind;
      cell.alignment = { vertical: "middle", horizontal: band && grouped && cols[col - 1].group ? "center" : kind === "usd" || kind === "inr" ? "right" : "left" };
    }
  }

  // Body
  const first = headBottom + 1;
  sheet.rows.forEach((data, idx) => {
    const row = ws.getRow(first + idx);
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      const v = data[c.key];
      if (v === null || v === undefined || v === "") cell.value = null;
      else if (c.kind === "date" && typeof v === "string" && excelDate(v)) {
        cell.value = excelDate(v);
        cell.numFmt = DATE_FMT;
      } else if ((c.kind === "usd" || c.kind === "inr") && typeof v === "number") {
        cell.value = v;
        cell.numFmt = c.kind === "usd" ? USD_FMT : INR_FMT;
      } else cell.value = v;
      cell.border = { bottom: { style: "hair", color: { argb: "FFE2E8F0" } } };
      cell.alignment = { vertical: "middle", horizontal: c.kind === "usd" || c.kind === "inr" ? "right" : "left" };
    });
  });

  // Total row: SUM formulas whose cached result is the CRM's Filtered Total (identical to the cent).
  const totalRow = ws.getRow(first + sheet.rows.length);
  const lastBody = first + sheet.rows.length - 1;
  cols.forEach((c, i) => {
    const cell = totalRow.getCell(i + 1);
    if (i === 0) cell.value = sheet.totalLabel;
    else if (c.key in sheet.totals) {
      const L = colLetter(i + 1);
      cell.value = sheet.rows.length
        ? { formula: `SUM(${L}${first}:${L}${lastBody})`, result: sheet.totals[c.key] }
        : sheet.totals[c.key];
      cell.numFmt = c.kind === "usd" ? USD_FMT : INR_FMT;
    }
    cell.font = { bold: true, color: { argb: "FF0F172A" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
    cell.border = { top: { style: "medium", color: { argb: "FF334155" } }, bottom: thin };
    cell.alignment = { vertical: "middle", horizontal: c.kind === "usd" || c.kind === "inr" ? "right" : "left" };
  });
  totalRow.height = 20;

  ws.views = [{ state: "frozen", xSplit: 1, ySplit: headBottom }];
  ws.autoFilter = { from: { row: headBottom, column: 1 }, to: { row: Math.max(headBottom, lastBody), column: cols.length } };

  return wb.xlsx.writeBuffer();
}

export async function downloadXlsx(sheet: XlsxSheet, fileName: string) {
  const buffer = await buildXlsx(sheet);
  const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
