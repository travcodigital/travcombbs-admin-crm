"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { catalogSections } from "@/lib/settings";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const inputSchema = z.object({
  table: z.enum(Object.keys(catalogSections) as [keyof typeof catalogSections, ...(keyof typeof catalogSections)[]]), id: z.uuid(), updatedAt: z.iso.datetime({offset:true}),
  name: z.string().trim().min(1).max(250), active: z.boolean().optional(),
  amount: z.number().positive().multipleOf(0.01).optional(),
  currency: z.enum(["INR","USD","EUR","GEL","RUB"]).optional(),
});

export async function saveCatalogRecord(input: unknown) {
  await requireStaff();
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return {error:"Enter a valid name and fee amount."};
  const {table,id,updatedAt,name,active,amount,currency} = parsed.data;
  const sb = await createClient();
  // Narrow the table before constructing each update so PostgREST checks its columns.
  const update = table === "fee_structure_items"
    ? sb.from(table).update({ name, amount, currency })
    : table === "countries" || table === "universities" || table === "workflow_templates" || table === "fee_structures"
      ? sb.from(table).update({ name, is_active: active })
      : sb.from(table).update({ name });
  const {data,error} = await update.eq("id",id).eq("updated_at",updatedAt).select("id").maybeSingle();
  if (error) return {error:error.message};
  if (!data) return {error:"This record changed. Refresh Settings and retry."};
  revalidatePath("/settings");
  revalidatePath("/students","layout");
  return {error:null};
}
