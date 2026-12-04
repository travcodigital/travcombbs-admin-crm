-- 014 · Payment management rebuild.
-- Extends the existing ledger (student_fees + payment_transactions) so Finance, Refunds and
-- Enrollment Activation keep reading one source of truth. "Logged" = pending_verification,
-- "Confirmed" = verified. Idempotent: every statement can be re-run without changing data.
begin;

-- ---------------------------------------------------------------- 1. Fixed payment categories
create table if not exists public.payment_categories (
  key text primary key check (key in ('admission_fee','first_instalment','documents_processing_fee','trc_fee','hostel_fee')),
  display_name text not null,
  expected_usd numeric(12,2),
  expected_inr numeric(12,2),
  fee_code text not null unique,
  receipt_title text not null unique,
  receipt_stage integer not null check (receipt_stage between 1 and 6),
  sort_order integer not null,
  check ((expected_usd is null) <> (expected_inr is null))
);
insert into public.payment_categories as c (key,display_name,expected_usd,expected_inr,fee_code,receipt_title,receipt_stage,sort_order) values
  ('admission_fee','Admission Fee',null,50000,'ADMISSION_FEE','Admission Fee Receipt',1,1),
  ('first_instalment','First Instalment',1950,null,'INSTALLMENT_1','First Instalment Receipt',2,2),
  ('documents_processing_fee','Documents Processing Fee',2000,null,'DOCUMENT_PROCESSING_FEE','Documentation Payment Receipt',6,3),
  ('trc_fee','TRC Fee',350,null,'TRC_FEE','TRC Payment Receipt',6,4),
  ('hostel_fee','Hostel Fee',250,null,'ACCOMMODATION_FEE','Hostel Receipt',6,5)
on conflict (key) do update set display_name=excluded.display_name, expected_usd=excluded.expected_usd,
  expected_inr=excluded.expected_inr, fee_code=excluded.fee_code, receipt_title=excluded.receipt_title,
  receipt_stage=excluded.receipt_stage, sort_order=excluded.sort_order
where (c.display_name,c.expected_usd,c.expected_inr,c.fee_code,c.receipt_title,c.receipt_stage,c.sort_order)
  is distinct from (excluded.display_name,excluded.expected_usd,excluded.expected_inr,excluded.fee_code,excluded.receipt_title,excluded.receipt_stage,excluded.sort_order);

-- ---------------------------------------------------------------- 2. Settings (default USD→INR rate)
create table if not exists public.app_settings (
  key text primary key check (key in ('usd_to_inr_rate')),
  value numeric(10,4) not null check (value > 0),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null
);
insert into public.app_settings(key,value) values ('usd_to_inr_rate',88.0000) on conflict (key) do nothing;

-- Payment editing, deleting, confirming and rate changes: Super Admin and Accounts/Finance.
create or replace function public.can_manage_payments() returns boolean
language sql stable security definer set search_path='' as $$
  select exists (select from public.profiles where id=auth.uid() and is_active and role in ('super_admin','accounts_finance'))
$$;

-- ---------------------------------------------------------------- 3. Ledger columns
create sequence if not exists public.payment_ref_seq;
alter table public.payment_transactions
  add column if not exists category text references public.payment_categories(key),
  add column if not exists payment_ref text,
  add column if not exists amount_usd numeric(12,2),
  add column if not exists amount_inr numeric(12,2),
  add column if not exists exchange_rate numeric(10,4),
  add column if not exists paid_currency public.currency_code,
  add column if not exists paid_at timestamptz;
alter table public.payment_transactions alter column receipt_path drop not null;
alter table public.payment_transactions alter column payment_ref set default ('PAY-'||lpad(nextval('public.payment_ref_seq')::text,6,'0'));

-- Backfill existing rows only where empty; never invent historical rates or times.
update public.payment_transactions set payment_ref='PAY-'||lpad(nextval('public.payment_ref_seq')::text,6,'0') where payment_ref is null;
update public.payment_transactions t set category=c.key
from public.student_fees f join public.payment_categories c on c.fee_code=f.code
where f.id=t.student_fee_id and t.category is null;
update public.payment_transactions set paid_currency=currency where paid_currency is null;
update public.payment_transactions set amount_inr=amount where currency='INR' and amount_inr is null;
update public.payment_transactions set amount_usd=amount where currency='USD' and amount_usd is null;
create unique index if not exists payment_transactions_ref_key on public.payment_transactions(payment_ref);
create index if not exists payment_transactions_category_idx on public.payment_transactions(student_id,category);

