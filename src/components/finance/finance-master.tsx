"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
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
import {
  MASTER_LABELS, SHEET1_CATEGORIES, SHEET2_CATEGORIES,
  type FinanceMasterData, type MasterCategory, type MasterCell, type MasterPayment, type MasterStatus, type MasterStudent,
} from "@/lib/finance-master-model";
import { cn, formatDateIN, includesQuery } from "@/lib/utils";

type Sheet = "s1" | "s2";
type StatusFilter = "all" | MasterStatus;
type Filters = {
  search: string; country: string; university: string; intake: string; status: StatusFilter; date: string;
  /** Sheet 2 only: the category pill bar ("" = all five, grouped). A view choice, so Reset keeps it. */
  component: "" | MasterCategory;
  page: number; size: number;
};

const EMPTY: Filters = { search: "", country: "", university: "", intake: "", status: "all", date: "", component: "", page: 1, size: 25 };
const PAGE_SIZES = [25, 50, 100];
const SHEETS = [
  { value: "s1" as const, label: "Admission Fee & First Instalment" },
  { value: "s2" as const, label: "Second Instalment" },
];

// ---------------------------------------------------------------- cell helpers (display only; state comes from the DB)
const usd = (n: number) => formatCurrency(n, "USD");
const inr = (n: number) => formatCurrency(n, "INR");
const live = (cell: MasterCell) => cell.payments.filter((p) => p.status !== "rejected");
const verifiedCount = (cell: MasterCell) => cell.payments.filter((p) => p.status === "confirmed").length;
const latest = (cell: MasterCell): MasterPayment | null => live(cell).at(-1) ?? null;
/** Short mode for a column: the staff-entered mode (e.g. "TT"), else the method. */
const modeOf = (p: MasterPayment) => p.payment_mode?.trim() || methodLabel(p.payment_method);
/** Full "channel · mode · method", exactly as the Payments tab shows it. */
const howOf = (p: MasterPayment) =>
  [p.payment_channel ? PAYMENT_CHANNELS[p.payment_channel] : null, p.payment_mode, methodLabel(p.payment_method)].filter(Boolean).join(" · ");
const money = (cell: MasterCell, n: number | null) => (n === null ? "Not set" : formatCurrency(n, cell.currency));
function statusTitle(cell: MasterCell) {
  const label = cell.status === "paid" ? "Paid" : cell.status === "partial" ? "Partial" : "Pending";
  return `${label} — ${money(cell, cell.received)} received of ${money(cell, cell.expected)}${cell.outstanding > 0 ? ` · ${money(cell, cell.outstanding)} outstanding` : ""}`;
}

/** Row status over the components in scope: Paid = every applicable one paid; Partial = any money; else Pending. */
function rowStatus(student: MasterStudent, cats: readonly MasterCategory[]): MasterStatus | null {
  const cells = cats.map((c) => student.cells[c]).filter((c) => c.applicable && !c.notBilled);
  if (!cells.length) return null;
  if (cells.every((c) => c.status === "paid")) return "paid";
  return cells.some((c) => c.status !== "pending" || c.received > 0) ? "partial" : "pending";
}

const sheetCats = (sheet: Sheet, f: Filters): readonly MasterCategory[] =>
  sheet === "s1" ? SHEET1_CATEGORIES : f.component ? [f.component] : SHEET2_CATEGORIES;

const isFiltered = (f: Filters) => Boolean(f.search || f.country || f.university || f.intake || f.status !== "all" || f.date);

// ---------------------------------------------------------------- table vocabulary
/** Row 1 — group band. Opaque so sticky headers never show rows scrolling underneath. */
const BAND = "h-8 whitespace-nowrap border-b border-slate-200/80 bg-slate-100 px-3 text-left align-middle text-[11px] font-semibold uppercase tracking-wider text-slate-600";
/** Row 2 — sub-column labels. */
const SUB = "h-7 whitespace-nowrap border-b border-slate-200 bg-slate-50 px-3 text-left align-middle text-[10.5px] font-medium uppercase tracking-wider text-slate-400";
/** Section divider between fee blocks. */
const SEC = "border-l border-slate-200/90";
const CELL = "h-[52px] whitespace-nowrap border-b border-slate-200/70 px-3 py-2.5 align-middle transition-colors group-hover:bg-slate-50/70";
const MONEY = "text-right";
/** Drawer table header. */
const HTH = "h-8 whitespace-nowrap border-b border-slate-200/70 bg-slate-50 px-2.5 text-left align-middle text-[10.5px] font-medium uppercase tracking-wider text-slate-400";

