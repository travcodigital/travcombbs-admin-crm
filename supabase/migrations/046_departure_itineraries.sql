-- 046 · Departure itineraries (versioned, multi-leg) on top of the existing 033/034 flight-ticket OCR.
-- Idempotent and additive: no student, ticket, file, checklist item or activity row is rewritten or deleted.
--
--   A. student_flight_itineraries — one row per itinerary VERSION per student. The newest is `is_current` (partial unique
--      index); earlier versions stay as history. A version's content is immutable (trigger): only `is_current` flips,
--      and `document_id` can only fall to null when its ticket row goes away. Rows cascade with the student.
--      `document_id` → student_flight_tickets(id): the uploaded ticket the version was read from (the 033 OCR record,
--      file at student-documents/ocr/<student>/flight_ticket/…). Manual itineraries have none. No file is duplicated.
--      `legs` = ordered legs { leg_index, flight_number, carrier_code, origin_airport, destination_airport,
--      departure_date, departure_time, departure_tz, arrival_date, arrival_time, terminal }; times are the LOCAL airport
--      times printed on the ticket ('HH:MM', 24 h) and are never converted to another zone.
--      The first leg is denormalised (primary_flight_number, origin_airport, destination_airport, departure_date,
--      departure_time, departure_tz, terminal) and the last leg's destination is final_destination_airport.
--   B. Normalisation (fn_flight_itinerary_build): flight numbers upper-cased with spaces/hyphens removed and leading
--      zeros of the number dropped ('ai-0123' → 'AI123'); airports = 3-letter IATA; dates 'YYYY-MM-DD'; times 'HH:MM'
--      (24 h; '10:30 AM' = '10:30'). itinerary_signature = every leg in order, 'FLIGHT/ORIG-DEST/DATE/TIME' joined by
--      '|', and NULL whenever any leg lacks flight_number / origin / destination / departure date / departure time —
--      then ocr_status = 'needs_review' and missing_fields lists e.g. 'leg2.departure_time' (or 'legs' when none).
--      src/lib/departures-model.ts implements the identical signature (unit-tested; parity pinned in the DB tests).
--   C. OCR hook. save_travel_document_ocr / update_travel_document (033/034 bodies and signatures unchanged) sync the
--      itinerary in the same transaction; a trigger on student_flight_tickets covers a new upload (insert) and a
--      replaced / archived ticket (is_current → false). fn_sync_flight_itinerary: same ticket + same legs = no new
--      version; a placeholder version (no legs yet, never verified) of the same ticket is replaced by the scan;
--      otherwise a new version. update_travel_document only re-syncs when the ticket's legs actually changed (an
--      edit of baggage / PNR never discards a staff correction).
--   D. RPCs (any signed-in user, 026): save_flight_itinerary (manual save / replace → new version) and
--      update_flight_itinerary (staff correction / verification of the CURRENT version → new version,
--      extraction_source 'ocr_corrected' (manual stays 'manual'), verified_by / verified_at). Activity lines hold
--      version numbers and counts only.
--   E. Backfill from existing student_flight_tickets (every ticket in upload order; current ticket → current version).
begin;

-- ---------------------------------------------------------------- A. Table
create table if not exists public.student_flight_itineraries (
  id                        uuid primary key default gen_random_uuid(),
  student_id                uuid not null references public.students(id) on delete cascade,
  document_id               uuid references public.student_flight_tickets(id) on delete set null,
  version                   integer not null,
  is_current                boolean not null default true,
  legs                      jsonb not null default '[]'::jsonb,
  primary_flight_number     text,
  origin_airport            text,
  destination_airport       text,
  final_destination_airport text,
  departure_date            date,
  departure_time            text,
  departure_tz              text,
  terminal                  text,
  itinerary_signature       text,
  extraction_source         text not null,
  ocr_status                text not null,
  missing_fields            text[] not null default '{}',
  verified_by               uuid references public.profiles(id) on delete set null,
  verified_at               timestamptz,
  created_by                uuid references public.profiles(id) on delete set null,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);