do $$ begin
  if not exists (select from pg_constraint where conrelid='public.payment_transactions'::regclass and conname='payment_amounts_positive') then
    alter table public.payment_transactions add constraint payment_amounts_positive check (
      (amount_inr is null or amount_inr > 0) and (amount_usd is null or amount_usd > 0) and (exchange_rate is null or exchange_rate > 0));
  end if;
  -- Records logged through the category flow always carry an exact time and an INR value.
  if not exists (select from pg_constraint where conrelid='public.payment_transactions'::regclass and conname='payment_timed_inr_required') then
    alter table public.payment_transactions add constraint payment_timed_inr_required check (paid_at is null or amount_inr is not null);
  end if;
  if not exists (select from pg_constraint where conrelid='public.payment_transactions'::regclass and conname='payment_paid_currency_check') then
    alter table public.payment_transactions add constraint payment_paid_currency_check check (paid_currency is null or paid_currency in ('INR','USD'));
  end if;
end $$;

-- Defaults for rows logged from any path (Finance drawer included): category from the fee code,
-- INR value frozen at the current default rate for USD ledgers.
create or replace function public.fn_payment_defaults() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_code text;
begin
  select code into v_code from public.student_fees where id=new.student_fee_id;
  if new.category is null then select key into new.category from public.payment_categories where fee_code=v_code; end if;
  new.paid_currency := coalesce(new.paid_currency, case when new.currency in ('INR','USD') then new.currency end);
  if new.currency='INR' then
    new.amount_inr := coalesce(new.amount_inr,new.amount);
  elsif new.currency='USD' then
    new.amount_usd := coalesce(new.amount_usd,new.amount);
    if new.amount_inr is null then
      new.exchange_rate := coalesce(new.exchange_rate,(select value from public.app_settings where key='usd_to_inr_rate'));
      new.amount_inr := round(new.amount_usd*new.exchange_rate,2);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_payment_defaults on public.payment_transactions;
create trigger trg_payment_defaults before insert on public.payment_transactions
  for each row execute function public.fn_payment_defaults();

-- Confirmed records are frozen: amounts, rate, category and payment time never change.
create or replace function public.fn_payment_freeze() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.status='verified' and (new.amount,new.currency,new.amount_usd,new.amount_inr,new.exchange_rate,new.paid_currency,
      new.paid_at,new.paid_on,new.category,new.student_fee_id,new.student_id)
    is distinct from (old.amount,old.currency,old.amount_usd,old.amount_inr,old.exchange_rate,old.paid_currency,
      old.paid_at,old.paid_on,old.category,old.student_fee_id,old.student_id) then
    perform public.fn_raise('CONFIRMED_IMMUTABLE','Confirmed payments cannot be changed.');
  end if;
  return new;
end $$;
drop trigger if exists trg_payment_freeze on public.payment_transactions;
create trigger trg_payment_freeze before update on public.payment_transactions
  for each row execute function public.fn_payment_freeze();

-- ---------------------------------------------------------------- 4. Payment audit log
create table if not exists public.payment_audit_logs (
  id bigint generated always as identity primary key,
  payment_id uuid not null,
  student_id uuid references public.students(id) on delete cascade,
  action text not null check (action in ('create','confirm','reject','edit','delete')),
  actor_id uuid references public.profiles(id) on delete set null,
  actor_role public.app_role,
  reason text,
  before jsonb,
  after jsonb,
  created_at timestamptz not null default now()
);
create index if not exists payment_audit_logs_payment_idx on public.payment_audit_logs(payment_id,created_at);
create index if not exists payment_audit_logs_student_idx on public.payment_audit_logs(student_id,created_at);

