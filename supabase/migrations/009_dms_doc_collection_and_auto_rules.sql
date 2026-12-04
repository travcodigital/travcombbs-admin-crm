begin;

alter table public.dms_item_templates add column if not exists is_optional boolean not null default false;
alter table public.student_dms_items
  add column if not exists is_optional boolean not null default false,
  add column if not exists completed_before_exclusion boolean not null default false;
alter table public.students add column if not exists is_minor_override boolean not null default false;
grant insert(is_minor_override), update(is_minor_override) on public.students to authenticated;

create or replace function public.dms_condition_excluded(rule text, dob date, goa boolean, minor_override boolean)
returns boolean language sql stable set search_path='' as $$
  select case rule
    when 'minor_only' then not (minor_override or coalesce(dob > (now() at time zone 'Asia/Kolkata')::date - interval '18 years',false))
    when 'non_goa_only' then goa
    else false
  end
$$;

create or replace function public.sync_dms_residence() returns trigger
language plpgsql set search_path='' as $$
begin
  new.is_goa_resident := lower(trim(coalesce(new.state,''))) = 'goa';
  return new;
end $$;
drop trigger if exists sync_dms_residence on public.students;
create trigger sync_dms_residence before insert or update of state,is_goa_resident on public.students
for each row execute function public.sync_dms_residence();

-- Preserve the original folder row and its file/version references.
insert into public.dms_item_templates(stage_template_id,tab_category,title,is_folder,requires_upload,sort_order)
select s.id,'student','Document Collection',true,false,1
from public.dms_stage_templates s where s.stage_number=1 and not exists (
  select from public.dms_item_templates t where t.stage_template_id=s.id and t.tab_category='student'
    and t.parent_template_id is null and t.title='Document Collection'
);

update public.dms_item_templates t set is_folder=true,requires_upload=false,condition_rule='none'
from public.dms_stage_templates s where s.id=t.stage_template_id and s.stage_number=1
  and t.tab_category='student' and t.parent_template_id is null and t.title='Document Collection'
  and (not t.is_folder or t.requires_upload or t.condition_rule<>'none');

create temporary table if not exists dms_009_collection_seed (
  title text primary key, sort_order integer not null, is_optional boolean not null
) on commit drop;
insert into pg_temp.dms_009_collection_seed(title,sort_order,is_optional) values
  ('Student Passport',1,false), ('Class 10th Marksheet',2,false),
  ('Class 12th Marksheet',3,false), ('Class 12th Leaving Certificate',4,false),
  ('Birth Certificate',5,false), ('Aadhaar Card',6,false), ('PAN Card',7,false),
  ('Mother''s Aadhaar Card',8,false), ('Mother''s PAN Card',9,false),
  ('Father''s Aadhaar Card',10,false), ('Father''s PAN Card',11,false),
  ('Mother''s Passport',12,true), ('Father''s Passport',13,true)
on conflict(title) do nothing;
insert into public.dms_item_templates(stage_template_id,parent_template_id,tab_category,title,sort_order,is_optional)
select t.stage_template_id,t.id,'student',d.title,d.sort_order,d.is_optional
from public.dms_item_templates t join public.dms_stage_templates s on s.id=t.stage_template_id
cross join pg_temp.dms_009_collection_seed d
where s.stage_number=1 and t.tab_category='student' and t.parent_template_id is null
  and t.title='Document Collection'
  and not exists (select from public.dms_item_templates child where child.parent_template_id=t.id and child.title=d.title);

update public.dms_item_templates child
set is_optional=d.is_optional,requires_upload=true,condition_rule='none'
from public.dms_item_templates folder join public.dms_stage_templates s on s.id=folder.stage_template_id,
  pg_temp.dms_009_collection_seed d
where child.parent_template_id=folder.id and child.title=d.title and not child.is_folder
  and s.stage_number=1 and folder.tab_category='student' and folder.title='Document Collection'
  and (child.is_optional is distinct from d.is_optional or not child.requires_upload or child.condition_rule<>'none');

-- Reuse snapshots by title or template identity. Any files attached before
-- conversion stay on the folder and remain readable through their original paths.
update public.student_dms_items i set is_folder=true,requires_upload=false,condition_rule='none'
where i.stage_number=1 and i.tab_category='student' and i.parent_item_id is null
  and (i.title='Document Collection' or exists (
    select from public.dms_item_templates t join public.dms_stage_templates s on s.id=t.stage_template_id
    where t.id=i.template_item_id and s.stage_number=1 and t.title='Document Collection'
  )) and (not i.is_folder or i.requires_upload or i.condition_rule<>'none');

insert into public.student_dms_items
  (student_id,stage_number,stage_short_name,stage_full_name,tab_category,template_item_id,title,is_folder,requires_upload,condition_rule,sort_order)
select student.id,1,coalesce(stage.short_name,s.short_name),coalesce(stage.full_name,s.full_name),
  'student',t.id,t.title,true,false,'none',t.sort_order
from public.students student
join public.dms_stage_templates s on s.stage_number=1
join public.dms_item_templates t on t.stage_template_id=s.id and t.tab_category='student'
  and t.title='Document Collection' and t.parent_template_id is null
left join lateral jsonb_to_recordset(student.dms_stages) stage(stage_number integer,short_name text,full_name text)
  on stage.stage_number=1
where not exists (
  select from public.student_dms_items i where i.student_id=student.id and i.stage_number=1
    and i.tab_category='student' and i.parent_item_id is null and (i.template_item_id=t.id or i.title=t.title)
)
on conflict(student_id,template_item_id) do nothing;

insert into public.student_dms_items
  (student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,title,is_folder,requires_upload,condition_rule,sort_order,is_optional)
