"use client";

import { useRouter } from "next/navigation";
import { Fragment, startTransition, useEffect, useId, useRef, useState, useTransition, type ChangeEvent, type ComponentProps, type ReactNode } from "react";
import {
  AlertTriangle, Check, ChevronRight, Clock, Ellipsis, Eye, FileUp, LoaderCircle, PencilLine, Plane, Plus,
  RotateCcw, ScanText, Stamp, Trash2, UploadCloud, UserRoundPen, X,
} from "lucide-react";
import { toast } from "sonner";
import { updateTravelDocumentAction } from "@/app/actions/travel";
import { UploadError } from "@/lib/dms-upload";
import { archiveScan, extractScan, prepareScanFile, uploadScanFile, type ScanTarget } from "@/lib/ocr-upload";
import {
  DOC_LABEL, displaySegments, emptySegment, FLIGHT_FIELDS, formatPlainDate, MAX_SEGMENTS, placeLabel, SEGMENT_KEYS, splitLocalDateTime,
  summaryFromSegments, toInputValue, VISA_ENTRIES, VISA_FIELDS, visaValidity,
  type FieldDef, type FlightSegment, type FlightTicket, type FlightTicketFields, type TravelDocRecord, type TravelDocType, type VisaRecord,
} from "@/lib/travel-docs";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { CopyableChip } from "@/components/ui/copyable-chip";
import { Field, Input, Select } from "@/components/ui/form";
import { IndianDateInput, IndianDateTimeInput } from "@/components/ui/indian-date-input";
import { Modal } from "@/components/ui/modal";
import { Popover } from "@/components/ui/popover";
import { StatusBadge } from "@/components/ui/status-badge";
import { openStoredFile } from "@/components/dms/file-actions";
import { useFileDrop } from "@/components/ui/use-file-drop";
import { relativeTime, useCockpit } from "./context";
import { BentoCard } from "./primitives";
import { emitCrmChange } from "@/lib/crm-sync-bus";
import { TRAVEL_TABLES } from "@/lib/realtime-sync";

/**
 * 033 · Flight Ticket / Visa OCR card. Upload (direct to private storage) → read (POST /api/ocr/extract) → saved record.
 * Every path ends: success shows the record, a failed or unavailable read still shows the saved file with an inline
 * warning and Edit Details, and an interrupted upload / request shows the error with one-click Retry.
 */

type Phase = "uploading" | "reading" | "done" | "error";
type Scan = { phase: Phase; progress: number; failedAt?: "uploading" | "reading"; error?: string; retryable?: boolean;
  file: File | null; target: ScanTarget | null };

const COPY: Record<TravelDocType, { title: string; empty: string; formats: string; uploading: string; reading: string; view: string }> = {
  flight_ticket: { title: "Flight Ticket", empty: "Upload Flight Ticket", formats: "PDF / Image", uploading: "Uploading ticket…",
    reading: "Reading ticket details (OCR)…", view: "View Ticket" },
  visa: { title: "Visa Document", empty: "Upload Visa", formats: "PDF / JPG / PNG / WEBP", uploading: "Uploading visa…",
    reading: "Reading visa details (OCR)…", view: "View Visa" },
};
const STATUS_PILL = {
  extracted: { tone: "emerald", label: "OCR Verified" },
  manual: { tone: "slate", label: "Entered manually" },
  failed: { tone: "amber", label: "Scan failed" },
  pending: { tone: "slate", label: "Not read yet" },
} as const;

/** What the native picker offers; prepareScanFile() still validates type and size after the pick. */
const SCAN_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";
const debug = (step: string, detail?: unknown) => console.debug(`[travel-ocr] ${step}`, detail ?? "");

function filledCount(record: FlightTicket | VisaRecord, docType: TravelDocType) {
  const defs: FieldDef<string>[] = docType === "flight_ticket" ? FLIGHT_FIELDS : VISA_FIELDS;
  return defs.filter((d) => (record as unknown as Record<string, string | null>)[d.key]).length;
}

