"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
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
  const byCountry = rows.filter(r => !country || country === r.country_code);
  const filtered = byCountry.filter(r => (!university || university === r.university_id) && includesQuery(query,r.full_name,r.student_code,r.phone,r.reference_no));
  const metrics: { title: string; rows: typeof rows; value?: string }[] = [
    { title: "Total Refunded Students", rows },
    ...(["INR", "USD"] as const).map(currency => {
      const members = rows.filter(row => row.currency === currency);
      const amount = members.reduce((sum, row) => sum + Math.round(row.refund_amount * 100), 0) / 100;
      return { title: `Total ${currency} Refunded`, rows: members, value: formatCurrency(amount, currency) };
    }),
    { title: "Refunded This Month", rows: rows.filter(row => row.refund_date.startsWith(month)) },
  ];
  return <div className="space-y-5">
    <header className="flex flex-wrap justify-between gap-3">
      <div className="min-w-0"><Heading className="text-[22px] font-bold tracking-tight sm:text-[26px]">Refunds</Heading><p className="mt-1 text-sm text-ink-3">{rows.length} refunded {rows.length === 1 ? "student" : "students"}</p></div>
      <div className="flex gap-2 max-sm:w-full [&>button]:max-sm:h-10 [&>button]:max-sm:flex-1"><Button variant="secondary" onClick={() => exportCsv(filtered)}><Download/>Export CSV</Button>
        <Button variant="secondary" disabled={refreshing} onClick={() => start(() => router.refresh())}><RefreshCw className={refreshing ? "animate-spin" : ""}/>Refresh</Button></div>
    </header>
    <div className="grid grid-cols-1 gap-3 min-[375px]:grid-cols-2 xl:grid-cols-4">
      {metrics.map(metric => (
        <KpiCard key={metric.title} title={metric.title} scope="All Universities" rows={metric.rows.map(refundKpiStudent)}
          className="min-w-0 rounded-xl border-line py-3.5 pl-3.5 shadow-card sm:py-4 sm:pl-4">
          <span className="block text-[13px] font-semibold text-ink-3">{metric.title}</span>
          <span className="figure mt-2 block break-words text-xl font-bold tabular-nums sm:mt-3 sm:text-2xl">{metric.value ?? metric.rows.length}</span>
        </KpiCard>
      ))}
    </div>
    <section className="rounded-xl border border-line bg-surface shadow-card">
      <div className="grid grid-cols-2 gap-2 border-b border-line p-3 sm:gap-3 sm:p-4 md:grid-cols-[2fr_1fr_1fr]">
        <SearchInput value={query} onChange={setQuery} placeholder="Name, TRV code, phone or reference" className="col-span-2 h-10 sm:h-8 md:col-span-1"/>
        <Select aria-label="Country filter" value={country} onChange={e => {setCountry(e.target.value);setUniversity("");}}><option value="">All countries</option>
          {Array.from(new Map(rows.map(r => [r.country_code,r.country_name]))).map(([id,name]) => <option key={id} value={id}>{name}</option>)}</Select>
        <Select aria-label="University filter" value={university} onChange={e => setUniversity(e.target.value)}><option value="">All universities</option>
          {Array.from(new Map(byCountry.map(r => [r.university_id,r.university_name]))).map(([id,name]) => <option key={id} value={id}>{name}</option>)}</Select>
      </div>
      <MobileOnly>
        <ul className="divide-y divide-line-soft">{filtered.map(r => <li key={r.id} className="space-y-2 px-3.5 py-3">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <Link href={"/students/"+r.student_id} className="min-w-0"><p className="truncate text-[14px] font-semibold text-ink">{r.full_name}</p>
              <p className="figure truncate text-[12px] text-ink-3">{r.student_code}</p></Link>
            <span className="figure shrink-0 text-right text-[14px] font-semibold text-ink">{formatCurrency(r.refund_amount,r.currency)}</span>
          </div>
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3">
            <span title={r.university_name} className="max-w-full truncate rounded bg-subtle px-2 py-0.5 font-medium text-ink-2">{r.university_short_name}</span>
            <span className="tabular-nums">{formatDate(r.refund_date)}</span>
            <span className="min-w-0 truncate">{r.refund_method} · {r.reference_no || "—"}</span>
          </p>
          {r.reason ? <p className="text-[12.5px] text-ink-2">{r.reason}</p> : null}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]">
            <span className="min-w-0 flex-1 truncate text-ink-3">By {r.processed_by}</span>
            <Link className="inline-flex h-9 items-center font-medium text-accent" href={"/students/"+r.student_id}>View Profile →</Link>
            {r.receipt_path && <a className="inline-flex h-9 items-center font-medium text-accent" href={"/refunds/"+r.id+"/receipt"} target="_blank" rel="noreferrer">View Receipt</a>}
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
