"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useId, useRef, useState, useTransition, type ChangeEvent, type ComponentProps, type ReactNode } from "react";
import {
  AlertTriangle, Check, ChevronDown, Download, Eye, FileText, GraduationCap, History, LoaderCircle, PencilLine, RefreshCw,
  RotateCcw, ScanText, UploadCloud, X,
} from "lucide-react";
import { toast } from "sonner";
import { saveNeetScorecardAction, updateNeetRecordAction } from "@/app/actions/neet";
import { UploadError } from "@/lib/dms-upload";
import { extractNeetScan, prepareScanFile, uploadNeetScorecard, type NeetScan, type NeetScanTarget } from "@/lib/ocr-upload";
import {
  NEET_ACTION_LABEL, NEET_CATEGORIES, NEET_FIELD_KEYS, NEET_FIELD_MAX, NEET_FIELDS,
  type NeetConfidence, type NeetFieldKey, type NeetFields, type NeetHistoryEntry, type NeetRecord,
} from "@/lib/neet";
import { formatBytes } from "@/lib/uploads";
import { cn, formatDateTimeIN } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { Modal } from "@/components/ui/modal";
import { StatusBadge } from "@/components/ui/status-badge";
import { openStoredFile } from "@/components/dms/file-actions";
import { useFileDrop } from "@/components/ui/use-file-drop";
import { buildDownloadFilename } from "@/lib/download-filename";
import { relativeTime, useCockpit } from "./context";
import { NeetCredentialsCard } from "./neet-credentials-card";
import { BentoCard, BentoHeader } from "./primitives";

/**
 * 038 · NEET tab. Upload (drag & drop or click) → private storage → OCR (POST /api/ocr/extract, read-only) →
 * inline Review & Save → save_neet_scorecard. The original scorecard is kept; a replacement keeps the earlier
 * file in the immutable history, and manual edits are logged there too. 039: the NEET Credentials card sits below
 * the scorecard (neet-credentials-card.tsx).
 */

const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";
const FIELD_LABEL = Object.fromEntries(NEET_FIELDS.map((f) => [f.key, f.label])) as Record<NeetFieldKey, string>;
const istStamp = (iso: string) => `${formatDateTimeIN(iso)} IST`;

type Scan = { phase: "uploading" | "reading" | "error"; progress: number; file: File; target: NeetScanTarget | null; error?: string; retryable?: boolean };
type Draft = Record<NeetFieldKey, string>;
type Review = { target: NeetScanTarget; ocr: NeetFields; confidence: NeetConfidence; flagged: NeetFieldKey[]; warning: string | null };

const toDraft = (fields: Partial<NeetFields> | null): Draft =>
  Object.fromEntries(NEET_FIELD_KEYS.map((k) => [k, fields?.[k] ?? ""])) as Draft;
const fromDraft = (draft: Draft): NeetFields =>
  Object.fromEntries(NEET_FIELD_KEYS.map((k) => [k, draft[k].replace(/\s+/g, " ").trim() || null])) as NeetFields;

