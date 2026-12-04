-- =============================================================================
-- Travco Ops Portal — 001_initial_schema.sql
-- Internal Admission Processing CRM (Phase 1)
--
-- Architecture: MASTER TEMPLATE + PER-STUDENT SNAPSHOT
--   * Template tables (countries, workflow_*_templates, document_templates,
--     universities, fee_structures, fee_structure_items) describe HOW a
--     university processes students. Editable by super_admin only.
--   * On INSERT into students, trg_students_snapshot copies the resolved
--     templates into student_stages / student_steps / student_documents /
--     student_fees atomically. Editing a template later NEVER alters existing
--     students.
--   * All state transitions (payments, steps, documents) go through
--     SECURITY DEFINER RPCs that lock the student row, evaluate guardrails and
--     write the audit log in the same transaction. Clients have SELECT-only
--     access to workflow state tables — they physically cannot skip a stage.
--   * Strict RLS on every table. Zero anonymous access.
--
-- Errors raised by RPCs use SQLSTATE P0001 with a machine-readable code in
-- HINT (e.g. 'GATE0_LOCKED', 'PAYMENT_REQUIRED'), surfaced by
-- src/lib/workflow-engine.ts.
--
-- Run once on a fresh Supabase project (SQL Editor or `supabase db push`).
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 0. Enums
-- -----------------------------------------------------------------------------
create type public.app_role as enum (
  'super_admin', 'processing_manager', 'processing_executive', 'accounts_finance'
);
create type public.student_status as enum ('active', 'on_hold', 'withdrawn', 'completed');
create type public.stage_status   as enum ('locked', 'in_progress', 'completed');
create type public.step_status    as enum ('locked', 'pending', 'completed', 'not_applicable');
create type public.payment_gate   as enum ('none', 'specific_fees', 'all_fees');
create type public.document_status as enum (
  'locked', 'pending_upload', 'uploaded', 'in_review', 'approved', 'rejected'
);
create type public.document_kind  as enum ('checklist', 'additional_request');
create type public.currency_code  as enum ('INR', 'USD', 'EUR', 'GEL', 'RUB');
create type public.fee_status     as enum ('locked', 'due', 'partially_paid', 'paid', 'waived');
create type public.transaction_status as enum ('pending_verification', 'verified', 'rejected');
create type public.payment_method as enum (
  'bank_transfer', 'upi', 'card', 'cheque', 'cash', 'wire_transfer', 'other'
);
create type public.sync_direction as enum ('outbound', 'inbound');
create type public.sync_status    as enum ('queued', 'in_flight', 'succeeded', 'failed', 'skipped');

-- -----------------------------------------------------------------------------
-- 1. Generic helpers
-- -----------------------------------------------------------------------------
create or replace function public.fn_set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Raise a guardrail error with a machine code in HINT.
create or replace function public.fn_raise(p_code text, p_message text)
returns void language plpgsql set search_path = '' as $$
begin
  raise exception using errcode = 'P0001', message = p_message, hint = p_code;
end $$;

create or replace function public.try_uuid(p_value text)
returns uuid language plpgsql immutable set search_path = '' as $$
begin
  return p_value::uuid;
exception when others then
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- 2. Profiles (1:1 with auth.users)
-- -----------------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text not null,
  full_name   text,
  role        public.app_role not null default 'processing_executive',
  is_active   boolean not null default true,
  phone       text,
  avatar_url  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index profiles_email_key on public.profiles (lower(email));
create index profiles_role_idx on public.profiles (role) where is_active;
create trigger trg_profiles_updated_at before update on public.profiles
  for each row execute function public.fn_set_updated_at();

-- Role of the calling user (null when anonymous / inactive / no profile).
create or replace function public.current_app_role()
returns public.app_role language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p where p.id = auth.uid() and p.is_active
$$;

create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.current_app_role() is not null
$$;

create or replace function public.has_any_role(p_roles public.app_role[])
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.current_app_role() = any(p_roles), false)
$$;

