-- 023 · Second Instalment is $2,000 (corrects 022's $400). Idempotent; payment_transactions rows are never touched.
--   * payment_categories.second_instalment.expected_usd and fee templates (INSTALLMENT_2) → 2000.
--   * Student INSTALLMENT_2 rows that are not settled (not paid/waived/retired) with verified amount_paid < 2000 → 2000.
--     Settled rows keep the amount they were paid against. WSFX / Link Transfer rules from 022 are unchanged.
begin;

update public.payment_categories set expected_usd=2000
 where key='second_instalment' and expected_usd is distinct from 2000;

update public.fee_structure_items set amount=2000
 where code='INSTALLMENT_2' and currency='USD' and amount<>2000;

create temporary table if not exists fees_023_students(student_id uuid primary key) on commit drop;
insert into pg_temp.fees_023_students
select distinct student_id from public.student_fees
 where code='INSTALLMENT_2' and currency='USD' and amount<>2000 and retired_at is null
   and status not in ('paid','waived') and amount_paid<2000
on conflict do nothing;

update public.student_fees set amount=2000
 where code='INSTALLMENT_2' and currency='USD' and amount<>2000 and retired_at is null
   and status not in ('paid','waived') and amount_paid<2000;

select public.fn_sync_student_workflow(student_id) from pg_temp.fees_023_students
 where exists (select from public.students s where s.id=student_id);

commit;
