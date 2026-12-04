-- 025 · Three new Georgia universities, configurable per-university exceptions, permanent student deletion.
-- Idempotent: every statement is guarded, so re-running changes nothing. SEU / Avicenna / East-West keep
-- their templates; existing students, payments and files are never written (except by the delete RPC).
--
--   A. universities.display_order (Georgia: SEU 1 · DTMU 2 · TSMU 3 · TMA 4 · Avicenna 5 · EW 6).
--      DTMU / TSMU / TMA are active and bound to SEU's shared 6-stage workflow template (no clone).
--   B. Exceptions live on the university (template) and are SNAPSHOTTED onto the student at enrollment:
--        universities.excluded_doc_codes          → dms_item_templates.code (stable codes, e.g. EQE_APPLICATION)
--        universities.excluded_payment_categories → payment_categories.key (never admission_fee)
--      dms_provision skips excluded checklist items and the receipt task of excluded categories, so step
--      numbering, stage progress and the Payments tab (get_student_dms.payment_categories) follow naturally.
--      Guards on student_fees / payment_transactions reject excluded categories on every write path
--      (CATEGORY_EXCLUDED). DTMU / TSMU / TMA exclude EQE Application and Second Instalment.
--      Their fee structures are SEU's minus INSTALLMENT_2 (fees that unlocked after it inherit its rule);
--      Admission Fee: TSMU ₹75,000 · DTMU / TMA ₹50,000.
--   C. delete_student_permanently(p_student_id) → text[] of 'bucket/path' storage objects. Super admin only.
--      Removes the student and every child row in one transaction; the app purges storage after commit.
begin;

-- ---------------------------------------------------------------- A/B. Columns
alter table public.universities
  add column if not exists display_order int not null default 100,
  add column if not exists excluded_doc_codes text[] not null default '{}',
  add column if not exists excluded_payment_categories text[] not null default '{}';

comment on column public.universities.display_order is '025: sort order on country pages and pickers (then name).';
comment on column public.universities.excluded_doc_codes is '025: dms_item_templates.code values never provisioned for this university''s students.';
comment on column public.universities.excluded_payment_categories is '025: payment_categories.key values that do not apply to this university (never admission_fee).';

alter table public.students
  add column if not exists excluded_doc_codes text[] not null default '{}',
  add column if not exists excluded_payment_categories text[] not null default '{}';

comment on column public.students.excluded_doc_codes is '025: snapshot of universities.excluded_doc_codes at enrollment (system-controlled).';
comment on column public.students.excluded_payment_categories is '025: snapshot of universities.excluded_payment_categories at enrollment (system-controlled).';

alter table public.dms_item_templates add column if not exists code text;
do $$ begin
  if not exists(select from pg_constraint where conrelid='public.dms_item_templates'::regclass and conname='dms_item_templates_code_check') then
    alter table public.dms_item_templates add constraint dms_item_templates_code_check check (code is null or code ~ '^[A-Z0-9_]+$');
  end if;
end $$;
create unique index if not exists dms_item_templates_code_key on public.dms_item_templates(code) where code is not null;

-- Stable code for Stage 03 → Travco Internal → EQE Application (the active root template).
update public.dms_item_templates t set code='EQE_APPLICATION'
 where t.id=(select x.id from public.dms_item_templates x join public.dms_stage_templates s on s.id=x.stage_template_id
              where s.stage_number=3 and x.title='EQE Application' and x.tab_category='travco_internal' and not x.is_folder
              order by x.is_active desc, x.created_at, x.id limit 1)
   and t.code is null
   and not exists(select from public.dms_item_templates y where y.code='EQE_APPLICATION');

-- Exceptions must name real categories and can never remove the activation fee.
create or replace function public.fn_universities_exclusions_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_bad text;
begin
  if 'admission_fee' = any(new.excluded_payment_categories) then
    perform public.fn_raise('INVALID_STATE','The Admission Fee cannot be excluded.');
  end if;
  select k into v_bad from unnest(new.excluded_payment_categories) k
   where not exists(select from public.payment_categories c where c.key=k) limit 1;
  if v_bad is not null then perform public.fn_raise('INVALID_CATEGORY',format('Unknown payment category %s.',v_bad)); end if;
  return new;
end $$;
drop trigger if exists trg_universities_exclusions_guard on public.universities;
create trigger trg_universities_exclusions_guard before insert or update of excluded_payment_categories on public.universities
  for each row execute function public.fn_universities_exclusions_guard();

-- Snapshot the university's exceptions onto the student (forced; never trusted from the client).
create or replace function public.fn_students_snapshot_exclusions() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  select coalesce(u.excluded_doc_codes,'{}'), coalesce(u.excluded_payment_categories,'{}')
    into new.excluded_doc_codes, new.excluded_payment_categories
    from public.universities u where u.id=new.university_id;
  new.excluded_doc_codes := coalesce(new.excluded_doc_codes,'{}');
  new.excluded_payment_categories := coalesce(new.excluded_payment_categories,'{}');
  return new;
