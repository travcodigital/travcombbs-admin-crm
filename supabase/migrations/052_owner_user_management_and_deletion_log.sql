-- 052: Owner-based user management · Deleted Students Log · login rate limiting.
--
-- Apply after 051. Idempotent (re-running changes nothing). Preserves every student, document, payment, workflow,
-- timeline row and all historical attribution: users are never deleted by the CRM, only marked `removed`.
--
-- A. Users = the EXISTING public.profiles table (1:1 with auth.users, already referenced by every *_by / actor_id
--    column with ON DELETE SET NULL). New columns: crm_role (owner | standard), status (active | removed),
--    created_by, removed_at, removed_by. The legacy `role` (app_role) column is untouched (activity actor_role only);
--    legacy `is_active` is kept in step with status by the guard trigger, so current_app_role() follows too.
--    Permanent Owner = lower(email) 'jadengomindes@gmail.com', pinned by fn_crm_owner_email(), a CHECK constraint,
--    a partial unique index (at most ONE owner row) and the BEFORE INSERT/UPDATE/DELETE guard fn_profiles_guard():
--    the owner row can never be deleted, removed, demoted or re-emailed; nobody else can ever become owner.
--    Access: fn_is_active_crm_user() / fn_is_crm_owner(). is_staff() and the three can_*() helpers (026: every RLS
--    policy, storage policy and staff-gated RPC resolves through them) now mean "active CRM user", so a removed user
--    is refused everywhere at the database, even with a JWT that is still in flight. fn_crm_pre_request() is installed
--    as PostgREST's db_pre_request (when the authenticator role exists) so EVERY REST/RPC request from a removed user
--    fails before it runs, including the RPCs that only check auth.uid(). Standard users keep full CRM access (no
--    approval queues); Owner-only = user management + Deleted Students Log.
-- B. deleted_students_log: independent, immutable snapshot (no FK to students or users). Written ONLY inside
--    delete_student_permanently, in the same transaction, with the deleting user resolved from auth.uid() on the
--    server and deleted_at = now(). SELECT = Owner only; no client INSERT/UPDATE/DELETE; an immutability trigger
--    refuses UPDATE/DELETE/TRUNCATE for every role.
-- C. auth_login_attempts + fn_check_and_record_login_attempt: sliding-window lockout keyed by SHA-256 hashes of the
--    normalised email and client IP (never plaintext). Service role only (called by the login Server Action).
begin;

-- ---------------------------------------------------------------- A. Owner / Standard user model on public.profiles
create or replace function public.fn_crm_owner_email() returns text
language sql immutable set search_path = '' as $$ select 'jadengomindes@gmail.com'::text $$;

alter table public.profiles add column if not exists crm_role   text not null default 'standard';
alter table public.profiles add column if not exists status     text not null default 'active';
alter table public.profiles add column if not exists created_by uuid;
alter table public.profiles add column if not exists removed_at timestamptz;
alter table public.profiles add column if not exists removed_by uuid;

do $$ begin
  if not exists (select from pg_constraint where conname = 'profiles_created_by_fkey') then
    alter table public.profiles add constraint profiles_created_by_fkey
      foreign key (created_by) references public.profiles(id) on delete set null;
  end if;
  if not exists (select from pg_constraint where conname = 'profiles_removed_by_fkey') then
    alter table public.profiles add constraint profiles_removed_by_fkey
      foreign key (removed_by) references public.profiles(id) on delete set null;
  end if;
end $$;

