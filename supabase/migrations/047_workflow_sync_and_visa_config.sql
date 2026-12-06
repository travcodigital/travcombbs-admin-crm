-- 047 · Workflow sync + configuration-driven visa readiness.
-- Idempotent and data-preserving: no student, checklist item, file, storage object, payment, fee, version chain or
-- activity row is deleted. Existing checklist items keep their ids, statuses only ever move forward in the backfill,
-- and every file stays attached to a record of the same student.
--
--   A. Visa readiness is template configuration. dms_item_templates.required_for_visa_readiness (+ visa_readiness_order,
--      visa_readiness_label) says which documents a layout needs before visa submission. georgia_v2 = 9 (Student
--      Passport · 12th Leaving Certificate · EQE · Ministry Decree · Rector Decree · Invitation Letter · Insurance ·
--      Hostel · Bank Statement), russia_v1 = 3 (Admission Letter · Invitation Letter · HIV Report = HIV_TEST).
--      v_student_visa_requirements = the student's layout requirements minus the student's own university exceptions
--      (students.excluded_doc_codes, 025). A new country or exception needs only template rows, never Visa code.
--   B. Georgia Stage 01 order: Initial Payment → Document Collection → Application Submission → Test Schedule →
--      Demand Note. Template + every georgia_v2 student's root items get the new sort_order in place (step numbers
--      are derived from it by student_dms_steps); ids, statuses and files are untouched.
--   C. Georgia Stage 02 is "First Instalment". georgia_v2 gets its own dms_layout_stages rows (names + stage_kind,
--      like russia_v1), existing Georgia snapshots (students.dms_stages, item stage names) are renamed in place and
--      gain stage_kind, and the Stage 02 folder step (code PAYMENT_PROCESSING — codes are stable, never renamed) is
--      titled "First Instalment". Legacy (non-layout) students keep the global stage names.
--   D. One canonical record per document. Root cause of the Payments ↔ Stage 02 desync: Payments attached Payment
--      Proof / TT Copy to the category's receipt item (First Instalment Receipt) with a payment_file_role, while
--      Stage 02 checked two OTHER checklist items (PAYMENT_PROOF, TT_COPY_BANK_STATEMENT) that nothing in Payments
--      ever wrote to — so the same evidence lived in one place and was asked for in another.
--      Now a checklist item may be a document SLOT of a payment (payment_category + payment_file_role, configured on
--      the template and snapshotted) or of a Travel record (linked_travel_doc: flight_ticket | visa). The canonical
--      record is the student_dms_files row (with payment_id + payment_file_role, referenced by
--      payment_transactions.*_file_id) or the current student_flight_tickets / student_visa_records row; every
--      section reads that one record. v_student_document_links derives each slot's state from the real payments,
--      fee balance and current files; fn_sync_document_links writes it onto student_dms_items.status in the same
--      transaction as any payment / fee / file / travel change (deferred constraint triggers), so Stages, Payments,
--      Documents, Finance and Visa Management agree. register_dms_file routes a role to its own slot.
--      Backfill: payment-linked Payment Proof / TT Copy files sitting on the receipt item move (dms_item_id only —
--      storage path, version chain and payment link unchanged) to their dedicated slot when the student has exactly
--      one; unlinked files already on a slot are linked to the payment only when exactly one non-rejected payment of
--      that category exists and it has no current file of that role. Everything else stays as it is and is listed
--      in activity_logs ('dms.document_link_review') for staff to review — files are never merged or deleted.
--   E. Realtime: student_dms_items, student_dms_files, payment_transactions, student_fees, student_flight_tickets and
--      student_visa_records are in the supabase_realtime publication (RLS still applies to every subscriber).
begin;

-- ---------------------------------------------------------------- Columns
alter table public.dms_item_templates
  add column if not exists required_for_visa_readiness boolean not null default false,
  add column if not exists visa_readiness_order integer,
  add column if not exists visa_readiness_label text,
  add column if not exists payment_category text references public.payment_categories(key),
  add column if not exists payment_file_role text,
  add column if not exists linked_travel_doc text;
alter table public.student_dms_items
  add column if not exists payment_file_role text,
  add column if not exists linked_travel_doc text,
  add column if not exists payment_auto_na boolean not null default false;

do $$ begin
  if not exists(select from pg_constraint where conrelid='public.dms_item_templates'::regclass and conname='dms_item_templates_visa_readiness_check') then
    alter table public.dms_item_templates add constraint dms_item_templates_visa_readiness_check
      check (not required_for_visa_readiness or visa_readiness_order is not null);
  end if;
  if not exists(select from pg_constraint where conrelid='public.dms_item_templates'::regclass and conname='dms_item_templates_payment_file_role_check') then
    alter table public.dms_item_templates add constraint dms_item_templates_payment_file_role_check
      check (payment_file_role is null or (payment_category is not null and payment_file_role in ('receipt','swift_receipt','payment_proof','tt_copy')));
  end if;
  if not exists(select from pg_constraint where conrelid='public.dms_item_templates'::regclass and conname='dms_item_templates_linked_travel_doc_check') then
    alter table public.dms_item_templates add constraint dms_item_templates_linked_travel_doc_check
      check (linked_travel_doc is null or linked_travel_doc in ('flight_ticket','visa'));
  end if;
  if not exists(select from pg_constraint where conrelid='public.student_dms_items'::regclass and conname='student_dms_items_payment_file_role_check') then
    alter table public.student_dms_items add constraint student_dms_items_payment_file_role_check
      check (payment_file_role is null or (payment_category is not null and payment_file_role in ('receipt','swift_receipt','payment_proof','tt_copy')));
  end if;
  if not exists(select from pg_constraint where conrelid='public.student_dms_items'::regclass and conname='student_dms_items_linked_travel_doc_check') then
    alter table public.student_dms_items add constraint student_dms_items_linked_travel_doc_check
      check (linked_travel_doc is null or linked_travel_doc in ('flight_ticket','visa'));
  end if;
