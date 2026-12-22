-- 055: Owner / Admin roles · full Owner user management · immutable, Owner-only Activity Logs.
--
-- Apply after 054. Idempotent (re-running changes nothing). Touches no student, document, payment or workflow row.
--
-- A. Roles. profiles.crm_role: owner | standard → owner | ADMIN (existing 'standard' rows are renamed in place; access is
--    unchanged). Every 052 permanent-Owner lock and the 053 MFA rule stay. There is no staff role and no service or
--    department assignment: fn_is_active_crm_user() is still the only operational gate, for every student.
--    New Owner RPCs: crm_update_user (name), crm_reactivate_user, crm_check_password_reset / crm_record_password_reset
--    (the password itself goes only to Supabase Auth, never to this database).
-- B. system_activity_logs: a structured, Owner-only PROJECTION of the existing backbone (activity_logs, written by every
--    RPC and trigger since 001). Triggers write it in the SAME transaction as the change, so no screen or API path can skip
--    it, and if the entry cannot be written the change rolls back. No foreign keys: names, codes and the actor are
--    snapshots, so deleted students and removed users never erase history.
--      activity_logs insert         → fn_activity_log_project()        (allow-list of actions; anything else is ignored)
--      deleted_students_log insert  → fn_deleted_student_project()     (inside delete_student_permanently)
--      profiles name/phone change   → fn_profile_change_audit()        (also when someone edits their own profile)
--    The log holds what PEOPLE did: changes without a signed-in user (cron, courier webhooks, SQL Editor) are not logged.
--    Never copied: file names, notes, reasons, payment references, tracking / passport / Aadhaar / PAN numbers, passwords.
--    Read = Owner only (RLS + get_system_activity_feed). UPDATE / DELETE / TRUNCATE are refused for every role.
-- C. The backbone's user-management and deletion rows become Owner-only too (Admins could read them through the API).
begin;

-- ---------------------------------------------------------------- A. Owner / Admin
alter table public.profiles drop constraint if exists profiles_crm_role_check;
alter table public.profiles alter column crm_role set default 'admin';
update public.profiles set crm_role = 'admin' where crm_role = 'standard';
alter table public.profiles add constraint profiles_crm_role_check check (crm_role in ('owner', 'admin'));

-- 052 body; only the wording changes.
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
        perform public.fn_raise('OWNER_PROTECTED', 'An Admin can never be promoted to Owner.');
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

-- 052 body with the new role name: a new auth account has no access until the Owner registers it.
create or replace function public.fn_handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_owner boolean := lower(coalesce(new.email, '')) = public.fn_crm_owner_email();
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

-- ---------------------------------------------------------------- B. The log
create table if not exists public.system_activity_logs (
  id            uuid primary key default gen_random_uuid(),
  action        text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  category      text not null check (category in ('student', 'user', 'payment', 'document', 'workflow', 'auth', 'settings')),
  entity_type   text not null,
  entity_id     uuid,
  entity_label  text not null,
  summary       text not null,
  metadata      jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  actor_user_id uuid,
  actor_name    text not null,
  actor_email   text not null,
  actor_role    text not null check (actor_role in ('owner', 'admin')),
  created_at    timestamptz not null default now(),
  search_text   text generated always as (lower(entity_label || ' ' || summary || ' ' || actor_name || ' ' || actor_email)) stored
);
create index if not exists system_activity_logs_created_idx  on public.system_activity_logs (created_at desc, id desc);
create index if not exists system_activity_logs_category_idx on public.system_activity_logs (category, created_at desc);
create index if not exists system_activity_logs_action_idx   on public.system_activity_logs (action, created_at desc);
create index if not exists system_activity_logs_actor_idx    on public.system_activity_logs (actor_user_id, created_at desc);
create index if not exists system_activity_logs_entity_idx   on public.system_activity_logs (entity_id) where entity_id is not null;

create or replace function public.fn_system_activity_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform public.fn_raise('LOG_IMMUTABLE', 'Activity Logs can never be changed or removed.');
  return null;
end $$;
drop trigger if exists trg_system_activity_immutable on public.system_activity_logs;
create trigger trg_system_activity_immutable before update or delete on public.system_activity_logs
  for each row execute function public.fn_system_activity_immutable();
drop trigger if exists trg_system_activity_no_truncate on public.system_activity_logs;
create trigger trg_system_activity_no_truncate before truncate on public.system_activity_logs
  for each statement execute function public.fn_system_activity_immutable();

