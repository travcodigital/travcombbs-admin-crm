-- 049 · Parent identity OCR for the Affidavit Generator (Stage 1 → Document Collection → Saved Person Details).
-- Idempotent and data-preserving: no student, checklist item status, file, storage object, payment, timeline row,
-- generated affidavit or saved person detail is changed. Existing checklist items keep their ids, statuses and
-- updated_at (048 reads updated_at as its last-resort completion time, so the tag backfill must not touch it).
--
--   A. Parent document slots. The six parent identity documents ALREADY exist under Stage 1 → Document Collection in
--      every layout (031 georgia_v2, 032 russia_v1, 009 legacy) — no item is added, so nothing is duplicated:
--        MOTHER_AADHAAR_CARD · MOTHER_PAN_CARD · MOTHER_PASSPORT (optional)
--        FATHER_AADHAAR_CARD · FATHER_PAN_CARD · FATHER_PASSPORT (optional)
--      They are tagged with the person and document they hold: dms_item_templates / student_dms_items
--      .parent_identity_role (mother | father) + .parent_identity_doc (aadhaar | pan | passport). georgia_v2 and
--      russia_v1 are matched by stable code; legacy templates have no codes and are matched by their frozen 009
--      titles (as 031 did). The tags are snapshotted by dms_provision for new students and backfilled onto existing
--      items with the `touch` trigger disabled, so updated_at, status and step completion stay exactly as they were.
--      A check constraint keeps both passports optional forever: they never block Document Collection, Stage 1 or
--      the 048 timeline. None of the six is a 047 visa readiness document (Georgia 9 / Russia 3 are unchanged).
--   B. student_parent_doc_extractions: one row per uploaded parent document file (dms_file_id → the canonical
--      student_dms_files row, cascade) with the OCR result (extracted_fields / field_confidence / low_confidence_fields
--      / missing_fields), the staff-reviewed values (verified_fields) and two pointers per (student, person, document):
--      is_latest (the newest upload's extraction) and is_active_verified (the verified values in force). A replacement
--      upload gets a new needs_review extraction and the earlier verified row stays active until staff verify the new
--      one — verified values are never overwritten silently.
--      Writes only through SECURITY DEFINER functions: a file insert trigger stages a 'pending' extraction in the same
--      transaction as register_dms_file; begin_parent_doc_extraction (re-scan / files from before 049),
--      record_parent_doc_extraction (the OCR outcome) and verify_parent_doc_extraction (staff review). Activity lines
--      (parent_ocr.extracted · parent_ocr.verified · parent_ocr.corrected) carry person, document type and FIELD NAMES
--      only — never an Aadhaar, PAN or passport number, a name or any other value. Error codes are generic.
--      Nothing here writes `students`, student_name_diversion_profiles (044) or student_generated_affidavits (042).
--   C. RLS: every signed-in user reads (026: no RBAC); clients cannot insert / update / delete. Realtime publishes the
--      table. delete_student_permanently needs no change: deleting the student's files cascades to the extractions
--      (and the student cascade covers the rest).
begin;

-- ---------------------------------------------------------------- A. Slot tags
alter table public.dms_item_templates
  add column if not exists parent_identity_role text,
  add column if not exists parent_identity_doc text;
alter table public.student_dms_items
  add column if not exists parent_identity_role text,
  add column if not exists parent_identity_doc text;

do $$ begin
  if not exists(select from pg_constraint where conrelid='public.dms_item_templates'::regclass and conname='dms_item_templates_parent_identity_check') then
    alter table public.dms_item_templates add constraint dms_item_templates_parent_identity_check check (
      (parent_identity_role is null) = (parent_identity_doc is null)
      and (parent_identity_role is null or parent_identity_role in ('mother','father'))
      and (parent_identity_doc is null or parent_identity_doc in ('aadhaar','pan','passport')));
  end if;
  if not exists(select from pg_constraint where conrelid='public.student_dms_items'::regclass and conname='student_dms_items_parent_identity_check') then
    alter table public.student_dms_items add constraint student_dms_items_parent_identity_check check (
      (parent_identity_role is null) = (parent_identity_doc is null)
      and (parent_identity_role is null or parent_identity_role in ('mother','father'))
      and (parent_identity_doc is null or parent_identity_doc in ('aadhaar','pan','passport')));
  end if;
end $$;
comment on column public.dms_item_templates.parent_identity_role is '049: mother | father — the parent whose identity document this item holds (snapshotted onto student items).';
comment on column public.dms_item_templates.parent_identity_doc is '049: aadhaar | pan | passport — the parent identity document this item holds (read by parent OCR).';
comment on column public.student_dms_items.parent_identity_role is '049: snapshot of dms_item_templates.parent_identity_role.';
comment on column public.student_dms_items.parent_identity_doc is '049: snapshot of dms_item_templates.parent_identity_doc.';

create temporary table if not exists parent_049(code text primary key, title text not null, role text not null, doc text not null) on commit drop;
insert into pg_temp.parent_049 values
  ('MOTHER_AADHAAR_CARD','Mother''s Aadhaar Card','mother','aadhaar'),
  ('MOTHER_PAN_CARD','Mother''s PAN Card','mother','pan'),
  ('MOTHER_PASSPORT','Mother''s Passport','mother','passport'),
  ('FATHER_AADHAAR_CARD','Father''s Aadhaar Card','father','aadhaar'),
  ('FATHER_PAN_CARD','Father''s PAN Card','father','pan'),
  ('FATHER_PASSPORT','Father''s Passport','father','passport')
on conflict do nothing;

-- The six documents are part of every step layout since 031 / 032. A missing one is a broken workflow, not something
-- to paper over with a second item.
do $$ declare missing text; begin
  select string_agg(l.layout||'/'||p.code,', ' order by l.layout,p.code) into missing
    from (values ('georgia_v2'),('russia_v1')) l(layout) cross join pg_temp.parent_049 p
   where not exists(select from public.dms_item_templates t where t.layout=l.layout and t.code=p.code);
  if missing is not null then raise exception '049: parent document template missing: %', missing; end if;
end $$;

update public.dms_item_templates t set parent_identity_role=p.role, parent_identity_doc=p.doc
  from pg_temp.parent_049 p
 where not t.is_folder
   and ((t.layout in ('georgia_v2','russia_v1') and t.code=p.code) or (t.layout='legacy' and t.code is null and t.title=p.title))
   and (t.parent_identity_role,t.parent_identity_doc) is distinct from (p.role,p.doc);
update public.dms_item_templates set is_optional=true where parent_identity_doc='passport' and not is_optional;

-- Existing students: tag the items in place. `touch` is disabled for these two statements only, so updated_at (read by
-- 048 as a completion fallback) is preserved; status, files and every other column are untouched.
alter table public.student_dms_items disable trigger touch;
update public.student_dms_items i set parent_identity_role=t.parent_identity_role, parent_identity_doc=t.parent_identity_doc
  from public.dms_item_templates t
 where t.id=i.template_item_id and t.parent_identity_role is not null and not i.is_folder
   and (i.parent_identity_role,i.parent_identity_doc) is distinct from (t.parent_identity_role,t.parent_identity_doc);
-- Passports were optional since 009 / 031 / 032; this only ever relaxes a requirement (never reopens a step).
update public.student_dms_items set is_optional=true where parent_identity_doc='passport' and not is_optional;
alter table public.student_dms_items enable trigger touch;

do $$ begin
  if not exists(select from pg_constraint where conrelid='public.dms_item_templates'::regclass and conname='dms_item_templates_parent_passport_optional') then
    alter table public.dms_item_templates add constraint dms_item_templates_parent_passport_optional
      check (parent_identity_doc is distinct from 'passport' or is_optional);
  end if;
  if not exists(select from pg_constraint where conrelid='public.student_dms_items'::regclass and conname='student_dms_items_parent_passport_optional') then
    alter table public.student_dms_items add constraint student_dms_items_parent_passport_optional
      check (parent_identity_doc is distinct from 'passport' or is_optional);
  end if;
end $$;
create unique index if not exists dms_item_templates_parent_identity_uq
  on public.dms_item_templates(layout,parent_identity_role,parent_identity_doc) where parent_identity_role is not null and is_active;
create index if not exists student_dms_items_parent_identity_idx
  on public.student_dms_items(student_id,parent_identity_role,parent_identity_doc) where parent_identity_role is not null;

-- Provisioning snapshots the tags (047 body + the two 049 columns).
create or replace function public.dms_provision(sid uuid) returns void language plpgsql security definer set search_path='' as $$
declare s public.students; v_layout text; v_own_stages boolean;
begin
 select * into strict s from public.students where id=sid for update;
 if s.dms_stages is not null then return; end if;
 lock table public.dms_stage_templates,public.dms_item_templates in share mode;
 v_layout := coalesce(s.dms_layout,'legacy');
 v_own_stages := exists(select from public.dms_layout_stages l where l.layout=v_layout);
 update public.students set dms_stages=case when v_own_stages then
     (select jsonb_agg(jsonb_build_object('stage_number',l.stage_number,'short_name',l.short_name,'full_name',l.full_name,'stage_kind',l.stage_kind)
       order by l.stage_number) from public.dms_layout_stages l where l.layout=v_layout)
   else (select coalesce(jsonb_agg(jsonb_build_object('stage_number',stage_number,'short_name',short_name,'full_name',full_name)
       order by sort_order,stage_number),'[]') from public.dms_stage_templates where is_active) end
  where id=sid;
 with templates as materialized (
   select t.*,gen_random_uuid() snapshot_id,g.stage_number,coalesce(l.short_name,g.short_name) short_name,coalesce(l.full_name,g.full_name) full_name
   from public.dms_item_templates t join public.dms_stage_templates g on g.id=t.stage_template_id
   left join public.dms_layout_stages l on l.layout=t.layout and l.stage_number=g.stage_number
   where t.is_active and g.is_active and t.layout=v_layout
     and (not v_own_stages or l.stage_number is not null)
     and not (t.code is not null and t.code=any(coalesce(s.excluded_doc_codes,'{}')))
     and not (not t.is_folder and exists(select from public.payment_categories c
       where c.receipt_title=t.title and c.key=any(coalesce(s.excluded_payment_categories,'{}'))))
     and not (not t.is_folder and t.payment_category is not null and t.payment_category=any(coalesce(s.excluded_payment_categories,'{}')))
 )
 insert into public.student_dms_items(id,student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,title,is_folder,requires_upload,condition_rule,status,sort_order,is_optional,special_kind,is_activation_payment,step_code,
   payment_category,payment_file_role,linked_travel_doc,parent_identity_role,parent_identity_doc)
 select t.snapshot_id,s.id,t.stage_number,t.short_name,t.full_name,p.snapshot_id,t.tab_category,t.id,t.title,t.is_folder,t.requires_upload,t.condition_rule,
 case when public.dms_condition_excluded(t.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override,s.neet_qualification) then 'not_applicable' else 'pending' end,
 t.sort_order,t.is_optional,t.special_kind,t.is_activation_payment,
 case when t.layout<>'legacy' and t.parent_template_id is null then t.code end,
 case when t.is_folder then null else t.payment_category end, case when t.is_folder then null else t.payment_file_role end,
 case when t.is_folder then null else t.linked_travel_doc end,
 case when t.is_folder then null else t.parent_identity_role end, case when t.is_folder then null else t.parent_identity_doc end
 from templates t left join templates p on p.id=t.parent_template_id where t.parent_template_id is null or p.id is not null;
end $$;
revoke all on function public.dms_provision(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- B. Extraction store
create table if not exists public.student_parent_doc_extractions (
  id                    uuid primary key default gen_random_uuid(),
  student_id            uuid not null references public.students(id) on delete cascade,
  person_role           text not null,
  document_type         text not null,
  dms_file_id           uuid not null references public.student_dms_files(id) on delete cascade,
  status                text not null default 'pending',
  extracted_fields      jsonb not null default '{}'::jsonb,
  field_confidence      jsonb not null default '{}'::jsonb,
  low_confidence_fields text[] not null default '{}',
  missing_fields        text[] not null default '{}',
  verified_fields       jsonb,
  is_latest             boolean not null default true,
  is_active_verified    boolean not null default false,
  verified_by           uuid references public.profiles(id) on delete set null,
  verified_at           timestamptz,
  error_code            text,
  extracted_at          timestamptz,
  created_by            uuid references public.profiles(id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint student_parent_doc_extractions_role_check check (person_role in ('mother','father')),
  constraint student_parent_doc_extractions_doc_check check (document_type in ('aadhaar','pan','passport')),
  constraint student_parent_doc_extractions_status_check check (status in ('pending','extracted','needs_review','verified','failed')),
  constraint student_parent_doc_extractions_json_check check (jsonb_typeof(extracted_fields)='object' and jsonb_typeof(field_confidence)='object'
    and (verified_fields is null or jsonb_typeof(verified_fields)='object')),
  constraint student_parent_doc_extractions_verified_check check ((status='verified') = (verified_fields is not null and verified_at is not null)),
  constraint student_parent_doc_extractions_active_check check (not is_active_verified or status='verified'),
  -- A generic machine code only (never a message that could carry document text).
  constraint student_parent_doc_extractions_error_check check (error_code is null or error_code ~ '^[A-Z][A-Z0-9_]{1,39}$')
);
create unique index if not exists student_parent_doc_extractions_file_uq on public.student_parent_doc_extractions(dms_file_id);
create unique index if not exists student_parent_doc_extractions_latest_uq
  on public.student_parent_doc_extractions(student_id,person_role,document_type) where is_latest;
create unique index if not exists student_parent_doc_extractions_active_uq
  on public.student_parent_doc_extractions(student_id,person_role,document_type) where is_active_verified;
create index if not exists student_parent_doc_extractions_student_idx on public.student_parent_doc_extractions(student_id);

comment on table public.student_parent_doc_extractions is
  '049: OCR + staff-verified details of the parent identity documents (Mother / Father × Aadhaar / PAN / Passport), one row per '
  'uploaded DMS file. is_latest = newest upload; is_active_verified = verified values in force (a new upload never overwrites them '
  'until verified). Written only by the 049 functions; never copied to students or the 044 saved details.';
comment on column public.student_parent_doc_extractions.extracted_fields is
  '049: values read from THIS document only (aadhaar: aadhaar_name, aadhaar_number, dob, address · pan: pan_name, pan_number · '
  'passport: passport_holder_name = the parent''s name on their OWN passport, passport_number, nationality, dob, passport_issue_date, '
  'passport_expiry_date, passport_authority, passport_address). Unreadable / low-confidence values are null.';

-- Identity of a row never changes after insert.
create or replace function public.fn_parent_ocr_guard() returns trigger
language plpgsql set search_path='' as $$
begin
  if (new.student_id,new.person_role,new.document_type,new.dms_file_id,new.created_at)
     is distinct from (old.student_id,old.person_role,old.document_type,old.dms_file_id,old.created_at) then
    perform public.fn_raise('INVALID_STATE','A parent document extraction cannot be moved to another file or person.');
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_parent_ocr_guard on public.student_parent_doc_extractions;
create trigger trg_parent_ocr_guard before update on public.student_parent_doc_extractions
  for each row execute function public.fn_parent_ocr_guard();

-- ---------------------------------------------------------------- B1. Field definitions (≡ src/lib/parent-ocr-model.ts)
/** Every field a document type yields (p_expected_only: the ones a complete scan must contain). */
create or replace function public.fn_parent_ocr_keys(p_doc text, p_expected_only boolean default false) returns text[]
language sql immutable set search_path='' as $$
  select case p_doc
    when 'aadhaar' then case when p_expected_only then array['aadhaar_name','aadhaar_number']
                             else array['aadhaar_name','aadhaar_number','dob','address'] end
    when 'pan' then array['pan_name','pan_number']
    when 'passport' then case when p_expected_only
      then array['passport_holder_name','passport_number','nationality','dob','passport_issue_date','passport_expiry_date','passport_authority']
      else array['passport_holder_name','passport_number','nationality','dob','passport_issue_date','passport_expiry_date','passport_authority','passport_address'] end
  end
$$;

/**
 * Cleans one document's values: unknown keys and non-text values refused, every key of the document type present
 * (null when absent), whitespace collapsed, numbers normalised and format-checked (044's rules). Messages name the
 * field, never the value.
 */
create or replace function public.fn_parent_ocr_clean(p_doc text, p_fields jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  d jsonb := coalesce(p_fields,'{}'::jsonb);
  keys text[] := public.fn_parent_ocr_keys(p_doc);
  bad text; out jsonb := '{}'::jsonb; k text; v text; dt date; issue date; expiry date;
begin
  if keys is null then perform public.fn_raise('VALIDATION_FAILED','Choose Aadhaar, PAN or Passport.'); end if;
  if jsonb_typeof(d)<>'object' then perform public.fn_raise('VALIDATION_FAILED','Details must be an object.'); end if;
  select key into bad from jsonb_each(d) where key <> all(keys) limit 1;
  if bad is not null then perform public.fn_raise('VALIDATION_FAILED','Unknown detail for this document: '||left(bad,40)||'.'); end if;
  select key into bad from jsonb_each(d) where jsonb_typeof(value) not in ('string','null') limit 1;
  if bad is not null then perform public.fn_raise('VALIDATION_FAILED','Detail '||bad||' must be text.'); end if;
  foreach k in array keys loop
    v := d->>k;
    case k
      when 'aadhaar_name' then v := public.fn_clean_profile_text(v,'Name as per Aadhaar Card',120);
      when 'pan_name' then v := public.fn_clean_profile_text(v,'Name as per PAN Card',120);
      when 'passport_holder_name' then v := public.fn_clean_profile_text(v,'Name as per own Passport',120);
      when 'aadhaar_number' then
        v := nullif(regexp_replace(coalesce(v,''),'[\s-]','','g'),'');
        if v is not null and v !~ '^[0-9]{12}$' then perform public.fn_raise('VALIDATION_FAILED','Aadhaar Number: 12 digits.'); end if;
      when 'pan_number' then
        v := upper(nullif(regexp_replace(coalesce(v,''),'\s','','g'),''));
        if v is not null and v !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' then perform public.fn_raise('VALIDATION_FAILED','PAN Number: format ABCDE1234F.'); end if;
      when 'passport_number' then
        v := upper(nullif(regexp_replace(coalesce(v,''),'\s','','g'),''));
        if v is not null and v !~ '^[A-Z0-9]{5,20}$' then perform public.fn_raise('VALIDATION_FAILED','Passport Number: letters and digits only (5–20).'); end if;
      when 'dob','passport_issue_date','passport_expiry_date' then
        dt := public.fn_clean_profile_date(v, case k when 'dob' then 'Date of Birth' when 'passport_issue_date' then 'Passport Issue Date' else 'Passport Expiry Date' end);
        if k='dob' and dt>current_date then perform public.fn_raise('VALIDATION_FAILED','Date of Birth cannot be in the future.'); end if;
        if k='passport_issue_date' then issue := dt; end if;
        if k='passport_expiry_date' then expiry := dt; end if;
        v := dt::text;
      when 'nationality' then v := public.fn_clean_profile_text(v,'Nationality',60);
      when 'passport_authority' then v := public.fn_clean_profile_text(v,'Passport Issuing Authority',120);
      when 'address' then v := public.fn_clean_profile_text(v,'Address as per Aadhaar Card',400);
      when 'passport_address' then v := public.fn_clean_profile_text(v,'Address as per Passport',400);
      else v := null;
    end case;
    out := out || jsonb_build_object(k, v);
  end loop;
  if issue is not null and expiry is not null and expiry<=issue then
    perform public.fn_raise('VALIDATION_FAILED','Passport Expiry Date must be after the Issue Date.');
  end if;
  return out;
end $$;

/** The slot (person + document) a current original file sits in; null when the file is not a parent identity upload. */
create or replace function public.fn_parent_doc_slot(p_file uuid)
returns table(student_id uuid, person_role text, document_type text, is_current boolean)
language sql stable security definer set search_path='' as $$
  select f.student_id, i.parent_identity_role, i.parent_identity_doc, f.is_current
    from public.student_dms_files f join public.student_dms_items i on i.id=f.dms_item_id
   where f.id=p_file and f.file_kind='original' and i.parent_identity_role is not null and not i.is_archived
$$;

/** Creates (or returns) the file's extraction as the slot's latest, flagging the previous latest as superseded. */
create or replace function public.fn_stage_parent_doc_extraction(p_student uuid, p_file uuid, p_role text, p_doc text)
returns public.student_parent_doc_extractions language plpgsql security definer set search_path='' as $$
declare v_row public.student_parent_doc_extractions;
begin
  update public.student_parent_doc_extractions set is_latest=false
   where student_id=p_student and person_role=p_role and document_type=p_doc and is_latest and dms_file_id<>p_file;
  insert into public.student_parent_doc_extractions(student_id,person_role,document_type,dms_file_id,status,created_by)
  values (p_student,p_role,p_doc,p_file,'pending',auth.uid())
  on conflict (dms_file_id) do nothing;
  update public.student_parent_doc_extractions set is_latest=true where dms_file_id=p_file and not is_latest;
  select * into v_row from public.student_parent_doc_extractions where dms_file_id=p_file;
  return v_row;
end $$;

-- An upload / replacement of a parent identity document stages its extraction in the same transaction.
create or replace function public.fn_parent_ocr_file_trigger() returns trigger
language plpgsql security definer set search_path='' as $$
declare slot record;
begin
  select * into slot from public.fn_parent_doc_slot(new.id);
  if found and slot.is_current then
    perform public.fn_stage_parent_doc_extraction(new.student_id, new.id, slot.person_role, slot.document_type);
  end if;
  return null;
end $$;
drop trigger if exists trg_parent_ocr_stage on public.student_dms_files;
create trigger trg_parent_ocr_stage after insert on public.student_dms_files
  for each row execute function public.fn_parent_ocr_file_trigger();

-- ---------------------------------------------------------------- B2. RPCs
/**
 * (Re)starts the scan of one parent document file: the file must be the student's CURRENT upload on the item tagged
 * with this person + document. Returns the 'pending' extraction (an already pending one is returned as is). A verified
 * extraction is never reset: upload a new file instead.
 */
create or replace function public.begin_parent_doc_extraction(p_student uuid, p_file uuid, p_person_role text, p_document_type text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare slot record; v_row public.student_parent_doc_extractions;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED','Sign in to read parent documents.'); end if;
  if coalesce(p_person_role,'') not in ('mother','father') then perform public.fn_raise('VALIDATION_FAILED','Choose Mother or Father.'); end if;
  if coalesce(p_document_type,'') not in ('aadhaar','pan','passport') then perform public.fn_raise('VALIDATION_FAILED','Choose Aadhaar, PAN or Passport.'); end if;
  perform 1 from public.students where id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  select * into slot from public.fn_parent_doc_slot(p_file);
  if not found or slot.student_id<>p_student then perform public.fn_raise('NOT_FOUND','Parent document file not found for this student.'); end if;
  if (slot.person_role,slot.document_type) is distinct from (p_person_role,p_document_type) then
    perform public.fn_raise('PARENT_DOC_MISMATCH','This file is not the selected parent document.');
  end if;
  if not slot.is_current then perform public.fn_raise('STALE_VERSION','A newer file was uploaded for this document. Refresh and retry.'); end if;

  select * into v_row from public.student_parent_doc_extractions where dms_file_id=p_file for update;
  if found and v_row.status='verified' then
    perform public.fn_raise('ALREADY_VERIFIED','These details are already verified. Upload a new file to read it again.');
  end if;
  if found and v_row.status='pending' and v_row.is_latest then return to_jsonb(v_row); end if;
  v_row := public.fn_stage_parent_doc_extraction(p_student, p_file, p_person_role, p_document_type);
  if v_row.status<>'pending' then
    update public.student_parent_doc_extractions set status='pending', extracted_fields='{}', field_confidence='{}',
      low_confidence_fields='{}', missing_fields='{}', error_code=null, extracted_at=null
     where id=v_row.id returning * into v_row;
  end if;
  return to_jsonb(v_row);
end $$;

/**
 * Stores the OCR outcome of a pending extraction. p_outcome 'extracted' | 'failed'. p_fields = the values read
 * (cleaned and validated here), p_confidence = high | medium | low | missing per field. The database decides:
 *   low → the value is dropped (null); medium → kept but listed for review; missing expected fields are listed;
 *   status = needs_review when anything is listed OR the slot already has verified values from another file,
 *   else extracted; failed keeps no values. Activity: parent_ocr.extracted with field NAMES only.
 */
create or replace function public.record_parent_doc_extraction(p_extraction uuid, p_outcome text, p_fields jsonb default '{}'::jsonb,
  p_confidence jsonb default '{}'::jsonb, p_error_code text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_row public.student_parent_doc_extractions;
  v_clean jsonb; v_conf jsonb := '{}'::jsonb; v_in jsonb := coalesce(p_confidence,'{}'::jsonb);
  v_low text[] := '{}'; v_missing text[] := '{}'; v_read text[] := '{}';
  v_expected text[]; k text; c text; v_status text; v_error text;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED','Sign in to read parent documents.'); end if;
  if coalesce(p_outcome,'') not in ('extracted','failed') then perform public.fn_raise('VALIDATION_FAILED','Unknown scan outcome.'); end if;
  if jsonb_typeof(v_in)<>'object' then perform public.fn_raise('VALIDATION_FAILED','Confidence must be an object.'); end if;
  select * into v_row from public.student_parent_doc_extractions where id=p_extraction;
  if not found then perform public.fn_raise('NOT_FOUND','Parent document extraction not found.'); end if;
  perform 1 from public.students where id=v_row.student_id for update;
  select * into v_row from public.student_parent_doc_extractions where id=p_extraction for update;
  if v_row.status<>'pending' then perform public.fn_raise('INVALID_STATE','This scan result was already stored. Refresh and retry.'); end if;

  v_expected := public.fn_parent_ocr_keys(v_row.document_type, true);
  if p_outcome='failed' then
    v_error := coalesce(nullif(p_error_code,''),'OCR_FAILED');
    if v_error !~ '^[A-Z][A-Z0-9_]{1,39}$' then v_error := 'OCR_FAILED'; end if;
    v_clean := public.fn_parent_ocr_clean(v_row.document_type, '{}'::jsonb);
    foreach k in array public.fn_parent_ocr_keys(v_row.document_type) loop v_conf := v_conf || jsonb_build_object(k,'missing'); end loop;
    v_missing := v_expected;
    v_status := 'failed';
  else
    v_clean := public.fn_parent_ocr_clean(v_row.document_type, p_fields);
    select key into k from jsonb_each(v_in) where key <> all(public.fn_parent_ocr_keys(v_row.document_type)) limit 1;
    if k is not null then perform public.fn_raise('VALIDATION_FAILED','Unknown confidence field for this document.'); end if;
    foreach k in array public.fn_parent_ocr_keys(v_row.document_type) loop
      c := case when jsonb_typeof(v_in->k)='string' then v_in->>k end;
      if v_clean->>k is null then c := case when c='low' then 'low' else 'missing' end;
      elsif c is null or c not in ('high','medium','low') then c := 'low';
      end if;
      if c='low' then v_clean := v_clean || jsonb_build_object(k, null); end if;   -- never pass an uncertain value through
      v_conf := v_conf || jsonb_build_object(k, c);
      if c in ('low','medium') then v_low := v_low || k; end if;
      if c='missing' and k=any(v_expected) then v_missing := v_missing || k; end if;
      if v_clean->>k is not null then v_read := v_read || k; end if;
    end loop;
    v_status := case when cardinality(v_low)>0 or cardinality(v_missing)>0
      or exists(select from public.student_parent_doc_extractions x where x.student_id=v_row.student_id and x.person_role=v_row.person_role
        and x.document_type=v_row.document_type and x.is_active_verified and x.id<>v_row.id)
      then 'needs_review' else 'extracted' end;
  end if;

  update public.student_parent_doc_extractions set status=v_status, extracted_fields=v_clean, field_confidence=v_conf,
    low_confidence_fields=v_low, missing_fields=v_missing, error_code=v_error, extracted_at=now()
   where id=v_row.id returning * into v_row;
  perform public.fn_log_activity(v_row.student_id,'parent_ocr.extracted','student_parent_doc_extraction',v_row.id,
    jsonb_build_object('person_role',v_row.person_role,'document_type',v_row.document_type,'status',v_status,
      'fields',to_jsonb(v_read),'low_confidence_fields',to_jsonb(v_low),'missing_fields',to_jsonb(v_missing),'error_code',v_error));
  return to_jsonb(v_row);
end $$;

/**
 * Staff review: saves the reviewed values of the slot's LATEST extraction (every field of the document type; blank =
 * not on the document), marks it verified and active, and retires any earlier verified row of the same slot.
 * Activity: parent_ocr.verified (+ parent_ocr.corrected naming the fields that differ from what OCR read, or from the
 * earlier verified values when re-verifying). Field names only. Never writes students, saved details or affidavits.
 */
create or replace function public.verify_parent_doc_extraction(p_student uuid, p_extraction uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_row public.student_parent_doc_extractions; v_clean jsonb; v_base jsonb; k text;
  v_corrected text[] := '{}'; v_present text[] := '{}'; v_retired uuid;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED','Sign in to verify parent documents.'); end if;
  perform 1 from public.students where id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  select * into v_row from public.student_parent_doc_extractions where id=p_extraction and student_id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Parent document extraction not found.'); end if;
  if not v_row.is_latest then perform public.fn_raise('STALE_VERSION','A newer file was uploaded for this document. Review the latest one.'); end if;
  if v_row.status='pending' then perform public.fn_raise('INVALID_STATE','The document is still being read. Wait for the scan to finish.'); end if;

  v_clean := public.fn_parent_ocr_clean(v_row.document_type, p_fields);
  foreach k in array public.fn_parent_ocr_keys(v_row.document_type) loop
    if v_clean->>k is not null then v_present := v_present || k; end if;
  end loop;
  if cardinality(v_present)=0 then perform public.fn_raise('VALIDATION_FAILED','Enter at least one detail from the document.'); end if;

  v_base := case when v_row.is_active_verified then v_row.verified_fields else v_row.extracted_fields end;
  foreach k in array public.fn_parent_ocr_keys(v_row.document_type) loop
    if (v_clean->>k) is distinct from (v_base->>k) then v_corrected := v_corrected || k; end if;
  end loop;
  if v_row.is_active_verified and cardinality(v_corrected)=0 then return to_jsonb(v_row); end if;

  update public.student_parent_doc_extractions set is_active_verified=false
   where student_id=p_student and person_role=v_row.person_role and document_type=v_row.document_type
     and is_active_verified and id<>v_row.id
  returning id into v_retired;
  update public.student_parent_doc_extractions set status='verified', verified_fields=v_clean, is_active_verified=true,
    verified_by=auth.uid(), verified_at=now()
   where id=v_row.id returning * into v_row;

  perform public.fn_log_activity(p_student,'parent_ocr.verified','student_parent_doc_extraction',v_row.id,
    jsonb_build_object('person_role',v_row.person_role,'document_type',v_row.document_type,'fields',to_jsonb(v_present),
      'replaced_verified',v_retired is not null));
  if cardinality(v_corrected)>0 then
    perform public.fn_log_activity(p_student,'parent_ocr.corrected','student_parent_doc_extraction',v_row.id,
      jsonb_build_object('person_role',v_row.person_role,'document_type',v_row.document_type,'fields',to_jsonb(v_corrected)));
  end if;
  return to_jsonb(v_row);
end $$;

-- ---------------------------------------------------------------- C. RLS, privileges, realtime
alter table public.student_parent_doc_extractions enable row level security;
drop policy if exists student_parent_doc_extractions_select on public.student_parent_doc_extractions;
create policy student_parent_doc_extractions_select on public.student_parent_doc_extractions
  for select to authenticated using ((select public.is_staff()));
revoke all on public.student_parent_doc_extractions from public, anon;
revoke insert, update, delete, truncate on public.student_parent_doc_extractions from authenticated;
grant select on public.student_parent_doc_extractions to authenticated;

revoke all on function public.fn_parent_ocr_keys(text, boolean), public.fn_parent_ocr_clean(text, jsonb), public.fn_parent_doc_slot(uuid),
  public.fn_stage_parent_doc_extraction(uuid, uuid, text, text), public.fn_parent_ocr_file_trigger(), public.fn_parent_ocr_guard()
  from public, anon, authenticated;
revoke all on function public.begin_parent_doc_extraction(uuid, uuid, text, text),
  public.record_parent_doc_extraction(uuid, text, jsonb, jsonb, text),
  public.verify_parent_doc_extraction(uuid, uuid, jsonb) from public, anon;
grant execute on function public.begin_parent_doc_extraction(uuid, uuid, text, text),
  public.record_parent_doc_extraction(uuid, text, jsonb, jsonb, text),
  public.verify_parent_doc_extraction(uuid, uuid, jsonb) to authenticated;

do $$ begin
  if not exists(select from pg_publication where pubname='supabase_realtime') then create publication supabase_realtime; end if;
  if not exists(select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='student_parent_doc_extractions') then
    alter publication supabase_realtime add table public.student_parent_doc_extractions;
  end if;
end $$;

commit;