export function NeetTab() {
  const { data, staffName } = useCockpit();
  const router = useRouter();
  const studentId = data.student.id;

  // Local copy of the record so a save shows at once; refreshed server data is adopted when it is not older.
  const [record, setRecord] = useState<NeetRecord | null>(data.neetRecord);
  const [seen, setSeen] = useState(data.neetRecord);
  if (data.neetRecord !== seen) {
    setSeen(data.neetRecord);
    if (data.neetRecord && (!record || Date.parse(data.neetRecord.updated_at) >= Date.parse(record.updated_at))) setRecord(data.neetRecord);
  }
  const [scope, setScope] = useState(studentId);
  const [scan, setScan] = useState<Scan | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [editing, setEditing] = useState(false);
  if (scope !== studentId) {
    setScope(studentId);
    setRecord(data.neetRecord);
    setScan(null);
    setReview(null);
    setEditing(false);
  }
  const [preview, setPreview] = useState<{ url: string; name: string; mime: string } | null>(null);
  const running = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const toastId = useId();
  const busy = scan?.phase === "uploading" || scan?.phase === "reading";

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!busy && !review) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy, review]);

  /** Upload (unless the file is already stored) → OCR → Review & Save. Every exit ends in a visible state. */
  const run = async (file: File, existing: NeetScanTarget | null) => {
    if (running.current) { toast.info("A scorecard is already being read"); return; }
    running.current = true;
    const abort = new AbortController();
    controller.current = abort;
    let target = existing;
    try {
      if (!target) {
        setScan({ phase: "uploading", progress: 0, file, target: null });
        target = await uploadNeetScorecard(studentId, file, { signal: abort.signal,
          onProgress: (f) => setScan((s) => (s?.phase === "uploading" ? { ...s, progress: Math.round(f * 100) } : s)) });
      }
      setScan({ phase: "reading", progress: 100, file, target });
      const result: NeetScan = await extractNeetScan(studentId, target, abort.signal);
      if (!mounted.current) return;
      setEditing(false);
      setReview({ target, ocr: result.fields, confidence: result.confidence, flagged: result.review, warning: result.warning });
      setScan(null);
      if (result.warning) toast.warning("Scorecard uploaded — enter the details", { id: toastId, description: result.warning });
      else if (result.review.length) toast.info(`Scorecard read — ${result.review.length} field${result.review.length === 1 ? "" : "s"} need review`, { id: toastId });
      else toast.success("Scorecard read — review and save", { id: toastId });
    } catch (cause) {
      if (!mounted.current) return;
      if (abort.signal.aborted) {
        setScan(null);
        toast(target ? "Reading stopped — the file itself is uploaded." : "Upload cancelled.", { id: toastId });
        return;
      }
      const error = cause instanceof UploadError ? cause : new UploadError("Something went wrong. Please retry.", target ? "registering" : "uploading");
      toast.error(target ? "Scorecard could not be read" : "Upload failed", { id: toastId, description: error.message });
      setScan({ phase: "error", progress: 0, file, target, error: error.message, retryable: error.retryable });
    } finally {
      running.current = false;
      controller.current = null;
    }
  };

  const startFile = (file: File) => {
    if (running.current) { toast.info("A scorecard is already being read", { description: `${file.name} was not uploaded.` }); return; }
    if (review && !window.confirm("Discard the scorecard you are reviewing and upload this one instead?")) return;
    let prepared: File;
    try {
      prepared = prepareScanFile(file);
    } catch (cause) {
      const message = cause instanceof UploadError ? cause.message : "This file cannot be uploaded.";
      toast.error(`${file.name} was not uploaded`, { id: toastId, description: message });
      setScan({ phase: "error", progress: 0, file, target: null, error: message, retryable: false });
      return;
    }
    setReview(null);
    void run(prepared, null);
  };
  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) startFile(file);
  };
  // Same path as the picker (startFile); ignored while a scorecard is uploading / being read.
  const { active: dragging, handlers: dragProps } = useFileDrop((files) => startFile(files[0]), { disabled: busy });

  const openFile = async (path: string, name: string, mime: string | null) => {
    const url = await openStoredFile("student-documents", path, false, name);
    if (url) setPreview({ url, name, mime: mime ?? "application/pdf" });
  };
  /**
   * Standardized name: "<student>-neet-scorecard.<ext>" for the current scorecard; earlier (replaced) scorecards are
   * numbered by upload order (-2, -3…) so downloads never collide.
   */
  const downloadFile = (path: string, name: string) => {
    const older = [...data.neetHistory].sort((a, b) => a.created_at.localeCompare(b.created_at))
      .flatMap((e) => [e.previous_storage_path, e.storage_path])
      .filter((p): p is string => Boolean(p) && p !== record?.storage_path)
      .filter((p, i, all) => all.indexOf(p) === i);
    const position = path === record?.storage_path ? 1 : older.indexOf(path) + 2;
    void openStoredFile("student-documents", path, true, buildDownloadFilename({
      studentName: data.student.full_name, documentName: "NEET Scorecard", fileName: name, storagePath: path, index: Math.max(1, position),
    }));
  };

  const saved = (next: NeetRecord, message: string) => {
    setRecord(next);
    setReview(null);
    setEditing(false);
    toast.success(message, { description: next.needs_review ? "Some fields are still blank and marked Needs review." : undefined });
    startTransition(() => router.refresh());
  };

  const pill = record ? (record.needs_review
    ? <StatusBadge size="xs" tone="amber" label="Needs review" />
    : <StatusBadge size="xs" tone="emerald" label="Complete" />) : null;
  const updater = record ? staffName(record.updated_by) : null;

  return (
    <div className="space-y-4">
      <BentoCard aria-label="NEET Scorecard" {...(record ? dragProps : {})}
        className={cn("overflow-hidden transition-shadow", record && dragging && "ring-2 ring-blue-500/60")}>
        <BentoHeader icon={<GraduationCap />} tone="bg-indigo-100 text-indigo-600" title="NEET Scorecard" meta={pill}
          description={record ? (
            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
              <span className="min-w-0 max-w-[28ch] truncate font-medium text-ink-2" title={record.file_name}>{record.file_name}</span>
              {record.file_size ? <span className="text-ink-4">· {formatBytes(record.file_size)}</span> : null}
              <span className="text-ink-4" title={istStamp(record.updated_at)}>
                · updated {updater ? `by ${updater} ` : ""}{relativeTime(record.updated_at, data.generatedAt)}
              </span>
            </span>
          ) : "Upload the NTA scorecard · the five key values are read automatically and stay editable"}
          action={record && !review ? <>
            <Button variant="secondary" size="sm" onClick={() => void openFile(record.storage_path, record.file_name, record.mime_type)}><Eye /> Preview</Button>
            <Button variant="secondary" size="sm" onClick={() => downloadFile(record.storage_path, record.file_name)}><Download /> Download</Button>
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)} disabled={busy || editing}><PencilLine /> Edit</Button>
            <FilePick onChange={onPick} busy={busy} label="Replace NEET scorecard"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent-hover [&_svg]:size-4">
              <RefreshCw /> <span>Replace<span className="max-sm:sr-only"> Scorecard</span></span>
            </FilePick>
          </> : null} />

        {scan ? (
          <div className={cn("px-4 sm:px-5", record || review ? "border-b border-slate-100 py-3" : "pt-4")}>
            <ScanStatus scan={scan} onRetry={() => (scan.target ? void run(scan.file, scan.target) : void run(scan.file, null))}
              onCancel={() => { if (controller.current) controller.current.abort(); else setScan(null); }} />
          </div>
        ) : null}

        {review ? (
          <ReviewForm key={review.target.path} review={review} studentId={studentId} replacing={record}
            onPreview={() => void openFile(review.target.path, review.target.name, review.target.mime)}
            onCancel={() => setReview(null)}
            onSaved={(next) => saved(next, record ? "NEET scorecard replaced" : "NEET record saved")} />
        ) : editing && record ? (
          <EditForm key={record.updated_at} record={record} studentId={studentId} onCancel={() => setEditing(false)}
            onSaved={(next, changed) => (changed ? saved(next, "NEET details updated") : (setEditing(false), toast("No changes to save")))} />
        ) : record ? (
          <RecordTiles record={record} />
        ) : !busy ? (
          <div className="p-4 sm:p-5">
            <FilePick {...dragProps} onChange={onPick} busy={busy} label="Upload NEET scorecard (PDF / image)"
              className={cn("flex w-full flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-8 text-center transition-colors duration-150",
                dragging ? "border-blue-400 bg-blue-50/70" : "border-slate-300 bg-slate-50/50 hover:border-blue-300 hover:bg-blue-50/40")}>
              <span className="grid size-10 place-items-center rounded-xl bg-white text-blue-600 shadow-sm ring-1 ring-slate-900/[0.06] [&_svg]:size-5"><UploadCloud /></span>
              <span className="text-[13.5px] font-semibold text-ink">Upload NEET Scorecard <span className="font-normal text-ink-3">(PDF / JPG / PNG / WebP)</span></span>
              <span className="text-[12px] text-ink-3">Drag &amp; drop here, or click to choose · max 15 MB · you review every value before it is saved</span>
            </FilePick>
          </div>
        ) : null}
      </BentoCard>

      <NeetCredentialsCard key={studentId} studentId={studentId} initial={data.neetCredentials} />

      <HistoryCard entries={data.neetHistory} staffName={staffName}
        onOpen={(path, name, mime) => void openFile(path, name, mime)} onDownload={downloadFile} />

      <Modal open={!!preview} onClose={() => setPreview(null)} title={preview?.name ?? ""} size="xl"
        footer={preview ? <div className="flex justify-end">
          <a href={preview.url} target="_blank" rel="noreferrer" className="text-[13px] font-medium text-accent hover:underline">Open in new tab</a>
        </div> : undefined}>
        {preview ? (preview.mime.startsWith("image/")
          // eslint-disable-next-line @next/next/no-img-element -- 60-second signed URL from private storage
          ? <img src={preview.url} alt={preview.name} className="mx-auto max-h-[70vh] w-auto rounded-lg object-contain" />
          : <iframe className="h-[70vh] w-full rounded-lg" title={preview.name} src={preview.url} />) : null}
      </Modal>
    </div>
  );
}