-- Every auth user has a profile (standard / active unless it is the Owner's address).
insert into public.profiles (id, email, full_name)
select u.id, coalesce(u.email, ''),
       nullif(coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'), '')
  from auth.users u
 where not exists (select from public.profiles p where p.id = u.id)
on conflict do nothing;

-- Backfill (first run only: on a re-run the owner row is already owner, and removed rows are never touched).
update public.profiles set crm_role = 'owner', status = 'active', removed_at = null, removed_by = null
 where lower(email) = public.fn_crm_owner_email() and crm_role <> 'owner';
update public.profiles set is_active = true where status = 'active' and not is_active;

alter table public.profiles drop constraint if exists profiles_crm_role_check;
alter table public.profiles add constraint profiles_crm_role_check check (crm_role in ('owner', 'standard'));
alter table public.profiles drop constraint if exists profiles_status_check;
alter table public.profiles add constraint profiles_status_check check (status in ('active', 'removed'));
alter table public.profiles drop constraint if exists profiles_owner_email_check;
alter table public.profiles add constraint profiles_owner_email_check
  check (crm_role <> 'owner' or lower(email) = 'jadengomindes@gmail.com');
alter table public.profiles drop constraint if exists profiles_owner_active_check;
alter table public.profiles add constraint profiles_owner_active_check check (crm_role <> 'owner' or status = 'active');
alter table public.profiles drop constraint if exists profiles_removed_state_check;
alter table public.profiles add constraint profiles_removed_state_check
  check ((status = 'removed') = (removed_at is not null) and (status = 'active' or not is_active));

create unique index if not exists profiles_single_owner_key on public.profiles ((crm_role)) where crm_role = 'owner';
create index if not exists profiles_status_idx on public.profiles (status);

-- Guard: the permanent Owner cannot be bypassed by any role that goes through normal CRM operations.
create or replace function public.fn_profiles_guard() returns trigger
language plpgsql set search_path = '' as $$
declare v_owner constant text := public.fn_crm_owner_email();
begin
  if tg_op = 'DELETE' then
    if old.crm_role = 'owner' or lower(old.email) = v_owner then
      perform public.fn_raise('OWNER_PROTECTED', 'The permanent Owner account can never be deleted.');
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if lower(new.email) = v_owner then
      new.crm_role := 'owner'; new.status := 'active'; new.removed_at := null; new.removed_by := null;
    elsif new.crm_role = 'owner' then
      perform public.fn_raise('OWNER_PROTECTED', 'Only the permanent Owner account can hold the Owner role.');
    end if;
  else
    if new.id <> old.id then perform public.fn_raise('OWNER_PROTECTED', 'A user id can never change.'); end if;
    if old.crm_role = 'owner' then
      if new.crm_role <> 'owner' then
        perform public.fn_raise('OWNER_PROTECTED', 'The permanent Owner can never be demoted.');
      end if;
      if new.status <> 'active' then
        perform public.fn_raise('OWNER_PROTECTED', 'The permanent Owner can never be removed.');
      end if;
      if lower(new.email) <> lower(old.email) then
        perform public.fn_raise('OWNER_PROTECTED', 'The permanent Owner email can never change.');
      end if;
    else
      if new.crm_role = 'owner' then
        perform public.fn_raise('OWNER_PROTECTED', 'A Standard User can never be promoted to Owner.');
      end if;
      if lower(new.email) = v_owner then
        perform public.fn_raise('OWNER_PROTECTED', 'The Owner email address cannot be assigned to another account.');
      end if;
    end if;
  end if;

  -- Legacy is_active follows status; removal stamps are kept consistent.
  new.is_active := (new.status = 'active');
  if new.status = 'removed' then
    new.removed_at := coalesce(new.removed_at, now());
  else
    new.removed_at := null; new.removed_by := null;
  end if;
  return new;
end $$;

drop trigger if exists trg_profiles_guard on public.profiles;
create trigger trg_profiles_guard before insert or update or delete on public.profiles
  for each row execute function public.fn_profiles_guard();

-- Auth sync: every new auth account gets a profile — the Owner address as the active owner, everyone else as a
-- standard user WITHOUT access until the Owner registers them (crm_register_user, called by the Owner's
-- createUser action). So even if public sign-up were ever enabled in Supabase Auth, a self-created account
-- could never reach CRM data.
create or replace function public.fn_handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_owner boolean := lower(coalesce(new.email, '')) = public.fn_crm_owner_email();
begin
  insert into public.profiles (id, email, full_name, crm_role, status)
  values (
    new.id,
    coalesce(new.email, ''),
    nullif(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'), ''),
    case when v_owner then 'owner' else 'standard' end,
    case when v_owner then 'active' else 'removed' end
  )
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.fn_handle_new_auth_user();

-- Access helpers.
create or replace function public.fn_is_active_crm_user() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from public.profiles p where p.id = auth.uid() and p.status = 'active')
$$;

create or replace function public.fn_is_crm_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from public.profiles p
                  where p.id = auth.uid() and p.status = 'active' and p.crm_role = 'owner'
                    and lower(p.email) = public.fn_crm_owner_email())
$$;

-- 026 helpers: still no RBAC between active users, but a removed user is no longer "staff".
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$ select public.fn_is_active_crm_user() $$;
create or replace function public.can_manage_payments() returns boolean
language sql stable security definer set search_path = '' as $$ select public.fn_is_active_crm_user() $$;
create or replace function public.can_manage_visa() returns boolean
language sql stable security definer set search_path = '' as $$ select public.fn_is_active_crm_user() $$;
create or replace function public.can_delete_students() returns boolean
language sql stable security definer set search_path = '' as $$ select public.fn_is_active_crm_user() $$;

-- PostgREST pre-request hook: a signed-in but removed user is refused on every REST / RPC request.
create or replace function public.fn_crm_pre_request() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is not null and not public.fn_is_active_crm_user() then
    perform public.fn_raise('ACCOUNT_REMOVED', 'Your CRM access has been removed.');
  end if;
end $$;

do $$ begin
  if exists (select from pg_roles where rolname = 'authenticator') then
    execute 'alter role authenticator set pgrst.db_pre_request = ''public.fn_crm_pre_request''';
    perform pg_notify('pgrst', 'reload config');
  end if;
exception when insufficient_privilege then
  raise warning '052: could not set pgrst.db_pre_request (insufficient privilege); RLS still blocks removed users.';
end $$;

-- The caller's own CRM status (works for removed users too, so the app can sign them out cleanly).
create or replace function public.get_my_crm_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'email', p.email, 'full_name', p.full_name, 'role', p.crm_role,
                            'status', p.status, 'legacy_role', p.role, 'created_at', p.created_at)
    from public.profiles p where p.id = auth.uid()
