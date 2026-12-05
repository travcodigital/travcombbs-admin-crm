import { categoryLabel, PAYMENT_FILE_ROLES, type DmsFile, type Item, type PaymentCategory, type PaymentFileRole, type PaymentRecord } from "@/lib/dms";
import { buildDownloadFilename, siblingIndex } from "@/lib/download-filename";

/** What the download namers read: the cockpit data already on the page (no extra queries). */
export type DownloadNameSource = {
  studentName: string;
  dmsItems: Item[];
  dmsFiles: DmsFile[];
  payments: PaymentRecord[];
  paymentCategories: PaymentCategory[];
};

const ROLE_FILE_ID: Record<Exclude<PaymentFileRole, "receipt">, keyof PaymentRecord> = {
  swift_receipt: "swift_receipt_file_id", payment_proof: "payment_proof_file_id", tt_copy: "tt_copy_file_id",
};
const byPaidThenLogged = (a: PaymentRecord, b: PaymentRecord) =>
  a.paid_on.localeCompare(b.paid_on) || a.logged_at.localeCompare(b.logged_at) || a.id.localeCompare(b.id);
const byUploaded = (a: DmsFile, b: DmsFile) => a.uploaded_at.localeCompare(b.uploaded_at) || a.id.localeCompare(b.id);

const hasRoleFile = (payment: PaymentRecord, role: PaymentFileRole) =>
  role === "receipt" ? Boolean(payment.receipt_path || payment.legacy_receipt_path) : Boolean(payment[ROLE_FILE_ID[role]]);

/** "First Instalment Payment Proof", "Admission Fee TT Copy"… numbered among the category's payments with that file. */
export function paymentFileDownloadName(source: DownloadNameSource, payment: PaymentRecord, role: PaymentFileRole,
  file: { fileName?: string | null; storagePath?: string | null; mimeType?: string | null }) {
  const category = source.paymentCategories.find((c) => c.key === payment.category);
  const roleName = role === "receipt" ? "Payment Receipt" : PAYMENT_FILE_ROLES[role];
  const siblings = source.payments.filter((p) => p.category === payment.category && hasRoleFile(p, role));
  return buildDownloadFilename({
    studentName: source.studentName,
    documentName: [category ? categoryLabel(category) : null, roleName].filter(Boolean).join(" "),
    ...file,
    index: siblingIndex(siblings, (p) => p.id === payment.id, byPaidThenLogged),
  });
}

/**
 * A DMS file: the checklist item's title (apostilles: "<title> Apostille"); multiple current files on one item are
 * numbered by upload time; superseded versions get "-v<n>" so they never collide with the current file.
 */
export function dmsFileDownloadName(source: DownloadNameSource, file: DmsFile) {
  const meta = { fileName: file.file_name, storagePath: file.storage_path, mimeType: file.mime_type };
  if (file.payment_id) {
    const payment = source.payments.find((p) => p.id === file.payment_id);
    if (payment) return paymentFileDownloadName(source, payment, file.payment_file_role ?? "receipt", meta);
  }
  const item = source.dmsItems.find((i) => i.id === file.dms_item_id);
  const title = item ? (file.file_kind === "apostille" ? `${item.title} Apostille` : item.title) : null;
  const siblings = source.dmsFiles.filter((f) => f.dms_item_id === file.dms_item_id && f.file_kind === file.file_kind && f.is_current && !f.payment_id);
  // An older version takes the number of the current file it was replaced by, so "-2-v1" never meets "-v1".
  let head = file;
  for (let hops = 0; !head.is_current && head.replaced_by_file_id && hops < 50; hops++) {
    const next = source.dmsFiles.find((f) => f.id === head.replaced_by_file_id);
    if (!next) break;
    head = next;
  }
  return buildDownloadFilename({
    studentName: source.studentName,
    documentName: title,
    ...meta,
    index: siblingIndex(siblings, (f) => f.id === head.id, byUploaded),
    suffix: file.is_current ? null : `v${file.version_number}`,
  });
}
