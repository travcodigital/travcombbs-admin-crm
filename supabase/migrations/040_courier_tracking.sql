-- 040 · Courier & Document Tracking (multi-carrier, Ship24 / 17TRACK / manual).
-- Idempotent and additive: no existing student / document table, row, file or activity line is changed.
--
--   A. student_courier_shipments — one row per parcel (many per student; re-dispatching a document is a NEW parcel,
--      older parcels and their timelines are never overwritten). Provider fields are written only from real courier
--      API data (status_source = 'api'); manual milestones set status_source = 'manual' and never touch them.
--   B. student_courier_shipment_documents — the 1..N documents inside a parcel, linked to the student's DMS item
--      (ON DELETE SET NULL, the name / category / stage are snapshotted) or ad-hoc (is_custom).
--   C. student_courier_events — scan timeline. UNIQUE (shipment_id, event_fingerprint) makes polls, webhooks and
--      retries idempotent; rows can never be updated (trigger) and only go away with the parcel / student (cascade).
--   D. Clients are SELECT-only (is_staff(); 026 = any signed-in user). Writes only through SECURITY DEFINER RPCs:
--        create_courier_shipment(p_student, p_shipment, p_documents)   – authenticated
--        begin_courier_refresh(p_shipment)                              – authenticated · 60 s cooldown, stamps the attempt
--        record_courier_sync(p_shipment, p_result)                      – authenticated · applies one provider result
--        add_manual_courier_update(p_shipment, p_status, …)             – authenticated · honest manual milestone
--        apply_courier_webhook(p_provider, p_external_id, p_number, p_result) – service_role ONLY (webhook route)
--   E. delete_student_permanently needs no change: shipments cascade from students, their documents / events cascade
--      from shipments, and document links are set null when the DMS items go first. No storage objects are owned here.
begin;