do $$
begin
  if not exists (select from pg_constraint where conname = 'student_flight_itineraries_source_check') then
    alter table public.student_flight_itineraries add constraint student_flight_itineraries_source_check
      check (extraction_source in ('ocr', 'manual', 'ocr_corrected'));
  end if;
  if not exists (select from pg_constraint where conname = 'student_flight_itineraries_status_check') then
    alter table public.student_flight_itineraries add constraint student_flight_itineraries_status_check
      check (ocr_status in ('complete', 'needs_review'));
  end if;
  if not exists (select from pg_constraint where conname = 'student_flight_itineraries_signature_check') then
    -- A signature exists exactly when the itinerary is complete: incomplete records can never be grouped.
    alter table public.student_flight_itineraries add constraint student_flight_itineraries_signature_check
      check ((itinerary_signature is not null) = (ocr_status = 'complete') and (ocr_status = 'complete') = (cardinality(missing_fields) = 0));
  end if;
  if not exists (select from pg_constraint where conname = 'student_flight_itineraries_legs_check') then
    alter table public.student_flight_itineraries add constraint student_flight_itineraries_legs_check
      check (jsonb_typeof(legs) = 'array' and jsonb_array_length(legs) <= 8);
  end if;
  if not exists (select from pg_constraint where conname = 'student_flight_itineraries_version_check') then
    alter table public.student_flight_itineraries add constraint student_flight_itineraries_version_check check (version > 0);
  end if;
  if not exists (select from pg_constraint where conname = 'student_flight_itineraries_time_check') then
    alter table public.student_flight_itineraries add constraint student_flight_itineraries_time_check
      check (departure_time is null or departure_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  end if;
  if not exists (select from pg_constraint where conname = 'student_flight_itineraries_verified_check') then
    alter table public.student_flight_itineraries add constraint student_flight_itineraries_verified_check
      check (verified_by is null or verified_at is not null);
  end if;
end $$;

create unique index if not exists student_flight_itineraries_version_key on public.student_flight_itineraries (student_id, version);
create unique index if not exists student_flight_itineraries_current_key on public.student_flight_itineraries (student_id) where is_current;
create index if not exists student_flight_itineraries_signature_idx on public.student_flight_itineraries (itinerary_signature) where is_current;
create index if not exists student_flight_itineraries_departure_idx on public.student_flight_itineraries (departure_date, departure_time) where is_current;
create index if not exists student_flight_itineraries_document_idx on public.student_flight_itineraries (document_id);

comment on table public.student_flight_itineraries is '046: versioned multi-leg flight itineraries (current = is_current). Written only by the 046 functions.';
comment on column public.student_flight_itineraries.document_id is '046: the 033 flight-ticket OCR record (student_flight_tickets.id) this version was read from; null = manual.';
comment on column public.student_flight_itineraries.itinerary_signature is '046: every leg FLIGHT/ORIG-DEST/DATE/TIME joined by |; null unless every required field of every leg is present.';

-- A version never changes: only is_current / updated_at flip, and document_id may only fall to null (ticket removed).
create or replace function public.fn_flight_itinerary_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - array['is_current','updated_at','document_id']) is distinct from (to_jsonb(old) - array['is_current','updated_at','document_id'])
     or (new.document_id is distinct from old.document_id and new.document_id is not null) then
    perform public.fn_raise('IMMUTABLE', 'A flight itinerary version cannot be changed. Save a new version instead.');
  end if;
  return new;
end $$;
drop trigger if exists trg_flight_itinerary_immutable on public.student_flight_itineraries;
create trigger trg_flight_itinerary_immutable before update on public.student_flight_itineraries
  for each row execute function public.fn_flight_itinerary_immutable();
revoke all on function public.fn_flight_itinerary_immutable() from public, anon, authenticated;

alter table public.student_flight_itineraries enable row level security;
drop policy if exists student_flight_itineraries_select on public.student_flight_itineraries;
create policy student_flight_itineraries_select on public.student_flight_itineraries for select to authenticated
  using ((select public.is_staff()));
revoke all on public.student_flight_itineraries from anon;
revoke insert, update, delete, truncate on public.student_flight_itineraries from authenticated;
grant select on public.student_flight_itineraries to authenticated;

