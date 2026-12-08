"use client";

import { useEffect, useState, useSyncExternalStore, type MouseEvent } from "react";
import { CircleDashed, ExternalLink, Navigation, PackageCheck, PackageOpen, TriangleAlert, Truck, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { carrierFor, carrierTrackingUrl, universalTrackingUrls } from "@/lib/courier/carriers";
import { COURIER_REFRESH_COOLDOWN_SECONDS, COURIER_STATUS_LABEL, isAwaitingFirstScan, type CourierShipmentWithDetails, type CourierStatusBucket } from "@/lib/courier/model";
import { TRACKABLE_CATEGORIES } from "@/lib/courier-documents";
import { cn, formatDateTimeIN } from "@/lib/utils";

/**
 * 040 · shared pieces of the Tracking tab, the tracking detail modal and the add-tracking modal. Everything shown is
 * what the database holds: provider fields only from the courier API, manual updates tagged Manual, nothing inferred.
 */

export const istStamp = (iso: string) => `${formatDateTimeIN(iso)} IST`;

type StatusMeta = { label: string; icon: LucideIcon; pill: string; dot: string; text: string };
export const STATUS_META: Record<CourierStatusBucket, StatusMeta> = {
  out_for_delivery: { label: COURIER_STATUS_LABEL.out_for_delivery, icon: Navigation, pill: "border-violet-200 bg-violet-50 text-violet-700", dot: "bg-violet-500", text: "text-violet-600" },
  in_transit: { label: COURIER_STATUS_LABEL.in_transit, icon: Truck, pill: "border-blue-200 bg-blue-50 text-blue-700", dot: "bg-blue-500", text: "text-blue-600" },
  awaiting_pickup: { label: COURIER_STATUS_LABEL.awaiting_pickup, icon: PackageOpen, pill: "border-amber-200 bg-amber-50 text-amber-800", dot: "bg-amber-500", text: "text-amber-600" },
  tracking_issue: { label: COURIER_STATUS_LABEL.tracking_issue, icon: TriangleAlert, pill: "border-rose-200 bg-rose-50 text-rose-700", dot: "bg-rose-500", text: "text-rose-600" },
  pending_sync: { label: COURIER_STATUS_LABEL.pending_sync, icon: CircleDashed, pill: "border-slate-200 bg-slate-50 text-slate-600", dot: "bg-slate-400", text: "text-slate-500" },
  delivered: { label: COURIER_STATUS_LABEL.delivered, icon: PackageCheck, pill: "border-emerald-200 bg-emerald-50 text-emerald-700", dot: "bg-emerald-500", text: "text-emerald-600" },
};

/** Section order on the tab (empty sections are hidden). */
export const SECTION_ORDER: CourierStatusBucket[] = ["out_for_delivery", "in_transit", "awaiting_pickup", "tracking_issue", "pending_sync", "delivered"];

/**
 * Which section a parcel sits in. Its status is never changed: a parcel still Pending Sync whose lookup failed (e.g. an
 * AWB the provider rejected) is listed under Tracking Issues so it gets attention, but keeps its real Pending Sync pill.
 */
export const sectionOf = (s: Pick<CourierShipmentWithDetails, "status_bucket" | "last_sync_error">): CourierStatusBucket =>
  s.status_bucket === "pending_sync" && s.last_sync_error ? "tracking_issue" : s.status_bucket;

export const categoryLabel = (category: string | null | undefined) =>
  category ? (TRACKABLE_CATEGORIES as Record<string, string>)[category] ?? category : null;

export function StatusPill({ status, manual, size = "sm", className }: { status: CourierStatusBucket; manual?: boolean; size?: "xs" | "sm"; className?: string }) {
  const meta = STATUS_META[status];
  const Icon = meta.icon;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5", className)}>
      <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full border font-medium",
        size === "xs" ? "h-5 px-1.5 text-[11px] [&_svg]:size-3" : "h-6 px-2 text-[12px] [&_svg]:size-3.5", meta.pill)}>
        <Icon aria-hidden />{meta.label}
      </span>
      {manual ? <ManualTag /> : null}
    </span>
  );
}

