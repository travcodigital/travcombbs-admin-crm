begin;

alter table public.dms_item_templates add column if not exists is_activation_payment boolean not null default false;
update public.dms_item_templates set is_activation_payment=true
where title='Initial Payment – ₹50,000' and not is_folder and not is_activation_payment;

alter table public.student_dms_items add column if not exists is_activation_payment boolean not null default false;
-- Prefer the seeded template identity, retaining existing snapshots even after a rename.
update public.student_dms_items i set is_activation_payment=true
where i.stage_number=1 and i.tab_category='student' and not i.is_folder and not i.is_activation_payment and (
  i.title='Initial Payment – ₹50,000' or i.template_item_id in (
    select id from public.dms_item_templates where is_activation_payment
  )
);

-- Guarantee a payment task even when the original template was removed or moved.
create or replace function public.ensure_activation_item(p_student uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.student_dms_items where student_id=p_student and is_activation_payment) then
    insert into public.student_dms_items
      (student_id,stage_number,stage_short_name,stage_full_name,tab_category,title,is_folder,requires_upload,condition_rule,sort_order,is_activation_payment)
    values (p_student,1,'Registration','Registration & Onboarding','student','Initial Payment – ₹50,000',false,false,'none',2,true);
  end if;
end $$;
create or replace function public.sync_admission_activation() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    -- The existing provision_dms trigger also runs on insert.
    perform public.dms_provision(new.id);
    update public.student_dms_items set is_activation_payment=true
    where student_id=new.id and stage_number=1 and tab_category='student'
      and not is_folder and not is_activation_payment and template_item_id in (select id from public.dms_item_templates where is_activation_payment);
    perform public.ensure_activation_item(new.id);
  end if;
  if new.gate0_cleared_at is not null then
    update public.student_dms_items set status='completed'
    where student_id=new.id and is_activation_payment and status<>'completed';
  end if;
  return null;
end $$;

create or replace function public.dms_item_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.assigned_to is distinct from old.assigned_to and new.assigned_to is not null
    and not exists(select from public.profiles where id=new.assigned_to and is_active)
  then perform public.fn_raise('INACTIVE_ASSIGNEE','Select an active staff member.'); end if;
  if new.status is distinct from old.status then
    if new.is_folder then perform public.fn_raise('INVALID_STATE','Folder progress is calculated from its documents.'); end if;
    if new.is_activation_payment then
      if new.status <> (case when exists(select from public.students where id=new.student_id and gate0_cleared_at is not null) then 'completed' else 'pending' end) then perform public.fn_raise('PAYMENT_REQUIRED','The verified Admission Fee controls this task.'); end if;
    else
      if new.status='completed' and new.requires_upload and not exists(
        select from public.student_dms_files where dms_item_id=new.id and is_current
      ) then perform public.fn_raise('FILE_REQUIRED','Upload a file before completing this item.'); end if;
      if new.status<>'not_applicable' and exists(
        select from public.students s where s.id=new.student_id
          and public.dms_excluded(new.condition_rule,s.date_of_birth,s.is_goa_resident)
      ) and not exists(select from public.student_dms_files where dms_item_id=new.id)
      then perform public.fn_raise('NOT_APPLICABLE','This document does not apply to this student.'); end if;
    end if;
    perform public.fn_log_activity(new.student_id,'dms.status_updated','student_dms_item',new.id,
      jsonb_build_object('title',new.title,'from',old.status,'to',new.status));
  end if;
  return new;
end $$;
select public.ensure_activation_item(id) from public.students;
update public.student_dms_items i set status='completed'
from public.students s where i.student_id=s.id and i.is_activation_payment
  and s.gate0_cleared_at is not null and i.status<>'completed';
update public.student_dms_items i set status='pending'
from public.students s where i.student_id=s.id and i.is_activation_payment
  and s.gate0_cleared_at is null and i.status<>'pending';
drop trigger if exists sync_admission_activation on public.students;
create trigger sync_admission_activation after insert or update of gate0_cleared_at on public.students
for each row execute function public.sync_admission_activation();

create or replace view public.student_stage_progress with (security_invoker=true) as
with counts as (
  select s.id as student_id, s.gate0_cleared_at is not null as activated, stages.stage_number,
    coalesce(snapshot.short_name,stages.short_name) as short_name,
    coalesce(snapshot.full_name,stages.full_name) as full_name,
    tally.completed_items, tally.applicable_items
  from public.students s
  cross join (values
   (1,'Registration','Registration & Onboarding'),
   (2,'Application & Payment','Application & Payment Processing'),
   (3,'Admission & Docs','Admission & Documentation'),
   (4,'Visa Application','Visa Application & Submission'),
   (5,'Visa Approval','Visa Approval & Finalisation'),
   (6,'Pre-Departure','Pre-Departure & Travel Readiness')
  ) stages(stage_number,short_name,full_name)
  left join lateral jsonb_to_recordset(s.dms_stages) as snapshot(stage_number int,short_name text,full_name text)
    on snapshot.stage_number=stages.stage_number
  cross join lateral (
    select count(*) filter(where status='completed' and (not is_activation_payment or s.gate0_cleared_at is not null))::int as completed_items,
      count(*)::int as applicable_items
    from public.student_dms_items i where i.student_id=s.id and i.stage_number=stages.stage_number
      and not is_folder and (is_activation_payment or status<>'not_applicable')
  ) tally
)
select *, case
  when not activated or coalesce(bool_or(completed_items<applicable_items) over (
    partition by student_id order by stage_number rows between unbounded preceding and 1 preceding
  ),false) then 'locked'
  when completed_items=applicable_items then 'completed'
  else 'in_progress' end as status,
  case when applicable_items=0 then 0 else round(100.0*completed_items/applicable_items)::int end as progress_pct
