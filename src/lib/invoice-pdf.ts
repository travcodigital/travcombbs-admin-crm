// Dependency-free, client-side PDF invoice (A4, standard Helvetica fonts). Text is ASCII-only:
// the 14 standard PDF fonts have no ₹ glyph, so amounts use "INR".

export type InvoicePdfInput = {
  invoiceNumber: string;
  version: number;
  invoiceDate: string;
  studentName: string;
  studentCode: string;
  university: string;
  category: string;
  paymentType: "full" | "upfront";
  originalFee: number;
  discount: number;
  amountReceived: number;
  remaining: number;
  notice: string;
  payment: { ref: string; amount: number; method: string; paidAt: string; reference: string | null; channel: string | null } | null;
};

const ascii = (text: string) =>
  text.replace(/₹/g, "INR ").replace(/[–—]/g, "-").replace(/[·•]/g, "-").replace(/[   ]/g, " ")
    .replace(/[^\x20-\x7e]/g, "").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
export const inr = (n: number) => `INR ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Standard Helvetica / Helvetica-Bold advance widths (1/1000 em) so right-aligned figures line up.
const UPPER = { regular: [667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611],
  bold: [722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611] };
const LOWER = { regular: [556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500],
  bold: [556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500] };
const PUNCT: Record<string, [number, number]> = { " ": [278, 278], ",": [278, 278], ".": [278, 278], "-": [333, 333], ":": [278, 333], "/": [278, 278], "(": [333, 333], ")": [333, 333] };
function glyph(ch: string, bold: boolean) {
  const c = ch.charCodeAt(0), k = bold ? "bold" : "regular";
  if (c >= 65 && c <= 90) return UPPER[k][c - 65];
  if (c >= 97 && c <= 122) return LOWER[k][c - 97];
  if (c >= 48 && c <= 57) return 556;
  return PUNCT[ch]?.[bold ? 1 : 0] ?? 556;
}

type RGB = [number, number, number];
const BLUE: RGB = [0.145, 0.388, 0.922];
const INK: RGB = [0.06, 0.09, 0.16];
const MUTED: RGB = [0.39, 0.45, 0.55];
const LINE: RGB = [0.89, 0.91, 0.94];

export function buildInvoicePdf(inv: InvoicePdfInput): Blob {
  const ops: string[] = [];
  const W = 595, M = 48;
  const width = (t: string, size: number, bold = false) =>
    [...ascii(t).replace(/\\(.)/g, "$1")].reduce((n, ch) => n + glyph(ch, bold), 0) * size / 1000;
  const text = (t: string, x: number, y: number, size = 10, bold = false, color: RGB = INK) =>
    ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${color.join(" ")} rg ${x.toFixed(1)} ${y.toFixed(1)} Td (${ascii(t)}) Tj ET`);
  const right = (t: string, xr: number, y: number, size = 10, bold = false, color: RGB = INK) => text(t, xr - width(t, size, bold), y, size, bold, color);
  const rect = (x: number, y: number, w: number, h: number, color: RGB) => ops.push(`${color.join(" ")} rg ${x} ${y} ${w} ${h} re f`);
  const line = (y: number) => ops.push(`${LINE.join(" ")} RG 0.8 w ${M} ${y} m ${W - M} ${y} l S`);

  // Header band
  rect(0, 752, W, 90, BLUE);
  text("TRAVCO EDUCATION", M, 806, 18, true, [1, 1, 1]);
  text("Admission Fee Invoice", M, 784, 11, false, [0.86, 0.9, 1]);
  right(inv.invoiceNumber, W - M, 806, 12, true, [1, 1, 1]);
  right(`Version ${inv.version} - ${inv.invoiceDate} IST`, W - M, 784, 9.5, false, [0.86, 0.9, 1]);

  // Student + invoice meta
  let y = 716;
  const meta: [string, string][] = [
    ["Student Name", inv.studentName], ["Student ID", inv.studentCode], ["University", inv.university],
    ["Invoice Number", inv.invoiceNumber], ["Invoice Date", `${inv.invoiceDate} IST`], ["Payment Category", inv.category],
    ["Payment Type", inv.paymentType === "upfront" ? "Upfront / Partial Payment" : "Full Payment"],
  ];
  for (let i = 0; i < meta.length; i += 2) {
    const [l1, v1] = meta[i];
    text(l1.toUpperCase(), M, y, 7.5, true, MUTED); text(v1, M, y - 14, 11, true);
    if (meta[i + 1]) { const [l2, v2] = meta[i + 1]; text(l2.toUpperCase(), 320, y, 7.5, true, MUTED); text(v2, 320, y - 14, 11, true); }
    y -= 40;
  }

  // Amount table
  y -= 4;
  text("FEE SUMMARY", M, y, 8, true, MUTED);
  y -= 10; line(y);
  const revised = Math.round((inv.originalFee - inv.discount) * 100) / 100;
  const rows: [string, string, boolean?][] = [
    ["Original Fee", inr(inv.originalFee)],
    ["Discount", inv.discount > 0 ? `- ${inr(inv.discount)}` : inr(0)],
    ["Revised Payable", inr(revised), true],
    ["Amount Received (to date)", inr(inv.amountReceived)],
    ["Remaining Balance", inr(inv.remaining), true],
  ];
  for (const [label, value, bold] of rows) {
    y -= 22;
    text(label, M, y, 10.5, Boolean(bold), bold ? INK : MUTED);
    right(value, W - M, y, 10.5, Boolean(bold), label === "Remaining Balance" && inv.remaining > 0 ? [0.71, 0.33, 0.04] : INK);
    y -= 9; line(y);
  }

  // Outstanding notice
  y -= 22;
  if (inv.remaining > 0) {
    rect(M, y - 30, W - 2 * M, 40, [1, 0.96, 0.86]);
    text("Outstanding balance must be cleared before departure.", M + 14, y - 8, 11, true, [0.6, 0.27, 0.02]);
    text(`${inr(inv.remaining)} remains payable before Pre-Departure (Stage 06).`, M + 14, y - 22, 9, false, [0.6, 0.27, 0.02]);
    y -= 52;
  } else {
    rect(M, y - 22, W - 2 * M, 32, [0.9, 0.98, 0.94]);
    text("Admission Fee received in full. No dues outstanding.", M + 14, y - 10, 10.5, true, [0.02, 0.45, 0.3]);
    y -= 44;
  }

  // Payment details
  text("PAYMENT DETAILS", M, y, 8, true, MUTED);
  y -= 10; line(y);
  const details: [string, string][] = inv.payment
    ? [["Payment Reference", inv.payment.ref], ["Amount (this payment)", inr(inv.payment.amount)], ["Payment Method", inv.payment.method],
       ["Paid At", `${inv.payment.paidAt} IST`], ...(inv.payment.reference ? [["Transaction Reference", inv.payment.reference] as [string, string]] : [])]
    : [["Issued for", "Fee terms update (no new payment)"]];
  for (const [label, value] of details) {
    y -= 20; text(label, M, y, 10, false, MUTED); right(value, W - M, y, 10, true); y -= 8; line(y);
  }
  y -= 22;
  text(inv.notice, M, y, 9, false, MUTED);

  text("System-generated invoice from Travco Ops. Times in Asia/Kolkata (IST).", M, 40, 8, false, MUTED);
  right(`${inv.invoiceNumber} - v${inv.version}`, W - M, 40, 8, false, MUTED);

  const stream = ops.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([pdf], { type: "application/pdf" });
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