export function ManualTag({ className }: { className?: string }) {
  return (
    <span title="Logged by staff — not a courier API scan"
      className={cn("inline-flex h-[18px] items-center rounded border border-dashed border-slate-300 px-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-slate-500", className)}>
      Manual
    </span>
  );
}

/** Subtle per-carrier tint + monogram (no logos). */
const COURIER_TONE: Record<string, string> = {
  bluedart: "bg-sky-50 text-sky-700 ring-sky-200", dtdc: "bg-red-50 text-red-700 ring-red-200", delhivery: "bg-zinc-100 text-zinc-800 ring-zinc-300",
  india_post: "bg-rose-50 text-rose-700 ring-rose-200", dhl: "bg-amber-50 text-amber-800 ring-amber-200", dhl_ecommerce: "bg-amber-50 text-amber-800 ring-amber-200", fedex: "bg-violet-50 text-violet-700 ring-violet-200",
  aramex: "bg-orange-50 text-orange-700 ring-orange-200", xpressbees: "bg-yellow-50 text-yellow-800 ring-yellow-200", trackon: "bg-blue-50 text-blue-700 ring-blue-200",
  professional_courier: "bg-emerald-50 text-emerald-700 ring-emerald-200", other: "bg-slate-50 text-slate-700 ring-slate-200",
};
const monogram = (name: string) => name.replace(/^the\s+/i, "").split(/[\s/-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

export function CourierBadge({ slug, name, compact, className }: { slug: string; name: string; compact?: boolean; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)} title={name}>
      <span aria-hidden className={cn("grid shrink-0 place-items-center rounded-md text-[9.5px] font-bold tracking-tight ring-1 ring-inset",
        compact ? "size-5" : "size-6", COURIER_TONE[slug] ?? COURIER_TONE.other)}>{monogram(name) || "C"}</span>
      <span className="truncate text-[12.5px] font-semibold text-ink">{name}</span>
    </span>
  );
}

/** Where to check the parcel on the courier's own site (deep link, or official page + AWB copied), else 17TRACK's public page. */
export function trackTarget(slug: string, courierName: string, trackingNumber: string) {
  const official = carrierTrackingUrl(slug, trackingNumber);
  if (official) return { url: official.url, prefilled: official.prefilled, label: `Track on ${carrierFor(slug).slug === "other" ? courierName : carrierFor(slug).name}` };
  return { url: universalTrackingUrls(trackingNumber).seventeenTrack, prefilled: true, label: "Track on 17TRACK" };
}

export function TrackLink({ slug, courierName, trackingNumber, variant = "icon", className }: {
  slug: string; courierName: string; trackingNumber: string; variant?: "icon" | "button"; className?: string;
}) {
  const target = trackTarget(slug, courierName, trackingNumber);
  const onClick = (e: MouseEvent) => {
    e.stopPropagation();
    // The carrier's page has no deep link: put the AWB on the clipboard so staff can paste it there.
    if (!target.prefilled) {
      void navigator.clipboard?.writeText(trackingNumber).then(
        () => toast.info("AWB copied — paste it on the courier's page", { description: trackingNumber, duration: 2500 }),
        () => undefined,
      );
    }
  };
  const title = target.prefilled ? target.label : `${target.label} (AWB is copied to paste there)`;
  return (
    <a href={target.url} target="_blank" rel="noopener noreferrer" onClick={onClick} title={title} aria-label={title}
      className={cn(variant === "icon"
        ? "grid size-6 shrink-0 place-items-center rounded-md text-ink-4 transition-colors hover:bg-subtle hover:text-accent [&_svg]:size-3.5"
        : "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 transition-colors hover:bg-hover hover:text-ink [&_svg]:size-3.5",
        className)}>
      <ExternalLink aria-hidden />{variant === "button" ? target.label : null}
    </a>
  );
}

