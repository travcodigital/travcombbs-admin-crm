-- 035 · Remove (soft-archive) the current flight ticket / visa record.
-- Idempotent and additive: no table, row, storage object or activity line is deleted or rewritten.
--
--   archive_travel_document(p_student_id, p_doc_type) — "Delete" on the Travel & Flight / Visa cards.
--     The student's current row in student_flight_tickets / student_visa_records gets is_current = false (it stays as
--     history, exactly like a replaced upload under 033) and its file stays in storage. One activity line
--     ('travel.ticket_removed' / 'visa.document_removed') is written in the same transaction.
--     Calling it again when nothing is current changes nothing and logs nothing; it always answers
--     { archived: true, record_id: <uuid | null>, file: <name | null> } (record_id null = there was nothing to remove).
--   Any signed-in user may call it (026: no RBAC).
begin;

create or replace function public.archive_travel_document(p_student_id uuid, p_doc_type text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_table text := public.fn_travel_doc_table(p_doc_type);
  v_id uuid; v_file text;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to remove documents.'); end if;
  if v_table is null then perform public.fn_raise('VALIDATION_FAILED', 'Unknown document type.'); end if;
  -- Same lock as register_travel_document, so a removal and a new upload for this student never interleave.
  perform 1 from public.students where id = p_student_id for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Student not found.'); end if;

  execute format('update public.%I set is_current = false, updated_by = auth.uid(), updated_at = now()
                   where student_id = $1 and is_current returning id, file_name', v_table)
    into v_id, v_file using p_student_id;
  if v_id is null then return jsonb_build_object('archived', true, 'record_id', null, 'file', null); end if;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (p_student_id, auth.uid(), public.current_app_role(), public.fn_travel_doc_action(p_doc_type, 'removed'),
          public.fn_travel_doc_entity(p_doc_type), v_id, jsonb_build_object('file', v_file));
  return jsonb_build_object('archived', true, 'record_id', v_id, 'file', v_file);
end $$;

revoke all on function public.archive_travel_document(uuid, text) from public, anon;
grant execute on function public.archive_travel_document(uuid, text) to authenticated;

commit;
