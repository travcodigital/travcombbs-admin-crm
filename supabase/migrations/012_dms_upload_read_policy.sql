-- Storage inserts use INSERT … RETURNING, so a new object must also pass a SELECT policy.
-- DMS objects live at dms/<student_id>/…; the legacy read policy checks folder 1 ('dms') and
-- dms_read only matches after register_dms_file runs, so every checklist and apostille upload
-- was rejected by RLS. Staff who can access the student can read that student's DMS objects.
drop policy if exists dms_read_student on storage.objects;
create policy dms_read_student on storage.objects for select to authenticated using (
  bucket_id = 'student-documents'
  and split_part(name, '/', 1) = 'dms'
  and public.can_access_student(public.try_uuid(split_part(name, '/', 2)))
);