end $$;
create unique index if not exists dms_item_templates_visa_order_uq on public.dms_item_templates(layout,visa_readiness_order)
  where required_for_visa_readiness;
comment on column public.dms_item_templates.required_for_visa_readiness is '047: required before visa submission (Visa Management readiness X/N).';
comment on column public.dms_item_templates.payment_file_role is '047: this item is the slot for that payment file role of payment_category (receipt = the payment itself: settled + evidenced).';
comment on column public.dms_item_templates.linked_travel_doc is '047: satisfied by the current Travel record (flight_ticket | visa) as well as its own files.';
comment on column public.student_dms_items.payment_auto_na is '047: Not Applicable was set by the document sync (e.g. TT Copy for Link Transfer only); only these are reverted by it.';

-- ---------------------------------------------------------------- A. Visa readiness configuration
create temporary table if not exists visa_047(layout text, code text, ord integer, label text, primary key(layout,code)) on commit drop;
insert into pg_temp.visa_047 values
  ('georgia_v2','STUDENT_PASSPORT',1,'Student Passport'),
  ('georgia_v2','CLASS_12_LEAVING_CERTIFICATE',2,'12th Leaving Certificate'),
  ('georgia_v2','EQE_DOCUMENT',3,'EQE'),
  ('georgia_v2','MINISTRY_DECREE',4,'Ministry Decree'),
  ('georgia_v2','RECTOR',5,'Rector Decree'),
  ('georgia_v2','INVITATION_LETTER',6,'Invitation Letter'),
  ('georgia_v2','INSURANCE',7,'Insurance'),
  ('georgia_v2','HOSTEL',8,'Hostel'),
  ('georgia_v2','BANK_STATEMENT',9,'Bank Statement'),
  ('russia_v1','ADMISSION_LETTER',1,'Admission Letter'),
  ('russia_v1','INVITATION_LETTER',2,'Invitation Letter'),
  ('russia_v1','HIV_TEST',3,'HIV Report')
on conflict do nothing;
do $$ declare missing text; begin
  select string_agg(v.layout||'/'||v.code,', ') into missing from pg_temp.visa_047 v
   where not exists(select from public.dms_item_templates t where t.layout=v.layout and t.code=v.code);
  if missing is not null then raise exception '047: visa readiness template missing: %', missing; end if;
end $$;
update public.dms_item_templates t
   set required_for_visa_readiness=true, visa_readiness_order=v.ord, visa_readiness_label=v.label
  from pg_temp.visa_047 v
 where t.layout=v.layout and t.code=v.code
   and (t.required_for_visa_readiness,t.visa_readiness_order,t.visa_readiness_label) is distinct from (true,v.ord,v.label);

create or replace view public.v_student_visa_requirements with (security_invoker=true) as
select s.id as student_id, s.dms_layout as layout, t.id as template_item_id, t.code,
  coalesce(t.visa_readiness_label,t.title) as label, t.visa_readiness_order as readiness_order
from public.students s
join public.dms_item_templates t on t.layout=s.dms_layout and t.required_for_visa_readiness and t.is_active
where t.code is null or not (t.code=any(coalesce(s.excluded_doc_codes,'{}')));
comment on view public.v_student_visa_requirements is '047: documents a student needs before visa submission (layout configuration minus the student''s university exceptions).';

-- ---------------------------------------------------------------- B. Georgia Stage 01 order (Application Submission before Test Schedule)
update public.dms_item_templates t set sort_order=v.pos
  from (values ('APPLICATION_SUBMISSION',3),('TEST_SCHEDULE',4)) v(code,pos)
 where t.layout='georgia_v2' and t.code=v.code and t.parent_template_id is null and t.sort_order<>v.pos;
update public.student_dms_items i set sort_order=v.pos
  from (values ('APPLICATION_SUBMISSION',3),('TEST_SCHEDULE',4)) v(code,pos), public.students s
 where s.id=i.student_id and s.dms_layout='georgia_v2' and i.parent_item_id is null and i.step_code=v.code
   and i.stage_number=1 and i.sort_order<>v.pos;

-- ---------------------------------------------------------------- C. Georgia stage list (Stage 02 = First Instalment)
insert into public.dms_layout_stages(layout,stage_number,short_name,full_name,stage_kind)
select distinct on (g.stage_number) 'georgia_v2', g.stage_number,
  case when g.stage_number=2 then 'First Instalment' else g.short_name end,
  case when g.stage_number=2 then 'First Instalment' else g.full_name end,
  case when g.stage_number in (4,5) then 'visa' when g.stage_number=6 then 'departure' end
  from public.dms_stage_templates g
 where g.stage_number between 1 and 6
 order by g.stage_number, g.is_active desc, g.sort_order
on conflict (layout,stage_number) do nothing;
update public.dms_layout_stages set short_name='First Instalment', full_name='First Instalment'
 where layout='georgia_v2' and stage_number=2 and (short_name,full_name) is distinct from ('First Instalment','First Instalment');

