begin;

alter table public.students add column is_goa_resident boolean not null default true,
  add column dms_stages jsonb; -- Frozen stage headings also preserve empty stages.
grant update(is_goa_resident) on public.students to authenticated;

create table public.dms_stage_templates (
  id uuid primary key default gen_random_uuid(), stage_number integer not null unique check(stage_number > 0),
  code text not null unique, short_name text not null check(trim(short_name) <> ''),
  full_name text not null check(trim(full_name) <> ''), sort_order integer not null default 0,
  is_active boolean not null default true, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.dms_item_templates (
  id uuid primary key default gen_random_uuid(), stage_template_id uuid not null references public.dms_stage_templates,
  parent_template_id uuid, tab_category text not null check(tab_category in ('student','university','travco_internal')),
  title text not null check(trim(title) <> ''), is_folder boolean not null default false,
  requires_upload boolean not null default true, condition_rule text not null default 'none' check(condition_rule in ('none','minor_only','non_goa_only')),
  sort_order integer not null default 0, is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check(not is_folder or (condition_rule='none' and not requires_upload)),
  unique(id,stage_template_id,tab_category),
  foreign key(parent_template_id,stage_template_id,tab_category) references public.dms_item_templates(id,stage_template_id,tab_category) on update cascade
);
create function public.dms_check_folder() returns trigger language plpgsql set search_path='' as $$
begin
  if new.parent_template_id is not null then
    if new.is_folder or not exists(select from public.dms_item_templates where id=new.parent_template_id and is_folder)
    then raise exception 'Select a folder in this stage and tab for sub-items.'; end if;
  end if;
  if not new.is_folder and exists(select from public.dms_item_templates where parent_template_id=new.id)
  then raise exception 'Move the sub-items before changing this folder.'; end if;
  return new;
end $$;
create trigger check_folder before insert or update on public.dms_item_templates for each row execute function public.dms_check_folder();

create table public.student_dms_items (
  id uuid primary key default gen_random_uuid(), student_id uuid not null references public.students,
  stage_number integer not null, stage_short_name text not null, stage_full_name text not null,
  parent_item_id uuid, tab_category text not null check(tab_category in ('student','university','travco_internal')),
  template_item_id uuid references public.dms_item_templates on delete set null,
  title text not null, is_folder boolean not null, requires_upload boolean not null,
  condition_rule text not null check(condition_rule in ('none','minor_only','non_goa_only')),
  status text not null default 'pending' check(status in ('pending','in_progress','completed','not_applicable')),
  assigned_to uuid references public.profiles, remarks text, sort_order integer not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(student_id,template_item_id), unique(id,student_id),
  foreign key(parent_item_id,student_id) references public.student_dms_items(id,student_id)
);
create table public.student_dms_files (
  id uuid primary key default gen_random_uuid(), dms_item_id uuid not null, student_id uuid not null references public.students,
  file_name text not null check(trim(file_name) <> ''), storage_path text not null unique, mime_type text not null
    check(mime_type in ('application/pdf','image/png','image/webp','image/jpeg')),
  file_size bigint not null check(file_size between 1 and 15728640), version_number integer not null default 1,
  is_current boolean not null default true, replaced_by_file_id uuid unique references public.student_dms_files deferrable initially deferred,
  uploaded_by uuid not null references public.profiles, uploaded_at timestamptz not null default now(),
  foreign key(dms_item_id,student_id) references public.student_dms_items(id,student_id)
);
create index on public.student_dms_files(student_id,dms_item_id);

do $$ declare t text; begin
  foreach t in array array['dms_stage_templates','dms_item_templates','student_dms_items','student_dms_files'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('create policy staff on public.%I to authenticated using ((select public.is_staff())) with check ((select public.is_staff()))',t);
    if t <> 'student_dms_files' then
      execute format('create trigger touch before update on public.%I for each row execute function public.fn_set_updated_at()',t);
    end if;
  end loop;
end $$;
grant insert,update,delete on public.dms_stage_templates,public.dms_item_templates to authenticated;
grant update(status,assigned_to,remarks) on public.student_dms_items to authenticated;

insert into public.dms_stage_templates(stage_number,code,short_name,full_name,sort_order) values
 (1,'registration','Registration','Registration & Onboarding',1),
 (2,'application','Application & Payment','Application & Payment Processing',2),
 (3,'admission','Admission & Docs','Admission & Documentation',3),
 (4,'visa_application','Visa Application','Visa Application & Submission',4),
 (5,'visa_approval','Visa Approval','Visa Approval & Finalisation',5),
 (6,'departure','Pre-Departure','Pre-Departure & Travel Readiness',6);
insert into public.dms_item_templates(stage_template_id,tab_category,title,sort_order,is_folder,requires_upload)
select s.id,v.tab,t.title,t.ord,t.title='Visa Doc',t.title<>'Visa Doc'
from (values
 (1,'student',array['Document Collection','Initial Payment – ₹50,000']),
 (1,'university',array['Confirmation Letter','Demand Note']),
 (1,'travco_internal',array['Application Submission – Travco']),
 (2,'student',array['First Instalment','Payment Proof']),
 (2,'travco_internal',array['TT Copy Bank Statement']),
 (3,'student',array['Bank Statement']),
 (3,'university',array['University Receipt','EQE Application','Acceptance Letter','EQE Documents','Ministry Decree','Rector','Invitation Letter','Hostel','Insurance']),
 (4,'student',array['Visa Doc']), (4,'travco_internal',array['Visa Application – Travco']),
 (5,'student',array['Visa Received','Visa Payment']),
 (6,'student',array['Hostel','Second Instalment']), (6,'university',array['Endorsement Letter','NOC – University','TRC']),
 (6,'travco_internal',array['Flight Booking – Travco','Documentation','Flight Details'])
) v(stage,tab,titles) join public.dms_stage_templates s on s.stage_number=v.stage
cross join lateral unnest(v.titles) with ordinality t(title,ord);
insert into public.dms_item_templates(stage_template_id,parent_template_id,tab_category,title,sort_order,condition_rule)
select f.stage_template_id,f.id,'student',x.title,x.ord,case when x.ord in (4,5) then 'minor_only' when x.ord=6 then 'non_goa_only' else 'none' end
from public.dms_item_templates f cross join unnest(array['Affidavit','Financial Sponsor','Name Diversion','NOC','Power of Attorney','Letter of Authority','Undertaking']) with ordinality x(title,ord)
where f.is_folder;

create function public.dms_excluded(rule text,dob date,goa boolean) returns boolean language sql stable set search_path='' as $$
 select case rule when 'minor_only' then coalesce(dob <= (now() at time zone 'Asia/Kolkata')::date - interval '18 years',false)
 when 'non_goa_only' then goa else false end
$$;
create function public.dms_provision(sid uuid) returns void language plpgsql security definer set search_path='' as $$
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
 insert into public.student_dms_items(id,student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,title,is_folder,requires_upload,condition_rule,status,sort_order)
 select t.snapshot_id,s.id,t.stage_number,t.short_name,t.full_name,p.snapshot_id,t.tab_category,t.id,t.title,t.is_folder,t.requires_upload,t.condition_rule,
 case when public.dms_excluded(t.condition_rule,s.date_of_birth,s.is_goa_resident) then 'not_applicable' else 'pending' end,t.sort_order
 from templates t left join templates p on p.id=t.parent_template_id where t.parent_template_id is null or p.id is not null;
end $$;
create function public.dms_student_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then perform public.dms_provision(new.id); else
 update public.student_dms_items i set status=case when public.dms_excluded(i.condition_rule,new.date_of_birth,new.is_goa_resident) then 'not_applicable' else 'pending' end
 where i.student_id=new.id and i.status<>'completed' and i.condition_rule<>'none'
 and ((i.status<>'not_applicable' and public.dms_excluded(i.condition_rule,new.date_of_birth,new.is_goa_resident))
   or (i.status='not_applicable' and public.dms_excluded(i.condition_rule,old.date_of_birth,old.is_goa_resident)
       and not public.dms_excluded(i.condition_rule,new.date_of_birth,new.is_goa_resident)))
 and not exists(select from public.student_dms_files f where f.dms_item_id=i.id);
 end if; return new;
end $$;
create trigger provision_dms after insert or update of date_of_birth,is_goa_resident on public.students for each row execute function public.dms_student_change();
select public.dms_provision(id) from public.students where dms_stages is null;

create function public.dms_item_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.assigned_to is distinct from old.assigned_to and new.assigned_to is not null and not exists(select from public.profiles where id=new.assigned_to and is_active)
 then perform public.fn_raise('INACTIVE_ASSIGNEE','Select an active staff member.'); end if;
 if new.status is distinct from old.status then
   if new.is_folder then perform public.fn_raise('INVALID_STATE','Folder progress is calculated from its documents.'); end if;
   if new.status='completed' and new.requires_upload and not exists(select from public.student_dms_files where dms_item_id=new.id and is_current)
   then perform public.fn_raise('FILE_REQUIRED','Upload a file before completing this item.'); end if;
   if new.status<>'not_applicable' and exists(select from public.students s where s.id=new.student_id and public.dms_excluded(new.condition_rule,s.date_of_birth,s.is_goa_resident))
     and not exists(select from public.student_dms_files where dms_item_id=new.id)
   then perform public.fn_raise('NOT_APPLICABLE','This document does not apply to this student.'); end if;
   perform public.fn_log_activity(new.student_id,'dms.status_updated','student_dms_item',new.id,jsonb_build_object('title',new.title,'from',old.status,'to',new.status));
 end if; return new;
end $$;
create trigger item_change before update on public.student_dms_items for each row execute function public.dms_item_change();

create function public.dms_path_matches(path text,i public.student_dms_items) returns boolean language sql immutable set search_path='' as $$
 select path ~ ('^dms/'||i.student_id||'/stage-'||i.stage_number||'/'||i.tab_category||'/'||i.id||'/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-[a-zA-Z0-9_-]+[.][a-zA-Z0-9]+$')
$$;
create policy dms_upload on storage.objects for insert to authenticated with check (
 bucket_id='student-documents' and exists(select from public.student_dms_items i where i.id=public.try_uuid(split_part(name,'/',5))
 and not i.is_folder and i.status<>'not_applicable' and public.dms_path_matches(name,i)));
create policy dms_read on storage.objects for select to authenticated using (
 bucket_id='student-documents' and exists(select from public.student_dms_files f where f.storage_path=name));

create function public.register_dms_file(p_item uuid,p_path text,p_name text,p_mime text,p_size bigint,p_replace uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare i public.student_dms_items; prev public.student_dms_files; fid uuid:=gen_random_uuid();
begin
 if not public.is_staff() then raise exception 'Active staff required'; end if;
 -- Lock in student → item order, shared with DOB/residency re-evaluation.
 perform 1 from public.students where id=(select student_id from public.student_dms_items where id=p_item) for update;
 select * into strict i from public.student_dms_items where id=p_item for update;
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
revoke all on function public.dms_provision(uuid), public.dms_student_change(),public.dms_item_change(),public.dms_check_folder(),public.dms_excluded(text,date,boolean),public.dms_path_matches(text,public.student_dms_items),public.register_dms_file(uuid,text,text,text,bigint,uuid) from public,anon,authenticated;
grant execute on function public.dms_path_matches(text,public.student_dms_items),public.register_dms_file(uuid,text,text,text,bigint,uuid) to authenticated;
-- Enrollment always starts with a fresh snapshot, including direct API inserts.
create policy dms_snapshot_on_insert on public.students as restrictive for insert to authenticated with check (dms_stages is null);

create function public.move_dms_template(p_kind text,p_id uuid,p_direction integer)
returns void language plpgsql security invoker set search_path='' as $$
declare ids uuid[]; pos integer; other integer;
begin
 if not public.is_staff() or p_direction not in (-1,1) then raise exception 'Invalid template move'; end if;
 if p_kind='stage' then
   lock table public.dms_stage_templates in share row exclusive mode;
   select array_agg(id order by sort_order,stage_number) into ids from public.dms_stage_templates;
 elsif p_kind='item' then
   lock table public.dms_item_templates in share row exclusive mode;
   select array_agg(i.id order by i.sort_order,i.id) into ids from public.dms_item_templates i
   join public.dms_item_templates t on t.id=p_id and t.stage_template_id=i.stage_template_id and t.tab_category=i.tab_category and t.parent_template_id is not distinct from i.parent_template_id;
 else raise exception 'Unknown template type'; end if;
 pos:=array_position(ids,p_id); other:=pos+p_direction;
 if pos is null or other not between 1 and cardinality(ids) then return; end if;
 ids[pos]:=ids[other]; ids[other]:=p_id;
 if p_kind='stage' then
   update public.dms_stage_templates t set sort_order=x.ord from unnest(ids) with ordinality x(id,ord) where t.id=x.id;
 else
   update public.dms_item_templates t set sort_order=x.ord from unnest(ids) with ordinality x(id,ord) where t.id=x.id;
 end if;
end $$;
revoke all on function public.move_dms_template(text,uuid,integer) from public,anon;
grant execute on function public.move_dms_template(text,uuid,integer) to authenticated;
-- One RLS-scoped snapshot, including history beyond the API row limit.
create function public.get_student_dms(p_student uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
   'items',coalesce((select jsonb_agg(i order by i.sort_order,i.id) from public.student_dms_items i where i.student_id=p_student),'[]'),
   'files',coalesce((select jsonb_agg(f order by f.uploaded_at desc,f.id) from public.student_dms_files f where f.student_id=p_student),'[]')
 )
$$;
revoke all on function public.get_student_dms(uuid) from public,anon;
grant execute on function public.get_student_dms(uuid) to authenticated;
commit;
