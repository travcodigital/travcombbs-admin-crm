-- 039 · NEET Credentials (Student Profile → NEET tab).
-- Idempotent and additive: no existing table, row, file or activity line is dropped or rewritten.
--
--   A. student_neet_credentials — ONE row per student: Candidate Name, Application Number, Email, Registration Number
--      and the NEET portal password stored ONLY as AES-256-GCM ciphertext + IV + auth tag + key version. Encryption and
--      decryption happen on the Next.js server (src/lib/neet-credentials.ts, key NEET_CREDENTIALS_KEY); the database
--      never sees a plaintext password.
--   B. student_neet_credentials_audit — immutable trail (created · updated · password_revealed) with the changed field
--      NAMES only, never values. UPDATE is refused; DELETE is refused unless the student itself is being deleted (cascade).
--   C. Zero client access to the credentials table: no SELECT/INSERT/UPDATE/DELETE grant for anon or authenticated, so
--      PostgREST, the browser client, analytics, exports and Veco can never read the ciphertext columns.
--   D. RPCs (SECURITY DEFINER):
--        get_neet_credentials(p_student)                        – authenticated · the safe fields + has_password only
--        save_neet_credentials(p_student, p_fields, p_password)  – authenticated · upsert; p_password null = keep the
--                                                                  stored password; else {ciphertext, iv, auth_tag, key_version}
--        reveal_neet_credential_secret(p_student, p_actor)       – service_role ONLY · logs 'password_revealed' and returns the
--                                                                  ciphertext for server-side decryption (the Server Action
--                                                                  checks the staff session first and passes its id)
--   Any signed-in user may use the authenticated RPCs (026: no RBAC).
begin;

