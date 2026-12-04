-- =============================================================================
-- Travco Ops Portal — 003_workflow_refinements.sql  (Phase 3)
--
--  1. EQE Document gate moves from "Eligible to Apply for EQE" (3.2) to
--     "Degree Recognition Cleared" (3.3) — students can't hold an EQE document
--     before they're eligible to apply. Applied to the template AND to every
--     existing student snapshot whose affected steps are not yet done
--     (explicit business-approved exception to snapshot immutability).
--  2. students.passport_updated (persisted "Passport Updated" toggle).
--  3. Audit trigger: profile edits / reassignment / partner-ID links on students
--     are written to activity_logs automatically (same transaction).
--  4. set_student_status() — on_hold / withdrawn / reactivate with mandatory note.
--  5. reschedule_student_interview() — move a scheduled slot, audited.
--
-- Apply after 002_operations_dashboard.sql. Forward-only. Idempotent-safe updates.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. EQE document gate: 3.2 -> 3.3
-- -----------------------------------------------------------------------------
update public.workflow_step_templates
   set required_document_codes = array_remove(required_document_codes, 'EQE_DOCUMENT')
 where code = 'EQE_ELIGIBLE';

update public.workflow_step_templates
   set required_document_codes = array_append(required_document_codes, 'EQE_DOCUMENT')
 where code = 'DEGREE_RECOGNITION_CLEARED'
   and not ('EQE_DOCUMENT' = any(required_document_codes));

update public.student_steps
   set required_document_codes = array_remove(required_document_codes, 'EQE_DOCUMENT')
 where code = 'EQE_ELIGIBLE'
   and status not in ('completed', 'not_applicable');

update public.student_steps
   set required_document_codes = array_append(required_document_codes, 'EQE_DOCUMENT')
 where code = 'DEGREE_RECOGNITION_CLEARED'
   and status not in ('completed', 'not_applicable')
   and not ('EQE_DOCUMENT' = any(required_document_codes));

-- -----------------------------------------------------------------------------
-- 2. Passport Updated flag
-- -----------------------------------------------------------------------------
alter table public.students add column passport_updated boolean not null default false;
grant update (passport_updated) on public.students to authenticated;

-- -----------------------------------------------------------------------------
-- 3. Automatic audit of student profile changes
-- -----------------------------------------------------------------------------
create or replace function public.fn_students_audit_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_fields text[] := '{}';
  v_old    jsonb := to_jsonb(old);
  v_new    jsonb := to_jsonb(new);
  k        text;
begin
  foreach k in array array[
    'first_name', 'last_name', 'email', 'phone', 'guardian_phone', 'guardian_name', 'passport_number',
    'passport_updated', 'date_of_birth', 'gender', 'nationality', 'address', 'city', 'state',
    'course', 'academic_year', 'intake', 'notes'
  ] loop
    if v_old -> k is distinct from v_new -> k then
      v_fields := v_fields || k;
    end if;
  end loop;

  if cardinality(v_fields) > 0 then
    perform public.fn_log_activity(new.id, 'student.updated', 'student', new.id,
      jsonb_build_object('fields', to_jsonb(v_fields)));
  end if;

  if new.assigned_executive_id is distinct from old.assigned_executive_id then
    perform public.fn_log_activity(new.id, 'student.reassigned', 'student', new.id,
      jsonb_build_object('from', old.assigned_executive_id, 'to', new.assigned_executive_id,
        'to_name', (select p.full_name from public.profiles p where p.id = new.assigned_executive_id)));
  end if;

  if new.external_partner_id is distinct from old.external_partner_id then
    perform public.fn_log_activity(new.id, 'student.partner_linked', 'student', new.id,
      jsonb_build_object('from', old.external_partner_id, 'to', new.external_partner_id));
  end if;
  return null;
end $$;

create trigger trg_students_audit_update after update on public.students
  for each row execute function public.fn_students_audit_update();

-- -----------------------------------------------------------------------------
-- 4. Student status (hold / withdraw / reactivate)
-- -----------------------------------------------------------------------------
create or replace function public.set_student_status(
  p_student_id uuid, p_status public.student_status, p_note text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_student public.students;
  v_note    text := nullif(trim(p_note), '');
begin
  if not public.has_any_role(array['super_admin', 'processing_manager']::public.app_role[]) then
    perform public.fn_raise('FORBIDDEN', 'Only managers can change a student''s status.');
  end if;
  if not public.can_access_student(p_student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;
  select * into v_student from public.students where id = p_student_id for update;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Student not found.');
  end if;
  if p_status = 'completed' then
    perform public.fn_raise('INVALID_STATE', 'Completion is set automatically when the final stage finishes.');
  end if;
  if v_student.status = 'completed' then
    perform public.fn_raise('INVALID_STATE', 'Completed students cannot change status.');
  end if;
  if v_student.status = p_status then
    perform public.fn_raise('INVALID_STATE', format('Student is already %s.', replace(p_status::text, '_', ' ')));
  end if;
  if v_note is null or length(v_note) < 5 then
    perform public.fn_raise('NOTE_REQUIRED', 'Add a note (min 5 characters) explaining the status change.');
  end if;

  update public.students set status = p_status where id = p_student_id;
  perform public.fn_log_activity(p_student_id, 'student.status_changed', 'student', p_student_id,
    jsonb_build_object('from', v_student.status, 'to', p_status, 'note', v_note));
end $$;

-- -----------------------------------------------------------------------------
-- 5. Reschedule an interview / grammar test
-- -----------------------------------------------------------------------------
create or replace function public.reschedule_student_interview(
  p_interview_id uuid, p_scheduled_at timestamptz, p_note text default null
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
    perform public.fn_raise('INVALID_STATE', 'Only scheduled sessions can be rescheduled.');
  end if;
  if p_scheduled_at is null or p_scheduled_at < now() - interval '1 hour' then
    perform public.fn_raise('INVALID_DATE', 'New time must be in the future.');
  end if;

  update public.student_interviews
     set scheduled_at = p_scheduled_at, updated_by = auth.uid(),
         notes = coalesce(nullif(trim(p_note), ''), notes)
   where id = v_row.id;
  perform public.fn_log_activity(v_row.student_id, 'interview.rescheduled', 'student_interview', v_row.id,
    jsonb_build_object('kind', v_row.kind, 'from', v_row.scheduled_at, 'to', p_scheduled_at, 'note', nullif(trim(p_note), '')));
end $$;

-- -----------------------------------------------------------------------------
-- Privileges
-- -----------------------------------------------------------------------------
revoke execute on function
  public.fn_students_audit_update(),
  public.set_student_status(uuid, public.student_status, text),
  public.reschedule_student_interview(uuid, timestamptz, text)
from public, anon, authenticated;

grant execute on function
  public.set_student_status(uuid, public.student_status, text),
  public.reschedule_student_interview(uuid, timestamptz, text)
to authenticated;

commit;