alter table public.system_activity_logs enable row level security;
revoke all on public.system_activity_logs from public, anon, authenticated, service_role;
grant select on public.system_activity_logs to authenticated, service_role;
drop policy if exists system_activity_logs_select_owner on public.system_activity_logs;
create policy system_activity_logs_select_owner on public.system_activity_logs for select to authenticated
  using ((select public.fn_is_crm_owner()));

/** The ONE writer. The actor is always auth.uid(), resolved here. No signed-in user → nothing is written (null). */
create or replace function public.fn_log_crm_activity(p_action text, p_category text, p_entity_type text, p_entity_id uuid,
  p_entity_label text, p_summary text, p_metadata jsonb default '{}'::jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_name text; v_email text; v_role text; v_meta jsonb; v_id uuid;
begin
  if v_uid is null then return null; end if;
  select coalesce(nullif(trim(p.email), ''), nullif(trim(u.email), '')),
         coalesce(nullif(trim(p.full_name), ''), nullif(trim(u.raw_user_meta_data ->> 'full_name'), '')),
         p.crm_role
    into v_email, v_name, v_role
    from (select v_uid id) me left join public.profiles p on p.id = me.id left join auth.users u on u.id = me.id;

  -- Second line of defence: callers already pass an allow-list, but a secret-looking key is never stored.
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_meta
    from jsonb_each(jsonb_strip_nulls(coalesce(p_metadata, '{}'::jsonb))) e
   where e.key !~* '(password|passwd|secret|token|cipher|passport|aadhaar|pan_n|reference|tracking)';

  insert into public.system_activity_logs (action, category, entity_type, entity_id, entity_label, summary, metadata,
                                           actor_user_id, actor_name, actor_email, actor_role)
  values (p_action, p_category, p_entity_type, p_entity_id,
          left(coalesce(nullif(trim(p_entity_label), ''), 'Unknown'), 300), left(coalesce(nullif(trim(p_summary), ''), p_action), 500), v_meta,
          v_uid, coalesce(v_name, v_email, 'Unknown user'), coalesce(v_email, 'unknown'), coalesce(v_role, 'admin'))
  returning id into v_id;
  return v_id;
end $$;

/** { label: "Name (TRV-…)", meta: { student_id, trv_id, country, university } } */
create or replace function public.fn_activity_student_ref(p_student uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'label', coalesce(nullif(trim(s.full_name), ''), s.first_name) || ' (' || s.student_code || ')',
    'meta', jsonb_build_object('student_id', s.id, 'trv_id', s.student_code, 'country', c.name, 'university', u.name))
    from public.students s
    left join public.universities u on u.id = s.university_id
    left join public.countries c on c.id = u.country_id
   where s.id = p_student
$$;

create or replace function public.fn_activity_words(p text) returns text
language sql immutable set search_path = '' as $$ select replace(coalesce(p, ''), '_', ' ') $$;

/** "INR 50,000" / "USD 512.5" */
create or replace function public.fn_activity_money(p_amount text, p_currency text) returns text
language sql immutable set search_path = '' as $$
  select upper(coalesce(p_currency, '')) || ' ' || rtrim(to_char(p_amount::numeric, 'FM999,999,999,990.99'), '.') where p_amount is not null
$$;

/**
 * activity_logs row → Activity Logs entry, same transaction. One user action should read as one or two entries, so the
 * automatic consequences the backbone also records (fee unlocked / paid, invoice, stage unlocked, dues cleared, the
 * confirmation that comes with logging a payment, the parts of a combined payment, OCR reads, provider courier scans,
 * blocked attempts) are left out. An action that is not listed here is ignored.
 */
create or replace function public.fn_activity_log_project() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  a constant text := new.action;
  d constant jsonb := coalesce(new.details, '{}'::jsonb);
  v_ref jsonb; v_action text; v_category text; v_entity text; v_what text; v_meta jsonb := '{}'::jsonb;
  v_fields text; v_item text; v_step text; v_txn public.payment_transactions; v_refund public.student_refunds; v_user public.profiles;
begin
  if auth.uid() is null then return null; end if;

  -- Users ------------------------------------------------------------------------------------------------------------
  if a in ('user.created', 'user.reactivated', 'user.updated', 'user.password_reset', 'user.removed') then
    select * into v_user from public.profiles where id = new.entity_id;
    perform public.fn_log_crm_activity(a, 'user', 'user', new.entity_id,
      coalesce(nullif(trim(v_user.full_name), ''), 'User') || ' (' || coalesce(v_user.email, 'unknown') || ')',
      case a when 'user.created' then 'Added user ' when 'user.reactivated' then 'Reactivated user ' when 'user.updated' then 'Edited user '
             when 'user.password_reset' then 'Reset the password of ' else 'Removed user ' end
        || coalesce(nullif(trim(v_user.full_name), ''), v_user.email, 'unknown'),
      jsonb_build_object('target_email', v_user.email, 'target_role', v_user.crm_role, 'changed_fields', d -> 'fields'));
    return null;
  end if;
  if a = 'settings.exchange_rate' then
    perform public.fn_log_crm_activity('settings.exchange_rate_updated', 'settings', 'setting', null, 'USD to INR rate',
      'Changed the USD to INR rate from ' || coalesce(d ->> 'from', '—') || ' to ' || coalesce(d ->> 'to', '—'),
      jsonb_build_object('from', d -> 'from', 'to', d -> 'to'));
    return null;
  end if;

  -- Students: everything below belongs to one ------------------------------------------------------------------------
  if new.student_id is null then return null; end if;
  v_fields := (select string_agg(public.fn_activity_words(f), ', ') from jsonb_array_elements_text(
                 case when jsonb_typeof(d -> 'fields') = 'array' then d -> 'fields' else '[]'::jsonb end) f);

  case
  when a = 'student.created' then
    v_action := a; v_category := 'student'; v_entity := 'student'; v_what := 'Added student';
  when a = 'student.updated' then
    v_action := a; v_category := 'student'; v_entity := 'student'; v_what := 'Edited ' || coalesce(v_fields, 'profile');
    v_meta := jsonb_build_object('changed_fields', d -> 'fields');
  when a = 'student.neet_updated' then
    v_action := 'student.updated'; v_category := 'student'; v_entity := 'student'; v_what := 'Edited NEET qualification';
    v_meta := jsonb_build_object('changed_fields', jsonb_build_array('neet_qualification'));
  when a = 'student.status_changed' then
    v_action := a; v_category := 'student'; v_entity := 'student';
    v_what := 'Changed status from ' || public.fn_activity_words(d ->> 'from') || ' to ' || public.fn_activity_words(d ->> 'to');
    v_meta := jsonb_build_object('from', d -> 'from', 'to', d -> 'to');
  when a = 'student.reassigned' then
    v_action := a; v_category := 'student'; v_entity := 'student'; v_what := 'Reassigned to ' || coalesce(d ->> 'to_name', 'nobody');
    v_meta := jsonb_build_object('assigned_to', d -> 'to_name');
  when a = 'student.partner_linked' then
    v_action := a; v_category := 'student'; v_entity := 'student'; v_what := 'Changed the partner link';
  when a = 'student.restored' then
    v_action := a; v_category := 'student'; v_entity := 'student'; v_what := 'Restored the refunded student';
  when a = 'gate0.cleared' then
    v_action := 'student.activated'; v_category := 'workflow'; v_entity := 'student'; v_what := 'Enrollment activated';
  when a = 'student.completed' then
    v_action := a; v_category := 'workflow'; v_entity := 'student'; v_what := 'Workflow completed';
  when a = 'student.refunded' then
    select * into v_refund from public.student_refunds where id = new.entity_id;
    v_action := 'refund.recorded'; v_category := 'payment'; v_entity := 'refund';
    v_what := 'Recorded refund of ' || coalesce(public.fn_activity_money(v_refund.refund_amount::text, v_refund.currency), 'the fees');
    v_meta := jsonb_build_object('amount', v_refund.refund_amount, 'currency', v_refund.currency, 'refund_date', v_refund.refund_date, 'method', v_refund.refund_method);

  -- Payments and fees
  when a in ('payment.logged', 'payment.edited', 'payment.verified', 'payment.rejected', 'payment.deleted') then
    select * into v_txn from public.payment_transactions where id = new.entity_id;
    if a = 'payment.logged' and v_txn.payment_group_id is not null then return null; end if;      -- payment.combined_logged covers it
    if a = 'payment.verified' and (v_txn.payment_group_id is not null and v_txn.created_at = new.created_at
       or exists (select from public.activity_logs l where l.student_id = new.student_id and l.created_at = new.created_at
                     and l.action = 'payment.logged' and l.entity_id = new.entity_id)) then return null; end if;  -- confirmed on save
    v_action := a; v_category := 'payment'; v_entity := 'payment';
    v_item := coalesce((select c.display_name from public.payment_categories c where c.key = coalesce(d ->> 'category', v_txn.category)), d ->> 'fee_name', 'Payment');
    v_what := case a when 'payment.logged' then 'Logged payment of ' when 'payment.edited' then 'Edited payment, now ' when 'payment.verified' then 'Confirmed payment of '
                     when 'payment.rejected' then 'Rejected payment of ' else 'Deleted payment of ' end
              || coalesce(public.fn_activity_money(d ->> 'amount', d ->> 'currency'), '—') || ' · ' || v_item;
    v_meta := jsonb_build_object('fee', v_item, 'amount', d -> 'amount', 'currency', d -> 'currency', 'amount_usd', d -> 'amount_usd', 'amount_inr', d -> 'amount_inr',
                                 'method', coalesce(d ->> 'method', v_txn.payment_method::text));
  when a = 'payment.combined_logged' then
    v_action := a; v_category := 'payment'; v_entity := 'payment';
    select string_agg(c.display_name, ', ' order by c.display_name) into v_item from public.payment_categories c
     where c.key in (select jsonb_array_elements_text(d -> 'categories'));
    v_what := 'Logged combined payment · ' || coalesce(v_item, 'several fees');
    v_meta := jsonb_build_object('categories', d -> 'categories', 'payment_ids', d -> 'payment_ids', 'payments',
      (select jsonb_agg(jsonb_build_object('category', t.category, 'amount', t.amount, 'currency', t.currency) order by t.category)
         from public.payment_transactions t where t.payment_group_id = (d ->> 'payment_group_id')::uuid));
  when a in ('fee.amount_revised', 'fee.terms_updated') then
    v_action := 'fee.updated'; v_category := 'payment'; v_entity := 'fee'; v_item := coalesce(d ->> 'name', 'Fee');
    v_what := 'Changed ' || v_item || ' to ' || coalesce(public.fn_activity_money(coalesce(d ->> 'revised_amount', d ->> 'amount'), d ->> 'currency'), '—');
    v_meta := jsonb_build_object('fee', v_item, 'previous_amount', d -> 'previous_amount', 'amount', coalesce(d -> 'revised_amount', d -> 'amount'),
                                 'currency', d -> 'currency', 'payment_type', d -> 'payment_type', 'discount_inr', d -> 'discount_inr');

  -- Documents (titles only: a file name may contain an identity number)
  when a in ('dms.uploaded', 'dms.replaced', 'document.uploaded', 'travel.ticket_uploaded', 'visa.document_uploaded',
             'travel.ticket_removed', 'visa.document_removed', 'travel.ticket_updated', 'visa.document_updated',
             'neet.scorecard_uploaded', 'neet.scorecard_replaced', 'document.requested', 'document.approved', 'document.rejected') then
    v_category := 'document'; v_entity := 'document';
    v_item := case when a like 'travel.%' then 'Flight Ticket' when a like 'visa.%' then 'Visa' when a like 'neet.%' then 'NEET Scorecard'
                   else coalesce(d ->> 'title', d ->> 'name', 'Document') end;
    v_action := case when a in ('dms.replaced', 'neet.scorecard_replaced') or d ->> 'replaced' = 'true' then 'document.replaced'
                     when a like '%uploaded' then 'document.uploaded' when a like '%removed' then 'document.deleted'
                     when a like '%updated' then 'document.details_updated' else a end;
    v_what := case v_action when 'document.uploaded' then 'Uploaded ' when 'document.replaced' then 'Replaced ' when 'document.deleted' then 'Removed '
                            when 'document.details_updated' then 'Edited the details of ' when 'document.requested' then 'Requested '
                            when 'document.approved' then 'Approved ' else 'Rejected ' end || v_item;
    v_meta := jsonb_build_object('document', v_item, 'changed_fields', d -> 'fields');
  when a = 'parent_ocr.verified' then
    v_action := 'document.ocr_verified'; v_category := 'document'; v_entity := 'document';
    v_item := initcap(coalesce(d ->> 'person_role', '')) || ' ' || case d ->> 'document_type' when 'pan' then 'PAN' else initcap(d ->> 'document_type') end;
    v_what := 'Verified the details read from ' || v_item; v_meta := jsonb_build_object('document', v_item, 'changed_fields', d -> 'fields');
  when a = 'neet.record_updated' then
    v_action := a; v_category := 'document'; v_entity := 'neet_record'; v_what := 'Edited the NEET record' || coalesce(' (' || v_fields || ')', '');
    v_meta := jsonb_build_object('changed_fields', d -> 'fields');
  when a in ('neet.credentials_created', 'neet.credentials_updated') then
    v_action := a; v_category := 'document'; v_entity := 'neet_credentials';
    v_what := case when a like '%created' then 'Saved' else 'Changed' end || ' the NEET login'; v_meta := jsonb_build_object('changed_fields', d -> 'fields');
  when a = 'affidavit.generated' then
    v_action := a; v_category := 'document'; v_entity := 'affidavit'; v_item := coalesce(d ->> 'name', 'affidavit');
    v_what := 'Generated ' || v_item || ' v' || coalesce(d ->> 'version', '1');
    v_meta := jsonb_build_object('affidavit', v_item, 'template', d -> 'template', 'version', d -> 'version');
  when a = 'affidavit_profile.saved' then
    v_action := 'affidavit.details_saved'; v_category := 'document'; v_entity := 'affidavit';
    v_what := 'Saved ' || coalesce(d ->> 'person', 'person') || ' details for affidavits';
    v_meta := jsonb_build_object('person', d -> 'person', 'changed_fields', d -> 'fields');
  when a in ('courier.shipment_created', 'courier.manual_update') then
    v_action := a; v_category := 'document'; v_entity := 'courier';
    v_what := case when a like '%created' then 'Dispatched documents by ' else 'Updated the courier status with ' end || coalesce(d ->> 'courier', 'courier');
    v_meta := jsonb_build_object('courier', d -> 'courier', 'documents', d -> 'documents', 'from', d -> 'from', 'to', d -> 'to');

  -- Workflow
  when a in ('step.completed', 'step.not_applicable') then
    v_action := a; v_category := 'workflow'; v_entity := 'step'; v_item := coalesce(d ->> 'name', 'Step');
    v_what := case when a = 'step.completed' then 'Completed step ' else 'Marked not applicable: ' end || v_item;
    v_meta := jsonb_build_object('step', v_item, 'stage_number', d -> 'stage_number');
  when a = 'dms.status_updated' then
    -- Checklist layouts: only the numbered steps; a document's own status follows its upload, which is logged already.
    select i.step_code into v_step from public.student_dms_items i where i.id = new.entity_id;
    if v_step is null then return null; end if;
    v_action := case when d ->> 'to' = 'completed' then 'step.completed' when d ->> 'to' = 'not_applicable' then 'step.not_applicable'
                     when d ->> 'from' = 'completed' then 'step.reopened' end;
    if v_action is null then return null; end if;
    v_category := 'workflow'; v_entity := 'step'; v_item := coalesce(d ->> 'title', 'Step');
    v_what := case v_action when 'step.completed' then 'Completed step ' when 'step.reopened' then 'Reopened step ' else 'Marked not applicable: ' end || v_item;
    v_meta := jsonb_build_object('step', v_item, 'step_code', v_step, 'from', d -> 'from', 'to', d -> 'to');
  when a = 'stage.completed' then
    v_action := a; v_category := 'workflow'; v_entity := 'stage'; v_item := coalesce(d ->> 'stage_name', 'Stage ' || (d ->> 'stage_number'));
    v_what := 'Completed stage ' || v_item; v_meta := jsonb_build_object('stage', v_item, 'stage_number', d -> 'stage_number');
  when a in ('interview.scheduled', 'interview.rescheduled', 'interview.completed', 'interview.no_show', 'interview.cancelled') then
    v_action := a; v_category := 'workflow'; v_entity := 'interview'; v_item := initcap(public.fn_activity_words(coalesce(d ->> 'kind', 'interview')));
    v_what := v_item || ' ' || public.fn_activity_words(split_part(a, '.', 2));
    v_meta := jsonb_build_object('kind', d -> 'kind', 'scheduled_at', coalesce(d -> 'scheduled_at', d -> 'to'), 'previous_at', d -> 'from');
  when a = 'student.test_schedule_updated' then
    v_action := 'test_schedule.updated'; v_category := 'workflow'; v_entity := 'student';
    v_what := 'Test schedule set to ' || coalesce(nullif(public.fn_activity_words(d ->> 'to'), ''), 'not scheduled');
    v_meta := jsonb_build_object('from', d -> 'from', 'to', d -> 'to', 'scheduled_at', d -> 'at_to');
  when a = 'timeline.visa_duration_set' then
    v_action := a; v_category := 'workflow'; v_entity := 'student'; v_what := 'Set visa processing time to ' || (d ->> 'new_days') || ' days';
    v_meta := jsonb_build_object('from', d -> 'previous_days', 'to', d -> 'new_days');
  when a in ('departure.itinerary_saved', 'departure.itinerary_corrected') then
    v_action := a; v_category := 'workflow'; v_entity := 'itinerary';
    v_what := case when a like '%saved' then 'Saved' else 'Corrected' end || ' the flight itinerary'; v_meta := jsonb_build_object('version', d -> 'version');
  else return null;
  end case;

  v_ref := public.fn_activity_student_ref(new.student_id);
  perform public.fn_log_crm_activity(v_action, v_category, v_entity, new.entity_id, v_ref ->> 'label',
    v_what || case when v_action = 'student.created' then ' ' || coalesce(v_ref ->> 'label', '') else '' end,
    coalesce(v_ref -> 'meta', jsonb_build_object('student_id', new.student_id)) || jsonb_strip_nulls(v_meta));
  return null;
end $$;

drop trigger if exists trg_activity_logs_project on public.activity_logs;
create trigger trg_activity_logs_project after insert on public.activity_logs
  for each row execute function public.fn_activity_log_project();

-- delete_student_permanently writes deleted_students_log before it deletes anything; this entry goes in with it.
create or replace function public.fn_deleted_student_project() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.fn_log_crm_activity('student.deleted', 'student', 'student', new.student_id_snapshot,
    new.student_name || coalesce(' (' || new.trv_id || ')', ''),
    'Permanently deleted student ' || new.student_name || coalesce(' (' || new.trv_id || ')', ''),
    jsonb_build_object('student_id', new.student_id_snapshot, 'trv_id', new.trv_id, 'country', new.country_name, 'university', new.university_name));
  return null;
end $$;
drop trigger if exists trg_deleted_students_log_project on public.deleted_students_log;
create trigger trg_deleted_students_log_project after insert on public.deleted_students_log
  for each row execute function public.fn_deleted_student_project();

-- Deletions from before 055 (each student is deleted once, so entity_id is the guard on a re-run).
insert into public.system_activity_logs (action, category, entity_type, entity_id, entity_label, summary, metadata,
                                         actor_user_id, actor_name, actor_email, actor_role, created_at)
select 'student.deleted', 'student', 'student', l.student_id_snapshot,
       l.student_name || coalesce(' (' || l.trv_id || ')', ''),
       'Permanently deleted student ' || l.student_name || coalesce(' (' || l.trv_id || ')', ''),
       jsonb_strip_nulls(jsonb_build_object('student_id', l.student_id_snapshot, 'trv_id', l.trv_id, 'country', l.country_name,
                                            'university', l.university_name, 'backfilled', true)),
       l.deleted_by_user_id, l.deleted_by_name, l.deleted_by_email,
       case when lower(l.deleted_by_email) = public.fn_crm_owner_email() then 'owner' else 'admin' end, l.deleted_at
  from public.deleted_students_log l
 where not exists (select from public.system_activity_logs s where s.action = 'student.deleted' and s.entity_id = l.student_id_snapshot);

-- A display name is what the log shows, so every change of one is recorded, whoever makes it (clients may edit their own).
create or replace function public.fn_profile_change_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (null, (select id from public.profiles where id = auth.uid()), public.current_app_role(), 'user.updated', 'user', new.id,
          jsonb_build_object('fields', to_jsonb(array_remove(array[
            case when new.full_name is distinct from old.full_name then 'full_name' end,
            case when new.phone is distinct from old.phone then 'phone' end], null))));
  return null;
end $$;
drop trigger if exists trg_profiles_change_audit on public.profiles;
create trigger trg_profiles_change_audit after update of full_name, phone on public.profiles for each row
  when (old.status = 'active' and new.status = 'active'
        and (old.full_name is distinct from new.full_name or old.phone is distinct from new.phone))
  execute function public.fn_profile_change_audit();

-- ---------------------------------------------------------------- Owner user management
/** Deletes a user's Auth sessions and refresh tokens where this database can reach them (from 052's crm_remove_user). */
create or replace function public.fn_crm_revoke_sessions(p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if to_regclass('auth.refresh_tokens') is not null then
    execute 'delete from auth.refresh_tokens where user_id::text = $1' using p_user_id::text;
  end if;
  if to_regclass('auth.sessions') is not null then
    execute 'delete from auth.sessions where user_id = $1' using p_user_id;
  end if;
exception when others then
  raise warning '055: session purge skipped (%).', sqlstate;
end $$;

/** The Admin account an Owner action targets, locked. The Owner's own row is never managed here (except its name). */
create or replace function public.fn_crm_managed_user(p_user_id uuid) returns public.profiles
language plpgsql security definer set search_path = '' as $$
declare v_row public.profiles;
begin
  perform public.fn_require_crm_owner();
  select * into v_row from public.profiles where id = p_user_id for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'User not found.'); end if;
  if v_row.crm_role = 'owner' or lower(v_row.email) = public.fn_crm_owner_email() then
    perform public.fn_raise('OWNER_PROTECTED', 'The permanent Owner account cannot be changed here.');
  end if;
  return v_row;
end $$;

create or replace function public.fn_crm_user_row(p public.profiles) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'full_name', p.full_name, 'email', p.email, 'role', p.crm_role, 'status', p.status,
                            'created_at', p.created_at, 'created_by', p.created_by, 'removed_at', p.removed_at, 'removed_by', p.removed_by)
