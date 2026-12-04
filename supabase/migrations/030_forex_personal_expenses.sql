-- 030 · Forex: Personal Expenses component + selectable multi-component payments. Idempotent; no existing
--   payment, receipt, invoice, override or audit row is modified.
--   * New payment category personal_expenses (PERSONAL_EXPENSES, USD $250 default, receipt "Personal Expenses
--     Receipt" in Stage 06, WSFX or Link Transfer). It is a separate fee row per student, so 029 overrides,
--     set_student_fee_amount, v_student_fee_balances and the revision audit cover it with no further change.
--   * New students: every active fee structure gains a PERSONAL_EXPENSES item (same unlock rule as the Hostel Fee),
--     snapshotted on enrollment like every other fee. Existing active students get the $250 fee row once
--     (locked while their Hostel Fee is locked, otherwise due). Completed / inactive students are left as they are.
--   * The receipt task is optional, so no student's stage progress or completion changes.
--   * payment_transactions.payment_group_id ties the separate per-component records of one combined payment
--     together (exposed on v_payment_records).
--   * log_combined_payment(group, components[]): the UI's "Second Instalment" (Second Instalment · Documents
--     Processing · TRC) and "Forex" (Hostel · Personal Expenses) cards record 1..n selected components in ONE
--     transaction. Each selected component gets its own payment record through log_student_payment, so every
--     guard (channel, overpayment, settled, date, active student) still applies per component; unselected
--     components are never touched. Any failure rolls back every component.
begin;

-- ---------------------------------------------------------------- 1. Category
alter table public.payment_categories drop constraint if exists payment_categories_key_check;
alter table public.payment_categories add constraint payment_categories_key_check
  check (key in ('admission_fee','first_instalment','second_instalment','documents_processing_fee','trc_fee','hostel_fee','personal_expenses'));

insert into public.payment_categories as c (key,display_name,expected_usd,expected_inr,fee_code,receipt_title,receipt_stage,sort_order,allowed_channels,coverage)
values ('personal_expenses','Personal Expenses',250,null,'PERSONAL_EXPENSES','Personal Expenses Receipt',6,7,array['wsfx','link_payment'],null)
on conflict (key) do update set display_name=excluded.display_name, expected_usd=excluded.expected_usd,
  expected_inr=excluded.expected_inr, fee_code=excluded.fee_code, receipt_title=excluded.receipt_title,
  receipt_stage=excluded.receipt_stage, sort_order=excluded.sort_order,
  allowed_channels=excluded.allowed_channels, coverage=excluded.coverage
where (c.display_name,c.expected_usd,c.expected_inr,c.fee_code,c.receipt_title,c.receipt_stage,c.sort_order,c.allowed_channels,c.coverage)
  is distinct from (excluded.display_name,excluded.expected_usd,excluded.expected_inr,excluded.fee_code,excluded.receipt_title,
    excluded.receipt_stage,excluded.sort_order,excluded.allowed_channels,excluded.coverage);

-- ---------------------------------------------------------------- 2. Fee templates (new enrollments)
insert into public.fee_structure_items(fee_structure_id,code,name,sequence,amount,currency,is_gate,unlock_after_step_code,unlock_after_fee_code)
select fs.id,'PERSONAL_EXPENSES','Personal Expenses',
       coalesce((select max(i.sequence) from public.fee_structure_items i where i.fee_structure_id=fs.id),0)+1,
       250,'USD',false,h.unlock_after_step_code,h.unlock_after_fee_code
  from public.fee_structures fs
  join public.universities u on u.id=fs.university_id
  left join public.fee_structure_items h on h.fee_structure_id=fs.id and h.code='ACCOMMODATION_FEE'
 where fs.is_active
   and not ('personal_expenses'=any(coalesce(u.excluded_payment_categories,'{}')))
   and not exists(select from public.fee_structure_items e where e.fee_structure_id=fs.id and e.code='PERSONAL_EXPENSES');

-- ---------------------------------------------------------------- 3. Backfill existing active students ($250 once)
with ins as (
  insert into public.student_fees(student_id,fee_item_id,code,name,sequence,amount,currency,is_gate,
    unlock_after_step_code,unlock_after_fee_code,status,unlocked_at)
  select s.id,
         (select i.id from public.fee_structure_items i where i.fee_structure_id=s.fee_structure_id and i.code='PERSONAL_EXPENSES'),
         'PERSONAL_EXPENSES','Personal Expenses',
         coalesce((select max(f.sequence) from public.student_fees f where f.student_id=s.id),0)+1,
         250,'USD',false,h.unlock_after_step_code,h.unlock_after_fee_code,
         case when h.status='locked' then 'locked' else 'due' end::public.fee_status,
         case when h.status='locked' then null else now() end
    from public.students s
    left join public.student_fees h on h.student_id=s.id and h.code='ACCOMMODATION_FEE' and h.retired_at is null
   where s.status='active'
     and not ('personal_expenses'=any(coalesce(s.excluded_payment_categories,'{}')))
     and not exists(select from public.student_fees f where f.student_id=s.id and f.code='PERSONAL_EXPENSES')
  returning id,student_id,code,name,amount,currency
)
select public.fn_log_activity(ins.student_id,'fee.created','student_fee',ins.id,
  jsonb_build_object('code',ins.code,'name',ins.name,'amount',ins.amount,'currency',ins.currency,'reason','030_backfill'))
  from ins;

