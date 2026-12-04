-- 036 · Visa start date (Valid From).
-- Idempotent and additive: existing visa records keep every value; start_date stays null until OCR / staff fill it.
--
--   A. student_visa_records.start_date (date, nullable) — distinct from issue_date (Date of Issue) and expiry_date.
--   B. fn_travel_doc_fields lists `start_date` for visas, so save_travel_document_ocr and update_travel_document (signatures
--      unchanged) accept it through fn_travel_doc_apply; a non-calendar date raises INVALID_FIELD there. Flight fields and
--      the 034 `segments` key are kept exactly as they were.
begin;

alter table public.student_visa_records add column if not exists start_date date;

create or replace function public.fn_travel_doc_fields(p_doc_type text) returns text[]
language sql immutable set search_path = '' as $$
  select case p_doc_type
    when 'flight_ticket' then array['passenger_name','airline','flight_number','pnr','ticket_number','departure_city',
      'departure_airport_code','departure_datetime','arrival_city','arrival_airport_code','arrival_datetime','terminal',
      'baggage_allowance','layover_summary','segments']
    when 'visa' then array['holder_name','visa_number','passport_number','destination_country','visa_type','entries',
      'issue_date','start_date','expiry_date','duration_of_stay','issuing_authority']
  end
$$;

revoke all on function public.fn_travel_doc_fields(text) from public, anon, authenticated;

commit;
