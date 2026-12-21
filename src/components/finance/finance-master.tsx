"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { useRevealActiveTab } from "@/hooks/use-reveal-active-tab";
import Link from "next/link";
import { ArrowUpRight, ChevronLeft, ChevronRight, FileSpreadsheet, LoaderCircle, RotateCcw } from "lucide-react";
import { FilterField, FilterPopover, FilterSelect, ToolbarSearch } from "./filter-popover";
import { toast } from "sonner";
import { methodLabel } from "@/components/cockpit/context";
import { buttonClasses } from "@/components/ui/button";
import { formatCurrency } from "@/components/ui/currency-display";
import { Select } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { StatusBadge } from "@/components/ui/status-badge";
import { PAYMENT_CHANNELS } from "@/lib/dms";
import { studentPaymentsHref } from "@/lib/finance";
import { downloadXlsx, exportFileName, type XlsxColumn, type XlsxSheet, type XlsxValue } from "@/lib/finance-master-export";
import {
  CELL_STATUS_LABELS, COURSE_CATEGORIES, MASTER_LABELS, SHEET1_CATEGORIES, SHEET2_CATEGORIES, SHORT_LABELS, STATUS_LABELS, TXN_STATUS_LABELS,
  allSeparateTransactions, blockView, categoryTotals, consolidatedView, loggedPayments, rowStatus, sheetRows, sumMoney,
  transactionTotals,
  type BlockView, type CellStatus, type FinanceMasterData, type MasterCategory, type MasterPayment, type MasterStatus, type MasterStudent,
  type MasterTransaction, type TxnStatus,
} from "@/lib/finance-master-model";
import { cn, formatDateIN, formatDateTimeIN, includesQuery } from "@/lib/utils";
import { useCrmRealtime } from "@/hooks/use-crm-realtime";
import { FINANCE_TABLES } from "@/lib/realtime-sync";

// Finance (/finance) has two halves. Rows are ordered by student registration, oldest first (created_at ASC).
// The toolbar is just the two sheet tabs, one Filter popover and Export; no status counters and no on-screen totals row
// (the Excel export still carries its SUM total row).
//  - Main sheets (Admission Fee & First Instalment · Second Instalment Consolidated): every relevant student — Paid,
//    Partial, Awaiting and Pending. Amounts are only actual logged records; "Pending" and remaining balances come from
//    v_student_fee_balances (never a fabricated record). N/A only when a fee genuinely does not apply.
//  - Separate Payments: actual separately logged transactions only — never a Pending or placeholder row.

type Sheet = "s1" | "s2";
type SubView = "consolidated" | "separate";
/** Filter scopes: each sheet (and each Second Instalment view) keeps its own filters. */
type Scope = "s1" | "s2c" | "s2s";
type Filters = {
  search: string; country: string; university: string; intake: string;
  /** "" = all; MasterStatus for student sheets, TxnStatus for Separate Payments. */
  status: string; date: string;
  page: number; size: number;
};

const EMPTY: Filters = { search: "", country: "", university: "", intake: "", status: "", date: "", page: 1, size: 25 };
const PAGE_SIZES = [25, 50, 100];
const SHEETS = [
  { value: "s1" as const, label: "Admission Fee & First Instalment", short: "Admission & 1st" },
  { value: "s2" as const, label: "Second Instalment", short: "2nd Instalment" },
];
const SUB_VIEWS: [SubView, string][] = [["consolidated", "Consolidated Sheet"], ["separate", "Separate Payments"]];
const STUDENT_STATUS: [MasterStatus, string][] = [["paid", "Paid"], ["partial", "Partial"], ["pending", "Pending"], ["awaiting", "Awaiting"]];
const TXN_STATUS: [TxnStatus, string][] = [["paid", "Paid"], ["awaiting", "Awaiting"]];

const scopeOf = (sheet: Sheet, sub: SubView): Scope => (sheet === "s1" ? "s1" : sub === "consolidated" ? "s2c" : "s2s");
const activeFilters = (f: Filters) => [f.search.trim(), f.country, f.university, f.intake, f.status, f.date].filter(Boolean).length;
const isFiltered = (f: Filters) => activeFilters(f) > 0;
/** Search / Country / University / Intake (shared by every view). */
const matchesStudent = (f: Filters, s: MasterStudent) => includesQuery(f.search, s.name, s.code)
  && (!f.country || s.country === f.country)
  && (!f.university || s.universityId === f.university)
  && (!f.intake || s.intake === f.intake);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- display helpers
const usd = (n: number) => formatCurrency(n, "USD");
const inr = (n: number) => formatCurrency(n, "INR");
/** Short mode for a column: the staff-entered mode (e.g. "TT"), else the channel, else the method. */
const modeOf = (p: MasterPayment) =>
  p.payment_mode?.trim() || (p.payment_channel ? PAYMENT_CHANNELS[p.payment_channel] : null) || methodLabel(p.payment_method);
/** Full "channel · mode · method", exactly as the Payments tab shows it. */
const howOf = (p: MasterPayment) =>
  [p.payment_channel ? PAYMENT_CHANNELS[p.payment_channel] : null, p.payment_mode, methodLabel(p.payment_method)].filter(Boolean).join(" · ");
const componentsLabel = (cats: MasterCategory[]) => cats.map((c) => MASTER_LABELS[c]).join(" + ");
const view1 = (s: MasterStudent, c: MasterCategory) => blockView(s, [c], modeOf);
const money = (n: number, currency: "USD" | "INR") => formatCurrency(n, currency);

// ---------------------------------------------------------------- table vocabulary
/** Row 1 — group band. Opaque so sticky headers never show rows scrolling underneath. */
const BAND = "h-8 whitespace-nowrap border-b border-slate-200/80 bg-slate-100 px-3 text-left align-middle text-[11px] font-semibold uppercase tracking-wider text-slate-600";
/** Row 2 — sub-column labels. */
const SUB = "sticky top-8 z-20 h-7 whitespace-nowrap border-b border-slate-200 bg-slate-50 px-3 text-left align-middle text-[10.5px] font-medium uppercase tracking-wider text-slate-400";
/** Single-row header (flat tables). */
const HEAD = "sticky top-0 z-20 h-9 whitespace-nowrap border-b border-slate-200 bg-slate-100 px-3 text-left align-middle text-[11px] font-semibold uppercase tracking-wider text-slate-600";
/** Section divider between fee blocks. */
const SEC = "border-l border-slate-200/90";
const CELL = "h-[52px] whitespace-nowrap border-b border-slate-200/70 px-3 py-2.5 align-middle transition-colors group-hover:bg-slate-50/70";
const MONEY = "text-right";
/** Sticky STUDENT column: opaque, with a hairline shadow once the sheet is scrolled sideways. */
const PIN = "sticky left-0 bg-white group-hover:bg-slate-50 group-data-[scrolled=true]/scroll:shadow-[1px_0_0_#e2e8f0,6px_0_10px_-6px_rgba(15,23,42,0.14)]";
const PIN_HEAD = "sticky left-0 top-0 z-30 group-data-[scrolled=true]/scroll:shadow-[1px_0_0_#e2e8f0,6px_0_10px_-6px_rgba(15,23,42,0.14)]";
/** Drawer table. */
const HTH = "h-8 whitespace-nowrap border-b border-slate-200/70 bg-slate-50 px-2.5 text-left align-middle text-[10.5px] font-medium uppercase tracking-wider text-slate-400";
const HTD = "border-b border-slate-200/70 px-2.5 py-2 align-top";

