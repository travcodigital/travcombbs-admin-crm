-- 029 · Student-specific applicable fees (fee overrides). Idempotent; no payment row is ever touched.
--   * student_fee_overrides (student_id, fee_category) holds a student's revised fee next to the default it
--     replaced. applicable_fee = coalesce(override.revised_amount, default_fee), where the default is the
--     student's snapshotted student_fees amount. Global defaults (payment_categories, fee_structure_items,
--     universities) are never written.
--   * student_fees.amount mirrors the applicable fee, so every existing guard (log / edit / confirm payment,
--     overpayment, Admission Fee terms, dues clearance, Gate 0, Stage 06 hold, dashboards, Next Payment) reads
--     the revised amount with no further change. A trigger refuses any write that would break the mirror.
--   * outstanding_balance = applicable_fee − total_received. A revision can never go below what is already
--     received (verified + awaiting verification) and never at or below zero.
--   * student_fee_override_audit records every revision (previous → revised, who, when, optional reason);
--     rows are insert-only.
--   * set_student_fee_amount: the only write path (any authenticated user; 026 No RBAC).
--   * v_student_fee_balances: one row per student × payment category with applicable fee, received, balance
--     and Paid / Partial / Pending.
begin;

-- ---------------------------------------------------------------- 1. Tables
create table if not exists public.student_fee_overrides (
  student_id uuid not null references public.students(id) on delete cascade,
  fee_category text not null references public.payment_categories(key),
  revised_amount numeric(14,2) not null check (revised_amount > 0),
  original_default_amount numeric(14,2) not null check (original_default_amount > 0),
  currency public.currency_code not null,
  reason text,
  created_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (student_id, fee_category)
);

create table if not exists public.student_fee_override_audit (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  fee_category text not null references public.payment_categories(key),
  currency public.currency_code not null,
  previous_amount numeric(14,2) not null,
  revised_amount numeric(14,2) not null,
  default_amount numeric(14,2) not null,
  reason text,
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now()
);
create index if not exists student_fee_override_audit_student_idx
  on public.student_fee_override_audit(student_id, fee_category, changed_at desc);

-- ---------------------------------------------------------------- 2. Mirror guard
-- While an override exists, student_fees.amount must equal its revised_amount (set_student_fee_amount writes
-- the override first, then the fee row).
create or replace function public.fn_student_fee_override_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_revised numeric;
begin
  if new.amount is not distinct from old.amount then return new; end if;
  select o.revised_amount into v_revised from public.student_fee_overrides o
    join public.payment_categories c on c.key=o.fee_category
   where o.student_id=new.student_id and c.fee_code=new.code;
  if v_revised is not null and new.amount<>v_revised then
    perform public.fn_raise('FEE_REVISED',format('%s has a student-specific fee (%s %s); edit it from Payments.',new.name,new.currency,v_revised));
  end if;
  return new;
end $$;
drop trigger if exists trg_student_fee_override_guard on public.student_fees;
create trigger trg_student_fee_override_guard before update of amount on public.student_fees
  for each row execute function public.fn_student_fee_override_guard();

-- ---------------------------------------------------------------- 3. Read model
create or replace view public.v_student_fee_balances with (security_invoker=true) as
with base as (
  select s.id as student_id, c.key as fee_category, c.fee_code, c.display_name, c.sort_order, f.id as student_fee_id,
    coalesce(f.currency, case when c.expected_usd is null then 'INR' else 'USD' end::public.currency_code) as currency,
    coalesce(o.original_default_amount, f.amount, c.expected_usd, c.expected_inr) as default_amount,
    o.revised_amount,
    coalesce(f.amount_paid, 0) as total_received,
    coalesce((select sum(t.amount) from public.payment_transactions t
               where t.student_fee_id=f.id and t.status='pending_verification'), 0) as awaiting_verification,
    f.status as fee_status, o.reason, o.updated_by, o.updated_at
  from public.students s
  cross join public.payment_categories c
  left join public.student_fees f on f.student_id=s.id and f.code=c.fee_code and f.retired_at is null
  left join public.student_fee_overrides o on o.student_id=s.id and o.fee_category=c.key
  where not (c.key = any(coalesce(s.excluded_payment_categories, '{}')))
)
select student_id, fee_category, fee_code, display_name, sort_order, student_fee_id, currency, default_amount,
  coalesce(revised_amount, default_amount) as applicable_fee,
  revised_amount is not null and revised_amount<>default_amount as is_revised,
  total_received, awaiting_verification,
  case when fee_status='waived' then 0 else greatest(coalesce(revised_amount, default_amount)-total_received, 0) end as outstanding_balance,
  case when fee_status='waived' or (total_received>0 and total_received>=coalesce(revised_amount, default_amount)) then 'paid'
       when total_received>0 then 'partial' else 'pending' end as payment_status,
  reason as revision_reason, updated_by as revised_by, updated_at as revised_at
