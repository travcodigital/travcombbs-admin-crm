-- 016 · Architecture separation: Stages (operations) · Payments (ledger) · Documents (repository).
-- Idempotent: every statement can be re-run without changing data. No student, payment or file
-- row is deleted. New behaviour:
--   * Stage 01 "Test Schedule" task synced with students.test_schedule_status (single source of truth).
--   * Admission Fee terms: payment_type (full | upfront), discount_inr, dues cleared, versioned invoices.
--   * Payment channel / mode and linked Swift / payment-proof / TT-copy files on payment records.
--   * Payment managers may save a payment directly as confirmed (still fully audited).
--   * Stage 06 stays locked while the Admission Fee has a balance or upfront dues are not cleared.
--   * Department roles payment_department / visa_department.

-- ---------------------------------------------------------------- 0. Department roles
-- New enum values are only compared as text below, so they are safe inside one transaction.
alter type public.app_role add value if not exists 'payment_department';
alter type public.app_role add value if not exists 'visa_department';

begin;

-- Payment management: Super Admin, Accounts/Finance and the Payment Department.
create or replace function public.can_manage_payments() returns boolean
language sql stable security definer set search_path='' as $$
  select exists (select from public.profiles where id=auth.uid() and is_active
    and role::text in ('super_admin','accounts_finance','payment_department'))
$$;

-- ---------------------------------------------------------------- 1. Test Schedule
alter table public.students
  add column if not exists test_schedule_status text not null default 'pending',
  add column if not exists test_schedule_updated_at timestamptz,
  add column if not exists test_schedule_updated_by uuid references public.profiles(id) on delete set null;
do $$ begin
  if not exists (select from pg_constraint where conrelid='public.students'::regclass and conname='students_test_schedule_status_check') then
    alter table public.students add constraint students_test_schedule_status_check
      check (test_schedule_status in ('pending','passed','rescheduled'));
  end if;
end $$;

-- Template: required task right after Document Collection, no upload.
insert into public.dms_item_templates(stage_template_id,tab_category,title,sort_order,is_optional,requires_upload,special_kind)
select s.id,'student','Test Schedule',2,false,false,'test_schedule' from public.dms_stage_templates s
where s.stage_number=1 and not exists (
  select from public.dms_item_templates t where t.stage_template_id=s.id and t.special_kind='test_schedule');

-- Existing students: required while Stage 01 is still open; optional once Stage 01 is complete,
-- so no completed stage is reopened. Status mirrors students.test_schedule_status.
insert into public.student_dms_items(student_id,stage_number,stage_short_name,stage_full_name,tab_category,template_item_id,
  title,is_folder,requires_upload,condition_rule,sort_order,is_optional,special_kind,status)
select st.id,1,coalesce(stage.short_name,'Onboarding'),coalesce(stage.full_name,'Onboarding'),'student',t.id,
  t.title,false,false,'none',t.sort_order,
  exists(select from public.student_stage_progress p where p.student_id=st.id and p.stage_number=1 and p.status='completed'),
  'test_schedule',
  case st.test_schedule_status when 'passed' then 'completed' when 'rescheduled' then 'in_progress' else 'pending' end
from public.students st
join public.dms_stage_templates g on g.stage_number=1
join public.dms_item_templates t on t.stage_template_id=g.id and t.special_kind='test_schedule'
left join lateral jsonb_to_recordset(st.dms_stages) stage(stage_number int,short_name text,full_name text) on stage.stage_number=1
where st.dms_stages is not null and not exists (
  select from public.student_dms_items i where i.student_id=st.id and i.special_kind='test_schedule')
on conflict (student_id,template_item_id) do nothing;

create or replace function public.set_test_schedule_status(p_student uuid,p_status text) returns text
language plpgsql security definer set search_path='' as $$
declare v_student public.students; v_item_status text;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  if p_status is null or p_status not in ('pending','passed','rescheduled') then
    perform public.fn_raise('INVALID_STATE','Choose Pending, Passed or Rescheduled.'); end if;
  select * into v_student from public.students where id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  if v_student.status<>'active' then perform public.fn_raise('STUDENT_INACTIVE','Student is not active.'); end if;
  if not exists(select from public.student_stage_progress where student_id=p_student and stage_number=1 and status<>'locked')
    then perform public.fn_raise('STAGE_LOCKED','Verify the Admission Fee to unlock Stage 01 first.'); end if;
  if v_student.test_schedule_status=p_status then return p_status; end if;
  v_item_status := case p_status when 'passed' then 'completed' when 'rescheduled' then 'in_progress' else 'pending' end;
  update public.students set test_schedule_status=p_status,test_schedule_updated_at=now(),test_schedule_updated_by=auth.uid()
  where id=p_student;
  update public.student_dms_items set status=v_item_status
  where student_id=p_student and special_kind='test_schedule' and not is_archived and status<>v_item_status;
  perform public.fn_log_activity(p_student,'student.test_schedule_updated','student',p_student,
    jsonb_build_object('from',v_student.test_schedule_status,'to',p_status));
  return p_status;