-- ---------------------------------------------------------------- B. Normalisation (mirrors src/lib/departures-model.ts)
/** 'ai-0123' / 'AI 123' → 'AI123'; 3-letter ICAO prefixes kept; anything else → null. */
create or replace function public.fn_flight_number_norm(p_value text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := upper(regexp_replace(coalesce(p_value, ''), '[[:space:]-]+', '', 'g')); m text[];
begin
  if v = '' then return null; end if;
  m := regexp_match(v, '^([A-Z]{2}|[A-Z][0-9]|[0-9][A-Z])0*([0-9]{1,4})([A-Z]?)$');
  if m is not null then return m[1] || m[2] || m[3]; end if;
  if v ~ '^[A-Z]{3}[0-9]{1,4}[A-Z]?$' then return v; end if;
  return null;
end $$;

/** Airline designator of a normalised flight number ('G9463' → 'G9', 'IGO123' → 'IGO'). */
create or replace function public.fn_flight_carrier(p_flight text) returns text
language sql immutable set search_path = '' as $$
  select coalesce((regexp_match(p_flight, '^([A-Z]{2}|[A-Z][0-9]|[0-9][A-Z])[0-9]'))[1], (regexp_match(p_flight, '^([A-Z]{3})[0-9]'))[1])
$$;

/** 3-letter IATA, upper-cased; anything else → null. */
create or replace function public.fn_airport_norm(p_value text) returns text
language sql immutable set search_path = '' as $$
  select case when upper(btrim(coalesce(p_value, ''))) ~ '^[A-Z]{3}$' then upper(btrim(p_value)) end
$$;

/** 'YYYY-MM-DD' / 'DD/MM/YYYY' / 'DD-MM-YYYY' / 'DD.MM.YYYY' → 'YYYY-MM-DD' (real calendar days only); else null. */
create or replace function public.fn_flight_date_norm(p_value text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := btrim(coalesce(p_value, '')); m text[]; y int; mo int; d int; dt date;
begin
  m := regexp_match(v, '^(\d{4})-(\d{2})-(\d{2})$');
  if m is not null then y := m[1]::int; mo := m[2]::int; d := m[3]::int;
  else
    m := regexp_match(v, '^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$');
    if m is null then return null; end if;
    y := m[3]::int; mo := m[2]::int; d := m[1]::int;
  end if;
  begin dt := make_date(y, mo, d); exception when others then return null; end;
  return to_char(dt, 'YYYY-MM-DD');
end $$;

/** '04:15' / '4.15' / '04:15:00' / '0415' / '10:30 AM' / '10 PM' → 'HH:MM' (24 h); else null. Never shifts the zone. */
create or replace function public.fn_flight_time_norm(p_value text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := upper(regexp_replace(btrim(coalesce(p_value, '')), '[[:space:]]+', ' ', 'g')); m text[]; h int; mi int;
begin
  if v = '' then return null; end if;
  m := regexp_match(v, '^(\d{1,2})(?:[:.](\d{2}))? ?([AP])\.? ?M\.?$');
  if m is not null then
    h := m[1]::int; mi := coalesce(m[2], '0')::int;
    if h < 1 or h > 12 or mi > 59 then return null; end if;
    h := case when m[3] = 'A' then h % 12 else h % 12 + 12 end;
  else
    m := regexp_match(v, '^(\d{1,2})[:.](\d{2})(?::\d{2})?$');
    if m is null then m := regexp_match(v, '^(\d{2})(\d{2})$'); end if;
    if m is null then return null; end if;
    h := m[1]::int; mi := m[2]::int;
    if h > 23 or mi > 59 then return null; end if;
  end if;
  return lpad(h::text, 2, '0') || ':' || lpad(mi::text, 2, '0');
end $$;

/** Text of a string / number member; anything else (or blank) is null. */
create or replace function public.fn_leg_text(p_leg jsonb, p_key text) returns text
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p_leg -> p_key) in ('string', 'number') then nullif(btrim(p_leg ->> p_key), '') end
$$;

/**
 * Raw legs → { legs, missing, signature }. Unknown keys dropped, blanks → null, empty legs dropped, legs re-indexed 1…n.
 * p_strict (staff input): a value that is present but unreadable raises INVALID_FIELD. Lenient (OCR sync): it counts as
 * missing, so the itinerary lands in review instead of failing the ticket save.
 */
create or replace function public.fn_flight_itinerary_build(p_legs jsonb, p_strict boolean) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_leg jsonb; v_n int := 0; v_out jsonb := '[]'::jsonb; v_missing text[] := '{}'; v_sig text[] := '{}';
  r_flight text; r_carrier text; r_orig text; r_dest text; r_ddate text; r_dtime text; r_tz text; r_adate text; r_atime text; r_term text;
  n_flight text; n_orig text; n_dest text; n_ddate text; n_dtime text; n_adate text; n_atime text; n_carrier text;
  f_name text;
begin
  if p_legs is null or jsonb_typeof(p_legs) = 'null' then p_legs := '[]'::jsonb; end if;
  if jsonb_typeof(p_legs) <> 'array' then perform public.fn_raise('INVALID_FIELD', 'Flight legs must be a list.'); end if;
  if jsonb_array_length(p_legs) > 8 then
    if p_strict then perform public.fn_raise('INVALID_FIELD', 'An itinerary can have at most 8 flight legs.'); end if;
    p_legs := (select jsonb_agg(e order by o) from jsonb_array_elements(p_legs) with ordinality x(e, o) where o <= 8);
  end if;

  for v_leg in select e from jsonb_array_elements(p_legs) e loop
    if jsonb_typeof(v_leg) <> 'object' then
      if p_strict then perform public.fn_raise('INVALID_FIELD', 'Each flight leg must be an object.'); end if;
      continue;
    end if;
    r_flight := public.fn_leg_text(v_leg, 'flight_number');
    r_carrier := public.fn_leg_text(v_leg, 'carrier_code');
    r_orig := public.fn_leg_text(v_leg, 'origin_airport');
    r_dest := public.fn_leg_text(v_leg, 'destination_airport');
    r_ddate := public.fn_leg_text(v_leg, 'departure_date');
    r_dtime := public.fn_leg_text(v_leg, 'departure_time');
    r_tz := public.fn_leg_text(v_leg, 'departure_tz');
    r_adate := public.fn_leg_text(v_leg, 'arrival_date');
    r_atime := public.fn_leg_text(v_leg, 'arrival_time');
    r_term := public.fn_leg_text(v_leg, 'terminal');
    if coalesce(r_flight, r_carrier, r_orig, r_dest, r_ddate, r_dtime, r_tz, r_adate, r_atime, r_term) is null then continue; end if;
    v_n := v_n + 1;

    n_flight := public.fn_flight_number_norm(r_flight);
    n_orig := public.fn_airport_norm(r_orig);
    n_dest := public.fn_airport_norm(r_dest);
    n_ddate := public.fn_flight_date_norm(r_ddate);
    n_dtime := public.fn_flight_time_norm(r_dtime);
    n_adate := public.fn_flight_date_norm(r_adate);
    n_atime := public.fn_flight_time_norm(r_atime);
    if p_strict then
      f_name := case
        when r_flight is not null and n_flight is null then 'flight number (e.g. AI 123)'
        when r_orig is not null and n_orig is null then 'origin airport (3-letter IATA code)'
        when r_dest is not null and n_dest is null then 'destination airport (3-letter IATA code)'
        when r_ddate is not null and n_ddate is null then 'departure date'
        when r_dtime is not null and n_dtime is null then 'departure time (HH:MM)'
        when r_adate is not null and n_adate is null then 'arrival date'
        when r_atime is not null and n_atime is null then 'arrival time (HH:MM)'
      end;
      if f_name is not null then perform public.fn_raise('INVALID_FIELD', format('Leg %s: check the %s.', v_n, f_name)); end if;
    end if;
    n_carrier := coalesce(case when upper(btrim(coalesce(r_carrier, ''))) ~ '^[A-Z0-9]{2,3}$' then upper(btrim(r_carrier)) end,
                          public.fn_flight_carrier(n_flight));

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'leg_index', v_n, 'flight_number', n_flight, 'carrier_code', n_carrier,
      'origin_airport', n_orig, 'destination_airport', n_dest,
      'departure_date', n_ddate, 'departure_time', n_dtime, 'departure_tz', left(r_tz, 64),
      'arrival_date', n_adate, 'arrival_time', n_atime, 'terminal', left(r_term, 30)));

    if n_flight is null then v_missing := v_missing || format('leg%s.flight_number', v_n); end if;
    if n_orig is null then v_missing := v_missing || format('leg%s.origin_airport', v_n); end if;
    if n_dest is null then v_missing := v_missing || format('leg%s.destination_airport', v_n); end if;
    if n_ddate is null then v_missing := v_missing || format('leg%s.departure_date', v_n); end if;
    if n_dtime is null then v_missing := v_missing || format('leg%s.departure_time', v_n); end if;
    v_sig := v_sig || format('%s/%s-%s/%s/%s', n_flight, n_orig, n_dest, n_ddate, n_dtime);
  end loop;

  if v_n = 0 then v_missing := array['legs']; end if;
  return jsonb_build_object('legs', v_out, 'missing', to_jsonb(v_missing),
    'signature', case when cardinality(v_missing) = 0 then array_to_string(v_sig, '|') end);
