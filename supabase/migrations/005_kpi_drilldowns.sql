-- Return dashboard KPI membership and counts in the same statement.
begin;

create or replace function public.get_operations_dashboard()
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_result jsonb;
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Not authorised.');
  end if;

  with paid_first as materialized (
    select distinct on (student_id) student_id, amount_paid, currency, paid_at
    from public.student_fees where code = 'INSTALLMENT_1' and status = 'paid'
    order by student_id, paid_at desc nulls last, id
  ),
  roster as materialized (
    select st.id, st.full_name, st.student_code, st.status, st.passport_number, st.phone,
      st.current_stage_number, st.gate0_cleared_at, u.name as university_name, u.short_name as university_short_name,
      st.current_stage_number >= 5 or exists (
        select from public.student_steps x where x.student_id = st.id and x.code = 'VISA_APPROVED' and x.status = 'completed'
      ) as visa_received,
      f.student_id is not null as paid_first, f.amount_paid, f.currency as installment_currency, f.paid_at,
      r.refund_amount, r.currency as refund_currency, r.refund_date, r.reason as refund_reason
    from public.students st
    join public.universities u on u.id = st.university_id
    left join paid_first f on f.student_id = st.id
    left join public.student_refunds r on r.student_id = st.id and r.is_active
  ),
  s as materialized (
    select * from public.v_student_overview where status::text <> 'refunded'
  ),
  d as materialized (
    select d.id, d.student_id, d.code, d.name, d.kind, d.tags, d.status, d.stage_number, d.current_version,
           d.file_name, d.storage_path, d.mime_type, d.unlocked_at, d.uploaded_at, d.reviewed_at,
           d.rejection_reason, d.request_note, d.due_date, d.created_at, d.updated_at
      from public.student_documents d
     where d.student_id in (select id from s)
  ),
  i as materialized (
    select iv.id, iv.student_id, iv.kind, iv.scheduled_at, iv.duration_minutes, iv.mode, iv.location, iv.notes,
           iv.status, iv.outcome_note, iv.created_at
      from public.student_interviews iv
     where iv.student_id in (select id from s)
       and (iv.status = 'scheduled' or iv.scheduled_at >= now() - interval '60 days')
  ),
  p as materialized (
    select t.id, t.student_id, t.student_fee_id, t.amount, t.currency, t.payment_method, t.reference_number,
           t.paid_on, t.receipt_path, t.notes, t.logged_at, t.logged_by, lp.full_name as logged_by_name,
           f.code as fee_code, f.name as fee_name, f.amount as fee_amount, f.amount_paid as fee_amount_paid,
           f.is_gate as fee_is_gate
      from public.payment_transactions t
      join public.student_fees f on f.id = t.student_fee_id
      left join public.profiles lp on lp.id = t.logged_by
     where t.status = 'pending_verification' and t.student_id in (select id from s)
  )
  select jsonb_build_object(
    'generated_at', now(),
    'kpis', jsonb_build_object(
      'students_added', (select count(*) from roster),
      'refunded', (select count(*) from roster where status = 'refunded'),
      'paid_first', (select count(*) from roster where paid_first),
      'first_due', (select count(*) from public.student_fees where code='INSTALLMENT_1' and status in ('due','partially_paid') and student_id in (select id from s)),
      'visa_received', (select count(*) from roster where visa_received),
      'stage_four', (select count(*) from s where current_stage_number=4 and status='active'),
      'refund_totals', coalesce((select jsonb_object_agg(currency,total) from
        (select currency,sum(refund_amount) total from public.student_refunds where is_active group by currency) totals),'{}'::jsonb),
      'interviews_scheduled', (select count(*) from i where i.status = 'scheduled'),
      'docs_upload_pending',  (select count(*) from d where d.status = 'pending_upload'),
      'docs_in_review',       (select count(*) from d where d.status in ('uploaded', 'in_review')),
      'docs_rejected',        (select count(*) from d where d.status = 'rejected'),
      'docs_completed',       (select count(*) from d where d.status = 'approved')
    ),
    'kpi_roster', coalesce((select jsonb_agg(to_jsonb(roster) order by full_name, id) from roster), '[]'::jsonb),
    'students',   coalesce((select jsonb_agg(to_jsonb(s) order by s.created_at desc) from s), '[]'::jsonb),
    -- Actionable documents only (locked/approved are counted in kpis, not listed).
    'documents',  coalesce((select jsonb_agg(to_jsonb(d) order by d.updated_at desc) from d
                             where d.status in ('pending_upload', 'uploaded', 'in_review', 'rejected')), '[]'::jsonb),
    'interviews', coalesce((select jsonb_agg(to_jsonb(i) order by i.scheduled_at) from i), '[]'::jsonb),
    'pending_payments', coalesce((select jsonb_agg(to_jsonb(p) order by p.logged_at) from p), '[]'::jsonb)
  ) into v_result;

  return v_result;
end $$;

-- Include passport search in the register snapshot used by its KPI drawers.
create or replace function public.get_current_refunds() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(r) || jsonb_build_object('passport_number', s.passport_number)
    order by r.refund_date desc, r.created_at desc, r.id), '[]'::jsonb)
  from public.v_current_refunds r join public.students s on s.id = r.student_id
$$;

commit;
