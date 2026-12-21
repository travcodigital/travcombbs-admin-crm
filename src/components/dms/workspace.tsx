"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState, useTransition, type ReactNode } from "react";
import { useRevealActiveTab } from "@/hooks/use-reveal-active-tab";
import { ArrowRight, BadgeCheck, CalendarClock, Check, ChevronDown, ChevronLeft, ChevronRight, CircleCheckBig, FileText, Folder, Lock, Plane, Stamp, Upload, Users, Wallet } from "lucide-react";
import { toast } from "sonner";
import { editChecklist, setNameDiversionPerson, setTestSchedule } from "@/app/actions/dms";
import { formatCurrency } from "@/components/ui/currency-display";
import { istLocalInput, summarizeCategory } from "@/components/cockpit/payment-model";
import type { TestScheduleStatus } from "@/types/database";
import { openStoredFile } from "./file-actions";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Textarea } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { StatusBadge, type BadgeTone } from "@/components/ui/status-badge";
import { bento, ProgressBar } from "@/components/cockpit/primitives";
import { Modal } from "@/components/ui/modal";
import { useCockpit } from "@/components/cockpit/context";
import { CATEGORY_ORDER, conditions, DOCUMENT_LINK_LABELS, isPaymentDocument, PAYMENT_FILE_ROLES, people, progress, stageLabel, statuses, taskOrder, type AdmissionStage, type Category, type DmsFile, type DocumentLink, type FileKind, type Item, type PaymentFileRole, type PaymentRecord, type Person, type Status, type VisaApostille } from "@/lib/dms";
import { ACCEPT_ATTR, formatBytes, validateFile } from "@/lib/uploads";
import { documentFile, dmsPath, prepareFile, putObject, registerObject, UploadError } from "@/lib/dms-upload";
import { mergeFiles, UploadQueue, useUploads } from "./upload-manager";
import { cn, formatDateTime, formatShortDateTime } from "@/lib/utils";
import { DROP_ACTIVE, useFileDrop, type FileDropHandlers } from "@/components/ui/use-file-drop";
import { dmsFileDownloadName } from "@/lib/dms-download-name";
import { emitCrmChange, hasCrmListener } from "@/lib/crm-sync-bus";
import { DOCUMENT_TABLES } from "@/lib/realtime-sync";
import { IDENTITY_DOC_TYPES, PARENT_DOC_LABEL, PARENT_ROLE_LABEL, PARENT_ROLES } from "@/lib/parent-ocr-model";
import { ParentOcrStatusLine, parentSlotOf } from "./parent-ocr-review-drawer";

// ---------------------------------------------------------------- shared look (matches Overview)
const softBtn = "inline-flex h-9 sm:h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-slate-50 px-3 text-[12.5px] font-medium text-ink-2 ring-1 ring-slate-900/[0.05] transition-colors duration-150 hover:bg-slate-100 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-3.5";
const linkBtn = "inline-flex h-9 sm:h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold text-blue-600 transition-colors duration-150 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-3.5";
const miniBtn = "inline-flex h-9 sm:h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-ink-2 transition-colors duration-150 hover:bg-slate-100 hover:text-ink";

type IconTone = "blue" | "emerald" | "amber" | "violet" | "slate";
const ICON_TONES: Record<IconTone, string> = { blue: "bg-blue-50 text-blue-600", emerald: "bg-emerald-50 text-emerald-600", amber: "bg-amber-50 text-amber-600", violet: "bg-violet-50 text-violet-600", slate: "bg-slate-100 text-slate-500" };
function RowIcon({ tone, children }: { tone: IconTone; children: ReactNode }) {
  return <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg [&_svg]:size-4", ICON_TONES[tone])}>{children}</span>;
}
function Pill({ tone, label }: { tone: BadgeTone; label: string }) {
  return <StatusBadge size="xs" tone={tone} label={label} dot={false} className="rounded-md border-0" />;
}
const CATEGORY_TAG: Record<Category, { label: string; className: string }> = {
  student: { label: "Student", className: "bg-blue-50 text-blue-700" },
  university: { label: "University", className: "bg-violet-50 text-violet-700" },
  travco_internal: { label: "Internal", className: "bg-slate-100 text-slate-600" },
};
function Tag({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("inline-flex h-[18px] items-center rounded px-1.5 text-[10.5px] font-semibold uppercase tracking-[0.04em]", className ?? "bg-slate-100 text-slate-500")}>{children}</span>;
}

/** One task row: icon tile · step + title + quiet meta · status + actions. Details render below without extra boxes. */
function Row({ icon, tone, title, meta, children, details, muted, drop }: { icon: ReactNode; tone: IconTone; title: ReactNode; meta?: ReactNode; children?: ReactNode; details?: ReactNode; muted?: boolean; step?: Item;
  /** Drop files anywhere on the row (useFileDrop); the row looks the same at rest. */ drop?: { handlers: FileDropHandlers; active: boolean } }) {
  return <li className={cn("list-none transition-colors duration-150", drop?.active && DROP_ACTIVE)} {...drop?.handlers}>
    <div className="flex min-h-[60px] flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 sm:px-4 max-sm:gap-y-1 max-sm:px-4 transition-colors duration-150 hover:bg-slate-50/60">
      <RowIcon tone={tone}>{icon}</RowIcon>
      <div className="min-w-0 flex-1 basis-40">
        <p className={cn("text-[13.5px] font-medium leading-5 max-sm:text-[14.5px]", muted ? "text-ink-3" : "text-ink")}>{title}</p>
        {meta ? <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] leading-[18px] text-ink-3">{meta}</div> : null}
      </div>
      {/* Phones: status then actions on one line under the title. */}
      {children ? <div className="flex flex-wrap items-center justify-end gap-2 max-sm:w-full max-sm:gap-1 max-sm:pl-11 max-sm:[&>*:first-child]:mr-auto">{children}</div> : null}
    </div>
    {details}
  </li>;
}

/** Context passed down so rows can show a category tag in the mixed "All" view. */
export type ViewOpts = { showTag: boolean; /** Open each document's upload area by default (step drawer). */ expand?: boolean };
const tagFor = (item: Item, view: ViewOpts) => view.showTag ? <Tag className={CATEGORY_TAG[item.tab_category].className}>{CATEGORY_TAG[item.tab_category].label}</Tag> : null;
const dot = <span aria-hidden className="text-ink-4">·</span>;

// ---------------------------------------------------------------- files
export function FileChip({ file, replace }: { file: DmsFile; replace?: (file: File) => void }) {
  const { staffName, data } = useCockpit();
  const linked = file.payment_id ? data.payments.find(payment => payment.id === file.payment_id) : null;
  const [preview, setPreview] = useState("");
  const drop = useFileDrop(files => replace?.(files[0]), { disabled: !replace });
  async function open(download: boolean) {
    const name = download ? dmsFileDownloadName({ studentName: data.student.full_name, ...data }, file) : file.file_name;
    const url = await openStoredFile("student-documents", file.storage_path, download, name);
    if (url && !download) setPreview(url);
  }
  return <div {...(replace ? drop.handlers : {})} className={cn("flex flex-wrap items-center gap-2 rounded-xl bg-white px-3 py-2 text-[12px] ring-1 ring-slate-900/[0.05] transition-colors duration-150 max-sm:gap-x-1 max-sm:gap-y-0 max-sm:rounded-lg max-sm:bg-slate-50 max-sm:pb-0.5 max-sm:text-[13px] max-sm:ring-0", drop.active && DROP_ACTIVE)}>
    <FileText size={15} className="shrink-0 text-blue-500" />
    <div className="min-w-0 flex-1 basis-32 break-all max-sm:basis-[calc(100%-1.5rem)] max-sm:pl-1">
      <p className="font-medium text-ink max-sm:line-clamp-1">{file.file_name}</p>
      <p className="text-[11.5px] text-ink-3"><span className="figure">v{file.version_number}</span> · <span className="tabular">{formatDateTime(file.uploaded_at)}</span> · {staffName(file.uploaded_by) ?? "Staff"}{linked && <> · <span className="figure text-blue-600">{linked.payment_ref}</span></>}</p>
    </div>
    <button type="button" className={miniBtn} onClick={() => open(false)}>Preview</button>
    <button type="button" className={miniBtn} onClick={() => open(true)}>Download</button>
    {replace && <label className={miniBtn}>Replace<input aria-label={"Replace " + file.file_name} type="file" accept={ACCEPT_ATTR} className="sr-only" onChange={e => { const f = e.target.files?.[0]; if (f) replace(f); e.target.value = ""; }} /></label>}
    <Modal open={!!preview} onClose={() => setPreview("")} title={file.file_name} size="xl">
      {preview && <iframe className="h-[65vh] w-full" title={file.file_name} src={preview} />}
    </Modal>
  </div>;
}
/** This item's files: server rows plus files registered moments ago in this tab (shown before the refresh lands). */
export function useItemFiles(itemId: string) {
  const { data } = useCockpit();
  const { recent, replaced } = useUploads();
  return mergeFiles(data.dmsFiles, recent, replaced).filter(file => file.dms_item_id === itemId);
}

