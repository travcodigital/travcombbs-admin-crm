-- 026: No RBAC. Any authenticated user (auth.uid() IS NOT NULL) has full access to every CRM feature.
-- Idempotent: only CREATE OR REPLACE. Every role/department gate in the live RPCs, RLS policies and storage
-- policies resolves through the four helpers below, so redefining them removes the gates everywhere
-- (including all RPCs that call is_staff()/can_manage_payments()/can_manage_visa()/can_delete_students()).
-- Unauthenticated (anon) requests remain blocked: auth.uid() is null for them.
begin;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
$$;

create or replace function public.can_manage_payments() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
$$;

create or replace function public.can_manage_visa() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
$$;

create or replace function public.can_delete_students() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
$$;

-- Permanent deletion: authentication only. Same atomic cascade, audit line and storage-path return as 025.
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
  delete from public.students where id=p_student_id;

  insert into public.activity_logs(student_id,actor_id,actor_role,action,entity_type,entity_id,details)
  values (null,auth.uid(),public.current_app_role(),'student.deleted','student',p_student_id,
    jsonb_build_object('student_code',v_student.student_code,
      'name',v_student.full_name,
      'university_id',v_student.university_id,'storage_objects',cardinality(v_paths)));
  return v_paths;
end $$;

revoke all on function public.can_delete_students(), public.delete_student_permanently(uuid) from public, anon;
grant execute on function public.can_delete_students(), public.delete_student_permanently(uuid) to authenticated;

commit;
