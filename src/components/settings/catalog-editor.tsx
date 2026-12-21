"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { catalogSections, type CatalogRecord, type CatalogTable } from "@/lib/settings";
import { saveCatalogRecord } from "@/app/actions/settings";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";

export function CatalogEditor({ catalog }: { catalog: Partial<Record<CatalogTable,CatalogRecord[]>> }) {
  const [table,setTable] = useState<CatalogTable>("countries");
  const [id,setId] = useState("");
  const [pending,start] = useTransition();
  const rows = catalog[table] ?? [];
  const row = rows.find(r => r.id === id) ?? rows[0];
  return <section className="space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
    <h2 className="font-semibold">Manage settings</h2>
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="Configuration" htmlFor="catalog-section"><Select id="catalog-section" value={table} onChange={e => { setTable(e.target.value as CatalogTable); setId(""); }}>
        {Object.entries(catalogSections).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</Select></Field>
      <Field label="Record" htmlFor="catalog-record"><Select id="catalog-record" value={row?.id ?? ""} onChange={e => setId(e.target.value)}>
        {rows.map(r => <option key={r.id} value={r.id}>{r.name} · {r.code ?? "v"+r.version} · {r.id.slice(0,8)}</option>)}</Select></Field>
    </div>
    {row && <form key={row.id+row.updated_at} className="flex flex-wrap items-end gap-3 sm:gap-4" onSubmit={e => {
      e.preventDefault();
      const fields = new FormData(e.currentTarget);
      start(async () => {
        const result = await saveCatalogRecord({table,id:row.id,updatedAt:row.updated_at,name:fields.get("name"),
          active: row.is_active === undefined ? undefined : fields.get("active")==="on",
          amount: row.amount === undefined ? undefined : Number(fields.get("amount")), currency:fields.get("currency") ?? undefined});
        if(result.error) toast.error(result.error); else toast.success("Settings saved");
      });
    }}>
      <Field label="Name" htmlFor="catalog-name" className="w-full sm:w-auto sm:min-w-52 sm:flex-1"><Input required id="catalog-name" name="name" defaultValue={row.name}/></Field>
      {row.amount !== undefined && <>
        <Field label="Amount" htmlFor="fee-amount" className="min-w-0 flex-1 sm:flex-none"><Input required id="fee-amount" name="amount" type="number" inputMode="decimal" min="0.01" step="0.01" defaultValue={row.amount} className="figure"/></Field>
        <Field label="Currency" htmlFor="fee-currency" className="max-sm:w-28 max-sm:shrink-0"><Select id="fee-currency" name="currency" defaultValue={row.currency}>{["INR","USD","EUR","GEL","RUB"].map(c => <option key={c}>{c}</option>)}</Select></Field>
      </>}
      {row.is_active !== undefined && <label className="flex h-10 items-center max-sm:h-6 max-sm:w-full gap-2 text-sm sm:h-9"><input type="checkbox" name="active" defaultChecked={row.is_active} className="size-4"/>Active</label>}
      <Button type="submit" disabled={pending} className="max-sm:h-11 max-sm:w-full">{pending ? "Saving…" : "Save changes"}</Button>
    </form>}
  </section>;
}
