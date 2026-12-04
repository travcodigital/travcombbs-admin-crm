-- 031 · Georgia workflow rebuild: 6 stages · 22 steps · one step → many documents · no stage locks.
-- Idempotent and data-preserving. No student_dms_files row, storage object, payment, invoice or activity row is
-- deleted or rewritten. Existing checklist items keep their ids, so every file (and its storage path, version
-- chain and payment link) stays attached to the same record.
--
--   A. Layouts. countries.dms_layout ('legacy' | 'georgia_v2') is snapshotted onto students.dms_layout at
--      enrollment (forced, like 025's exclusions). dms_item_templates.layout separates the legacy template set
--      (unchanged; still used by every non-Georgia country) from the new Georgia set. Georgia → georgia_v2.
--   B. Georgia v2 structure. A STEP is a root checklist item (student_dms_items.step_code holds its stable code).
--      Its document requirements are the non-folder items in its subtree (the root itself when it is not a
--      folder). Merged steps are folders: Initial Payment, Payment Processing, Visa Application, Second
--      Instalment/TRC/Documentation Fee, Hostel Receipt & Personal Expenses, Endorsement Letter & NOC.
--      There is no Student / University / Travco Internal grouping in this layout (tab_category is kept only
--      because existing storage paths embed it).
--   C. Non-EQE universities. universities.excluded_doc_codes gains EQE_DOCUMENT wherever EQE_APPLICATION is
--      already excluded (DTMU, TSMU, TMA since 025). universities.requires_eqe is derived from it. Excluded
--      steps are never provisioned, so step numbers (student_dms_steps.display_number) run 1…20 with no gaps.
--   D. Backfill. Every provisioned legacy student of a georgia_v2 country is restructured once: items are
--      mapped by their (frozen) titles, renamed, re-parented and re-ordered; new folder containers are added;
--      Confirmation Letter and University Receipt (and EQE items of non-EQE students) are archived, never
--      deleted, so any file they hold stays readable. Custom items added from Settings stay as extra steps.
--   E. Locks. For georgia_v2 students student_stage_progress counts STEPS and a stage is locked only before
--      Enrollment Activation (Gate 0 stays a business rule). The previous-stage and admission-dues locks are
--      gone for them, so every RPC and storage policy that checks the view opens up without being rewritten.
--      Legacy students keep the old behaviour.
begin;

-- ---------------------------------------------------------------- A. Layout columns
alter table public.countries add column if not exists dms_layout text not null default 'legacy';
alter table public.students add column if not exists dms_layout text not null default 'legacy';
alter table public.dms_item_templates add column if not exists layout text not null default 'legacy';
alter table public.student_dms_items add column if not exists step_code text;
do $$ begin
  if not exists(select from pg_constraint where conrelid='public.countries'::regclass and conname='countries_dms_layout_check') then
    alter table public.countries add constraint countries_dms_layout_check check (dms_layout in ('legacy','georgia_v2'));
  end if;
  if not exists(select from pg_constraint where conrelid='public.students'::regclass and conname='students_dms_layout_check') then
    alter table public.students add constraint students_dms_layout_check check (dms_layout in ('legacy','georgia_v2'));
  end if;
  if not exists(select from pg_constraint where conrelid='public.dms_item_templates'::regclass and conname='dms_item_templates_layout_check') then
    alter table public.dms_item_templates add constraint dms_item_templates_layout_check check (layout in ('legacy','georgia_v2'));
  end if;
end $$;
comment on column public.countries.dms_layout is '031: checklist layout for students of this country (georgia_v2 = 6 stages / 22 steps).';
comment on column public.students.dms_layout is '031: snapshot of the country layout at enrollment (system-controlled).';
comment on column public.dms_item_templates.layout is '031: template set this row belongs to.';
comment on column public.student_dms_items.step_code is '031: stable step code on georgia_v2 root items (e.g. DOCUMENT_COLLECTION).';

-- Codes are unique per layout (the legacy EQE_APPLICATION code stays on the legacy template).
drop index if exists public.dms_item_templates_code_key;
create unique index if not exists dms_item_templates_layout_code_key on public.dms_item_templates(layout,code) where code is not null;
create index if not exists student_dms_items_parent_idx on public.student_dms_items(parent_item_id) where parent_item_id is not null;

update public.countries set dms_layout='georgia_v2' where code='GE' and dms_layout<>'georgia_v2';

create or replace function public.fn_students_snapshot_layout() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  new.dms_layout := coalesce((select c.dms_layout from public.universities u join public.countries c on c.id=u.country_id
    where u.id=new.university_id),'legacy');
  return new;
end $$;
drop trigger if exists trg_students_snapshot_layout on public.students;
create trigger trg_students_snapshot_layout before insert on public.students
  for each row execute function public.fn_students_snapshot_layout();

-- ---------------------------------------------------------------- C. Non-EQE universities
update public.universities set excluded_doc_codes=excluded_doc_codes||'EQE_DOCUMENT'::text
 where 'EQE_APPLICATION'=any(excluded_doc_codes) and not ('EQE_DOCUMENT'=any(excluded_doc_codes));
update public.students set excluded_doc_codes=excluded_doc_codes||'EQE_DOCUMENT'::text
 where 'EQE_APPLICATION'=any(excluded_doc_codes) and not ('EQE_DOCUMENT'=any(excluded_doc_codes));
alter table public.universities add column if not exists requires_eqe boolean
  generated always as (not ('EQE_APPLICATION'=any(excluded_doc_codes) or 'EQE_DOCUMENT'=any(excluded_doc_codes))) stored;
comment on column public.universities.requires_eqe is '031: false when the EQE steps are excluded (derived from excluded_doc_codes).';

-- ---------------------------------------------------------------- B. Georgia v2 templates
-- One row per template. legacy_* identify the existing student item each one replaces (by frozen title).
create temporary table if not exists v2_031 (
  code text primary key, stage integer not null, parent_code text, position integer not null, title text not null,
  is_folder boolean not null default false, requires_upload boolean not null default true, is_optional boolean not null default false,
  condition_rule text not null default 'none', special_kind text, is_activation boolean not null default false,
  legacy_stage integer, legacy_title text, legacy_parent text
) on commit drop;
insert into pg_temp.v2_031(code,stage,parent_code,position,title,is_folder,requires_upload,is_optional,condition_rule,special_kind,is_activation,legacy_stage,legacy_title,legacy_parent) values
 -- Stage 01 · Onboarding
 ('INITIAL_PAYMENT',1,null,1,'Initial Payment',true,false,false,'none',null,false,null,null,null),
 ('ADMISSION_FEE',1,'INITIAL_PAYMENT',1,'Admission Fee',false,true,false,'none',null,true,1,null,null),
 ('ADMISSION_FEE_RECEIPT',1,'INITIAL_PAYMENT',2,'Admission Fee Receipt',false,true,true,'none',null,false,1,'Admission Fee Receipt',null),
 ('DOCUMENT_COLLECTION',1,null,2,'Document Collection',true,false,false,'none',null,false,1,'Document Collection',null),
 ('STUDENT_PASSPORT',1,'DOCUMENT_COLLECTION',1,'Student Passport',false,true,false,'none','student_passport',false,1,'Student Passport','Document Collection'),
 ('CLASS_10_MARKSHEET',1,'DOCUMENT_COLLECTION',2,'Class 10th Marksheet',false,true,false,'none','marksheet',false,1,'Class 10th Marksheet','Document Collection'),
 ('CLASS_12_MARKSHEET',1,'DOCUMENT_COLLECTION',3,'Class 12th Marksheet',false,true,false,'none','marksheet',false,1,'Class 12th Marksheet','Document Collection'),
 ('CLASS_12_LEAVING_CERTIFICATE',1,'DOCUMENT_COLLECTION',4,'Class 12th Leaving Certificate',false,true,false,'none',null,false,1,'Class 12th Leaving Certificate','Document Collection'),
 ('BIRTH_CERTIFICATE',1,'DOCUMENT_COLLECTION',5,'Birth Certificate',false,true,false,'none',null,false,1,'Birth Certificate','Document Collection'),
 ('AADHAAR_CARD',1,'DOCUMENT_COLLECTION',6,'Aadhaar Card',false,true,false,'none',null,false,1,'Aadhaar Card','Document Collection'),
 ('PAN_CARD',1,'DOCUMENT_COLLECTION',7,'PAN Card',false,true,false,'none',null,false,1,'PAN Card','Document Collection'),
 ('MOTHER_AADHAAR_CARD',1,'DOCUMENT_COLLECTION',8,'Mother''s Aadhaar Card',false,true,false,'none',null,false,1,'Mother''s Aadhaar Card','Document Collection'),
 ('MOTHER_PAN_CARD',1,'DOCUMENT_COLLECTION',9,'Mother''s PAN Card',false,true,false,'none',null,false,1,'Mother''s PAN Card','Document Collection'),
 ('FATHER_AADHAAR_CARD',1,'DOCUMENT_COLLECTION',10,'Father''s Aadhaar Card',false,true,false,'none',null,false,1,'Father''s Aadhaar Card','Document Collection'),
 ('FATHER_PAN_CARD',1,'DOCUMENT_COLLECTION',11,'Father''s PAN Card',false,true,false,'none',null,false,1,'Father''s PAN Card','Document Collection'),
 ('MOTHER_PASSPORT',1,'DOCUMENT_COLLECTION',12,'Mother''s Passport',false,true,true,'none',null,false,1,'Mother''s Passport','Document Collection'),
 ('FATHER_PASSPORT',1,'DOCUMENT_COLLECTION',13,'Father''s Passport',false,true,true,'none',null,false,1,'Father''s Passport','Document Collection'),
 ('TEST_SCHEDULE',1,null,3,'Test Schedule',false,false,false,'none','test_schedule',false,1,'Test Schedule',null),
 ('APPLICATION_SUBMISSION',1,null,4,'Application Submission',false,true,false,'none',null,false,1,'Application Submission – Travco',null),
 ('DEMAND_NOTE',1,null,5,'Demand Note',false,true,false,'none',null,false,1,'Demand Note',null),
 -- Stage 02 · Payment Processing (three former steps, one step)
 ('PAYMENT_PROCESSING',2,null,6,'Payment Processing',true,false,false,'none',null,false,null,null,null),
 ('FIRST_INSTALMENT_RECEIPT',2,'PAYMENT_PROCESSING',1,'First Instalment Receipt',false,true,false,'none',null,false,2,'First Instalment Receipt',null),
 ('PAYMENT_PROOF',2,'PAYMENT_PROCESSING',2,'Payment Proof',false,true,false,'none',null,false,2,'Payment Proof',null),
 ('TT_COPY_BANK_STATEMENT',2,'PAYMENT_PROCESSING',3,'TT Copy Bank Statement',false,true,false,'none',null,false,2,'TT Copy Bank Statement',null),
 -- Stage 03 · Documentation
 ('EQE_APPLICATION',3,null,7,'EQE Application',false,true,false,'none',null,false,3,'EQE Application',null),
 ('APPLICATION_LETTER',3,null,8,'Application Letter',false,true,false,'none',null,false,3,'Acceptance Letter',null),
 ('EQE_DOCUMENT',3,null,9,'EQE Document',false,true,false,'none',null,false,3,'EQE Documents',null),
 ('MINISTRY_DECREE',3,null,10,'Ministry Decree',false,true,false,'none',null,false,3,'Ministry Decree',null),
 ('RECTOR',3,null,11,'Rector',false,true,false,'none',null,false,3,'Rector',null),
 ('INVITATION_LETTER',3,null,12,'Invitation Letter',false,true,false,'none',null,false,3,'Invitation Letter',null),
 ('HOSTEL',3,null,13,'Hostel',false,true,false,'none',null,false,3,'Hostel',null),
 ('INSURANCE',3,null,14,'Insurance',false,true,false,'none',null,false,3,'Insurance',null),
 ('BANK_STATEMENT',3,null,15,'Bank Statement',false,true,false,'none',null,false,3,'Bank Statement',null),
 -- Stage 04 · Visa Application
 ('VISA_DOCUMENT',4,null,16,'Visa Document',true,false,false,'none',null,false,4,'Visa Doc',null),
 ('FINANCIAL_SPONSOR',4,'VISA_DOCUMENT',1,'Financial Sponsor',false,true,false,'none',null,false,4,'Financial Sponsor','Visa Doc'),
 ('NAME_DIVERSION',4,'VISA_DOCUMENT',2,'Name Diversion',false,false,false,'none','name_diversion',false,4,'Name Diversion','Visa Doc'),
 ('VISA_NOC',4,'VISA_DOCUMENT',3,'NOC',false,true,false,'minor_only',null,false,4,'NOC','Visa Doc'),
 ('POWER_OF_ATTORNEY',4,'VISA_DOCUMENT',4,'Power of Attorney',false,true,false,'minor_only',null,false,4,'Power of Attorney','Visa Doc'),
 ('LETTER_OF_AUTHORITY',4,'VISA_DOCUMENT',5,'Letter of Authority',false,true,false,'non_goa_only',null,false,4,'Letter of Authority','Visa Doc'),
 ('UNDERTAKING',4,'VISA_DOCUMENT',6,'Undertaking',false,true,false,'dmd_only',null,false,4,'Undertaking','Visa Doc'),
 ('BIRTH_CERTIFICATE_APOSTILLE',4,'VISA_DOCUMENT',7,'Birth Certificate Apostille',false,true,false,'minor_only',null,false,4,'Birth Certificate Apostille','Visa Doc'),
 ('VISA_APPLICATION',4,null,17,'Visa Application',true,false,false,'none',null,false,null,null,null),
 ('VISA_APPLICATION_FORM',4,'VISA_APPLICATION',1,'Visa Application Form',false,true,false,'none',null,false,4,'Visa Application – Travco',null),
 ('VISA_PAYMENT_RECEIPT',4,'VISA_APPLICATION',2,'Visa Payment Receipt',false,true,false,'none',null,false,5,'Visa Payment Receipt',null),
 -- Stage 05 · Visa Approval
 ('VISA_RECEIVED',5,null,18,'Visa Received',false,true,false,'none',null,false,5,'Visa Received',null),
 -- Stage 06 · Pre-Departure
 ('SECOND_INSTALMENT_TRC_DOCUMENTATION',6,null,19,'Second Instalment, TRC & Documentation Fee',true,false,false,'none',null,false,null,null,null),
 ('SECOND_INSTALMENT_RECEIPT',6,'SECOND_INSTALMENT_TRC_DOCUMENTATION',1,'Second Instalment Receipt',false,true,false,'none',null,false,6,'Second Instalment Receipt',null),
 ('TRC_PAYMENT_RECEIPT',6,'SECOND_INSTALMENT_TRC_DOCUMENTATION',2,'TRC Payment Receipt',false,true,false,'none',null,false,6,'TRC Payment Receipt',null),
 ('DOCUMENTATION_PAYMENT_RECEIPT',6,'SECOND_INSTALMENT_TRC_DOCUMENTATION',3,'Documentation Payment Receipt',false,true,false,'none',null,false,6,'Documentation Payment Receipt',null),
 ('TRC',6,'SECOND_INSTALMENT_TRC_DOCUMENTATION',4,'TRC',false,true,false,'none',null,false,6,'TRC',null),
 ('HOSTEL_RECEIPT_PERSONAL_EXPENSES',6,null,20,'Hostel Receipt & Personal Expenses',true,false,false,'none',null,false,null,null,null),
 ('HOSTEL_RECEIPT',6,'HOSTEL_RECEIPT_PERSONAL_EXPENSES',1,'Hostel Receipt',false,true,false,'none',null,false,6,'Hostel Receipt',null),
 ('PERSONAL_EXPENSES_RECEIPT',6,'HOSTEL_RECEIPT_PERSONAL_EXPENSES',2,'Personal Expenses Receipt',false,true,true,'none',null,false,6,'Personal Expenses Receipt',null),
 ('FLIGHT_TICKET',6,null,21,'Flight Ticket',false,true,false,'none',null,false,6,'Flight Ticket',null),
 ('ENDORSEMENT_LETTER_NOC',6,null,22,'Endorsement Letter & NOC',true,false,false,'none',null,false,null,null,null),
 ('ENDORSEMENT_LETTER',6,'ENDORSEMENT_LETTER_NOC',1,'Endorsement Letter',false,true,false,'none',null,false,6,'Endorsement Letter',null),
 ('NOC_UNIVERSITY',6,'ENDORSEMENT_LETTER_NOC',2,'NOC – University',false,true,false,'none',null,false,6,'NOC – University',null)
on conflict (code) do nothing;

-- Roots, then children (the parent FK needs the same stage and tab as its folder).
insert into public.dms_item_templates(stage_template_id,parent_template_id,tab_category,title,is_folder,requires_upload,is_optional,
  condition_rule,special_kind,is_activation_payment,sort_order,code,layout)
select g.id,null,'student',v.title,v.is_folder,v.requires_upload,v.is_optional,v.condition_rule,v.special_kind,v.is_activation,v.position,v.code,'georgia_v2'
  from pg_temp.v2_031 v join public.dms_stage_templates g on g.stage_number=v.stage
 where v.parent_code is null
   and not exists(select from public.dms_item_templates t where t.layout='georgia_v2' and t.code=v.code);
insert into public.dms_item_templates(stage_template_id,parent_template_id,tab_category,title,is_folder,requires_upload,is_optional,
  condition_rule,special_kind,is_activation_payment,sort_order,code,layout)
select p.stage_template_id,p.id,'student',v.title,v.is_folder,v.requires_upload,v.is_optional,v.condition_rule,v.special_kind,v.is_activation,v.position,v.code,'georgia_v2'
  from pg_temp.v2_031 v join public.dms_item_templates p on p.layout='georgia_v2' and p.code=v.parent_code
 where v.parent_code is not null
   and not exists(select from public.dms_item_templates t where t.layout='georgia_v2' and t.code=v.code);

-- ---------------------------------------------------------------- Provisioning (025 + layout + step codes)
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
     and t.layout=coalesce(s.dms_layout,'legacy')
     and not (t.code is not null and t.code=any(coalesce(s.excluded_doc_codes,'{}')))
     and not (not t.is_folder and exists(select from public.payment_categories c
       where c.receipt_title=t.title and c.key=any(coalesce(s.excluded_payment_categories,'{}'))))
 )
 insert into public.student_dms_items(id,student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,title,is_folder,requires_upload,condition_rule,status,sort_order,is_optional,special_kind,is_activation_payment,step_code)
 select t.snapshot_id,s.id,t.stage_number,t.short_name,t.full_name,p.snapshot_id,t.tab_category,t.id,t.title,t.is_folder,t.requires_upload,t.condition_rule,
 case when public.dms_condition_excluded(t.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override,s.neet_qualification) then 'not_applicable' else 'pending' end,
 t.sort_order,t.is_optional,t.special_kind,t.is_activation_payment,
 case when t.layout='georgia_v2' and t.parent_template_id is null then t.code end
 from templates t left join templates p on p.id=t.parent_template_id where t.parent_template_id is null or p.id is not null;
