-- 017 · Payments workspace: auto-verified entry, atomic Admission Fee recording, proof-driven receipts.
-- Idempotent and data-preserving (functions + one trigger only). Changes:
--   * Payments saved from the Student Payments tab are confirmed immediately by any active staff
--     member (p_auto_confirm). Every confirmation still runs the Finance confirmation path and is
--     written to payment_audit_logs. verify_payment_transaction (Finance queue) stays manager-only.
--   * record_admission_payment: terms (Full | Upfront, discount) + confirmed payment in one
--     transaction, so each saved Admission Fee payment issues exactly one invoice version.
--     Discounts still need a payment manager; terms freeze once money is received.
--   * Any file linked to a payment (receipt, Swift receipt, payment proof, TT copy) completes the
--     category's receipt task, so Stages syncs from Payments.
--   * Admission dues can be marked cleared by any active staff member once the balance is zero.
begin;

-- ---------------------------------------------------------------- 1. Shared confirmation path
create or replace function public.fn_confirm_payment(p_transaction_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_txn public.payment_transactions; v_fee public.student_fees; v_new_paid numeric; v_new_status public.fee_status;
begin
  select * into v_txn from public.payment_transactions where id=p_transaction_id;
  if not found then perform public.fn_raise('NOT_FOUND','Transaction not found.'); end if;
  perform 1 from public.students where id=v_txn.student_id for update;
  select * into v_txn from public.payment_transactions where id=p_transaction_id for update;
  select * into v_fee from public.student_fees where id=v_txn.student_fee_id for update;
  if v_txn.status<>'pending_verification' then
    perform public.fn_raise('INVALID_STATE',format('Transaction is already %s.',replace(v_txn.status::text,'_',' '))); end if;
  if v_fee.status='locked' then perform public.fn_raise('FEE_LOCKED',format('%s is locked; cannot verify payment against it.',v_fee.name)); end if;
  if v_fee.status in ('paid','waived') then perform public.fn_raise('FEE_SETTLED',format('%s is already settled.',v_fee.name)); end if;
  v_new_paid := v_fee.amount_paid+v_txn.amount;
  if v_new_paid>v_fee.amount then
    perform public.fn_raise('OVERPAYMENT',format('Verifying would exceed the fee total (%s %s).',v_fee.currency,v_fee.amount)); end if;
  v_new_status := case when v_new_paid>=v_fee.amount then 'paid' else 'partially_paid' end;
  update public.payment_transactions set status='verified',verified_by=auth.uid(),verified_at=now() where id=v_txn.id;
  update public.student_fees set amount_paid=v_new_paid,status=v_new_status,
    paid_at=case when v_new_status='paid' then now() else null end where id=v_fee.id;
  perform public.fn_log_activity(v_txn.student_id,'payment.verified','payment_transaction',v_txn.id,
    jsonb_build_object('fee_code',v_fee.code,'amount',v_txn.amount,'currency',v_txn.currency,'fee_amount_paid',v_new_paid,'fee_status',v_new_status));
  if v_new_status='paid' then
    perform public.fn_log_activity(v_txn.student_id,'fee.paid','student_fee',v_fee.id,
      jsonb_build_object('code',v_fee.code,'name',v_fee.name,'amount',v_fee.amount,'currency',v_fee.currency));
  end if;
  perform public.fn_sync_student_workflow(v_txn.student_id);
  return public.get_student_gatekeeper_summary(v_txn.student_id);
end $$;

-- Finance queue: unchanged behaviour (payment managers only); confirmation delegates to the shared path.
create or replace function public.verify_payment_transaction(
  p_transaction_id uuid, p_decision text, p_reason text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_txn public.payment_transactions; v_fee public.student_fees; v_reason text := nullif(trim(p_reason), '');
begin
  if not public.can_manage_payments() then
    perform public.fn_raise('FORBIDDEN', 'Only Super Admin or Accounts/Finance can confirm or reject payments.');
  end if;
  if p_decision not in ('verified', 'rejected') then
    perform public.fn_raise('INVALID_DECISION', 'Decision must be verified or rejected.');
  end if;
  if p_decision = 'verified' then return public.fn_confirm_payment(p_transaction_id); end if;
  select * into v_txn from public.payment_transactions where id = p_transaction_id;
  if not found then perform public.fn_raise('NOT_FOUND', 'Transaction not found.'); end if;
  perform 1 from public.students where id = v_txn.student_id for update;
  select * into v_txn from public.payment_transactions where id = p_transaction_id for update;
  select * into v_fee from public.student_fees where id = v_txn.student_fee_id;
  if v_txn.status <> 'pending_verification' then
    perform public.fn_raise('INVALID_STATE', format('Transaction is already %s.', replace(v_txn.status::text, '_', ' ')));
  end if;
  if v_reason is null or length(v_reason) < 5 then
    perform public.fn_raise('REASON_REQUIRED', 'A rejection reason (min 5 characters) is required.');
  end if;
  update public.payment_transactions
     set status = 'rejected', verified_by = auth.uid(), verified_at = now(), rejection_reason = v_reason
   where id = v_txn.id;
  perform public.fn_log_activity(v_txn.student_id, 'payment.rejected', 'payment_transaction', v_txn.id,
    jsonb_build_object('fee_code', v_fee.code, 'amount', v_txn.amount, 'currency', v_txn.currency, 'reason', v_reason));
  return public.get_student_gatekeeper_summary(v_txn.student_id);
end $$;

-- ---------------------------------------------------------------- 2. Logging with auto-confirm for all active staff
create or replace function public.log_student_payment(p_student uuid,p_category text,p_method public.payment_method,
  p_paid_at timestamptz,p_amount_usd numeric default null,p_amount_inr numeric default null,p_exchange_rate numeric default null,
  p_paid_currency text default null,p_reference text default null,p_remarks text default null,
  p_payment_channel text default null,p_payment_mode text default null,p_auto_confirm boolean default false)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_status public.student_status; cat public.payment_categories; fee public.student_fees; amt record; v_pending numeric; v_id uuid;
  v_mode text:=nullif(trim(p_payment_mode),'');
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
  if coalesce(p_auto_confirm,false) then perform public.fn_confirm_payment(v_id); end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------- 3. Admission Fee: terms + confirmed payment, atomically
create or replace function public.record_admission_payment(p_student uuid,p_payment_type text,p_discount_inr numeric,
  p_amount_inr numeric,p_paid_at timestamptz,p_method public.payment_method,p_reference text default null,p_remarks text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_status public.student_status; v_fee public.student_fees; v_pending numeric; v_original numeric; v_discount numeric; v_remaining numeric;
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
  v_original := coalesce(v_fee.original_amount,v_fee.amount);
  v_discount := round(coalesce(p_discount_inr,0),2);
  if (v_fee.payment_type,v_fee.discount_inr) is distinct from (p_payment_type,v_discount) then
    if v_fee.amount_paid>0 or v_pending>0 then
      perform public.fn_raise('TERMS_LOCKED','Payment type and discount are fixed once a payment is recorded.'); end if;
    if v_discount is distinct from v_fee.discount_inr and not public.can_manage_payments() then
      perform public.fn_raise('FORBIDDEN','Only payment managers can apply a discount.'); end if;
    if v_discount<0 or v_discount>=v_original then perform public.fn_raise('INVALID_AMOUNT','Discount must be less than the Admission Fee.'); end if;
    update public.student_fees set payment_type=p_payment_type,original_amount=v_original,discount_inr=v_discount,amount=v_original-v_discount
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

-- ---------------------------------------------------------------- 4. Any linked payment file completes the receipt task
create or replace function public.fn_payment_file_completes_task() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.payment_id is not null and new.is_current and new.file_kind='original' then
    update public.student_dms_items set status='completed'
    where id=new.dms_item_id and status not in ('completed','not_applicable') and not is_folder;
  end if;
  return null;
end $$;
drop trigger if exists trg_payment_file_completes_task on public.student_dms_files;
create trigger trg_payment_file_completes_task after insert on public.student_dms_files
  for each row execute function public.fn_payment_file_completes_task();
-- Existing payment files (e.g. a TT copy uploaded before a receipt) complete their task.
update public.student_dms_items i set status='completed'
where i.status not in ('completed','not_applicable') and not i.is_folder and i.payment_category is not null
  and exists(select from public.student_dms_files f where f.dms_item_id=i.id and f.payment_id is not null and f.is_current and f.file_kind='original');

-- ---------------------------------------------------------------- 5. Dues clearance: any active staff once the balance is zero
create or replace function public.mark_admission_dues_cleared(p_student uuid,p_note text default null) returns timestamptz
language plpgsql security definer set search_path='' as $$
declare v_fee public.student_fees; v_remaining numeric; v_at timestamptz:=now();
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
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

-- ---------------------------------------------------------------- 6. Privileges
revoke all on function public.fn_confirm_payment(uuid), public.fn_payment_file_completes_task() from public, anon, authenticated;
revoke all on function public.record_admission_payment(uuid,text,numeric,numeric,timestamptz,public.payment_method,text,text) from public, anon;
grant execute on function public.record_admission_payment(uuid,text,numeric,numeric,timestamptz,public.payment_method,text,text) to authenticated;

commit;