/** Upload → OCR → saved-record state for one document type. Shared by the Visa card and the Travel & Flight card. */
export function useTravelDoc<T extends TravelDocType>(docType: T, initial: TravelDocRecord<T> | null) {
  const { data, staffName } = useCockpit();
  const router = useRouter();
  const copy = COPY[docType];
  const [record, setRecord] = useState<TravelDocRecord<T> | null>(initial);
  const [seen, setSeen] = useState(initial);
  /** 035: records removed in this session. A page refresh that was already in flight must not bring one back. */
  const [removedIds, setRemovedIds] = useState<readonly string[]>([]);
  // Adopt refreshed server data unless the record shown here is newer (just saved in this session) or was just removed.
  if (initial !== seen) {
    setSeen(initial);
    if (initial && !removedIds.includes(initial.id) && (!record || Date.parse(initial.updated_at) >= Date.parse(record.updated_at))) setRecord(initial);
  }
  const [scan, setScan] = useState<Scan | null>(null);
  // A different student (the cockpit is reused across /students/[id]) or document type starts from a clean slate.
  const scope = `${data.student.id}:${docType}`;
  const [scanScope, setScanScope] = useState(scope);
  if (scanScope !== scope) {
    setScanScope(scope);
    setScan(null);
    setSeen(initial);
    setRecord(initial);
  }
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [preview, setPreview] = useState("");
  const controller = useRef<AbortController | null>(null);
  const doneTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const startToastId = useId();
  const mounted = useRef(false);
  const cancelled = useRef(false);
  /** The one in-flight lock. Taken at the start of run(), released in its `finally` (or by the scope reset below). */
  const running = useRef(false);
  const runSeq = useRef(0);
  const scopeRef = useRef(scope);
  const busy = scan?.phase === "uploading" || scan?.phase === "reading";

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearTimeout(doneTimer.current); controller.current?.abort(); };
  }, []);
  // Safety reset when the student or document type changes: stop the old run and free the lock so it can never block this one.
  useEffect(() => {
    scopeRef.current = scope;
    return () => {
      runSeq.current += 1;
      controller.current?.abort();
      controller.current = null;
      running.current = false;
    };
  }, [scope]);
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  /**
   * Upload (when `file` is given) → POST /api/ocr/extract → show the saved record. Every exit ends in a visible state:
   * Done, an inline error with Retry, or "cancelled" when the user stopped it. The in-flight guard is a ref (not the
   * `busy` of the render that created this closure), and a second request while one runs says so instead of returning silently.
   */
  const run = async (file: File | null, existing: ScanTarget | null) => {
    if (running.current) { toast.info("A scan is already in progress"); return; }
    running.current = true;
    const seq = ++runSeq.current;
    const runScope = scope;
    /** This run still owns the card (same mounted instance, same student / type, no newer run). */
    const current = () => mounted.current && scopeRef.current === runScope && runSeq.current === seq;
    clearTimeout(doneTimer.current);
    cancelled.current = false;
    const abort = new AbortController();
    controller.current = abort;
    let target = existing;
    let prepared = file;
    try {
      if (!target) {
        if (!file) throw new UploadError("Choose the file again.", "validation", false);
        prepared = prepareScanFile(file);
        setScan({ phase: "uploading", progress: 0, file: prepared, target: null });
        debug("upload start", { name: prepared.name, type: prepared.type, size: prepared.size });
        target = await uploadScanFile(data.student.id, docType, prepared, { signal: abort.signal,
          onProgress: (f) => setScan((s) => (s && s.phase === "uploading" ? { ...s, progress: Math.round(f * 100) } : s)) });
      }
      setScan({ phase: "reading", progress: 100, file: prepared, target });
      debug("read start (POST /api/ocr/extract)", { path: target.path });
      const result = await extractScan(data.student.id, docType, target, abort.signal);
      debug("read done", { status: (result.record as { ocr_status?: string }).ocr_status, warning: result.warning });
      if (!current()) { console.warn("[ocr upload] result ignored: the card changed student / type or a newer scan started"); return; }
      // Show the new record (fields + 034 legs) at once; the page refresh below only catches up in the background.
      setRecord(result.record as TravelDocRecord<T>);
      if (result.warning) toast.warning(`${DOC_LABEL[docType].short} saved — check the details`, { id: startToastId, description: result.warning });
      else toast.success(`${DOC_LABEL[docType].short} details read — please review them`, { id: startToastId });
      setScan({ phase: "done", progress: 100, file: null, target: null });
      doneTimer.current = setTimeout(() => setScan((s) => (s?.phase === "done" ? null : s)), 1600);
      // Real-time sync: Stages / Documents / Visa / Departures refresh (debounced); direct refresh only without a listener.
      if (!emitCrmChange({ studentId: data.student.id, tables: TRAVEL_TABLES })) startTransition(() => router.refresh());
    } catch (cause) {
      console.error("[travel-ocr] error", cause);
      if (!current()) return; // left the page / switched student / newer scan: nothing to show (logged above)
      if (cancelled.current) {
        cancelled.current = false;
        setScan(null);
        toast(target ? "Scan stopped — the file itself is uploaded." : "Upload cancelled.");
        return;
      }
      const error = cause instanceof UploadError ? cause : new UploadError("Something went wrong. Please retry.", target ? "registering" : "uploading");
      toast.error(target ? `${DOC_LABEL[docType].short} could not be read` : "Upload failed", { id: startToastId, description: error.message });
      setScan({ phase: "error", progress: 0, failedAt: target ? "reading" : "uploading", error: error.message,
        retryable: error.retryable && Boolean(prepared || target), file: prepared, target });
    } finally {
      // Always release the lock this run took (validation, storage, network or API error, early return alike).
      if (runSeq.current === seq) {
        running.current = false;
        controller.current = null;
        // Never leave the card in Uploading / Reading once the run is over: that state disables nothing but looks stuck.
        if (current()) setScan((s) => (s && (s.phase === "uploading" || s.phase === "reading")
          ? { ...s, phase: "error", progress: 0, failedAt: s.phase, retryable: Boolean(s.file || s.target),
              error: "The scan stopped before it finished. Retry, or upload the file again." }
          : s));
      }
    }
  };

  /** "Re-scan": reads the file already stored (same storage path) again — no new upload, no picker. */
  const rescan = () => {
    if (!record) return;
    void run(null, { path: record.storage_path, name: record.file_name, mime: record.mime_type });
  };
  /**
   * 035 "Delete": soft-archives the current record (POST /api/ocr/archive — the row, its file and history are kept),
   * then shows the empty upload bar at once. Any scan in flight is stopped first so it cannot bring the record back.
   */
  const remove = async () => {
    if (!record || removing) return;
    if (running.current) { toast.info("A scan is in progress", { description: "Wait for it to finish (or cancel it), then remove the document." }); return; }
    setRemoving(true);
    debug("remove start", { id: record.id });
    try {
      await archiveScan(data.student.id, docType);
    } catch (cause) {
      console.error("[travel-ocr] error: remove failed", cause);
      toast.error(`${DOC_LABEL[docType].short} could not be removed`, { description: cause instanceof Error ? cause.message : "Retry." });
      if (mounted.current) setRemoving(false);
      return;
    }
    if (!mounted.current || scopeRef.current !== scope) return;
    debug("remove done", { id: record.id });
    runSeq.current += 1; // a late result of an older run no longer owns the card
    controller.current?.abort();
    controller.current = null;
    running.current = false;
    clearTimeout(doneTimer.current);
    setRemovedIds((ids) => [...ids, record.id]);
    setRecord(null);
    setScan(null);
    setEditing(false);
    setPreview("");
    setConfirmRemove(false);
    setRemoving(false);
    toast.success(`${DOC_LABEL[docType].short} removed`, { description: "It is kept in the student's history. You can upload a new one now." });
    if (!emitCrmChange({ studentId: data.student.id, tables: TRAVEL_TABLES })) startTransition(() => router.refresh());
  };
  const view = async () => {
    if (!record) return;
    const url = await openStoredFile("student-documents", record.storage_path, false, record.file_name);
    if (url) setPreview(url);
  };

  /**
   * A picked / dropped file. Feedback comes first, synchronously — the inline "Uploading <file>…" state and a toast —
   * before any validation / auth / storage call, so a selection can never look like "nothing happened". A rejected
   * type / size is shown inline and as a toast at once.
   */
  const startFile = (file: File, source: "picker" | "drop") => {
    debug("file picked", { source, name: file.name, type: file.type, size: file.size });
    if (running.current) {
      debug("ignored: a scan is already running");
      toast.info("A scan is already in progress", { description: `${file.name} was not uploaded.` });
      return;
    }
    setScan({ phase: "uploading", progress: 0, file, target: null });
    toast.info(`Starting upload: ${file.name}…`, { id: startToastId });
    let prepared: File;
    try {
      prepared = prepareScanFile(file);
    } catch (cause) {
      const message = cause instanceof UploadError ? cause.message : "This file cannot be uploaded.";
      console.debug("[travel-ocr] error: file rejected", { name: file.name, type: file.type, size: file.size, message });
      toast.error(`${file.name} was not uploaded`, { id: startToastId, description: message });
      setScan({ phase: "error", progress: 0, failedAt: "uploading", error: message, retryable: false, file, target: null });
      return;
    }
    void run(prepared, null);
  };

  // Same path as the picker (startFile); ignored while a file is uploading / being read.
  const { active: dragging, handlers: dragProps } = useFileDrop((files) => startFile(files[0], "drop"), { disabled: busy });

  /** onChange of the native file input inside "Upload New" / the upload bar (see TravelDocFilePicker). */
  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = ""; // the same file can be chosen again; the input itself stays mounted and enabled
    if (!file) { debug("picker closed without a file"); return; }
    startFile(file, "picker");
  };

  const progress = scan ? <ScanProgress scan={scan} copy={copy} onRetry={() => scan.target ? void run(null, scan.target) : void run(scan.file, null)}
    onDismiss={() => {
      if (controller.current) { cancelled.current = true; controller.current.abort(); }
      setScan(null);
    }} /> : null;
  const needsAttention = !!record && !busy && (record.ocr_status === "failed" || record.ocr_status === "pending"
    || (record.ocr_status === "manual" && filledCount(record, docType) === 0));
  const noun = DOC_LABEL[docType].noun;
  const dialogs = record ? <>
    <Modal open={confirmRemove} onClose={() => !removing && setConfirmRemove(false)} size="sm"
      title={`Remove this ${noun} so you can upload a new one?`}
      description={`${record.file_name} and its details stay in the student's history and Activity — nothing is permanently deleted.`}
      footer={<div className="flex items-center justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={() => setConfirmRemove(false)} disabled={removing}>Cancel</Button>
        <Button variant="danger" size="sm" onClick={() => void remove()} disabled={removing} autoFocus>
          {removing ? <LoaderCircle className="animate-spin" /> : <Trash2 />} Remove {noun}
        </Button>
      </div>}>
      <p className="text-[13px] leading-5 text-ink-2">The card goes back to the empty upload bar so you can drop in the correct file.</p>
    </Modal>
    <EditDialog key={editing ? record.updated_at : "closed"} open={editing} onClose={() => setEditing(false)} docType={docType} record={record}
      onSaved={(next) => { setRecord(next as TravelDocRecord<T>); setEditing(false); }} />
    <Modal open={!!preview} onClose={() => setPreview("")} title={record.file_name} size="xl">
      {preview ? (record.mime_type.startsWith("image/")
        // eslint-disable-next-line @next/next/no-img-element -- 60-second signed URL from private storage
        ? <img src={preview} alt={record.file_name} className="mx-auto max-h-[70vh] w-auto rounded-lg object-contain" />
        : <iframe className="h-[70vh] w-full rounded-lg" title={record.file_name} src={preview} />) : null}
    </Modal>
  </> : null;
  const meta = record ? {
    pill: STATUS_PILL[record.ocr_status],
    updated: `${staffName(record.updated_by) ? `updated by ${staffName(record.updated_by)} ` : "updated "}${relativeTime(record.updated_at, data.generatedAt)}`,
  } : null;

  return { docType, copy, record, scan, busy, dragging, dragProps, handleFileChange, progress, needsAttention, dialogs, meta, today: data.today,
    view, rescan, edit: () => setEditing(true), askRemove: () => setConfirmRemove(true), removing };
}
export type TravelDoc<T extends TravelDocType = TravelDocType> = ReturnType<typeof useTravelDoc<T>>;

