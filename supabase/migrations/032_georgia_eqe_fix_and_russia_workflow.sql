-- 032 · Georgia EQE Document correction + Russia workflow (5 stages · 11 steps) + per-layout payment structure.
-- Idempotent and data-preserving: no student_dms_files row, storage object, payment, invoice, override, audit or
-- activity row is deleted or rewritten. Existing checklist items keep their ids.
--
--   A. Georgia. EQE Application and EQE Document are independent. DTMU / TSMU / TMA keep EQE_APPLICATION excluded
--      but EQE_DOCUMENT is no longer excluded anywhere: universities and student snapshots drop it, and every
--      provisioned georgia_v2 student without a live EQE Document gets one back — the task 031 archived (same id,
--      files and status) when there is one, otherwise a new item from the georgia_v2 template. Steps therefore
--      run 1–22 (SEU, Avicenna, EW) and 1–21 (DTMU, TSMU, TMA); numbering stays derived (student_dms_steps).
--   B. Layouts are data. dms_layouts lists the layouts (legacy, georgia_v2, russia_v1) and replaces 031's check
--      constraints with foreign keys. dms_layout_stages gives a layout its own stage list (names + stage_kind
--      visa | departure); layouts without rows keep the global six stage templates. Every non-legacy layout is a
--      "step layout": a step is a root item, stages lock only before Enrollment Activation (031 rules).
--      Russia (country RU) → russia_v1: 5 stages / 11 steps, snapshotted at enrollment like Georgia. Existing
--      Russia students keep their legacy checklist (the layout is a snapshot). CSMU, Syktyvkar and Volgograd are
--      upserted under Russia (existing records are kept; only missing pieces are added).
--   C. Payments stay one engine. New category medical_charge (MEDICAL_CHARGE, ₹40,000). payment_layout_categories
--      says which categories a layout uses, how they group into cards (payment_groups), their UI labels, channel
--      overrides and whether a component is optional. A category a layout does not use (and the university's
--      active fee structure does not bill) is added to the student's excluded_payment_categories at enrollment
--      (025 mechanism, so every guard, view and the Payments tab follow); existing students get the same rule
--      once (only medical_charge is new). Russia: Admission ₹50,000 · First Instalment ₹3,00,000 · Second
--      Instalment card = Second Course Fee ₹3,00,000 + Hostel ₹70,000 + Medical Charge ₹40,000 + Documentation
--      Fee $2,900 + optional Personal Expenses (no default amount; never blocks the card; its fee row is created
--      when an amount is first set or paid). fn_resolve_payment_amounts follows the student's fee currency, so a
--      category can be INR for one country and USD for another. log_combined_payment, set_student_fee_amount,
--      the channel guard and get_student_dms read the student's layout.
begin;

-- ---------------------------------------------------------------- B. Layout registry
create table if not exists public.dms_layouts (
  code text primary key check (code ~ '^[a-z0-9_]+$'),
  name text not null,
  is_step_layout boolean not null default true,
  created_at timestamptz not null default now()
);
comment on table public.dms_layouts is '032: checklist layouts. Non-legacy layouts are step layouts (root item = step, no stage locks after activation).';
insert into public.dms_layouts(code,name,is_step_layout) values
  ('legacy','Legacy checklist (stage locks)',false),
  ('georgia_v2','Georgia · 6 stages / numbered steps',true),
  ('russia_v1','Russia · 5 stages / 11 steps',true)
on conflict (code) do update set name=excluded.name, is_step_layout=excluded.is_step_layout
 where (public.dms_layouts.name,public.dms_layouts.is_step_layout) is distinct from (excluded.name,excluded.is_step_layout);

alter table public.countries drop constraint if exists countries_dms_layout_check;
alter table public.students drop constraint if exists students_dms_layout_check;
alter table public.dms_item_templates drop constraint if exists dms_item_templates_layout_check;
do $$ begin
  if not exists(select from pg_constraint where conrelid='public.countries'::regclass and conname='countries_dms_layout_fkey') then
    alter table public.countries add constraint countries_dms_layout_fkey foreign key (dms_layout) references public.dms_layouts(code);
  end if;
  if not exists(select from pg_constraint where conrelid='public.students'::regclass and conname='students_dms_layout_fkey') then
    alter table public.students add constraint students_dms_layout_fkey foreign key (dms_layout) references public.dms_layouts(code);
  end if;
  if not exists(select from pg_constraint where conrelid='public.dms_item_templates'::regclass and conname='dms_item_templates_layout_fkey') then
    alter table public.dms_item_templates add constraint dms_item_templates_layout_fkey foreign key (layout) references public.dms_layouts(code);
  end if;
end $$;

create table if not exists public.dms_layout_stages (
  layout text not null references public.dms_layouts(code) on delete cascade,
  stage_number integer not null check (stage_number between 1 and 6),
  short_name text not null,
  full_name text not null,
  stage_kind text check (stage_kind in ('visa','departure')),
  primary key (layout, stage_number)
);
comment on table public.dms_layout_stages is '032: a layout''s own stage list (else the global dms_stage_templates). stage_kind marks the Visa / Travel stages.';
insert into public.dms_layout_stages(layout,stage_number,short_name,full_name,stage_kind) values
  ('russia_v1',1,'Initial Processing','Initial Processing',null),
  ('russia_v1',2,'Admission & Invitation','Admission & Invitation',null),
  ('russia_v1',3,'Documentation & Visa','Documentation & Visa','visa'),
  ('russia_v1',4,'Payments','Payments',null),
  ('russia_v1',5,'Pre-Departure','Pre-Departure','departure')
on conflict (layout,stage_number) do update set short_name=excluded.short_name, full_name=excluded.full_name, stage_kind=excluded.stage_kind
 where (public.dms_layout_stages.short_name,public.dms_layout_stages.full_name,public.dms_layout_stages.stage_kind)
   is distinct from (excluded.short_name,excluded.full_name,excluded.stage_kind);

update public.countries set dms_layout='russia_v1' where code='RU' and dms_layout='legacy';
insert into public.countries(code,name,is_active,dms_layout)
select 'RU','Russia',true,'russia_v1' where not exists(select from public.countries where code='RU');
update public.countries set is_active=true where code='RU' and not is_active;
comment on column public.countries.dms_layout is '031/032: checklist layout for students of this country (dms_layouts.code).';

-- ---------------------------------------------------------------- A. Georgia: EQE Document applies to every university
update public.universities set excluded_doc_codes=array_remove(excluded_doc_codes,'EQE_DOCUMENT')
 where 'EQE_DOCUMENT'=any(excluded_doc_codes);
update public.students set excluded_doc_codes=array_remove(excluded_doc_codes,'EQE_DOCUMENT')
 where 'EQE_DOCUMENT'=any(excluded_doc_codes);
comment on column public.universities.requires_eqe is '031/032: false when EQE Application is excluded (EQE Document always applies).';

create temporary table if not exists eqe_032(student_id uuid primary key, item_id uuid, restored boolean not null default false) on commit drop;
insert into pg_temp.eqe_032(student_id)
select s.id from public.students s
 where s.dms_layout='georgia_v2' and s.dms_stages is not null and not ('EQE_DOCUMENT'=any(s.excluded_doc_codes))
   and not exists(select from public.student_dms_items i
     join public.dms_item_templates t on t.id=i.template_item_id and t.layout='georgia_v2' and t.code='EQE_DOCUMENT'
     where i.student_id=s.id and not i.is_archived)
   and not exists(select from public.student_dms_items i where i.student_id=s.id and not i.is_archived and i.step_code='EQE_DOCUMENT')
on conflict do nothing;

