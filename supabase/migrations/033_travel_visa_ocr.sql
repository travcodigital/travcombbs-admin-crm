-- 033 · Travel & Visa document OCR (flight tickets + visas).
-- Idempotent and additive: no existing table, checklist item, file, storage object or activity row is touched.
--
--   A. student_flight_tickets / student_visa_records keep every uploaded ticket / visa with its extracted fields.
--      One row per uploaded file; the newest upload is `is_current` (partial unique index), earlier ones stay as
--      history (never deleted). Flight times are the LOCAL airport times printed on the ticket (timestamp without
--      time zone) — they are never converted to IST.
--   B. Files live in the private `student-documents` bucket at ocr/<student_id>/<flight_ticket|visa>/<uuid>-<name>.
--      Any signed-in user may upload and read them (026: no RBAC).
--   C. Writes go through SECURITY DEFINER RPCs (same transaction as the activity_logs line). Clients are SELECT-only.
--        register_travel_document  – record an uploaded file (ocr_status 'pending'); idempotent per storage path
--        save_travel_document_ocr  – store the OCR result ('extracted' | 'failed' | 'manual' when OCR is unavailable)
--        update_travel_document    – staff edits of any extracted field
--   D. delete_student_permanently also returns the OCR files' storage paths for purging.
begin;

-- ---------------------------------------------------------------- A. Tables
create table if not exists public.student_flight_tickets (
  id                     uuid primary key default gen_random_uuid(),
  student_id             uuid not null references public.students(id) on delete cascade,
  storage_path           text not null,
  file_name              text not null,
  mime_type              text not null,
  is_current             boolean not null default true,
  passenger_name         text,
  airline                text,
  flight_number          text,
  pnr                    text,
  ticket_number          text,
  departure_city         text,
  departure_airport_code text,
  departure_datetime     timestamp,
  arrival_city           text,
  arrival_airport_code   text,
  arrival_datetime       timestamp,
  terminal               text,
  baggage_allowance      text,
  layover_summary        text,
  ocr_status             text not null default 'pending',
  ocr_error              text,
  ocr_raw_json           jsonb,
  created_by             uuid references public.profiles(id) on delete set null,
  updated_by             uuid references public.profiles(id) on delete set null,
  updated_at             timestamptz not null default now(),
  created_at             timestamptz not null default now()
);

create table if not exists public.student_visa_records (
  id                  uuid primary key default gen_random_uuid(),
  student_id          uuid not null references public.students(id) on delete cascade,
  storage_path        text not null,
  file_name           text not null,
  mime_type           text not null,
  is_current          boolean not null default true,
  holder_name         text,
  visa_number         text,
  passport_number     text,
  destination_country text,
  visa_type           text,
  entries             text,
  issue_date          date,
  expiry_date         date,
  duration_of_stay    text,
  issuing_authority   text,
  ocr_status          text not null default 'pending',
  ocr_error           text,
  ocr_raw_json        jsonb,
  created_by          uuid references public.profiles(id) on delete set null,
  updated_by          uuid references public.profiles(id) on delete set null,
  updated_at          timestamptz not null default now(),
  created_at          timestamptz not null default now()
);

do $$
begin
  if not exists (select from pg_constraint where conname = 'student_flight_tickets_ocr_status_check') then
    alter table public.student_flight_tickets add constraint student_flight_tickets_ocr_status_check
      check (ocr_status in ('pending', 'extracted', 'manual', 'failed'));
  end if;
  if not exists (select from pg_constraint where conname = 'student_visa_records_ocr_status_check') then
    alter table public.student_visa_records add constraint student_visa_records_ocr_status_check
      check (ocr_status in ('pending', 'extracted', 'manual', 'failed'));
  end if;
  if not exists (select from pg_constraint where conname = 'student_visa_records_entries_check') then
    alter table public.student_visa_records add constraint student_visa_records_entries_check
      check (entries is null or entries in ('Single', 'Double', 'Multiple'));
  end if;
end $$;

