-- Apply after 003_workflow_refinements.sql. Existing snapshots and ledgers are preserved.
begin;

alter type public.student_status add value if not exists 'refunded';

create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from public.profiles where id = auth.uid() and is_active)
$$;

create or replace function public.can_access_student(p_student_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_staff() and exists (select from public.students where id = p_student_id)
$$;

alter policy profiles_select on public.profiles using ((select public.is_staff()));
alter policy profiles_update_self on public.profiles using ((select public.is_staff()) and id = auth.uid())
  with check ((select public.is_staff()) and id = auth.uid());
alter policy students_select on public.students using ((select public.is_staff()));
alter policy students_insert on public.students with check ((select public.is_staff()));
alter policy students_update on public.students using ((select public.is_staff())) with check ((select public.is_staff()));
alter policy activity_logs_select on public.activity_logs using ((select public.is_staff()));
alter policy partner_sync_logs_select on public.partner_sync_logs using ((select public.is_staff()));

do $$
declare t text;
begin
  foreach t in array array['countries','universities','workflow_templates','workflow_stage_templates',
    'workflow_step_templates','document_templates','fee_structures','fee_structure_items'] loop
    execute format('alter policy %I on public.%I with check ((select public.is_staff()))', t||'_insert', t);
    execute format('alter policy %I on public.%I using ((select public.is_staff())) with check ((select public.is_staff()))', t||'_update', t);
    execute format('alter policy %I on public.%I using ((select public.is_staff()))', t||'_delete', t);
    execute format('revoke truncate on public.%I from authenticated', t);
  end loop;
end $$;

alter policy "travco: upload unlocked student documents" on storage.objects with check (
  bucket_id = 'student-documents' and exists (
    select from public.student_documents d where d.id = public.try_uuid((storage.foldername(objects.name))[2])
    and d.student_id = public.try_uuid((storage.foldername(objects.name))[1]) and d.status in ('pending_upload','rejected'))
);
create policy "travco: upload refund receipt" on storage.objects for insert to authenticated with check (
  bucket_id = 'payment-receipts' and (storage.foldername(name))[2] = 'refunds'
  and exists (select from public.students where id = public.try_uuid((storage.foldername(objects.name))[1])
    and status::text <> 'refunded')
);

create table public.student_refunds (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id),
  refund_amount numeric(12,2) not null check (refund_amount > 0 and refund_amount <> 'NaN'),
  currency text not null check (currency in ('INR','USD','EUR')),
  refund_date date not null,
  refund_method text not null check (refund_method in ('UPI','NEFT/RTGS','Bank Transfer','Cash','Other')),
  reference_no text,
  reason text not null check (btrim(reason) <> ''),
  notes text,
  receipt_path text,
  refunded_by uuid not null references public.profiles(id),
  is_active boolean not null default true,
  restored_at timestamptz,
  restored_by uuid references public.profiles(id),
  restore_reason text,
  created_at timestamptz not null default now()
);
create unique index student_refunds_current on public.student_refunds(student_id) where is_active;
alter table public.student_refunds enable row level security;
revoke all on public.student_refunds from public, anon, authenticated;
grant select on public.student_refunds to authenticated;
create policy refunds_select on public.student_refunds for select to authenticated using ((select public.is_staff()));

