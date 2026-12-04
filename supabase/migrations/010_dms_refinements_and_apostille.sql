begin;

alter table public.dms_item_templates add column if not exists special_kind text;
alter table public.student_dms_items
  add column if not exists special_kind text,
  add column if not exists person text,
  add column if not exists is_archived boolean not null default false,
  add column if not exists apostille_status text not null default 'pending';
alter table public.student_dms_files add column if not exists file_kind text not null default 'original';

do $$ begin
  if not exists(select from pg_constraint where conrelid='public.student_dms_items'::regclass and conname='dms_apostille_status_check') then
    alter table public.student_dms_items add constraint dms_apostille_status_check check(apostille_status in ('pending','apostille'));
  end if;
  if not exists(select from pg_constraint where conrelid='public.student_dms_files'::regclass and conname='dms_file_kind_check') then
    alter table public.student_dms_files add constraint dms_file_kind_check check(file_kind in ('original','apostille'));
  end if;
  if not exists(select from pg_constraint where conrelid='public.student_dms_items'::regclass and conname='dms_person_check') then
    alter table public.student_dms_items add constraint dms_person_check check(person is null or (person in ('Child','Mother','Father') and parent_item_id is not null));
  end if;
end $$;
create unique index if not exists dms_person_per_item on public.student_dms_items(parent_item_id,person) where person is not null;

create temporary table if not exists dms_010_stages(number integer primary key, name text not null) on commit drop;
insert into pg_temp.dms_010_stages values (1,'Onboarding'),(2,'Payment Processing'),(3,'Documentation'),
 (4,'Visa Application'),(5,'Visa Approval'),(6,'Pre-Departure') on conflict do nothing;

update public.dms_stage_templates s set short_name=n.name,full_name=n.name from pg_temp.dms_010_stages n
where s.stage_number=n.number and (s.short_name,s.full_name) is distinct from (n.name,n.name);
update public.student_dms_items i set stage_short_name=n.name,stage_full_name=n.name from pg_temp.dms_010_stages n
where i.stage_number=n.number and (i.stage_short_name,i.stage_full_name) is distinct from (n.name,n.name);
with renamed as (
  select s.id, jsonb_agg(case when n.name is null then entry else entry || jsonb_build_object('short_name',n.name,'full_name',n.name) end order by position) stages
  from public.students s cross join lateral jsonb_array_elements(s.dms_stages) with ordinality as e(entry,position)
  left join pg_temp.dms_010_stages n on n.number=(entry->>'stage_number')::integer
  group by s.id
)
update public.students s set dms_stages=r.stages from renamed r where s.id=r.id and s.dms_stages is distinct from r.stages;

create temporary table if not exists dms_010_moves(
  stage integer, old_title text, old_tab text, title text, tab text, position integer, primary key(stage,old_title,old_tab)
) on commit drop;
insert into pg_temp.dms_010_moves values
 (2,'First Instalment','student','First Instalment Receipt','student',null),
 (2,'Payment Proof','student','Payment Proof','travco_internal',null),
 (3,'EQE Application','university','EQE Application','travco_internal',null),
 (5,'Visa Payment','student','Visa Payment Receipt','travco_internal',null),
 (6,'Second Instalment','student','Second Instalment Receipt','student',1),
 (6,'Hostel','student','Hostel Receipt','student',2) on conflict do nothing;

-- Match existing students by template ID as well as their frozen snapshot labels.
update public.student_dms_items i set title=m.title,tab_category=m.tab,sort_order=coalesce(m.position,i.sort_order)
from pg_temp.dms_010_moves m
where i.stage_number=m.stage and not i.is_folder and (
  (i.title=m.old_title and i.tab_category=m.old_tab) or exists (
    select from public.dms_item_templates t join public.dms_stage_templates s on s.id=t.stage_template_id
    where t.id=i.template_item_id and s.stage_number=m.stage and t.title=m.old_title and t.tab_category=m.old_tab
  )
) and (i.title,i.tab_category,i.sort_order) is distinct from (m.title,m.tab,coalesce(m.position,i.sort_order));
update public.dms_item_templates t set title=m.title,tab_category=m.tab,sort_order=coalesce(m.position,t.sort_order)
from pg_temp.dms_010_moves m join public.dms_stage_templates s on s.stage_number=m.stage
where t.stage_template_id=s.id and t.title=m.old_title and t.tab_category=m.old_tab and not t.is_folder
  and (t.title,t.tab_category,t.sort_order) is distinct from (m.title,m.tab,coalesce(m.position,t.sort_order));