end $$;

-- ---------------------------------------------------------------- D. Backfill existing Georgia students
create temporary table if not exists v2_students_031(student_id uuid primary key) on commit drop;
insert into pg_temp.v2_students_031
select s.id from public.students s join public.universities u on u.id=s.university_id join public.countries c on c.id=u.country_id
 where s.dms_layout='legacy' and c.dms_layout='georgia_v2' and s.dms_stages is not null
on conflict do nothing;

-- Existing item → v2 code (first match wins; an item never maps twice).
create temporary table if not exists v2_map_031(student_id uuid, code text, item_id uuid unique, primary key(student_id,code)) on commit drop;
insert into pg_temp.v2_map_031(student_id,code,item_id)
select distinct on (i.student_id,v.code) i.student_id,v.code,i.id
  from pg_temp.v2_031 v
  join public.student_dms_items i on i.student_id in (select student_id from pg_temp.v2_students_031) and not i.is_archived
  left join public.student_dms_items p on p.id=i.parent_item_id
 where (v.is_activation and i.is_activation_payment)
    or (not v.is_activation and v.legacy_title is not null and i.title=v.legacy_title and i.stage_number=v.legacy_stage
        and i.is_folder=v.is_folder and not i.is_activation_payment
        and ((v.legacy_parent is null and i.parent_item_id is null) or (v.legacy_parent is not null and p.title=v.legacy_parent)))
 order by i.student_id,v.code,i.created_at,i.id
