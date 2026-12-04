"use client";

import { useMemo, useState, type ReactNode } from "react";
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
type Sheet2View = "matrix" | "detailed";
type StatusFilter = "all" | MasterStatus;
type Filters = {
  search: string; country: string; university: string; intake: string; status: StatusFilter; date: string;
  /** Sheet 2 only: focus one component ("" = all five). */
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

const isFiltered = (f: Filters) => Boolean(f.search || f.country || f.university || f.intake || f.status !== "all" || f.date || f.component);

// ---------------------------------------------------------------- small UI atoms
const TH = "h-8 whitespace-nowrap bg-slate-50/90 px-3 text-left align-middle text-[11px] font-semibold uppercase tracking-wider text-slate-500 backdrop-blur";
const TD = "px-3 py-2.5 align-top";
const DIV = "border-l border-slate-200/70";

function Dot({ status }: { status: MasterStatus }) {
  return <span aria-hidden className={cn("inline-block size-1.5 shrink-0 rounded-full align-middle", status === "paid" ? "bg-emerald-500" : status === "partial" ? "bg-amber-500" : "bg-slate-300")} />;
}
function Muted({ children = "—", title }: { children?: ReactNode; title?: string }) {
  return <span className="text-[12.5px] text-slate-400" title={title}>{children}</span>;
}
function TxnPill({ count, partial, onClick }: { count: number; partial: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onClick(); }} title="View every payment"
      className={cn("inline-flex h-[18px] shrink-0 items-center rounded-full border px-1.5 text-[10.5px] font-semibold tabular-nums transition-colors",
        partial ? "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-ink")}>
      {partial ? `Partial · ${count}` : `${count} txns`}
    </button>
  );
}
/** Unpaid / excluded / waived / awaiting states, shared by every sheet; null when there is verified money to show. */
type EmptyKind = "na" | "optional" | "waived" | "pending" | "awaiting";
function emptyKind(cell: MasterCell): EmptyKind | null {
  if (!cell.applicable) return "na";
  if (!live(cell).length) return cell.notBilled ? "optional" : cell.status === "paid" ? "waived" : "pending";
  return verifiedCount(cell) ? null : "awaiting";
}
function EmptyCell({ kind, onOpen }: { kind: EmptyKind; onOpen: () => void }) {
  if (kind === "na") return <Muted title="Not applicable for this student's university / layout">N/A</Muted>;
  if (kind === "optional") return <Muted title="Optional for this student's layout — no amount set yet">Optional</Muted>;
  if (kind === "waived") return <StatusBadge size="xs" tone="slate" label="Waived" dot={false} />;
  if (kind === "pending") return <StatusBadge size="xs" tone="slate" label="Pending" />;
  return (
    <button type="button" onClick={onOpen} title="Logged, awaiting verification in the Finance queue">
      <StatusBadge size="xs" tone="amber" label="Awaiting" />
    </button>
  );
}