-- Lift any children out of a custom Affidavit wrapper before retiring it.
update public.student_dms_items child set parent_item_id=affidavit.parent_item_id
from public.student_dms_items affidavit
where child.parent_item_id=affidavit.id and affidavit.stage_number=4 and affidavit.tab_category='student'
  and affidavit.title='Affidavit';
update public.dms_item_templates child set parent_template_id=affidavit.parent_template_id
from public.dms_item_templates affidavit join public.dms_stage_templates s on s.id=affidavit.stage_template_id
where child.parent_template_id=affidavit.id and s.stage_number=4 and affidavit.tab_category='student'
  and affidavit.title='Affidavit';

create temporary table if not exists dms_010_departure(title text primary key, position integer) on commit drop;
insert into pg_temp.dms_010_departure values ('Second Instalment Receipt',1),('Hostel Receipt',2),
 ('TRC Payment Receipt',3),('Flight Ticket',4),('Documentation Payment Receipt',5) on conflict do nothing;
update public.student_dms_items i set is_archived=true
where not i.is_archived and (
  (i.stage_number=4 and i.tab_category='student' and i.title='Affidavit') or
  (i.stage_number=6 and (i.tab_category='travco_internal' or
    (i.tab_category='student' and (i.parent_item_id is not null or i.is_folder or not exists(select from pg_temp.dms_010_departure d where d.title=i.title)))))
);
update public.dms_item_templates t set is_active=false
from public.dms_stage_templates s where s.id=t.stage_template_id and t.is_active and (
  (s.stage_number=4 and t.tab_category='student' and t.title='Affidavit') or
  (s.stage_number=6 and (t.tab_category='travco_internal' or
    (t.tab_category='student' and (t.parent_template_id is not null or t.is_folder or not exists(select from pg_temp.dms_010_departure d where d.title=t.title)))))
);

insert into public.dms_item_templates(stage_template_id,tab_category,title,sort_order)
select s.id,'student',d.title,d.position from public.dms_stage_templates s cross join pg_temp.dms_010_departure d
where s.stage_number=6 and not exists (
  select from public.dms_item_templates t where t.stage_template_id=s.id and t.tab_category='student'
    and t.title=d.title and t.parent_template_id is null and not t.is_folder
);
update public.dms_item_templates t set is_active=true,sort_order=d.position
from public.dms_stage_templates s,pg_temp.dms_010_departure d
where t.stage_template_id=s.id and s.stage_number=6 and t.tab_category='student' and t.parent_template_id is null
  and not t.is_folder and t.title=d.title and (not t.is_active or t.sort_order<>d.position);
insert into public.student_dms_items(student_id,stage_number,stage_short_name,stage_full_name,tab_category,template_item_id,title,
 is_folder,requires_upload,condition_rule,sort_order)
select s.id,6,'Pre-Departure','Pre-Departure','student',t.id,d.title,false,true,'none',d.position
from public.students s cross join pg_temp.dms_010_departure d
join public.dms_stage_templates stage on stage.stage_number=6
join public.dms_item_templates t on t.stage_template_id=stage.id and t.tab_category='student'
  and t.title=d.title and t.parent_template_id is null and not t.is_folder
where not exists (select from public.student_dms_items i where i.student_id=s.id and i.stage_number=6
  and i.tab_category='student' and i.title=d.title and not i.is_archived)
on conflict(student_id,template_item_id) do nothing;

create temporary table if not exists dms_010_special(stage integer,title text,kind text,primary key(stage,title)) on commit drop;
insert into pg_temp.dms_010_special values (1,'Student Passport','student_passport'),
 (1,'Class 10th Marksheet','marksheet'),(1,'Class 12th Marksheet','marksheet'),(4,'Name Diversion','name_diversion') on conflict do nothing;
update public.dms_item_templates t set special_kind=k.kind,requires_upload=case when k.kind='name_diversion' then false else t.requires_upload end
from public.dms_stage_templates s,pg_temp.dms_010_special k
where t.stage_template_id=s.id and s.stage_number=k.stage and t.tab_category='student' and t.title=k.title
  and (t.special_kind is distinct from k.kind or (k.kind='name_diversion' and t.requires_upload));
