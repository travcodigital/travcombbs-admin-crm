begin;

-- One RLS-scoped snapshot for the ledger, chart, and fee balances.
create function public.get_finance_dashboard()
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  result jsonb;
begin
  if not public.is_staff() then
    raise exception 'Active staff account required.' using errcode = 'P0001', hint = 'FORBIDDEN';
  end if;

  with transactions as materialized (
    select t.id, t.student_id, t.student_fee_id, t.amount, t.currency, t.payment_method,
      t.reference_number, t.paid_on, t.receipt_path, t.notes, t.status, t.logged_at, t.verified_at,
      t.rejection_reason, coalesce(logger.full_name, logger.email) as logged_by_name,
      coalesce(reviewer.full_name, reviewer.email) as verified_by_name
    from public.payment_transactions t
    left join public.profiles logger on logger.id = t.logged_by
    left join public.profiles reviewer on reviewer.id = t.verified_by
  ), in_flight as (
    select student_fee_id, sum(amount) as pending
    from transactions where status = 'pending_verification'
    group by student_fee_id
  ), fees as (
    select f.id, f.student_id, f.code, f.name, f.sequence, f.amount, f.amount_paid,
      f.currency, f.is_gate, f.status, coalesce(p.pending, 0) as pending,
      s.status = 'active' and f.status in ('due', 'partially_paid') and f.amount > f.amount_paid as due_now,
      case when f.status = 'waived' then 0 else greatest(f.amount - f.amount_paid, 0) end as balance
    from public.student_fees f join public.students s on s.id = f.student_id
    left join in_flight p on p.student_fee_id = f.id
  ), students as (
    select s.id, s.full_name, s.student_code, s.passport_number, s.phone, s.status,
      s.current_stage_number, s.gate0_cleared_at, u.id as university_id, u.name as university_name,
      u.short_name as university_short_name, c.id as country_id, c.name as country_name
    from public.students s join public.universities u on u.id = s.university_id
    join public.countries c on c.id = u.country_id
  ), refunds as (
    select student_id, refund_amount as amount, currency, refund_date, reason
    from public.student_refunds where is_active
  )
  select jsonb_build_object(
    'generated_at', now(),
    'students', coalesce((select jsonb_agg(to_jsonb(s) order by s.full_name, s.id) from students s), '[]'),
    'transactions', coalesce((select jsonb_agg(to_jsonb(t) order by t.paid_on desc, t.logged_at desc, t.id) from transactions t), '[]'),
    'fees', coalesce((select jsonb_agg(to_jsonb(f) order by f.student_id, f.sequence) from fees f), '[]'),
    'refunds', coalesce((select jsonb_agg(to_jsonb(r) order by r.refund_date desc, r.student_id) from refunds r), '[]')
  ) into result;
  return result;
end $$;

revoke all on function public.get_finance_dashboard() from public, anon, authenticated;
grant execute on function public.get_finance_dashboard() to authenticated;

commit;
