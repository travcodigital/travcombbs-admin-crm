"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronLeft, ChevronRight, FileSpreadsheet, LoaderCircle, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { methodLabel } from "@/components/cockpit/context";
import { buttonClasses } from "@/components/ui/button";
import { formatCurrency } from "@/components/ui/currency-display";
import { Select } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { SearchInput } from "@/components/ui/search-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { StatusBadge } from "@/components/ui/status-badge";
import { PAYMENT_CHANNELS } from "@/lib/dms";
import { studentPaymentsHref } from "@/lib/finance";
import { downloadXlsx, exportFileName, type XlsxColumn, type XlsxSheet, type XlsxValue } from "@/lib/finance-master-export";
import {
  MASTER_LABELS, SHEET1_CATEGORIES, SHEET2_CATEGORIES, SHEET3_CATEGORIES, STATUS_LABELS, TXN_STATUS_LABELS,
  allTransactions, categoryTotals, consolidate, livePayments, paidTransactionTotals, rowStatus, sumMoney,
  type Consolidated, type FinanceMasterData, type MasterCategory, type MasterCell, type MasterPayment, type MasterStatus,
  type MasterStudent, type MasterTransaction, type TxnStatus,
} from "@/lib/finance-master-model";
import { cn, formatDateIN, formatDateTimeIN, includesQuery } from "@/lib/utils";

type Sheet = "s1" | "s2" | "s3";
type SubView = "consolidated" | "separate";
/** Filter scopes: every sheet (and each Second Instalment view) keeps its own filters. */
type Scope = "s1" | "s2c" | "s2s" | "s3";
type Filters = {
  search: string; country: string; university: string; intake: string;
  /** "" = all; MasterStatus for student sheets, TxnStatus for Separate Payments. */
  status: string; date: string;
  page: number; size: number;
};

const EMPTY: Filters = { search: "", country: "", university: "", intake: "", status: "", date: "", page: 1, size: 25 };
const PAGE_SIZES = [25, 50, 100];
const SHEETS = [
  { value: "s1" as const, label: "Admission Fee & First Instalment" },
  { value: "s2" as const, label: "Second Instalment" },
  { value: "s3" as const, label: "Accommodation" },
];
const SUB_VIEWS: [SubView, string][] = [["consolidated", "Consolidated Sheet"], ["separate", "Separate Payments"]];
const STUDENT_STATUS: [string, string][] = [["paid", "Paid"], ["partial", "Partial"], ["pending", "Pending"]];
const TXN_STATUS: [string, string][] = [["paid", "Paid"], ["awaiting", "Awaiting"], ["pending", "Pending"]];

const scopeOf = (sheet: Sheet, sub: SubView): Scope => (sheet === "s2" ? (sub === "consolidated" ? "s2c" : "s2s") : sheet);
const catsOf = (scope: Scope): readonly MasterCategory[] =>
  scope === "s1" ? SHEET1_CATEGORIES : scope === "s3" ? SHEET3_CATEGORIES : SHEET2_CATEGORIES;
const isFiltered = (f: Filters) => Boolean(f.search || f.country || f.university || f.intake || f.status || f.date);

// ---------------------------------------------------------------- cell helpers (display only; state comes from the DB)
const usd = (n: number) => formatCurrency(n, "USD");
const inr = (n: number) => formatCurrency(n, "INR");
const verifiedCount = (cell: MasterCell) => cell.payments.filter((p) => p.status === "confirmed").length;
const latest = (cell: MasterCell): MasterPayment | null => livePayments(cell).at(-1) ?? null;
/** Short mode for a column: the staff-entered mode (e.g. "TT"), else the channel, else the method. */
const modeOf = (p: MasterPayment) =>
  p.payment_mode?.trim() || (p.payment_channel ? PAYMENT_CHANNELS[p.payment_channel] : null) || methodLabel(p.payment_method);
/** Full "channel · mode · method", exactly as the Payments tab shows it. */
const howOf = (p: MasterPayment) =>
  [p.payment_channel ? PAYMENT_CHANNELS[p.payment_channel] : null, p.payment_mode, methodLabel(p.payment_method)].filter(Boolean).join(" · ");
const money = (cell: MasterCell, n: number | null) => (n === null ? "Not set" : formatCurrency(n, cell.currency));
function statusTitle(cell: MasterCell) {
  return `${STATUS_LABELS[cell.status]} — ${money(cell, cell.received)} received of ${money(cell, cell.expected)}${cell.outstanding > 0 ? ` · ${money(cell, cell.outstanding)} outstanding` : ""}`;
}
/** Hover breakdown for the consolidated figure: one line per applicable component. */
function breakdownTitle(c: Consolidated) {
  return c.cells.map((cell) => `${MASTER_LABELS[cell.category]}: ${cell.notBilled ? "optional, not billed" : `${money(cell, cell.received)} of ${money(cell, cell.expected)}${cell.outstanding > 0 ? ` · ${money(cell, cell.outstanding)} remaining` : " · settled"}`}`).join("\n")
    + "\nClick for the component breakdown and history";
}
const consolidated = (s: MasterStudent) => consolidate(s, SHEET2_CATEGORIES, modeOf);

// ---------------------------------------------------------------- table vocabulary
/** Row 1 — group band. Opaque so sticky headers never show rows scrolling underneath. */
const BAND = "h-8 whitespace-nowrap border-b border-slate-200/80 bg-slate-100 px-3 text-left align-middle text-[11px] font-semibold uppercase tracking-wider text-slate-600";
/** Row 2 — sub-column labels. */
const SUB = "h-7 whitespace-nowrap border-b border-slate-200 bg-slate-50 px-3 text-left align-middle text-[10.5px] font-medium uppercase tracking-wider text-slate-400";
/** Single-row header (flat tables). */
const HEAD = "sticky top-0 z-20 h-9 whitespace-nowrap border-b border-slate-200 bg-slate-100 px-3 text-left align-middle text-[11px] font-semibold uppercase tracking-wider text-slate-600";
/** Section divider between fee blocks. */
const SEC = "border-l border-slate-200/90";
const CELL = "h-[52px] whitespace-nowrap border-b border-slate-200/70 px-3 py-2.5 align-middle transition-colors group-hover:bg-slate-50/70";
const MONEY = "text-right";
/** Drawer table header. */
const HTH = "h-8 whitespace-nowrap border-b border-slate-200/70 bg-slate-50 px-2.5 text-left align-middle text-[10.5px] font-medium uppercase tracking-wider text-slate-400";
const HTD = "border-b border-slate-200/70 px-2.5 py-2 align-top";