end $$;

/**
 * The ticket's legs in itinerary keys. 034 `segments` when present; else one leg from the 033 summary columns — unless
 * the summary describes a connection (joined numbers / 'N stop(s)') without its legs, which is ambiguous → no legs.
 */
create or replace function public.fn_flight_ticket_legs(t public.student_flight_tickets) returns jsonb
language sql stable set search_path = '' as $$
  select case
    when jsonb_array_length(coalesce(t.segments, '[]'::jsonb)) > 0 then
      (select coalesce(jsonb_agg(jsonb_build_object(
          'flight_number', s ->> 'flight_number',
          'origin_airport', s ->> 'departure_airport_code',
          'destination_airport', s ->> 'arrival_airport_code',
          'departure_date', left(s ->> 'departure_datetime', 10),
          'departure_time', nullif(substr(coalesce(s ->> 'departure_datetime', ''), 12, 5), ''),
          'arrival_date', left(s ->> 'arrival_datetime', 10),
          'arrival_time', nullif(substr(coalesce(s ->> 'arrival_datetime', ''), 12, 5), ''),
          'terminal', s ->> 'departure_terminal') order by o), '[]'::jsonb)
         from jsonb_array_elements(t.segments) with ordinality x(s, o))
    when coalesce(t.flight_number, '') like '%/%' or coalesce(t.layover_summary, '') ~* '^\s*[1-9][0-9]*\s*stops?\b' then '[]'::jsonb
    when coalesce(t.flight_number, t.departure_airport_code, t.arrival_airport_code, t.terminal) is null
         and t.departure_datetime is null then '[]'::jsonb
    else jsonb_build_array(jsonb_build_object(
      'flight_number', t.flight_number,
      'origin_airport', t.departure_airport_code,
      'destination_airport', t.arrival_airport_code,
      'departure_date', to_char(t.departure_datetime, 'YYYY-MM-DD'),
      'departure_time', to_char(t.departure_datetime, 'HH24:MI'),
      'arrival_date', to_char(t.arrival_datetime, 'YYYY-MM-DD'),
      'arrival_time', to_char(t.arrival_datetime, 'HH24:MI'),
      'terminal', t.terminal))
  end