function StudentCell({ s }: { s: MasterStudent }) {
  return (
    <div className="min-w-0">
      <Link href={studentPaymentsHref(s.id)} className="block truncate text-[13px] font-semibold text-ink hover:text-accent" title={s.name}>{s.name}</Link>
      <p className="mt-0.5 truncate text-[11px] tabular-nums text-slate-500" title={`${s.code} · ${s.university}`}>
        {s.code} · {s.universityShort}{s.status === "refunded" ? <span className="text-rose-600"> · Refunded</span> : null}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- page
export function FinanceMaster({ data }: { data: FinanceMasterData }) {
  const [sheet, setSheet] = useState<Sheet>("s1");
  const [filters, setFilters] = useState<Record<Sheet, Filters>>({ s1: EMPTY, s2: EMPTY });
  const [s2View, setS2View] = useState<Sheet2View>("matrix");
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
          <SegmentedControl items={SHEETS} value={sheet} onChange={setSheet} size="sm" ariaLabel="Sheet" />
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

      {/* Filter toolbar (per sheet) */}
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
        {sheet === "s2" ? (
          <ToolbarSelect label="Component" value={f.component} onChange={(v) => set({ component: v as Filters["component"] })}
            options={SHEET2_CATEGORIES.map((c) => [c, MASTER_LABELS[c]])} all="All components" />
        ) : null}
        {isFiltered(f) ? (
          <button type="button" onClick={() => setFilters((all) => ({ ...all, [sheet]: { ...EMPTY, size: all[sheet].size } }))}
            className={cn(buttonClasses("ghost", "xs"), "h-8 text-slate-600")}>
            <RotateCcw /> Reset filters
          </button>
        ) : null}
        {sheet === "s2" ? (
          <SegmentedControl className="ml-auto" size="sm" ariaLabel="View mode" value={s2View} onChange={setS2View}
            items={[{ value: "matrix", label: "Matrix View" }, { value: "detailed", label: "Detailed Columns" }]} />
        ) : null}
      </div>

      {/* Sheet */}
      <section className="overflow-hidden rounded-xl border border-slate-200/70 bg-white shadow-card">
        <div className="max-h-[calc(100dvh-14.5rem)] min-h-[260px] overflow-auto">
          {sheet === "s1"
            ? <SheetOne rows={visible} all={rows} onOpen={open} />
            : s2View === "matrix"
              ? <SheetTwoMatrix rows={visible} all={rows} cats={cats} onOpen={open} />
              : <SheetTwoDetailed rows={visible} all={rows} cats={cats} onOpen={open} />}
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

// ---------------------------------------------------------------- footer totals (filtered rows, all pages; per category, never merged)
function sumOf(rows: MasterStudent[], cat: MasterCategory) {
  return rows.reduce((t, s) => {
    const c = s.cells[cat];
    return { usd: (Math.round(t.usd * 100) + Math.round(c.receivedUsd * 100)) / 100, inr: (Math.round(t.inr * 100) + Math.round(c.receivedInr * 100)) / 100 };
  }, { usd: 0, inr: 0 });
}
const TF = "sticky bottom-0 z-10 border-t border-slate-200 bg-slate-50/95 px-3 py-2 align-top text-[12px] font-semibold tabular-nums text-ink backdrop-blur";

// ---------------------------------------------------------------- Sheet 1
function SheetOne({ rows, all, onOpen }: { rows: MasterStudent[]; all: MasterStudent[]; onOpen: (id: string, c: MasterCategory) => void }) {
  if (!rows.length) return null;
  const apf = sumOf(all, "admission_fee");
  const first = sumOf(all, "first_instalment");
  return (
    <table className="w-full min-w-[920px] table-fixed border-separate border-spacing-0 text-[13px]">
      <colgroup>
        <col className="w-[24%]" /><col className="w-[11%]" /><col className="w-[9.5%]" /><col className="w-[10%]" />
        <col className="w-[11%]" /><col className="w-[11.5%]" /><col className="w-[9.5%]" /><col className="w-[10%]" />
      </colgroup>
      <thead>
        <tr>
          <th className={cn(TH, "sticky top-0 z-20")} />
          <th colSpan={3} className={cn(TH, DIV, "sticky top-0 z-20 text-slate-600")}>APF</th>
          <th colSpan={4} className={cn(TH, DIV, "sticky top-0 z-20 text-slate-600")}>1st Instalment</th>
        </tr>
        <tr>
          {["Name", "APF", "Date", "Mode", "1st Instalment", "INR", "Date", "Mode"].map((label, i) => (
            <th key={i} className={cn(TH, "sticky top-8 z-20 border-b border-slate-200/70", (i === 1 || i === 4) && DIV)}>{label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => {
          const a = s.cells.admission_fee;
          const b = s.cells.first_instalment;
          const la = latest(a);
          const lb = latest(b);
          const ea = emptyKind(a);
          const eb = emptyKind(b);
          return (
            <tr key={s.id} className="group transition-colors hover:bg-slate-50/70">
              <td className={cn(TD, "border-b border-slate-200/70")}><StudentCell s={s} /></td>
              {/* APF */}
              <td className={cn(TD, DIV, "border-b border-slate-200/70")}>
                {ea ? <EmptyCell kind={ea} onOpen={() => onOpen(s.id, "admission_fee")} />
                  : <AmountLine cell={a} onOpen={() => onOpen(s.id, "admission_fee")}>{inr(a.receivedInr)}</AmountLine>}
              </td>
              <td className={cn(TD, "border-b border-slate-200/70 tabular-nums")}>{la ? formatDateIN(la.paid_on) : <Muted />}</td>
              <td className={cn(TD, "border-b border-slate-200/70")}>{la ? <span className="block truncate text-slate-700" title={howOf(la)}>{modeOf(la)}</span> : <Muted />}</td>
              {/* 1st Instalment */}
              <td className={cn(TD, DIV, "border-b border-slate-200/70")}>
                {eb ? <EmptyCell kind={eb} onOpen={() => onOpen(s.id, "first_instalment")} />
                  : <AmountLine cell={b} onOpen={() => onOpen(s.id, "first_instalment")}>{b.receivedUsd > 0 ? usd(b.receivedUsd) : "—"}</AmountLine>}
              </td>
              <td className={cn(TD, "border-b border-slate-200/70 tabular-nums text-slate-700")}>{!eb && b.receivedInr > 0 ? inr(b.receivedInr) : <Muted />}</td>
              <td className={cn(TD, "border-b border-slate-200/70 tabular-nums")}>{lb ? formatDateIN(lb.paid_on) : <Muted />}</td>
              <td className={cn(TD, "border-b border-slate-200/70")}>{lb ? <span className="block truncate text-slate-700" title={howOf(lb)}>{modeOf(lb)}</span> : <Muted />}</td>
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <td className={cn(TF, "text-[11px] uppercase tracking-wider text-slate-500")}>Filtered total</td>
          <td className={cn(TF, DIV)} colSpan={3}>{inr(apf.inr)}</td>
          <td className={cn(TF, DIV)}>{usd(first.usd)}</td>
          <td className={TF} colSpan={3}>{inr(first.inr)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

/** Verified amount (opens the history) + status dot + multi-payment pill. */
function AmountLine({ cell, onOpen, children }: { cell: MasterCell; onOpen: () => void; children: ReactNode }) {
  const n = live(cell).length;
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <button type="button" onClick={onOpen} title={statusTitle(cell)}
        className="inline-flex items-center gap-1.5 font-semibold tabular-nums text-ink hover:text-accent">
        <Dot status={cell.status} />{children}
      </button>
      {n > 1 || cell.status === "partial" ? <TxnPill count={n} partial={cell.status === "partial"} onClick={onOpen} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Sheet 2 · Matrix
function SheetTwoMatrix({ rows, all, cats, onOpen }: { rows: MasterStudent[]; all: MasterStudent[]; cats: readonly MasterCategory[]; onOpen: (id: string, c: MasterCategory) => void }) {
  if (!rows.length) return null;
  return (
    <table className="w-full min-w-[880px] table-fixed border-separate border-spacing-0 text-[13px]">
      <colgroup><col className="w-[210px]" />{cats.map((c) => <col key={c} />)}</colgroup>
      <thead>
        <tr>
          <th className={cn(TH, "sticky left-0 top-0 z-30 border-b border-slate-200/70 bg-slate-50")}>Student</th>
          {cats.map((c) => <th key={c} className={cn(TH, DIV, "sticky top-0 z-20 border-b border-slate-200/70")}>{MASTER_LABELS[c]}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => (
          <tr key={s.id} className="group">
            <td className={cn(TD, "sticky left-0 z-10 border-b border-slate-200/70 bg-white transition-colors group-hover:bg-slate-50")}><StudentCell s={s} /></td>
            {cats.map((c) => (
              <td key={c} className={cn(TD, DIV, "border-b border-slate-200/70 transition-colors group-hover:bg-slate-50/70")}>
                <MatrixCell cell={s.cells[c]} onOpen={() => onOpen(s.id, c)} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <td className={cn(TF, "left-0 z-20 text-[11px] uppercase tracking-wider text-slate-500")}>Filtered total</td>
          {cats.map((c) => { const t = sumOf(all, c); return (
            <td key={c} className={cn(TF, DIV)}>
              <span className="block">{usd(t.usd)}</span>
              <span className="block font-medium text-slate-500">{inr(t.inr)}</span>
            </td>
          ); })}
        </tr>
      </tfoot>
    </table>
  );
}

function MatrixCell({ cell, onOpen }: { cell: MasterCell; onOpen: () => void }) {
  const kind = emptyKind(cell);
  if (kind) return <EmptyCell kind={kind} onOpen={onOpen} />;
  const n = live(cell).length;
  const last = latest(cell)!;
  return (
    <div className="min-w-0">
      <button type="button" onClick={onOpen} title={statusTitle(cell)}
        className="flex w-full flex-wrap items-center gap-x-1.5 text-left text-[12.5px] font-semibold tabular-nums text-ink hover:text-accent">
        <Dot status={cell.status} />
        {cell.receivedUsd > 0 ? <span>{usd(cell.receivedUsd)}</span> : null}
        {cell.receivedInr > 0 ? <span className="font-medium text-slate-500">{inr(cell.receivedInr)}</span> : null}
      </button>
      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] tabular-nums text-slate-500">
        <span className="min-w-0 truncate" title={`${formatDateIN(last.paid_on)} · ${howOf(last)}`}>{formatDateIN(last.paid_on)} · {modeOf(last)}</span>
        {n > 1 || cell.status === "partial" ? <TxnPill count={n} partial={cell.status === "partial"} onClick={onOpen} /> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Sheet 2 · Detailed columns (USD | INR | Date | Mode per component)
function SheetTwoDetailed({ rows, all, cats, onOpen }: { rows: MasterStudent[]; all: MasterStudent[]; cats: readonly MasterCategory[]; onOpen: (id: string, c: MasterCategory) => void }) {
  if (!rows.length) return null;
  const SUB = ["USD", "INR", "Date", "Mode"];
  return (
    <table className="w-max min-w-full border-separate border-spacing-0 text-[13px]">
      <thead>
        <tr>
          <th rowSpan={2} className={cn(TH, "sticky left-0 top-0 z-30 h-16 w-[210px] min-w-[210px] border-b border-slate-200/70 bg-slate-50")}>Student</th>
          {cats.map((c) => <th key={c} colSpan={4} className={cn(TH, DIV, "sticky top-0 z-20 text-slate-600")}>{MASTER_LABELS[c]}</th>)}
        </tr>
        <tr>
          {cats.flatMap((c) => SUB.map((label, i) => (
            <th key={`${c}-${label}`} className={cn(TH, "sticky top-8 z-20 border-b border-slate-200/70", i === 0 && DIV)}>{label}</th>
          )))}
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => (
          <tr key={s.id} className="group">
            <td className={cn(TD, "sticky left-0 z-10 w-[210px] min-w-[210px] max-w-[210px] border-b border-slate-200/70 bg-white transition-colors group-hover:bg-slate-50")}><StudentCell s={s} /></td>
            {cats.flatMap((c) => {
              const cell = s.cells[c];
              const kind = emptyKind(cell);
              const last = latest(cell);
              const n = live(cell).length;
              const td = (i: number, extra?: string) => cn(TD, "whitespace-nowrap border-b border-slate-200/70 transition-colors group-hover:bg-slate-50/70", i === 0 && DIV, extra);
              if (kind) {
                return [
                  <td key={`${c}-0`} className={td(0)}><EmptyCell kind={kind} onOpen={() => onOpen(s.id, c)} /></td>,
                  <td key={`${c}-1`} className={td(1)}><Muted /></td>,
                  <td key={`${c}-2`} className={td(2)}>{last ? <span className="tabular-nums">{formatDateIN(last.paid_on)}</span> : <Muted />}</td>,
                  <td key={`${c}-3`} className={td(3)}>{last ? modeOf(last) : <Muted />}</td>,
                ];
              }
              return [
                <td key={`${c}-0`} className={td(0, "min-w-[104px]")}>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => onOpen(s.id, c)} title={statusTitle(cell)} className="inline-flex items-center gap-1.5 font-semibold tabular-nums text-ink hover:text-accent">
                      <Dot status={cell.status} />{cell.receivedUsd > 0 ? usd(cell.receivedUsd) : "—"}
                    </button>
                    {n > 1 || cell.status === "partial" ? <TxnPill count={n} partial={cell.status === "partial"} onClick={() => onOpen(s.id, c)} /> : null}
                  </div>
                </td>,
                <td key={`${c}-1`} className={td(1, "tabular-nums text-slate-700")}>{cell.receivedInr > 0 ? inr(cell.receivedInr) : <Muted />}</td>,
                <td key={`${c}-2`} className={td(2, "tabular-nums")}>{last ? formatDateIN(last.paid_on) : <Muted />}</td>,
                <td key={`${c}-3`} className={td(3, "max-w-[140px] truncate text-slate-700")}><span title={last ? howOf(last) : undefined}>{last ? modeOf(last) : "—"}</span></td>,
              ];
            })}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <td className={cn(TF, "left-0 z-20 text-[11px] uppercase tracking-wider text-slate-500")}>Filtered total</td>
          {cats.flatMap((c) => { const t = sumOf(all, c); return [
            <td key={`${c}-0`} className={cn(TF, DIV)}>{usd(t.usd)}</td>,
            <td key={`${c}-1`} className={TF}>{inr(t.inr)}</td>,
            <td key={`${c}-2`} className={TF} />,
            <td key={`${c}-3`} className={TF} />,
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
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</dt>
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
                  <tr>{["#", "USD", "INR", "Date", "Mode", "Reference #"].map((h) => <th key={h} className={cn(TH, "border-b border-slate-200/70 px-2.5")}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {cell.payments.map((p, i) => (
                    <tr key={p.id} className={cn(p.status === "rejected" && "opacity-55")}>
                      <td className="border-b border-slate-200/70 px-2.5 py-2 align-top tabular-nums text-slate-500">{i + 1}</td>
                      <td className="border-b border-slate-200/70 px-2.5 py-2 align-top font-semibold tabular-nums text-ink">{p.amount_usd ? usd(p.amount_usd) : <Muted />}</td>
                      <td className="border-b border-slate-200/70 px-2.5 py-2 align-top tabular-nums text-slate-700">{p.amount_inr ? inr(p.amount_inr) : <Muted />}</td>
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