-- The task 031 archived (or any archived EQE Document task): prefer the v2 template row, then the one holding files.
update pg_temp.eqe_032 x set item_id=(
  select i.id from public.student_dms_items i
    left join public.dms_item_templates t on t.id=i.template_item_id
   where i.student_id=x.student_id and i.is_archived and not i.is_folder
     and ((t.layout='georgia_v2' and t.code='EQE_DOCUMENT')
       or (i.stage_number=3 and i.parent_item_id is null and i.title in ('EQE Documents','EQE Document')))
   order by (t.layout='georgia_v2' and t.code='EQE_DOCUMENT') desc nulls last,
     (select count(*) from public.student_dms_files f where f.dms_item_id=i.id and f.is_current) desc,
     i.created_at, i.id
   limit 1), restored=true
 where x.item_id is null;
update pg_temp.eqe_032 set restored=false where item_id is null;

update public.student_dms_items i
   set is_archived=false, title=t.title, parent_item_id=null, stage_number=3,
       stage_short_name=coalesce(stage.short_name,g.short_name), stage_full_name=coalesce(stage.full_name,g.full_name),
       sort_order=t.sort_order, step_code='EQE_DOCUMENT', template_item_id=t.id
  from pg_temp.eqe_032 x
  join public.students s on s.id=x.student_id
  join public.dms_item_templates t on t.layout='georgia_v2' and t.code='EQE_DOCUMENT'
  join public.dms_stage_templates g on g.id=t.stage_template_id
  left join lateral jsonb_to_recordset(s.dms_stages) stage(stage_number int,short_name text,full_name text) on stage.stage_number=g.stage_number
 where i.id=x.item_id and x.restored;

insert into public.student_dms_items(student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,
  title,is_folder,requires_upload,condition_rule,status,sort_order,is_optional,special_kind,is_activation_payment,step_code)
select s.id,g.stage_number,coalesce(stage.short_name,g.short_name),coalesce(stage.full_name,g.full_name),null,t.tab_category,t.id,
  t.title,false,t.requires_upload,t.condition_rule,'pending',t.sort_order,t.is_optional,t.special_kind,false,'EQE_DOCUMENT'
  from pg_temp.eqe_032 x
  join public.students s on s.id=x.student_id
  join public.dms_item_templates t on t.layout='georgia_v2' and t.code='EQE_DOCUMENT'
  join public.dms_stage_templates g on g.id=t.stage_template_id
  left join lateral jsonb_to_recordset(s.dms_stages) stage(stage_number int,short_name text,full_name text) on stage.stage_number=g.stage_number
 where not x.restored
on conflict (student_id,template_item_id) do nothing;

insert into public.activity_logs(student_id,actor_id,actor_role,action,entity_type,entity_id,details)
select x.student_id,null,null,'dms.step_restored','student',x.student_id,
  jsonb_build_object('step_code','EQE_DOCUMENT','restored_item',x.item_id,'reason','032_eqe_document_all_georgia')
  from pg_temp.eqe_032 x;

-- ---------------------------------------------------------------- B. Russia templates (russia_v1)
create temporary table if not exists ru_032 (
  code text primary key, stage integer not null, parent_code text, position integer not null, title text not null,
  is_folder boolean not null default false, requires_upload boolean not null default true, is_optional boolean not null default false,
  special_kind text, is_activation boolean not null default false
) on commit drop;
insert into pg_temp.ru_032(code,stage,parent_code,position,title,is_folder,requires_upload,is_optional,special_kind,is_activation) values
 -- Stage 01 · Initial Processing
 ('INITIAL_PAYMENT',1,null,1,'Initial Payment',true,false,false,null,false),
 ('ADMISSION_FEE',1,'INITIAL_PAYMENT',1,'Admission Fee',false,true,false,null,true),
 ('ADMISSION_FEE_RECEIPT',1,'INITIAL_PAYMENT',2,'Admission Fee Receipt',false,true,true,null,false),
 ('DOCUMENT_COLLECTION',1,null,2,'Document Collection',true,false,false,null,false),
 ('STUDENT_PASSPORT',1,'DOCUMENT_COLLECTION',1,'Student Passport',false,true,false,'student_passport',false),
 ('CLASS_10_MARKSHEET',1,'DOCUMENT_COLLECTION',2,'Class 10th Marksheet',false,true,false,'marksheet',false),
 ('CLASS_12_MARKSHEET',1,'DOCUMENT_COLLECTION',3,'Class 12th Marksheet',false,true,false,'marksheet',false),
 ('CLASS_12_LEAVING_CERTIFICATE',1,'DOCUMENT_COLLECTION',4,'Class 12th Leaving Certificate',false,true,false,null,false),
 ('BIRTH_CERTIFICATE',1,'DOCUMENT_COLLECTION',5,'Birth Certificate',false,true,false,null,false),
 ('AADHAAR_CARD',1,'DOCUMENT_COLLECTION',6,'Aadhaar Card',false,true,false,null,false),
 ('PAN_CARD',1,'DOCUMENT_COLLECTION',7,'PAN Card',false,true,false,null,false),
 ('MOTHER_AADHAAR_CARD',1,'DOCUMENT_COLLECTION',8,'Mother''s Aadhaar Card',false,true,false,null,false),
 ('MOTHER_PAN_CARD',1,'DOCUMENT_COLLECTION',9,'Mother''s PAN Card',false,true,false,null,false),
 ('FATHER_AADHAAR_CARD',1,'DOCUMENT_COLLECTION',10,'Father''s Aadhaar Card',false,true,false,null,false),
 ('FATHER_PAN_CARD',1,'DOCUMENT_COLLECTION',11,'Father''s PAN Card',false,true,false,null,false),
 ('MOTHER_PASSPORT',1,'DOCUMENT_COLLECTION',12,'Mother''s Passport',false,true,true,null,false),
 ('FATHER_PASSPORT',1,'DOCUMENT_COLLECTION',13,'Father''s Passport',false,true,true,null,false),
 ('APPLICATION_SUBMISSION',1,null,3,'Application Submission',false,true,false,null,false),
 -- Stage 02 · Admission & Invitation
 ('ADMISSION_LETTER',2,null,4,'Admission Letter',false,true,false,null,false),
 ('INVITATION_LETTER',2,null,5,'Invitation Letter',false,true,false,null,false),
 ('HIV_TEST',2,null,6,'HIV Test',false,true,false,null,false),
 -- Stage 03 · Documentation & Visa
 ('MARKSHEET_APOSTILLE',3,null,7,'10th/12th Marksheet Apostille',true,false,false,null,false),
 ('CLASS_10_MARKSHEET_APOSTILLE',3,'MARKSHEET_APOSTILLE',1,'Class 10th Marksheet Apostille',false,true,false,null,false),
 ('CLASS_12_MARKSHEET_APOSTILLE',3,'MARKSHEET_APOSTILLE',2,'Class 12th Marksheet Apostille',false,true,false,null,false),
 ('VISA_APPLICATION',3,null,8,'Visa Application',false,true,false,null,false),
 ('VISA_PAYMENT_RECEIPT',3,null,9,'Visa Payment Receipt',false,true,false,null,false),
 -- Stage 04 · Payments (receipt tasks of every Russia payment component; synced from Payments)
 ('PAYMENT',4,null,10,'Payment',true,false,false,null,false),
 ('FIRST_INSTALMENT_RECEIPT',4,'PAYMENT',1,'First Instalment Receipt',false,true,false,null,false),
 ('SECOND_INSTALMENT_RECEIPT',4,'PAYMENT',2,'Second Instalment Receipt',false,true,false,null,false),
 ('HOSTEL_RECEIPT',4,'PAYMENT',3,'Hostel Receipt',false,true,false,null,false),
 ('MEDICAL_CHARGE_RECEIPT',4,'PAYMENT',4,'Medical Charge Receipt',false,true,false,null,false),
 ('DOCUMENTATION_PAYMENT_RECEIPT',4,'PAYMENT',5,'Documentation Payment Receipt',false,true,false,null,false),
 ('PERSONAL_EXPENSES_RECEIPT',4,'PAYMENT',6,'Personal Expenses Receipt',false,true,true,null,false),
 -- Stage 05 · Pre-Departure
 ('FLIGHT_TICKET',5,null,11,'Flight Ticket',false,true,false,null,false)