from base;

-- ---------------------------------------------------------------- 4. Write path
create or replace function public.set_student_fee_amount(p_student uuid,p_category text,p_amount numeric,p_reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_status public.student_status; v_excluded text[]; cat public.payment_categories; fee public.student_fees;
  v_ovr public.student_fee_overrides; v_amount numeric; v_pending numeric; v_default numeric; v_previous numeric;
  v_new_status public.fee_status; v_reason text:=nullif(trim(p_reason),''); v_row jsonb;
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
  -- The revised amount supersedes any legacy Admission Fee discount; the list price stays in original_amount.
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

-- ---------------------------------------------------------------- 5. Admission Fee terms honour a revised fee
-- Same bodies as 016/017 except the base fee: the student's revised amount when one exists (discounts are
-- then refused: the revised amount is the price) and original_amount is never overwritten with it.
create or replace function public.set_admission_fee_terms(p_student uuid,p_payment_type text,p_discount_inr numeric,p_note text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_fee public.student_fees; v_status public.student_status; v_original numeric; v_net numeric; v_pending numeric;
  v_new_status public.fee_status; v_note text:=nullif(trim(p_note),''); v_revised numeric;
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
  select revised_amount into v_revised from public.student_fee_overrides where student_id=p_student and fee_category='admission_fee';
  if v_revised is not null and round(p_discount_inr,2)>0 then
    perform public.fn_raise('FEE_REVISED','This student''s Admission Fee has been revised; edit the applicable fee instead of applying a discount.'); end if;
  v_original := coalesce(v_revised,v_fee.original_amount,v_fee.amount);
  if round(p_discount_inr,2)>=v_original then perform public.fn_raise('INVALID_AMOUNT','Discount must be less than the Admission Fee.'); end if;
  v_net := v_original-round(p_discount_inr,2);
  select coalesce(sum(amount),0) into v_pending from public.payment_transactions where student_fee_id=v_fee.id and status='pending_verification';
  if v_net<v_fee.amount_paid+v_pending then
    perform public.fn_raise('EXCEEDS_OUTSTANDING',format('Discount would leave less than already received or awaiting confirmation (INR %s).',v_fee.amount_paid+v_pending));
  end if;
  if (v_fee.payment_type,v_fee.discount_inr,v_fee.amount) is not distinct from (p_payment_type,round(p_discount_inr,2),v_net) then return v_fee.id; end if;
  v_new_status := case when v_fee.amount_paid>0 and v_fee.amount_paid>=v_net then 'paid' else v_fee.status end;
  update public.student_fees set payment_type=p_payment_type,original_amount=coalesce(v_fee.original_amount,v_fee.amount),
    discount_inr=round(p_discount_inr,2),amount=v_net,status=v_new_status,paid_at=case when v_new_status='paid' then now() else paid_at end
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

create or replace function public.record_admission_payment(p_student uuid,p_payment_type text,p_discount_inr numeric,
  p_amount_inr numeric,p_paid_at timestamptz,p_method public.payment_method,p_reference text default null,p_remarks text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_status public.student_status; v_fee public.student_fees; v_pending numeric; v_original numeric; v_discount numeric;
  v_remaining numeric; v_revised numeric;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  if p_payment_type is null or p_payment_type not in ('full','upfront') then perform public.fn_raise('INVALID_STATE','Choose Full Payment or Upfront / Partial Payment.'); end if;
  if p_amount_inr is null or p_amount_inr<=0 then perform public.fn_raise('INVALID_AMOUNT','Enter the amount received.'); end if;
  select status into v_status from public.students where id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  if v_status<>'active' then perform public.fn_raise('STUDENT_INACTIVE','Student is not active.'); end if;
  select * into v_fee from public.student_fees where student_id=p_student and code='ADMISSION_FEE' and retired_at is null for update;
  if not found then perform public.fn_raise('NOT_FOUND','Admission Fee not found.'); end if;
  if v_fee.status in ('paid','waived') then perform public.fn_raise('FEE_SETTLED','The Admission Fee is already settled.'); end if;
  select coalesce(sum(amount),0) into v_pending from public.payment_transactions where student_fee_id=v_fee.id and status='pending_verification';
  select revised_amount into v_revised from public.student_fee_overrides where student_id=p_student and fee_category='admission_fee';
  v_original := coalesce(v_revised,v_fee.original_amount,v_fee.amount);
  v_discount := round(coalesce(p_discount_inr,0),2);
  if (v_fee.payment_type,v_fee.discount_inr) is distinct from (p_payment_type,v_discount) then
    if v_fee.amount_paid>0 or v_pending>0 then
      perform public.fn_raise('TERMS_LOCKED','Payment type and discount are fixed once a payment is recorded.'); end if;
    if v_revised is not null and v_discount>0 then
      perform public.fn_raise('FEE_REVISED','This student''s Admission Fee has been revised; edit the applicable fee instead of applying a discount.'); end if;
    if v_discount is distinct from v_fee.discount_inr and not public.can_manage_payments() then
      perform public.fn_raise('FORBIDDEN','Only payment managers can apply a discount.'); end if;
    if v_discount<0 or v_discount>=v_original then perform public.fn_raise('INVALID_AMOUNT','Discount must be less than the Admission Fee.'); end if;
    update public.student_fees set payment_type=p_payment_type,original_amount=coalesce(v_fee.original_amount,v_fee.amount),
      discount_inr=v_discount,amount=v_original-v_discount
    where id=v_fee.id returning * into v_fee;
    perform public.fn_log_activity(p_student,'fee.terms_updated','student_fee',v_fee.id,
      jsonb_build_object('name',v_fee.name,'payment_type',p_payment_type,'discount_inr',v_discount,'amount',v_fee.amount,'currency',v_fee.currency));
  end if;
  v_remaining := v_fee.amount-v_fee.amount_paid-v_pending;
  if p_payment_type='full' and round(p_amount_inr,2)<>v_remaining then
    perform public.fn_raise('INVALID_AMOUNT',format('Full Payment must equal the remaining payable (INR %s).',v_remaining)); end if;
  return public.log_student_payment(p_student,'admission_fee',p_method,p_paid_at,null,p_amount_inr,null,'INR',
    p_reference,p_remarks,null,null,true);
end $$;

-- ---------------------------------------------------------------- 6. Invoices quote the applicable fee
create or replace function public.fn_issue_admission_invoice(p_student uuid,p_payment uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare v_fee public.student_fees; v_code text; v_received numeric; v_remaining numeric; v_version int; v_id uuid; v_notice text;
  v_revised boolean;
begin
  select * into v_fee from public.student_fees where student_id=p_student and code='ADMISSION_FEE' and retired_at is null;
  if not found then return null; end if;
  v_revised := exists(select from public.student_fee_overrides where student_id=p_student and fee_category='admission_fee');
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
    case when v_revised then v_fee.amount else coalesce(v_fee.original_amount,v_fee.amount) end,
    case when v_revised then 0 else v_fee.discount_inr end,
    v_received,v_remaining,v_notice,(select id from public.profiles where id=auth.uid()))
  returning id into v_id;
  perform public.fn_log_activity(p_student,'invoice.issued','payment_invoice',v_id,
    jsonb_build_object('version',v_version,'remaining_inr',v_remaining));
  return v_id;
end $$;

-- ---------------------------------------------------------------- 7. Student read model (same as 025 + fee balances / revisions)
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

-- ---------------------------------------------------------------- 8. Privileges + RLS (026: signed in = full access; writes via RPC only)
alter table public.student_fee_overrides enable row level security;
alter table public.student_fee_override_audit enable row level security;
drop policy if exists student_fee_overrides_select on public.student_fee_overrides;
create policy student_fee_overrides_select on public.student_fee_overrides for select to authenticated
  using ((select public.is_staff()));
drop policy if exists student_fee_override_audit_select on public.student_fee_override_audit;
create policy student_fee_override_audit_select on public.student_fee_override_audit for select to authenticated
  using ((select public.is_staff()));
revoke all on public.student_fee_overrides, public.student_fee_override_audit, public.v_student_fee_balances from public, anon;
revoke insert, update, delete, truncate on public.student_fee_overrides, public.student_fee_override_audit, public.v_student_fee_balances from authenticated;
grant select on public.student_fee_overrides, public.student_fee_override_audit, public.v_student_fee_balances to authenticated;

revoke all on function public.fn_student_fee_override_guard() from public, anon, authenticated;
revoke all on function public.fn_issue_admission_invoice(uuid,uuid) from public, anon, authenticated;
revoke all on function public.set_student_fee_amount(uuid,text,numeric,text),
  public.set_admission_fee_terms(uuid,text,numeric,text),
  public.record_admission_payment(uuid,text,numeric,numeric,timestamptz,public.payment_method,text,text) from public, anon;
grant execute on function public.set_student_fee_amount(uuid,text,numeric,text),
  public.set_admission_fee_terms(uuid,text,numeric,text),
  public.record_admission_payment(uuid,text,numeric,numeric,timestamptz,public.payment_method,text,text) to authenticated;

commit;
