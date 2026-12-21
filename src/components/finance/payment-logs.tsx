"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronLeft, ChevronRight, Download, Eye, FileSpreadsheet, FileText, LoaderCircle, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { methodLabel } from "@/components/cockpit/context";
import { openStoredFile } from "@/components/dms/file-actions";
import { buttonClasses } from "@/components/ui/button";
import { formatCurrency } from "@/components/ui/currency-display";
import { Select } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { StatusBadge } from "@/components/ui/status-badge";
import { PAYMENT_CHANNELS } from "@/lib/dms";
import { studentPaymentsHref } from "@/lib/finance";
import type { PaymentLogsData } from "@/lib/payment-logs";
import { downloadPaymentLogs } from "@/lib/payment-logs-export";
import {
  EMPTY_LOG_FILTERS, LOG_CATEGORY_LABELS, LOG_STATUS_LABELS, activeLogFilters, buildPaymentLogs, filterPaymentLogs, logCategoryLabel,
  logComponentsLabel, logFilterOptions, type LogFilters, type PaymentLog, type RawLogRecord,
} from "@/lib/payment-logs-model";
import { cn, formatDateIN, formatDateTimeIN } from "@/lib/utils";
import { useCrmRealtime } from "@/hooks/use-crm-realtime";
import { FINANCE_TABLES } from "@/lib/realtime-sync";
import { FilterField, FilterPopover, FilterSelect, ToolbarSearch } from "./filter-popover";

// Payment Logs (/finance/logs): every actual logged transaction, newest first — one row per transaction (combined
// payments once), never a synthetic Pending row. Read-only; the student's Payments tab stays the only place to edit.

const PAGE_SIZES = [25, 50, 100];
/** Display mode: the staff-entered mode (e.g. "TT"), else the channel, else the method — as on the Finance sheets. */
const modeOf = (r: RawLogRecord) =>
  r.payment_mode?.trim() || (r.payment_channel ? PAYMENT_CHANNELS[r.payment_channel as keyof typeof PAYMENT_CHANNELS] : null) || methodLabel(r.payment_method);
const usd = (n: number) => formatCurrency(n, "USD");
const inr = (n: number) => formatCurrency(n, "INR");

const HEAD = "sticky top-0 z-20 h-9 whitespace-nowrap border-b border-slate-200 bg-slate-100 px-3 text-left align-middle text-[11px] font-semibold uppercase tracking-wider text-slate-600";
const CELL = "h-12 whitespace-nowrap border-b border-slate-200/70 px-3 py-2 align-middle text-[12.5px] text-slate-600 transition-colors group-hover:bg-slate-50/80";
const PIN = "sticky left-0 z-10 bg-white group-hover:bg-slate-50 group-data-[scrolled=true]/scroll:shadow-[1px_0_0_#e2e8f0,6px_0_10px_-6px_rgba(15,23,42,0.14)]";
const MONEY = "text-right tabular-nums";

function Dash() {
  return <span aria-label="Not set" className="text-slate-300">—</span>;
}

