"use client";

import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { ChevronDown, Download, Eye, FileText, LoaderCircle, MapPin, PenLine, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { addManualCourierUpdate, refreshCourierShipment } from "@/app/actions/courier";
import {
  MANUAL_STATUS_BUCKETS, TRACKING_PROVIDER_LABEL, courierRefreshCooldownSeconds, courierRoute, isAwaitingFirstScan, type CourierShipmentWithDetails, type ManualStatusBucket, type TrackingProviderId } from "@/lib/courier/model";
import type { DmsFile } from "@/lib/dms";
import { buildDownloadFilename } from "@/lib/download-filename";
import { cn, formatDateIN } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { CopyableChip } from "@/components/ui/copyable-chip";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IndianDateTimeInput } from "@/components/ui/indian-date-input";
import { Modal } from "@/components/ui/modal";
import { openStoredFile } from "@/components/dms/file-actions";
import {
  CourierBadge, ManualTag, ProgressTrack, STATUS_META, StatusPill, TrackLink, categoryLabel, istStamp, useCooldown,
} from "./tracking-ui";

/**
 * 040 · Live courier tracking for one parcel. Shows only what the database holds: the courier's own scans (API),
 * staff-logged milestones (tagged Manual), provider fields only when the courier sent them. Refresh goes through
 * refreshCourierShipment (60 s cooldown — 15 s while waiting for the first scan; no new shipment credit); manual milestones through addManualCourierUpdate.
 */
export function TrackingDetailModal({ shipment, open, onClose, onUpdated, liveProviders, studentName, dmsFiles }: {
  shipment: CourierShipmentWithDetails | null;
  open: boolean;
  onClose: () => void;
  onUpdated: (next: CourierShipmentWithDetails) => void;
  liveProviders: TrackingProviderId[];
  studentName: string;
  dmsFiles: DmsFile[];
}) {
  if (!shipment) return null;
  return (
    <Modal open={open} onClose={onClose} size="lg" className="rounded-2xl" bodyClassName="bg-canvas/60 px-3 py-3 sm:px-5 sm:py-4 max-sm:bg-white max-sm:px-4"
      title={<span className="flex min-w-0 items-center gap-2"><CourierBadge slug={shipment.courier_slug} name={shipment.courier_name} />
        <span className="text-ink-4">·</span><span className="figure truncate text-[14px] font-semibold tabular-nums">{shipment.tracking_number}</span></span>}
      description={syncDescription(shipment)}>
      {/* Keyed so the forms reset when another parcel is opened. */}
      <DetailBody key={shipment.id} shipment={shipment} onUpdated={onUpdated} liveProviders={liveProviders} studentName={studentName} dmsFiles={dmsFiles} />
    </Modal>
  );
}

