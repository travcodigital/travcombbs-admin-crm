-- =============================================================================
-- Travco Ops Portal — 002_operations_dashboard.sql  (Phase 2)
--
--  * Student profile fields: course, academic_year, city, state (+ university default course)
--  * Workflow step "milestones" (data-driven, e.g. EQE) snapshotted onto student_steps
--  * student_interviews (interview / grammar test scheduling) + RPCs
--  * v_student_overview v2 (stage, gate, docs, fees, EQE aggregates per student)
--  * get_operations_dashboard(): ONE statement that feeds every KPI, chart and queue
--    on the dashboard, so numbers can never disagree. SECURITY INVOKER => caller's RLS.
--
-- Apply after 001_initial_schema.sql. Forward-only.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Profile fields
-- -----------------------------------------------------------------------------
alter table public.universities add column default_course text not null default 'MBBS';

alter table public.students
  add column course        text,
  add column academic_year text check (academic_year is null or academic_year ~ '^[0-9]{4}-[0-9]{2,4}$'),
  add column city          text,
  add column state         text;

create index students_academic_year_idx on public.students (academic_year);
create index students_intake_idx on public.students (intake);

grant update (course, academic_year, city, state) on public.students to authenticated;

-- Default course from the university (separate trigger keeps 001's function untouched).
create or replace function public.fn_students_default_course()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if nullif(trim(new.course), '') is null then
    select u.default_course into new.course from public.universities u where u.id = new.university_id;
  else
    new.course := trim(new.course);
  end if;
  return new;
end $$;

create trigger trg_students_default_course before insert on public.students
  for each row execute function public.fn_students_default_course();

-- -----------------------------------------------------------------------------
-- 2. Step milestones (template-driven tags such as EQE)
-- -----------------------------------------------------------------------------
alter table public.workflow_step_templates
  add column milestone text check (milestone is null or milestone ~ '^[A-Z0-9_]+$');
alter table public.student_steps add column milestone text;
create index student_steps_milestone_idx on public.student_steps (milestone, status) where milestone is not null;

-- Snapshot the milestone onto every new student step (copy at insert; never live-linked).
create or replace function public.fn_student_steps_snapshot_milestone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.milestone is null and new.step_template_id is not null then
    select t.milestone into new.milestone from public.workflow_step_templates t where t.id = new.step_template_id;
  end if;
  return new;
end $$;

create trigger trg_student_steps_milestone before insert on public.student_steps
  for each row execute function public.fn_student_steps_snapshot_milestone();

update public.workflow_step_templates set milestone = 'EQE' where code = 'EQE_ELIGIBLE';
update public.student_steps set milestone = 'EQE' where code = 'EQE_ELIGIBLE' and milestone is null;

-- -----------------------------------------------------------------------------
-- 3. Interviews & grammar tests
-- -----------------------------------------------------------------------------
create type public.interview_kind   as enum ('interview', 'grammar_test');
create type public.interview_status as enum ('scheduled', 'completed', 'no_show', 'cancelled');
create type public.interview_mode   as enum ('online', 'in_person', 'phone');

create table public.student_interviews (
  id               uuid primary key default gen_random_uuid(),
  student_id       uuid not null references public.students(id) on delete cascade,
  kind             public.interview_kind not null,
  scheduled_at     timestamptz not null,
  duration_minutes int not null default 30 check (duration_minutes between 5 and 480),
  mode             public.interview_mode not null default 'online',
  location         text,                      -- meeting link / venue
  notes            text,
  status           public.interview_status not null default 'scheduled',
  outcome_note     text,
  created_by       uuid references public.profiles(id) on delete set null,
  updated_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index student_interviews_schedule_idx on public.student_interviews (scheduled_at) where status = 'scheduled';
create index student_interviews_student_idx on public.student_interviews (student_id, scheduled_at desc);
-- One open slot per student per kind.
create unique index student_interviews_one_open_idx on public.student_interviews (student_id, kind) where status = 'scheduled';

create trigger trg_student_interviews_updated_at before update on public.student_interviews
  for each row execute function public.fn_set_updated_at();

alter table public.student_interviews enable row level security;
revoke all on public.student_interviews from anon;
revoke insert, update, delete, truncate on public.student_interviews from authenticated;
create policy student_interviews_select on public.student_interviews for select to authenticated
  using (public.can_access_student(student_id));

create or replace function public.schedule_student_interview(
  p_student_id uuid, p_kind public.interview_kind, p_scheduled_at timestamptz,
  p_duration_minutes int default 30, p_mode public.interview_mode default 'online',
  p_location text default null, p_notes text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_student public.students;
  v_id      uuid;
begin
  if not public.has_any_role(array['super_admin', 'processing_manager', 'processing_executive']::public.app_role[]) then
    perform public.fn_raise('FORBIDDEN', 'Your role cannot schedule interviews.');
  end if;
  if not public.can_access_student(p_student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;
  select * into v_student from public.students where id = p_student_id for update;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Student not found.');
  end if;
  if v_student.status <> 'active' then
    perform public.fn_raise('STUDENT_INACTIVE', 'Student is not active.');
  end if;
  if v_student.gate0_cleared_at is null then
    perform public.fn_raise('GATE0_LOCKED', 'Admission Fee must be verified paid before scheduling.');
  end if;
  if p_scheduled_at is null or p_scheduled_at < now() - interval '1 hour' then
    perform public.fn_raise('INVALID_DATE', 'Schedule time must be in the future.');
  end if;
  if exists (select 1 from public.student_interviews
              where student_id = p_student_id and kind = p_kind and status = 'scheduled') then
    perform public.fn_raise('ALREADY_SCHEDULED',
      format('This student already has a scheduled %s. Complete or cancel it first.', replace(p_kind::text, '_', ' ')));
  end if;

  insert into public.student_interviews (student_id, kind, scheduled_at, duration_minutes, mode, location, notes, created_by, updated_by)
  values (p_student_id, p_kind, p_scheduled_at, coalesce(p_duration_minutes, 30), coalesce(p_mode, 'online'),
          nullif(trim(p_location), ''), nullif(trim(p_notes), ''), auth.uid(), auth.uid())
  returning id into v_id;

  perform public.fn_log_activity(p_student_id, 'interview.scheduled', 'student_interview', v_id,
    jsonb_build_object('kind', p_kind, 'scheduled_at', p_scheduled_at, 'mode', p_mode));
  return v_id;
end $$;

create or replace function public.update_interview_status(
  p_interview_id uuid, p_status public.interview_status, p_note text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_row public.student_interviews;
begin
  if not public.has_any_role(array['super_admin', 'processing_manager', 'processing_executive']::public.app_role[]) then
    perform public.fn_raise('FORBIDDEN', 'Your role cannot update interviews.');
  end if;
  select * into v_row from public.student_interviews where id = p_interview_id for update;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Interview not found.');
  end if;
  if not public.can_access_student(v_row.student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;
  if v_row.status <> 'scheduled' then
    perform public.fn_raise('INVALID_STATE', format('Interview is already %s.', replace(v_row.status::text, '_', ' ')));
  end if;
  if p_status = 'scheduled' then
    perform public.fn_raise('INVALID_STATE', 'Choose completed, no_show or cancelled.');
  end if;
  if p_status in ('no_show', 'cancelled') and length(coalesce(trim(p_note), '')) < 3 then
    perform public.fn_raise('NOTE_REQUIRED', 'Add a short note explaining the change.');
  end if;

  update public.student_interviews
     set status = p_status, outcome_note = nullif(trim(p_note), ''), updated_by = auth.uid()
   where id = v_row.id;
  perform public.fn_log_activity(v_row.student_id, 'interview.' || p_status::text, 'student_interview', v_row.id,
    jsonb_build_object('kind', v_row.kind, 'note', nullif(trim(p_note), '')));
end $$;

-- -----------------------------------------------------------------------------
-- 4. v_student_overview v2
-- -----------------------------------------------------------------------------
drop view public.v_student_overview;

create view public.v_student_overview with (security_invoker = true) as
select
  s.id, s.student_code, s.first_name, s.last_name, s.full_name, s.email, s.phone, s.guardian_phone,
  s.passport_number, s.gender, s.date_of_birth, s.nationality, s.city, s.state,
  s.course, s.academic_year, s.intake, s.status, s.current_stage_number, s.gate0_cleared_at, s.completed_at,
  s.assigned_executive_id, ex.full_name as assigned_executive_name, ex.email as assigned_executive_email,
  s.external_partner_id, s.created_by, s.created_at, s.updated_at,
  u.id as university_id, u.code as university_code, u.name as university_name, u.short_name as university_short_name,
  c.name as country_name,
  cs.name as current_stage_name,
  st.total_steps, st.completed_steps, st.next_step_id, st.next_step_name, st.next_step_code,
  st.next_step_stage_number, st.next_step_number, st.next_step_unlocked_at,
  dc.docs_total, dc.docs_locked, dc.docs_pending_upload, dc.docs_awaiting_review, dc.docs_rejected, dc.docs_approved,
  fe.fees_total, fe.fees_paid, fe.fees_due, fe.gate_fee_status,
  case when s.gate0_cleared_at is null then 'gate0_pending'
       when fe.fees_due > 0 then 'partially_paid'
       else 'fully_paid' end as payment_state,
  fe.fee_totals,
  coalesce(eq.eqe_status, 'not_applicable') as eqe_status,
  (select count(*) from public.payment_transactions t
    where t.student_id = s.id and t.status = 'pending_verification')::int as payments_awaiting_verification
from public.students s
join public.universities u on u.id = s.university_id
join public.countries c on c.id = u.country_id
left join public.profiles ex on ex.id = s.assigned_executive_id
left join public.student_stages cs on cs.student_id = s.id and cs.stage_number = s.current_stage_number
left join lateral (
  select
    count(*)::int as total_steps,
    count(*) filter (where x.status in ('completed', 'not_applicable'))::int as completed_steps,
    (array_agg(x.id          order by x.stage_number, x.step_number) filter (where x.status = 'pending'))[1] as next_step_id,
    (array_agg(x.name        order by x.stage_number, x.step_number) filter (where x.status = 'pending'))[1] as next_step_name,
    (array_agg(x.code        order by x.stage_number, x.step_number) filter (where x.status = 'pending'))[1] as next_step_code,
    (array_agg(x.stage_number order by x.stage_number, x.step_number) filter (where x.status = 'pending'))[1] as next_step_stage_number,
    (array_agg(x.step_number order by x.stage_number, x.step_number) filter (where x.status = 'pending'))[1] as next_step_number,
    (array_agg(x.unlocked_at order by x.stage_number, x.step_number) filter (where x.status = 'pending'))[1] as next_step_unlocked_at
  from public.student_steps x where x.student_id = s.id
) st on true
left join lateral (
  select
    count(*)::int as docs_total,
    count(*) filter (where d.status = 'locked')::int as docs_locked,
    count(*) filter (where d.status = 'pending_upload')::int as docs_pending_upload,
    count(*) filter (where d.status in ('uploaded', 'in_review'))::int as docs_awaiting_review,
    count(*) filter (where d.status = 'rejected')::int as docs_rejected,
    count(*) filter (where d.status = 'approved')::int as docs_approved
  from public.student_documents d where d.student_id = s.id
) dc on true
left join lateral (
  select
    count(*)::int as fees_total,
    count(*) filter (where f.status in ('paid', 'waived'))::int as fees_paid,
    count(*) filter (where f.status in ('due', 'partially_paid'))::int as fees_due,
    max(f.status::text) filter (where f.is_gate) as gate_fee_status,
    (select coalesce(jsonb_agg(jsonb_build_object('currency', y.currency, 'total', y.total, 'paid', y.paid)
                               order by y.currency), '[]'::jsonb)
       from (select f2.currency, sum(f2.amount) as total, sum(f2.amount_paid) as paid
               from public.student_fees f2 where f2.student_id = s.id group by f2.currency) y) as fee_totals
  from public.student_fees f where f.student_id = s.id
) fe on true
left join lateral (
  select case
           when bool_or(x.status in ('completed', 'not_applicable')) then 'completed'
           when bool_or(x.status = 'pending') then 'in_progress'
           else 'not_started' end as eqe_status
  from public.student_steps x where x.student_id = s.id and x.milestone = 'EQE'
  having count(*) > 0
) eq on true;

revoke all on public.v_student_overview from anon;
grant select on public.v_student_overview to authenticated;

-- -----------------------------------------------------------------------------
-- 5. The unified dashboard query
-- -----------------------------------------------------------------------------
create or replace function public.get_operations_dashboard()
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_result jsonb;
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Not authorised.');
  end if;

  with s as materialized (
    select * from public.v_student_overview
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
      'students_added',       (select count(*) from s),
      'interviews_scheduled', (select count(*) from i where i.status = 'scheduled'),
      'docs_upload_pending',  (select count(*) from d where d.status = 'pending_upload'),
      'docs_in_review',       (select count(*) from d where d.status in ('uploaded', 'in_review')),
      'docs_rejected',        (select count(*) from d where d.status = 'rejected'),
      'docs_completed',       (select count(*) from d where d.status = 'approved')
    ),
    'students',   coalesce((select jsonb_agg(to_jsonb(s) order by s.created_at desc) from s), '[]'::jsonb),
    -- Actionable documents only (locked/approved are counted in kpis, not listed).
    'documents',  coalesce((select jsonb_agg(to_jsonb(d) order by d.updated_at desc) from d
                             where d.status in ('pending_upload', 'uploaded', 'in_review', 'rejected')), '[]'::jsonb),
    'interviews', coalesce((select jsonb_agg(to_jsonb(i) order by i.scheduled_at) from i), '[]'::jsonb),
    'pending_payments', coalesce((select jsonb_agg(to_jsonb(p) order by p.logged_at) from p), '[]'::jsonb)
  ) into v_result;

  return v_result;
end $$;

-- -----------------------------------------------------------------------------
-- 6. Function privileges (nothing for anon)
-- -----------------------------------------------------------------------------
revoke execute on function
  public.fn_students_default_course(),
  public.fn_student_steps_snapshot_milestone(),
  public.schedule_student_interview(uuid, public.interview_kind, timestamptz, int, public.interview_mode, text, text),
  public.update_interview_status(uuid, public.interview_status, text),
  public.get_operations_dashboard()
from public, anon, authenticated;

grant execute on function
  public.schedule_student_interview(uuid, public.interview_kind, timestamptz, int, public.interview_mode, text, text),
  public.update_interview_status(uuid, public.interview_status, text),
  public.get_operations_dashboard()
to authenticated;

commit;