update public.student_dms_items i set special_kind=k.kind,requires_upload=case when k.kind='name_diversion' then false else i.requires_upload end
from pg_temp.dms_010_special k
where i.stage_number=k.stage and i.tab_category='student' and (i.title=k.title or exists(
  select from public.dms_item_templates t where t.id=i.template_item_id and t.special_kind=k.kind and t.title=k.title
)) and (i.special_kind is distinct from k.kind or (k.kind='name_diversion' and i.requires_upload));

create or replace function public.ensure_activation_item(p_student uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.student_dms_items where student_id=p_student and is_activation_payment) then
    insert into public.student_dms_items
      (student_id,stage_number,stage_short_name,stage_full_name,tab_category,title,is_folder,requires_upload,condition_rule,sort_order,is_activation_payment)
    select p_student,1,coalesce(stage.short_name,'Onboarding'),coalesce(stage.full_name,'Onboarding'),
      'student','Initial Payment – ₹50,000',false,false,'none',2,true
    from public.students s left join lateral jsonb_to_recordset(s.dms_stages) stage(stage_number int,short_name text,full_name text)
      on stage.stage_number=1 where s.id=p_student;
  end if;
end $$;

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
 insert into public.student_dms_items(id,student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,title,is_folder,requires_upload,condition_rule,status,sort_order,is_optional,special_kind)
 select t.snapshot_id,s.id,t.stage_number,t.short_name,t.full_name,p.snapshot_id,t.tab_category,t.id,t.title,t.is_folder,t.requires_upload,t.condition_rule,
 case when public.dms_condition_excluded(t.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override) then 'not_applicable' else 'pending' end,t.sort_order,t.is_optional,t.special_kind
 from templates t left join templates p on p.id=t.parent_template_id where t.parent_template_id is null or p.id is not null;
end $$;