/**
 * One-shot upload used by payment receipts and apostilles: XHR to the private bucket with progress in the toast,
 * then registration through /api/dms/files (lib/dms-upload). Never a Server Action, so it cannot queue behind a
 * page refresh. Returns null on success, otherwise the readable error.
 */
export async function sendFile(item: Item, selection: File, kind: FileKind, previous: string | null = null, payment: string | null = null, role: PaymentFileRole | null = null): Promise<string | null> {
  const toastId = toast.loading(`Uploading ${selection.name}…`);
  try {
    const file = prepareFile(selection);
    const path = dmsPath(item, file, kind);
    let shown = 0;
    await putObject(path, file, { onProgress: fraction => {
      const pct = Math.round(fraction * 100);
      if (pct - shown >= 10 || pct === 100) { shown = pct; toast.loading(`Uploading ${selection.name}… ${pct}%`, { id: toastId }); }
    } });
    toast.loading(`Saving ${selection.name}…`, { id: toastId });
    await registerObject({ p_item: item.id, p_path: path, p_name: file.name, p_mime: file.type, p_size: file.size, p_replace: previous, p_payment: payment, p_role: role });
    toast.success(`${file.name} saved`, { id: toastId });
    return null;
  } catch (cause) {
    const message = cause instanceof UploadError ? cause.message : "Upload interrupted. Please try again.";
    console.error("[dms upload]", cause);
    toast.error(`Could not upload ${selection.name}`, { id: toastId, description: message });
    return message;
  }
}

function FileHistory({ files, onReplace }: { files: DmsFile[]; onReplace?: (file: File, id: string) => void }) {
  return files.filter(file => file.is_current).map(file => {
    const history: DmsFile[] = [];
    let previous = files.find(candidate => candidate.replaced_by_file_id === file.id);
    while (previous) {
      history.push(previous);
      const id = previous.id;
      previous = files.find(candidate => candidate.replaced_by_file_id === id);
    }
    return <div key={file.id} className="space-y-1.5">
      <FileChip file={file} replace={onReplace ? next => onReplace(next, file.id) : undefined} />
      {history.length > 0 && <details className="ml-1 text-xs">
        <summary className="cursor-pointer py-1 text-[12px] font-medium text-blue-600 hover:text-blue-700">Version history ({history.length})</summary>
        <div className="space-y-1.5">{history.map(version => <FileChip key={version.id} file={version} />)}</div>
      </details>}
    </div>;
  });
}

const itemState = (status: Status): [BadgeTone, string, IconTone] =>
  status === "completed" ? ["emerald", "Completed", "emerald"]
  : status === "in_progress" ? ["blue", "In Progress", "blue"]
  : status === "not_applicable" ? ["slate", statuses.not_applicable, "slate"]
  : ["amber", "Pending", "blue"];

// ---------------------------------------------------------------- Test Schedule (status + IST date & time)
const TEST_SCHEDULE: Record<TestScheduleStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: "Pending", tone: "amber" },
  passed: { label: "Passed", tone: "emerald" },
  rescheduled: { label: "Rescheduled", tone: "blue" },
};
export const testScheduleBadge = (status: TestScheduleStatus) => TEST_SCHEDULE[status];

/** Upload-free tasks staff move by hand (016): not payments, profile rules or special kinds. */
const isManualTask = (item: Item) => !item.requires_upload && !item.is_folder && !item.special_kind && !item.person
  && !item.payment_category && !item.is_activation_payment && item.condition_rule === "none";

const fieldCls = "h-10 sm:h-8 rounded-full bg-slate-50 px-3 text-[12.5px] text-ink ring-1 ring-slate-900/[0.06] outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-blue-500/40 disabled:opacity-50";

/** Stage 01 Test Schedule: writes students.test_schedule_status + test_schedule_at (single source of truth, 019). */
function TestScheduleRow({ item, view }: { item: Item; view: ViewOpts }) {
  const { data } = useCockpit();
  const s = data.student;
  // Remount when the saved value changes so the draft resets to the server state.
  return <TestScheduleEditor key={`${s.test_schedule_status}|${s.test_schedule_at ?? ""}`} item={item} view={view} />;
}
function TestScheduleEditor({ item, view }: { item: Item; view: ViewOpts }) {
  const { data } = useCockpit();
  const s = data.student;
  const [saving, start] = useTransition();
  const savedLocal = s.test_schedule_at ? istLocalInput(new Date(s.test_schedule_at)) : "";
  const [date, setDate] = useState(savedLocal.slice(0, 10));
  const [time, setTime] = useState(savedLocal.slice(11, 16));
  const draftLocal = date && time ? `${date}T${time}` : "";
  const partial = Boolean(date) !== Boolean(time);
  const dirty = partial || draftLocal !== savedLocal;
  const disabled = saving || s.status !== "active";
  const badge = TEST_SCHEDULE[s.test_schedule_status];

  const commit = (status: TestScheduleStatus) => {
    if (partial) return void toast.error("Pick both a date and a time, or clear both.");
    start(async () => {
      const at = draftLocal ? `${draftLocal}:00+05:30` : null;
      const result = await setTestSchedule({ studentId: s.id, status, at });
      if (!result.ok) toast.error(result.error.message);
      else {
        emitCrmChange({ studentId: s.id, tables: DOCUMENT_TABLES, refreshed: true });
        toast.success(`Test Schedule: ${TEST_SCHEDULE[status].label}${at ? ` · ${formatShortDateTime(at)}` : ""}`, { description: "Student Details updated · logged to Activity" });
      }
    });
  };

  return <Row icon={<CalendarClock />} tone="violet" title={item.title}
    meta={<>{tagFor(item, view)}<span>No upload</span>{dot}<span>Syncs to Student Details</span>{item.is_optional && <>{dot}<span>Optional</span></>}</>}
    details={<div className="flex flex-wrap items-center gap-2 px-4 pb-3.5 sm:pl-[60px] max-sm:pl-[60px]">
      <div role="radiogroup" aria-label="Test Schedule status" className="inline-flex max-w-full flex-wrap rounded-full bg-slate-100 p-0.5 max-sm:rounded-2xl">
        {(Object.keys(TEST_SCHEDULE) as TestScheduleStatus[]).map(key => {
          const active = s.test_schedule_status === key;
          return <button key={key} type="button" role="radio" aria-checked={active} disabled={disabled}
            onClick={() => (active && !dirty ? undefined : commit(key))}
            className={cn("h-9 rounded-full px-3 text-[12.5px] font-medium transition-[background-color,color,box-shadow] duration-150 disabled:cursor-not-allowed sm:h-7",
              active ? "bg-white text-ink shadow-[0_1px_3px_rgba(15,23,42,0.12)]" : "text-ink-3 hover:text-ink")}>
            {TEST_SCHEDULE[key].label}
          </button>;
        })}
      </div>
      <IndianDateInput aria-label="Test date (IST)" className="w-40 max-[399px]:w-full" inputClassName={cn(fieldCls, "figure h-8 w-full border-0 pr-9")} value={date} disabled={disabled} onChange={setDate} />
      <input type="time" aria-label="Test time (IST)" className={cn(fieldCls, "figure")} value={time} disabled={disabled} onChange={e => setTime(e.target.value)} />
      <span className="text-[11.5px] text-ink-4">IST</span>
      {dirty && <>
        <button type="button" disabled={disabled} onClick={() => commit(s.test_schedule_status)} className="inline-flex h-8 items-center gap-1 rounded-full bg-blue-600 px-3.5 text-[12.5px] font-medium text-white shadow-[0_4px_14px_rgba(37,99,235,0.25)] hover:bg-blue-700 disabled:opacity-60 [&_svg]:size-3.5"><Check /> Save</button>
        <button type="button" disabled={disabled} onClick={() => { setDate(savedLocal.slice(0, 10)); setTime(savedLocal.slice(11, 16)); }} className={miniBtn}>Cancel</button>
      </>}
      {!dirty && savedLocal && <button type="button" disabled={disabled} onClick={() => { setDate(""); setTime(""); }} className={miniBtn}>Clear date</button>}
    </div>}>
    <Pill tone={badge.tone} label={s.test_schedule_at ? `${badge.label} · ${formatShortDateTime(s.test_schedule_at)}` : badge.label} />
  </Row>;
}