select i.student_id,1,i.stage_short_name,i.stage_full_name,i.id,'student',t.id,t.title,false,t.requires_upload,t.condition_rule,t.sort_order,t.is_optional
from public.student_dms_items i
join public.dms_stage_templates s on s.stage_number=1
join public.dms_item_templates folder on folder.stage_template_id=s.id and folder.tab_category='student'
  and folder.parent_template_id is null and folder.title='Document Collection'
join public.dms_item_templates t on t.parent_template_id=folder.id and t.is_active and not t.is_folder
join pg_temp.dms_009_collection_seed d on d.title=t.title
where i.stage_number=1 and i.tab_category='student' and i.is_folder and i.parent_item_id is null
  and (i.template_item_id=folder.id or i.title=folder.title)
  and not exists (select from public.student_dms_items child where child.parent_item_id=i.id and child.title=t.title)
on conflict(student_id,template_item_id) do nothing;

create or replace function public.dms_provision(sid uuid) returns void language plpgsql security definer set search_path='' as $$
declare s public.students;
begin
 select * into strict s from public.students where id=sid for update;
 if s.dms_stages is not null then return; end if;
 lock table public.dms_stage_templates,public.dms_item_templates in share mode;
 update public.students set dms_stages=(select coalesce(jsonb_agg(jsonb_build_object('stage_number',stage_number,'short_name',short_name,'full_name',full_name)
 order by sort_order,stage_number),'[]') from public.dms_stage_templates where is_active) where id=sid;
 with templates as materialized (
   select t.*,gen_random_uuid() snapshot_id,g.stage_number,g.short_name,g.full_name
   from public.dms_item_templates t join public.dms_stage_templates g on g.id=t.stage_template_id where t.is_active and g.is_active
 )
 insert into public.student_dms_items(id,student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,title,is_folder,requires_upload,condition_rule,status,sort_order,is_optional)
 select t.snapshot_id,s.id,t.stage_number,t.short_name,t.full_name,p.snapshot_id,t.tab_category,t.id,t.title,t.is_folder,t.requires_upload,t.condition_rule,
 case when public.dms_condition_excluded(t.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override) then 'not_applicable' else 'pending' end,t.sort_order,t.is_optional
 from templates t left join templates p on p.id=t.parent_template_id where t.parent_template_id is null or p.id is not null;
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
      if new.status='completed' and new.requires_upload and not old.completed_before_exclusion and not exists(
        select from public.student_dms_files where dms_item_id=new.id and is_current
      ) then perform public.fn_raise('FILE_REQUIRED','Upload a file before completing this item.'); end if;
      if new.condition_rule<>'none' and
        (new.status='not_applicable') is distinct from (
          select public.dms_condition_excluded(new.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override)
          from public.students s where s.id=new.student_id
        )
      then perform public.fn_raise('NOT_APPLICABLE','This document’s applicability follows the student profile.'); end if;
      if new.status='not_applicable' and not new.is_optional and new.stage_number=1 and exists(
        select from public.student_dms_items folder where folder.id=new.parent_item_id and folder.title='Document Collection'
      ) then perform public.fn_raise('REQUIRED_DOCUMENT','This registration document is required.'); end if;
    end if;
    perform public.fn_log_activity(new.student_id,'dms.status_updated','student_dms_item',new.id,
      jsonb_build_object('title',new.title,'from',old.status,'to',new.status));
  end if;
  return new;
end $$;

-- Repair flags on any matching child rows provisioned during a partial rollout.
update public.student_dms_items i
set is_optional=d.is_optional,requires_upload=true,condition_rule='none',
    status=case when not d.is_optional and i.status='not_applicable' then 'pending' else i.status end
from public.student_dms_items folder, pg_temp.dms_009_collection_seed d
where i.parent_item_id=folder.id and i.title=d.title and not i.is_folder
  and folder.stage_number=1 and folder.tab_category='student' and folder.title='Document Collection'
  and (i.is_optional is distinct from d.is_optional or not i.requires_upload or i.condition_rule<>'none'
    or (not d.is_optional and i.status='not_applicable'));

create or replace function public.recalculate_dms_conditions(p_student uuid) returns void
language sql security definer set search_path='' as $$
  with eligibility as (
    select i.id,public.dms_condition_excluded(i.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override) as excluded
    from public.students s join public.student_dms_items i on i.student_id=s.id
    where s.id=p_student and not i.is_folder and not i.is_activation_payment and i.condition_rule<>'none'
  )
  update public.student_dms_items i
  set status=case when eligibility.excluded then 'not_applicable'
    when i.completed_before_exclusion then 'completed' else 'pending' end,
    completed_before_exclusion=eligibility.excluded and i.status='completed'
  from eligibility
  where i.id=eligibility.id and eligibility.excluded is distinct from (i.status='not_applicable')
$$;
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
      and not is_folder and not is_optional and (is_activation_payment or status<>'not_applicable')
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
create or replace function public.dms_student_change() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    perform public.dms_provision(new.id);
  else
    perform public.recalculate_dms_conditions(new.id);
    if new.is_minor_override is distinct from old.is_minor_override then
      perform public.fn_log_activity(new.id,'student.updated','student',new.id,jsonb_build_object('fields',jsonb_build_array('is_minor_override')));
    end if;
  end if;
  return new;
end $$;

drop trigger if exists provision_dms on public.students;
create trigger provision_dms after insert or update of date_of_birth,state,is_minor_override on public.students
for each row execute function public.dms_student_change();

update public.students set state=state
where is_goa_resident is distinct from (lower(trim(coalesce(state,'')))='goa');
select public.recalculate_dms_conditions(id) from public.students;

revoke all on function public.sync_dms_residence(),public.recalculate_dms_conditions(uuid),
  public.dms_condition_excluded(text,date,boolean,boolean) from public,anon,authenticated;
commit;