on conflict do nothing;

-- Excluded steps (non-EQE universities, excluded payment categories) are archived, never deleted.
update public.student_dms_items i set is_archived=true
  from pg_temp.v2_map_031 m join public.students s on s.id=m.student_id
 where i.id=m.item_id and not i.is_archived
   and (m.code=any(s.excluded_doc_codes)
     or exists(select from public.payment_categories c where c.receipt_title=i.title and c.key=any(s.excluded_payment_categories)));
delete from pg_temp.v2_map_031 m using public.student_dms_items i where i.id=m.item_id and i.is_archived;

-- Steps removed from the Georgia workflow.
update public.student_dms_items i set is_archived=true
 where i.student_id in (select student_id from pg_temp.v2_students_031) and not i.is_archived and i.parent_item_id is null
   and ((i.stage_number=1 and i.title='Confirmation Letter') or (i.stage_number=3 and i.title='University Receipt'));

-- New items for v2 templates the student does not have yet (folder containers, or anything missing), honouring
-- the same exclusions as provisioning. Parents are created before children.
do $$ declare pass integer; begin
  for pass in 1..2 loop
    insert into public.student_dms_items(student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,
      title,is_folder,requires_upload,condition_rule,status,sort_order,is_optional,special_kind,is_activation_payment,step_code)
    select s.id,v.stage,coalesce(stage.short_name,g.short_name),coalesce(stage.full_name,g.full_name),parent.item_id,'student',t.id,
      v.title,v.is_folder,v.requires_upload,v.condition_rule,
      case when public.dms_condition_excluded(v.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override,s.neet_qualification) then 'not_applicable' else 'pending' end,
      v.position,v.is_optional,v.special_kind,false,case when v.parent_code is null then v.code end
    from pg_temp.v2_031 v
    join public.dms_item_templates t on t.layout='georgia_v2' and t.code=v.code
    join public.dms_stage_templates g on g.stage_number=v.stage
    cross join public.students s
    left join lateral jsonb_to_recordset(s.dms_stages) stage(stage_number int,short_name text,full_name text) on stage.stage_number=v.stage
    left join pg_temp.v2_map_031 parent on parent.student_id=s.id and parent.code=v.parent_code
    where s.id in (select student_id from pg_temp.v2_students_031)
      and ((pass=1 and v.parent_code is null) or (pass=2 and v.parent_code is not null and parent.item_id is not null))
      and not v.is_activation
      and not exists(select from pg_temp.v2_map_031 m where m.student_id=s.id and m.code=v.code)
      and not (v.code=any(s.excluded_doc_codes))
      and not (not v.is_folder and exists(select from public.payment_categories c where c.receipt_title=v.title and c.key=any(s.excluded_payment_categories)))
    on conflict (student_id,template_item_id) do nothing;
    insert into pg_temp.v2_map_031(student_id,code,item_id)
    select i.student_id,t.code,i.id from public.student_dms_items i join public.dms_item_templates t on t.id=i.template_item_id and t.layout='georgia_v2'
     where i.student_id in (select student_id from pg_temp.v2_students_031)
    on conflict do nothing;
  end loop;