$$;

/** Inserts the next version (built by fn_flight_itinerary_build) as current; the previous current version is kept. */
create or replace function public.fn_flight_itinerary_insert(p_student uuid, p_document uuid, p_built jsonb, p_source text,
  p_verified boolean, p_actor uuid, p_at timestamptz default now())
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_version int; v_legs jsonb := p_built -> 'legs'; v_first jsonb; v_last jsonb; v_complete boolean;
begin
  v_first := v_legs -> 0;
  v_last := v_legs -> (jsonb_array_length(v_legs) - 1);
  v_complete := p_built ->> 'signature' is not null;
  update public.student_flight_itineraries set is_current = false, updated_at = now() where student_id = p_student and is_current;
  select coalesce(max(version), 0) + 1 into v_version from public.student_flight_itineraries where student_id = p_student;
  insert into public.student_flight_itineraries (student_id, document_id, version, is_current, legs,
    primary_flight_number, origin_airport, destination_airport, final_destination_airport, departure_date, departure_time,
    departure_tz, terminal, itinerary_signature, extraction_source, ocr_status, missing_fields,
    verified_by, verified_at, created_by, created_at, updated_at)
  values (p_student, p_document, v_version, true, v_legs,
    v_first ->> 'flight_number', v_first ->> 'origin_airport', v_first ->> 'destination_airport', v_last ->> 'destination_airport',
    (v_first ->> 'departure_date')::date, v_first ->> 'departure_time', v_first ->> 'departure_tz', v_first ->> 'terminal',
    p_built ->> 'signature', p_source, case when v_complete then 'complete' else 'needs_review' end,
    array(select jsonb_array_elements_text(p_built -> 'missing')),
    case when p_verified then p_actor end, case when p_verified then p_at end, p_actor, p_at, p_at)
  returning id into v_id;
  return v_id;
