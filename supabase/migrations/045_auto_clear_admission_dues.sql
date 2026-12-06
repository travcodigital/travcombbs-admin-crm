-- 045 · Admission Fee dues clear automatically (no more manual "Mark Dues Cleared").
-- Idempotent. Payments and balances are never touched; only the dues-cleared stamp follows the real balance.
--
--   A. BEFORE UPDATE trigger on student_fees (ADMISSION_FEE only): when the fee becomes settled — status paid / waived,
--      or verified amount_paid >= amount — and dues are not yet cleared, stamp admission_dues_cleared_at / _by and log
--      `fee.dues_cleared` (note "Settled automatically"). If a later change reopens a balance (payment edited /
--      deleted), the stamp is removed so Stage 06 holds again and the fee can be revised. The Stage 06 hold
--      (student_stage_progress.admission_hold) is unchanged: it still reads the real balance + this stamp.
--   B. Backfill: Admission Fees that are already settled but were never marked cleared are stamped now
--      (actor null, activity logged), so no student is left on a hold that has no UI to release it.
--   C. mark_admission_dues_cleared stays (API compatibility) but is no longer called by the app.
begin;

-- ---------------------------------------------------------------- A. Auto-clear trigger
create or replace function public.fn_auto_clear_admission_dues() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_settled boolean;
begin
  if new.code<>'ADMISSION_FEE' or new.retired_at is not null then return new; end if;
  v_settled := new.status in ('paid','waived') or (new.amount>0 and new.amount_paid>=new.amount);
  if v_settled and new.admission_dues_cleared_at is null then
    new.admission_dues_cleared_at := now();
    new.admission_dues_cleared_by := auth.uid();
    perform public.fn_log_activity(new.student_id,'fee.dues_cleared','student_fee',new.id,
      jsonb_build_object('name',new.name,'note','Settled automatically'));
  elsif not v_settled and new.admission_dues_cleared_at is not null then
    new.admission_dues_cleared_at := null;
    new.admission_dues_cleared_by := null;
  end if;
  return new;
end $$;
revoke all on function public.fn_auto_clear_admission_dues() from public, anon, authenticated;

drop trigger if exists trg_student_fees_auto_clear_dues on public.student_fees;
create trigger trg_student_fees_auto_clear_dues before update of amount, amount_paid, status on public.student_fees
  for each row execute function public.fn_auto_clear_admission_dues();

-- ---------------------------------------------------------------- B. Backfill settled fees
with settled as (
  update public.student_fees set admission_dues_cleared_at=now(), admission_dues_cleared_by=null
   where code='ADMISSION_FEE' and retired_at is null and admission_dues_cleared_at is null
     and (status in ('paid','waived') or (amount>0 and amount_paid>=amount))
  returning id, student_id, name
)
insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
select student_id, null, null, 'fee.dues_cleared', 'student_fee', id, jsonb_build_object('name',name,'note','Settled automatically')
  from settled;

commit;
