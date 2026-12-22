-- 056: two permanent Owners (jadengomindes@gmail.com and heisdhruv7@gmail.com). Apply after 055. Idempotent.
--
-- Replaces 052's "exactly one Owner" lock with an allow-list of two addresses, fn_is_permanent_owner_email(). Only those
-- two can ever hold crm_role 'owner'; neither can be deleted, removed, demoted or re-emailed, by the other Owner or by any
-- statement that runs the guard trigger. Both have the same Owner access: user management + Activity Logs. An Owner may
-- edit the other Owner's display name, nothing else (fn_crm_managed_user refuses remove / reactivate / reset / register).
-- At most two Owner rows can exist even with triggers bypassed: the CHECK allows two addresses, and the unique index
-- allows one row per address (001's unique lower(email) alone would let ' heisdhruv7@gmail.com' through as a third).
-- MFA (053) is unchanged and per account: fn_crm_mfa_satisfied() looks only at auth.uid()'s own factor.
-- Data: the existing heisdhruv7@gmail.com profile, if there is one, becomes owner / active in place. Its id, history and
-- attribution stay; Activity Logs entries it made as an Admin keep saying Admin (they are snapshots). If there is no such
-- account yet, it becomes an Owner when it is created in Supabase Auth.
begin;

/** The ONE list of permanent Owners (TS mirror: OWNER_EMAILS in src/lib/auth-model.ts, display / validation only). */
create or replace function public.fn_is_permanent_owner_email(p_email text) returns boolean
language sql immutable set search_path = '' as $$
  select lower(btrim(coalesce(p_email, ''))) in ('jadengomindes@gmail.com', 'heisdhruv7@gmail.com')
$$;
-- The CHECK and the guard run as whoever updates the row (people edit their own name), so signed-in users need it.
revoke all on function public.fn_is_permanent_owner_email(text) from public, anon;
grant execute on function public.fn_is_permanent_owner_email(text) to authenticated, service_role;

alter table public.profiles drop constraint if exists profiles_owner_email_check;
alter table public.profiles add constraint profiles_owner_email_check
  check (crm_role <> 'owner' or public.fn_is_permanent_owner_email(email));
create unique index if not exists profiles_owner_email_key on public.profiles (lower(btrim(email))) where crm_role = 'owner';
drop index if exists public.profiles_single_owner_key;

-- 055 body with the allow-list. A row that carries an Owner address is always owner / active.
create or replace function public.fn_profiles_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.crm_role = 'owner' or public.fn_is_permanent_owner_email(old.email) then
      perform public.fn_raise('OWNER_PROTECTED', 'A permanent Owner account can never be deleted.');
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if public.fn_is_permanent_owner_email(new.email) then
      new.crm_role := 'owner'; new.status := 'active';
    elsif new.crm_role = 'owner' then
      perform public.fn_raise('OWNER_PROTECTED', 'Only the permanent Owner accounts can hold the Owner role.');
    end if;
  else
    if new.id <> old.id then perform public.fn_raise('OWNER_PROTECTED', 'A user id can never change.'); end if;
    if old.crm_role = 'owner' or public.fn_is_permanent_owner_email(old.email) then
      if lower(btrim(new.email)) is distinct from lower(btrim(old.email)) then
        perform public.fn_raise('OWNER_PROTECTED', 'A permanent Owner email can never change.');
      end if;
      if old.crm_role = 'owner' and new.crm_role is distinct from 'owner' then
        perform public.fn_raise('OWNER_PROTECTED', 'A permanent Owner can never be demoted.');
      end if;
      if old.status = 'active' and new.status is distinct from 'active' then
        perform public.fn_raise('OWNER_PROTECTED', 'A permanent Owner can never be removed.');
      end if;
      new.crm_role := 'owner'; new.status := 'active';
    else
      if new.crm_role = 'owner' then
        perform public.fn_raise('OWNER_PROTECTED', 'An Admin can never be promoted to Owner.');
      end if;
      if public.fn_is_permanent_owner_email(new.email) then
        perform public.fn_raise('OWNER_PROTECTED', 'An Owner email address cannot be assigned to another account.');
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

-- 055 body with the allow-list: either Owner address starts as owner / active, everyone else as an Admin without access.
create or replace function public.fn_handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_owner boolean := public.fn_is_permanent_owner_email(new.email);
begin
  insert into public.profiles (id, email, full_name, crm_role, status)
  values (
    new.id,
    coalesce(new.email, ''),
    nullif(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'), ''),
    case when v_owner then 'owner' else 'admin' end,
    case when v_owner then 'active' else 'removed' end
  )
  on conflict (id) do nothing;
  return new;
end $$;

-- 053 body with the allow-list. The MFA test is the caller's own, so one Owner's 2FA never affects the other.
create or replace function public.fn_is_crm_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from public.profiles p
                  where p.id = auth.uid() and p.status = 'active' and p.crm_role = 'owner'
                    and public.fn_is_permanent_owner_email(p.email))
     and public.fn_crm_mfa_satisfied()
$$;

/**
 * The Admin account an Owner action targets, locked. Every crm_* write except crm_update_user (display name) goes through
 * here, so no Owner can remove, reactivate, re-register or reset the password of a permanent Owner, themselves included.
 */
create or replace function public.fn_crm_managed_user(p_user_id uuid) returns public.profiles
language plpgsql security definer set search_path = '' as $$
declare v_row public.profiles;
begin
  perform public.fn_require_crm_owner();
  select * into v_row from public.profiles where id = p_user_id for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'User not found.'); end if;
  if v_row.crm_role = 'owner' or public.fn_is_permanent_owner_email(v_row.email) then
    perform public.fn_raise('OWNER_PROTECTED', 'A permanent Owner account cannot be changed here.');
  end if;
  return v_row;
end $$;

-- 052's single-address helper: the four functions above were its only users.
drop function if exists public.fn_crm_owner_email();

update public.profiles set crm_role = 'owner', status = 'active', removed_at = null, removed_by = null
 where public.fn_is_permanent_owner_email(email) and (crm_role <> 'owner' or status <> 'active');

commit;