/** Compact drag-and-drop upload bar (or the scan progress while a file is moving). */
export function TravelDocUploadBar({ doc }: { doc: TravelDoc }) {
  if (doc.scan && doc.scan.phase !== "done") return doc.progress;
  return (
    <>
      <TravelDocFilePicker doc={doc} {...doc.dragProps} label={`${doc.copy.empty} (PDF / image)`}
        className={cn("flex w-full items-center gap-3 rounded-xl border border-dashed px-3.5 py-2.5 text-left transition-colors duration-150",
          doc.dragging ? "border-blue-400 bg-blue-50/70" : "border-slate-300 bg-slate-50/50 hover:border-blue-300 hover:bg-blue-50/40")}>
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white text-blue-600 shadow-sm ring-1 ring-slate-900/[0.06] [&_svg]:size-4"><UploadCloud /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-semibold text-ink">{doc.copy.empty} <span className="font-normal text-ink-3">({doc.copy.formats})</span></span>
          <span className="block text-[12px] text-ink-3">Drag &amp; drop here, or click to choose · max 15 MB · details are read automatically and stay editable</span>
        </span>
        <span className="hidden h-7 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[12.5px] font-medium text-ink-2 sm:inline-flex [&_svg]:size-3.5"><FileUp /> Choose file</span>
      </TravelDocFilePicker>
      {doc.scan?.phase === "done" ? <div className="mt-2">{doc.progress}</div> : null}
    </>
  );
}

/**
 * A native file input laid over its label: the user's click lands on the <input type="file"> itself, so the browser
 * opens the picker directly and fires onChange on the element that owns the handler. No ref, no programmatic click(),
 * never `disabled` — a second pick while a scan runs is answered by startFile() with a visible message.
 */
function TravelDocFilePicker({ doc, label, className, children, ...rest }: Omit<ComponentProps<"label">, "onChange"> & { doc: TravelDoc; label: string }) {
  return (
    <label {...rest} className={cn("relative cursor-pointer overflow-hidden focus-within:outline-none focus-within:ring-3 focus-within:ring-accent/20", className)}>
      {children}
      <input type="file" accept={SCAN_ACCEPT} aria-label={label} aria-busy={doc.busy} onChange={doc.handleFileChange}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
    </label>
  );
}

/** Amber notice when a saved file's details were not read automatically. */
export function TravelDocAttention({ doc, className }: { doc: TravelDoc; className?: string }) {
  if (!doc.needsAttention || !doc.record) return null;
  return (
    <div role="status" className={cn("flex flex-wrap items-start gap-2.5 bg-amber-50/70 px-4 py-2.5", className)}>
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
      <p className="min-w-0 flex-1 basis-48 text-[12.5px] leading-5 text-amber-900">
        <span className="font-semibold">The file is saved, but its details were not read automatically.</span>{" "}
        {doc.record.ocr_error ?? "The scan was interrupted before it finished."} Check the document and fill in the details.
      </p>
      <div className="flex gap-1.5">
        <Button variant="secondary" size="xs" onClick={doc.rescan}><RotateCcw /> Retry scan</Button>
        <Button size="xs" onClick={doc.edit}><PencilLine /> Enter details</Button>
      </div>
    </div>
  );
}

/**
 * Two explicit actions on a saved document: "Re-scan" reads the stored file again (POST /api/ocr/extract with its
 * storage path, no picker) and "Delete" soft-archives it (035) after a confirmation, which brings back the upload bar.
 */
export function TravelDocRecordActions({ doc }: { doc: TravelDoc }) {
  const reading = doc.scan?.phase === "reading" && doc.scan.target?.path === doc.record?.storage_path && !doc.scan.file;
  return (
    <>
      {/* Not `disabled` while busy: a disabled button fires no click, so the user got no feedback. run() / startFile() say "in progress". */}
      <Button variant="secondary" size="sm" onClick={doc.rescan} disabled={!doc.record} aria-busy={doc.busy}
        title={`Read the current ${DOC_LABEL[doc.docType].noun} again without uploading it`}>
        {reading ? <LoaderCircle className="animate-spin" /> : <ScanText />} Re-scan
      </Button>
      <Button variant="ghost" size="sm" onClick={doc.askRemove} disabled={doc.removing}
        className="text-rose-600 hover:bg-rose-50 hover:text-rose-700"
        title={`Remove this ${DOC_LABEL[doc.docType].noun} (kept in history) so a new one can be uploaded`}>
        <Trash2 /> Delete
      </Button>
    </>
  );
}

/**
 * Top action bar shared by the Travel & Flight and Visa cards: title + OCR pill + file / timestamp on the left,
 * h-8 grouped actions on the right (`trailing` follows a divider, e.g. Edit Profile). Works without a record.
 */
