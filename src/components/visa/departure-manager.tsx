"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, CircleAlert, Download, FileText, PencilLine, PlaneTakeoff, SearchX, Wrench, X } from "lucide-react";
import {
  displayFlight, flightChain, formatLegDate, legChain, missingFieldLabel, type DepartureEntry, type DepartureGroup,
} from "@/lib/departures-model";
import type { DepartureBoard, DepartureTicket } from "@/lib/departures";
import { cn, includesQuery } from "@/lib/utils";
import { useCrmRealtime } from "@/hooks/use-crm-realtime";
import { SearchInput } from "@/components/ui/search-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { DesktopOnly, MobileOnly } from "@/components/ui/table";
import { FlightItineraryDrawer, openTicket } from "./flight-itinerary-drawer";

type Scope = "upcoming" | "all";

/** Everything a row can be searched by: name, TRV ID, flight numbers (as stored and as printed), airports, destination. */
const matches = (q: string, e: DepartureEntry) =>
  includesQuery(q, e.student.name, e.student.code, e.student.country, e.student.university,
    ...e.legs.flatMap((l) => [l.flight_number, displayFlight(l.flight_number), l.origin_airport, l.destination_airport]));
const firstDate = (e: DepartureEntry) => e.legs[0]?.departure_date ?? null;

const TH = "px-3 py-1.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-4";
const TD = "truncate px-3 py-2 text-[12.5px] text-ink-2";

/* ------------------------------------------------------------------ shared student table */

/**
 * Desktop (md+): the 11-column table · phones: one structured card per student with the same fields and actions.
 * `group`: the departure these students share — its flight is in the sheet header, so the cards do not repeat it.
 */
function StudentTable({ group, ...props }: { group?: DepartureGroup; entries: DepartureEntry[]; tickets: Record<string, DepartureTicket>; onEdit: (e: DepartureEntry) => void }) {
  return <>
    <DesktopOnly><StudentGrid {...props} /></DesktopOnly>
    <MobileOnly><StudentCards group={group} {...props} /></MobileOnly>
  </>;
}

function CardField({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-[12px] text-ink-3">{label}</dt>
      <dd className="mt-0.5 min-w-0 break-words text-[13px] text-ink">{children}</dd>
    </div>
  );
}

function StudentCards({ group, entries, tickets, onEdit }: { group?: DepartureGroup; entries: DepartureEntry[]; tickets: Record<string, DepartureTicket>; onEdit: (e: DepartureEntry) => void }) {
  const dash = <span className="text-ink-4">—</span>;
  return (
    <ul className="divide-y divide-slate-100">
      {entries.map((e) => {
        const s = e.student;
        const first = e.legs[0];
        const ticket = e.itinerary.document_id ? tickets[e.itinerary.document_id] : null;
        const others = [s.alternatePhone && `Alt ${s.alternatePhone}`, s.fatherPhone && `Father ${s.fatherPhone}`, s.motherPhone && `Mother ${s.motherPhone}`].filter(Boolean);
        return (
          <li key={s.id} className="px-4 py-3.5">
            <div className="flex min-w-0 items-start gap-1">
              <div className="min-w-0 flex-1">
                <Link href={`/students/${s.id}`} className="block break-words text-[15px] font-semibold tracking-[-0.01em] text-ink underline-offset-2 hover:text-blue-700 hover:underline">{s.name}</Link>
                <span className="mt-0.5 block text-[12.5px] tabular-nums text-ink-3">{s.code}</span>
              </div>
              {ticket ? (
                <button type="button" onClick={() => void openTicket(ticket)} aria-label={`Open ${s.name}'s flight ticket`}
                  className="grid size-10 shrink-0 place-items-center rounded-lg text-ink-3 active:bg-slate-100"><FileText className="size-[18px]" /></button>
              ) : null}
              <button type="button" onClick={() => onEdit(e)} aria-label={`Edit ${s.name}'s flight details`}
                className="-mr-2 grid size-10 shrink-0 place-items-center rounded-lg text-accent active:bg-blue-50"><PencilLine className="size-[18px]" /></button>
            </div>
            {group ? (first?.terminal ?? null) !== group.terminal ? <p className="mt-1.5 text-[12.5px] text-ink-3">Terminal {first?.terminal ?? "not set"}</p> : null : <div className="mt-2 rounded-lg bg-slate-50 px-3 py-2">
              <p className="figure break-words text-[12.5px] font-semibold text-ink">{flightChain(e.legs)}{e.legs.length > 1 ? <span className="ml-1 font-sans text-[11px] font-normal text-ink-4">({e.legs.length} legs)</span> : null}</p>
              <p className="tabular-nums mt-0.5 text-[12px] text-ink-2">{formatLegDate(first?.departure_date ?? null)} · {first?.departure_time ?? "--:--"}{first?.terminal ? <> · Terminal {first.terminal}</> : null}</p>
            </div>}
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5">
              <CardField label="Contact"><span className="figure">{s.phone ?? dash}</span>{others.length ? <span className="block text-[12px] leading-[18px] text-ink-3">{others.map((o) => <span key={o} className="block">{o}</span>)}</span> : null}</CardField>
              <CardField label="Passport"><span className="figure">{s.passportNumber ?? dash}</span><span className="block text-[12px] leading-[18px] text-ink-3">{s.nationality ?? dash}</span></CardField>
              <CardField label="University" className="col-span-2">{s.university} <span className="text-ink-3">· {s.country}</span></CardField>
            </dl>
          </li>
        );
      })}
    </ul>
  );
}