end $$;

-- Rename, re-parent, re-order and (Visa Payment Receipt) move each mapped item. Ids and files are untouched.
update public.student_dms_items i
   set title=v.title, parent_item_id=parent.item_id, stage_number=v.stage,
       stage_short_name=coalesce(stage.short_name,g.short_name), stage_full_name=coalesce(stage.full_name,g.full_name),
       sort_order=v.position, step_code=case when v.parent_code is null then v.code end, template_item_id=t.id
  from pg_temp.v2_map_031 m
  join pg_temp.v2_031 v on v.code=m.code
  join public.dms_item_templates t on t.layout='georgia_v2' and t.code=v.code
  join public.dms_stage_templates g on g.stage_number=v.stage
  join public.students s on s.id=m.student_id
  left join lateral jsonb_to_recordset(s.dms_stages) stage(stage_number int,short_name text,full_name text) on stage.stage_number=v.stage
  left join pg_temp.v2_map_031 parent on parent.student_id=m.student_id and parent.code=v.parent_code
 where i.id=m.item_id
   and (i.title,i.parent_item_id,i.stage_number,i.sort_order,i.step_code,i.template_item_id)
       is distinct from (v.title,parent.item_id,v.stage,v.position,case when v.parent_code is null then v.code end,t.id);

-- Custom root items added from Settings stay visible as extra steps after the standard ones in their stage.
update public.student_dms_items i set sort_order=100+i.sort_order
 where i.student_id in (select student_id from pg_temp.v2_students_031) and i.parent_item_id is null and not i.is_archived
   and i.step_code is null and i.sort_order<100;

