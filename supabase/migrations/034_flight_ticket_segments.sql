-- 034 · Multi-leg / layover flight tickets.
-- Idempotent and additive: every 033 column keeps its meaning, no row is rewritten.
--
--   A. student_flight_tickets.segments jsonb (default '[]'): every flight leg in chronological order. The 033 columns stay
--      the journey summary — departure_* = first leg's departure, arrival_* = final leg's arrival, flight_number =
--      joined leg numbers, layover_summary = e.g. '1 stop · DXB (1h 25m)'. Existing tickets keep '[]' and render as before.
--      Leg keys: airline, flight_number, departure_city, departure_airport_code, departure_datetime, departure_terminal,
--      arrival_city, arrival_airport_code, arrival_datetime, arrival_terminal, flight_duration, layover_after.
--      Leg times are LOCAL airport times ('YYYY-MM-DDTHH:MI:SS', no zone), like the 033 columns.
--   B. fn_flight_segments_clean validates / normalises a leg list (≤ 8 legs, 3-letter IATA codes, real local datetimes,
--      unknown keys dropped, blanks → null, empty legs dropped). Bad input raises INVALID_FIELD.
--   C. save_travel_document_ocr / update_travel_document (signatures unchanged) accept `segments` inside p_fields.
--      A successful ('extracted') scan without `segments` stores '[]' so a re-scan never keeps stale legs;
--      update_travel_document leaves the legs untouched when `segments` is omitted (older callers edit other fields only).
begin;

-- ---------------------------------------------------------------- A. Column
alter table public.student_flight_tickets add column if not exists segments jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (select from pg_constraint where conname = 'student_flight_tickets_segments_array_check') then
    alter table public.student_flight_tickets add constraint student_flight_tickets_segments_array_check
      check (jsonb_typeof(segments) = 'array');
  end if;
end $$;