function StudentGrid({ entries, tickets, onEdit }: { entries: DepartureEntry[]; tickets: Record<string, DepartureTicket>; onEdit: (e: DepartureEntry) => void }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[980px] table-fixed border-collapse">
        <colgroup>
          <col className="w-[15%]" /><col className="w-[9.5%]" /><col className="w-[10%]" /><col className="w-[9%]" /><col className="w-[7%]" />
          <col className="w-[8.5%]" /><col className="w-[8%]" /><col className="w-[11%]" /><col className="w-[10%]" /><col className="w-[5.5%]" /><col className="w-[6.5%]" />
        </colgroup>
        <thead className="bg-slate-50/70">
          <tr className="border-b border-slate-100">
            <th className={TH}>Student Name</th><th className={TH}>TRV ID</th><th className={TH}>Contact Number</th><th className={TH}>Passport No.</th>
            <th className={TH}>Nationality</th><th className={TH}>University</th><th className={TH}>Destination</th><th className={TH}>Flight</th>
            <th className={TH}>Departure</th><th className={TH}>Terminal</th><th className={cn(TH, "text-right")}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {entries.map((e) => {
            const s = e.student;
            const first = e.legs[0];
            const ticket = e.itinerary.document_id ? tickets[e.itinerary.document_id] : null;
            const last = e.legs.at(-1);
            return (
              <tr key={s.id} className="hover:bg-slate-50/70">
                <td className={TD}>
                  <Link href={`/students/${s.id}`} title={`Open ${s.name}'s Student Profile`}
                    className="rounded-sm font-semibold text-ink underline-offset-2 hover:text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40">{s.name}</Link>
                </td>
                <td className={cn(TD, "figure text-[12px] text-ink-3")}>{s.code}</td>
                <td className={cn(TD, "figure text-[12px]")} title={[s.alternatePhone && `Alt: ${s.alternatePhone}`, s.fatherPhone && `Father: ${s.fatherPhone}`, s.motherPhone && `Mother: ${s.motherPhone}`].filter(Boolean).join(" · ") || undefined}>{s.phone ?? <span className="text-ink-4">—</span>}</td>
                <td className={cn(TD, "figure text-[12px]")}>{s.passportNumber ?? <span className="text-ink-4">—</span>}</td>
                <td className={TD}>{s.nationality ?? "—"}</td>
                <td className={TD} title={s.university}>{s.university}</td>
                <td className={TD} title={last?.destination_airport ? `${s.country} · ${last.destination_airport}` : s.country}>{s.country}</td>
                <td className={cn(TD, "figure text-[12px]")} title={legChain(e.legs)}>
                  {flightChain(e.legs)}{e.legs.length > 1 ? <span className="ml-1 text-[11px] text-ink-4">({e.legs.length} legs)</span> : null}
                </td>
                <td className={cn(TD, "tabular-nums")}>{formatLegDate(first?.departure_date ?? null)}<span className="text-ink-4"> · </span>{first?.departure_time}</td>
                <td className={TD}>{first?.terminal ?? <span className="text-ink-4">—</span>}</td>
                <td className="px-2 py-1.5">
                  <span className="flex items-center justify-end gap-0.5">
                    {ticket ? (
                      <button type="button" onClick={() => void openTicket(ticket)} aria-label={`Open ${s.name}'s flight ticket`} title={ticket.fileName}
                        className="grid size-7 place-items-center rounded-md text-ink-4 hover:bg-slate-100 hover:text-ink-2"><FileText className="size-3.5" /></button>
                    ) : null}
                    <button type="button" onClick={() => onEdit(e)} aria-label={`Edit ${s.name}'s flight details`}
                      className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-blue-600 hover:bg-blue-50"><PencilLine className="size-3.5" />Edit</button>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ departure sheet */

function DepartureSheet({ group, members, tickets, onEdit }: { group: DepartureGroup; members: DepartureEntry[]; tickets: Record<string, DepartureTicket>; onEdit: (e: DepartureEntry) => void }) {
  const [open, setOpen] = useState(true);
  const multi = group.legs.length > 1;
  const via = multi ? group.legs.slice(0, -1).map((l) => l.destination_airport).join(", ") : null;
  return (
    <section aria-label={group.name} className="overflow-hidden rounded-xl bg-white shadow-card ring-1 ring-slate-900/[0.04]">
      {/* Phones: departure + headcount, then route and time, then one full-width download. */}
      <header className="px-4 py-3.5 sm:hidden">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="-my-1 flex min-h-10 w-full items-center gap-2 text-left">
          <span className="min-w-0 flex-1 truncate text-[16px] font-semibold tracking-[-0.01em] text-ink">{group.name}</span>
          <span className="shrink-0 rounded-md bg-blue-50 px-2 py-0.5 text-[12px] font-semibold tabular-nums text-blue-700">{group.members.length} students</span>
          <ChevronDown className={cn("size-4 shrink-0 text-ink-4 transition-transform duration-150", !open && "-rotate-90")} />
        </button>
        <p className="figure mt-1.5 break-words text-[14px] font-semibold text-ink">{group.origin} → {group.finalDestination}{via ? <span className="font-normal text-ink-3"> via {via}</span> : null}</p>
        <p className="mt-0.5 text-[13px] tabular-nums text-ink-3">
          <span className="font-medium text-ink-2">{formatLegDate(group.departureDate)} · {group.departureTime}</span> · {flightChain(group.legs)}{group.terminal ? ` · Terminal ${group.terminal}` : ""}
        </p>
        <a href={`/api/departures/export?group=${encodeURIComponent(group.signature)}`} download
          className="mt-3 flex h-10 items-center justify-center gap-2 rounded-lg border border-line bg-white text-[13.5px] font-semibold text-accent active:bg-blue-50">
          <Download className="size-4" /> Download Departure Sheet
        </a>
      </header>
      <header className="hidden flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 sm:flex md:py-2">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-md py-0.5 pr-1 md:min-h-0 text-[14px] font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40">
          <ChevronDown className={cn("size-4 text-ink-4 transition-transform duration-150", !open && "-rotate-90")} />
          {group.name}
        </button>
        <span className="figure rounded-md bg-slate-100 px-1.5 py-0.5 text-[12px] font-semibold text-ink-2" title={legChain(group.legs)}>{flightChain(group.legs)}</span>
        <span className="tabular-nums text-[12.5px] text-ink-2"><span className="font-semibold text-ink">{formatLegDate(group.departureDate)}</span> · {group.departureTime}</span>
        <span className="figure min-w-0 break-words text-[12.5px] text-ink-2">{group.origin} → {group.finalDestination}{via ? <span className="text-ink-4"> via {via}</span> : null}</span>
        {group.terminal ? <span className="text-[12px] text-ink-3">Terminal <span className="font-medium text-ink-2">{group.terminal}</span></span> : null}
        <span className="rounded-full bg-blue-50 px-2 py-px text-[11.5px] font-semibold text-blue-700 ring-1 ring-blue-200/60">
          <span className="tabular-nums">{group.members.length}</span> students
        </span>
        <a href={`/api/departures/export?group=${encodeURIComponent(group.signature)}`} download
          className="ml-auto inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 text-[12.5px] font-semibold text-white lg:h-8 shadow-sm transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40">
          <Download className="size-3.5" /> Download Departure Sheet
        </a>
      </header>
      {multi && open ? (
        <ol aria-label="Flight legs" className="flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-slate-100 bg-slate-50/50 px-4 py-1.5 max-sm:flex-col max-sm:items-start max-sm:py-2.5 text-[11.5px] max-sm:text-[12.5px] text-ink-3">
          {group.legs.map((l, i) => (
            <li key={l.leg_index} className="flex flex-wrap items-center gap-x-1.5">
              {i > 0 ? <span aria-hidden className="text-ink-4">›</span> : null}
              <span className="figure font-semibold text-ink-2">{displayFlight(l.flight_number)}</span>
              <span className="figure">{l.origin_airport}→{l.destination_airport}</span>
              <span className="tabular-nums">{formatLegDate(l.departure_date)} {l.departure_time}{l.terminal ? ` · ${l.terminal}` : ""}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {open ? (
        <div className="border-t border-slate-100">
          <StudentTable group={group} entries={members} tickets={tickets} onEdit={onEdit} />
          {members.length < group.members.length ? (
            <p className="border-t border-slate-100 px-4 py-1.5 text-[11.5px] text-ink-4">
              Showing <span className="tabular-nums">{members.length}</span> of <span className="tabular-nums">{group.members.length}</span> matching the search · the download always includes every student.
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ page */

export function DepartureManager({ board, today }: { board: DepartureBoard; today: string }) {
  // Real-time: ticket uploads / OCR corrections (itineraries are re-synced from tickets in the same transaction).
  useCrmRealtime({ tables: ["student_flight_tickets"] });
  const [q, setQ] = useState("");
  const [scope, setScope] = useState<Scope>("upcoming");
  const [showUngrouped, setShowUngrouped] = useState(true);
  const [editing, setEditing] = useState<DepartureEntry | null>(null);

  const inScope = (date: string | null) => scope === "all" || !date || date >= today;
  const groups = useMemo(() => board.groups
    .filter((g) => inScope(g.departureDate))
    .map((g) => ({ group: g, members: q.trim() ? g.members.filter((m) => matches(q, m)) : g.members }))
    .filter((g) => g.members.length > 0),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [board.groups, q, scope, today]);
  const ungrouped = useMemo(() => board.ungrouped.filter((e) => inScope(firstDate(e)) && matches(q, e)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [board.ungrouped, q, scope, today]);
  const review = useMemo(() => board.needsReview.filter((e) => matches(q, e)), [board.needsReview, q]);

  const total = board.groups.length + board.ungrouped.length + board.needsReview.length;
  const pastGroups = board.groups.filter((g) => g.departureDate < today).length;
  const shownStudents = groups.reduce((n, g) => n + g.members.length, 0) + ungrouped.length + review.length;
  const filtered = Boolean(q.trim());
  // Fresh entry for the drawer (after a refresh the board object changes; the drawer is keyed by itinerary id).
  const ticketOf = (e: DepartureEntry | null) => (e?.itinerary.document_id ? board.tickets[e.itinerary.document_id] ?? null : null);

  if (!total) {
    return (
      <div className="flex flex-col items-center rounded-xl bg-white px-6 py-16 text-center shadow-card ring-1 ring-slate-900/[0.04]">
        <span className="mb-3 grid size-11 place-items-center rounded-2xl bg-blue-50 text-blue-600"><PlaneTakeoff className="size-5" /></span>
        <p className="text-[14px] font-semibold text-ink">No flight tickets extracted yet</p>
        <p className="mt-1 max-w-sm text-[12.5px] leading-5 text-ink-3">Upload a student&apos;s flight ticket in their Student Profile (Travel). Students on the same flights are grouped here automatically.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 sm:space-y-2.5">
      <div role="toolbar" aria-label="Search and filter departures" className="flex flex-wrap items-center gap-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search name, TRV ID, flight, destination…" className="w-full max-sm:h-10 sm:w-72" />
        <SegmentedControl<Scope> size="sm" ariaLabel="Departure dates" value={scope} onChange={setScope}
          items={[{ value: "upcoming", label: "Upcoming" }, { value: "all", label: "All", count: pastGroups || undefined }]} />
        {filtered ? <button type="button" onClick={() => setQ("")} className="inline-flex h-10 items-center sm:h-8 gap-1 rounded-lg px-2 text-[12.5px] font-medium text-blue-600 hover:bg-blue-50"><X className="size-3.5" /> Clear</button> : null}
        <p className="ml-auto whitespace-nowrap text-[12.5px] text-ink-3" aria-live="polite">
          <span className="tabular font-semibold text-ink">{groups.length}</span> departure{groups.length === 1 ? "" : "s"} · <span className="tabular">{shownStudents}</span> students
        </p>
      </div>

      {groups.map(({ group, members }) => <DepartureSheet key={group.key} group={group} members={members} tickets={board.tickets} onEdit={setEditing} />)}

      {!groups.length && !ungrouped.length && !review.length ? (
        <div className="flex flex-col items-center rounded-xl bg-white px-6 py-12 text-center shadow-card ring-1 ring-slate-900/[0.04]">
          <SearchX className="mb-2 size-5 text-ink-4" />
          <p className="text-[13.5px] font-semibold text-ink">{filtered ? "No departures match this search" : "No upcoming departures"}</p>
          {scope === "upcoming" && board.groups.length ? <button type="button" onClick={() => setScope("all")} className="mt-2 text-[12.5px] font-medium text-blue-600 hover:text-blue-700">Show past departures</button> : null}
        </div>
      ) : !groups.length && (ungrouped.length || review.length) ? (
        <p className="rounded-xl bg-white px-4 py-3 text-[12.5px] text-ink-3 shadow-card ring-1 ring-slate-900/[0.04]">
          No departure groups yet — a group forms as soon as two students share the same complete itinerary.
        </p>
      ) : null}

      {ungrouped.length ? (
        <section aria-label="Ungrouped departures" className="overflow-hidden rounded-xl bg-white shadow-card ring-1 ring-slate-900/[0.04]">
          <button type="button" onClick={() => setShowUngrouped((o) => !o)} aria-expanded={showUngrouped}
            className="flex w-full flex-wrap items-center gap-1.5 px-3 py-2.5 text-left hover:bg-slate-50/70 max-sm:px-4 max-sm:py-3.5 sm:py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500/40">
            <ChevronDown className={cn("size-4 text-ink-4 transition-transform duration-150 max-sm:order-1 max-sm:ml-auto", !showUngrouped && "-rotate-90")} />
            <span className="text-[13px] font-semibold text-ink max-sm:text-[16px]">Ungrouped</span>
            <span className="tabular-nums text-[12px] text-ink-4">{ungrouped.length}</span>
            <span className="text-[12px] text-ink-3 max-sm:order-2 max-sm:basis-full sm:ml-2">Complete flights with no matching student yet</span>
          </button>
          {showUngrouped ? <div className="border-t border-slate-100"><StudentTable entries={ungrouped} tickets={board.tickets} onEdit={setEditing} /></div> : null}
        </section>
      ) : null}

      {review.length ? (
        <section aria-label="Needs review" className="overflow-hidden rounded-xl bg-white shadow-card ring-1 ring-amber-200/80">
          <header className="flex items-center gap-2 border-b border-amber-100 bg-amber-50/60 px-4 py-2 max-sm:py-3">
            <CircleAlert className="size-4 text-amber-600" />
            <h2 className="text-[13px] font-semibold text-amber-900">Needs review</h2>
            <span className="tabular-nums text-[12px] text-amber-800/80">{review.length}</span>
            <span className="ml-2 hidden text-[12px] text-amber-800/80 sm:inline">Incomplete flight details are never grouped — complete them to join a departure.</span>
          </header>
          <ul className="divide-y divide-slate-100">
            {review.map((e) => {
              const ticket = ticketOf(e);
              const missing = [...new Set(e.missing.map((m) => missingFieldLabel(m, e.legs.length)))];
              return (
                <li key={e.student.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3.5 sm:py-2">
                  <span className="min-w-0 basis-56 max-sm:flex-1">
                    <Link href={`/students/${e.student.id}`} className="block truncate text-[13px] font-semibold text-ink underline-offset-2 hover:text-blue-700 hover:underline">{e.student.name}</Link>
                    <span className="figure block text-[11.5px] text-ink-3">{e.student.code}</span>
                  </span>
                  <span className="figure min-w-0 flex-1 text-[12px] text-ink-3 max-sm:basis-full max-sm:break-words sm:truncate" title={e.legs.length ? legChain(e.legs) : undefined}>
                    {e.legs.length ? legChain(e.legs) : "No flight details read from the ticket"}
                  </span>
                  <span className="text-[12px] font-medium text-amber-800 max-sm:basis-full">Missing: {missing.join(", ")}</span>
                  <span className="flex items-center gap-1 max-sm:mt-1 max-sm:w-full">
                    {ticket ? <button type="button" onClick={() => void openTicket(ticket)} aria-label={`Open ${e.student.name}'s flight ticket`} title={ticket.fileName}
                      className="grid size-10 place-items-center rounded-md text-ink-4 hover:bg-slate-100 hover:text-ink-2 sm:size-8"><FileText className="size-3.5" /></button> : null}
                    <button type="button" onClick={() => setEditing(e)}
                      className="inline-flex h-10 items-center sm:h-8 gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 text-[12.5px] max-sm:flex-1 max-sm:justify-center font-semibold text-amber-900 hover:bg-amber-50">
                      <Wrench className="size-3.5" /> Review &amp; Fix
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <FlightItineraryDrawer entry={editing} ticket={ticketOf(editing)} tickets={board.tickets}
        history={editing ? board.history[editing.student.id] ?? [] : []} onClose={() => setEditing(null)} />
    </div>
  );
}
