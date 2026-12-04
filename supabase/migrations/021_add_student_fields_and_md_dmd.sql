-- 021 · Enrollment fields + NEET qualification (MD / DMD). Idempotent and data-preserving.
--   * students: residential_country/state/city, passport_status, aadhaar_number, mother/father passport,
--     neet_qualification ('MD' = NEET qualified, default · 'DMD' = not NEET qualified).
--     residential_state/city are backfilled from the existing state/city columns. The app writes `state`/`city`
--     alongside them, so Goa residency (sync_dms_residence) and every existing reader keep working.
--   * New DMS condition 'dmd_only'. Stage 04 → Visa Doc "Undertaking" becomes dmd_only (template + snapshots),
--     so it is required for DMD students and not_applicable (hidden, never counted) for MD students.
--     Every existing student defaults to MD, so no stage reopens; uploaded Undertaking files are kept and
--     their completion is restored if the student later becomes DMD (completed_before_exclusion).
--   * Changing neet_qualification (enrollment INSERT or profile UPDATE) recalculates conditions automatically.
--   * Enrollment needs no Processing Executive: assigned_executive_id stays nullable (unchanged).
begin;

-- ---------------------------------------------------------------- 1. Columns
-- Residence: backfilled from state/city once, when the columns are first created (a re-run never rewrites rows).
do $$ begin
  if not exists(select from information_schema.columns where table_schema='public' and table_name='students' and column_name='residential_state') then
    alter table public.students add column residential_country text, add column residential_state text, add column residential_city text;
    update public.students set residential_state=nullif(trim(state),''),residential_city=nullif(trim(city),'')
    where nullif(trim(state),'') is not null or nullif(trim(city),'') is not null;
  end if;
end $$;

alter table public.students
  add column if not exists residential_country text,
  add column if not exists residential_state text,
  add column if not exists residential_city text,
  add column if not exists passport_status text,
  add column if not exists aadhaar_number text,
  add column if not exists mother_passport_no text,
  add column if not exists father_passport_no text,
  add column if not exists neet_qualification text not null default 'MD';

do $$ begin
  if not exists(select from pg_constraint where conrelid='public.students'::regclass and conname='students_passport_status_check') then
    alter table public.students add constraint students_passport_status_check
      check(passport_status is null or passport_status in ('pending','applied','renewal_required'));
  end if;
  if not exists(select from pg_constraint where conrelid='public.students'::regclass and conname='students_neet_qualification_check') then
    alter table public.students add constraint students_neet_qualification_check check(neet_qualification in ('MD','DMD'));
  end if;
end $$;

comment on column public.students.neet_qualification is '021: MD = NEET qualified, DMD = not NEET qualified (adds the Stage 04 Undertaking).';
comment on column public.students.passport_status is '021: pending | applied | renewal_required (null = not recorded).';


grant update(residential_country,residential_state,residential_city,passport_status,aadhaar_number,
  mother_passport_no,father_passport_no,neet_qualification) on public.students to authenticated;

-- ---------------------------------------------------------------- 2. dmd_only condition
alter table public.dms_item_templates drop constraint if exists dms_item_templates_condition_rule_check;
alter table public.dms_item_templates add constraint dms_item_templates_condition_rule_check
  check(condition_rule in ('none','minor_only','non_goa_only','dmd_only'));
alter table public.student_dms_items drop constraint if exists student_dms_items_condition_rule_check;
alter table public.student_dms_items add constraint student_dms_items_condition_rule_check
  check(condition_rule in ('none','minor_only','non_goa_only','dmd_only'));

create or replace function public.dms_condition_excluded(rule text, dob date, goa boolean, minor_override boolean, neet text)
returns boolean language sql stable set search_path='' as $$
  select case rule
    when 'dmd_only' then coalesce(neet,'MD')<>'DMD'
    else public.dms_condition_excluded(rule,dob,goa,minor_override)
  end
$$;