function Dot({ status }: { status: MasterStatus }) {
  return <span aria-hidden className={cn("inline-block size-1.5 shrink-0 rounded-full align-middle", status === "paid" ? "bg-emerald-500" : status === "partial" ? "bg-amber-500" : "bg-slate-300")} />;
}
function Dash() {
  return <span className="text-[12.5px] text-slate-300">—</span>;
}

/** Unpaid / excluded / waived / awaiting states; null when there is verified money to show. */
type EmptyKind = "na" | "optional" | "waived" | "pending" | "awaiting";
function emptyKind(cell: MasterCell): EmptyKind | null {
  if (!cell.applicable) return "na";
  if (!live(cell).length) return cell.notBilled ? "optional" : cell.status === "paid" ? "waived" : "pending";
  return verifiedCount(cell) ? null : "awaiting";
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

/**
 * The lead amount of a fee block, on one line: [×n] [amber dot when Partial] amount. Right-aligned so figures line up; clicking
 * opens the payment history.
 */
function LeadAmount({ cell, text, onOpen }: { cell: MasterCell; text: string | null; onOpen: () => void }) {
  const kind = emptyKind(cell);
  if (kind) return <EmptyText kind={kind} onOpen={onOpen} />;
  const n = live(cell).length;
  const partial = cell.status === "partial";
  return (
    <button type="button" onClick={onOpen} title={`${statusTitle(cell)} · ${n} ${n === 1 ? "payment" : "payments"} — view history`}
      className="group/amt inline-flex max-w-full items-center justify-end gap-1.5 whitespace-nowrap">
      {n > 1 ? <span className="text-[10.5px] font-medium tabular-nums text-slate-400">×{n}</span> : null}
      {partial ? <span aria-label="Partial" className="size-1.5 shrink-0 rounded-full bg-amber-500 ring-2 ring-amber-100" /> : null}
      <span className="text-[13px] font-semibold tabular-nums text-ink decoration-accent/40 underline-offset-2 group-hover/amt:text-accent group-hover/amt:underline">
        {text ?? "—"}
      </span>
    </button>
  );
}
/** Secondary amount (INR beside USD): quiet, aligned, never a status. */
function SideAmount({ cell, value }: { cell: MasterCell; value: number }) {
  return emptyKind(cell) || value <= 0 ? <Dash /> : <span className="text-[12.5px] font-medium tabular-nums text-slate-600">{inr(value)}</span>;
}
function DateText({ p }: { p: MasterPayment | null }) {
  return p ? <span className="text-[12.5px] tabular-nums text-slate-600">{formatDateIN(p.paid_on)}</span> : <Dash />;
}
function ModeText({ p }: { p: MasterPayment | null }) {
  return p ? <span className="block truncate text-[12.5px] text-slate-600" title={howOf(p)}>{modeOf(p)}</span> : <Dash />;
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

// ---------------------------------------------------------------- page
export function FinanceMaster({ data }: { data: FinanceMasterData }) {
  const [sheet, setSheet] = useState<Sheet>("s1");
  const [filters, setFilters] = useState<Record<Sheet, Filters>>({ s1: EMPTY, s2: EMPTY });
  const [scrolledX, setScrolledX] = useState(false);
  const [history, setHistory] = useState<{ studentId: string; category: MasterCategory; open: boolean } | null>(null);

  const f = filters[sheet];
  /** Any filter change returns the active sheet to page 1; the other sheet's filters are untouched. */
  const set = (patch: Partial<Filters>) => setFilters((all) => ({ ...all, [sheet]: { ...all[sheet], page: 1, ...patch } }));
  const cats = sheetCats(sheet, f);

  const options = useMemo(() => {
    const sorted = (m: Map<string, string>) => [...m].sort((a, b) => a[1].localeCompare(b[1]));
    return {
      countries: [...new Set(data.students.map((s) => s.country))].sort(),
      universities: (country: string) =>
        sorted(new Map(data.students.filter((s) => !country || s.country === country).map((s) => [s.universityId, s.university]))),
      intakes: [...new Set(data.students.map((s) => s.intake).filter((x): x is string => Boolean(x)))].sort(),
    };
  }, [data.students]);

  const rows = useMemo(() => data.students.filter((s) => {
    if (!includesQuery(f.search, s.name, s.code)) return false;
    if (f.country && s.country !== f.country) return false;
    if (f.university && s.universityId !== f.university) return false;
    if (f.intake && s.intake !== f.intake) return false;
    if (f.status !== "all" && rowStatus(s, cats) !== f.status) return false;
    if (f.date && !cats.some((c) => live(s.cells[c]).some((p) => p.paid_on === f.date))) return false;
    return true;
  }), [data.students, f, cats]);

  const counts = useMemo(() => {
    const out = { paid: 0, partial: 0, pending: 0 };
    for (const s of rows) { const st = rowStatus(s, cats); if (st) out[st] += 1; }
    return out;
  }, [rows, cats]);

  const pages = Math.max(1, Math.ceil(rows.length / f.size));
  const page = Math.min(f.page, pages);
  const visible = rows.slice((page - 1) * f.size, page * f.size);
  const open = (studentId: string, category: MasterCategory) => setHistory({ studentId, category, open: true });

  const historyStudent = history ? data.students.find((s) => s.id === history.studentId) ?? null : null;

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
            <Dot status="paid" /> <span className="ml-1 font-semibold text-ink">{counts.paid}</span> Paid
            <span className="mx-2 text-slate-300">·</span>
            <Dot status="partial" /> <span className="ml-1 font-semibold text-ink">{counts.partial}</span> Partial
            <span className="mx-2 text-slate-300">·</span>
            <Dot status="pending" /> <span className="ml-1 font-semibold text-ink">{counts.pending}</span> Pending
          </span>
          <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[12px] font-medium tabular-nums text-ink-2 shadow-pill">
            Showing {rows.length} {rows.length === 1 ? "student" : "students"}
          </span>
        </div>
      </header>

      {/* Filter toolbar (per sheet, one row) */}
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={f.search} onChange={(search) => set({ search })} placeholder="Search name or TRV ID" className="w-56" />
        <ToolbarSelect label="Country" value={f.country} onChange={(country) => set({ country, university: "" })}
          options={options.countries.map((c) => [c, c])} all="All countries" />
        <ToolbarSelect label="University" value={f.university} onChange={(university) => set({ university })}
          options={options.universities(f.country)} all="All universities" className="max-w-[190px]" />
        <ToolbarSelect label="Intake" value={f.intake} onChange={(intake) => set({ intake })}
          options={options.intakes.map((i) => [i, i])} all="All intakes" />
        <ToolbarSelect label="Payment status" value={f.status === "all" ? "" : f.status} onChange={(v) => set({ status: (v || "all") as StatusFilter })}
          options={[["paid", "Paid"], ["partial", "Partial"], ["pending", "Pending"]]} all="All statuses" />
        <IndianDateInput value={f.date} onChange={(date) => set({ date })} aria-label="Payment date"
          className="w-[138px]" inputClassName="h-8 text-[12.5px]" />
        {isFiltered(f) ? (
          <button type="button" onClick={() => setFilters((all) => ({ ...all, [sheet]: { ...EMPTY, size: all[sheet].size, component: all[sheet].component } }))}
            className={cn(buttonClasses("ghost", "xs"), "h-8 text-slate-600")}>
            <RotateCcw /> Reset filters
          </button>
        ) : null}
      </div>

      {/* Sheet */}
      <section className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-card">
        {sheet === "s2" ? (
          <CategoryBar value={f.component} onChange={(component) => { set({ component }); setScrolledX(false); }} />
        ) : null}
        <div
          data-scrolled={scrolledX}
          onScroll={(e) => { const x = e.currentTarget.scrollLeft > 0; if (x !== scrolledX) setScrolledX(x); }}
          className="group/scroll max-h-[calc(100dvh-15rem)] min-h-[260px] overflow-auto"
        >
          {sheet === "s1"
            ? <SheetOne rows={visible} all={rows} onOpen={open} />
            : <SheetTwo rows={visible} all={rows} cats={cats} onOpen={open} />}
          {!rows.length ? (
            <p className="px-6 py-14 text-center text-[13px] text-slate-500">
              {data.students.length ? "No students match these filters." : "No students yet."}
            </p>
          ) : null}
        </div>
        <Pager total={rows.length} page={page} pages={pages} size={f.size}
          onPage={(p) => setFilters((all) => ({ ...all, [sheet]: { ...all[sheet], page: p } }))}
          onSize={(size) => set({ size })} />
      </section>

      <PaymentHistory
        open={Boolean(history?.open)}
        student={historyStudent}
        category={history?.category ?? null}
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

/** Sheet 2 category pill bar: All (5) = grouped table; one category = its four columns, full width. */
function CategoryBar({ value, onChange }: { value: "" | MasterCategory; onChange: (v: "" | MasterCategory) => void }) {
  const items: ["" | MasterCategory, string][] = [["", `All (${SHEET2_CATEGORIES.length})`], ...SHEET2_CATEGORIES.map((c) => [c, MASTER_LABELS[c]] as [MasterCategory, string])];
  return (
    <div role="tablist" aria-label="Second Instalment category" className="flex items-center gap-1 overflow-x-auto border-b border-slate-200/80 px-2 py-1.5">
      {items.map(([key, label]) => {
        const active = key === value;
        return (
          <button key={key || "all"} type="button" role="tab" aria-selected={active} onClick={() => onChange(key)}
            className={cn("h-7 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-medium transition-colors",
              active ? "bg-ink text-white shadow-sm" : "text-slate-500 hover:bg-slate-100 hover:text-ink")}>
            {label}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- footer totals (filtered rows, all pages; per category, never merged)
function sumOf(rows: MasterStudent[], cat: MasterCategory) {
  return rows.reduce((t, s) => {
    const c = s.cells[cat];
    return { usd: (Math.round(t.usd * 100) + Math.round(c.receivedUsd * 100)) / 100, inr: (Math.round(t.inr * 100) + Math.round(c.receivedInr * 100)) / 100 };
  }, { usd: 0, inr: 0 });
}
const TF = "sticky bottom-0 z-10 whitespace-nowrap border-t border-slate-200 bg-slate-50 px-3 py-2 align-middle text-[12.5px] font-semibold tabular-nums text-ink";
const TF_LABEL = "text-left text-[10.5px] font-medium uppercase tracking-wider text-slate-400";

// ---------------------------------------------------------------- Sheet 1 · Admission Fee & First Instalment
function SheetOne({ rows, all, onOpen }: { rows: MasterStudent[]; all: MasterStudent[]; onOpen: (id: string, c: MasterCategory) => void }) {
  if (!rows.length) return null;
  const apf = sumOf(all, "admission_fee");
  const first = sumOf(all, "first_instalment");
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
              <td className={CELL}><DateText p={la} /></td>
              <td className={CELL}><ModeText p={la} /></td>
              <td className={cn(CELL, SEC, MONEY)}><LeadAmount cell={b} text={b.receivedUsd > 0 ? usd(b.receivedUsd) : null} onOpen={() => onOpen(s.id, "first_instalment")} /></td>
              <td className={cn(CELL, MONEY)}><SideAmount cell={b} value={b.receivedInr} /></td>
              <td className={CELL}><DateText p={lb} /></td>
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

// ---------------------------------------------------------------- Sheet 2 · Second Instalment (USD | INR | Date | Mode per category)
/** Alternating band tint so each category reads as its own block (opaque: these headers are sticky). */
const BAND_TINT = ["bg-slate-100", "bg-[#e8edf3]"];
/** Sticky Student column: hairline + soft shadow appear once the sheet scrolls sideways. */
const STICKY_SHADOW = "shadow-[inset_-1px_0_0_rgb(226_232_240)] group-data-[scrolled=true]/scroll:shadow-[inset_-1px_0_0_rgb(203_213_225),6px_0_10px_-6px_rgb(15_23_42/0.14)]";

function SheetTwo({ rows, all, cats, onOpen }: { rows: MasterStudent[]; all: MasterStudent[]; cats: readonly MasterCategory[]; onOpen: (id: string, c: MasterCategory) => void }) {
  if (!rows.length) return null;
  const grouped = cats.length > 1;
  return (
    <table className={cn("border-separate border-spacing-0", grouped ? "w-max min-w-full" : "w-full table-fixed")}>
      <colgroup>
        <col className={grouped ? "w-[232px] min-w-[232px]" : "w-[30%]"} />
        {cats.flatMap((c) => grouped
          ? [<col key={`${c}u`} className="w-[104px]" />, <col key={`${c}i`} className="w-[116px]" />, <col key={`${c}d`} className="w-[100px]" />, <col key={`${c}m`} className="w-[112px]" />]
          : [<col key={`${c}u`} className="w-[17%]" />, <col key={`${c}i`} className="w-[19%]" />, <col key={`${c}d`} className="w-[15%]" />, <col key={`${c}m`} />])}
      </colgroup>
      <thead>
        <tr>
          <th rowSpan={2} className={cn(BAND, "sticky left-0 top-0 z-40 h-15 border-b-slate-200", grouped && STICKY_SHADOW)}>Student</th>
          {cats.map((c, i) => <th key={c} colSpan={4} className={cn(BAND, SEC, BAND_TINT[i % 2], "sticky top-0 z-20")}>{MASTER_LABELS[c]}</th>)}
        </tr>
        <tr>
          {cats.flatMap((c) => [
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
            <td className={cn(CELL, "sticky left-0 z-10 bg-white group-hover:bg-slate-50", grouped && STICKY_SHADOW, grouped && "max-w-[232px]")}><StudentCell s={s} /></td>
            {cats.flatMap((c) => {
              const cell = s.cells[c];
              const last = latest(cell);
              return [
                <td key={`${c}u`} className={cn(CELL, SEC, MONEY)}><LeadAmount cell={cell} text={cell.receivedUsd > 0 ? usd(cell.receivedUsd) : null} onOpen={() => onOpen(s.id, c)} /></td>,
                <td key={`${c}i`} className={cn(CELL, MONEY)}><SideAmount cell={cell} value={cell.receivedInr} /></td>,
                <td key={`${c}d`} className={CELL}><DateText p={last} /></td>,
                <td key={`${c}m`} className={cn(CELL, "max-w-[140px]")}><ModeText p={last} /></td>,
              ];
            })}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <td className={cn(TF, TF_LABEL, "left-0 z-30", grouped && STICKY_SHADOW)}>Filtered total</td>
          {cats.flatMap((c) => { const t = sumOf(all, c); return [
            <td key={`${c}u`} className={cn(TF, SEC, MONEY)}>{usd(t.usd)}</td>,
            <td key={`${c}i`} className={cn(TF, MONEY)}>{inr(t.inr)}</td>,
            <td key={`${c}d`} className={TF} colSpan={2} />,
          ]; })}
        </tr>
      </tfoot>
    </table>
  );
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
function PaymentHistory({ open, student, category, onClose }: {
  open: boolean; student: MasterStudent | null; category: MasterCategory | null; onClose: () => void;
}) {
  const cell = student && category ? student.cells[category] : null;
  const statusLabel = cell ? (cell.status === "paid" ? "Paid" : cell.status === "partial" ? "Partial" : "Pending") : "";
  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      width="form"
      title={category ? `${MASTER_LABELS[category]} · Payment history` : "Payment history"}
      description={student ? `${student.name} · ${student.code} · ${student.universityShort}` : undefined}
      footer={student ? (
        <Link href={studentPaymentsHref(student.id)} onNavigate={onClose} className={buttonClasses("secondary", "sm")}>
          Open student payments <ArrowUpRight />
        </Link>
      ) : null}
    >
      {cell ? (
        <div className="space-y-4">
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
          <div className="flex items-center justify-between">
            <p className="text-[12px] text-slate-500">{cell.payments.length} {cell.payments.length === 1 ? "payment" : "payments"} recorded</p>
            <StatusBadge size="xs" tone={cell.status === "paid" ? "emerald" : cell.status === "partial" ? "amber" : "slate"} label={statusLabel} />
          </div>
          {cell.payments.length ? (
            <div className="overflow-x-auto rounded-lg border border-slate-200/70">
              <table className="w-full border-separate border-spacing-0 text-[12.5px]">
                <thead>
                  <tr>{["#", "USD", "INR", "Date", "Mode", "Reference #"].map((h) => <th key={h} className={cn(HTH, (h === "USD" || h === "INR") && "text-right")}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {cell.payments.map((p, i) => (
                    <tr key={p.id} className={cn(p.status === "rejected" && "opacity-55")}>
                      <td className="border-b border-slate-200/70 px-2.5 py-2 align-top tabular-nums text-slate-500">{i + 1}</td>
                      <td className="whitespace-nowrap border-b border-slate-200/70 px-2.5 py-2 text-right align-top font-semibold tabular-nums text-ink">{p.amount_usd ? usd(p.amount_usd) : <Dash />}</td>
                      <td className="whitespace-nowrap border-b border-slate-200/70 px-2.5 py-2 text-right align-top tabular-nums text-slate-700">{p.amount_inr ? inr(p.amount_inr) : <Dash />}</td>
                      <td className="whitespace-nowrap border-b border-slate-200/70 px-2.5 py-2 align-top tabular-nums">{formatDateIN(p.paid_on)}</td>
                      <td className="border-b border-slate-200/70 px-2.5 py-2 align-top text-slate-700">
                        {howOf(p)}
                        {p.status !== "confirmed" ? (
                          <StatusBadge size="xs" className="mt-1" tone={p.status === "logged" ? "amber" : "rose"} label={p.status === "logged" ? "Awaiting verification" : "Rejected"} />
                        ) : null}
                        {p.notes ? <p className="mt-1 whitespace-pre-wrap break-words text-[11.5px] text-slate-500">{p.notes}</p> : null}
                      </td>
                      <td className="border-b border-slate-200/70 px-2.5 py-2 align-top tabular-nums text-slate-700">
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