create unique index if not exists student_flight_tickets_path_key on public.student_flight_tickets (storage_path);
create unique index if not exists student_flight_tickets_current_key on public.student_flight_tickets (student_id) where is_current;
create index if not exists student_flight_tickets_student_idx on public.student_flight_tickets (student_id, created_at desc);
create unique index if not exists student_visa_records_path_key on public.student_visa_records (storage_path);
create unique index if not exists student_visa_records_current_key on public.student_visa_records (student_id) where is_current;
create index if not exists student_visa_records_student_idx on public.student_visa_records (student_id, created_at desc);

alter table public.student_flight_tickets enable row level security;
alter table public.student_visa_records enable row level security;
drop policy if exists student_flight_tickets_select on public.student_flight_tickets;
create policy student_flight_tickets_select on public.student_flight_tickets for select to authenticated using ((select public.is_staff()));
drop policy if exists student_visa_records_select on public.student_visa_records;
create policy student_visa_records_select on public.student_visa_records for select to authenticated using ((select public.is_staff()));
revoke all on public.student_flight_tickets, public.student_visa_records from anon;
revoke insert, update, delete, truncate on public.student_flight_tickets, public.student_visa_records from authenticated;
grant select on public.student_flight_tickets, public.student_visa_records to authenticated;

-- ---------------------------------------------------------------- B. Storage (private bucket, ocr/ prefix)
drop policy if exists ocr_upload on storage.objects;
create policy ocr_upload on storage.objects for insert to authenticated with check (
  bucket_id = 'student-documents'
  and split_part(name, '/', 1) = 'ocr'
  and split_part(name, '/', 3) in ('flight_ticket', 'visa')
  and split_part(name, '/', 4) <> ''
  and split_part(name, '/', 5) = ''
  and public.is_staff()
  and exists (select from public.students s where s.id = public.try_uuid(split_part(name, '/', 2)))
);
drop policy if exists ocr_read on storage.objects;
create policy ocr_read on storage.objects for select to authenticated using (
  bucket_id = 'student-documents'
  and split_part(name, '/', 1) = 'ocr'
  and public.can_access_student(public.try_uuid(split_part(name, '/', 2)))
);

-- ---------------------------------------------------------------- C. Helpers (internal)
create or replace function public.fn_travel_doc_table(p_doc_type text) returns text
language sql immutable set search_path = '' as $$
  select case p_doc_type when 'flight_ticket' then 'student_flight_tickets' when 'visa' then 'student_visa_records' end
$$;

create or replace function public.fn_travel_doc_fields(p_doc_type text) returns text[]
language sql immutable set search_path = '' as $$
  select case p_doc_type
    when 'flight_ticket' then array['passenger_name','airline','flight_number','pnr','ticket_number','departure_city',
      'departure_airport_code','departure_datetime','arrival_city','arrival_airport_code','arrival_datetime','terminal',
      'baggage_allowance','layover_summary']
    when 'visa' then array['holder_name','visa_number','passport_number','destination_country','visa_type','entries',
      'issue_date','expiry_date','duration_of_stay','issuing_authority']
  end
$$;

/** Activity action / entity names per document type. */
create or replace function public.fn_travel_doc_action(p_doc_type text, p_event text) returns text
language sql immutable set search_path = '' as $$
  select case p_doc_type when 'flight_ticket' then 'travel.ticket_' else 'visa.document_' end || p_event
$$;
create or replace function public.fn_travel_doc_entity(p_doc_type text) returns text
language sql immutable set search_path = '' as $$
  select case p_doc_type when 'flight_ticket' then 'student_flight_ticket' else 'student_visa_record' end
$$;

