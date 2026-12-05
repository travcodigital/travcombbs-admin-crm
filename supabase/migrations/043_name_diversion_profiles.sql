-- 043 · Name Diversion Details (Student Profile → Settings → Affidavit Generator).
-- Idempotent and additive: `students` and `student_generated_affidavits` are not changed.
--
--   A. student_name_diversion_profiles — per student, ONE row per person (student · mother · father · sponsor) holding
--      that person's name exactly as recorded on their Passport, Aadhaar Card, PAN Card and Bank Statement. Staff
--      enter them once; every Name Diversion affidavit reads them (the affidavit stores the values it used in its own
--      input_snapshot). Every field is optional (null = not recorded). Rows go away with the student (ON DELETE CASCADE).
--   B. Writes only through save_name_diversion_profile (SECURITY DEFINER): cleans each name, upserts the
--      (student, person) row and logs the changed FIELD NAMES only (never the names themselves). Clients are SELECT-only.
--   C. Any signed-in user may use it (026: no RBAC).
begin;

-- ---------------------------------------------------------------- A. Table
create table if not exists public.student_name_diversion_profiles (
  id                  uuid primary key default gen_random_uuid(),
  student_id          uuid not null references public.students(id) on delete cascade,
  person_role         text not null,
  passport_name       text,
  aadhaar_name        text,
  pan_name            text,
  bank_statement_name text,
  updated_by          uuid references public.profiles(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

do $$
begin
  if not exists (select from pg_constraint where conname = 'student_name_diversion_profiles_role_check') then
    alter table public.student_name_diversion_profiles add constraint student_name_diversion_profiles_role_check
      check (person_role in ('student', 'mother', 'father', 'sponsor'));
  end if;
  if not exists (select from pg_constraint where conname = 'student_name_diversion_profiles_student_role_key') then
    alter table public.student_name_diversion_profiles add constraint student_name_diversion_profiles_student_role_key
      unique (student_id, person_role);
  end if;
  if not exists (select from pg_constraint where conname = 'student_name_diversion_profiles_names_check') then
    alter table public.student_name_diversion_profiles add constraint student_name_diversion_profiles_names_check check (
      coalesce(length(passport_name), 0) <= 120 and coalesce(length(aadhaar_name), 0) <= 120
      and coalesce(length(pan_name), 0) <= 120 and coalesce(length(bank_statement_name), 0) <= 120);
  end if;
end $$;

alter table public.student_name_diversion_profiles enable row level security;
drop policy if exists student_name_diversion_profiles_select on public.student_name_diversion_profiles;
create policy student_name_diversion_profiles_select on public.student_name_diversion_profiles for select to authenticated
  using ((select public.is_staff()));
revoke all on public.student_name_diversion_profiles from anon;
revoke insert, update, delete, truncate on public.student_name_diversion_profiles from authenticated;
grant select on public.student_name_diversion_profiles to authenticated;

-- ---------------------------------------------------------------- B. RPC
/** One cleaned name: whitespace collapsed, blank → null; braces and over-long values are refused. */
create or replace function public.fn_clean_document_name(p_value text, p_label text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := nullif(btrim(regexp_replace(coalesce(p_value, ''), '\s+', ' ', 'g')), '');
begin
  if v is null then return null; end if;
  if length(v) > 120 then perform public.fn_raise('VALIDATION_FAILED', p_label || ': at most 120 characters.'); end if;
  if v ~ '[{}<>]' then perform public.fn_raise('VALIDATION_FAILED', p_label || ': remove { } < > characters.'); end if;
  return v;
end $$;
revoke all on function public.fn_clean_document_name(text, text) from public, anon, authenticated;

/**
 * Saves one person's document-wise names for a student (upsert on (student, person)). A null / blank value clears
 * that document's name. Returns the saved row as JSON. Only this table is written: never `students`.
 */
create or replace function public.save_name_diversion_profile(p_student uuid, p_person_role text, p_passport_name text,
  p_aadhaar_name text, p_pan_name text, p_bank_statement_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_passport text; v_aadhaar text; v_pan text; v_bank text;
  v_old public.student_name_diversion_profiles; v_row public.student_name_diversion_profiles; v_changed text[] := '{}';
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to save name details.'); end if;
  if coalesce(p_person_role, '') not in ('student', 'mother', 'father', 'sponsor') then
    perform public.fn_raise('VALIDATION_FAILED', 'Choose Student, Mother, Father or Sponsor.');
  end if;
  perform 1 from public.students where id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Student not found.'); end if;

  v_passport := public.fn_clean_document_name(p_passport_name, 'Name as per Passport');
  v_aadhaar  := public.fn_clean_document_name(p_aadhaar_name, 'Name as per Aadhaar Card');
  v_pan      := public.fn_clean_document_name(p_pan_name, 'Name as per PAN Card');
  v_bank     := public.fn_clean_document_name(p_bank_statement_name, 'Name as per Bank Statement');

  select * into v_old from public.student_name_diversion_profiles where student_id = p_student and person_role = p_person_role;
  if v_old.passport_name is distinct from v_passport then v_changed := array_append(v_changed, 'passport_name'); end if;
  if v_old.aadhaar_name is distinct from v_aadhaar then v_changed := array_append(v_changed, 'aadhaar_name'); end if;
  if v_old.pan_name is distinct from v_pan then v_changed := array_append(v_changed, 'pan_name'); end if;
  if v_old.bank_statement_name is distinct from v_bank then v_changed := array_append(v_changed, 'bank_statement_name'); end if;

  insert into public.student_name_diversion_profiles as p (student_id, person_role, passport_name, aadhaar_name, pan_name,
    bank_statement_name, updated_by)
  values (p_student, p_person_role, v_passport, v_aadhaar, v_pan, v_bank, auth.uid())
  on conflict (student_id, person_role) do update set
    passport_name = excluded.passport_name, aadhaar_name = excluded.aadhaar_name, pan_name = excluded.pan_name,
    bank_statement_name = excluded.bank_statement_name,
    updated_by = case when cardinality(v_changed) > 0 then excluded.updated_by else p.updated_by end,
    updated_at = case when cardinality(v_changed) > 0 then now() else p.updated_at end
  returning * into v_row;

  -- The activity line names the person and the changed fields only (the names stay in this table).
  if cardinality(v_changed) > 0 then
    insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
    values (p_student, auth.uid(), public.current_app_role(), 'name_diversion.saved', 'student_name_diversion_profile', v_row.id,
            jsonb_build_object('person', p_person_role, 'fields', to_jsonb(v_changed)));
  end if;
  return to_jsonb(v_row);
end $$;

revoke all on function public.save_name_diversion_profile(uuid, text, text, text, text, text) from public, anon;
grant execute on function public.save_name_diversion_profile(uuid, text, text, text, text, text) to authenticated;

commit;