create or replace function public.fn_payment_audit() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_action text; v_before jsonb; v_after jsonb;
begin
  if tg_op='INSERT' then v_action:='create'; v_after:=to_jsonb(new);
  elsif tg_op='DELETE' then v_action:='delete'; v_before:=to_jsonb(old);
  else
    v_before:=to_jsonb(old); v_after:=to_jsonb(new);
    if v_before-'updated_at'=v_after-'updated_at' then return null; end if;
    v_action:=case when new.status is distinct from old.status and new.status='verified' then 'confirm'
      when new.status is distinct from old.status and new.status='rejected' then 'reject' else 'edit' end;
  end if;
  insert into public.payment_audit_logs(payment_id,student_id,action,actor_id,actor_role,reason,before,after)
  values (coalesce(new.id,old.id),
    case when tg_op='DELETE' and not exists(select from public.students where id=old.student_id) then null else coalesce(new.student_id,old.student_id) end,
    v_action,(select id from public.profiles where id=auth.uid()),public.current_app_role(),
    nullif(current_setting('travco.payment_reason',true),''),v_before,v_after);
  return null;
end $$;
drop trigger if exists trg_payment_audit on public.payment_transactions;
create trigger trg_payment_audit after insert or update or delete on public.payment_transactions
  for each row execute function public.fn_payment_audit();

-- ---------------------------------------------------------------- 5. DMS ↔ payment links
alter table public.student_dms_items add column if not exists payment_category text references public.payment_categories(key);
alter table public.student_dms_files add column if not exists payment_id uuid references public.payment_transactions(id) on delete restrict;
create unique index if not exists dms_files_one_current_receipt on public.student_dms_files(payment_id) where is_current and payment_id is not null;
create index if not exists dms_files_payment_idx on public.student_dms_files(payment_id) where payment_id is not null;

create or replace function public.fn_dms_payment_category() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.payment_category is null and not new.is_folder then
    select key into new.payment_category from public.payment_categories where receipt_title=new.title;
  end if;
  return new;
end $$;
drop trigger if exists trg_dms_payment_category on public.student_dms_items;
create trigger trg_dms_payment_category before insert on public.student_dms_items
  for each row execute function public.fn_dms_payment_category();

-- Admission Fee Receipt: optional Onboarding upload, so existing Stage 01 progress is preserved.
insert into public.dms_item_templates(stage_template_id,tab_category,title,sort_order,is_optional,requires_upload)
select s.id,'student','Admission Fee Receipt',3,true,true from public.dms_stage_templates s
where s.stage_number=1 and not exists (
  select from public.dms_item_templates t where t.stage_template_id=s.id and t.tab_category='student'
    and t.title='Admission Fee Receipt' and t.parent_template_id is null and not t.is_folder);
insert into public.student_dms_items(student_id,stage_number,stage_short_name,stage_full_name,tab_category,template_item_id,
  title,is_folder,requires_upload,condition_rule,sort_order,is_optional)
select st.id,1,coalesce(stage.short_name,'Onboarding'),coalesce(stage.full_name,'Onboarding'),'student',t.id,
  t.title,false,true,'none',t.sort_order,true
from public.students st
join public.dms_stage_templates g on g.stage_number=1
join public.dms_item_templates t on t.stage_template_id=g.id and t.tab_category='student' and t.title='Admission Fee Receipt'
  and t.parent_template_id is null and not t.is_folder
left join lateral jsonb_to_recordset(st.dms_stages) stage(stage_number int,short_name text,full_name text) on stage.stage_number=1
where st.dms_stages is not null and not exists (
  select from public.student_dms_items i where i.student_id=st.id and i.stage_number=1 and i.title='Admission Fee Receipt' and not i.is_archived)
on conflict (student_id,template_item_id) do nothing;

update public.student_dms_items i set payment_category=c.key
from public.payment_categories c
where i.title=c.receipt_title and not i.is_folder and i.payment_category is distinct from c.key;