on conflict (code) do nothing;

insert into public.dms_item_templates(stage_template_id,parent_template_id,tab_category,title,is_folder,requires_upload,is_optional,
  condition_rule,special_kind,is_activation_payment,sort_order,code,layout)
select g.id,null,'student',v.title,v.is_folder,v.requires_upload,v.is_optional,'none',v.special_kind,v.is_activation,v.position,v.code,'russia_v1'
  from pg_temp.ru_032 v join public.dms_stage_templates g on g.stage_number=v.stage
 where v.parent_code is null
   and not exists(select from public.dms_item_templates t where t.layout='russia_v1' and t.code=v.code);
insert into public.dms_item_templates(stage_template_id,parent_template_id,tab_category,title,is_folder,requires_upload,is_optional,
  condition_rule,special_kind,is_activation_payment,sort_order,code,layout)
select p.stage_template_id,p.id,'student',v.title,v.is_folder,v.requires_upload,v.is_optional,'none',v.special_kind,v.is_activation,v.position,v.code,'russia_v1'
  from pg_temp.ru_032 v join public.dms_item_templates p on p.layout='russia_v1' and p.code=v.parent_code
 where v.parent_code is not null
   and not exists(select from public.dms_item_templates t where t.layout='russia_v1' and t.code=v.code);

-- ---------------------------------------------------------------- Provisioning (031 + layout stage lists, any step layout)
create or replace function public.dms_provision(sid uuid) returns void language plpgsql security definer set search_path='' as $$
declare s public.students; v_layout text; v_own_stages boolean;
begin
 select * into strict s from public.students where id=sid for update;
 if s.dms_stages is not null then return; end if;
 lock table public.dms_stage_templates,public.dms_item_templates in share mode;
 v_layout := coalesce(s.dms_layout,'legacy');
 v_own_stages := exists(select from public.dms_layout_stages l where l.layout=v_layout);
 update public.students set dms_stages=case when v_own_stages then
     (select jsonb_agg(jsonb_build_object('stage_number',l.stage_number,'short_name',l.short_name,'full_name',l.full_name,'stage_kind',l.stage_kind)
       order by l.stage_number) from public.dms_layout_stages l where l.layout=v_layout)
   else (select coalesce(jsonb_agg(jsonb_build_object('stage_number',stage_number,'short_name',short_name,'full_name',full_name)
       order by sort_order,stage_number),'[]') from public.dms_stage_templates where is_active) end
  where id=sid;
 with templates as materialized (
   select t.*,gen_random_uuid() snapshot_id,g.stage_number,coalesce(l.short_name,g.short_name) short_name,coalesce(l.full_name,g.full_name) full_name
   from public.dms_item_templates t join public.dms_stage_templates g on g.id=t.stage_template_id
   left join public.dms_layout_stages l on l.layout=t.layout and l.stage_number=g.stage_number
   where t.is_active and g.is_active and t.layout=v_layout
     and (not v_own_stages or l.stage_number is not null)
     and not (t.code is not null and t.code=any(coalesce(s.excluded_doc_codes,'{}')))
     and not (not t.is_folder and exists(select from public.payment_categories c
       where c.receipt_title=t.title and c.key=any(coalesce(s.excluded_payment_categories,'{}'))))
 )
 insert into public.student_dms_items(id,student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,title,is_folder,requires_upload,condition_rule,status,sort_order,is_optional,special_kind,is_activation_payment,step_code)
 select t.snapshot_id,s.id,t.stage_number,t.short_name,t.full_name,p.snapshot_id,t.tab_category,t.id,t.title,t.is_folder,t.requires_upload,t.condition_rule,
 case when public.dms_condition_excluded(t.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override,s.neet_qualification) then 'not_applicable' else 'pending' end,
 t.sort_order,t.is_optional,t.special_kind,t.is_activation_payment,
 case when t.layout<>'legacy' and t.parent_template_id is null then t.code end
 from templates t left join templates p on p.id=t.parent_template_id where t.parent_template_id is null or p.id is not null;
end $$;

