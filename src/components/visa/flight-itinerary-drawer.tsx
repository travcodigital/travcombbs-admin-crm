"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CircleAlert, CircleCheck, ExternalLink, FileText, History, Plus, Trash2 } from "lucide-react";
import { signedFileUrlAction } from "@/app/actions/workflow";
import { updateStudentFlightItinerary } from "@/app/actions/departures";
import {
  ITINERARY_SOURCE_LABEL, MAX_LEGS, buildItinerary, displayFlight, legChain, missingFieldLabel,
  type DepartureEntry, type FlightItinerary, type FlightLeg,
} from "@/lib/departures-model";
import type { DepartureTicket } from "@/lib/departures";
import { cn, formatDateTimeIN } from "@/lib/utils";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";

/** Opens a ticket file in a new tab through a 60-second signed URL (the tab is opened first so pop-up blockers allow it). */
export async function openTicket(ticket: DepartureTicket) {
  const tab = window.open("", "_blank");
  const result = await signedFileUrlAction("student-documents", ticket.storagePath);
  if (result.ok && tab) tab.location.href = result.data.url;
  else { tab?.close(); toast.error(result.ok ? "Allow pop-ups to open the ticket." : result.error.message); }
}

type LegDraft = Record<"flight_number" | "origin_airport" | "destination_airport" | "departure_date" | "departure_time" | "departure_tz" | "terminal"
  | "arrival_date" | "arrival_time", string>;
const toDraft = (l?: Partial<FlightLeg>): LegDraft => ({
  flight_number: displayFlight(l?.flight_number) || "", origin_airport: l?.origin_airport ?? "", destination_airport: l?.destination_airport ?? "",
  departure_date: l?.departure_date ?? "", departure_time: l?.departure_time ?? "", departure_tz: l?.departure_tz ?? "", terminal: l?.terminal ?? "",
  arrival_date: l?.arrival_date ?? "", arrival_time: l?.arrival_time ?? "",
});
const nullIfBlank = (d: LegDraft) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.trim() || null]));

const inputCls = "h-10 sm:h-8 w-full rounded-md border border-line bg-white px-2 text-[12.5px] text-ink placeholder:text-ink-4 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20";
const labelCls = "mb-1 block text-[11px] font-medium text-ink-3";

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  // The control is the label's child, so clicking the caption focuses it.
  return <label className={cn("block min-w-0", className)}><span className={labelCls}>{label}</span>{children}</label>;
}

/**
 * Verify / correct one student's current flight itinerary. Saving calls updateStudentFlightItinerary → a new version
 * ('ocr_corrected', verified when complete) with the signature recomputed, then refreshes the board so the student
 * joins / leaves a Departure group at once. Esc closes (SlideOverDrawer).
 */
export function FlightItineraryDrawer({ entry, ticket, history, tickets, onClose }: {
  entry: DepartureEntry | null;
  ticket: DepartureTicket | null;
  history: FlightItinerary[];
  tickets: Record<string, DepartureTicket>;
  onClose: () => void;
}) {
  return (
    <SlideOverDrawer open={Boolean(entry)} onClose={onClose} width="lg"
      title={entry ? <span className="flex items-center gap-2">Flight details{entry.signature
        ? <span className="rounded-full bg-emerald-50 px-2 py-px text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200/70">Complete</span>
        : <span className="rounded-full bg-amber-50 px-2 py-px text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200/70">Needs review</span>}</span> : "Flight details"}
      description={entry ? <span><Link href={`/students/${entry.student.id}`} className="font-medium text-ink-2 hover:text-blue-700 hover:underline">{entry.student.name}</Link> · <span className="figure">{entry.student.code}</span></span> : undefined}>
      {entry ? <Editor key={entry.itinerary.id} entry={entry} ticket={ticket} history={history} tickets={tickets} onDone={onClose} /> : null}
    </SlideOverDrawer>
  );
}