/** A native file input laid over its label, so a click opens the picker directly (same pattern as the Travel cards). */
function FilePick({ label, busy, onChange, className, children, ...rest }: Omit<ComponentProps<"label">, "onChange"> & {
  label: string; busy: boolean; onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <label {...rest} className={cn("relative cursor-pointer overflow-hidden focus-within:outline-none focus-within:ring-3 focus-within:ring-accent/20", className)}>
      {children}
      <input type="file" accept={ACCEPT} aria-label={label} aria-busy={busy} onChange={onChange} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
    </label>
  );
}

function ScanStatus({ scan, onRetry, onCancel }: { scan: Scan; onRetry: () => void; onCancel: () => void }) {
  const error = scan.phase === "error";
  return (
    <div aria-live="polite" className={cn("rounded-xl px-3.5 py-3 ring-1", error ? "bg-rose-50/60 ring-rose-200" : "bg-white ring-slate-900/[0.06]")}>
      <div className="flex min-w-0 items-center gap-2.5">
        <span className={cn("grid size-6 shrink-0 place-items-center rounded-full", error ? "bg-rose-600 text-white" : "bg-blue-50 text-blue-600 ring-1 ring-blue-200")}>
          {error ? <X size={12} strokeWidth={3} /> : <LoaderCircle size={13} className="animate-spin" />}
        </span>
        <p className="min-w-0 flex-1 truncate text-[12.5px]">
          <span className={cn("font-semibold", error ? "text-rose-700" : "text-ink")}>
            {error ? (scan.target ? "Reading failed" : "Upload failed") : scan.phase === "uploading" ? "Uploading scorecard…" : "Reading NEET details (OCR)…"}
          </span>
          <span className="text-ink-3"> · {scan.file.name}</span>
        </p>
        {scan.phase === "uploading" ? <span className="figure text-[11.5px] text-ink-3">{scan.progress}%</span> : null}
        {error && scan.retryable ? <Button size="xs" variant="danger-outline" onClick={onRetry}><RotateCcw /> Retry</Button> : null}
        <button type="button" onClick={onCancel} aria-label={error ? "Dismiss" : "Cancel"}
          className="grid size-7 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-slate-100 hover:text-ink"><X size={14} /></button>
      </div>
      {scan.phase === "uploading" ? (
        <div role="progressbar" aria-label="Upload progress" aria-valuenow={scan.progress} aria-valuemin={0} aria-valuemax={100} className="mt-2.5 h-1 overflow-hidden rounded-full bg-slate-100">
          <div className="h-full rounded-full bg-blue-600 transition-[width] duration-200" style={{ width: `${Math.max(scan.progress, 3)}%` }} />
        </div>
      ) : null}
      {scan.phase === "reading" ? <p className="mt-1.5 flex items-center gap-1.5 pl-8 text-[12px] text-ink-3"><ScanText size={13} /> Usually takes 5–15 seconds · stops after 30 seconds</p> : null}
      {error ? <p role="alert" className="mt-1.5 pl-8 text-[12px] text-rose-700">{scan.error}{scan.target ? " The file itself is uploaded." : ""}</p> : null}
    </div>
  );
}

