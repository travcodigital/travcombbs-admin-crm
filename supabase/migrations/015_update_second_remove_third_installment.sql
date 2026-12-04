-- 015 · Second Installment becomes $2,000; Third Installment is removed from the CRM.
-- Idempotent. Payment records are never touched: a Third Installment fee that already has
-- payment history is retired (hidden, settled) instead of deleted.
begin;

alter table public.student_fees add column if not exists retired_at timestamptz;

-- ---------------------------------------------------------------- templates
-- Anything that unlocked after INSTALLMENT_3 now unlocks after what INSTALLMENT_3 waited for.
update public.fee_structure_items dep
   set unlock_after_fee_code = third.unlock_after_fee_code
  from public.fee_structure_items third
 where third.fee_structure_id = dep.fee_structure_id and third.code = 'INSTALLMENT_3'
   and dep.unlock_after_fee_code = 'INSTALLMENT_3';
update public.fee_structure_items set unlock_after_fee_code = null where unlock_after_fee_code = 'INSTALLMENT_3';
delete from public.fee_structure_items where code = 'INSTALLMENT_3';
update public.fee_structure_items set amount = 2000.00
 where code = 'INSTALLMENT_2' and currency = 'USD' and amount <> 2000.00;

-- ---------------------------------------------------------------- student snapshots
create temporary table if not exists fees_015_students(student_id uuid primary key) on commit drop;
insert into pg_temp.fees_015_students
select distinct student_id from public.student_fees
 where (code = 'INSTALLMENT_3' and retired_at is null) or unlock_after_fee_code = 'INSTALLMENT_3'
    or (code = 'INSTALLMENT_2' and currency = 'USD' and amount <> 2000.00 and status not in ('paid','waived') and amount_paid <= 2000.00)
on conflict do nothing;

update public.student_fees dep
   set unlock_after_fee_code = third.unlock_after_fee_code
  from public.student_fees third
 where third.student_id = dep.student_id and third.code = 'INSTALLMENT_3'
   and dep.unlock_after_fee_code = 'INSTALLMENT_3';
update public.student_fees set unlock_after_fee_code = null where unlock_after_fee_code = 'INSTALLMENT_3';

-- Unpaid rows with no payment history are removed outright.
delete from public.student_fees f
 where f.code = 'INSTALLMENT_3' and f.amount_paid = 0 and f.status not in ('paid')
   and not exists (select from public.payment_transactions t where t.student_fee_id = f.id);
-- Rows with history are retired: kept for the ledger, settled so no balance or gate counts them.
update public.student_fees
   set retired_at = now(), status = case when status = 'paid' then status else 'waived' end
 where code = 'INSTALLMENT_3' and retired_at is null;

-- Open Second Installments move to $2,000. Paid ones keep the amount they were paid against.
update public.student_fees
   set amount = 2000.00,
       status = case when amount_paid >= 2000.00 then 'paid' else status end,
       paid_at = case when amount_paid >= 2000.00 then coalesce(paid_at, now()) else paid_at end
 where code = 'INSTALLMENT_2' and currency = 'USD' and amount <> 2000.00
   and status not in ('paid','waived') and amount_paid <= 2000.00;

-- Re-run unlock propagation for affected students (e.g. Document Processing Fee after INSTALLMENT_2).
select public.fn_sync_student_workflow(student_id) from pg_temp.fees_015_students
 where exists (select from public.students s where s.id = student_id);

commit;