// ---------------------------------------------------------------- payment-synced rows (state from Payments; files shared)
const ROLE_FILE_ID: Record<PaymentFileRole, keyof PaymentRecord> = {
  receipt: "receipt_file_id", swift_receipt: "swift_receipt_file_id", payment_proof: "payment_proof_file_id", tt_copy: "tt_copy_file_id",
};

/**
 * 047: the canonical file(s) behind a payment document slot (Payment Proof, TT Copy, receipt), wherever they were
 * uploaded — Payments, this step, or Documents: ONE student_dms_files row linked to the payment, listed here with
 * preview / download / replace (a new version; history stays in Documents). When it is genuinely missing, one
 * upload attaches it to the payment it belongs to (never a second copy on another item).
 */
function PaymentSlotFiles({ item, link }: { item: Item; link: DocumentLink | null }) {
  const { data } = useCockpit();
  const { recent, replaced } = useUploads();
  const [busy, setBusy] = useState(false);
  const role: PaymentFileRole = item.payment_file_role ?? "receipt";
  const label = PAYMENT_FILE_ROLES[role];
  const ids = new Set(link?.file_ids ?? []);
  const files = mergeFiles(data.dmsFiles, recent, replaced)
    .filter(file => file.is_current && file.file_kind === "original" && file.payment_id && (ids.has(file.id) || file.dms_item_id === item.id));
  const payments = data.payments.filter(payment => payment.category === item.payment_category && payment.status !== "rejected");
  // The newest payment still without this file is where a missing one belongs (register_dms_file re-checks it).
  const target = [...payments].sort((a, b) => (b.paid_at ?? b.paid_on).localeCompare(a.paid_at ?? a.paid_on))
    .find(payment => !payment[ROLE_FILE_ID[role]] && !files.some(file => file.payment_id === payment.id && (file.payment_file_role ?? "receipt") === role)) ?? null;
  const notRequired = link?.state === "not_required";
  const needsUpload = !notRequired && Boolean(target) && (link ? link.state === "missing" : files.length === 0);

  async function send(next: File, previous: DmsFile | null) {
    if (busy) return;
    const owner = previous ? data.dmsItems.find(candidate => candidate.id === previous.dms_item_id) ?? item : item;
    setBusy(true);
    // registerObject announces the change: Stages, Payments, Documents, Finance and Visa refresh (debounced).
    await sendFile(owner, next, "original", previous?.id ?? null, previous?.payment_id ?? target?.id ?? null, previous?.payment_file_role ?? role).finally(() => setBusy(false));
  }

  // Nothing logged yet: the slot's pill reads "Log payment first" and the step's payment card holds the one action.
  if (!files.length && !needsUpload) return null;
  return <div className="space-y-1.5 px-4 pb-3 sm:pl-[60px]">
    {files.map(file => <FileChip key={file.id} file={file} replace={busy ? undefined : next => void send(next, file)} />)}
    {needsUpload && target && <label className={cn("flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-amber-300 bg-amber-50/50 px-3 py-2 text-[12px] font-medium text-amber-800 transition-colors duration-150 hover:border-blue-400 hover:bg-blue-50/40 hover:text-blue-700 focus-within:ring-2 focus-within:ring-blue-500/30", busy && "pointer-events-none opacity-60")}>
      <Upload size={14} className="shrink-0" />
      <span className="min-w-0 flex-1">{busy ? `Uploading ${label}…` : <>{label} pending · upload once for <span className="figure">{target.payment_ref}</span></>}</span>
      <input aria-label={`Upload ${label} for ${target.payment_ref}`} className="sr-only" type="file" accept={ACCEPT_ATTR} disabled={busy}
        onChange={event => { const next = event.target.files?.[0]; if (next) void send(next, null); event.target.value = ""; }} />
    </label>}
  </div>;
}

function PaymentTaskRow({ item, view }: { item: Item; view: ViewOpts }) {
  const { data, actions } = useCockpit();
  const category = item.is_activation_payment ? data.paymentCategories.find(c => c.key === "admission_fee") : data.paymentCategories.find(c => c.key === item.payment_category);
  const summary = category ? summarizeCategory(data, category) : null;
  // 047: the slot's state comes from v_student_document_links (the canonical file may live on the payment record).
  const link = data.documentLinks.find(l => l.item_id === item.id) ?? null;
  const receipt = item.payment_category ? (link ? link.file_ids.length > 0 : data.dmsFiles.some(f => f.dms_item_id === item.id && f.is_current && f.payment_id)) : null;
  const paid = item.is_activation_payment ? Boolean(data.student.gate0_cleared_at) && (summary?.remaining ?? 0) <= 0 : Boolean(summary && summary.remaining <= 0 && summary.confirmed > 0);
  const partial = !paid && (item.is_activation_payment ? Boolean(data.student.gate0_cleared_at) || (summary?.confirmed ?? 0) > 0 : (summary?.confirmed ?? 0) > 0);
  const docSlot = Boolean(link && item.payment_file_role && item.payment_file_role !== "receipt");
  const roleLabel = PAYMENT_FILE_ROLES[item.payment_file_role ?? "receipt"];
  const [tone, label]: [BadgeTone, string] = docSlot && link
    ? [link.state === "uploaded" ? "emerald" : link.state === "not_required" ? "slate" : link.state === "missing" ? "amber" : "slate",
      link.state === "missing" ? `${roleLabel} pending` : DOCUMENT_LINK_LABELS[link.state]]
    : link?.state === "balance_due" && link.fee_remaining !== null && link.fee_currency
      ? ["amber", `${formatCurrency(link.fee_remaining, link.fee_currency)} due`]
      : paid ? ["emerald", "Paid"] : partial ? ["amber", "Partial"] : ["slate", "Pending"];
  const done = docSlot ? link?.state === "uploaded" : paid;
  return <Row icon={done ? <CircleCheckBig /> : <Wallet />} tone={done ? "emerald" : "blue"} title={item.title}
    meta={<>{tagFor(item, view)}<span>Synced from Payments</span>
      {item.is_activation_payment && <>{dot}<span>{data.student.gate0_cleared_at ? "Enrollment activated" : "Activates Stage 01"}</span></>}
      {receipt !== null && !docSlot && <>{dot}<span>{receipt ? "Documents attached" : "No documents yet"}</span></>}
      {docSlot && link?.state === "not_required" && <>{dot}<span>Link Transfer only</span></>}
      {item.is_optional && <>{dot}<span>Optional</span></>}</>}
    details={item.payment_category && !item.is_activation_payment ? <PaymentSlotFiles item={item} link={link} /> : undefined}>
    <Pill tone={tone} label={label} />
    <button type="button" onClick={() => actions.showPayments(category?.fee_code)} className={linkBtn}>Open Payments <ArrowRight /></button>
  </Row>;
}

/** Stage 06 gate: Admission Fee dues (016). Read-only; managed in Payments. */
function AdmissionDuesRow() {
  const { data, actions } = useCockpit();
  const a = data.admission;
  if (!a) return null;
  const [tone, label]: [BadgeTone, string] = a.dues_cleared_at ? ["emerald", "Cleared"]
    : a.remaining_inr > 0 ? ["amber", `${formatCurrency(a.remaining_inr, "INR")} due`]
    : a.payment_type === "upfront" ? ["amber", "Not cleared"] : ["emerald", "No dues"];
  return <Row icon={<BadgeCheck />} tone={tone === "emerald" ? "emerald" : "amber"} title="Admission Fee Dues Cleared"
    meta={<><span>Synced from Payments</span>{dot}<span>Required before Pre-Departure{a.payment_type === "upfront" ? " (upfront)" : ""}</span></>}>
    <Pill tone={tone} label={label} />
    <button type="button" onClick={() => actions.showPayments("ADMISSION_FEE")} className={linkBtn}>Open Payments <ArrowRight /></button>
  </Row>;
}

export function ItemRow({ item, view, onRemove }: { item: Item; view: ViewOpts; onRemove?: () => void }) {
  if (item.special_kind === "test_schedule") return <TestScheduleRow item={item} view={view} />;
  if (item.payment_category || item.is_activation_payment) return <PaymentTaskRow item={item} view={view} />;
  return <OperationalRow item={item} view={view} onRemove={onRemove} />;
}