const phoneMenuItem = "flex h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[14px] text-ink-2 active:bg-slate-50 disabled:opacity-50 [&_svg]:size-4 [&_svg]:text-ink-3";

export function DocActionBar({ doc, title, viewLabel, editLabel, emptyNote, trailing, onEditProfile }: {
  doc: TravelDoc; title: string; viewLabel: string; editLabel: string; emptyNote: string; trailing?: ReactNode;
  /** Phones: the same action as `trailing`, listed in the "…" menu. */ onEditProfile?: () => void;
}) {
  const { record, meta } = doc;
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 sm:px-6 py-4 max-sm:items-start max-sm:py-3.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold text-slate-900">{title}</h2>
          {meta ? <StatusBadge size="xs" tone={meta.pill.tone} label={meta.pill.label} /> : null}
        </div>
        <p className="mt-0.5 truncate text-[12px] text-slate-500 max-sm:text-[12.5px]" title={record?.file_name}>
          {record && meta ? <>{record.file_name}<span className="text-slate-400"> · {meta.updated}</span></> : emptyNote}
        </p>
      </div>
      {/* Phones: two main actions, everything else behind "…". */}
      {record || onEditProfile ? <div className="-mr-2 -mt-1.5 sm:hidden">
        <Popover align="end" trigger={({ open, toggle }) => (
          <button type="button" onClick={toggle} aria-expanded={open} aria-haspopup="menu" aria-label={`More ${title} actions`}
            className="grid size-10 place-items-center rounded-lg text-ink-2 active:bg-slate-100"><Ellipsis className="size-5" /></button>
        )}>
          {(close) => <div role="menu" className="w-full">
            {onEditProfile ? <button role="menuitem" type="button" className={phoneMenuItem} onClick={() => (close(), onEditProfile())}><UserRoundPen /> Edit profile</button> : null}
            {record ? <>
              <button role="menuitem" type="button" className={phoneMenuItem} onClick={() => (close(), doc.rescan())}><ScanText /> Re-scan</button>
              <button role="menuitem" type="button" disabled={doc.removing} className={cn(phoneMenuItem, "text-rose-700 [&_svg]:text-rose-600")} onClick={() => (close(), doc.askRemove())}><Trash2 /> Delete</button>
            </> : null}
          </div>}
        </Popover>
      </div> : null}
      {record ? <div className="grid w-full grid-cols-2 gap-2 sm:hidden">
        <Button variant="secondary" className="h-10" onClick={doc.view}><Eye /> {viewLabel}</Button>
        <Button variant="secondary" className="h-10" onClick={doc.edit} disabled={doc.busy}><PencilLine /> {editLabel}</Button>
      </div> : null}
      <div className="flex flex-wrap items-center gap-1.5 max-sm:hidden">
        {record ? <>
          <Button variant="secondary" size="sm" onClick={doc.view}><Eye /> {viewLabel}</Button>
          <Button variant="secondary" size="sm" onClick={doc.edit} disabled={doc.busy}><PencilLine /> {editLabel}</Button>
          <TravelDocRecordActions doc={doc} />
        </> : null}
        {record && trailing ? <span aria-hidden className="mx-1 h-5 w-px bg-slate-200" /> : null}
        {trailing}
      </div>
    </header>
  );
}

/** Visa Document card (Visa tab). The Travel tab composes the same pieces into its Travel & Flight card. */
export function TravelDocOcrCard<T extends TravelDocType>({ docType, initial }: { docType: T; initial: TravelDocRecord<T> | null }) {
  const doc = useTravelDoc(docType, initial);
  const icon = (
    <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg [&_svg]:size-4", docType === "visa" ? "bg-violet-100 text-violet-600" : "bg-sky-100 text-sky-600")}>
      {docType === "visa" ? <Stamp /> : <Plane />}
    </span>
  );
  if (!doc.record || !doc.meta) {
    return (
      <BentoCard className="p-4">
        <div className="mb-3 flex items-center gap-2.5">
          {icon}
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] font-semibold text-ink">{doc.copy.title}</h2>
            <p className="text-[12px] text-ink-3">Details are read automatically and stay editable</p>
          </div>
        </div>
        <TravelDocUploadBar doc={doc} />
      </BentoCard>
    );
  }
  const { record } = doc;
  return (
    <section aria-label={docType === "visa" ? "Visa Record" : "Flight Itinerary"} {...doc.dragProps}
      className={cn("overflow-hidden rounded-2xl bg-white shadow-[0_4px_20px_rgba(15,23,42,0.04)] ring-1 ring-slate-900/[0.05] transition-shadow max-sm:shadow-card max-sm:ring-transparent", doc.dragging && "ring-2 ring-blue-500/60")}>
      <DocActionBar doc={doc} title={docType === "visa" ? "Visa Record" : "Flight Itinerary"} viewLabel={doc.copy.view}
        editLabel={docType === "visa" ? "Edit Details" : "Edit Flight"} emptyNote="" />
      {doc.scan ? <div className="border-b border-slate-100 px-4 sm:px-6 py-3">{doc.progress}</div> : null}
      <TravelDocAttention doc={doc} className="border-b border-amber-100 px-4 sm:px-6" />
      {docType === "flight_ticket" ? <div className="px-4 sm:px-6 py-5"><FlightBoardingPass t={record as FlightTicket} /></div> : <VisaSummary v={record as VisaRecord} today={doc.today} />}
      {doc.dialogs}
    </section>
  );
}