function Dot({ status }: { status: MasterStatus }) {
  return <span aria-hidden className={cn("inline-block size-1.5 shrink-0 rounded-full align-middle", status === "paid" ? "bg-emerald-500" : status === "partial" ? "bg-amber-500" : "bg-slate-300")} />;
}
function Dash() {
  return <span className="text-[12.5px] text-slate-300">—</span>;
}

/** Unpaid / excluded / waived / awaiting states; null when there is verified money to show. */
type EmptyKind = "na" | "optional" | "waived" | "pending" | "awaiting";
const EMPTY_LABEL: Record<EmptyKind, string> = { na: "N/A", optional: "Optional", waived: "Waived", pending: "Pending", awaiting: "Awaiting" };
function emptyKind(cell: MasterCell): EmptyKind | null {
  if (!cell.applicable) return "na";
  if (!livePayments(cell).length) return cell.notBilled ? "optional" : cell.status === "paid" ? "waived" : "pending";
  return verifiedCount(cell) ? null : "awaiting";
}
/** The same states for the consolidated Second Instalment figure. */
function consolidatedEmptyKind(c: Consolidated): EmptyKind | null {
  if (!c.cells.length) return "na";
  if (!c.paymentCount) return c.cells.every((x) => x.notBilled) ? "optional" : c.status === "paid" ? "waived" : "pending";
  return c.paymentCount > c.awaiting ? null : "awaiting";
}
/** Quiet text states (no pills) so real amounts carry the row. */
function EmptyText({ kind, onOpen }: { kind: EmptyKind; onOpen: () => void }) {
  if (kind === "na") return <span className="text-[12px] text-slate-300" title="Not applicable for this student's university / layout">N/A</span>;
  if (kind === "optional") return <span className="text-[12px] text-slate-400" title="Optional for this student's layout — no amount set yet">Optional</span>;
  if (kind === "waived") return <span className="text-[12px] font-medium text-slate-400">Waived</span>;
  if (kind === "pending") return <span className="text-[12px] font-medium text-amber-600/80">Pending</span>;
  return (
    <button type="button" onClick={onOpen} title="Logged, awaiting verification in the Finance queue"
      className="text-[12px] font-medium text-amber-700 underline decoration-amber-300 decoration-dotted underline-offset-2 hover:text-amber-800">
      Awaiting
    </button>
  );
}

/** A clickable right-aligned amount: [×n] [amber dot when Partial] amount; opens the payment history. */
function AmountButton({ text, count, partial, title, onOpen }: { text: string | null; count: number; partial: boolean; title: string; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} title={title} className="group/amt inline-flex max-w-full items-center justify-end gap-1.5 whitespace-nowrap">
      {count > 1 ? <span className="text-[10.5px] font-medium tabular-nums text-slate-400">×{count}</span> : null}
      {partial ? <span aria-label="Partial" className="size-1.5 shrink-0 rounded-full bg-amber-500 ring-2 ring-amber-100" /> : null}
      <span className="text-[13px] font-semibold tabular-nums text-ink decoration-accent/40 underline-offset-2 group-hover/amt:text-accent group-hover/amt:underline">
        {text ?? "—"}
      </span>
    </button>
  );
}
function LeadAmount({ cell, text, onOpen }: { cell: MasterCell; text: string | null; onOpen: () => void }) {
  const kind = emptyKind(cell);
  if (kind) return <EmptyText kind={kind} onOpen={onOpen} />;
  const n = livePayments(cell).length;
  return <AmountButton text={text} count={n} partial={cell.status === "partial"} onOpen={onOpen}
    title={`${statusTitle(cell)} · ${n} ${n === 1 ? "payment" : "payments"} — view history`} />;
}
/** Secondary amount (INR beside USD): quiet, aligned, never a status. */
function SideAmount({ empty, value }: { empty: boolean; value: number }) {
  return empty || value <= 0 ? <Dash /> : <span className="text-[12.5px] font-medium tabular-nums text-slate-600">{inr(value)}</span>;
}
function DateText({ day }: { day: string | null | undefined }) {
  return day ? <span className="text-[12.5px] tabular-nums text-slate-600">{formatDateIN(day)}</span> : <Dash />;
}
function ModeText({ p }: { p: MasterPayment | null }) {
  return p ? <span className="block truncate text-[12.5px] text-slate-600" title={howOf(p)}>{modeOf(p)}</span> : <Dash />;
}
function PlainText({ text, title }: { text: string | null; title?: string }) {
  return text ? <span className="block truncate text-[12.5px] text-slate-600" title={title ?? text}>{text}</span> : <Dash />;
}
/** Row status as plain text: Paid green, Partial / Pending / Awaiting amber. */
function StatusText({ status }: { status: MasterStatus | TxnStatus | null }) {
  if (!status) return <span className="text-[12px] text-slate-300" title="No component applies to this student">N/A</span>;
  const label = ({ ...STATUS_LABELS, ...TXN_STATUS_LABELS } as Record<MasterStatus | TxnStatus, string>)[status];
  return (
    <span className={cn("text-[12px] font-medium", status === "paid" ? "text-emerald-700" : status === "partial" || status === "awaiting" ? "text-amber-700" : "text-amber-600/80")}>
      {label}
    </span>
  );
}

function StudentCell({ s }: { s: MasterStudent }) {
  return (
    <div className="min-w-0">
      <Link href={studentPaymentsHref(s.id)} className="block truncate text-[13px] font-semibold leading-5 text-ink hover:text-accent" title={s.name}>{s.name}</Link>
      <p className="truncate text-[11px] leading-4 tabular-nums text-slate-500" title={`${s.code} · ${s.university}`}>
        {s.code} · {s.universityShort}{s.status === "refunded" ? <span className="text-rose-600"> · Refunded</span> : null}
      </p>
    </div>
  );
}

const componentsLabel = (cats: MasterCategory[]) => cats.map((c) => MASTER_LABELS[c]).join(" + ");
const dueLabel = (t: MasterTransaction) =>
  t.due.map((d) => `${MASTER_LABELS[d.category]} ${d.amount === null ? "(amount not set)" : `${formatCurrency(d.amount, d.currency)} due`}`).join(" · ");

// ---------------------------------------------------------------- page
type HistoryState = { studentId: string; categories: MasterCategory[]; title: string; open: boolean };