function RecordTiles({ record }: { record: NeetRecord }) {
  return (
    <dl className="grid grid-cols-1 gap-3 p-4 min-[400px]:grid-cols-2 sm:p-5 md:grid-cols-3 xl:grid-cols-5 max-sm:grid-cols-1 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100 max-sm:py-1">
      {NEET_FIELDS.map((f) => {
        const value = record[f.key];
        return (
          <div key={f.key} className={cn("min-w-0 rounded-xl border px-3.5 py-3 max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:border-slate-100 max-sm:bg-transparent max-sm:px-0 max-sm:flex max-sm:min-h-11 max-sm:items-center max-sm:justify-between max-sm:gap-4 max-sm:py-2.5 max-sm:first:border-t-0", value ? "border-slate-100 bg-slate-50/60" : "border-amber-200/80 bg-amber-50/50")}>
            <dt className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3">
              <span className="truncate">{f.short}</span>
              {!value ? <span className="shrink-0 normal-case tracking-normal text-amber-700 max-sm:hidden">Needs review</span> : null}
            </dt>
            <dd className={cn("mt-1 min-w-0 truncate text-[16px] max-sm:mt-0 max-sm:text-[14.5px] font-semibold tabular-nums text-slate-900", f.mono && "figure")} title={value ?? undefined}>
              {value ?? <span className="font-sans text-[13px] font-normal text-ink-4 max-sm:text-amber-700"><span className="max-sm:hidden">Not entered</span><span className="sm:hidden">Needs review</span></span>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/** The five inputs shared by Review & Save and Edit. `flag(key)` marks a field with the subtle Needs review hint. */
/** Digit-only NEET fields open the numeric keypad on phones. Total Marks stays text ("540 / 720" is valid). */
const NUMERIC_NEET_FIELDS: ReadonlySet<NeetFieldKey> = new Set<NeetFieldKey>(["candidate_number", "application_number", "all_india_rank"]);

function NeetInputs({ formId, draft, onChange, flag, disabled }: {
  formId: string; draft: Draft; onChange: (key: NeetFieldKey, value: string) => void; disabled: boolean; flag: (key: NeetFieldKey) => ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 gap-x-3.5 gap-y-3.5 sm:grid-cols-2 xl:grid-cols-5">
      {NEET_FIELDS.map((f) => {
        const id = `${formId}-${f.key}`;
        const hint = flag(f.key);
        return (
          <Field key={f.key} label={f.label} htmlFor={id} hint={hint}>
            <Input id={id} value={draft[f.key]} placeholder={f.placeholder} maxLength={NEET_FIELD_MAX} disabled={disabled} autoComplete="off"
              inputMode={NUMERIC_NEET_FIELDS.has(f.key) ? "numeric" : undefined}
              list={f.key === "category" ? `${formId}-categories` : undefined}
              className={cn("tabular-nums", f.mono && "figure", hint && "border-amber-300 bg-amber-50/40")}
              onChange={(e) => onChange(f.key, e.target.value)} />
          </Field>
        );
      })}
      <datalist id={`${formId}-categories`}>{NEET_CATEGORIES.map((c) => <option key={c} value={c} />)}</datalist>
    </div>
  );
}

const needsReviewHint = (detail?: string) => (
  <span className="inline-flex items-center gap-1 text-amber-700"><AlertTriangle className="size-3" /> Needs review{detail ? <span className="text-amber-600/80"> · {detail}</span> : null}</span>
);

function ReviewForm({ review, studentId, replacing, onPreview, onCancel, onSaved }: {
  review: Review; studentId: string; replacing: NeetRecord | null; onPreview: () => void; onCancel: () => void; onSaved: (next: NeetRecord) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(review.ocr));
  const [touched, setTouched] = useState<ReadonlySet<NeetFieldKey>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const formId = useId();
  const set = (key: NeetFieldKey, value: string) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setTouched((t) => new Set(t).add(key));
  };
  const flag = (key: NeetFieldKey) => {
    if (!draft[key].trim()) return needsReviewHint(review.ocr[key] ? undefined : "not read");
    if (!touched.has(key) && review.flagged.includes(key)) {
      const c = review.confidence[key];
      return needsReviewHint(typeof c === "number" ? `${Math.round(c * 100)}% sure` : undefined);
    }
    return null;
  };
  const open = NEET_FIELD_KEYS.filter((k) => flag(k)).length;

  const save = () => start(async () => {
    setError(null);
    const result = await saveNeetScorecardAction({ studentId, storagePath: review.target.path, fileName: review.target.name,
      mimeType: review.target.mime as "application/pdf" | "image/jpeg" | "image/png" | "image/webp", fileSize: review.target.size, fields: fromDraft(draft), confidence: review.confidence });
    if (!result.ok) {
      const first = result.error.fieldErrors ? Object.entries(result.error.fieldErrors)[0] : null;
      const key = first ? NEET_FIELD_KEYS.find((k) => first[0].endsWith(k)) : undefined;
      setError(key && first ? `${FIELD_LABEL[key]}: ${first[1][0]}` : result.error.message);
      return;
    }
    onSaved(result.data);
  });

  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }} className="space-y-4 p-4 sm:p-5" aria-label="Review NEET details">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold text-ink">Review &amp; Save</h3>
          <p className="text-[12.5px] text-ink-3">
            Check each value against the scorecard. {open ? <span className="font-medium text-amber-700">{open} field{open === 1 ? "" : "s"} need{open === 1 ? "s" : ""} review.</span> : "All fields were read confidently."}
          </p>
        </div>
        <button type="button" onClick={onPreview}
          className="inline-flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12.5px] text-ink-2 hover:bg-hover">
          <FileText className="size-4 shrink-0 text-ink-3" />
          <span className="max-w-[32ch] truncate font-medium">{review.target.name}</span>
          <span className="shrink-0 text-ink-4">{formatBytes(review.target.size)}</span>
          <Eye className="size-3.5 shrink-0 text-ink-3" />
        </button>
      </div>
      {review.warning ? (
        <div role="status" className="flex items-start gap-2.5 rounded-xl bg-amber-50/70 px-3.5 py-2.5 ring-1 ring-amber-200/70">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <p className="text-[12.5px] leading-5 text-amber-900"><span className="font-semibold">The scorecard is uploaded, but its details were not read automatically.</span> {review.warning}</p>
        </div>
      ) : null}
      <NeetInputs formId={formId} draft={draft} onChange={set} flag={flag} disabled={pending} />
      {error ? <p role="alert" className="text-[12.5px] text-rose-600">{error}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
        <p className="text-[12px] text-ink-3">
          {replacing ? <>Saving replaces <span className="font-medium text-ink-2">{replacing.file_name}</span> · the current scorecard stays in history.</> : "The original file is kept in private storage."}
        </p>
        <div className="flex items-center gap-2 max-sm:w-full">
          <Button variant="secondary" size="sm" onClick={onCancel} disabled={pending}>Cancel</Button>
          <Button size="sm" className="max-sm:h-11 max-sm:flex-1" type="submit" disabled={pending}>{pending ? <LoaderCircle className="animate-spin" /> : <Check />} Save NEET Record</Button>
        </div>
      </div>
    </form>
  );
}

function EditForm({ record, studentId, onCancel, onSaved }: {
  record: NeetRecord; studentId: string; onCancel: () => void; onSaved: (next: NeetRecord, changed: boolean) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(record));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const formId = useId();
  const save = () => start(async () => {
    setError(null);
    const result = await updateNeetRecordAction({ studentId, fields: fromDraft(draft) });
    if (!result.ok) {
      const first = result.error.fieldErrors ? Object.entries(result.error.fieldErrors)[0] : null;
      const key = first ? NEET_FIELD_KEYS.find((k) => first[0].endsWith(k)) : undefined;
      setError(key && first ? `${FIELD_LABEL[key]}: ${first[1][0]}` : result.error.message);
      return;
    }
    onSaved(result.data, result.data.updated_at !== record.updated_at);
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }} className="space-y-4 p-4 sm:p-5" aria-label="Edit NEET details">
      <div>
        <h3 className="text-[14px] font-semibold text-ink">Edit NEET details</h3>
        <p className="text-[12.5px] text-ink-3">Correct any value against the scorecard · every change is kept in the history below.</p>
      </div>
      <NeetInputs formId={formId} draft={draft} onChange={(k, v) => setDraft((d) => ({ ...d, [k]: v }))} disabled={pending}
        flag={(k) => (draft[k].trim() ? null : needsReviewHint())} />
      {error ? <p role="alert" className="text-[12.5px] text-rose-600">{error}</p> : null}
      <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
        <Button variant="secondary" size="sm" onClick={onCancel} disabled={pending}>Cancel</Button>
        <Button size="sm" className="max-sm:h-11 max-sm:flex-1" type="submit" disabled={pending}>{pending ? <LoaderCircle className="animate-spin" /> : <Check />} Save changes</Button>
      </div>
    </form>
  );
}

const ACTION_ICON = {
  uploaded: { icon: <UploadCloud />, tone: "bg-blue-50 text-blue-600 ring-blue-200/70" },
  replaced: { icon: <RefreshCw />, tone: "bg-violet-50 text-violet-600 ring-violet-200/70" },
  edited: { icon: <PencilLine />, tone: "bg-slate-50 text-slate-600 ring-slate-200" },
} as const;

function FileLink({ path, name, mime, onOpen, onDownload, muted }: {
  path: string; name: string; mime: string | null; muted?: boolean;
  onOpen: (path: string, name: string, mime: string | null) => void; onDownload: (path: string, name: string) => void;
}) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1">
      <button type="button" onClick={() => onOpen(path, name, mime)} title={`Preview ${name}`}
        className={cn("min-w-0 truncate font-medium max-sm:min-h-9 hover:underline", muted ? "text-ink-3" : "text-accent")}>{name}</button>
      <button type="button" onClick={() => onDownload(path, name)} aria-label={`Download ${name}`} title="Download"
        className="grid size-6 max-sm:size-9 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-slate-100 hover:text-ink"><Download className="size-3.5" /></button>
    </span>
  );
}

function HistoryCard({ entries, staffName, onOpen, onDownload }: {
  entries: NeetHistoryEntry[]; staffName: (id: string | null | undefined) => string | null;
  onOpen: (path: string, name: string, mime: string | null) => void; onDownload: (path: string, name: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const listId = useId();
  return (
    <BentoCard aria-label="Upload & Update History" className="overflow-hidden">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls={listId}
        className="flex w-full items-center gap-3 px-4 py-3.5 text-left sm:px-5 hover:bg-slate-50/60">
        <span className="max-sm:hidden grid size-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-600 [&_svg]:size-4"><History /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold text-ink">Upload &amp; Update History</span>
          <span className="block text-[12px] text-ink-3">Every upload, replacement and manual edit · times in IST</span>
        </span>
        <span className="tabular rounded-full bg-slate-100 px-2 text-[11.5px] leading-5 text-slate-600">{entries.length}</span>
        <ChevronDown className={cn("size-4 shrink-0 text-ink-3 transition-transform duration-150", open && "rotate-180")} />
      </button>
      {open ? (
        entries.length ? (
          <ol id={listId} className="border-t border-slate-100 px-4 py-2 sm:px-5">
            {entries.map((e, i) => {
              const style = ACTION_ICON[e.action];
              const actor = staffName(e.actor_id) ?? "Unknown user";
              return (
                <li key={e.id} className="relative flex gap-3 py-2.5">
                  {i < entries.length - 1 ? <span aria-hidden className="absolute left-[13px] top-9 bottom-0 w-px bg-slate-200" /> : null}
                  <span className={cn("relative z-[1] grid size-7 shrink-0 place-items-center rounded-full ring-1 [&_svg]:size-3.5", style.tone)}>{style.icon}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <p className="text-[13px] font-semibold text-ink">{NEET_ACTION_LABEL[e.action]}
                        <span className="font-normal text-ink-3"> · {actor}</span></p>
                      <time dateTime={e.created_at} className="tabular-nums text-[12px] text-ink-3">{istStamp(e.created_at)}</time>
                    </div>
                    <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-ink-2">
                      {e.action !== "edited" && e.storage_path && e.file_name ? (
                        <FileLink path={e.storage_path} name={e.file_name} mime={e.mime_type} onOpen={onOpen} onDownload={onDownload} />
                      ) : null}
                      {e.action === "replaced" && e.previous_storage_path && e.previous_file_name ? (
                        <span className="inline-flex min-w-0 items-center gap-1 text-ink-3">previous:
                          <FileLink muted path={e.previous_storage_path} name={e.previous_file_name} mime={e.previous_mime_type} onOpen={onOpen} onDownload={onDownload} />
                        </span>
                      ) : null}
                      {e.action === "edited" ? (
                        <span className="flex min-w-0 flex-wrap gap-1.5">
                          {e.changed_fields.map((k) => (
                            <span key={k} className="inline-flex min-w-0 items-center gap-1 rounded-md bg-slate-50 px-1.5 py-0.5 ring-1 ring-slate-200/80">
                              <span className="text-ink-3">{FIELD_LABEL[k] ?? k}</span>
                              <span className="figure truncate font-medium text-ink">{e[k] ?? "—"}</span>
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <p id={listId} className="border-t border-slate-100 px-4 py-4 sm:px-5 text-[12.5px] text-ink-3">No uploads yet · the first saved scorecard appears here.</p>
        )
      ) : null}
    </BentoCard>
  );
}
