"use client";

import { useRouter } from "next/navigation";
import { startTransition, useMemo, useState, type ReactNode } from "react";
import { ArrowRight, CalendarDays, ChevronDown, Clock, FileText, Info, LoaderCircle, MapPin, PackageSearch, Plus, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { refreshCourierShipment } from "@/app/actions/courier";
import { courierRefreshCooldownSeconds, courierRoute, type CourierShipmentWithDetails, type CourierStatusBucket } from "@/lib/courier/model";
import { cn, formatDateIN } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { CopyableChip } from "@/components/ui/copyable-chip";
import { useCockpit } from "./context";
import { BentoCard } from "./primitives";
import { AddTrackingModal } from "./add-tracking-modal";
import { TrackingDetailModal } from "./tracking-detail-modal";
import {
  CourierBadge, ProgressTrack, SECTION_ORDER, STATUS_META, StatusPill, TrackLink, categoryLabel, istStamp, lastUpdate, primaryDocument, sectionOf, useCooldown,
} from "./tracking-ui";

/**
 * 040 · Student Profile → Tracking. Parcels grouped by real status (Out for Delivery → … → Delivered), compact logistics
 * cards, a detail modal with the live timeline, and the add-tracking modal. Data comes from loadCockpit (courier =
 * loadCourierTracking: no raw provider payloads, provider ids only, never keys). Saves / refreshes update the card at
 * once and then refresh the server data.
 */

const SECTION_TITLE: Record<CourierStatusBucket, string> = {
  out_for_delivery: "Out for Delivery", in_transit: "In Transit", awaiting_pickup: "Awaiting Pickup",
  tracking_issue: "Tracking Issues", pending_sync: "Pending Sync", delivered: "Delivered",
};
const HEADER_PILLS: CourierStatusBucket[] = ["out_for_delivery", "in_transit", "awaiting_pickup", "tracking_issue", "delivered"];
const coolingDown = (s: CourierShipmentWithDetails) =>
  Boolean(s.last_sync_attempt_at && Date.parse(s.last_sync_attempt_at) + courierRefreshCooldownSeconds(s) * 1000 > Date.now());
const recency = (s: CourierShipmentWithDetails) => Date.parse(s.delivered_at ?? lastUpdate(s).at);

export function TrackingTab() {
  const { data } = useCockpit();
  const router = useRouter();
  const courier = data.courier;
  const live = courier.liveProviders.length > 0;
  const studentId = data.student.id;

  // Parcels returned by actions show at once; refreshed server data wins when it is not older.
  const [local, setLocal] = useState<Record<string, CourierShipmentWithDetails>>({});
  const shipments = useMemo(() => {
    const serverIds = new Set(courier.shipments.map((s) => s.id));
    const merged = courier.shipments.map((s) => {
      const l = local[s.id];
      return l && Date.parse(l.updated_at) > Date.parse(s.updated_at) ? l : s;
    });
    const added = Object.values(local).filter((l) => l.student_id === studentId && !serverIds.has(l.id));
    return [...added, ...merged];
  }, [courier.shipments, local, studentId]);

  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  const [bulk, setBulk] = useState(false);
  const opened = shipments.find((s) => s.id === openId) ?? null;

  const accept = (next: CourierShipmentWithDetails) => {
    setLocal((all) => ({ ...all, [next.id]: next }));
    startTransition(() => router.refresh());
  };
  const mark = (id: string, on: boolean) => setBusy((prev) => {
    const next = new Set(prev);
    if (on) next.add(id); else next.delete(id);
    return next;
  });

  /** One parcel: returns "ok" | "cooldown" | "failed" (errors are already stamped on the parcel by the server). */
  const refreshOne = async (id: string, quiet = false): Promise<"ok" | "cooldown" | "failed"> => {
    mark(id, true);
    try {
      const result = await refreshCourierShipment(id);
      if (result.ok) {
        accept(result.data.shipment);
        if (!quiet) toast.success(result.data.insertedEvents ? `${result.data.insertedEvents} new scan${result.data.insertedEvents === 1 ? "" : "s"}` : "Tracking is up to date",
          { description: STATUS_META[result.data.shipment.status_bucket].label });
        return "ok";
      }
      if (result.error.code === "COOLDOWN") { if (!quiet) toast.info(result.error.message); return "cooldown"; }
      if (!quiet) toast.error("Tracking lookup failed", { description: result.error.message });
      startTransition(() => router.refresh());
      return "failed";
    } finally {
      mark(id, false);
    }
  };

  const active = shipments.filter((s) => !s.polling_stopped && s.status_bucket !== "delivered");
  const refreshActive = async () => {
    const due = active.filter((s) => !coolingDown(s));
    if (!due.length) { toast.info(active.length ? "All active parcels were just refreshed — try again shortly" : "No active parcels to refresh"); return; }
    setBulk(true);
    const tally = { ok: 0, cooldown: active.length - due.length, failed: 0 };
    try {
      // One at a time: friendly to the free providers' rate limits.
      for (const s of due) tally[await refreshOne(s.id, true)] += 1;
    } finally {
      setBulk(false);
    }
    const parts = [`${tally.ok} updated`, tally.cooldown ? `${tally.cooldown} refreshed moments ago` : null, tally.failed ? `${tally.failed} failed` : null].filter(Boolean).join(" · ");
    (tally.failed ? toast.warning : toast.success)("Active parcels refreshed", { description: parts });
  };

  const sections = SECTION_ORDER
    .map((bucket) => ({ bucket, items: shipments.filter((s) => sectionOf(s) === bucket).sort((x, y) => recency(y) - recency(x)) }))
    .filter((section) => section.items.length > 0);
  const counts = Object.fromEntries(SECTION_ORDER.map((b) => [b, sections.find((s) => s.bucket === b)?.items.length ?? 0])) as Record<CourierStatusBucket, number>;
  const documentsInTransit = new Set(active.flatMap((s) => s.documents.map((d) => d.student_dms_item_id ?? d.id))).size;
  const [deliveredOpen, setDeliveredOpen] = useState(() => active.length === 0);

  return (
    <div className="space-y-3">
      {/* Header bar */}
      <BentoCard className="px-4 py-3.5 sm:px-5">
        <div className="flex flex-wrap items-center gap-3 max-sm:gap-2">
          <span className="max-sm:hidden grid size-9 shrink-0 place-items-center rounded-xl bg-blue-100 text-blue-600 [&_svg]:size-[18px]"><PackageSearch /></span>
          <div className="min-w-0 flex-1 max-sm:mb-1 max-sm:basis-full">
            <h2 className="text-[15px] font-semibold text-ink">Courier &amp; Document Tracking</h2>
            <p className="truncate text-[12.5px] text-ink-3 max-sm:whitespace-normal">
              {shipments.length
                ? `${shipments.length} parcel${shipments.length === 1 ? "" : "s"} · ${active.length} active${documentsInTransit ? ` · ${documentsInTransit} document${documentsInTransit === 1 ? "" : "s"} on the move` : ""}`
                : "Physical originals, apostilles and visa documents sent by courier"}
            </p>
          </div>
          <Button variant="secondary" size="sm" className="max-sm:h-10 max-sm:flex-1" onClick={() => void refreshActive()} disabled={!live || bulk || active.length === 0}
            title={!live ? "Live tracking is not configured" : active.length === 0 ? "No active parcels" : "Refresh every parcel not yet delivered (each at most once a minute)"}>
            {bulk ? <LoaderCircle className="animate-spin" /> : <RefreshCw />} Refresh Active
          </Button>
          <Button size="sm" className="max-sm:h-10 max-sm:flex-1" onClick={() => setAdding(true)} disabled={!courier.available}><Plus /> Add Tracking</Button>
        </div>
        {shipments.length ? (
          <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-100 pt-3">
            {[...HEADER_PILLS, ...(counts.pending_sync ? ["pending_sync" as const] : [])].map((b) => {
              const meta = STATUS_META[b];
              const Icon = meta.icon;
              const n = counts[b];
              return (
                <a key={b} href={n ? `#courier-${b}` : undefined} aria-disabled={!n}
                  className={cn("inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors [&_svg]:size-3.5",
                    n ? cn(meta.pill, "hover:brightness-[0.97] max-sm:h-8 max-sm:rounded-full max-sm:border-0 max-sm:px-3") : "max-sm:hidden pointer-events-none border-slate-200/80 bg-white text-ink-4")}>
                  <Icon aria-hidden />{SECTION_TITLE[b]}<span className="tabular-nums font-semibold">{n}</span>
                </a>
              );
            })}
          </div>
        ) : null}
      </BentoCard>

      {!courier.available ? (
        <Banner tone="rose" icon={<TriangleAlert />}>
          Courier tracking couldn&apos;t be loaded. If the database was just updated, apply migration <span className="figure">040_courier_tracking.sql</span> and refresh.
        </Banner>
      ) : !live ? (
        <Banner tone="slate" icon={<Info />}>
          Live courier tracking is off. Parcels are saved with direct courier links and manual updates until{" "}
          <span className="figure text-ink-2">SHIP24_API_KEY</span> or <span className="figure text-ink-2">SEVENTEENTRACK_API_KEY</span> is set on the server.
        </Banner>
      ) : null}

      {shipments.length === 0 ? (
        <EmptyState documents={courier.trackableDocuments.map((d) => d.document_name)} onAdd={() => setAdding(true)} disabled={!courier.available} />
      ) : sections.map(({ bucket, items }) => {
        const delivered = bucket === "delivered";
        const collapsed = delivered && !deliveredOpen;
        return (
          <section key={bucket} id={`courier-${bucket}`} aria-label={SECTION_TITLE[bucket]} className="scroll-mt-4">
            <header className="mb-2 flex items-center gap-2 px-1">
              <span aria-hidden className={cn("size-2 rounded-full", STATUS_META[bucket].dot)} />
              <h3 className="text-[12.5px] font-semibold text-ink max-sm:text-[14px]">{SECTION_TITLE[bucket]}</h3>
              <span className="rounded-full bg-white px-1.5 text-[11px] font-medium tabular-nums text-ink-3 ring-1 ring-slate-900/[0.06]">{items.length}</span>
              {bucket === "tracking_issue" ? <span className="text-[11.5px] text-ink-4">· lookup errors, rejected AWBs and delivery exceptions</span> : null}
              {delivered ? (
                <button type="button" onClick={() => setDeliveredOpen((o) => !o)} aria-expanded={!collapsed}
                  className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 max-sm:h-9 max-sm:text-[13px] text-[12px] font-medium text-ink-3 hover:bg-white hover:text-ink">
                  {collapsed ? "Show history" : "Hide"}<ChevronDown className={cn("size-3.5 transition-transform", !collapsed && "rotate-180")} />
                </button>
              ) : null}
            </header>
            {collapsed ? (
              <button type="button" onClick={() => setDeliveredOpen(true)}
                className="flex w-full items-center gap-2 rounded-xl bg-white/70 px-4 py-2.5 text-left text-[12.5px] text-ink-3 ring-1 ring-slate-900/[0.05] hover:bg-white">
                <span className="truncate">{items.slice(0, 3).map((s) => primaryDocument(s).first?.document_name ?? s.tracking_number).join(" · ")}{items.length > 3 ? ` · +${items.length - 3} more` : ""}</span>
                <span className="ml-auto shrink-0 tabular-nums text-ink-4">last {formatDateIN(items[0].delivered_at ?? lastUpdate(items[0]).at)}</span>
              </button>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {items.map((s) => (
                  <ShipmentCard key={s.id} shipment={s} live={live} refreshing={busy.has(s.id)} onOpen={() => setOpenId(s.id)} onRefresh={() => void refreshOne(s.id)} />
                ))}
              </div>
            )}
          </section>
        );
      })}

      <TrackingDetailModal shipment={opened} open={Boolean(opened)} onClose={() => setOpenId(null)} onUpdated={accept}
        liveProviders={courier.liveProviders} studentName={data.student.full_name} dmsFiles={data.dmsFiles} />
      <AddTrackingModal open={adding} onClose={() => setAdding(false)} studentId={studentId} documents={courier.trackableDocuments}
        liveProviders={courier.liveProviders} onCreated={accept} />
    </div>
  );
}

function Banner({ tone, icon, children }: { tone: "slate" | "rose"; icon: ReactNode; children: ReactNode }) {
  return (
    <div role="note" className={cn("flex items-start gap-2.5 rounded-xl px-4 py-2.5 text-[12.5px] leading-5 ring-1 [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0",
      tone === "rose" ? "bg-rose-50 text-rose-800 ring-rose-200" : "bg-white text-ink-3 ring-slate-900/[0.06] [&>svg]:text-ink-4")}>
      {icon}<p className="min-w-0">{children}</p>
    </div>
  );
}

function ShipmentCard({ shipment: s, live, refreshing, onOpen, onRefresh }: {
  shipment: CourierShipmentWithDetails; live: boolean; refreshing: boolean; onOpen: () => void; onRefresh: () => void;
}) {
  const { first, more } = primaryDocument(s);
  const cooldown = useCooldown(s.last_sync_attempt_at, courierRefreshCooldownSeconds(s));
  const update = lastUpdate(s);
  const r = courierRoute(s);
  const category = first ? (first.is_custom ? "Custom" : categoryLabel(first.document_category)) : null;
  const canRefresh = live && !s.polling_stopped && !cooldown && !refreshing;
  const route = r.origin || r.destination;
  const routeTitle = `${r.origin ?? "Origin not set"}${r.originFromCourier ? " (per courier scans)" : ""} → ${r.destination ?? "Destination not set"}${r.destinationFromCourier ? " (per courier scans)" : ""}`;

  return (
    <article className="group relative flex min-w-0 flex-col gap-2.5 rounded-xl bg-white p-3.5 max-sm:rounded-2xl max-sm:p-4 max-sm:shadow-card max-sm:ring-transparent shadow-[0_1px_2px_rgba(15,23,42,0.04)] ring-1 ring-slate-900/[0.06] transition-[box-shadow,transform] hover:-translate-y-px hover:shadow-[0_6px_20px_-8px_rgba(15,23,42,0.18)] hover:ring-slate-900/[0.1]">
      {/* Whole-card click target; the controls inside sit above it (z-10). */}
      <button type="button" onClick={onOpen} aria-label={`Open tracking for ${first?.document_name ?? "parcel"} · ${s.courier_name} ${s.tracking_number}`}
        className="absolute inset-0 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-accent" />

      <div className="flex min-w-0 items-start gap-2.5">
        <span className="max-sm:hidden mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-slate-50 text-ink-3 ring-1 ring-slate-900/[0.05] [&_svg]:size-4"><FileText /></span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="min-w-0 truncate text-[13.5px] font-semibold text-ink max-sm:text-[15px]" title={s.documents.map((d) => d.document_name).join(", ")}>{first?.document_name ?? "Parcel"}</p>
            {more ? <span className="shrink-0 rounded-full bg-slate-100 px-1.5 text-[10.5px] font-semibold leading-4 text-ink-3" title={s.documents.slice(1).map((d) => d.document_name).join(", ")}>+{more} more</span> : null}
          </div>
          {category ? <p className="mt-0.5 truncate text-[11.5px] text-ink-3">{category}{first?.stage_name ? ` · ${first.stage_name}` : ""}</p> : null}
        </div>
        <StatusPill status={s.status_bucket} manual={s.status_source === "manual"} size="xs" className="mt-0.5" />
      </div>

      <div className="flex min-w-0 items-center gap-2 max-sm:-my-1.5">
        <CourierBadge slug={s.courier_slug} name={s.courier_name} compact className="max-w-[12.5rem]" />
        <span className="relative z-10 min-w-0"><CopyableChip value={s.tracking_number} label="AWB" maxWidth="11rem" className="h-[22px] text-[11.5px] tabular-nums max-sm:h-9 max-sm:border-0 max-sm:bg-transparent max-sm:px-0 max-sm:text-[13px]" /></span>
        <TrackLink slug={s.courier_slug} courierName={s.courier_name} trackingNumber={s.tracking_number} className="relative z-10 max-sm:-mr-2 max-sm:ml-auto max-sm:size-9" />
      </div>

      <div className="flex min-w-0 items-center gap-3 text-[12px] text-ink-3 max-sm:text-[12.5px]">
        {route ? (
          <span className="inline-flex min-w-0 items-center gap-1">
            <MapPin className="size-3.5 shrink-0 text-ink-4" />
            <span className="flex min-w-0 items-center gap-1" title={routeTitle}>
              <span className="truncate">{r.origin ?? "—"}</span><ArrowRight aria-label="to" className="size-3 shrink-0 text-ink-4" /><span className="truncate">{r.destination ?? "—"}</span>
            </span>
          </span>
        ) : null}
        {s.dispatch_date ? (
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums"><CalendarDays className="size-3.5 text-ink-4" />{formatDateIN(s.dispatch_date)}</span>
        ) : null}
      </div>

      <ProgressTrack shipment={s} />

      <footer className="flex min-w-0 items-center gap-3 max-sm:flex-wrap max-sm:gap-y-0.5 border-t border-slate-100 pt-2 text-[11.5px] max-sm:pt-2.5 max-sm:text-[12.5px]">
        {s.last_sync_error ? (
          <span className="inline-flex min-w-0 items-center gap-1 text-rose-600" title={s.last_sync_error}>
            <TriangleAlert className="size-3.5 shrink-0" /><span className="truncate">{s.last_sync_error}</span>
          </span>
        ) : (
          <span className="inline-flex min-w-0 items-center gap-1 text-ink-3" title={istStamp(update.at)}>
            <Clock className="size-3.5 shrink-0 text-ink-4" />
            <span className="truncate tabular-nums">{update.kind === "scan" ? "Updated" : update.kind === "checked" ? "Checked"
              : update.kind === "awaiting" ? "Waiting for first scan · checked" : "Logged"} {istStamp(update.at)}</span>
          </span>
        )}
        {s.delivered_at ? (
          <span className="shrink-0 tabular-nums text-emerald-700">Delivered {formatDateIN(s.delivered_at)}</span>
        ) : s.expected_delivery_date ? (
          <span className="shrink-0 tabular-nums text-ink-2">ETA {formatDateIN(s.expected_delivery_date)}</span>
        ) : null}
        {live && !s.polling_stopped ? (
          <button type="button" onClick={(e) => { e.stopPropagation(); onRefresh(); }} disabled={!canRefresh}
            title={cooldown ? `Refreshed recently — try again in ${cooldown}s` : "Refresh tracking"} aria-label="Refresh tracking"
            className="relative z-10 ml-auto grid size-6 max-sm:-my-1.5 max-sm:-mr-2 max-sm:size-9 shrink-0 place-items-center rounded-md text-ink-4 transition-colors hover:bg-subtle hover:text-accent disabled:opacity-50 disabled:hover:bg-transparent">
            {refreshing ? <LoaderCircle className="size-3.5 animate-spin" /> : cooldown ? <span className="text-[10px] font-semibold tabular-nums">{cooldown}</span> : <RefreshCw className="size-3.5" />}
          </button>
        ) : null}
      </footer>
    </article>
  );
}

function EmptyState({ documents, onAdd, disabled }: { documents: string[]; onAdd: () => void; disabled: boolean }) {
  const shown = documents.slice(0, 10);
  return (
    <BentoCard className="grid gap-5 p-4 sm:p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] md:items-center">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-slate-100 text-ink-3 [&_svg]:size-5"><PackageSearch /></span>
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold text-ink">No parcels tracked yet</h3>
          <p className="mt-0.5 text-[12.5px] leading-5 text-ink-3">Log a courier when originals, apostilles or visa documents leave the office — one parcel can carry several documents.</p>
          <Button size="sm" className="mt-3" onClick={onAdd} disabled={disabled}><Plus /> Add First Tracking</Button>
        </div>
      </div>
      <div className="min-w-0 rounded-xl bg-canvas/70 p-3.5 ring-1 ring-slate-900/[0.04]">
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4">
          {documents.length ? `Physical documents detected · ${documents.length}` : "Physical documents"}
        </p>
        {documents.length ? (
          <ul className="flex flex-wrap gap-1.5">
            {shown.map((name, i) => (
              <li key={`${name}-${i}`} className="inline-flex h-6 max-w-full items-center gap-1 rounded-md bg-white px-2 text-[12px] text-ink-2 ring-1 ring-slate-900/[0.06]">
                <FileText className="size-3 shrink-0 text-ink-4" /><span className="truncate">{name}</span>
              </li>
            ))}
            {documents.length > shown.length ? <li className="inline-flex h-6 items-center px-1.5 text-[12px] text-ink-3">+{documents.length - shown.length} more</li> : null}
          </ul>
        ) : (
          <p className="text-[12.5px] text-ink-3">None in this student&apos;s checklist yet — custom documents can still be added.</p>
        )}
      </div>
    </BentoCard>
  );
}