function Editor({ entry, ticket, history, tickets, onDone }: {
  entry: DepartureEntry; ticket: DepartureTicket | null; history: FlightItinerary[]; tickets: Record<string, DepartureTicket>; onDone: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const it = entry.itinerary;
  const [legs, setLegs] = useState<LegDraft[]>(() => (entry.legs.length ? entry.legs.map(toDraft) : [toDraft()]));
  const preview = useMemo(() => buildItinerary(legs.map(nullIfBlank)), [legs]);
  const missing = [...new Set(preview.missing.map((m) => missingFieldLabel(m, legs.length)))];
  const complete = Boolean(preview.signature);

  const set = (i: number, key: keyof LegDraft, value: string) => setLegs((prev) => prev.map((l, j) => (j === i ? { ...l, [key]: value } : l)));
  const save = () => start(async () => {
    const result = await updateStudentFlightItinerary({ itineraryId: it.id, legs: legs.map(nullIfBlank), verify: complete });
    if (!result.ok) { toast.error(result.error.message); return; }
    toast.success(complete ? "Flight verified · departure groups updated" : "Corrections saved · still needs review");
    router.refresh();
    onDone();
  });

  return (
    <div className="space-y-4 pb-2">
      {/* Source ticket + current version */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-slate-50 px-3 py-2 text-[12px] text-ink-3 ring-1 ring-slate-900/[0.04]">
        {ticket ? (
          <button type="button" onClick={() => void openTicket(ticket)} className="inline-flex min-w-0 items-center gap-1.5 font-medium text-blue-600 hover:text-blue-700">
            <FileText className="size-3.5 shrink-0" /><span className="min-w-0 max-w-[16rem] truncate">{ticket.fileName}</span><ExternalLink className="size-3 shrink-0" />
          </button>
        ) : <span className="inline-flex items-center gap-1.5"><FileText className="size-3.5" />No ticket file · entered manually</span>}
        <span className="ml-auto max-sm:ml-0 max-sm:whitespace-normal sm:whitespace-nowrap">v{it.version} · {ITINERARY_SOURCE_LABEL[it.extraction_source]}{it.verified_at ? ` · verified ${formatDateTimeIN(it.verified_at)}` : ""}</span>
      </div>

      {/* Legs */}
      <div className="space-y-2.5">
        {legs.map((l, i) => (
          <fieldset key={i} className="rounded-lg border border-line px-3 pb-3 pt-2">
            <legend className="flex w-full items-center justify-between px-1 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-3 max-sm:text-[13px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-2">
              <span>{legs.length > 1 ? `Leg ${i + 1}` : "Flight"}</span>
            </legend>
            {legs.length > 1 ? (
              <button type="button" onClick={() => setLegs((p) => p.filter((_, j) => j !== i))} aria-label={`Remove leg ${i + 1}`}
                className="float-right -mt-1 mb-1 inline-flex min-h-9 items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] text-ink-4 sm:min-h-0 sm:px-1.5 hover:bg-rose-50 hover:text-rose-600">
                <Trash2 className="size-3" /> Remove
              </button>
            ) : null}
            <div className="clear-both grid grid-cols-1 gap-x-3 gap-y-2 min-[400px]:grid-cols-2 sm:grid-cols-6">
              <Field label="Flight Number" className="sm:col-span-2"><input className={cn(inputCls, "figure uppercase")} value={l.flight_number} placeholder="AI 123" onChange={(e) => set(i, "flight_number", e.target.value)} /></Field>
              <Field label="Origin Airport" className="sm:col-span-2"><input className={cn(inputCls, "figure uppercase")} value={l.origin_airport} maxLength={3} placeholder="DEL" onChange={(e) => set(i, "origin_airport", e.target.value)} /></Field>
              <Field label="Destination Airport" className="sm:col-span-2"><input className={cn(inputCls, "figure uppercase")} value={l.destination_airport} maxLength={3} placeholder="TBS" onChange={(e) => set(i, "destination_airport", e.target.value)} /></Field>
              <div className="min-w-0 sm:col-span-2">
                <span className={labelCls}>Departure Date</span>
                <IndianDateInput value={l.departure_date} onChange={(iso) => set(i, "departure_date", iso)} aria-label={`Leg ${i + 1} departure date`} inputClassName="h-10 text-[12.5px] sm:h-8" />
              </div>
              <Field label="Departure Time (local)" className="sm:col-span-2"><input className={cn(inputCls, "figure")} value={l.departure_time} placeholder="HH:MM" inputMode="numeric" onChange={(e) => set(i, "departure_time", e.target.value)} /></Field>
              <Field label="Terminal"><input className={inputCls} value={l.terminal} placeholder="T3" onChange={(e) => set(i, "terminal", e.target.value)} /></Field>
              <Field label="Timezone"><input className={inputCls} value={l.departure_tz} placeholder="IST" onChange={(e) => set(i, "departure_tz", e.target.value)} /></Field>
            </div>
          </fieldset>
        ))}
        {legs.length < MAX_LEGS ? (
          <button type="button" onClick={() => setLegs((p) => [...p, toDraft({ origin_airport: p.at(-1)?.destination_airport || null, departure_date: p.at(-1)?.departure_date || null })])}
            className="inline-flex min-h-10 items-center gap-1 rounded-md px-2 py-1 text-[12.5px] font-medium text-blue-600 hover:bg-blue-50 sm:min-h-0 sm:px-1.5">
            <Plus className="size-3.5" /> Add connecting leg
          </button>
        ) : null}
      </div>

      {/* Live status: exactly what grouping will see */}
      <div className={cn("flex items-start gap-2 rounded-lg px-3 py-2 text-[12px]", complete ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900")} aria-live="polite">
        {complete ? <CircleCheck className="mt-px size-3.5 shrink-0" /> : <CircleAlert className="mt-px size-3.5 shrink-0" />}
        <span>{complete ? <>Complete — saving verifies it and groups the student with every matching itinerary.<span className="mt-0.5 block font-mono text-[11px] text-emerald-700/80">{legChain(preview.legs)}</span></>
          : <>Missing: {missing.join(", ")}. You can save corrections now; the student stays in Needs Review until these are filled.</>}</span>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-line pt-3 max-lg:sticky max-lg:bottom-0 max-lg:z-10 max-lg:-mx-4 max-lg:bg-white max-lg:px-4 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))] max-lg:sm:-mx-5 max-lg:sm:px-5">
        <button type="button" onClick={onDone} className="h-10 rounded-lg px-3 max-sm:flex-1 sm:h-8 text-[12.5px] font-medium text-ink-2 hover:bg-slate-100">Cancel</button>
        <button type="button" onClick={save} disabled={pending}
          className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-[12.5px] font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-60 max-sm:flex-[2] sm:h-8">
          {pending ? "Saving…" : complete ? "Save & Verify" : "Save corrections"}
        </button>
      </div>

      {/* Previous versions (read-only) */}
      {history.length ? (
        <details className="group rounded-lg border border-line">
          <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-[12.5px] sm:min-h-0 font-medium text-ink-2 hover:bg-slate-50">
            <History className="size-3.5 text-ink-4" /> Previous flight history <span className="tabular-nums text-ink-4">({history.length})</span>
          </summary>
          <ol className="divide-y divide-slate-100 border-t border-line">
            {history.map((h) => {
              const t = h.document_id ? tickets[h.document_id] : null;
              return (
                <li key={h.id} className="px-3 py-2 text-[12px]">
                  <div className="flex flex-wrap items-center gap-x-2 text-ink-3">
                    <span className="font-semibold text-ink-2">v{h.version}</span>
                    <span>{ITINERARY_SOURCE_LABEL[h.extraction_source]}</span>
                    <span>· {formatDateTimeIN(h.created_at)}</span>
                    {h.verified_at ? <span className="text-emerald-700">· verified</span> : null}
                    {h.ocr_status === "needs_review" ? <span className="text-amber-700">· incomplete</span> : null}
                    {t ? <button type="button" onClick={() => void openTicket(t)} className="ml-auto inline-flex items-center gap-1 text-blue-600 hover:text-blue-700"><FileText className="size-3" />Ticket</button> : null}
                  </div>
                  <p className="mt-0.5 break-words font-mono text-[11px] text-ink-2 sm:truncate" title={legChain(h.legs)}>{h.legs.length ? legChain(h.legs) : "No flight details read"}</p>
                </li>
              );
            })}
          </ol>
        </details>
      ) : null}
    </div>
  );
}
