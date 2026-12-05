-- 044 · Saved Person Details for the affidavits (Student Profile → Settings → Affidavit Generator).
-- Idempotent. Evolves 043's student_name_diversion_profiles into the one saved-details store the six affidavit
-- templates read from. `students` and `student_generated_affidavits` are never changed.
--
--   A. Persons are student · mother · father only. 043's `sponsor` rows are deleted (Financial Sponsorship is sworn by
--      the Mother or the Father, so a separate sponsor never appears in any original template) and the check is
--      tightened.
--   B. New nullable columns — only what a template prints and the CRM does not hold:
--        passport_number · passport_issue_date · passport_expiry_date · passport_issuing_authority · date_of_birth
--        · nationality · aadhaar_number · pan_number · passport_address · marksheet_name
--      043's name columns stay: passport_name · aadhaar_name · pan_name · bank_statement_name. For the student,
--      passport_name is the student's own passport name; for a parent it is that parent's name AS PRINTED ON THE
--      STUDENT'S PASSPORT ("Father's Name as per Student's Passport"), which is not the parent's own passport detail.
--   C. Resolution priority (applied by the app, src/lib/affidavits/registry.ts — not stored twice):
--        saved value here (non-null) → the student's CRM column → manual entry in the review step.
--      CRM fallbacks: student → students.passport_number / date_of_birth / nationality / address (passport address) /
--      aadhaar_number / full_name (passport name); father / mother → students.father_name / mother_name (Aadhaar
--      name) and students.father_passport_no / mother_passport_no (passport number).
--   D. Writes only through save_affidavit_person_profile(student, person, details jsonb) — SECURITY DEFINER, full
--      replace of the person's details (a missing / blank key clears it), unknown keys refused, values validated,
--      activity `affidavit_profile.saved` with FIELD NAMES only. 043's save_name_diversion_profile is dropped.
--   E. RLS unchanged: every signed-in user reads (026: no RBAC); clients cannot insert / update / delete.
begin;

-- ---------------------------------------------------------------- A. Three persons
delete from public.student_name_diversion_profiles where person_role not in ('student', 'mother', 'father');
alter table public.student_name_diversion_profiles drop constraint if exists student_name_diversion_profiles_role_check;
alter table public.student_name_diversion_profiles add constraint student_name_diversion_profiles_role_check
  check (person_role in ('student', 'mother', 'father'));

-- ---------------------------------------------------------------- B. Details
alter table public.student_name_diversion_profiles
  add column if not exists passport_number            text,
  add column if not exists passport_issue_date        date,
  add column if not exists passport_expiry_date       date,
  add column if not exists passport_issuing_authority text,
  add column if not exists date_of_birth              date,
  add column if not exists nationality                text,
  add column if not exists aadhaar_number             text,
  add column if not exists pan_number                 text,
  add column if not exists passport_address           text,
  add column if not exists marksheet_name             text;