create or replace view public.student_stage_progress with (security_invoker=true) as
with counts as (
  select s.id as student_id, s.gate0_cleared_at is not null as activated, stages.stage_number,
    coalesce(snapshot.short_name,stages.short_name) as short_name,
    coalesce(snapshot.full_name,stages.full_name) as full_name,
    tally.completed_items, tally.applicable_items
  from public.students s
  cross join (values
   (1,'Onboarding','Onboarding'),(2,'Payment Processing','Payment Processing'),
   (3,'Documentation','Documentation'),(4,'Visa Application','Visa Application'),
   (5,'Visa Approval','Visa Approval'),(6,'Pre-Departure','Pre-Departure')
  ) stages(stage_number,short_name,full_name)
  left join lateral jsonb_to_recordset(s.dms_stages) as snapshot(stage_number int,short_name text,full_name text)
    on snapshot.stage_number=stages.stage_number
  cross join lateral (
    select count(*) filter(where done)::int as completed_items,count(*)::int as applicable_items
    from (
      select i.status='completed' and (not i.is_activation_payment or s.gate0_cleared_at is not null) as done
      from public.student_dms_items i where i.student_id=s.id and i.stage_number=stages.stage_number
        and not i.is_archived and not i.is_folder and not i.is_optional and (i.is_activation_payment or i.status<>'not_applicable')
      union all
      select i.apostille_status='apostille'
      from public.student_dms_items i where i.student_id=s.id and stages.stage_number=4
        and i.stage_number=1 and i.special_kind='marksheet' and not i.is_archived
    ) tasks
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

create or replace function public.dms_upload_kind(path text, item public.student_dms_items) returns text
language sql immutable set search_path='' as $$
  select case
    when public.dms_path_matches(path,item) then 'original'
    when item.special_kind='marksheet' and public.dms_path_matches(
      regexp_replace(path,'/apostille-([^/]+)$','/\1'),item
    ) then 'apostille'
  end
$$;

drop policy if exists dms_upload on storage.objects;
create policy dms_upload on storage.objects for insert to authenticated with check (
  bucket_id='student-documents' and exists (
    select from public.student_dms_items i
    cross join lateral (select public.dms_upload_kind(objects.name,i) as kind) upload
    join public.student_stage_progress stage on stage.student_id=i.student_id
      and stage.stage_number=case when upload.kind='apostille' then 4 else i.stage_number end
    where i.id=public.try_uuid(split_part(name,'/',5)) and stage.status<>'locked'
      and not i.is_folder and not i.is_archived and not i.is_activation_payment
      and i.special_kind is distinct from 'name_diversion' and i.status<>'not_applicable'
      and (upload.kind='original' or (upload.kind='apostille' and exists (
        select from public.student_dms_files f where f.dms_item_id=i.id and f.file_kind='original' and f.is_current
      )))
  )
);

create or replace function public.refresh_name_diversion(p_parent uuid) returns void
language sql security definer set search_path='' as $$
  with tally as (
    select count(*) as people, count(*) filter(where status='completed') as uploaded
    from public.student_dms_items where parent_item_id=p_parent and person is not null and not is_archived
  )
  update public.student_dms_items parent
  set status=case when people=uploaded and (people>0 or exists (
    select from public.student_dms_files f where f.dms_item_id=parent.id and f.is_current
  )) then 'completed' else 'pending' end
  from tally where parent.id=p_parent and parent.special_kind='name_diversion'
    and parent.status is distinct from case when people=uploaded and (people>0 or exists (
      select from public.student_dms_files f where f.dms_item_id=parent.id and f.is_current
    )) then 'completed' else 'pending' end
$$;

create or replace function public.set_name_diversion_person(p_student uuid,p_parent uuid,p_person text,p_selected boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare parent public.student_dms_items; child_id uuid;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  if p_person is null or p_person not in ('Child','Mother','Father') or p_selected is null then
    perform public.fn_raise('INVALID_STATE','Select Child, Mother or Father.');
  end if;
  perform 1 from public.students where id=p_student for update;
  select * into parent from public.student_dms_items
    where id=p_parent and student_id=p_student and special_kind='name_diversion' and not is_archived;
  if not found then perform public.fn_raise('NOT_FOUND','Name Diversion checklist item not found.'); end if;
  if not exists(select from public.student_stage_progress where student_id=p_student and stage_number=4 and status<>'locked')
    then perform public.fn_raise('STAGE_LOCKED','Unlock Visa Application first.'); end if;

  select id into child_id from public.student_dms_items where parent_item_id=p_parent and person=p_person;
  if p_selected and child_id is null then
    insert into public.student_dms_items(student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,
      title,is_folder,requires_upload,condition_rule,sort_order,is_optional,person)
    values(p_student,4,parent.stage_short_name,parent.stage_full_name,p_parent,parent.tab_category,
      parent.title||' – '||p_person,false,true,'none',array_position(array['Child','Mother','Father'],p_person),true,p_person)
    returning id into child_id;
  elsif not p_selected and child_id is not null then
    if exists(select from public.student_dms_files where dms_item_id=child_id)
      then perform public.fn_raise('INVALID_STATE','This person has uploaded files and cannot be removed.'); end if;
    delete from public.student_dms_items where id=child_id;
  end if;
  perform public.refresh_name_diversion(p_parent);
  return coalesce(child_id,p_parent);
end $$;

create or replace function public.register_dms_file(p_item uuid,p_path text,p_name text,p_mime text,p_size bigint,p_replace uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare item public.student_dms_items; previous public.student_dms_files; file_id uuid:=gen_random_uuid(); kind text;
begin
  if not public.is_staff() then raise exception 'Active staff required'; end if;
  perform 1 from public.students where id=(select student_id from public.student_dms_items where id=p_item) for update;
  select * into strict item from public.student_dms_items where id=p_item for update;
  kind := public.dms_upload_kind(p_path,item);
  if not exists(select from public.student_stage_progress where student_id=item.student_id and status<>'locked'
    and stage_number=case when kind='apostille' then 4 else item.stage_number end)
    then perform public.fn_raise('STAGE_LOCKED','Complete the previous stage before uploading files.'); end if;
  if item.is_folder or item.is_archived or item.is_activation_payment or item.special_kind='name_diversion'
    or item.status='not_applicable' or kind is null
    or not exists(select from storage.objects where bucket_id='student-documents' and name=p_path)
    then perform public.fn_raise('FILE_REQUIRED','Upload a file for this document first.'); end if;
  if kind='apostille' and not exists(select from public.student_dms_files
    where dms_item_id=item.id and is_current and file_kind='original')
    then perform public.fn_raise('FILE_REQUIRED','Upload the original marksheet in Onboarding first.'); end if;

  if p_replace is not null then
    select * into previous from public.student_dms_files
      where id=p_replace and dms_item_id=item.id and is_current and file_kind=kind for update;
    if not found then perform public.fn_raise('STALE_VERSION','This file has already changed. Refresh and retry.'); end if;
    update public.student_dms_files set is_current=false,replaced_by_file_id=file_id where id=p_replace;
  end if;
  insert into public.student_dms_files(id,dms_item_id,student_id,file_name,storage_path,mime_type,file_size,version_number,uploaded_by,file_kind)
  values(file_id,item.id,item.student_id,p_name,p_path,p_mime,p_size,coalesce(previous.version_number,0)+1,auth.uid(),kind);
  if kind='apostille' then
    update public.student_dms_items set apostille_status='apostille' where id=item.id and apostille_status<>'apostille';
  elsif item.status<>'completed' then
    update public.student_dms_items set status='completed' where id=item.id;
  end if;
  if item.person is not null then perform public.refresh_name_diversion(item.parent_item_id); end if;
  perform public.fn_log_activity(item.student_id,case when p_replace is null then 'dms.uploaded' else 'dms.replaced' end,
    'student_dms_file',file_id,jsonb_build_object('title',item.title,'file',p_name,'kind',kind,'previous_file_id',p_replace));
  return file_id;
end $$;

-- Reconcile existing original uploads without touching version history or conditional exclusions.
update public.student_dms_items i set status='completed'
where not i.is_archived and not i.is_folder and not i.is_activation_payment and i.special_kind is distinct from 'name_diversion'
  and i.status<>'completed' and (i.status<>'not_applicable' or i.condition_rule='none') and exists(
    select from public.student_dms_files f where f.dms_item_id=i.id and f.file_kind='original' and f.is_current
  );
update public.student_dms_items i set status='pending'
where not i.is_archived and not i.is_folder and not i.is_activation_payment
  and i.special_kind is distinct from 'name_diversion'
  and (i.status='completed' or (i.status='not_applicable' and i.condition_rule='none')
    or (i.status='in_progress' and i.special_kind is distinct from 'student_passport'))
  and not exists(select from public.student_dms_files f where f.dms_item_id=i.id and f.file_kind='original' and f.is_current);
update public.student_dms_items i set completed_before_exclusion=false
where i.completed_before_exclusion and not exists (
  select from public.student_dms_files f where f.dms_item_id=i.id and f.file_kind='original' and f.is_current
);
select public.refresh_name_diversion(id) from public.student_dms_items where special_kind='name_diversion' and not is_archived;

revoke all on function public.dms_upload_kind(text,public.student_dms_items),public.refresh_name_diversion(uuid),
  public.set_name_diversion_person(uuid,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.dms_upload_kind(text,public.student_dms_items),public.set_name_diversion_person(uuid,uuid,text,boolean) to authenticated;

create or replace function public.edit_admission_item(p_student uuid,p_item uuid,p_changes jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare item public.student_dms_items;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  perform 1 from public.students where id=p_student for update;
  select * into item from public.student_dms_items where id=p_item and student_id=p_student;
  if not found or item.is_archived then perform public.fn_raise('NOT_FOUND','Checklist item not found.'); end if;
  if not exists(select from public.student_stage_progress where student_id=p_student and stage_number=item.stage_number and status<>'locked')
  then perform public.fn_raise('STAGE_LOCKED','Complete the previous stage before editing this checklist.'); end if;
  if p_changes ? 'status' and (
    item.special_kind is distinct from 'student_passport'
    or p_changes->>'status' is null or p_changes->>'status' not in ('pending','in_progress')
    or item.status not in ('pending','in_progress')
    or exists(select from public.student_dms_files where dms_item_id=item.id and is_current)
  ) then perform public.fn_raise('INVALID_STATE','Uploads control document completion.'); end if;
  update public.student_dms_items set
    status=coalesce(p_changes->>'status',status),
    assigned_to=case when p_changes ? 'assigned_to' then (p_changes->>'assigned_to')::uuid else assigned_to end,
    remarks=case when p_changes ? 'remarks' then p_changes->>'remarks' else remarks end
  where id=p_item;
  return p_item;
end $$;
commit;