// ---------------------------------------------------------------- operational row (uploads, manual status, remarks)
export function OperationalRow({ item, view, onRemove }: { item: Item; view: ViewOpts; onRemove?: () => void }) {
  const { data } = useCockpit();
  const paymentDoc = isPaymentDocument(item);
  // 018: visa stages are read-only outside the Visa Department (payment managers keep receipt-type documents).
  const readOnly = false;
  const uploads = useUploads();
  const [expanded, setExpanded] = useState(Boolean(view.expand));
  const [saving, start] = useTransition();
  const uploading = uploads.tasks.some(task => task.itemId === item.id && (task.status === "uploading" || task.status === "registering"));
  const busy = saving;
  const [notes, setNotes] = useState(item.remarks ?? "");
  const files = useItemFiles(item.id).filter(file => file.file_kind === "original");
  const count = files.filter(file => file.is_current).length;
  const manual = isManualTask(item);
  const canUpload = !readOnly && !manual && item.status !== "not_applicable";
  const passportToggle = item.special_kind === "student_passport" && canUpload && !count && item.status !== "completed";
  const [tone, label, iconTone] = itemState(item.status);
  // 047: Flight Ticket / Visa Received are also satisfied by the current Travel record (one canonical document).
  const travelLinked = Boolean(item.linked_travel_doc && data.documentLinks.some(l => l.item_id === item.id && l.travel_record_id));

  function save(changes: Parameters<typeof editChecklist>[0]["changes"]) {
    start(async () => {
      const result = await editChecklist({ id: item.id, student: item.student_id, changes });
      if (!result.ok) toast.error(result.error.message);
      else emitCrmChange({ studentId: item.student_id, tables: DOCUMENT_TABLES, refreshed: true });
    });
  }
  function setManualStatus(next: Status) {
    if (next === "not_applicable" && notes.trim().length < 5) {
      setExpanded(true);
      toast.error("Add a remark (min 5 characters) before marking Not Applicable.");
      return;
    }
    save(next === "not_applicable" && notes !== (item.remarks ?? "") ? { status: next, remarks: notes } : { status: next });
  }

  // Upload state lives in the cockpit-level UploadProvider: progress per file, Retry on failure, and the
  // spinner always ends because every task settles to done or error.
  function upload(batch: File[], previous: string | null = null) {
    if (!batch.length) return;
    setExpanded(true);
    uploads.start(item, batch, previous);
  }
  // Same queue as the Upload input (it accepts more files while uploading); off when uploads are not allowed.
  const rowDrop = useFileDrop(upload, { disabled: !canUpload || busy, multiple: true });
  const boxDrop = useFileDrop(upload, { disabled: !canUpload || busy, multiple: true });

  return <Row icon={item.status === "completed" ? <CircleCheckBig /> : paymentDoc ? <Wallet /> : <FileText />} tone={iconTone} title={item.title} muted={item.status === "not_applicable"}
    drop={canUpload ? rowDrop : undefined}
    meta={<>
      {tagFor(item, view)}
      {paymentDoc && <Tag className="bg-emerald-50 text-emerald-700">Payment doc</Tag>}
      {manual ? <span>Task</span> : <span>{count ? `${count} ${count === 1 ? "file" : "files"}` : travelLinked ? "On file in Travel" : "No files yet"}</span>}
      {item.is_optional && !item.person && <>{dot}<span>Optional</span></>}
      {item.condition_rule !== "none" && <>{dot}<span>{conditions[item.condition_rule]}</span></>}
      {readOnly && <>{dot}<span>Read-only</span></>}
      {item.remarks && <>{dot}<span className="min-w-0 max-w-full truncate sm:max-w-[260px]" title={item.remarks}>“{item.remarks}”</span></>}
    </>}
    details={<>
      <UploadQueue itemId={item.id} className="px-4 pb-2.5 sm:pl-[60px]" />
      <ParentOcrStatusLine item={item} files={files} className="px-4 pb-2.5 sm:pl-[60px]" />
      {expanded && <fieldset disabled={busy || readOnly} className="mx-4 mb-3 sm:ml-[60px] space-y-3 rounded-xl bg-slate-50/80 p-4 text-[12px] max-sm:rounded-none max-sm:bg-transparent max-sm:p-0 max-sm:pb-1">
        <label className="block"><span className="micro-label">Remarks</span><Textarea className="mt-1 min-h-16 bg-white text-[13px]" value={notes} onChange={event => setNotes(event.target.value)} maxLength={10000} /></label>
        {!readOnly && notes !== (item.remarks ?? "") && <button type="button" className={softBtn} onClick={() => save({ remarks: notes || null })}>Save remarks</button>}
        {canUpload && <label className={cn("flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white p-3.5 font-medium text-ink-2 transition-colors duration-150 hover:border-blue-400 hover:text-blue-600 focus-within:ring-2 focus-within:ring-blue-500/30", boxDrop.active && DROP_ACTIVE)}
          {...boxDrop.handlers}>
          <Upload size={15} />{uploading ? "Uploading… drop more files to queue them" : "Drop files or choose files"}
          <input className="sr-only" type="file" multiple accept={ACCEPT_ATTR} onChange={event => { upload(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
        </label>}
        <FileHistory files={files} onReplace={canUpload ? (file, id) => upload([file], id) : undefined} />
        {files.length > 0 && <p className="text-[11.5px] text-ink-3">Files are stored once and also listed in Documents.</p>}
      </fieldset>}
    </>}>
    <Pill tone={tone} label={label} />
    {manual && <select aria-label={`Status for ${item.title}`} className={cn(fieldCls, "cursor-pointer")} value={item.status} disabled={busy || readOnly || data.student.status !== "active"}
      onChange={event => setManualStatus(event.target.value as Status)}>
      {(Object.keys(statuses) as Status[]).map(key => <option key={key} value={key}>{statuses[key]}</option>)}
    </select>}
    {passportToggle && <button type="button" className={softBtn} disabled={busy} aria-pressed={item.status === "in_progress"}
      onClick={() => save({ status: item.status === "in_progress" ? "pending" : "in_progress" })}>
      {item.status === "in_progress" ? "In Progress ✓" : "Mark In Progress"}
    </button>}
    {canUpload && <label className={cn(linkBtn, "focus-within:ring-2 focus-within:ring-blue-500/30")}>
      <Upload /> {uploading ? "Uploading…" : "Upload"}
      <input aria-label={`Upload to ${item.title}`} className="sr-only" type="file" multiple accept={ACCEPT_ATTR}
        onChange={event => { upload(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
    </label>}
    {onRemove && !readOnly && files.length === 0 && <button type="button" className={miniBtn} disabled={busy} onClick={onRemove} aria-label={`Remove ${item.person}`}>Remove</button>}
    <button type="button" aria-expanded={expanded} aria-label={`Details for ${item.title}`} onClick={() => setExpanded(!expanded)} className="grid size-10 place-items-center rounded-full text-ink-3 sm:size-8 transition-colors duration-150 hover:bg-slate-100 hover:text-ink">
      <ChevronDown size={16} className={cn("transition-transform duration-150", expanded && "rotate-180")} />
    </button>
  </Row>;
}

export function NameDiversion({ item, rows, view }: { item: Item; rows: Item[]; view: ViewOpts }) {
  const readOnly = false;
  const [busy, start] = useTransition();
  const [tone, label, iconTone] = itemState(item.status === "completed" ? "completed" : "pending");
  function select(person: Person, selected: boolean) {
    start(async () => {
      const result = await setNameDiversionPerson({ p_student: item.student_id, p_parent: item.id, p_person: person, p_selected: selected });
      if (!result.ok) toast.error(result.error.message);
      else emitCrmChange({ studentId: item.student_id, tables: DOCUMENT_TABLES, refreshed: true });
    });
  }
  return <Row icon={<Users />} tone={iconTone} title={item.title}
    meta={<>{tagFor(item, view)}<span>{rows.length ? `${rows.length} ${rows.length === 1 ? "person" : "people"} selected` : "Select each person who needs one"}</span></>}
    details={<>
      <AttachedFiles itemId={item.id} />
      {rows.length > 0 && <ul className="divide-y divide-slate-100 pb-1 pl-2 sm:pl-6 max-sm:border-t max-sm:border-slate-100 max-sm:pl-0">
        {rows.map(row => <ItemRow key={row.id} item={row} view={{ ...view, showTag: false }} onRemove={busy || !row.person ? undefined : () => select(row.person!, false)} />)}
      </ul>}
    </>}>
    <Pill tone={tone} label={label} />
    <select aria-label="Add Name Diversion person" className={cn(fieldCls, "cursor-pointer")} value="" disabled={busy || readOnly}
      onChange={event => { if (event.target.value) select(event.target.value as Person, true); }}>
      <option value="">Add person</option>
      {people.map(person => {
        const added = rows.some(row => row.person === person);
        return <option key={person} value={person} disabled={added}>{person}{added ? " ✓" : ""}</option>;
      })}
    </select>
  </Row>;
}

export function MarksheetApostille({ slot }: { slot: VisaApostille }) {
  const { data } = useCockpit();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const item = data.dmsItems.find(item => item.id === slot.item_id);
  const files = useItemFiles(slot.item_id ?? "");
  const originals = files.filter(file => file.file_kind === "original");
  const apostilles = files.filter(file => file.file_kind === "apostille");
  const hasOriginal = originals.some(file => file.is_current);
  const completed = slot.completed;
  const editable = true;

  async function submitApostille(next: File, previous: string | null = null) {
    if (busy || !item) { toast.info("An apostille upload is already in progress."); return; }
    setBusy(true);
    const failure = await sendFile(item, next, "apostille", previous).finally(() => setBusy(false));
    if (failure) { setError(failure); return; }
    setOpen(false); setFile(null); setError(""); setExpanded(true);
    // registerObject announced the file on the sync bus; refresh directly only when no sync listener is mounted.
    if (!hasCrmListener()) router.refresh();
  }
  const close = useCallback(() => {
    if (busy) return;
    setOpen(false);
    setFile(null);
    setError("");
  }, [busy]);
  function selectFile(next: File | undefined) {
    if (!next || busy) return;
    const invalid = validateFile(documentFile(next), "student-documents");
    setError(invalid ?? "");
    setFile(invalid ? null : next);
  }
  const modalDrop = useFileDrop(files => selectFile(files[0]), { disabled: busy });
  // Dropping on the row = choosing the file for "Add apostille": the same dialog opens with it selected.
  const canAdd = !completed && hasOriginal && editable;
  const rowDrop = useFileDrop(files => { selectFile(files[0]); setOpen(true); }, { disabled: !canAdd || busy || open });

  if (!item) return <Row icon={<Stamp />} tone="slate" title={slot.title} meta={<span>The Onboarding record is missing. Add it in Stage 01 to attach an apostilled copy (optional).</span>}>
    <Pill tone="amber" label="Pending" />
  </Row>;
  return <Row icon={completed ? <CircleCheckBig /> : <Stamp />} tone={completed ? "emerald" : "violet"} title={item.title}
    drop={canAdd ? rowDrop : undefined}
    meta={<><Tag>Apostille</Tag><span>Optional</span>{dot}<span>{hasOriginal ? "Original from Onboarding" : "Upload the original in Stage 01 first"}</span></>}
    details={<>
      {expanded && <div className="mx-4 mb-3 sm:ml-[60px] space-y-2 rounded-xl bg-slate-50/80 p-4 max-sm:rounded-none max-sm:bg-transparent max-sm:p-0 max-sm:pb-1">
        <p className="micro-label">Original · Onboarding</p>
        {hasOriginal ? <FileHistory files={originals} /> : <p className="text-[12px] text-ink-3">Upload the original in Stage 01 first.</p>}
        {completed && <><p className="micro-label pt-1">Apostilled · Visa Application</p>
          <FileHistory files={apostilles} onReplace={busy || !editable ? undefined : (next, id) => { void submitApostille(next, id); }} /></>}
      </div>}
      <Modal open={open} onClose={close} title={`Upload apostilled ${item.title}`} description="This copy is saved alongside the original marksheet.">
        <form className="space-y-4" onSubmit={event => {
          event.preventDefault();
          if (!file) { setError("Choose the apostilled marksheet first."); return; }
          void submitApostille(file);
        }}>
          <button type="button" disabled={busy}
            onClick={() => input.current?.click()}
            {...modalDrop.handlers}
            className={cn("flex w-full flex-col items-center gap-2 rounded-xl border border-dashed p-6 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:opacity-60",
              modalDrop.active ? "border-indigo-500 bg-indigo-100" : "border-indigo-200 bg-indigo-50/50 hover:border-indigo-400 hover:bg-indigo-50")}>
            <Upload size={20} className="pointer-events-none text-indigo-600" />
            <span className="pointer-events-none text-sm font-medium">Drop the apostilled marksheet here</span>
            <span className="pointer-events-none text-xs text-ink-3">PDF, JPG, PNG or WebP · up to 15 MB</span>
            <span className="pointer-events-none mt-1 rounded-md border border-indigo-200 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-700">{file ? "Change file" : "Choose File"}</span>
          </button>
          <input ref={input} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" hidden disabled={busy}
            onChange={event => { selectFile(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} />
          {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
          {file && <div className="flex items-center gap-3 rounded-lg border border-line bg-slate-50 p-3">
            <FileText size={18} className="shrink-0 text-indigo-600" />
            <div className="min-w-0 flex-1">
              <p className="break-all text-sm font-medium">{file.name}</p>
              <p className="text-xs text-ink-3">{formatBytes(file.size)}</p>
            </div>
            <button type="button" className={miniBtn} disabled={busy} onClick={() => setFile(null)}>Remove</button>
          </div>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={close}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy || !file}>{busy ? "Uploading…" : "Upload apostille"}</Button>
          </div>
        </form>
      </Modal>
    </>}>
    <Pill tone={completed ? "emerald" : "amber"} label={completed ? "Apostilled" : "Pending"} />
    {!completed && <button type="button" className={linkBtn} disabled={!hasOriginal || busy || !editable} onClick={() => setOpen(true)}><Upload /> Add apostille</button>}
    <button type="button" aria-expanded={expanded} aria-label={`Files for ${item.title}`} onClick={() => setExpanded(!expanded)} className="grid size-10 place-items-center rounded-full text-ink-3 sm:size-8 transition-colors duration-150 hover:bg-slate-100 hover:text-ink">
      <ChevronDown size={16} className={cn("transition-transform duration-150", expanded && "rotate-180")} />
    </button>
  </Row>;
}

// ---------------------------------------------------------------- checklist tree (order: lib/dms taskOrder)

export function Checklist({ items, view, parent = null, marksheets = [] }: { items: Item[]; view: ViewOpts; parent?: string | null; marksheets?: VisaApostille[] }) {
  const { data } = useCockpit();
  const rows = items.filter(item => item.parent_item_id === parent);
  // Profile-excluded items (e.g. minor-only documents for adults, 020) stay hidden unless they already hold files.
  const hidden = rows.filter(item => !item.is_folder && item.status === "not_applicable"
    && (item.condition_rule === "none" || data.dmsFiles.some(file => file.dms_item_id === item.id)));
  return <>
    {rows.filter(item => item.is_folder || item.status !== "not_applicable").map(item => {
      if (item.special_kind === "name_diversion") return <NameDiversion key={item.id} item={item} view={view} rows={items.filter(child => child.parent_item_id === item.id)} />;
      if (!item.is_folder) return <ItemRow key={item.id} item={item} view={view} />;
      const linked = item.title === "Visa Doc" ? marksheets : [];
      const tally = progress(items.filter(child => child.parent_item_id === item.id));
      const done = tally.count > 0 && tally.done === tally.count;
      return <li key={item.id} className="list-none">
        <details open className="group">
          <summary className="flex min-h-[60px] cursor-pointer list-none items-center gap-3 px-3 py-3 sm:px-4 max-sm:px-4 transition-colors duration-150 hover:bg-slate-50/60 [&::-webkit-details-marker]:hidden">
            <RowIcon tone={done ? "emerald" : "amber"}>{done ? <CircleCheckBig /> : <Folder />}</RowIcon>
            <div className="min-w-0 flex-1">
              <p className="break-words text-[13.5px] font-semibold text-ink sm:truncate">{item.title}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
                {tagFor(item, view)}
                <ProgressBar value={tally.percent} label={`${item.title} progress`} className="w-24" />
                <span className="tabular">{tally.done}/{tally.count} completed</span>
              </div>
            </div>
            <ChevronDown size={16} className="shrink-0 text-ink-4 transition-transform duration-150 group-open:rotate-180" />
          </summary>
          <AttachedFiles itemId={item.id} />
          <ul className="divide-y divide-slate-100 pb-1 pl-2 sm:pl-6 max-sm:border-t max-sm:border-slate-100 max-sm:pl-0">
            <Checklist items={items} view={{ ...view, showTag: false }} parent={item.id} />
            {linked.map(marksheet => <MarksheetApostille key={marksheet.grade} slot={marksheet} />)}
          </ul>
        </details>
      </li>;
    })}
    {hidden.length > 0 && <li className="list-none">
      <details>
        <summary className="cursor-pointer list-none px-4 py-2.5 text-[12px] font-medium text-ink-3 hover:text-ink-2 [&::-webkit-details-marker]:hidden">Show {hidden.length} not applicable</summary>
        <ul>{hidden.map(item => <ItemRow key={item.id} item={item} view={view} />)}</ul>
      </details>
    </li>}
  </>;
}

// ---------------------------------------------------------------- compact document slots (step drawer, 032)
/** File name as a link that opens a 60-second signed preview; the version shows when it is not the first. */
function FileLink({ file }: { file: DmsFile }) {
  const [preview, setPreview] = useState("");
  async function open() {
    const url = await openStoredFile("student-documents", file.storage_path, false, file.file_name);
    if (url) setPreview(url);
  }
  return <>
    <button type="button" onClick={open} title={`Preview ${file.file_name}`}
      className="inline-flex min-w-0 max-w-full items-center gap-1 truncate text-[12px] font-medium text-blue-600 max-sm:min-h-9 max-sm:text-[12.5px] max-sm:text-ink-3 hover:text-blue-700 hover:underline">
      <FileText size={12} className="shrink-0" /><span className="truncate">{file.file_name}</span>
      {file.version_number > 1 ? <span className="figure shrink-0 text-[10.5px] font-normal text-ink-4">v{file.version_number}</span> : null}
    </button>
    <Modal open={!!preview} onClose={() => setPreview("")} title={file.file_name} size="xl">
      {preview && <iframe className="h-[65vh] w-full" title={file.file_name} src={preview} />}
    </Modal>
  </>;
}

/** Phones: slots are flat rows split by a hairline (the drawer is the only surface). */
const slotCls = "list-none rounded-xl border border-slate-200/80 bg-white px-3 py-2.5 max-sm:rounded-none max-sm:border-0 max-sm:border-b max-sm:border-slate-100 max-sm:px-0 max-sm:py-3";
const compactUpload = "inline-flex h-9 sm:h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-blue-600 px-2.5 text-[12px] font-semibold text-white shadow-sm transition-colors duration-150 hover:bg-blue-700 focus-within:ring-2 focus-within:ring-blue-500/40 [&_svg]:size-3.5";

/**
 * One document slot: name · Uploaded/Pending pill · right-aligned Upload; current files sit underneath as preview
 * links with Replace (a new version; earlier versions stay in Documents). Upload progress, the error and Retry
 * render inline from the shared UploadProvider. Drop files anywhere on the row.
 */
function DocumentSlot({ item, label }: { item: Item; /** Shorter title inside a labelled group (049: "Aadhaar Card" under Mother). */ label?: string }) {
  const uploads = useUploads();
  const files = useItemFiles(item.id).filter(file => file.file_kind === "original" && file.is_current);
  const uploading = uploads.tasks.some(task => task.itemId === item.id && (task.status === "uploading" || task.status === "registering"));
  const canUpload = item.status !== "not_applicable";
  const uploaded = files.length > 0 || item.status === "completed";
  const upload = (batch: File[], previous: string | null = null) => { if (batch.length && canUpload) uploads.start(item, batch, previous); };
  const drop = useFileDrop(upload, { disabled: !canUpload, multiple: true });
  return <li className={cn(slotCls, "min-w-0 transition-colors duration-150", drop.active && DROP_ACTIVE)} {...drop.handlers}>
    <div className="flex min-w-0 items-center gap-2">
      {uploaded ? <CircleCheckBig aria-hidden className="size-[18px] shrink-0 text-emerald-600 sm:hidden" /> : null}
      <p className={cn("min-w-0 flex-1 truncate text-[13px] font-medium max-sm:whitespace-normal max-sm:text-[14.5px] max-sm:leading-5", item.status === "not_applicable" ? "text-ink-3" : "text-ink")} title={item.title}>
        {label ?? item.title}
        {item.is_optional && !item.person ? <span className="ml-1.5 text-[11.5px] font-normal text-ink-4">Optional</span> : null}
        {item.condition_rule !== "none" ? <span className="ml-1.5 text-[11.5px] font-normal text-ink-4">{conditions[item.condition_rule]}</span> : null}
      </p>
      <span className={cn("inline-flex shrink-0", uploaded && "max-sm:sr-only")}><Pill tone={uploaded ? "emerald" : "amber"} label={uploaded ? "Uploaded" : "Pending"} /></span>
      {canUpload && <label className={cn(compactUpload, uploaded && "max-sm:-mr-2 max-sm:bg-transparent max-sm:text-blue-600 max-sm:shadow-none max-sm:hover:bg-blue-50")}>
        <Upload /> {uploading ? "Uploading…" : files.length ? "Add" : "Upload"}
        <input aria-label={`Upload to ${item.title}`} className="sr-only" type="file" multiple accept={ACCEPT_ATTR}
          onChange={event => { upload(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
      </label>}
    </div>
    {files.length > 0 && <ul className="mt-1.5 space-y-1 max-sm:mt-0 max-sm:space-y-0 max-sm:pl-[26px]">
      {files.map(file => <SlotFile key={file.id} file={file} onReplace={canUpload ? next => upload([next], file.id) : undefined} />)}
    </ul>}
    <ParentOcrStatusLine item={item} files={files} className={cn("mt-1.5 max-sm:mt-0", uploaded && "max-sm:pl-[26px]")} />
    <UploadQueue itemId={item.id} className="mt-2" />
  </li>;
}

/** A current file under a DocumentSlot: preview link + Replace; dropping a file on this line replaces it. */
function SlotFile({ file, onReplace }: { file: DmsFile; onReplace?: (file: File) => void }) {
  const drop = useFileDrop(files => onReplace?.(files[0]), { disabled: !onReplace });
  return <li {...(onReplace ? drop.handlers : {})} className={cn("flex min-w-0 items-center gap-2 rounded-md transition-colors duration-150", drop.active && DROP_ACTIVE)}>
    <span className="min-w-0 flex-1"><FileLink file={file} /></span>
    {onReplace && <label className="shrink-0 cursor-pointer rounded-md px-2 py-2 text-[11.5px] sm:px-1.5 sm:py-0.5 font-medium text-ink-3 max-sm:-mr-2 max-sm:text-[12.5px] max-sm:text-blue-600 hover:bg-slate-100 hover:text-ink focus-within:ring-2 focus-within:ring-blue-500/30">
      Replace<input aria-label={`Replace ${file.file_name}`} className="sr-only" type="file" accept={ACCEPT_ATTR}
        onChange={event => { const next = event.target.files?.[0]; if (next) onReplace(next); event.target.value = ""; }} />
    </label>}
  </li>;
}

/** Grid for document-heavy steps (e.g. Stage 01 · Document Collection): one column on mobile, two equal columns from md. */
export const SLOT_GRID = "grid grid-cols-1 gap-3 md:grid-cols-2 max-sm:gap-0";
/** In the 2-column grid, rows that are not plain document slots span both columns. */
const FULL_ROW = "md:col-span-2";

/**
 * Display-only pairing for the 2-column grid (template order is untouched): the two marksheets share the first row,
 * the next two certificates the second, then the Student Passport opens the ID documents (Passport | Aadhaar,
 * PAN | Mother's Aadhaar …). Lists without exactly that shape keep their template order.
 */
function pairDocumentSlots(rows: Item[]): Item[] {
  const passport = rows.find(item => item.special_kind === "student_passport");
  const marksheets = rows.filter(item => item.special_kind === "marksheet");
  if (!passport || marksheets.length !== 2 || rows.some(item => item.is_folder)) return rows;
  const rest = rows.filter(item => item !== passport && item.special_kind !== "marksheet");
  if (rest.length < 2) return rows;
  return [...marksheets, ...rest.slice(0, 2), passport, ...rest.slice(2)];
}

/**
 * Step drawer checklist (032): a tight list of document slots. Upload documents use DocumentSlot; special rows
 * (Test Schedule, payment rows, Name Diversion, manual tasks) keep their full controls inside the same frame;
 * sub-folders become a small heading followed by their slots.
 */
export function CompactChecklist({ items, parent = null, grid = false }: { items: Item[]; parent?: string | null;
  /** Two-column layout: the caller renders the list as SLOT_GRID; special rows, headings and toggles span both columns. */
  grid?: boolean }) {
  const { data } = useCockpit();
  const view: ViewOpts = { showTag: false };
  const all = items.filter(item => item.parent_item_id === parent).sort(taskOrder);
  // 049: the Mother / Father identity documents render together under person sub-labels (found by tag, never by code).
  // 050 + 051: the Student's own Passport / Aadhaar / PAN and Class 12th Marksheet stay in place in Document Collection (their
  // DocumentSlot carries the OCR line).
  const parentDocs = all.filter(item => !item.is_folder && item.status !== "not_applicable" && parentSlotOf(item)
    && item.parent_identity_role !== "student");
  const sorted = all.filter(item => !parentDocs.includes(item));
  const rows = grid ? pairDocumentSlots(sorted) : sorted;
  const wide = grid ? FULL_ROW : null;
  const hidden = rows.filter(item => !item.is_folder && item.status === "not_applicable"
    && (item.condition_rule === "none" || data.dmsFiles.some(file => file.dms_item_id === item.id)));
  const slot = (item: Item) => {
    if (item.special_kind === "name_diversion") return <li key={item.id} className={cn(slotCls, "p-0 max-sm:-mx-4 max-sm:py-0", wide)}><ul><NameDiversion item={item} view={view} rows={items.filter(child => child.parent_item_id === item.id)} /></ul></li>;
    if (item.special_kind === "test_schedule" || item.payment_category || item.is_activation_payment || isManualTask(item))
      return <li key={item.id} className={cn(slotCls, "overflow-hidden p-0 max-sm:-mx-4 max-sm:py-0", wide)}><ul><ItemRow item={item} view={view} /></ul></li>;
    return <DocumentSlot key={item.id} item={item} />;
  };
  return <>
    {rows.filter(item => item.is_folder || item.status !== "not_applicable").map(item => {
      if (!item.is_folder) return slot(item);
      const tally = progress(items.filter(child => child.parent_item_id === item.id));
      return <li key={item.id} className={cn("list-none space-y-1.5 pt-1", wide)}>
        <p className="flex items-center gap-2 px-1 text-[12px] font-semibold text-ink-2">
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          <span className="tabular font-normal text-ink-3">{tally.done}/{tally.count}</span>
        </p>
        <ul className={grid ? SLOT_GRID : "space-y-1.5"}><CompactChecklist items={items} parent={item.id} grid={grid} /></ul>
      </li>;
    })}
    {parentDocs.length > 0 && <ParentIdentityGroup items={parentDocs} className={wide ?? undefined} />}
    {hidden.length > 0 && <li className={cn("list-none", wide)}>
      <details>
        <summary className="cursor-pointer list-none px-1 py-1 text-[12px] font-medium text-ink-3 hover:text-ink-2 [&::-webkit-details-marker]:hidden">Show {hidden.length} not applicable</summary>
        <ul className={cn("mt-1.5", grid ? SLOT_GRID : "space-y-1.5")}>{hidden.map(slot)}</ul>
      </details>
    </li>}
  </>;
}

/**
 * 049: the parents' Aadhaar / PAN / Passport slots under Mother and Father sub-labels (side by side from md). Each slot is
 * the same DocumentSlot (upload, preview, replace, history in Documents) plus its OCR status line.
 */
function ParentIdentityGroup({ items, className }: { items: Item[]; className?: string }) {
  return <li className={cn("list-none space-y-1.5 pt-1 max-sm:pt-5", className)}>
    <p className="flex flex-wrap items-baseline gap-x-2 px-1 text-[12px] font-semibold text-ink-2 max-sm:px-0 max-sm:text-[15px] max-sm:text-ink">
      Parents’ identity documents<span className="text-[11.5px] font-normal text-ink-4 max-sm:text-[12.5px] max-sm:text-ink-3">Details are read automatically for the affidavits</span>
    </p>
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 max-sm:gap-0">
      {PARENT_ROLES.map(role => {
        const mine = items.filter(item => item.parent_identity_role === role)
          .sort((a, b) => IDENTITY_DOC_TYPES.indexOf(a.parent_identity_doc!) - IDENTITY_DOC_TYPES.indexOf(b.parent_identity_doc!));
        if (!mine.length) return null;
        return <section key={role} aria-label={`${PARENT_ROLE_LABEL[role]}’s identity documents`} className="min-w-0 space-y-1.5 max-sm:space-y-0">
          <h4 className="px-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:px-0 max-sm:pt-2 max-sm:text-[13px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3">{PARENT_ROLE_LABEL[role]}</h4>
          <ul className="space-y-1.5 max-sm:space-y-0">{mine.map(item => <DocumentSlot key={item.id} item={item} label={PARENT_DOC_LABEL[item.parent_identity_doc!]} />)}</ul>
        </section>;
      })}
    </div>
  </li>;
}

function AttachedFiles({ itemId }: { itemId: string }) {
  const files = useItemFiles(itemId);
  if (!files.some(file => file.is_current)) return null;
  return <div className="space-y-1.5 px-4 pb-3 sm:pl-[60px]">
    <FileHistory files={files} />
  </div>;
}

// ---------------------------------------------------------------- stage bar + panel
export const stageStatusLabel = (stage: AdmissionStage) =>
  stage.status === "completed" ? "Completed"
  : stage.status === "in_progress" ? (stage.completed_items === 0 ? "Pending" : "In Progress")
  : stage.lock_reason === "admission_dues" ? "Dues pending" : "Locked";
export const stageTone = (stage: AdmissionStage): BadgeTone =>
  stage.status === "completed" ? "emerald" : stage.status === "in_progress" ? (stage.completed_items === 0 ? "amber" : "blue") : "slate";

/**
 * Final stage (06 Pre-Departure) circle: always an airplane, never a tick. Level while locked / in progress,
 * easing into a takeoff tilt (-30° from level) once departure is complete.
 */
function DepartureBadge({ stage }: { stage: AdmissionStage }) {
  const done = stage.status === "completed";
  const live = stage.status === "in_progress";
  return <span className={cn("grid size-11 place-items-center rounded-full transition-[background-color,box-shadow,border-color] duration-500",
    done ? "bg-emerald-500 text-white shadow-[0_0_0_4px_rgba(16,185,129,0.14),0_6px_16px_rgba(16,185,129,0.35)]"
      : live ? "border-2 border-blue-600 bg-white text-blue-600" : "border-2 border-slate-200 bg-white text-slate-400")}>
    {/* lucide's Plane points up-right: +45° levels it along the bar; +15° is a -30° takeoff from level. */}
    <Plane aria-hidden strokeWidth={1.75} className={cn("size-6 transition-transform duration-700 ease-out motion-reduce:transition-none",
      done ? "-translate-y-0.5 rotate-[15deg] fill-white" : live ? "rotate-45 fill-blue-600/15" : "rotate-45")} />
  </span>;
}

/** One compact horizontal bar: every stage as a clickable step (circle · short title · status · count). */
function StageBar({ stages, selected, onSelect }: { stages: AdmissionStage[]; selected: number; onSelect: (n: number) => void }) {
  const strip = useRef<HTMLElement>(null);
  useRevealActiveTab(strip, selected, '[aria-current="step"]');
  return <nav ref={strip} aria-label="Admission stages" className="overflow-x-auto overscroll-x-contain p-2">
    <ol className="grid min-w-[620px]" style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(0, 1fr))` }}>
      {stages.map((stage, i) => {
        const active = stage.stage_number === selected;
        const done = stage.status === "completed";
        const live = stage.status === "in_progress";
        const locked = stage.status === "locked";
        return <li key={stage.stage_number} className="relative">
          {i < stages.length - 1 && <span aria-hidden className={cn("absolute left-[calc(50%+26px)] right-[calc(-50%+26px)] top-[31px] h-0.5 rounded-full", done ? "bg-blue-500" : "bg-slate-200")} />}
          <button type="button" onClick={() => onSelect(stage.stage_number)} aria-current={active ? "step" : undefined}
            aria-label={`${stage.full_name} · ${stageStatusLabel(stage)}`}
            className={cn("relative flex w-full flex-col items-center gap-1.5 rounded-xl px-1.5 pb-2.5 pt-2.5 text-center transition-colors duration-150",
              active ? "bg-blue-50/80 ring-1 ring-blue-100" : "hover:bg-slate-50")}>
            {i === stages.length - 1 ? <DepartureBadge stage={stage} /> : <span className={cn("grid size-11 place-items-center rounded-full text-[14px] font-semibold",
              done && "bg-blue-600 text-white shadow-[0_4px_12px_rgba(37,99,235,0.28)]",
              live && "border-2 border-blue-600 bg-white text-blue-600",
              locked && "border-2 border-slate-200 bg-white text-slate-400")}>
              {done ? <Check size={18} strokeWidth={3} /> : locked ? <Lock size={15} /> : stage.stage_number}
            </span>}
            <span className={cn("text-balance text-[12.5px] font-semibold leading-4", locked ? "text-ink-3" : "text-ink")} title={stage.full_name}>
              <span className="figure mr-1 text-[11px] font-medium text-ink-4">{stageLabel(stage.stage_number)}</span>{stage.short_name}
            </span>
            <span className={cn("text-[11.5px] leading-4", live ? "font-medium text-blue-600" : "text-ink-3")}>
              {stageStatusLabel(stage)} · <span className="tabular">{stage.completed_items}/{stage.applicable_items}</span>
            </span>
          </button>
        </li>;
      })}
    </ol>
  </nav>;
}

const COLUMN_STYLE: Record<Category, { label: string; accent: string; dot: string; count: string }> = {
  student: { label: "Student", accent: "from-blue-50/90", dot: "bg-blue-500", count: "bg-blue-50 text-blue-700" },
  university: { label: "University", accent: "from-violet-50/90", dot: "bg-violet-500", count: "bg-violet-50 text-violet-700" },
  travco_internal: { label: "Travco Internal", accent: "from-emerald-50/80", dot: "bg-emerald-500", count: "bg-emerald-50 text-emerald-700" },
};

/** One category column of the selected stage. Empty columns keep the 3-column rhythm with a quiet note. */
function CategoryColumn({ category, items, marksheets, prepend }: { category: Category; items: Item[]; marksheets: VisaApostille[]; prepend?: ReactNode }) {
  const style = COLUMN_STYLE[category];
  const tally = progress(items);
  const hasVisaDoc = items.some(item => item.is_folder && item.title === "Visa Doc");
  const empty = !items.length && !marksheets.length && !prepend;
  return <section aria-label={`${style.label} tasks`} className={cn(bento, "flex flex-col overflow-hidden")}>
    <header className={cn("flex items-center gap-2.5 border-b border-slate-100 bg-gradient-to-b to-white px-4 py-3", style.accent)}>
      <span aria-hidden className={cn("size-2 rounded-full", style.dot)} />
      <h3 className="flex-1 text-[13.5px] font-semibold text-ink">{style.label}</h3>
      <span className={cn("tabular rounded-full px-2 py-0.5 text-[11.5px] font-semibold", style.count)} title={`${tally.done} of ${tally.count} counted tasks completed`}>
        {tally.done}/{tally.count}
      </span>
    </header>
    {empty ? <p className="grid flex-1 place-items-center px-4 py-10 text-center text-[12.5px] text-ink-4">No tasks in this stage</p>
    : <ul className="divide-y divide-slate-100">
      {prepend}
      <Checklist items={items} view={{ showTag: false }} marksheets={marksheets} />
      {!hasVisaDoc && marksheets.map(slot => <MarksheetApostille key={slot.grade} slot={slot} />)}
    </ul>}
  </section>;
}

/**
 * One stage's tasks in three side-by-side columns (Student · University · Travco Internal), with no filters.
 * Shares rows with Visa: both read and write the same student_dms_items / student_dms_files records.
 */
function StagePanel({ stageNumber, range, onSelect }: { stageNumber: number; range: AdmissionStage[]; onSelect: (n: number) => void }) {
  const { data, actions } = useCockpit();
  const { dmsItems, admissionStages, admissionProgress } = data;
  const stage = admissionStages.find(s => s.stage_number === stageNumber);
  const index = range.findIndex(s => s.stage_number === stageNumber);
  const previous = range[index - 1];
  const next = range[index + 1];
  if (!stage) return null;
  const items = dmsItems.filter(item => item.stage_number === stage.stage_number && !item.is_archived).sort(taskOrder);
  const marksheets = stage.stage_number === 4 ? data.visaApostilles : [];
  const required = admissionStages.find(item => item.status === "in_progress");
  const lockCopy = stage.lock_reason === "admission_dues"
    ? { title: "Pre-Departure is on hold", description: "Clear the Admission Fee balance in Payments; Stage 06 unlocks automatically once it reaches ₹0.", action: <Button variant="secondary" size="xs" onClick={() => actions.showPayments("ADMISSION_FEE")}>Open Payments →</Button> }
    : admissionProgress.activated && required
    ? { title: "Stage locked", description: `Complete the remaining tasks in Stage ${stageLabel(required.stage_number)} to advance.`, action: <Button variant="secondary" size="xs" onClick={() => onSelect(required.stage_number)}>Go to Stage {stageLabel(required.stage_number)} →</Button> }
    : { title: "Stage locked", description: "Record the Admission Fee to complete Enrollment Activation and unlock Stage 01.", action: <Button variant="secondary" size="xs" onClick={() => actions.showPayments("ADMISSION_FEE")}>Open Payments →</Button> };
  // Category columns hold their own tree; marksheet apostilles live with the Student Visa Doc folder.
  const columnItems = (category: Category) => items.filter(item => item.tab_category === category);

  return <div className="space-y-4">
    <section className={cn(bento, "px-5 py-4")}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span className="figure grid size-11 shrink-0 place-items-center rounded-xl bg-blue-50 text-[14px] font-semibold text-blue-600">{stageLabel(stage.stage_number)}</span>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-ink-4">Stage {stageLabel(stage.stage_number)} of {String(admissionStages.length).padStart(2, "0")}</p>
          <h2 className="truncate text-[17px] font-bold leading-6 tracking-[-0.01em] text-ink">{stage.full_name}</h2>
        </div>
        <div className="flex min-w-[220px] flex-1 items-center gap-3 sm:max-w-sm">
          <ProgressBar value={stage.progress_pct} label={`${stage.full_name} progress`} className="h-1.5 flex-1" />
          <span className="tabular shrink-0 text-[12px] text-ink-3"><span className="font-semibold text-ink">{stage.completed_items}/{stage.applicable_items}</span> · {stage.progress_pct}%</span>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge size="sm" tone={stageTone(stage)} label={stageStatusLabel(stage)} className="rounded-full border-0" />
          <button type="button" aria-label="Previous stage" disabled={!previous} onClick={() => onSelect(previous.stage_number)} className={cn(softBtn, "w-8 px-0")}><ChevronLeft /></button>
          <button type="button" aria-label="Next stage" disabled={!next} onClick={() => onSelect(next.stage_number)} className={cn(softBtn, "w-8 px-0")}><ChevronRight /></button>
        </div>
      </div>
    </section>
    {stage.status === "locked" ? <section className={bento}><EmptyState compact icon={<Lock />} title={lockCopy.title} description={lockCopy.description} action={lockCopy.action} /></section>
    : !items.length && !marksheets.length ? <section className={bento}><EmptyState compact icon={<FileText />} title="No tasks in this stage"
        action={<Link className="text-[12.5px] font-medium text-blue-600 hover:text-blue-700" href="/settings?tab=documents">Manage in Settings →</Link>} /></section>
    : <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
      {CATEGORY_ORDER.map(category => <CategoryColumn key={category} category={category} items={columnItems(category)}
        marksheets={category === "student" ? marksheets : []}
        prepend={category === "travco_internal" && stage.stage_number === 6 ? <AdmissionDuesRow /> : undefined} />)}
    </div>}
  </div>;
}

/** Stages tab: overall step count + stage selector, then the selected stage's three task columns. */
export function StagesWorkspace() {
  const { data, actions, selectedStage, steps } = useCockpit();
  return <div className="space-y-4">
    <section className={cn(bento, "overflow-hidden")}>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 pb-1 pt-4">
        <h2 className="text-[15px] font-semibold text-ink">Admission Progress</h2>
        <p className="tabular text-[13px] text-ink-2" aria-live="polite">
          <span className="text-[17px] font-bold tracking-[-0.02em] text-ink">{steps.done}</span>
          <span className="text-ink-4">/{steps.total}</span> Steps Completed
          <span className={cn("ml-2.5 rounded-full px-2 py-0.5 text-[12px] font-semibold", steps.total && steps.done >= steps.total ? "bg-emerald-50 text-emerald-700" : "bg-blue-50 text-blue-700")}>{steps.percent}%</span>
        </p>
      </header>
      <div>
        <StageBar stages={data.admissionStages} selected={selectedStage} onSelect={actions.selectStage} />
      </div>
    </section>
    <StagePanel key={selectedStage} stageNumber={selectedStage} range={data.admissionStages} onSelect={actions.selectStage} />
  </div>;
}
