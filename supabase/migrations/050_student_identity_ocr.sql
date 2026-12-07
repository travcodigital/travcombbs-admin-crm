-- 050 · Student identity OCR: the 049 pipeline (Stage 1 → Document Collection → Saved Person Details → Affidavit
-- Generator) extended from Mother / Father to the Student. Idempotent and data-preserving: no student, checklist item
-- status / is_optional / updated_at, file, storage object, payment, 048 timeline row, 047 visa readiness row, generated
-- affidavit or saved person detail is changed.
--
--   A. Student document slots. The three Student identity documents ALREADY exist under Stage 1 → Document Collection
--      in every layout (031 georgia_v2, 032 russia_v1, 009 legacy) — nothing is duplicated:
--        STUDENT_PASSPORT ('Student Passport')  → student / passport   (required, unchanged; a 047 Georgia visa doc)
--        AADHAAR_CARD     ('Aadhaar Card')      → student / aadhaar    (required, unchanged)
--        PAN_CARD         ('PAN Card')          → student / pan        (required, unchanged)
--      georgia_v2 / russia_v1 are matched by stable code under DOCUMENT_COLLECTION; legacy templates have no codes and are
--      matched by their frozen 009 titles under the stage-1 'Document Collection' folder. Existing student items are
--      tagged in place with the `touch` trigger disabled, so updated_at (048's last-resort completion time), status and
--      step completion stay exactly as they were. Should a step layout ever lack one of the three, it is added to the
--      TEMPLATE as optional (never to existing students) so it can never block Document Collection, Stage 1 or 048.
--      The 049 "passports are optional" constraint now applies to the parents' passports only: the Student Passport keeps
--      its requirement (tagging never relaxes or tightens a requirement).
--   B. student_parent_doc_extractions.person_role accepts 'student'. Field sets now depend on the person:
--      fn_identity_ocr_keys(role, doc[, expected_only]) / fn_identity_ocr_clean(role, doc, fields). The Student Passport
--      additionally carries two optional back-page values: father_name_on_student_passport and
--      mother_name_on_student_passport (= the parents' 044 "Name as per Student's Passport"). Every other document keeps
--      049's fields. begin / record / verify use the person-aware definitions; their contracts, statuses, pointers and
--      field-name-only activity (parent_ocr.extracted · verified · corrected, person_role 'student') are unchanged.
--      Nothing here writes `students`, student_name_diversion_profiles (044) or student_generated_affidavits (042).
begin;

-- ---------------------------------------------------------------- A. Constraints: student is a person, its passport stays required
alter table public.dms_item_templates drop constraint if exists dms_item_templates_parent_identity_check;
alter table public.dms_item_templates add constraint dms_item_templates_parent_identity_check check (
  (parent_identity_role is null) = (parent_identity_doc is null)
  and (parent_identity_role is null or parent_identity_role in ('student','mother','father'))
  and (parent_identity_doc is null or parent_identity_doc in ('aadhaar','pan','passport')));
alter table public.student_dms_items drop constraint if exists student_dms_items_parent_identity_check;
alter table public.student_dms_items add constraint student_dms_items_parent_identity_check check (
  (parent_identity_role is null) = (parent_identity_doc is null)
  and (parent_identity_role is null or parent_identity_role in ('student','mother','father'))
  and (parent_identity_doc is null or parent_identity_doc in ('aadhaar','pan','passport')));

-- 049's rule ("a parent's passport is always optional") — the Student Passport is a required document.
alter table public.dms_item_templates drop constraint if exists dms_item_templates_parent_passport_optional;
alter table public.dms_item_templates add constraint dms_item_templates_parent_passport_optional
  check (parent_identity_doc is distinct from 'passport' or parent_identity_role = 'student' or is_optional);
alter table public.student_dms_items drop constraint if exists student_dms_items_parent_passport_optional;
alter table public.student_dms_items add constraint student_dms_items_parent_passport_optional
  check (parent_identity_doc is distinct from 'passport' or parent_identity_role = 'student' or is_optional);

alter table public.student_parent_doc_extractions drop constraint if exists student_parent_doc_extractions_role_check;
alter table public.student_parent_doc_extractions add constraint student_parent_doc_extractions_role_check
  check (person_role in ('student','mother','father'));

comment on column public.dms_item_templates.parent_identity_role is
  '049/050: student | mother | father — the person whose identity document this item holds (snapshotted onto student items).';
comment on column public.dms_item_templates.parent_identity_doc is
  '049/050: aadhaar | pan | passport — the identity document this item holds (read by identity OCR).';
comment on column public.student_dms_items.parent_identity_role is '049/050: snapshot of dms_item_templates.parent_identity_role.';
comment on column public.student_dms_items.parent_identity_doc is '049/050: snapshot of dms_item_templates.parent_identity_doc.';

-- ---------------------------------------------------------------- A. Student slots
create temporary table if not exists student_050(code text primary key, title text not null, doc text not null, position int not null) on commit drop;
insert into pg_temp.student_050 values
  ('STUDENT_PASSPORT','Student Passport','passport',1),
  ('AADHAAR_CARD','Aadhaar Card','aadhaar',6),
  ('PAN_CARD','PAN Card','pan',7)
on conflict do nothing;

-- Safety net only (031 / 032 seed all three): a step layout missing one gets it as an OPTIONAL template item.
insert into public.dms_item_templates(stage_template_id,parent_template_id,tab_category,title,is_folder,requires_upload,is_optional,
  condition_rule,sort_order,layout,code)
select f.stage_template_id,f.id,f.tab_category,s.title,false,true,true,'none',s.position,f.layout,s.code
  from public.dms_item_templates f cross join pg_temp.student_050 s
 where f.layout in ('georgia_v2','russia_v1') and f.code='DOCUMENT_COLLECTION' and f.is_folder
   and not exists(select from public.dms_item_templates t where t.layout=f.layout and t.code=s.code);

update public.dms_item_templates t set parent_identity_role='student', parent_identity_doc=s.doc
  from pg_temp.student_050 s
 where not t.is_folder
   and ((t.layout in ('georgia_v2','russia_v1') and t.code=s.code
         and exists(select from public.dms_item_templates f where f.id=t.parent_template_id and f.code='DOCUMENT_COLLECTION'))
     or (t.layout='legacy' and t.code is null and t.title=s.title
         and exists(select from public.dms_item_templates f join public.dms_stage_templates g on g.id=f.stage_template_id
                     where f.id=t.parent_template_id and f.is_folder and f.title='Document Collection' and g.stage_number=1)))
   and (t.parent_identity_role,t.parent_identity_doc) is distinct from ('student',s.doc);

do $$ declare missing text; begin
  select string_agg(l.layout||'/'||s.code,', ' order by l.layout,s.code) into missing
    from (values ('georgia_v2'),('russia_v1')) l(layout) cross join pg_temp.student_050 s
   where not exists(select from public.dms_item_templates t where t.layout=l.layout and t.code=s.code
                     and t.parent_identity_role='student' and t.parent_identity_doc=s.doc);
  if missing is not null then raise exception '050: student identity template not tagged: %', missing; end if;
end $$;

-- Existing students: tag in place. `touch` is disabled for this statement only (updated_at is read by 048); status,
-- is_optional, files and every other column are untouched.
alter table public.student_dms_items disable trigger touch;
update public.student_dms_items i set parent_identity_role=t.parent_identity_role, parent_identity_doc=t.parent_identity_doc
  from public.dms_item_templates t
 where t.id=i.template_item_id and t.parent_identity_role='student' and not i.is_folder
   and (i.parent_identity_role,i.parent_identity_doc) is distinct from (t.parent_identity_role,t.parent_identity_doc);
alter table public.student_dms_items enable trigger touch;
-- dms_provision (049) already snapshots both tag columns for new students.

-- ---------------------------------------------------------------- B. Person-aware field definitions (≡ src/lib/parent-ocr-model.ts)
/** Every field a person's document yields (p_expected_only: the ones a complete scan must contain). */
create or replace function public.fn_identity_ocr_keys(p_role text, p_doc text, p_expected_only boolean default false) returns text[]
language sql immutable set search_path='' as $$
  select case when p_role='student' and p_doc='passport' and not p_expected_only
    then public.fn_parent_ocr_keys(p_doc, false) || array['father_name_on_student_passport','mother_name_on_student_passport']
    else public.fn_parent_ocr_keys(p_doc, p_expected_only) end
$$;

/** 049's cleaning per document + the Student Passport's back-page parent names. Messages name the field, never the value. */
create or replace function public.fn_identity_ocr_clean(p_role text, p_doc text, p_fields jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  d jsonb := coalesce(p_fields,'{}'::jsonb);
  keys text[] := public.fn_identity_ocr_keys(p_role, p_doc);
  extra text[] := case when p_role='student' and p_doc='passport'
    then array['father_name_on_student_passport','mother_name_on_student_passport'] else '{}'::text[] end;
  bad text; out jsonb; k text;
begin
  if keys is null then perform public.fn_raise('VALIDATION_FAILED','Choose Aadhaar, PAN or Passport.'); end if;
  if jsonb_typeof(d)<>'object' then perform public.fn_raise('VALIDATION_FAILED','Details must be an object.'); end if;
  select key into bad from jsonb_each(d) where key <> all(keys) limit 1;
  if bad is not null then perform public.fn_raise('VALIDATION_FAILED','Unknown detail for this document: '||left(bad,40)||'.'); end if;
  select key into bad from jsonb_each(d) where jsonb_typeof(value) not in ('string','null') limit 1;
  if bad is not null then perform public.fn_raise('VALIDATION_FAILED','Detail '||bad||' must be text.'); end if;
  out := public.fn_parent_ocr_clean(p_doc, d - extra);
  foreach k in array extra loop
    out := out || jsonb_build_object(k, public.fn_clean_profile_text(d->>k,
      case k when 'father_name_on_student_passport' then 'Father''s Name as per Student''s Passport'
             else 'Mother''s Name as per Student''s Passport' end, 120));
  end loop;
  return out;
end $$;

-- ---------------------------------------------------------------- B. RPCs (049 bodies, person-aware)
create or replace function public.begin_parent_doc_extraction(p_student uuid, p_file uuid, p_person_role text, p_document_type text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare slot record; v_row public.student_parent_doc_extractions;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED','Sign in to read identity documents.'); end if;
  if coalesce(p_person_role,'') not in ('student','mother','father') then perform public.fn_raise('VALIDATION_FAILED','Choose Student, Mother or Father.'); end if;
  if coalesce(p_document_type,'') not in ('aadhaar','pan','passport') then perform public.fn_raise('VALIDATION_FAILED','Choose Aadhaar, PAN or Passport.'); end if;
  perform 1 from public.students where id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  select * into slot from public.fn_parent_doc_slot(p_file);
  if not found or slot.student_id<>p_student then perform public.fn_raise('NOT_FOUND','Identity document file not found for this student.'); end if;
  if (slot.person_role,slot.document_type) is distinct from (p_person_role,p_document_type) then
    perform public.fn_raise('PARENT_DOC_MISMATCH','This file is not the selected identity document.');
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

create or replace function public.record_parent_doc_extraction(p_extraction uuid, p_outcome text, p_fields jsonb default '{}'::jsonb,
  p_confidence jsonb default '{}'::jsonb, p_error_code text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_row public.student_parent_doc_extractions;
  v_clean jsonb; v_conf jsonb := '{}'::jsonb; v_in jsonb := coalesce(p_confidence,'{}'::jsonb);
  v_low text[] := '{}'; v_missing text[] := '{}'; v_read text[] := '{}';
  v_keys text[]; v_expected text[]; k text; c text; v_status text; v_error text;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED','Sign in to read identity documents.'); end if;
  if coalesce(p_outcome,'') not in ('extracted','failed') then perform public.fn_raise('VALIDATION_FAILED','Unknown scan outcome.'); end if;
  if jsonb_typeof(v_in)<>'object' then perform public.fn_raise('VALIDATION_FAILED','Confidence must be an object.'); end if;
  select * into v_row from public.student_parent_doc_extractions where id=p_extraction;
  if not found then perform public.fn_raise('NOT_FOUND','Identity document extraction not found.'); end if;
  perform 1 from public.students where id=v_row.student_id for update;
  select * into v_row from public.student_parent_doc_extractions where id=p_extraction for update;
  if v_row.status<>'pending' then perform public.fn_raise('INVALID_STATE','This scan result was already stored. Refresh and retry.'); end if;

  v_keys := public.fn_identity_ocr_keys(v_row.person_role, v_row.document_type);
  v_expected := public.fn_identity_ocr_keys(v_row.person_role, v_row.document_type, true);
  if p_outcome='failed' then
    v_error := coalesce(nullif(p_error_code,''),'OCR_FAILED');
    if v_error !~ '^[A-Z][A-Z0-9_]{1,39}$' then v_error := 'OCR_FAILED'; end if;
    v_clean := public.fn_identity_ocr_clean(v_row.person_role, v_row.document_type, '{}'::jsonb);
    foreach k in array v_keys loop v_conf := v_conf || jsonb_build_object(k,'missing'); end loop;
    v_missing := v_expected;
    v_status := 'failed';
  else
    v_clean := public.fn_identity_ocr_clean(v_row.person_role, v_row.document_type, p_fields);
    select key into k from jsonb_each(v_in) where key <> all(v_keys) limit 1;
    if k is not null then perform public.fn_raise('VALIDATION_FAILED','Unknown confidence field for this document.'); end if;
    foreach k in array v_keys loop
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

create or replace function public.verify_parent_doc_extraction(p_student uuid, p_extraction uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_row public.student_parent_doc_extractions; v_clean jsonb; v_base jsonb; k text; v_keys text[];
  v_corrected text[] := '{}'; v_present text[] := '{}'; v_retired uuid;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED','Sign in to verify identity documents.'); end if;
  perform 1 from public.students where id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Student not found.'); end if;
  select * into v_row from public.student_parent_doc_extractions where id=p_extraction and student_id=p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND','Identity document extraction not found.'); end if;
  if not v_row.is_latest then perform public.fn_raise('STALE_VERSION','A newer file was uploaded for this document. Review the latest one.'); end if;
  if v_row.status='pending' then perform public.fn_raise('INVALID_STATE','The document is still being read. Wait for the scan to finish.'); end if;

  v_keys := public.fn_identity_ocr_keys(v_row.person_role, v_row.document_type);
  v_clean := public.fn_identity_ocr_clean(v_row.person_role, v_row.document_type, p_fields);
  foreach k in array v_keys loop
    if v_clean->>k is not null then v_present := v_present || k; end if;
  end loop;
  if cardinality(v_present)=0 then perform public.fn_raise('VALIDATION_FAILED','Enter at least one detail from the document.'); end if;

  v_base := case when v_row.is_active_verified then v_row.verified_fields else v_row.extracted_fields end;
  foreach k in array v_keys loop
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

comment on table public.student_parent_doc_extractions is
  '049/050: OCR + staff-verified details of the identity documents (Student / Mother / Father × Aadhaar / PAN / Passport), one row '
  'per uploaded DMS file. is_latest = newest upload; is_active_verified = verified values in force (a new upload never overwrites '
  'them until verified). Written only by the 049/050 functions; never copied to students or the 044 saved details.';
comment on column public.student_parent_doc_extractions.extracted_fields is
  '049/050: values read from THIS document only (aadhaar: aadhaar_name, aadhaar_number, dob, address · pan: pan_name, pan_number · '
  'passport: passport_holder_name = the holder''s name on their OWN passport, passport_number, nationality, dob, passport_issue_date, '
  'passport_expiry_date, passport_authority, passport_address · Student Passport only: father_name_on_student_passport, '
  'mother_name_on_student_passport from the printed last page). Unreadable / low-confidence values are null.';

-- ---------------------------------------------------------------- C. Privileges
revoke all on function public.fn_identity_ocr_keys(text, text, boolean), public.fn_identity_ocr_clean(text, text, jsonb)
  from public, anon, authenticated;
revoke all on function public.begin_parent_doc_extraction(uuid, uuid, text, text),
  public.record_parent_doc_extraction(uuid, text, jsonb, jsonb, text),
  public.verify_parent_doc_extraction(uuid, uuid, jsonb) from public, anon;
grant execute on function public.begin_parent_doc_extraction(uuid, uuid, text, text),
  public.record_parent_doc_extraction(uuid, text, jsonb, jsonb, text),
  public.verify_parent_doc_extraction(uuid, uuid, jsonb) to authenticated;

commit;