insert into public.activity_logs(student_id,actor_id,actor_role,action,entity_type,entity_id,details)
select x.student_id,null,null,'dms.restructured','student',x.student_id,
  jsonb_build_object('layout','georgia_v2','steps',(select count(*) from public.student_dms_items i
    where i.student_id=x.student_id and i.parent_item_id is null and not i.is_archived))
  from pg_temp.v2_students_031 x;
update public.students s set dms_layout='georgia_v2' from pg_temp.v2_students_031 x where s.id=x.student_id and s.dms_layout<>'georgia_v2';

-- ---------------------------------------------------------------- Steps read model
-- One row per step (root item). Requirements = non-folder items of the subtree (max depth 3: folder → item →
-- Name Diversion person). display_number runs 1…N over the student's steps, so excluded steps leave no gaps.
-- Grouped by (student_id, step) so a student filter on the view reaches the aggregate (no full-table tally).
create or replace view public.student_dms_steps with (security_invoker=true) as
with tally as (
  select i.student_id, coalesce(g.id,p.id,i.id) as step_item_id,
    count(*) filter(where x.counted)::int as required_items,
    count(*) filter(where x.counted and i.status='completed' and (not i.is_activation_payment or s.gate0_cleared_at is not null))::int as completed_items,
    count(*) filter(where i.is_optional)::int as optional_items,
    coalesce(bool_or(i.status='in_progress'),false) as any_in_progress,
    coalesce(sum(x.files),0)::int as current_files
  from public.student_dms_items i
  join public.students s on s.id=i.student_id
  left join public.student_dms_items p on p.id=i.parent_item_id
  left join public.student_dms_items g on g.id=p.parent_item_id
  cross join lateral (select not i.is_optional and (i.is_activation_payment or i.status<>'not_applicable') as counted,
    (select count(*) from public.student_dms_files f where f.dms_item_id=i.id and f.is_current and f.file_kind='original') as files) x
  where not i.is_folder and not i.is_archived and not coalesce(p.is_archived,false) and not coalesce(g.is_archived,false)
  group by i.student_id, coalesce(g.id,p.id,i.id)
)
select r.student_id, r.id as step_item_id, r.step_code, r.stage_number, r.title, r.sort_order, r.is_folder,
  coalesce(t.required_items,0) as required_items, coalesce(t.completed_items,0) as completed_items,
  coalesce(t.optional_items,0) as optional_items, coalesce(t.current_files,0) as current_files,
  case
    when coalesce(t.required_items,0)=0 then case when r.status='not_applicable' or r.is_folder then 'not_applicable' else 'pending' end
    when t.completed_items>=t.required_items then 'completed'
    when t.completed_items>0 or t.any_in_progress or t.current_files>0 then 'in_progress'
    else 'pending' end as status,
  row_number() over (partition by r.student_id order by r.stage_number,r.sort_order,r.id)::int as display_number