export function FinanceMaster({ data }: { data: FinanceMasterData }) {
  const [sheet, setSheet] = useState<Sheet>("s1");
  const [sub, setSub] = useState<SubView>("consolidated");
  const [filters, setFilters] = useState<Record<Scope, Filters>>({ s1: EMPTY, s2c: EMPTY, s2s: EMPTY, s3: EMPTY });
  const [scrolledX, setScrolledX] = useState(false);
  const [history, setHistory] = useState<HistoryState | null>(null);
  const [exporting, setExporting] = useState(false);

  const scope = scopeOf(sheet, sub);
  const f = filters[scope];
  const cats = catsOf(scope);
  /** Any filter change returns the active view to page 1; every other view's filters are untouched. */
  const set = (patch: Partial<Filters>) => setFilters((all) => ({ ...all, [scope]: { ...all[scope], page: 1, ...patch } }));
  const reset = () => setFilters((all) => ({ ...all, [scope]: { ...EMPTY, size: all[scope].size } }));

  const options = useMemo(() => {
    const sorted = (m: Map<string, string>) => [...m].sort((a, b) => a[1].localeCompare(b[1]));
    return {
      countries: [...new Set(data.students.map((s) => s.country))].sort(),
      universities: (country: string) =>
        sorted(new Map(data.students.filter((s) => !country || s.country === country).map((s) => [s.universityId, s.university]))),
      intakes: [...new Set(data.students.map((s) => s.intake).filter((x): x is string => Boolean(x)))].sort(),
    };
  }, [data.students]);

  /** Students passing the shared (non-status, non-date) filters. */
  const base = useMemo(() => data.students.filter((s) =>
    includesQuery(f.search, s.name, s.code)
    && (!f.country || s.country === f.country)
    && (!f.university || s.universityId === f.university)
    && (!f.intake || s.intake === f.intake)), [data.students, f.search, f.country, f.university, f.intake]);

  // Student sheets (1, 2 · Consolidated, 3): one row per student.
  const studentRows = useMemo(() => scope === "s2s" ? [] : base.filter((s) => {
    if (f.status && rowStatus(s, cats) !== f.status) return false;
    if (f.date && !cats.some((c) => livePayments(s.cells[c]).some((p) => p.paid_on === f.date))) return false;
    return true;
  }), [scope, base, f.status, f.date, cats]);

  // Sheet 2 · Separate Payments: one row per transaction (bundles grouped; every record once).
  const txnRows = useMemo(() => scope !== "s2s" ? [] : allTransactions(base, SHEET2_CATEGORIES, modeOf).filter((t) => {
    if (f.status && t.status !== f.status) return false;
    if (f.date && !t.payments.some((p) => p.paid_on === f.date)) return false;
    return true;
  }), [scope, base, f.status, f.date]);

  /** Whether any student at all paid separately (decides the unfiltered vs filtered empty state). */
  const anySeparate = useMemo(() => scope === "s2s" && data.students.some((s) => allTransactions([s], SHEET2_CATEGORIES, modeOf).length > 0),
    [scope, data.students]);

  const counts = useMemo(() => {
    if (scope === "s2s") {
      const out = { paid: 0, awaiting: 0, pending: 0 };
      for (const t of txnRows) out[t.status] += 1;
      return [["paid", out.paid, "Paid"], ["partial", out.awaiting, "Awaiting"], ["pending", out.pending, "Pending"]] as const;
    }
    const out = { paid: 0, partial: 0, pending: 0 };
    for (const s of studentRows) { const st = rowStatus(s, cats); if (st) out[st] += 1; }
    return [["paid", out.paid, "Paid"], ["partial", out.partial, "Partial"], ["pending", out.pending, "Pending"]] as const;
  }, [scope, txnRows, studentRows, cats]);

  const total = scope === "s2s" ? txnRows.length : studentRows.length;
  const pages = Math.max(1, Math.ceil(total / f.size));
  const page = Math.min(f.page, pages);
  const slice = <T,>(rows: T[]) => rows.slice((page - 1) * f.size, page * f.size);
  const openHistory = (studentId: string, categories: MasterCategory[], title: string) => setHistory({ studentId, categories, title, open: true });
  const openOne = (id: string, c: MasterCategory) => openHistory(id, [c], MASTER_LABELS[c]);
  const openSecond = (id: string) => openHistory(id, [...SHEET2_CATEGORIES], "Second Instalment");
  const historyStudent = history ? data.students.find((s) => s.id === history.studentId) ?? null : null;

  const sheetLabel = SHEETS.find((s) => s.value === sheet)!.label + (scope === "s2s" ? " — Separate Payments" : "");

  const describeFilters = () => {
    const parts: string[] = [];
    if (f.search) parts.push(`Search "${f.search}"`);
    if (f.country) parts.push(`Country: ${f.country}`);
    if (f.university) parts.push(`University: ${options.universities("").find(([id]) => id === f.university)?.[1] ?? f.university}`);
    if (f.intake) parts.push(`Intake: ${f.intake}`);
    if (f.status) parts.push(`Status: ${(scope === "s2s" ? TXN_STATUS : STUDENT_STATUS).find(([v]) => v === f.status)?.[1] ?? f.status}`);
    if (f.date) parts.push(`Payment date: ${formatDateIN(f.date)}`);
    return `${parts.length ? `Filters — ${parts.join(" · ")}` : "All records (no filters)"} · Exported ${formatDateTimeIN(new Date())} IST`;
  };

  const exportExcel = async () => {
    setExporting(true);
    try {
      const built = scope === "s1" ? exportSheetOne(studentRows)
        : scope === "s2c" ? exportConsolidated(studentRows)
          : scope === "s2s" ? exportSeparate(txnRows)
            : exportAccommodation(studentRows);
      const xlsx: XlsxSheet = { ...built, title: `Finance Master — ${sheetLabel}`, subtitle: describeFilters(), totalLabel: "Total" };
      const name = exportFileName(scope === "s2s" ? "Second Instalment Separate Payments" : SHEETS.find((s) => s.value === sheet)!.label);
      await downloadXlsx(xlsx, name);
      toast.success("Excel exported", { description: `${name} · ${total} ${scope === "s2s" ? "transactions" : "students"}` });
    } catch (e) {
      toast.error("Export failed", { description: e instanceof Error ? e.message : "The workbook could not be created." });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* Header bar */}
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="text-[22px] font-bold leading-tight tracking-[-0.025em] text-ink">Finance Master</h1>
          <SegmentedControl items={SHEETS} value={sheet} onChange={(v) => { setSheet(v); setScrolledX(false); }} size="sm" ariaLabel="Sheet" />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-slate-500">
          <span className="tabular-nums">
            {counts.map(([dot, n, label], i) => (
              <span key={label}>
                {i ? <span className="mx-2 text-slate-300">·</span> : null}
                <Dot status={dot} /> <span className="ml-1 font-semibold text-ink">{n}</span> {label}
              </span>
            ))}
          </span>
          <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[12px] font-medium tabular-nums text-ink-2 shadow-pill">
            Showing {total} {scope === "s2s" ? (total === 1 ? "transaction" : "transactions") : total === 1 ? "student" : "students"}
          </span>
        </div>
      </header>

      {/* Filter toolbar (per sheet / view, one row) */}
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={f.search} onChange={(search) => set({ search })} placeholder="Search name or TRV ID" className="w-52" />
        <ToolbarSelect label="Country" value={f.country} onChange={(country) => set({ country, university: "" })}
          options={options.countries.map((c) => [c, c])} all="All countries" />
        <ToolbarSelect label="University" value={f.university} onChange={(university) => set({ university })}
          options={options.universities(f.country)} all="All universities" className="max-w-[180px]" />
        <ToolbarSelect label="Intake" value={f.intake} onChange={(intake) => set({ intake })}
          options={options.intakes.map((i) => [i, i])} all="All intakes" />
        <ToolbarSelect label="Payment status" value={f.status} onChange={(status) => set({ status })}
          options={scope === "s2s" ? TXN_STATUS : STUDENT_STATUS} all="All statuses" />
        <IndianDateInput value={f.date} onChange={(date) => set({ date })} aria-label="Payment date"
          className="w-[138px]" inputClassName="h-8 text-[12.5px]" />
        <button type="button" onClick={reset} disabled={!isFiltered(f)} className={cn(buttonClasses("ghost", "xs"), "h-8 text-slate-600")}>
          <RotateCcw /> Reset filters
        </button>
        <button type="button" onClick={exportExcel} disabled={exporting || !total}
          title={total ? `Download the ${total} filtered ${scope === "s2s" ? "transactions" : "rows"} as .xlsx` : "Nothing to export"}
          className={cn(buttonClasses("secondary", "xs"), "ml-auto h-8")}>
          {exporting ? <LoaderCircle className="animate-spin" /> : <FileSpreadsheet className="text-emerald-600" />} Export Excel
        </button>
      </div>

      {/* Sheet */}
      <section className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-card">
        {sheet === "s2" ? <SubViewBar value={sub} onChange={(v) => { setSub(v); setScrolledX(false); }} /> : null}
        <div
          data-scrolled={scrolledX}
          onScroll={(e) => { const x = e.currentTarget.scrollLeft > 0; if (x !== scrolledX) setScrolledX(x); }}
          className={cn("group/scroll min-h-[260px] overflow-auto", sheet === "s2" ? "max-h-[calc(100dvh-17.5rem)]" : "max-h-[calc(100dvh-15rem)]")}
        >
          {scope === "s1" ? <SheetOne rows={slice(studentRows)} all={studentRows} onOpen={openOne} />
            : scope === "s2c" ? <SheetConsolidated rows={slice(studentRows)} all={studentRows} onOpen={openSecond} />
              : scope === "s2s" ? <SheetSeparate rows={slice(txnRows)} all={txnRows} onOpen={openSecond} />
                : <SheetAccommodation rows={slice(studentRows)} all={studentRows} onOpen={openOne} />}
          {!total ? (
            scope === "s2s" && !anySeparate ? (
              <p className="px-6 py-14 text-center text-[13px] text-slate-500">No separate payments recorded yet.</p>
            ) : data.students.length && isFiltered(f) ? (
              <div className="flex flex-col items-center gap-2.5 px-6 py-14 text-center">
                <p className="text-[13px] text-slate-500">No {scope === "s2s" ? "transactions" : "students"} match these filters.</p>
                <button type="button" onClick={reset} className={cn(buttonClasses("secondary", "xs"), "h-8")}><RotateCcw /> Reset filters</button>
              </div>
            ) : (
              <p className="px-6 py-14 text-center text-[13px] text-slate-500">No students yet.</p>
            )
          ) : null}
        </div>
        <Pager total={total} page={page} pages={pages} size={f.size}
          onPage={(p) => setFilters((all) => ({ ...all, [scope]: { ...all[scope], page: p } }))}
          onSize={(size) => set({ size })} />
      </section>

      <PaymentHistory
        open={Boolean(history?.open)}
        student={historyStudent}
        categories={history?.categories ?? []}
        title={history?.title ?? ""}
        onClose={() => setHistory((h) => (h ? { ...h, open: false } : h))}
      />
    </div>
  );
}