create function public.mark_student_refunded(p_student_id uuid, p_amount numeric, p_currency text,
  p_date date, p_method text, p_reason text, p_reference text default null, p_notes text default null,
  p_receipt text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s public.students; r public.student_refunds;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  select * into strict s from public.students where id = p_student_id for update;
  if s.status = 'refunded' then perform public.fn_raise('INVALID_STATE','Student is already refunded.'); end if;
  if nullif(btrim(p_reason),'') is null then perform public.fn_raise('REASON_REQUIRED','Enter a refund reason.'); end if;
  if p_receipt is not null and (p_receipt !~ ('^'||s.id::text||'/refunds/[^/]+$') or not exists (
    select from storage.objects where bucket_id='payment-receipts' and name=p_receipt
  )) then perform public.fn_raise('INVALID_RECEIPT','Upload a receipt for this student.'); end if;
  insert into public.student_refunds(student_id,refund_amount,currency,refund_date,refund_method,reason,
    reference_no,notes,receipt_path,refunded_by)
  values(s.id,p_amount,p_currency,p_date,p_method,btrim(p_reason),nullif(btrim(p_reference),''),
    nullif(btrim(p_notes),''),p_receipt,auth.uid()) returning * into r;
  update public.students set status='refunded' where id=s.id;
  perform public.fn_log_activity(s.id,'student.refunded','student_refund',r.id,to_jsonb(r) || jsonb_build_object('previous_status',s.status));
  return r.id;
end $$;

create function public.restore_refunded_student(p_student_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.students; r public.student_refunds;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  select * into strict s from public.students where id=p_student_id for update;
  if s.status <> 'refunded' then perform public.fn_raise('INVALID_STATE','Student has no active refund.'); end if;
  if nullif(btrim(p_reason),'') is null then perform public.fn_raise('REASON_REQUIRED','Enter a restoration reason.'); end if;
  update public.student_refunds set is_active=false, restored_at=now(), restored_by=auth.uid(), restore_reason=btrim(p_reason)
    where student_id=s.id and is_active returning * into strict r;
  update public.students set status='active' where id=s.id;
  perform public.fn_log_activity(s.id,'student.restored','student_refund',r.id,to_jsonb(r));
end $$;

revoke all on function public.mark_student_refunded(uuid,numeric,text,date,text,text,text,text,text),
  public.restore_refunded_student(uuid,text) from public, anon, authenticated;
grant execute on function public.mark_student_refunded(uuid,numeric,text,date,text,text,text,text,text),
  public.restore_refunded_student(uuid,text) to authenticated;

create or replace function public.fn_students_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_uni  public.universities;
  v_year int := extract(year from now())::int;
  v_seq  int;
begin
  -- Authenticated callers must be onboarding staff; service_role (auth.uid() null) is allowed for imports.
  if auth.uid() is not null and not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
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
  return new;
end $$;

create or replace function public.fn_students_guard_update()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.passport_number := nullif(upper(trim(new.passport_number)), '');
  return new;
end $$;

create or replace function public.complete_student_step(
  p_step_id uuid, p_mark_not_applicable boolean default false, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_student_id uuid;
  v_step       public.student_steps;
  v_blockers   jsonb;
  v_note       text := nullif(trim(p_note), '');
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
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
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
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

create or replace function public.register_document_upload(
  p_document_id uuid, p_storage_path text, p_file_name text, p_mime_type text default null, p_size_bytes bigint default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_doc     public.student_documents;
  v_version int;
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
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

create or replace function public.review_document(
  p_document_id uuid, p_decision text, p_reason text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_doc    public.student_documents;
  v_reason text := nullif(trim(p_reason), '');
  v_new    public.document_status;
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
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

create or replace function public.request_additional_document(
  p_student_id uuid, p_name text, p_tags text[] default '{}', p_note text default null, p_due_date date default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_student public.students;
  v_id      uuid;
  v_code    text;
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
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

create or replace function public.admin_set_profile_role(
  p_user_id uuid, p_role public.app_role, p_is_active boolean default true
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
  end if;
  if p_user_id = auth.uid() and not p_is_active then
    perform public.fn_raise('SELF_LOCKOUT', 'You cannot deactivate your own account.');
  end if;
  update public.profiles set role = p_role, is_active = p_is_active where id = p_user_id;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Profile not found.');
  end if;
  perform public.fn_log_activity(null, 'profile.role_changed', 'profile', p_user_id,
    jsonb_build_object('role', p_role, 'is_active', p_is_active));
end $$;

create or replace function public.schedule_student_interview(
  p_student_id uuid, p_kind public.interview_kind, p_scheduled_at timestamptz,
  p_duration_minutes int default 30, p_mode public.interview_mode default 'online',
  p_location text default null, p_notes text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_student public.students;
  v_id      uuid;
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
  end if;
  if not public.can_access_student(p_student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;
  select * into v_student from public.students where id = p_student_id for update;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Student not found.');
  end if;
  if v_student.status <> 'active' then
    perform public.fn_raise('STUDENT_INACTIVE', 'Student is not active.');
  end if;
  if v_student.gate0_cleared_at is null then
    perform public.fn_raise('GATE0_LOCKED', 'Admission Fee must be verified paid before scheduling.');
  end if;
  if p_scheduled_at is null or p_scheduled_at < now() - interval '1 hour' then
    perform public.fn_raise('INVALID_DATE', 'Schedule time must be in the future.');
  end if;
  if exists (select 1 from public.student_interviews
              where student_id = p_student_id and kind = p_kind and status = 'scheduled') then
    perform public.fn_raise('ALREADY_SCHEDULED',
      format('This student already has a scheduled %s. Complete or cancel it first.', replace(p_kind::text, '_', ' ')));
  end if;

  insert into public.student_interviews (student_id, kind, scheduled_at, duration_minutes, mode, location, notes, created_by, updated_by)
  values (p_student_id, p_kind, p_scheduled_at, coalesce(p_duration_minutes, 30), coalesce(p_mode, 'online'),
          nullif(trim(p_location), ''), nullif(trim(p_notes), ''), auth.uid(), auth.uid())
  returning id into v_id;

  perform public.fn_log_activity(p_student_id, 'interview.scheduled', 'student_interview', v_id,
    jsonb_build_object('kind', p_kind, 'scheduled_at', p_scheduled_at, 'mode', p_mode));
  return v_id;
end $$;

create or replace function public.update_interview_status(
  p_interview_id uuid, p_status public.interview_status, p_note text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_row public.student_interviews;
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
  end if;
  select * into v_row from public.student_interviews where id = p_interview_id for update;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Interview not found.');
  end if;
  if not public.can_access_student(v_row.student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;
  if v_row.status <> 'scheduled' then
    perform public.fn_raise('INVALID_STATE', format('Interview is already %s.', replace(v_row.status::text, '_', ' ')));
  end if;
  if p_status = 'scheduled' then
    perform public.fn_raise('INVALID_STATE', 'Choose completed, no_show or cancelled.');
  end if;
  if p_status in ('no_show', 'cancelled') and length(coalesce(trim(p_note), '')) < 3 then
    perform public.fn_raise('NOTE_REQUIRED', 'Add a short note explaining the change.');
  end if;

  update public.student_interviews
     set status = p_status, outcome_note = nullif(trim(p_note), ''), updated_by = auth.uid()
   where id = v_row.id;
  perform public.fn_log_activity(v_row.student_id, 'interview.' || p_status::text, 'student_interview', v_row.id,
    jsonb_build_object('kind', v_row.kind, 'note', nullif(trim(p_note), '')));
end $$;

create or replace function public.set_student_status(
  p_student_id uuid, p_status public.student_status, p_note text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_student public.students;
  v_note    text := nullif(trim(p_note), '');
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
  end if;
  if not public.can_access_student(p_student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;
  select * into v_student from public.students where id = p_student_id for update;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Student not found.');
  end if;
  if p_status = 'refunded' or v_student.status = 'refunded' then
    perform public.fn_raise('INVALID_STATE','Use the refund or restoration workflow.');
  end if;
  if p_status = 'completed' then
    perform public.fn_raise('INVALID_STATE', 'Completion is set automatically when the final stage finishes.');
  end if;
  if v_student.status = 'completed' then
    perform public.fn_raise('INVALID_STATE', 'Completed students cannot change status.');
  end if;
  if v_student.status = p_status then
    perform public.fn_raise('INVALID_STATE', format('Student is already %s.', replace(p_status::text, '_', ' ')));
  end if;
  if v_note is null or length(v_note) < 5 then
    perform public.fn_raise('NOTE_REQUIRED', 'Add a note (min 5 characters) explaining the status change.');
  end if;

  update public.students set status = p_status where id = p_student_id;
  perform public.fn_log_activity(p_student_id, 'student.status_changed', 'student', p_student_id,
    jsonb_build_object('from', v_student.status, 'to', p_status, 'note', v_note));
end $$;

create or replace function public.reschedule_student_interview(
  p_interview_id uuid, p_scheduled_at timestamptz, p_note text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_row public.student_interviews;
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Active staff account required.');
  end if;
  select * into v_row from public.student_interviews where id = p_interview_id for update;
  if not found then
    perform public.fn_raise('NOT_FOUND', 'Interview not found.');
  end if;
  if not public.can_access_student(v_row.student_id) then
    perform public.fn_raise('FORBIDDEN', 'You do not have access to this student.');
  end if;
  if v_row.status <> 'scheduled' then
    perform public.fn_raise('INVALID_STATE', 'Only scheduled sessions can be rescheduled.');
  end if;
  if p_scheduled_at is null or p_scheduled_at < now() - interval '1 hour' then
    perform public.fn_raise('INVALID_DATE', 'New time must be in the future.');
  end if;

  update public.student_interviews
     set scheduled_at = p_scheduled_at, updated_by = auth.uid(),
         notes = coalesce(nullif(trim(p_note), ''), notes)
   where id = v_row.id;
  perform public.fn_log_activity(v_row.student_id, 'interview.rescheduled', 'student_interview', v_row.id,
    jsonb_build_object('kind', v_row.kind, 'from', v_row.scheduled_at, 'to', p_scheduled_at, 'note', nullif(trim(p_note), '')));
end $$;

create or replace function public.get_operations_dashboard()
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_result jsonb;
begin
  if not public.is_staff() then
    perform public.fn_raise('FORBIDDEN', 'Not authorised.');
  end if;

  with s as materialized (
    select * from public.v_student_overview where status::text <> 'refunded'
  ),
  d as materialized (
    select d.id, d.student_id, d.code, d.name, d.kind, d.tags, d.status, d.stage_number, d.current_version,
           d.file_name, d.storage_path, d.mime_type, d.unlocked_at, d.uploaded_at, d.reviewed_at,
           d.rejection_reason, d.request_note, d.due_date, d.created_at, d.updated_at
      from public.student_documents d
     where d.student_id in (select id from s)
  ),
  i as materialized (
    select iv.id, iv.student_id, iv.kind, iv.scheduled_at, iv.duration_minutes, iv.mode, iv.location, iv.notes,
           iv.status, iv.outcome_note, iv.created_at
      from public.student_interviews iv
     where iv.student_id in (select id from s)
       and (iv.status = 'scheduled' or iv.scheduled_at >= now() - interval '60 days')
  ),
  p as materialized (
    select t.id, t.student_id, t.student_fee_id, t.amount, t.currency, t.payment_method, t.reference_number,
           t.paid_on, t.receipt_path, t.notes, t.logged_at, t.logged_by, lp.full_name as logged_by_name,
           f.code as fee_code, f.name as fee_name, f.amount as fee_amount, f.amount_paid as fee_amount_paid,
           f.is_gate as fee_is_gate
      from public.payment_transactions t
      join public.student_fees f on f.id = t.student_fee_id
      left join public.profiles lp on lp.id = t.logged_by
     where t.status = 'pending_verification' and t.student_id in (select id from s)
  )
  select jsonb_build_object(
    'generated_at', now(),
    'kpis', jsonb_build_object(
      'students_added', (select count(*) from public.students),
      'refunded', (select count(*) from public.students where status::text='refunded'),
      'paid_first', (select count(distinct student_id) from public.student_fees where code='INSTALLMENT_1' and status='paid'),
      'first_due', (select count(*) from public.student_fees where code='INSTALLMENT_1' and status in ('due','partially_paid') and student_id in (select id from s)),
      'visa_received', (select count(*) from public.students st where current_stage_number >= 5 or exists
        (select from public.student_steps x where x.student_id=st.id and code='VISA_APPROVED' and x.status='completed')),
      'stage_four', (select count(*) from s where current_stage_number=4 and status='active'),
      'refund_totals', coalesce((select jsonb_object_agg(currency,total) from
        (select currency,sum(refund_amount) total from public.student_refunds where is_active group by currency) totals),'{}'::jsonb),
      'interviews_scheduled', (select count(*) from i where i.status = 'scheduled'),
      'docs_upload_pending',  (select count(*) from d where d.status = 'pending_upload'),
      'docs_in_review',       (select count(*) from d where d.status in ('uploaded', 'in_review')),
      'docs_rejected',        (select count(*) from d where d.status = 'rejected'),
      'docs_completed',       (select count(*) from d where d.status = 'approved')
    ),
    'students',   coalesce((select jsonb_agg(to_jsonb(s) order by s.created_at desc) from s), '[]'::jsonb),
    -- Actionable documents only (locked/approved are counted in kpis, not listed).
    'documents',  coalesce((select jsonb_agg(to_jsonb(d) order by d.updated_at desc) from d
                             where d.status in ('pending_upload', 'uploaded', 'in_review', 'rejected')), '[]'::jsonb),
    'interviews', coalesce((select jsonb_agg(to_jsonb(i) order by i.scheduled_at) from i), '[]'::jsonb),
    'pending_payments', coalesce((select jsonb_agg(to_jsonb(p) order by p.logged_at) from p), '[]'::jsonb)
  ) into v_result;

  return v_result;
end $$;

create view public.v_current_refunds with (security_invoker=true) as
select r.*, s.full_name, s.phone, s.student_code, u.short_name as university_short_name,
  u.name as university_name, u.id as university_id, c.name as country_name, c.code as country_code,
  coalesce(p.full_name,p.email) as processed_by
from public.student_refunds r join public.students s on s.id=r.student_id
join public.universities u on u.id=s.university_id join public.countries c on c.id=u.country_id
join public.profiles p on p.id=r.refunded_by where r.is_active and s.status::text='refunded';
revoke all on public.v_current_refunds from public, anon, authenticated;
grant select on public.v_current_refunds to authenticated;

create function public.search_students(p_query text)
returns table(id uuid, full_name text, student_code text, status public.student_status)
language sql stable security invoker set search_path='' as $$
  select s.id,s.full_name,s.student_code,s.status from public.students s
  where btrim(p_query) <> '' and exists (
    select from unnest(array[s.full_name,s.student_code,s.phone,s.passport_number]) field
    where strpos(lower(field),lower(btrim(p_query)))>0)
  order by s.full_name,s.id limit 15
$$;

create function public.get_current_refunds() returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(r) order by refund_date desc,created_at desc,id),'[]'::jsonb)
  from public.v_current_refunds r
$$;
revoke all on function public.search_students(text),public.get_current_refunds() from public,anon,authenticated;
grant execute on function public.search_students(text),public.get_current_refunds() to authenticated;

drop function public.has_any_role(public.app_role[]);

commit;