from public.student_dms_items r
left join tally t on t.student_id=r.student_id and t.step_item_id=r.id
where r.parent_item_id is null and not r.is_archived;
revoke all on public.student_dms_steps from public,anon,authenticated;
grant select on public.student_dms_steps to authenticated;

-- ---------------------------------------------------------------- E. Stage progress (016 + georgia_v2 rules)
create or replace view public.student_stage_progress with (security_invoker=true) as
with counts as (
  select s.id as student_id, s.gate0_cleared_at is not null as activated, stages.stage_number,
    coalesce(snapshot.short_name,stages.short_name) as short_name,
    coalesce(snapshot.full_name,stages.full_name) as full_name,
    case when s.dms_layout='georgia_v2' then steps.completed_items else tally.completed_items end as completed_items,
    case when s.dms_layout='georgia_v2' then steps.applicable_items else tally.applicable_items end as applicable_items,
    s.dms_layout='georgia_v2' as open_layout,
    exists (
      select from public.student_fees f where f.student_id=s.id and f.is_gate and f.retired_at is null and (
        (f.status not in ('paid','waived') and f.amount>f.amount_paid)
        or (f.payment_type='upfront' and f.admission_dues_cleared_at is null))
    ) as admission_hold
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
      from public.student_dms_items i where i.student_id=s.id and i.stage_number=stages.stage_number and s.dms_layout<>'georgia_v2'
        and not i.is_archived and not i.is_folder and not i.is_optional and (i.is_activation_payment or i.status<>'not_applicable')
    ) tasks
  ) tally
  cross join lateral (
    select count(*) filter(where st.status='completed')::int as completed_items,
      count(*) filter(where st.status<>'not_applicable')::int as applicable_items
    from public.student_dms_steps st where st.student_id=s.id and st.stage_number=stages.stage_number and s.dms_layout='georgia_v2'
  ) steps
), ordered as (
  select *, coalesce(bool_or(completed_items<applicable_items) over (
    partition by student_id order by stage_number rows between unbounded preceding and 1 preceding
  ),false) as previous_open
  from counts
)
select student_id, activated, stage_number, short_name, full_name, completed_items, applicable_items,
  case
    when not activated then 'locked'
    when not open_layout and (previous_open or (stage_number=6 and admission_hold)) then 'locked'
    when completed_items=applicable_items then 'completed'
    else 'in_progress' end as status,
  case when applicable_items=0 then 0 else round(100.0*completed_items/applicable_items)::int end as progress_pct,
  case when not activated then 'activation' when open_layout then null when previous_open then 'previous_stage'
    when stage_number=6 and admission_hold then 'admission_dues' end as lock_reason