function ScanProgress({ scan, copy, onRetry, onDismiss }: { scan: Scan; copy: (typeof COPY)[TravelDocType]; onRetry: () => void; onDismiss: () => void }) {
  const order: Phase[] = ["uploading", "reading", "done"];
  const current = scan.phase === "error" ? scan.failedAt ?? "uploading" : scan.phase;
  const at = order.indexOf(current);
  const fileLabel = scan.file?.name ?? scan.target?.name ?? null;
  const steps = [
    { key: "uploading", label: copy.uploading.replace("…", ""), active: copy.uploading },
    { key: "reading", label: "Read details (OCR)", active: copy.reading },
    { key: "done", label: "Done", active: "Done" },
  ];
  return (
    <div className={cn("rounded-xl px-3.5 py-3 ring-1", scan.phase === "error" ? "bg-rose-50/60 ring-rose-200" : scan.phase === "done" ? "bg-emerald-50/50 ring-emerald-200/70" : "bg-white ring-slate-900/[0.06]")} aria-live="polite">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {steps.map((step, i) => {
          const failed = scan.phase === "error" && i === at;
          const done = i < at || scan.phase === "done";
          const active = i === at && !failed && scan.phase !== "done";
          return (
            <li key={step.key} className="flex items-center gap-2">
              {i > 0 ? <span aria-hidden className={cn("h-px w-5", done || active || failed ? "bg-blue-300" : "bg-slate-200")} /> : null}
              <span className={cn("grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-semibold",
                failed ? "bg-rose-600 text-white" : done ? "bg-blue-600 text-white" : active ? "bg-blue-50 text-blue-600 ring-1 ring-blue-200" : "bg-slate-100 text-slate-400")}>
                {failed ? <X size={11} strokeWidth={3} /> : done ? <Check size={11} strokeWidth={3} /> : active ? <LoaderCircle size={12} className="animate-spin" /> : i + 1}
              </span>
              <span className={cn("text-[12.5px]", failed ? "font-semibold text-rose-700" : active ? "font-semibold text-ink" : done ? "text-ink-2" : "text-ink-4")}>
                {active ? step.active : step.label}
              </span>
            </li>
          );
        })}
        <li className="ml-auto flex items-center gap-1.5">
          {scan.phase === "uploading" ? <span className="figure text-[11.5px] text-ink-3">{scan.progress}%</span> : null}
          {scan.phase === "error" && scan.retryable ? <Button size="xs" variant="danger-outline" onClick={onRetry}><RotateCcw /> Retry</Button> : null}
          {scan.phase !== "reading" && scan.phase !== "done" ? (
            <button type="button" onClick={onDismiss} aria-label={scan.phase === "uploading" ? "Cancel upload" : "Dismiss"}
              className="grid size-7 place-items-center rounded-full text-ink-3 hover:bg-slate-100 hover:text-ink"><X size={14} /></button>
          ) : null}
        </li>
      </ol>
      {scan.phase === "uploading" ? (
        <div role="progressbar" aria-label="Upload progress" aria-valuenow={scan.progress} aria-valuemin={0} aria-valuemax={100} className="mt-2.5 h-1 overflow-hidden rounded-full bg-slate-100">
          <div className="h-full rounded-full bg-blue-600 transition-[width] duration-200" style={{ width: `${Math.max(scan.progress, 3)}%` }} />
        </div>
      ) : null}
      {scan.phase === "uploading" || scan.phase === "reading" ? (
        <p className="mt-2 flex min-w-0 items-center gap-1.5 text-[12px] text-ink-3">
          <ScanText size={13} className="shrink-0" />
          <span className="truncate">
            {fileLabel ? <><span className="font-medium text-ink-2">{fileLabel}</span> · </> : null}
            {scan.phase === "reading" ? "Usually takes 5–15 seconds · stops after 30 seconds" : "Keep this page open until the upload finishes"}
          </span>
        </p>
      ) : null}
      {scan.phase === "error" ? (
        <p role="alert" className="mt-2 text-[12px] text-rose-700">
          {scan.error}{scan.failedAt === "reading" ? " The file itself is uploaded." : ""}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- Display
const dash = <span className="font-normal text-ink-4">—</span>;

function Endpoint({ code, city, when, terminal, align = "left", compact = false }: { code: string | null; city: string | null; when: string | null;
  terminal?: string | null; align?: "left" | "right"; compact?: boolean }) {
  const dt = splitLocalDateTime(when);
  return (
    <div className={cn("min-w-0", align === "right" && "text-right")}>
      <p className="truncate text-xs font-medium text-slate-500" title={city ?? undefined}>{city ?? "—"}</p>
      <p className={cn("figure mt-1 font-bold tracking-tight text-slate-900", compact ? "text-xl leading-7 sm:text-2xl sm:leading-8" : "max-sm:text-[26px] text-2xl leading-8 sm:text-3xl sm:leading-9")}>{code ?? "———"}</p>
      <p className="tabular mt-1.5 text-sm font-semibold text-slate-800">
        {dt ? <>{dt.time ?? "--:--"}<span className="ml-1.5 text-xs font-normal text-slate-500 max-sm:ml-0 max-sm:block max-sm:text-[12.5px]">{dt.date}</span></> : <span className="text-xs font-normal text-slate-400">Date &amp; time not set</span>}
      </p>
      {terminal ? (
        <span className="mt-1.5 inline-block rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600">
          Terminal {terminal.replace(/^(terminal\s*|t(?=\d))/i, "")}
        </span>
      ) : null}
    </div>
  );
}

/** Centered flight path: line + plane with a Direct / duration pill underneath. */
function RouteLine({ label }: { label: string | null }) {
  return (
    <div className="flex w-20 flex-col items-center gap-2 max-sm:pt-5 min-[400px]:w-24 sm:w-44">
      <div aria-hidden className="flex w-full items-center gap-1.5">
        <span className="size-1.5 shrink-0 rounded-full bg-slate-300" />
        <span className="flex-1 border-t border-dashed border-slate-300" />
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-white ring-1 ring-slate-200"><Plane className="size-3.5 text-blue-600" /></span>
        <span className="flex-1 border-t border-dashed border-slate-300" />
        <span className="size-1.5 shrink-0 rounded-full bg-slate-300" />
      </div>
      {label ? <span className="max-w-full truncate rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-600 max-sm:whitespace-normal max-sm:border-0 max-sm:px-0 max-sm:text-center max-sm:text-[12px] max-sm:leading-4 max-sm:text-ink-3" title={label}>{label}</span> : null}
    </div>
  );
}

function MetaTile({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-slate-100 bg-slate-50/60 px-3.5 py-2.5 max-sm:rounded-none max-sm:border-0 max-sm:[&:not(:last-child)]:border-b max-sm:bg-transparent max-sm:px-0 max-sm:flex max-sm:min-h-11 max-sm:items-center max-sm:justify-between max-sm:gap-4 max-sm:py-2">
      <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3 max-sm:shrink-0">{label}</dt>
      <dd className="mt-0.5 min-w-0 truncate text-[13px] font-semibold text-slate-900 max-sm:mt-0 max-sm:whitespace-normal max-sm:break-words max-sm:text-right max-sm:font-medium" title={typeof children === "string" ? children : undefined}>{children || dash}</dd>
    </div>
  );
}

function PassengerRow({ t }: { t: FlightTicket }) {
  return (
    <dl className="mt-4 grid grid-cols-1 gap-2 min-[480px]:grid-cols-3 sm:gap-3 max-sm:-mb-3 max-sm:grid-cols-1 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100 max-sm:border-t max-sm:border-slate-100">
      <MetaTile label="Passenger">{t.passenger_name}</MetaTile>
      <MetaTile label="Ticket No.">{t.ticket_number ? <span className="font-mono tracking-wide">{t.ticket_number}</span> : null}</MetaTile>
      <MetaTile label="Baggage">{t.baggage_allowance}</MetaTile>
    </dl>
  );
}

const refBadge = "h-7 rounded-lg border border-slate-200/80 bg-slate-100/90 px-2.5 font-mono font-semibold tracking-wider text-slate-900";
const pnrChip = (pnr: string | null) => pnr
  ? <span className="inline-flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">PNR <CopyableChip value={pnr} label="PNR" className={cn(refBadge, "max-sm:h-9")} /></span>
  : null;

/**
 * Boarding-pass flight section: airline strip + PNR, route visual, passenger / ticket / baggage row.
 * 034: a ticket with more than one leg shows each leg stacked, with a layover pill between legs.
 */
export function FlightBoardingPass({ t }: { t: FlightTicket }) {
  // Stored legs, or legs rebuilt from a connecting summary ("FZ446 / FZ721" · "1 stop · DXB (1h 25m)") when they were not stored.
  const legs = displaySegments(t);
  if (legs.length > 1) return <MultiLegPass t={t} legs={legs} />;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <p className="min-w-0 truncate text-sm font-semibold text-slate-900">
          {[t.airline, t.flight_number].filter(Boolean).join(" · ") || <span className="font-normal text-ink-4">Airline not set</span>}
        </p>
        {pnrChip(t.pnr)}
      </div>
      <div className="mt-4 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-2xl border border-slate-200/70 bg-slate-50/70 p-3 sm:gap-4 sm:p-5 max-sm:items-start max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent max-sm:p-0">
        <Endpoint code={t.departure_airport_code} city={t.departure_city} when={t.departure_datetime} terminal={t.terminal} />
        <RouteLine label={t.layover_summary ?? "Direct"} />
        <Endpoint align="right" code={t.arrival_airport_code} city={t.arrival_city} when={t.arrival_datetime} />
      </div>
      <PassengerRow t={t} />
    </div>
  );
}

/** "Layover in Dubai (DXB) · 1h 25m" — the connecting airport is this leg's arrival (or the next leg's departure). */
function layoverLabel(leg: FlightSegment, next: FlightSegment | undefined) {
  const place = placeLabel(leg.arrival_city ?? next?.departure_city ?? null, leg.arrival_airport_code ?? next?.departure_airport_code ?? null);
  return [place ? `Layover in ${place}` : "Connection", leg.layover_after].filter(Boolean).join(" · ");
}

function MultiLegPass({ t, legs }: { t: FlightTicket; legs: FlightSegment[] }) {
  const airline = t.airline ?? legs.find((l) => l.airline)?.airline ?? null;
  const numbers = legs.map((l) => l.flight_number).filter(Boolean);
  const stops = legs.length - 1;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <p className="min-w-0 truncate text-sm font-semibold text-slate-900" title={[airline, numbers.join(" → ")].filter(Boolean).join(" · ")}>
            {airline ?? <span className="font-normal text-ink-4">Airline not set</span>}
            {numbers.length ? <><span className="text-ink-4"> · </span><span className="figure">{numbers.join(" → ")}</span></> : null}
          </p>
          <StatusBadge size="xs" dot={false} tone="slate" label={`${stops} Stop${stops === 1 ? "" : "s"}`} />
        </div>
        {pnrChip(t.pnr)}
      </div>
      <div role="list" aria-label="Flight legs" className="mt-4 rounded-2xl border border-slate-200/70 bg-slate-50/70 px-5 py-1 max-sm:mt-2 max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent max-sm:px-0">
        {legs.map((leg, i) => (
          <Fragment key={i}>
            <div role="listitem" className="py-3">
              <p className="mb-2 flex min-w-0 items-center gap-2">
                <span className="shrink-0 rounded-md bg-white px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-blue-700 ring-1 ring-blue-200/80">Leg {i + 1}</span>
                <span className="figure truncate text-[12.5px] font-semibold text-ink-2">{leg.flight_number ?? <span className="font-sans font-normal text-ink-4">Flight no. not set</span>}</span>
                {leg.airline && leg.airline !== airline ? <span className="truncate text-[11.5px] text-ink-3">· {leg.airline}</span> : null}
              </p>
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:gap-4 max-sm:items-start">
                <Endpoint compact code={leg.departure_airport_code} city={leg.departure_city} when={leg.departure_datetime} terminal={leg.departure_terminal} />
                <RouteLine label={leg.flight_duration} />
                <Endpoint compact align="right" code={leg.arrival_airport_code} city={leg.arrival_city} when={leg.arrival_datetime} terminal={leg.arrival_terminal} />
              </div>
            </div>
            {i < legs.length - 1 ? (
              <div className="relative flex items-center justify-center py-1">
                <span aria-hidden className="absolute inset-x-0 top-1/2 border-t border-dashed border-slate-300" />
                <span className="relative inline-flex max-w-full items-center gap-1.5 rounded-full bg-amber-50 px-3.5 py-1 text-[11.5px] font-semibold text-amber-800 ring-1 ring-amber-200">
                  <Clock className="size-3.5 shrink-0" /><span className="truncate">{layoverLabel(leg, legs[i + 1])}</span>
                </span>
              </div>
            ) : null}
          </Fragment>
        ))}
      </div>
      <PassengerRow t={t} />
    </div>
  );
}

function VisaField({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 max-sm:flex max-sm:min-h-11 max-sm:items-center max-sm:justify-between max-sm:gap-4 max-sm:py-2", className)}>
      <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3 max-sm:shrink-0">{label}</dt>
      <dd className="max-sm:mt-0 max-sm:whitespace-normal max-sm:break-words max-sm:text-right max-sm:font-medium mt-1 min-w-0 truncate text-[13px] font-semibold text-slate-900" title={typeof children === "string" ? children : undefined}>{children || dash}</dd>
    </div>
  );
}

function ValidityDate({ label, value, emphasis }: { label: string; value: string | null; emphasis?: boolean }) {
  return (
    <div className="min-w-0 max-sm:flex max-sm:min-h-11 max-sm:items-center max-sm:justify-between max-sm:gap-4 max-sm:py-2">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3">{label}</p>
      <p className={cn("tabular mt-1 truncate text-[15px] font-semibold max-sm:mt-0 max-sm:text-[14.5px]", value ? "text-slate-900" : "text-slate-300", emphasis && "text-blue-700")}>{formatPlainDate(value) ?? "—"}</p>
    </div>
  );
}

/** Official e-visa style record: identity strip, Issue → Start → Expiry timeline, structured details. */
function VisaSummary({ v, today }: { v: VisaRecord; today: string }) {
  const validity = visaValidity(v, today);
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 sm:px-6 pb-4 pt-5 max-sm:gap-2 max-sm:pb-2 max-sm:pt-4">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <p className="min-w-0 truncate text-xl font-bold tracking-tight text-slate-900 max-sm:text-[17px] sm:text-2xl">{v.destination_country ?? <span className="text-slate-400">Destination not set</span>}</p>
          {v.visa_type ? <span className="rounded-md border border-indigo-200/70 bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700">{v.visa_type}</span> : null}
          {validity ? <StatusBadge tone={validity.tone} label={validity.label} /> : null}
        </div>
        {v.visa_number ? (
          <span className="inline-flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Visa No. <CopyableChip value={v.visa_number} label="Visa number" className={cn(refBadge, "h-auto rounded-lg px-3 py-1.5 text-[13px]")} />
          </span>
        ) : null}
      </div>
      <dl className="mx-4 grid grid-cols-1 gap-3 rounded-2xl border border-slate-200/70 bg-slate-50/70 px-4 py-4 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100 max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent max-sm:p-0 sm:mx-6 sm:grid-cols-[1fr_auto_1fr_auto_1fr] sm:items-center sm:gap-4 sm:px-5">
        <ValidityDate label="Issue Date" value={v.issue_date} />
        <ChevronRight aria-hidden className="size-4 text-slate-300 max-sm:hidden" />
        <ValidityDate label="Start Date (Valid From)" value={v.start_date} emphasis />
        <ChevronRight aria-hidden className="size-4 text-slate-300 max-sm:hidden" />
        <ValidityDate label="Expiry Date" value={v.expiry_date} />
      </dl>
      <dl className="mt-4 grid grid-cols-2 gap-4 border-t border-slate-100 bg-slate-50/40 px-4 sm:px-6 py-4 sm:grid-cols-5 max-sm:mx-4 max-sm:mt-0 max-sm:grid-cols-1 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100 max-sm:bg-transparent max-sm:px-0 max-sm:pb-1 max-sm:pt-0">
        <VisaField label="Holder">{v.holder_name}</VisaField>
        <VisaField label="Passport No.">{v.passport_number ? <CopyableChip value={v.passport_number} label="Passport number" className="h-6 rounded-full max-sm:h-8 max-sm:border-0 max-sm:bg-transparent max-sm:px-0" /> : null}</VisaField>
        <VisaField label="Entries">{v.entries}</VisaField>
        <VisaField label="Duration of Stay">{v.duration_of_stay}</VisaField>
        <VisaField label="Issuing Authority">{v.issuing_authority}</VisaField>
      </dl>
    </div>
  );
}

// ---------------------------------------------------------------- Edit
type SegmentKey = (typeof SEGMENT_KEYS)[number];
type LegDraft = Record<SegmentKey, string>;
/** Summary columns that follow the legs when a ticket has a connection (hidden from the summary form then). */
const ROUTE_KEYS = new Set<string>(["flight_number", "departure_city", "departure_airport_code", "departure_datetime", "arrival_city",
  "arrival_airport_code", "arrival_datetime", "terminal", "layover_summary"]);
const LEG_LABEL: Record<SegmentKey, string> = {
  airline: "Airline", flight_number: "Flight no.", departure_city: "Departure city", departure_airport_code: "From (IATA)",
  departure_datetime: "Departure (local time)", departure_terminal: "Dep. terminal", arrival_city: "Arrival city",
  arrival_airport_code: "To (IATA)", arrival_datetime: "Arrival (local time)", arrival_terminal: "Arr. terminal",
  flight_duration: "Flight time", layover_after: "Layover after this leg",
};
const isLegTime = (k: SegmentKey) => k === "departure_datetime" || k === "arrival_datetime";
const isLegCode = (k: SegmentKey) => k === "departure_airport_code" || k === "arrival_airport_code" || k === "flight_number";
const toDraft = (seg: FlightSegment): LegDraft =>
  Object.fromEntries(SEGMENT_KEYS.map((k) => [k, isLegTime(k) ? toInputValue("datetime", seg[k]) : seg[k] ?? ""])) as LegDraft;
const fromDraft = (leg: LegDraft): FlightSegment =>
  Object.fromEntries(SEGMENT_KEYS.map((k) => {
    const v = leg[k].trim();
    return [k, v === "" ? null : isLegTime(k) && v.length === 16 ? `${v}:00` : isLegCode(k) ? v.toUpperCase() : v];
  })) as FlightSegment;

function EditDialog({ open, onClose, docType, record, onSaved }: {
  open: boolean; onClose: () => void; docType: TravelDocType; record: FlightTicket | VisaRecord; onSaved: (next: FlightTicket | VisaRecord) => void;
}) {
  const defs: FieldDef<string>[] = docType === "flight_ticket" ? FLIGHT_FIELDS : VISA_FIELDS;
  const source = record as unknown as Record<string, string | null>;
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(defs.map((d) => [d.key, toInputValue(d.kind, source[d.key])])));
  // 034: flight legs. More than one leg = connecting itinerary; the route summary then follows the legs.
  const [legs, setLegs] = useState<LegDraft[]>(() => (docType === "flight_ticket" ? displaySegments(record).map(toDraft) : []));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const formId = useId();
  const multi = legs.length > 1;

  const setLeg = (i: number, key: SegmentKey, value: string) =>
    setLegs((all) => all.map((leg, j) => (j === i ? { ...leg, [key]: isLegCode(key) ? value.toUpperCase() : value } : leg)));
  /** Direct → connecting: leg 1 keeps the departure, the new final leg keeps the arrival. Otherwise append after the last leg. */
  const addLeg = () => setLegs((all) => {
    const blank = toDraft(emptySegment());
    if (all.length <= 1) {
      const base = all[0] ?? blank;
      const first: LegDraft = { ...base, flight_number: base.flight_number || values.flight_number || "",
        departure_city: values.departure_city, departure_airport_code: values.departure_airport_code,
        departure_datetime: values.departure_datetime, departure_terminal: base.departure_terminal || values.terminal || "",
        arrival_city: "", arrival_airport_code: "", arrival_datetime: "", arrival_terminal: "", flight_duration: "" };
      const last: LegDraft = { ...blank, arrival_city: values.arrival_city, arrival_airport_code: values.arrival_airport_code,
        arrival_datetime: values.arrival_datetime, arrival_terminal: base.arrival_terminal };
      return [first, last];
    }
    const prev = all[all.length - 1];
    return [...all, { ...blank, departure_city: prev.arrival_city, departure_airport_code: prev.arrival_airport_code }];
  });
  const removeLeg = (i: number) => {
    const next = legs.filter((_, j) => j !== i);
    if (next.length === 1) {
      // Back to a direct flight: the remaining leg becomes the route summary again.
      const only = next[0];
      setValues((all) => ({ ...all, flight_number: only.flight_number, departure_city: only.departure_city,
        departure_airport_code: only.departure_airport_code, departure_datetime: only.departure_datetime, terminal: only.departure_terminal,
        arrival_city: only.arrival_city, arrival_airport_code: only.arrival_airport_code, arrival_datetime: only.arrival_datetime, layover_summary: "" }));
      next[0] = { ...only, layover_after: "" };
    }
    setLegs(next);
  };

  const save = () => start(async () => {
    setError(null);
    const fields: Record<string, string | null> = Object.fromEntries(defs.map((d) => [d.key, values[d.key].trim() === "" ? null
      : d.kind === "datetime" && values[d.key].length === 16 ? `${values[d.key]}:00` : values[d.key].trim()]));
    let result;
    if (docType === "flight_ticket") {
      let segments: FlightSegment[] | undefined;
      if (multi) {
        segments = legs.map(fromDraft);
        segments[segments.length - 1].layover_after = null;
        Object.assign(fields, summaryFromSegments(segments, fields as Partial<FlightTicketFields>));
      } else if (legs.length === 1) {
        // A single stored leg stays in step with the summary fields edited above.
        segments = [{ ...fromDraft(legs[0]), flight_number: fields.flight_number, departure_city: fields.departure_city,
          departure_airport_code: fields.departure_airport_code, departure_datetime: fields.departure_datetime, departure_terminal: fields.terminal,
          arrival_city: fields.arrival_city, arrival_airport_code: fields.arrival_airport_code, arrival_datetime: fields.arrival_datetime, layover_after: null }];
      }
      result = await updateTravelDocumentAction({ docType: "flight_ticket", recordId: record.id, fields: segments ? { ...fields, segments } : fields });
    } else {
      result = await updateTravelDocumentAction({ docType: "visa", recordId: record.id, fields });
    }
    if (!result.ok) {
      const first = result.error.fieldErrors ? Object.entries(result.error.fieldErrors)[0] : null;
      const leg = first ? /segments\.(\d+)\.(\w+)$/.exec(first[0]) : null;
      const def = first && !leg ? defs.find((d) => first[0].endsWith(d.key)) : null;
      setError(leg ? `Leg ${Number(leg[1]) + 1} · ${LEG_LABEL[leg[2] as SegmentKey] ?? leg[2]}: ${first![1][0]}`
        : def ? `${def.label}: ${first![1][0]}` : result.error.message);
      return;
    }
    toast.success(`${DOC_LABEL[docType].short} details saved`);
    emitCrmChange({ studentId: record.student_id, tables: TRAVEL_TABLES, refreshed: true });
    onSaved(result.data as FlightTicket | VisaRecord);
  });

  const visibleDefs = multi ? defs.filter((d) => !ROUTE_KEYS.has(d.key)) : defs;
  return (
    <Modal open={open} onClose={() => !pending && onClose()} size="lg"
      title={docType === "flight_ticket" ? "Edit flight details" : "Edit visa details"}
      description={docType === "flight_ticket" ? "Times are the local airport times printed on the ticket." : "Check each value against the visa before saving."}
      footer={<div className="flex items-center justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={onClose} disabled={pending}>Cancel</Button>
        <Button size="sm" type="submit" form={formId} disabled={pending}>{pending ? <LoaderCircle className="animate-spin" /> : <Check />} Save details</Button>
      </div>}>
      <form id={formId} onSubmit={(e) => { e.preventDefault(); save(); }} className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">
        {visibleDefs.map((d) => {
          const id = `${formId}-${d.key}`;
          const set = (value: string) => setValues((all) => ({ ...all, [d.key]: value }));
          return (
            <Field key={d.key} label={d.label} htmlFor={id} className={d.wide ? "sm:col-span-2" : undefined}>
              {d.kind === "entries" ? (
                <Select id={id} value={values[d.key]} onChange={(e) => set(e.target.value)}>
                  <option value="">Not specified</option>
                  {VISA_ENTRIES.map((v) => <option key={v} value={v}>{v}</option>)}
                </Select>
              ) : d.kind === "date" ? (
                <IndianDateInput id={id} value={values[d.key]} onChange={set} />
              ) : d.kind === "datetime" ? (
                <IndianDateTimeInput id={id} value={values[d.key]} onChange={set} />
              ) : (
                <Input id={id} value={values[d.key]} placeholder={d.placeholder} maxLength={d.key.endsWith("airport_code") ? 3 : 300}
                  type="text"
                  className={cn(d.kind === "code" && "figure uppercase")}
                  onChange={(e) => set(d.kind === "code" ? e.target.value.toUpperCase() : e.target.value)} />
              )}
            </Field>
          );
        })}
        {docType === "flight_ticket" ? (
          <LegsEditor formId={formId} legs={legs} multi={multi} onChange={setLeg} onAdd={addLeg} onRemove={removeLeg} disabled={pending} />
        ) : null}
        {error ? <p role="alert" className="text-[12.5px] text-rose-600 sm:col-span-2">{error}</p> : null}
      </form>
    </Modal>
  );
}