-- Receipts bypass the stage lock but require a logged (non-rejected) payment in the category.
drop policy if exists dms_upload on storage.objects;
create policy dms_upload on storage.objects for insert to authenticated with check (
  bucket_id='student-documents' and exists (
    select from public.student_dms_items i
    cross join lateral (select public.dms_upload_kind(objects.name,i) as kind) upload
    where i.id=public.try_uuid(split_part(name,'/',5)) and upload.kind is not null
      and not i.is_folder and not i.is_archived and not i.is_activation_payment
      and i.special_kind is distinct from 'name_diversion' and i.status<>'not_applicable'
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

drop function if exists public.register_dms_file(uuid,text,text,text,bigint,uuid);
create or replace function public.register_dms_file(p_item uuid,p_path text,p_name text,p_mime text,p_size bigint,
  p_replace uuid default null,p_payment uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare item public.student_dms_items; previous public.student_dms_files; file_id uuid:=gen_random_uuid();
  kind text; v_payment uuid:=p_payment;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  perform 1 from public.students where id=(select student_id from public.student_dms_items where id=p_item) for update;
  select * into item from public.student_dms_items where id=p_item for update;
  if not found then perform public.fn_raise('NOT_FOUND','Checklist item not found.'); end if;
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
    if p_replace is not null then
      -- A replacement always keeps the link of the file it replaces.
      v_payment := coalesce((select payment_id from public.student_dms_files where id=p_replace and dms_item_id=item.id),p_payment);
    end if;
    if v_payment is null then
      select case when count(*)=1 then (array_agg(id))[1] end into v_payment from public.payment_transactions
      where student_id=item.student_id and category=item.payment_category and status<>'rejected';
    end if;
    if v_payment is null then perform public.fn_raise('PAYMENT_SELECTION_REQUIRED','Select the payment this receipt belongs to.'); end if;
    if not exists(select from public.payment_transactions where id=v_payment and student_id=item.student_id
      and category=item.payment_category and status<>'rejected')
      then perform public.fn_raise('INVALID_PAYMENT','That payment does not belong to this receipt.'); end if;
    if p_replace is null and exists(select from public.student_dms_files where payment_id=v_payment and is_current)
      then perform public.fn_raise('RECEIPT_EXISTS','This payment already has a receipt. Replace the existing file instead.'); end if;
  else
    v_payment := null;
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
  insert into public.student_dms_files(id,dms_item_id,student_id,file_name,storage_path,mime_type,file_size,version_number,uploaded_by,file_kind,payment_id)
  values(file_id,item.id,item.student_id,p_name,p_path,p_mime,p_size,coalesce(previous.version_number,0)+1,auth.uid(),kind,v_payment);
  if kind='apostille' then
    update public.student_dms_items set apostille_status='apostille' where id=item.id and apostille_status<>'apostille';
  elsif item.status<>'completed' then
    update public.student_dms_items set status='completed' where id=item.id;
  end if;
  if item.person is not null then perform public.refresh_name_diversion(item.parent_item_id); end if;
  perform public.fn_log_activity(item.student_id,case when p_replace is null then 'dms.uploaded' else 'dms.replaced' end,
    'student_dms_file',file_id,jsonb_build_object('title',item.title,'file',p_name,'kind',kind,'previous_file_id',p_replace,'payment_id',v_payment));
  return file_id;
end $$;
grant execute on function public.register_dms_file(uuid,text,text,text,bigint,uuid,uuid) to authenticated;

-- ---------------------------------------------------------------- 6. Payment RPCs
-- Category fee row (created on first use, e.g. TRC Fee for existing students).
create or replace function public.ensure_category_fee(p_student uuid,p_category text) returns public.student_fees
language plpgsql security definer set search_path='' as $$
declare cat public.payment_categories; fee public.student_fees;
begin
  select * into cat from public.payment_categories where key=p_category;
  if not found then perform public.fn_raise('INVALID_CATEGORY','Unknown payment category.'); end if;
  select * into fee from public.student_fees where student_id=p_student and code=cat.fee_code for update;
  if found then return fee; end if;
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

-- Shared amount resolution for log + edit. Returns (ledger amount, usd, inr, rate, paid currency).
create or replace function public.fn_resolve_payment_amounts(cat public.payment_categories,fee public.student_fees,
  p_amount_usd numeric,p_amount_inr numeric,p_rate numeric,p_paid_currency text,
  out ledger numeric,out usd numeric,out inr numeric,out rate numeric,out paid public.currency_code)
language plpgsql stable security definer set search_path='' as $$
begin
  if cat.expected_usd is null then
    if p_amount_inr is null or p_amount_inr<=0 then perform public.fn_raise('INVALID_AMOUNT','Enter an INR amount greater than zero.'); end if;
    if coalesce(p_paid_currency,'INR')<>'INR' then perform public.fn_raise('INVALID_CURRENCY',cat.display_name||' is collected in INR.'); end if;
    usd:=null; rate:=null; inr:=round(p_amount_inr,2); paid:='INR';
  else
    if p_amount_usd is null or p_amount_usd<=0 then perform public.fn_raise('INVALID_AMOUNT','Enter a USD amount greater than zero.'); end if;
    rate:=coalesce(p_rate,(select value from public.app_settings where key='usd_to_inr_rate'));
    if rate is null or rate<=0 or rate>=1000 then perform public.fn_raise('INVALID_RATE','Enter a valid exchange rate.'); end if;
    if coalesce(p_paid_currency,'USD') not in ('INR','USD') then perform public.fn_raise('INVALID_CURRENCY','Choose INR or USD.'); end if;
    usd:=round(p_amount_usd,2); rate:=round(rate,4); inr:=round(usd*rate,2); paid:=coalesce(p_paid_currency,'USD')::public.currency_code;
  end if;
  ledger:=case fee.currency when 'USD' then usd when 'INR' then inr end;
  if ledger is null then perform public.fn_raise('CURRENCY_MISMATCH',format('%s is billed in %s.',fee.name,fee.currency)); end if;
end $$;

create or replace function public.log_student_payment(p_student uuid,p_category text,p_method public.payment_method,
  p_paid_at timestamptz,p_amount_usd numeric default null,p_amount_inr numeric default null,p_exchange_rate numeric default null,
  p_paid_currency text default null,p_reference text default null,p_remarks text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_status public.student_status; cat public.payment_categories; fee public.student_fees; amt record; v_pending numeric; v_id uuid;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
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
    notes,logged_by,category,amount_usd,amount_inr,exchange_rate,paid_currency,paid_at)
  values(p_student,fee.id,amt.ledger,fee.currency,p_method,nullif(trim(p_reference),''),(p_paid_at at time zone 'Asia/Kolkata')::date,
    nullif(trim(p_remarks),''),auth.uid(),cat.key,amt.usd,amt.inr,amt.rate,amt.paid,p_paid_at)
  returning id into v_id;
  perform public.fn_log_activity(p_student,'payment.logged','payment_transaction',v_id,
    jsonb_build_object('category',cat.key,'fee_code',fee.code,'fee_name',fee.name,'amount',amt.ledger,'currency',fee.currency,
      'amount_usd',amt.usd,'amount_inr',amt.inr,'exchange_rate',amt.rate,'method',p_method));
  return v_id;
end $$;

create or replace function public.update_student_payment(p_payment uuid,p_method public.payment_method,p_paid_at timestamptz,
  p_amount_usd numeric default null,p_amount_inr numeric default null,p_exchange_rate numeric default null,
  p_paid_currency text default null,p_reference text default null,p_remarks text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_txn public.payment_transactions; cat public.payment_categories; fee public.student_fees; amt record; v_pending numeric;
begin
  if not public.can_manage_payments() then perform public.fn_raise('FORBIDDEN','Only Super Admin or Accounts/Finance can edit payments.'); end if;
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
    reference_number=nullif(trim(p_reference),''),notes=nullif(trim(p_remarks),'')
  where id=v_txn.id;
  perform public.fn_log_activity(v_txn.student_id,'payment.edited','payment_transaction',v_txn.id,
    jsonb_build_object('category',cat.key,'amount',amt.ledger,'currency',fee.currency));
  return v_txn.id;
end $$;

create or replace function public.delete_student_payment(p_payment uuid,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare v_txn public.payment_transactions; v_reason text:=nullif(trim(p_reason),'');
begin
  if not public.can_manage_payments() then perform public.fn_raise('FORBIDDEN','Only Super Admin or Accounts/Finance can delete payments.'); end if;
  if v_reason is null or length(v_reason)<5 then perform public.fn_raise('REASON_REQUIRED','A reason (min 5 characters) is required.'); end if;
  select * into v_txn from public.payment_transactions where id=p_payment;
  if not found then perform public.fn_raise('NOT_FOUND','Payment not found.'); end if;
  perform 1 from public.students where id=v_txn.student_id for update;
  select * into v_txn from public.payment_transactions where id=p_payment for update;
  if v_txn.status='verified' then perform public.fn_raise('CONFIRMED_IMMUTABLE','Confirmed payments cannot be deleted.'); end if;
  if exists(select from public.student_dms_files where payment_id=v_txn.id) then
    perform public.fn_raise('PAYMENT_HAS_RECEIPT','This payment has a linked receipt and cannot be deleted.'); end if;
  perform set_config('travco.payment_reason',v_reason,true);
  delete from public.payment_transactions where id=v_txn.id;
  perform set_config('travco.payment_reason','',true);
  perform public.fn_log_activity(v_txn.student_id,'payment.deleted','payment_transaction',v_txn.id,
    jsonb_build_object('category',v_txn.category,'amount',v_txn.amount,'currency',v_txn.currency,'reason',v_reason));
end $$;

create or replace function public.set_usd_to_inr_rate(p_rate numeric) returns numeric
language plpgsql security definer set search_path='' as $$
declare v_old numeric;
begin
  if not public.can_manage_payments() then perform public.fn_raise('FORBIDDEN','Only Super Admin or Accounts/Finance can change the exchange rate.'); end if;
  if p_rate is null or p_rate<=0 or p_rate>=1000 then perform public.fn_raise('INVALID_RATE','Enter a valid exchange rate.'); end if;
  select value into v_old from public.app_settings where key='usd_to_inr_rate' for update;
  update public.app_settings set value=round(p_rate,4),updated_at=now(),updated_by=auth.uid() where key='usd_to_inr_rate';
  perform public.fn_log_activity(null,'settings.exchange_rate','app_setting',null,
    jsonb_build_object('key','usd_to_inr_rate','from',v_old,'to',round(p_rate,4)));
  return round(p_rate,4);
end $$;

-- Confirming (verifying) and rejecting now require a payment manager in every surface, Finance included.
create or replace function public.verify_payment_transaction(
  p_transaction_id uuid, p_decision text, p_reason text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_txn      public.payment_transactions;
  v_fee      public.student_fees;
  v_reason   text := nullif(trim(p_reason), '');
  v_new_paid numeric;
  v_new_status public.fee_status;
begin
  if not public.can_manage_payments() then
    perform public.fn_raise('FORBIDDEN', 'Only Super Admin or Accounts/Finance can confirm or reject payments.');
  end if;
  if p_decision not in ('verified', 'rejected') then
    perform public.fn_raise('INVALID_DECISION', 'Decision must be verified or rejected.');
  end if;
  select * into v_txn from public.payment_transactions where id = p_transaction_id;
  if not found then perform public.fn_raise('NOT_FOUND', 'Transaction not found.'); end if;
  perform 1 from public.students where id = v_txn.student_id for update;
  select * into v_txn from public.payment_transactions where id = p_transaction_id for update;
  select * into v_fee from public.student_fees where id = v_txn.student_fee_id for update;
  if v_txn.status <> 'pending_verification' then
    perform public.fn_raise('INVALID_STATE', format('Transaction is already %s.', replace(v_txn.status::text, '_', ' ')));
  end if;
  if p_decision = 'rejected' then
    if v_reason is null or length(v_reason) < 5 then
      perform public.fn_raise('REASON_REQUIRED', 'A rejection reason (min 5 characters) is required.');
    end if;
    update public.payment_transactions
       set status = 'rejected', verified_by = auth.uid(), verified_at = now(), rejection_reason = v_reason
     where id = v_txn.id;
    perform public.fn_log_activity(v_txn.student_id, 'payment.rejected', 'payment_transaction', v_txn.id,
      jsonb_build_object('fee_code', v_fee.code, 'amount', v_txn.amount, 'currency', v_txn.currency, 'reason', v_reason));
    return public.get_student_gatekeeper_summary(v_txn.student_id);
  end if;
  if v_fee.status = 'locked' then
    perform public.fn_raise('FEE_LOCKED', format('%s is locked; cannot verify payment against it.', v_fee.name));
  end if;
  if v_fee.status in ('paid', 'waived') then
    perform public.fn_raise('FEE_SETTLED', format('%s is already settled.', v_fee.name));
  end if;
  v_new_paid := v_fee.amount_paid + v_txn.amount;
  if v_new_paid > v_fee.amount then
    perform public.fn_raise('OVERPAYMENT', format('Verifying would exceed the fee total (%s %s).', v_fee.currency, v_fee.amount));
  end if;
  v_new_status := case when v_new_paid >= v_fee.amount then 'paid' else 'partially_paid' end;
  update public.payment_transactions set status = 'verified', verified_by = auth.uid(), verified_at = now() where id = v_txn.id;
  update public.student_fees
     set amount_paid = v_new_paid, status = v_new_status,
         paid_at = case when v_new_status = 'paid' then now() else null end
   where id = v_fee.id;
  perform public.fn_log_activity(v_txn.student_id, 'payment.verified', 'payment_transaction', v_txn.id,
    jsonb_build_object('fee_code', v_fee.code, 'amount', v_txn.amount, 'currency', v_txn.currency,
                       'fee_amount_paid', v_new_paid, 'fee_status', v_new_status));
  if v_new_status = 'paid' then
    perform public.fn_log_activity(v_txn.student_id, 'fee.paid', 'student_fee', v_fee.id,
      jsonb_build_object('code', v_fee.code, 'name', v_fee.name, 'amount', v_fee.amount, 'currency', v_fee.currency));
  end if;
  perform public.fn_sync_student_workflow(v_txn.student_id);
  return public.get_student_gatekeeper_summary(v_txn.student_id);
end $$;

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
  r.id as receipt_file_id, r.storage_path as receipt_path, r.file_name as receipt_file_name, r.dms_item_id as receipt_item_id
from public.payment_transactions t
left join lateral (
  select f.id, f.storage_path, f.file_name, f.dms_item_id from public.student_dms_files f
  where f.payment_id=t.id and f.is_current order by f.uploaded_at desc limit 1
) r on true;

-- ---------------------------------------------------------------- 8. Privileges + RLS
alter table public.payment_categories enable row level security;
alter table public.app_settings enable row level security;
alter table public.payment_audit_logs enable row level security;
drop policy if exists payment_categories_select on public.payment_categories;
create policy payment_categories_select on public.payment_categories for select to authenticated using ((select public.is_staff()));
drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings for select to authenticated using ((select public.is_staff()));
drop policy if exists payment_audit_logs_select on public.payment_audit_logs;
create policy payment_audit_logs_select on public.payment_audit_logs for select to authenticated using ((select public.is_staff()));
revoke all on public.payment_categories, public.app_settings, public.payment_audit_logs, public.v_payment_records from public, anon;
revoke insert, update, delete, truncate on public.payment_categories, public.app_settings, public.payment_audit_logs from authenticated;
grant select on public.payment_categories, public.app_settings, public.payment_audit_logs, public.v_payment_records to authenticated;
revoke all on sequence public.payment_ref_seq from public, anon, authenticated;

revoke all on function public.ensure_category_fee(uuid,text) from public, anon, authenticated;
revoke all on function public.fn_resolve_payment_amounts(public.payment_categories,public.student_fees,numeric,numeric,numeric,text) from public, anon, authenticated;
revoke all on function public.fn_payment_defaults(), public.fn_payment_freeze(), public.fn_payment_audit(), public.fn_dms_payment_category() from public, anon, authenticated;
revoke all on function public.log_student_payment(uuid,text,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text) from public, anon;
revoke all on function public.update_student_payment(uuid,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text) from public, anon;
revoke all on function public.delete_student_payment(uuid,text), public.set_usd_to_inr_rate(numeric), public.can_manage_payments() from public, anon;
grant execute on function public.log_student_payment(uuid,text,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text),
  public.update_student_payment(uuid,public.payment_method,timestamptz,numeric,numeric,numeric,text,text,text),
  public.delete_student_payment(uuid,text), public.set_usd_to_inr_rate(numeric), public.can_manage_payments() to authenticated;

-- get_student_dms also returns categories, payment records and the default rate for the cockpit.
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
    'usd_to_inr_rate',(select value from public.app_settings where key='usd_to_inr_rate')
  )
$$;

commit;
