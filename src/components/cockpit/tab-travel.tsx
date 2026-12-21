"use client";

import type { ReactNode } from "react";
import { Plane, UserRoundPen } from "lucide-react";
import { VisaAccessBadge, VisaStagePanel } from "@/components/dms/visa-workspace";
import { Button } from "@/components/ui/button";
import { CopyableChip } from "@/components/ui/copyable-chip";
import { StatusBadge } from "@/components/ui/status-badge";
import { departureStage } from "@/lib/dms";
import type { FlightTicket } from "@/lib/travel-docs";
import { normalizePassportStatus, PASSPORT_STATUSES, type PassportStatusKey } from "@/lib/schemas/student";
import { cn } from "@/lib/utils";
import { useCockpit } from "./context";
import { DocActionBar, FlightBoardingPass, TravelDocAttention, TravelDocUploadBar, useTravelDoc } from "./travel-doc-ocr";

const PASSPORT_BADGE_TONE: Record<PassportStatusKey, "rose" | "blue" | "emerald" | "amber"> = {
  no_passport: "rose", applied: "blue", active: "emerald", renewal_required: "amber",
};

/** Travel tab: one boarding-pass style Travel & Flight card (ticket OCR + Travel Profile) · departure stage checklist. */
export function TravelTab() {
  const { data } = useCockpit();
  const departure = departureStage(data.admissionStages);
  return (
    <div className="space-y-5">
      <TravelFlightCard />
      {departure ? (
        <section aria-label="Pre-Departure" className="space-y-3">
          <header className="flex flex-wrap items-center justify-between gap-2 px-1 max-sm:px-0">
            <div>
              <h2 className="text-[15px] font-semibold text-ink">Departure Checklist</h2>
              <p className="text-[12.5px] text-ink-3">Pre-departure travel tasks · payment receipts stay in Payments</p>
            </div>
            <span className="inline-flex max-sm:hidden"><VisaAccessBadge /></span>
          </header>
          <VisaStagePanel stage={departure} eyebrow="Travel" emptyIcon={<Plane />} />
        </section>
      ) : null}
    </div>
  );
}

function TravelFlightCard() {
  const { data, actions } = useCockpit();
  const doc = useTravelDoc("flight_ticket", data.flightTicket);
  const { student: s, overview: o } = data;
  const ticket = doc.record as FlightTicket | null;
  const passportStatus = normalizePassportStatus(s.passport_status);

  const profile: { label: string; value: ReactNode; title?: string | null }[] = [
    { label: "Destination", value: o.country_name },
    { label: "University", value: o.university_name, title: o.university_name },
    { label: "Intake", value: s.intake },
    { label: "Passport No.", value: s.passport_number ? <CopyableChip value={s.passport_number} label="Passport" className="h-6 rounded-full max-sm:h-8 max-sm:border-0 max-sm:bg-transparent max-sm:px-0" /> : null },
    { label: "Passport Status", value: passportStatus ? <StatusBadge size="xs" dot={false} tone={PASSPORT_BADGE_TONE[passportStatus]} label={PASSPORT_STATUSES[passportStatus]} /> : null },
    { label: "Nationality", value: s.nationality },
  ];

  return (
    <section aria-label="Travel & Flight" {...(ticket ? doc.dragProps : {})}
      className={cn("overflow-hidden rounded-2xl bg-white shadow-[0_4px_20px_rgba(15,23,42,0.04)] ring-1 ring-slate-900/[0.05] transition-shadow max-sm:shadow-card max-sm:ring-transparent",
        ticket && doc.dragging && "ring-2 ring-blue-500/60")}>

      {/* A. Action bar */}
      <DocActionBar doc={doc} title="Travel & Flight" viewLabel="View Ticket" editLabel="Edit Flight"
        emptyNote="No flight ticket yet · travel profile from the student record"
        trailing={<Button variant="ghost" size="sm" onClick={actions.openEdit}><UserRoundPen /> Edit Profile</Button>} onEditProfile={actions.openEdit} />

      {/* B. Boarding-pass hero (or the upload bar) */}
      {ticket ? <>
        {doc.scan ? <div className="border-b border-slate-100 px-4 py-3 sm:px-6">{doc.progress}</div> : null}
        <TravelDocAttention doc={doc} className="border-b border-amber-100 px-4 sm:px-6" />
        <div className="px-4 py-5 sm:px-6"><FlightBoardingPass t={ticket} /></div>
      </> : (
        <div className="px-4 py-5 sm:px-6"><TravelDocUploadBar doc={doc} /></div>
      )}

      {/* C. Travel Profile stub, torn off along a dashed line */}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-dashed border-slate-200 bg-slate-50/50 px-4 py-4 sm:grid-cols-3 sm:px-6 lg:grid-cols-6 max-sm:grid-cols-1 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100 max-sm:bg-transparent max-sm:py-1">
        {profile.map(({ label, value, title }) => (
          <div key={label} className="min-w-0 max-sm:flex max-sm:min-h-11 max-sm:items-center max-sm:justify-between max-sm:gap-4 max-sm:py-2">
            <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 max-sm:text-[13px] max-sm:font-normal max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3 max-sm:shrink-0">{label}</dt>
            <dd className="mt-0.5 min-w-0 truncate text-[13px] font-medium text-ink max-sm:mt-0 max-sm:whitespace-normal max-sm:break-words max-sm:text-right" title={title ?? undefined}>{value ?? <span className="font-normal text-ink-4">—</span>}</dd>
          </div>
        ))}
      </dl>
      {doc.dialogs}
    </section>
  );
}