const LEG_ROWS: { key: SegmentKey; placeholder?: string }[][] = [
  [{ key: "departure_airport_code", placeholder: "DEL" }, { key: "departure_city", placeholder: "New Delhi" }, { key: "departure_datetime" }, { key: "departure_terminal", placeholder: "T3" }],
  [{ key: "arrival_airport_code", placeholder: "DXB" }, { key: "arrival_city", placeholder: "Dubai" }, { key: "arrival_datetime" }, { key: "arrival_terminal", placeholder: "T2" }],
];

function LegsEditor({ formId, legs, multi, onChange, onAdd, onRemove, disabled }: {
  formId: string; legs: LegDraft[]; multi: boolean; disabled: boolean;
  onChange: (i: number, key: SegmentKey, value: string) => void; onAdd: () => void; onRemove: (i: number) => void;
}) {
  if (!multi) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 px-3.5 py-2.5 sm:col-span-2">
        <p className="text-[12.5px] text-ink-3">Connecting flight? Add each leg to show the layover on the ticket.</p>
        <Button variant="secondary" size="xs" onClick={onAdd} disabled={disabled}><Plus /> Add connecting leg</Button>
      </div>
    );
  }
  const input = (i: number, key: SegmentKey, placeholder?: string) => {
    const id = `${formId}-leg${i}-${key}`;
    return (
      <Field key={key} label={LEG_LABEL[key]} htmlFor={id}>
        {isLegTime(key) ? <IndianDateTimeInput id={id} value={legs[i][key]} onChange={(v) => onChange(i, key, v)} /> : (
          <Input id={id} value={legs[i][key]} placeholder={placeholder} maxLength={key.endsWith("airport_code") ? 3 : 300}
            type="text" className={cn(isLegCode(key) && "figure uppercase")}
            onChange={(e) => onChange(i, key, e.target.value)} />
        )}
      </Field>
    );
  };
  return (
    <section aria-label="Flight legs" className="space-y-2.5 sm:col-span-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-slate-100 pt-3.5">
        <h3 className="text-[13px] font-semibold text-ink">Flight legs <span className="font-normal text-ink-3">· {legs.length - 1} stop{legs.length === 2 ? "" : "s"}</span></h3>
        <p className="text-[12px] text-ink-3">Route, flight number and layover summary follow the legs.</p>
      </div>
      {legs.map((leg, i) => (
        <div key={i} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="rounded-md bg-white px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-blue-700 ring-1 ring-blue-200/80">
              Leg {i + 1}{leg.flight_number ? <span className="figure normal-case tracking-normal"> · {leg.flight_number}</span> : null}
            </span>
            <Button variant="ghost" size="xs" onClick={() => onRemove(i)} disabled={disabled} aria-label={`Remove leg ${i + 1}`}><Trash2 /> Remove</Button>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,1.6fr)]">
            {input(i, "flight_number", "FZ446")}
            {input(i, "flight_duration", "3h 30m")}
            {i < legs.length - 1 ? input(i, "layover_after", "1h 25m") : <p className="hidden self-end pb-2 text-[12px] text-ink-4 sm:block">Final leg · no layover</p>}
          </div>
          {LEG_ROWS.map((row, r) => (
            <div key={r} className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-[minmax(0,0.7fr)_minmax(0,1.2fr)_minmax(0,1.6fr)_minmax(0,0.7fr)]">
              {row.map((f) => input(i, f.key, f.placeholder))}
            </div>
          ))}
        </div>
      ))}
      {legs.length < MAX_SEGMENTS ? <Button variant="secondary" size="xs" onClick={onAdd} disabled={disabled}><Plus /> Add another leg</Button> : null}
    </section>
  );
}