export function PaymentLogs({ data }: { data: PaymentLogsData }) {
  // Real-time: new / edited / verified / deleted transactions appear without a reload (filters and page stay).
  useCrmRealtime({ tables: FINANCE_TABLES });
  const logs = useMemo(() => buildPaymentLogs(data.records, data.students, data.staff, modeOf), [data]);
  const [f, setF] = useState<LogFilters>(EMPTY_LOG_FILTERS);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [scrolledX, setScrolledX] = useState(false);
  const [exporting, setExporting] = useState(false);

  const set = (patch: Partial<LogFilters>) => { setF((x) => ({ ...x, ...patch })); setPage(1); };
  const reset = () => { setF(EMPTY_LOG_FILTERS); setPage(1); };
  const rows = useMemo(() => filterPaymentLogs(logs, f), [logs, f]);
  const options = useMemo(() => logFilterOptions(logs, f.country), [logs, f.country]);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(page, pages);
  const shown = rows.slice((current - 1) * size, current * size);
  const selected = openKey ? logs.find((l) => l.key === openKey) ?? null : null;
  const open = (key: string) => { setOpenKey(key); setDrawerOpen(true); };

  const describe = () => {
    const parts: string[] = [];
    if (f.search) parts.push(`Search "${f.search}"`);
    if (f.country) parts.push(`Country: ${f.country}`);
    if (f.university) parts.push(`University: ${options.universities.find(([id]) => id === f.university)?.[1] ?? f.university}`);
    if (f.category) parts.push(`Category: ${LOG_CATEGORY_LABELS[f.category as keyof typeof LOG_CATEGORY_LABELS] ?? f.category}`);
    if (f.mode) parts.push(`Mode: ${f.mode}`);
    if (f.date) parts.push(`Payment date: ${formatDateIN(f.date)}`);
    return `${parts.length ? `Filters — ${parts.join(" · ")}` : "All logged transactions (no filters)"} · Exported ${formatDateTimeIN(new Date())} IST`;
  };
  const exportExcel = async () => {
    setExporting(true);
    try {
      const name = await downloadPaymentLogs(rows, describe());
      toast.success("Excel exported", { description: `${name} · ${rows.length} transaction${rows.length === 1 ? "" : "s"}` });
    } catch (e) {
      toast.error("Export failed", { description: e instanceof Error ? e.message : "The workbook could not be created." });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 max-sm:gap-3">
        <p className="text-[12.5px] text-slate-500 max-sm:order-last">
          <span className="font-semibold tabular-nums text-ink">{rows.length}</span> of <span className="tabular-nums">{logs.length}</span> transactions
        </p>
        <div className="ml-auto flex items-center gap-2 max-sm:w-full">
          <ToolbarSearch value={f.search} onChange={(search) => set({ search })} />
          <FilterPopover active={activeLogFilters(f)} search={f.search} onSearch={(search) => set({ search })} onClear={reset}
            results={`Show ${rows.length} ${rows.length === 1 ? "payment" : "payments"}`}>
            <FilterSelect label="Country" value={f.country} onChange={(country) => set({ country, university: "" })} options={options.countries} all="All countries" />
            <FilterSelect label="University" value={f.university} onChange={(university) => set({ university })} options={options.universities} all="All universities" />
            <FilterSelect label="Payment category" value={f.category} onChange={(category) => set({ category })} options={options.categories} all="All categories" />
            <div className="grid grid-cols-2 gap-2.5">
              <FilterSelect label="Payment mode" value={f.mode} onChange={(mode) => set({ mode })} options={options.modes} all="All modes" />
              <FilterField label="Payment date">
                <IndianDateInput value={f.date} onChange={(date) => set({ date })} aria-label="Payment date" className="w-full" inputClassName="h-11 text-[12.5px] sm:h-8" />
              </FilterField>
            </div>
          </FilterPopover>
          <button type="button" onClick={exportExcel} disabled={exporting || !rows.length}
            title={rows.length ? `Download the ${rows.length} filtered transactions as .xlsx` : "Nothing to export"}
            aria-label="Export to Excel" className={cn(buttonClasses("secondary", "xs"), "h-10 justify-center max-sm:w-10 max-sm:px-0 max-sm:[&_svg]:size-[18px] sm:h-8")}>
            {exporting ? <LoaderCircle className="animate-spin" /> : <FileSpreadsheet className="text-emerald-600" />} <span className="max-sm:hidden">Export</span>
          </button>
        </div>
      </div>

      <section className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-card">
        <div data-scrolled={scrolledX}
          onScroll={(e) => { const x = e.currentTarget.scrollLeft > 0; if (x !== scrolledX) setScrolledX(x); }}
          className="group/scroll min-h-[260px] md:max-h-[calc(100dvh-14rem)] md:overflow-auto">
          {shown.length ? (<>
            {/* Phones: one tappable card per transaction (opens the same detail drawer). */}
            <ul className="divide-y divide-line-soft md:hidden">
              {shown.map((l) => (
                <li key={l.key}>
                  <div role="button" tabIndex={0} onClick={() => open(l.key)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(l.key); } }}
                    aria-label={`Open payment ${l.components[0]?.paymentRef ?? ""} of ${l.student.name}`}
                    className={cn("block px-4 py-3.5 outline-none transition-colors active:bg-slate-50 focus-visible:bg-accent-tint/40", openKey === l.key && drawerOpen && "bg-blue-50/60")}>
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <Link href={`/students/${l.student.id}`} onClick={(e) => e.stopPropagation()} className="block truncate text-[15px] font-semibold tracking-[-0.01em] text-ink hover:text-accent">{l.student.name}</Link>
                        <p className="mt-0.5 truncate text-[12.5px] tabular-nums text-ink-3">{l.student.code}{l.student.universityShort || l.student.university ? ` · ${l.student.universityShort || l.student.university}` : ""}</p>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        {l.usd > 0 ? <p className="text-[15px] font-semibold text-ink">{usd(l.usd)}</p> : null}
                        {l.inr > 0 ? <p className={l.usd > 0 ? "text-[13px] text-slate-600" : "text-[15px] font-semibold text-ink"}>{inr(l.inr)}</p> : null}
                        {l.usd <= 0 && l.inr <= 0 ? <Dash /> : null}
                      </div>
                    </div>
                    <p className="mt-2 break-words text-[13px] leading-[18px] text-ink-2">{logComponentsLabel(l)}{l.bundled ? <span className="text-slate-400"> · combined</span> : null}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-ink-3">
                      <span className="tabular-nums">{formatDateIN(l.paidOn)}</span><span aria-hidden>·</span><span className="min-w-0 truncate">{l.mode}</span>
                      <span className={cn("ml-auto font-medium", l.status === "verified" ? "text-emerald-700" : "text-amber-700")}>{LOG_STATUS_LABELS[l.status]}</span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <table className="hidden w-full min-w-[1480px] border-separate border-spacing-0 md:table">
              <thead>
                <tr>
                  <th className={cn(HEAD, "left-0 z-30")}>Student Name</th>
                  <th className={HEAD}>TRV ID</th>
                  <th className={HEAD}>Country</th>
                  <th className={HEAD}>University</th>
                  <th className={HEAD}>Payment Category / Component</th>
                  <th className={cn(HEAD, "text-right")}>Amount USD</th>
                  <th className={cn(HEAD, "text-right")}>Amount INR</th>
                  <th className={HEAD}>Payment Date</th>
                  <th className={HEAD}>Payment Mode</th>
                  <th className={HEAD}>Transaction Ref.</th>
                  <th className={HEAD}>Payment Status</th>
                  <th className={HEAD}>Logged By</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((l) => (
                  <tr key={l.key} tabIndex={0} onClick={() => open(l.key)} onKeyDown={(e) => { if (e.key === "Enter") open(l.key); }}
                    aria-label={`Open payment ${l.components[0]?.paymentRef ?? ""} of ${l.student.name}`}
                    className={cn("group cursor-pointer outline-none focus-visible:[&>td]:bg-accent-tint/40", openKey === l.key && drawerOpen && "[&>td]:bg-blue-50/60")}>
                    <td className={cn(CELL, PIN, "max-w-[220px]")}>
                      <Link href={`/students/${l.student.id}`} onClick={(e) => e.stopPropagation()} title={`Open ${l.student.name}'s profile`}
                        className="block truncate text-[13px] font-semibold text-ink underline-offset-2 hover:text-accent hover:underline">{l.student.name}</Link>
                    </td>
                    <td className={cn(CELL, "figure text-[12px]")}>{l.student.code}</td>
                    <td className={CELL}>{l.student.country || <Dash />}</td>
                    <td className={cn(CELL, "max-w-[200px] truncate")} title={l.student.university}>{l.student.universityShort || l.student.university || <Dash />}</td>
                    <td className={cn(CELL, "max-w-[260px] truncate text-ink-2")} title={logComponentsLabel(l)}>
                      {logComponentsLabel(l)}{l.bundled ? <span className="ml-1.5 text-[11px] text-slate-400">· combined</span> : null}
                    </td>
                    <td className={cn(CELL, MONEY, "font-semibold text-ink")}>{l.usd > 0 ? usd(l.usd) : <Dash />}</td>
                    <td className={cn(CELL, MONEY, l.usd > 0 ? "text-slate-600" : "font-semibold text-ink")}>{l.inr > 0 ? inr(l.inr) : <Dash />}</td>
                    <td className={cn(CELL, "tabular-nums")}>{formatDateIN(l.paidOn)}</td>
                    <td className={cn(CELL, "max-w-[140px] truncate")} title={l.mode}>{l.mode}</td>
                    <td className={cn(CELL, "max-w-[180px] truncate tabular-nums")} title={l.reference ?? undefined}>{l.reference ?? <Dash />}</td>
                    <td className={CELL}><span className={cn("text-[12px] font-medium", l.status === "verified" ? "text-emerald-700" : "text-amber-700")}>{LOG_STATUS_LABELS[l.status]}</span></td>
                    <td className={cn(CELL, "max-w-[160px] truncate")} title={l.loggedBy ?? undefined}>{l.loggedBy ?? <Dash />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>) : logs.length ? (
            <div className="flex flex-col items-center gap-2.5 px-6 py-14 text-center">
              <p className="text-[13px] text-slate-500">No transactions match these filters.</p>
              <button type="button" onClick={reset} className={cn(buttonClasses("secondary", "xs"), "h-8")}><RotateCcw /> Clear filters</button>
            </div>
          ) : (
            <p className="px-6 py-14 text-center text-[13px] text-slate-500">No payments have been logged yet.</p>
          )}
        </div>
        <Pager total={rows.length} page={current} pages={pages} size={size} onPage={setPage} onSize={(n) => { setSize(n); setPage(1); }} />
      </section>

      <LogDetail log={selected} open={drawerOpen} onClose={() => setDrawerOpen(false)} />
    </div>
  );
}

function Pager({ total, page, pages, size, onPage, onSize }: {
  total: number; page: number; pages: number; size: number; onPage: (p: number) => void; onSize: (s: number) => void;
}) {
  const from = total ? (page - 1) * size + 1 : 0;
  const to = Math.min(total, page * size);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 px-3 py-2 text-[12px] text-slate-500 max-sm:px-4 max-sm:text-[12.5px]">
      <label className="flex items-center gap-2 max-sm:hidden">
        Rows per page
        <Select aria-label="Rows per page" value={String(size)} onChange={(e) => onSize(Number(e.target.value))} className="h-7 w-[72px] pr-7 text-[12px]">
          {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </label>
      <div className="flex items-center gap-3 max-sm:w-full max-sm:justify-between">
        <span className="tabular-nums">{from}–{to} of {total}</span>
        <span className="tabular-nums text-slate-400 max-sm:hidden">Page {page} / {pages}</span>
        <div className="flex items-center gap-1">
          <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className={cn(buttonClasses("secondary", "xs"), "h-10 px-3 sm:h-7 sm:px-2")}><ChevronLeft /> Prev</button>
          <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className={cn(buttonClasses("secondary", "xs"), "h-10 px-3 sm:h-7 sm:px-2")}>Next <ChevronRight /></button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- transaction detail (actual records only)
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 py-2.5 sm:grid-cols-[132px_minmax(0,1fr)] sm:py-2">
      <dt className="text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-400 max-sm:text-[12.5px] max-sm:font-normal max-sm:normal-case max-sm:leading-5 max-sm:tracking-normal max-sm:text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-[13px] text-ink">{children}</dd>
    </div>
  );
}

function LogDetail({ log, open, onClose }: { log: PaymentLog | null; open: boolean; onClose: () => void }) {
  const receipts = log ? log.components.filter((c) => c.receipt) : [];
  const preview = async (bucket: "student-documents" | "payment-receipts", path: string) => {
    const url = await openStoredFile(bucket, path, false);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  };
  return (
    <SlideOverDrawer open={open} onClose={onClose} width="form"
      title={log ? `${logComponentsLabel(log)} · Payment` : "Payment"}
      description={log ? `${log.student.name} · ${log.student.code}` : undefined}
      footer={log ? (
        <div className="flex flex-wrap gap-2">
          <Link href={`/students/${log.student.id}`} onNavigate={onClose} className={buttonClasses("secondary", "sm")}>Student profile <ArrowUpRight /></Link>
          <Link href={studentPaymentsHref(log.student.id)} onNavigate={onClose} className={buttonClasses("ghost", "sm")}>Payments tab <ArrowUpRight /></Link>
        </div>
      ) : null}>
      {log ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200/70 px-3 py-2.5">
            <div className="tabular-nums">
              <p className="text-[18px] font-bold leading-6 text-ink">
                {[log.usd > 0 ? usd(log.usd) : null, log.inr > 0 ? inr(log.inr) : null].filter(Boolean).join(" + ") || "—"}
              </p>
              <p className="text-[12px] text-slate-500">{formatDateIN(log.paidOn)}{log.paidAt ? ` · ${formatDateTimeIN(log.paidAt)} IST` : ""}</p>
            </div>
            <StatusBadge size="xs" tone={log.status === "verified" ? "emerald" : "amber"} label={LOG_STATUS_LABELS[log.status]} />
          </div>

          <dl className="divide-y divide-slate-100">
            <Row label="Student"><Link href={`/students/${log.student.id}`} onClick={onClose} className="font-medium hover:text-accent hover:underline">{log.student.name}</Link> <span className="figure text-[12px] text-slate-500">{log.student.code}</span></Row>
            <Row label="University">{[log.student.university, log.student.country].filter(Boolean).join(" · ") || "—"}</Row>
            <Row label="Category">{logComponentsLabel(log)}{log.bundled ? <span className="text-slate-500"> — one combined payment</span> : null}</Row>
            <Row label="Payment mode">{[...new Set([log.channel ? PAYMENT_CHANNELS[log.channel] : null, log.paymentMode, methodLabel(log.method)].filter(Boolean))].join(" · ")}</Row>
            <Row label="Reference">{log.reference ?? "—"}</Row>
            {log.exchangeRate ? <Row label="Exchange rate"><span className="tabular-nums">₹{log.exchangeRate} / $1</span></Row> : null}
            <Row label="Payment ID"><span className="figure text-[12px]">{log.components.map((c) => c.paymentRef).join(", ")}</span></Row>
          </dl>

          {log.components.length > 1 ? (
            <div className="overflow-hidden rounded-lg border border-slate-200/70">
              <p className="border-b border-slate-200/70 bg-slate-50 px-3 py-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">Components</p>
              <ul className="divide-y divide-slate-100 text-[12.5px]">
                {log.components.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="min-w-0 truncate font-medium text-ink-2">{logCategoryLabel(c.category)}</span>
                    <span className="shrink-0 tabular-nums text-ink">{[c.usd ? usd(c.usd) : null, c.inr ? inr(c.inr) : null].filter(Boolean).join(" + ") || "—"}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div>
            <p className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">Receipt</p>
            {receipts.length ? (
              <ul className="space-y-1.5">
                {receipts.map((c) => (
                  <li key={c.id} className="flex min-w-0 items-center gap-2 rounded-lg px-3 py-2 ring-1 ring-slate-900/[0.06]">
                    <FileText className="size-4 shrink-0 text-emerald-600" />
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink" title={c.receipt!.name}>{c.receipt!.name}</span>
                    <button type="button" onClick={() => preview(c.receipt!.bucket, c.receipt!.path)} className={cn(buttonClasses("ghost", "xs"), "h-9 sm:h-7")}><Eye /> Preview</button>
                    <button type="button" onClick={() => openStoredFile(c.receipt!.bucket, c.receipt!.path, true, c.receipt!.name === "receipt" ? undefined : c.receipt!.name)}
                      aria-label="Download receipt" className={cn(buttonClasses("ghost", "xs"), "h-9 sm:h-7")}><Download /></button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[12.5px] text-slate-400">No receipt attached.</p>}
          </div>

          {log.components.some((c) => c.notes) ? (
            <div>
              <p className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">Remarks</p>
              {log.components.filter((c) => c.notes).map((c) => <p key={c.id} className="whitespace-pre-wrap break-words text-[12.5px] text-slate-600">{c.notes}</p>)}
            </div>
          ) : null}

          <div>
            <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">Audit</p>
            <dl className="divide-y divide-slate-100">
              <Row label="Logged">{log.loggedBy ?? "—"} · <span className="tabular-nums">{formatDateTimeIN(log.loggedAt)}</span> IST</Row>
              <Row label="Verified">{log.status === "verified"
                ? <>{log.confirmedBy ?? "—"}{log.confirmedAt ? <> · <span className="tabular-nums">{formatDateTimeIN(log.confirmedAt)}</span> IST</> : null}</>
                : <span className="text-amber-700">Awaiting verification</span>}</Row>
            </dl>
          </div>
        </div>
      ) : null}
    </SlideOverDrawer>
  );
}
