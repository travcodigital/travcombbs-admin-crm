"use client";

import { useEffect, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { FilterButton, FilterChips, FilterSheet, SheetChoices, SheetField } from "@/components/ui/filter-sheet";
import { SearchInput } from "@/components/ui/search-input";
import { cn, formatDateIN } from "@/lib/utils";

/**
 * Filter bar for the Deleted Students Log. Dates apply once a full DD/MM/YYYY is entered (Reset clears them). State lives in the URL (?q, deletedBy, from, to); the server loader
 * validates every value again (requireOwner + schema), so nothing here is trusted.
 */
export function DeletedLogFilters({ deleters }: { deleters: { id: string; name: string; email: string }[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [sheet, setSheet] = useState(false);

  const apply = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    next.delete("page");
    const qs = next.toString();
    start(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };

  // Debounced search (name / TRV ID).
  useEffect(() => {
    if ((params.get("q") ?? "") === q.trim()) return;
    const t = setTimeout(() => apply({ q: q.trim() }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- apply reads the latest params; re-run only on typing
  }, [q]);

  const deletedBy = params.get("deletedBy") ?? "";
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const filtered = Boolean(params.get("q") || deletedBy || from || to);

  const chips = [
    deletedBy && { key: "by", label: deleters.find((d) => d.id === deletedBy)?.name ?? "Deleted by", onRemove: () => apply({ deletedBy: "" }) },
    from && { key: "from", label: `From ${formatDateIN(from)}`, onRemove: () => apply({ from: "" }) },
    to && { key: "to", label: `To ${formatDateIN(to)}`, onRemove: () => apply({ to: "" }) },
  ].filter((c) => c !== "");

  return (<>
    {/* Phones: search + Filters in one row; the user and date range live in the sheet. */}
    <div className={cn("space-y-3 sm:hidden", pending && "opacity-80")} aria-busy={pending}>
      <div className="flex items-center gap-2">
        <SearchInput value={q} onChange={setQ} placeholder="Student name or TRV ID" className="h-10 flex-1" />
        <FilterButton count={chips.length} onClick={() => setSheet(true)} />
      </div>
      <FilterChips items={chips} />
      <FilterSheet open={sheet} onClose={() => setSheet(false)} count={chips.length} results="Show results" onClear={() => apply({ deletedBy: "", from: "", to: "" })}>
        <SheetField label="Deleted by">
          <SheetChoices options={deleters.map((d) => ({ value: d.id, label: d.name }))} selected={new Set([deletedBy])} onToggle={(v) => apply({ deletedBy: v === deletedBy ? "" : v })} />
        </SheetField>
        <div className="grid grid-cols-2 gap-3">
          <SheetField label="From"><IndianDateInput aria-label="From date" value={from} max={to || undefined} onChange={(iso) => { if (iso && iso !== from) apply({ from: iso }); }} inputClassName="h-11" /></SheetField>
          <SheetField label="To"><IndianDateInput aria-label="To date" value={to} min={from || undefined} onChange={(iso) => { if (iso && iso !== to) apply({ to: iso }); }} inputClassName="h-11" /></SheetField>
        </div>
      </FilterSheet>
    </div>
    <div className={cn("hidden gap-2 sm:grid sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-center", pending && "opacity-80")} aria-busy={pending}>
      <SearchInput value={q} onChange={setQ} placeholder="Search student name or TRV ID" className="h-9 sm:col-span-2 lg:w-72" />
      <Select aria-label="Deleted by" value={deletedBy} onChange={(e) => apply({ deletedBy: e.target.value })} className="h-9 lg:w-56">
        <option value="">All deleting users</option>
        {deleters.map((d) => (
          <option key={d.id} value={d.id}>{d.name}{d.name !== d.email ? ` · ${d.email}` : ""}</option>
        ))}
      </Select>
      <div className="grid grid-cols-2 gap-2 lg:flex lg:items-center">
        <IndianDateInput aria-label="From date" value={from} max={to || undefined} onChange={(iso) => { if (iso && iso !== from) apply({ from: iso }); }}
          inputClassName="h-9" className="min-w-0 lg:w-40" />
        <IndianDateInput aria-label="To date" value={to} min={from || undefined} onChange={(iso) => { if (iso && iso !== to) apply({ to: iso }); }}
          inputClassName="h-9" className="min-w-0 lg:w-40" />
      </div>
      <Button variant="ghost" size="sm" disabled={!filtered && !q} onClick={() => { setQ(""); start(() => router.replace(pathname, { scroll: false })); }}
        className="h-9 justify-self-start">
        <RotateCcw /> Reset
      </Button>
    </div>
  </>);
}