$$;

-- 052: the role is ALWAYS admin. Registering a user who is already active only refreshes the name (no second "created").
create or replace function public.crm_register_user(p_user_id uuid, p_full_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row public.profiles; v_name text := nullif(trim(coalesce(p_full_name, '')), ''); v_reactivated boolean; v_was_active boolean;
begin
  v_row := public.fn_crm_managed_user(p_user_id);
  if v_name is null or length(v_name) > 120 then
    perform public.fn_raise('VALIDATION_FAILED', 'Enter the user''s full name (max 120 characters).');
  end if;
  v_was_active := v_row.status = 'active';
  v_reactivated := v_row.status = 'removed' and v_row.removed_by is not null;  -- removed by the Owner (not a new account)

  update public.profiles
     set full_name = v_name, status = 'active', crm_role = 'admin', created_by = coalesce(created_by, auth.uid())
   where id = p_user_id returning * into v_row;

  if not v_was_active then
    insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
    values (null, auth.uid(), public.current_app_role(),
            case when v_reactivated then 'user.reactivated' else 'user.created' end, 'user', p_user_id, jsonb_build_object('role', 'admin'));
  end if;
  return public.fn_crm_user_row(v_row) || jsonb_build_object('reactivated', v_reactivated);
end $$;

/** Edits the display name (the Owner's own included). The email is the sign-in and never changes; roles are never assignable. */
create or replace function public.crm_update_user(p_user_id uuid, p_full_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row public.profiles; v_name text := nullif(trim(coalesce(p_full_name, '')), '');
begin
  perform public.fn_require_crm_owner();
  if v_name is null or length(v_name) not between 2 and 120 then
    perform public.fn_raise('VALIDATION_FAILED', 'Enter the user''s full name (2 to 120 characters).');
  end if;
  select * into v_row from public.profiles where id = p_user_id for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'User not found.'); end if;
  if v_row.status <> 'active' then perform public.fn_raise('INVALID_STATE', 'Reactivate this user before editing them.'); end if;
  update public.profiles set full_name = v_name where id = p_user_id returning * into v_row;  -- trg_profiles_change_audit logs it
  return public.fn_crm_user_row(v_row);
end $$;

/** Gives a removed user their access back. The server lifts the Supabase Auth ban. */
create or replace function public.crm_reactivate_user(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row public.profiles := public.fn_crm_managed_user(p_user_id);
begin
  if v_row.status = 'active' then return public.fn_crm_user_row(v_row) || jsonb_build_object('already_active', true); end if;
  if v_row.removed_by is null then
    perform public.fn_raise('INVALID_STATE', 'This account was never added by the Owner. Add it as a new user instead.');
  end if;
  update public.profiles set status = 'active' where id = p_user_id returning * into v_row;
  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (null, auth.uid(), public.current_app_role(), 'user.reactivated', 'user', p_user_id, '{}'::jsonb);
  return public.fn_crm_user_row(v_row) || jsonb_build_object('already_active', false);
end $$;

/** Before the server sets a new password in Supabase Auth: may the caller do it for this user? */
create or replace function public.crm_check_password_reset(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row public.profiles := public.fn_crm_managed_user(p_user_id);
begin
  if v_row.status <> 'active' then perform public.fn_raise('INVALID_STATE', 'Reactivate this user before resetting their password.'); end if;
  return public.fn_crm_user_row(v_row);
end $$;

/** After Supabase Auth accepted the new password: signs the user out everywhere and logs the reset (never the password). */
create or replace function public.crm_record_password_reset(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row public.profiles := public.fn_crm_managed_user(p_user_id);
begin
  perform public.fn_crm_revoke_sessions(p_user_id);
  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (null, auth.uid(), public.current_app_role(), 'user.password_reset', 'user', p_user_id, '{}'::jsonb);
  return public.fn_crm_user_row(v_row);
end $$;

create or replace function public.crm_remove_user(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row public.profiles := public.fn_crm_managed_user(p_user_id);
begin
  if v_row.status = 'removed' then
    return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'removed_at', v_row.removed_at, 'already_removed', true);
  end if;
  update public.profiles set status = 'removed', removed_at = now(), removed_by = auth.uid()
   where id = p_user_id returning * into v_row;
  perform public.fn_crm_revoke_sessions(p_user_id);
  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (null, auth.uid(), public.current_app_role(), 'user.removed', 'user', p_user_id, '{}'::jsonb);
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'removed_at', v_row.removed_at, 'already_removed', false);
end $$;

-- 001 / 026: changes a user's legacy department label. Unused by the app, but any Admin could call it on anyone.
create or replace function public.admin_set_profile_role(p_user_id uuid, p_role public.app_role, p_is_active boolean default true) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.fn_require_crm_owner();
  update public.profiles set role = p_role where id = p_user_id;  -- is_active follows status (052 guard)
  if not found then perform public.fn_raise('NOT_FOUND', 'Profile not found.'); end if;
  perform public.fn_log_activity(null, 'profile.role_changed', 'profile', p_user_id, jsonb_build_object('role', p_role));
end $$;

-- ---------------------------------------------------------------- The reader
/**
 * One page, newest first, plus what the filters need: `counts` per category under the other filters, and everyone who
 * appears in the log. SECURITY INVOKER (RLS applies) and it refuses non-owners outright, so an Admin gets FORBIDDEN, not
 * an empty page. [p_from, p_until) are instants; the search is a plain substring match (no LIKE patterns).
 */
create or replace function public.get_system_activity_feed(p_category text default null, p_action text default null, p_actor uuid default null,
  p_from timestamptz default null, p_until timestamptz default null, p_search text default null, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare v_term text := lower(nullif(trim(coalesce(p_search, '')), '')); v jsonb;
begin
  perform public.fn_require_crm_owner();
  with base as (
    select l.* from public.system_activity_logs l
     where (p_action is null or l.action = p_action)
       and (p_actor is null or l.actor_user_id = p_actor)
       and (p_from is null or l.created_at >= p_from)
       and (p_until is null or l.created_at < p_until)
       and (v_term is null or strpos(l.search_text, v_term) > 0)
  ), page as (
    select * from base b where p_category is null or b.category = p_category
     order by b.created_at desc, b.id desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from base b where p_category is null or b.category = p_category),
    'counts', (select coalesce(jsonb_object_agg(c.category, c.n), '{}'::jsonb) from (select category, count(*) n from base group by 1) c),
    'actors', (select coalesce(jsonb_agg(jsonb_build_object('id', x.actor_user_id, 'name', x.actor_name, 'email', x.actor_email) order by x.actor_name, x.actor_email), '[]'::jsonb)
                 from (select distinct on (actor_user_id) actor_user_id, actor_name, actor_email from public.system_activity_logs
                        where actor_user_id is not null order by actor_user_id, created_at desc) x),
    'rows', (select coalesce(jsonb_agg(to_jsonb(p) - 'search_text' order by p.created_at desc, p.id desc), '[]'::jsonb) from page p)) into v;
  return v;
end $$;

-- ---------------------------------------------------------------- C. The backbone's Owner-only rows
alter policy activity_logs_select on public.activity_logs using (
  (select public.is_staff()) and ((entity_type not in ('user', 'profile') and action <> 'student.deleted') or (select public.fn_is_crm_owner())));

-- ---------------------------------------------------------------- Grants
revoke all on function public.fn_profiles_guard(), public.fn_system_activity_immutable(), public.fn_activity_log_project(),
  public.fn_deleted_student_project(), public.fn_profile_change_audit(), public.fn_activity_student_ref(uuid), public.fn_activity_words(text),
  public.fn_activity_money(text, text), public.fn_log_crm_activity(text, text, text, uuid, text, text, jsonb),
  public.fn_crm_revoke_sessions(uuid), public.fn_crm_managed_user(uuid), public.fn_crm_user_row(public.profiles)
  from public, anon, authenticated;
revoke all on function public.crm_register_user(uuid, text), public.crm_update_user(uuid, text), public.crm_reactivate_user(uuid),
  public.crm_check_password_reset(uuid), public.crm_record_password_reset(uuid), public.crm_remove_user(uuid),
  public.get_system_activity_feed(text, text, uuid, timestamptz, timestamptz, text, int, int) from public, anon;
grant execute on function public.crm_register_user(uuid, text), public.crm_update_user(uuid, text), public.crm_reactivate_user(uuid),
  public.crm_check_password_reset(uuid), public.crm_record_password_reset(uuid), public.crm_remove_user(uuid),
  public.get_system_activity_feed(text, text, uuid, timestamptz, timestamptz, text, int, int) to authenticated;

commit;