const TRACK_STEPS: { bucket: CourierStatusBucket; label: string }[] = [
  { bucket: "awaiting_pickup", label: "Booked" },
  { bucket: "in_transit", label: "In transit" },
  { bucket: "out_for_delivery", label: "Out for delivery" },
  { bucket: "delivered", label: "Delivered" },
];
const stepIndex = (b: CourierStatusBucket | null | undefined) => TRACK_STEPS.findIndex((s) => s.bucket === b);

/**
 * Progress reached so far: the current status, or — for a Tracking Issue — the furthest milestone the timeline actually
 * shows (the issue is marked at the next segment). Pending Sync shows nothing reached.
 */
export function reachedStep(s: Pick<CourierShipmentWithDetails, "status_bucket" | "events">) {
  if (s.status_bucket !== "tracking_issue") return stepIndex(s.status_bucket);
  return s.events.reduce((max, e) => Math.max(max, stepIndex(e.status_bucket)), -1);
}

export function ProgressTrack({ shipment, showLabels, className }: { shipment: Pick<CourierShipmentWithDetails, "status_bucket" | "events">; showLabels?: boolean; className?: string }) {
  const reached = reachedStep(shipment);
  const issue = shipment.status_bucket === "tracking_issue";
  const done = shipment.status_bucket === "delivered";
  return (
    <div className={cn("min-w-0", className)} role="img"
      aria-label={reached >= 0 ? `Progress: ${TRACK_STEPS[reached].label}${issue ? " — tracking issue" : ""}` : "No progress reported yet"}>
      <div className="flex items-center gap-1">
        {TRACK_STEPS.map((step, i) => (
          <span key={step.bucket} title={step.label} className={cn("h-1.5 flex-1 rounded-full transition-colors",
            i <= reached ? (done ? "bg-emerald-500" : "bg-accent") : issue && i === reached + 1 ? "bg-rose-400" : "bg-slate-200/80")} />
        ))}
      </div>
      {showLabels ? (
        <div className="mt-1.5 grid grid-cols-4 gap-1 text-[10px] font-medium min-[400px]:text-[10.5px]">
          {TRACK_STEPS.map((step, i) => (
            <span key={step.bucket} className={cn("truncate", i === 3 && "text-right", i === 1 && "text-center", i === 2 && "text-center",
              i <= reached ? "text-ink-2" : "text-ink-4")}>{step.label}</span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Seconds left before this parcel can be refreshed again, ticking each second. Pass courierRefreshCooldownSeconds(s)
 * to mirror begin_courier_refresh (15 s while waiting for the first scan, else 60 s).
 */
const noop = () => () => {};
export function useCooldown(lastAttemptAt: string | null | undefined, seconds: number = COURIER_REFRESH_COOLDOWN_SECONDS) {
  // Server render and hydration report no cooldown (clocks differ); the client takes over right after.
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  const until = lastAttemptAt ? Date.parse(lastAttemptAt) + seconds * 1000 : 0;
  const [now, setNow] = useState(() => Date.now());
  const active = mounted && until > now;
  useEffect(() => {
    if (!mounted || until <= Date.now()) return;
    const t = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) clearInterval(t);
    }, 1000);
    return () => clearInterval(t);
  }, [mounted, until]);
  return active ? Math.ceil((until - now) / 1000) : 0;
}

/** Newest time anything was reported for the parcel (API or manual scan), else the last successful provider check. */
export function lastUpdate(s: CourierShipmentWithDetails): { at: string; kind: "scan" | "checked" | "awaiting" | "logged" } {
  const scan = s.events.find((e) => e.event_at)?.event_at ?? s.latest_event_at;
  if (scan) return { at: scan, kind: "scan" };
  // Synced, but the courier has published nothing yet: never presented as an update.
  if (s.last_synced_at) return { at: s.last_synced_at, kind: isAwaitingFirstScan(s) ? "awaiting" : "checked" };
  return { at: s.created_at, kind: "logged" };
}

export function primaryDocument(s: CourierShipmentWithDetails) {
  const first = s.documents.find((d) => !d.is_custom) ?? s.documents[0];
  return { first, more: Math.max(0, s.documents.length - 1) };
}