function Dash() {
  return <span aria-label="Not logged" className="text-[12.5px] text-slate-300">—</span>;
}

/** A logged amount: clickable (opens the payment history); amber dot when any record awaits verification. */
function Amount({ value, fmt, strong = true, awaiting = false, count = 0, title, onOpen }: {
  value: number; fmt: (n: number) => string; strong?: boolean; awaiting?: boolean; count?: number; title: string; onOpen: () => void;
}) {
  if (value <= 0) return <Dash />;
  return (
    <button type="button" onClick={onOpen} title={title} className="group/amt inline-flex max-w-full items-center justify-end gap-1.5 whitespace-nowrap">
      {count > 1 ? <span className="text-[10.5px] font-medium tabular-nums text-slate-400">×{count}</span> : null}
      {awaiting ? <span aria-label="Awaiting verification" className="size-1.5 shrink-0 rounded-full bg-amber-500 ring-2 ring-amber-100" /> : null}
      <span className={cn("tabular-nums decoration-accent/40 underline-offset-2 group-hover/amt:text-accent group-hover/amt:underline",
        strong ? "text-[13px] font-semibold text-ink" : "text-[12.5px] font-medium text-slate-600")}>
        {fmt(value)}
      </span>
    </button>
  );
}
function DateText({ day }: { day: string | null | undefined }) {
  return day ? <span className="text-[12.5px] tabular-nums text-slate-600">{formatDateIN(day)}</span> : <Dash />;
}
function PlainText({ text, title }: { text: string | null | undefined; title?: string }) {
  return text ? <span className="block truncate text-[12.5px] text-slate-600" title={title ?? text}>{text}</span> : <Dash />;
}
function StatusText({ status }: { status: MasterStatus | TxnStatus }) {
  const label = ({ ...STATUS_LABELS, ...TXN_STATUS_LABELS } as Record<MasterStatus | TxnStatus, string>)[status];
  return <span className={cn("text-[12px] font-medium", status === "paid" ? "text-emerald-700" : "text-amber-700")}>{label}</span>;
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

/** "TRC Fee · Pending · ₹12,000 remaining" lines for a block's unsettled components (from v_student_fee_balances). */
function remainingLines(view: BlockView) {
  return view.remaining.map((r) => `${MASTER_LABELS[r.category]} · ${CELL_STATUS_LABELS[r.status]}${r.amount > 0 ? ` · ${money(r.amount, r.currency)} remaining` : ""}`);
}

/** Hover text for a block: the logged records it sums, then what is still due. */
function recordsTitle(student: MasterStudent, cats: readonly MasterCategory[], view?: BlockView) {
  const lines = loggedPayments(student, cats).map((p) =>
    `${MASTER_LABELS[p.category]} · ${formatDateIN(p.paid_on)} · ${[p.amount_usd ? usd(p.amount_usd) : null, p.amount_inr ? inr(p.amount_inr) : null].filter(Boolean).join(" + ") || "—"}${p.status === "logged" ? " (awaiting verification)" : ""}`);
  const due = view ? remainingLines(view) : [];
  return [...lines, ...(due.length ? ["Still due:", ...due] : []), "Click for the payment history"].join("\n");
}

/** A block with nothing logged: quiet amber "Pending" (due — opens the panel) or muted N/A · Optional · Waived. */
function StateText({ status, title, onOpen }: { status: CellStatus; title: string; onOpen: () => void }) {
  if (status === "pending") {
    return (
      <button type="button" onClick={onOpen} title={title}
        className="text-[12.5px] font-medium text-amber-600 decoration-amber-400/60 underline-offset-2 hover:text-amber-700 hover:underline">
        Pending
      </button>
    );
  }
  const hint = status === "na" ? "Does not apply to this student" : status === "optional" ? "Optional — no amount set" : "Fee waived";
  return <span className="text-[12px] text-slate-400" title={hint}>{CELL_STATUS_LABELS[status]}</span>;
}

/** Small note under the block amount: logged components (chips) and what is still due, in quiet amber. */
function BlockNote({ view, chips }: { view: BlockView; chips: boolean }) {
  const due = [...view.pending, ...view.partial.filter((c) => view.remaining.some((r) => r.category === c))];
  const parts: ReactNode[] = [];
  if (chips && view.sum) parts.push(<span key="paid">{view.sum.categories.map((c) => SHORT_LABELS[c]).join(" · ")}</span>);
  if (chips && view.pending.length) parts.push(<span key="pending" className="text-amber-600">Pending: {view.pending.map((c) => SHORT_LABELS[c]).join(", ")}</span>);
  else if (!chips && view.status === "partial") parts.push(<span key="partial" className="text-amber-600">Partial</span>);
  if (!parts.length) return null;
  return (
    <span className="block max-w-full truncate text-[10.5px] font-medium leading-none text-slate-400"
      title={[view.sum ? `Logged: ${componentsLabel(view.sum.categories)}` : null, ...(due.length ? remainingLines(view) : [])].filter(Boolean).join("\n")}>
      {parts.flatMap((p, i) => (i ? [<span key={`sep${i}`}> · </span>, p] : [p]))}
    </span>
  );
}

/** [USD ·] INR · Date · Mode cells of one block: actual money, or one quiet state cell when nothing is logged. */
function BlockCells({ s, cats, view, onOpen, chips = false, withUsd = true }: {
  s: MasterStudent; cats: readonly MasterCategory[]; view: BlockView; onOpen: () => void; chips?: boolean; withUsd?: boolean;
}) {
  const sum = view.sum;
  if (!sum) {
    const title = [`${CELL_STATUS_LABELS[view.status]} — nothing logged yet`, ...remainingLines(view), "Click for details"].join("\n");
    return <td colSpan={withUsd ? 4 : 3} className={cn(CELL, SEC)}><StateText status={view.status} title={title} onOpen={onOpen} /></td>;
  }
  const title = recordsTitle(s, cats, view);
  const awaiting = sum.awaiting > 0;
  const note = <BlockNote view={view} chips={chips} />;
  return (
    <>
      {withUsd ? (
        <td className={cn(CELL, SEC, MONEY)}>
          <div className="flex min-w-0 flex-col items-end gap-0.5">
            {sum.usd > 0 ? <Amount value={sum.usd} fmt={usd} awaiting={awaiting} count={sum.count} title={title} onOpen={onOpen} /> : <Dash />}
            {note}
          </div>
        </td>
      ) : null}
      <td className={cn(CELL, MONEY, !withUsd && SEC)}>
        <div className="flex min-w-0 flex-col items-end gap-0.5">
          <Amount value={sum.inr} fmt={inr} strong={!withUsd || sum.usd <= 0} awaiting={awaiting && (!withUsd || sum.usd <= 0)}
            count={withUsd && sum.usd > 0 ? 0 : sum.count} title={title} onOpen={onOpen} />
          {withUsd ? null : note}
        </div>
      </td>
      <td className={CELL}><DateText day={sum.lastPaidOn} /></td>
      <td className={CELL}><PlainText text={sum.mode} title={sum.modes.join(" · ")} /></td>
    </>
  );
}

// ---------------------------------------------------------------- page
type HistoryState = { studentId: string; categories: MasterCategory[]; title: string; open: boolean };

export function FinanceMaster({ data }: { data: FinanceMasterData }) {
  // Real-time: a payment logged / edited / verified / rejected / deleted anywhere re-reads the sheets (filters stay).
  useCrmRealtime({ tables: FINANCE_TABLES });
  const [sheet, setSheet] = useState<Sheet>("s1");
  const [sub, setSub] = useState<SubView>("consolidated");
  const [filters, setFilters] = useState<Record<Scope, Filters>>({ s1: EMPTY, s2c: EMPTY, s2s: EMPTY });
  const [scrolledX, setScrolledX] = useState(false);
  const [history, setHistory] = useState<HistoryState | null>(null);
  const [exporting, setExporting] = useState(false);

  const scope = scopeOf(sheet, sub);
  const f = filters[scope];
  const cats = scope === "s1" ? SHEET1_CATEGORIES : SHEET2_CATEGORIES;
  /** Any filter change returns the active view to page 1; every other view's filters are untouched. */
  const set = (patch: Partial<Filters>) => setFilters((all) => ({ ...all, [scope]: { ...all[scope], page: 1, ...patch } }));
  const reset = () => setFilters((all) => ({ ...all, [scope]: { ...EMPTY, size: all[scope].size } }));

  /** Unfiltered rows per view: main sheets = every student with money logged or a fee due; Separate = actual transfers only. */
  const universe = useMemo(() => ({
    s1: sheetRows(data.students, SHEET1_CATEGORIES),
    s2c: sheetRows(data.students, SHEET2_CATEGORIES),
    s2s: allSeparateTransactions(data.students, modeOf),
  }), [data.students]);

  /** Filter choices come from the rows of the active view (Separate Payments: only students with separate transfers). */
  const options = useMemo(() => {
    const people = scope === "s2s" ? [...new Map(universe.s2s.map((t) => [t.student.id, t.student])).values()] : universe[scope];
    const sorted = (m: Map<string, string>) => [...m].sort((a, b) => a[1].localeCompare(b[1]));
    return {
      countries: [...new Set(people.map((s) => s.country))].sort(),
      universities: (country: string) => sorted(new Map(people.filter((s) => !country || s.country === country).map((s) => [s.universityId, s.university]))),
      intakes: [...new Set(people.map((s) => s.intake).filter((x): x is string => Boolean(x)))].sort(),
    };
  }, [scope, universe]);

  // Sheet 1 / Sheet 2 · Consolidated: one row per relevant student (Paid, Partial, Awaiting, Pending), oldest first.
  const studentRows = useMemo(() => scope === "s2s" ? [] : universe[scope].filter((s) =>
    matchesStudent(f, s) && (!f.date || loggedPayments(s, cats).some((p) => p.paid_on === f.date))
    && (!f.status || rowStatus(s, cats) === f.status),
  ), [scope, universe, f, cats]);

  // Sheet 2 · Separate Payments: one row per actual transfer (bundles grouped; every record once).
  const txnRows = useMemo(() => scope !== "s2s" ? [] : universe.s2s.filter((t) =>
    matchesStudent(f, t.student)
    && (!f.status || t.status === f.status)
    && (!f.date || t.payments.some((p) => p.paid_on === f.date)),
  ), [scope, universe, f]);

  const total = scope === "s2s" ? txnRows.length : studentRows.length;
  const pages = Math.max(1, Math.ceil(total / f.size));
  const page = Math.min(f.page, pages);
  const slice = <T,>(rows: T[]) => rows.slice((page - 1) * f.size, page * f.size);
  const openHistory = (studentId: string, categories: readonly MasterCategory[], title: string) =>
    setHistory({ studentId, categories: [...categories], title, open: true });
  const historyStudent = history ? data.students.find((s) => s.id === history.studentId) ?? null : null;

  const sheetLabel = scope === "s1" ? SHEETS[0].label : scope === "s2c" ? "Second Instalment — Consolidated" : "Second Instalment — Separate Payments";

  const describeFilters = () => {
    const parts: string[] = [];
    if (f.search) parts.push(`Search "${f.search}"`);
    if (f.country) parts.push(`Country: ${f.country}`);
    if (f.university) parts.push(`University: ${options.universities("").find(([id]) => id === f.university)?.[1] ?? f.university}`);
    if (f.intake) parts.push(`Intake: ${f.intake}`);
    if (f.status) parts.push(`Status: ${(scope === "s2s" ? TXN_STATUS : STUDENT_STATUS).find(([v]) => v === f.status)?.[1] ?? f.status}`);
    if (f.date) parts.push(`Payment date: ${formatDateIN(f.date)}`);
    const all = scope === "s2s" ? "All separately logged transactions (no filters)" : "All students — Paid, Partial & Pending (no filters)";
    return `${parts.length ? `Filters — ${parts.join(" · ")}` : all} · Exported ${formatDateTimeIN(new Date())} IST`;
  };

  const exportExcel = async () => {
    setExporting(true);
    try {
      const built = scope === "s1" ? exportSheetOne(studentRows) : scope === "s2c" ? exportConsolidated(studentRows) : exportSeparate(txnRows);
      const xlsx: XlsxSheet = { ...built, title: `Finance — ${sheetLabel}`, subtitle: describeFilters(), totalLabel: "Total" };
      const name = exportFileName(scope === "s1" ? SHEETS[0].label : scope === "s2c" ? "Second Instalment Consolidated" : "Second Instalment Separate Payments");
      await downloadXlsx(xlsx, name);
      toast.success("Excel exported", { description: `${name} · ${plural(total, scope === "s2s" ? "transaction" : "student", scope === "s2s" ? "transactions" : "students")}` });
    } catch (e) {
      toast.error("Export failed", { description: e instanceof Error ? e.message : "The workbook could not be created." });
    } finally {
      setExporting(false);
    }
  };

  const hidden = !total && universe[scope].length > 0 && isFiltered(f);
  const emptyText = scope === "s1" ? "No students with an Admission Fee or First Instalment yet."
    : scope === "s2c" ? "No students with Second Instalment fees yet." : "No separate payments recorded yet.";

  return (
    <div className="space-y-3">
      {/* Toolbar: two sheet tabs · Filter · Export */}
      <div className="flex flex-wrap items-center gap-2 max-sm:gap-3">
        <SheetSwitcher value={sheet} onChange={(v) => { setSheet(v); setScrolledX(false); }} />
        <SegmentedControl className="hidden sm:flex" items={SHEETS} value={sheet} onChange={(v) => { setSheet(v); setScrolledX(false); }} size="sm" ariaLabel="Sheet" />
        <div className="ml-auto flex items-center gap-2 max-sm:w-full">
          <ToolbarSearch value={f.search} onChange={(search) => set({ search })} />
          <FilterPopover active={activeFilters(f)} search={f.search} onSearch={(search) => set({ search })} onClear={reset}
            results={`Show ${plural(total, scope === "s2s" ? "payment" : "student", scope === "s2s" ? "payments" : "students")}`}>
            <div className="grid grid-cols-2 gap-2.5">
              <FilterSelect label="Country" value={f.country} onChange={(country) => set({ country, university: "" })}
                options={options.countries.map((c) => [c, c] as const)} all="All countries" />
              <FilterSelect label="Intake" value={f.intake} onChange={(intake) => set({ intake })}
                options={options.intakes.map((i) => [i, i] as const)} all="All intakes" />
            </div>
            <FilterSelect label="University" value={f.university} onChange={(university) => set({ university })}
              options={options.universities(f.country)} all="All universities" />
            <div className="grid grid-cols-2 gap-2.5">
              <FilterSelect label="Payment status" value={f.status} onChange={(status) => set({ status })}
                options={scope === "s2s" ? TXN_STATUS : STUDENT_STATUS} all="All statuses" />
              <FilterField label="Payment date">
                <IndianDateInput value={f.date} onChange={(date) => set({ date })} aria-label="Payment date" className="w-full" inputClassName="h-11 text-[12.5px] sm:h-8" />
              </FilterField>
            </div>
          </FilterPopover>
          <button type="button" onClick={exportExcel} disabled={exporting || !total}
            title={total ? `Download the ${total} filtered ${scope === "s2s" ? "transactions" : "rows"} as .xlsx` : "Nothing to export"}
            aria-label="Export to Excel" className={cn(buttonClasses("secondary", "xs"), "h-10 justify-center max-sm:w-10 max-sm:px-0 max-sm:[&_svg]:size-[18px] sm:h-8")}>
            {exporting ? <LoaderCircle className="animate-spin" /> : <FileSpreadsheet className="text-emerald-600" />} <span className="max-sm:hidden">Export</span>
          </button>
        </div>
      </div>

      {/* Sheet */}
      {/* Below md the rows are cards on the page itself — no card inside a card. */}
      <section className={cn("overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-card", total && "max-md:overflow-visible max-md:rounded-none max-md:border-0 max-md:bg-transparent max-md:shadow-none")}>
        {sheet === "s2" ? <SubViewBar value={sub} onChange={(v) => { setSub(v); setScrolledX(false); }} /> : null}
        {/* md+: the spreadsheet (its own scroll box, sticky student column) · phones: cards in page flow. */}
        <div
          data-scrolled={scrolledX}
          onScroll={(e) => { const x = e.currentTarget.scrollLeft > 0; if (x !== scrolledX) setScrolledX(x); }}
          className={cn("group/scroll hidden overflow-auto md:block", total && "min-h-[260px]", sheet === "s2" ? "max-h-[calc(100dvh-16.5rem)]" : "max-h-[calc(100dvh-14rem)]")}
        >
          {scope === "s1" ? <SheetOne rows={slice(studentRows)} onOpen={openHistory} />
            : scope === "s2c" ? <SheetConsolidated rows={slice(studentRows)} onOpen={openHistory} />
              : <SheetSeparate rows={slice(txnRows)} onOpen={openHistory} />}
        </div>
        {total ? (
          <div className="md:hidden">
            {scope === "s1" ? <SheetOneCards rows={slice(studentRows)} onOpen={openHistory} />
              : scope === "s2c" ? <ConsolidatedCards rows={slice(studentRows)} onOpen={openHistory} />
                : <SeparateCards rows={slice(txnRows)} onOpen={openHistory} />}
          </div>
        ) : null}
        <div className={cn(!total && "min-h-[260px]")} hidden={Boolean(total)}>
          {!total ? (
            hidden ? (
              <div className="flex flex-col items-center gap-2.5 px-6 py-14 text-center">
                <p className="text-[13px] text-slate-500">No {scope === "s2s" ? "transactions" : "payments"} match these filters.</p>
                <button type="button" onClick={reset} className={cn(buttonClasses("secondary", "xs"), "h-8")}><RotateCcw /> Reset filters</button>
              </div>
            ) : (
              <p className="px-6 py-14 text-center text-[13px] text-slate-500">{emptyText}</p>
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

/** Phones: the two sheet tabs as a full-width swipeable strip (sm+ keeps the SegmentedControl). */
function SheetSwitcher({ value, onChange }: { value: Sheet; onChange: (v: Sheet) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  useRevealActiveTab(strip, value);
  return (
    <div ref={strip} role="tablist" aria-label="Sheet" className="flex w-full items-center gap-0.5 overflow-x-auto overscroll-x-contain rounded-lg bg-slate-100 p-0.5 [scrollbar-width:none] sm:hidden [&::-webkit-scrollbar]:hidden">
      {SHEETS.map((t) => {
        const active = t.value === value;
        return (
          <button key={t.value} type="button" role="tab" aria-selected={active} onClick={() => onChange(t.value)}
            className={cn("h-9 flex-1 shrink-0 whitespace-nowrap rounded-md px-3 text-[13px] font-medium transition-colors",
              active ? "bg-white text-ink shadow-pill" : "text-slate-500")}>
            {t.short}
          </button>
        );
      })}
    </div>
  );
}

/** Sheet 2 secondary switcher: Consolidated Sheet | Separate Payments. */
function SubViewBar({ value, onChange }: { value: SubView; onChange: (v: SubView) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  useRevealActiveTab(strip, value);
  return (
    <div ref={strip} role="tablist" aria-label="Second Instalment view" className="flex items-center gap-1 overflow-x-auto overscroll-x-contain border-b border-slate-200/80 px-2 py-1.5 max-md:mb-3 max-md:gap-5 max-md:border-line max-md:px-0 max-md:py-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {SUB_VIEWS.map(([key, label]) => {
        const active = key === value;
        return (
          <button key={key} type="button" role="tab" aria-selected={active} onClick={() => onChange(key)}
            className={cn("h-9 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-medium transition-colors max-md:h-10 max-md:rounded-none max-md:border-b-2 max-md:px-0 max-md:text-[13px] md:h-7",
              active ? "bg-ink text-white shadow-sm max-md:border-accent max-md:bg-transparent max-md:text-accent max-md:shadow-none" : "text-slate-500 hover:text-ink max-md:border-transparent md:hover:bg-slate-100")}>
            {label}
          </button>
        );
      })}
      <span className="ml-auto hidden pr-1 text-[11.5px] text-slate-400 lg:inline">
        {value === "consolidated"
          ? "Course & Processing · Hostel Fee · Personal Expenses — paid, partial & pending"
          : "Actual separately logged transactions only"}
      </span>
    </div>
  );
}

type OpenHistory = (studentId: string, categories: readonly MasterCategory[], title: string) => void;

// ---------------------------------------------------------------- Sheet 1 · Admission Fee & First Instalment
function SheetOne({ rows, onOpen }: { rows: MasterStudent[]; onOpen: OpenHistory }) {
  if (!rows.length) return null;
  return (
    <table className="w-full min-w-[960px] table-fixed border-separate border-spacing-0">
      <colgroup>
        <col className="w-[22%]" /><col className="w-[13%]" /><col className="w-[9.5%]" /><col className="w-[9.5%]" />
        <col className="w-[12.5%]" /><col className="w-[12.5%]" /><col className="w-[9.5%]" /><col className="w-[11.5%]" />
      </colgroup>
      <thead>
        <tr>
          <th rowSpan={2} className={cn(BAND, PIN_HEAD, "h-15 border-b-slate-200")}>Student</th>
          <th colSpan={3} className={cn(BAND, SEC, "sticky top-0 z-20")}>APF</th>
          <th colSpan={4} className={cn(BAND, SEC, "sticky top-0 z-20")}>1st Instalment</th>
        </tr>
        <tr>
          <th className={cn(SUB, SEC, MONEY)}>Amount</th>
          <th className={SUB}>Date</th>
          <th className={SUB}>Mode</th>
          <th className={cn(SUB, SEC, MONEY)}>USD</th>
          <th className={cn(SUB, MONEY)}>INR</th>
          <th className={SUB}>Date</th>
          <th className={SUB}>Mode</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => {
          const open = (c: MasterCategory) => () => onOpen(s.id, [c], MASTER_LABELS[c]);
          return (
            <tr key={s.id} className="group">
              <td className={cn(CELL, PIN, "z-10")}><StudentCell s={s} /></td>
              <BlockCells s={s} cats={["admission_fee"]} view={view1(s, "admission_fee")} onOpen={open("admission_fee")} withUsd={false} />
              <BlockCells s={s} cats={["first_instalment"]} view={view1(s, "first_instalment")} onOpen={open("first_instalment")} />
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------- Sheet 2A · Second Instalment — Consolidated
const SHEET2_BLOCKS = [
  { key: "course", label: "Course & Processing", cats: COURSE_CATEGORIES, chips: true },
  { key: "hostel", label: "Hostel Fee", cats: ["hostel_fee"] as const, chips: false },
  { key: "personal", label: "Personal Expenses", cats: ["personal_expenses"] as const, chips: false },
] as const;

function SheetConsolidated({ rows, onOpen }: { rows: MasterStudent[]; onOpen: OpenHistory }) {
  if (!rows.length) return null;
  return (
    <table className="w-full min-w-[1410px] table-fixed border-separate border-spacing-0">
      <colgroup>
        <col className="w-[220px]" />
        {SHEET2_BLOCKS.flatMap((b) => [<col key={`${b.key}u`} className={b.chips ? "w-[150px]" : "w-[100px]"} />, <col key={`${b.key}i`} className="w-[110px]" />,
          <col key={`${b.key}d`} className="w-[92px]" />, <col key={`${b.key}m`} className="w-[96px]" />])}
      </colgroup>
      <thead>
        <tr>
          <th rowSpan={2} className={cn(BAND, PIN_HEAD, "h-15 border-b-slate-200")}>Student</th>
          {SHEET2_BLOCKS.map((b) => (
            <th key={b.key} colSpan={4} className={cn(BAND, SEC, "sticky top-0 z-20")}
              title={b.chips ? "Second Course Fee + Documentation Fee + TRC Fee" : undefined}>{b.label}</th>
          ))}
        </tr>
        <tr>
          {SHEET2_BLOCKS.flatMap((b) => [
            <th key={`${b.key}u`} className={cn(SUB, SEC, MONEY)}>USD</th>,
            <th key={`${b.key}i`} className={cn(SUB, MONEY)}>INR</th>,
            <th key={`${b.key}d`} className={SUB}>Date</th>,
            <th key={`${b.key}m`} className={SUB}>Mode</th>,
          ])}
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => {
          const row = consolidatedView(s, modeOf);
          return (
            <tr key={s.id} className="group">
              <td className={cn(CELL, PIN, "z-10")}><StudentCell s={s} /></td>
              {SHEET2_BLOCKS.map((b) => (
                <BlockCells key={b.key} s={s} cats={b.cats} view={row[b.key]} chips={b.chips}
                  onOpen={() => onOpen(s.id, b.cats, b.label)} />
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------- Sheet 2B · Second Instalment — Separate Payments
function SheetSeparate({ rows, onOpen }: { rows: MasterTransaction[]; onOpen: OpenHistory }) {
  if (!rows.length) return null;
  return (
    <table className="w-full min-w-[1180px] table-fixed border-separate border-spacing-0">
      <colgroup>
        <col className="w-[20%]" /><col className="w-[22%]" /><col className="w-[9%]" /><col className="w-[10%]" />
        <col className="w-[9%]" /><col className="w-[10%]" /><col className="w-[12%]" /><col className="w-[8%]" />
      </colgroup>
      <thead>
        <tr>
          <th className={cn(HEAD, PIN_HEAD)}>Student Name</th>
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
          const open = () => onOpen(t.student.id, t.categories, componentsLabel(t.categories));
          const title = `${t.payments.map((p) => `${MASTER_LABELS[p.category]}: ${p.amount_usd ? usd(p.amount_usd) : "—"} · ${p.amount_inr ? inr(p.amount_inr) : "—"}`).join("\n")}\nClick for the payment history`;
          return (
            <tr key={t.key} className="group">
              <td className={cn(CELL, PIN, "z-10")}><StudentCell s={t.student} /></td>
              <td className={CELL}>
                <span className="block truncate text-[12.5px] text-ink-2" title={componentsLabel(t.categories) + (t.bundled && t.categories.length > 1 ? " — one bundled transfer" : "")}>
                  {componentsLabel(t.categories)}
                  {t.bundled && t.categories.length > 1 ? <span className="ml-1.5 text-[11px] text-slate-400">· bundled</span> : null}
                </span>
              </td>
              <td className={cn(CELL, SEC, MONEY)}><Amount value={t.usd} fmt={usd} title={title} onOpen={open} /></td>
              <td className={cn(CELL, MONEY)}><Amount value={t.inr} fmt={inr} strong={t.usd <= 0} title={title} onOpen={open} /></td>
              <td className={CELL}><DateText day={t.paidOn} /></td>
              <td className={CELL}><PlainText text={t.mode} title={t.payments[0] ? howOf(t.payments[0]) : undefined} /></td>
              <td className={CELL}><PlainText text={t.reference} /></td>
              <td className={cn(CELL, SEC)}><StatusText status={t.status} /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------- phones (< md): the same rows as cards
// Same view-models as the desktop cells (blockView / consolidatedView / MasterTransaction): actual logged money only,
// "Pending" / remaining from the fee balance. Tapping an amount opens the same payment history drawer.

const CARD = "rounded-xl border border-line bg-white px-4 pb-1.5 pt-3.5 shadow-card";

function CardHead({ s, status }: { s: MasterStudent; status: MasterStatus | TxnStatus | null }) {
  return (
    <div className="flex min-w-0 items-start gap-2">
      <div className="min-w-0 flex-1">
        <Link href={studentPaymentsHref(s.id)} className="block break-words text-[15px] font-semibold leading-5 tracking-[-0.01em] text-ink hover:text-accent">{s.name}</Link>
        <p className="mt-0.5 text-[12.5px] leading-[18px] tabular-nums text-ink-3">
          {s.code} · {s.universityShort}{s.status === "refunded" ? <span className="text-rose-600"> · Refunded</span> : null}
        </p>
      </div>
      {status ? <span className={cn("inline-flex h-6 shrink-0 items-center rounded-md px-2", status === "paid" ? "bg-emerald-50" : "bg-amber-50")}><StatusText status={status} /></span> : null}
    </div>
  );
}

/** One fee block on a card: label · USD / INR (right-aligned, tabular) · date · mode · what is still due. */
function BlockLine({ label, s, cats, view, onOpen, chips = false, withUsd = true }: {
  label: string; s: MasterStudent; cats: readonly MasterCategory[]; view: BlockView; onOpen: () => void; chips?: boolean; withUsd?: boolean;
}) {
  const sum = view.sum;
  const title = sum ? recordsTitle(s, cats, view) : [`${CELL_STATUS_LABELS[view.status]} — nothing logged yet`, ...remainingLines(view)].join("\n");
  return (
    <div className="flex min-w-0 items-start gap-3 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-ink-2">{label}</p>
        {sum ? <p className="mt-0.5 text-[12.5px] text-ink-3"><DateText day={sum.lastPaidOn} />{sum.mode ? <> · {sum.mode}</> : null}</p> : null}
        {sum ? <div className="mt-0.5"><BlockNote view={view} chips={chips} /></div> : null}
        {view.remaining.filter((r) => r.amount > 0).map((r) => (
          <p key={r.category} className="mt-0.5 text-[12.5px] text-amber-700">
            {cats.length > 1 ? `${SHORT_LABELS[r.category]} · ` : ""}<span className="tabular-nums">{money(r.amount, r.currency)}</span> remaining
          </p>
        ))}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5 text-right [&_button]:-my-1 [&_button]:py-1 [&_.font-semibold]:text-[15px]">
        {sum ? <>
          {withUsd && sum.usd > 0 ? <Amount value={sum.usd} fmt={usd} awaiting={sum.awaiting > 0} count={sum.count} title={title} onOpen={onOpen} /> : null}
          {sum.inr > 0 ? <Amount value={sum.inr} fmt={inr} strong={!withUsd || sum.usd <= 0} awaiting={sum.awaiting > 0 && (!withUsd || sum.usd <= 0)}
            count={withUsd && sum.usd > 0 ? 0 : sum.count} title={title} onOpen={onOpen} /> : null}
          {sum.usd <= 0 && sum.inr <= 0 ? <Dash /> : null}
        </> : <StateText status={view.status} title={title} onOpen={onOpen} />}
      </div>
    </div>
  );
}

function SheetOneCards({ rows, onOpen }: { rows: MasterStudent[]; onOpen: OpenHistory }) {
  return (
    <ul className="space-y-3">
      {rows.map((s) => {
        const open = (c: MasterCategory) => () => onOpen(s.id, [c], MASTER_LABELS[c]);
        return (
          <li key={s.id} className={CARD}>
            <CardHead s={s} status={rowStatus(s, SHEET1_CATEGORIES)} />
            <div className="mt-3 divide-y divide-slate-100 border-t border-slate-100">
              <BlockLine label="APF" s={s} cats={["admission_fee"]} view={view1(s, "admission_fee")} onOpen={open("admission_fee")} withUsd={false} />
              <BlockLine label="1st Instalment" s={s} cats={["first_instalment"]} view={view1(s, "first_instalment")} onOpen={open("first_instalment")} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ConsolidatedCards({ rows, onOpen }: { rows: MasterStudent[]; onOpen: OpenHistory }) {
  return (
    <ul className="space-y-3">
      {rows.map((s) => {
        const row = consolidatedView(s, modeOf);
        return (
          <li key={s.id} className={CARD}>
            <CardHead s={s} status={rowStatus(s, SHEET2_CATEGORIES)} />
            <div className="mt-3 divide-y divide-slate-100 border-t border-slate-100">
              {SHEET2_BLOCKS.map((b) => (
                <BlockLine key={b.key} label={b.label} s={s} cats={b.cats} view={row[b.key]} chips={b.chips} onOpen={() => onOpen(s.id, b.cats, b.label)} />
              ))}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function SeparateCards({ rows, onOpen }: { rows: MasterTransaction[]; onOpen: OpenHistory }) {
  return (
    <ul className="space-y-3">
      {rows.map((t) => {
        const open = () => onOpen(t.student.id, t.categories, componentsLabel(t.categories));
        const title = `${t.payments.map((p) => `${MASTER_LABELS[p.category]}: ${p.amount_usd ? usd(p.amount_usd) : "—"} · ${p.amount_inr ? inr(p.amount_inr) : "—"}`).join("\n")}\nTap for the payment history`;
        return (
          <li key={t.key} className={CARD}>
            <CardHead s={t.student} status={t.status} />
            <div className="mt-3 flex min-w-0 items-start gap-3 border-t border-slate-100 py-3">
              <div className="min-w-0 flex-1 text-[12.5px] text-ink-3">
                <p className="break-words text-[13px] font-medium text-ink-2">{componentsLabel(t.categories)}{t.bundled && t.categories.length > 1 ? <span className="font-normal text-slate-400"> · bundled</span> : null}</p>
                <p className="mt-0.5"><DateText day={t.paidOn} />{t.mode ? <> · {t.mode}</> : null}</p>
                {t.reference ? <p className="figure mt-0.5 break-all">Ref {t.reference}</p> : null}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-0.5 [&_button]:-my-1 [&_button]:py-1 [&_.font-semibold]:text-[15px]">
                {t.usd > 0 ? <Amount value={t.usd} fmt={usd} title={title} onOpen={open} /> : null}
                {t.inr > 0 ? <Amount value={t.inr} fmt={inr} strong={t.usd <= 0} title={title} onOpen={open} /> : null}
                {t.usd <= 0 && t.inr <= 0 ? <Dash /> : null}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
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
/** Main sheets: the row status (Paid / Partial / Pending / Awaiting) right after the student columns. */
const ROW_STATUS_COL: XlsxColumn = { key: "status", header: "Status", kind: "text", width: 11 };
/** Logged money as a number; an unlogged / zero side stays blank, so the SUM row equals the CRM's Filtered Total. */
const amountValue = (n: number | undefined): XlsxValue => (n && n > 0 ? n : null);
const blockCols = (key: string, group: string, { withUsd = true, components = false } = {}): XlsxColumn[] => [
  ...(withUsd ? [{ key: `${key}_usd`, header: "USD", group, kind: "usd" as const, width: 13 }] : []),
  { key: `${key}_inr`, header: withUsd ? "INR" : "Amount", group, kind: "inr", width: 14 },
  { key: `${key}_date`, header: "Date", group, kind: "date", width: 12 },
  { key: `${key}_mode`, header: "Mode", group, kind: "text", width: 16 },
  { key: `${key}_status`, header: "Status", group, kind: "text", width: 11 },
  ...(components ? [
    { key: `${key}_components`, header: "Paid Components", group, kind: "text" as const, width: 36 },
    { key: `${key}_pending`, header: "Pending Components", group, kind: "text" as const, width: 30 },
  ] : []),
];
/** One block's values: money numeric or blank (never a word), "Pending" / "N/A" … only in the text Status column. */
const blockValues = (key: string, view: BlockView, components = false): Record<string, XlsxValue> => ({
  [`${key}_usd`]: amountValue(view.sum?.usd), [`${key}_inr`]: amountValue(view.sum?.inr),
  [`${key}_date`]: view.sum?.lastPaidOn ?? null, [`${key}_mode`]: view.sum?.mode ?? null,
  [`${key}_status`]: CELL_STATUS_LABELS[view.status],
  ...(components ? {
    [`${key}_components`]: view.sum ? componentsLabel(view.sum.categories) : null,
    [`${key}_pending`]: view.pending.length ? componentsLabel(view.pending) : null,
  } : {}),
});
const rowStatusValue = (s: MasterStudent, cats: readonly MasterCategory[]): XlsxValue => {
  const st = rowStatus(s, cats);
  return st ? STATUS_LABELS[st] : null;
};

function exportSheetOne(rows: MasterStudent[]): Built {
  const apf = categoryTotals(rows, ["admission_fee"]);
  const first = categoryTotals(rows, ["first_instalment"]);
  return {
    name: "Admission & 1st Instalment",
    columns: [...STUDENT_COLS, ROW_STATUS_COL, ...blockCols("apf", "APF", { withUsd: false }), ...blockCols("first", "1st Instalment")],
    rows: rows.map((s) => {
      // The APF block has no USD column, so its apf_usd value is simply never written.
      return { ...studentValues(s), status: rowStatusValue(s, SHEET1_CATEGORIES), ...blockValues("apf", view1(s, "admission_fee")), ...blockValues("first", view1(s, "first_instalment")) };
    }),
    totals: { apf_inr: apf.inr, first_usd: first.usd, first_inr: first.inr },
  };
}

function exportConsolidated(rows: MasterStudent[]): Built {
  const totals: Record<string, number> = {};
  for (const b of SHEET2_BLOCKS) { const t = categoryTotals(rows, b.cats); totals[`${b.key}_usd`] = t.usd; totals[`${b.key}_inr`] = t.inr; }
  return {
    name: "Second Instalment",
    columns: [...STUDENT_COLS, ROW_STATUS_COL, ...SHEET2_BLOCKS.flatMap((b) => blockCols(b.key, b.label, { components: b.chips }))],
    rows: rows.map((s) => {
      const row = consolidatedView(s, modeOf);
      const out: Record<string, XlsxValue> = { ...studentValues(s), status: rowStatusValue(s, SHEET2_CATEGORIES) };
      for (const b of SHEET2_BLOCKS) Object.assign(out, blockValues(b.key, row[b.key], b.chips));
      return out;
    }),
    totals,
  };
}

function exportSeparate(rows: MasterTransaction[]): Built {
  const tot = transactionTotals(rows);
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
    rows: rows.map((t) => ({
      name: t.student.name, code: t.student.code, university: t.student.university,
      components: componentsLabel(t.categories), usd: amountValue(t.usd), inr: amountValue(t.inr),
      date: t.paidOn, mode: t.mode, reference: t.reference, status: TXN_STATUS_LABELS[t.status],
    })),
    totals: { usd: tot.usd, inr: tot.inr },
  };
}

// ---------------------------------------------------------------- pagination
function Pager({ total, page, pages, size, onPage, onSize }: {
  total: number; page: number; pages: number; size: number; onPage: (p: number) => void; onSize: (s: number) => void;
}) {
  const from = total ? (page - 1) * size + 1 : 0;
  const to = Math.min(total, page * size);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 px-3 py-2 text-[12px] text-slate-500 max-md:border-0 max-md:px-0 max-md:pt-3 max-md:text-[12.5px]">
      <label className="flex items-center gap-2 max-sm:hidden">
        Rows per page
        <Select aria-label="Rows per page" value={String(size)} onChange={(e) => onSize(Number(e.target.value))} className="h-7 w-[72px] pr-7 text-[12px]">
          {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </label>
      <div className="flex items-center gap-3 max-sm:w-full max-sm:justify-between">
        <span className="tabular-nums">Showing {from}–{to} of {total}</span>
        <div className="flex items-center gap-1">
          <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className={cn(buttonClasses("secondary", "xs"), "h-10 px-3 sm:h-7 sm:px-2")}><ChevronLeft /> Prev</button>
          <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className={cn(buttonClasses("secondary", "xs"), "h-10 px-3 sm:h-7 sm:px-2")}>Next <ChevronRight /></button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- payment history slide-over (actual logged records only)
function PaymentHistory({ open, student, categories, title, onClose }: {
  open: boolean; student: MasterStudent | null; categories: MasterCategory[]; title: string; onClose: () => void;
}) {
  const multi = categories.length > 1;
  const payments = student ? loggedPayments(student, categories)
    .sort((a, b) => a.paid_on.localeCompare(b.paid_on) || a.logged_at.localeCompare(b.logged_at)) : [];
  const status = student ? rowStatus(student, categories) : null;
  // What is still due per component, straight from v_student_fee_balances (no fake transactions).
  const due = student ? blockView(student, categories, modeOf).remaining : [];
  const groupSize = new Map<string, number>();
  for (const p of payments) if (p.group_id) groupSize.set(p.group_id, (groupSize.get(p.group_id) ?? 0) + 1);
  const totUsd = sumMoney(payments.map((p) => p.amount_usd));
  const totInr = sumMoney(payments.map((p) => p.amount_inr));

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
      {student ? (
        <div className="space-y-4">
          <dl className="grid grid-cols-[1fr_1fr_auto] divide-x divide-slate-200/70 rounded-lg border border-slate-200/70 text-[12px] sm:grid-cols-3">
            {[["Logged USD", usd(totUsd)], ["Logged INR", inr(totInr)], ["Records", String(payments.length)]].map(([label, value]) => (
              <div key={label} className="min-w-0 px-3 py-2">
                <dt className="text-[10.5px] font-medium uppercase tracking-wider text-slate-400">{label}</dt>
                <dd className="mt-0.5 truncate text-[13px] font-semibold tabular-nums text-ink">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="flex items-center justify-between">
            <p className="text-[12px] text-slate-500">{plural(payments.length, "payment record", "payment records")}</p>
            {status ? <StatusBadge size="xs" tone={status === "paid" ? "emerald" : "amber"} label={STATUS_LABELS[status]} /> : null}
          </div>
          {due.length ? (
            <div className="rounded-lg border border-amber-200/70 bg-amber-50/40">
              <p className="border-b border-amber-200/60 px-3 py-1.5 text-[10.5px] font-medium uppercase tracking-wider text-amber-700">Still due</p>
              <ul className="divide-y divide-amber-100">
                {due.map((r) => (
                  <li key={r.category} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-3 py-2 text-[12.5px]">
                    <span className="min-w-0 break-words font-medium text-ink-2 sm:truncate">{MASTER_LABELS[r.category]}</span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="text-[11.5px] font-medium text-amber-700">{CELL_STATUS_LABELS[r.status]}</span>
                      <span className="tabular-nums font-semibold text-ink">{r.amount > 0 ? `${money(r.amount, r.currency)} remaining` : "Amount not set"}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {payments.length ? (
            <>
            {/* Phones: one card per logged record (same fields as the table). */}
            <ul className="space-y-2 sm:hidden">
              {payments.map((p, i) => (
                <li key={p.id} className="rounded-lg border border-slate-200/70 px-3 py-2.5 text-[12.5px]">
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-ink-2">{multi ? MASTER_LABELS[p.category] : <span className="tabular-nums text-slate-500">#{i + 1}</span>}</p>
                      <p className="mt-0.5 tabular-nums text-[11.5px] text-slate-500">{formatDateIN(p.paid_on)} · {howOf(p)}</p>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      {p.amount_usd ? <p className="font-semibold text-ink">{usd(p.amount_usd)}</p> : null}
                      {p.amount_inr ? <p className={p.amount_usd ? "text-[12px] text-slate-600" : "font-semibold text-ink"}>{inr(p.amount_inr)}</p> : null}
                      {!p.amount_usd && !p.amount_inr ? <Dash /> : null}
                    </div>
                  </div>
                  {p.group_id && (groupSize.get(p.group_id) ?? 0) > 1 ? <p className="mt-1 text-[11px] text-slate-400">Bundled transfer</p> : null}
                  {p.status === "logged" ? <StatusBadge size="xs" className="mt-1.5" tone="amber" label="Awaiting verification" /> : null}
                  {p.notes ? <p className="mt-1 whitespace-pre-wrap break-words text-[11.5px] text-slate-500">{p.notes}</p> : null}
                  <p className="mt-1 break-all text-[11px] tabular-nums text-slate-400">{p.reference_number ? <>Ref {p.reference_number} · </> : null}{p.payment_ref}</p>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto rounded-lg border border-slate-200/70 sm:block">
              <table className="w-full border-separate border-spacing-0 text-[12.5px]">
                <thead>
                  <tr>{[multi ? "Component" : "#", "USD", "INR", "Date", "Mode", "Reference #"].map((h) => <th key={h} className={cn(HTH, (h === "USD" || h === "INR") && "text-right")}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {payments.map((p, i) => (
                    <tr key={p.id}>
                      <td className={cn(HTD, "tabular-nums text-slate-500")}>
                        {multi ? <span className="font-medium text-ink-2">{MASTER_LABELS[p.category]}</span> : i + 1}
                        {p.group_id && (groupSize.get(p.group_id) ?? 0) > 1
                          ? <span className="mt-0.5 block text-[11px] text-slate-400" title="Recorded together as one bundled transfer">Bundled transfer</span> : null}
                      </td>
                      <td className={cn(HTD, "whitespace-nowrap text-right font-semibold tabular-nums text-ink")}>{p.amount_usd ? usd(p.amount_usd) : <Dash />}</td>
                      <td className={cn(HTD, "whitespace-nowrap text-right tabular-nums text-slate-700")}>{p.amount_inr ? inr(p.amount_inr) : <Dash />}</td>
                      <td className={cn(HTD, "whitespace-nowrap tabular-nums")}>{formatDateIN(p.paid_on)}</td>
                      <td className={cn(HTD, "text-slate-700")}>
                        {howOf(p)}
                        {p.status === "logged" ? <StatusBadge size="xs" className="mt-1" tone="amber" label="Awaiting verification" /> : null}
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
            </>
          ) : (
            <p className="rounded-lg border border-dashed border-slate-200 px-4 py-8 text-center text-[13px] text-slate-500">No payments logged yet for this selection.</p>
          )}
        </div>
      ) : null}
    </SlideOverDrawer>
  );
}
