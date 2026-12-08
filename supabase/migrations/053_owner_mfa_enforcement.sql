-- 053: TOTP MFA enforcement (optional per account; used by the Owner). Apply after 052. Idempotent.
--
-- An account that has a VERIFIED Supabase Auth MFA factor counts as an active CRM user only while its session is
-- aal2. A password-only (aal1) session of such an account is refused by every RLS policy, storage policy and
-- staff-gated RPC (via fn_is_active_crm_user → is_staff) and by the PostgREST pre-request hook (MFA_REQUIRED), so
-- skipping the app's code step and calling the API directly gets nothing. Accounts without a verified factor are
-- unchanged (aal1 is enough). get_my_crm_status() reports mfa_enrolled / mfa_satisfied so the app can show the
-- code step; it still answers at aal1.
begin;

-- Reads Supabase Auth's factor table when this database has it (PGlite tests stub it).
create or replace function public.fn_crm_mfa_enrolled(p_user uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v boolean := false;
begin
  if p_user is null or to_regclass('auth.mfa_factors') is null then return false; end if;
  execute 'select exists (select from auth.mfa_factors where user_id = $1 and status::text = ''verified'')' into v using p_user;
  return coalesce(v, false);
end $$;

create or replace function public.fn_crm_session_aal() returns text
language sql stable set search_path = '' as $$
  select nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal'
$$;

create or replace function public.fn_crm_mfa_satisfied() returns boolean
language sql stable security definer set search_path = '' as $$
  select not public.fn_crm_mfa_enrolled(auth.uid()) or coalesce(public.fn_crm_session_aal() = 'aal2', false)
$$;

create or replace function public.fn_is_active_crm_user() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from public.profiles p where p.id = auth.uid() and p.status = 'active')
     and public.fn_crm_mfa_satisfied()
$$;

create or replace function public.fn_is_crm_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from public.profiles p
                  where p.id = auth.uid() and p.status = 'active' and p.crm_role = 'owner'
                    and lower(p.email) = public.fn_crm_owner_email())
     and public.fn_crm_mfa_satisfied()
$$;

create or replace function public.fn_crm_pre_request() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then return; end if;
  if not exists (select from public.profiles p where p.id = auth.uid() and p.status = 'active') then
    perform public.fn_raise('ACCOUNT_REMOVED', 'Your CRM access has been removed.');
  end if;
  if not public.fn_crm_mfa_satisfied() then
    perform public.fn_raise('MFA_REQUIRED', 'Enter your authenticator code to continue.');
  end if;
end $$;

create or replace function public.fn_require_crm_owner() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to continue.'); end if;
  if not exists (select from public.profiles p where p.id = auth.uid() and p.status = 'active') then
    perform public.fn_raise('ACCOUNT_REMOVED', 'Your CRM access has been removed.');
  end if;
  if not public.fn_crm_mfa_satisfied() then perform public.fn_raise('MFA_REQUIRED', 'Enter your authenticator code to continue.'); end if;
  if not public.fn_is_crm_owner() then perform public.fn_raise('FORBIDDEN', 'Only the Owner can manage users.'); end if;
end $$;

create or replace function public.get_my_crm_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'email', p.email, 'full_name', p.full_name, 'role', p.crm_role,
                            'status', p.status, 'legacy_role', p.role, 'created_at', p.created_at,
                            'mfa_enrolled', public.fn_crm_mfa_enrolled(p.id),
                            'mfa_satisfied', public.fn_crm_mfa_satisfied())
    from public.profiles p where p.id = auth.uid()
$$;

revoke all on function public.fn_crm_mfa_enrolled(uuid) from public, anon, authenticated;
revoke all on function public.fn_crm_mfa_satisfied(), public.fn_crm_session_aal() from public, anon;
grant execute on function public.fn_crm_mfa_satisfied(), public.fn_crm_session_aal() to authenticated;
grant execute on function public.fn_crm_pre_request() to anon, authenticated, service_role;

commit;