-- ---------------------------------------------------------------- 4. Optional receipt task (Stage 06)
insert into public.dms_item_templates(stage_template_id,tab_category,title,sort_order,is_optional,requires_upload)
select s.id,'student','Personal Expenses Receipt',6,true,true from public.dms_stage_templates s
 where s.stage_number=6 and not exists (
  select from public.dms_item_templates t where t.stage_template_id=s.id and t.tab_category='student'
    and t.title='Personal Expenses Receipt' and t.parent_template_id is null and not t.is_folder);

insert into public.student_dms_items(student_id,stage_number,stage_short_name,stage_full_name,tab_category,template_item_id,
  title,is_folder,requires_upload,condition_rule,sort_order,is_optional)
select st.id,6,coalesce(stage.short_name,'Pre-Departure'),coalesce(stage.full_name,'Pre-Departure'),'student',t.id,
  t.title,false,true,'none',t.sort_order,true
from public.students st
join public.dms_stage_templates g on g.stage_number=6
join public.dms_item_templates t on t.stage_template_id=g.id and t.tab_category='student' and t.title='Personal Expenses Receipt'
  and t.parent_template_id is null and not t.is_folder
left join lateral jsonb_to_recordset(st.dms_stages) stage(stage_number int,short_name text,full_name text) on stage.stage_number=6
where st.dms_stages is not null
  and not ('personal_expenses'=any(coalesce(st.excluded_payment_categories,'{}')))
  and not exists (
  select from public.student_dms_items i where i.student_id=st.id and i.stage_number=6 and i.title='Personal Expenses Receipt' and not i.is_archived)
on conflict (student_id,template_item_id) do nothing;

update public.student_dms_items i set payment_category='personal_expenses'
 where i.title='Personal Expenses Receipt' and not i.is_folder and i.payment_category is distinct from 'personal_expenses';

-- ---------------------------------------------------------------- 5. Combined payment link
alter table public.payment_transactions add column if not exists payment_group_id uuid;
create index if not exists payment_transactions_group_idx on public.payment_transactions(payment_group_id) where payment_group_id is not null;

-- Same body as 028 + the group id stamped by log_combined_payment (transaction-local setting).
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
  end if;
  if new.payment_group_id is null then
    new.payment_group_id := nullif(current_setting('app.payment_group', true),'')::uuid;
  end if;
  return new;
end $$;

-- Same columns as 016 + payment_group_id (appended).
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
  t.payment_channel, t.payment_mode, t.swift_receipt_file_id, t.payment_proof_file_id, t.tt_copy_file_id,
  t.payment_group_id
from public.payment_transactions t
left join lateral (
  select f.id, f.storage_path, f.file_name, f.dms_item_id from public.student_dms_files f
  where f.payment_id=t.id and f.is_current and coalesce(f.payment_file_role,'receipt')='receipt'
  order by f.uploaded_at desc limit 1
) r on true;

-- ---------------------------------------------------------------- 6. Selectable multi-component payment
create or replace function public.payment_group_members(p_group text) returns text[]
language sql immutable set search_path='' as $$
  select case p_group
    when 'second_instalment' then array['second_instalment','documents_processing_fee','trc_fee']
    when 'forex' then array['hostel_fee','personal_expenses'] end
$$;

create or replace function public.log_combined_payment(p_student uuid,p_group text,p_components jsonb,
  p_method public.payment_method,p_paid_at timestamptz,p_reference text default null,p_remarks text default null,
  p_payment_channel text default null,p_payment_mode text default null)
returns uuid[] language plpgsql security definer set search_path='' as $$
declare v_members text[]:=public.payment_group_members(p_group); v_excluded text[]; v_group uuid:=gen_random_uuid();
  v_ids uuid[]:='{}'; v_seen text[]:='{}'; c jsonb; v_cat text;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Sign in to record payments.'); end if;
  if v_members is null then perform public.fn_raise('INVALID_CATEGORY','Unknown payment group.'); end if;
  if p_components is null or jsonb_typeof(p_components)<>'array' or jsonb_array_length(p_components)=0 then
    perform public.fn_raise('INVALID_STATE','Select at least one component to pay.'); end if;
  select excluded_payment_categories into v_excluded from public.students where id=p_student;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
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
      nullif(c->>'amount_usd','')::numeric,nullif(c->>'amount_inr','')::numeric,null,'USD',
      p_reference,p_remarks,p_payment_channel,p_payment_mode,true);
  end loop;
  perform set_config('app.payment_group','',true);
  perform public.fn_log_activity(p_student,'payment.combined_logged','payment_transaction',v_ids[1],
    jsonb_build_object('group',p_group,'payment_group_id',v_group,'payment_ids',to_jsonb(v_ids),'categories',to_jsonb(v_seen)));
  return v_ids;
end $$;

-- ---------------------------------------------------------------- 7. Privileges (026: signed in = full access)
revoke all on public.v_payment_records from public, anon;
grant select on public.v_payment_records to authenticated;
revoke all on function public.fn_payment_defaults() from public, anon, authenticated;
revoke all on function public.log_combined_payment(uuid,text,jsonb,public.payment_method,timestamptz,text,text,text,text) from public, anon;
grant execute on function public.log_combined_payment(uuid,text,jsonb,public.payment_method,timestamptz,text,text,text,text) to authenticated;
grant execute on function public.payment_group_members(text) to authenticated;

commit;
