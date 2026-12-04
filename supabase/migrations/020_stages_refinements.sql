-- 020 · Stages refinements. Idempotent and data-preserving (no deletes, item ids and files untouched).
--   1. Stage 02 Payment Proof moves from Travco Internal → Student (template + every student snapshot).
--      Item ids, files and storage paths are unchanged (storage paths are keyed by item id).
--   2. Stage 04 Visa Doc gains a minor-only "Birth Certificate Apostille" (template + every student snapshot
--      that has a Visa Doc folder). Applicability comes from dms_condition_excluded (DOB / Mark as Minor), so
--      adults get it as not_applicable (hidden, never counted) and recalculate_dms_conditions keeps it in sync.
--      Students whose Stage 04 was already complete receive it as optional so their progress never regresses.
begin;

-- ---------------------------------------------------------------- 1. Payment Proof → Student
update public.dms_item_templates t set tab_category='student'
from public.dms_stage_templates s
where t.stage_template_id=s.id and s.stage_number=2 and t.title='Payment Proof' and t.tab_category='travco_internal'
  and t.parent_template_id is null and not t.is_folder
  and not exists(select from public.dms_item_templates c where c.parent_template_id=t.id);

update public.student_dms_items i set tab_category='student'
where i.stage_number=2 and i.title='Payment Proof' and i.tab_category='travco_internal'
  and i.parent_item_id is null and not i.is_folder
  and not exists(select from public.student_dms_items c where c.parent_item_id=i.id);

-- ---------------------------------------------------------------- 2. Birth Certificate Apostille (minor only)
insert into public.dms_item_templates(stage_template_id,parent_template_id,tab_category,title,sort_order,condition_rule,requires_upload)
select f.stage_template_id,f.id,f.tab_category,'Birth Certificate Apostille',
  coalesce((select max(c.sort_order) from public.dms_item_templates c where c.parent_template_id=f.id),0)+1,'minor_only',true
from public.dms_item_templates f join public.dms_stage_templates s on s.id=f.stage_template_id
where s.stage_number=4 and f.is_folder and f.title='Visa Doc' and f.is_active
  and not exists(select from public.dms_item_templates c where c.parent_template_id=f.id and c.title='Birth Certificate Apostille');

insert into public.student_dms_items(student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,
  template_item_id,title,is_folder,requires_upload,condition_rule,status,sort_order,is_optional)
select folder.student_id,folder.stage_number,folder.stage_short_name,folder.stage_full_name,folder.id,folder.tab_category,
  t.id,t.title,false,true,'minor_only',
  case when public.dms_condition_excluded('minor_only',st.date_of_birth,st.is_goa_resident,st.is_minor_override)
    then 'not_applicable' else 'pending' end,
  t.sort_order,
  exists(select from public.student_stage_progress p where p.student_id=folder.student_id and p.stage_number=4 and p.status='completed')
from public.student_dms_items folder
join public.students st on st.id=folder.student_id
join public.dms_item_templates t on t.title='Birth Certificate Apostille' and t.condition_rule='minor_only'
join public.dms_item_templates tf on tf.id=t.parent_template_id and tf.title='Visa Doc'
join public.dms_stage_templates ts on ts.id=tf.stage_template_id and ts.stage_number=4
where folder.stage_number=4 and folder.is_folder and folder.title='Visa Doc' and not folder.is_archived
  and not exists(select from public.student_dms_items c where c.student_id=folder.student_id and c.stage_number=4
    and (c.template_item_id=t.id or (c.parent_item_id=folder.id and c.title='Birth Certificate Apostille')))
on conflict(student_id,template_item_id) do nothing;

commit;