end $$;
drop trigger if exists trg_students_snapshot_exclusions on public.students;
create trigger trg_students_snapshot_exclusions before insert on public.students
  for each row execute function public.fn_students_snapshot_exclusions();

-- ---------------------------------------------------------------- A. Universities
create temporary table if not exists unis_025(code text primary key, name text, short_name text, display_order int, admission_inr numeric(14,2), is_new boolean) on commit drop;
insert into pg_temp.unis_025 values
  ('SEU',null,null,1,null,false),
  ('DTMU','DTMU – David Tvildiani Medical University','DTMU',2,50000,true),
  ('TSMU','TSMU – Tbilisi State Medical University','TSMU',3,75000,true),
  ('TMA','TMA – Tbilisi Medical Academy','TMA',4,50000,true),
  ('AVICENNA',null,null,5,null,false),
  ('EW',null,null,6,null,false)
on conflict do nothing;

insert into public.universities(country_id,workflow_template_id,code,name,short_name,city,is_active,display_order,
  excluded_doc_codes,excluded_payment_categories)
select g.id, seu.workflow_template_id, n.code, n.name, n.short_name, 'Tbilisi', true, n.display_order,
       array['EQE_APPLICATION'], array['second_instalment']
  from pg_temp.unis_025 n
  join public.countries g on g.code='GE'
  join public.universities seu on seu.code='SEU'
 where n.is_new
   and not exists(select from public.universities u where u.code=n.code or u.name=n.name);

update public.universities u set display_order=n.display_order
  from pg_temp.unis_025 n where u.code=n.code and u.display_order is distinct from n.display_order;

update public.universities u
   set is_active=true, workflow_template_id=seu.workflow_template_id,
       excluded_doc_codes=array['EQE_APPLICATION'], excluded_payment_categories=array['second_instalment']
  from pg_temp.unis_025 n, public.universities seu
 where u.code=n.code and n.is_new and seu.code='SEU'
   and (not u.is_active or u.workflow_template_id is distinct from seu.workflow_template_id
        or u.excluded_doc_codes is distinct from array['EQE_APPLICATION']
        or u.excluded_payment_categories is distinct from array['second_instalment']);

-- ---------------------------------------------------------------- B.3 Fee structures (SEU minus excluded categories)
insert into public.fee_structures(university_id,name,version)
select u.id, u.short_name||' Standard MBBS Fees v1',
       coalesce((select max(f.version) from public.fee_structures f where f.university_id=u.id),0)+1
  from public.universities u join pg_temp.unis_025 n on n.code=u.code and n.is_new
 where not exists(select from public.fee_structures f where f.university_id=u.id and f.is_active);

-- Items: copy SEU's active items by code, skipping excluded categories' fees. A fee that unlocked after an
-- excluded fee inherits that fee's own unlock rule (Documents Processing → after Visa Approved).
insert into public.fee_structure_items(fee_structure_id,code,name,sequence,amount,currency,is_gate,unlock_after_step_code,unlock_after_fee_code)
with seu as (
  select i.* from public.fee_structure_items i
    join public.fee_structures fs on fs.id=i.fee_structure_id and fs.is_active
    join public.universities u on u.id=fs.university_id and u.code='SEU'
), target as (
  select t.id fsid, n.admission_inr,
         coalesce(array(select c.fee_code from public.payment_categories c where c.key=any(u.excluded_payment_categories)),'{}') xcodes
    from public.universities u
    join pg_temp.unis_025 n on n.code=u.code and n.is_new
    join public.fee_structures t on t.university_id=u.id and t.is_active
)
select t.fsid, s.code, s.name, s.sequence,
       case when s.is_gate and s.code='ADMISSION_FEE' then t.admission_inr else s.amount end,
       s.currency, s.is_gate,
       case when s.unlock_after_fee_code=any(t.xcodes) then coalesce(s.unlock_after_step_code,x.unlock_after_step_code) else s.unlock_after_step_code end,
       case when s.unlock_after_fee_code=any(t.xcodes) then x.unlock_after_fee_code else s.unlock_after_fee_code end
  from target t cross join seu s
  left join seu x on x.code=s.unlock_after_fee_code
 where not (s.code=any(t.xcodes))
   and not exists(select from public.fee_structure_items e where e.fee_structure_id=t.fsid and e.code=s.code);