-- ---------------------------------------------------------------- B. Leg validation
create or replace function public.fn_flight_segments_clean(p_segments jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_keys constant text[] := array['airline','flight_number','departure_city','departure_airport_code','departure_datetime',
    'departure_terminal','arrival_city','arrival_airport_code','arrival_datetime','arrival_terminal','flight_duration','layover_after'];
  v_out jsonb := '[]'::jsonb; v_seg jsonb; v_clean jsonb; v_key text; v_val text; v_ts timestamp; v_n int := 0; v_total int;
begin
  if p_segments is null or jsonb_typeof(p_segments) = 'null' then return '[]'::jsonb; end if;
  if jsonb_typeof(p_segments) <> 'array' then perform public.fn_raise('INVALID_FIELD', 'Flight legs must be a list.'); end if;
  if jsonb_array_length(p_segments) > 8 then perform public.fn_raise('INVALID_FIELD', 'A ticket can have at most 8 flight legs.'); end if;

  for v_seg in select e.value from jsonb_array_elements(p_segments) e loop
    v_n := v_n + 1;
    if jsonb_typeof(v_seg) <> 'object' then perform public.fn_raise('INVALID_FIELD', format('Flight leg %s is not valid.', v_n)); end if;
    v_clean := '{}'::jsonb;
    foreach v_key in array v_keys loop
      v_val := case when jsonb_typeof(v_seg -> v_key) = 'string'
        then left(nullif(btrim(regexp_replace(v_seg ->> v_key, '\s+', ' ', 'g')), ''), 300) end;
      if v_val is not null and v_key in ('departure_airport_code', 'arrival_airport_code') then
        if v_val !~ '^[A-Za-z]{3}$' then
          perform public.fn_raise('INVALID_FIELD', format('Leg %s: airport codes must be 3-letter IATA codes.', v_n));
        end if;
        v_val := upper(v_val);
      elsif v_val is not null and v_key in ('departure_datetime', 'arrival_datetime') then
        v_ts := null;
        if v_val ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$' then
          begin v_ts := v_val::timestamp; exception when others then v_ts := null; end;
        end if;
        if v_ts is null then perform public.fn_raise('INVALID_FIELD', format('Leg %s: use a valid local date and time.', v_n)); end if;
        v_val := to_char(date_trunc('minute', v_ts), 'YYYY-MM-DD"T"HH24:MI:SS');
      elsif v_val is not null and v_key = 'flight_number' then
        v_val := upper(v_val);
      end if;
      v_clean := v_clean || jsonb_build_object(v_key, v_val);
    end loop;
    -- A leg with nothing in it (e.g. an untouched "add leg" row) is dropped rather than stored.
    if exists (select from jsonb_each(v_clean) c where jsonb_typeof(c.value) <> 'null') then
      v_out := v_out || jsonb_build_array(v_clean);
    end if;
  end loop;

  -- The final leg has no layover after it.
  v_total := jsonb_array_length(v_out);
  if v_total > 0 then v_out := jsonb_set(v_out, array[(v_total - 1)::text, 'layover_after'], 'null'::jsonb); end if;
  return v_out;
end $$;

-- ---------------------------------------------------------------- C. Field list + writer learn `segments`
create or replace function public.fn_travel_doc_fields(p_doc_type text) returns text[]
language sql immutable set search_path = '' as $$
  select case p_doc_type
    when 'flight_ticket' then array['passenger_name','airline','flight_number','pnr','ticket_number','departure_city',
      'departure_airport_code','departure_datetime','arrival_city','arrival_airport_code','arrival_datetime','terminal',
      'baggage_allowance','layover_summary','segments']
    when 'visa' then array['holder_name','visa_number','passport_number','destination_country','visa_type','entries',
      'issue_date','expiry_date','duration_of_stay','issuing_authority']
  end
$$;

/**
 * Writes the editable fields present in p_fields (unknown keys ignored; strings trimmed, '' → null; `segments` validated
 * by fn_flight_segments_clean, null → '[]') and returns the names of the fields whose value actually changed.
 * Bad dates / entries / legs raise INVALID_FIELD.
 */
create or replace function public.fn_travel_doc_apply(p_doc_type text, p_id uuid, p_fields jsonb) returns text[]
language plpgsql security definer set search_path = '' as $$
declare
  v_table text := public.fn_travel_doc_table(p_doc_type);
  v_clean jsonb; v_set text; v_before jsonb; v_after jsonb; v_changed text[];
begin
  select jsonb_object_agg(e.key, case
           when e.key = 'segments' then public.fn_flight_segments_clean(e.value)
           when jsonb_typeof(e.value) = 'string' then coalesce(to_jsonb(nullif(btrim(e.value #>> '{}'), '')), 'null'::jsonb)
           else e.value end)
    into v_clean
    from jsonb_each(coalesce(p_fields, '{}'::jsonb)) e
   where e.key = any(public.fn_travel_doc_fields(p_doc_type))
     and (e.key = 'segments' or jsonb_typeof(e.value) in ('string', 'null'));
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

revoke all on function public.fn_flight_segments_clean(jsonb), public.fn_travel_doc_fields(text),
  public.fn_travel_doc_apply(text,uuid,jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------- C. RPCs (same signatures as 033)
create or replace function public.save_travel_document_ocr(p_doc_type text, p_record uuid, p_status text, p_fields jsonb,
  p_raw jsonb default null, p_error text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_table text := public.fn_travel_doc_table(p_doc_type);
  v_student uuid; v_changed text[] := '{}'; v_fields jsonb := coalesce(p_fields, '{}'::jsonb);
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to scan documents.'); end if;
  if v_table is null then perform public.fn_raise('VALIDATION_FAILED', 'Unknown document type.'); end if;
  if p_status is null or p_status not in ('extracted', 'failed', 'manual') then
    perform public.fn_raise('VALIDATION_FAILED', 'Invalid OCR status.');
  end if;
  if jsonb_typeof(v_fields) <> 'object' then perform public.fn_raise('VALIDATION_FAILED', 'Invalid scan fields.'); end if;
  execute format('select student_id from public.%I where id = $1 for update', v_table) into v_student using p_record;
  if v_student is null then perform public.fn_raise('NOT_FOUND', 'Document record not found.'); end if;

  -- Only a successful read writes fields; a failed / unavailable scan leaves whatever staff entered untouched.
  -- A fresh flight read always states its legs ('[]' when the caller sent none) so a re-scan never keeps stale legs.
  if p_status = 'extracted' then
    if p_doc_type = 'flight_ticket' and not (v_fields ? 'segments') then v_fields := v_fields || '{"segments": []}'::jsonb; end if;
    v_changed := public.fn_travel_doc_apply(p_doc_type, p_record, v_fields);
  end if;
  execute format('update public.%I set ocr_status = $2, ocr_raw_json = coalesce($3, ocr_raw_json), ocr_error = $4,
                  updated_by = auth.uid(), updated_at = now() where id = $1', v_table)
    using p_record, p_status, p_raw, case when p_status = 'extracted' then null else left(nullif(btrim(coalesce(p_error, '')), ''), 500) end;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_student, auth.uid(), public.current_app_role(), public.fn_travel_doc_action(p_doc_type, 'scanned'),
          public.fn_travel_doc_entity(p_doc_type), p_record,
          jsonb_build_object('status', p_status, 'fields', cardinality(v_changed)));
  return public.fn_travel_doc_row(p_doc_type, p_record);
end $$;

-- update_travel_document: the 033 body plus a guard against a non-object p_fields. fn_travel_doc_apply (above) writes
-- `segments` when present and leaves the legs untouched when omitted.
create or replace function public.update_travel_document(p_doc_type text, p_record uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_table text := public.fn_travel_doc_table(p_doc_type);
  v_student uuid; v_changed text[];
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to edit documents.'); end if;
  if v_table is null then perform public.fn_raise('VALIDATION_FAILED', 'Unknown document type.'); end if;
  if p_fields is not null and jsonb_typeof(p_fields) <> 'object' then perform public.fn_raise('VALIDATION_FAILED', 'Invalid fields.'); end if;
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

revoke all on function public.save_travel_document_ocr(text,uuid,text,jsonb,jsonb,text), public.update_travel_document(text,uuid,jsonb) from public, anon;
grant execute on function public.save_travel_document_ocr(text,uuid,text,jsonb,jsonb,text), public.update_travel_document(text,uuid,jsonb) to authenticated;

commit;