$$;

create or replace function public.fn_require_crm_owner() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to continue.'); end if;
  if not public.fn_is_active_crm_user() then perform public.fn_raise('ACCOUNT_REMOVED', 'Your CRM access has been removed.'); end if;
  if not public.fn_is_crm_owner() then perform public.fn_raise('FORBIDDEN', 'Only the Owner can manage users.'); end if;
end $$;

-- Owner: list users (never secrets — profiles hold none).
create or replace function public.crm_list_users() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.fn_require_crm_owner();
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name, 'email', p.email, 'role', p.crm_role,
             'status', p.status, 'created_at', p.created_at, 'created_by', p.created_by,
             'removed_at', p.removed_at, 'removed_by', p.removed_by)
           order by (p.crm_role = 'owner') desc, (p.status = 'active') desc, p.created_at, p.id)
      from public.profiles p), '[]'::jsonb);
end $$;

-- Owner: finish a user the server just created in Supabase Auth (or re-activate a removed one).
-- Role is ALWAYS standard: nothing here can create or touch the Owner.
create or replace function public.crm_register_user(p_user_id uuid, p_full_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row public.profiles; v_name text := nullif(trim(coalesce(p_full_name, '')), ''); v_reactivated boolean;
begin
  perform public.fn_require_crm_owner();
  if v_name is null or length(v_name) > 120 then
    perform public.fn_raise('VALIDATION_FAILED', 'Enter the user''s full name (max 120 characters).');
  end if;
  select * into v_row from public.profiles where id = p_user_id for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'User not found.'); end if;
  if v_row.crm_role = 'owner' then perform public.fn_raise('OWNER_PROTECTED', 'The Owner account cannot be changed here.'); end if;
  v_reactivated := v_row.status = 'removed' and v_row.removed_by is not null;  -- removed by the Owner (not a new account)

  update public.profiles
     set full_name = v_name, status = 'active', crm_role = 'standard',
         created_by = coalesce(created_by, auth.uid())
   where id = p_user_id returning * into v_row;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (null, auth.uid(), public.current_app_role(),
          case when v_reactivated then 'user.reactivated' else 'user.created' end, 'user', p_user_id,
          jsonb_build_object('role', 'standard'));
  return jsonb_build_object('id', v_row.id, 'full_name', v_row.full_name, 'email', v_row.email, 'role', v_row.crm_role,
                            'status', v_row.status, 'created_at', v_row.created_at, 'reactivated', v_reactivated);