from ordered;

-- ---------------------------------------------------------------- Read model (029 + steps / layout / EQE)
create or replace function public.get_student_dms(p_student uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  with stages as materialized (select * from public.student_stage_progress where student_id=p_student)
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(i order by i.sort_order,i.id) from public.student_dms_items i where i.student_id=p_student),'[]'),
    'files',coalesce((select jsonb_agg(f order by f.uploaded_at desc,f.id) from public.student_dms_files f where f.student_id=p_student),'[]'),
    'apostilles',coalesce((select jsonb_agg(a order by a.grade) from public.student_visa_apostilles a where a.student_id=p_student),'[]'),
    'stages',coalesce((select jsonb_agg(s order by s.stage_number) from stages s),'[]'),
    'steps',coalesce((select jsonb_agg(st order by st.display_number) from public.student_dms_steps st where st.student_id=p_student),'[]'),
    'layout',(select s.dms_layout from public.students s where s.id=p_student),
    'requires_eqe',(select not ('EQE_APPLICATION'=any(s.excluded_doc_codes) or 'EQE_DOCUMENT'=any(s.excluded_doc_codes)) from public.students s where s.id=p_student),
    'progress',(select jsonb_build_object('activated',coalesce(bool_or(activated),false),
      'completed_items',coalesce(sum(completed_items),0),'applicable_items',coalesce(sum(applicable_items),0),
      'progress_pct',coalesce(round(100.0*sum(completed_items)/nullif(sum(applicable_items),0)),0)) from stages),
    'payment_categories',coalesce((select jsonb_agg(c order by c.sort_order) from public.payment_categories c
      where not exists(select from public.students s where s.id=p_student and c.key=any(s.excluded_payment_categories))),'[]'),
    'payments',coalesce((select jsonb_agg(p order by coalesce(p.paid_at,p.paid_on::timestamptz) desc,p.logged_at desc,p.id)
      from public.v_payment_records p where p.student_id=p_student),'[]'),
    'usd_to_inr_rate',(select value from public.app_settings where key='usd_to_inr_rate'),
    'admission',(select jsonb_build_object('fee_id',f.id,'payment_type',f.payment_type,
        'original_inr',case when o.student_id is not null then f.amount else coalesce(f.original_amount,f.amount) end,
        'discount_inr',case when o.student_id is not null then 0 else f.discount_inr end,'net_inr',f.amount,
        'received_inr',f.amount_paid,
        'pending_inr',(select coalesce(sum(t.amount),0) from public.payment_transactions t where t.student_fee_id=f.id and t.status='pending_verification'),
        'remaining_inr',case when f.status in ('paid','waived') then 0 else greatest(f.amount-f.amount_paid,0) end,
        'status',f.status,'dues_cleared_at',f.admission_dues_cleared_at,'dues_cleared_by',f.admission_dues_cleared_by)
      from public.student_fees f
      left join public.student_fee_overrides o on o.student_id=f.student_id and o.fee_category='admission_fee'
      where f.student_id=p_student and f.code='ADMISSION_FEE' and f.retired_at is null limit 1),
    'invoices',coalesce((select jsonb_agg(v order by v.version desc) from public.payment_invoices v where v.student_id=p_student),'[]'),
    'fee_balances',coalesce((select jsonb_agg(b order by b.sort_order) from public.v_student_fee_balances b where b.student_id=p_student),'[]'),
    'fee_revisions',coalesce((select jsonb_agg(r order by r.changed_at desc,r.id) from public.student_fee_override_audit r where r.student_id=p_student),'[]')
  )
$$;

-- ---------------------------------------------------------------- Template reordering stays within one layout
create or replace function public.move_dms_template(p_kind text,p_id uuid,p_direction integer)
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
   join public.dms_item_templates t on t.id=p_id and t.stage_template_id=i.stage_template_id and t.tab_category=i.tab_category
     and t.layout=i.layout and t.parent_template_id is not distinct from i.parent_template_id;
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

-- ---------------------------------------------------------------- Privileges
revoke all on function public.fn_students_snapshot_layout() from public,anon,authenticated;
revoke all on function public.dms_provision(uuid) from public,anon,authenticated;
revoke all on function public.move_dms_template(text,uuid,integer) from public,anon;
grant execute on function public.move_dms_template(text,uuid,integer) to authenticated;

commit;
