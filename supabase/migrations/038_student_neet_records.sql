-- 038 · NEET Scorecard records (Student Profile → NEET tab).
-- Idempotent and additive: no existing student table, row, file or activity line is dropped or rewritten.
--
--   A. student_neet_records — the student's ONE current NEET record (unique per student): Candidate Number,
--      Application Number, Total Marks Obtained, All India Rank, Category, the original scorecard file's metadata
--      (private `student-documents` bucket at ocr/<student_id>/neet_scorecard/<uuid>-<name>), the OCR confidence
--      per field and `needs_review` (true while any of the five fields is blank).
--   B. student_neet_history — immutable audit trail: one row per upload ('uploaded'), replacement ('replaced',
--      with the previous file's metadata so the earlier scorecard stays downloadable) and manual edit ('edited'),
--      each with a snapshot of the five fields and the changed field names. Rows can never be updated.
--   C. Storage: the 033 `ocr_upload` policy also accepts the `neet_scorecard` folder (files are never deleted).
--   D. Writes only through SECURITY DEFINER RPCs (same transaction as the activity_logs line). Clients are SELECT-only.
--        save_neet_scorecard – store a reviewed scorecard upload (first upload or replacement)
--        update_neet_record  – staff edits of the five fields
--   E. delete_student_permanently also returns every NEET scorecard path (current and replaced) for purging.
--   Any signed-in user may use all of it (026: no RBAC).
begin;

-- ---------------------------------------------------------------- A/B. Tables
create table if not exists public.student_neet_records (
  id                   uuid primary key default gen_random_uuid(),
  student_id           uuid not null references public.students(id) on delete cascade,
  candidate_number     text,
  application_number   text,
  total_marks_obtained text,
  all_india_rank       text,
  category             text,
  storage_path         text not null,
  file_name            text not null,
  mime_type            text not null,
  file_size            bigint,
  ocr_confidence       jsonb not null default '{}'::jsonb,
  ocr_raw_json         jsonb,
  needs_review         boolean not null default true,
  uploaded_by          uuid references public.profiles(id) on delete set null,
  updated_by           uuid references public.profiles(id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create table if not exists public.student_neet_history (
  id                      uuid primary key default gen_random_uuid(),
  student_id              uuid not null references public.students(id) on delete cascade,
  record_id               uuid references public.student_neet_records(id) on delete cascade,
  action                  text not null,
  candidate_number        text,
  application_number      text,
  total_marks_obtained    text,
  all_india_rank          text,
  category                text,
  changed_fields          text[] not null default '{}',
  storage_path            text,
  file_name               text,
  mime_type               text,
  file_size               bigint,
  previous_storage_path   text,
  previous_file_name      text,
  previous_mime_type      text,
  previous_file_size      bigint,
  actor_id                uuid references public.profiles(id) on delete set null,
  created_at              timestamptz not null default now()
);

do $$
begin
  if not exists (select from pg_constraint where conname = 'student_neet_history_action_check') then
    alter table public.student_neet_history add constraint student_neet_history_action_check
      check (action in ('uploaded', 'replaced', 'edited'));
  end if;
  if not exists (select from pg_constraint where conname = 'student_neet_records_mime_check') then
    alter table public.student_neet_records add constraint student_neet_records_mime_check
      check (mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp'));
  end if;
end $$;

create unique index if not exists student_neet_records_student_key on public.student_neet_records (student_id);
create index if not exists student_neet_history_student_idx on public.student_neet_history (student_id, created_at desc);

-- History is append-only: any UPDATE is refused (rows only go away with the student, via ON DELETE CASCADE).
create or replace function public.fn_neet_history_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform public.fn_raise('IMMUTABLE', 'NEET history entries cannot be changed.');
  return null;
end $$;
drop trigger if exists trg_neet_history_immutable on public.student_neet_history;
create trigger trg_neet_history_immutable before update on public.student_neet_history
  for each row execute function public.fn_neet_history_immutable();

alter table public.student_neet_records enable row level security;
alter table public.student_neet_history enable row level security;
drop policy if exists student_neet_records_select on public.student_neet_records;
create policy student_neet_records_select on public.student_neet_records for select to authenticated using ((select public.is_staff()));
drop policy if exists student_neet_history_select on public.student_neet_history;
create policy student_neet_history_select on public.student_neet_history for select to authenticated using ((select public.is_staff()));
revoke all on public.student_neet_records, public.student_neet_history from anon;
revoke insert, update, delete, truncate on public.student_neet_records, public.student_neet_history from authenticated;
grant select on public.student_neet_records, public.student_neet_history to authenticated;

-- ---------------------------------------------------------------- C. Storage (033 policy + neet_scorecard folder)
drop policy if exists ocr_upload on storage.objects;
create policy ocr_upload on storage.objects for insert to authenticated with check (
  bucket_id = 'student-documents'
  and split_part(name, '/', 1) = 'ocr'
  and split_part(name, '/', 3) in ('flight_ticket', 'visa', 'neet_scorecard')
  and split_part(name, '/', 4) <> ''
  and split_part(name, '/', 5) = ''
  and public.is_staff()
  and exists (select from public.students s where s.id = public.try_uuid(split_part(name, '/', 2)))
);

-- ---------------------------------------------------------------- D. Helpers (internal)
create or replace function public.fn_neet_fields() returns text[]
language sql immutable set search_path = '' as $$
  select array['candidate_number', 'application_number', 'total_marks_obtained', 'all_india_rank', 'category']
$$;

/** The five fields present in p_fields (unknown keys ignored; whitespace collapsed, '' → null). Over-long values raise INVALID_FIELD. */
create or replace function public.fn_neet_clean(p_fields jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare v jsonb;
begin
  select coalesce(jsonb_object_agg(e.key, case when jsonb_typeof(e.value) = 'string'
           then coalesce(to_jsonb(nullif(btrim(regexp_replace(e.value #>> '{}', '\s+', ' ', 'g')), '')), 'null'::jsonb)
           else 'null'::jsonb end), '{}'::jsonb)
    into v
    from jsonb_each(coalesce(p_fields, '{}'::jsonb)) e
   where e.key = any(public.fn_neet_fields()) and jsonb_typeof(e.value) in ('string', 'null');
  if exists (select from jsonb_each_text(v) e where length(e.value) > 60) then
    perform public.fn_raise('INVALID_FIELD', 'NEET values can be at most 60 characters.');
  end if;
  return v;
end $$;

/** The record as the UI reads it (raw OCR payload left out). */
create or replace function public.fn_neet_row(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(r) - 'ocr_raw_json' from public.student_neet_records r where r.id = p_id
$$;

/** Writes the cleaned fields onto the record; returns the names of the fields whose value actually changed. */
create or replace function public.fn_neet_apply(p_id uuid, p_clean jsonb) returns text[]
language plpgsql security definer set search_path = '' as $$
declare v_before jsonb; v_after jsonb; v_changed text[];
begin
  select to_jsonb(r) into v_before from public.student_neet_records r where r.id = p_id;
  update public.student_neet_records r set
    candidate_number     = case when p_clean ? 'candidate_number'     then p_clean ->> 'candidate_number'     else r.candidate_number end,
    application_number   = case when p_clean ? 'application_number'   then p_clean ->> 'application_number'   else r.application_number end,
    total_marks_obtained = case when p_clean ? 'total_marks_obtained' then p_clean ->> 'total_marks_obtained' else r.total_marks_obtained end,
    all_india_rank       = case when p_clean ? 'all_india_rank'       then p_clean ->> 'all_india_rank'       else r.all_india_rank end,
    category             = case when p_clean ? 'category'             then p_clean ->> 'category'             else r.category end
  where r.id = p_id returning to_jsonb(r) into v_after;
  update public.student_neet_records r set needs_review = (r.candidate_number is null or r.application_number is null
      or r.total_marks_obtained is null or r.all_india_rank is null or r.category is null)
   where r.id = p_id;
  select coalesce(array_agg(k order by array_position(public.fn_neet_fields(), k)), '{}') into v_changed
    from unnest(public.fn_neet_fields()) k where v_before -> k is distinct from v_after -> k;
  return v_changed;
end $$;

/** One immutable history line with the record's current five fields and file. */
create or replace function public.fn_neet_log(p_id uuid, p_action text, p_changed text[], p_prev jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.student_neet_history (student_id, record_id, action, candidate_number, application_number, total_marks_obtained,
    all_india_rank, category, changed_fields, storage_path, file_name, mime_type, file_size,
    previous_storage_path, previous_file_name, previous_mime_type, previous_file_size, actor_id)
  select r.student_id, r.id, p_action, r.candidate_number, r.application_number, r.total_marks_obtained, r.all_india_rank, r.category,
         coalesce(p_changed, '{}'), r.storage_path, r.file_name, r.mime_type, r.file_size,
         p_prev ->> 'storage_path', p_prev ->> 'file_name', p_prev ->> 'mime_type', (p_prev ->> 'file_size')::bigint, auth.uid()
    from public.student_neet_records r where r.id = p_id;
end $$;

revoke all on function public.fn_neet_fields(), public.fn_neet_clean(jsonb), public.fn_neet_row(uuid),
  public.fn_neet_apply(uuid, jsonb), public.fn_neet_log(uuid, text, text[], jsonb), public.fn_neet_history_immutable()
  from public, anon, authenticated;

-- ---------------------------------------------------------------- D. RPCs
/**
 * Saves a reviewed NEET scorecard upload: the first upload creates the record ('uploaded'); a new file replaces the
 * current one ('replaced'; the previous file stays in storage and in history). Re-saving the file that is already
 * current (a retried request) only applies field changes, like update_neet_record.
 */
create or replace function public.save_neet_scorecard(p_student uuid, p_path text, p_name text, p_mime text, p_size bigint,
  p_fields jsonb, p_confidence jsonb default null, p_raw jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_prefix text := 'ocr/' || p_student || '/neet_scorecard/';
  v_clean jsonb; v_current public.student_neet_records; v_id uuid; v_changed text[];
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to save NEET records.'); end if;
  perform 1 from public.students where id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Student not found.'); end if;
  if p_path is null or left(p_path, length(v_prefix)) <> v_prefix or position('/' in substr(p_path, length(v_prefix) + 1)) > 0
     or length(p_path) = length(v_prefix) then
    perform public.fn_raise('VALIDATION_FAILED', 'Invalid file path.');
  end if;
  if coalesce(p_mime, '') not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp') then
    perform public.fn_raise('VALIDATION_FAILED', 'Only PDF, JPEG, PNG or WebP files are allowed.');
  end if;
  if nullif(btrim(coalesce(p_name, '')), '') is null then perform public.fn_raise('VALIDATION_FAILED', 'File name is required.'); end if;
  if p_size is not null and (p_size <= 0 or p_size > 15 * 1024 * 1024) then
    perform public.fn_raise('VALIDATION_FAILED', 'The scorecard must be between 1 byte and 15 MB.');
  end if;
  if not exists (select from storage.objects where bucket_id = 'student-documents' and name = p_path) then
    perform public.fn_raise('FILE_REQUIRED', 'Upload the scorecard first.');
  end if;
  if exists (select from public.student_neet_history where student_id = p_student and storage_path = p_path)
     and not exists (select from public.student_neet_records where student_id = p_student and storage_path = p_path) then
    perform public.fn_raise('VALIDATION_FAILED', 'This file was already replaced. Upload the scorecard again.');
  end if;
  v_clean := public.fn_neet_clean(p_fields);

  select * into v_current from public.student_neet_records where student_id = p_student;
  if v_current.id is not null and v_current.storage_path = p_path then
    -- Retried save of the scorecard that is already current: only field changes count.
    v_changed := public.fn_neet_apply(v_current.id, v_clean);
    if cardinality(v_changed) > 0 then
      update public.student_neet_records set updated_by = auth.uid(), updated_at = now() where id = v_current.id;
      perform public.fn_neet_log(v_current.id, 'edited', v_changed, null);
      insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
      values (p_student, auth.uid(), public.current_app_role(), 'neet.record_updated', 'student_neet_record', v_current.id,
              jsonb_build_object('fields', to_jsonb(v_changed)));
    end if;
    return public.fn_neet_row(v_current.id);
  end if;

  if v_current.id is null then
    insert into public.student_neet_records (student_id, storage_path, file_name, mime_type, file_size, ocr_confidence, ocr_raw_json,
      uploaded_by, updated_by)
    values (p_student, p_path, btrim(p_name), p_mime, p_size, coalesce(p_confidence, '{}'::jsonb), p_raw, auth.uid(), auth.uid())
    returning id into v_id;
  else
    v_id := v_current.id;
    update public.student_neet_records set storage_path = p_path, file_name = btrim(p_name), mime_type = p_mime, file_size = p_size,
      ocr_confidence = coalesce(p_confidence, '{}'::jsonb), ocr_raw_json = p_raw, uploaded_by = auth.uid(), updated_by = auth.uid(), updated_at = now()
     where id = v_id;
  end if;
  v_changed := public.fn_neet_apply(v_id, v_clean);
  perform public.fn_neet_log(v_id, case when v_current.id is null then 'uploaded' else 'replaced' end, v_changed,
    case when v_current.id is null then null else jsonb_build_object('storage_path', v_current.storage_path,
      'file_name', v_current.file_name, 'mime_type', v_current.mime_type, 'file_size', v_current.file_size) end);

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (p_student, auth.uid(), public.current_app_role(),
          case when v_current.id is null then 'neet.scorecard_uploaded' else 'neet.scorecard_replaced' end,
          'student_neet_record', v_id,
          jsonb_build_object('file', btrim(p_name), 'previous_file', v_current.file_name));
  return public.fn_neet_row(v_id);
end $$;

/** Staff edits of the five NEET fields. Logs (history + activity) only when a value actually changed. */
create or replace function public.update_neet_record(p_student uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_changed text[];
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to edit NEET records.'); end if;
  perform 1 from public.students where id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Student not found.'); end if;
  select id into v_id from public.student_neet_records where student_id = p_student;
  if v_id is null then perform public.fn_raise('NOT_FOUND', 'Upload the NEET scorecard first.'); end if;

  v_changed := public.fn_neet_apply(v_id, public.fn_neet_clean(p_fields));
  if cardinality(v_changed) = 0 then return public.fn_neet_row(v_id); end if;
  update public.student_neet_records set updated_by = auth.uid(), updated_at = now() where id = v_id;
  perform public.fn_neet_log(v_id, 'edited', v_changed, null);
  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (p_student, auth.uid(), public.current_app_role(), 'neet.record_updated', 'student_neet_record', v_id,
          jsonb_build_object('fields', to_jsonb(v_changed)));
  return public.fn_neet_row(v_id);
end $$;

revoke all on function public.save_neet_scorecard(uuid, text, text, text, bigint, jsonb, jsonb, jsonb),
  public.update_neet_record(uuid, jsonb) from public, anon;
grant execute on function public.save_neet_scorecard(uuid, text, text, text, bigint, jsonb, jsonb, jsonb),
  public.update_neet_record(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------- E. Permanent deletion also purges NEET scorecards
create or replace function public.delete_student_permanently(p_student_id uuid) returns text[]
language plpgsql security definer set search_path = '' as $$
declare v_student public.students; v_paths text[]; v_payments uuid[];
begin
  if auth.uid() is null then
    perform public.fn_raise('UNAUTHENTICATED','Sign in to delete a student.');
  end if;
  select * into v_student from public.students where id=p_student_id for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;

  select coalesce(array_agg(distinct x.path order by x.path),'{}') into v_paths from (
    select 'student-documents/'||storage_path path from public.student_dms_files where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_documents where student_id=p_student_id and storage_path is not null
    union all select 'student-documents/'||storage_path from public.student_document_versions where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_flight_tickets where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_visa_records where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_neet_records where student_id=p_student_id
    union all select 'student-documents/'||storage_path from public.student_neet_history where student_id=p_student_id and storage_path is not null
    union all select 'student-documents/'||previous_storage_path from public.student_neet_history where student_id=p_student_id and previous_storage_path is not null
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
  delete from public.students where id=p_student_id;

  insert into public.activity_logs(student_id,actor_id,actor_role,action,entity_type,entity_id,details)
  values (null,auth.uid(),public.current_app_role(),'student.deleted','student',p_student_id,
    jsonb_build_object('student_code',v_student.student_code,
      'name',v_student.full_name,
      'university_id',v_student.university_id,'storage_objects',cardinality(v_paths)));
  return v_paths;
end $$;

revoke all on function public.delete_student_permanently(uuid) from public, anon;
grant execute on function public.delete_student_permanently(uuid) to authenticated;

commit;