-- Existing Georgia snapshots keep their own names (Stage 02 renamed) and gain the layout's stage_kind.
with next as (
  select s.id, (select jsonb_agg(jsonb_build_object('stage_number',x.stage_number,
      'short_name',case when x.stage_number=2 then l.short_name else x.short_name end,
      'full_name',case when x.stage_number=2 then l.full_name else x.full_name end,
      'stage_kind',l.stage_kind) order by x.stage_number)
    from jsonb_to_recordset(s.dms_stages) x(stage_number int,short_name text,full_name text)
    left join public.dms_layout_stages l on l.layout='georgia_v2' and l.stage_number=x.stage_number) as stages
  from public.students s where s.dms_layout='georgia_v2' and s.dms_stages is not null
)
update public.students s set dms_stages=n.stages from next n
 where s.id=n.id and n.stages is not null and s.dms_stages is distinct from n.stages;
update public.student_dms_items i set stage_short_name='First Instalment', stage_full_name='First Instalment'
  from public.students s
 where s.id=i.student_id and s.dms_layout='georgia_v2' and i.stage_number=2
   and (i.stage_short_name,i.stage_full_name) is distinct from ('First Instalment','First Instalment');
update public.dms_item_templates set title='First Instalment'
 where layout='georgia_v2' and code='PAYMENT_PROCESSING' and title<>'First Instalment';
update public.student_dms_items i set title='First Instalment'
  from public.students s
 where s.id=i.student_id and s.dms_layout='georgia_v2' and i.parent_item_id is null and i.step_code='PAYMENT_PROCESSING'
   and i.title<>'First Instalment';

-- ---------------------------------------------------------------- D1. Slot configuration (templates → existing student items)
update public.dms_item_templates t set payment_category=c.key
  from public.payment_categories c
 where t.payment_category is null and not t.is_folder and t.title=c.receipt_title;
update public.dms_item_templates t set payment_category=v.category, payment_file_role=v.role
  from (values ('FIRST_INSTALMENT_RECEIPT','first_instalment','receipt'),
               ('PAYMENT_PROOF','first_instalment','payment_proof'),
               ('TT_COPY_BANK_STATEMENT','first_instalment','tt_copy')) v(code,category,role)
 where t.layout='georgia_v2' and t.code=v.code
   and (t.payment_category,t.payment_file_role) is distinct from (v.category,v.role);
update public.dms_item_templates t set linked_travel_doc=v.doc
  from (values ('georgia_v2','FLIGHT_TICKET','flight_ticket'),('russia_v1','FLIGHT_TICKET','flight_ticket'),
               ('georgia_v2','VISA_RECEIVED','visa')) v(layout,code,doc)
 where t.layout=v.layout and t.code=v.code and t.linked_travel_doc is distinct from v.doc;

update public.student_dms_items i set payment_category=t.payment_category, payment_file_role=t.payment_file_role
  from public.dms_item_templates t
 where t.id=i.template_item_id and t.payment_file_role is not null and not i.is_folder
   and (i.payment_category,i.payment_file_role) is distinct from (t.payment_category,t.payment_file_role);
update public.student_dms_items i set linked_travel_doc=t.linked_travel_doc
  from public.dms_item_templates t
 where t.id=i.template_item_id and t.linked_travel_doc is not null and not i.is_folder
   and i.linked_travel_doc is distinct from t.linked_travel_doc;

-- ---------------------------------------------------------------- D2. Backfill: one canonical record per payment document
-- (a) Payment-linked files of a role that has its own slot move from the receipt item to that slot (whole version
--     chain of the same payment + role, so history stays together). Only when the student has exactly one slot.
create temporary table if not exists rehome_047(file_id uuid primary key, student_id uuid, from_item uuid, to_item uuid, role text) on commit drop;
insert into pg_temp.rehome_047(file_id,student_id,from_item,to_item,role)
select f.id, f.student_id, f.dms_item_id, slot.ids[1], f.payment_file_role
  from public.student_dms_files f
  join public.student_dms_items src on src.id=f.dms_item_id
  cross join lateral (select array_agg(s.id order by s.id) ids from public.student_dms_items s
     where s.student_id=f.student_id and s.id<>src.id and not s.is_archived and not s.is_folder
       and s.payment_category=src.payment_category and s.payment_file_role=f.payment_file_role) slot
 where f.payment_id is not null and f.payment_file_role is not null and f.payment_file_role<>'receipt'
   and src.payment_category is not null and coalesce(src.payment_file_role,'receipt')='receipt'
   and cardinality(slot.ids)=1
on conflict do nothing;
update public.student_dms_files f set dms_item_id=r.to_item from pg_temp.rehome_047 r where f.id=r.file_id and f.dms_item_id<>r.to_item;
insert into public.activity_logs(student_id,actor_id,actor_role,action,entity_type,entity_id,details)
select r.student_id,null,null,'dms.document_linked','student_dms_item',r.to_item,
  jsonb_build_object('reason','047_payment_document_slot','role',r.role,'from_item',r.from_item,'files',count(*))
  from pg_temp.rehome_047 r
 where not exists(select from public.activity_logs a where a.action='dms.document_linked' and a.entity_id=r.to_item
   and a.details->>'reason'='047_payment_document_slot' and a.details->>'from_item'=r.from_item::text)
 group by r.student_id,r.to_item,r.role,r.from_item;

