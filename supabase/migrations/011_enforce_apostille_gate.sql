begin;

-- Every student has two required apostille slots even if a source item is absent.
create or replace view public.student_visa_apostilles with (security_invoker=true) as
select s.id as student_id, required.grade, required.title, source.id as item_id,
  coalesce(source.apostille_status='apostille' and exists (
    select from public.student_dms_files f
    where f.student_id=s.id and f.dms_item_id=source.id and f.file_kind='apostille' and f.is_current
  ),false) as completed
from public.students s
cross join (values (10,'Class 10th Marksheet'),(12,'Class 12th Marksheet')) required(grade,title)
left join lateral (
  select i.id,i.apostille_status
  from public.student_dms_items i
  left join public.dms_item_templates t on t.id=i.template_item_id
  where i.student_id=s.id and i.stage_number=1 and i.special_kind='marksheet'
    and not i.is_archived and not i.is_folder and (i.title=required.title or t.title=required.title)
    and not (i.title in ('Class 10th Marksheet','Class 12th Marksheet') and i.title<>required.title)
  order by (i.title=required.title) desc,i.created_at,i.id
  limit 1
) source on true;

revoke all on public.student_visa_apostilles from public,anon,authenticated;
grant select on public.student_visa_apostilles to authenticated;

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
      union all
      select a.completed from public.student_visa_apostilles a
      where a.student_id=s.id and stages.stage_number=4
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

create or replace function public.get_student_dms(p_student uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  with stages as materialized (select * from public.student_stage_progress where student_id=p_student)
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(i order by i.sort_order,i.id) from public.student_dms_items i where i.student_id=p_student),'[]'),
    'files',coalesce((select jsonb_agg(f order by f.uploaded_at desc,f.id) from public.student_dms_files f where f.student_id=p_student),'[]'),
    'apostilles',coalesce((select jsonb_agg(a order by a.grade) from public.student_visa_apostilles a where a.student_id=p_student),'[]'),
    'stages',coalesce((select jsonb_agg(s order by s.stage_number) from stages s),'[]'),
    'progress',(select jsonb_build_object('activated',coalesce(bool_or(activated),false),
      'completed_items',coalesce(sum(completed_items),0),'applicable_items',coalesce(sum(applicable_items),0),
      'progress_pct',coalesce(round(100.0*sum(completed_items)/nullif(sum(applicable_items),0)),0)) from stages)
  )
$$;

commit;
