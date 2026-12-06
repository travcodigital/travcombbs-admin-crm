-- 048 · Process Timeline — automated deadlines, reminders and delay tracking.
-- Idempotent and additive: no student, checklist item, file, payment, fee, visa record or activity row is changed.
-- All calendar-day maths is in the business time zone Asia/Kolkata (IST): a timestamp becomes an IST calendar date
-- (fn_ist_date) and deadlines are whole calendar days. src/lib/process-timeline-model.ts implements the identical rules.
--
--   A. Rules are workflow configuration. workflow_timeline_rules(layout = the workflow code, dms_layouts.code) lists the
--      deadline steps of a workflow. Only georgia_v2 is seeded (15 steps + the Stage 1 nine-day window); russia_v1 and
--      legacy have no rows, so their students get no steps, deadlines, reminders or events. A future country is data only.
--      A rule says how it completes (completion_source):
--        payment  — the real Payments record of payment_category: 'first_payment' = earliest verified payment's paid_at,
--                   'settled' = the fee is settled (paid / waived / amount_paid >= amount) at the latest verified paid_at;
--        dms_step — the georgia_v2 root checklist step (student_dms_steps.step_code) reaches 'completed'; the moment is the
--                   latest "→ completed" activity line of the step's counted items (fallback: current file upload, then
--                   item updated_at). Visa Received completes through the 047 document link (current visa record);
--        stage    — every applicable step rule of the stage is complete (stage window; completes at the latest of them).
--      and when it is due: anchor_rule_code's completion (IST date) + offset_days, or + the anchor row's
--      visa_processing_days (10 | 15 | 30) for Visa Received. A rule without an anchor is the trigger (Initial Payment).
--      Hostel, Insurance and Bank Statement are deliberately NOT rules: they never block, trigger or remind here (their
--      checklist items are unchanged). Exceptions: a rule whose step code is excluded for the student's university
--      (025: DTMU / TSMU / TMA skip EQE Application) or whose payment category is excluded (Second Instalment) is
--      not applicable; a dependent of a skipped rule is anchored where the skipped rule would have started (its own
--      anchor), so EQE-exempt students run First Instalment → Application Letter (+7 days).
--   B. Runtime. student_timeline_steps = one row per (student, rule) with activation, trigger / due / completion IST dates
--      and delay_days (0 when on or before the due date, else completed − due; kept with the row). A completed
--      checklist step stays completed here (completion is permanent); payment steps follow the payment record, so a
--      corrected payment date moves its completion and every downstream due date (never another step's completion).
--      student_timeline_reminders: persistent reminders with a unique guard (student, type, dedupe_key) so a reminder
--      is generated once and never again after Done. Ministry Decree received → 'ministry_decree_bank_statement'
--      (persistent modal) unless Bank Statement is already complete. The daily sweep adds 'step_due_today' /
--      'step_overdue' admin reminders (one per step and due date; resolved when the step completes or the deadline moves).
--      student_timeline_events: append-only audit (actor + time) of every activation, deadline (re)calculation,
--      completion, reminder and overdue mark. All three cascade with the student (delete_student_permanently).
--   C. Sync. fn_sync_student_timeline(student) recomputes a student's rows from the real CRM records and logs the
--      differences. Deferred constraint triggers on payment_transactions, student_fees and student_dms_items (status /
--      archive) run it in the SAME transaction, after 047's document-link sync, so a payment, upload, test-schedule
--      update or visa record activates / completes steps with no extra click. set_visa_processing_days stores the Visa
--      Duration on the Visa Application timeline row (linked to the VISA_APPLICATION checklist step) and recalculates.
--   D. Daily overdue tracking. Status is always computed against today in IST (fn_timeline_status / v_student_timeline_steps),
--      so overdue counts move every day without anyone opening a profile. fn_sync_overdue_timeline_events(today) —
--      service role only, called by /api/cron/timeline-sweep — records one 'task_marked_overdue' per step per IST day
--      and the due / overdue reminders, idempotently.
--   E. Backfill. Every provisioned georgia_v2 student is synced once from the real payments, checklist history and visa
--      records (no date is invented; a step without evidence stays open). One 'timeline_backfilled' event per student.
--      Ministry Decree reminders are generated retroactively only where Bank Statement is still missing, so students
--      whose bank statement is already on file are not interrupted.
--   F. Realtime publishes the three runtime tables (RLS still applies).
begin;

-- ---------------------------------------------------------------- Helpers (IST calendar days)
create or replace function public.fn_ist_date(p_at timestamptz) returns date
language sql stable set search_path='' as $$ select (p_at at time zone 'Asia/Kolkata')::date $$;
create or replace function public.fn_ist_today() returns date
language sql stable set search_path='' as $$ select (now() at time zone 'Asia/Kolkata')::date $$;

-- not_applicable · not_started · awaiting_input (activated, no deadline yet: Visa Duration missing) · upcoming ·
-- due_today · overdue · completed_on_time · completed_late. Mirrors timelineStatus() in process-timeline-model.ts.
create or replace function public.fn_timeline_status(p_applicable boolean, p_activated boolean, p_due date, p_completed date, p_today date)
returns text language sql immutable set search_path='' as $$
  select case
    when not coalesce(p_applicable,true) then 'not_applicable'
    when p_completed is not null then case when p_due is not null and p_completed > p_due then 'completed_late' else 'completed_on_time' end
    when not coalesce(p_activated,false) then 'not_started'
    when p_due is null then 'awaiting_input'
    when p_today < p_due then 'upcoming'
    when p_today = p_due then 'due_today'
    else 'overdue' end
$$;
create or replace function public.fn_timeline_overdue_days(p_due date, p_completed date, p_today date) returns integer
language sql immutable set search_path='' as $$
  select case when p_completed is null and p_due is not null and p_today > p_due then p_today - p_due else 0 end
$$;

-- ---------------------------------------------------------------- A. Rules (workflow configuration)
create table if not exists public.workflow_timeline_rules (
  layout                        text not null references public.dms_layouts(code) on delete cascade,
  rule_code                     text not null check (rule_code ~ '^[A-Z0-9_]+$'),
  rule_kind                     text not null default 'step' check (rule_kind in ('step','stage_window')),
  stage_number                  integer not null check (stage_number between 1 and 6),
  step_order                    integer check (step_order > 0),
  eval_order                    integer not null,
  title                         text not null check (trim(title) <> ''),
  step_code                     text,
  completion_source             text not null check (completion_source in ('payment','dms_step','stage')),
  payment_category              text references public.payment_categories(key),
  payment_completion            text check (payment_completion in ('first_payment','settled')),
  anchor_rule_code              text,
  offset_days                   integer not null default 0 check (offset_days between 0 and 365),
  offset_source                 text not null default 'fixed' check (offset_source in ('fixed','anchor_visa_processing_days')),
  captures_visa_duration        boolean not null default false,
  completion_reminder_type      text check (completion_reminder_type ~ '^[a-z0-9_]+$'),
  completion_reminder_title     text,
  completion_reminder_message   text,
  completion_reminder_unless_step text,
  is_active                     boolean not null default true,
  created_at                    timestamptz not null default now(),
  updated_at                    timestamptz not null default now(),
  primary key (layout, rule_code),
  constraint workflow_timeline_rules_eval_key unique (layout, eval_order),
  constraint workflow_timeline_rules_anchor_fkey foreign key (layout, anchor_rule_code) references public.workflow_timeline_rules(layout, rule_code),
  constraint workflow_timeline_rules_kind_check check ((rule_kind = 'step') = (step_order is not null) and (rule_kind = 'stage_window') = (completion_source = 'stage')),
  constraint workflow_timeline_rules_payment_check check ((completion_source = 'payment') = (payment_category is not null and payment_completion is not null)),
  constraint workflow_timeline_rules_step_check check (completion_source <> 'dms_step' or step_code is not null),
  constraint workflow_timeline_rules_anchor_check check (anchor_rule_code is not null or (offset_days = 0 and offset_source = 'fixed')),
  constraint workflow_timeline_rules_reminder_check check ((completion_reminder_type is null) = (completion_reminder_title is null)
    and (completion_reminder_type is null) = (completion_reminder_message is null))
);
create unique index if not exists workflow_timeline_rules_step_order_key on public.workflow_timeline_rules(layout, step_order) where step_order is not null;
comment on table public.workflow_timeline_rules is '048: Process Timeline deadline rules per workflow (layout = dms_layouts.code). A workflow without rows has no timeline.';
comment on column public.workflow_timeline_rules.anchor_rule_code is '048: due = this rule''s completion (IST date) + offset; null = trigger rule (activates on its own completion).';
comment on column public.workflow_timeline_rules.offset_source is '048: fixed = offset_days; anchor_visa_processing_days = the anchor row''s visa_processing_days (10 | 15 | 30).';

insert into public.workflow_timeline_rules(layout,rule_code,rule_kind,stage_number,step_order,eval_order,title,step_code,completion_source,
  payment_category,payment_completion,anchor_rule_code,offset_days,offset_source,captures_visa_duration,
  completion_reminder_type,completion_reminder_title,completion_reminder_message,completion_reminder_unless_step) values
 ('georgia_v2','INITIAL_PAYMENT','step',1,1,10,'Initial Payment','INITIAL_PAYMENT','payment','admission_fee','first_payment',null,0,'fixed',false,null,null,null,null),
 ('georgia_v2','DOCUMENT_COLLECTION','step',1,2,20,'Document Collection','DOCUMENT_COLLECTION','dms_step',null,null,'INITIAL_PAYMENT',0,'fixed',false,null,null,null,null),
 ('georgia_v2','APPLICATION_SUBMISSION','step',1,3,30,'Application Submission','APPLICATION_SUBMISSION','dms_step',null,null,'INITIAL_PAYMENT',0,'fixed',false,null,null,null,null),
 ('georgia_v2','TEST_SCHEDULE','step',1,4,40,'Test Schedule','TEST_SCHEDULE','dms_step',null,null,'INITIAL_PAYMENT',7,'fixed',false,null,null,null,null),
 ('georgia_v2','DEMAND_NOTE','step',1,5,50,'Demand Note','DEMAND_NOTE','dms_step',null,null,'INITIAL_PAYMENT',7,'fixed',false,null,null,null,null),
 ('georgia_v2','STAGE_1_WINDOW','stage_window',1,null,55,'Stage 1 · Onboarding',null,'stage',null,null,'INITIAL_PAYMENT',9,'fixed',false,null,null,null,null),
 ('georgia_v2','FIRST_INSTALMENT','step',2,6,60,'First Instalment','PAYMENT_PROCESSING','payment','first_instalment','settled','STAGE_1_WINDOW',10,'fixed',false,null,null,null,null),
 ('georgia_v2','EQE_APPLICATION','step',3,7,70,'EQE Application','EQE_APPLICATION','dms_step',null,null,'FIRST_INSTALMENT',0,'fixed',false,null,null,null,null),
 ('georgia_v2','APPLICATION_LETTER','step',3,8,80,'Application Letter','APPLICATION_LETTER','dms_step',null,null,'EQE_APPLICATION',7,'fixed',false,null,null,null,null),
 ('georgia_v2','EQE_DOCUMENT','step',3,9,90,'EQE Document','EQE_DOCUMENT','dms_step',null,null,'APPLICATION_LETTER',7,'fixed',false,null,null,null,null),
 ('georgia_v2','MINISTRY_DECREE','step',3,10,100,'Ministry Decree','MINISTRY_DECREE','dms_step',null,null,'EQE_DOCUMENT',7,'fixed',false,
   'ministry_decree_bank_statement','Ministry Decree Received',
   'The Ministry Decree has been received successfully. Please collect the student''s parents'' Bank Statement and keep it ready for the next processing requirements.','BANK_STATEMENT'),
 ('georgia_v2','RECTOR','step',3,11,110,'Rector Decree','RECTOR','dms_step',null,null,'MINISTRY_DECREE',7,'fixed',false,null,null,null,null),
 ('georgia_v2','INVITATION_LETTER','step',3,12,120,'Invitation Letter','INVITATION_LETTER','dms_step',null,null,'RECTOR',7,'fixed',false,null,null,null,null),
 ('georgia_v2','VISA_APPLICATION','step',4,13,130,'Visa Application','VISA_APPLICATION','dms_step',null,null,'INVITATION_LETTER',1,'fixed',true,null,null,null,null),
 ('georgia_v2','VISA_RECEIVED','step',5,14,140,'Visa Received','VISA_RECEIVED','dms_step',null,null,'VISA_APPLICATION',0,'anchor_visa_processing_days',false,null,null,null,null),
 ('georgia_v2','SECOND_INSTALMENT','step',6,15,150,'Second Instalment','SECOND_INSTALMENT_TRC_DOCUMENTATION','payment','second_instalment','settled','VISA_RECEIVED',10,'fixed',false,null,null,null,null)
on conflict (layout, rule_code) do nothing;

-- Configuration must match the real workflow: codes exist, anchors are evaluated first, windows after their stage.
do $$ declare bad text; begin
  select string_agg(r.layout||'/'||r.rule_code||' → '||coalesce(r.step_code,r.completion_reminder_unless_step),', ') into bad
    from public.workflow_timeline_rules r
   where (r.step_code is not null and not exists(select from public.dms_item_templates t
            where t.layout=r.layout and t.code=r.step_code and t.parent_template_id is null))
      or (r.completion_reminder_unless_step is not null and not exists(select from public.dms_item_templates t
            where t.layout=r.layout and t.code=r.completion_reminder_unless_step and t.parent_template_id is null));
  if bad is not null then raise exception '048: timeline rule refers to an unknown step: %', bad; end if;
  select string_agg(r.layout||'/'||r.rule_code,', ') into bad from public.workflow_timeline_rules r
    join public.workflow_timeline_rules a on a.layout=r.layout and a.rule_code=r.anchor_rule_code
   where a.eval_order >= r.eval_order;
  if bad is not null then raise exception '048: timeline anchors must be evaluated first: %', bad; end if;
  select string_agg(w.layout||'/'||w.rule_code,', ') into bad from public.workflow_timeline_rules w
    join public.workflow_timeline_rules s on s.layout=w.layout and s.rule_kind='step' and s.stage_number=w.stage_number
   where w.rule_kind='stage_window' and s.eval_order >= w.eval_order;
  if bad is not null then raise exception '048: a stage window must be evaluated after its steps: %', bad; end if;
  select string_agg(r.layout||'/'||r.rule_code,', ') into bad from public.workflow_timeline_rules r
   where r.payment_category is not null and exists(select from public.payment_layout_categories l where l.layout=r.layout)
     and not exists(select from public.payment_layout_categories l where l.layout=r.layout and l.category=r.payment_category);
  if bad is not null then raise exception '048: timeline payment category not used by its layout: %', bad; end if;
end $$;

-- ---------------------------------------------------------------- B. Runtime tables
create table if not exists public.student_timeline_steps (
  id                     uuid primary key default gen_random_uuid(),
  student_id             uuid not null references public.students(id) on delete cascade,
  layout                 text not null,
  rule_code              text not null,
  rule_kind              text not null check (rule_kind in ('step','stage_window')),
  stage_number           integer not null,
  step_order             integer,
  title                  text not null,
  step_code              text,
  step_item_id           uuid,
  is_applicable          boolean not null default true,
  activated_at           timestamptz,
  trigger_at             timestamptz,
  trigger_date_ist       date,
  offset_days            integer,
  due_date_ist           date,
  completed_at           timestamptz,
  completed_date_ist     date,
  delay_days             integer check (delay_days is null or delay_days >= 0),
  completion_ref         jsonb not null default '{}'::jsonb,
  visa_processing_days   integer check (visa_processing_days is null or visa_processing_days in (10, 15, 30)),
  visa_processing_set_at timestamptz,
  visa_processing_set_by uuid,
  status_snapshot        text not null default 'not_started',
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint student_timeline_steps_rule_key unique (student_id, rule_code),
  constraint student_timeline_steps_completed_check check ((completed_at is null) = (completed_date_ist is null)
    and (completed_at is null) = (delay_days is null)),
  constraint student_timeline_steps_status_check check (status_snapshot in
    ('not_applicable','not_started','awaiting_input','upcoming','due_today','overdue','completed_on_time','completed_late'))
);
create index if not exists student_timeline_steps_due_idx on public.student_timeline_steps(due_date_ist)
  where completed_at is null and is_applicable and due_date_ist is not null;
comment on table public.student_timeline_steps is '048: per-student Process Timeline state (written only by fn_sync_student_timeline / set_visa_processing_days).';
comment on column public.student_timeline_steps.delay_days is '048: 0 when completed on/before due_date_ist, else completed_date_ist − due_date_ist (kept with the completion).';
comment on column public.student_timeline_steps.visa_processing_days is '048: Visa Duration (10 | 15 | 30 days) chosen on the Visa Application row; sets the Visa Received deadline.';

create table if not exists public.student_timeline_reminders (
  id                  uuid primary key default gen_random_uuid(),
  student_id          uuid not null references public.students(id) on delete cascade,
  reminder_type       text not null check (reminder_type ~ '^[a-z0-9_]+$'),
  rule_code           text,
  dedupe_key          text not null,
  title               text not null,
  message             text not null,
  is_persistent_modal boolean not null default false,
  triggered_at        timestamptz not null default now(),
  acknowledged_at     timestamptz,
  acknowledged_by     uuid,
  resolved_at         timestamptz,
  metadata            jsonb not null default '{}'::jsonb,
  updated_at          timestamptz not null default now(),
  -- Unique guard: a (student, type, key) reminder exists once, so Done is final and nothing re-triggers it.
  constraint student_timeline_reminders_guard unique (student_id, reminder_type, dedupe_key),
  constraint student_timeline_reminders_ack_check check (acknowledged_by is null or acknowledged_at is not null)
);
create index if not exists student_timeline_reminders_active_idx on public.student_timeline_reminders(student_id)
  where acknowledged_at is null and resolved_at is null;
comment on table public.student_timeline_reminders is '048: Process Timeline reminders. Active = not acknowledged and not resolved. Done (acknowledged) is permanent.';

-- Done is permanent: an acknowledgement is never cleared or rewritten.
create or replace function public.fn_timeline_reminder_guard() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.acknowledged_at is not null and (new.acknowledged_at is distinct from old.acknowledged_at or new.acknowledged_by is distinct from old.acknowledged_by) then
    perform public.fn_raise('IMMUTABLE','This reminder is already marked Done.');
  end if;
  if (new.student_id, new.reminder_type, new.dedupe_key, new.triggered_at) is distinct from (old.student_id, old.reminder_type, old.dedupe_key, old.triggered_at) then
    perform public.fn_raise('IMMUTABLE','A reminder''s identity cannot change.');
  end if;
  return new;
end $$;
drop trigger if exists trg_timeline_reminder_guard on public.student_timeline_reminders;
create trigger trg_timeline_reminder_guard before update on public.student_timeline_reminders
  for each row execute function public.fn_timeline_reminder_guard();

create table if not exists public.student_timeline_events (
  id          bigint generated always as identity primary key,
  student_id  uuid not null references public.students(id) on delete cascade,
  rule_code   text,
  event_type  text not null,
  actor_id    uuid,
  metadata    jsonb not null default '{}'::jsonb,
  dedupe_key  text,
  created_at  timestamptz not null default now()
);
do $$ begin
  if not exists(select from pg_constraint where conrelid='public.student_timeline_events'::regclass and conname='student_timeline_events_type_check') then
    alter table public.student_timeline_events add constraint student_timeline_events_type_check check (event_type in (
      'step_activated','deadline_calculated','deadline_recalculated','reminder_generated','reminder_acknowledged','task_marked_overdue',
      'document_received','payment_logged','visa_duration_selected','step_completed','step_completed_late',
      'completion_corrected','step_reopened','timeline_backfilled'));
  end if;
end $$;
create unique index if not exists student_timeline_events_dedupe_key on public.student_timeline_events(student_id, event_type, dedupe_key)
  where dedupe_key is not null;
create index if not exists student_timeline_events_student_idx on public.student_timeline_events(student_id, id desc);
comment on table public.student_timeline_events is '048: append-only Process Timeline audit (rows only go away with the student).';

create or replace function public.fn_timeline_events_immutable() returns trigger
language plpgsql set search_path='' as $$
begin
  perform public.fn_raise('IMMUTABLE','Timeline history cannot be changed.');
  return null;
end $$;
drop trigger if exists trg_timeline_events_immutable on public.student_timeline_events;
create trigger trg_timeline_events_immutable before update on public.student_timeline_events
  for each row execute function public.fn_timeline_events_immutable();

-- ---------------------------------------------------------------- RLS: signed in = read; writes only through the 048 functions
alter table public.workflow_timeline_rules enable row level security;
alter table public.student_timeline_steps enable row level security;
alter table public.student_timeline_reminders enable row level security;
alter table public.student_timeline_events enable row level security;
drop policy if exists workflow_timeline_rules_select on public.workflow_timeline_rules;
create policy workflow_timeline_rules_select on public.workflow_timeline_rules for select to authenticated using ((select public.is_staff()));
drop policy if exists student_timeline_steps_select on public.student_timeline_steps;
create policy student_timeline_steps_select on public.student_timeline_steps for select to authenticated using ((select public.is_staff()));
drop policy if exists student_timeline_reminders_select on public.student_timeline_reminders;
create policy student_timeline_reminders_select on public.student_timeline_reminders for select to authenticated using ((select public.is_staff()));
drop policy if exists student_timeline_events_select on public.student_timeline_events;
create policy student_timeline_events_select on public.student_timeline_events for select to authenticated using ((select public.is_staff()));
revoke all on public.workflow_timeline_rules, public.student_timeline_steps, public.student_timeline_reminders, public.student_timeline_events from public, anon;
revoke insert, update, delete, truncate on public.workflow_timeline_rules, public.student_timeline_steps, public.student_timeline_reminders,
  public.student_timeline_events from authenticated;
grant select on public.workflow_timeline_rules, public.student_timeline_steps, public.student_timeline_reminders, public.student_timeline_events to authenticated;

-- ---------------------------------------------------------------- C. Writers (internal)
-- One audit line; a dedupe_key makes it at-most-once (returns false when it already exists).
create or replace function public.fn_timeline_event(p_student uuid, p_rule text, p_type text, p_meta jsonb, p_dedupe text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_id bigint;
begin
  insert into public.student_timeline_events(student_id, rule_code, event_type, actor_id, metadata, dedupe_key)
  values (p_student, p_rule, p_type, auth.uid(), coalesce(p_meta,'{}'::jsonb), p_dedupe)
  on conflict (student_id, event_type, dedupe_key) where dedupe_key is not null do nothing
  returning id into v_id;
  return v_id is not null;
end $$;

-- Generates a reminder once (unique guard) and logs reminder_generated. Returns the new id, or null when it existed.
create or replace function public.fn_timeline_reminder(p_student uuid, p_type text, p_rule text, p_key text, p_title text, p_message text,
  p_persistent boolean, p_meta jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
  insert into public.student_timeline_reminders(student_id, reminder_type, rule_code, dedupe_key, title, message, is_persistent_modal, metadata)
  values (p_student, p_type, p_rule, p_key, p_title, p_message, coalesce(p_persistent,false), coalesce(p_meta,'{}'::jsonb))
  on conflict (student_id, reminder_type, dedupe_key) do nothing
  returning id into v_id;
  if v_id is not null then
    perform public.fn_timeline_event(p_student, p_rule, 'reminder_generated',
      jsonb_build_object('reminder_id', v_id, 'reminder_type', p_type, 'persistent', coalesce(p_persistent,false)) || coalesce(p_meta,'{}'::jsonb));
  end if;
  return v_id;
end $$;

-- Payment completion from the ledger (verified payments only; a waived fee completes at its own paid_at / update).
create or replace function public.fn_timeline_payment_completion(p_student uuid, p_category text, p_mode text,
  out completed_at timestamptz, out ref jsonb)
language plpgsql stable security definer set search_path='' as $$
declare v_fee public.student_fees; v_pay record;
begin
  ref := '{}'::jsonb;
  if p_mode = 'first_payment' then
    select p.id, coalesce(p.paid_at, p.paid_on::timestamp at time zone 'Asia/Kolkata') as at into v_pay
      from public.payment_transactions p
     where p.student_id = p_student and p.category = p_category and p.status = 'verified'
     order by coalesce(p.paid_at, p.paid_on::timestamp at time zone 'Asia/Kolkata'), p.logged_at, p.id limit 1;
    if v_pay.id is not null then completed_at := v_pay.at; ref := jsonb_build_object('payment_id', v_pay.id, 'paid_at', v_pay.at); end if;
    return;
  end if;
  select f.* into v_fee from public.student_fees f join public.payment_categories c on c.fee_code = f.code
   where f.student_id = p_student and c.key = p_category and f.retired_at is null order by f.sequence limit 1;
  if v_fee.id is null or not (v_fee.status in ('paid','waived') or (v_fee.amount > 0 and v_fee.amount_paid >= v_fee.amount)) then return; end if;
  select p.id, coalesce(p.paid_at, p.paid_on::timestamp at time zone 'Asia/Kolkata') as at into v_pay
    from public.payment_transactions p
   where p.student_fee_id = v_fee.id and p.status = 'verified'
   order by coalesce(p.paid_at, p.paid_on::timestamp at time zone 'Asia/Kolkata') desc, p.logged_at desc, p.id desc limit 1;
  if v_pay.id is not null then
    completed_at := v_pay.at;
    ref := jsonb_build_object('payment_id', v_pay.id, 'paid_at', v_pay.at, 'fee_id', v_fee.id);
  else
    completed_at := coalesce(v_fee.paid_at, v_fee.updated_at);
    ref := jsonb_build_object('fee_id', v_fee.id, 'settled_by', v_fee.status);
  end if;
end $$;

-- When a completed checklist step became complete: latest "→ completed" line of its counted items (live and history
-- read the same evidence), else the latest current file, else the items' last change. Null when the step is open.
create or replace function public.fn_timeline_step_completed_at(p_student uuid, p_step_item uuid) returns timestamptz
language sql stable security definer set search_path='' as $$
  with req as (
    select i.id, i.updated_at from public.student_dms_items i
      left join public.student_dms_items p on p.id = i.parent_item_id
      left join public.student_dms_items g on g.id = p.parent_item_id
     where i.student_id = p_student and coalesce(g.id, p.id, i.id) = p_step_item
       and not i.is_folder and not i.is_archived and not i.is_optional and i.status = 'completed'
  )
  select coalesce(
    (select max(a.created_at) from public.activity_logs a
      where a.student_id = p_student and a.action = 'dms.status_updated' and a.entity_id in (select id from req) and a.details->>'to' = 'completed'),
    (select max(f.uploaded_at) from public.student_dms_files f where f.dms_item_id in (select id from req) and f.is_current),
    (select max(updated_at) from req))
$$;

-- ---------------------------------------------------------------- C. The sync (one student, in the caller's transaction)
-- p_mode 'live' logs every difference; 'backfill' writes the state and one summary event.
create or replace function public.fn_sync_student_timeline(p_student uuid, p_mode text default 'live') returns integer
language plpgsql security definer set search_path='' as $$
declare
  s public.students; r public.workflow_timeline_rules; cur public.student_timeline_steps; nw public.student_timeline_steps;
  v_found boolean; v_backfill boolean := p_mode = 'backfill'; v_today date := public.fn_ist_today();
  v_steps jsonb; eff jsonb := '{}'::jsonb; v_applicable boolean; v_step jsonb;
  v_completed timestamptz; v_ref jsonb; v_trigger timestamptz; v_offset integer; v_due date; v_cdate date; v_delay integer; v_status text;
  v_changes integer := 0; v_inserted integer := 0; v_open integer;
begin
  if p_student is null then return 0; end if;
  select * into s from public.students where id = p_student;
  if not found or s.dms_stages is null then return 0; end if;
  if not exists(select from public.workflow_timeline_rules where layout = s.dms_layout and is_active) then return 0; end if;
  perform pg_advisory_xact_lock(hashtextextended('timeline:' || p_student::text, 0));

  select coalesce(jsonb_object_agg(st.step_code, jsonb_build_object('id', st.step_item_id, 'status', st.status)), '{}'::jsonb) into v_steps
    from public.student_dms_steps st where st.student_id = p_student and st.step_code is not null;

  for r in select * from public.workflow_timeline_rules where layout = s.dms_layout and is_active order by eval_order loop
    select * into cur from public.student_timeline_steps where student_id = p_student and rule_code = r.rule_code for update;
    v_found := found;
    v_step := case when r.step_code is not null then v_steps -> r.step_code end;

    -- Applicability (university exceptions, excluded payment categories, a step the student does not have).
    v_applicable := case r.completion_source
      when 'payment' then not (r.payment_category = any(coalesce(s.excluded_payment_categories, '{}')))
      when 'dms_step' then v_step is not null and v_step->>'status' <> 'not_applicable'
        and not (r.step_code = any(coalesce(s.excluded_doc_codes, '{}')))
      else true end;

    -- Completion from the real record.
    v_completed := null; v_ref := '{}'::jsonb;
    if v_applicable then
      if r.completion_source = 'payment' then
        select x.completed_at, x.ref into v_completed, v_ref from public.fn_timeline_payment_completion(p_student, r.payment_category, r.payment_completion) x;
      elsif r.completion_source = 'dms_step' then
        if v_found and cur.completed_at is not null then
          v_completed := cur.completed_at; v_ref := cur.completion_ref;     -- a completed checklist step stays completed
        elsif v_step->>'status' = 'completed' then
          v_completed := coalesce(public.fn_timeline_step_completed_at(p_student, (v_step->>'id')::uuid), now());
          v_ref := jsonb_build_object('step_item_id', v_step->>'id');
        end if;
      else
        select count(*) filter (where t.completed_at is null)::int, max(t.completed_at) into v_open, v_completed
          from public.student_timeline_steps t
          join public.workflow_timeline_rules x on x.layout = t.layout and x.rule_code = t.rule_code and x.is_active
         where t.student_id = p_student and x.rule_kind = 'step' and x.stage_number = r.stage_number and t.is_applicable;
        if v_open > 0 then v_completed := null; end if;
        if v_completed is not null then v_ref := jsonb_build_object('stage_number', r.stage_number); end if;
      end if;
    end if;

    -- Trigger = the anchor's effective completion (a skipped anchor passes on its own start).
    v_trigger := case when r.anchor_rule_code is null then v_completed else (eff ->> r.anchor_rule_code)::timestamptz end;
    eff := eff || jsonb_build_object(r.rule_code, case when v_applicable then v_completed else v_trigger end);
    if not v_applicable then v_trigger := null; v_completed := null; v_ref := '{}'::jsonb; end if;
    -- A completed step keeps its deadline (and so its delay) while its upstream record is reopened.
    if v_trigger is null and v_completed is not null and v_found and cur.trigger_at is not null and r.anchor_rule_code is not null then
      v_trigger := cur.trigger_at;
    end if;

    v_offset := case r.offset_source when 'fixed' then r.offset_days
      else (select t.visa_processing_days from public.student_timeline_steps t where t.student_id = p_student and t.rule_code = r.anchor_rule_code) end;
    v_due := case when v_trigger is not null and v_offset is not null then public.fn_ist_date(v_trigger) + v_offset end;
    v_cdate := public.fn_ist_date(v_completed);
    v_delay := case when v_completed is not null then greatest(v_cdate - coalesce(v_due, v_cdate), 0) end;
    v_status := public.fn_timeline_status(v_applicable, v_trigger is not null, v_due, v_cdate, v_today);

    if not v_found then
      insert into public.student_timeline_steps(student_id, layout, rule_code, rule_kind, stage_number, step_order, title, step_code, step_item_id,
        is_applicable, activated_at, trigger_at, trigger_date_ist, offset_days, due_date_ist, completed_at, completed_date_ist, delay_days,
        completion_ref, status_snapshot)
      values (p_student, r.layout, r.rule_code, r.rule_kind, r.stage_number, r.step_order, r.title, r.step_code, (v_step->>'id')::uuid,
        v_applicable, v_trigger, v_trigger, public.fn_ist_date(v_trigger), v_offset, v_due, v_completed, v_cdate, v_delay, v_ref, v_status)
      returning * into nw;
      v_inserted := v_inserted + 1;
    else
      update public.student_timeline_steps set
          rule_kind = r.rule_kind, stage_number = r.stage_number, step_order = r.step_order, title = r.title, step_code = r.step_code,
          step_item_id = (v_step->>'id')::uuid, is_applicable = v_applicable,
          activated_at = v_trigger,
          trigger_at = v_trigger, trigger_date_ist = public.fn_ist_date(v_trigger), offset_days = v_offset, due_date_ist = v_due,
          completed_at = v_completed, completed_date_ist = v_cdate, delay_days = v_delay, completion_ref = v_ref,
          status_snapshot = v_status, updated_at = now()
       where id = cur.id
         and (rule_kind, stage_number, step_order, title, step_code, step_item_id, is_applicable, trigger_at, offset_days, due_date_ist,
              completed_at, delay_days, completion_ref, status_snapshot)
          is distinct from (r.rule_kind, r.stage_number, r.step_order, r.title, r.step_code, (v_step->>'id')::uuid, v_applicable, v_trigger, v_offset, v_due,
              v_completed, v_delay, v_ref, v_status)
      returning * into nw;
      if not found then continue; end if;
    end if;
    v_changes := v_changes + 1;
    if v_backfill then
      -- No per-step history is invented for the past; only a reminder that is genuinely still needed is raised.
      if v_completed is not null and r.completion_reminder_type is not null
         and not coalesce((v_steps -> r.completion_reminder_unless_step ->> 'status') = 'completed', false) then
        perform public.fn_timeline_reminder(p_student, r.completion_reminder_type, r.rule_code, r.rule_code, r.completion_reminder_title,
          r.completion_reminder_message, true, jsonb_build_object('completed_at', v_completed, 'backfill', true));
      end if;
      continue;
    end if;

    -- Audit the differences.
    if v_trigger is not null and (not v_found or cur.trigger_at is null) then
      perform public.fn_timeline_event(p_student, r.rule_code, 'step_activated',
        jsonb_build_object('trigger_at', v_trigger, 'trigger_date', public.fn_ist_date(v_trigger), 'anchor', r.anchor_rule_code));
    end if;
    if v_due is distinct from (case when v_found then cur.due_date_ist end) then
      if not v_found or cur.due_date_ist is null then
        perform public.fn_timeline_event(p_student, r.rule_code, 'deadline_calculated',
          jsonb_build_object('due_date', v_due, 'trigger_date', public.fn_ist_date(v_trigger), 'offset_days', v_offset, 'anchor', r.anchor_rule_code));
      else
        perform public.fn_timeline_event(p_student, r.rule_code, 'deadline_recalculated',
          jsonb_build_object('previous_due_date', cur.due_date_ist, 'new_due_date', v_due, 'offset_days', v_offset, 'anchor', r.anchor_rule_code,
            'previous_delay_days', cur.delay_days, 'new_delay_days', v_delay));
      end if;
    end if;
    if v_completed is not null and (not v_found or cur.completed_at is null) then
      if r.completion_source = 'payment' then
        perform public.fn_timeline_event(p_student, r.rule_code, 'payment_logged', v_ref || jsonb_build_object('category', r.payment_category));
      elsif r.completion_source = 'dms_step' then
        perform public.fn_timeline_event(p_student, r.rule_code, 'document_received', jsonb_build_object('step_code', r.step_code, 'received_at', v_completed));
      end if;
      perform public.fn_timeline_event(p_student, r.rule_code, case when v_delay > 0 then 'step_completed_late' else 'step_completed' end,
        jsonb_build_object('completed_at', v_completed, 'completed_date', v_cdate, 'due_date', v_due, 'delay_days', v_delay));
      if r.completion_reminder_type is not null
         and not coalesce((v_steps -> r.completion_reminder_unless_step ->> 'status') = 'completed', false) then
        perform public.fn_timeline_reminder(p_student, r.completion_reminder_type, r.rule_code, r.rule_code, r.completion_reminder_title,
          r.completion_reminder_message, true, jsonb_build_object('completed_at', v_completed));
      end if;
    elsif v_completed is not null and cur.completed_at is distinct from v_completed then
      perform public.fn_timeline_event(p_student, r.rule_code, 'completion_corrected',
        jsonb_build_object('previous_completed_at', cur.completed_at, 'new_completed_at', v_completed,
          'previous_delay_days', cur.delay_days, 'new_delay_days', v_delay));
    elsif v_completed is null and v_found and cur.completed_at is not null then
      perform public.fn_timeline_event(p_student, r.rule_code, 'step_reopened',
        jsonb_build_object('previous_completed_at', cur.completed_at, 'reason', case when v_applicable then 'source_record_changed' else 'not_applicable' end));
    end if;

    -- Due / overdue reminders end when the step completes or its deadline moves.
    update public.student_timeline_reminders set resolved_at = now(), updated_at = now()
     where student_id = p_student and rule_code = r.rule_code and reminder_type in ('step_due_today','step_overdue')
       and resolved_at is null and acknowledged_at is null
       and (v_completed is not null or not v_applicable or metadata->>'due_date' is distinct from v_due::text);
  end loop;

  if v_backfill and v_inserted > 0 then
    perform public.fn_timeline_event(p_student, null, 'timeline_backfilled',
      jsonb_build_object('layout', s.dms_layout, 'steps', v_inserted,
        'completed', (select count(*) from public.student_timeline_steps where student_id = p_student and completed_at is not null)), 'backfill');
  end if;
  return v_changes;
end $$;
comment on function public.fn_sync_student_timeline(uuid, text) is '048: recomputes one student''s Process Timeline from payments, checklist steps and visa records; logs every difference.';

-- Deferred to commit (after 047's document-link sync has written the final item statuses), same transaction.
create or replace function public.fn_timeline_sync_trigger() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op = 'DELETE' then perform public.fn_sync_student_timeline(old.student_id);
  else
    perform public.fn_sync_student_timeline(new.student_id);
    if tg_op = 'UPDATE' and old.student_id is distinct from new.student_id then perform public.fn_sync_student_timeline(old.student_id); end if;
  end if;
  return null;
end $$;
drop trigger if exists trg_timeline_payments on public.payment_transactions;
create constraint trigger trg_timeline_payments after insert or update or delete on public.payment_transactions
  deferrable initially deferred for each row execute function public.fn_timeline_sync_trigger();
drop trigger if exists trg_timeline_fees on public.student_fees;
create constraint trigger trg_timeline_fees after insert or update of status, amount, amount_paid, retired_at, paid_at or delete on public.student_fees
  deferrable initially deferred for each row execute function public.fn_timeline_sync_trigger();
drop trigger if exists trg_timeline_items on public.student_dms_items;
create constraint trigger trg_timeline_items after update of status, is_archived on public.student_dms_items
  deferrable initially deferred for each row execute function public.fn_timeline_sync_trigger();

-- ---------------------------------------------------------------- Read model (live IST status)
create or replace view public.v_student_timeline_steps with (security_invoker=true) as
select t.id, t.student_id, t.layout, t.rule_code, t.rule_kind, t.stage_number, t.step_order, r.eval_order, t.title, t.step_code, t.step_item_id,
  t.is_applicable, t.activated_at, t.trigger_at, t.trigger_date_ist, t.offset_days, t.due_date_ist, t.completed_at, t.completed_date_ist,
  t.delay_days, t.completion_ref, t.visa_processing_days, t.visa_processing_set_at, t.visa_processing_set_by,
  r.anchor_rule_code, r.offset_source, r.captures_visa_duration, r.completion_source,
  public.fn_timeline_status(t.is_applicable, t.activated_at is not null, t.due_date_ist, t.completed_date_ist, d.today) as status,
  public.fn_timeline_overdue_days(case when t.is_applicable then t.due_date_ist end, t.completed_date_ist, d.today) as overdue_days,
  d.today as today_ist, t.updated_at
from public.student_timeline_steps t
join public.workflow_timeline_rules r on r.layout = t.layout and r.rule_code = t.rule_code
cross join (select public.fn_ist_today() as today) d;
comment on view public.v_student_timeline_steps is '048: Process Timeline rows with status / overdue_days against today in IST (always current, no sweep needed).';

create or replace function public.get_student_timeline(p_student uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'student_id', p_student,
    'layout', (select s.dms_layout from public.students s where s.id = p_student),
    'configured', exists(select from public.students s join public.workflow_timeline_rules r on r.layout = s.dms_layout and r.is_active where s.id = p_student),
    'today', public.fn_ist_today(),
    'steps', coalesce((select jsonb_agg(v order by v.eval_order) from public.v_student_timeline_steps v where v.student_id = p_student), '[]'::jsonb),
    'reminders', coalesce((select jsonb_agg(x order by x.triggered_at desc, x.id) from public.student_timeline_reminders x where x.student_id = p_student), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(e order by e.id desc) from (select * from public.student_timeline_events where student_id = p_student
      order by id desc limit 300) e), '[]'::jsonb)
  )
$$;

-- ---------------------------------------------------------------- Staff RPCs (any signed-in user, 026)
create or replace function public.acknowledge_timeline_reminder(p_student uuid, p_reminder uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v public.student_timeline_reminders;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Sign in to update reminders.'); end if;
  select * into v from public.student_timeline_reminders where id = p_reminder and student_id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Reminder not found.'); end if;
  if v.acknowledged_at is null then
    update public.student_timeline_reminders set acknowledged_at = now(), acknowledged_by = auth.uid(), updated_at = now()
     where id = v.id returning * into v;
    perform public.fn_timeline_event(p_student, v.rule_code, 'reminder_acknowledged',
      jsonb_build_object('reminder_id', v.id, 'reminder_type', v.reminder_type));
  end if;
  return to_jsonb(v);
end $$;

create or replace function public.set_visa_processing_days(p_student uuid, p_days integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s public.students; r public.workflow_timeline_rules; v_row public.student_timeline_steps;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Sign in to set the visa duration.'); end if;
  if p_days is null or p_days not in (10, 15, 30) then perform public.fn_raise('INVALID_DURATION','Choose a visa duration of 10, 15 or 30 days.'); end if;
  select * into s from public.students where id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  select * into r from public.workflow_timeline_rules where layout = s.dms_layout and is_active and captures_visa_duration order by eval_order limit 1;
  if not found then perform public.fn_raise('TIMELINE_NOT_CONFIGURED','This workflow does not track a visa duration.'); end if;
  perform public.fn_sync_student_timeline(p_student);
  select * into v_row from public.student_timeline_steps where student_id = p_student and rule_code = r.rule_code for update;
  if not found or not v_row.is_applicable then perform public.fn_raise('INVALID_STATE','This student has no Visa Application step.'); end if;
  if v_row.visa_processing_days is distinct from p_days then
    update public.student_timeline_steps set visa_processing_days = p_days, visa_processing_set_at = now(), visa_processing_set_by = auth.uid(), updated_at = now()
     where id = v_row.id;
    perform public.fn_timeline_event(p_student, r.rule_code, 'visa_duration_selected',
      jsonb_build_object('previous_days', v_row.visa_processing_days, 'new_days', p_days));
    perform public.fn_log_activity(p_student, 'timeline.visa_duration_set', 'student', p_student,
      jsonb_build_object('previous_days', v_row.visa_processing_days, 'new_days', p_days));
    perform public.fn_sync_student_timeline(p_student);
  end if;
  return public.get_student_timeline(p_student);
end $$;

-- ---------------------------------------------------------------- D. Daily overdue sweep (service role / cron)
create or replace function public.fn_sync_overdue_timeline_events(p_today date default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_today date := coalesce(p_today, public.fn_ist_today()); t record; v_days integer; v_marked integer := 0; v_new integer := 0;
  v_updated integer := 0; v_snap integer; v_label text;
begin
  for t in
    select x.* from public.student_timeline_steps x join public.students s on s.id = x.student_id
     where s.status = 'active' and x.is_applicable and x.completed_at is null and x.due_date_ist is not null and x.due_date_ist <= v_today
     order by x.student_id, x.stage_number, x.step_order nulls last
  loop
    v_label := to_char(t.due_date_ist, 'DD/MM/YYYY');
    if t.due_date_ist < v_today then
      v_days := v_today - t.due_date_ist;
      if public.fn_timeline_event(t.student_id, t.rule_code, 'task_marked_overdue',
           jsonb_build_object('due_date', t.due_date_ist, 'overdue_days', v_days, 'as_of', v_today), t.rule_code || ':' || v_today::text) then
        v_marked := v_marked + 1;
      end if;
      if public.fn_timeline_reminder(t.student_id, 'step_overdue', t.rule_code, t.rule_code || ':' || t.due_date_ist::text,
           t.title || ' overdue', format('%s was due on %s and is overdue by %s day%s.', t.title, v_label, v_days, case when v_days = 1 then '' else 's' end),
           false, jsonb_build_object('due_date', t.due_date_ist, 'overdue_days', v_days)) is not null then
        v_new := v_new + 1;
      else
        update public.student_timeline_reminders
           set message = format('%s was due on %s and is overdue by %s day%s.', t.title, v_label, v_days, case when v_days = 1 then '' else 's' end),
               metadata = metadata || jsonb_build_object('overdue_days', v_days), updated_at = now()
         where student_id = t.student_id and reminder_type = 'step_overdue' and dedupe_key = t.rule_code || ':' || t.due_date_ist::text
           and resolved_at is null and acknowledged_at is null and (metadata->>'overdue_days')::int is distinct from v_days;
        if found then v_updated := v_updated + 1; end if;
      end if;
      update public.student_timeline_reminders set resolved_at = now(), updated_at = now()
       where student_id = t.student_id and rule_code = t.rule_code and reminder_type = 'step_due_today' and resolved_at is null and acknowledged_at is null;
    else
      if public.fn_timeline_reminder(t.student_id, 'step_due_today', t.rule_code, t.rule_code || ':' || t.due_date_ist::text,
           t.title || ' due today', format('%s is due today (%s).', t.title, v_label), false,
           jsonb_build_object('due_date', t.due_date_ist)) is not null then
        v_new := v_new + 1;
      end if;
    end if;
  end loop;
  update public.student_timeline_steps x
     set status_snapshot = public.fn_timeline_status(x.is_applicable, x.activated_at is not null, x.due_date_ist, x.completed_date_ist, v_today)
   where x.status_snapshot is distinct from public.fn_timeline_status(x.is_applicable, x.activated_at is not null, x.due_date_ist, x.completed_date_ist, v_today);
  get diagnostics v_snap = row_count;
  return jsonb_build_object('today', v_today, 'overdue_marked', v_marked, 'reminders_created', v_new, 'reminders_updated', v_updated, 'snapshots_refreshed', v_snap);
end $$;

-- ---------------------------------------------------------------- Reminder copy (the Student Profile pop-up shows it verbatim)
-- A database that ran an earlier draft of 048 keeps its rule row (on conflict do nothing): move only the untouched draft
-- text to the final copy, on the rule and on reminders not yet marked Done. Customised copy is never overwritten.
update public.workflow_timeline_rules
   set completion_reminder_title = 'Ministry Decree Received',
       completion_reminder_message = 'The Ministry Decree has been received successfully. Please collect the student''s parents'' Bank Statement and keep it ready for the next processing requirements.'
 where completion_reminder_type = 'ministry_decree_bank_statement' and completion_reminder_title = 'Bank Statement required';
update public.student_timeline_reminders
   set title = 'Ministry Decree Received',
       message = 'The Ministry Decree has been received successfully. Please collect the student''s parents'' Bank Statement and keep it ready for the next processing requirements.',
       updated_at = now()
 where reminder_type = 'ministry_decree_bank_statement' and title = 'Bank Statement required' and acknowledged_at is null;

-- ---------------------------------------------------------------- E. Backfill (existing georgia_v2 students)
do $$ declare sid uuid; begin
  for sid in select s.id from public.students s
    where s.dms_stages is not null and exists(select from public.workflow_timeline_rules r where r.layout = s.dms_layout and r.is_active)
    order by s.created_at, s.id loop
    perform public.fn_sync_student_timeline(sid, 'backfill');
  end loop;
end $$;

-- ---------------------------------------------------------------- F. Realtime
do $$ declare t text; begin
  if not exists(select from pg_publication where pubname='supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['student_timeline_steps','student_timeline_reminders','student_timeline_events'] loop
    if not exists(select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- Privileges
revoke all on public.v_student_timeline_steps from public, anon;
grant select on public.v_student_timeline_steps to authenticated;
revoke all on function public.fn_ist_date(timestamptz), public.fn_ist_today(), public.fn_timeline_status(boolean,boolean,date,date,date),
  public.fn_timeline_overdue_days(date,date,date) from public, anon;
grant execute on function public.fn_ist_date(timestamptz), public.fn_ist_today(), public.fn_timeline_status(boolean,boolean,date,date,date),
  public.fn_timeline_overdue_days(date,date,date) to authenticated;
revoke all on function public.fn_timeline_event(uuid,text,text,jsonb,text), public.fn_timeline_reminder(uuid,text,text,text,text,text,boolean,jsonb),
  public.fn_timeline_payment_completion(uuid,text,text), public.fn_timeline_step_completed_at(uuid,uuid),
  public.fn_sync_student_timeline(uuid,text), public.fn_timeline_sync_trigger(), public.fn_timeline_reminder_guard(),
  public.fn_timeline_events_immutable() from public, anon, authenticated;
revoke all on function public.fn_sync_overdue_timeline_events(date) from public, anon, authenticated;
grant execute on function public.fn_sync_overdue_timeline_events(date) to service_role;
revoke all on function public.get_student_timeline(uuid), public.acknowledge_timeline_reminder(uuid,uuid), public.set_visa_processing_days(uuid,integer) from public, anon;
grant execute on function public.get_student_timeline(uuid), public.acknowledge_timeline_reminder(uuid,uuid), public.set_visa_processing_days(uuid,integer) to authenticated;

commit;
