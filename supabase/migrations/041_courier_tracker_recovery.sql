-- 041 · Courier tracking recovery (follows 040; forward-only).
--   Found live (05/12/2026): Ship24 auto-detection never matched a numeric Blue Dart AWB, so trackers registered without
--   a courierCode stayed "pending" with 0 events. The app now sends verified Ship24 courier codes and, on refresh,
--   re-creates such an empty, un-hinted tracker once (PATCHing the codes does not make Ship24 re-fetch).
--
--   A. Courier slug 'dhl_ecommerce' (DHL eCommerce) joins the catalog; fn_courier_slugs() is the one list
--      (constraint + create_courier_shipment).
--   B. route_origin / route_destination — the courier-reported route (first scan / delivery scan location, else the
--      provider's country codes). Provider data only; staff-entered origin / destination are never touched.
--   C. fn_courier_apply: a parcel with NO courier (api) scans adopts a new external_tracker_id from the same provider
--      (the re-created tracker). Once real scans exist the id is kept exactly as in 040. Stores B.
--   D. begin_courier_refresh: 15 s cooldown while the parcel is Pending Sync with no courier scan; 60 s otherwise.
begin;

-- ---------------------------------------------------------------- A. courier slugs
create or replace function public.fn_courier_slugs() returns text[]
language sql immutable set search_path = '' as $$
  select array['bluedart', 'dhl_ecommerce', 'dtdc', 'delhivery', 'india_post', 'dhl', 'fedex', 'aramex', 'xpressbees', 'trackon',
               'professional_courier', 'other']
$$;
revoke all on function public.fn_courier_slugs() from public, anon, authenticated;

alter table public.student_courier_shipments drop constraint if exists courier_shipments_slug_check;
alter table public.student_courier_shipments add constraint courier_shipments_slug_check check (courier_slug in
  ('bluedart', 'dhl_ecommerce', 'dtdc', 'delhivery', 'india_post', 'dhl', 'fedex', 'aramex', 'xpressbees', 'trackon', 'professional_courier', 'other'));

-- ---------------------------------------------------------------- B. courier-reported route
alter table public.student_courier_shipments add column if not exists route_origin text;
alter table public.student_courier_shipments add column if not exists route_destination text;

-- ---------------------------------------------------------------- C. apply (040 + tracker adoption + route)
create or replace function public.fn_courier_apply(p_id uuid, p_result jsonb, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.student_courier_shipments;
  v_bucket text; v_api_bucket text; v_manual_at timestamptz; v_event_at timestamptz; v_inserted integer := 0;
  v_provider text := p_result ->> 'provider';
  v_had_api_events boolean;
  e jsonb;
begin
  select * into s from public.student_courier_shipments where id = p_id for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Shipment not found.'); end if;
  if v_provider is not null and v_provider not in ('ship24', '17track') then
    perform public.fn_raise('VALIDATION_FAILED', 'Unknown tracking provider.');
  end if;

  if coalesce((p_result ->> 'ok')::boolean, false) is not true then
    update public.student_courier_shipments set
      last_sync_attempt_at = now(),
      last_sync_error = left(coalesce(nullif(p_result ->> 'error_message', ''), p_result ->> 'error_code', 'Sync failed.'), 300),
      consecutive_failures = consecutive_failures + 1,
      updated_by = coalesce(p_actor, updated_by)
     where id = p_id;
    return jsonb_build_object('ok', false, 'inserted_events', 0, 'shipment', public.fn_courier_row(p_id));
  end if;

  v_api_bucket := p_result ->> 'status_bucket';
  if v_api_bucket is not null and not (v_api_bucket = any(public.fn_courier_buckets())) then
    perform public.fn_raise('VALIDATION_FAILED', 'Unknown status bucket.');
  end if;

  v_had_api_events := exists (select from public.student_courier_events where shipment_id = p_id and source = 'api');

  for e in select * from jsonb_array_elements(coalesce(p_result -> 'events', '[]'::jsonb)) loop
    if nullif(e ->> 'fingerprint', '') is null or nullif(btrim(coalesce(e ->> 'title', '')), '') is null then continue; end if;
    insert into public.student_courier_events (shipment_id, event_fingerprint, source, status_bucket, event_title, event_code,
      location, event_at, raw_event)
    values (p_id, left(e ->> 'fingerprint', 200), 'api',
      case when (e ->> 'status_bucket') = any(public.fn_courier_buckets()) then e ->> 'status_bucket' end,
      left(btrim(e ->> 'title'), 500), left(nullif(e ->> 'code', ''), 80), left(nullif(e ->> 'location', ''), 200),
      nullif(e ->> 'event_at', '')::timestamptz, e -> 'raw')
    on conflict (shipment_id, event_fingerprint) do nothing;
    if found then v_inserted := v_inserted + 1; end if;
  end loop;

  v_event_at := coalesce(nullif(p_result ->> 'latest_event_at', '')::timestamptz, s.latest_event_at);
  select max(event_at) into v_manual_at from public.student_courier_events where shipment_id = p_id and source = 'manual';
  v_bucket := case
    when v_api_bucket is null or v_api_bucket = 'pending_sync' then
      case when s.status_source = 'none' then 'pending_sync' else s.status_bucket end
    when s.status_source = 'manual' and v_manual_at is not null and (v_event_at is null or v_manual_at > v_event_at)
         and v_api_bucket <> 'delivered' then s.status_bucket
    else v_api_bucket end;

  update public.student_courier_shipments set
    tracking_provider      = coalesce(v_provider, tracking_provider),
    -- A tracker id is kept once known; a parcel that moved provider takes the new provider's id, and (041) a parcel
    -- with no courier scans yet adopts a re-created tracker (one first registered without courier hints).
    external_tracker_id    = case when nullif(p_result ->> 'external_tracker_id', '') is not null
                                   and ((v_provider is not null and v_provider is distinct from s.tracking_provider) or not v_had_api_events)
                                  then p_result ->> 'external_tracker_id'
                                  else coalesce(external_tracker_id, nullif(p_result ->> 'external_tracker_id', '')) end,
    status_bucket          = v_bucket,
    -- 'api' only when the API's own status is the one now shown; otherwise the current source stays.
    status_source          = case when v_api_bucket is not null and v_api_bucket <> 'pending_sync' and v_bucket = v_api_bucket
                                  then 'api' else s.status_source end,
    provider_status_text   = coalesce(left(nullif(p_result ->> 'provider_status_text', ''), 300), provider_status_text),
    provider_status_code   = coalesce(left(nullif(p_result ->> 'provider_status_code', ''), 80), provider_status_code),
    latest_location        = coalesce(left(nullif(p_result ->> 'latest_location', ''), 200), latest_location),
    latest_event_at        = v_event_at,
    expected_delivery_date = coalesce(nullif(p_result ->> 'expected_delivery_date', '')::date, expected_delivery_date),
    delivered_at           = coalesce(delivered_at, nullif(p_result ->> 'delivered_at', '')::timestamptz),
    route_origin           = coalesce(left(nullif(btrim(p_result ->> 'route_origin'), ''), 120), route_origin),
    route_destination      = coalesce(left(nullif(btrim(p_result ->> 'route_destination'), ''), 120), route_destination),
    polling_stopped        = polling_stopped or v_bucket = 'delivered',
    last_synced_at         = now(),
    last_sync_attempt_at   = now(),
    last_sync_error        = null,
    consecutive_failures   = 0,
    raw_provider_payload   = coalesce(p_result -> 'raw', raw_provider_payload),
    updated_by             = coalesce(p_actor, updated_by)
   where id = p_id;

  if v_bucket is distinct from s.status_bucket then
    insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
    values (s.student_id, p_actor, case when p_actor is null then null else public.current_app_role() end,
            'courier.status_changed', 'student_courier_shipment', p_id,
            jsonb_build_object('courier', s.courier_name, 'tracking_number', s.tracking_number, 'from', s.status_bucket,
              'to', v_bucket, 'source', 'api', 'provider', v_provider));
  end if;
  return jsonb_build_object('ok', true, 'inserted_events', v_inserted, 'shipment', public.fn_courier_row(p_id));
end $$;

-- ---------------------------------------------------------------- A. create (040 with fn_courier_slugs())
create or replace function public.create_courier_shipment(p_student uuid, p_shipment jsonb, p_documents jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid; v_slug text; v_name text; v_number text; v_provider text; d jsonb; v_item public.student_dms_items;
  v_doc_name text; v_names text[] := '{}'; v_seen uuid[] := '{}'; v_item_id uuid;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to log a courier.'); end if;
  perform 1 from public.students where id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Student not found.'); end if;

  v_slug := lower(btrim(coalesce(p_shipment ->> 'courier_slug', '')));
  if not (v_slug = any(public.fn_courier_slugs())) then
    perform public.fn_raise('VALIDATION_FAILED', 'Choose a courier.');
  end if;
  v_name := public.fn_courier_text(p_shipment ->> 'courier_name', 80, 'Courier name');
  if v_name is null then perform public.fn_raise('VALIDATION_FAILED', 'Courier name is required.'); end if;
  v_number := upper(regexp_replace(coalesce(p_shipment ->> 'tracking_number', ''), '\s+', '', 'g'));
  if length(v_number) < 3 or length(v_number) > 60 or v_number !~ '^[A-Z0-9-]+$' then
    perform public.fn_raise('VALIDATION_FAILED', 'Enter a valid tracking / AWB number (3–60 letters, digits or hyphens).');
  end if;
  v_provider := coalesce(nullif(p_shipment ->> 'tracking_provider', ''), 'manual');
  if v_provider not in ('ship24', '17track', 'manual') then perform public.fn_raise('VALIDATION_FAILED', 'Unknown tracking provider.'); end if;
  if exists (select from public.student_courier_shipments where student_id = p_student and courier_slug = v_slug
               and upper(tracking_number) = v_number) then
    perform public.fn_raise('DUPLICATE_TRACKING', 'This tracking number is already logged for this student.');
  end if;
  if jsonb_typeof(p_documents) is distinct from 'array' or jsonb_array_length(p_documents) = 0 then
    perform public.fn_raise('VALIDATION_FAILED', 'Add at least one document to the parcel.');
  end if;
  if jsonb_array_length(p_documents) > 20 then perform public.fn_raise('VALIDATION_FAILED', 'A parcel can list at most 20 documents.'); end if;

  insert into public.student_courier_shipments (student_id, courier_slug, courier_name, tracking_number, dispatch_date, origin,
    destination, notes, tracking_provider, created_by, updated_by)
  values (p_student, v_slug, v_name, v_number, nullif(p_shipment ->> 'dispatch_date', '')::date,
    public.fn_courier_text(p_shipment ->> 'origin', 120, 'Origin'), public.fn_courier_text(p_shipment ->> 'destination', 120, 'Destination'),
    public.fn_courier_text(p_shipment ->> 'notes', 1000, 'Notes'), v_provider, auth.uid(), auth.uid())
  returning id into v_id;

  for d in select * from jsonb_array_elements(p_documents) loop
    v_item_id := nullif(d ->> 'student_dms_item_id', '')::uuid;
    if coalesce((d ->> 'is_custom')::boolean, false) or v_item_id is null then
      if v_item_id is not null then perform public.fn_raise('VALIDATION_FAILED', 'A custom document cannot be linked to a checklist item.'); end if;
      v_doc_name := public.fn_courier_text(d ->> 'document_name', 160, 'Document name');
      if v_doc_name is null then perform public.fn_raise('VALIDATION_FAILED', 'Name each custom document.'); end if;
      insert into public.student_courier_shipment_documents (shipment_id, student_dms_item_id, document_name, document_category, stage_name, is_custom)
      values (v_id, null, v_doc_name, coalesce(public.fn_courier_text(d ->> 'document_category', 60, 'Category'), 'custom'),
              public.fn_courier_text(d ->> 'stage_name', 120, 'Stage'), true);
    else
      if v_item_id = any(v_seen) then perform public.fn_raise('VALIDATION_FAILED', 'A document is listed twice in this parcel.'); end if;
      v_seen := v_seen || v_item_id;
      select * into v_item from public.student_dms_items where id = v_item_id and student_id = p_student;
      if v_item.id is null then perform public.fn_raise('VALIDATION_FAILED', 'That document does not belong to this student.'); end if;
      if v_item.is_folder then perform public.fn_raise('VALIDATION_FAILED', 'Choose a document, not a folder.'); end if;
      v_doc_name := coalesce(public.fn_courier_text(d ->> 'document_name', 160, 'Document name'), v_item.title);
      insert into public.student_courier_shipment_documents (shipment_id, student_dms_item_id, document_name, document_category, stage_name, is_custom)
      values (v_id, v_item.id, v_doc_name, public.fn_courier_text(d ->> 'document_category', 60, 'Category'),
              coalesce(public.fn_courier_text(d ->> 'stage_name', 120, 'Stage'), v_item.stage_short_name), false);
    end if;
    v_names := v_names || v_doc_name;
  end loop;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (p_student, auth.uid(), public.current_app_role(), 'courier.shipment_created', 'student_courier_shipment', v_id,
          jsonb_build_object('courier', v_name, 'tracking_number', v_number, 'documents', to_jsonb(v_names), 'provider', v_provider));
  return public.fn_courier_row(v_id);
end $$;

-- ---------------------------------------------------------------- D. refresh cooldown
create or replace function public.begin_courier_refresh(p_shipment uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s public.student_courier_shipments; v_wait integer; v_cooldown interval;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to refresh tracking.'); end if;
  select * into s from public.student_courier_shipments where id = p_shipment for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Shipment not found.'); end if;
  if s.polling_stopped then
    return jsonb_build_object('proceed', false, 'reason', 'tracking_complete', 'shipment', public.fn_courier_row(s.id));
  end if;
  -- 041: 15 s while the parcel still waits for its first courier scan (async trackers fill in quickly), else 60 s.
  v_cooldown := case when s.status_bucket = 'pending_sync'
                      and not exists (select from public.student_courier_events where shipment_id = s.id and source = 'api')
                     then interval '15 seconds' else interval '60 seconds' end;
  if s.last_sync_attempt_at is not null and s.last_sync_attempt_at > now() - v_cooldown then
    v_wait := greatest(1, ceil(extract(epoch from (s.last_sync_attempt_at + v_cooldown - now())))::integer);
    perform public.fn_raise('COOLDOWN', 'Tracking was just refreshed. Try again in ' || v_wait || ' s.');
  end if;
  update public.student_courier_shipments set last_sync_attempt_at = now() where id = s.id;
  return jsonb_build_object('proceed', true, 'reason', null, 'shipment', public.fn_courier_row(s.id));
end $$;

revoke all on function public.fn_courier_apply(uuid, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.create_courier_shipment(uuid, jsonb, jsonb), public.begin_courier_refresh(uuid) from public, anon;
grant execute on function public.create_courier_shipment(uuid, jsonb, jsonb), public.begin_courier_refresh(uuid) to authenticated;

commit;
