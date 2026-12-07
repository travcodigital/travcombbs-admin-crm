-- 051 · Student Marksheet OCR: the 049/050 identity pipeline (Stage 1 → Document Collection → Saved Person Details →
-- Affidavit Generator) extended to the Student's Class 12th Marksheet, which yields ONE value: the student's name exactly
-- as printed on the marksheet (marksheet_name → 044's "Name as per Marksheets" → Name Divergence `name_marksheet`).
-- Idempotent and data-preserving: no student, checklist item status / is_optional / updated_at, file, storage object,
-- payment, 048 timeline row, 047 visa readiness row, generated affidavit, saved person detail or extraction is changed.
--
--   A. Slot. The marksheet ALREADY exists under Stage 1 → Document Collection in every layout — nothing is added:
--        CLASS_12_MARKSHEET ('Class 12th Marksheet', special_kind 'marksheet') → student / marksheet (required, unchanged)
--      georgia_v2 / russia_v1 are matched by stable code under DOCUMENT_COLLECTION; legacy templates have no codes and are
--      matched by their frozen 009 title under the stage-1 'Document Collection' folder. Class 10th Marksheet and
--      CLASS_12_LEAVING_CERTIFICATE are NOT tagged (one marksheet slot per layout; the unique 049 slot index holds).
--      Existing student items are tagged in place with the `touch` trigger disabled, so updated_at (048's last-resort
--      completion time), status and step completion stay exactly as they were. A missing template item is a broken
--      workflow and fails the migration (never papered over with a second item). Apostille uploads on the same item are
--      file_kind 'apostille' and are never read (fn_parent_doc_slot reads originals only).
--   B. 'marksheet' becomes an identity document type for the STUDENT ONLY: the tag check constraints and
--      student_parent_doc_extractions refuse a Mother / Father marksheet. fn_identity_ocr_keys('student','marksheet') =
--      {marksheet_name} (also the expected set); any parent × marksheet → null (refused). fn_identity_ocr_clean cleans the
--      name (044 rules). begin_parent_doc_extraction accepts ('student','marksheet'); record / verify already use the
--      person-aware definitions (050), so their bodies, statuses, pointers, replacement protection and field-name-only
--      activity (parent_ocr.extracted · verified · corrected, document_type 'marksheet') are unchanged.
--   C. 044 already holds student_name_diversion_profiles.marksheet_name (nullable, ≤ 120, saved by
--      save_affidavit_person_profile) — the manual tier. Nothing here writes it, `students` or generated affidavits.
begin;

-- ---------------------------------------------------------------- B. Constraints: marksheet is a Student-only document
alter table public.dms_item_templates drop constraint if exists dms_item_templates_parent_identity_check;
alter table public.dms_item_templates add constraint dms_item_templates_parent_identity_check check (
  (parent_identity_role is null) = (parent_identity_doc is null)
  and (parent_identity_role is null or parent_identity_role in ('student','mother','father'))
  and (parent_identity_doc is null or parent_identity_doc in ('aadhaar','pan','passport','marksheet'))
  and (parent_identity_doc is distinct from 'marksheet' or parent_identity_role = 'student'));
alter table public.student_dms_items drop constraint if exists student_dms_items_parent_identity_check;
alter table public.student_dms_items add constraint student_dms_items_parent_identity_check check (
  (parent_identity_role is null) = (parent_identity_doc is null)
  and (parent_identity_role is null or parent_identity_role in ('student','mother','father'))
  and (parent_identity_doc is null or parent_identity_doc in ('aadhaar','pan','passport','marksheet'))
  and (parent_identity_doc is distinct from 'marksheet' or parent_identity_role = 'student'));

alter table public.student_parent_doc_extractions drop constraint if exists student_parent_doc_extractions_doc_check;
alter table public.student_parent_doc_extractions add constraint student_parent_doc_extractions_doc_check
  check (document_type in ('aadhaar','pan','passport','marksheet') and (document_type <> 'marksheet' or person_role = 'student'));

comment on column public.dms_item_templates.parent_identity_doc is
  '049/050/051: aadhaar | pan | passport | marksheet (Student only) — the identity document this item holds (read by identity OCR).';
comment on column public.student_dms_items.parent_identity_doc is '049/050/051: snapshot of dms_item_templates.parent_identity_doc.';

-- ---------------------------------------------------------------- A. The Student's Class 12th Marksheet slot
do $$ declare missing text; begin
  select string_agg(l.layout,', ' order by l.layout) into missing
    from (values ('georgia_v2'),('russia_v1')) l(layout)
   where not exists(select from public.dms_item_templates t join public.dms_item_templates f on f.id=t.parent_template_id
                     where t.layout=l.layout and t.code='CLASS_12_MARKSHEET' and not t.is_folder and f.code='DOCUMENT_COLLECTION');
  if missing is not null then raise exception '051: CLASS_12_MARKSHEET missing under DOCUMENT_COLLECTION in %', missing; end if;
end $$;

update public.dms_item_templates t set parent_identity_role='student', parent_identity_doc='marksheet'
 where not t.is_folder
   and ((t.layout in ('georgia_v2','russia_v1') and t.code='CLASS_12_MARKSHEET'
         and exists(select from public.dms_item_templates f where f.id=t.parent_template_id and f.code='DOCUMENT_COLLECTION'))
     or (t.layout='legacy' and t.code is null and t.title='Class 12th Marksheet'
         and exists(select from public.dms_item_templates f join public.dms_stage_templates g on g.id=f.stage_template_id
                     where f.id=t.parent_template_id and f.is_folder and f.title='Document Collection' and g.stage_number=1)))
   and (t.parent_identity_role,t.parent_identity_doc) is distinct from ('student','marksheet');

-- Existing students: tag in place. `touch` is disabled for this statement only (updated_at is read by 048); status,
-- is_optional, files and every other column are untouched. dms_provision (049) snapshots the tags for new students.
alter table public.student_dms_items disable trigger touch;
update public.student_dms_items i set parent_identity_role=t.parent_identity_role, parent_identity_doc=t.parent_identity_doc
  from public.dms_item_templates t
 where t.id=i.template_item_id and t.parent_identity_doc='marksheet' and not i.is_folder
   and (i.parent_identity_role,i.parent_identity_doc) is distinct from (t.parent_identity_role,t.parent_identity_doc);
alter table public.student_dms_items enable trigger touch;

-- ---------------------------------------------------------------- B. Field definitions (≡ src/lib/parent-ocr-model.ts identityDocFields)
/** Every field a person's document yields (p_expected_only: the ones a complete scan must contain); null = not read for that person. */
create or replace function public.fn_identity_ocr_keys(p_role text, p_doc text, p_expected_only boolean default false) returns text[]
language sql immutable set search_path='' as $$
  select case
    when p_doc='marksheet' then case when p_role='student' then array['marksheet_name'] end
    when p_role='student' and p_doc='passport' and not p_expected_only
      then public.fn_parent_ocr_keys(p_doc, false) || array['father_name_on_student_passport','mother_name_on_student_passport']
    else public.fn_parent_ocr_keys(p_doc, p_expected_only) end
$$;

/** 049's cleaning per document + the Student Passport's back-page parent names + the Student's marksheet name. Messages name the field, never the value. */
create or replace function public.fn_identity_ocr_clean(p_role text, p_doc text, p_fields jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  d jsonb := coalesce(p_fields,'{}'::jsonb);
  keys text[] := public.fn_identity_ocr_keys(p_role, p_doc);
  extra text[] := case when p_role='student' and p_doc='passport'
    then array['father_name_on_student_passport','mother_name_on_student_passport'] else '{}'::text[] end;
  bad text; out jsonb; k text;
begin
  if p_doc='marksheet' and p_role is distinct from 'student' then
    perform public.fn_raise('VALIDATION_FAILED','A marksheet is read for the Student only.');
  end if;
  if keys is null then perform public.fn_raise('VALIDATION_FAILED','Choose Aadhaar, PAN, Passport or Marksheet.'); end if;
  if jsonb_typeof(d)<>'object' then perform public.fn_raise('VALIDATION_FAILED','Details must be an object.'); end if;
  select key into bad from jsonb_each(d) where key <> all(keys) limit 1;
  if bad is not null then perform public.fn_raise('VALIDATION_FAILED','Unknown detail for this document: '||left(bad,40)||'.'); end if;
  select key into bad from jsonb_each(d) where jsonb_typeof(value) not in ('string','null') limit 1;
  if bad is not null then perform public.fn_raise('VALIDATION_FAILED','Detail '||bad||' must be text.'); end if;
  if p_doc='marksheet' then
    return jsonb_build_object('marksheet_name', public.fn_clean_profile_text(d->>'marksheet_name','Name as per Marksheet',120));
  end if;
  out := public.fn_parent_ocr_clean(p_doc, d - extra);
  foreach k in array extra loop
    out := out || jsonb_build_object(k, public.fn_clean_profile_text(d->>k,
      case k when 'father_name_on_student_passport' then 'Father''s Name as per Student''s Passport'
             else 'Mother''s Name as per Student''s Passport' end, 120));
  end loop;
  return out;
end $$;

-- ---------------------------------------------------------------- B. begin (050 body; accepts the Student's marksheet)
create or replace function public.begin_parent_doc_extraction(p_student uuid, p_file uuid, p_person_role text, p_document_type text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare slot record; v_row public.student_parent_doc_extractions;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED','Sign in to read identity documents.'); end if;
  if coalesce(p_person_role,'') not in ('student','mother','father') then perform public.fn_raise('VALIDATION_FAILED','Choose Student, Mother or Father.'); end if;
  if coalesce(p_document_type,'') not in ('aadhaar','pan','passport','marksheet') then perform public.fn_raise('VALIDATION_FAILED','Choose Aadhaar, PAN, Passport or Marksheet.'); end if;
  if p_document_type='marksheet' and p_person_role<>'student' then perform public.fn_raise('VALIDATION_FAILED','A marksheet is read for the Student only.'); end if;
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

comment on table public.student_parent_doc_extractions is
  '049/050/051: OCR + staff-verified details of the identity documents (Student / Mother / Father × Aadhaar / PAN / Passport, '
  '+ the Student''s Class 12th Marksheet), one row per uploaded DMS file. is_latest = newest upload; is_active_verified = verified '
  'values in force (a new upload never overwrites them until verified). Written only by the 049/050/051 functions; never copied to '
  'students or the 044 saved details.';
comment on column public.student_parent_doc_extractions.extracted_fields is
  '049/050/051: values read from THIS document only (aadhaar: aadhaar_name, aadhaar_number, dob, address · pan: pan_name, pan_number · '
  'passport: passport_holder_name = the holder''s name on their OWN passport, passport_number, nationality, dob, passport_issue_date, '
  'passport_expiry_date, passport_authority, passport_address · Student Passport only: father_name_on_student_passport, '
  'mother_name_on_student_passport from the printed last page · Student marksheet only: marksheet_name = the candidate''s name exactly '
  'as printed). Unreadable / low-confidence values are null.';

-- ---------------------------------------------------------------- Privileges (unchanged; restated after replace)
revoke all on function public.fn_identity_ocr_keys(text, text, boolean), public.fn_identity_ocr_clean(text, text, jsonb)
  from public, anon, authenticated;
revoke all on function public.begin_parent_doc_extraction(uuid, uuid, text, text) from public, anon;
grant execute on function public.begin_parent_doc_extraction(uuid, uuid, text, text) to authenticated;

commit;
