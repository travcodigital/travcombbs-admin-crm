"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { changeNameDiversionPerson, setTestScheduleStatus, updateDmsItem } from "@/lib/workflow-engine";

export async function editChecklist(input: Parameters<typeof updateDmsItem>[0]) {
  const result = await updateDmsItem(input);
  if (result.ok) { revalidatePath(`/students/${input.student}`); revalidatePath("/visa"); }
  return result;
}
// File registration lives in the /api/dms/files Route Handler (see lib/dms-upload.ts): a Server Action here queued
// behind page refreshes and blocked on a full student-page re-render, which left uploads spinning.
export async function setTestSchedule(input: Parameters<typeof setTestScheduleStatus>[0]) {
  const result = await setTestScheduleStatus(input);
  if (result.ok) { revalidatePath(`/students/${input.studentId}`); revalidatePath("/students", "layout"); }
  return result;
}
export async function setNameDiversionPerson(input: Parameters<typeof changeNameDiversionPerson>[0]) {
  const result = await changeNameDiversionPerson(input);
  if (result.ok) { revalidatePath(`/students/${input.p_student}`); revalidatePath("/visa"); }
  return result;
}
const name = z.string().trim().min(1).max(160);
const common = { sort_order:z.number().int(), is_active:z.boolean() };
const stageSchema = z.object({ ...common, stage_number:z.number().int().positive(), code:name, short_name:name, full_name:name });
const itemSchema = z.object({ ...common, stage_template_id:z.uuid(), parent_template_id:z.uuid().nullable(),
  title:name, tab_category:z.enum(["student","university","travco_internal"]), layout:z.enum(["legacy","georgia_v2","russia_v1"]).default("legacy"), is_folder:z.boolean(),
  requires_upload:z.boolean(), condition_rule:z.enum(["none","minor_only","non_goa_only","dmd_only"]) });
export async function saveDmsTemplate(kind:"stage"|"item", id:string|null, input:unknown) {
  await requireStaff();
  const db = await createClient();
  if (id && !z.uuid().safeParse(id).success) return "Invalid template.";
  if (kind === "stage") {
    const parsed = stageSchema.safeParse(input);
    if (!parsed.success) return "Enter a stage number and both stage names.";
    const table = db.from("dms_stage_templates");
    const {error} = await (id ? table.update(parsed.data).eq("id",id) : table.insert(parsed.data)).select("id").single();
    if (error) return error.message;
  } else {
    const parsed = itemSchema.safeParse(input);
    if (!parsed.success) return "Check the item name, stage and category.";
    const table = db.from("dms_item_templates");
    const {error} = await (id ? table.update(parsed.data).eq("id",id) : table.insert(parsed.data)).select("id").single();
    if (error) return error.message;
  }
  revalidatePath("/settings");
  return null;
}
export async function reorderTemplate(kind:"stage"|"item",id:string,direction:1|-1) {
  await requireStaff();
  const db = await createClient();
  const {error} = await db.rpc("move_dms_template",{p_kind:kind,p_id:id,p_direction:direction});
  if (!error) revalidatePath("/settings");
  return error?.message ?? null;
}