function DetailBody({ shipment: s, onUpdated, liveProviders, studentName, dmsFiles }: {
  shipment: CourierShipmentWithDetails; onUpdated: (next: CourierShipmentWithDetails) => void; liveProviders: TrackingProviderId[];
  studentName: string; dmsFiles: DmsFile[];
}) {
  const [refreshing, startRefresh] = useTransition();
  const [attemptAt, setAttemptAt] = useState<string | null>(null);
  const cooldown = useCooldown(attemptAt ?? s.last_sync_attempt_at, courierRefreshCooldownSeconds(s));
  const route = courierRoute(s);
  const awaitingScan = isAwaitingFirstScan(s);
  const live = liveProviders.length > 0;
  const noEvents = s.events.length === 0;
  const [manualOpen, setManualOpen] = useState(noEvents || Boolean(s.last_sync_error));

  const refresh = () => startRefresh(async () => {
    const result = await refreshCourierShipment(s.id);
    setAttemptAt(new Date().toISOString());
    if (result.ok) {
      onUpdated(result.data.shipment);
      if (result.data.skipped) toast.info("Tracking is complete — this parcel was delivered");
      else if (!result.data.insertedEvents && isAwaitingFirstScan(result.data.shipment)) toast.info(`Synced with ${TRACKING_PROVIDER_LABEL[result.data.shipment.tracking_provider]} — waiting for first courier scan`);
      else toast.success(result.data.insertedEvents ? `${result.data.insertedEvents} new scan${result.data.insertedEvents === 1 ? "" : "s"}` : "Tracking is up to date",
        { description: `${STATUS_META[result.data.shipment.status_bucket].label}${result.data.shipment.provider_status_text ? ` · ${result.data.shipment.provider_status_text}` : ""}` });
    } else if (result.error.code === "COOLDOWN") {
      toast.info(result.error.message);
    } else {
      toast.error("Tracking lookup failed", { description: result.error.message });
    }
  });

  const refreshLabel = !live ? "Live tracking off" : s.polling_stopped ? "Tracking complete" : cooldown ? `Refresh in ${cooldown}s` : "Refresh Tracking";
  const refreshDisabled = !live || s.polling_stopped || cooldown > 0 || refreshing;
  const refreshButton = (label = refreshLabel) => (
    <Button variant="secondary" size="sm" onClick={refresh} disabled={refreshDisabled}
      title={!live ? "Set SHIP24_API_KEY or SEVENTEENTRACK_API_KEY on the server to enable live tracking" : undefined}>
      {refreshing ? <LoaderCircle className="animate-spin" /> : <RefreshCw />} {refreshing ? "Refreshing…" : label}
    </Button>
  );

  return (
    <div className="space-y-3.5 max-sm:space-y-0 max-sm:divide-y max-sm:divide-slate-100">
      {/* Status strip */}
      <div className="rounded-xl bg-white p-3.5 ring-1 ring-slate-900/[0.05] max-sm:rounded-none max-sm:px-0 max-sm:pb-4 max-sm:pt-0 max-sm:ring-0">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill status={s.status_bucket} manual={s.status_source === "manual"} />
          <CopyableChip value={s.tracking_number} label="AWB" className="figure tabular-nums" />
          <span className="text-[12px] text-ink-3">
            {s.tracking_provider === "manual" ? "Manual tracking" : `Live via ${TRACKING_PROVIDER_LABEL[s.tracking_provider]}`}
          </span>
          <div className="ml-auto flex items-center gap-2 max-sm:mt-1 max-sm:w-full max-sm:[&>*]:h-10 max-sm:[&>*]:flex-1 max-sm:[&>*]:justify-center">
            <TrackLink slug={s.courier_slug} courierName={s.courier_name} trackingNumber={s.tracking_number} variant="button" />
            {refreshButton()}
          </div>
        </div>
        {s.provider_status_text ? <p className="mt-2.5 text-[13px] text-ink-2"><span className="text-ink-4">Courier says:</span> {s.provider_status_text}</p> : null}
        <ProgressTrack shipment={s} showLabels className="mt-3" />
        {s.last_sync_error ? (
          <p className="mt-3 flex items-start gap-2 rounded-lg bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            <span>Last lookup failed{s.last_sync_attempt_at ? ` (${istStamp(s.last_sync_attempt_at)})` : ""}: {s.last_sync_error}
              {s.last_synced_at ? " Earlier scans are kept below." : ""}</span>
          </p>
        ) : null}
      </div>

      {/* Info grid */}
      <div className="grid gap-3.5 md:grid-cols-2 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100">
        <InfoBlock title={`Documents in this parcel (${s.documents.length})`}>
          <ul className="divide-y divide-slate-100">
            {s.documents.map((d) => (
              <DocumentRow key={d.id} doc={d} files={d.student_dms_item_id ? dmsFiles.filter((f) => f.dms_item_id === d.student_dms_item_id && f.is_current) : []}
                studentName={studentName} />
            ))}
          </ul>
        </InfoBlock>
        <InfoBlock title="Courier">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[12.5px] max-sm:gap-y-3 max-sm:text-[13.5px]">
            <Info label="Courier partner">{s.courier_name}</Info>
            <Info label="AWB / Tracking ID"><span className="figure tabular-nums">{s.tracking_number}</span></Info>
            <Info label="Dispatch date">{s.dispatch_date ? <span className="tabular-nums">{formatDateIN(s.dispatch_date)}</span> : null}</Info>
            {/* Only when the courier returned one — never estimated here. */}
            {s.expected_delivery_date ? <Info label="Expected delivery"><span className="tabular-nums">{formatDateIN(s.expected_delivery_date)}</span></Info> : null}
            {s.delivered_at ? <Info label="Delivered"><span className="tabular-nums">{istStamp(s.delivered_at)}</span></Info> : null}
            <Info label="Origin">{route.origin ? <>{route.origin}{route.originFromCourier ? <CourierHint /> : null}</> : null}</Info>
            <Info label="Destination">{route.destination ? <>{route.destination}{route.destinationFromCourier ? <CourierHint /> : null}</> : null}</Info>
            {s.notes ? <Info label="Notes" wide><span className="whitespace-pre-line">{s.notes}</span></Info> : null}
          </dl>
        </InfoBlock>
      </div>

      {/* Timeline */}
      <InfoBlock title="Tracking timeline" aside={s.events.length ? <span className="text-[11.5px] text-ink-4">{s.events.length} event{s.events.length === 1 ? "" : "s"}</span> : null}>
        {noEvents ? (
          <div className="flex flex-col items-center gap-2 px-4 py-5 text-center">
            <span className={cn("grid size-9 place-items-center rounded-full bg-slate-100 [&_svg]:size-4", STATUS_META[s.status_bucket].text)}>
              {(() => { const Icon = STATUS_META[s.status_bucket].icon; return <Icon />; })()}
            </span>
            <p className="text-[13px] font-medium text-ink">
              {s.last_sync_error ? "The courier lookup failed" : !live ? "Live tracking is not configured" : s.tracking_provider === "manual" ? "Not registered with a tracking provider yet"
                : awaitingScan ? `Synced with ${TRACKING_PROVIDER_LABEL[s.tracking_provider]} — waiting for first courier scan` : "No scans reported yet"}
            </p>
            <p className="max-w-sm text-[12.5px] text-ink-3">
              {s.last_sync_error ?? (!live
                ? "Check the parcel on the courier's site and log milestones manually below."
                : "Couriers often take a few hours to publish the first scan after booking.")}
            </p>
            {live && !s.polling_stopped ? <div className="mt-1">{refreshButton(cooldown ? `Retry in ${cooldown}s` : "Retry Refresh")}</div> : null}
          </div>
        ) : (
          <ol className="relative">
            {s.events.map((e, i) => {
              const meta = e.status_bucket ? STATUS_META[e.status_bucket] : null;
              return (
                <li key={e.id} className="relative flex gap-3 pb-3.5 last:pb-0">
                  {i < s.events.length - 1 ? <span aria-hidden className="absolute left-[5px] top-4 h-[calc(100%-0.5rem)] w-px bg-slate-200" /> : null}
                  <span aria-hidden className={cn("relative mt-1.5 size-[11px] shrink-0 rounded-full ring-[3px] ring-white",
                    meta ? meta.dot : "bg-slate-300", i === 0 && "outline-2 outline-offset-1 outline-slate-200")} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <p className={cn("text-[13px] text-ink", i === 0 ? "font-semibold" : "font-medium")}>{e.event_title}</p>
                      {e.source === "manual" ? <ManualTag /> : null}
                    </div>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] text-ink-3">
                      <span className="tabular-nums">{e.event_at ? istStamp(e.event_at) : "Time not reported by courier"}</span>
                      {e.location ? <span className="inline-flex items-center gap-1"><MapPin className="size-3 text-ink-4" />{e.location}</span> : null}
                    </p>
                    {e.note ? <p className="mt-1 text-[12px] text-ink-2">{e.note}</p> : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </InfoBlock>

      {/* Manual update */}
      <div className="rounded-xl bg-white ring-1 ring-slate-900/[0.05] max-sm:rounded-none max-sm:ring-0">
        <button type="button" onClick={() => setManualOpen((o) => !o)} aria-expanded={manualOpen}
          className="flex w-full items-center gap-2 px-4 py-3 text-left max-sm:min-h-12 max-sm:px-0">
          <PenLine className="size-4 text-ink-4" />
          <span className="text-[13px] font-semibold text-ink">Log Manual Update</span>
          <span className="truncate text-[12px] text-ink-3">· for local couriers, or when live tracking isn&apos;t available</span>
          <ChevronDown className={cn("ml-auto size-4 shrink-0 text-ink-4 transition-transform", manualOpen && "rotate-180")} />
        </button>
        {manualOpen ? <ManualUpdateForm shipment={s} onSaved={(next) => { onUpdated(next); setManualOpen(false); }} /> : null}
      </div>
    </div>
  );
}

function InfoBlock({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl bg-white p-4 ring-1 ring-slate-900/[0.05] max-sm:rounded-none max-sm:px-0 max-sm:ring-0">
      <header className="mb-3 flex items-center gap-2">
        <h3 className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-3 max-sm:text-[14px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink max-sm:text-[14.5px]">{title}</h3>
        {aside ? <span className="ml-auto">{aside}</span> : null}
      </header>
      {children}
    </section>
  );
}

/** Header line: a successful update only when the courier actually reported scans. */
function syncDescription(s: CourierShipmentWithDetails): string {
  if (!s.last_synced_at) return "Not synced with a courier API yet";
  if (isAwaitingFirstScan(s)) return `Synced with ${TRACKING_PROVIDER_LABEL[s.tracking_provider]} ${istStamp(s.last_synced_at)} — waiting for first courier scan`;
  return `Last successful update ${istStamp(s.last_synced_at)}`;
}

const CourierHint = () => <span className="ml-1 text-[11px] text-ink-4">(per courier scans)</span>;

function Info({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={cn("min-w-0", wide && "col-span-2")}>
      <dt className="text-[11px] font-medium text-ink-4 max-sm:text-[12.5px] max-sm:font-normal max-sm:text-ink-3">{label}</dt>
      <dd className="mt-0.5 break-words text-ink [overflow-wrap:anywhere]">{children ?? <span className="text-ink-4">—</span>}</dd>
    </div>
  );
}

/** One parcel document with its existing CRM files (signed 60 s URLs, standardized download names — never re-uploaded). */
function DocumentRow({ doc, files, studentName }: { doc: CourierShipmentWithDetails["documents"][number]; files: DmsFile[]; studentName: string }) {
  const sorted = [...files].sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at));
  const preview = async (file: DmsFile) => {
    const tab = window.open("", "_blank");
    const url = await openStoredFile("student-documents", file.storage_path, false);
    if (url && tab) tab.location.href = url;
    else tab?.close();
  };
  const download = (file: DmsFile, index: number) => void openStoredFile("student-documents", file.storage_path, true, buildDownloadFilename({
    studentName, documentName: file.file_kind === "apostille" ? `${doc.document_name} Apostille` : doc.document_name,
    fileName: file.file_name, storagePath: file.storage_path, mimeType: file.mime_type, index,
  }));
  return (
    <li className="py-2 first:pt-0 last:pb-0">
      <div className="flex items-start gap-2">
        <FileText className="mt-0.5 size-3.5 shrink-0 text-ink-4" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-ink" title={doc.document_name}>{doc.document_name}</p>
          <p className="truncate text-[11.5px] text-ink-3">
            {[doc.is_custom ? "Custom document" : categoryLabel(doc.document_category), doc.stage_name].filter(Boolean).join(" · ") || "Checklist document"}
          </p>
        </div>
      </div>
      {sorted.length ? (
        <div className="mt-1.5 space-y-1 pl-5">
          {sorted.map((f, i) => (
            <div key={f.id} className="flex min-w-0 items-center gap-1.5 text-[12px]">
              <span className="min-w-0 flex-1 truncate text-ink-3" title={f.file_name}>
                {f.file_kind === "apostille" ? <span className="mr-1 font-medium text-violet-600">Apostille</span> : null}{f.file_name}
              </span>
              <button type="button" onClick={() => void preview(f)} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 max-sm:h-9 font-medium text-accent hover:bg-accent-tint">
                <Eye className="size-3" />Preview
              </button>
              <button type="button" onClick={() => download(f, sorted.filter((x) => x.file_kind === f.file_kind).indexOf(f) + 1 || i + 1)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 max-sm:h-9 font-medium text-ink-2 hover:bg-subtle">
                <Download className="size-3" />Download
              </button>
            </div>
          ))}
        </div>
      ) : doc.student_dms_item_id ? <p className="mt-1 pl-5 text-[11.5px] text-ink-4">No file uploaded in the CRM yet</p> : null}
    </li>
  );
}

/** Honest manual milestone: status + what happened (+ where / when / note). Stored as source 'manual'. */
function ManualUpdateForm({ shipment, onSaved }: { shipment: CourierShipmentWithDetails; onSaved: (next: CourierShipmentWithDetails) => void }) {
  const id = useId();
  const [status, setStatus] = useState<ManualStatusBucket>(shipment.status_bucket === "pending_sync" ? "awaiting_pickup" : shipment.status_bucket as ManualStatusBucket);
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [when, setWhen] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!title.trim()) { setError("Describe the update, e.g. “Received at Delhi hub (confirmed by phone)”."); return; }
    start(async () => {
      // IndianDateTimeInput emits IST wall-clock time; empty = now.
      const result = await addManualCourierUpdate({ shipmentId: shipment.id, status, title: title.trim(), location: location.trim() || null,
        eventAt: when ? `${when}:00+05:30` : null, note: note.trim() || null });
      if (!result.ok) { setError(result.error.message); return; }
      toast.success("Manual update logged", { description: `${STATUS_META[status].label} · ${title.trim()}` });
      onSaved(result.data);
    });
  };

  return (
    <form onSubmit={submit} className="grid gap-3 border-t border-slate-100 px-4 py-3.5 sm:grid-cols-2 max-sm:border-t-0 max-sm:px-0 max-sm:pt-1">
      <Field label="Status" htmlFor={`${id}-status`} required>
        <Select id={`${id}-status`} value={status} onChange={(e) => setStatus(e.target.value as ManualStatusBucket)}>
          {MANUAL_STATUS_BUCKETS.map((b) => <option key={b} value={b}>{STATUS_META[b].label}</option>)}
        </Select>
      </Field>
      <Field label="When (IST)" htmlFor={`${id}-when`} hint="Leave empty for now">
        <IndianDateTimeInput id={`${id}-when`} value={when} onChange={setWhen} />
      </Field>
      <Field label="Update" htmlFor={`${id}-title`} required className="sm:col-span-2">
        <Input id={`${id}-title`} value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Picked up from Panaji office" />
      </Field>
      <Field label="Location" htmlFor={`${id}-loc`}>
        <Input id={`${id}-loc`} value={location} maxLength={200} onChange={(e) => setLocation(e.target.value)} placeholder="City / hub (optional)" />
      </Field>
      <Field label="Note" htmlFor={`${id}-note`}>
        <Textarea id={`${id}-note`} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} className="min-h-10 h-10 py-2 sm:min-h-9 sm:h-9 sm:py-1.5" placeholder="Source, e.g. called the branch (optional)" />
      </Field>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        {error ? <p className="text-[12px] text-rose-600">{error}</p> : <p className="text-[11.5px] text-ink-4">Tagged Manual — never shown as a courier scan.</p>}
        <Button type="submit" size="sm" className="ml-auto max-sm:h-10 max-sm:w-full" disabled={pending}>
          {pending ? <LoaderCircle className="animate-spin" /> : null} Save Update
        </Button>
      </div>
    </form>
  );
}