alter table public.student_name_diversion_profiles drop constraint if exists student_name_diversion_profiles_details_check;
alter table public.student_name_diversion_profiles add constraint student_name_diversion_profiles_details_check check (
  (passport_number is null or passport_number ~ '^[A-Z0-9]{5,20}$')
  and (aadhaar_number is null or aadhaar_number ~ '^[0-9]{12}$')
  and (pan_number is null or pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$')
  and coalesce(length(passport_issuing_authority), 0) <= 120
  and coalesce(length(nationality), 0) <= 60
  and coalesce(length(passport_address), 0) <= 400
  and coalesce(length(marksheet_name), 0) <= 120
  and (passport_expiry_date is null or passport_issue_date is null or passport_expiry_date > passport_issue_date));

comment on table public.student_name_diversion_profiles is
  'Saved Person Details (044): per student, one row per student / mother / father, read by the affidavit generator. '
  'Priority: saved value → students column → manual. Written only by save_affidavit_person_profile.';
comment on column public.student_name_diversion_profiles.passport_name is
  'Student: own passport name. Mother / father: that parent''s name as printed on the STUDENT''s passport.';

-- ---------------------------------------------------------------- D. RPC
drop function if exists public.save_name_diversion_profile(uuid, text, text, text, text, text);

/** One cleaned free-text value: whitespace collapsed, blank → null; braces / angle brackets and over-long values refused. */
create or replace function public.fn_clean_profile_text(p_value text, p_label text, p_max int) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := nullif(btrim(regexp_replace(coalesce(p_value, ''), '\s+', ' ', 'g')), '');
begin
  if v is null then return null; end if;
  if length(v) > p_max then perform public.fn_raise('VALIDATION_FAILED', p_label || ': at most ' || p_max || ' characters.'); end if;
  if v ~ '[{}<>]' then perform public.fn_raise('VALIDATION_FAILED', p_label || ': remove { } < > characters.'); end if;
  return v;
end $$;
revoke all on function public.fn_clean_profile_text(text, text, int) from public, anon, authenticated;

/** A YYYY-MM-DD date (blank → null); anything else is refused. */
create or replace function public.fn_clean_profile_date(p_value text, p_label text) returns date
language plpgsql immutable set search_path = '' as $$
declare v text := nullif(btrim(coalesce(p_value, '')), ''); d date;
begin
  if v is null then return null; end if;
  if v !~ '^\d{4}-\d{2}-\d{2}$' then perform public.fn_raise('VALIDATION_FAILED', p_label || ': enter a valid date.'); end if;
  begin d := v::date; exception when others then perform public.fn_raise('VALIDATION_FAILED', p_label || ': enter a valid date.'); end;
  if d < date '1900-01-01' or d > date '2100-12-31' then perform public.fn_raise('VALIDATION_FAILED', p_label || ': enter a valid date.'); end if;
  return d;
end $$;
revoke all on function public.fn_clean_profile_date(text, text) from public, anon, authenticated;

/**
 * Saves one person's details for a student (upsert on (student, person)). p_details is the person's COMPLETE set of
 * details: a missing or blank key clears it; an unknown key is refused. Returns the saved row as JSON. Only this
 * table is written: never `students`.
 */
create or replace function public.save_affidavit_person_profile(p_student uuid, p_person_role text, p_details jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c_keys constant text[] := array['passport_name', 'aadhaar_name', 'pan_name', 'bank_statement_name', 'marksheet_name',
    'passport_number', 'passport_issue_date', 'passport_expiry_date', 'passport_issuing_authority', 'date_of_birth',
    'nationality', 'aadhaar_number', 'pan_number', 'passport_address'];
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_unknown text;
  v_new public.student_name_diversion_profiles;
  v_old public.student_name_diversion_profiles;
  v_row public.student_name_diversion_profiles;
  v_changed text[] := '{}';
  k text;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to save person details.'); end if;
  if coalesce(p_person_role, '') not in ('student', 'mother', 'father') then
    perform public.fn_raise('VALIDATION_FAILED', 'Choose Student, Mother or Father.');
  end if;
  if jsonb_typeof(d) <> 'object' then perform public.fn_raise('VALIDATION_FAILED', 'Details must be an object.'); end if;
  select key into v_unknown from jsonb_each(d) where key <> all (c_keys) limit 1;
  if v_unknown is not null then perform public.fn_raise('VALIDATION_FAILED', 'Unknown detail: ' || v_unknown || '.'); end if;
  select key into v_unknown from jsonb_each(d) where jsonb_typeof(value) not in ('string', 'null') limit 1;
  if v_unknown is not null then perform public.fn_raise('VALIDATION_FAILED', 'Detail ' || v_unknown || ' must be text.'); end if;
  perform 1 from public.students where id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Student not found.'); end if;

  v_new.passport_name       := public.fn_clean_profile_text(d->>'passport_name', 'Name as per Passport', 120);
  v_new.aadhaar_name        := public.fn_clean_profile_text(d->>'aadhaar_name', 'Name as per Aadhaar Card', 120);
  v_new.pan_name            := public.fn_clean_profile_text(d->>'pan_name', 'Name as per PAN Card', 120);
  v_new.bank_statement_name := public.fn_clean_profile_text(d->>'bank_statement_name', 'Name as per Bank Statement', 120);
  v_new.marksheet_name      := public.fn_clean_profile_text(d->>'marksheet_name', 'Name as per Marksheets', 120);
  v_new.passport_number     := upper(replace(public.fn_clean_profile_text(d->>'passport_number', 'Passport Number', 20), ' ', ''));
  v_new.passport_issuing_authority := public.fn_clean_profile_text(d->>'passport_issuing_authority', 'Passport Issuing Authority', 120);
  v_new.nationality         := public.fn_clean_profile_text(d->>'nationality', 'Nationality', 60);
  v_new.passport_address    := public.fn_clean_profile_text(d->>'passport_address', 'Address as per Passport', 400);
  v_new.aadhaar_number      := nullif(regexp_replace(coalesce(d->>'aadhaar_number', ''), '[\s-]', '', 'g'), '');
  v_new.pan_number          := upper(nullif(btrim(coalesce(d->>'pan_number', '')), ''));
  v_new.passport_issue_date := public.fn_clean_profile_date(d->>'passport_issue_date', 'Passport Issue Date');
  v_new.passport_expiry_date := public.fn_clean_profile_date(d->>'passport_expiry_date', 'Passport Expiry Date');
  v_new.date_of_birth       := public.fn_clean_profile_date(d->>'date_of_birth', 'Date of Birth');

  if v_new.passport_number is not null and v_new.passport_number !~ '^[A-Z0-9]{5,20}$' then
    perform public.fn_raise('VALIDATION_FAILED', 'Passport Number: letters and digits only (5–20).');
  end if;
  if v_new.aadhaar_number is not null and v_new.aadhaar_number !~ '^[0-9]{12}$' then
    perform public.fn_raise('VALIDATION_FAILED', 'Aadhaar Number: 12 digits.');
  end if;
  if v_new.pan_number is not null and v_new.pan_number !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' then
    perform public.fn_raise('VALIDATION_FAILED', 'PAN Number: format ABCDE1234F.');
  end if;
  if v_new.passport_issue_date is not null and v_new.passport_expiry_date is not null
     and v_new.passport_expiry_date <= v_new.passport_issue_date then
    perform public.fn_raise('VALIDATION_FAILED', 'Passport Expiry Date must be after the Issue Date.');
  end if;
  if p_person_role = 'student' and v_new.date_of_birth is not null and v_new.date_of_birth > current_date then
    perform public.fn_raise('VALIDATION_FAILED', 'Date of Birth cannot be in the future.');
  end if;

  select * into v_old from public.student_name_diversion_profiles where student_id = p_student and person_role = p_person_role;
  foreach k in array c_keys loop
    if (to_jsonb(v_old) -> k) is distinct from (to_jsonb(v_new) -> k) then v_changed := array_append(v_changed, k); end if;
  end loop;

  insert into public.student_name_diversion_profiles as p (student_id, person_role, passport_name, aadhaar_name, pan_name,
    bank_statement_name, marksheet_name, passport_number, passport_issue_date, passport_expiry_date, passport_issuing_authority,
    date_of_birth, nationality, aadhaar_number, pan_number, passport_address, updated_by)
  values (p_student, p_person_role, v_new.passport_name, v_new.aadhaar_name, v_new.pan_name, v_new.bank_statement_name,
    v_new.marksheet_name, v_new.passport_number, v_new.passport_issue_date, v_new.passport_expiry_date,
    v_new.passport_issuing_authority, v_new.date_of_birth, v_new.nationality, v_new.aadhaar_number, v_new.pan_number,
    v_new.passport_address, auth.uid())
  on conflict (student_id, person_role) do update set
    passport_name = excluded.passport_name, aadhaar_name = excluded.aadhaar_name, pan_name = excluded.pan_name,
    bank_statement_name = excluded.bank_statement_name, marksheet_name = excluded.marksheet_name,
    passport_number = excluded.passport_number, passport_issue_date = excluded.passport_issue_date,
    passport_expiry_date = excluded.passport_expiry_date, passport_issuing_authority = excluded.passport_issuing_authority,
    date_of_birth = excluded.date_of_birth, nationality = excluded.nationality, aadhaar_number = excluded.aadhaar_number,
    pan_number = excluded.pan_number, passport_address = excluded.passport_address,
    updated_by = case when cardinality(v_changed) > 0 then excluded.updated_by else p.updated_by end,
    updated_at = case when cardinality(v_changed) > 0 then now() else p.updated_at end
  returning * into v_row;

  -- The activity line names the person and the changed fields only (the values stay in this table).
  if cardinality(v_changed) > 0 then
    insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
    values (p_student, auth.uid(), public.current_app_role(), 'affidavit_profile.saved', 'student_name_diversion_profile', v_row.id,
            jsonb_build_object('person', p_person_role, 'fields', to_jsonb(v_changed)));
  end if;
  return to_jsonb(v_row);
end $$;

revoke all on function public.save_affidavit_person_profile(uuid, text, jsonb) from public, anon;
grant execute on function public.save_affidavit_person_profile(uuid, text, jsonb) to authenticated;

commit;