from counts;
revoke all on public.student_stage_progress from public,anon,authenticated;
grant select on public.student_stage_progress to authenticated;

create or replace function public.get_student_dms(p_student uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  with stages as materialized (select * from public.student_stage_progress where student_id=p_student)
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(i order by i.sort_order,i.id) from public.student_dms_items i where i.student_id=p_student),'[]'),
    'files',coalesce((select jsonb_agg(f order by f.uploaded_at desc,f.id) from public.student_dms_files f where f.student_id=p_student),'[]'),
    'stages',coalesce((select jsonb_agg(s order by s.stage_number) from stages s),'[]'),
    'progress',(select jsonb_build_object('activated',coalesce(bool_or(activated),false),
      'completed_items',coalesce(sum(completed_items),0),'applicable_items',coalesce(sum(applicable_items),0),
      'progress_pct',coalesce(round(100.0*sum(completed_items)/nullif(sum(applicable_items),0)),0)) from stages)
  )
$$;
-- All checklist writes serialize with payment confirmation and profile changes.
revoke update(status,assigned_to,remarks) on public.student_dms_items from authenticated;
create or replace function public.edit_admission_item(p_student uuid,p_item uuid,p_changes jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare item public.student_dms_items;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  perform 1 from public.students where id=p_student for update;
  select * into item from public.student_dms_items where id=p_item and student_id=p_student;
  if not found then perform public.fn_raise('NOT_FOUND','Checklist item not found.'); end if;
  if not exists(select from public.student_stage_progress where student_id=p_student and stage_number=item.stage_number and status<>'locked')
  then perform public.fn_raise('STAGE_LOCKED','Complete the previous stage before editing this checklist.'); end if;
  if item.is_activation_payment and p_changes ? 'status'
  then perform public.fn_raise('PAYMENT_REQUIRED','The verified Admission Fee controls this task.'); end if;
  update public.student_dms_items set
    status=coalesce(p_changes->>'status',status),
    assigned_to=case when p_changes ? 'assigned_to' then (p_changes->>'assigned_to')::uuid else assigned_to end,
    remarks=case when p_changes ? 'remarks' then p_changes->>'remarks' else remarks end
  where id=p_item;
  return p_item;
end $$;
revoke all on function public.edit_admission_item(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.edit_admission_item(uuid,uuid,jsonb) to authenticated;

drop policy if exists dms_upload on storage.objects;
create policy dms_upload on storage.objects for insert to authenticated with check (
  bucket_id='student-documents' and exists (
    select from public.student_dms_items i join public.student_stage_progress s
      on s.student_id=i.student_id and s.stage_number=i.stage_number
    where i.id=public.try_uuid(split_part(name,'/',5)) and s.status<>'locked'
      and not i.is_folder and i.status<>'not_applicable' and public.dms_path_matches(name,i)
  )
);
create or replace function public.register_dms_file(p_item uuid,p_path text,p_name text,p_mime text,p_size bigint,p_replace uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare i public.student_dms_items; prev public.student_dms_files; fid uuid:=gen_random_uuid();
begin
 if not public.is_staff() then raise exception 'Active staff required'; end if;
 -- Lock in student → item order, shared with DOB/residency re-evaluation.
 perform 1 from public.students where id=(select student_id from public.student_dms_items where id=p_item) for update;
 select * into strict i from public.student_dms_items where id=p_item for update;
 if not exists(select from public.student_stage_progress where student_id=i.student_id and stage_number=i.stage_number and status<>'locked')
 then perform public.fn_raise('STAGE_LOCKED','Complete the previous stage before uploading files.'); end if;
 if i.is_folder or i.status='not_applicable' or not public.dms_path_matches(p_path,i)
 or not exists(select from storage.objects where bucket_id='student-documents' and name=p_path)
 then perform public.fn_raise('FILE_REQUIRED','Upload a file for this document first.'); end if;
 if p_replace is not null then
   select * into prev from public.student_dms_files where id=p_replace and dms_item_id=i.id and is_current for update;
   if not found then perform public.fn_raise('STALE_VERSION','This file has already changed. Refresh and retry.'); end if;
   update public.student_dms_files set is_current=false,replaced_by_file_id=fid where id=p_replace;
 end if;
 insert into public.student_dms_files(id,dms_item_id,student_id,file_name,storage_path,mime_type,file_size,version_number,uploaded_by)
 values(fid,i.id,i.student_id,p_name,p_path,p_mime,p_size,coalesce(prev.version_number,0)+1,auth.uid());
 perform public.fn_log_activity(i.student_id,case when p_replace is null then 'dms.uploaded' else 'dms.replaced' end,'student_dms_file',fid,
 jsonb_build_object('title',i.title,'file',p_name,'previous_file_id',p_replace));
 return fid;
end $$;
revoke all on function public.ensure_activation_item(uuid),public.sync_admission_activation() from public,anon,authenticated;
commit;