-- (b) Unlinked files already on a dedicated slot are linked to the payment only when that is unambiguous.
do $$
declare f record; v_pay uuid[]; v_reason text;
begin
  perform set_config('travco.payment_reason','047: canonical payment document link',true);
  for f in
    select distinct on (x.dms_item_id) x.id, x.student_id, x.dms_item_id, i.payment_category, i.payment_file_role
      from public.student_dms_files x
      join public.student_dms_items i on i.id=x.dms_item_id
     where x.payment_id is null and x.is_current and x.file_kind='original'
       and i.payment_file_role is not null and i.payment_file_role<>'receipt' and not i.is_archived
     order by x.dms_item_id, x.uploaded_at desc, x.id
  loop
    select coalesce(array_agg(p.id),'{}') into v_pay from public.payment_transactions p
     where p.student_id=f.student_id and p.category=f.payment_category and p.status<>'rejected';
    v_reason := case when cardinality(v_pay)=0 then 'no_payment'
      when cardinality(v_pay)>1 then 'several_payments'
      when exists(select from public.student_dms_files c where c.payment_id=v_pay[1] and c.payment_file_role=f.payment_file_role and c.is_current)
        then 'payment_already_has_file' end;
    if v_reason is null then
      update public.student_dms_files set payment_id=v_pay[1], payment_file_role=f.payment_file_role where id=f.id;
      if f.payment_file_role='payment_proof' then update public.payment_transactions set payment_proof_file_id=f.id where id=v_pay[1];
      elsif f.payment_file_role='tt_copy' then update public.payment_transactions set tt_copy_file_id=f.id where id=v_pay[1];
      elsif f.payment_file_role='swift_receipt' then update public.payment_transactions set swift_receipt_file_id=f.id where id=v_pay[1];
      end if;
      insert into public.activity_logs(student_id,actor_id,actor_role,action,entity_type,entity_id,details)
      values (f.student_id,null,null,'dms.document_linked','student_dms_file',f.id,
        jsonb_build_object('reason','047_linked_to_payment','role',f.payment_file_role,'payment_id',v_pay[1]));
    elsif v_reason<>'no_payment' and not exists(select from public.activity_logs a where a.action='dms.document_link_review' and a.entity_id=f.id) then
      insert into public.activity_logs(student_id,actor_id,actor_role,action,entity_type,entity_id,details)
      values (f.student_id,null,null,'dms.document_link_review','student_dms_file',f.id,
        jsonb_build_object('reason',v_reason,'role',f.payment_file_role,'item_id',f.dms_item_id));
    end if;
  end loop;
  perform set_config('travco.payment_reason','',true);
end $$;

-- ---------------------------------------------------------------- D3. Derived slot state (one read model for every section)
-- state: uploaded · missing · awaiting_payment (no payment logged) · balance_due (receipt slot, fee not settled) ·
-- not_required (TT Copy when every payment of the category is a Link Transfer).
create or replace view public.v_student_document_links with (security_invoker=true) as
select i.student_id, i.id as item_id, i.parent_item_id, i.stage_number, i.title,
  case when i.payment_category is not null then 'payment' else 'travel' end as link_source,
  i.payment_category,
  case when i.payment_category is not null then coalesce(i.payment_file_role,'receipt') end as payment_file_role,
  i.linked_travel_doc,
  coalesce(pay.n,0) as payments, coalesce(pay.wsfx,0) as wsfx_payments, coalesce(pay.link,0) as link_payments,
  fee.currency::text as fee_currency, fee.remaining as fee_remaining, coalesce(fee.settled,false) as fee_settled,
  coalesce(docs.ids,'{}') as file_ids, tr.id as travel_record_id,
  case
    when i.payment_category is null then
      case when cardinality(coalesce(docs.ids,'{}'))>0 or tr.id is not null then 'uploaded' else 'missing' end
    when i.payment_file_role='receipt' then
      case when coalesce(pay.n,0)=0 and cardinality(coalesce(docs.ids,'{}'))=0 then 'awaiting_payment'
           when not coalesce(fee.settled,false) then 'balance_due'
           when cardinality(coalesce(docs.ids,'{}'))>0 then 'uploaded'
           else 'missing' end
    when cardinality(coalesce(docs.ids,'{}'))>0 then 'uploaded'
    when coalesce(pay.n,0)=0 then 'awaiting_payment'
    when i.payment_file_role='tt_copy' and pay.link=pay.n then 'not_required'
    else 'missing' end as state
from public.student_dms_items i
left join lateral (
  select count(*)::int as n, count(*) filter (where p.payment_channel='wsfx')::int as wsfx,
    count(*) filter (where p.payment_channel='link_payment')::int as link
  from public.payment_transactions p
  where p.student_id=i.student_id and p.category=i.payment_category and p.status<>'rejected'
) pay on i.payment_category is not null
left join lateral (
  select f.currency, greatest(f.amount-f.amount_paid,0) as remaining, (f.status in ('paid','waived') or f.amount_paid>=f.amount) as settled
  from public.student_fees f join public.payment_categories c on c.fee_code=f.code
  where f.student_id=i.student_id and c.key=i.payment_category and f.retired_at is null
  order by f.sequence limit 1
) fee on i.payment_category is not null
left join lateral (
  select array_agg(f.id order by f.uploaded_at,f.id) as ids
  from public.student_dms_files f
  left join public.payment_transactions p on p.id=f.payment_id
  where f.student_id=i.student_id and f.is_current and f.file_kind='original'
    and (f.payment_id is null or p.status<>'rejected')
    and (f.dms_item_id=i.id or (i.payment_category is not null and f.payment_id is not null and p.category=i.payment_category
      and (coalesce(i.payment_file_role,'receipt')='receipt' or f.payment_file_role=i.payment_file_role)))
) docs on true
left join lateral (
  select r.id from public.student_flight_tickets r where i.linked_travel_doc='flight_ticket' and r.student_id=i.student_id and r.is_current
  union all
  select v.id from public.student_visa_records v where i.linked_travel_doc='visa' and v.student_id=i.student_id and v.is_current
  limit 1
) tr on i.linked_travel_doc is not null
where not i.is_folder and not i.is_archived and not i.is_activation_payment
  and (i.payment_category is not null or i.linked_travel_doc is not null);
