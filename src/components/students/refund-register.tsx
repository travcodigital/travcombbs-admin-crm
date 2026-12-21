"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { FilterButton, FilterChips, FilterSheet, SheetChoices, SheetField } from "@/components/ui/filter-sheet";
import { Select } from "@/components/ui/form";
import { CopyableChip } from "@/components/ui/copyable-chip";
import { formatCurrency } from "@/components/ui/currency-display";
import { formatDate, includesQuery } from "@/lib/utils";
import { KpiCard } from "@/components/ui/kpi-drilldown-drawer";
import { refundKpiStudent } from "@/lib/kpi";
import type { RefundRow } from "@/types/database";
import { DesktopOnly, MobileOnly } from "@/components/ui/table";

function exportCsv(rows: RefundRow[]) {
  const values = [
    ["Student","TRV code","Phone","Country","University","Refund amount","Currency","Refund date","Method","Reference","Reason","Processed by"],
    ...rows.map(r => [r.full_name,r.student_code,r.phone,r.country_name,r.university_name,r.refund_amount,r.currency,r.refund_date,r.refund_method,r.reference_no,r.reason,r.processed_by]),
  ];
  const escape = (v: unknown) => {
    const text = String(v ?? "");
    const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"','""') + '"';
  };
  const blob = new Blob(["\uFEFF" + values.map(row => row.map(escape).join(",")).join("\r\n")], {type:"text/csv;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "student-refunds.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** `embedded` (Settings → Refunds): the title becomes an h2 under the page's own h1. */
export function RefundRegister({rows, month, embedded = false}:{rows:(RefundRow & { passport_number: string | null })[]; month:string; embedded?: boolean}) {
  const Heading = embedded ? "h2" : "h1";
  const router = useRouter();
  const [query,setQuery] = useState("");
  const [country,setCountry] = useState("");
  const [university,setUniversity] = useState("");
  const [refreshing,start] = useTransition();
  const [sheet,setSheet] = useState(false);
  const countries = Array.from(new Map(rows.map(r => [r.country_code,r.country_name])));
  const byCountry = rows.filter(r => !country || country === r.country_code);
  const filtered = byCountry.filter(r => (!university || university === r.university_id) && includesQuery(query,r.full_name,r.student_code,r.phone,r.reference_no));
  const universities = Array.from(new Map(byCountry.map(r => [r.university_id,r.university_name])));
  const chips = [
    country && {key:"country",label:countries.find(([id]) => id === country)?.[1] ?? country,onRemove:() => {setCountry("");setUniversity("");}},
    university && {key:"university",label:rows.find(r => r.university_id === university)?.university_short_name ?? "University",onRemove:() => setUniversity("")},
  ].filter(c => c !== "");
  const metrics: { short: string;  title: string; rows: typeof rows; value?: string }[] = [
    { title: "Total Refunded Students", short: "Refunded students", rows },
    ...(["INR", "USD"] as const).map(currency => {
      const members = rows.filter(row => row.currency === currency);
      const amount = members.reduce((sum, row) => sum + Math.round(row.refund_amount * 100), 0) / 100;
      return { title: `Total ${currency} Refunded`, short: `${currency} refunded`, rows: members, value: formatCurrency(amount, currency) };
    }),
    { title: "Refunded This Month", short: "This month", rows: rows.filter(row => row.refund_date.startsWith(month)) },
  ];
  return <div className="space-y-4 sm:space-y-5">
    <header className="flex flex-wrap justify-between gap-3 max-sm:hidden">
      <div className="min-w-0"><Heading className="text-[26px] font-bold tracking-tight">Refunds</Heading><p className="mt-1 text-sm text-ink-3">{rows.length} refunded {rows.length === 1 ? "student" : "students"}</p></div>
      <div className="flex gap-2"><Button variant="secondary" onClick={() => exportCsv(filtered)}><Download/>Export CSV</Button>
        <Button variant="secondary" disabled={refreshing} onClick={() => start(() => router.refresh())}><RefreshCw className={refreshing ? "animate-spin" : ""}/>Refresh</Button></div>
    </header>
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      {metrics.map(metric => (
        <KpiCard key={metric.title} title={metric.title} scope="All Universities" rows={metric.rows.map(refundKpiStudent)}
          className="min-w-0 rounded-xl border-line py-3.5 pl-3.5 shadow-card sm:py-4 sm:pl-4">
          <span className="block text-[13px] font-semibold text-ink-3 max-sm:text-[12.5px] max-sm:font-medium"><span className="sm:hidden">{metric.short}</span><span className="max-sm:hidden">{metric.title}</span></span>
          <span className="figure mt-2 block break-words text-xl font-bold tabular-nums sm:mt-3 sm:text-2xl">{metric.value ?? metric.rows.length}</span>
        </KpiCard>
      ))}
    </div>
    <div className="space-y-3 sm:hidden">
      <div className="flex items-center gap-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Name, TRV, phone, reference" className="h-10 flex-1"/>
        <FilterButton iconOnly count={chips.length} onClick={() => setSheet(true)}/>
        <Button variant="secondary" aria-label="Export CSV" className="size-10 px-0" onClick={() => exportCsv(filtered)}><Download/></Button>
      </div>
      <FilterChips items={chips}/>
      <FilterSheet open={sheet} onClose={() => setSheet(false)} count={chips.length} results={`Show ${filtered.length} ${filtered.length === 1 ? "refund" : "refunds"}`}
        onClear={() => {setCountry("");setUniversity("");}}>
        <SheetField label="Country"><SheetChoices options={countries.map(([value,label]) => ({value,label}))} selected={new Set([country])}
          onToggle={v => {setCountry(v === country ? "" : v);setUniversity("");}}/></SheetField>
        <SheetField label="University"><SheetChoices options={universities.map(([value,label]) => ({value,label}))} selected={new Set([university])}
          onToggle={v => setUniversity(v === university ? "" : v)}/></SheetField>
      </FilterSheet>
    </div>
    <section className="rounded-xl border border-line bg-surface shadow-card">
      <div className="hidden grid-cols-2 gap-3 border-b border-line p-4 sm:grid md:grid-cols-[2fr_1fr_1fr]">
        <SearchInput value={query} onChange={setQuery} placeholder="Name, TRV code, phone or reference" className="col-span-2 h-8 md:col-span-1"/>
        <Select aria-label="Country filter" value={country} onChange={e => {setCountry(e.target.value);setUniversity("");}}><option value="">All countries</option>
          {countries.map(([id,name]) => <option key={id} value={id}>{name}</option>)}</Select>
        <Select aria-label="University filter" value={university} onChange={e => setUniversity(e.target.value)}><option value="">All universities</option>
          {universities.map(([id,name]) => <option key={id} value={id}>{name}</option>)}</Select>
      </div>
      <MobileOnly>
        <ul className="divide-y divide-line-soft">{filtered.map(r => <li key={r.id} className="px-4 py-3.5">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <Link href={"/students/"+r.student_id} className="min-w-0"><p className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{r.full_name}</p>
              <p className="mt-0.5 truncate text-[12.5px] tabular-nums text-ink-3">{r.student_code} · {r.university_short_name}</p></Link>
            <span className="shrink-0 text-right text-[15px] font-semibold tabular-nums text-ink">{formatCurrency(r.refund_amount,r.currency)}</span>
          </div>
          {r.reason ? <p className="mt-2 text-[13px] leading-[18px] text-ink-2">{r.reason}</p> : null}
          <p className="mt-1 text-[12.5px] leading-[18px] tabular-nums text-ink-3">{formatDate(r.refund_date)} · {r.refund_method} · {r.reference_no || "—"}</p>
          <div className="-mb-1.5 mt-1 flex items-center gap-x-4 text-[13px]">
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-3">By {r.processed_by}</span>
            <Link className="inline-flex h-9 items-center font-medium text-accent" href={"/students/"+r.student_id}>Profile</Link>
            {r.receipt_path && <a className="inline-flex h-9 items-center font-medium text-accent" href={"/refunds/"+r.id+"/receipt"} target="_blank" rel="noreferrer">Receipt</a>}
          </div>
        </li>)}</ul>
      </MobileOnly>
      <DesktopOnly>
      <table className="w-full table-fixed text-left text-[12px] [&_td]:px-2 [&_td]:py-3 [&_th]:px-2 [&_th]:py-2">
        <thead className="bg-subtle text-ink-3"><tr>{["Student","University","Amount","Date","Reason · Method / Ref","Processed by","Actions"].map((label,i) =>
          <th key={label} style={{width:[20,10,14,11,19,12,14][i]+"%"}}>{label}</th>)}</tr></thead>
        <tbody>{filtered.map(r => <tr className="cursor-pointer border-t border-line-soft hover:bg-hover" key={r.id} onClick={() => router.push("/students/"+r.student_id)}>
          <td><p className="truncate font-semibold" title={r.full_name}>{r.full_name}</p><CopyableChip value={r.student_code} maxWidth="100%"/></td>
          <td><span title={r.university_name} className="inline-block max-w-full truncate rounded bg-subtle px-2 py-1 font-medium">{r.university_short_name}</span></td>
          <td className="figure break-words">{formatCurrency(r.refund_amount,r.currency)}</td><td className="tabular-nums">{formatDate(r.refund_date)}</td>
          <td><p className="truncate" title={r.reason}>{r.reason}</p><p className="truncate text-ink-3" title={r.reference_no ?? undefined}>{r.refund_method} · {r.reference_no || "—"}</p></td>
          <td className="truncate" title={r.processed_by}>{r.processed_by}</td>
          <td onClick={e => e.stopPropagation()}><Link className="block text-accent" href={"/students/"+r.student_id}>View Profile →</Link>
            {r.receipt_path && <a className="text-accent" href={"/refunds/"+r.id+"/receipt"} target="_blank" rel="noreferrer">View Receipt</a>}</td>
        </tr>)}</tbody>
      </table>
      </DesktopOnly>
      {!filtered.length && <p className="p-8 text-center text-sm text-ink-3">{rows.length ? "No refunds match these filters." : "No refunds processed."}</p>}
    </section>
  </div>;
}
