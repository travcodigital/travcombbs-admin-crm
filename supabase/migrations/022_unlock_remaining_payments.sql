-- 022 · Unlock the remaining payment categories. Idempotent; payment_transactions rows are never modified.
--   * New category second_instalment (INSTALLMENT_2, receipt "Second Instalment Receipt", Stage 06).
--   * Standard amounts: Second Instalment $400 · Documents Processing $2,000 · TRC $390 · Hostel $2,409 (12 months).
--     Fee templates and OPEN student fees move to the new amount (open = not paid/waived/retired and paid less
--     than the new amount); settled or over-paid rows keep the amount they were paid against, like 015.
--   * payment_categories.allowed_channels + coverage. A trigger on payment_transactions enforces the channel on
--     every insert path (log_student_payment, legacy RPCs) and on channel edits:
--       first/second instalment, TRC → wsfx | link_payment · documents processing → wsfx only · hostel → link_payment only.
--     'link_payment' stays the stored value; the UI calls it "Link Transfer".
--   * Saving stays verified-on-save through log_student_payment → fn_confirm_payment (017/019), and linked
--     Payment Proof / TT Copy files complete the category receipt task (trg_payment_file_completes_task).
begin;

-- ---------------------------------------------------------------- 1. Categories
alter table public.payment_categories drop constraint if exists payment_categories_key_check;
alter table public.payment_categories add constraint payment_categories_key_check
  check (key in ('admission_fee','first_instalment','second_instalment','documents_processing_fee','trc_fee','hostel_fee'));
alter table public.payment_categories
  add column if not exists allowed_channels text[],
  add column if not exists coverage text;

insert into public.payment_categories as c (key,display_name,expected_usd,expected_inr,fee_code,receipt_title,receipt_stage,sort_order,allowed_channels,coverage) values
  ('admission_fee','Admission Fee',null,50000,'ADMISSION_FEE','Admission Fee Receipt',1,1,null,null),
  ('first_instalment','First Instalment',1950,null,'INSTALLMENT_1','First Instalment Receipt',2,2,array['wsfx','link_payment'],null),
  ('second_instalment','Second Instalment',400,null,'INSTALLMENT_2','Second Instalment Receipt',6,3,array['wsfx','link_payment'],null),
  ('documents_processing_fee','Documents Processing Fee',2000,null,'DOCUMENT_PROCESSING_FEE','Documentation Payment Receipt',6,4,array['wsfx'],null),
  ('trc_fee','TRC Fee',390,null,'TRC_FEE','TRC Payment Receipt',6,5,array['wsfx','link_payment'],null),
  ('hostel_fee','Hostel Fee',2409,null,'ACCOMMODATION_FEE','Hostel Receipt',6,6,array['link_payment'],'12 months')
on conflict (key) do update set display_name=excluded.display_name, expected_usd=excluded.expected_usd,
  expected_inr=excluded.expected_inr, fee_code=excluded.fee_code, receipt_title=excluded.receipt_title,
  receipt_stage=excluded.receipt_stage, sort_order=excluded.sort_order,
  allowed_channels=excluded.allowed_channels, coverage=excluded.coverage
where (c.display_name,c.expected_usd,c.expected_inr,c.fee_code,c.receipt_title,c.receipt_stage,c.sort_order,c.allowed_channels,c.coverage)
  is distinct from (excluded.display_name,excluded.expected_usd,excluded.expected_inr,excluded.fee_code,excluded.receipt_title,
    excluded.receipt_stage,excluded.sort_order,excluded.allowed_channels,excluded.coverage);

-- Existing receipt tasks pick up their category (new items get it from trg_dms_payment_category).
update public.student_dms_items i set payment_category=c.key
from public.payment_categories c
where i.title=c.receipt_title and not i.is_folder and i.payment_category is distinct from c.key;

-- ---------------------------------------------------------------- 2. Amounts
create temporary table if not exists fees_022(code text primary key, amount numeric(12,2) not null) on commit drop;
insert into pg_temp.fees_022 values ('INSTALLMENT_2',400),('DOCUMENT_PROCESSING_FEE',2000),('TRC_FEE',390),('ACCOMMODATION_FEE',2409)
on conflict do nothing;

update public.fee_structure_items i set amount=n.amount
from pg_temp.fees_022 n where i.code=n.code and i.currency='USD' and i.amount<>n.amount;

create temporary table if not exists fees_022_students(student_id uuid primary key) on commit drop;
insert into pg_temp.fees_022_students
select distinct f.student_id from public.student_fees f join pg_temp.fees_022 n on n.code=f.code
where f.currency='USD' and f.amount<>n.amount and f.retired_at is null and f.status not in ('paid','waived') and f.amount_paid<=n.amount
on conflict do nothing;

update public.student_fees f
   set amount=n.amount,
       status=case when f.amount_paid>=n.amount then 'paid' else f.status end,
       paid_at=case when f.amount_paid>=n.amount then coalesce(f.paid_at,now()) else f.paid_at end
  from pg_temp.fees_022 n
 where f.code=n.code and f.currency='USD' and f.amount<>n.amount and f.retired_at is null
   and f.status not in ('paid','waived') and f.amount_paid<=n.amount;

select public.fn_sync_student_workflow(student_id) from pg_temp.fees_022_students
 where exists (select from public.students s where s.id=student_id);

-- ---------------------------------------------------------------- 3. Channel enforcement (DB level)
create or replace function public.fn_payment_channel_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare cat public.payment_categories;
begin
  if tg_op='UPDATE' and new.payment_channel is not distinct from old.payment_channel
    and new.category is not distinct from old.category then return new; end if;
  select * into cat from public.payment_categories where key=new.category;
  if cat.allowed_channels is null then return new; end if;
  if new.payment_channel is null or not (new.payment_channel = any(cat.allowed_channels)) then
    perform public.fn_raise('INVALID_CHANNEL', format('%s accepts %s only.', cat.display_name,
      array_to_string(array(select case c when 'wsfx' then 'WSFX' else 'Link Transfer' end from unnest(cat.allowed_channels) c), ' or ')));
  end if;
  return new;
end $$;
-- Named after trg_payment_defaults so the category is already resolved on insert.
drop trigger if exists trg_payment_method_guard on public.payment_transactions;
create trigger trg_payment_method_guard before insert or update of payment_channel,category on public.payment_transactions
  for each row execute function public.fn_payment_channel_guard();

revoke all on function public.fn_payment_channel_guard() from public, anon, authenticated;
commit;