comment on view public.v_student_document_links is '047: checklist items satisfied by a payment record or a Travel record, with their derived state.';

-- Writes the derived state onto the checklist items. Never touches profile-driven or staff Not Applicable items.
-- p_promote_only (backfill): an item already completed is never reopened.
create or replace function public.fn_sync_document_links(p_student uuid, p_promote_only boolean default false) returns integer
language plpgsql security definer set search_path='' as $$
declare v_count integer;
begin
  if p_student is null or not exists(select from public.students where id=p_student) then return 0; end if;
  with target as (
    select l.item_id, i.status as old_status,
      case l.state when 'uploaded' then 'completed' when 'not_required' then 'not_applicable'
        else case when i.status in ('pending','in_progress') then i.status else 'pending' end end as next_status
    from public.v_student_document_links l join public.student_dms_items i on i.id=l.item_id
    where l.student_id=p_student and i.condition_rule='none' and (i.status<>'not_applicable' or i.payment_auto_na)
  )
  update public.student_dms_items i set status=t.next_status, payment_auto_na=(t.next_status='not_applicable')
    from target t
   where i.id=t.item_id and (i.status,i.payment_auto_na) is distinct from (t.next_status,t.next_status='not_applicable')
     and not (p_promote_only and t.old_status='completed');
  get diagnostics v_count = row_count;
  return v_count;
end $$;

create or replace function public.fn_document_links_trigger() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='DELETE' then perform public.fn_sync_document_links(old.student_id);
  else
    perform public.fn_sync_document_links(new.student_id);
    if tg_op='UPDATE' and old.student_id is distinct from new.student_id then perform public.fn_sync_document_links(old.student_id); end if;
  end if;
  return null;
end $$;

-- Deferred to the end of the transaction: the state is final (RPCs that touch several rows sync once per row at
-- commit, still in the same transaction) and a permanently deleted student is skipped.
drop trigger if exists trg_payment_file_completes_task on public.student_dms_files;
drop trigger if exists trg_document_links_payments on public.payment_transactions;
create constraint trigger trg_document_links_payments after insert or update or delete on public.payment_transactions
  deferrable initially deferred for each row execute function public.fn_document_links_trigger();
drop trigger if exists trg_document_links_fees on public.student_fees;
create constraint trigger trg_document_links_fees after insert or update or delete on public.student_fees
  deferrable initially deferred for each row execute function public.fn_document_links_trigger();
drop trigger if exists trg_document_links_files on public.student_dms_files;
create constraint trigger trg_document_links_files after insert or update on public.student_dms_files
  deferrable initially deferred for each row execute function public.fn_document_links_trigger();
drop trigger if exists trg_document_links_tickets on public.student_flight_tickets;
create constraint trigger trg_document_links_tickets after insert or update on public.student_flight_tickets
  deferrable initially deferred for each row execute function public.fn_document_links_trigger();
drop trigger if exists trg_document_links_visas on public.student_visa_records;
create constraint trigger trg_document_links_visas after insert or update on public.student_visa_records
  deferrable initially deferred for each row execute function public.fn_document_links_trigger();