-- Auto-create a profile whenever an auth user is created (staff are invited
-- by an admin; public sign-up must be disabled in Auth settings).
create or replace function public.fn_handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    nullif(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'), '')
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.fn_handle_new_auth_user();

-- -----------------------------------------------------------------------------
-- 3. Master templates
-- -----------------------------------------------------------------------------
create table public.countries (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique check (code ~ '^[A-Z]{2}$'),
  name        text not null unique,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table public.workflow_templates (
  id          uuid primary key default gen_random_uuid(),
  country_id  uuid not null references public.countries(id) on delete restrict,
  code        text not null check (code ~ '^[A-Z0-9_]+$'),
  version     int  not null default 1 check (version > 0),
  name        text not null,
  description text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (code, version)
);
create index workflow_templates_country_idx on public.workflow_templates (country_id);

create table public.workflow_stage_templates (
  id                   uuid primary key default gen_random_uuid(),
  workflow_template_id uuid not null references public.workflow_templates(id) on delete cascade,
  stage_number         int  not null check (stage_number between 1 and 50),
  code                 text not null check (code ~ '^[A-Z0-9_]+$'),
  name                 text not null,
  description          text,
  sla_days             int check (sla_days is null or sla_days > 0),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (workflow_template_id, stage_number),
  unique (workflow_template_id, code)
);

create table public.workflow_step_templates (
  id                       uuid primary key default gen_random_uuid(),
  stage_template_id        uuid not null references public.workflow_stage_templates(id) on delete cascade,
  step_number              int  not null check (step_number between 1 and 100),
  code                     text not null check (code ~ '^[A-Z0-9_]+$'),
  name                     text not null,
  description              text,
  is_optional              boolean not null default false,  -- may be marked not_applicable with a note
  payment_gate             public.payment_gate not null default 'none',
  required_fee_codes       text[] not null default '{}',     -- used when payment_gate = 'specific_fees'
  required_document_codes  text[] not null default '{}',     -- must be 'approved' before completion
  sla_days                 int check (sla_days is null or sla_days > 0),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  unique (stage_template_id, step_number),
  unique (stage_template_id, code),
  check (payment_gate <> 'specific_fees' or cardinality(required_fee_codes) > 0)
);

create table public.document_templates (
  id                   uuid primary key default gen_random_uuid(),
  workflow_template_id uuid not null references public.workflow_templates(id) on delete cascade,
  stage_template_id    uuid not null references public.workflow_stage_templates(id) on delete cascade,
  code                 text not null check (code ~ '^[A-Z0-9_]+$'),
  name                 text not null,
  description          text,
  is_required          boolean not null default true,
  sort_order           int not null default 0,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (workflow_template_id, code)
);
create index document_templates_stage_idx on public.document_templates (stage_template_id);

create table public.universities (
  id                   uuid primary key default gen_random_uuid(),
  country_id           uuid not null references public.countries(id) on delete restrict,
  workflow_template_id uuid not null references public.workflow_templates(id) on delete restrict,
  code                 text not null unique check (code ~ '^[A-Z0-9_]+$'),
  name                 text not null unique,
  short_name           text not null,
  city                 text,
  is_active            boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index universities_country_idx on public.universities (country_id);
create index universities_workflow_idx on public.universities (workflow_template_id);

create table public.fee_structures (
  id             uuid primary key default gen_random_uuid(),
  university_id  uuid not null references public.universities(id) on delete cascade,
  name           text not null,
  version        int not null default 1 check (version > 0),
  is_active      boolean not null default true,
  effective_from date not null default current_date,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (university_id, version)
);
-- Exactly one active fee structure per university.
create unique index fee_structures_one_active_idx on public.fee_structures (university_id) where is_active;

create table public.fee_structure_items (
  id                    uuid primary key default gen_random_uuid(),
  fee_structure_id      uuid not null references public.fee_structures(id) on delete cascade,
  code                  text not null check (code ~ '^[A-Z0-9_]+$'),
  name                  text not null,
  sequence              int  not null check (sequence > 0),
  amount                numeric(14,2) not null check (amount > 0),
  currency              public.currency_code not null,
  -- Gate fees block ALL stages + documents until verified paid ("Gate 0").
  is_gate               boolean not null default false,
  -- Unlock rule: fee becomes 'due' when BOTH conditions hold (null = satisfied).
  unlock_after_step_code text,
  unlock_after_fee_code  text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (fee_structure_id, code),
  unique (fee_structure_id, sequence),
  check (unlock_after_fee_code is null or unlock_after_fee_code <> code)
);
create index fee_structure_items_structure_idx on public.fee_structure_items (fee_structure_id);

-- -----------------------------------------------------------------------------
-- 4. Students + per-student snapshots
-- -----------------------------------------------------------------------------
create table public.student_code_counters (
  year       int primary key,
  last_value int not null default 0
);

create table public.students (
  id                    uuid primary key default gen_random_uuid(),
  student_code          text not null unique check (student_code ~ '^TRV-[0-9]{4}-[0-9]{4,}$'),
  first_name            text not null check (length(trim(first_name)) > 0),
  last_name             text,
  full_name             text generated always as (trim(first_name || ' ' || coalesce(last_name, ''))) stored,
  email                 text,
  phone                 text,
  passport_number       text,
  date_of_birth         date,
  gender                text check (gender is null or gender in ('male', 'female', 'other')),
  nationality           text not null default 'Indian',
  guardian_name         text,
  guardian_phone        text,
  address               text,
  intake                text,                -- e.g. 'September 2026'
  university_id         uuid not null references public.universities(id) on delete restrict,
  workflow_template_id  uuid not null references public.workflow_templates(id) on delete restrict,
  fee_structure_id      uuid not null references public.fee_structures(id) on delete restrict,
  status                public.student_status not null default 'active',
  current_stage_number  int not null default 0,   -- 0 = awaiting Gate 0
  gate0_cleared_at      timestamptz,
  completed_at          timestamptz,
  assigned_executive_id uuid references public.profiles(id) on delete set null,
  assigned_manager_id   uuid references public.profiles(id) on delete set null,
  external_partner_id   text,                -- partner CRM bridge (future phase)
  notes                 text,
  created_by            uuid references public.profiles(id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create unique index students_passport_key on public.students (upper(passport_number)) where passport_number is not null;
create unique index students_external_partner_key on public.students (external_partner_id) where external_partner_id is not null;
create index students_university_idx on public.students (university_id);
create index students_status_stage_idx on public.students (status, current_stage_number);
create index students_assigned_exec_idx on public.students (assigned_executive_id);
create index students_created_by_idx on public.students (created_by);
create index students_created_at_idx on public.students (created_at desc);

create table public.student_stages (
  id                uuid primary key default gen_random_uuid(),
  student_id        uuid not null references public.students(id) on delete cascade,
  stage_template_id uuid references public.workflow_stage_templates(id) on delete set null,
  stage_number      int  not null,
  code              text not null,
  name              text not null,
  description       text,
  sla_days          int,
  status            public.stage_status not null default 'locked',
  unlocked_at       timestamptz,
  completed_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (student_id, stage_number),
  unique (student_id, code)
);
create index student_stages_status_idx on public.student_stages (status, stage_number);

create table public.student_steps (
  id                      uuid primary key default gen_random_uuid(),
  student_id              uuid not null references public.students(id) on delete cascade,
  student_stage_id        uuid not null references public.student_stages(id) on delete cascade,
  step_template_id        uuid references public.workflow_step_templates(id) on delete set null,
  stage_number            int  not null,
  step_number             int  not null,
  code                    text not null,
  name                    text not null,
  description             text,
  is_optional             boolean not null default false,
  payment_gate            public.payment_gate not null default 'none',
  required_fee_codes      text[] not null default '{}',
  required_document_codes text[] not null default '{}',
  sla_days                int,
  status                  public.step_status not null default 'locked',
  unlocked_at             timestamptz,
  completed_at            timestamptz,
  completed_by            uuid references public.profiles(id) on delete set null,
  completion_note         text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (student_id, stage_number, step_number),
  unique (student_id, code)
);
create index student_steps_stage_idx on public.student_steps (student_stage_id);
create index student_steps_queue_idx on public.student_steps (status, unlocked_at) where status = 'pending';

create table public.student_fees (
  id                     uuid primary key default gen_random_uuid(),
  student_id             uuid not null references public.students(id) on delete cascade,
  fee_item_id            uuid references public.fee_structure_items(id) on delete set null,
  code                   text not null,
  name                   text not null,
  sequence               int  not null,
  amount                 numeric(14,2) not null check (amount > 0),
  currency               public.currency_code not null,
  is_gate                boolean not null default false,
  unlock_after_step_code text,
  unlock_after_fee_code  text,
  status                 public.fee_status not null default 'locked',
  amount_paid            numeric(14,2) not null default 0 check (amount_paid >= 0),
  unlocked_at            timestamptz,
  paid_at                timestamptz,
  due_date               date,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (student_id, code),
  unique (student_id, sequence),
  check (amount_paid <= amount)
);
create index student_fees_status_idx on public.student_fees (status);

create table public.student_documents (
  id                   uuid primary key default gen_random_uuid(),
  student_id           uuid not null references public.students(id) on delete cascade,
  student_stage_id     uuid references public.student_stages(id) on delete set null,
  document_template_id uuid references public.document_templates(id) on delete set null,
  kind                 public.document_kind not null default 'checklist',
  code                 text not null,
  name                 text not null,
  description          text,
  tags                 text[] not null default '{}',   -- e.g. {EQE, Apostille, TRC}
  stage_number         int,
  is_required          boolean not null default true,
  sort_order           int not null default 0,
  status               public.document_status not null default 'locked',
  current_version      int not null default 0,
  storage_path         text,
  file_name            text,
  mime_type            text,
  size_bytes           bigint,
  unlocked_at          timestamptz,
  uploaded_by          uuid references public.profiles(id) on delete set null,
  uploaded_at          timestamptz,
  reviewed_by          uuid references public.profiles(id) on delete set null,
  reviewed_at          timestamptz,
  rejection_reason     text,
  request_note         text,
  requested_by         uuid references public.profiles(id) on delete set null,
  due_date             date,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (student_id, code),
  check (status <> 'rejected' or rejection_reason is not null)
);
create index student_documents_student_idx on public.student_documents (student_id, stage_number);
create index student_documents_review_queue_idx on public.student_documents (status, uploaded_at)
  where status in ('uploaded', 'in_review');

create table public.student_document_versions (
  id                  uuid primary key default gen_random_uuid(),
  student_document_id uuid not null references public.student_documents(id) on delete cascade,
  student_id          uuid not null references public.students(id) on delete cascade,
  version             int not null check (version > 0),
  storage_path        text not null,
  file_name           text not null,
  mime_type           text,
  size_bytes          bigint,
  uploaded_by         uuid references public.profiles(id) on delete set null,
  uploaded_at         timestamptz not null default now(),
  review_status       public.document_status not null default 'uploaded',
  reviewed_by         uuid references public.profiles(id) on delete set null,
  reviewed_at         timestamptz,
  rejection_reason    text,
  unique (student_document_id, version)
);
create index student_document_versions_student_idx on public.student_document_versions (student_id);

create table public.payment_transactions (
  id               uuid primary key default gen_random_uuid(),
  student_id       uuid not null references public.students(id) on delete cascade,
  student_fee_id   uuid not null references public.student_fees(id) on delete restrict,
  amount           numeric(14,2) not null check (amount > 0),
  currency         public.currency_code not null,
  payment_method   public.payment_method not null,
  reference_number text,
  paid_on          date not null,
  receipt_path     text not null,
  notes            text,
  status           public.transaction_status not null default 'pending_verification',
  logged_by        uuid references public.profiles(id) on delete set null,
  logged_at        timestamptz not null default now(),
  verified_by      uuid references public.profiles(id) on delete set null,
  verified_at      timestamptz,
  rejection_reason text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (status <> 'rejected' or rejection_reason is not null)
);
create index payment_transactions_student_idx on public.payment_transactions (student_id);
create index payment_transactions_fee_idx on public.payment_transactions (student_fee_id);
create index payment_transactions_queue_idx on public.payment_transactions (status, logged_at)
  where status = 'pending_verification';

create table public.activity_logs (
  id          bigint generated always as identity primary key,
  student_id  uuid references public.students(id) on delete cascade,
  actor_id    uuid references public.profiles(id) on delete set null,
  actor_role  public.app_role,
  action      text not null,            -- e.g. 'payment.verified', 'step.completed'
  entity_type text not null,
  entity_id   uuid,
  details     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index activity_logs_student_idx on public.activity_logs (student_id, created_at desc);
create index activity_logs_actor_idx on public.activity_logs (actor_id, created_at desc);
create index activity_logs_action_idx on public.activity_logs (action, created_at desc);

create table public.partner_sync_logs (
  id            uuid primary key default gen_random_uuid(),
  student_id    uuid references public.students(id) on delete cascade,
  partner_name  text not null,
  direction     public.sync_direction not null,
  entity_type   text not null,        -- 'student' | 'document' | 'payment' ...
  entity_id     uuid,
  status        public.sync_status not null default 'queued',
  attempt       int not null default 1,
  payload       jsonb,
  response      jsonb,
  error_message text,
  created_at    timestamptz not null default now(),
  completed_at  timestamptz
);
create index partner_sync_logs_student_idx on public.partner_sync_logs (student_id, created_at desc);
create index partner_sync_logs_status_idx on public.partner_sync_logs (status, created_at);

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array[
    'countries', 'workflow_templates', 'workflow_stage_templates', 'workflow_step_templates',
    'document_templates', 'universities', 'fee_structures', 'fee_structure_items',
    'students', 'student_stages', 'student_steps', 'student_fees', 'student_documents',
    'payment_transactions'
  ] loop
    execute format(
      'create trigger trg_%1$s_updated_at before update on public.%1$I
         for each row execute function public.fn_set_updated_at()', t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- 5. Access helpers (used by RLS)
-- -----------------------------------------------------------------------------
-- Managers, finance and super_admin see every student. Executives see the
-- students assigned to them or created by them.
create or replace function public.can_access_student(p_student_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select case public.current_app_role()
    when 'super_admin'          then true
    when 'processing_manager'   then true
    when 'accounts_finance'     then true
    when 'processing_executive' then exists (
      select 1 from public.students s
      where s.id = p_student_id
        and (s.assigned_executive_id = auth.uid() or s.created_by = auth.uid()))
    else false
  end
$$;

create or replace function public.fn_log_activity(
  p_student_id uuid, p_action text, p_entity_type text, p_entity_id uuid, p_details jsonb default '{}'::jsonb
) returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (p_student_id, auth.uid(), public.current_app_role(), p_action, p_entity_type, p_entity_id,
          coalesce(p_details, '{}'::jsonb));
end $$;

-- -----------------------------------------------------------------------------
-- 6. Workflow engine (database side)
-- -----------------------------------------------------------------------------

-- Unlock a stage: stage -> in_progress, first step -> pending, stage docs -> pending_upload.
create or replace function public.fn_unlock_stage(p_student_id uuid, p_stage_number int)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_stage public.student_stages;
  v_docs  int;
begin
  select * into v_stage from public.student_stages
   where student_id = p_student_id and stage_number = p_stage_number;
  if not found or v_stage.status <> 'locked' then
    return;
  end if;

  update public.student_stages
     set status = 'in_progress', unlocked_at = now()
   where id = v_stage.id;

  update public.student_steps
     set status = 'pending', unlocked_at = now()
   where id = (select id from public.student_steps
                where student_stage_id = v_stage.id and status = 'locked'
                order by step_number limit 1);

  update public.student_documents
     set status = 'pending_upload', unlocked_at = now()
   where student_id = p_student_id and student_stage_id = v_stage.id and status = 'locked';
  get diagnostics v_docs = row_count;

  update public.students set current_stage_number = p_stage_number where id = p_student_id;

  perform public.fn_log_activity(p_student_id, 'stage.unlocked', 'student_stage', v_stage.id,
    jsonb_build_object('stage_number', p_stage_number, 'stage_name', v_stage.name, 'documents_unlocked', v_docs));
end $$;

-- Propagates all automatic transitions for one student until stable:
--   1) locked fees whose unlock rule is satisfied -> due
--   2) all gate fees paid -> Gate 0 cleared -> Stage 1 unlocked
--   3) in-progress stage with every step done -> completed -> next stage unlocked
create or replace function public.fn_sync_student_workflow(p_student_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_student public.students;
  v_fee     public.student_fees;
  v_stage   public.student_stages;
  v_changed boolean := true;
  v_guard   int := 0;
  v_next    int;
begin
  while v_changed and v_guard < 100 loop
    v_changed := false;
    v_guard := v_guard + 1;
    select * into v_student from public.students where id = p_student_id;

    -- 1) Fee unlocking
    for v_fee in
      select f.* from public.student_fees f
       where f.student_id = p_student_id and f.status = 'locked'
       order by f.sequence
    loop
      if (v_fee.unlock_after_step_code is null or exists (
            select 1 from public.student_steps s
             where s.student_id = p_student_id and s.code = v_fee.unlock_after_step_code
               and s.status in ('completed', 'not_applicable')))
         and (v_fee.unlock_after_fee_code is null or exists (
            select 1 from public.student_fees f2
             where f2.student_id = p_student_id and f2.code = v_fee.unlock_after_fee_code
               and f2.status in ('paid', 'waived')))
      then
        update public.student_fees set status = 'due', unlocked_at = now() where id = v_fee.id;
        perform public.fn_log_activity(p_student_id, 'fee.unlocked', 'student_fee', v_fee.id,
          jsonb_build_object('code', v_fee.code, 'name', v_fee.name, 'amount', v_fee.amount, 'currency', v_fee.currency));
        v_changed := true;
      end if;
    end loop;

    -- 2) Gate 0
    if v_student.gate0_cleared_at is null and not exists (
         select 1 from public.student_fees f
          where f.student_id = p_student_id and f.is_gate and f.status not in ('paid', 'waived'))
    then
      update public.students set gate0_cleared_at = now() where id = p_student_id;
      perform public.fn_log_activity(p_student_id, 'gate0.cleared', 'student', p_student_id, '{}'::jsonb);
      select min(stage_number) into v_next from public.student_stages where student_id = p_student_id;
      if v_next is not null then
        perform public.fn_unlock_stage(p_student_id, v_next);
      end if;
      v_changed := true;
      continue;
    end if;

    -- 3) Stage completion
    for v_stage in
      select st.* from public.student_stages st
       where st.student_id = p_student_id and st.status = 'in_progress'
       order by st.stage_number
    loop
      if not exists (
           select 1 from public.student_steps s
            where s.student_stage_id = v_stage.id and s.status not in ('completed', 'not_applicable'))
      then
        update public.student_stages set status = 'completed', completed_at = now() where id = v_stage.id;
        perform public.fn_log_activity(p_student_id, 'stage.completed', 'student_stage', v_stage.id,
          jsonb_build_object('stage_number', v_stage.stage_number, 'stage_name', v_stage.name));

        select min(stage_number) into v_next from public.student_stages
         where student_id = p_student_id and stage_number > v_stage.stage_number;
        if v_next is not null then
          perform public.fn_unlock_stage(p_student_id, v_next);
        else
          update public.students set status = 'completed', completed_at = now() where id = p_student_id;
          perform public.fn_log_activity(p_student_id, 'student.completed', 'student', p_student_id, '{}'::jsonb);
        end if;
        v_changed := true;
      end if;
    end loop;
  end loop;
end $$;

-- Ordered list of blockers preventing a step from being completed.
-- Empty array = step can be completed now.
create or replace function public.fn_step_blockers(p_step_id uuid, p_mark_not_applicable boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_step     public.student_steps;
  v_stage    public.student_stages;
  v_student  public.students;
  v_prev     public.student_steps;
  v_blockers jsonb := '[]'::jsonb;
  r          record;
begin
  select * into v_step from public.student_steps where id = p_step_id;
  if not found then
    return jsonb_build_array(jsonb_build_object('code', 'NOT_FOUND', 'message', 'Sub-stage not found.'));
  end if;
  select * into v_student from public.students where id = v_step.student_id;
  select * into v_stage   from public.student_stages where id = v_step.student_stage_id;

  if v_step.status in ('completed', 'not_applicable') then
    return jsonb_build_array(jsonb_build_object('code', 'STEP_ALREADY_DONE',
      'message', format('"%s" is already %s.', v_step.name, replace(v_step.status::text, '_', ' '))));
  end if;
  if v_student.status <> 'active' then
    v_blockers := v_blockers || jsonb_build_object('code', 'STUDENT_INACTIVE',
      'message', format('Student is %s; workflow actions are frozen.', replace(v_student.status::text, '_', ' ')));
  end if;
  if v_student.gate0_cleared_at is null then
    return v_blockers || jsonb_build_object('code', 'GATE0_LOCKED',
      'message', 'Admission Fee must be verified paid before any stage unlocks.');
  end if;
  if v_stage.status <> 'in_progress' then
    return v_blockers || jsonb_build_object('code', 'STAGE_LOCKED',
      'message', format('Stage %s (%s) is locked. Complete the previous stage first.', v_stage.stage_number, v_stage.name));
  end if;
  if v_step.status = 'locked' then
    select * into v_prev from public.student_steps
     where student_stage_id = v_step.student_stage_id and step_number < v_step.step_number
       and status not in ('completed', 'not_applicable')
     order by step_number limit 1;
    v_blockers := v_blockers || jsonb_build_object('code', 'STEP_LOCKED',
      'message', format('Complete "%s" first. Sub-stages must be completed in order.', coalesce(v_prev.name, 'the previous sub-stage')));
  end if;
  if p_mark_not_applicable and not v_step.is_optional then
    v_blockers := v_blockers || jsonb_build_object('code', 'STEP_NOT_OPTIONAL',
      'message', format('"%s" is mandatory and cannot be marked not applicable.', v_step.name));
  end if;

  -- Payment blockers
  for r in
    select f.code, f.name, f.status from public.student_fees f
     where f.student_id = v_step.student_id
       and f.status not in ('paid', 'waived')
       and (v_step.payment_gate = 'all_fees'
            or (v_step.payment_gate = 'specific_fees' and f.code = any(v_step.required_fee_codes)))
     order by f.sequence
  loop
    v_blockers := v_blockers || jsonb_build_object('code', 'PAYMENT_REQUIRED',
      'message', format('%s must be verified paid (currently %s).', r.name, replace(r.status::text, '_', ' ')),
      'fee_code', r.code);
  end loop;

  -- Document blockers (waived when legitimately marking N/A)
  if not p_mark_not_applicable then
    for r in
      select d.code, d.name, d.status from public.student_documents d
       where d.student_id = v_step.student_id
         and d.code = any(v_step.required_document_codes)
         and d.status <> 'approved'
       order by d.stage_number, d.sort_order
    loop
      v_blockers := v_blockers || jsonb_build_object('code', 'DOCUMENT_APPROVAL_REQUIRED',
        'message', format('%s must be approved (currently %s).', r.name, replace(r.status::text, '_', ' ')),
        'document_code', r.code);
    end loop;
  end if;

  return v_blockers;
end $$;

-- Single source of truth for "where is this student and what blocks them".
create or replace function public.get_student_gatekeeper_summary(p_student_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_student   public.students;
  v_stage     public.student_stages;
  v_next      public.student_steps;
  v_total     int;
  v_done      int;
  v_stage_total int;
  v_stage_done  int;
  v_blockers  jsonb := '[]'::jsonb;
begin
  if not public.can_access_student(p_student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;
  select * into v_student from public.students where id = p_student_id;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Student not found.');
  end if;

  select count(*), count(*) filter (where status in ('completed', 'not_applicable'))
    into v_total, v_done
    from public.student_steps where student_id = p_student_id;

  select * into v_stage from public.student_stages
   where student_id = p_student_id and status = 'in_progress'
   order by stage_number limit 1;

  if v_stage.id is not null then
    select count(*), count(*) filter (where status in ('completed', 'not_applicable'))
      into v_stage_total, v_stage_done
      from public.student_steps where student_stage_id = v_stage.id;
    select * into v_next from public.student_steps
     where student_stage_id = v_stage.id and status = 'pending'
     order by step_number limit 1;
    if v_next.id is not null then
      v_blockers := public.fn_step_blockers(v_next.id, false);
    end if;
  end if;

  return jsonb_build_object(
    'student_id', v_student.id,
    'student_code', v_student.student_code,
    'status', v_student.status,
    'gate0_cleared', v_student.gate0_cleared_at is not null,
    'gate0_cleared_at', v_student.gate0_cleared_at,
    'current_stage_number', v_student.current_stage_number,
    'progress', jsonb_build_object(
      'completed_steps', v_done,
      'total_steps', v_total,
      'percent', case when v_total = 0 then 0 else round(v_done * 100.0 / v_total)::int end),
    'current_stage', case when v_stage.id is null then null else jsonb_build_object(
      'id', v_stage.id, 'stage_number', v_stage.stage_number, 'name', v_stage.name,
      'unlocked_at', v_stage.unlocked_at,
      'completed_steps', v_stage_done, 'total_steps', v_stage_total) end,
    'next_step', case when v_next.id is null then null else jsonb_build_object(
      'id', v_next.id, 'code', v_next.code, 'name', v_next.name,
      'stage_number', v_next.stage_number, 'step_number', v_next.step_number,
      'is_optional', v_next.is_optional, 'unlocked_at', v_next.unlocked_at,
      'days_waiting', greatest(0, extract(day from now() - coalesce(v_next.unlocked_at, now())))::int,
      'can_complete', jsonb_array_length(v_blockers) = 0,
      'blockers', v_blockers) end,
    'fees', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', f.id, 'code', f.code, 'name', f.name, 'sequence', f.sequence,
        'amount', f.amount, 'currency', f.currency, 'status', f.status,
        'amount_paid', f.amount_paid,
        'amount_pending', coalesce((select sum(t.amount) from public.payment_transactions t
                                     where t.student_fee_id = f.id and t.status = 'pending_verification'), 0),
        'is_gate', f.is_gate, 'unlocked_at', f.unlocked_at, 'paid_at', f.paid_at) order by f.sequence)
      from public.student_fees f where f.student_id = p_student_id), '[]'::jsonb),
    'fee_totals', coalesce((
      select jsonb_agg(jsonb_build_object('currency', x.currency, 'total', x.total, 'paid', x.paid,
                                          'outstanding', x.total - x.paid) order by x.currency)
      from (select f.currency, sum(f.amount) total, sum(f.amount_paid) paid
              from public.student_fees f where f.student_id = p_student_id group by f.currency) x), '[]'::jsonb),
    'documents', (
      select jsonb_build_object(
        'total', count(*),
        'locked', count(*) filter (where status = 'locked'),
        'pending_upload', count(*) filter (where status = 'pending_upload'),
        'uploaded', count(*) filter (where status = 'uploaded'),
        'in_review', count(*) filter (where status = 'in_review'),
        'approved', count(*) filter (where status = 'approved'),
        'rejected', count(*) filter (where status = 'rejected'))
      from public.student_documents where student_id = p_student_id)
  );
end $$;

-- -----------------------------------------------------------------------------
-- 7. Student lifecycle triggers
-- -----------------------------------------------------------------------------
create or replace function public.fn_students_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_role public.app_role := public.current_app_role();
  v_uni  public.universities;
  v_year int := extract(year from now())::int;
  v_seq  int;
begin
  -- Authenticated callers must be onboarding staff; service_role (auth.uid() null) is allowed for imports.
  if auth.uid() is not null and (v_role is null or v_role not in ('super_admin', 'processing_manager', 'processing_executive')) then
    perform public.fn_raise('FORBIDDEN', 'Your role cannot onboard students.');
  end if;

  select * into v_uni from public.universities where id = new.university_id;
  if not found or not v_uni.is_active then
    perform public.fn_raise('UNIVERSITY_INACTIVE', 'Selected university is not active.');
  end if;
  if not exists (select 1 from public.countries c where c.id = v_uni.country_id and c.is_active) then
    perform public.fn_raise('COUNTRY_INACTIVE', 'Selected university''s country is not active.');
  end if;

  -- Resolve templates server-side; never trust client-provided ids.
  new.workflow_template_id := v_uni.workflow_template_id;
  select fs.id into new.fee_structure_id from public.fee_structures fs
   where fs.university_id = v_uni.id and fs.is_active;
  if new.fee_structure_id is null then
    perform public.fn_raise('NO_FEE_STRUCTURE', format('%s has no active fee structure.', v_uni.name));
  end if;

  -- Force system-controlled fields.
  insert into public.student_code_counters as c (year, last_value) values (v_year, 1)
  on conflict (year) do update set last_value = c.last_value + 1
  returning last_value into v_seq;
  new.student_code         := format('TRV-%s-%s', v_year, lpad(v_seq::text, 4, '0'));
  new.status               := 'active';
  new.current_stage_number := 0;
  new.gate0_cleared_at     := null;
  new.completed_at         := null;
  new.created_by           := auth.uid();
  new.passport_number      := nullif(upper(trim(new.passport_number)), '');
  if v_role = 'processing_executive' then
    new.assigned_executive_id := auth.uid();
    new.assigned_manager_id   := null;
  end if;
  return new;
end $$;

create trigger trg_students_before_insert before insert on public.students
  for each row execute function public.fn_students_before_insert();

-- Atomic snapshot: copy templates into per-student rows, then run Gate 0 sync.
create or replace function public.fn_students_snapshot()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_stage_count int;
  v_step_count  int;
  v_fee_count   int;
  v_bad_code    text;
begin
  insert into public.student_stages (student_id, stage_template_id, stage_number, code, name, description, sla_days)
  select new.id, st.id, st.stage_number, st.code, st.name, st.description, st.sla_days
    from public.workflow_stage_templates st
   where st.workflow_template_id = new.workflow_template_id;
  get diagnostics v_stage_count = row_count;

  insert into public.student_steps (
    student_id, student_stage_id, step_template_id, stage_number, step_number, code, name, description,
    is_optional, payment_gate, required_fee_codes, required_document_codes, sla_days)
  select new.id, ss.id, t.id, ss.stage_number, t.step_number, t.code, t.name, t.description,
         t.is_optional, t.payment_gate, t.required_fee_codes, t.required_document_codes, t.sla_days
    from public.workflow_step_templates t
    join public.student_stages ss on ss.stage_template_id = t.stage_template_id and ss.student_id = new.id;
  get diagnostics v_step_count = row_count;

  insert into public.student_documents (
    student_id, student_stage_id, document_template_id, kind, code, name, description, stage_number, is_required, sort_order)
  select new.id, ss.id, dt.id, 'checklist', dt.code, dt.name, dt.description, ss.stage_number, dt.is_required, dt.sort_order
    from public.document_templates dt
    join public.student_stages ss on ss.stage_template_id = dt.stage_template_id and ss.student_id = new.id
   where dt.workflow_template_id = new.workflow_template_id;

  insert into public.student_fees (
    student_id, fee_item_id, code, name, sequence, amount, currency, is_gate, unlock_after_step_code, unlock_after_fee_code)
  select new.id, i.id, i.code, i.name, i.sequence, i.amount, i.currency, i.is_gate, i.unlock_after_step_code, i.unlock_after_fee_code
    from public.fee_structure_items i
   where i.fee_structure_id = new.fee_structure_id;
  get diagnostics v_fee_count = row_count;

  if v_stage_count = 0 or v_step_count = 0 then
    perform public.fn_raise('TEMPLATE_INCOMPLETE', 'Workflow template has no stages or steps.');
  end if;
  if v_fee_count = 0 then
    perform public.fn_raise('TEMPLATE_INCOMPLETE', 'Fee structure has no fee items.');
  end if;

  -- Validate snapshot integrity: every referenced code must exist in this snapshot.
  select coalesce(f.unlock_after_step_code, f.unlock_after_fee_code) into v_bad_code
    from public.student_fees f
   where f.student_id = new.id
     and ((f.unlock_after_step_code is not null and not exists (
             select 1 from public.student_steps s where s.student_id = new.id and s.code = f.unlock_after_step_code))
       or (f.unlock_after_fee_code is not null and not exists (
             select 1 from public.student_fees f2 where f2.student_id = new.id and f2.code = f.unlock_after_fee_code)))
   limit 1;
  if v_bad_code is not null then
    perform public.fn_raise('TEMPLATE_INCOMPLETE', format('Fee unlock rule references unknown code %s.', v_bad_code));
  end if;

  select req.code into v_bad_code
    from public.student_steps s
   cross join lateral unnest(s.required_fee_codes || s.required_document_codes) as req(code)
   where s.student_id = new.id
     and not exists (select 1 from public.student_fees f where f.student_id = new.id and f.code = req.code)
     and not exists (select 1 from public.student_documents d where d.student_id = new.id and d.code = req.code)
   limit 1;
  if v_bad_code is not null then
    perform public.fn_raise('TEMPLATE_INCOMPLETE', format('Step requirement references unknown code %s.', v_bad_code));
  end if;

  perform public.fn_log_activity(new.id, 'student.created', 'student', new.id, jsonb_build_object(
    'student_code', new.student_code, 'university_id', new.university_id,
    'workflow_template_id', new.workflow_template_id, 'fee_structure_id', new.fee_structure_id,
    'stages', v_stage_count, 'steps', v_step_count, 'fees', v_fee_count));

  perform public.fn_sync_student_workflow(new.id);
  return null;
end $$;

create trigger trg_students_snapshot after insert on public.students
  for each row execute function public.fn_students_snapshot();

-- Only managers / super_admin may (re)assign students.
create or replace function public.fn_students_guard_update()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null
     and (new.assigned_executive_id is distinct from old.assigned_executive_id
          or new.assigned_manager_id is distinct from old.assigned_manager_id)
     and not public.has_any_role(array['super_admin', 'processing_manager']::public.app_role[])
  then
    perform public.fn_raise('FORBIDDEN', 'Only managers can change student assignments.');
  end if;
  new.passport_number := nullif(upper(trim(new.passport_number)), '');
  return new;
end $$;

create trigger trg_students_guard_update before update on public.students
  for each row execute function public.fn_students_guard_update();

-- -----------------------------------------------------------------------------
-- 8. RPCs (the only write path for workflow state)
-- -----------------------------------------------------------------------------

-- 8.1 Complete (or mark N/A) the next sub-stage.
create or replace function public.complete_student_step(
  p_step_id uuid, p_mark_not_applicable boolean default false, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_student_id uuid;
  v_step       public.student_steps;
  v_blockers   jsonb;
  v_note       text := nullif(trim(p_note), '');
begin
  if not public.has_any_role(array['super_admin', 'processing_manager', 'processing_executive']::public.app_role[]) then
    perform public.fn_raise('FORBIDDEN', 'Your role cannot update workflow steps.');
  end if;

  select student_id into v_student_id from public.student_steps where id = p_step_id;
  if v_student_id is null then
    perform public.fn_raise('NOT_FOUND', 'Sub-stage not found.');
  end if;
  if not public.can_access_student(v_student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;

  -- Serialize all workflow mutations per student.
  perform 1 from public.students where id = v_student_id for update;
  select * into v_step from public.student_steps where id = p_step_id for update;

  v_blockers := public.fn_step_blockers(p_step_id, coalesce(p_mark_not_applicable, false));
  if jsonb_array_length(v_blockers) > 0 then
    perform public.fn_raise(v_blockers -> 0 ->> 'code', v_blockers -> 0 ->> 'message');
  end if;
  if p_mark_not_applicable and (v_note is null or length(v_note) < 5) then
    perform public.fn_raise('NOTE_REQUIRED', 'A note (min 5 characters) is required to mark a sub-stage not applicable.');
  end if;

  update public.student_steps
     set status = case when p_mark_not_applicable then 'not_applicable'::public.step_status else 'completed'::public.step_status end,
         completed_at = now(), completed_by = auth.uid(), completion_note = v_note
   where id = p_step_id;

  update public.student_steps
     set status = 'pending', unlocked_at = now()
   where id = (select id from public.student_steps
                where student_stage_id = v_step.student_stage_id and step_number > v_step.step_number
                  and status = 'locked'
                order by step_number limit 1);

  perform public.fn_log_activity(v_student_id,
    case when p_mark_not_applicable then 'step.not_applicable' else 'step.completed' end,
    'student_step', p_step_id,
    jsonb_build_object('code', v_step.code, 'name', v_step.name, 'stage_number', v_step.stage_number,
                       'step_number', v_step.step_number, 'note', v_note));

  perform public.fn_sync_student_workflow(v_student_id);
  return public.get_student_gatekeeper_summary(v_student_id);
end $$;

-- 8.2 Log a (partial) payment against an unlocked fee. Goes to finance for verification.
create or replace function public.log_payment_transaction(
  p_student_fee_id uuid, p_amount numeric, p_payment_method public.payment_method,
  p_paid_on date, p_receipt_path text, p_reference_number text default null, p_notes text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_fee     public.student_fees;
  v_status  public.student_status;
  v_pending numeric;
  v_id      uuid;
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Not authorised.');
  end if;
  select * into v_fee from public.student_fees where id = p_student_fee_id;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Fee not found.');
  end if;
  if not public.can_access_student(v_fee.student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;

  select status into v_status from public.students where id = v_fee.student_id for update;
  select * into v_fee from public.student_fees where id = p_student_fee_id for update;

  if v_status <> 'active' then
    perform public.fn_raise('STUDENT_INACTIVE', 'Student is not active.');
  end if;
  if v_fee.status = 'locked' then
    perform public.fn_raise('FEE_LOCKED', format('%s is locked. Payments must follow the fee sequence.', v_fee.name));
  end if;
  if v_fee.status in ('paid', 'waived') then
    perform public.fn_raise('FEE_SETTLED', format('%s is already settled.', v_fee.name));
  end if;
  if p_amount is null or p_amount <= 0 then
    perform public.fn_raise('INVALID_AMOUNT', 'Amount must be greater than zero.');
  end if;
  if p_paid_on is null or p_paid_on > current_date then
    perform public.fn_raise('INVALID_DATE', 'Payment date cannot be in the future.');
  end if;
  if p_receipt_path is null or p_receipt_path not like (v_fee.student_id::text || '/' || v_fee.id::text || '/%') then
    perform public.fn_raise('RECEIPT_REQUIRED', 'A receipt uploaded to payment-receipts/<student>/<fee>/ is required.');
  end if;

  select coalesce(sum(amount), 0) into v_pending from public.payment_transactions
   where student_fee_id = v_fee.id and status = 'pending_verification';
  if p_amount > v_fee.amount - v_fee.amount_paid - v_pending then
    perform public.fn_raise('EXCEEDS_OUTSTANDING', format(
      'Amount exceeds outstanding balance (%s %s, incl. %s pending verification).',
      v_fee.currency, v_fee.amount - v_fee.amount_paid - v_pending, v_pending));
  end if;

  insert into public.payment_transactions (
    student_id, student_fee_id, amount, currency, payment_method, reference_number, paid_on, receipt_path, notes, logged_by)
  values (v_fee.student_id, v_fee.id, round(p_amount, 2), v_fee.currency, p_payment_method,
          nullif(trim(p_reference_number), ''), p_paid_on, p_receipt_path, nullif(trim(p_notes), ''), auth.uid())
  returning id into v_id;

  perform public.fn_log_activity(v_fee.student_id, 'payment.logged', 'payment_transaction', v_id,
    jsonb_build_object('fee_code', v_fee.code, 'fee_name', v_fee.name, 'amount', round(p_amount, 2),
                       'currency', v_fee.currency, 'method', p_payment_method));
  return v_id;
end $$;

-- 8.3 Finance verifies or rejects a logged payment. Verification auto-propagates
-- Gate 0 -> Stage 1 and sequential fee unlocks.
create or replace function public.verify_payment_transaction(
  p_transaction_id uuid, p_decision text, p_reason text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_txn      public.payment_transactions;
  v_fee      public.student_fees;
  v_reason   text := nullif(trim(p_reason), '');
  v_new_paid numeric;
  v_new_status public.fee_status;
begin
  if not public.has_any_role(array['super_admin', 'accounts_finance']::public.app_role[]) then
    perform public.fn_raise('FORBIDDEN', 'Only Accounts/Finance or Super Admin can verify payments.');
  end if;
  if p_decision not in ('verified', 'rejected') then
    perform public.fn_raise('INVALID_DECISION', 'Decision must be verified or rejected.');
  end if;

  select * into v_txn from public.payment_transactions where id = p_transaction_id;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Transaction not found.');
  end if;
  perform 1 from public.students where id = v_txn.student_id for update;
  select * into v_txn from public.payment_transactions where id = p_transaction_id for update;
  select * into v_fee from public.student_fees where id = v_txn.student_fee_id for update;

  if v_txn.status <> 'pending_verification' then
    perform public.fn_raise('INVALID_STATE', format('Transaction is already %s.', replace(v_txn.status::text, '_', ' ')));
  end if;
  if v_txn.logged_by = auth.uid() and public.current_app_role() <> 'super_admin' then
    perform public.fn_raise('SEGREGATION_OF_DUTIES', 'You cannot verify a payment you logged yourself.');
  end if;

  if p_decision = 'rejected' then
    if v_reason is null or length(v_reason) < 5 then
      perform public.fn_raise('REASON_REQUIRED', 'A rejection reason (min 5 characters) is required.');
    end if;
    update public.payment_transactions
       set status = 'rejected', verified_by = auth.uid(), verified_at = now(), rejection_reason = v_reason
     where id = v_txn.id;
    perform public.fn_log_activity(v_txn.student_id, 'payment.rejected', 'payment_transaction', v_txn.id,
      jsonb_build_object('fee_code', v_fee.code, 'amount', v_txn.amount, 'currency', v_txn.currency, 'reason', v_reason));
    return public.get_student_gatekeeper_summary(v_txn.student_id);
  end if;

  if v_fee.status = 'locked' then
    perform public.fn_raise('FEE_LOCKED', format('%s is locked; cannot verify payment against it.', v_fee.name));
  end if;
  if v_fee.status in ('paid', 'waived') then
    perform public.fn_raise('FEE_SETTLED', format('%s is already settled.', v_fee.name));
  end if;
  v_new_paid := v_fee.amount_paid + v_txn.amount;
  if v_new_paid > v_fee.amount then
    perform public.fn_raise('OVERPAYMENT', format('Verifying would exceed the fee total (%s %s).', v_fee.currency, v_fee.amount));
  end if;
  v_new_status := case when v_new_paid >= v_fee.amount then 'paid' else 'partially_paid' end;

  update public.payment_transactions
     set status = 'verified', verified_by = auth.uid(), verified_at = now()
   where id = v_txn.id;
  update public.student_fees
     set amount_paid = v_new_paid, status = v_new_status,
         paid_at = case when v_new_status = 'paid' then now() else null end
   where id = v_fee.id;

  perform public.fn_log_activity(v_txn.student_id, 'payment.verified', 'payment_transaction', v_txn.id,
    jsonb_build_object('fee_code', v_fee.code, 'amount', v_txn.amount, 'currency', v_txn.currency,
                       'fee_amount_paid', v_new_paid, 'fee_status', v_new_status));
  if v_new_status = 'paid' then
    perform public.fn_log_activity(v_txn.student_id, 'fee.paid', 'student_fee', v_fee.id,
      jsonb_build_object('code', v_fee.code, 'name', v_fee.name, 'amount', v_fee.amount, 'currency', v_fee.currency));
  end if;

  perform public.fn_sync_student_workflow(v_txn.student_id);
  return public.get_student_gatekeeper_summary(v_txn.student_id);
end $$;

-- 8.4 Register an uploaded file (object already in storage) as a new document version.
create or replace function public.register_document_upload(
  p_document_id uuid, p_storage_path text, p_file_name text, p_mime_type text default null, p_size_bytes bigint default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_doc     public.student_documents;
  v_version int;
begin
  if not public.has_any_role(array['super_admin', 'processing_manager', 'processing_executive']::public.app_role[]) then
    perform public.fn_raise('FORBIDDEN', 'Your role cannot upload documents.');
  end if;
  select * into v_doc from public.student_documents where id = p_document_id;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Document not found.');
  end if;
  if not public.can_access_student(v_doc.student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;
  perform 1 from public.students where id = v_doc.student_id for update;
  select * into v_doc from public.student_documents where id = p_document_id for update;

  if v_doc.status = 'locked' then
    perform public.fn_raise('DOCUMENT_LOCKED', format('%s is locked until its stage unlocks.', v_doc.name));
  end if;
  if v_doc.status not in ('pending_upload', 'rejected') then
    perform public.fn_raise('INVALID_STATE', format('%s is %s; upload is only allowed when pending or rejected.',
      v_doc.name, replace(v_doc.status::text, '_', ' ')));
  end if;
  if p_storage_path is null or p_storage_path not like (v_doc.student_id::text || '/' || v_doc.id::text || '/%') then
    perform public.fn_raise('INVALID_PATH', 'Storage path must be <student_id>/<document_id>/<file>.');
  end if;
  if nullif(trim(p_file_name), '') is null then
    perform public.fn_raise('INVALID_FILE', 'File name is required.');
  end if;

  v_version := v_doc.current_version + 1;
  insert into public.student_document_versions (
    student_document_id, student_id, version, storage_path, file_name, mime_type, size_bytes, uploaded_by)
  values (v_doc.id, v_doc.student_id, v_version, p_storage_path, trim(p_file_name), p_mime_type, p_size_bytes, auth.uid());

  update public.student_documents
     set status = 'uploaded', current_version = v_version, storage_path = p_storage_path,
         file_name = trim(p_file_name), mime_type = p_mime_type, size_bytes = p_size_bytes,
         uploaded_by = auth.uid(), uploaded_at = now(),
         reviewed_by = null, reviewed_at = null, rejection_reason = null
   where id = v_doc.id;

  perform public.fn_log_activity(v_doc.student_id, 'document.uploaded', 'student_document', v_doc.id,
    jsonb_build_object('code', v_doc.code, 'name', v_doc.name, 'version', v_version, 'file_name', trim(p_file_name)));
  return jsonb_build_object('document_id', v_doc.id, 'version', v_version, 'status', 'uploaded');
end $$;

-- 8.5 Review a document: start_review | approved | rejected (rejection needs a reason).
create or replace function public.review_document(
  p_document_id uuid, p_decision text, p_reason text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_doc    public.student_documents;
  v_reason text := nullif(trim(p_reason), '');
  v_new    public.document_status;
begin
  if not public.has_any_role(array['super_admin', 'processing_manager']::public.app_role[]) then
    perform public.fn_raise('FORBIDDEN', 'Only managers can review documents.');
  end if;
  if p_decision not in ('start_review', 'approved', 'rejected') then
    perform public.fn_raise('INVALID_DECISION', 'Decision must be start_review, approved or rejected.');
  end if;
  select * into v_doc from public.student_documents where id = p_document_id;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Document not found.');
  end if;
  perform 1 from public.students where id = v_doc.student_id for update;
  select * into v_doc from public.student_documents where id = p_document_id for update;

  if p_decision = 'start_review' then
    if v_doc.status <> 'uploaded' then
      perform public.fn_raise('INVALID_STATE', 'Only uploaded documents can move to review.');
    end if;
    v_new := 'in_review';
  else
    if v_doc.status not in ('uploaded', 'in_review') then
      perform public.fn_raise('INVALID_STATE', format('%s is %s and cannot be reviewed.', v_doc.name, replace(v_doc.status::text, '_', ' ')));
    end if;
    if p_decision = 'rejected' and (v_reason is null or length(v_reason) < 5) then
      perform public.fn_raise('REASON_REQUIRED', 'A rejection reason (min 5 characters) is required.');
    end if;
    v_new := p_decision::public.document_status;
  end if;

  update public.student_documents
     set status = v_new,
         reviewed_by = case when v_new = 'in_review' then reviewed_by else auth.uid() end,
         reviewed_at = case when v_new = 'in_review' then reviewed_at else now() end,
         rejection_reason = case when v_new = 'rejected' then v_reason else null end
   where id = v_doc.id;

  update public.student_document_versions
     set review_status = v_new,
         reviewed_by = case when v_new = 'in_review' then null else auth.uid() end,
         reviewed_at = case when v_new = 'in_review' then null else now() end,
         rejection_reason = case when v_new = 'rejected' then v_reason else null end
   where student_document_id = v_doc.id and version = v_doc.current_version;

  perform public.fn_log_activity(v_doc.student_id, 'document.' || p_decision, 'student_document', v_doc.id,
    jsonb_build_object('code', v_doc.code, 'name', v_doc.name, 'version', v_doc.current_version, 'reason', v_reason));
  return jsonb_build_object('document_id', v_doc.id, 'status', v_new);
end $$;

-- 8.6 Ad-hoc document request (e.g. EQE, Apostille, TRC). Only after Gate 0.
create or replace function public.request_additional_document(
  p_student_id uuid, p_name text, p_tags text[] default '{}', p_note text default null, p_due_date date default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_student public.students;
  v_id      uuid;
  v_code    text;
begin
  if not public.has_any_role(array['super_admin', 'processing_manager', 'processing_executive']::public.app_role[]) then
    perform public.fn_raise('FORBIDDEN', 'Your role cannot request documents.');
  end if;
  if not public.can_access_student(p_student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;
  select * into v_student from public.students where id = p_student_id for update;
  if v_student.gate0_cleared_at is null then
    perform public.fn_raise('GATE0_LOCKED', 'Documents stay locked until the Admission Fee is verified paid.');
  end if;
  if nullif(trim(p_name), '') is null then
    perform public.fn_raise('INVALID_NAME', 'Document name is required.');
  end if;

  v_code := 'ADHOC_' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  insert into public.student_documents (
    student_id, kind, code, name, tags, stage_number, status, unlocked_at, request_note, requested_by, due_date, sort_order)
  values (p_student_id, 'additional_request', v_code, trim(p_name),
          coalesce((select array_agg(distinct upper(trim(t))) from unnest(p_tags) t where nullif(trim(t), '') is not null), '{}'),
          nullif(v_student.current_stage_number, 0), 'pending_upload', now(), nullif(trim(p_note), ''), auth.uid(), p_due_date, 1000)
  returning id into v_id;

  perform public.fn_log_activity(p_student_id, 'document.requested', 'student_document', v_id,
    jsonb_build_object('name', trim(p_name), 'tags', p_tags, 'due_date', p_due_date));
  return v_id;
end $$;

-- 8.7 Super admin: change a staff member's role / activation.
create or replace function public.admin_set_profile_role(
  p_user_id uuid, p_role public.app_role, p_is_active boolean default true
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_any_role(array['super_admin']::public.app_role[]) then
    perform public.fn_raise('FORBIDDEN', 'Only Super Admin can change roles.');
  end if;
  if p_user_id = auth.uid() and (p_role <> 'super_admin' or not p_is_active) then
    perform public.fn_raise('SELF_LOCKOUT', 'You cannot demote or deactivate yourself.');
  end if;
  update public.profiles set role = p_role, is_active = p_is_active where id = p_user_id;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Profile not found.');
  end if;
  perform public.fn_log_activity(null, 'profile.role_changed', 'profile', p_user_id,
    jsonb_build_object('role', p_role, 'is_active', p_is_active));
end $$;

-- -----------------------------------------------------------------------------
-- 9. Read views (security_invoker => caller's RLS applies). All KPIs read these.
-- -----------------------------------------------------------------------------
create view public.v_university_catalog with (security_invoker = true) as
select
  u.id, u.code, u.name, u.short_name, u.city, u.is_active,
  c.id   as country_id,   c.code as country_code, c.name as country_name,
  w.id   as workflow_template_id, w.name as workflow_name, w.version as workflow_version,
  fs.id  as fee_structure_id, fs.name as fee_structure_name,
  (select count(*) from public.fee_structure_items i where i.fee_structure_id = fs.id)::int as fee_item_count,
  coalesce((select jsonb_agg(jsonb_build_object('currency', x.currency, 'total', x.total) order by x.currency)
              from (select i.currency, sum(i.amount) as total from public.fee_structure_items i
                     where i.fee_structure_id = fs.id group by i.currency) x), '[]'::jsonb) as fee_totals,
  (select count(*) from public.workflow_stage_templates st where st.workflow_template_id = w.id)::int as stage_count,
  (select count(*) from public.workflow_step_templates t
     join public.workflow_stage_templates st on st.id = t.stage_template_id
    where st.workflow_template_id = w.id)::int as step_count,
  (select count(*) from public.document_templates d where d.workflow_template_id = w.id)::int as document_count
from public.universities u
join public.countries c on c.id = u.country_id
join public.workflow_templates w on w.id = u.workflow_template_id
left join public.fee_structures fs on fs.university_id = u.id and fs.is_active;

create view public.v_student_overview with (security_invoker = true) as
select
  s.id, s.student_code, s.full_name, s.email, s.phone, s.passport_number, s.status, s.intake,
  s.current_stage_number, s.gate0_cleared_at, s.assigned_executive_id, s.external_partner_id,
  s.created_at, s.updated_at,
  u.id as university_id, u.code as university_code, u.name as university_name,
  c.name as country_name,
  cs.name as current_stage_name,
  (select count(*) from public.student_steps x where x.student_id = s.id)::int as total_steps,
  (select count(*) from public.student_steps x where x.student_id = s.id
     and x.status in ('completed', 'not_applicable'))::int as completed_steps,
  (select x.name from public.student_steps x where x.student_id = s.id and x.status = 'pending'
    order by x.stage_number, x.step_number limit 1) as next_step_name,
  (select x.unlocked_at from public.student_steps x where x.student_id = s.id and x.status = 'pending'
    order by x.stage_number, x.step_number limit 1) as next_step_unlocked_at,
  (select count(*) from public.student_documents d where d.student_id = s.id
     and d.status in ('uploaded', 'in_review'))::int as documents_awaiting_review,
  (select count(*) from public.payment_transactions t where t.student_id = s.id
     and t.status = 'pending_verification')::int as payments_awaiting_verification
from public.students s
join public.universities u on u.id = s.university_id
join public.countries c on c.id = u.country_id
left join public.student_stages cs on cs.student_id = s.id and cs.stage_number = s.current_stage_number;

-- -----------------------------------------------------------------------------
-- 10. Row Level Security
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'profiles', 'countries', 'workflow_templates', 'workflow_stage_templates', 'workflow_step_templates',
    'document_templates', 'universities', 'fee_structures', 'fee_structure_items',
    'student_code_counters', 'students', 'student_stages', 'student_steps', 'student_fees',
    'student_documents', 'student_document_versions', 'payment_transactions',
    'activity_logs', 'partner_sync_logs'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- Profiles
create policy profiles_select on public.profiles for select to authenticated
  using ((select public.is_staff()) or id = (select auth.uid()));
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- Templates: all staff read, super_admin writes.
do $$
declare t text;
begin
  foreach t in array array[
    'countries', 'workflow_templates', 'workflow_stage_templates', 'workflow_step_templates',
    'document_templates', 'universities', 'fee_structures', 'fee_structure_items'
  ] loop
    execute format($p$create policy %1$s_select on public.%1$I for select to authenticated
                      using ((select public.is_staff()))$p$, t);
    execute format($p$create policy %1$s_insert on public.%1$I for insert to authenticated
                      with check ((select public.current_app_role()) = 'super_admin')$p$, t);
    execute format($p$create policy %1$s_update on public.%1$I for update to authenticated
                      using ((select public.current_app_role()) = 'super_admin')
                      with check ((select public.current_app_role()) = 'super_admin')$p$, t);
    execute format($p$create policy %1$s_delete on public.%1$I for delete to authenticated
                      using ((select public.current_app_role()) = 'super_admin')$p$, t);
  end loop;
end $$;

-- Students
create policy students_select on public.students for select to authenticated
  using (
    (select public.current_app_role()) in ('super_admin', 'processing_manager', 'accounts_finance')
    or ((select public.current_app_role()) = 'processing_executive'
        and (assigned_executive_id = (select auth.uid()) or created_by = (select auth.uid())))
  );
create policy students_insert on public.students for insert to authenticated
  with check ((select public.current_app_role()) in ('super_admin', 'processing_manager', 'processing_executive'));
create policy students_update on public.students for update to authenticated
  using (
    (select public.current_app_role()) in ('super_admin', 'processing_manager')
    or ((select public.current_app_role()) = 'processing_executive'
        and (assigned_executive_id = (select auth.uid()) or created_by = (select auth.uid())))
  )
  with check ((select public.current_app_role()) in ('super_admin', 'processing_manager', 'processing_executive'));

-- Snapshot + ledger tables: read-only for clients; writes only via RPCs.
do $$
declare t text;
begin
  foreach t in array array[
    'student_stages', 'student_steps', 'student_fees', 'student_documents',
    'student_document_versions', 'payment_transactions'
  ] loop
    execute format($p$create policy %1$s_select on public.%1$I for select to authenticated
                      using (public.can_access_student(student_id))$p$, t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
  end loop;
end $$;

create policy activity_logs_select on public.activity_logs for select to authenticated
  using (
    case when student_id is null
      then (select public.current_app_role()) in ('super_admin', 'processing_manager')
      else public.can_access_student(student_id)
    end
  );
revoke insert, update, delete, truncate on public.activity_logs from authenticated;

create policy partner_sync_logs_select on public.partner_sync_logs for select to authenticated
  using ((select public.current_app_role()) in ('super_admin', 'processing_manager'));
revoke insert, update, delete, truncate on public.partner_sync_logs from authenticated;

revoke all on public.student_code_counters from authenticated;

-- Column-level write guards
revoke update on public.profiles from authenticated;
grant  update (full_name, phone, avatar_url) on public.profiles to authenticated;
revoke insert, delete, truncate on public.profiles from authenticated;

revoke update, delete, truncate on public.students from authenticated;
grant  update (first_name, last_name, email, phone, passport_number, date_of_birth, gender, nationality,
               guardian_name, guardian_phone, address, intake, notes, external_partner_id,
               assigned_executive_id, assigned_manager_id)
  on public.students to authenticated;

revoke all on public.v_university_catalog, public.v_student_overview from anon;
grant select on public.v_university_catalog, public.v_student_overview to authenticated;

-- Functions: nothing executable by anon / public. Only RPCs + policy helpers for authenticated.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.current_app_role(), public.is_staff(), public.has_any_role(public.app_role[]),
  public.can_access_student(uuid), public.try_uuid(text),
  public.get_student_gatekeeper_summary(uuid),
  public.complete_student_step(uuid, boolean, text),
  public.log_payment_transaction(uuid, numeric, public.payment_method, date, text, text, text),
  public.verify_payment_transaction(uuid, text, text),
  public.register_document_upload(uuid, text, text, text, bigint),
  public.review_document(uuid, text, text),
  public.request_additional_document(uuid, text, text[], text, date),
  public.admin_set_profile_role(uuid, public.app_role, boolean)
to authenticated;
alter default privileges in schema public revoke execute on functions from public, anon;

-- -----------------------------------------------------------------------------
-- 11. Storage: private buckets + policies (downloads via short-lived signed URLs)
--   student-documents : <student_id>/<document_id>/v<n>-<file>
--   payment-receipts  : <student_id>/<student_fee_id>/<timestamp>-<file>
-- Objects are immutable (no update/delete policies) — every upload is a new version.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('student-documents', 'student-documents', false, 15728640,
   array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
  ('payment-receipts', 'payment-receipts', false, 10485760,
   array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy "travco: read student documents" on storage.objects for select to authenticated
  using (bucket_id = 'student-documents'
         and public.can_access_student(public.try_uuid((storage.foldername(name))[1])));

create policy "travco: upload unlocked student documents" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'student-documents'
    and public.has_any_role(array['super_admin', 'processing_manager', 'processing_executive']::public.app_role[])
    and public.can_access_student(public.try_uuid((storage.foldername(name))[1]))
    and exists (
      select 1 from public.student_documents d
       where d.id = public.try_uuid((storage.foldername(objects.name))[2])
         and d.student_id = public.try_uuid((storage.foldername(objects.name))[1])
         and d.status in ('pending_upload', 'rejected'))
  );

create policy "travco: read payment receipts" on storage.objects for select to authenticated
  using (bucket_id = 'payment-receipts'
         and public.can_access_student(public.try_uuid((storage.foldername(name))[1])));

create policy "travco: upload receipts for unlocked fees" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'payment-receipts'
    and public.is_staff()
    and public.can_access_student(public.try_uuid((storage.foldername(name))[1]))
    and exists (
      select 1 from public.student_fees f
       where f.id = public.try_uuid((storage.foldername(objects.name))[2])
         and f.student_id = public.try_uuid((storage.foldername(objects.name))[1])
         and f.status in ('due', 'partially_paid'))
  );

-- -----------------------------------------------------------------------------
-- 12. Seed data
-- -----------------------------------------------------------------------------
insert into public.countries (code, name, is_active) values
  ('GE', 'Georgia', true),
  ('RU', 'Russia',  true);

insert into public.workflow_templates (country_id, code, version, name, description)
select id, 'GEO_MBBS_STD', 1, 'Georgia Standard MBBS Workflow v1',
       'Shared admission processing workflow for Georgian MBBS universities.'
  from public.countries where code = 'GE';

insert into public.workflow_stage_templates (workflow_template_id, stage_number, code, name, description)
select w.id, s.n, s.code, s.name, s.descr
  from public.workflow_templates w
 cross join (values
   (1, 'PRE_ADMISSION',         'Pre-Admission',          'Application, interview and grammar test.'),
   (2, 'FINANCIAL_ONBOARDING',  'Financial Onboarding',   'Offer letter, loan documents, demand note and first installment.'),
   (3, 'REGULATORY_CLEARANCE',  'Regulatory Clearance',   'Document verification, EQE, degree recognition and ministry approval.'),
   (4, 'VISA_APPLICATION',      'Visa Application',       'Rector decree and visa processing.'),
   (5, 'TRAVEL_ONBOARDING',     'Travelling & Onboarding','Final payments, travel logistics and departure readiness.')
 ) as s(n, code, name, descr)
 where w.code = 'GEO_MBBS_STD' and w.version = 1;

insert into public.workflow_step_templates (
  stage_template_id, step_number, code, name, is_optional, payment_gate, required_fee_codes, required_document_codes)
select st.id, x.step_number, x.code, x.name, x.is_optional, x.payment_gate::public.payment_gate,
       x.fee_codes, x.doc_codes
  from public.workflow_stage_templates st
  join public.workflow_templates w on w.id = st.workflow_template_id and w.code = 'GEO_MBBS_STD' and w.version = 1
  join (values
    ('PRE_ADMISSION', 1, 'APPLICATION_SUBMITTED',     'Application Submitted',     false, 'none', '{}'::text[], '{}'::text[]),
    ('PRE_ADMISSION', 2, 'INTERVIEW_SCHEDULED',       'Interview Scheduled',       false, 'none', '{}', '{}'),
    ('PRE_ADMISSION', 3, 'GRAMMAR_TEST_SCHEDULED',    'Grammar Test Scheduled',    false, 'none', '{}', '{}'),
    ('PRE_ADMISSION', 4, 'INTERVIEW_COMPLETED',       'Interview Completed',       false, 'none', '{}', '{}'),
    ('PRE_ADMISSION', 5, 'GRAMMAR_TEST_COMPLETED',    'Grammar Test Completed',    false, 'none', '{}', '{}'),
    ('FINANCIAL_ONBOARDING', 1, 'OFFER_LETTER_ISSUED',         'Offer Letter Issued',            false, 'none', '{}', '{}'),
    ('FINANCIAL_ONBOARDING', 2, 'BANK_LOAN_DOCUMENTS',         'Bank Loan Documents',            true,  'none', '{}', '{}'),
    ('FINANCIAL_ONBOARDING', 3, 'DEMAND_NOTE_ISSUED',          'Demand Note Issued',             false, 'none', '{}', '{}'),
    ('FINANCIAL_ONBOARDING', 4, 'FIRST_INSTALLMENT_COMPLETED', 'First Installment Fee Completed',false, 'specific_fees', '{INSTALLMENT_1}', '{}'),
    ('FINANCIAL_ONBOARDING', 5, 'ENROLLMENT_CONFIRMED',        'Enrollment Confirmed',           false, 'none', '{}', '{}'),
    ('REGULATORY_CLEARANCE', 1, 'DOCUMENTS_VERIFIED',          'Documents Verified',             false, 'none', '{}',
       '{PASSPORT,CLASS_10_MARKSHEET,CLASS_12_MARKSHEET,BIRTH_CERTIFICATE,AADHAAR_CARD,PAN_CARD,CONFIRMATION_LETTER}'),
    ('REGULATORY_CLEARANCE', 2, 'EQE_ELIGIBLE',                'Eligible to Apply for EQE',      false, 'none', '{}', '{EQE_DOCUMENT}'),
    ('REGULATORY_CLEARANCE', 3, 'DEGREE_RECOGNITION_CLEARED',  'Degree Recognition Cleared',     false, 'none', '{}', '{}'),
    ('REGULATORY_CLEARANCE', 4, 'MINISTRY_ENROLLMENT_APPROVAL','Ministry Enrollment Approval',   false, 'none', '{}', '{MINISTRY_DOCUMENT}'),
    ('VISA_APPLICATION', 1, 'RECTOR_DECREE_ISSUED',       'Rector Decree Issued',        false, 'none', '{}', '{RECTOR_DOCUMENT}'),
    ('VISA_APPLICATION', 2, 'VISA_APPLICATION_SUBMITTED', 'Visa Application Submitted',  false, 'none', '{}', '{}'),
    ('VISA_APPLICATION', 3, 'VISA_APPROVED',              'Visa Approved',               false, 'none', '{}', '{}'),
    ('TRAVEL_ONBOARDING', 1, 'PRE_DEPARTURE_PAYMENT_CONFIRMED', 'Pre-Departure Payment Confirmed', false, 'all_fees', '{}', '{}'),
    ('TRAVEL_ONBOARDING', 2, 'FLIGHT_BOOKING',          'Flight Booking',          false, 'none', '{}', '{}'),
    ('TRAVEL_ONBOARDING', 3, 'HEALTH_INSURANCE',        'Health Insurance',        false, 'none', '{}', '{INSURANCE}'),
    ('TRAVEL_ONBOARDING', 4, 'ENDORSEMENT_LETTER',      'Endorsement Letter',      false, 'none', '{}', '{}'),
    ('TRAVEL_ONBOARDING', 5, 'NOC_CLEARANCE',           'NOC Clearance',           false, 'none', '{}', '{}'),
    ('TRAVEL_ONBOARDING', 6, 'ALL_SET_FOR_DEPARTURE',   'All Set for Departure',   false, 'none', '{}', '{HOSTEL_LETTER}')
  ) as x(stage_code, step_number, code, name, is_optional, payment_gate, fee_codes, doc_codes)
    on x.stage_code = st.code;

insert into public.document_templates (workflow_template_id, stage_template_id, code, name, sort_order)
select w.id, st.id, d.code, d.name, d.sort_order
  from public.workflow_templates w
  join public.workflow_stage_templates st on st.workflow_template_id = w.id
  join (values
    ('PRE_ADMISSION', 'PASSPORT',            'Passport',              1),
    ('PRE_ADMISSION', 'CLASS_10_MARKSHEET',  'Class 10th Marksheet',  2),
    ('PRE_ADMISSION', 'CLASS_12_MARKSHEET',  'Class 12th Marksheet',  3),
    ('PRE_ADMISSION', 'BIRTH_CERTIFICATE',   'Birth Certificate',     4),
    ('PRE_ADMISSION', 'AADHAAR_CARD',        'Aadhaar Card',          5),
    ('PRE_ADMISSION', 'PAN_CARD',            'PAN Card',              6),
    ('FINANCIAL_ONBOARDING', 'MOTHER_PAN_CARD',     'Mother''s PAN Card',     1),
    ('FINANCIAL_ONBOARDING', 'MOTHER_AADHAAR_CARD', 'Mother''s Aadhaar Card', 2),
    ('FINANCIAL_ONBOARDING', 'FATHER_PAN_CARD',     'Father''s PAN Card',     3),
    ('FINANCIAL_ONBOARDING', 'FATHER_AADHAAR_CARD', 'Father''s Aadhaar Card', 4),
    ('FINANCIAL_ONBOARDING', 'CONFIRMATION_LETTER', 'Confirmation Letter',    5),
    ('REGULATORY_CLEARANCE', 'EQE_DOCUMENT',      'EQE Document',      1),
    ('REGULATORY_CLEARANCE', 'MINISTRY_DOCUMENT', 'Ministry Document', 2),
    ('VISA_APPLICATION',     'RECTOR_DOCUMENT',   'Rector Document',   1),
    ('TRAVEL_ONBOARDING',    'INSURANCE',         'Insurance',         1),
    ('TRAVEL_ONBOARDING',    'HOSTEL_LETTER',     'Hostel Letter',     2)
  ) as d(stage_code, code, name, sort_order) on d.stage_code = st.code
 where w.code = 'GEO_MBBS_STD' and w.version = 1;

insert into public.universities (country_id, workflow_template_id, code, name, short_name, city)
select c.id, w.id, u.code, u.name, u.short_name, 'Tbilisi'
  from public.countries c
  join public.workflow_templates w on w.country_id = c.id and w.code = 'GEO_MBBS_STD' and w.version = 1
 cross join (values
   ('SEU',      'SEU – Georgian National University', 'SEU'),
   ('EW',       'EW – East-West University',          'East-West'),
   ('AVICENNA', 'Avicenna University',                'Avicenna')
 ) as u(code, name, short_name)
 where c.code = 'GE';

insert into public.fee_structures (university_id, name, version)
select id, short_name || ' Standard MBBS Fees v1', 1 from public.universities
 where code in ('SEU', 'EW', 'AVICENNA');

-- Same default structure for all three pilots (editable per university).
insert into public.fee_structure_items (
  fee_structure_id, code, name, sequence, amount, currency, is_gate, unlock_after_step_code, unlock_after_fee_code)
select fs.id, f.code, f.name, f.seq, f.amount, f.currency::public.currency_code, f.is_gate, f.after_step, f.after_fee
  from public.fee_structures fs
  join public.universities u on u.id = fs.university_id and u.code in ('SEU', 'EW', 'AVICENNA')
 cross join (values
   ('ADMISSION_FEE',           'Admission Fee',            1, 50000.00, 'INR', true,  null::text,           null::text),
   ('INSTALLMENT_1',           'First Installment',        2,  1950.00, 'USD', false, 'DEMAND_NOTE_ISSUED', null),
   ('INSTALLMENT_2',           'Second Installment',       3,  2400.00, 'USD', false, 'VISA_APPROVED',      null),
   ('INSTALLMENT_3',           'Third Installment',        4,  1975.00, 'USD', false, 'VISA_APPROVED',      'INSTALLMENT_2'),
   ('DOCUMENT_PROCESSING_FEE', 'Document Processing Fee',  5,  2000.00, 'USD', false, null,                 'INSTALLMENT_3'),
   ('ACCOMMODATION_FEE',       'Accommodation Fee',        6,   250.00, 'USD', false, null,                 'DOCUMENT_PROCESSING_FEE')
 ) as f(code, name, seq, amount, currency, is_gate, after_step, after_fee)
 where fs.version = 1;

commit;