-- ---------------------------------------------------------------- A/B. Tables
create table if not exists public.student_neet_credentials (
  id                    uuid primary key default gen_random_uuid(),
  student_id            uuid not null references public.students(id) on delete cascade,
  candidate_name        text,
  application_number    text,
  email                 text,
  registration_number   text,
  password_ciphertext   text,
  password_iv           text,
  password_auth_tag     text,
  password_key_version  smallint not null default 1,
  created_by            uuid references public.profiles(id) on delete set null,
  updated_by            uuid references public.profiles(id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create table if not exists public.student_neet_credentials_audit (
  id              uuid primary key default gen_random_uuid(),
  student_id      uuid not null references public.students(id) on delete cascade,
  action          text not null,
  changed_fields  text[] not null default '{}',
  actor_id        uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now()
);

do $$
begin
  if not exists (select from pg_constraint where conname = 'student_neet_credentials_student_key') then
    alter table public.student_neet_credentials add constraint student_neet_credentials_student_key unique (student_id);
  end if;
  if not exists (select from pg_constraint where conname = 'student_neet_credentials_password_check') then
    -- The three secret parts are present together or not at all.
    alter table public.student_neet_credentials add constraint student_neet_credentials_password_check
      check ((password_ciphertext is null) = (password_iv is null) and (password_iv is null) = (password_auth_tag is null));
  end if;
  if not exists (select from pg_constraint where conname = 'student_neet_credentials_audit_action_check') then
    alter table public.student_neet_credentials_audit add constraint student_neet_credentials_audit_action_check
      check (action in ('created', 'updated', 'password_revealed'));
  end if;
end $$;

create index if not exists student_neet_credentials_audit_student_idx on public.student_neet_credentials_audit (student_id, created_at desc);

-- Audit is append-only: UPDATE always refused; DELETE only as part of deleting the student (ON DELETE CASCADE runs
-- after the student row is gone, so the student no longer exists at that point).
create or replace function public.fn_neet_credentials_audit_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not exists (select from public.students s where s.id = old.student_id) then
    return old;
  end if;
  perform public.fn_raise('IMMUTABLE', 'NEET credential audit entries cannot be changed or deleted.');
  return null;
end $$;
drop trigger if exists trg_neet_credentials_audit_immutable on public.student_neet_credentials_audit;
create trigger trg_neet_credentials_audit_immutable before update or delete on public.student_neet_credentials_audit
  for each row execute function public.fn_neet_credentials_audit_immutable();

-- ---------------------------------------------------------------- C. Access
alter table public.student_neet_credentials enable row level security;
alter table public.student_neet_credentials_audit enable row level security;
-- No policy at all on the credentials table: RLS denies every row to every client role.
drop policy if exists student_neet_credentials_audit_select on public.student_neet_credentials_audit;
create policy student_neet_credentials_audit_select on public.student_neet_credentials_audit for select to authenticated
  using ((select public.is_staff()));
revoke all on public.student_neet_credentials from public, anon, authenticated;
revoke all on public.student_neet_credentials_audit from public, anon, authenticated;
grant select on public.student_neet_credentials_audit to authenticated;

-- ---------------------------------------------------------------- D. Helpers (internal)
create or replace function public.fn_neet_credential_fields() returns text[]
language sql immutable set search_path = '' as $$
  select array['candidate_name', 'application_number', 'email', 'registration_number']
$$;

/** The four plain fields present in p_fields (unknown keys ignored; whitespace collapsed, '' → null), validated. */
create or replace function public.fn_neet_credentials_clean(p_fields jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare v jsonb;
begin
  select coalesce(jsonb_object_agg(e.key, case when jsonb_typeof(e.value) = 'string'
           then coalesce(to_jsonb(nullif(btrim(regexp_replace(e.value #>> '{}', '\s+', ' ', 'g')), '')), 'null'::jsonb)
           else 'null'::jsonb end), '{}'::jsonb)
    into v
    from jsonb_each(coalesce(p_fields, '{}'::jsonb)) e
   where e.key = any(public.fn_neet_credential_fields()) and jsonb_typeof(e.value) in ('string', 'null');
  if length(v ->> 'candidate_name') > 120 then
    perform public.fn_raise('INVALID_FIELD', 'Candidate Name can be at most 120 characters.');
  end if;
  if length(v ->> 'email') > 254 or (v ->> 'email') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    perform public.fn_raise('INVALID_FIELD', 'Enter a valid email address.');
  end if;
  if length(v ->> 'application_number') > 60 or length(v ->> 'registration_number') > 60 then
    perform public.fn_raise('INVALID_FIELD', 'Application and Registration Numbers can be at most 60 characters.');
  end if;
  return v;
end $$;

/** What the UI may see: never the ciphertext, IV or tag — only whether a password is stored. */
create or replace function public.fn_neet_credentials_safe(p_student uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'student_id', c.student_id, 'candidate_name', c.candidate_name, 'application_number', c.application_number,
    'email', c.email, 'registration_number', c.registration_number, 'has_password', c.password_ciphertext is not null,
    'created_at', c.created_at, 'updated_at', c.updated_at, 'updated_by', c.updated_by,
    'updated_by_name', (select coalesce(p.full_name, p.email) from public.profiles p where p.id = c.updated_by))
  from public.student_neet_credentials c where c.student_id = p_student
$$;

revoke all on function public.fn_neet_credential_fields(), public.fn_neet_credentials_clean(jsonb),
  public.fn_neet_credentials_safe(uuid), public.fn_neet_credentials_audit_immutable()
  from public, anon, authenticated;

-- ---------------------------------------------------------------- D. RPCs
create or replace function public.get_neet_credentials(p_student uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to view NEET credentials.'); end if;
  return public.fn_neet_credentials_safe(p_student);
end $$;

/**
 * Upserts the credentials. p_password = null keeps the stored encrypted password untouched; otherwise it must be
 * {ciphertext, iv, auth_tag, key_version} produced by the server (base64; 12-byte IV, 16-byte tag). Logs 'created' /
 * 'updated' (audit + activity) with the changed field names only; a save that changes nothing logs nothing.
 */
create or replace function public.save_neet_credentials(p_student uuid, p_fields jsonb, p_password jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_clean jsonb; v_before public.student_neet_credentials; v_after public.student_neet_credentials;
  v_changed text[]; v_pw boolean := p_password is not null and jsonb_typeof(p_password) = 'object'; v_action text;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to save NEET credentials.'); end if;
  perform 1 from public.students where id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Student not found.'); end if;
  if p_password is not null and jsonb_typeof(p_password) <> 'null' then
    if not v_pw
       or coalesce(p_password ->> 'ciphertext', '') !~ '^[A-Za-z0-9+/]+={0,2}$'
       or length(p_password ->> 'ciphertext') not between 4 and 1400
       or coalesce(p_password ->> 'iv', '') !~ '^[A-Za-z0-9+/]{16}$'
       or coalesce(p_password ->> 'auth_tag', '') !~ '^[A-Za-z0-9+/]{22}==$'
       or coalesce(p_password ->> 'key_version', '') !~ '^[1-9][0-9]{0,3}$' then
      perform public.fn_raise('VALIDATION_FAILED', 'The encrypted password is malformed.');
    end if;
  end if;
  v_clean := public.fn_neet_credentials_clean(p_fields);

  select * into v_before from public.student_neet_credentials where student_id = p_student;
  if v_before.id is null then
    if not v_pw and not exists (select from jsonb_each_text(v_clean) e where e.value is not null) then
      perform public.fn_raise('VALIDATION_FAILED', 'Enter at least one NEET credential.');
    end if;
    insert into public.student_neet_credentials (student_id, created_by, updated_by) values (p_student, auth.uid(), auth.uid());
  end if;

  update public.student_neet_credentials c set
    candidate_name      = case when v_clean ? 'candidate_name'      then v_clean ->> 'candidate_name'      else c.candidate_name end,
    application_number  = case when v_clean ? 'application_number'  then v_clean ->> 'application_number'  else c.application_number end,
    email               = case when v_clean ? 'email'               then v_clean ->> 'email'               else c.email end,
    registration_number = case when v_clean ? 'registration_number' then v_clean ->> 'registration_number' else c.registration_number end,
    password_ciphertext  = case when v_pw then p_password ->> 'ciphertext' else c.password_ciphertext end,
    password_iv          = case when v_pw then p_password ->> 'iv' else c.password_iv end,
    password_auth_tag    = case when v_pw then p_password ->> 'auth_tag' else c.password_auth_tag end,
    password_key_version = case when v_pw then (p_password ->> 'key_version')::smallint else c.password_key_version end
  where c.student_id = p_student returning * into v_after;

  select coalesce(array_agg(k order by array_position(public.fn_neet_credential_fields(), k)), '{}') into v_changed
    from unnest(public.fn_neet_credential_fields()) k
   where to_jsonb(v_before) -> k is distinct from to_jsonb(v_after) -> k;
  if v_pw then v_changed := v_changed || 'password'::text; end if;

  if v_before.id is not null and cardinality(v_changed) = 0 then return public.fn_neet_credentials_safe(p_student); end if;
  update public.student_neet_credentials set updated_by = auth.uid(), updated_at = now() where student_id = p_student;

  v_action := case when v_before.id is null then 'created' else 'updated' end;
  insert into public.student_neet_credentials_audit (student_id, action, changed_fields, actor_id)
  values (p_student, v_action, v_changed, auth.uid());
  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (p_student, auth.uid(), public.current_app_role(), 'neet.credentials_' || v_action, 'student_neet_credentials', v_after.id,
          jsonb_build_object('fields', to_jsonb(v_changed)));
  return public.fn_neet_credentials_safe(p_student);
end $$;

/**
 * Server-only: returns the encrypted password parts for decryption on the Next.js server and logs 'password_revealed'.
 * Executable by service_role only, so the ciphertext is never reachable from a browser session or PostgREST with a
 * user token. p_actor must be an active staff profile (the Server Action verified the session with requireStaff()).
 */
create or replace function public.reveal_neet_credential_secret(p_student uuid, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v public.student_neet_credentials;
begin
  if not exists (select from public.profiles where id = p_actor and is_active) then
    perform public.fn_raise('FORBIDDEN', 'Only active staff can reveal NEET passwords.');
  end if;
  select * into v from public.student_neet_credentials where student_id = p_student;
  if v.id is null or v.password_ciphertext is null then
    perform public.fn_raise('NOT_FOUND', 'No NEET password is saved for this student.');
  end if;
  insert into public.student_neet_credentials_audit (student_id, action, changed_fields, actor_id)
  values (p_student, 'password_revealed', '{}', p_actor);
  return jsonb_build_object('ciphertext', v.password_ciphertext, 'iv', v.password_iv, 'auth_tag', v.password_auth_tag,
    'key_version', v.password_key_version);
end $$;

revoke all on function public.get_neet_credentials(uuid), public.save_neet_credentials(uuid, jsonb, jsonb),
  public.reveal_neet_credential_secret(uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_neet_credentials(uuid), public.save_neet_credentials(uuid, jsonb, jsonb) to authenticated;
grant execute on function public.reveal_neet_credential_secret(uuid, uuid) to service_role;

commit;
