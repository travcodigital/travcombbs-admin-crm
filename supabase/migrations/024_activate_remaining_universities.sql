-- 024 · Every university runs the same admission process as SEU. Idempotent, data-driven, never writes to SEU.
--   * Universities in an active country are enabled for enrollment.
--   * Every non-SEU university is bound to SEU's workflow template (shared 6-stage DMS, Documentation
--     Processing, MD/DMD Undertaking and minor Birth Certificate Apostille rules all live on that template).
--   * Every non-SEU university has exactly one active fee structure; any fee item SEU's active structure
--     has and the university lacks is copied (by code). Existing items, amounts and student snapshots are
--     left alone. Payment categories/channels (022/023) are global and already apply to all universities.
--   * Students, payments and files are untouched; only templates for FUTURE enrollments change.
begin;

update public.universities u set is_active = true
  from public.countries c
 where c.id = u.country_id and c.is_active and not u.is_active;

update public.universities u set workflow_template_id = seu.workflow_template_id
  from public.universities seu
 where seu.code = 'SEU' and u.code <> 'SEU' and u.workflow_template_id is distinct from seu.workflow_template_id;

insert into public.fee_structures (university_id, name, version)
select u.id, u.short_name || ' Standard MBBS Fees v1',
       coalesce((select max(f.version) from public.fee_structures f where f.university_id = u.id), 0) + 1
  from public.universities u
 where u.code <> 'SEU'
   and exists (select 1 from public.universities where code = 'SEU')
   and not exists (select 1 from public.fee_structures f where f.university_id = u.id and f.is_active);

insert into public.fee_structure_items (fee_structure_id, code, name, sequence, amount, currency, is_gate, unlock_after_step_code, unlock_after_fee_code)
select t.id, s.code, s.name, s.sequence, s.amount, s.currency, s.is_gate, s.unlock_after_step_code, s.unlock_after_fee_code
  from public.universities u
  join public.fee_structures t on t.university_id = u.id and t.is_active
  join public.universities seu on seu.code = 'SEU'
  join public.fee_structures sfs on sfs.university_id = seu.id and sfs.is_active
  join public.fee_structure_items s on s.fee_structure_id = sfs.id
 where u.code <> 'SEU'
   and not exists (select 1 from public.fee_structure_items x where x.fee_structure_id = t.id and x.code = s.code);

commit;
