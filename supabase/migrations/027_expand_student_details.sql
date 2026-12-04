-- 027 · Student Details expansion. Idempotent and data-preserving.
--   * students.alternate_phone       — Alternative Mobile Number.
--   * students.father_name/father_phone, mother_name/mother_phone — structured Parents' Contact Details.
--     The existing guardian_name/guardian_phone columns stay as the "Guardian" contact (unchanged), so every
--     previously captured parent phone keeps showing.
--   * Column-level UPDATE grants (inserts are already table-level) + the audit trigger tracks the new fields.
--   * Age is never stored: it is always derived from date_of_birth in the UI.
begin;

alter table public.students
  add column if not exists alternate_phone text,
  add column if not exists father_name text,
  add column if not exists father_phone text,
  add column if not exists mother_name text,
  add column if not exists mother_phone text;

comment on column public.students.alternate_phone is '027: alternative mobile number.';
comment on column public.students.father_name is '027: parents'' contact · father name.';
comment on column public.students.father_phone is '027: parents'' contact · father phone.';
comment on column public.students.mother_name is '027: parents'' contact · mother name.';
comment on column public.students.mother_phone is '027: parents'' contact · mother phone.';

grant update(alternate_phone, father_name, father_phone, mother_name, mother_phone) on public.students to authenticated;

-- Same body as 021 plus the 027 columns.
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
    'course', 'academic_year', 'intake', 'notes',
    'residential_country', 'residential_state', 'residential_city', 'passport_status', 'aadhaar_number',
    'mother_passport_no', 'father_passport_no',
    'alternate_phone', 'father_name', 'father_phone', 'mother_name', 'mother_phone'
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

commit;
