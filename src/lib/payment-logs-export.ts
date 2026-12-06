// Payment Logs → .xlsx: exactly the filtered rows on screen, one row per actual transaction, plus a SUM total row.
import { downloadXlsx, exportFileName, type XlsxSheet } from "@/lib/finance-master-export";
import { LOG_STATUS_LABELS, logComponentsLabel, logTotals, type PaymentLog } from "@/lib/payment-logs-model";

const money = (n: number) => (n > 0 ? n : null);

export function buildPaymentLogsSheet(rows: PaymentLog[], subtitle: string): XlsxSheet {
  const totals = logTotals(rows);
  return {
    name: "Payment Logs",
    title: "Finance — Payment Logs",
    subtitle,
    totalLabel: "Total",
    columns: [
      { key: "name", header: "Student Name", kind: "text", width: 28 },
      { key: "code", header: "TRV ID", kind: "text", width: 14 },
      { key: "country", header: "Country", kind: "text", width: 12 },
      { key: "university", header: "University", kind: "text", width: 30 },
      { key: "category", header: "Payment Category / Component", kind: "text", width: 36 },
      { key: "usd", header: "Amount USD", kind: "usd", width: 14 },
      { key: "inr", header: "Amount INR", kind: "inr", width: 15 },
      { key: "date", header: "Payment Date", kind: "date", width: 13 },
      { key: "mode", header: "Payment Mode", kind: "text", width: 16 },
      { key: "reference", header: "Transaction Reference", kind: "text", width: 24 },
      { key: "status", header: "Payment Status", kind: "text", width: 20 },
      { key: "logged_by", header: "Logged By", kind: "text", width: 20 },
    ],
    rows: rows.map((l) => ({
      name: l.student.name, code: l.student.code, country: l.student.country || null, university: l.student.university || null,
      category: logComponentsLabel(l), usd: money(l.usd), inr: money(l.inr), date: l.paidOn, mode: l.mode,
      reference: l.reference, status: LOG_STATUS_LABELS[l.status], logged_by: l.loggedBy,
    })),
    totals: { usd: totals.usd, inr: totals.inr },
  };
}

export async function downloadPaymentLogs(rows: PaymentLog[], subtitle: string) {
  const name = exportFileName("", "Payment_Logs");
  await downloadXlsx(buildPaymentLogsSheet(rows, subtitle), name);
  return name;
}
