"use client";

import { useId, useMemo, useState, useTransition, type FormEvent } from "react";
import { Check, FileText, LoaderCircle, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { createCourierShipment } from "@/app/actions/courier";
import { CARRIERS, COURIER_SLUGS, type CourierSlug } from "@/lib/courier/carriers";
import { TRACKING_NUMBER_PATTERN, normalizeTrackingNumber, type CourierShipmentWithDetails, type TrackingProviderId } from "@/lib/courier/model";
import { TRACKABLE_CATEGORIES, type TrackableCategory, type TrackableDocument } from "@/lib/courier-documents";
import { cn, dayKey, formatDateIN } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { Modal } from "@/components/ui/modal";
import { STATUS_META } from "./tracking-ui";

/**
 * 040 · Add a parcel: 1..N documents (the student's auto-detected courier documents, grouped by stage, and/or custom
 * ones) + courier, AWB, dispatch date, route and notes → createCourierShipment. The action saves the parcel first and
 * then asks the configured free provider for live status; the parcel is kept even when that lookup fails.
 * Never changes any checklist item's completion status.
 */
type Custom = { key: string; name: string; category: TrackableCategory };
const CUSTOM_CATEGORIES = Object.entries(TRACKABLE_CATEGORIES) as [TrackableCategory, string][];
const COURIER_OPTIONS = COURIER_SLUGS.map((slug) => ({ slug, label: slug === "other" ? "Other / Custom" : CARRIERS[slug].name }));

export function AddTrackingModal({ open, onClose, studentId, documents, liveProviders, onCreated }: {
  open: boolean;
  onClose: () => void;
  studentId: string;
  documents: TrackableDocument[];
  liveProviders: TrackingProviderId[];
  onCreated: (shipment: CourierShipmentWithDetails) => void;
}) {
  return (
    <Modal open={open} onClose={onClose} size="lg" className="rounded-2xl" bodyClassName="p-0"
      title="Add Tracking" description="Log a parcel and the documents inside it · live status is fetched right after saving">
      {/* Mounted only while open, so every opening starts with a clean form. */}
      {open ? <AddTrackingForm studentId={studentId} documents={documents} liveProviders={liveProviders} onClose={onClose} onCreated={onCreated} /> : null}
    </Modal>
  );
}

function AddTrackingForm({ studentId, documents, liveProviders, onClose, onCreated }: {
  studentId: string; documents: TrackableDocument[]; liveProviders: TrackingProviderId[];
  onClose: () => void; onCreated: (shipment: CourierShipmentWithDetails) => void;
}) {
  const id = useId();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [customs, setCustoms] = useState<Custom[]>([]);
  const [customName, setCustomName] = useState("");
  const [customCategory, setCustomCategory] = useState<TrackableCategory>("custom");
  const [slug, setSlug] = useState<CourierSlug>("bluedart");
  const [courierName, setCourierName] = useState("");
  const [awb, setAwb] = useState("");
  const [dispatchDate, setDispatchDate] = useState(() => dayKey(new Date()));
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();

  const byStage = useMemo(() => {
    const groups = new Map<string, TrackableDocument[]>();
    for (const d of documents) {
      const key = `${String(d.stage_number).padStart(2, "0")} · ${d.stage_name}`;
      groups.set(key, [...(groups.get(key) ?? []), d]);
    }
    return [...groups.entries()];
  }, [documents]);
  const count = selected.size + customs.length;

  const toggle = (dmsItemId: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(dmsItemId)) next.delete(dmsItemId); else next.add(dmsItemId);
    return next;
  });
  const addCustom = () => {
    const name = customName.replace(/\s+/g, " ").trim();
    if (!name) return;
    setCustoms((c) => [...c, { key: crypto.randomUUID(), name, category: customCategory }]);
    setCustomName("");
    setErrors(({ documents: _d, ...rest }) => (void _d, rest));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const number = normalizeTrackingNumber(awb);
    const next: Record<string, string> = {};
    if (count === 0) next.documents = "Select at least one document (or add a custom one).";
    if (!number) next.trackingNumber = "Enter the tracking ID / AWB.";
    else if (!TRACKING_NUMBER_PATTERN.test(number)) next.trackingNumber = "Use 3–60 letters, digits or hyphens.";
    if (slug === "other" && !courierName.trim()) next.courierName = "Enter the courier's name.";
    setErrors(next);
    if (Object.keys(next).length) return;

    start(async () => {
      const docs = documents.filter((d) => selected.has(d.dms_item_id));
      const result = await createCourierShipment({
        studentId, courierSlug: slug, courierName: slug === "other" ? courierName.trim() : null, trackingNumber: number,
        dispatchDate: dispatchDate || null, origin: origin.trim() || null, destination: destination.trim() || null, notes: notes.trim() || null,
        documents: [
          ...docs.map((d) => ({ isCustom: false as const, dmsItemId: d.dms_item_id, category: d.category, stageName: d.stage_name })),
          ...customs.map((c) => ({ isCustom: true as const, documentName: c.name, category: c.category })),
        ],
      });
      if (!result.ok) {
        const fields = result.error.fieldErrors ?? {};
        setErrors({
          _: result.error.code === "DUPLICATE_TRACKING" ? "" : result.error.message,
          ...(result.error.code === "DUPLICATE_TRACKING" ? { trackingNumber: result.error.message } : {}),
          ...(fields.trackingNumber ? { trackingNumber: fields.trackingNumber[0] } : {}),
          ...(fields.courierName ? { courierName: fields.courierName[0] } : {}),
          ...(fields.documents ? { documents: fields.documents[0] } : {}),
        });
        return;
      }
      const { shipment, tracking } = result.data;
      if (tracking.mode === "live") {
        toast.success(`Tracking saved · ${STATUS_META[shipment.status_bucket].label}`, {
          description: shipment.provider_status_text ?? (shipment.events.length ? `${shipment.events.length} scans fetched` : "Registered — the courier hasn't published a scan yet."),
        });
      } else if (tracking.mode === "manual") {
        toast.success("Tracking saved", { description: "Live tracking isn't configured — use the courier link and log updates manually." });
      } else {
        toast.warning("Saved — live lookup failed", { description: `${tracking.message} You can retry from the parcel.` });
      }
      onCreated(shipment);
      onClose();
    });
  };

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-col">
      <div className="grid min-h-0 gap-0 md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        {/* Documents */}
        <section className="min-w-0 border-b border-line-soft bg-canvas/50 px-4 py-4 max-sm:bg-white sm:px-5 md:border-b-0 md:border-r">
          <div className="mb-2.5 flex items-center gap-2">
            <h3 className="text-[12.5px] font-semibold text-ink max-sm:text-[14.5px]">Documents in this parcel</h3>
            <span className={cn("rounded-full px-1.5 text-[11px] font-medium tabular-nums", count ? "bg-accent-tint text-accent-hover" : "bg-subtle text-ink-3")}>{count} selected</span>
          </div>
          <div className={cn("max-h-[19rem] space-y-3 overflow-y-auto rounded-xl bg-white p-2 ring-1 ring-slate-900/[0.05] max-sm:max-h-none max-sm:rounded-none max-sm:p-0 max-sm:ring-0", errors.documents && "ring-rose-300")}>
            {byStage.length === 0 ? (
              <p className="px-2 py-3 text-[12.5px] text-ink-3">No physical documents detected in this student&apos;s checklist. Add a custom document below.</p>
            ) : byStage.map(([stage, docs]) => (
              <div key={stage}>
                <p className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-4 max-sm:px-0 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3">{stage}</p>
                <ul>
                  {docs.map((d) => {
                    const checked = selected.has(d.dms_item_id);
                    const sent = d.dispatches[0];
                    return (
                      <li key={d.dms_item_id}>
                        <label className={cn("flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors max-sm:min-h-12 max-sm:gap-3", checked ? "bg-accent-tint/60" : "hover:bg-hover")}>
                          <input type="checkbox" className="size-4 max-sm:size-5 shrink-0 cursor-pointer rounded border-line-strong accent-accent" checked={checked} onChange={() => toggle(d.dms_item_id)} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium text-ink max-sm:text-[14px]" title={d.document_name}>{d.document_name}</span>
                            <span className="block truncate text-[11.5px] text-ink-3">
                              {d.category_label}{d.apostilled ? " · Apostilled" : ""}{d.files.length ? ` · ${d.files.length} file${d.files.length === 1 ? "" : "s"} in CRM` : ""}
                            </span>
                          </span>
                          {sent ? (
                            <span title={`Last sent ${formatDateIN(sent.dispatch_date ?? sent.created_at)} via ${sent.courier_name} (${sent.tracking_number}) · re-dispatch creates a new parcel`}
                              className="shrink-0 rounded-full border border-amber-200 bg-amber-50 px-1.5 text-[10.5px] font-medium leading-4 text-amber-800">
                              Previously dispatched{d.dispatches.length > 1 ? ` ×${d.dispatches.length}` : ""}
                            </span>
                          ) : null}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>

          {customs.length ? (
            <ul className="mt-2.5 flex flex-wrap gap-1.5">
              {customs.map((c) => (
                <li key={c.key} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg bg-white pl-2 pr-1 text-[12px] ring-1 ring-slate-900/[0.08]">
                  <FileText className="size-3 shrink-0 text-ink-4" />
                  <span className="truncate font-medium text-ink" title={c.name}>{c.name}</span>
                  <span className="shrink-0 text-ink-4">· {TRACKABLE_CATEGORIES[c.category]}</span>
                  <button type="button" aria-label={`Remove ${c.name}`} onClick={() => setCustoms((all) => all.filter((x) => x.key !== c.key))}
                    className="grid size-5 max-sm:size-8 place-items-center rounded text-ink-4 hover:bg-subtle hover:text-ink"><X className="size-3" /></button>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="mt-2.5 grid grid-cols-[minmax(0,1fr)_auto] gap-1.5 min-[480px]:grid-cols-[minmax(0,1fr)_11.5rem_auto]">
            <Input aria-label="Custom document name" className="max-[479px]:col-span-2" placeholder="+ Add custom document" value={customName} maxLength={160}
              onChange={(e) => setCustomName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustom(); } }} />
            <Select aria-label="Custom document category" value={customCategory} onChange={(e) => setCustomCategory(e.target.value as TrackableCategory)}>
              {CUSTOM_CATEGORIES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </Select>
            <Button type="button" variant="secondary" size="icon" className="size-10 sm:size-9" onClick={addCustom} disabled={!customName.trim()} aria-label="Add custom document"><Plus /></Button>
          </div>
          {errors.documents ? <p className="mt-1.5 text-[12px] text-rose-600">{errors.documents}</p> : null}
        </section>

        {/* Courier */}
        <section className="min-w-0 space-y-3 px-4 py-4 sm:px-5">
          <div className={cn("grid gap-3", slug === "other" && "min-[400px]:grid-cols-2")}>
            <Field label="Courier partner" htmlFor={`${id}-courier`} required>
              <Select id={`${id}-courier`} value={slug} onChange={(e) => setSlug(e.target.value as CourierSlug)}>
                {COURIER_OPTIONS.map((c) => <option key={c.slug} value={c.slug}>{c.label}</option>)}
              </Select>
            </Field>
            {slug === "other" ? (
              <Field label="Courier name" htmlFor={`${id}-cname`} required error={errors.courierName}>
                <Input id={`${id}-cname`} value={courierName} maxLength={80} onChange={(e) => setCourierName(e.target.value)} aria-invalid={Boolean(errors.courierName)} placeholder="e.g. Shree Maruti" />
              </Field>
            ) : null}
          </div>
          <Field label="Tracking ID / AWB" htmlFor={`${id}-awb`} required error={errors.trackingNumber}
            hint={liveProviders.length ? "Live status is fetched after saving." : "Saved with a direct courier link · log updates manually."}>
            <Input id={`${id}-awb`} value={awb} onChange={(e) => setAwb(e.target.value.toUpperCase())} maxLength={70} autoComplete="off" spellCheck={false}
              className="figure tabular-nums tracking-wide" placeholder="e.g. 78901234567" aria-invalid={Boolean(errors.trackingNumber)} />
          </Field>
          <Field label="Dispatch date" htmlFor={`${id}-date`}>
            <IndianDateInput id={`${id}-date`} value={dispatchDate} onChange={setDispatchDate} max={dayKey(new Date())} />
          </Field>
          <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
            <Field label="Origin" htmlFor={`${id}-from`}>
              <Input id={`${id}-from`} value={origin} maxLength={120} onChange={(e) => setOrigin(e.target.value)} placeholder="e.g. Panaji" />
            </Field>
            <Field label="Destination" htmlFor={`${id}-to`}>
              <Input id={`${id}-to`} value={destination} maxLength={120} onChange={(e) => setDestination(e.target.value)} placeholder="e.g. New Delhi" />
            </Field>
          </div>
          <Field label="Notes" htmlFor={`${id}-notes`}>
            <Textarea id={`${id}-notes`} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} className="min-h-16" placeholder="Optional · e.g. originals for visa submission" />
          </Field>
        </section>
      </div>

      <footer className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t border-line-soft bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-nowrap sm:px-5 sm:pb-3">
        {errors._ ? <p className="min-w-0 truncate text-[12px] text-rose-600 max-sm:basis-full" title={errors._}>{errors._}</p>
          : <p className="min-w-0 truncate text-[12px] text-ink-3 max-sm:basis-full">{count ? `${count} document${count === 1 ? "" : "s"} in this parcel` : "No documents selected yet"}</p>}
        <Button variant="secondary" className="ml-auto max-sm:ml-0 max-sm:flex-1" onClick={onClose} disabled={pending}>Cancel</Button>
        <Button type="submit" className="max-sm:flex-[2]" disabled={pending}>
          {pending ? <LoaderCircle className="animate-spin" /> : <Check />}
          {pending ? (liveProviders.length ? "Saving & fetching status…" : "Saving…") : "Save Tracking"}
        </Button>
      </footer>
    </form>
  );
}