-- ---------------------------------------------------------------- Stage progress (031 for every step layout + stage_kind)
-- Columns as 031 plus stage_kind (appended). Step layouts count steps and lock only before Enrollment Activation;
-- a layout with its own stage list shows exactly those stages (Russia: 5).
create or replace view public.student_stage_progress with (security_invoker=true) as
with counts as (
  select s.id as student_id, s.gate0_cleared_at is not null as activated, stages.stage_number,
    coalesce(snapshot.short_name,stages.short_name) as short_name,
    coalesce(snapshot.full_name,stages.full_name) as full_name,
    case when s.dms_layout<>'legacy' then steps.completed_items else tally.completed_items end as completed_items,
    case when s.dms_layout<>'legacy' then steps.applicable_items else tally.applicable_items end as applicable_items,
    s.dms_layout<>'legacy' as open_layout,
    exists (
      select from public.student_fees f where f.student_id=s.id and f.is_gate and f.retired_at is null and (
        (f.status not in ('paid','waived') and f.amount>f.amount_paid)
        or (f.payment_type='upfront' and f.admission_dues_cleared_at is null))
    ) as admission_hold,
    stages.stage_kind
  from public.students s
  cross join lateral (
    select exists(select from public.dms_layout_stages l where l.layout=s.dms_layout) as own,
      (select jsonb_agg(jsonb_build_object('stage_number',l.stage_number,'short_name',l.short_name,'full_name',l.full_name,'stage_kind',l.stage_kind)
        order by l.stage_number) from public.dms_layout_stages l where l.layout=s.dms_layout) as rows
  ) lay
  cross join lateral (
    select v.stage_number, v.short_name, v.full_name,
      case when v.stage_number in (4,5) then 'visa' when v.stage_number=6 then 'departure' end as stage_kind
    from (values
     (1,'Onboarding','Onboarding'),(2,'Payment Processing','Payment Processing'),
     (3,'Documentation','Documentation'),(4,'Visa Application','Visa Application'),
     (5,'Visa Approval','Visa Approval'),(6,'Pre-Departure','Pre-Departure')
    ) v(stage_number,short_name,full_name)
    where not lay.own
    union all
    select x.stage_number, x.short_name, x.full_name, x.stage_kind
    from jsonb_to_recordset(coalesce(s.dms_stages,lay.rows)) x(stage_number int,short_name text,full_name text,stage_kind text)
    where lay.own
  ) stages
  left join lateral jsonb_to_recordset(s.dms_stages) as snapshot(stage_number int,short_name text,full_name text)
    on snapshot.stage_number=stages.stage_number
  cross join lateral (
    select count(*) filter(where done)::int as completed_items,count(*)::int as applicable_items
    from (
      select i.status='completed' and (not i.is_activation_payment or s.gate0_cleared_at is not null) as done
      from public.student_dms_items i where i.student_id=s.id and i.stage_number=stages.stage_number and s.dms_layout='legacy'
        and not i.is_archived and not i.is_folder and not i.is_optional and (i.is_activation_payment or i.status<>'not_applicable')
    ) tasks
  ) tally
  cross join lateral (
    select count(*) filter(where st.status='completed')::int as completed_items,
      count(*) filter(where st.status<>'not_applicable')::int as applicable_items
    from public.student_dms_steps st where st.student_id=s.id and st.stage_number=stages.stage_number and s.dms_layout<>'legacy'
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
    when stage_number=6 and admission_hold then 'admission_dues' end as lock_reason,
  stage_kind
from ordered;

-- ---------------------------------------------------------------- C. Payments: category, groups, layout configuration
alter table public.payment_categories drop constraint if exists payment_categories_key_check;
alter table public.payment_categories add constraint payment_categories_key_check
  check (key in ('admission_fee','first_instalment','second_instalment','documents_processing_fee','trc_fee','hostel_fee','personal_expenses','medical_charge'));

insert into public.payment_categories as c (key,display_name,expected_usd,expected_inr,fee_code,receipt_title,receipt_stage,sort_order,allowed_channels,coverage)
values ('medical_charge','Medical Charge',null,40000,'MEDICAL_CHARGE','Medical Charge Receipt',4,8,array['wsfx','link_payment'],null)
on conflict (key) do update set display_name=excluded.display_name, expected_usd=excluded.expected_usd,
  expected_inr=excluded.expected_inr, fee_code=excluded.fee_code, receipt_title=excluded.receipt_title,
  receipt_stage=excluded.receipt_stage, sort_order=excluded.sort_order,
  allowed_channels=excluded.allowed_channels, coverage=excluded.coverage
where (c.display_name,c.expected_usd,c.expected_inr,c.fee_code,c.receipt_title,c.receipt_stage,c.sort_order,c.allowed_channels,c.coverage)
  is distinct from (excluded.display_name,excluded.expected_usd,excluded.expected_inr,excluded.fee_code,excluded.receipt_title,
    excluded.receipt_stage,excluded.sort_order,excluded.allowed_channels,excluded.coverage);

create table if not exists public.payment_groups (
  key text primary key check (key ~ '^[a-z0-9_]+$'),
  label text not null
);
insert into public.payment_groups(key,label) values ('second_instalment','Second Instalment'),('forex','Forex')
on conflict (key) do update set label=excluded.label where public.payment_groups.label is distinct from excluded.label;

create table if not exists public.payment_layout_categories (
  layout text not null references public.dms_layouts(code) on delete cascade,
  category text not null references public.payment_categories(key),
  group_key text references public.payment_groups(key),
  sort_order integer not null,
  label text,
  is_optional boolean not null default false,
  allowed_channels text[] check (allowed_channels is null or allowed_channels <@ array['wsfx','link_payment']),
  currency public.currency_code,
  primary key (layout, category),
  check (not is_optional or group_key is not null),
  check (category<>'admission_fee' or (group_key is null and not is_optional))
);
comment on table public.payment_layout_categories is '032: payment categories a layout uses, their Payments-tab card (group_key; null = own card), label, channel override and optional flag. Optional components have no default fee: the fee row is created when an amount is first set or paid.';

insert into public.payment_layout_categories(layout,category,group_key,sort_order,label,is_optional,allowed_channels,currency)
select l.layout,v.category,v.group_key,v.sort_order,v.label,false,null,null
  from (values ('legacy'),('georgia_v2')) l(layout)
 cross join (values
   ('admission_fee',null,1,null),('first_instalment',null,2,null),
   ('second_instalment','second_instalment',3,'Second Course Fee'),('documents_processing_fee','second_instalment',4,'Documentation Fee'),
   ('trc_fee','second_instalment',5,'TRC Fee'),
   ('hostel_fee','forex',6,'Hostel Fee'),('personal_expenses','forex',7,'Personal Expenses')
 ) v(category,group_key,sort_order,label)
union all
select 'russia_v1',v.category,v.group_key,v.sort_order,v.label,v.is_optional,v.channels,v.currency::public.currency_code
  from (values
   ('admission_fee',null,1,null,false,null::text[],null),
   ('first_instalment',null,2,null,false,array['wsfx','link_payment'],null),
   ('second_instalment','second_instalment',3,'Second Course Fee',false,array['wsfx','link_payment'],null),
   ('hostel_fee','second_instalment',4,'Hostel Fee',false,array['wsfx','link_payment'],null),
   ('medical_charge','second_instalment',5,'Medical Charge',false,array['wsfx','link_payment'],null),
   ('documents_processing_fee','second_instalment',6,'Documentation Fee',false,array['wsfx','link_payment'],null),
   ('personal_expenses','second_instalment',7,'Personal Expenses',true,array['wsfx','link_payment'],'USD')
  ) v(category,group_key,sort_order,label,is_optional,channels,currency)
on conflict (layout,category) do nothing;

-- Categories a layout does not use are excluded for its students, unless the university's active fee
-- structure bills them. Same snapshot as 025 (forced at enrollment) plus this rule.
create or replace function public.fn_layout_excluded_categories(p_layout text,p_university uuid) returns text[]
language sql stable security definer set search_path='' as $$
  select coalesce(array_agg(c.key order by c.sort_order),'{}') from public.payment_categories c
   where c.key<>'admission_fee'
     and exists(select from public.payment_layout_categories l where l.layout=p_layout)
     and not exists(select from public.payment_layout_categories l where l.layout=p_layout and l.category=c.key)
     and not exists(select from public.fee_structure_items i join public.fee_structures fs on fs.id=i.fee_structure_id and fs.is_active
                     where fs.university_id=p_university and i.code=c.fee_code)
$$;

create or replace function public.fn_students_snapshot_exclusions() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_layout text; v_extra text[];
begin
  select coalesce(u.excluded_doc_codes,'{}'), coalesce(u.excluded_payment_categories,'{}'), c.dms_layout
    into new.excluded_doc_codes, new.excluded_payment_categories, v_layout
    from public.universities u left join public.countries c on c.id=u.country_id where u.id=new.university_id;
  new.excluded_doc_codes := coalesce(new.excluded_doc_codes,'{}');
  new.excluded_payment_categories := coalesce(new.excluded_payment_categories,'{}');
  v_extra := public.fn_layout_excluded_categories(coalesce(v_layout,'legacy'),new.university_id);
  new.excluded_payment_categories := new.excluded_payment_categories
    || array(select k from unnest(v_extra) k where not (k=any(new.excluded_payment_categories)));
  return new;
end $$;

-- Existing students: the same rule, never for a category the student already has a fee row or payment in.
update public.students s
   set excluded_payment_categories=s.excluded_payment_categories||x.extra
  from (
    select st.id, array_agg(k order by k) extra
      from public.students st
      cross join lateral unnest(public.fn_layout_excluded_categories(st.dms_layout,st.university_id)) k
      join public.payment_categories c on c.key=k
     where not (k=any(st.excluded_payment_categories))
       and not exists(select from public.student_fees f where f.student_id=st.id and f.code=c.fee_code)
       and not exists(select from public.payment_transactions t where t.student_id=st.id and t.category=k)
     group by st.id
  ) x
 where s.id=x.id;

-- ---------------------------------------------------------------- Russia universities + fee structures
create temporary table if not exists ru_unis_032(code text primary key, name text, short_name text, city text, display_order int) on commit drop;
insert into pg_temp.ru_unis_032 values
  ('CSMU','CSMU','CSMU',null,1),
  ('SYKTYVKAR','Syktyvkar State University','Syktyvkar','Syktyvkar',2),
  ('VOLGOGRAD','Volgograd State Medical University','Volgograd','Volgograd',3)
on conflict do nothing;

insert into public.universities(country_id,workflow_template_id,code,name,short_name,city,is_active,display_order,default_course)
select ru.id, seu.workflow_template_id, n.code, n.name, n.short_name, n.city, true, n.display_order, seu.default_course
  from pg_temp.ru_unis_032 n
  join public.countries ru on ru.code='RU'
  join public.universities seu on seu.code='SEU'
 where not exists(select from public.universities u where u.code=n.code or u.name=n.name
                   or (u.country_id=ru.id and lower(u.short_name)=lower(n.short_name)));

-- Existing records are kept as they are; they are only activated and ordered.
update public.universities u set is_active=true, display_order=n.display_order
  from pg_temp.ru_unis_032 n, public.countries ru
 where ru.code='RU' and u.country_id=ru.id and (u.code=n.code or u.name=n.name or lower(u.short_name)=lower(n.short_name))
   and (not u.is_active or u.display_order is distinct from n.display_order);

insert into public.fee_structures(university_id,name,version)
select u.id, u.short_name||' Russia MBBS Fees v1',
       coalesce((select max(f.version) from public.fee_structures f where f.university_id=u.id),0)+1
  from public.universities u join public.countries ru on ru.id=u.country_id and ru.code='RU'
  join pg_temp.ru_unis_032 n on u.code=n.code or u.name=n.name or lower(u.short_name)=lower(n.short_name)
 where not exists(select from public.fee_structures f where f.university_id=u.id and f.is_active);

-- Items missing by code are added (existing items and amounts are never changed). Unlock rules mirror SEU's.
insert into public.fee_structure_items(fee_structure_id,code,name,sequence,amount,currency,is_gate,unlock_after_step_code,unlock_after_fee_code)
select fs.id, v.code, v.name,
       coalesce((select max(i.sequence) from public.fee_structure_items i where i.fee_structure_id=fs.id),0)
         + row_number() over (partition by fs.id order by v.seq),
       v.amount, v.currency::public.currency_code, v.is_gate,
       case when v.is_gate then null else coalesce(
         (select i.unlock_after_step_code from public.fee_structure_items i join public.fee_structures s on s.id=i.fee_structure_id and s.is_active
           join public.universities x on x.id=s.university_id and x.code='SEU' where i.code=v.rule_from),
         (select i.unlock_after_step_code from public.fee_structure_items i join public.fee_structures s on s.id=i.fee_structure_id and s.is_active
           join public.universities x on x.id=s.university_id and x.code='SEU' where i.code='INSTALLMENT_1')) end,
       null
  from public.fee_structures fs
  join public.universities u on u.id=fs.university_id and fs.is_active
  join public.countries ru on ru.id=u.country_id and ru.code='RU'
  join pg_temp.ru_unis_032 n on u.code=n.code or u.name=n.name or lower(u.short_name)=lower(n.short_name)
 cross join (values
   (1,'ADMISSION_FEE','Admission Fee',50000.00,'INR',true,null),
   (2,'INSTALLMENT_1','First Instalment',300000.00,'INR',false,'INSTALLMENT_1'),
   (3,'INSTALLMENT_2','Second Course Fee',300000.00,'INR',false,'INSTALLMENT_2'),
   (4,'ACCOMMODATION_FEE','Hostel Fee',70000.00,'INR',false,'INSTALLMENT_2'),
   (5,'MEDICAL_CHARGE','Medical Charge',40000.00,'INR',false,'INSTALLMENT_2'),
   (6,'DOCUMENT_PROCESSING_FEE','Documentation Fee',2900.00,'USD',false,'INSTALLMENT_2')
 ) v(seq,code,name,amount,currency,is_gate,rule_from)
 where not exists(select from public.fee_structure_items e where e.fee_structure_id=fs.id and e.code=v.code);

-- ---------------------------------------------------------------- Payment engine: currency, channels, optional components
-- Same as 028 except the branch follows the student's fee currency (a category may be INR for one country and
-- USD for another). USD fees still need both manual amounts; INR fees need the INR amount.
create or replace function public.fn_resolve_payment_amounts(cat public.payment_categories,fee public.student_fees,
  p_amount_usd numeric,p_amount_inr numeric,p_rate numeric,p_paid_currency text,
  out ledger numeric,out usd numeric,out inr numeric,out rate numeric,out paid public.currency_code)
language plpgsql stable security definer set search_path='' as $$
begin
  if coalesce(fee.currency::text, case when cat.expected_usd is null then 'INR' else 'USD' end)='INR' then
    if p_amount_inr is null or p_amount_inr<=0 then perform public.fn_raise('INVALID_AMOUNT','Enter an INR amount greater than zero.'); end if;
    if cat.expected_usd is null and coalesce(p_paid_currency,'INR')<>'INR' then
      perform public.fn_raise('INVALID_CURRENCY',cat.display_name||' is collected in INR.'); end if;
    usd:=null; rate:=null; inr:=round(p_amount_inr,2); paid:='INR';
  else
    if p_amount_usd is null or p_amount_usd<=0 then perform public.fn_raise('INVALID_AMOUNT','Enter a USD amount greater than zero.'); end if;
    if p_amount_inr is null or p_amount_inr<=0 then perform public.fn_raise('INVALID_AMOUNT','Enter the INR amount greater than zero.'); end if;
    if coalesce(p_paid_currency,'USD') not in ('INR','USD') then perform public.fn_raise('INVALID_CURRENCY','Choose INR or USD.'); end if;
    usd:=round(p_amount_usd,2); inr:=round(p_amount_inr,2); rate:=null; paid:=coalesce(p_paid_currency,'USD')::public.currency_code;
  end if;
  ledger:=case fee.currency when 'USD' then usd when 'INR' then inr end;
  if ledger is null then perform public.fn_raise('CURRENCY_MISMATCH',format('%s is billed in %s.',fee.name,fee.currency)); end if;
end $$;

-- The student's layout row for a category (null when the layout has no payment configuration).
create or replace function public.fn_student_payment_config(p_student uuid,p_category text) returns public.payment_layout_categories
language sql stable security definer set search_path='' as $$
  select l.* from public.students s join public.payment_layout_categories l on l.layout=s.dms_layout and l.category=p_category
   where s.id=p_student
$$;

-- Same as 014, plus: a layout-optional component has no default fee (AMOUNT_REQUIRED until one is set or paid).
create or replace function public.ensure_category_fee(p_student uuid,p_category text) returns public.student_fees
language plpgsql security definer set search_path='' as $$
declare cat public.payment_categories; fee public.student_fees; cfg public.payment_layout_categories;
begin
  select * into cat from public.payment_categories where key=p_category;
  if not found then perform public.fn_raise('INVALID_CATEGORY','Unknown payment category.'); end if;
  select * into fee from public.student_fees where student_id=p_student and code=cat.fee_code for update;
  if found then return fee; end if;
  cfg := public.fn_student_payment_config(p_student,p_category);
  if coalesce(cfg.is_optional,false) then
    perform public.fn_raise('AMOUNT_REQUIRED',format('Enter the %s amount first.',coalesce(cfg.label,cat.display_name))); end if;
  insert into public.student_fees(student_id,code,name,sequence,amount,currency,is_gate,status,unlocked_at)
  values (p_student,cat.fee_code,cat.display_name,
    coalesce((select max(sequence) from public.student_fees where student_id=p_student),0)+1,
    coalesce(cat.expected_usd,cat.expected_inr),case when cat.expected_usd is null then 'INR' else 'USD' end::public.currency_code,
    false,'due',now())
  returning * into fee;
  perform public.fn_log_activity(p_student,'fee.created','student_fee',fee.id,
    jsonb_build_object('code',fee.code,'name',fee.name,'amount',fee.amount,'currency',fee.currency));
  return fee;
end $$;

-- Creates the fee row of a layout-optional component with the amount staff entered (no-op when it exists).
create or replace function public.fn_ensure_optional_fee(p_student uuid,p_category text,p_amount numeric,p_reason text)
returns public.student_fees language plpgsql security definer set search_path='' as $$
declare cat public.payment_categories; fee public.student_fees; cfg public.payment_layout_categories;
begin
  select * into cat from public.payment_categories where key=p_category;
  select * into fee from public.student_fees where student_id=p_student and code=cat.fee_code and retired_at is null for update;
  if found then return fee; end if;
  cfg := public.fn_student_payment_config(p_student,p_category);
  if not coalesce(cfg.is_optional,false) then return null; end if;
  if p_amount is null or p_amount<=0 then
    perform public.fn_raise('INVALID_AMOUNT',format('Enter the %s amount (greater than zero).',coalesce(cfg.label,cat.display_name))); end if;
  insert into public.student_fees(student_id,code,name,sequence,amount,currency,is_gate,status,unlocked_at)
  values (p_student,cat.fee_code,coalesce(cfg.label,cat.display_name),
    coalesce((select max(sequence) from public.student_fees where student_id=p_student),0)+1,
    round(p_amount,2),coalesce(cfg.currency,case when cat.expected_usd is null then 'INR' else 'USD' end::public.currency_code),
    false,'due',now())
  returning * into fee;
  perform public.fn_log_activity(p_student,'fee.created','student_fee',fee.id,
    jsonb_build_object('code',fee.code,'name',fee.name,'amount',fee.amount,'currency',fee.currency,'optional',true,'reason',p_reason));
  return fee;
end $$;

-- Same body as 019 + the optional-component fee row (amount = what is being paid, in the component's currency).
create or replace function public.log_student_payment(p_student uuid,p_category text,p_method public.payment_method,
  p_paid_at timestamptz,p_amount_usd numeric default null,p_amount_inr numeric default null,p_exchange_rate numeric default null,
  p_paid_currency text default null,p_reference text default null,p_remarks text default null,
  p_payment_channel text default null,p_payment_mode text default null,p_auto_confirm boolean default true)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_status public.student_status; cat public.payment_categories; fee public.student_fees; amt record; v_pending numeric; v_id uuid;
  v_mode text:=nullif(trim(p_payment_mode),''); cfg public.payment_layout_categories;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  if p_payment_channel is not null and p_payment_channel not in ('wsfx','link_payment') then
    perform public.fn_raise('INVALID_CHANNEL','Choose WSFX or Link Payment.'); end if;
  if v_mode is not null and length(v_mode)>60 then perform public.fn_raise('INVALID_STATE','Payment mode is too long.'); end if;
  select status into v_status from public.students where id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  if v_status<>'active' then perform public.fn_raise('STUDENT_INACTIVE','Student is not active.'); end if;
  select * into cat from public.payment_categories where key=p_category;
  if not found then perform public.fn_raise('INVALID_CATEGORY','Unknown payment category.'); end if;
  if p_paid_at is null or p_paid_at>now()+interval '5 minutes' then
    perform public.fn_raise('INVALID_DATE','Payment date and time cannot be in the future.'); end if;
  cfg := public.fn_student_payment_config(p_student,p_category);
  if coalesce(cfg.is_optional,false) and not exists(select from public.student_fees where student_id=p_student and code=cat.fee_code and retired_at is null) then
    perform public.fn_ensure_optional_fee(p_student,p_category,
      case when coalesce(cfg.currency,case when cat.expected_usd is null then 'INR' else 'USD' end::public.currency_code)='USD' then p_amount_usd else p_amount_inr end,
      'payment_recorded');
  end if;
  fee:=public.ensure_category_fee(p_student,p_category);
  if fee.status in ('paid','waived') then perform public.fn_raise('FEE_SETTLED',format('%s is already settled.',fee.name)); end if;
  select * into amt from public.fn_resolve_payment_amounts(cat,fee,p_amount_usd,p_amount_inr,p_exchange_rate,p_paid_currency);
  select coalesce(sum(amount),0) into v_pending from public.payment_transactions
    where student_fee_id=fee.id and status='pending_verification';
  if amt.ledger>fee.amount-fee.amount_paid-v_pending then
    perform public.fn_raise('EXCEEDS_OUTSTANDING',format('Amount exceeds the outstanding balance (%s %s, incl. %s awaiting confirmation).',
      fee.currency,fee.amount-fee.amount_paid-v_pending,v_pending));
  end if;
  if fee.status='locked' then
    update public.student_fees set status='due',unlocked_at=now() where id=fee.id;
    perform public.fn_log_activity(p_student,'fee.unlocked','student_fee',fee.id,
      jsonb_build_object('code',fee.code,'name',fee.name,'reason','payment_logged'));
  end if;
  insert into public.payment_transactions(student_id,student_fee_id,amount,currency,payment_method,reference_number,paid_on,
    notes,logged_by,category,amount_usd,amount_inr,exchange_rate,paid_currency,paid_at,payment_channel,payment_mode)
  values(p_student,fee.id,amt.ledger,fee.currency,p_method,nullif(trim(p_reference),''),(p_paid_at at time zone 'Asia/Kolkata')::date,
    nullif(trim(p_remarks),''),auth.uid(),cat.key,amt.usd,amt.inr,amt.rate,amt.paid,p_paid_at,p_payment_channel,v_mode)
  returning id into v_id;
  perform public.fn_log_activity(p_student,'payment.logged','payment_transaction',v_id,
    jsonb_build_object('category',cat.key,'fee_code',fee.code,'fee_name',fee.name,'amount',amt.ledger,'currency',fee.currency,
      'amount_usd',amt.usd,'amount_inr',amt.inr,'exchange_rate',amt.rate,'method',p_method,
      'channel',p_payment_channel,'mode',v_mode,'auto_confirm',coalesce(p_auto_confirm,true)));
  if coalesce(p_auto_confirm,true) then perform public.fn_confirm_payment(v_id); end if;
  return v_id;
end $$;

-- Same as 029, plus: setting the first amount of an optional component creates its fee row (audited 0 → amount).
create or replace function public.set_student_fee_amount(p_student uuid,p_category text,p_amount numeric,p_reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_status public.student_status; v_excluded text[]; cat public.payment_categories; fee public.student_fees;
  v_ovr public.student_fee_overrides; v_amount numeric; v_pending numeric; v_default numeric; v_previous numeric;
  v_new_status public.fee_status; v_reason text:=nullif(trim(p_reason),''); v_row jsonb; cfg public.payment_layout_categories;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Sign in to edit fees.'); end if;
  if p_amount is null or p_amount<=0 then perform public.fn_raise('INVALID_AMOUNT','The applicable fee must be greater than zero.'); end if;
  if v_reason is not null and length(v_reason)>500 then perform public.fn_raise('INVALID_STATE','Reason is too long (max 500 characters).'); end if;
  v_amount := round(p_amount,2);
  select status,excluded_payment_categories into v_status,v_excluded from public.students where id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  if v_status<>'active' then perform public.fn_raise('STUDENT_INACTIVE','Student is not active.'); end if;
  select * into cat from public.payment_categories where key=p_category;
  if not found then perform public.fn_raise('INVALID_CATEGORY','Unknown payment category.'); end if;
  if cat.key=any(coalesce(v_excluded,'{}')) then perform public.fn_raise('INVALID_CATEGORY',format('%s does not apply to this student.',cat.display_name)); end if;

  cfg := public.fn_student_payment_config(p_student,p_category);
  if coalesce(cfg.is_optional,false) and not exists(select from public.student_fees where student_id=p_student and code=cat.fee_code and retired_at is null) then
    fee := public.fn_ensure_optional_fee(p_student,p_category,v_amount,'amount_set');
    insert into public.student_fee_override_audit(student_id,fee_category,currency,previous_amount,revised_amount,default_amount,reason,changed_by)
    values (p_student,cat.key,fee.currency,0,v_amount,0,v_reason,(select id from public.profiles where id=auth.uid()));
    perform public.fn_log_activity(p_student,'fee.amount_revised','student_fee',fee.id,
      jsonb_build_object('category',cat.key,'fee_code',fee.code,'name',fee.name,'currency',fee.currency,
        'previous_amount',0,'revised_amount',v_amount,'default_amount',null,'reason',v_reason));
    perform public.fn_sync_student_workflow(p_student);
    select to_jsonb(b) into v_row from public.v_student_fee_balances b where b.student_id=p_student and b.fee_category=cat.key;
    return v_row;
  end if;

  fee := public.ensure_category_fee(p_student,p_category);
  if fee.status='waived' then perform public.fn_raise('FEE_SETTLED',format('%s is waived.',fee.name)); end if;

  select coalesce(sum(amount),0) into v_pending from public.payment_transactions
   where student_fee_id=fee.id and status='pending_verification';
  if v_amount<fee.amount_paid+v_pending then
    perform public.fn_raise('BELOW_RECEIVED',format('The applicable fee cannot be lower than the %s %s already received for %s.',
      fee.currency,to_char(fee.amount_paid+v_pending,'FM999,999,990.00'),fee.name));
  end if;
  if fee.code='ADMISSION_FEE' and fee.admission_dues_cleared_at is not null and v_amount>fee.amount_paid then
    perform public.fn_raise('DUES_CLEARED','Admission Fee dues are already cleared; the fee cannot be raised above the amount received.');
  end if;

  v_previous := fee.amount;
  if v_amount=v_previous then
    select to_jsonb(b) into v_row from public.v_student_fee_balances b where b.student_id=p_student and b.fee_category=cat.key;
    return v_row;
  end if;

  select * into v_ovr from public.student_fee_overrides where student_id=p_student and fee_category=cat.key for update;
  v_default := coalesce(v_ovr.original_default_amount, v_previous);
  insert into public.student_fee_overrides(student_id,fee_category,revised_amount,original_default_amount,currency,reason,updated_by,updated_at)
  values (p_student,cat.key,v_amount,v_default,fee.currency,v_reason,auth.uid(),now())
  on conflict (student_id,fee_category) do update
    set revised_amount=excluded.revised_amount,reason=excluded.reason,updated_by=excluded.updated_by,updated_at=excluded.updated_at;

  v_new_status := case when fee.amount_paid>0 and fee.amount_paid>=v_amount then 'paid'
                       when fee.amount_paid>0 then 'partially_paid'
                       else fee.status end;
  update public.student_fees set amount=v_amount,status=v_new_status,
      paid_at=case when v_new_status='paid' then coalesce(case when fee.status='paid' then fee.paid_at end, now()) else null end,
      original_amount=case when code='ADMISSION_FEE' then coalesce(original_amount,v_previous) else original_amount end,
      discount_inr=case when code='ADMISSION_FEE' then 0 else discount_inr end,
      updated_at=now()
   where id=fee.id;

  insert into public.student_fee_override_audit(student_id,fee_category,currency,previous_amount,revised_amount,default_amount,reason,changed_by)
  values (p_student,cat.key,fee.currency,v_previous,v_amount,v_default,v_reason,(select id from public.profiles where id=auth.uid()));
  perform public.fn_log_activity(p_student,'fee.amount_revised','student_fee',fee.id,
    jsonb_build_object('category',cat.key,'fee_code',fee.code,'name',fee.name,'currency',fee.currency,
      'previous_amount',v_previous,'revised_amount',v_amount,'default_amount',v_default,'reason',v_reason));
  if v_new_status='paid' and fee.status<>'paid' then
    perform public.fn_log_activity(p_student,'fee.paid','student_fee',fee.id,
      jsonb_build_object('code',fee.code,'name',fee.name,'amount',v_amount,'currency',fee.currency));
  end if;
  if fee.code='ADMISSION_FEE' and fee.amount_paid>0 then perform public.fn_issue_admission_invoice(p_student,null); end if;
  perform public.fn_sync_student_workflow(p_student);

  select to_jsonb(b) into v_row from public.v_student_fee_balances b where b.student_id=p_student and b.fee_category=cat.key;
  return v_row;
end $$;

-- Channel rules (022) with the student's layout override.
create or replace function public.fn_payment_channel_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare cat public.payment_categories; v_allowed text[];
begin
  if tg_op='UPDATE' and new.payment_channel is not distinct from old.payment_channel
    and new.category is not distinct from old.category then return new; end if;
  select * into cat from public.payment_categories where key=new.category;
  v_allowed := coalesce((public.fn_student_payment_config(new.student_id,new.category)).allowed_channels, cat.allowed_channels);
  if v_allowed is null then return new; end if;
  if new.payment_channel is null or not (new.payment_channel = any(v_allowed)) then
    perform public.fn_raise('INVALID_CHANNEL', format('%s accepts %s only.', cat.display_name,
      array_to_string(array(select case c when 'wsfx' then 'WSFX' else 'Link Transfer' end from unnest(v_allowed) c), ' or ')));
  end if;
  return new;
end $$;

-- Group membership for a layout (030's fixed groups when the layout has no configuration).
create or replace function public.payment_group_members(p_group text,p_layout text) returns text[]
language sql stable set search_path='' as $$
  select case when exists(select from public.payment_layout_categories l where l.layout=p_layout)
    then (select array_agg(l.category order by l.sort_order) from public.payment_layout_categories l where l.layout=p_layout and l.group_key=p_group)
    else public.payment_group_members(p_group) end
$$;

-- Same as 030; membership follows the student's layout, and a component paid without a USD amount is an INR
-- payment (Russia mixes INR and USD components in one card).
create or replace function public.log_combined_payment(p_student uuid,p_group text,p_components jsonb,
  p_method public.payment_method,p_paid_at timestamptz,p_reference text default null,p_remarks text default null,
  p_payment_channel text default null,p_payment_mode text default null)
returns uuid[] language plpgsql security definer set search_path='' as $$
declare v_members text[]; v_excluded text[]; v_layout text; v_group uuid:=gen_random_uuid();
  v_ids uuid[]:='{}'; v_seen text[]:='{}'; c jsonb; v_cat text;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Sign in to record payments.'); end if;
  select excluded_payment_categories,dms_layout into v_excluded,v_layout from public.students where id=p_student;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  v_members := public.payment_group_members(p_group,v_layout);
  if v_members is null then perform public.fn_raise('INVALID_CATEGORY','Unknown payment group.'); end if;
  if p_components is null or jsonb_typeof(p_components)<>'array' or jsonb_array_length(p_components)=0 then
    perform public.fn_raise('INVALID_STATE','Select at least one component to pay.'); end if;
  for c in select value from jsonb_array_elements(p_components) loop
    v_cat := c->>'category';
    if v_cat is null or not (v_cat=any(v_members)) then
      perform public.fn_raise('INVALID_CATEGORY',format('%s is not part of this payment.',coalesce(v_cat,'This component'))); end if;
    if v_cat=any(coalesce(v_excluded,'{}')) then
      perform public.fn_raise('INVALID_CATEGORY',format('%s does not apply to this student.',
        coalesce((select display_name from public.payment_categories where key=v_cat),v_cat))); end if;
    if v_cat=any(v_seen) then perform public.fn_raise('INVALID_STATE','Each component can be selected once.'); end if;
    v_seen := v_seen||v_cat;
    perform set_config('app.payment_group',v_group::text,true);
    v_ids := v_ids||public.log_student_payment(p_student,v_cat,p_method,p_paid_at,
      nullif(c->>'amount_usd','')::numeric,nullif(c->>'amount_inr','')::numeric,null,
      case when nullif(c->>'amount_usd','') is not null then 'USD' end,
      p_reference,p_remarks,p_payment_channel,p_payment_mode,true);
  end loop;
  perform set_config('app.payment_group','',true);
  perform public.fn_log_activity(p_student,'payment.combined_logged','payment_transaction',v_ids[1],
    jsonb_build_object('group',p_group,'payment_group_id',v_group,'payment_ids',to_jsonb(v_ids),'categories',to_jsonb(v_seen)));
  return v_ids;
end $$;

-- ---------------------------------------------------------------- Read models
-- Same columns as 029 + is_optional (appended). An optional component without a fee row has no default amount.
create or replace view public.v_student_fee_balances with (security_invoker=true) as
with base as (
  select s.id as student_id, c.key as fee_category, c.fee_code, c.display_name, c.sort_order, f.id as student_fee_id,
    coalesce(f.currency, l.currency, case when c.expected_usd is null then 'INR' else 'USD' end::public.currency_code) as currency,
    case when coalesce(l.is_optional,false) and f.id is null and o.student_id is null then null
      else coalesce(o.original_default_amount, f.amount, c.expected_usd, c.expected_inr) end as default_amount,
    o.revised_amount,
    coalesce(f.amount_paid, 0) as total_received,
    coalesce((select sum(t.amount) from public.payment_transactions t
               where t.student_fee_id=f.id and t.status='pending_verification'), 0) as awaiting_verification,
    f.status as fee_status, o.reason, o.updated_by, o.updated_at,
    coalesce(l.is_optional,false) as is_optional
  from public.students s
  cross join public.payment_categories c
  left join public.student_fees f on f.student_id=s.id and f.code=c.fee_code and f.retired_at is null
  left join public.student_fee_overrides o on o.student_id=s.id and o.fee_category=c.key
  left join public.payment_layout_categories l on l.layout=s.dms_layout and l.category=c.key
  where not (c.key = any(coalesce(s.excluded_payment_categories, '{}')))
)
select student_id, fee_category, fee_code, display_name, sort_order, student_fee_id, currency, default_amount,
  coalesce(revised_amount, default_amount) as applicable_fee,
  revised_amount is not null and revised_amount<>default_amount as is_revised,
  total_received, awaiting_verification,
  case when fee_status='waived' then 0 else greatest(coalesce(revised_amount, default_amount)-total_received, 0) end as outstanding_balance,
  case when fee_status='waived' or (total_received>0 and total_received>=coalesce(revised_amount, default_amount)) then 'paid'
       when total_received>0 then 'partial' else 'pending' end as payment_status,
  reason as revision_reason, updated_by as revised_by, updated_at as revised_at,
  is_optional
from base;

-- Same as 031 + payment_layout (cards / labels / optional) and per-student category currency and channels.
create or replace function public.get_student_dms(p_student uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  with stages as materialized (select * from public.student_stage_progress where student_id=p_student),
  me as materialized (select * from public.students s where s.id=p_student)
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(i order by i.sort_order,i.id) from public.student_dms_items i where i.student_id=p_student),'[]'),
    'files',coalesce((select jsonb_agg(f order by f.uploaded_at desc,f.id) from public.student_dms_files f where f.student_id=p_student),'[]'),
    'apostilles',coalesce((select jsonb_agg(a order by a.grade) from public.student_visa_apostilles a where a.student_id=p_student),'[]'),
    'stages',coalesce((select jsonb_agg(s order by s.stage_number) from stages s),'[]'),
    'steps',coalesce((select jsonb_agg(st order by st.display_number) from public.student_dms_steps st where st.student_id=p_student),'[]'),
    'layout',(select dms_layout from me),
    'requires_eqe',(select not ('EQE_APPLICATION'=any(excluded_doc_codes) or 'EQE_DOCUMENT'=any(excluded_doc_codes)) from me),
    'progress',(select jsonb_build_object('activated',coalesce(bool_or(activated),false),
      'completed_items',coalesce(sum(completed_items),0),'applicable_items',coalesce(sum(applicable_items),0),
      'progress_pct',coalesce(round(100.0*sum(completed_items)/nullif(sum(applicable_items),0)),0)) from stages),
    'payment_categories',coalesce((select jsonb_agg(
        to_jsonb(c) || case
          when f.currency='INR' and c.expected_usd is not null then jsonb_build_object('expected_usd',null,'expected_inr',f.amount)
          when f.currency='USD' and c.expected_usd is null then jsonb_build_object('expected_usd',f.amount,'expected_inr',null)
          when f.id is null and l.currency='USD' and c.expected_usd is null then jsonb_build_object('expected_usd',0,'expected_inr',null)
          when f.id is null and l.currency='INR' and c.expected_usd is not null then jsonb_build_object('expected_usd',null,'expected_inr',0)
          else '{}'::jsonb end
        || case when l.allowed_channels is not null then jsonb_build_object('allowed_channels',to_jsonb(l.allowed_channels)) else '{}'::jsonb end
        order by c.sort_order)
      from public.payment_categories c cross join me
      left join public.student_fees f on f.student_id=me.id and f.code=c.fee_code and f.retired_at is null
      left join public.payment_layout_categories l on l.layout=me.dms_layout and l.category=c.key
      where not (c.key=any(me.excluded_payment_categories))),'[]'),
    'payment_layout',coalesce((select jsonb_agg(jsonb_build_object('category',l.category,'group_key',l.group_key,'group_label',g.label,
        'label',l.label,'sort_order',l.sort_order,'is_optional',l.is_optional) order by l.sort_order)
      from me join public.payment_layout_categories l on l.layout=me.dms_layout
      left join public.payment_groups g on g.key=l.group_key
      where not (l.category=any(me.excluded_payment_categories))),'[]'),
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

-- ---------------------------------------------------------------- Privileges + RLS (026: signed in = read; writes via RPC / migrations)
alter table public.dms_layouts enable row level security;
alter table public.dms_layout_stages enable row level security;
alter table public.payment_groups enable row level security;
alter table public.payment_layout_categories enable row level security;
drop policy if exists dms_layouts_select on public.dms_layouts;
create policy dms_layouts_select on public.dms_layouts for select to authenticated using ((select public.is_staff()));
drop policy if exists dms_layout_stages_select on public.dms_layout_stages;
create policy dms_layout_stages_select on public.dms_layout_stages for select to authenticated using ((select public.is_staff()));
drop policy if exists payment_groups_select on public.payment_groups;
create policy payment_groups_select on public.payment_groups for select to authenticated using ((select public.is_staff()));
drop policy if exists payment_layout_categories_select on public.payment_layout_categories;
create policy payment_layout_categories_select on public.payment_layout_categories for select to authenticated using ((select public.is_staff()));
revoke all on public.dms_layouts, public.dms_layout_stages, public.payment_groups, public.payment_layout_categories from public, anon;
revoke insert, update, delete, truncate on public.dms_layouts, public.dms_layout_stages, public.payment_groups, public.payment_layout_categories from authenticated;
grant select on public.dms_layouts, public.dms_layout_stages, public.payment_groups, public.payment_layout_categories to authenticated;
revoke all on public.student_stage_progress, public.v_student_fee_balances from public, anon;
grant select on public.student_stage_progress, public.v_student_fee_balances to authenticated;

revoke all on function public.dms_provision(uuid) from public,anon,authenticated;
revoke all on function public.fn_students_snapshot_exclusions() from public,anon,authenticated;
revoke all on function public.fn_layout_excluded_categories(text,uuid) from public,anon,authenticated;
revoke all on function public.fn_student_payment_config(uuid,text) from public,anon,authenticated;
revoke all on function public.ensure_category_fee(uuid,text) from public,anon,authenticated;
revoke all on function public.fn_ensure_optional_fee(uuid,text,numeric,text) from public,anon,authenticated;
revoke all on function public.fn_resolve_payment_amounts(public.payment_categories,public.student_fees,numeric,numeric,numeric,text) from public,anon,authenticated;
revoke all on function public.fn_payment_channel_guard() from public,anon,authenticated;
revoke all on function public.payment_group_members(text,text) from public,anon;
grant execute on function public.payment_group_members(text,text) to authenticated;
revoke all on function public.log_student_payment(uuid,text,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text,text,text,boolean) from public,anon;
grant execute on function public.log_student_payment(uuid,text,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text,text,text,boolean) to authenticated;
revoke all on function public.set_student_fee_amount(uuid,text,numeric,text) from public,anon;
grant execute on function public.set_student_fee_amount(uuid,text,numeric,text) to authenticated;
revoke all on function public.log_combined_payment(uuid,text,jsonb,public.payment_method,timestamptz,text,text,text,text) from public,anon;
grant execute on function public.log_combined_payment(uuid,text,jsonb,public.payment_method,timestamptz,text,text,text,text) to authenticated;

commit;
