-- 018 · Department boundaries for visa work. Idempotent; no data changes.
--   * Visa stages 04–06 (tasks, remarks, Name Diversion, uploads incl. apostilles) can be changed by
--     Super Admin, the Visa Department and the existing processing roles. Payment Department and
--     Accounts/Finance read them only.
--   * Payment boundaries are unchanged from 014–017: discounts, edits, deletes and the default rate
--     need can_manage_payments() (Super Admin, Accounts/Finance, Payment Department).
--   * Payment receipts/proofs (payment_id set) stay with Payments and are never visa-gated. Receipt-type
--     checklist items in visa stages (e.g. Visa Payment Receipt, Second Instalment Receipt) are also open
--     to payment managers, matching the UI's isPaymentDocument().
begin;

create or replace function public.can_manage_visa() returns boolean
language sql stable security definer set search_path='' as $$
  select exists (select from public.profiles where id=auth.uid() and is_active
    and role::text in ('super_admin','processing_manager','processing_executive','visa_department'))
$$;

create or replace function public.fn_is_payment_document(p_title text) returns boolean
language sql immutable set search_path='' as $$ select coalesce(p_title ~* '\m(receipt|payment proof)\M',false) $$;

drop function if exists public.fn_require_visa_access(int);
create or replace function public.fn_require_visa_access(p_stage int,p_title text default null) returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if p_stage between 4 and 6 and auth.uid() is not null and not public.can_manage_visa()
    and not (public.fn_is_payment_document(p_title) and public.can_manage_payments()) then
    perform public.fn_raise('FORBIDDEN','Visa stages (04–06) are managed by the Visa Department.');
  end if;
end $$;