end $$;

/**
 * Keeps the itinerary in step with one ticket (033 record). Not current → its current version stops being current.
 * Current → no-op when the current version already holds these legs for this ticket; a placeholder (no legs, never
 * verified) of the same ticket is replaced; otherwise a new version.
 */
create or replace function public.fn_sync_flight_itinerary(p_ticket uuid, p_source text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare t public.student_flight_tickets; v_cur public.student_flight_itineraries; v_built jsonb;
begin
  select * into t from public.student_flight_tickets where id = p_ticket;
  if not found then return null; end if;
  if not t.is_current then
    update public.student_flight_itineraries set is_current = false, updated_at = now() where document_id = t.id and is_current;
    return null;
  end if;
  v_built := public.fn_flight_itinerary_build(public.fn_flight_ticket_legs(t), false);
  select * into v_cur from public.student_flight_itineraries where student_id = t.student_id and is_current for update;
  if found and v_cur.document_id = t.id then
    if v_cur.legs = v_built -> 'legs' then return v_cur.id; end if;
    if jsonb_array_length(v_cur.legs) = 0 and v_cur.verified_at is null then
      delete from public.student_flight_itineraries where id = v_cur.id;
    end if;
  end if;
  return public.fn_flight_itinerary_insert(t.student_id, t.id, v_built, p_source, false, auth.uid());
end $$;

/** Insert of a current ticket (new upload) and is_current → false (replaced / archived) keep the itinerary in step. */
create or replace function public.fn_flight_ticket_itinerary_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.is_current then
    perform public.fn_sync_flight_itinerary(new.id, case new.ocr_status when 'manual' then 'manual' else 'ocr' end);
  elsif tg_op = 'UPDATE' and old.is_current and not new.is_current then
    perform public.fn_sync_flight_itinerary(new.id, 'ocr');
  end if;
  return null;
end $$;
drop trigger if exists trg_flight_ticket_itinerary on public.student_flight_tickets;
create trigger trg_flight_ticket_itinerary after insert or update of is_current on public.student_flight_tickets
  for each row execute function public.fn_flight_ticket_itinerary_trigger();

revoke all on function public.fn_flight_number_norm(text), public.fn_flight_carrier(text), public.fn_airport_norm(text), public.fn_leg_text(jsonb, text),
  public.fn_flight_date_norm(text), public.fn_flight_time_norm(text), public.fn_flight_itinerary_build(jsonb, boolean),
  public.fn_flight_ticket_legs(public.student_flight_tickets),
  public.fn_flight_itinerary_insert(uuid, uuid, jsonb, text, boolean, uuid, timestamptz),
  public.fn_sync_flight_itinerary(uuid, text), public.fn_flight_ticket_itinerary_trigger()
  from public, anon, authenticated;

-- ---------------------------------------------------------------- C. OCR hook (034 bodies + the itinerary sync)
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

  -- 046: the scan becomes the student's current itinerary version (same transaction).
  if p_doc_type = 'flight_ticket' then
    perform public.fn_sync_flight_itinerary(p_record, case when p_status = 'manual' then 'manual' else 'ocr' end);
  end if;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_student, auth.uid(), public.current_app_role(), public.fn_travel_doc_action(p_doc_type, 'scanned'),
          public.fn_travel_doc_entity(p_doc_type), p_record,
          jsonb_build_object('status', p_status, 'fields', cardinality(v_changed)));
  return public.fn_travel_doc_row(p_doc_type, p_record);
