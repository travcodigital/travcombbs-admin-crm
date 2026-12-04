-- Apostilled Class 10th / 12th marksheets stay uploadable in Visa Application but no longer
-- count toward Stage 04 completion, so they never lock Visa Approval. Idempotent: same view
-- shape as 011 without the student_visa_apostilles union.
create or replace view public.student_stage_progress with (security_invoker=true) as
with counts as (
  select s.id as student_id, s.gate0_cleared_at is not null as activated, stages.stage_number,
    coalesce(snapshot.short_name,stages.short_name) as short_name,
    coalesce(snapshot.full_name,stages.full_name) as full_name,
    tally.completed_items, tally.applicable_items
  from public.students s
  cross join (values
   (1,'Onboarding','Onboarding'),(2,'Payment Processing','Payment Processing'),
   (3,'Documentation','Documentation'),(4,'Visa Application','Visa Application'),
   (5,'Visa Approval','Visa Approval'),(6,'Pre-Departure','Pre-Departure')
  ) stages(stage_number,short_name,full_name)
  left join lateral jsonb_to_recordset(s.dms_stages) as snapshot(stage_number int,short_name text,full_name text)
    on snapshot.stage_number=stages.stage_number
  cross join lateral (
    select count(*) filter(where done)::int as completed_items,count(*)::int as applicable_items
    from (
      select i.status='completed' and (not i.is_activation_payment or s.gate0_cleared_at is not null) as done
      from public.student_dms_items i where i.student_id=s.id and i.stage_number=stages.stage_number
        and not i.is_archived and not i.is_folder and not i.is_optional and (i.is_activation_payment or i.status<>'not_applicable')
    ) tasks
  ) tally
)
select *, case
  when not activated or coalesce(bool_or(completed_items<applicable_items) over (
    partition by student_id order by stage_number rows between unbounded preceding and 1 preceding
  ),false) then 'locked'
  when completed_items=applicable_items then 'completed'
  else 'in_progress' end as status,
  case when applicable_items=0 then 0 else round(100.0*completed_items/applicable_items)::int end as progress_pct
from counts;
