import { DocumentTemplates } from "@/components/settings/document-templates";
import type { Metadata } from "next";
import { CatalogEditor } from "@/components/settings/catalog-editor";
import { catalogSections, type CatalogTable } from "@/lib/settings";
import { Settings } from "lucide-react";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Card, CardHeader } from "@/components/ui/card";
import { CurrencyDisplay } from "@/components/ui/currency-display";
import { StatusBadge } from "@/components/ui/status-badge";
import { DesktopOnly, MobileOnly, Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import type { CurrencyCode } from "@/types/database";
import { settingsTab } from "@/components/shell/nav";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { ForexCalculator } from "@/components/forex/forex-calculator";
import { RefundRegister } from "@/components/students/refund-register";
import { loadRefundRegister } from "@/lib/refunds";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage({searchParams}:{searchParams:Promise<{tab?:string}>}) {
  const staff = await requireStaff();
  const sp = await searchParams;
  // Old-style link to the Owner tab → its own (proxy- and server-guarded) route.
  if (sp.tab === "users") redirect("/settings/users");
  const supabase = await createClient();
  const tab = settingsTab(sp.tab);
  const tabs = <SettingsTabs active={tab} isOwner={staff.isOwner} />;
  // Forex Calculator and Refunds Register reuse their own components and loaders (moved here from the sidebar).
  if (tab === "forex") return <div className="space-y-4 sm:space-y-5"><h1 className="text-[22px] font-semibold max-sm:sr-only">Settings</h1>{tabs}<ForexCalculator embedded /></div>;
  if (tab === "refunds") {
    const { rows, month } = await loadRefundRegister();
    return <div className="space-y-4 sm:space-y-5"><h1 className="text-[22px] font-semibold max-sm:sr-only">Settings</h1>{tabs}<RefundRegister rows={rows} month={month} embedded /></div>;
  }
  if (tab === "documents") {
    const [stages,items] = await Promise.all([
      supabase.from("dms_stage_templates").select("*").order("sort_order").order("stage_number").throwOnError(),
      supabase.from("dms_item_templates").select("*").order("sort_order").order("id").throwOnError(),
    ]);
    return <div className="space-y-4 sm:space-y-5"><h1 className="text-[22px] font-semibold max-sm:sr-only">Settings</h1>{tabs}<DocumentTemplates stages={stages.data} items={items.data}/></div>;
  }
  const [{ data: universities }, sections] = await Promise.all([supabase.from("v_university_catalog").select("*").order("name").throwOnError(), Promise.all((Object.keys(catalogSections) as CatalogTable[]).map(async table => {
    const {data} = await supabase.from(table).select("*").order("name").throwOnError();
    return [table,data];
  }))]);
  const catalog = Object.fromEntries(sections);

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="max-sm:sr-only">
        <h1 className="text-[22px] font-semibold leading-7 text-ink">Settings</h1>
        <p className="mt-0.5 text-[13px] text-ink-3">Universities, workflow templates and fee structures</p>
      </div>
      {tabs}
      <CatalogEditor catalog={catalog}/>
      <Card>
        <CardHeader icon={<Settings />} title="Universities" description="Fee and workflow templates apply when a student is enrolled." />
        <MobileOnly>
          <ul className="divide-y divide-line-soft">
            {(universities ?? []).map((u) => (
              <li key={u.id} className="space-y-1.5 px-4 py-3.5">
                <div className="flex min-w-0 items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-[14px] font-semibold text-ink">{u.name}</p>
                    <p className="mt-0.5 text-[12.5px] text-ink-3">{u.code} · {u.country_name}</p>
                  </div>
                  <StatusBadge status={u.is_active ? "active" : "inactive"} />
                </div>
                <p className="truncate text-[12.5px] text-ink-2" title={u.workflow_name}>{u.workflow_name}</p>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-[12.5px] text-ink-3">
                  <span className="tabular">{u.step_count} steps · {u.document_count} docs · {u.fee_item_count} fees</span>
                  <span className="flex flex-wrap gap-x-2 font-medium">
                    {((Array.isArray(u.fee_totals) ? u.fee_totals : []) as { currency: CurrencyCode; total: number }[]).map((t) => (
                      <CurrencyDisplay key={t.currency} amount={Number(t.total)} currency={t.currency} className="text-ink" />
                    ))}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </MobileOnly>
        <DesktopOnly>
        <TableWrap>
          <Table className="min-w-[760px]">
            <THead>
              <tr>
                <Th>University</Th>
                <Th>Country</Th>
                <Th>Workflow</Th>
                <Th className="text-right">Steps · Docs · Fees</Th>
                <Th className="text-right">Total fees</Th>
                <Th className="text-right">Status</Th>
              </tr>
            </THead>
            <TBody>
              {(universities ?? []).map((u) => (
                <Tr key={u.id}>
                  <Td className="max-w-72">
                    <span className="block truncate font-medium text-ink" title={u.name}>
                      {u.name}
                    </span>
                    <span className="figure text-[11.5px] text-ink-3">{u.code}</span>
                  </Td>
                  <Td>{u.country_name}</Td>
                  <Td className="max-w-64">
                    <span className="block truncate" title={u.workflow_name}>
                      {u.workflow_name}
                    </span>
                  </Td>
                  <Td className="tabular text-right">
                    {u.step_count} · {u.document_count} · {u.fee_item_count}
                  </Td>
                  <Td className="text-right">
                    {((Array.isArray(u.fee_totals) ? u.fee_totals : []) as { currency: CurrencyCode; total: number }[]).map((t) => (
                      <CurrencyDisplay key={t.currency} amount={Number(t.total)} currency={t.currency} className="block text-ink" />
                    ))}
                  </Td>
                  <Td className="text-right">
                    <StatusBadge status={u.is_active ? "active" : "inactive"} />
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableWrap>
        </DesktopOnly>
      </Card>
    </div>
  );
}
