import "server-only";

import { createClient } from "@/lib/supabase/server";
import { catalogSections, type CatalogTable } from "@/lib/settings";

/** Settings → Documents: checklist stage and item templates. A failed read throws (error boundary), never an empty list. */
export async function loadDocumentTemplates() {
  const supabase = await createClient();
  const [stages, items] = await Promise.all([
    supabase.from("dms_stage_templates").select("*").order("sort_order").order("stage_number").throwOnError(),
    supabase.from("dms_item_templates").select("*").order("sort_order").order("id").throwOnError(),
  ]);
  return { stages: stages.data, items: items.data };
}

/** Settings → Catalog: the university overview and every editable catalog table. */
export async function loadSettingsCatalog() {
  const supabase = await createClient();
  const [{ data: universities }, sections] = await Promise.all([
    supabase.from("v_university_catalog").select("*").order("name").throwOnError(),
    Promise.all((Object.keys(catalogSections) as CatalogTable[]).map(async (table) => {
      const { data } = await supabase.from(table).select("*").order("name").throwOnError();
      return [table, data] as const;
    })),
  ]);
  return { universities, catalog: Object.fromEntries(sections) };
}