/** The record as the UI reads it (raw OCR payload left out). */
create or replace function public.fn_travel_doc_row(p_doc_type text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  execute format('select to_jsonb(t) - ''ocr_raw_json'' from public.%I t where t.id = $1', public.fn_travel_doc_table(p_doc_type)) into v using p_id;
  return v;
end $$;

/**
 * Writes the editable fields present in p_fields (unknown keys ignored; strings trimmed, '' → null) and returns
 * the names of the fields whose value actually changed. Bad dates / entries raise INVALID_FIELD.
 */
create or replace function public.fn_travel_doc_apply(p_doc_type text, p_id uuid, p_fields jsonb) returns text[]
language plpgsql security definer set search_path = '' as $$
declare
  v_table text := public.fn_travel_doc_table(p_doc_type);
  v_clean jsonb; v_set text; v_before jsonb; v_after jsonb; v_changed text[];
begin
  select jsonb_object_agg(e.key, case when jsonb_typeof(e.value) = 'string'
           then coalesce(to_jsonb(nullif(btrim(e.value #>> '{}'), '')), 'null'::jsonb) else e.value end)
    into v_clean
    from jsonb_each(coalesce(p_fields, '{}'::jsonb)) e
   where e.key = any(public.fn_travel_doc_fields(p_doc_type))
     and jsonb_typeof(e.value) in ('string', 'null');
  if v_clean is null then return '{}'; end if;

  select string_agg(format('%1$I = (r.rec).%1$I', k), ', ') into v_set from jsonb_object_keys(v_clean) k;
  execute format('select to_jsonb(t) from public.%I t where t.id = $1', v_table) into v_before using p_id;
  begin
    execute format('update public.%1$I t set %2$s from (select jsonb_populate_record(null::public.%1$I, $2) rec) r
                     where t.id = $1 returning to_jsonb(t)', v_table, v_set)
      into v_after using p_id, v_clean;
  exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation or check_violation then
    perform public.fn_raise('INVALID_FIELD', 'Check the dates (valid calendar dates) and Entries (Single, Double or Multiple).');
  end;
  select coalesce(array_agg(k order by k), '{}') into v_changed
    from jsonb_object_keys(v_clean) k where v_before -> k is distinct from v_after -> k;
  return v_changed;
end $$;

revoke all on function public.fn_travel_doc_table(text), public.fn_travel_doc_fields(text), public.fn_travel_doc_action(text,text),
  public.fn_travel_doc_entity(text), public.fn_travel_doc_row(text,uuid), public.fn_travel_doc_apply(text,uuid,jsonb)
  from public, anon, authenticated;

-- ---------------------------------------------------------------- C. RPCs
create or replace function public.register_travel_document(p_student uuid, p_doc_type text, p_path text, p_name text, p_mime text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_table text := public.fn_travel_doc_table(p_doc_type);
  v_prefix text; v_id uuid; v_replaced uuid;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to upload documents.'); end if;
  if v_table is null then perform public.fn_raise('VALIDATION_FAILED', 'Unknown document type.'); end if;
  perform 1 from public.students where id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Student not found.'); end if;
  v_prefix := 'ocr/' || p_student || '/' || p_doc_type || '/';
  if p_path is null or left(p_path, length(v_prefix)) <> v_prefix or position('/' in substr(p_path, length(v_prefix) + 1)) > 0
     or length(p_path) = length(v_prefix) then
    perform public.fn_raise('VALIDATION_FAILED', 'Invalid file path.');
  end if;
  if coalesce(p_mime, '') not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp') then
    perform public.fn_raise('VALIDATION_FAILED', 'Only PDF, JPEG, PNG or WebP files are allowed.');
  end if;
  if nullif(btrim(coalesce(p_name, '')), '') is null then perform public.fn_raise('VALIDATION_FAILED', 'File name is required.'); end if;
  if not exists (select from storage.objects where bucket_id = 'student-documents' and name = p_path) then
    perform public.fn_raise('FILE_REQUIRED', 'Upload the file first.');
  end if;

  -- A retried registration of the same upload returns the row already saved.
  execute format('select id from public.%I where storage_path = $1', v_table) into v_id using p_path;
  if v_id is not null then return public.fn_travel_doc_row(p_doc_type, v_id); end if;

  execute format('update public.%I set is_current = false where student_id = $1 and is_current returning id', v_table)
    into v_replaced using p_student;
  execute format('insert into public.%I (student_id, storage_path, file_name, mime_type, created_by, updated_by)
                  values ($1, $2, $3, $4, auth.uid(), auth.uid()) returning id', v_table)
    into v_id using p_student, p_path, btrim(p_name), p_mime;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (p_student, auth.uid(), public.current_app_role(), public.fn_travel_doc_action(p_doc_type, 'uploaded'),
          public.fn_travel_doc_entity(p_doc_type), v_id,
          jsonb_build_object('file', btrim(p_name), 'replaced', v_replaced is not null));
  return public.fn_travel_doc_row(p_doc_type, v_id);
end $$;

create or replace function public.save_travel_document_ocr(p_doc_type text, p_record uuid, p_status text, p_fields jsonb,
  p_raw jsonb default null, p_error text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_table text := public.fn_travel_doc_table(p_doc_type);
  v_student uuid; v_changed text[] := '{}';
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to scan documents.'); end if;
  if v_table is null then perform public.fn_raise('VALIDATION_FAILED', 'Unknown document type.'); end if;
  if p_status is null or p_status not in ('extracted', 'failed', 'manual') then
    perform public.fn_raise('VALIDATION_FAILED', 'Invalid OCR status.');
  end if;
  execute format('select student_id from public.%I where id = $1 for update', v_table) into v_student using p_record;
  if v_student is null then perform public.fn_raise('NOT_FOUND', 'Document record not found.'); end if;

  -- Only a successful read writes fields; a failed / unavailable scan leaves whatever staff entered untouched.
  if p_status = 'extracted' then v_changed := public.fn_travel_doc_apply(p_doc_type, p_record, p_fields); end if;
  execute format('update public.%I set ocr_status = $2, ocr_raw_json = coalesce($3, ocr_raw_json), ocr_error = $4,
                  updated_by = auth.uid(), updated_at = now() where id = $1', v_table)
    using p_record, p_status, p_raw, case when p_status = 'extracted' then null else left(nullif(btrim(coalesce(p_error, '')), ''), 500) end;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_student, auth.uid(), public.current_app_role(), public.fn_travel_doc_action(p_doc_type, 'scanned'),
          public.fn_travel_doc_entity(p_doc_type), p_record,
          jsonb_build_object('status', p_status, 'fields', cardinality(v_changed)));
  return public.fn_travel_doc_row(p_doc_type, p_record);
end $$;

create or replace function public.update_travel_document(p_doc_type text, p_record uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_table text := public.fn_travel_doc_table(p_doc_type);
  v_student uuid; v_changed text[];
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to edit documents.'); end if;
  if v_table is null then perform public.fn_raise('VALIDATION_FAILED', 'Unknown document type.'); end if;
  execute format('select student_id from public.%I where id = $1 for update', v_table) into v_student using p_record;
  if v_student is null then perform public.fn_raise('NOT_FOUND', 'Document record not found.'); end if;

  v_changed := public.fn_travel_doc_apply(p_doc_type, p_record, p_fields);
  if cardinality(v_changed) = 0 then return public.fn_travel_doc_row(p_doc_type, p_record); end if;
  -- Details typed in by staff on a pending / failed scan make it a manual record; an OCR read stays 'extracted'.
  execute format('update public.%I set ocr_status = case when ocr_status = ''extracted'' then ocr_status else ''manual'' end,
                  updated_by = auth.uid(), updated_at = now() where id = $1', v_table) using p_record;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_student, auth.uid(), public.current_app_role(), public.fn_travel_doc_action(p_doc_type, 'updated'),
          public.fn_travel_doc_entity(p_doc_type), p_record, jsonb_build_object('fields', to_jsonb(v_changed)));
  return public.fn_travel_doc_row(p_doc_type, p_record);
end $$;

revoke all on function public.register_travel_document(uuid,text,text,text,text),
  public.save_travel_document_ocr(text,uuid,text,jsonb,jsonb,text), public.update_travel_document(text,uuid,jsonb) from public, anon;
grant execute on function public.register_travel_document(uuid,text,text,text,text),
  public.save_travel_document_ocr(text,uuid,text,jsonb,jsonb,text), public.update_travel_document(text,uuid,jsonb) to authenticated;

-- ---------------------------------------------------------------- D. Permanent deletion also purges OCR files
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
