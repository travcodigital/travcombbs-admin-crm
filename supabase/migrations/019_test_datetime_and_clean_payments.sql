-- 019 · Test Schedule date & time, and payments that are verified on save.
-- Idempotent and data-preserving (one nullable column, function replacements only). Changes:
--   * students.test_schedule_at (timestamptz, shown in IST). set_test_schedule_status now takes an
--     optional date & time and saves it together with the status in one transaction. Both changes are
--     logged to Activity (`student.test_schedule_updated` with from/to and at_from/at_to).
--   * log_student_payment defaults p_auto_confirm to TRUE, so every payment saved from the Student
--     Payments tab is confirmed (verified) immediately through fn_confirm_payment — fully audited.
--     The Finance queue (verify_payment_transaction) is unchanged. Existing rows are not modified.
begin;

-- ---------------------------------------------------------------- 1. Test Schedule date & time
alter table public.students add column if not exists test_schedule_at timestamptz;
comment on column public.students.test_schedule_at is
  '019: scheduled test date & time (displayed in Asia/Kolkata). Written only by set_test_schedule_status.';

-- The 2-argument version is replaced by one with an optional date & time (positional 2-arg calls still work).
drop function if exists public.set_test_schedule_status(uuid,text);

create or replace function public.set_test_schedule_status(p_student uuid,p_status text,p_at timestamptz default null)
returns text language plpgsql security definer set search_path='' as $$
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
  if v_student.test_schedule_status=p_status and v_student.test_schedule_at is not distinct from p_at then return p_status; end if;
  v_item_status := case p_status when 'passed' then 'completed' when 'rescheduled' then 'in_progress' else 'pending' end;
  update public.students set test_schedule_status=p_status,test_schedule_at=p_at,
    test_schedule_updated_at=now(),test_schedule_updated_by=auth.uid()
  where id=p_student;
  update public.student_dms_items set status=v_item_status
  where student_id=p_student and special_kind='test_schedule' and not is_archived and status<>v_item_status;
  perform public.fn_log_activity(p_student,'student.test_schedule_updated','student',p_student,
    jsonb_build_object('from',v_student.test_schedule_status,'to',p_status,
      'at_from',v_student.test_schedule_at,'at_to',p_at));
  return p_status;
end $$;

revoke all on function public.set_test_schedule_status(uuid,text,timestamptz) from public, anon;
grant execute on function public.set_test_schedule_status(uuid,text,timestamptz) to authenticated;

-- ---------------------------------------------------------------- 2. Saved = verified
-- Same body as 017; only the p_auto_confirm default changes (false → true).
create or replace function public.log_student_payment(p_student uuid,p_category text,p_method public.payment_method,
  p_paid_at timestamptz,p_amount_usd numeric default null,p_amount_inr numeric default null,p_exchange_rate numeric default null,
  p_paid_currency text default null,p_reference text default null,p_remarks text default null,
  p_payment_channel text default null,p_payment_mode text default null,p_auto_confirm boolean default true)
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
      'channel',p_payment_channel,'mode',v_mode,'auto_confirm',coalesce(p_auto_confirm,true)));
  if coalesce(p_auto_confirm,true) then perform public.fn_confirm_payment(v_id); end if;
  return v_id;
end $$;

commit;