function ToolbarSelect({ label, value, onChange, options, all, className }: {
  label: string; value: string; onChange: (v: string) => void; options: [string, string][]; all: string; className?: string;
}) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}
      className={cn("h-8 w-auto max-w-[170px] text-[12.5px]", value && "border-accent/40 bg-accent-tint/40 text-ink", className)}>
      <option value="">{all}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </Select>
  );
}

/** Sheet 2 secondary switcher: Consolidated Sheet | Separate Payments. */
function SubViewBar({ value, onChange }: { value: SubView; onChange: (v: SubView) => void }) {
  return (
    <div role="tablist" aria-label="Second Instalment view" className="flex items-center gap-1 border-b border-slate-200/80 px-2 py-1.5">
      {SUB_VIEWS.map(([key, label]) => {
        const active = key === value;
        return (
          <button key={key} type="button" role="tab" aria-selected={active} onClick={() => onChange(key)}
            className={cn("h-7 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-medium transition-colors",
              active ? "bg-ink text-white shadow-sm" : "text-slate-500 hover:bg-slate-100 hover:text-ink")}>
            {label}
          </button>
        );
      })}
      <span className="ml-auto hidden pr-1 text-[11.5px] text-slate-400 lg:inline">
        Second Course Fee + Documentation Fee + TRC Fee
      </span>
    </div>
  );
}

const TF = "sticky bottom-0 z-10 whitespace-nowrap border-t border-slate-200 bg-slate-50 px-3 py-2 align-middle text-[12.5px] font-semibold tabular-nums text-ink";
const TF_LABEL = "text-left text-[10.5px] font-medium uppercase tracking-wider text-slate-400";