-- Safety net when a structure pre-existed: excluded fee items go (never ones a student snapshot points at),
-- and dependants are re-pointed to the excluded item's own rule.
update public.fee_structure_items d
   set unlock_after_step_code=coalesce(d.unlock_after_step_code,x.unlock_after_step_code), unlock_after_fee_code=x.unlock_after_fee_code
  from public.fee_structure_items x
  join public.fee_structures fs on fs.id=x.fee_structure_id and fs.is_active
  join public.universities u on u.id=fs.university_id
  join public.payment_categories c on c.fee_code=x.code and c.key=any(u.excluded_payment_categories)
 where d.fee_structure_id=x.fee_structure_id and d.unlock_after_fee_code=x.code;

delete from public.fee_structure_items x
 using public.fee_structures fs, public.universities u, public.payment_categories c
 where fs.id=x.fee_structure_id and fs.is_active and u.id=fs.university_id
   and c.fee_code=x.code and c.key=any(u.excluded_payment_categories)
   and not exists(select from public.student_fees sf where sf.fee_item_id=x.id);

-- ---------------------------------------------------------------- B.1 Provisioning honours exclusions
-- Same body as 021, plus: templates whose code the student excludes, and the receipt task of an excluded
-- payment category, are never created (their children go with them).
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
     and not (t.code is not null and t.code=any(coalesce(s.excluded_doc_codes,'{}')))
     and not (not t.is_folder and exists(select from public.payment_categories c
       where c.receipt_title=t.title and c.key=any(coalesce(s.excluded_payment_categories,'{}'))))
 )
 insert into public.student_dms_items(id,student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,title,is_folder,requires_upload,condition_rule,status,sort_order,is_optional,special_kind)
 select t.snapshot_id,s.id,t.stage_number,t.short_name,t.full_name,p.snapshot_id,t.tab_category,t.id,t.title,t.is_folder,t.requires_upload,t.condition_rule,
 case when public.dms_condition_excluded(t.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override,s.neet_qualification) then 'not_applicable' else 'pending' end,t.sort_order,t.is_optional,t.special_kind
 from templates t left join templates p on p.id=t.parent_template_id where t.parent_template_id is null or p.id is not null;
end $$;

-- ---------------------------------------------------------------- B.2 Category guards (every write path)
create or replace function public.fn_student_fee_scope_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_name text; v_uni text;
begin
  select c.display_name, u.name into v_name, v_uni
    from public.students s
    join public.payment_categories c on c.fee_code=new.code and c.key=any(s.excluded_payment_categories)
    left join public.universities u on u.id=s.university_id
   where s.id=new.student_id;
  if v_name is not null then
    perform public.fn_raise('CATEGORY_EXCLUDED',format('%s does not apply to %s students.',v_name,coalesce(v_uni,'this university''s')));
  end if;
  return new;
end $$;
drop trigger if exists trg_student_fees_scope_guard on public.student_fees;
create trigger trg_student_fees_scope_guard before insert or update of code on public.student_fees
  for each row execute function public.fn_student_fee_scope_guard();

-- Runs after trg_payment_defaults (alphabetical), so the category is already resolved.
create or replace function public.fn_payment_scope_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_name text; v_uni text;
begin
  if tg_op='UPDATE' and new.category is not distinct from old.category then return new; end if;
  select c.display_name, u.name into v_name, v_uni
    from public.students s
    join public.payment_categories c on c.key=new.category and c.key=any(s.excluded_payment_categories)
    left join public.universities u on u.id=s.university_id
   where s.id=new.student_id;
  if v_name is not null then
    perform public.fn_raise('CATEGORY_EXCLUDED',format('%s does not apply to %s students.',v_name,coalesce(v_uni,'this university''s')));
  end if;
  return new;
end $$;
drop trigger if exists trg_payment_scope_guard on public.payment_transactions;
create trigger trg_payment_scope_guard before insert or update of category on public.payment_transactions
  for each row execute function public.fn_payment_scope_guard();