-- ---------------------------------------------------------------- D4. Item guard (021) + linked completion
create or replace function public.dms_item_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.assigned_to is distinct from old.assigned_to and new.assigned_to is not null
    and not exists(select from public.profiles where id=new.assigned_to and is_active)
  then perform public.fn_raise('INACTIVE_ASSIGNEE','Select an active staff member.'); end if;
  if new.status is distinct from old.status then
    if new.is_folder then perform public.fn_raise('INVALID_STATE','Folder progress is calculated from its documents.'); end if;
    if new.is_activation_payment then
      if new.status <> (case when exists(select from public.students where id=new.student_id and gate0_cleared_at is not null) then 'completed' else 'pending' end) then perform public.fn_raise('PAYMENT_REQUIRED','The verified Admission Fee controls this task.'); end if;
    else
      -- 047: a payment / Travel slot is complete when its canonical record is (the file may live on the payment).
      if new.status='completed' and new.requires_upload and not old.completed_before_exclusion and not exists(
        select from public.student_dms_files where dms_item_id=new.id and is_current
      ) and not exists(select from public.v_student_document_links l where l.item_id=new.id and l.state='uploaded')
      then perform public.fn_raise('FILE_REQUIRED','Upload a file before completing this item.'); end if;
      if new.condition_rule<>'none' and
        (new.status='not_applicable') is distinct from (
          select public.dms_condition_excluded(new.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override,s.neet_qualification)
          from public.students s where s.id=new.student_id
        )
      then perform public.fn_raise('NOT_APPLICABLE','This document’s applicability follows the student profile.'); end if;
      if new.status='not_applicable' and not new.is_optional and new.stage_number=1 and exists(
        select from public.student_dms_items folder where folder.id=new.parent_item_id and folder.title='Document Collection'
      ) then perform public.fn_raise('REQUIRED_DOCUMENT','This registration document is required.'); end if;
    end if;
    perform public.fn_log_activity(new.student_id,'dms.status_updated','student_dms_item',new.id,
      jsonb_build_object('title',new.title,'from',old.status,'to',new.status));
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- D5. Uploads: one slot per payment file role (016 + 047)
create or replace function public.register_dms_file(p_item uuid,p_path text,p_name text,p_mime text,p_size bigint,
  p_replace uuid default null,p_payment uuid default null,p_role text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare item public.student_dms_items; previous public.student_dms_files; file_id uuid:=gen_random_uuid();
  kind text; v_payment uuid:=p_payment; v_role text; v_slot text;
begin
  if not public.is_staff() then perform public.fn_raise('FORBIDDEN','Active staff account required.'); end if;
  perform 1 from public.students where id=(select student_id from public.student_dms_items where id=p_item) for update;
  select * into item from public.student_dms_items where id=p_item for update;
  if not found then perform public.fn_raise('NOT_FOUND','Checklist item not found.'); end if;
  if item.special_kind='test_schedule' then perform public.fn_raise('UPLOAD_NOT_ALLOWED','Test Schedule is a status task without uploads.'); end if;
  kind := public.dms_upload_kind(p_path,item);
  if item.is_folder or item.is_archived or item.is_activation_payment or item.special_kind='name_diversion'
    or item.status='not_applicable' or kind is null
    or not exists(select from storage.objects where bucket_id='student-documents' and name=p_path)
    then perform public.fn_raise('FILE_REQUIRED','Upload a file for this document first.'); end if;

  if item.payment_category is not null then
    if kind<>'original' then perform public.fn_raise('FILE_REQUIRED','Receipts are uploaded as original files.'); end if;
    if not exists(select from public.payment_transactions where student_id=item.student_id
      and category=item.payment_category and status<>'rejected')
      then perform public.fn_raise('PAYMENT_REQUIRED','Log payment first to upload receipt.'); end if;
    v_role := coalesce(p_role,item.payment_file_role,'receipt');
    if p_replace is not null then
      select payment_id,coalesce(payment_file_role,v_role) into v_payment,v_role from public.student_dms_files
       where id=p_replace and dms_item_id=item.id;
      v_payment := coalesce(v_payment,p_payment);
      v_role := coalesce(v_role,p_role,item.payment_file_role,'receipt');
    end if;
    if v_role not in ('receipt','swift_receipt','payment_proof','tt_copy') then
      perform public.fn_raise('INVALID_STATE','Unknown payment file type.'); end if;
    -- 047: a role that has its own checklist slot is stored there (one canonical record, never a second copy).
    if p_replace is null and v_role is distinct from item.payment_file_role then
      select s.title into v_slot from public.student_dms_items s
       where s.student_id=item.student_id and s.payment_category=item.payment_category and s.payment_file_role=v_role
         and s.id<>item.id and not s.is_archived and not s.is_folder limit 1;
      if v_slot is not null or coalesce(item.payment_file_role,'receipt')<>'receipt' then
        perform public.fn_raise('PAYMENT_FILE_SLOT',format('Upload this file on %s.',coalesce(v_slot,'its own checklist item')));
      end if;
    end if;
    if v_payment is null then
      select case when count(*)=1 then (array_agg(id))[1] end into v_payment from public.payment_transactions
      where student_id=item.student_id and category=item.payment_category and status<>'rejected';
    end if;
    if v_payment is null then perform public.fn_raise('PAYMENT_SELECTION_REQUIRED','Select the payment this receipt belongs to.'); end if;
    if not exists(select from public.payment_transactions where id=v_payment and student_id=item.student_id
      and category=item.payment_category and status<>'rejected')
      then perform public.fn_raise('INVALID_PAYMENT','That payment does not belong to this receipt.'); end if;
    if p_replace is null and exists(select from public.student_dms_files where payment_id=v_payment and payment_file_role=v_role and is_current)
      then perform public.fn_raise('RECEIPT_EXISTS','This payment already has this file. Replace the existing file instead.'); end if;
  else
    v_payment := null; v_role := null;
    if not exists(select from public.student_stage_progress where student_id=item.student_id and status<>'locked'
      and stage_number=case when kind='apostille' then 4 else item.stage_number end)
      then perform public.fn_raise('STAGE_LOCKED','Complete the previous stage before uploading files.'); end if;
    if kind='apostille' and not exists(select from public.student_dms_files
      where dms_item_id=item.id and is_current and file_kind='original')
      then perform public.fn_raise('FILE_REQUIRED','Upload the original marksheet in Onboarding first.'); end if;
  end if;

  if p_replace is not null then
    select * into previous from public.student_dms_files
      where id=p_replace and dms_item_id=item.id and is_current and file_kind=kind for update;
    if not found then perform public.fn_raise('STALE_VERSION','This file has already changed. Refresh and retry.'); end if;
    update public.student_dms_files set is_current=false,replaced_by_file_id=file_id where id=p_replace;
  end if;
  insert into public.student_dms_files(id,dms_item_id,student_id,file_name,storage_path,mime_type,file_size,version_number,uploaded_by,file_kind,payment_id,payment_file_role)
  values(file_id,item.id,item.student_id,p_name,p_path,p_mime,p_size,coalesce(previous.version_number,0)+1,auth.uid(),kind,v_payment,v_role);
  if v_role='swift_receipt' then update public.payment_transactions set swift_receipt_file_id=file_id where id=v_payment;
  elsif v_role='payment_proof' then update public.payment_transactions set payment_proof_file_id=file_id where id=v_payment;
  elsif v_role='tt_copy' then update public.payment_transactions set tt_copy_file_id=file_id where id=v_payment;
  end if;
  if kind='apostille' then
    update public.student_dms_items set apostille_status='apostille' where id=item.id and apostille_status<>'apostille';
  elsif item.payment_category is null and item.status<>'completed' then
    -- Payment slots follow v_student_document_links (fn_sync_document_links at commit).
    update public.student_dms_items set status='completed' where id=item.id;
  end if;
  if item.person is not null then perform public.refresh_name_diversion(item.parent_item_id); end if;
  perform public.fn_log_activity(item.student_id,case when p_replace is null then 'dms.uploaded' else 'dms.replaced' end,
    'student_dms_file',file_id,jsonb_build_object('title',item.title,'file',p_name,'kind',kind,'previous_file_id',p_replace,
      'payment_id',v_payment,'payment_file_role',v_role));
  return file_id;
end $$;

-- ---------------------------------------------------------------- D6. Provisioning snapshots the slot configuration (032 + 047)
create or replace function public.dms_provision(sid uuid) returns void language plpgsql security definer set search_path='' as $$
declare s public.students; v_layout text; v_own_stages boolean;
begin
 select * into strict s from public.students where id=sid for update;
 if s.dms_stages is not null then return; end if;
 lock table public.dms_stage_templates,public.dms_item_templates in share mode;
 v_layout := coalesce(s.dms_layout,'legacy');
 v_own_stages := exists(select from public.dms_layout_stages l where l.layout=v_layout);
 update public.students set dms_stages=case when v_own_stages then
     (select jsonb_agg(jsonb_build_object('stage_number',l.stage_number,'short_name',l.short_name,'full_name',l.full_name,'stage_kind',l.stage_kind)
       order by l.stage_number) from public.dms_layout_stages l where l.layout=v_layout)
   else (select coalesce(jsonb_agg(jsonb_build_object('stage_number',stage_number,'short_name',short_name,'full_name',full_name)
       order by sort_order,stage_number),'[]') from public.dms_stage_templates where is_active) end
  where id=sid;
 with templates as materialized (
   select t.*,gen_random_uuid() snapshot_id,g.stage_number,coalesce(l.short_name,g.short_name) short_name,coalesce(l.full_name,g.full_name) full_name
   from public.dms_item_templates t join public.dms_stage_templates g on g.id=t.stage_template_id
   left join public.dms_layout_stages l on l.layout=t.layout and l.stage_number=g.stage_number
   where t.is_active and g.is_active and t.layout=v_layout
     and (not v_own_stages or l.stage_number is not null)
     and not (t.code is not null and t.code=any(coalesce(s.excluded_doc_codes,'{}')))
     and not (not t.is_folder and exists(select from public.payment_categories c
       where c.receipt_title=t.title and c.key=any(coalesce(s.excluded_payment_categories,'{}'))))
     and not (not t.is_folder and t.payment_category is not null and t.payment_category=any(coalesce(s.excluded_payment_categories,'{}')))
 )
 insert into public.student_dms_items(id,student_id,stage_number,stage_short_name,stage_full_name,parent_item_id,tab_category,template_item_id,title,is_folder,requires_upload,condition_rule,status,sort_order,is_optional,special_kind,is_activation_payment,step_code,
   payment_category,payment_file_role,linked_travel_doc)
 select t.snapshot_id,s.id,t.stage_number,t.short_name,t.full_name,p.snapshot_id,t.tab_category,t.id,t.title,t.is_folder,t.requires_upload,t.condition_rule,
 case when public.dms_condition_excluded(t.condition_rule,s.date_of_birth,s.is_goa_resident,s.is_minor_override,s.neet_qualification) then 'not_applicable' else 'pending' end,
 t.sort_order,t.is_optional,t.special_kind,t.is_activation_payment,
 case when t.layout<>'legacy' and t.parent_template_id is null then t.code end,
 case when t.is_folder then null else t.payment_category end, case when t.is_folder then null else t.payment_file_role end,
 case when t.is_folder then null else t.linked_travel_doc end
 from templates t left join templates p on p.id=t.parent_template_id where t.parent_template_id is null or p.id is not null;
end $$;

-- ---------------------------------------------------------------- D7. Backfill the derived state (forward only)
do $$ declare sid uuid; begin
  for sid in select distinct i.student_id from public.student_dms_items i
    where not i.is_archived and (i.payment_category is not null or i.linked_travel_doc is not null) loop
    perform public.fn_sync_document_links(sid, true);
  end loop;
end $$;

-- ---------------------------------------------------------------- Read model (032 + document_links + visa_requirements)
create or replace function public.get_student_dms(p_student uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  with stages as materialized (select * from public.student_stage_progress where student_id=p_student),
  me as materialized (select * from public.students s where s.id=p_student)
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(i order by i.sort_order,i.id) from public.student_dms_items i where i.student_id=p_student),'[]'),
    'files',coalesce((select jsonb_agg(f order by f.uploaded_at desc,f.id) from public.student_dms_files f where f.student_id=p_student),'[]'),
    'apostilles',coalesce((select jsonb_agg(a order by a.grade) from public.student_visa_apostilles a where a.student_id=p_student),'[]'),
    'stages',coalesce((select jsonb_agg(s order by s.stage_number) from stages s),'[]'),
    'steps',coalesce((select jsonb_agg(st order by st.display_number) from public.student_dms_steps st where st.student_id=p_student),'[]'),
    'layout',(select dms_layout from me),
    'requires_eqe',(select not ('EQE_APPLICATION'=any(excluded_doc_codes) or 'EQE_DOCUMENT'=any(excluded_doc_codes)) from me),
    'progress',(select jsonb_build_object('activated',coalesce(bool_or(activated),false),
      'completed_items',coalesce(sum(completed_items),0),'applicable_items',coalesce(sum(applicable_items),0),
      'progress_pct',coalesce(round(100.0*sum(completed_items)/nullif(sum(applicable_items),0)),0)) from stages),
    'payment_categories',coalesce((select jsonb_agg(
        to_jsonb(c) || case
          when f.currency='INR' and c.expected_usd is not null then jsonb_build_object('expected_usd',null,'expected_inr',f.amount)
          when f.currency='USD' and c.expected_usd is null then jsonb_build_object('expected_usd',f.amount,'expected_inr',null)
          when f.id is null and l.currency='USD' and c.expected_usd is null then jsonb_build_object('expected_usd',0,'expected_inr',null)
          when f.id is null and l.currency='INR' and c.expected_usd is not null then jsonb_build_object('expected_usd',null,'expected_inr',0)
          else '{}'::jsonb end
        || case when l.allowed_channels is not null then jsonb_build_object('allowed_channels',to_jsonb(l.allowed_channels)) else '{}'::jsonb end
        order by c.sort_order)
      from public.payment_categories c cross join me
      left join public.student_fees f on f.student_id=me.id and f.code=c.fee_code and f.retired_at is null
      left join public.payment_layout_categories l on l.layout=me.dms_layout and l.category=c.key
      where not (c.key=any(me.excluded_payment_categories))),'[]'),
    'payment_layout',coalesce((select jsonb_agg(jsonb_build_object('category',l.category,'group_key',l.group_key,'group_label',g.label,
        'label',l.label,'sort_order',l.sort_order,'is_optional',l.is_optional) order by l.sort_order)
      from me join public.payment_layout_categories l on l.layout=me.dms_layout
      left join public.payment_groups g on g.key=l.group_key
      where not (l.category=any(me.excluded_payment_categories))),'[]'),
    'payments',coalesce((select jsonb_agg(p order by coalesce(p.paid_at,p.paid_on::timestamptz) desc,p.logged_at desc,p.id)
      from public.v_payment_records p where p.student_id=p_student),'[]'),
    'usd_to_inr_rate',(select value from public.app_settings where key='usd_to_inr_rate'),
    'admission',(select jsonb_build_object('fee_id',f.id,'payment_type',f.payment_type,
        'original_inr',case when o.student_id is not null then f.amount else coalesce(f.original_amount,f.amount) end,
        'discount_inr',case when o.student_id is not null then 0 else f.discount_inr end,'net_inr',f.amount,
        'received_inr',f.amount_paid,
        'pending_inr',(select coalesce(sum(t.amount),0) from public.payment_transactions t where t.student_fee_id=f.id and t.status='pending_verification'),
        'remaining_inr',case when f.status in ('paid','waived') then 0 else greatest(f.amount-f.amount_paid,0) end,
        'status',f.status,'dues_cleared_at',f.admission_dues_cleared_at,'dues_cleared_by',f.admission_dues_cleared_by)
      from public.student_fees f
      left join public.student_fee_overrides o on o.student_id=f.student_id and o.fee_category='admission_fee'
      where f.student_id=p_student and f.code='ADMISSION_FEE' and f.retired_at is null limit 1),
    'invoices',coalesce((select jsonb_agg(v order by v.version desc) from public.payment_invoices v where v.student_id=p_student),'[]'),
    'fee_balances',coalesce((select jsonb_agg(b order by b.sort_order) from public.v_student_fee_balances b where b.student_id=p_student),'[]'),
    'fee_revisions',coalesce((select jsonb_agg(r order by r.changed_at desc,r.id) from public.student_fee_override_audit r where r.student_id=p_student),'[]'),
    'document_links',coalesce((select jsonb_agg(l order by l.stage_number,l.item_id) from public.v_student_document_links l where l.student_id=p_student),'[]'),
    'visa_requirements',coalesce((select jsonb_agg(r order by r.readiness_order) from public.v_student_visa_requirements r where r.student_id=p_student),'[]')
  )
$$;


-- ---------------------------------------------------------------- E. Realtime (Prompt 2 subscribes; RLS applies to every event)
do $$ declare t text; begin
  if not exists(select from pg_publication where pubname='supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['student_dms_items','student_dms_files','payment_transactions','student_fees','student_flight_tickets','student_visa_records'] loop
    if not exists(select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- Privileges
revoke all on public.v_student_visa_requirements, public.v_student_document_links from public, anon;
grant select on public.v_student_visa_requirements, public.v_student_document_links to authenticated;
revoke all on function public.fn_sync_document_links(uuid,boolean), public.fn_document_links_trigger() from public, anon, authenticated;
revoke all on function public.dms_provision(uuid) from public, anon, authenticated;
revoke all on function public.register_dms_file(uuid,text,text,text,bigint,uuid,uuid,text) from public, anon;
grant execute on function public.register_dms_file(uuid,text,text,text,bigint,uuid,uuid,text) to authenticated;

commit;