// ---------------------------------------------------------------- Sheet 1 · Admission Fee & First Instalment
function SheetOne({ rows, all, onOpen }: { rows: MasterStudent[]; all: MasterStudent[]; onOpen: (id: string, c: MasterCategory) => void }) {
  if (!rows.length) return null;
  const apf = categoryTotals(all, "admission_fee");
  const first = categoryTotals(all, "first_instalment");
  return (
    <table className="w-full min-w-[920px] table-fixed border-separate border-spacing-0">
      <colgroup>
        <col className="w-[22%]" /><col className="w-[13%]" /><col className="w-[9.5%]" /><col className="w-[9.5%]" />
        <col className="w-[12.5%]" /><col className="w-[12.5%]" /><col className="w-[9.5%]" /><col className="w-[11.5%]" />
      </colgroup>
      <thead>
        <tr>
          <th rowSpan={2} className={cn(BAND, "sticky top-0 z-20 h-15 border-b-slate-200")}>Student</th>
          <th colSpan={3} className={cn(BAND, SEC, "sticky top-0 z-20")}>APF</th>
          <th colSpan={4} className={cn(BAND, SEC, "sticky top-0 z-20")}>1st Instalment</th>
        </tr>
        <tr>
          <th className={cn(SUB, SEC, MONEY, "sticky top-8 z-20")}>Amount</th>
          <th className={cn(SUB, "sticky top-8 z-20")}>Date</th>
          <th className={cn(SUB, "sticky top-8 z-20")}>Mode</th>
          <th className={cn(SUB, SEC, MONEY, "sticky top-8 z-20")}>USD</th>
          <th className={cn(SUB, MONEY, "sticky top-8 z-20")}>INR</th>
          <th className={cn(SUB, "sticky top-8 z-20")}>Date</th>
          <th className={cn(SUB, "sticky top-8 z-20")}>Mode</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => {
          const a = s.cells.admission_fee;
          const b = s.cells.first_instalment;
          const la = latest(a);
          const lb = latest(b);
          return (
            <tr key={s.id} className="group">
              <td className={CELL}><StudentCell s={s} /></td>
              <td className={cn(CELL, SEC, MONEY)}><LeadAmount cell={a} text={inr(a.receivedInr)} onOpen={() => onOpen(s.id, "admission_fee")} /></td>
              <td className={CELL}><DateText day={la?.paid_on} /></td>
              <td className={CELL}><ModeText p={la} /></td>
              <td className={cn(CELL, SEC, MONEY)}><LeadAmount cell={b} text={b.receivedUsd > 0 ? usd(b.receivedUsd) : null} onOpen={() => onOpen(s.id, "first_instalment")} /></td>
              <td className={cn(CELL, MONEY)}><SideAmount empty={Boolean(emptyKind(b))} value={b.receivedInr} /></td>
              <td className={CELL}><DateText day={lb?.paid_on} /></td>
              <td className={CELL}><ModeText p={lb} /></td>
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <td className={cn(TF, TF_LABEL)}>Filtered total</td>
          <td className={cn(TF, SEC, MONEY)}>{inr(apf.inr)}</td>
          <td className={TF} colSpan={2} />
          <td className={cn(TF, SEC, MONEY)}>{usd(first.usd)}</td>
          <td className={cn(TF, MONEY)}>{inr(first.inr)}</td>
          <td className={TF} colSpan={2} />
        </tr>
      </tfoot>
    </table>
  );
}

// ---------------------------------------------------------------- Sheet 2A · Second Instalment — Consolidated
function SheetConsolidated({ rows, all, onOpen }: { rows: MasterStudent[]; all: MasterStudent[]; onOpen: (id: string) => void }) {
  if (!rows.length) return null;
  const sums = all.map(consolidated);
  const totUsd = sumMoney(sums.map((c) => c.usd));
  const totInr = sumMoney(sums.map((c) => c.inr));
  return (
    <table className="w-full min-w-[920px] table-fixed border-separate border-spacing-0">
      <colgroup>
        <col className="w-[30%]" /><col className="w-[15%]" /><col className="w-[15%]" /><col className="w-[12%]" /><col className="w-[15%]" /><col className="w-[13%]" />
      </colgroup>
      <thead>
        <tr>
          <th className={HEAD}>Name</th>
          <th className={cn(HEAD, SEC, MONEY)}>Second Instalment</th>
          <th className={cn(HEAD, MONEY)}>INR</th>
          <th className={HEAD}>Date</th>
          <th className={HEAD}>Mode</th>
          <th className={cn(HEAD, SEC)}>Status</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => {
          const c = consolidated(s);
          const kind = consolidatedEmptyKind(c);
          const open = () => onOpen(s.id);
          return (
            <tr key={s.id} className="group">
              <td className={CELL}><StudentCell s={s} /></td>
              <td className={cn(CELL, SEC, MONEY)}>
                {kind ? <EmptyText kind={kind} onOpen={open} />
                  : <AmountButton text={c.usd > 0 ? usd(c.usd) : null} count={c.paymentCount} partial={c.status === "partial"} title={breakdownTitle(c)} onOpen={open} />}
              </td>
              <td className={cn(CELL, MONEY)}><SideAmount empty={Boolean(kind)} value={c.inr} /></td>
              <td className={CELL}><DateText day={c.lastPaidOn} /></td>
              <td className={CELL}><PlainText text={c.modes.length > 1 ? "Multiple" : c.modes[0] ?? null} title={c.modes.join(" · ")} /></td>
              <td className={cn(CELL, SEC)}><StatusText status={c.status} /></td>
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <td className={cn(TF, TF_LABEL)}>Filtered total</td>
          <td className={cn(TF, SEC, MONEY)}>{usd(totUsd)}</td>
          <td className={cn(TF, MONEY)}>{inr(totInr)}</td>
          <td className={TF} colSpan={2} />
          <td className={cn(TF, SEC)} />
        </tr>
      </tfoot>
    </table>
  );
}

// ---------------------------------------------------------------- Sheet 2B · Second Instalment — Separate Payments
function SheetSeparate({ rows, all, onOpen }: { rows: MasterTransaction[]; all: MasterTransaction[]; onOpen: (id: string) => void }) {
  if (!rows.length) return null;
  const tot = paidTransactionTotals(all);
  return (
    <table className="w-full min-w-[1180px] table-fixed border-separate border-spacing-0">
      <colgroup>
        <col className="w-[20%]" /><col className="w-[22%]" /><col className="w-[9%]" /><col className="w-[10%]" />
        <col className="w-[9%]" /><col className="w-[10%]" /><col className="w-[12%]" /><col className="w-[8%]" />
      </colgroup>
      <thead>
        <tr>
          <th className={HEAD}>Student Name</th>
          <th className={HEAD}>Payment Components</th>
          <th className={cn(HEAD, SEC, MONEY)}>USD Amount</th>
          <th className={cn(HEAD, MONEY)}>INR Amount</th>
          <th className={HEAD}>Payment Date</th>
          <th className={HEAD}>Payment Mode</th>
          <th className={HEAD}>Transaction Ref.</th>
          <th className={cn(HEAD, SEC)}>Status</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((t) => {
          const pending = t.status === "pending";
          const open = () => onOpen(t.student.id);
          return (
            <tr key={t.key} className="group">
              <td className={CELL}><StudentCell s={t.student} /></td>
              <td className={CELL}>
                <span className="block truncate text-[12.5px] text-ink-2" title={pending ? dueLabel(t) : componentsLabel(t.categories) + (t.bundled && t.categories.length > 1 ? " — one bundled transfer" : "")}>
                  {componentsLabel(t.categories)}
                  {pending ? <span className="ml-1.5 text-[11.5px] text-slate-400">· not yet paid</span> : null}
                </span>
              </td>
              <td className={cn(CELL, SEC, MONEY)}>
                {pending ? <Dash /> : <AmountButton text={t.usd > 0 ? usd(t.usd) : null} count={0} partial={false} onOpen={open}
                  title={`${t.payments.map((p) => `${MASTER_LABELS[p.category]}: ${p.amount_usd ? usd(p.amount_usd) : "—"} · ${p.amount_inr ? inr(p.amount_inr) : "—"}`).join("\n")}\nClick for the student's Second Instalment history`} />}
              </td>
              <td className={cn(CELL, MONEY)}><SideAmount empty={pending} value={t.inr} /></td>
              <td className={CELL}><DateText day={t.paidOn} /></td>
              <td className={CELL}><PlainText text={t.mode} title={t.payments[0] ? howOf(t.payments[0]) : undefined} /></td>
              <td className={CELL}><PlainText text={t.reference} /></td>
              <td className={cn(CELL, SEC)}>
                {pending ? <button type="button" onClick={open} title={dueLabel(t)}><StatusText status="pending" /></button> : <StatusText status={t.status} />}
              </td>
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <td className={cn(TF, TF_LABEL)} colSpan={2}>Filtered total · paid transactions</td>
          <td className={cn(TF, SEC, MONEY)}>{usd(tot.usd)}</td>
          <td className={cn(TF, MONEY)}>{inr(tot.inr)}</td>
          <td className={TF} colSpan={3} />
          <td className={cn(TF, SEC)} />
        </tr>
      </tfoot>
    </table>
  );
}

// ---------------------------------------------------------------- Sheet 3 · Accommodation
function SheetAccommodation({ rows, all, onOpen }: { rows: MasterStudent[]; all: MasterStudent[]; onOpen: (id: string, c: MasterCategory) => void }) {
  if (!rows.length) return null;
  return (
    <table className="w-full min-w-[1180px] table-fixed border-separate border-spacing-0">
      <colgroup>
        <col className="w-[19%]" />
        {SHEET3_CATEGORIES.flatMap((c) => [<col key={`${c}u`} className="w-[9%]" />, <col key={`${c}i`} className="w-[10%]" />, <col key={`${c}d`} className="w-[9%]" />, <col key={`${c}m`} className="w-[9.5%]" />])}
        <col className="w-[6%]" />
      </colgroup>
      <thead>
        <tr>
          <th rowSpan={2} className={cn(BAND, "sticky top-0 z-20 h-15 border-b-slate-200")}>Student</th>
          {SHEET3_CATEGORIES.map((c) => <th key={c} colSpan={4} className={cn(BAND, SEC, "sticky top-0 z-20")}>{MASTER_LABELS[c]}</th>)}
          <th rowSpan={2} className={cn(BAND, SEC, "sticky top-0 z-20 h-15 border-b-slate-200")}>Status</th>
        </tr>
        <tr>
          {SHEET3_CATEGORIES.flatMap((c) => [
            <th key={`${c}u`} className={cn(SUB, SEC, MONEY, "sticky top-8 z-20")}>USD</th>,
            <th key={`${c}i`} className={cn(SUB, MONEY, "sticky top-8 z-20")}>INR</th>,
            <th key={`${c}d`} className={cn(SUB, "sticky top-8 z-20")}>Date</th>,
            <th key={`${c}m`} className={cn(SUB, "sticky top-8 z-20")}>Mode</th>,
          ])}
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => (
          <tr key={s.id} className="group">
            <td className={CELL}><StudentCell s={s} /></td>
            {SHEET3_CATEGORIES.flatMap((c) => {
              const cell = s.cells[c];
              const last = latest(cell);
              return [
                <td key={`${c}u`} className={cn(CELL, SEC, MONEY)}><LeadAmount cell={cell} text={cell.receivedUsd > 0 ? usd(cell.receivedUsd) : null} onOpen={() => onOpen(s.id, c)} /></td>,
                <td key={`${c}i`} className={cn(CELL, MONEY)}><SideAmount empty={Boolean(emptyKind(cell))} value={cell.receivedInr} /></td>,
                <td key={`${c}d`} className={CELL}><DateText day={last?.paid_on} /></td>,
                <td key={`${c}m`} className={CELL}><ModeText p={last} /></td>,
              ];
            })}
            <td className={cn(CELL, SEC)}><StatusText status={rowStatus(s, SHEET3_CATEGORIES)} /></td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <td className={cn(TF, TF_LABEL)}>Filtered total</td>
          {SHEET3_CATEGORIES.flatMap((c) => { const t = categoryTotals(all, c); return [
            <td key={`${c}u`} className={cn(TF, SEC, MONEY)}>{usd(t.usd)}</td>,
            <td key={`${c}i`} className={cn(TF, MONEY)}>{inr(t.inr)}</td>,
            <td key={`${c}d`} className={TF} colSpan={2} />,
          ]; })}
          <td className={cn(TF, SEC)} />
        </tr>
      </tfoot>
    </table>
  );
}

// ---------------------------------------------------------------- Excel builders (exact filtered rows + displayed totals)
type Built = Pick<XlsxSheet, "name" | "columns" | "rows" | "totals">;
const STUDENT_COLS: XlsxColumn[] = [
  { key: "name", header: "Student Name", kind: "text", width: 28 },
  { key: "code", header: "TRV ID", kind: "text", width: 13 },
  { key: "university", header: "University", kind: "text", width: 30 },
  { key: "country", header: "Country", kind: "text", width: 11 },
  { key: "intake", header: "Intake", kind: "text", width: 14 },
];
const studentValues = (s: MasterStudent) => ({ name: s.name, code: s.code, university: s.university, country: s.country, intake: s.intake });
/** Lead amount: the number when there is verified money, else the state the sheet shows ("Pending", "N/A", …). */
const leadValue = (cell: MasterCell, n: number): XlsxValue => { const k = emptyKind(cell); return k ? EMPTY_LABEL[k] : n > 0 ? n : null; };
const sideValue = (cell: MasterCell, n: number): XlsxValue => (emptyKind(cell) || n <= 0 ? null : n);
const blockCols = (key: string, group: string, withUsd = true): XlsxColumn[] => [
  ...(withUsd ? [{ key: `${key}_usd`, header: "USD", group, kind: "usd" as const, width: 13 }] : []),
  { key: `${key}_inr`, header: withUsd ? "INR" : "Amount", group, kind: "inr", width: 14 },
  { key: `${key}_date`, header: "Date", group, kind: "date", width: 12 },
  { key: `${key}_mode`, header: "Mode", group, kind: "text", width: 16 },
];

function exportSheetOne(rows: MasterStudent[]): Built {
  const apf = categoryTotals(rows, "admission_fee");
  const first = categoryTotals(rows, "first_instalment");
  return {
    name: "Admission & 1st Instalment",
    columns: [...STUDENT_COLS, ...blockCols("apf", "APF", false), ...blockCols("first", "1st Instalment")],
    rows: rows.map((s) => {
      const a = s.cells.admission_fee; const b = s.cells.first_instalment; const la = latest(a); const lb = latest(b);
      return {
        ...studentValues(s),
        apf_inr: leadValue(a, a.receivedInr), apf_date: la?.paid_on ?? null, apf_mode: la ? modeOf(la) : null,
        first_usd: leadValue(b, b.receivedUsd), first_inr: sideValue(b, b.receivedInr), first_date: lb?.paid_on ?? null, first_mode: lb ? modeOf(lb) : null,
      };
    }),
    totals: { apf_inr: apf.inr, first_usd: first.usd, first_inr: first.inr },
  };
}

function exportConsolidated(rows: MasterStudent[]): Built {
  const sums = rows.map(consolidated);
  return {
    name: "Second Instalment",
    columns: [...STUDENT_COLS,
      { key: "usd", header: "Second Instalment (USD)", kind: "usd", width: 22 },
      { key: "inr", header: "INR", kind: "inr", width: 15 },
      { key: "date", header: "Date", kind: "date", width: 12 },
      { key: "mode", header: "Mode", kind: "text", width: 16 },
      { key: "status", header: "Status", kind: "text", width: 11 },
      { key: "breakdown", header: "Component Breakdown (received of applicable)", kind: "text", width: 70 },
    ],
    rows: rows.map((s, i) => {
      const c = sums[i];
      const kind = consolidatedEmptyKind(c);
      return {
        ...studentValues(s),
        usd: kind ? EMPTY_LABEL[kind] : c.usd > 0 ? c.usd : null,
        inr: kind || c.inr <= 0 ? null : c.inr,
        date: c.lastPaidOn,
        mode: c.modes.length > 1 ? "Multiple" : c.modes[0] ?? null,
        status: c.status ? STATUS_LABELS[c.status] : "N/A",
        breakdown: c.cells.map((cell) => `${MASTER_LABELS[cell.category]}: ${cell.notBilled ? "optional" : `${money(cell, cell.received)} of ${money(cell, cell.expected)} (${STATUS_LABELS[cell.status]})`}`).join(" · "),
      };
    }),
    totals: { usd: sumMoney(sums.map((c) => c.usd)), inr: sumMoney(sums.map((c) => c.inr)) },
  };
}

function exportSeparate(rows: MasterTransaction[]): Built {
  const tot = paidTransactionTotals(rows);
  return {
    name: "Separate Payments",
    columns: [
      STUDENT_COLS[0], STUDENT_COLS[1], STUDENT_COLS[2],
      { key: "components", header: "Payment Components", kind: "text", width: 40 },
      { key: "usd", header: "USD Amount", kind: "usd", width: 14 },
      { key: "inr", header: "INR Amount", kind: "inr", width: 15 },
      { key: "date", header: "Payment Date", kind: "date", width: 13 },
      { key: "mode", header: "Payment Mode", kind: "text", width: 16 },
      { key: "reference", header: "Transaction Reference", kind: "text", width: 24 },
      { key: "status", header: "Status", kind: "text", width: 11 },
    ],
    rows: rows.map((t) => {
      const pending = t.status === "pending";
      return {
        name: t.student.name, code: t.student.code, university: t.student.university,
        components: pending ? `${componentsLabel(t.categories)} — ${dueLabel(t)}` : componentsLabel(t.categories),
        // Awaiting transactions keep their amounts visible but, like the sheet, stay out of the paid total.
        usd: pending || t.usd <= 0 ? null : t.usd,
        inr: pending || t.inr <= 0 ? null : t.inr,
        date: t.paidOn, mode: t.mode, reference: t.reference, status: TXN_STATUS_LABELS[t.status],
      };
    }),
    totals: { usd: tot.usd, inr: tot.inr },
  };
}

function exportAccommodation(rows: MasterStudent[]): Built {
  const totals: Record<string, number> = {};
  for (const c of SHEET3_CATEGORIES) { const t = categoryTotals(rows, c); totals[`${c}_usd`] = t.usd; totals[`${c}_inr`] = t.inr; }
  return {
    name: "Accommodation",
    columns: [...STUDENT_COLS, ...SHEET3_CATEGORIES.flatMap((c) => blockCols(c, MASTER_LABELS[c])),
      { key: "status", header: "Status", kind: "text", width: 11 }],
    rows: rows.map((s) => {
      const out: Record<string, XlsxValue> = { ...studentValues(s) };
      for (const c of SHEET3_CATEGORIES) {
        const cell = s.cells[c]; const last = latest(cell);
        out[`${c}_usd`] = leadValue(cell, cell.receivedUsd);
        out[`${c}_inr`] = sideValue(cell, cell.receivedInr);
        out[`${c}_date`] = last?.paid_on ?? null;
        out[`${c}_mode`] = last ? modeOf(last) : null;
      }
      const st = rowStatus(s, SHEET3_CATEGORIES);
      out.status = st ? STATUS_LABELS[st] : "N/A";
      return out;
    }),
    totals,
  };
}

// ---------------------------------------------------------------- pagination
function Pager({ total, page, pages, size, onPage, onSize }: {
  total: number; page: number; pages: number; size: number; onPage: (p: number) => void; onSize: (s: number) => void;
}) {
  const from = total ? (page - 1) * size + 1 : 0;
  const to = Math.min(total, page * size);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 px-3 py-2 text-[12px] text-slate-500">
      <label className="flex items-center gap-2">
        Rows per page
        <Select aria-label="Rows per page" value={String(size)} onChange={(e) => onSize(Number(e.target.value))} className="h-7 w-[72px] pr-7 text-[12px]">
          {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </label>
      <div className="flex items-center gap-3">
        <span className="tabular-nums">Showing {from}–{to} of {total}</span>
        <div className="flex items-center gap-1">
          <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className={cn(buttonClasses("secondary", "xs"), "h-7 px-2")}><ChevronLeft /> Prev</button>
          <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className={cn(buttonClasses("secondary", "xs"), "h-7 px-2")}>Next <ChevronRight /></button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- payment history slide-over
function PaymentHistory({ open, student, categories, title, onClose }: {
  open: boolean; student: MasterStudent | null; categories: MasterCategory[]; title: string; onClose: () => void;
}) {
  const multi = categories.length > 1;
  const cells = student ? categories.map((c) => student.cells[c]) : [];
  const cell = !multi ? cells[0] ?? null : null;
  const status = student ? (multi ? rowStatus(student, categories) : cell?.status ?? null) : null;
  // Every record once, oldest first; rejected ones last.
  const payments = cells.flatMap((c) => c.payments)
    .sort((a, b) => (a.status === "rejected" ? 1 : 0) - (b.status === "rejected" ? 1 : 0) || a.paid_on.localeCompare(b.paid_on) || a.logged_at.localeCompare(b.logged_at));
  const groupSize = new Map<string, number>();
  for (const p of payments) if (p.group_id) groupSize.set(p.group_id, (groupSize.get(p.group_id) ?? 0) + 1);
  const c2 = multi && student ? consolidated(student) : null;

  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      width="form"
      title={title ? `${title} · Payment history` : "Payment history"}
      description={student ? `${student.name} · ${student.code} · ${student.universityShort}` : undefined}
      footer={student ? (
        <Link href={studentPaymentsHref(student.id)} onNavigate={onClose} className={buttonClasses("secondary", "sm")}>
          Open student payments <ArrowUpRight />
        </Link>
      ) : null}
    >
      {student && cells.length ? (
        <div className="space-y-4">
          {cell ? (
            <dl className="grid grid-cols-3 divide-x divide-slate-200/70 rounded-lg border border-slate-200/70 text-[12px]">
              {[
                ["Applicable", money(cell, cell.expected) + (cell.isRevised ? " (revised)" : "")],
                ["Received (verified)", money(cell, cell.received)],
                ["Outstanding", money(cell, cell.outstanding)],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0 px-3 py-2">
                  <dt className="text-[10.5px] font-medium uppercase tracking-wider text-slate-400">{label}</dt>
                  <dd className="mt-0.5 truncate text-[13px] font-semibold tabular-nums text-ink">{value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200/70">
              <table className="w-full border-separate border-spacing-0 text-[12.5px]">
                <thead>
                  <tr>{["Component", "Applicable", "Received", "Outstanding", "Status"].map((h) => <th key={h} className={cn(HTH, h !== "Component" && h !== "Status" && "text-right")}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {cells.map((x) => (
                    <tr key={x.category} className={cn(!x.applicable && "opacity-55")}>
                      <td className={cn(HTD, "font-medium text-ink")}>{MASTER_LABELS[x.category]}{x.isRevised ? <span className="ml-1 text-[11px] font-normal text-slate-400">(revised)</span> : null}</td>
                      <td className={cn(HTD, "whitespace-nowrap text-right tabular-nums")}>{x.applicable ? money(x, x.expected) : "—"}</td>
                      <td className={cn(HTD, "whitespace-nowrap text-right font-semibold tabular-nums text-ink")}>{x.applicable ? money(x, x.received) : "—"}</td>
                      <td className={cn(HTD, "whitespace-nowrap text-right tabular-nums")}>{x.applicable ? money(x, x.outstanding) : "—"}</td>
                      <td className={HTD}>{!x.applicable ? <span className="text-slate-400">N/A</span> : x.notBilled ? <span className="text-slate-400">Optional</span> : <StatusText status={x.status} />}</td>
                    </tr>
                  ))}
                </tbody>
                {c2 ? (
                  <tfoot>
                    <tr>
                      <td className="px-2.5 py-2 text-[10.5px] font-medium uppercase tracking-wider text-slate-400">Received (verified)</td>
                      <td colSpan={3} className="whitespace-nowrap px-2.5 py-2 text-right font-semibold tabular-nums text-ink">
                        {usd(c2.usd)} <span className="font-normal text-slate-400">·</span> {inr(c2.inr)}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
          )}
          <div className="flex items-center justify-between">
            <p className="text-[12px] text-slate-500">{payments.length} {payments.length === 1 ? "payment record" : "payment records"}</p>
            {status ? <StatusBadge size="xs" tone={status === "paid" ? "emerald" : status === "partial" ? "amber" : "slate"} label={STATUS_LABELS[status]} /> : null}
          </div>
          {payments.length ? (
            <div className="overflow-x-auto rounded-lg border border-slate-200/70">
              <table className="w-full border-separate border-spacing-0 text-[12.5px]">
                <thead>
                  <tr>{[multi ? "Component" : "#", "USD", "INR", "Date", "Mode", "Reference #"].map((h) => <th key={h} className={cn(HTH, (h === "USD" || h === "INR") && "text-right")}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {payments.map((p, i) => (
                    <tr key={p.id} className={cn(p.status === "rejected" && "opacity-55")}>
                      <td className={cn(HTD, "tabular-nums text-slate-500")}>
                        {multi ? <span className="font-medium text-ink-2">{MASTER_LABELS[p.category]}</span> : i + 1}
                        {multi && p.group_id && (groupSize.get(p.group_id) ?? 0) > 1
                          ? <span className="mt-0.5 block text-[11px] text-slate-400" title="Recorded together as one bundled transfer">Bundled transfer</span> : null}
                      </td>
                      <td className={cn(HTD, "whitespace-nowrap text-right font-semibold tabular-nums text-ink")}>{p.amount_usd ? usd(p.amount_usd) : <Dash />}</td>
                      <td className={cn(HTD, "whitespace-nowrap text-right tabular-nums text-slate-700")}>{p.amount_inr ? inr(p.amount_inr) : <Dash />}</td>
                      <td className={cn(HTD, "whitespace-nowrap tabular-nums")}>{formatDateIN(p.paid_on)}</td>
                      <td className={cn(HTD, "text-slate-700")}>
                        {howOf(p)}
                        {p.status !== "confirmed" ? (
                          <StatusBadge size="xs" className="mt-1" tone={p.status === "logged" ? "amber" : "rose"} label={p.status === "logged" ? "Awaiting verification" : "Rejected"} />
                        ) : null}
                        {p.notes ? <p className="mt-1 whitespace-pre-wrap break-words text-[11.5px] text-slate-500">{p.notes}</p> : null}
                      </td>
                      <td className={cn(HTD, "tabular-nums text-slate-700")}>
                        <span className="break-all">{p.reference_number || "—"}</span>
                        <span className="mt-0.5 block text-[11px] text-slate-400">{p.payment_ref}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-slate-200 px-4 py-8 text-center text-[13px] text-slate-500">No payments recorded yet.</p>
          )}
        </div>
      ) : null}
    </SlideOverDrawer>
  );
}