-- ---------------------------------------------------------------- A/B/C. Tables
create table if not exists public.student_courier_shipments (
  id                     uuid primary key default gen_random_uuid(),
  student_id             uuid not null references public.students(id) on delete cascade,
  courier_slug           text not null,
  courier_name           text not null,
  tracking_number        text not null,
  dispatch_date          date,
  origin                 text,
  destination            text,
  notes                  text,
  tracking_provider      text not null default 'manual',
  external_tracker_id    text,
  status_bucket          text not null default 'pending_sync',
  status_source          text not null default 'none',
  provider_status_text   text,
  provider_status_code   text,
  latest_location        text,
  latest_event_at        timestamptz,
  expected_delivery_date date,
  delivered_at           timestamptz,
  last_synced_at         timestamptz,
  last_sync_attempt_at   timestamptz,
  last_sync_error        text,
  consecutive_failures   integer not null default 0,
  polling_stopped        boolean not null default false,
  raw_provider_payload   jsonb,
  created_by             uuid references public.profiles(id) on delete set null,
  updated_by             uuid references public.profiles(id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create table if not exists public.student_courier_shipment_documents (
  id                  uuid primary key default gen_random_uuid(),
  shipment_id         uuid not null references public.student_courier_shipments(id) on delete cascade,
  student_dms_item_id uuid references public.student_dms_items(id) on delete set null,
  document_name       text not null,
  document_category   text,
  stage_name          text,
  is_custom           boolean not null default false,
  created_at          timestamptz not null default now()
);

create table if not exists public.student_courier_events (
  id                uuid primary key default gen_random_uuid(),
  shipment_id       uuid not null references public.student_courier_shipments(id) on delete cascade,
  event_fingerprint text not null,
  source            text not null,
  status_bucket     text,
  event_title       text not null,
  event_code        text,
  location          text,
  event_at          timestamptz,
  raw_event         jsonb,
  created_by        uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now()
);

do $$
begin
  if not exists (select from pg_constraint where conname = 'courier_shipments_slug_check') then
    alter table public.student_courier_shipments add constraint courier_shipments_slug_check check (courier_slug in
      ('bluedart', 'dtdc', 'delhivery', 'india_post', 'dhl', 'fedex', 'aramex', 'xpressbees', 'trackon', 'professional_courier', 'other'));
  end if;
  if not exists (select from pg_constraint where conname = 'courier_shipments_provider_check') then
    alter table public.student_courier_shipments add constraint courier_shipments_provider_check
      check (tracking_provider in ('ship24', '17track', 'manual'));
  end if;
  if not exists (select from pg_constraint where conname = 'courier_shipments_bucket_check') then
    alter table public.student_courier_shipments add constraint courier_shipments_bucket_check check (status_bucket in
      ('awaiting_pickup', 'in_transit', 'out_for_delivery', 'delivered', 'tracking_issue', 'pending_sync'));
  end if;
  if not exists (select from pg_constraint where conname = 'courier_shipments_source_check') then
    alter table public.student_courier_shipments add constraint courier_shipments_source_check
      check (status_source in ('api', 'manual', 'none'));
  end if;
  if not exists (select from pg_constraint where conname = 'courier_shipments_tracking_check') then
    alter table public.student_courier_shipments add constraint courier_shipments_tracking_check
      check (tracking_number = btrim(tracking_number) and length(tracking_number) between 3 and 60);
  end if;
  if not exists (select from pg_constraint where conname = 'courier_shipments_name_check') then
    alter table public.student_courier_shipments add constraint courier_shipments_name_check
      check (btrim(courier_name) <> '' and length(courier_name) <= 80);
  end if;
  if not exists (select from pg_constraint where conname = 'courier_documents_name_check') then
    alter table public.student_courier_shipment_documents add constraint courier_documents_name_check
      check (btrim(document_name) <> '' and length(document_name) <= 160);
  end if;
  if not exists (select from pg_constraint where conname = 'courier_events_source_check') then
    alter table public.student_courier_events add constraint courier_events_source_check check (source in ('api', 'manual'));
  end if;
  if not exists (select from pg_constraint where conname = 'courier_events_bucket_check') then
    alter table public.student_courier_events add constraint courier_events_bucket_check check (status_bucket is null or status_bucket in
      ('awaiting_pickup', 'in_transit', 'out_for_delivery', 'delivered', 'tracking_issue', 'pending_sync'));
  end if;
end $$;

create index if not exists courier_shipments_student_idx on public.student_courier_shipments (student_id, created_at desc);
create index if not exists courier_shipments_tracking_idx on public.student_courier_shipments (tracking_number);
create index if not exists courier_shipments_external_idx on public.student_courier_shipments (external_tracker_id) where external_tracker_id is not null;
create index if not exists courier_shipments_open_idx on public.student_courier_shipments (last_sync_attempt_at) where not polling_stopped;
-- One parcel per (student, courier, tracking number): a re-dispatch is a new consignment with a new number.
create unique index if not exists courier_shipments_student_tracking_key
  on public.student_courier_shipments (student_id, courier_slug, upper(tracking_number));
create index if not exists courier_documents_shipment_idx on public.student_courier_shipment_documents (shipment_id);
create index if not exists courier_documents_item_idx on public.student_courier_shipment_documents (student_dms_item_id) where student_dms_item_id is not null;
create unique index if not exists courier_events_fingerprint_key on public.student_courier_events (shipment_id, event_fingerprint);
create index if not exists courier_events_timeline_idx on public.student_courier_events (shipment_id, event_at desc nulls last);

drop trigger if exists touch on public.student_courier_shipments;
create trigger touch before update on public.student_courier_shipments for each row execute function public.fn_set_updated_at();

-- The scan timeline is append-only.
create or replace function public.fn_courier_event_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform public.fn_raise('IMMUTABLE', 'Courier scan events cannot be changed.');
  return null;
end $$;
drop trigger if exists trg_courier_event_immutable on public.student_courier_events;
create trigger trg_courier_event_immutable before update on public.student_courier_events
  for each row execute function public.fn_courier_event_immutable();

-- ---------------------------------------------------------------- D. RLS (SELECT-only for signed-in users)
alter table public.student_courier_shipments enable row level security;
alter table public.student_courier_shipment_documents enable row level security;
alter table public.student_courier_events enable row level security;
drop policy if exists courier_shipments_select on public.student_courier_shipments;
create policy courier_shipments_select on public.student_courier_shipments for select to authenticated using ((select public.is_staff()));
drop policy if exists courier_documents_select on public.student_courier_shipment_documents;
create policy courier_documents_select on public.student_courier_shipment_documents for select to authenticated using ((select public.is_staff()));
drop policy if exists courier_events_select on public.student_courier_events;
create policy courier_events_select on public.student_courier_events for select to authenticated using ((select public.is_staff()));
revoke all on public.student_courier_shipments, public.student_courier_shipment_documents, public.student_courier_events from anon;
revoke insert, update, delete, truncate on public.student_courier_shipments, public.student_courier_shipment_documents,
  public.student_courier_events from authenticated;
grant select on public.student_courier_shipments, public.student_courier_shipment_documents, public.student_courier_events to authenticated;

-- ---------------------------------------------------------------- D. Helpers (internal)
create or replace function public.fn_courier_buckets() returns text[]
language sql immutable set search_path = '' as $$
  select array['awaiting_pickup', 'in_transit', 'out_for_delivery', 'delivered', 'tracking_issue', 'pending_sync']
$$;

/** Trimmed, whitespace-collapsed text; '' → null; longer than p_max raises VALIDATION_FAILED with p_label. */
create or replace function public.fn_courier_text(p_value text, p_max integer, p_label text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := nullif(btrim(regexp_replace(coalesce(p_value, ''), '\s+', ' ', 'g')), '');
begin
  if v is not null and length(v) > p_max then
    perform public.fn_raise('VALIDATION_FAILED', p_label || ' can be at most ' || p_max || ' characters.');
  end if;
  return v;
end $$;

/** The parcel as the UI reads it: shipment (raw payload left out) + documents + timeline (newest first). */
create or replace function public.fn_courier_row(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select (to_jsonb(s) - 'raw_provider_payload')
    || jsonb_build_object(
      'documents', coalesce((select jsonb_agg(to_jsonb(d) order by d.created_at, d.document_name)
                               from public.student_courier_shipment_documents d where d.shipment_id = s.id), '[]'::jsonb),
      'events', coalesce((select jsonb_agg(to_jsonb(e) - 'raw_event' order by e.event_at desc nulls last, e.created_at desc)
                            from public.student_courier_events e where e.shipment_id = s.id), '[]'::jsonb))
  from public.student_courier_shipments s where s.id = p_id
$$;

/**
 * Applies one normalised provider result (built on the server by src/lib/courier/providers) to a parcel.
 *   ok:    { ok: true, provider, external_tracker_id, status_bucket, provider_status_text, provider_status_code,
 *            latest_location, latest_event_at, expected_delivery_date, delivered_at, events: [{fingerprint, status_bucket,
 *            title, code, location, event_at, raw}], raw }
 *   error: { ok: false, provider, error_code, error_message }
 * Events are deduplicated on (shipment_id, event_fingerprint). Provider fields only ever hold provider data: a value the
 * provider did not send keeps the previous API value (never invented). A newer manual milestone keeps its status until
 * the API reports something newer. Delivered stops polling. Errors never erase history or change the status.
 */
create or replace function public.fn_courier_apply(p_id uuid, p_result jsonb, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.student_courier_shipments;
  v_bucket text; v_api_bucket text; v_manual_at timestamptz; v_event_at timestamptz; v_inserted integer := 0;
  v_provider text := p_result ->> 'provider';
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
    -- A tracker id is kept once known (never re-registered); a parcel that moved provider takes the new provider's id.
    external_tracker_id    = case when v_provider is not null and v_provider is distinct from s.tracking_provider
                                   and nullif(p_result ->> 'external_tracker_id', '') is not null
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

revoke all on function public.fn_courier_buckets(), public.fn_courier_text(text, integer, text), public.fn_courier_row(uuid),
  public.fn_courier_apply(uuid, jsonb, uuid), public.fn_courier_event_immutable() from public, anon, authenticated;

-- ---------------------------------------------------------------- D. RPCs
/**
 * Creates one parcel with 1..20 documents (DMS-linked or custom). p_shipment: courier_slug, courier_name,
 * tracking_number, dispatch_date, origin, destination, notes, tracking_provider ('ship24' | '17track' | 'manual').
 * p_documents: [{ student_dms_item_id?, document_name?, document_category?, stage_name?, is_custom }]. A linked item
 * must belong to the student; its title / stage are snapshotted when the caller leaves them blank.
 */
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
  if v_slug not in ('bluedart', 'dtdc', 'delhivery', 'india_post', 'dhl', 'fedex', 'aramex', 'xpressbees', 'trackon', 'professional_courier', 'other') then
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

/**
 * Starts a manual refresh. Returns { proceed, reason, shipment }: proceed = false when tracking is complete (delivered,
 * no API credit is spent). Raises COOLDOWN when the last attempt was under 60 seconds ago. Stamps last_sync_attempt_at.
 */
create or replace function public.begin_courier_refresh(p_shipment uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s public.student_courier_shipments; v_wait integer;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to refresh tracking.'); end if;
  select * into s from public.student_courier_shipments where id = p_shipment for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Shipment not found.'); end if;
  if s.polling_stopped then
    return jsonb_build_object('proceed', false, 'reason', 'tracking_complete', 'shipment', public.fn_courier_row(s.id));
  end if;
  if s.last_sync_attempt_at is not null and s.last_sync_attempt_at > now() - interval '60 seconds' then
    v_wait := greatest(1, ceil(extract(epoch from (s.last_sync_attempt_at + interval '60 seconds' - now())))::integer);
    perform public.fn_raise('COOLDOWN', 'Tracking was just refreshed. Try again in ' || v_wait || ' s.');
  end if;
  update public.student_courier_shipments set last_sync_attempt_at = now() where id = s.id;
  return jsonb_build_object('proceed', true, 'reason', null, 'shipment', public.fn_courier_row(s.id));
end $$;

/** Applies a provider result fetched by the signed-in user's refresh / registration (see fn_courier_apply). */
create or replace function public.record_courier_sync(p_shipment uuid, p_result jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to refresh tracking.'); end if;
  return public.fn_courier_apply(p_shipment, p_result, auth.uid());
end $$;

/**
 * Staff-logged milestone (source 'manual'): for local couriers, or when no API key / quota is available. Sets the
 * status bucket and status_source = 'manual'; never writes the provider_* / delivered_at fields. Delivered stops polling.
 */
create or replace function public.add_manual_courier_update(p_shipment uuid, p_status text, p_title text,
  p_location text default null, p_event_at timestamptz default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s public.student_courier_shipments; v_title text; v_at timestamptz := coalesce(p_event_at, now()); v_note text;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to update tracking.'); end if;
  select * into s from public.student_courier_shipments where id = p_shipment for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Shipment not found.'); end if;
  if p_status is null or p_status not in ('awaiting_pickup', 'in_transit', 'out_for_delivery', 'delivered', 'tracking_issue') then
    perform public.fn_raise('VALIDATION_FAILED', 'Choose a status.');
  end if;
  if v_at > now() + interval '5 minutes' then perform public.fn_raise('VALIDATION_FAILED', 'The update time cannot be in the future.'); end if;
  v_title := public.fn_courier_text(p_title, 300, 'Update');
  if v_title is null then perform public.fn_raise('VALIDATION_FAILED', 'Describe the update.'); end if;
  v_note := public.fn_courier_text(p_note, 500, 'Note');

  insert into public.student_courier_events (shipment_id, event_fingerprint, source, status_bucket, event_title, event_code,
    location, event_at, raw_event, created_by)
  values (p_shipment, 'manual:' || gen_random_uuid(), 'manual', p_status, v_title, null,
    public.fn_courier_text(p_location, 200, 'Location'), v_at,
    case when v_note is null then null else jsonb_build_object('note', v_note) end, auth.uid());

  update public.student_courier_shipments set status_bucket = p_status, status_source = 'manual',
    polling_stopped = polling_stopped or p_status = 'delivered', updated_by = auth.uid()
   where id = p_shipment;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (s.student_id, auth.uid(), public.current_app_role(), 'courier.manual_update', 'student_courier_shipment', p_shipment,
          jsonb_build_object('courier', s.courier_name, 'tracking_number', s.tracking_number, 'from', s.status_bucket,
            'to', p_status, 'title', v_title, 'source', 'manual'));
  return public.fn_courier_row(p_shipment);
end $$;

/**
 * Webhook push (service_role only; the route verifies the provider signature first). Finds the parcels by provider +
 * external tracker id (Ship24 trackerId), falling back to the tracking number, and applies the result to each.
 * Returns the number of parcels updated (0 = unknown tracker, acknowledged without changes).
 */
create or replace function public.apply_courier_webhook(p_provider text, p_external_id text, p_tracking_number text, p_result jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_count integer := 0;
begin
  if p_provider not in ('ship24', '17track') then perform public.fn_raise('VALIDATION_FAILED', 'Unknown tracking provider.'); end if;
  for v_id in
    select id from public.student_courier_shipments
     where (nullif(p_external_id, '') is not null and external_tracker_id = p_external_id)
        or (nullif(p_tracking_number, '') is not null and upper(tracking_number) = upper(btrim(p_tracking_number))
            and tracking_provider in (p_provider, 'manual'))
     order by created_at
  loop
    perform public.fn_courier_apply(v_id, p_result || jsonb_build_object('provider', p_provider), null);
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

revoke all on function public.create_courier_shipment(uuid, jsonb, jsonb), public.begin_courier_refresh(uuid),
  public.record_courier_sync(uuid, jsonb), public.add_manual_courier_update(uuid, text, text, text, timestamptz, text),
  public.apply_courier_webhook(text, text, text, jsonb) from public, anon;
revoke all on function public.apply_courier_webhook(text, text, text, jsonb) from authenticated;
grant execute on function public.create_courier_shipment(uuid, jsonb, jsonb), public.begin_courier_refresh(uuid),
  public.record_courier_sync(uuid, jsonb), public.add_manual_courier_update(uuid, text, text, text, timestamptz, text) to authenticated;
grant execute on function public.apply_courier_webhook(text, text, text, jsonb) to service_role;

commit;
