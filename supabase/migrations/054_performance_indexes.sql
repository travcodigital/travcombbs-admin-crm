-- 054: read performance + a trustworthy Students roster read. Apply after 053. Idempotent. No data is changed and no
-- permission is widened or narrowed.
--
--  A. RLS: the 001 / 002 / 016 SELECT policies called can_access_student(student_id) once PER ROW, and each call re-read
--     students, profiles and the MFA state. Since 004 that function is only `is_staff() and the student exists`; every
--     table below has student_id NOT NULL REFERENCES students (…), so the second half is always true and the policies
--     are exactly `is_staff()`. Written as (select public.is_staff()) Postgres evaluates it once per statement (the
--     form every later migration already uses). can_access_student() itself is unchanged (RPCs and Storage use it).
--  B. Indexes for the lookups the read models make by checklist item.
--  C. get_student_roster(): the Students page in ONE statement (was 3 round-trip waves and one get_student_dms call per
--     student). It RAISES when the caller is not an active CRM user, so an empty list always means "there are no
--     students" and never "RLS hid them". Progress comes from get_student_dms itself, never recomputed.
begin;

-- ---------------------------------------------------------------- A. Once-per-statement RLS
do $$
declare t text;
begin
  foreach t in array array['student_stages','student_steps','student_fees','student_documents','student_document_versions',
                           'payment_transactions','student_interviews','payment_invoices'] loop
    execute format('alter policy %1$s_select on public.%1$I using ((select public.is_staff()))', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- B. Indexes
-- student_dms_steps / v_student_document_links count the current files of one item; the only index led with student_id.
create index if not exists student_dms_files_item_idx on public.student_dms_files (dms_item_id) where is_current;

-- ---------------------------------------------------------------- C. Students roster
create or replace function public.get_student_roster(p_limit int default 100, p_offset int default 0) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception using errcode = 'P0001', message = 'Sign in to continue.', hint = 'UNAUTHENTICATED';
  end if;
  if not public.fn_is_active_crm_user() then
    raise exception using errcode = 'P0001', message = 'Your CRM access could not be confirmed.', hint = 'ACCESS_NOT_CONFIRMED';
  end if;
  return (
    with page as materialized (
      select s.id, s.created_at,
        jsonb_build_object('id', s.id, 'neet_qualification', s.neet_qualification, 'is_minor_override', s.is_minor_override,
          'passport_status', s.passport_status, 'aadhaar_number', s.aadhaar_number,
          'test_schedule_status', s.test_schedule_status, 'test_schedule_at', s.test_schedule_at) as student
      from public.students s where s.status <> 'refunded'
      order by s.created_at desc, s.id
      limit least(greatest(coalesce(p_limit, 100), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
    )
    select jsonb_build_object(
      'total', (select count(*) from public.students s where s.status <> 'refunded'),
      'rows', coalesce(jsonb_agg(jsonb_build_object(
          'overview', to_jsonb(o),
          'student', p.student,
          'fees', (select coalesce(jsonb_agg(f), '[]') from public.student_fees f where f.student_id = p.id and f.retired_at is null),
          -- Only what the roster reads; numbered-step layouts never read the raw checklist items.
          'dms', jsonb_build_object('layout', d.v -> 'layout', 'stages', d.v -> 'stages', 'steps', d.v -> 'steps', 'progress', d.v -> 'progress',
            'items', case when coalesce(d.v ->> 'layout', 'legacy') = 'legacy' then d.v -> 'items' else '[]'::jsonb end,
            'payment_categories', d.v -> 'payment_categories', 'payment_layout', d.v -> 'payment_layout',
            'admission', d.v -> 'admission', 'payments', d.v -> 'payments')
        ) order by p.created_at desc, p.id), '[]'))
    from page p
    join public.v_student_overview o on o.id = p.id
    cross join lateral (select public.get_student_dms(p.id) as v offset 0) d
  );
end $$;
revoke all on function public.get_student_roster(int, int) from public, anon;
grant execute on function public.get_student_roster(int, int) to authenticated;

commit;