end $$;

create or replace function public.update_travel_document(p_doc_type text, p_record uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_table text := public.fn_travel_doc_table(p_doc_type);
  v_student uuid; v_changed text[]; v_legs_before jsonb; v_ticket public.student_flight_tickets;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to edit documents.'); end if;
  if v_table is null then perform public.fn_raise('VALIDATION_FAILED', 'Unknown document type.'); end if;
  if p_fields is not null and jsonb_typeof(p_fields) <> 'object' then perform public.fn_raise('VALIDATION_FAILED', 'Invalid fields.'); end if;
  execute format('select student_id from public.%I where id = $1 for update', v_table) into v_student using p_record;
  if v_student is null then perform public.fn_raise('NOT_FOUND', 'Document record not found.'); end if;
  if p_doc_type = 'flight_ticket' then
    select * into v_ticket from public.student_flight_tickets where id = p_record;
    v_legs_before := public.fn_flight_ticket_legs(v_ticket);
  end if;

  v_changed := public.fn_travel_doc_apply(p_doc_type, p_record, p_fields);
  if cardinality(v_changed) = 0 then return public.fn_travel_doc_row(p_doc_type, p_record); end if;
  -- Details typed in by staff on a pending / failed scan make it a manual record; an OCR read stays 'extracted'.
  execute format('update public.%I set ocr_status = case when ocr_status = ''extracted'' then ocr_status else ''manual'' end,
                  updated_by = auth.uid(), updated_at = now() where id = $1', v_table) using p_record;

  -- 046: a staff edit of the ticket's legs becomes a new itinerary version; other edits (PNR, baggage…) never do.
  if p_doc_type = 'flight_ticket' then
    select * into v_ticket from public.student_flight_tickets where id = p_record;
    if public.fn_flight_ticket_legs(v_ticket) is distinct from v_legs_before then
      perform public.fn_sync_flight_itinerary(p_record, case when v_ticket.ocr_status = 'extracted' then 'ocr_corrected' else 'manual' end);
    end if;
  end if;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_student, auth.uid(), public.current_app_role(), public.fn_travel_doc_action(p_doc_type, 'updated'),
          public.fn_travel_doc_entity(p_doc_type), p_record, jsonb_build_object('fields', to_jsonb(v_changed)));
  return public.fn_travel_doc_row(p_doc_type, p_record);
end $$;

revoke all on function public.save_travel_document_ocr(text,uuid,text,jsonb,jsonb,text), public.update_travel_document(text,uuid,jsonb) from public, anon;
grant execute on function public.save_travel_document_ocr(text,uuid,text,jsonb,jsonb,text), public.update_travel_document(text,uuid,jsonb) to authenticated;

-- ---------------------------------------------------------------- D. Staff RPCs
create or replace function public.fn_flight_itinerary_row(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(i) from public.student_flight_itineraries i where i.id = p_id
$$;
revoke all on function public.fn_flight_itinerary_row(uuid) from public, anon, authenticated;

/** Manual save / replace: a new current version (history kept). p_document, when given, must be this student's ticket. */
create or replace function public.save_flight_itinerary(p_student uuid, p_legs jsonb, p_source text default 'manual', p_document uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_built jsonb; v_id uuid; v_version int;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to save flight details.'); end if;
  if coalesce(p_source, '') not in ('manual', 'ocr_corrected') then perform public.fn_raise('VALIDATION_FAILED', 'Invalid itinerary source.'); end if;
  perform 1 from public.students where id = p_student for update;
  if not found then perform public.fn_raise('NOT_FOUND', 'Student not found.'); end if;
  if p_document is not null and not exists (select from public.student_flight_tickets where id = p_document and student_id = p_student) then
    perform public.fn_raise('VALIDATION_FAILED', 'That flight ticket does not belong to this student.');
  end if;
  v_built := public.fn_flight_itinerary_build(p_legs, true);
  v_id := public.fn_flight_itinerary_insert(p_student, p_document, v_built, p_source, false, auth.uid());
  select version into v_version from public.student_flight_itineraries where id = v_id;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (p_student, auth.uid(), public.current_app_role(), 'departure.itinerary_saved', 'student_flight_itinerary', v_id,
          jsonb_build_object('version', v_version, 'legs', jsonb_array_length(v_built -> 'legs'), 'complete', v_built ->> 'signature' is not null));
  return public.fn_flight_itinerary_row(v_id);
end $$;

/**
 * Staff correction / verification of the student's CURRENT itinerary → new version linked to the same ticket.
 * p_legs null = keep the legs (verify only). Verifying requires a complete itinerary.
 */
create or replace function public.update_flight_itinerary(p_itinerary uuid, p_legs jsonb default null, p_verify boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_cur public.student_flight_itineraries; v_built jsonb; v_id uuid; v_version int;
begin
  if auth.uid() is null then perform public.fn_raise('UNAUTHENTICATED', 'Sign in to correct flight details.'); end if;
  select * into v_cur from public.student_flight_itineraries where id = p_itinerary;
  if not found then perform public.fn_raise('NOT_FOUND', 'Flight itinerary not found.'); end if;
  perform 1 from public.students where id = v_cur.student_id for update;
  select * into v_cur from public.student_flight_itineraries where id = p_itinerary;
  if not v_cur.is_current then
    perform public.fn_raise('INVALID_STATE', 'A newer flight itinerary exists for this student. Refresh and review the latest version.');
  end if;
  v_built := public.fn_flight_itinerary_build(coalesce(p_legs, v_cur.legs), true);
  if coalesce(p_verify, false) and v_built ->> 'signature' is null then
    perform public.fn_raise('ITINERARY_INCOMPLETE', 'Complete the flight number, airports, departure date and time of every leg before verifying.');
  end if;
  v_id := public.fn_flight_itinerary_insert(v_cur.student_id, v_cur.document_id, v_built,
    case when v_cur.extraction_source = 'manual' then 'manual' else 'ocr_corrected' end, coalesce(p_verify, false), auth.uid());
  select version into v_version from public.student_flight_itineraries where id = v_id;

  insert into public.activity_logs (student_id, actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_cur.student_id, auth.uid(), public.current_app_role(), 'departure.itinerary_corrected', 'student_flight_itinerary', v_id,
          jsonb_build_object('version', v_version, 'from_version', v_cur.version, 'legs_changed', v_built -> 'legs' is distinct from v_cur.legs,
            'verified', coalesce(p_verify, false), 'complete', v_built ->> 'signature' is not null));
  return public.fn_flight_itinerary_row(v_id);
end $$;

revoke all on function public.save_flight_itinerary(uuid, jsonb, text, uuid), public.update_flight_itinerary(uuid, jsonb, boolean) from public, anon;
grant execute on function public.save_flight_itinerary(uuid, jsonb, text, uuid), public.update_flight_itinerary(uuid, jsonb, boolean) to authenticated;

-- ---------------------------------------------------------------- E. Backfill from the tickets already stored
do $$
declare t public.student_flight_tickets; v_id uuid;
begin
  for t in
    select k.* from public.student_flight_tickets k
     where not exists (select from public.student_flight_itineraries i where i.student_id = k.student_id)
     order by k.student_id, k.created_at, k.id
  loop
    v_id := public.fn_flight_itinerary_insert(t.student_id, t.id, public.fn_flight_itinerary_build(public.fn_flight_ticket_legs(t), false),
      case t.ocr_status when 'manual' then 'manual' else 'ocr' end, false, t.updated_by, t.updated_at);
    if not t.is_current then update public.student_flight_itineraries set is_current = false where id = v_id; end if;
  end loop;
end $$;

commit;