create or replace function public.recalculate_dms_conditions(p_student uuid) returns void
language sql security definer set search_path='' as $$
  with eligibility as (
    select i.id,public.dms_condition_excluded(i.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override,s.neet_qualification) as excluded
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

-- Same body as 010 with the NEET-aware exclusion.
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
 case when public.dms_condition_excluded(t.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override,s.neet_qualification) then 'not_applicable' else 'pending' end,t.sort_order,t.is_optional,t.special_kind
 from templates t left join templates p on p.id=t.parent_template_id where t.parent_template_id is null or p.id is not null;
end $$;

-- Same body as 009 with the NEET-aware exclusion (keeps staff from overriding profile-driven applicability).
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
          select public.dms_condition_excluded(new.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override,s.neet_qualification)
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

-- Recalculate on NEET changes too; log the change like the minor override.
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
    if new.neet_qualification is distinct from old.neet_qualification then
      perform public.fn_log_activity(new.id,'student.neet_updated','student',new.id,
        jsonb_build_object('from',old.neet_qualification,'to',new.neet_qualification));
    end if;
  end if;
  return new;
end $$;

drop trigger if exists provision_dms on public.students;
create trigger provision_dms after insert or update of date_of_birth,state,is_minor_override,neet_qualification on public.students
for each row execute function public.dms_student_change();

-- Audit the new profile fields alongside the existing ones (same body as 003 plus the 021 columns).
create or replace function public.fn_students_audit_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_fields text[] := '{}';
  v_old    jsonb := to_jsonb(old);
  v_new    jsonb := to_jsonb(new);
  k        text;
begin
  foreach k in array array[
    'first_name', 'last_name', 'email', 'phone', 'guardian_phone', 'guardian_name', 'passport_number',
    'passport_updated', 'date_of_birth', 'gender', 'nationality', 'address', 'city', 'state',
    'course', 'academic_year', 'intake', 'notes',
    'residential_country', 'residential_state', 'residential_city', 'passport_status', 'aadhaar_number',
    'mother_passport_no', 'father_passport_no'
  ] loop
    if v_old -> k is distinct from v_new -> k then
      v_fields := v_fields || k;
    end if;
  end loop;

  if cardinality(v_fields) > 0 then
    perform public.fn_log_activity(new.id, 'student.updated', 'student', new.id,
      jsonb_build_object('fields', to_jsonb(v_fields)));
  end if;

  if new.assigned_executive_id is distinct from old.assigned_executive_id then
    perform public.fn_log_activity(new.id, 'student.reassigned', 'student', new.id,
      jsonb_build_object('from', old.assigned_executive_id, 'to', new.assigned_executive_id,
        'to_name', (select p.full_name from public.profiles p where p.id = new.assigned_executive_id)));
  end if;

  if new.external_partner_id is distinct from old.external_partner_id then
    perform public.fn_log_activity(new.id, 'student.partner_linked', 'student', new.id,
      jsonb_build_object('from', old.external_partner_id, 'to', new.external_partner_id));
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------- 3. Undertaking → dmd_only
update public.dms_item_templates t set condition_rule='dmd_only'
from public.dms_item_templates f join public.dms_stage_templates s on s.id=f.stage_template_id
where t.parent_template_id=f.id and f.is_folder and f.title='Visa Doc' and s.stage_number=4
  and t.title='Undertaking' and not t.is_folder and t.condition_rule<>'dmd_only';

-- Safety net: a template that never had Undertaking under Visa Doc gets one.
insert into public.dms_item_templates(stage_template_id,parent_template_id,tab_category,title,sort_order,condition_rule,requires_upload)
select f.stage_template_id,f.id,f.tab_category,'Undertaking',
  coalesce((select max(c.sort_order) from public.dms_item_templates c where c.parent_template_id=f.id),0)+1,'dmd_only',true
from public.dms_item_templates f join public.dms_stage_templates s on s.id=f.stage_template_id
where s.stage_number=4 and f.is_folder and f.title='Visa Doc' and f.is_active
  and not exists(select from public.dms_item_templates c where c.parent_template_id=f.id and c.title='Undertaking');

update public.student_dms_items i set condition_rule='dmd_only'
from public.student_dms_items f
where i.parent_item_id=f.id and f.is_folder and f.title='Visa Doc' and f.stage_number=4
  and i.stage_number=4 and i.title='Undertaking' and not i.is_folder and i.person is null and i.condition_rule<>'dmd_only';

select public.recalculate_dms_conditions(s.id) from public.students s
where exists(select from public.student_dms_items i where i.student_id=s.id and i.condition_rule='dmd_only');

revoke all on function public.recalculate_dms_conditions(uuid),
  public.dms_condition_excluded(text,date,boolean,boolean,text) from public,anon,authenticated;
commit;
