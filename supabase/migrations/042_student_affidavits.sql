-- 042 · Student Affidavit Generator (Student Profile → Settings).
-- Idempotent and additive: no existing student, DMS, OCR or courier table, row, file or policy is changed except
-- delete_student_permanently (E), which keeps every path it returned before and adds the affidavit files.
--
--   A. student_generated_affidavits — append-only, versioned history of every affidavit generated for a student.
--      Regenerating the same template creates version + 1 (unique per (student_id, template_slug)); rows are never
--      updated or overwritten. input_snapshot holds the exact resolved + manually entered values used for that
--      document — the student's CRM profile is never written from here.
--   B. Storage: generated files live in the private `student-documents` bucket at
--      affidavits/<student_id>/<affidavit_id>/<file>.docx|.pdf. A new insert-only policy (`affidavit_upload`) and a
--      read policy (`affidavit_read`); the existing dms_* / ocr_* policies are untouched. The bucket also accepts
--      the DOCX MIME type (the server uploads the generated Word file next to its PDF).
--   C. Writes only through record_student_affidavit (SECURITY DEFINER): validates the paths and that the uploaded
--      objects exist, allocates the version under a student row lock, and writes the activity line in the same
--      transaction. Clients are SELECT-only.
--   D. Any signed-in user may use all of it (026: no RBAC).
--   E. delete_student_permanently also returns every generated DOCX / PDF path for purging after commit.
begin;

-- ---------------------------------------------------------------- A. Table
create table if not exists public.student_generated_affidavits (
  id                uuid primary key default gen_random_uuid(),
  student_id        uuid not null references public.students(id) on delete cascade,
  template_slug     text not null,
  affidavit_name    text not null,
  version           int  not null,
  input_snapshot    jsonb not null default '{}'::jsonb,
  docx_storage_path text not null,
  docx_file_size    bigint not null,
  pdf_storage_path  text,
  pdf_file_size     bigint,
  pdf_status        text not null,
  pdf_error         text,
  generated_by      uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now()
);