-- ---------------------------------------------------------------- B.2 Read model: categories per student
-- Same body as 016; payment_categories now omits the student's excluded categories.
create or replace function public.get_student_dms(p_student uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  with stages as materialized (select * from public.student_stage_progress where student_id=p_student)
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(i order by i.sort_order,i.id) from public.student_dms_items i where i.student_id=p_student),'[]'),
    'files',coalesce((select jsonb_agg(f order by f.uploaded_at desc,f.id) from public.student_dms_files f where f.student_id=p_student),'[]'),
    'apostilles',coalesce((select jsonb_agg(a order by a.grade) from public.student_visa_apostilles a where a.student_id=p_student),'[]'),
    'stages',coalesce((select jsonb_agg(s order by s.stage_number) from stages s),'[]'),
    'progress',(select jsonb_build_object('activated',coalesce(bool_or(activated),false),
      'completed_items',coalesce(sum(completed_items),0),'applicable_items',coalesce(sum(applicable_items),0),
      'progress_pct',coalesce(round(100.0*sum(completed_items)/nullif(sum(applicable_items),0)),0)) from stages),
    'payment_categories',coalesce((select jsonb_agg(c order by c.sort_order) from public.payment_categories c
      where not exists(select from public.students s where s.id=p_student and c.key=any(s.excluded_payment_categories))),'[]'),
    'payments',coalesce((select jsonb_agg(p order by coalesce(p.paid_at,p.paid_on::timestamptz) desc,p.logged_at desc,p.id)
      from public.v_payment_records p where p.student_id=p_student),'[]'),
    'usd_to_inr_rate',(select value from public.app_settings where key='usd_to_inr_rate'),
    'admission',(select jsonb_build_object('fee_id',f.id,'payment_type',f.payment_type,
        'original_inr',coalesce(f.original_amount,f.amount),'discount_inr',f.discount_inr,'net_inr',f.amount,
        'received_inr',f.amount_paid,
        'pending_inr',(select coalesce(sum(t.amount),0) from public.payment_transactions t where t.student_fee_id=f.id and t.status='pending_verification'),
        'remaining_inr',case when f.status in ('paid','waived') then 0 else greatest(f.amount-f.amount_paid,0) end,
        'status',f.status,'dues_cleared_at',f.admission_dues_cleared_at,'dues_cleared_by',f.admission_dues_cleared_by)
      from public.student_fees f where f.student_id=p_student and f.code='ADMISSION_FEE' and f.retired_at is null limit 1),
    'invoices',coalesce((select jsonb_agg(v order by v.version desc) from public.payment_invoices v where v.student_id=p_student),'[]')
  )
$$;

-- ---------------------------------------------------------------- C. Permanent deletion
create or replace function public.can_delete_students() returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce(public.current_app_role()='super_admin',false)
$$;

create or replace function public.delete_student_permanently(p_student_id uuid) returns text[]
language plpgsql security definer set search_path='' as $$
declare v_student public.students; v_paths text[]; v_payments uuid[];
begin
  if not public.can_delete_students() then
    perform public.fn_raise('FORBIDDEN','Only a Super Admin can permanently delete a student.');
  end if;
  select * into v_student from public.students where id=p_student_id for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;

  -- 1. Every storage object that belongs to the student, as 'bucket/path'.
  select coalesce(array_agg(distinct x.path order by x.path),'{}') into v_paths from (
    select 'student-documents/'||storage_path path from public.student_dms_files where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_documents where student_id=p_student_id and storage_path is not null
    union all select 'student-documents/'||storage_path from public.student_document_versions where student_id=p_student_id
    union all select 'payment-receipts/'||receipt_path from public.payment_transactions where student_id=p_student_id and receipt_path is not null
    union all select 'payment-receipts/'||receipt_path from public.student_refunds where student_id=p_student_id and receipt_path is not null
  ) x where nullif(trim(x.path),'') is not null;

  select coalesce(array_agg(id),'{}') into v_payments from public.payment_transactions where student_id=p_student_id;

  -- 2. Break payment ↔ file links, then delete leaf-first (RESTRICT / NO ACTION references).
  update public.payment_transactions set tt_copy_file_id=null, swift_receipt_file_id=null, payment_proof_file_id=null
   where student_id=p_student_id and (tt_copy_file_id is not null or swift_receipt_file_id is not null or payment_proof_file_id is not null);
  delete from public.student_dms_files where student_id=p_student_id;
  delete from public.payment_invoices where student_id=p_student_id;
  delete from public.payment_transactions where student_id=p_student_id;
  delete from public.payment_audit_logs where student_id=p_student_id or payment_id=any(v_payments);
  delete from public.student_dms_items where student_id=p_student_id;
  delete from public.student_refunds where student_id=p_student_id;
  -- Cascades: stages, steps, fees, documents + versions, interviews, activity, partner sync logs.
  delete from public.students where id=p_student_id;

  -- 3. A student-less audit line (no orphan: student_id is null).
  insert into public.activity_logs(student_id,actor_id,actor_role,action,entity_type,entity_id,details)
  values (null,auth.uid(),public.current_app_role(),'student.deleted','student',p_student_id,
    jsonb_build_object('student_code',v_student.student_code,
      'name',v_student.full_name,
      'university_id',v_student.university_id,'storage_objects',cardinality(v_paths)));
  return v_paths;
end $$;

-- ---------------------------------------------------------------- Privileges
revoke all on function public.fn_universities_exclusions_guard(), public.fn_students_snapshot_exclusions(),
  public.fn_student_fee_scope_guard(), public.fn_payment_scope_guard() from public, anon, authenticated;
revoke all on function public.dms_provision(uuid) from public, anon, authenticated;
revoke all on function public.can_delete_students(), public.delete_student_permanently(uuid) from public, anon;
grant execute on function public.can_delete_students(), public.delete_student_permanently(uuid) to authenticated;

commit;