-- 016 edit_admission_item + visa boundary.
create or replace function public.edit_admission_item(p_student uuid,p_item uuid,p_changes jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare item public.student_dms_items; v_to text; v_remarks text; v_status public.student_status; manual boolean;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  select status into v_status from public.students where id=p_student for update;
  select * into item from public.student_dms_items where id=p_item and student_id=p_student;
  if not found or item.is_archived then perform public.fn_raise('NOT_FOUND','Checklist item not found.'); end if;
  perform public.fn_require_visa_access(item.stage_number,item.title);
  if not exists(select from public.student_stage_progress where student_id=p_student and stage_number=item.stage_number and status<>'locked')
  then perform public.fn_raise('STAGE_LOCKED','Complete the previous stage before editing this checklist.'); end if;
  v_remarks := case when p_changes ? 'remarks' then p_changes->>'remarks' else item.remarks end;
  if p_changes ? 'status' then
    v_to := p_changes->>'status';
    manual := not item.requires_upload and not item.is_folder and item.special_kind is null and item.payment_category is null
      and not item.is_activation_payment and item.person is null and item.condition_rule='none';
    if v_status<>'active' then perform public.fn_raise('STUDENT_INACTIVE','Student is not active.'); end if;
    if manual then
      if v_to is null or v_to not in ('pending','in_progress','completed','not_applicable') then
        perform public.fn_raise('INVALID_STATE','Choose Pending, In Progress, Completed or Not Applicable.'); end if;
      if v_to='not_applicable' and length(coalesce(trim(v_remarks),''))<5 then
        perform public.fn_raise('NOTE_REQUIRED','Add a remark (min 5 characters) before marking Not Applicable.'); end if;
    elsif item.special_kind is distinct from 'student_passport'
      or v_to is null or v_to not in ('pending','in_progress')
      or item.status not in ('pending','in_progress')
      or exists(select from public.student_dms_files where dms_item_id=item.id and is_current)
    then perform public.fn_raise('INVALID_STATE',case when item.special_kind='test_schedule' then 'Use the Test Schedule control.'
      when item.payment_category is not null or item.is_activation_payment then 'Payments control this task.'
      else 'Uploads control document completion.' end); end if;
  end if;
  update public.student_dms_items set
    status=coalesce(v_to,status),
    assigned_to=case when p_changes ? 'assigned_to' then (p_changes->>'assigned_to')::uuid else assigned_to end,
    remarks=v_remarks
  where id=p_item;
  return p_item;
end $$;

-- 010 set_name_diversion_person + visa boundary (Name Diversion lives in Visa Application).
create or replace function public.set_name_diversion_person(p_student uuid,p_parent uuid,p_person text,p_selected boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare parent public.student_dms_items; child_id uuid;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  perform public.fn_require_visa_access(4);
  if p_person is null or p_person not in ('Child','Mother','Father') or p_selected is null then
    perform public.fn_raise('INVALID_STATE','Select Child, Mother or Father.');
  end if;
  perform 1 from public.students where id=p_student for update;
  select * into parent from public.student_dms_items
    where id=p_parent and student_id=p_student and special_kind='name_diversion' and not is_archived;
  if not found then perform public.fn_raise('NOT_FOUND','Name Diversion checklist item not found.'); end if;
  if not exists(select from public.student_stage_progress where student_id=p_student and stage_number=4 and status<>'locked')
    then perform public.fn_raise('STAGE_LOCKED','Unlock Visa Application first.'); end if;
  select id into child_id from public.student_dms_items where parent_item_id=p_parent and person=p_person;
  if p_selected and child_id is null then
    insert into public.student_dms_items(student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,
      title,is_folder,requires_upload,condition_rule,sort_order,is_optional,person)
    values(p_student,4,parent.stage_short_name,parent.stage_full_name,p_parent,parent.tab_category,
      parent.title||' – '||p_person,false,true,'none',array_position(array['Child','Mother','Father'],p_person),true,p_person)
    returning id into child_id;
  elsif not p_selected and child_id is not null then
    if exists(select from public.student_dms_files where dms_item_id=child_id)
      then perform public.fn_raise('INVALID_STATE','This person has uploaded files and cannot be removed.'); end if;
    delete from public.student_dms_items where id=child_id;
  end if;
  perform public.refresh_name_diversion(p_parent);
  return coalesce(child_id,p_parent);
end $$;

-- File registration: visa-stage originals and every apostille need visa access. Payment files are exempt.
create or replace function public.fn_dms_file_visa_guard() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.payment_id is null then
    perform public.fn_require_visa_access(case when new.file_kind='apostille' then 4
      else (select stage_number from public.student_dms_items where id=new.dms_item_id) end,
      case when new.file_kind='original' then (select title from public.student_dms_items where id=new.dms_item_id) end);
  end if;
  return new;
end $$;
drop trigger if exists trg_dms_file_visa_guard on public.student_dms_files;
create trigger trg_dms_file_visa_guard before insert on public.student_dms_files
  for each row execute function public.fn_dms_file_visa_guard();

-- 016 storage policy + visa boundary.
drop policy if exists dms_upload on storage.objects;
create policy dms_upload on storage.objects for insert to authenticated with check (
  bucket_id='student-documents' and exists (
    select from public.student_dms_items i
    cross join lateral (select public.dms_upload_kind(objects.name,i) as kind) upload
    where i.id=public.try_uuid(split_part(name,'/',5)) and upload.kind is not null
      and not i.is_folder and not i.is_archived and not i.is_activation_payment
      and i.special_kind is distinct from 'name_diversion' and i.special_kind is distinct from 'test_schedule'
      and i.status<>'not_applicable'
      and (
        (i.payment_category is not null and upload.kind='original' and exists (
          select from public.payment_transactions p
          where p.student_id=i.student_id and p.category=i.payment_category and p.status<>'rejected'))
        or (i.payment_category is null
          and (public.can_manage_visa() or (upload.kind='original' and (i.stage_number<4
            or (public.fn_is_payment_document(i.title) and public.can_manage_payments()))))
          and exists (
          select from public.student_stage_progress stage where stage.student_id=i.student_id and stage.status<>'locked'
            and stage.stage_number=case when upload.kind='apostille' then 4 else i.stage_number end)
          and (upload.kind='original' or exists (
            select from public.student_dms_files f where f.dms_item_id=i.id and f.file_kind='original' and f.is_current)))
      )
  )
);

revoke all on function public.fn_require_visa_access(int,text), public.fn_dms_file_visa_guard() from public, anon, authenticated;
revoke all on function public.can_manage_visa() from public, anon;
grant execute on function public.can_manage_visa(), public.fn_is_payment_document(text) to authenticated;

commit;