end $$;

-- ---------------------------------------------------------------- 2. Admission Fee terms
alter table public.student_fees
  add column if not exists payment_type text not null default 'full',
  add column if not exists original_amount numeric(12,2),
  add column if not exists discount_inr numeric(12,2) not null default 0,
  add column if not exists admission_dues_cleared_at timestamptz,
  add column if not exists admission_dues_cleared_by uuid references public.profiles(id) on delete set null;
do $$ begin
  if not exists (select from pg_constraint where conrelid='public.student_fees'::regclass and conname='student_fees_payment_type_check') then
    alter table public.student_fees add constraint student_fees_payment_type_check check (payment_type in ('full','upfront'));
  end if;
  if not exists (select from pg_constraint where conrelid='public.student_fees'::regclass and conname='student_fees_discount_check') then
    alter table public.student_fees add constraint student_fees_discount_check check (discount_inr >= 0);
  end if;
end $$;

-- Upfront Admission Fees activate the student on the first confirmed part-payment. Identical to
-- 001 except the Gate 0 condition.
create or replace function public.fn_sync_student_workflow(p_student_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_student public.students;
  v_fee     public.student_fees;
  v_stage   public.student_stages;
  v_changed boolean := true;
  v_guard   int := 0;
  v_next    int;
begin
  while v_changed and v_guard < 100 loop
    v_changed := false;
    v_guard := v_guard + 1;
    select * into v_student from public.students where id = p_student_id;

    for v_fee in
      select f.* from public.student_fees f
       where f.student_id = p_student_id and f.status = 'locked'
       order by f.sequence
    loop
      if (v_fee.unlock_after_step_code is null or exists (
            select 1 from public.student_steps s
             where s.student_id = p_student_id and s.code = v_fee.unlock_after_step_code
               and s.status in ('completed', 'not_applicable')))
         and (v_fee.unlock_after_fee_code is null or exists (
            select 1 from public.student_fees f2
             where f2.student_id = p_student_id and f2.code = v_fee.unlock_after_fee_code
               and f2.status in ('paid', 'waived')))
      then
        update public.student_fees set status = 'due', unlocked_at = now() where id = v_fee.id;
        perform public.fn_log_activity(p_student_id, 'fee.unlocked', 'student_fee', v_fee.id,
          jsonb_build_object('code', v_fee.code, 'name', v_fee.name, 'amount', v_fee.amount, 'currency', v_fee.currency));
        v_changed := true;
      end if;
    end loop;

    if v_student.gate0_cleared_at is null and not exists (
         select 1 from public.student_fees f
          where f.student_id = p_student_id and f.is_gate and f.status not in ('paid', 'waived')
            and not (f.payment_type = 'upfront' and f.status = 'partially_paid'))
    then
      update public.students set gate0_cleared_at = now() where id = p_student_id;
      perform public.fn_log_activity(p_student_id, 'gate0.cleared', 'student', p_student_id, '{}'::jsonb);
      select min(stage_number) into v_next from public.student_stages where student_id = p_student_id;
      if v_next is not null then
        perform public.fn_unlock_stage(p_student_id, v_next);
      end if;
      v_changed := true;
      continue;
    end if;

    for v_stage in
      select st.* from public.student_stages st
       where st.student_id = p_student_id and st.status = 'in_progress'
       order by st.stage_number
    loop
      if not exists (
           select 1 from public.student_steps s
            where s.student_stage_id = v_stage.id and s.status not in ('completed', 'not_applicable'))
      then
        update public.student_stages set status = 'completed', completed_at = now() where id = v_stage.id;
        perform public.fn_log_activity(p_student_id, 'stage.completed', 'student_stage', v_stage.id,
          jsonb_build_object('stage_number', v_stage.stage_number, 'stage_name', v_stage.name));
        select min(stage_number) into v_next from public.student_stages
         where student_id = p_student_id and stage_number > v_stage.stage_number;
        if v_next is not null then
          perform public.fn_unlock_stage(p_student_id, v_next);
        else
          update public.students set status = 'completed', completed_at = now() where id = p_student_id;
          perform public.fn_log_activity(p_student_id, 'student.completed', 'student', p_student_id, '{}'::jsonb);
        end if;
        v_changed := true;
      end if;
    end loop;
  end loop;
end $$;

-- Versioned invoice history (Admission Fee). Rows are never updated or deleted.
create table if not exists public.payment_invoices (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  payment_id uuid references public.payment_transactions(id) on delete set null,
  invoice_number text not null unique,
  version integer not null check (version > 0),
  payment_category text not null references public.payment_categories(key),
  payment_type text not null check (payment_type in ('full','upfront')),
  original_fee_inr numeric(12,2) not null,
  discount_inr numeric(12,2) not null default 0,
  amount_received_inr numeric(12,2) not null,
  remaining_balance_inr numeric(12,2) not null,
  notice_text text not null,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles(id) on delete set null,
  unique (student_id,payment_category,version)
);
create index if not exists payment_invoices_student_idx on public.payment_invoices(student_id,created_at);

create or replace function public.fn_issue_admission_invoice(p_student uuid,p_payment uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare v_fee public.student_fees; v_code text; v_received numeric; v_remaining numeric; v_version int; v_id uuid; v_notice text;
begin
  select * into v_fee from public.student_fees where student_id=p_student and code='ADMISSION_FEE' and retired_at is null;
  if not found then return null; end if;
  select coalesce(sum(coalesce(amount_inr,amount)),0) into v_received from public.payment_transactions
   where student_fee_id=v_fee.id and status='verified';
  v_remaining := greatest(v_fee.amount-v_received,0);
  select coalesce(max(version),0)+1 into v_version from public.payment_invoices
   where student_id=p_student and payment_category='admission_fee';
  select student_code into v_code from public.students where id=p_student;
  v_notice := case
    when v_remaining>0 and v_fee.payment_type='upfront' then
      format('Upfront payment received. Balance of INR %s must be cleared before Pre-Departure (Stage 06).',to_char(v_remaining,'FM999,999,990.00'))
    when v_remaining>0 then format('Balance of INR %s is outstanding.',to_char(v_remaining,'FM999,999,990.00'))
    else 'Admission Fee received in full. No dues outstanding.' end;
  insert into public.payment_invoices(student_id,payment_id,invoice_number,version,payment_category,payment_type,
    original_fee_inr,discount_inr,amount_received_inr,remaining_balance_inr,notice_text,created_by)
  values(p_student,p_payment,format('INV-%s-AF-%s',v_code,lpad(v_version::text,2,'0')),v_version,'admission_fee',v_fee.payment_type,
    coalesce(v_fee.original_amount,v_fee.amount),v_fee.discount_inr,v_received,v_remaining,v_notice,
    (select id from public.profiles where id=auth.uid()))
  returning id into v_id;
  perform public.fn_log_activity(p_student,'invoice.issued','payment_invoice',v_id,
    jsonb_build_object('version',v_version,'remaining_inr',v_remaining));
  return v_id;
end $$;

-- Every confirmation of an Admission Fee payment issues the next invoice version.
create or replace function public.fn_payment_invoice() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status='verified' and old.status is distinct from 'verified' and new.category='admission_fee' then
    perform public.fn_issue_admission_invoice(new.student_id,new.id);
  end if;
  return null;
end $$;
drop trigger if exists trg_payment_invoice on public.payment_transactions;
create trigger trg_payment_invoice after update of status on public.payment_transactions
  for each row execute function public.fn_payment_invoice();

create or replace function public.set_admission_fee_terms(p_student uuid,p_payment_type text,p_discount_inr numeric,p_note text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_fee public.student_fees; v_status public.student_status; v_original numeric; v_net numeric; v_pending numeric;
  v_new_status public.fee_status; v_note text:=nullif(trim(p_note),'');
begin
  if not public.can_manage_payments() then perform public.fn_raise('FORBIDDEN','Only payment managers can change Admission Fee terms.'); end if;
  if p_payment_type is null or p_payment_type not in ('full','upfront') then perform public.fn_raise('INVALID_STATE','Choose Full or Upfront.'); end if;
  if p_discount_inr is null or p_discount_inr<0 then perform public.fn_raise('INVALID_AMOUNT','Discount cannot be negative.'); end if;
  select status into v_status from public.students where id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  if v_status<>'active' then perform public.fn_raise('STUDENT_INACTIVE','Student is not active.'); end if;
  select * into v_fee from public.student_fees where student_id=p_student and code='ADMISSION_FEE' and retired_at is null for update;
  if not found then perform public.fn_raise('NOT_FOUND','Admission Fee not found.'); end if;
  if v_fee.status in ('paid','waived') then perform public.fn_raise('FEE_SETTLED','The Admission Fee is already settled.'); end if;
  if v_fee.admission_dues_cleared_at is not null then perform public.fn_raise('DUES_CLEARED','Admission dues are already cleared.'); end if;
  v_original := coalesce(v_fee.original_amount,v_fee.amount);
  if round(p_discount_inr,2)>=v_original then perform public.fn_raise('INVALID_AMOUNT','Discount must be less than the Admission Fee.'); end if;
  v_net := v_original-round(p_discount_inr,2);
  select coalesce(sum(amount),0) into v_pending from public.payment_transactions where student_fee_id=v_fee.id and status='pending_verification';
  if v_net<v_fee.amount_paid+v_pending then
    perform public.fn_raise('EXCEEDS_OUTSTANDING',format('Discount would leave less than already received or awaiting confirmation (INR %s).',v_fee.amount_paid+v_pending));
  end if;
  if (v_fee.payment_type,v_fee.discount_inr,v_fee.amount) is not distinct from (p_payment_type,round(p_discount_inr,2),v_net) then return v_fee.id; end if;
  v_new_status := case when v_fee.amount_paid>0 and v_fee.amount_paid>=v_net then 'paid' else v_fee.status end;
  update public.student_fees set payment_type=p_payment_type,original_amount=v_original,discount_inr=round(p_discount_inr,2),
    amount=v_net,status=v_new_status,paid_at=case when v_new_status='paid' then now() else paid_at end
  where id=v_fee.id;
  perform public.fn_log_activity(p_student,'fee.terms_updated','student_fee',v_fee.id,
    jsonb_build_object('name',v_fee.name,'payment_type',p_payment_type,'discount_inr',round(p_discount_inr,2),
      'amount',v_net,'currency',v_fee.currency,'note',v_note));
  if v_new_status='paid' and v_fee.status<>'paid' then
    perform public.fn_log_activity(p_student,'fee.paid','student_fee',v_fee.id,
      jsonb_build_object('code',v_fee.code,'name',v_fee.name,'amount',v_net,'currency',v_fee.currency));
  end if;
  if v_fee.amount_paid>0 then perform public.fn_issue_admission_invoice(p_student,null); end if;
  perform public.fn_sync_student_workflow(p_student);
  return v_fee.id;
end $$;

create or replace function public.mark_admission_dues_cleared(p_student uuid,p_note text default null) returns timestamptz
language plpgsql security definer set search_path='' as $$
declare v_fee public.student_fees; v_remaining numeric; v_at timestamptz:=now();
begin
  if not public.can_manage_payments() then perform public.fn_raise('FORBIDDEN','Only payment managers can clear admission dues.'); end if;
  perform 1 from public.students where id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  select * into v_fee from public.student_fees where student_id=p_student and code='ADMISSION_FEE' and retired_at is null for update;
  if not found then perform public.fn_raise('NOT_FOUND','Admission Fee not found.'); end if;
  if v_fee.admission_dues_cleared_at is not null then perform public.fn_raise('INVALID_STATE','Admission dues are already cleared.'); end if;
  v_remaining := case when v_fee.status in ('paid','waived') then 0 else greatest(v_fee.amount-v_fee.amount_paid,0) end;
  if v_remaining>0 then
    perform public.fn_raise('DUES_OUTSTANDING',format('INR %s of the Admission Fee is still outstanding.',v_remaining)); end if;
  update public.student_fees set admission_dues_cleared_at=v_at,admission_dues_cleared_by=auth.uid() where id=v_fee.id;
  perform public.fn_log_activity(p_student,'fee.dues_cleared','student_fee',v_fee.id,
    jsonb_build_object('name',v_fee.name,'note',nullif(trim(p_note),'')));
  return v_at;
end $$;

-- ---------------------------------------------------------------- 3. Payment channel / mode / linked files
alter table public.payment_transactions
  add column if not exists payment_channel text,
  add column if not exists payment_mode text,
  add column if not exists swift_receipt_file_id uuid references public.student_dms_files(id),
  add column if not exists payment_proof_file_id uuid references public.student_dms_files(id),
  add column if not exists tt_copy_file_id uuid references public.student_dms_files(id);
do $$ begin
  if not exists (select from pg_constraint where conrelid='public.payment_transactions'::regclass and conname='payment_channel_check') then
    alter table public.payment_transactions add constraint payment_channel_check
      check ((payment_channel is null or payment_channel in ('wsfx','link_payment')) and (payment_mode is null or length(payment_mode) between 1 and 60));
  end if;
end $$;

-- A payment may carry one current file per role. Existing linked files are receipts.
alter table public.student_dms_files add column if not exists payment_file_role text;
update public.student_dms_files set payment_file_role='receipt' where payment_id is not null and payment_file_role is null;
do $$ begin
  if not exists (select from pg_constraint where conrelid='public.student_dms_files'::regclass and conname='dms_payment_file_role_check') then
    alter table public.student_dms_files add constraint dms_payment_file_role_check check (
      (payment_id is null) = (payment_file_role is null)
      and (payment_file_role is null or payment_file_role in ('receipt','swift_receipt','payment_proof','tt_copy')));
  end if;
end $$;
drop index if exists public.dms_files_one_current_receipt;
create unique index if not exists dms_files_one_current_payment_file
  on public.student_dms_files(payment_id,payment_file_role) where is_current and payment_id is not null;

-- Test Schedule never takes uploads.
drop policy if exists dms_upload on storage.objects;
create policy dms_upload on storage.objects for insert to authenticated with check (
  bucket_id='student-documents' and exists (
    select from public.student_dms_items i
    cross join lateral (select public.dms_upload_kind(objects.name,i) as kind) upload
    where i.id=public.try_uuid(split_part(name,'/',5)) and upload.kind is not null
      and not i.is_folder and not i.is_archived and not i.is_activation_payment
      and i.special_kind is distinct from 'name_diversion' and i.special_kind is distinct from 'test_schedule'
      and i.status<>'not_applicable'
      and (
        (i.payment_category is not null and upload.kind='original' and exists (
          select from public.payment_transactions p
          where p.student_id=i.student_id and p.category=i.payment_category and p.status<>'rejected'))
        or (i.payment_category is null and exists (
          select from public.student_stage_progress stage where stage.student_id=i.student_id and stage.status<>'locked'
            and stage.stage_number=case when upload.kind='apostille' then 4 else i.stage_number end)
          and (upload.kind='original' or exists (
            select from public.student_dms_files f where f.dms_item_id=i.id and f.file_kind='original' and f.is_current)))
      )
  )
);

-- 014 + p_role: payment files are receipt (default), swift_receipt, payment_proof or tt_copy.
-- Only receipts complete the receipt checklist item; the other roles are linked on the payment.
drop function if exists public.register_dms_file(uuid,text,text,text,bigint,uuid,uuid);
create or replace function public.register_dms_file(p_item uuid,p_path text,p_name text,p_mime text,p_size bigint,
  p_replace uuid default null,p_payment uuid default null,p_role text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare item public.student_dms_items; previous public.student_dms_files; file_id uuid:=gen_random_uuid();
  kind text; v_payment uuid:=p_payment; v_role text;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  perform 1 from public.students where id=(select student_id from public.student_dms_items where id=p_item) for update;
  select * into item from public.student_dms_items where id=p_item for update;
  if not found then perform public.fn_raise('NOT_FOUND','Checklist item not found.'); end if;
  if item.special_kind='test_schedule' then perform public.fn_raise('UPLOAD_NOT_ALLOWED','Test Schedule is a status task without uploads.'); end if;
  kind := public.dms_upload_kind(p_path,item);
  if item.is_folder or item.is_archived or item.is_activation_payment or item.special_kind='name_diversion'
    or item.status='not_applicable' or kind is null
    or not exists(select from storage.objects where bucket_id='student-documents' and name=p_path)
    then perform public.fn_raise('FILE_REQUIRED','Upload a file for this document first.'); end if;

  if item.payment_category is not null then
    if kind<>'original' then perform public.fn_raise('FILE_REQUIRED','Receipts are uploaded as original files.'); end if;
    if not exists(select from public.payment_transactions where student_id=item.student_id
      and category=item.payment_category and status<>'rejected')
      then perform public.fn_raise('PAYMENT_REQUIRED','Log payment first to upload receipt.'); end if;
    v_role := coalesce(p_role,'receipt');
    if p_replace is not null then
      select payment_id,coalesce(payment_file_role,v_role) into v_payment,v_role from public.student_dms_files
       where id=p_replace and dms_item_id=item.id;
      v_payment := coalesce(v_payment,p_payment);
      v_role := coalesce(v_role,p_role,'receipt');
    end if;
    if v_role not in ('receipt','swift_receipt','payment_proof','tt_copy') then
      perform public.fn_raise('INVALID_STATE','Unknown payment file type.'); end if;
    if v_payment is null then
      select case when count(*)=1 then (array_agg(id))[1] end into v_payment from public.payment_transactions
      where student_id=item.student_id and category=item.payment_category and status<>'rejected';
    end if;
    if v_payment is null then perform public.fn_raise('PAYMENT_SELECTION_REQUIRED','Select the payment this receipt belongs to.'); end if;
    if not exists(select from public.payment_transactions where id=v_payment and student_id=item.student_id
      and category=item.payment_category and status<>'rejected')
      then perform public.fn_raise('INVALID_PAYMENT','That payment does not belong to this receipt.'); end if;
    if p_replace is null and exists(select from public.student_dms_files where payment_id=v_payment and payment_file_role=v_role and is_current)
      then perform public.fn_raise('RECEIPT_EXISTS','This payment already has this file. Replace the existing file instead.'); end if;
  else
    v_payment := null; v_role := null;
    if not exists(select from public.student_stage_progress where student_id=item.student_id and status<>'locked'
      and stage_number=case when kind='apostille' then 4 else item.stage_number end)
      then perform public.fn_raise('STAGE_LOCKED','Complete the previous stage before uploading files.'); end if;
    if kind='apostille' and not exists(select from public.student_dms_files
      where dms_item_id=item.id and is_current and file_kind='original')
      then perform public.fn_raise('FILE_REQUIRED','Upload the original marksheet in Onboarding first.'); end if;
  end if;

  if p_replace is not null then
    select * into previous from public.student_dms_files
      where id=p_replace and dms_item_id=item.id and is_current and file_kind=kind for update;
    if not found then perform public.fn_raise('STALE_VERSION','This file has already changed. Refresh and retry.'); end if;
    update public.student_dms_files set is_current=false,replaced_by_file_id=file_id where id=p_replace;
  end if;
  insert into public.student_dms_files(id,dms_item_id,student_id,file_name,storage_path,mime_type,file_size,version_number,uploaded_by,file_kind,payment_id,payment_file_role)
  values(file_id,item.id,item.student_id,p_name,p_path,p_mime,p_size,coalesce(previous.version_number,0)+1,auth.uid(),kind,v_payment,v_role);
  if v_role='swift_receipt' then update public.payment_transactions set swift_receipt_file_id=file_id where id=v_payment;
  elsif v_role='payment_proof' then update public.payment_transactions set payment_proof_file_id=file_id where id=v_payment;
  elsif v_role='tt_copy' then update public.payment_transactions set tt_copy_file_id=file_id where id=v_payment;
  end if;
  if kind='apostille' then
    update public.student_dms_items set apostille_status='apostille' where id=item.id and apostille_status<>'apostille';
  elsif item.status<>'completed' and coalesce(v_role,'receipt')='receipt' then
    update public.student_dms_items set status='completed' where id=item.id;
  end if;
  if item.person is not null then perform public.refresh_name_diversion(item.parent_item_id); end if;
  perform public.fn_log_activity(item.student_id,case when p_replace is null then 'dms.uploaded' else 'dms.replaced' end,
    'student_dms_file',file_id,jsonb_build_object('title',item.title,'file',p_name,'kind',kind,'previous_file_id',p_replace,
      'payment_id',v_payment,'payment_file_role',v_role));
  return file_id;
end $$;

-- ---------------------------------------------------------------- 4. Logging (channel, mode, auto-confirm)
drop function if exists public.log_student_payment(uuid,text,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text);
create or replace function public.log_student_payment(p_student uuid,p_category text,p_method public.payment_method,
  p_paid_at timestamptz,p_amount_usd numeric default null,p_amount_inr numeric default null,p_exchange_rate numeric default null,
  p_paid_currency text default null,p_reference text default null,p_remarks text default null,
  p_payment_channel text default null,p_payment_mode text default null,p_auto_confirm boolean default false)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_status public.student_status; cat public.payment_categories; fee public.student_fees; amt record; v_pending numeric; v_id uuid;
  v_mode text:=nullif(trim(p_payment_mode),'');
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  if coalesce(p_auto_confirm,false) and not public.can_manage_payments() then
    perform public.fn_raise('FORBIDDEN','Only payment managers can save a payment as confirmed.'); end if;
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
      'channel',p_payment_channel,'mode',v_mode,'auto_confirm',coalesce(p_auto_confirm,false)));
  -- Same confirmation path as Finance: payment audit, fee totals, Gate 0 and invoices.
  if coalesce(p_auto_confirm,false) then perform public.verify_payment_transaction(v_id,'verified'); end if;
  return v_id;
end $$;

drop function if exists public.update_student_payment(uuid,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text);
create or replace function public.update_student_payment(p_payment uuid,p_method public.payment_method,p_paid_at timestamptz,
  p_amount_usd numeric default null,p_amount_inr numeric default null,p_exchange_rate numeric default null,
  p_paid_currency text default null,p_reference text default null,p_remarks text default null,
  p_payment_channel text default null,p_payment_mode text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_txn public.payment_transactions; cat public.payment_categories; fee public.student_fees; amt record; v_pending numeric;
  v_mode text:=nullif(trim(p_payment_mode),'');
begin
  if not public.can_manage_payments() then perform public.fn_raise('FORBIDDEN','Only payment managers can edit payments.'); end if;
  if p_payment_channel is not null and p_payment_channel not in ('wsfx','link_payment') then
    perform public.fn_raise('INVALID_CHANNEL','Choose WSFX or Link Payment.'); end if;
  if v_mode is not null and length(v_mode)>60 then perform public.fn_raise('INVALID_STATE','Payment mode is too long.'); end if;
  select * into v_txn from public.payment_transactions where id=p_payment;
  if not found then perform public.fn_raise('NOT_FOUND','Payment not found.'); end if;
  perform 1 from public.students where id=v_txn.student_id for update;
  select * into v_txn from public.payment_transactions where id=p_payment for update;
  if v_txn.status<>'pending_verification' then perform public.fn_raise('CONFIRMED_IMMUTABLE','Only logged (unconfirmed) payments can be edited.'); end if;
  if p_paid_at is null or p_paid_at>now()+interval '5 minutes' then
    perform public.fn_raise('INVALID_DATE','Payment date and time cannot be in the future.'); end if;
  select * into cat from public.payment_categories where key=v_txn.category;
  if not found then perform public.fn_raise('INVALID_CATEGORY','This payment has no category and is edited in Finance.'); end if;
  select * into fee from public.student_fees where id=v_txn.student_fee_id for update;
  select * into amt from public.fn_resolve_payment_amounts(cat,fee,p_amount_usd,p_amount_inr,p_exchange_rate,p_paid_currency);
  select coalesce(sum(amount),0) into v_pending from public.payment_transactions
    where student_fee_id=fee.id and status='pending_verification' and id<>v_txn.id;
  if amt.ledger>fee.amount-fee.amount_paid-v_pending then
    perform public.fn_raise('EXCEEDS_OUTSTANDING',format('Amount exceeds the outstanding balance (%s %s).',fee.currency,fee.amount-fee.amount_paid-v_pending));
  end if;
  update public.payment_transactions set amount=amt.ledger,amount_usd=amt.usd,amount_inr=amt.inr,exchange_rate=amt.rate,
    paid_currency=amt.paid,payment_method=p_method,paid_at=p_paid_at,paid_on=(p_paid_at at time zone 'Asia/Kolkata')::date,
    reference_number=nullif(trim(p_reference),''),notes=nullif(trim(p_remarks),''),
    payment_channel=p_payment_channel,payment_mode=v_mode
  where id=v_txn.id;
  perform public.fn_log_activity(v_txn.student_id,'payment.edited','payment_transaction',v_txn.id,
    jsonb_build_object('category',cat.key,'amount',amt.ledger,'currency',fee.currency));
  return v_txn.id;
end $$;

-- ---------------------------------------------------------------- 5. Manual stage tasks
-- Tasks without uploads (and not driven by payments, profile rules or the Test Schedule) take
-- Pending / In Progress / Completed / Not Applicable from staff. Not Applicable needs a note.
create or replace function public.edit_admission_item(p_student uuid,p_item uuid,p_changes jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare item public.student_dms_items; v_to text; v_remarks text; v_status public.student_status; manual boolean;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  select status into v_status from public.students where id=p_student for update;
  select * into item from public.student_dms_items where id=p_item and student_id=p_student;
  if not found or item.is_archived then perform public.fn_raise('NOT_FOUND','Checklist item not found.'); end if;
  if not exists(select from public.student_stage_progress where student_id=p_student and stage_number=item.stage_number and status<>'locked')
  then perform public.fn_raise('STAGE_LOCKED','Complete the previous stage before editing this checklist.'); end if;
  v_remarks := case when p_changes ? 'remarks' then p_changes->>'remarks' else item.remarks end;
  if p_changes ? 'status' then
    v_to := p_changes->>'status';
    manual := not item.requires_upload and not item.is_folder and item.special_kind is null and item.payment_category is null
      and not item.is_activation_payment and item.person is null and item.condition_rule='none';
    if v_status<>'active' then perform public.fn_raise('STUDENT_INACTIVE','Student is not active.'); end if;
    if manual then
      if v_to is null or v_to not in ('pending','in_progress','completed','not_applicable') then
        perform public.fn_raise('INVALID_STATE','Choose Pending, In Progress, Completed or Not Applicable.'); end if;
      if v_to='not_applicable' and length(coalesce(trim(v_remarks),''))<5 then
        perform public.fn_raise('NOTE_REQUIRED','Add a remark (min 5 characters) before marking Not Applicable.'); end if;
    elsif item.special_kind is distinct from 'student_passport'
      or v_to is null or v_to not in ('pending','in_progress')
      or item.status not in ('pending','in_progress')
      or exists(select from public.student_dms_files where dms_item_id=item.id and is_current)
    then perform public.fn_raise('INVALID_STATE',case when item.special_kind='test_schedule' then 'Use the Test Schedule control.'
      when item.payment_category is not null or item.is_activation_payment then 'Payments control this task.'
      else 'Uploads control document completion.' end); end if;
  end if;
  update public.student_dms_items set
    status=coalesce(v_to,status),
    assigned_to=case when p_changes ? 'assigned_to' then (p_changes->>'assigned_to')::uuid else assigned_to end,
    remarks=v_remarks
  where id=p_item;
  return p_item;
end $$;

-- ---------------------------------------------------------------- 6. Stage 06 admission-dues lock
create or replace view public.student_stage_progress with (security_invoker=true) as
with counts as (
  select s.id as student_id, s.gate0_cleared_at is not null as activated, stages.stage_number,
    coalesce(snapshot.short_name,stages.short_name) as short_name,
    coalesce(snapshot.full_name,stages.full_name) as full_name,
    tally.completed_items, tally.applicable_items,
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
      from public.student_dms_items i where i.student_id=s.id and i.stage_number=stages.stage_number
        and not i.is_archived and not i.is_folder and not i.is_optional and (i.is_activation_payment or i.status<>'not_applicable')
    ) tasks
  ) tally
), ordered as (
  select *, coalesce(bool_or(completed_items<applicable_items) over (
    partition by student_id order by stage_number rows between unbounded preceding and 1 preceding
  ),false) as previous_open
  from counts
)
select student_id, activated, stage_number, short_name, full_name, completed_items, applicable_items,
  case
    when not activated or previous_open or (stage_number=6 and admission_hold) then 'locked'
    when completed_items=applicable_items then 'completed'
    else 'in_progress' end as status,
  case when applicable_items=0 then 0 else round(100.0*completed_items/applicable_items)::int end as progress_pct,
  case when not activated then 'activation' when previous_open then 'previous_stage'
    when stage_number=6 and admission_hold then 'admission_dues' end as lock_reason
from ordered;

-- ---------------------------------------------------------------- 7. Read model
create or replace view public.v_payment_records with (security_invoker=true) as
select t.id, t.payment_ref, t.student_id, t.student_fee_id, t.category,
  t.amount_usd, t.amount_inr, t.exchange_rate, t.paid_currency as currency,
  t.amount as ledger_amount, t.currency as ledger_currency,
  t.payment_method, t.reference_number as transaction_reference, t.notes as remarks,
  t.paid_at, t.paid_on, t.logged_at, t.logged_by,
  case t.status when 'pending_verification' then 'logged' when 'verified' then 'confirmed' else 'rejected' end as status,
  t.verified_at as confirmed_at, t.verified_by as confirmed_by, t.rejection_reason,
  t.receipt_path as legacy_receipt_path,
  r.id as receipt_file_id, r.storage_path as receipt_path, r.file_name as receipt_file_name, r.dms_item_id as receipt_item_id,
  t.payment_channel, t.payment_mode, t.swift_receipt_file_id, t.payment_proof_file_id, t.tt_copy_file_id
from public.payment_transactions t
left join lateral (
  select f.id, f.storage_path, f.file_name, f.dms_item_id from public.student_dms_files f
  where f.payment_id=t.id and f.is_current and coalesce(f.payment_file_role,'receipt')='receipt'
  order by f.uploaded_at desc limit 1
) r on true;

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
    'payment_categories',coalesce((select jsonb_agg(c order by c.sort_order) from public.payment_categories c),'[]'),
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

-- ---------------------------------------------------------------- 8. Privileges + RLS
alter table public.payment_invoices enable row level security;
drop policy if exists payment_invoices_select on public.payment_invoices;
create policy payment_invoices_select on public.payment_invoices for select to authenticated
  using ((select public.is_staff()) and public.can_access_student(student_id));
revoke all on public.payment_invoices from public, anon;
revoke insert, update, delete, truncate on public.payment_invoices from authenticated;
grant select on public.payment_invoices to authenticated;

revoke all on function public.fn_issue_admission_invoice(uuid,uuid), public.fn_payment_invoice() from public, anon, authenticated;
revoke all on function public.set_test_schedule_status(uuid,text), public.set_admission_fee_terms(uuid,text,numeric,text),
  public.mark_admission_dues_cleared(uuid,text),
  public.register_dms_file(uuid,text,text,text,bigint,uuid,uuid,text),
  public.log_student_payment(uuid,text,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text,text,text,boolean),
  public.update_student_payment(uuid,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text,text,text)
  from public, anon;
grant execute on function public.set_test_schedule_status(uuid,text), public.set_admission_fee_terms(uuid,text,numeric,text),
  public.mark_admission_dues_cleared(uuid,text),
  public.register_dms_file(uuid,text,text,text,bigint,uuid,uuid,text),
  public.log_student_payment(uuid,text,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text,text,text,boolean),
  public.update_student_payment(uuid,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text,text,text)
  to authenticated;

commit;