end $$;

-- Owner: remove a Standard User. Keeps every record they created; blocks them at the database immediately and,
-- where this database can reach Supabase Auth's tables, revokes their sessions / refresh tokens in the same step.
create or replace function public.crm_remove_user(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row public.profiles;
begin
  perform public.fn_require_crm_owner();
  select * into v_row from public.profiles where id = p_user_id for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'User not found.'); end if;
  if v_row.crm_role = 'owner' or lower(v_row.email) = public.fn_crm_owner_email() then
    perform public.fn_raise('OWNER_PROTECTED', 'The permanent Owner can never be removed.');
  end if;
  if v_row.status = 'removed' then
    return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'removed_at', v_row.removed_at, 'already_removed', true);
  end if;

  update public.profiles set status = 'removed', removed_at = now(), removed_by = auth.uid()
   where id = p_user_id returning * into v_row;

  if to_regclass('auth.refresh_tokens') is not null or to_regclass('auth.sessions') is not null then
    begin
      if to_regclass('auth.refresh_tokens') is not null then
        execute 'delete from auth.refresh_tokens where user_id::text = $1' using p_user_id::text;
      end if;
      if to_regclass('auth.sessions') is not null then
        execute 'delete from auth.sessions where user_id = $1' using p_user_id;
      end if;
    exception when others then
      raise warning '052: session purge skipped (%); the ban + database block still apply.', sqlstate;
    end;
  end if;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (null, auth.uid(), public.current_app_role(), 'user.removed', 'user', p_user_id, '{}'::jsonb);
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'removed_at', v_row.removed_at, 'already_removed', false);
end $$;

-- ---------------------------------------------------------------- B. Immutable Deleted Students Log
create table if not exists public.deleted_students_log (
  id                  uuid primary key default gen_random_uuid(),
  student_id_snapshot uuid not null,
  student_name        text not null,
  trv_id              text,
  country_name        text,
  country_code        text,
  university_name     text,
  university_code     text,
  deleted_by_user_id  uuid,
  deleted_by_name     text not null,
  deleted_by_email    text not null,
  deleted_at          timestamptz not null default now()
);
create index if not exists deleted_students_log_deleted_at_idx on public.deleted_students_log (deleted_at desc);
create index if not exists deleted_students_log_deleted_by_idx on public.deleted_students_log (deleted_by_user_id, deleted_at desc);

create or replace function public.fn_deleted_students_log_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform public.fn_raise('LOG_IMMUTABLE', 'Deleted Students Log entries can never be changed or removed.');
  return null;
end $$;

drop trigger if exists trg_deleted_students_log_immutable on public.deleted_students_log;
create trigger trg_deleted_students_log_immutable before update or delete on public.deleted_students_log
  for each row execute function public.fn_deleted_students_log_immutable();
drop trigger if exists trg_deleted_students_log_no_truncate on public.deleted_students_log;
create trigger trg_deleted_students_log_no_truncate before truncate on public.deleted_students_log
  for each statement execute function public.fn_deleted_students_log_immutable();

alter table public.deleted_students_log enable row level security;
revoke all on public.deleted_students_log from public, anon, authenticated;
revoke insert, update, delete, truncate on public.deleted_students_log from service_role;
grant select on public.deleted_students_log to authenticated;
drop policy if exists deleted_students_log_select_owner on public.deleted_students_log;
create policy deleted_students_log_select_owner on public.deleted_students_log for select to authenticated
  using ((select public.fn_is_crm_owner()));

-- Permanent deletion (042 body) + active-user check + the deletion log row, all in one transaction.
create or replace function public.delete_student_permanently(p_student_id uuid) returns text[]
language plpgsql security definer set search_path = '' as $$
declare v_student public.students; v_paths text[]; v_payments uuid[];
        v_actor_name text; v_actor_email text;
