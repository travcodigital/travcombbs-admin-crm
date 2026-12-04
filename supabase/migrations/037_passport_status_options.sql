-- 037 · Passport Status options: No Passport · Applied · Active · Renewal Required.
-- Idempotent and data-preserving. Only students.passport_status changes; no workflow, DMS, payment or activity row is touched.
--
--   A. students_passport_status_check accepts the four CRM values (no_passport | applied | active | renewal_required).
--      The legacy 'pending' value stays accepted so an older client can never fail a save; the app normalises it to
--      No Passport on read and never writes it again.
--   B. Existing 'pending' rows become 'no_passport' (same meaning: the student has no usable passport yet). Every other
--      value (applied, renewal_required, null = not recorded) is kept exactly as it is.
--   C. The column comment documents the values. The audit trigger (fn_students_audit_update) is unchanged; the
--      backfill runs with it disabled so the one-time remap does not write synthetic "profile edited" activity.
begin;

alter table public.students drop constraint if exists students_passport_status_check;
alter table public.students add constraint students_passport_status_check
  check (passport_status is null or passport_status in ('no_passport', 'applied', 'active', 'renewal_required', 'pending'));

do $$
declare
  trg text;
  silenced text[];
begin
  if exists (select from public.students where passport_status = 'pending') then
    -- Silence the enabled user-level triggers only for this remap (the audit trigger would log it as a staff edit),
    -- then re-enable exactly those (a trigger that was already disabled stays disabled).
    select coalesce(array_agg(tgname), '{}') into silenced
    from pg_trigger where tgrelid = 'public.students'::regclass and not tgisinternal and tgenabled <> 'D';
    foreach trg in array silenced loop
      execute format('alter table public.students disable trigger %I', trg);
    end loop;
    update public.students set passport_status = 'no_passport' where passport_status = 'pending';
    foreach trg in array silenced loop
      execute format('alter table public.students enable trigger %I', trg);
    end loop;
  end if;
end $$;

comment on column public.students.passport_status is
  '037: no_passport | applied | active | renewal_required (null = not recorded; legacy pending = no_passport).';

commit;