do $$
begin
  if not exists (select from pg_constraint where conname = 'student_generated_affidavits_pdf_status_check') then
    alter table public.student_generated_affidavits add constraint student_generated_affidavits_pdf_status_check
      check (pdf_status in ('ready', 'unavailable', 'failed'));
  end if;
  if not exists (select from pg_constraint where conname = 'student_generated_affidavits_pdf_ready_check') then
    alter table public.student_generated_affidavits add constraint student_generated_affidavits_pdf_ready_check
      check ((pdf_status = 'ready') = (pdf_storage_path is not null));
  end if;
  if not exists (select from pg_constraint where conname = 'student_generated_affidavits_version_check') then
    alter table public.student_generated_affidavits add constraint student_generated_affidavits_version_check check (version > 0);
  end if;
  if not exists (select from pg_constraint where conname = 'student_generated_affidavits_slug_check') then
    alter table public.student_generated_affidavits add constraint student_generated_affidavits_slug_check
      check (template_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
  end if;
  if not exists (select from pg_constraint where conname = 'student_generated_affidavits_snapshot_check') then
    alter table public.student_generated_affidavits add constraint student_generated_affidavits_snapshot_check
      check (jsonb_typeof(input_snapshot) = 'object');
  end if;
end $$;

create unique index if not exists student_generated_affidavits_version_key
  on public.student_generated_affidavits (student_id, template_slug, version);
create index if not exists student_generated_affidavits_student_idx
  on public.student_generated_affidavits (student_id, created_at desc);

-- Append-only: a generated affidavit is never changed (rows only go away with the student, via ON DELETE CASCADE).
create or replace function public.fn_affidavit_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform public.fn_raise('IMMUTABLE', 'Generated affidavits cannot be changed. Generate a new version instead.');
  return null;
end $$;
drop trigger if exists trg_affidavit_immutable on public.student_generated_affidavits;
create trigger trg_affidavit_immutable before update on public.student_generated_affidavits
  for each row execute function public.fn_affidavit_immutable();
revoke all on function public.fn_affidavit_immutable() from public, anon, authenticated;

alter table public.student_generated_affidavits enable row level security;
drop policy if exists student_generated_affidavits_select on public.student_generated_affidavits;
create policy student_generated_affidavits_select on public.student_generated_affidavits for select to authenticated
  using ((select public.is_staff()));
revoke all on public.student_generated_affidavits from anon;
revoke insert, update, delete, truncate on public.student_generated_affidavits from authenticated;
grant select on public.student_generated_affidavits to authenticated;

-- ---------------------------------------------------------------- B. Storage
update storage.buckets
   set allowed_mime_types = allowed_mime_types || array['application/vnd.openxmlformats-officedocument.wordprocessingml.document']
 where id = 'student-documents'
   and allowed_mime_types is not null
   and not ('application/vnd.openxmlformats-officedocument.wordprocessingml.document' = any(allowed_mime_types));

-- Insert-only: affidavits/<existing student>/<new affidavit id>/<file>. A folder that already belongs to a recorded
-- affidavit is refused, so a generated version's files can never be replaced (no update / delete policy exists).
drop policy if exists affidavit_upload on storage.objects;
create policy affidavit_upload on storage.objects for insert to authenticated with check (
  bucket_id = 'student-documents'
  and split_part(name, '/', 1) = 'affidavits'
  and public.is_staff()
  and exists (select from public.students s where s.id = public.try_uuid(split_part(name, '/', 2)))
  and public.try_uuid(split_part(name, '/', 3)) is not null
  and not exists (select from public.student_generated_affidavits a where a.id = public.try_uuid(split_part(name, '/', 3)))
  and split_part(name, '/', 4) ~ '^[a-z0-9-]+\.(docx|pdf)$'
  and split_part(name, '/', 5) = ''
);
drop policy if exists affidavit_read on storage.objects;
create policy affidavit_read on storage.objects for select to authenticated using (
  bucket_id = 'student-documents'
  and split_part(name, '/', 1) = 'affidavits'
  and public.can_access_student(public.try_uuid(split_part(name, '/', 2)))
);

-- ---------------------------------------------------------------- C. RPC
/**
 * Records one generated affidavit after the server has uploaded its files. The version is the next one for
 * (student, template), allocated while the student row is locked, so concurrent generations never collide and an
 * earlier version is never overwritten. PDF: 'ready' needs the uploaded PDF; 'unavailable' / 'failed' carry no PDF.
 */
create or replace function public.record_student_affidavit(p_id uuid, p_student uuid, p_template_slug text, p_affidavit_name text,
  p_input_snapshot jsonb, p_docx_path text, p_docx_size bigint, p_pdf_path text default null, p_pdf_size bigint default null,
  p_pdf_status text default 'unavailable', p_pdf_error text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_prefix text := 'affidavits/' || p_student || '/' || p_id || '/';
  v_version int; v_row public.student_generated_affidavits;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to generate affidavits.'); end if;
  if p_id is null then perform public.fn_raise('VALIDATION_FAILED', 'Affidavit id is required.'); end if;
  perform 1 from public.students where id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Student not found.'); end if;
  if exists (select from public.student_generated_affidavits where id = p_id) then
    perform public.fn_raise('DUPLICATE', 'This affidavit was already recorded.');
  end if;
  if coalesce(p_template_slug, '') !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    perform public.fn_raise('VALIDATION_FAILED', 'Unknown affidavit template.');
  end if;
  if nullif(btrim(coalesce(p_affidavit_name, '')), '') is null or length(p_affidavit_name) > 200 then
    perform public.fn_raise('VALIDATION_FAILED', 'Affidavit name is required.');
  end if;
  if p_input_snapshot is null or jsonb_typeof(p_input_snapshot) <> 'object' then
    perform public.fn_raise('VALIDATION_FAILED', 'The affidavit values are required.');
  end if;
  -- DOCX: always required, inside this affidavit's own folder.
  if p_docx_path is null or left(p_docx_path, length(v_prefix)) <> v_prefix or substr(p_docx_path, length(v_prefix) + 1) !~ '^[a-z0-9-]+\.docx$' then
    perform public.fn_raise('VALIDATION_FAILED', 'Invalid DOCX path.');
  end if;
  if p_docx_size is null or p_docx_size <= 0 or p_docx_size > 15 * 1024 * 1024 then
    perform public.fn_raise('VALIDATION_FAILED', 'The DOCX must be between 1 byte and 15 MB.');
  end if;
  if not exists (select from storage.objects where bucket_id = 'student-documents' and name = p_docx_path) then
    perform public.fn_raise('FILE_REQUIRED', 'Upload the generated DOCX first.');
  end if;
  -- PDF: present exactly when ready.
  if coalesce(p_pdf_status, '') not in ('ready', 'unavailable', 'failed') then
    perform public.fn_raise('VALIDATION_FAILED', 'Invalid PDF status.');
  end if;
  if p_pdf_status = 'ready' then
    if p_pdf_path is null or left(p_pdf_path, length(v_prefix)) <> v_prefix or substr(p_pdf_path, length(v_prefix) + 1) !~ '^[a-z0-9-]+\.pdf$' then
      perform public.fn_raise('VALIDATION_FAILED', 'Invalid PDF path.');
    end if;
    if p_pdf_size is null or p_pdf_size <= 0 or p_pdf_size > 15 * 1024 * 1024 then
      perform public.fn_raise('VALIDATION_FAILED', 'The PDF must be between 1 byte and 15 MB.');
    end if;
    if not exists (select from storage.objects where bucket_id = 'student-documents' and name = p_pdf_path) then
      perform public.fn_raise('FILE_REQUIRED', 'Upload the generated PDF first.');
    end if;
  elsif p_pdf_path is not null or p_pdf_size is not null then
    perform public.fn_raise('VALIDATION_FAILED', 'A PDF can only be attached when it is ready.');
  end if;

  select coalesce(max(version), 0) + 1 into v_version
    from public.student_generated_affidavits where student_id = p_student and template_slug = p_template_slug;

  insert into public.student_generated_affidavits (id, student_id, template_slug, affidavit_name, version, input_snapshot,
    docx_storage_path, docx_file_size, pdf_storage_path, pdf_file_size, pdf_status, pdf_error, generated_by)
  values (p_id, p_student, p_template_slug, btrim(p_affidavit_name), v_version, p_input_snapshot,
    p_docx_path, p_docx_size, case when p_pdf_status = 'ready' then p_pdf_path end, case when p_pdf_status = 'ready' then p_pdf_size end,
    p_pdf_status, case when p_pdf_status = 'ready' then null else left(nullif(btrim(coalesce(p_pdf_error, '')), ''), 500) end, auth.uid())
  returning * into v_row;

  -- The activity line names the document only: the entered values (Aadhaar numbers, addresses) stay in the snapshot.
  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (p_student, auth.uid(), public.current_app_role(), 'affidavit.generated', 'student_generated_affidavit', v_row.id,
          jsonb_build_object('template', v_row.template_slug, 'name', v_row.affidavit_name, 'version', v_row.version,
                             'pdf_status', v_row.pdf_status));
  return to_jsonb(v_row);
end $$;

revoke all on function public.record_student_affidavit(uuid, uuid, text, text, jsonb, text, bigint, text, bigint, text, text) from public, anon;
grant execute on function public.record_student_affidavit(uuid, uuid, text, text, jsonb, text, bigint, text, bigint, text, text) to authenticated;

-- ---------------------------------------------------------------- E. Permanent deletion also purges generated affidavits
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

revoke all on function public.delete_student_permanently(uuid) from public, anon;
grant execute on function public.delete_student_permanently(uuid) to authenticated;

commit;