begin
  if auth.uid() is null then
    perform public.fn_raise('UNAUTHENTICATED','Sign in to delete a student.');
  end if;
  if not public.fn_is_active_crm_user() then
    perform public.fn_raise('ACCOUNT_REMOVED','Your CRM access has been removed.');
  end if;
  select * into v_student from public.students where id=p_student_id for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;

  -- Deleting user: resolved on the server from auth.uid(), never from parameters.
  select coalesce(nullif(trim(p.full_name),''), nullif(trim(u.raw_user_meta_data->>'full_name'),''), nullif(trim(p.email),''), u.email),
         coalesce(nullif(trim(p.email),''), u.email)
    into v_actor_name, v_actor_email
    from public.profiles p left join auth.users u on u.id = p.id
   where p.id = auth.uid();
  if v_actor_email is null then perform public.fn_raise('FORBIDDEN','Your CRM profile could not be resolved.'); end if;

  insert into public.deleted_students_log (student_id_snapshot, student_name, trv_id, country_name, country_code,
                                           university_name, university_code, deleted_by_user_id, deleted_by_name,
                                           deleted_by_email, deleted_at)
  select v_student.id,
         coalesce(nullif(trim(v_student.full_name),''), v_student.first_name, v_student.student_code),
         v_student.student_code, c.name, c.code, un.name, un.code,
         auth.uid(), v_actor_name, v_actor_email, now()
    from (select 1) one
    left join public.universities un on un.id = v_student.university_id
    left join public.countries c on c.id = un.country_id;

  select coalesce(array_agg(distinct x.path order by x.path),'{}') into v_paths from (
    select 'student-documents/'||storage_path path from public.student_dms_files where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_documents where student_id=p_student_id and storage_path is not null
    union all select 'student-documents/'||storage_path from public.student_document_versions where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_flight_tickets where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_visa_records where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_neet_records where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_neet_history where student_id=p_student_id and storage_path is not null
    union all select 'student-documents/'||previous_storage_path from public.student_neet_history where student_id=p_student_id and previous_storage_path is not null
    union all select 'student-documents/'||docx_storage_path from public.student_generated_affidavits where student_id=p_student_id
    union all select 'student-documents/'||pdf_storage_path from public.student_generated_affidavits where student_id=p_student_id and pdf_storage_path is not null
    union all select 'payment-receipts/'||receipt_path from public.payment_transactions where student_id=p_student_id and receipt_path is not null
    union all select 'payment-receipts/'||receipt_path from public.student_refunds where student_id=p_student_id and receipt_path is not null
  ) x where nullif(trim(x.path),'') is not null;

  select coalesce(array_agg(id),'{}') into v_payments from public.payment_transactions where student_id=p_student_id;

  update public.payment_transactions set tt_copy_file_id=null, swift_receipt_file_id=null, payment_proof_file_id=null
   where student_id=p_student_id and (tt_copy_file_id is not null or swift_receipt_file_id is not null or payment_proof_file_id is not null);
  delete from public.student_dms_files where student_id=p_student_id;
  delete from public.payment_invoices where student_id=p_student_id;
  delete from public.payment_transactions where student_id=p_student_id;
  delete from public.payment_audit_logs where student_id=p_student_id or payment_id=any(v_payments);
  delete from public.student_dms_items where student_id=p_student_id;
  delete from public.student_refunds where student_id=p_student_id;
  delete from public.student_flight_tickets where student_id=p_student_id;
  delete from public.student_visa_records where student_id=p_student_id;
  delete from public.student_neet_history where student_id=p_student_id;
  delete from public.student_neet_records where student_id=p_student_id;
  delete from public.student_generated_affidavits where student_id=p_student_id;
  delete from public.students where id=p_student_id;

  insert into public.activity_logs(student_id,actor_id,actor_role,action,entity_type,entity_id,details)
  values (null,auth.uid(),public.current_app_role(),'student.deleted','student',p_student_id,
    jsonb_build_object('student_code',v_student.student_code,
      'name',v_student.full_name,
      'university_id',v_student.university_id,'storage_objects',cardinality(v_paths)));
  return v_paths;
end $$;

-- ---------------------------------------------------------------- C. Login rate limiting (serverless-safe)
create table if not exists public.auth_login_attempts (
  id           bigint generated always as identity primary key,
  email_hash   text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  ip_hash      text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
  attempted_at timestamptz not null default now()
);
create index if not exists auth_login_attempts_pair_idx on public.auth_login_attempts (email_hash, ip_hash, attempted_at desc);
create index if not exists auth_login_attempts_ip_idx on public.auth_login_attempts (ip_hash, attempted_at desc);
alter table public.auth_login_attempts enable row level security;
revoke all on public.auth_login_attempts from public, anon, authenticated, service_role;

-- p_outcome: 'check' (read the lock state), 'failure' (record a failed sign-in) or 'success' (clear this email + IP).
-- Lock: 5 failures per email + IP, or 25 per IP across emails, within a sliding 15-minute window.
create or replace function public.fn_check_and_record_login_attempt(p_email_hash text, p_ip_hash text, p_outcome text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c_window constant interval := interval '15 minutes';
  c_pair_limit constant int := 5;
  c_ip_limit constant int := 25;
  v_pair int; v_ip int; v_pair_free timestamptz; v_ip_free timestamptz; v_until timestamptz;
begin
  if coalesce(p_email_hash, '') !~ '^[0-9a-f]{64}$' or coalesce(p_ip_hash, '') !~ '^[0-9a-f]{64}$' then
    perform public.fn_raise('VALIDATION_FAILED', 'Hashed email and IP are required.');
  end if;
  if p_outcome is null or p_outcome not in ('check', 'failure', 'success') then
    perform public.fn_raise('VALIDATION_FAILED', 'Unknown login attempt outcome.');
  end if;

  delete from public.auth_login_attempts where attempted_at < now() - interval '1 day';

  if p_outcome = 'success' then
    delete from public.auth_login_attempts where email_hash = p_email_hash and ip_hash = p_ip_hash;
    return jsonb_build_object('allowed', true, 'failures', 0, 'retry_after_seconds', 0);
  end if;
  if p_outcome = 'failure' then
    insert into public.auth_login_attempts (email_hash, ip_hash) values (p_email_hash, p_ip_hash);
  end if;

  select count(*)::int into v_pair from public.auth_login_attempts
   where email_hash = p_email_hash and ip_hash = p_ip_hash and attempted_at > now() - c_window;
  select count(*)::int into v_ip from public.auth_login_attempts
   where ip_hash = p_ip_hash and attempted_at > now() - c_window;

  -- The window frees up when the limit-th most recent failure ages out.
  if v_pair >= c_pair_limit then
    select attempted_at + c_window into v_pair_free from public.auth_login_attempts
     where email_hash = p_email_hash and ip_hash = p_ip_hash and attempted_at > now() - c_window
     order by attempted_at desc offset c_pair_limit - 1 limit 1;
  end if;
  if v_ip >= c_ip_limit then
    select attempted_at + c_window into v_ip_free from public.auth_login_attempts
     where ip_hash = p_ip_hash and attempted_at > now() - c_window
     order by attempted_at desc offset c_ip_limit - 1 limit 1;
  end if;
  v_until := greatest(v_pair_free, v_ip_free);

  return jsonb_build_object(
    'allowed', v_until is null,
    'failures', v_pair,
    'retry_after_seconds', case when v_until is null then 0 else greatest(1, ceil(extract(epoch from v_until - now()))::int) end);
end $$;

-- ---------------------------------------------------------------- Grants
revoke all on function public.fn_check_and_record_login_attempt(text, text, text) from public, anon, authenticated;
grant execute on function public.fn_check_and_record_login_attempt(text, text, text) to service_role;

revoke all on function public.fn_profiles_guard(), public.fn_deleted_students_log_immutable() from public, anon, authenticated;

revoke all on function public.fn_is_active_crm_user(), public.fn_is_crm_owner(), public.get_my_crm_status(),
  public.fn_require_crm_owner(), public.crm_list_users(), public.crm_register_user(uuid, text), public.crm_remove_user(uuid),
  public.delete_student_permanently(uuid) from public, anon;
grant execute on function public.fn_is_active_crm_user(), public.fn_is_crm_owner(), public.get_my_crm_status(),
  public.fn_require_crm_owner(), public.crm_list_users(), public.crm_register_user(uuid, text), public.crm_remove_user(uuid),
  public.delete_student_permanently(uuid) to authenticated;

-- The pre-request hook runs for every PostgREST role.
grant execute on function public.fn_crm_pre_request() to anon, authenticated, service_role;

commit;
