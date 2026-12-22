// Lifecycle + guardrail test for 001_initial_schema.sql in PGlite (Postgres WASM).
// Stubs Supabase auth/storage schemas, then drives a student end-to-end under each role.
// Run: npm run test:db
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import { supabaseStub } from './harness/migrated-db.mjs';
const db = new PGlite();
await db.exec(supabaseStub);
const migrationsDir = new URL('../migrations/', import.meta.url);
const migrationFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
let legacyStudentId = null;
let preUnifiedStudentId;
let preUnifiedFileId;
// 001–009 here; 010/011 run after the DMS lifecycle below, and 012+ after that.
for (const f of migrationFiles.filter(name => /^00\d_/.test(name))) {
  if (f.startsWith('003')) {
    // A student snapshotted BEFORE 003, to prove 003 backfills open snapshots.
    const uni = (await db.query(`select id from public.universities where code='EW'`)).rows[0].id;
    legacyStudentId = (await db.query(`insert into public.students (first_name, university_id) values ('Legacy', $1) returning id`, [uni])).rows[0].id;
  }
  if (f.startsWith('008')) {
    const university = (await db.query("select id from universities where code='SEU'")).rows[0].id;
    const uploader = '00000000-0000-0000-0000-000000000007';
    await db.query("insert into auth.users(id,email) values($1,'migration-fixture@travco.test')",[uploader]);
    preUnifiedStudentId = (await db.query("insert into students(first_name,university_id) values('Before 008',$1) returning id",[university])).rows[0].id;
    await db.query("update students set gate0_cleared_at=now() where id=$1",[preUnifiedStudentId]);
    const saved = (await db.query("select id from student_dms_items where student_id=$1 and title='Document Collection'",[preUnifiedStudentId])).rows[0];
    preUnifiedFileId = (await db.query(`insert into student_dms_files(dms_item_id,student_id,file_name,storage_path,mime_type,file_size,uploaded_by)
      values ($1,$2,'saved.pdf','dms/migration-fixture/saved.pdf','application/pdf',12,$3) returning id`,[saved.id,preUnifiedStudentId,uploader])).rows[0].id;
  }
  const migrationSql = fs.readFileSync(new URL(f, migrationsDir), 'utf8');
  await db.exec(migrationSql);
  console.log('applied', f);
  if (f.startsWith('008') || f.startsWith('009')) {
    const readBackfill = async () => (await db.query(`
      select public.get_student_dms($1) as snapshot,
        (select count(*)::int from public.activity_logs where student_id=$1) as activity_count
    `, [preUnifiedStudentId])).rows[0];
    const before = await readBackfill();
    await db.exec(migrationSql);
    const after = await readBackfill();
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      throw new Error('Reapplying '+f+' changed backfilled items, timestamps, files, progress or audit events');
    }
    console.log('reapplied', f, 'with no backfill changes');
  }
}
console.log('MIGRATION OK');

const U = { admin:'00000000-0000-0000-0000-000000000001', exec:'00000000-0000-0000-0000-000000000002',
  fin:'00000000-0000-0000-0000-000000000003', mgr:'00000000-0000-0000-0000-000000000004', exec2:'00000000-0000-0000-0000-000000000005' };
for (const [k,id] of Object.entries(U)) await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,$3)`, [id, k+'@travco.test', {full_name: k}]);
await db.exec(`update public.profiles set role='super_admin' where email='admin@travco.test';
 update public.profiles set role='accounts_finance' where email='fin@travco.test';
 update public.profiles set role='processing_manager' where email='mgr@travco.test';`);

async function as(user, sql, params=[]) {
  await db.exec('reset role');
  if (user === 'anon') { await db.exec(`set role anon; select set_config('request.jwt.claim.sub','',false)`); }
  else { await db.query(`select set_config('request.jwt.claim.sub',$1,false)`, [U[user]]); await db.exec('set role authenticated'); }
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); }
}
async function expectErr(label, user, sql, params, hint) {
  try { await as(user, sql, params); console.log('FAIL (no error):', label); process.exitCode = 1; }
  catch (e) { const ok = !hint || e.hint === hint || (e.message||'').includes(hint);
    console.log(ok ? 'ok  ' : 'FAIL', label, '->', e.hint ?? '', e.message); if (!ok) process.exitCode = 1; }
}
const ok = (label, cond) => { console.log(cond ? 'ok  ' : 'FAIL', label); if (!cond) process.exitCode = 1; };

const cat = await as('exec', 'select code, fee_item_count, step_count, document_count, fee_totals from public.v_university_catalog order by code');
console.log(JSON.stringify(cat));
await expectErr('anon cannot read students', 'anon', 'select * from public.students', [], 'permission denied');
ok('anon sees no countries', await as('anon','select count(*) from public.countries').then(()=>false).catch(()=>true));

const uni = (await as('exec', `select id from public.universities where code='SEU'`))[0].id;
const [st] = await as('exec', `insert into public.students (first_name,last_name,university_id,passport_number,status,gate0_cleared_at) values ('Aarav','Sharma',$1,' p1234567 ','completed', now()) returning id, student_code, status, gate0_cleared_at, passport_number, assigned_executive_id`, [uni]);
console.log(st);
ok('code format', /^TRV-\d{4}-\d{4}$/.test(st.student_code)); ok('forced status', st.status==='active' && st.gate0_cleared_at===null);
const counts = (await as('exec', `select (select count(*) from student_stages where student_id=$1)::int s,(select count(*) from student_steps where student_id=$1)::int t,(select count(*) from student_documents where student_id=$1)::int d,(select count(*) from student_fees where student_id=$1)::int f, (select string_agg(code||':'||status, ',' order by sequence) from student_fees where student_id=$1) fees, (select count(*) from student_documents where student_id=$1 and status='locked')::int locked`, [st.id]))[0];
console.log(counts); ok('snapshot counts', counts.s===5&&counts.t===23&&counts.d===16&&counts.f===6&&counts.locked===16);
ok('other executive sees unassigned student', (await as('exec2','select id from public.students where id=$1',[st.id])).length===1);
await expectErr('exec cannot write status', 'exec', `update public.students set status='completed' where id=$1`, [st.id], 'permission denied');
await expectErr('exec cannot write steps', 'exec', `update public.student_steps set status='completed' where student_id=$1`, [st.id], 'permission denied');
await as('exec', `update public.students set assigned_executive_id=$2 where id=$1`, [st.id, U.exec2]);
await expectErr('exec cannot self-promote', 'exec', `update public.profiles set role='super_admin' where id=$1`, [U.exec], 'permission denied');
await expectErr('anon cannot rpc', 'anon', `select public.get_student_gatekeeper_summary($1)`, [st.id], 'permission denied');

const step = async code => (await as('admin', `select id from student_steps where student_id=$1 and code=$2`, [st.id, code]))[0].id;
const fee = async code => (await as('admin', `select id from student_fees where student_id=$1 and code=$2`, [st.id, code]))[0].id;
const complete = (user, code, na=false, note=null) => step(code).then(id => as(user, `select public.complete_student_step($1,$2,$3) r`, [id, na, note]));

await expectErr('gate0 blocks steps', 'exec', `select public.complete_student_step($1)`, [await step('APPLICATION_SUBMITTED')], 'GATE0_LOCKED');
const pay = async (user, code, amount) => { const f = await fee(code); return (await as(user, `select public.log_payment_transaction($1,$2,'bank_transfer',current_date,$3,'UTR1') id`, [f, amount, `${st.id}/${f}/r.pdf`]))[0].id; };
const verify = (user, id, d='verified', r=null) => as(user, `select public.verify_payment_transaction($1,$2,$3) r`, [id, d, r]);
await expectErr('locked fee cannot be logged', 'exec', `select public.log_payment_transaction($1,100,'upi',current_date,$2)`, [await fee('INSTALLMENT_1'), `${st.id}/x/r.pdf`], 'FEE_LOCKED');
await expectErr('overpay log', 'exec', `select public.log_payment_transaction($1,60000,'upi',current_date,$2)`, [await fee('ADMISSION_FEE'), `${st.id}/${await fee('ADMISSION_FEE')}/r.pdf`], 'EXCEEDS_OUTSTANDING');
const t1 = await pay('exec', 'ADMISSION_FEE', 50000);
await expectErr('reject needs reason', 'fin', `select public.verify_payment_transaction($1,'rejected','')`, [t1], 'REASON_REQUIRED');
const r1 = (await verify('exec', t1))[0].r;
ok('gate0 cleared', r1.gate0_cleared && r1.current_stage_number===1 && r1.next_step.code==='APPLICATION_SUBMITTED' && r1.documents.pending_upload===6);
await expectErr('double verify', 'fin', `select public.verify_payment_transaction($1,'verified')`, [t1], 'INVALID_STATE');
await expectErr('out of order', 'exec', `select public.complete_student_step($1)`, [await step('INTERVIEW_SCHEDULED')], 'STEP_LOCKED');
for (const c of ['APPLICATION_SUBMITTED','INTERVIEW_SCHEDULED','GRAMMAR_TEST_SCHEDULED','INTERVIEW_COMPLETED','GRAMMAR_TEST_COMPLETED']) await complete('exec', c);
await complete('exec','OFFER_LETTER_ISSUED');
await expectErr('NA needs note', 'exec', `select public.complete_student_step($1,true,'no')`, [await step('BANK_LOAN_DOCUMENTS')], 'NOTE_REQUIRED');
await complete('exec','BANK_LOAN_DOCUMENTS', true, 'Self-funded student');
const r2 = (await complete('exec','DEMAND_NOTE_ISSUED'))[0].r;
ok('installment 1 due', r2.fees.find(f=>f.code==='INSTALLMENT_1').status==='due');
await expectErr('payment blocker', 'exec', `select public.complete_student_step($1)`, [await step('FIRST_INSTALLMENT_COMPLETED')], 'PAYMENT_REQUIRED');
const p1 = await pay('exec','INSTALLMENT_1',1000); const r3 = (await verify('fin', p1))[0].r;
ok('partial', r3.fees.find(f=>f.code==='INSTALLMENT_1').status==='partially_paid');
await verify('fin', await pay('exec','INSTALLMENT_1',950));
await complete('exec','FIRST_INSTALLMENT_COMPLETED'); await complete('exec','ENROLLMENT_CONFIRMED');
await expectErr('doc blocker', 'exec', `select public.complete_student_step($1)`, [await step('DOCUMENTS_VERIFIED')], 'DOCUMENT_APPROVAL_REQUIRED');

const doc = async code => (await as('admin', `select id from student_documents where student_id=$1 and code=$2`, [st.id, code]))[0].id;
const approveDoc = async code => { const d = await doc(code);
  await as('exec', `insert into storage.objects(bucket_id,name) values ('student-documents',$1)`, [`${st.id}/${d}/v1-f.pdf`]);
  await as('exec', `select public.register_document_upload($1,$2,'f.pdf','application/pdf',100)`, [d, `${st.id}/${d}/v1-f.pdf`]);
  await as('exec2', `select public.review_document($1,'approved')`, [d]); };
await expectErr('locked doc storage upload', 'exec', `insert into storage.objects(bucket_id,name) values ('student-documents',$1)`, [`${st.id}/${await doc('RECTOR_DOCUMENT')}/v1.pdf`], 'row-level security');
// reject + re-upload flow
{ const d = await doc('PASSPORT');
  await as('exec', `select public.register_document_upload($1,$2,'p.pdf')`, [d, `${st.id}/${d}/v1-p.pdf`]);
  await expectErr('reject needs reason', 'mgr', `select public.review_document($1,'rejected')`, [d], 'REASON_REQUIRED');
  await as('mgr', `select public.review_document($1,'rejected','Blurry scan')`, [d]);
  await as('exec', `select public.register_document_upload($1,$2,'p2.pdf')`, [d, `${st.id}/${d}/v2-p.pdf`]);
  await as('mgr', `select public.review_document($1,'start_review')`, [d]);
  await as('exec2', `select public.review_document($1,'approved')`, [d]);
  const v = await as('admin', `select version, review_status from student_document_versions where student_document_id=$1 order by version`, [d]);
  ok('versioning', v.length===2 && v[0].review_status==='rejected' && v[1].review_status==='approved'); }
for (const c of ['CLASS_10_MARKSHEET','CLASS_12_MARKSHEET','BIRTH_CERTIFICATE','AADHAAR_CARD','PAN_CARD','CONFIRMATION_LETTER']) await approveDoc(c);
await complete('exec','DOCUMENTS_VERIFIED'); await approveDoc('EQE_DOCUMENT'); await complete('exec','EQE_ELIGIBLE');
await complete('exec','DEGREE_RECOGNITION_CLEARED'); await approveDoc('MINISTRY_DOCUMENT'); await complete('exec','MINISTRY_ENROLLMENT_APPROVAL');
await approveDoc('RECTOR_DOCUMENT'); await complete('exec','RECTOR_DECREE_ISSUED'); await complete('exec','VISA_APPLICATION_SUBMITTED');
const stageFour = (await as('fin','select get_operations_dashboard() d'))[0].d.kpis;
ok('visa in progress excluded until approval', stageFour.stage_four===1 && stageFour.visa_received===0);
const r4 = (await complete('exec','VISA_APPROVED'))[0].r;
console.log(r4.fees.map(f=>f.code+':'+f.status).join(' '));
ok('inst2 due, inst3 locked', r4.fees[2].status==='due' && r4.fees[3].status==='locked');
await expectErr('pre-departure blocked', 'exec', `select public.complete_student_step($1)`, [await step('PRE_DEPARTURE_PAYMENT_CONFIRMED')], 'PAYMENT_REQUIRED');
await verify('fin', await pay('fin','INSTALLMENT_2',2400));
for (const c of ['INSTALLMENT_3','DOCUMENT_PROCESSING_FEE','ACCOMMODATION_FEE']) { const amt = {INSTALLMENT_3:1975,DOCUMENT_PROCESSING_FEE:2000,ACCOMMODATION_FEE:250}[c]; await verify('fin', await pay('exec', c, amt)); }
await complete('exec','PRE_DEPARTURE_PAYMENT_CONFIRMED'); await complete('exec','FLIGHT_BOOKING');
await approveDoc('INSURANCE'); await complete('exec','HEALTH_INSURANCE'); await complete('exec','ENDORSEMENT_LETTER'); await complete('exec','NOC_CLEARANCE');
await approveDoc('HOSTEL_LETTER'); const fin = (await complete('exec','ALL_SET_FOR_DEPARTURE'))[0].r;
ok('student completed', fin.status==='completed' && fin.progress.percent===100);
const adhoc = await as('exec', `select public.request_additional_document($1,'Apostille Copy',array['apostille','eqe'],'Need it') id`, [st.id]);
ok('adhoc', !!adhoc[0].id);
console.log((await as('exec', `select count(*)::int n from activity_logs where student_id=$1`, [st.id]))[0]);
console.log((await as('exec','select student_code, current_stage_name, completed_steps, total_steps from v_student_overview'))[0]);
// second student code increments
const [st2] = await as('mgr', `insert into public.students (first_name,university_id) values ('Riya',$1) returning student_code`, [uni]);
ok('code increments', Number(st2.student_code.slice(-4)) === Number(st.student_code.slice(-4)) + 1);
await as('fin', `insert into public.students (first_name,university_id) values ('X',$1)`, [uni]);

// ---------------------------------------------------------------- 002 checks
{
  const uniSeu = (await as('admin', `select id, default_course from public.universities where code='SEU'`))[0];
  const [s3] = await as('exec', `insert into public.students (first_name,last_name,university_id,academic_year,city,state) values ('Kabir','Mehta',$1,'2026-27','Pune','MH') returning id, course`, [uniSeu.id]);
  ok('default course from university', s3.course === uniSeu.default_course);
  ok('milestone snapshotted', (await as('admin', `select milestone from student_steps where student_id=$1 and code='EQE_ELIGIBLE'`, [s3.id]))[0].milestone === 'EQE');
  await expectErr('interview needs gate0', 'exec', `select public.schedule_student_interview($1,'interview', now() + interval '2 days')`, [s3.id], 'GATE0_LOCKED');
  const feeId = (await as('admin', `select id from student_fees where student_id=$1 and is_gate`, [s3.id]))[0].id;
  const tx = (await as('exec', `select public.log_payment_transaction($1,20000,'upi',current_date,$2) id`, [feeId, `${s3.id}/${feeId}/r.pdf`]))[0].id;
  let dash = (await as('mgr', `select public.get_operations_dashboard() d`))[0].d;
  ok('dashboard pending payment listed', dash.pending_payments.length === 1 && dash.pending_payments[0].id === tx);
  ok('gate0 pending state', dash.students.find((x) => x.id === s3.id).payment_state === 'gate0_pending');
  await as('fin', `select public.verify_payment_transaction($1,'verified')`, [tx]);
  const tx2 = (await as('exec', `select public.log_payment_transaction($1,30000,'upi',current_date,$2) id`, [feeId, `${s3.id}/${feeId}/r2.pdf`]))[0].id;
  await as('fin', `select public.verify_payment_transaction($1,'verified')`, [tx2]);
  const iv = (await as('fin', `select public.schedule_student_interview($1,'interview', now() + interval '2 days', 45, 'online', 'https://meet', 'Panel A') id`, [s3.id]))[0].id;
  await expectErr('one open interview per kind', 'exec', `select public.schedule_student_interview($1,'interview', now() + interval '3 days')`, [s3.id], 'ALREADY_SCHEDULED');
  await expectErr('cancel needs note', 'exec', `select public.update_interview_status($1,'cancelled','')`, [iv], 'NOTE_REQUIRED');
  await expectErr('exec cannot write interviews', 'exec', `update public.student_interviews set status='completed'`, [], 'permission denied');
  dash = (await as('mgr', `select public.get_operations_dashboard() d`))[0].d;
  const k = dash.kpis;
  const docCount = (await as('mgr', `select count(*)::int n, count(*) filter (where status='pending_upload')::int pu, count(*) filter (where status='approved')::int ap from student_documents`))[0];
  ok('kpi interviews', k.interviews_scheduled === 1);
  ok('kpi docs match table', k.docs_upload_pending === docCount.pu && k.docs_completed === docCount.ap);
  ok('kpi students', k.students_added === dash.students.length && dash.students.length === 6);
  ok('documents list = actionable kpis', dash.documents.length === k.docs_upload_pending + k.docs_in_review + k.docs_rejected);
  const row = dash.students.find((x) => x.id === s3.id);
  ok('overview row aggregates', row.payment_state === 'fully_paid' && row.eqe_status === 'not_started' && row.docs_pending_upload === 6 && row.next_step_name === 'Application Submitted');
  const execDash = (await as('exec2', `select public.get_operations_dashboard() d`))[0].d;
  ok('RLS scopes dashboard', execDash.kpis.students_added === k.students_added && execDash.students.length === dash.students.length);
  await expectErr('anon cannot read dashboard', 'anon', `select public.get_operations_dashboard()`, [], 'permission denied');
  await as('exec', `select public.update_interview_status($1,'completed','Good')`, [iv]);
  ok('completed interview drops from kpi', (await as('mgr', `select public.get_operations_dashboard() d`))[0].d.kpis.interviews_scheduled === 0);
}

// ---------------------------------------------------------------- 003 checks
{
  const arr = async (sid, code) => (await as('admin', `select required_document_codes r from student_steps where student_id=$1 and code=$2`, [sid, code]))[0].r;
  ok('003 backfilled legacy snapshot', !(await arr(legacyStudentId, 'EQE_ELIGIBLE')).includes('EQE_DOCUMENT') && (await arr(legacyStudentId, 'DEGREE_RECOGNITION_CLEARED')).includes('EQE_DOCUMENT'));
  const tpl = (await as('admin', `select code, required_document_codes r from workflow_step_templates where code in ('EQE_ELIGIBLE','DEGREE_RECOGNITION_CLEARED')`));
  ok('003 template moved', tpl.every((t) => (t.code === 'EQE_ELIGIBLE') !== t.r.includes('EQE_DOCUMENT')));

  // Drive a fresh student to Stage 3 and prove the new gate position.
  const uni = (await as('admin', `select id from universities where code='AVICENNA'`))[0].id;
  const [s4] = await as('exec', `insert into public.students (first_name, university_id) values ('Zoya', $1) returning id`, [uni]);
  const sid = s4.id;
  const stepId = async (code) => (await as('admin', `select id from student_steps where student_id=$1 and code=$2`, [sid, code]))[0].id;
  const feeId = async (code) => (await as('admin', `select id from student_fees where student_id=$1 and code=$2`, [sid, code]))[0].id;
  const docId = async (code) => (await as('admin', `select id from student_documents where student_id=$1 and code=$2`, [sid, code]))[0].id;
  const done = async (code, na = false, note = null) => as('exec', `select public.complete_student_step($1,$2,$3)`, [await stepId(code), na, note]);
  const payFull = async (code, amount) => { const f = await feeId(code); const t = (await as('exec', `select public.log_payment_transaction($1,$2,'upi',current_date,$3) id`, [f, amount, `${sid}/${f}/r.pdf`]))[0].id; await as('fin', `select public.verify_payment_transaction($1,'verified')`, [t]); };
  const approve = async (code) => { const d = await docId(code); await as('exec', `select public.register_document_upload($1,$2,'f.pdf')`, [d, `${sid}/${d}/v1-f.pdf`]); await as('exec2', `select public.review_document($1,'approved')`, [d]); };
  await payFull('ADMISSION_FEE', 50000);
  for (const c of ['APPLICATION_SUBMITTED','INTERVIEW_SCHEDULED','GRAMMAR_TEST_SCHEDULED','INTERVIEW_COMPLETED','GRAMMAR_TEST_COMPLETED','OFFER_LETTER_ISSUED']) await done(c);
  await done('BANK_LOAN_DOCUMENTS', true, 'Self-funded student');
  await done('DEMAND_NOTE_ISSUED'); await payFull('INSTALLMENT_1', 1950); await done('FIRST_INSTALLMENT_COMPLETED'); await done('ENROLLMENT_CONFIRMED');
  for (const c of ['PASSPORT','CLASS_10_MARKSHEET','CLASS_12_MARKSHEET','BIRTH_CERTIFICATE','AADHAAR_CARD','PAN_CARD','CONFIRMATION_LETTER']) await approve(c);
  await done('DOCUMENTS_VERIFIED');
  await done('EQE_ELIGIBLE');
  ok('EQE_ELIGIBLE completes without EQE document', (await as('admin', `select status from student_steps where id=$1`, [await stepId('EQE_ELIGIBLE')]))[0].status === 'completed');
  await expectErr('Degree recognition now needs EQE document', 'exec', `select public.complete_student_step($1)`, [await stepId('DEGREE_RECOGNITION_CLEARED')], 'DOCUMENT_APPROVAL_REQUIRED');
  await approve('EQE_DOCUMENT'); await done('DEGREE_RECOGNITION_CLEARED');
  ok('degree recognition completes after EQE doc approved', (await as('admin', `select status from student_steps where id=$1`, [await stepId('DEGREE_RECOGNITION_CLEARED')]))[0].status === 'completed');

  // passport_updated + audit trigger
  await as('exec', `update public.students set passport_updated = true, city = 'Delhi' where id=$1`, [sid]);
  const upd = (await as('exec', `select details from activity_logs where student_id=$1 and action='student.updated' order by id desc limit 1`, [sid]))[0];
  ok('profile edit audited', upd && upd.details.fields.includes('passport_updated') && upd.details.fields.includes('city'));
  await as('mgr', `update public.students set assigned_executive_id=$2 where id=$1`, [sid, U.exec2]);
  ok('reassignment audited', (await as('mgr', `select count(*)::int n from activity_logs where student_id=$1 and action='student.reassigned'`, [sid]))[0].n === 1);

  // status changes
  await expectErr('status needs note', 'mgr', `select public.set_student_status($1,'on_hold','x')`, [sid], 'NOTE_REQUIRED');
  await as('exec2', `select public.set_student_status($1,'on_hold','Family emergency')`, [sid]);
  await expectErr('on-hold freezes workflow', 'exec2', `select public.complete_student_step($1)`, [await stepId('MINISTRY_ENROLLMENT_APPROVAL')], 'STUDENT_INACTIVE');
  await as('mgr', `select public.set_student_status($1,'active','Back on track')`, [sid]);
  await expectErr('cannot set completed manually', 'mgr', `select public.set_student_status($1,'completed','Done now')`, [sid], 'INVALID_STATE');

  // reschedule
  const iv = (await as('exec2', `select public.schedule_student_interview($1,'grammar_test', now() + interval '1 day') id`, [sid]))[0].id;
  await as('exec2', `select public.reschedule_student_interview($1, now() + interval '4 days', 'Panel moved')`, [iv]);
  const moved = (await as('admin', `select scheduled_at > now() + interval '3 days' ok from student_interviews where id=$1`, [iv]))[0].ok;
  ok('interview rescheduled', moved);
  await expectErr('reschedule into past blocked', 'exec2', `select public.reschedule_student_interview($1, now() - interval '2 days')`, [iv], 'INVALID_DATE');
}

// Refund a completed visa holder with a verified first installment and open documents.
const mark = `select public.mark_student_refunded($1,900,'USD',current_date,'UPI',$2,'UTR7',null,$3) id`;
const receipt = st.id + '/refunds/sample.pdf';
await as('exec2', "insert into storage.objects(bucket_id,name) values ('payment-receipts',$1)", [receipt]);
await expectErr('refund requires a reason','exec',mark,[st.id,'  ',receipt],'REASON_REQUIRED');
await expectErr('receipt must belong to student','exec',mark,[st.id,'Duplicate record','other/refunds/file'],'INVALID_RECEIPT');
const before = (await as('exec2','select get_operations_dashboard() d'))[0].d;
const [refund] = await as('exec2',mark,[st.id,'Enrollment cancelled',receipt]);
await expectErr('duplicate refund blocked','fin',mark,[st.id,'Duplicate',null],'INVALID_STATE');
await expectErr('status action cannot bypass restoration','mgr',"select set_student_status($1,'active','Manual override')",[st.id],'INVALID_STATE');
const after = (await as('fin','select get_operations_dashboard() d'))[0].d;
const roster = after.kpi_roster;
ok('dashboard roster contains unique students and matches total',
  new Set(roster.map(row => row.id)).size === roster.length && roster.length === after.kpis.students_added);
ok('first installment drill-down matches paid KPI',
  roster.filter(row => row.paid_first).length === after.kpis.paid_first
    && roster.some(row => row.id === st.id && row.paid_first && row.amount_paid === 1950 && row.installment_currency === 'USD' && row.paid_at));
ok('visa drill-down matches visa KPI',
  roster.filter(row => row.visa_received).length === after.kpis.visa_received && roster.some(row => row.id === st.id && row.visa_received));
ok('refund drill-down matches refund KPI and preserves context',
  roster.filter(row => row.status === 'refunded').length === after.kpis.refunded
    && roster.some(row => row.id === st.id && row.refund_amount === 900 && row.refund_currency === 'USD'
      && row.refund_date && row.refund_reason === 'Enrollment cancelled'));
ok('refund register snapshot includes passport search field',
  (await as('exec','select get_current_refunds() r'))[0].r.some(row => row.student_id === st.id && row.passport_number === 'P1234567'));
ok('total includes refunded student', after.kpis.students_added===before.students.length && after.kpis.refunded===1);
ok('paid first includes all verified paid first fees', after.kpis.paid_first===Number((await as('exec',"select count(distinct student_id) n from student_fees where code='INSTALLMENT_1' and status='paid'"))[0].n));
ok('visa milestone retained', after.kpis.visa_received===1 && after.kpis.refund_totals.USD===900);
ok('refunded student excluded from operational lists', !after.students.some(r=>r.id===st.id) && ['documents','pending_payments','interviews'].every(key=>after[key].every(r=>r.student_id!==st.id)));
ok('active ledger includes receipt and actor',(await as('mgr','select * from v_current_refunds where id=$1',[refund.id])).some(r=>r.refunded_by===U.exec2 && r.receipt_path===receipt));
await expectErr('restore reason required','mgr','select restore_refunded_student($1,$2)',[st.id,' '],'REASON_REQUIRED');
await db.query('update profiles set is_active=false where id=$1',[U.exec2]);
for (const who of ['anon','exec2']) {
  for (const table of ['students','profiles','student_refunds','v_current_refunds','countries','storage.objects']) {
    if(who==='anon') await expectErr('anon denied '+table,who,'select * from '+table,[],'permission denied');
    else ok('inactive cannot read '+table,(await as(who,'select * from '+table)).length===0);
  }
  await expectErr(who+' blocked refund',who,mark,[legacyStudentId,'Test',null],who==='anon'?'permission denied':'FORBIDDEN');
  await expectErr(who+' blocked restoration',who,'select restore_refunded_student($1,$2)',[st.id,'Correction'],who==='anon'?'permission denied':'FORBIDDEN');
  await expectErr(who+' blocked settings',who,"insert into countries(code,name) values ('ZZ','Test')",[],'');
}
await as('fin','select restore_refunded_student($1,$2)',[st.id,'Recorded in error']);
await expectErr('repeat restoration blocked','fin','select restore_refunded_student($1,$2)',[st.id,'Correction'],'INVALID_STATE');
const [history] = await as('exec','select * from student_refunds where id=$1',[refund.id]);
ok('restore preserves attribution',!history.is_active && history.restored_at && history.restored_by===U.fin && history.restore_reason==='Recorded in error');
ok('refund and restoration audited',(await as('exec',"select * from activity_logs where entity_id=$1 and action in ('student.refunded','student.restored')",[refund.id])).length===2);
const restored=(await as('exec','select get_operations_dashboard() d'))[0].d;
ok('restored student back in queues',restored.students.some(r=>r.id===st.id && r.status==='active') && restored.kpis.refunded===0);
for (const who of ['exec','fin','mgr','admin']) {
  await as(who,"insert into countries(code,name) values ('ZZ','Test')");
  await as(who,"update countries set name='Updated' where code='ZZ'");
  await as(who,"delete from countries where code='ZZ'");
}

// Exercise the same cross-owner workflow under every displayed role.
for (const actor of ['exec','fin','mgr','admin']) {
  const [s] = await as('mgr', "insert into students(first_name,university_id) values ('Matrix',$1) returning id,student_code",[uni]);
  const [f] = await as(actor,'select id from student_fees where student_id=$1 and is_gate',[s.id]);
  const recordPayment = async amount => (await as(actor,
    "select log_payment_transaction($1,$2,'upi',current_date,$3) id",[f.id,amount,s.id+'/'+f.id+'/receipt.pdf']))[0].id;
  await verify(actor,await recordPayment(100),'rejected','Incorrect receipt');
  await verify(actor,await recordPayment(50000));
  await as(actor,"update students set city='Pune',assigned_executive_id=$2 where id=$1",[s.id,U[actor]]);
  await as(actor,"select set_student_status($1,'on_hold','Temporary pause')",[s.id]);
  await as(actor,"select set_student_status($1,'active','Resume workflow')",[s.id]);
  const [step] = await as(actor,"select id from student_steps where student_id=$1 and code='APPLICATION_SUBMITTED'",[s.id]);
  await as(actor,"select complete_student_step($1)",[step.id]);
  const [doc] = await as(actor,"select request_additional_document($1,'Missing record') id",[s.id]);
  const path=s.id+'/'+doc.id+'/v1.pdf';
  await as(actor,"insert into storage.objects(bucket_id,name) values ('student-documents',$1)",[path]);
  await as(actor,"select register_document_upload($1,$2,'v1.pdf')",[doc.id,path]);
  await as(actor,"select review_document($1,'rejected','Wrong document')",[doc.id]);
  const [interview] = await as(actor,"select schedule_student_interview($1,'interview',now()+interval '2 days') id",[s.id]);
  await as(actor,"select reschedule_student_interview($1,now()+interval '1 day')",[interview.id]);
  const [marked] = await as(actor,mark,[s.id,'Cancellation',null]);
  const snapshot=(await as(actor,'select get_operations_dashboard() d'))[0].d;
  ok(actor+' queues exclude rejected request and scheduled interview', !snapshot.documents.some(d=>d.id===doc.id) && !snapshot.interviews.some(i=>i.id===interview.id));
  ok(actor+' global lookup finds refunded student',(await as(actor,'select * from search_students($1)',[s.student_code]))[0]?.status==='refunded');
  ok(actor+' current register includes refund',(await as(actor,'select get_current_refunds() r'))[0].r.some(r=>r.id===marked.id));
  await as(actor,"select restore_refunded_student($1,'Data correction')",[s.id]);
  await as(actor,"select update_interview_status($1,'completed')",[interview.id]);
  const second=s.id+'/'+doc.id+'/v2.pdf';
  await as(actor,"insert into storage.objects(bucket_id,name) values ('student-documents',$1)",[second]);
  await as(actor,"select register_document_upload($1,$2,'v2.pdf')",[doc.id,second]);
  await as(actor,"select review_document($1,'approved')",[doc.id]);
  ok(actor+' restored student can be refunded again',(await as(actor,mark,[s.id,'Final refund',null]))[0].id!==marked.id);
  ok(actor+' history retained',(await as(actor,'select id from student_refunds where student_id=$1',[s.id])).length===2);
}

const blockedOperations = [
  ["select complete_student_step($1)",[st.id]],
  ["select log_payment_transaction($1,1,'upi',current_date,'file')",[st.id]],
  ["select verify_payment_transaction($1,'verified')",[t1]],
  ["select register_document_upload($1,'file','file')",[st.id]],
  ["select review_document($1,'approved')",[st.id]],
  ["select request_additional_document($1,'File')",[st.id]],
  ["select set_student_status($1,'active','Request')",[st.id]],
  ["select schedule_student_interview($1,'interview',now())",[st.id]],
  ["select update_interview_status($1,'completed')",[st.id]],
  ["select reschedule_student_interview($1,now())",[st.id]],
  ["select admin_set_profile_role($1,'super_admin')",[U.exec]],
  ["select get_student_gatekeeper_summary($1)",[st.id]],
  ["insert into students(first_name,university_id) values ('Blocked',$1)",[uni]],
  ["insert into storage.objects(bucket_id,name) values ('payment-receipts',$1)",[receipt]],
];
for (const actor of ['anon','exec2']) {
  for (const [sql,params] of blockedOperations) await expectErr(actor+' denied '+sql,actor,sql,params,'');
}
await expectErr('refund table writes require RPC','exec','delete from student_refunds',[],'permission denied');
await expectErr('refund amount must be positive','fin',"select mark_student_refunded($1,0,'USD',current_date,'Cash','Cancellation')",[legacyStudentId],'check constraint');
await expectErr('status action cannot create refund','fin',"select set_student_status($1,'refunded','Cancellation')",[legacyStudentId],'INVALID_STATE');

const [gateFee] = await as('fin','select id from student_fees where student_id=$1 and is_gate',[legacyStudentId]);
await as('fin',"select log_payment_transaction($1,500,'upi',current_date,$2)",[gateFee.id,legacyStudentId+'/'+gateFee.id+'/utr.pdf']);
const dashboard = async () => (await as('mgr','select get_operations_dashboard() d'))[0].d;
const queued = await dashboard();
ok('pending Gate 0 and receipt visible before refund', queued.students.some(s=>s.id===legacyStudentId && s.payment_state==='gate0_pending') && queued.pending_payments.some(t=>t.student_id===legacyStudentId));
await as('fin',mark,[legacyStudentId,'Early withdrawal',null]);
const removed = await dashboard();
ok('refund removes Gate 0 and receipt from active queues',!removed.students.some(s=>s.id===legacyStudentId) && !removed.pending_payments.some(t=>t.student_id===legacyStudentId));
await as('fin',"select restore_refunded_student($1,'Correction')",[legacyStudentId]);
const returned = await dashboard();
ok('restoration reopens pending work',returned.pending_payments.some(t=>t.student_id===legacyStudentId));

// Finance shares the workflow ledger, retaining the recorded date and each currency.
const finance = async (actor = 'exec') => (await as(actor, 'select public.get_finance_dashboard() snapshot'))[0].snapshot;
const [financeStudent] = await as('exec', "insert into students(first_name, university_id) values ('Finance fixture',$1) returning id", [uni]);
const financeGate = (await finance()).fees.find(item => item.student_id === financeStudent.id && item.is_gate);
const recordFinance = async (amount, date) => (await as('mgr',
  "select log_payment_transaction($1,$2,'upi',$3,$4,'FINANCE-QA') id",
  [financeGate.id, amount, date, financeStudent.id + '/' + financeGate.id + '/proof.pdf']))[0].id;
const [{ first_day, second_day }] = await as('mgr', 'select (current_date - 2)::text first_day, (current_date - 1)::text second_day');
const verifiedFinance = await recordFinance(20000, first_day);
await verify('mgr', verifiedFinance);
const pendingFinance = await recordFinance(10000, second_day);
const snapshot = await finance('fin');
const dueFee = snapshot.fees.find(item => item.id === financeGate.id);
ok('finance balances track verified, pending and due-now amounts separately',
  dueFee.amount === 50000 && dueFee.amount_paid === 20000 && dueFee.pending === 10000 && dueFee.balance === 30000 && dueFee.due_now);
ok('locked installments are available for forecasting', snapshot.fees.some(item =>
  item.student_id === financeStudent.id && item.currency === 'USD' && item.status === 'locked' && item.balance > 0 && !item.due_now));
const financeEntries = snapshot.transactions.filter(item => [verifiedFinance, pendingFinance, t1].includes(item.id)
  || (item.student_id === st.id && item.currency === 'USD' && item.status === 'verified'));
const verifiedTotals = Object.groupBy(financeEntries.filter(item => item.status === 'verified'), item => item.currency);
ok('finance verified INR and USD remain separate', verifiedTotals.INR.reduce((sum, item) => sum + item.amount, 0) === 70000
  && verifiedTotals.USD.reduce((sum, item) => sum + item.amount, 0) === 8575);
const daily = Object.groupBy(financeEntries.filter(item => item.student_id === financeStudent.id), item => item.paid_on);
ok('finance groups by recorded payment date with review metadata',
  daily[first_day].length === 1 && daily[first_day][0].status === 'verified'
  && daily[first_day][0].verified_by_name && daily[second_day].length === 1 && daily[second_day][0].status === 'pending_verification');
const [financeRefund] = await as('fin', mark, [financeStudent.id, 'Finance fixture refund', null]);
const refundedFinance = await finance();
ok('finance retains refunded transactions and excludes their receivables',
  refundedFinance.transactions.some(item => item.id === pendingFinance)
  && !refundedFinance.fees.some(item => item.student_id === financeStudent.id && item.due_now)
  && refundedFinance.students.some(item => item.id === financeStudent.id && item.status === 'refunded')
  && refundedFinance.refunds.some(item => item.student_id === financeStudent.id && item.amount === 900 && item.currency === 'USD' && item.refund_date));
await as('fin', "select restore_refunded_student($1,'Finance fixture restored')", [financeStudent.id]);
ok('finance excludes corrected refunds and reopens receivables', !!financeRefund.id && (await finance()).fees.some(item => item.id === financeGate.id && item.due_now)
  && !(await finance()).refunds.some(item => item.student_id === financeStudent.id));
await expectErr('anon cannot read finance','anon','select public.get_finance_dashboard()',[],'permission denied');
await expectErr('inactive staff cannot read finance','exec2','select public.get_finance_dashboard()',[],'FORBIDDEN');

// 007: new enrollments and pre-migration records use isolated, immutable template snapshots.
{
const checklist = id => as('exec','select * from student_dms_items where student_id=$1 order by sort_order,id',[id]);
const legacyItems = await checklist(legacyStudentId);
const newDmsStudent = async name => (await as('exec', "insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '20 years')::date,'Goa') returning id",[name,uni]))[0].id;
const subject = await newDmsStudent('DMS');
const initial = await checklist(subject);
const stages007 = await as('exec','select * from dms_stage_templates order by sort_order');
ok('six document stages backfilled and provisioned',stages007.length===6 && legacyItems.length===50 && initial.length===50 && !initial.some(i=>legacyItems.some(j=>j.id===i.id)));
const dimensions = stages007.map(s=>['student','university','travco_internal'].map(tab=>initial.filter(i=>i.stage_number===s.stage_number && i.tab_category===tab).length));
ok('all eighteen stage/category defaults including empty tabs',JSON.stringify(dimensions)===JSON.stringify([[15,2,1],[2,0,1],[1,9,0],[8,0,1],[2,0,0],[2,3,3]]));
const denominator = rows=>rows.filter(i=>!i.is_folder && !i.is_optional && i.status!=='not_applicable').length;
ok('adult Goa resident excludes three conditional leaves and folder',denominator(initial)===43);
await as('exec',"update students set date_of_birth=current_date-interval '15 years',state='Maharashtra' where id=$1",[subject]);
const collection=initial.find(i=>i.title==='Document Collection');
const children=initial.filter(i=>i.parent_item_id===collection.id);
ok('Document Collection contains eleven required uploads and two optional parent passports',collection.is_folder
  && children.filter(i=>!i.is_optional && i.requires_upload).length===11
  && children.filter(i=>i.is_optional).map(i=>i.title).sort().join('|')==="Father's Passport|Mother's Passport");
const applicable = await checklist(subject);
ok('minor outside Goa restores three pending tasks',denominator(applicable)===46 && applicable.filter(i=>i.condition_rule!=='none').every(i=>i.status==='pending'));
const editSql="select edit_admission_item($1,$2,$3::jsonb)";
const edit=async (item,changes)=>as('fin',editSql,[item.student_id,item.id,JSON.stringify(changes)]);
const state=async id=>(await as('exec','select get_student_dms($1) snapshot',[id]))[0].snapshot;
const activation=initial.find(i=>i.is_activation_payment);
ok('unified fresh enrollment has six locked stages',(await state(subject)).stages.length===6 && (await state(subject)).stages.every(s=>s.status==='locked'));
await expectErr('locked checklist cannot be edited','fin',editSql,[subject,activation.id,'{"status":"completed"}'],'STAGE_LOCKED');
const admissionFee=(await as('exec',"select id from student_fees where student_id=$1 and is_gate",[subject]))[0].id;
const activationTxn=async amount=>(await as('exec',"select log_payment_transaction($1,$2,'upi',current_date,$3) id",[admissionFee,amount,subject+'/'+admissionFee+'/'+amount+'.pdf']))[0].id;
await verify('fin',await activationTxn(100));
ok('partial verified payment leaves all stages locked',(await state(subject)).stages.every(s=>s.status==='locked'));
await verify('fin',await activationTxn(49900));
const activated=await state(subject);
ok('verified admission fee unlocks stage 01 and completes payment item',activated.stages[0].status==='in_progress'
  && activated.stages[0].completed_items===1 && activated.items.find(i=>i.id===activation.id).status==='completed');
const backfilled = await state(preUnifiedStudentId);
ok('migration backfills verified activation and preserves existing DMS files',backfilled.progress.activated
  && backfilled.stages[0].status === 'in_progress'
  && backfilled.items.some(i=>i.is_activation_payment && i.status==='completed')
  && backfilled.files.some(f=>f.id===preUnifiedFileId && f.is_current));
await expectErr('activation task follows payments only','fin',editSql,[subject,activation.id,'{"status":"pending"}'],'PAYMENT_REQUIRED');
async function completeWithFile(item) {
  const path='dms/'+subject+'/stage-'+item.stage_number+'/'+item.tab_category+'/'+item.id+'/'+crypto.randomUUID()+'-completion.pdf';
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  await as('exec',"select register_dms_file($1,$2,'completion.pdf','application/pdf',123)",[item.id,path]);
  await edit(item,{status:'completed'});
}
await expectErr('mandatory registration documents cannot be skipped','fin',editSql,[subject,children.find(i=>!i.is_optional).id,'{"status":"not_applicable"}'],'REQUIRED_DOCUMENT');
for (const stageNumber of [1,2,3]) {
  const pending=initial.filter(i=>i.stage_number===stageNumber && !i.is_folder && !i.is_activation_payment && !i.is_optional);
  const required=stageNumber===1?pending.filter(i=>i.parent_item_id===collection.id):pending.slice(0,1);
  if(stageNumber===2) {
    await expectErr('required upload guards completion','fin',editSql,[subject,required[0].id,'{"status":"completed"}'],'FILE_REQUIRED');
  }
  for(const item of pending.filter(i=>!required.includes(i))) await edit(item,{status:'not_applicable'});
  for(const item of required) await completeWithFile(item);
  const result=await state(subject);
  ok('stage '+stageNumber+' completion unlocks the next stage',result.stages[stageNumber-1].status==='completed'
    && result.stages[stageNumber].status==='in_progress');
  if(stageNumber===1) ok('optional passports stay pending and do not block Stage 02',result.stages[0].progress_pct===100
    && result.stages[0].applicable_items===12 && result.items.filter(i=>i.is_optional).every(i=>i.status==='pending')
    && !result.files.some(file=>children.some(item=>item.is_optional && item.id===file.dms_item_id)));
}
const noc=applicable.find(i=>i.title==='NOC');
const pathFor = i=>'dms/'+i.student_id+'/stage-'+i.stage_number+'/'+i.tab_category+'/'+i.id+'/'+crypto.randomUUID()+'-file.pdf';
const store = path=>as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
const registerSql="select register_dms_file($1,$2,'file.pdf','application/pdf',123,$3) id";
const attachment=async (item,previous=null)=>{
  const path=pathFor(item);
  await store(path);
  return (await as('exec',registerSql,[item.id,path,previous]))[0].id;
};
const oldFile=await attachment(noc);
const siblingFile=await attachment(noc);
const newFile=await attachment(noc,oldFile);
const history=await as('fin','select * from student_dms_files where dms_item_id=$1',[noc.id]);
ok('independent current files, linked replacement and uploader attribution',history.length===3 && history.filter(f=>f.is_current).length===2
  && history.find(f=>f.id===oldFile).replaced_by_file_id===newFile && history.find(f=>f.id===newFile).version_number===2
  && history.find(f=>f.id===siblingFile).version_number===1 && history.every(f=>f.uploaded_by===U.exec));
const stalePath=pathFor(noc); await store(stalePath);
await expectErr('stale replacement rejected','exec',registerSql,[noc.id,stalePath,oldFile],'already changed');
await expectErr('cross-student file registration rejected','exec',registerSql,[legacyItems[0].id,stalePath,null],'STAGE_LOCKED');
await expectErr('cross-student path blocked at upload','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[pathFor(noc).replace(subject,legacyStudentId)],'row-level security');
await edit(noc,{status:'completed',assigned_to:U.exec,remarks:'Reviewed'});
await as('exec',"update students set date_of_birth=current_date-interval '20 years',state=' Goa ' where id=$1",[subject]);
ok('excluded completed document keeps its files and prior completion',(await checklist(subject)).some(i=>i.id===noc.id && i.status==='not_applicable' && i.completed_before_exclusion));
for(const item of applicable.filter(i=>i.stage_number===4 && !i.is_folder && i.condition_rule==='none')) await edit(item,{status:'not_applicable'});
const adultStage=await state(subject);
ok('conditional counts advance the stage and match the shared totals',adultStage.stages[3].status==='completed' && adultStage.stages[4].status==='in_progress'
  && adultStage.stages[3].completed_items===0 && adultStage.stages[3].applicable_items===0
  && adultStage.progress.completed_items===adultStage.stages.reduce((total,s)=>total+s.completed_items,0)
  && adultStage.progress.applicable_items===denominator(adultStage.items)
  && adultStage.progress.progress_pct===Math.round(100*adultStage.progress.completed_items/adultStage.progress.applicable_items));
await as('exec',"update students set date_of_birth=current_date-interval '15 years',state='Maharashtra' where id=$1",[subject]);
const reopened=await state(subject);
ok('newly applicable tasks reopen stage 04 and relock stage 05',reopened.stages[3].status==='in_progress'
  && reopened.stages[3].applicable_items===3 && reopened.stages[3].progress_pct===33 && reopened.stages[4].status==='locked');
await as('exec',"update students set date_of_birth=current_date-interval '20 years',state=' Goa ' where id=$1",[subject]);
ok('status and file changes audited',(await as('fin',"select action from activity_logs where student_id=$1 and action like 'dms.%'",[subject])).filter(a=>a.action==='dms.uploaded').length===15
 && (await as('fin',"select distinct action from activity_logs where student_id=$1 and action in ('dms.replaced','dms.status_updated')",[subject])).length===2);
await as('fin',"update dms_item_templates set title='Updated NOC',is_active=false where id=$1",[noc.template_item_id]);
await as('fin',"update dms_stage_templates set short_name='Revised' where stage_number=4");
await as('fin',"select move_dms_template('stage',$1,-1)",[stages007[3].id]);
const future=await newDmsStudent('Future DMS');
ok('future enrollments reflect template changes',(await checklist(future)).length===49 && (await as('exec','select dms_stages from students where id=$1',[future]))[0].dms_stages[2].short_name==='Revised');
ok('existing headings, checklist and file history preserved',(await checklist(subject)).some(i=>i.title==='NOC' && i.completed_before_exclusion && i.stage_short_name==='Visa Application')
 && (await as('exec','select id from student_dms_files where dms_item_id=$1',[noc.id])).length===3);
for(const table of ['dms_stage_templates','dms_item_templates','student_dms_items','student_dms_files']) {
  await expectErr('anonymous blocked from '+table,'anon','select * from '+table,[],'permission denied');
  ok('inactive blocked from '+table,(await as('exec2','select * from '+table)).length===0);
}
await expectErr('anonymous cannot register files','anon',registerSql,[noc.id,stalePath,null],'permission denied');
await expectErr('inactive cannot register files','exec2',registerSql,[noc.id,stalePath,null],'Active staff required');
await expectErr('inactive cannot upload to DMS','exec2',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[pathFor(noc)],'row-level security');
ok('storage permits active staff only to read document history',(await as('mgr','select id from storage.objects where name=$1',[history[0].storage_path])).length===1
 && (await as('exec2','select id from storage.objects where name=$1',[history[0].storage_path])).length===0);
await expectErr('anonymous cannot read the DMS snapshot','anon','select get_student_dms($1)',[subject],'permission denied');
const snapshot=async who=>(await as(who,'select get_student_dms($1) result',[subject]))[0].result;
ok('RLS snapshot isolates files and items', (await snapshot('mgr')).files.length===16 && (await snapshot('mgr')).items.every(i=>i.student_id===subject)
  && (await snapshot('exec2')).items.length===0 && (await snapshot('exec2')).files.length===0);
await expectErr('inactive cannot edit checklist','exec2',editSql,[subject,noc.id,'{}'],'FORBIDDEN');
await expectErr('anonymous cannot select stage progress','anon','select * from student_stage_progress',[],'permission denied');
ok('inactive sees no stage progress',(await as('exec2','select * from student_stage_progress')).length===0);
await expectErr('inactive cannot create template','exec2',"insert into dms_stage_templates(stage_number,code,short_name,full_name) values(99,'NO','No','No')",[],'row-level security');
await as('exec',"update students set date_of_birth=((now() at time zone 'Asia/Kolkata')::date - interval '18 years')::date,is_minor_override=true where id=$1",[subject]);
const override = (await checklist(subject)).filter(i=>i.condition_rule==='minor_only');
ok('override at age eighteen restores completed NOC and requires Power of Attorney',
  override.some(i=>i.title==='NOC' && i.status==='completed') && override.some(i=>i.title==='Power of Attorney' && i.status==='pending'));
await as('exec',"update students set is_minor_override=false,state='Kerala' where id=$1",[subject]);
const outsider = await checklist(subject);
ok('state and override changes update Stage 04 automatically', outsider.filter(i=>i.condition_rule==='minor_only').every(i=>i.status==='not_applicable')
  && outsider.some(i=>i.title==='Letter of Authority' && i.status==='pending')
  && !(await as('exec','select is_goa_resident from students where id=$1',[subject]))[0].is_goa_resident);
await as('exec',"update students set state=' GOA ' where id=$1",[subject]);
ok('Goa is normalized and excludes Letter of Authority',
  (await checklist(subject)).some(i=>i.title==='Letter of Authority' && i.status==='not_applicable')
  && (await as('exec','select is_goa_resident from students where id=$1',[subject]))[0].is_goa_resident);
}

// Apply 010 after the 007–009 lifecycle, so its backfill exercises real populated snapshots.
{
const existing = (await as('exec',"select id from students where first_name='DMS'"))[0].id;
const readDms = async (id, user='exec') => (await as(user,'select get_student_dms($1) result',[id]))[0].result;
const registrationSql = "select register_dms_file($1,$2,'file.pdf','application/pdf',123,$3) id";
async function uploadDms(item, {kind='original', replace=null}={}) {
  const prefix = kind==='apostille'?'apostille-':'';
  const path = `dms/${item.student_id}/stage-${item.stage_number}/${item.tab_category}/${item.id}/${prefix}${crypto.randomUUID()}-test.pdf`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return (await as('exec',registrationSql,[item.id,path,replace]))[0].id;
}
const prior = await readDms(existing);
const paymentProof = prior.items.find(i=>i.title==='Payment Proof');
await as('exec',"select edit_admission_item($1,$2,'{\"status\":\"pending\"}')",[existing,paymentProof.id]);
const priorProof = await uploadDms(paymentProof);
const flightBooking = prior.items.find(i=>i.title==='Flight Booking – Travco');
// A pre-migration archived file fixture may be present even if its stage is now locked.
const archivedPath=`dms/${existing}/stage-6/travco_internal/${flightBooking.id}/${crypto.randomUUID()}-archive.pdf`;
await db.query("insert into storage.objects(bucket_id,name) values ('student-documents',$1)",[archivedPath]);
const archivedFile=(await db.query("insert into student_dms_files(dms_item_id,student_id,file_name,storage_path,mime_type,file_size,uploaded_by) values($1,$2,'archive.pdf',$3,'application/pdf',50,$4) returning id",
  [flightBooking.id,existing,archivedPath,U.exec])).rows[0].id;
const migration010 = migrationFiles.find(name => name.startsWith('010'));
const sql010 = fs.readFileSync(new URL(migration010,migrationsDir),'utf8');
await db.exec(sql010);
console.log('applied',migration010);
const before010Rerun=await readDms(existing);
await db.exec(sql010);
ok('010 can be reapplied without changing snapshots, versions or progress',JSON.stringify(before010Rerun)===JSON.stringify(await readDms(existing)));
const migration011 = migrationFiles.find(name => name.startsWith('011'));
const sql011 = fs.readFileSync(new URL(migration011,migrationsDir),'utf8');
await db.exec(sql011);
console.log('applied',migration011);
const migrated=await readDms(existing);
const labels=['Onboarding','Payment Processing','Documentation','Visa Application','Visa Approval','Pre-Departure'];
ok('all six names align in stage templates, snapshots, and progress',
  (await as('exec','select short_name,full_name from dms_stage_templates order by stage_number')).every((s,index)=>s.short_name===labels[index] && s.full_name===labels[index])
  && migrated.stages.every((s,index)=>s.full_name===labels[index] && s.short_name===labels[index])
  && migrated.items.every(i=>i.stage_full_name===labels[i.stage_number-1] && i.stage_short_name===labels[i.stage_number-1]));
const moved = (title,stage,tab)=>migrated.items.some(i=>i.title===title && i.stage_number===stage && i.tab_category===tab && !i.is_archived);
ok('checklist item names and tabs are updated in place',moved('First Instalment Receipt',2,'student') && moved('Payment Proof',2,'travco_internal')
  && !moved('Payment Proof',2,'student') && moved('EQE Application',3,'travco_internal') && !moved('EQE Application',3,'university')
  && moved('Visa Payment Receipt',5,'travco_internal') && !moved('Affidavit',4,'student')
  && migrated.items.some(i=>i.id===paymentProof.id && i.status==='completed')
  && migrated.files.some(f=>f.id===priorProof && f.dms_item_id===paymentProof.id && f.storage_path.includes('/student/')));
ok('retired Pre-Departure records keep files and the active tab contains exactly five named items',
  migrated.items.filter(i=>i.stage_number===6 && i.tab_category==='student' && !i.is_archived).map(i=>i.title).sort().join('|')===
    ['Second Instalment Receipt','Hostel Receipt','TRC Payment Receipt','Flight Ticket','Documentation Payment Receipt'].sort().join('|')
  && !migrated.items.some(i=>i.stage_number===6 && i.tab_category==='travco_internal' && !i.is_archived)
  && migrated.files.some(f=>f.id===archivedFile && f.dms_item_id===flightBooking.id)
  && (await as('fin','select id from storage.objects where name=$1',[archivedPath])).length===1);

const onboarding=await readDms(preUnifiedStudentId);
const passport=onboarding.items.find(i=>i.special_kind==='student_passport');
const other=onboarding.items.find(i=>i.title==='Birth Certificate');
const editSql="select edit_admission_item($1,$2,$3::jsonb)";
await expectErr('only passport can be set in progress','exec',editSql,[other.student_id,other.id,'{"status":"in_progress"}'],'INVALID_STATE');
await as('exec',editSql,[passport.student_id,passport.id,'{"status":"in_progress"}']);
ok('passport can be in progress before upload',(await readDms(passport.student_id)).items.find(i=>i.id===passport.id).status==='in_progress');
await uploadDms(passport);
await uploadDms(other);
ok('original upload atomically completes passport and ordinary documents',
  (await readDms(passport.student_id)).items.filter(i=>[passport.id,other.id].includes(i.id)).every(i=>i.status==='completed'));
await expectErr('uploaded passport cannot be reset','exec',editSql,[passport.student_id,passport.id,'{"status":"pending"}'],'INVALID_STATE');

// Old manually skipped documents without an upload are pending again in the automatic workflow.
for (const stageNumber of [1,2,3,4]) {
  const stage = await readDms(existing);
  for (const item of stage.items.filter(i=>i.stage_number===stageNumber && !i.is_archived && !i.is_folder
    && !i.is_optional && !i.is_activation_payment && i.special_kind!=='name_diversion' && i.status==='pending')) {
    await uploadDms(item);
  }
}
const divers=migrated.items.find(i=>i.special_kind==='name_diversion');
const personSql='select set_name_diversion_person($1,$2,$3,$4) id';
const selectPerson=(person,selected)=>as('exec',personSql,[existing,divers.id,person,selected]);
await expectErr('inactive users cannot add a person','exec2',personSql,[existing,divers.id,'Father',true],'FORBIDDEN');
const child=(await selectPerson('Child',true))[0].id;
const mother=(await selectPerson('Mother',true))[0].id;
ok('Name Diversion selection is additive and repeatable',child!==mother && (await selectPerson('Child',true))[0].id===child);
await selectPerson('Father',true);
await selectPerson('Father',false);
let active=await readDms(existing);
const childItem=active.items.find(i=>i.id===child);
const motherItem=active.items.find(i=>i.id===mother);
const childFile=await uploadDms(childItem);
const childReplacement=await uploadDms(childItem,{replace:childFile});
active=await readDms(existing);
ok('a person completes independently with its own version history',
  active.items.find(i=>i.id===child).status==='completed' && active.items.find(i=>i.id===mother).status==='pending'
  && active.items.find(i=>i.id===divers.id).status==='pending' && !active.items.some(i=>i.parent_item_id===divers.id && i.person==='Father')
  && active.files.some(f=>f.id===childFile && !f.is_current && f.replaced_by_file_id===childReplacement));
await expectErr('a person with uploaded files cannot be removed','fin',personSql,[existing,divers.id,'Child',false],'INVALID_STATE');
await uploadDms(motherItem);
const beforeApostille=await readDms(existing);
ok('Name Diversion completes after both selected people upload',beforeApostille.items.find(i=>i.id===divers.id).status==='completed');

const marksheets=beforeApostille.items.filter(i=>i.special_kind==='marksheet' && i.stage_number===1);
ok('two original marksheet records with no Stage 04 duplicates',marksheets.length===2
  && !beforeApostille.items.some(i=>i.stage_number===4 && i.special_kind==='marksheet'));
const stageFourLockedNext = (snapshot, remaining) => {
  const visa = snapshot.stages[3];
  return visa.status === 'in_progress' && snapshot.stages[4].status === 'locked'
    && visa.applicable_items - visa.completed_items === remaining
    && snapshot.apostilles.filter(slot=>!slot.completed).length === remaining;
};
ok('all other Stage 04 tasks complete and Stage 05 is locked with both apostilles pending',
  stageFourLockedNext(beforeApostille,2) && beforeApostille.apostilles.map(slot=>slot.grade).join(',')==='10,12');

for (const sheet of marksheets) {
  const original=beforeApostille.files.find(f=>f.dms_item_id===sheet.id && f.file_kind==='original' && f.is_current);
  const apostille=await uploadDms(sheet,{kind:'apostille'});
  const second=await uploadDms(sheet,{kind:'apostille',replace:apostille});
  const current=await readDms(existing);
  if (current.apostilles.filter(slot=>slot.completed).length===1) {
    ok('one uploaded apostille leaves Stage 05 locked',stageFourLockedNext(current,1));
  }
  ok(sheet.title+' retains original and separate apostille lineage',current.items.find(i=>i.id===sheet.id).apostille_status==='apostille'
    && current.files.some(f=>f.id===original.id && f.is_current && f.file_kind==='original')
    && current.files.some(f=>f.id===second && f.dms_item_id===sheet.id && f.is_current && f.file_kind==='apostille')
    && current.files.some(f=>f.id===apostille && f.replaced_by_file_id===second && !f.is_current));
}
const result=await readDms(existing);
ok('apostilles add two completed tasks only to Stage 04',result.stages[3].completed_items===beforeApostille.stages[3].completed_items+2
  && result.stages[3].applicable_items===beforeApostille.stages[3].applicable_items
  && result.stages[0].completed_items===beforeApostille.stages[0].completed_items
  && result.stages[3].status==='completed' && result.stages[4].status==='in_progress');

const fresh=(await as('exec',"insert into students(first_name,university_id,state) values('After 010',$1,'Goa') returning id",[uni]))[0].id;
const freshDms=await readDms(fresh);
ok('new enrollments get the renamed stages, revised templates and apostille references',
  freshDms.stages.every((s,index)=>s.full_name===labels[index])
  && freshDms.items.filter(i=>i.stage_number===1 && i.special_kind==='marksheet').length===2
  && freshDms.items.filter(i=>i.stage_number===6 && i.tab_category==='student').length===5
  && !freshDms.items.some(i=>i.title==='Affidavit' || (i.stage_number===6 && i.tab_category==='travco_internal')));
const tenth = result.apostilles.find(slot=>slot.grade===10);
const currentTenthFile = result.files.find(file=>file.dms_item_id===tenth.item_id && file.file_kind==='apostille' && file.is_current);
await db.query("update student_dms_items set apostille_status='pending' where id=$1",[tenth.item_id]);
ok('a pending 10th status blocks Stage 05 even with the 12th apostille complete',stageFourLockedNext(await readDms(existing),1));
await db.query("update student_dms_items set apostille_status='apostille' where id=$1",[tenth.item_id]);
await db.query('update student_dms_files set is_current=false where id=$1',[currentTenthFile.id]);
ok('status and historical files alone cannot unlock Stage 05',stageFourLockedNext(await readDms(existing),1));
await db.query('update student_dms_files set is_current=true where id=$1',[currentTenthFile.id]);
await db.query('update student_dms_items set is_archived=true where id=$1',[tenth.item_id]);
const archived = await readDms(existing);
ok('a missing linked marksheet retains its pending apostille slot and blocks Stage 05',
  stageFourLockedNext(archived,1) && archived.apostilles.find(slot=>slot.grade===10).item_id===null);
await db.query('update student_dms_items set is_archived=false where id=$1',[tenth.item_id]);
await expectErr('anonymous cannot read apostille progress','anon','select * from student_visa_apostilles',[],'permission denied');
ok('inactive users see no apostille progress',(await as('exec2','select * from student_visa_apostilles')).length===0);
const beforeRerun=await readDms(existing);
await db.exec(sql011);
const afterRerun=await readDms(existing);
ok('011 is idempotent and both current apostilles unlock Stage 05',
  JSON.stringify(beforeRerun)===JSON.stringify(afterRerun) && afterRerun.stages[3].status==='completed' && afterRerun.stages[4].status==='in_progress');
}

// ---------------------------------------------------------------- 012+ (applied in order after 011)
const laterMigrations = migrationFiles.filter(name => /^(\d{3})_/.test(name) && Number(name.slice(0,3)) >= 12);
const readSql = name => fs.readFileSync(new URL(name, migrationsDir), 'utf8');
for (const f of laterMigrations.filter(name => Number(name.slice(0,3)) < 14)) { await db.exec(readSql(f)); console.log('applied', f); }
{
const snap = async (id, user='exec') => (await as(user,'select get_student_dms($1) r',[id]))[0].r;
const fresh013 = (await as('exec',"insert into students(first_name,university_id,state) values('Apostille 013',$1,'Goa') returning id",[uni]))[0].id;
const s013 = await snap(fresh013);
ok('013: apostille slots no longer count toward Stage 04', s013.apostilles.length===2
  && s013.stages[3].applicable_items===s013.items.filter(i=>i.stage_number===4 && !i.is_archived && !i.is_folder && !i.is_optional
    && (i.is_activation_payment || i.status!=='not_applicable')).length);
}

// ---------------------------------------------------------------- 014 payment management
{
const migration014 = laterMigrations.find(name => name.startsWith('014'));
const sql014 = readSql(migration014);
await db.exec(sql014);
console.log('applied', migration014);
const snap = async (id, user='exec') => (await as(user,'select get_student_dms($1) r',[id]))[0].r;
const student = (await as('exec',"insert into students(first_name,university_id,state) values('Payments 014',$1,'Goa') returning id",[uni]))[0].id;
let s = await snap(student);
ok('014: five fixed categories and a default USD→INR rate', s.payment_categories.map(c=>c.key).join(',')===
  'admission_fee,first_instalment,documents_processing_fee,trc_fee,hostel_fee' && Number(s.usd_to_inr_rate) > 0);
const receipt = title => s.items.find(i=>i.title===title && !i.is_archived);
ok('014: receipt documents are linked to their categories', receipt('Admission Fee Receipt')?.payment_category==='admission_fee'
  && receipt('First Instalment Receipt')?.payment_category==='first_instalment' && receipt('TRC Payment Receipt')?.payment_category==='trc_fee'
  && receipt('Hostel Receipt')?.payment_category==='hostel_fee' && receipt('Documentation Payment Receipt')?.payment_category==='documents_processing_fee'
  && receipt('Admission Fee Receipt').is_optional);
const pathFor = i => `dms/${i.student_id}/stage-${i.stage_number}/${i.tab_category}/${i.id}/${crypto.randomUUID()}-receipt.pdf`;
const register = (item, path, replace=null, payment=null, user='exec') =>
  as(user,"select register_dms_file($1,$2,'receipt.pdf','application/pdf',100,$3,$4) id",[item.id,path,replace,payment]).then(r=>r[0].id);
const logSql = "select log_student_payment($1,$2,$3::payment_method,$4::timestamptz,$5,$6,$7,$8,$9,$10) id";
const logPay = (category, {usd=null, inr=null, rate=null, cur=null, at=new Date(Date.now()-3600e3).toISOString(), user='exec'}={}) =>
  as(user, logSql, [student, category, 'bank_transfer', at, usd, inr, rate, cur, 'UTR-'+category, 'test']).then(r=>r[0].id);
const record = async id => (await as('exec','select * from v_payment_records where id=$1',[id]))[0];

// Receipt hard gate before any payment exists.
const admissionReceipt = receipt('Admission Fee Receipt');
const blockedPath = pathFor(admissionReceipt);
await expectErr('014: receipt storage upload blocked before a payment is logged','exec',
  "insert into storage.objects(bucket_id,name) values('student-documents',$1)",[blockedPath],'row-level security');
await db.query("insert into storage.objects(bucket_id,name) values('student-documents',$1)",[blockedPath]);
await expectErr('014: receipt registration blocked before a payment is logged','exec',
  "select register_dms_file($1,$2,'r.pdf','application/pdf',1,null,null)",[admissionReceipt.id,blockedPath],'PAYMENT_REQUIRED');

// Admission Fee: logged, not confirmed -> Stage 01 stays locked.
ok('014: Stage 01 locked before the Admission Fee is logged', s.stages[0].status==='locked' && !s.progress.activated);
await expectErr('014: future payment time rejected','exec',logSql,[student,'admission_fee','upi',new Date(Date.now()+864e5).toISOString(),null,50000,null,null,null,null],'INVALID_DATE');
const admission = await logPay('admission_fee', {inr:50000});
let r = await record(admission);
ok('014: logging creates an unconfirmed record with paid_at, logged_at and no rate for INR', r.status==='logged' && r.paid_at && r.logged_at
  && r.exchange_rate===null && Number(r.amount_inr)===50000 && r.amount_usd===null && r.currency==='INR' && /^PAY-\d{6}$/.test(r.payment_ref)
  && r.logged_by===U.exec && r.confirmed_at===null);
s = await snap(student);
ok('014: Stage 01 stays locked while the Admission Fee is only logged', s.stages[0].status==='locked' && !s.progress.activated);
await expectErr('014: processing executive cannot confirm','exec',"select verify_payment_transaction($1,'verified')",[admission],'FORBIDDEN');
await as('fin',"select verify_payment_transaction($1,'verified')",[admission]);
s = await snap(student);
r = await record(admission);
ok('014: logged AND confirmed Admission Fee unlocks Stage 01', s.progress.activated && s.stages[0].status!=='locked'
  && r.status==='confirmed' && r.confirmed_by===U.fin && r.confirmed_at);
await expectErr('014: confirmed payments are immutable','fin',
  "select update_student_payment($1,'upi',now(),null,40000,null,null,null,null)",[admission],'CONFIRMED_IMMUTABLE');
await expectErr('014: confirmed payments cannot be deleted','admin',"select delete_student_payment($1,'Entered twice')",[admission],'CONFIRMED_IMMUTABLE');

// USD category: frozen exchange rate, partial payments, settings changes never rewrite history.
const firstA = await logPay('first_instalment', {usd:1000, rate:85.5});
r = await record(firstA);
ok('014: USD payment freezes its exchange rate and INR equivalent', Number(r.exchange_rate)===85.5 && Number(r.amount_inr)===85500
  && Number(r.amount_usd)===1000 && r.currency==='USD' && r.status==='logged');
await expectErr('014: only payment managers change the default rate','exec','select set_usd_to_inr_rate(90)',[],'FORBIDDEN');
await as('fin','select set_usd_to_inr_rate(90)');
const firstB = await logPay('first_instalment', {usd:500, cur:'INR'});
ok('014: rate changes leave earlier records untouched and pre-fill new ones', Number((await record(firstA)).exchange_rate)===85.5
  && Number((await record(firstB)).exchange_rate)===90 && Number((await record(firstB)).amount_inr)===45000 && (await record(firstB)).currency==='INR');
await expectErr('014: outstanding balance guard','exec',logSql,[student,'first_instalment','upi',new Date().toISOString(),1000,null,80,null,null,null],'EXCEEDS_OUTSTANDING');

// Receipt upload unlocks, links, completes; duplicates blocked; replacement keeps the link.
s = await snap(student);
const instalmentReceipt = receipt('First Instalment Receipt');
const p1 = pathFor(instalmentReceipt);
await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[p1]);
await expectErr('014: multiple payments require choosing one','exec',
  "select register_dms_file($1,$2,'r.pdf','application/pdf',1,null,null)",[instalmentReceipt.id,p1],'PAYMENT_SELECTION_REQUIRED');
const fileA = await register(instalmentReceipt, p1, null, firstA);
s = await snap(student);
ok('014: receipt links to payment_id and auto-completes the DMS item', s.files.find(f=>f.id===fileA).payment_id===firstA
  && s.items.find(i=>i.id===instalmentReceipt.id).status==='completed' && (await record(firstA)).receipt_file_id===fileA);
const dup = pathFor(instalmentReceipt);
await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[dup]);
await expectErr('014: a second receipt for the same payment is blocked','exec',
  "select register_dms_file($1,$2,'r.pdf','application/pdf',1,null,$3)",[instalmentReceipt.id,dup,firstA],'RECEIPT_EXISTS');
const paymentsBefore = (await as('exec','select count(*)::int n from payment_transactions where student_id=$1',[student]))[0].n;
const replacement = await register(instalmentReceipt, dup, fileA, firstB);
s = await snap(student);
ok('014: replacing a receipt keeps the same payment_id and creates no payment', s.files.find(f=>f.id===replacement).payment_id===firstA
  && !s.files.find(f=>f.id===fileA).is_current
  && (await as('exec','select count(*)::int n from payment_transactions where student_id=$1',[student]))[0].n===paymentsBefore);
const admissionFile = await (async () => { const path = pathFor(admissionReceipt);
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]); return register(admissionReceipt, path); })();
ok('014: a single payment is auto-selected for its receipt', (await record(admission)).receipt_file_id===admissionFile);

// Edit / delete permissions and audit trail.
await expectErr('014: processing executive cannot edit payments','exec',
  "select update_student_payment($1,'upi',now(),400,null,90,null,null,null)",[firstB],'FORBIDDEN');
await as('fin',"select update_student_payment($1,'upi',now(),400,null,90,'USD','UTR-EDIT',null)",[firstB]);
ok('014: payment managers can edit logged payments', Number((await record(firstB)).amount_usd)===400 && (await record(firstB)).transaction_reference==='UTR-EDIT');
await expectErr('014: payments with receipts cannot be deleted','fin',"select delete_student_payment($1,'Duplicate entry')",[firstA],'PAYMENT_HAS_RECEIPT');
await expectErr('014: deletes need a reason','fin',"select delete_student_payment($1,'no')",[firstB],'REASON_REQUIRED');
await as('fin',"select delete_student_payment($1,'Duplicate entry')",[firstB]);
const audit = await as('exec','select payment_id,action,actor_id,reason,before,after from payment_audit_logs where student_id=$1 order by id',[student]);
ok('014: create, confirm, edit and delete are audited with actor and snapshots',
  ['create','confirm','edit','delete'].every(a=>audit.some(x=>x.action===a))
  && audit.find(x=>x.action==='confirm' && x.payment_id===admission).actor_id===U.fin
  && audit.find(x=>x.action==='delete' && x.payment_id===firstB).reason==='Duplicate entry'
  && audit.find(x=>x.action==='edit' && x.payment_id===firstB).before.amount_usd!==undefined);
await expectErr('014: clients cannot write payment audit logs','fin',"insert into payment_audit_logs(payment_id,action) values($1,'create')",[firstA],'permission denied');

// TRC fee has no fee-structure item; its ledger row is created on first use.
const trc = await logPay('trc_fee', {usd:350});
ok('014: TRC Fee creates its ledger fee on first payment', (await as('exec',"select amount,currency,status from student_fees where student_id=$1 and code='TRC_FEE'",[student]))[0]?.currency==='USD'
  && (await record(trc)).category==='trc_fee');

// Finance-logged payments are categorised automatically.
const legacy = (await as('exec',"select category, amount_inr from payment_transactions where student_id=$1 and status='verified' and category is not null",[st.id]));
ok('014: existing ledger rows are categorised without inventing rates', legacy.length>0 && legacy.every(x=>x.category));

// Idempotent re-run.
const stateBefore = async () => JSON.stringify([await snap(student), await snap(st.id),
  (await as('fin','select count(*)::int n from payment_audit_logs'))[0].n,
  (await as('fin','select count(*)::int n from student_dms_items'))[0].n,
  (await as('fin','select count(*)::int n from dms_item_templates'))[0].n,
  (await as('fin','select key,value from app_settings'))]);
const before = await stateBefore();
await db.exec(sql014);
ok('014 is idempotent on re-run', before === await stateBefore());
}

// ---------------------------------------------------------------- 015 second installment $2,000, third removed
{
const migration015 = laterMigrations.find(name => name.startsWith('015'));
const sql015 = readSql(migration015);
const fees = async id => as('fin','select code,amount,amount_paid,status,unlock_after_fee_code,retired_at from student_fees where student_id=$1 order by sequence',[id]);
const payments014 = (await as('exec',"select id from students where first_name='Payments 014'"))[0].id;
const ledgerBefore = await as('fin','select id,student_fee_id,amount,status from payment_transactions order by id');
const paidThird = (await as('fin',"select status from student_fees where student_id=$1 and code='INSTALLMENT_3'",[st.id]))[0];
await db.exec(sql015);
console.log('applied', migration015);
const items = await as('fin','select code,amount,unlock_after_fee_code from fee_structure_items');
ok('015: no fee schedule template contains Third Installment', !items.some(i=>i.code==='INSTALLMENT_3' || i.unlock_after_fee_code==='INSTALLMENT_3'));
ok('015: every Second Installment template is $2,000', items.filter(i=>i.code==='INSTALLMENT_2').length>0
  && items.filter(i=>i.code==='INSTALLMENT_2').every(i=>Number(i.amount)===2000));
ok('015: Document Processing Fee now follows Second Installment', items.filter(i=>i.code==='DOCUMENT_PROCESSING_FEE').every(i=>i.unlock_after_fee_code==='INSTALLMENT_2'));
const open = await fees(payments014);
ok('015: unpaid Third Installment rows are deleted and open Second Installments are $2,000',
  !open.some(f=>f.code==='INSTALLMENT_3') && Number(open.find(f=>f.code==='INSTALLMENT_2').amount)===2000
  && open.find(f=>f.code==='DOCUMENT_PROCESSING_FEE').unlock_after_fee_code==='INSTALLMENT_2');
const paid = await fees(st.id);
ok('015: a paid Third Installment is retired (kept for history) and a paid Second Installment keeps its amount',
  paidThird?.status==='paid' && paid.find(f=>f.code==='INSTALLMENT_3')?.retired_at && paid.find(f=>f.code==='INSTALLMENT_3').status==='paid'
  && Number(paid.find(f=>f.code==='INSTALLMENT_2').amount)===2400);
ok('015: every payment record is preserved', JSON.stringify(ledgerBefore)===JSON.stringify(await as('fin','select id,student_fee_id,amount,status from payment_transactions order by id')));
const newcomer = (await as('exec',"insert into students(first_name,university_id,state) values('After 015',$1,'Goa') returning id",[uni]))[0].id;
const snapshot = await fees(newcomer);
ok('015: new enrollments get five fees with a $2,000 Second Installment and no Third Installment',
  snapshot.map(f=>f.code).join(',')==='ADMISSION_FEE,INSTALLMENT_1,INSTALLMENT_2,DOCUMENT_PROCESSING_FEE,ACCOMMODATION_FEE'
  && Number(snapshot.find(f=>f.code==='INSTALLMENT_2').amount)===2000);
ok('015: the catalog totals exclude Third Installment', (await as('exec',"select fee_item_count from v_university_catalog where code='SEU'"))[0].fee_item_count===5);
const state = async () => JSON.stringify([await as('fin','select * from fee_structure_items order by id'),
  await as('fin','select id,code,amount,amount_paid,status,unlock_after_fee_code,retired_at,updated_at from student_fees order by id'),
  (await as('fin','select count(*)::int n from activity_logs'))[0].n]);
const before = await state();
await db.exec(sql015);
ok('015 is idempotent on re-run', before === await state());
}

// ---------------------------------------------------------------- 016 architecture separation
{
const migration016 = laterMigrations.find(name => name.startsWith('016'));
const sql016 = readSql(migration016);
const snap = async (id, user='exec') => (await as(user,'select get_student_dms($1) r',[id]))[0].r;
const ledger = () => as('fin','select id,student_fee_id,amount,status,verified_at from payment_transactions order by id');
const files = () => as('fin','select id,dms_item_id,storage_path,is_current,payment_id from student_dms_files order by id');
const stageRows = () => as('fin','select student_id,stage_number,status from student_stage_progress order by student_id,stage_number');
const stageOneDone = new Set((await as('fin',"select student_id from student_stage_progress where stage_number=1 and status='completed'")).map(r=>r.student_id));
const [ledgerBefore, filesBefore, stagesBefore] = [await ledger(), await files(), await stageRows()];
await db.exec(sql016);
console.log('applied', migration016);

ok('016: every payment and uploaded file is preserved', JSON.stringify(ledgerBefore)===JSON.stringify(await ledger())
  && JSON.stringify(filesBefore)===JSON.stringify(await files()));
const stagesAfter = await stageRows();
ok('016: students who finished Stage 01 keep every stage status', stageOneDone.size>0 && stagesBefore.filter(r=>stageOneDone.has(r.student_id))
  .every(r=>stagesAfter.find(a=>a.student_id===r.student_id && a.stage_number===r.stage_number).status===r.status));
const backfilled = await as('fin',"select student_id,is_optional,status from student_dms_items where special_kind='test_schedule'");
ok('016: existing students get a Test Schedule task (optional once Stage 01 is complete)', backfilled.length>0
  && backfilled.every(i=>i.is_optional===stageOneDone.has(i.student_id) && i.status==='pending'));
ok('016: linked receipts become receipt-role payment files', (await as('fin',"select count(*)::int n from student_dms_files where payment_id is not null and payment_file_role is distinct from 'receipt'"))[0].n===0);

// Roles
await db.exec("update public.profiles set role='payment_department' where email='exec2@travco.test'; update public.profiles set role='visa_department' where email='mgr@travco.test'");
await db.exec("update public.profiles set is_active=true where email='exec2@travco.test'");
ok('016: payment_department manages payments, visa_department does not',
  (await as('exec2','select can_manage_payments() v'))[0].v===true && (await as('mgr','select can_manage_payments() v'))[0].v===false);
ok('016: department roles keep read access', (await as('mgr','select count(*)::int n from students'))[0].n>0);

const logSql = "select log_student_payment($1,$2,$3::payment_method,$4::timestamptz,$5,$6,$7,$8,$9,$10,$11,$12,$13) id";
const at = () => new Date(Date.now()-3600e3).toISOString();
const log = (user, student, category, {usd=null, inr=null, channel=null, mode=null, confirm=false}={}) =>
  as(user, logSql, [student, category, 'bank_transfer', at(), usd, inr, usd ? 85 : null, null, 'UTR', null, channel, mode, confirm]).then(r=>r[0].id);
const record = async id => (await as('exec','select * from v_payment_records where id=$1',[id]))[0];

// Auto-confirmed payments + Test Schedule
const student = (await as('exec',"insert into students(first_name,university_id,state) values('Separation 016',$1,'Goa') returning id",[uni]))[0].id;
let s = await snap(student);
const testTask = s.items.find(i=>i.special_kind==='test_schedule');
ok('016: new enrollments get a required, upload-free Test Schedule after Document Collection', testTask && !testTask.is_optional && !testTask.requires_upload
  && testTask.stage_number===1 && testTask.sort_order > s.items.find(i=>i.title==='Document Collection' && i.stage_number===1).sort_order);
await expectErr('016: Test Schedule needs Stage 01 unlocked','exec','select set_test_schedule_status($1,$2)',[student,'passed'],'STAGE_LOCKED');
await expectErr('016: only payment managers save payments as confirmed','exec',logSql,
  [student,'admission_fee','upi',at(),null,50000,null,null,null,null,null,null,true],'FORBIDDEN');
const admission = await log('fin', student, 'admission_fee', {inr:50000, confirm:true});
s = await snap(student);
ok('016: an auto-confirmed Admission Fee is confirmed and activates Stage 01 at once', (await record(admission)).status==='confirmed'
  && s.progress.activated && s.stages[0].status==='in_progress');
const audit = await as('fin','select action from payment_audit_logs where payment_id=$1 order by id',[admission]);
ok('016: auto-confirmed payments are still audited (create + confirm)', audit.map(a=>a.action).join(',')==='create,confirm');
ok('016: confirming the Admission Fee issues invoice v1 with no balance', s.invoices.length===1 && s.invoices[0].version===1
  && Number(s.invoices[0].remaining_balance_inr)===0 && /^INV-TRV-\d{4}-\d{4}-AF-01$/.test(s.invoices[0].invoice_number));
await expectErr('016: invalid Test Schedule value','exec','select set_test_schedule_status($1,$2)',[student,'failed'],'INVALID_STATE');
await expectErr('016: staff cannot write test_schedule_status directly','exec',"update students set test_schedule_status='passed' where id=$1",[student],'permission denied');
await as('exec','select set_test_schedule_status($1,$2)',[student,'rescheduled']);
let row = (await as('exec','select test_schedule_status,test_schedule_updated_by from students where id=$1',[student]))[0];
s = await snap(student);
ok('016: Rescheduled syncs the student card and Stage 01 task', row.test_schedule_status==='rescheduled' && row.test_schedule_updated_by===U.exec
  && s.items.find(i=>i.id===testTask.id).status==='in_progress');
await as('exec','select set_test_schedule_status($1,$2)',[student,'passed']);
s = await snap(student);
ok('016: Passed completes the Stage 01 task and counts toward progress', s.items.find(i=>i.id===testTask.id).status==='completed'
  && s.stages[0].completed_items===s.items.filter(i=>i.stage_number===1 && i.status==='completed' && !i.is_folder && !i.is_optional && !i.is_archived).length);
ok('016: Test Schedule changes are logged to Activity', (await as('exec',"select details from activity_logs where student_id=$1 and action='student.test_schedule_updated' order by id",[student]))
  .map(r=>r.details.to).join(',')==='rescheduled,passed');
await expectErr('016: Test Schedule status is not editable as a checklist item','exec','select edit_admission_item($1,$2,$3)',
  [student,testTask.id,{status:'pending'}],'INVALID_STATE');
const testPath = `dms/${student}/stage-1/student/${testTask.id}/${crypto.randomUUID()}-x.pdf`;
await expectErr('016: Test Schedule rejects storage uploads','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[testPath],'row-level security');
await db.query("insert into storage.objects(bucket_id,name) values('student-documents',$1)",[testPath]);
await expectErr('016: Test Schedule rejects file registration','exec',"select register_dms_file($1,$2,'x.pdf','application/pdf',1)",[testTask.id,testPath],'UPLOAD_NOT_ALLOWED');

// Manual (upload-free) tasks take status controls; Not Applicable needs a note.
const manual = (await db.query(`insert into student_dms_items(student_id,stage_number,stage_short_name,stage_full_name,tab_category,title,is_folder,requires_upload,condition_rule,sort_order)
  values($1,1,'Onboarding','Onboarding','travco_internal','Counselling call',false,false,'none',9) returning id`,[student])).rows[0].id;
await expectErr('016: Not Applicable needs a remark','exec','select edit_admission_item($1,$2,$3)',[student,manual,{status:'not_applicable'}],'NOTE_REQUIRED');
await as('exec','select edit_admission_item($1,$2,$3)',[student,manual,{status:'not_applicable',remarks:'Student declined the call'}]);
await as('exec','select edit_admission_item($1,$2,$3)',[student,manual,{status:'completed'}]);
ok('016: manual tasks move between statuses', (await snap(student)).items.find(i=>i.id===manual).status==='completed');

// Channel, mode and TT copy on a First Instalment payment.
await expectErr('016: unknown payment channel rejected','exec',logSql,[student,'first_instalment','wire_transfer',at(),500,null,85,null,null,null,'paypal',null,false],'INVALID_CHANNEL');
const first = await log('exec', student, 'first_instalment', {usd:500, channel:'wsfx', mode:'TT'});
let r = await record(first);
ok('016: payment channel and mode are stored on the record', r.payment_channel==='wsfx' && r.payment_mode==='TT' && r.status==='logged');
s = await snap(student);
const receiptItem = s.items.find(i=>i.payment_category==='first_instalment' && !i.is_archived);
const upload = async (role, replace=null) => { const path = `dms/${student}/stage-${receiptItem.stage_number}/${receiptItem.tab_category}/${receiptItem.id}/${crypto.randomUUID()}-${role}.pdf`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return (await as('exec',"select register_dms_file($1,$2,'f.pdf','application/pdf',1,$3,$4,$5) id",[receiptItem.id,path,replace,first,role]))[0].id; };
const tt = await upload('tt_copy');
s = await snap(student); r = await record(first);
ok('016: a TT copy links to the payment without completing the receipt task', r.tt_copy_file_id===tt && r.receipt_file_id===null
  && s.items.find(i=>i.id===receiptItem.id).status!=='completed' && s.files.find(f=>f.id===tt).payment_file_role==='tt_copy');
await expectErr('016: one current TT copy per payment','exec',"select register_dms_file($1,$2,'f.pdf','application/pdf',1,null,$3,'tt_copy')",
  [receiptItem.id,(await (async()=>{const p=`dms/${student}/stage-${receiptItem.stage_number}/${receiptItem.tab_category}/${receiptItem.id}/${crypto.randomUUID()}-dup.pdf`;
    await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[p]); return p;})()),first],'RECEIPT_EXISTS');
const tt2 = await upload('tt_copy', tt);
const receipt = await upload('receipt');
s = await snap(student); r = await record(first);
ok('016: replacing a TT copy repoints the payment; a receipt still completes the task', r.tt_copy_file_id===tt2 && r.receipt_file_id===receipt
  && s.items.find(i=>i.id===receiptItem.id).status==='completed');

// Upfront Admission Fee with a discount; Stage 06 lock until dues are cleared.
const upfront = (await as('exec',"insert into students(first_name,university_id,state) values('Upfront 016',$1,'Goa') returning id",[uni]))[0].id;
await expectErr('016: only payment managers change Admission Fee terms','exec','select set_admission_fee_terms($1,$2,$3)',[upfront,'upfront',5000],'FORBIDDEN');
await expectErr('016: discount must stay below the fee','fin','select set_admission_fee_terms($1,$2,$3)',[upfront,'upfront',50000],'INVALID_AMOUNT');
await as('exec2','select set_admission_fee_terms($1,$2,$3,$4)',[upfront,'upfront',5000,'Scholarship']);
s = await snap(upfront);
ok('016: discount reduces the net Admission Fee and keeps the original', s.admission.payment_type==='upfront' && Number(s.admission.original_inr)===50000
  && Number(s.admission.discount_inr)===5000 && Number(s.admission.net_inr)===45000 && !s.progress.activated);
await expectErr('016: discounted fee caps what can be logged','exec',logSql,[upfront,'admission_fee','upi',at(),null,45001,null,null,null,null,null,null,false],'EXCEEDS_OUTSTANDING');
const part = await log('fin', upfront, 'admission_fee', {inr:20000, confirm:true});
s = await snap(upfront);
ok('016: a confirmed upfront part-payment activates Stage 01', s.progress.activated && s.stages[0].status==='in_progress'
  && Number(s.admission.remaining_inr)===25000 && s.admission.status==='partially_paid');
ok('016: invoice records discount, received and remaining balance with a notice', s.invoices[0].version===1 && Number(s.invoices[0].original_fee_inr)===50000
  && Number(s.invoices[0].discount_inr)===5000 && Number(s.invoices[0].amount_received_inr)===20000 && Number(s.invoices[0].remaining_balance_inr)===25000
  && /Pre-Departure/.test(s.invoices[0].notice_text) && s.invoices[0].payment_id===part);
// Complete Stages 01–05 directly so Stage 06 depends only on the admission dues.
await db.exec('set session_replication_role = replica');
await db.query("update student_dms_items set status='completed' where student_id=$1 and stage_number<6 and not is_folder and not is_archived",[upfront]);
await db.exec('set session_replication_role = default');
s = await snap(upfront);
ok('016: Stage 06 stays locked while the Admission Fee has a balance', s.stages[4].status==='completed' && s.stages[5].status==='locked' && s.stages[5].lock_reason==='admission_dues');
const sixItem = s.items.find(i=>i.stage_number===6 && !i.payment_category && !i.is_folder && !i.is_archived && i.requires_upload);
const sixPath = `dms/${upfront}/stage-6/${sixItem.tab_category}/${sixItem.id}/${crypto.randomUUID()}-ticket.pdf`;
await expectErr('016: locked Stage 06 rejects uploads','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[sixPath],'row-level security');
await expectErr('016: dues cannot be cleared with a balance','fin','select mark_admission_dues_cleared($1)',[upfront],'DUES_OUTSTANDING');
await log('fin', upfront, 'admission_fee', {inr:25000, confirm:true});
s = await snap(upfront);
ok('016: a fully paid upfront fee still needs Dues Cleared', Number(s.admission.remaining_inr)===0 && s.stages[5].status==='locked'
  && s.invoices.length===2 && Number(s.invoices[0].remaining_balance_inr)===0);
await expectErr('016: processing staff cannot clear dues','exec','select mark_admission_dues_cleared($1)',[upfront],'FORBIDDEN');
await as('fin',"select mark_admission_dues_cleared($1,'Balance received')",[upfront]);
s = await snap(upfront);
ok('016: Dues Cleared unlocks Stage 06', s.admission.dues_cleared_at && s.stages[5].status==='in_progress' && s.stages[5].lock_reason===null);
await expectErr('016: settled fees keep their terms','fin','select set_admission_fee_terms($1,$2,$3)',[upfront,'full',0],'FEE_SETTLED');
await expectErr('016: clients cannot write invoices','fin',"insert into payment_invoices(student_id,invoice_number,version,payment_category,payment_type,original_fee_inr,amount_received_inr,remaining_balance_inr,notice_text) values($1,'X',9,'admission_fee','full',1,1,0,'x')",[upfront],'permission denied');
await expectErr('016: anonymous users cannot read invoices','anon','select * from payment_invoices',[],'permission denied');

// Idempotent re-run.
const state = async () => JSON.stringify([await snap(student,'fin'), await snap(upfront,'fin'), await stageRows(), await ledger(), await files(),
  (await as('fin','select count(*)::int n from activity_logs'))[0].n, (await as('fin','select count(*)::int n from payment_audit_logs'))[0].n,
  (await as('fin','select count(*)::int n from dms_item_templates'))[0].n, (await as('fin','select count(*)::int n from student_dms_items'))[0].n]);
const before = await state();
await db.exec(sql016);
ok('016 is idempotent on re-run', before === await state());
}

// ---------------------------------------------------------------- 017 auto-verified Payments workspace
{
const migration017 = laterMigrations.find(name => name.startsWith('017'));
const sql017 = readSql(migration017);
const snap = async (id, user='exec') => (await as(user,'select get_student_dms($1) r',[id]))[0].r;
const ledger = () => as('fin','select id,student_fee_id,amount,status,verified_at,verified_by from payment_transactions order by id');
const ledgerBefore = await ledger();
await db.exec(sql017);
console.log('applied', migration017);
ok('017: existing payment records are untouched', JSON.stringify(ledgerBefore)===JSON.stringify(await ledger()));

const at = () => new Date(Date.now()-3600e3).toISOString();
const record = async id => (await as('exec','select * from v_payment_records where id=$1',[id]))[0];
const admit = (user, student, type, discount, amount) =>
  as(user,"select record_admission_payment($1,$2,$3,$4,$5::timestamptz,'upi','UTR-AF','note') id",[student,type,discount,amount,at()]).then(r=>r[0].id);

const student = (await as('exec',"insert into students(first_name,university_id,state) values('Workspace 017',$1,'Goa') returning id",[uni]))[0].id;
await expectErr('017: discounts still need a payment manager','exec',"select record_admission_payment($1,'upfront',5000,10000,now()-interval '1 hour','upi')",[student],'FORBIDDEN');
await expectErr('017: Full Payment must equal the revised payable','exec',"select record_admission_payment($1,'full',0,40000,now()-interval '1 hour','upi')",[student],'INVALID_AMOUNT');
const first = await admit('exec', student, 'upfront', 0, 20000);
let s = await snap(student);
let r = await record(first);
ok('017: staff-saved Admission Fee payments are confirmed immediately', r.status==='confirmed' && r.confirmed_by===U.exec);
ok('017: an upfront part-payment activates Stage 01 and issues one invoice', s.progress.activated && s.invoices.length===1
  && Number(s.invoices[0].remaining_balance_inr)===30000 && s.invoices[0].payment_id===first && s.invoices[0].payment_type==='upfront');
const audit = await as('fin','select action,actor_id from payment_audit_logs where payment_id=$1 order by id',[first]);
ok('017: auto-verified payments are audited with the staff actor', audit.map(a=>a.action).join(',')==='create,confirm' && audit.every(a=>a.actor_id===U.exec));
await expectErr('017: terms are fixed once money is received','fin',"select record_admission_payment($1,'full',2000,28000,now()-interval '1 hour','upi')",[student],'TERMS_LOCKED');
await expectErr('017: dues cannot clear with a balance','exec','select mark_admission_dues_cleared($1)',[student],'DUES_OUTSTANDING');
await admit('exec', student, 'upfront', 0, 30000);
s = await snap(student);
ok('017: the balance payment settles the fee and issues invoice v2', s.admission.status==='paid' && Number(s.admission.remaining_inr)===0
  && s.invoices.length===2 && s.invoices[0].version===2 && Number(s.invoices[0].remaining_balance_inr)===0);
ok('017: upfront fee holds Stage 06 until dues are cleared', s.stages[5].status==='locked');
await as('exec','select mark_admission_dues_cleared($1)',[student]);
s = await snap(student);
ok('017: any active staff member can clear dues once the balance is zero', s.admission.dues_cleared_at && s.stages[5].lock_reason!=='admission_dues');

// First Instalment: WSFX with payment proof → confirmed, receipt task completes from the proof.
const fi = (await as('exec',"select log_student_payment($1,'first_instalment','wire_transfer',$2::timestamptz,1950,null,88,'USD',null,null,'wsfx','TT',true) id",[student,at()]))[0].id;
r = await record(fi);
ok('017: First Instalment saves confirmed with channel and mode', r.status==='confirmed' && r.payment_channel==='wsfx' && r.payment_mode==='TT');
const item = s.items.find(i=>i.payment_category==='first_instalment' && !i.is_archived);
const path = `dms/${student}/stage-${item.stage_number}/${item.tab_category}/${item.id}/${crypto.randomUUID()}-proof.pdf`;
await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
await as('exec',"select register_dms_file($1,$2,'proof.pdf','application/pdf',1,null,$3,'payment_proof')",[item.id,path,fi]);
s = await snap(student);
ok('017: a payment proof completes the Stages receipt task and appears as a file', s.items.find(i=>i.id===item.id).status==='completed'
  && s.files.some(f=>f.dms_item_id===item.id && f.payment_file_role==='payment_proof'));

// Finance queue stays manager-only; a plain log still waits there.
const queued = (await as('exec',"select log_student_payment($1,'trc_fee','wire_transfer',$2::timestamptz,100,null,88,'USD') id",[student,at()]))[0].id;
ok('017: payments logged without auto-confirm still wait for Finance', (await record(queued)).status==='logged');
await expectErr('017: Finance confirmation remains manager-only','exec',"select verify_payment_transaction($1,'verified')",[queued],'FORBIDDEN');
await as('fin',"select verify_payment_transaction($1,'verified')",[queued]);
ok('017: managers still confirm through the Finance path', (await record(queued)).status==='confirmed');

const state = async () => JSON.stringify([await snap(student,'fin'), await ledger(),
  (await as('fin','select count(*)::int n from activity_logs'))[0].n, (await as('fin','select count(*)::int n from payment_audit_logs'))[0].n]);
const before = await state();
await db.exec(sql017);
ok('017 is idempotent on re-run', before === await state());
}

// ---------------------------------------------------------------- 018 department permissions
{
const migration018 = laterMigrations.find(name => name.startsWith('018'));
const sql018 = readSql(migration018);
const snap = async (id, user='exec') => (await as(user,'select get_student_dms($1) r',[id]))[0].r;
const ledger = () => as('fin','select id,amount,status from payment_transactions order by id');
const ledgerBefore = await ledger();
await db.exec(sql018);
console.log('applied', migration018);
ok('018: payment records are untouched', JSON.stringify(ledgerBefore)===JSON.stringify(await ledger()));
// Roles from 016: exec2 = payment_department, mgr = visa_department; fin = accounts_finance; exec = processing_executive.
ok('018: visa access by department', (await as('mgr','select can_manage_visa() v'))[0].v && (await as('exec','select can_manage_visa() v'))[0].v
  && (await as('admin','select can_manage_visa() v'))[0].v && !(await as('exec2','select can_manage_visa() v'))[0].v && !(await as('fin','select can_manage_visa() v'))[0].v);

const student = (await as('exec',"select id from students where first_name='Upfront 016'"))[0].id;
let s = await snap(student);
ok('018: fixture has Pre-Departure open', s.stages[5].status==='in_progress');
const ticket = s.items.find(i=>i.stage_number===6 && i.title==='Flight Ticket' && !i.is_archived);
const pathFor = () => `dms/${student}/stage-6/${ticket.tab_category}/${ticket.id}/${crypto.randomUUID()}-ticket.pdf`;
const blocked = pathFor();
await expectErr('018: Payment Department cannot upload visa-stage documents','exec2',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[blocked],'row-level security');
await db.query("insert into storage.objects(bucket_id,name) values('student-documents',$1)",[blocked]);
await expectErr('018: Payment Department cannot register visa-stage files','exec2',"select register_dms_file($1,$2,'t.pdf','application/pdf',1)",[ticket.id,blocked],'FORBIDDEN');
await expectErr('018: Accounts/Finance cannot edit visa tasks','fin','select edit_admission_item($1,$2,$3)',[student,ticket.id,{remarks:'x'}],'FORBIDDEN');
const allowed = pathFor();
await as('mgr',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[allowed]);
const file = (await as('mgr',"select register_dms_file($1,$2,'ticket.pdf','application/pdf',1) id",[ticket.id,allowed]))[0].id;
s = await snap(student);
ok('018: Visa Department uploads complete the shared task and file', s.items.find(i=>i.id===ticket.id).status==='completed' && s.files.some(f=>f.id===file));
const log = (await as('exec',"select actor_id,actor_role from activity_logs where student_id=$1 and action='dms.uploaded' order by id desc limit 1",[student]))[0];
ok('018: department actions are logged with actor and role', log.actor_id===U.mgr && log.actor_role==='visa_department');
await as('exec','select edit_admission_item($1,$2,$3)',[student,ticket.id,{remarks:'Booked via agency'}]);
ok('018: processing executives keep visa access', (await snap(student)).items.find(i=>i.id===ticket.id).remarks==='Booked via agency');
const stageOne = s.items.find(i=>i.stage_number===1 && !i.is_folder && !i.is_archived && !i.payment_category && !i.is_activation_payment && i.special_kind!=='test_schedule');
await as('exec2','select edit_admission_item($1,$2,$3)',[student,stageOne.id,{remarks:'Checked by payments'}]);
ok('018: Payment Department keeps non-visa stage access', (await snap(student)).items.find(i=>i.id===stageOne.id).remarks==='Checked by payments');
const second = s.items.find(i=>i.stage_number===6 && i.title==='Second Instalment Receipt' && !i.is_archived);
const secondPath = `dms/${student}/stage-6/${second.tab_category}/${second.id}/${crypto.randomUUID()}-receipt.pdf`;
await as('exec2',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[secondPath]);
await as('exec2',"select register_dms_file($1,$2,'r.pdf','application/pdf',1)",[second.id,secondPath]);
ok('018: Payment Department uploads receipt-type documents in visa stages', (await snap(student)).items.find(i=>i.id===second.id).status==='completed');
const pay = (await as('fin','select id from payment_transactions where student_id=$1 limit 1',[student]))[0].id;
await expectErr('018: Visa Department cannot delete payments','mgr',"select delete_student_payment($1,'Not allowed here')",[pay],'FORBIDDEN');
const fresh = (await as('exec',"insert into students(first_name,university_id,state) values('Visa 018',$1,'Goa') returning id",[uni]))[0].id;
await expectErr('018: Visa Department cannot apply discounts','mgr',"select record_admission_payment($1,'full',5000,45000,now()-interval '1 hour','upi')",[fresh],'FORBIDDEN');
await as('exec2',"select record_admission_payment($1,'full',5000,45000,now()-interval '1 hour','upi')",[fresh]);
ok('018: Payment Department applies discounts and records payments', Number((await snap(fresh)).admission.discount_inr)===5000);

const state = async () => JSON.stringify([await snap(student,'fin'), await ledger(), (await as('fin','select count(*)::int n from activity_logs'))[0].n]);
const before = await state();
await db.exec(sql018);
ok('018 is idempotent on re-run', before === await state());
}

// ---------------------------------------------------------------- 019 Test Schedule date & time · saved = verified
{
const migration019 = laterMigrations.find(name => name.startsWith('019'));
const sql019 = readSql(migration019);
const snap = async (id, user='exec') => (await as(user,'select get_student_dms($1) r',[id]))[0].r;
const ledger = () => as('fin','select id,student_fee_id,amount,status,verified_at,verified_by from payment_transactions order by id');
const ledgerBefore = await ledger();
const scheduleBefore = await as('fin','select id,test_schedule_status from students order by id');
await db.exec(sql019);
console.log('applied', migration019);
ok('019: existing payment records are untouched', JSON.stringify(ledgerBefore)===JSON.stringify(await ledger()));
ok('019: existing Test Schedule statuses are untouched', JSON.stringify(scheduleBefore)===JSON.stringify(await as('fin','select id,test_schedule_status from students order by id')));

const student = (await as('exec',"insert into students(first_name,university_id,state) values('Schedule 019',$1,'Goa') returning id",[uni]))[0].id;
await as('exec',"select record_admission_payment($1,'full',0,50000,now()-interval '1 hour','upi')",[student]);
const when = '2026-12-05T11:00:00+05:30';
await as('exec','select set_test_schedule_status($1,$2,$3::timestamptz)',[student,'passed',when]);
let row = (await as('exec','select test_schedule_status,test_schedule_at from students where id=$1',[student]))[0];
const task = (await snap(student)).items.find(i=>i.special_kind==='test_schedule');
ok('019: status and date & time are saved together and sync the Stage 01 task', row.test_schedule_status==='passed'
  && new Date(row.test_schedule_at).toISOString()===new Date(when).toISOString() && task.status==='completed');
const later = '2026-12-08T15:30:00+05:30';
await as('exec','select set_test_schedule_status($1,$2,$3::timestamptz)',[student,'passed',later]);
row = (await as('exec','select test_schedule_at from students where id=$1',[student]))[0];
ok('019: changing only the date & time is saved', new Date(row.test_schedule_at).toISOString()===new Date(later).toISOString());
const logs = await as('exec',"select details from activity_logs where student_id=$1 and action='student.test_schedule_updated' order by id",[student]);
ok('019: both status and date & time are logged to Activity', logs.length===2 && logs[0].details.to==='passed' && logs[0].details.at_to
  && logs[1].details.at_from && logs[1].details.at_to);
await as('exec','select set_test_schedule_status($1,$2,$3::timestamptz)',[student,'passed',later]);
ok('019: an unchanged save is a no-op', (await as('exec',"select count(*)::int n from activity_logs where student_id=$1 and action='student.test_schedule_updated'",[student]))[0].n===2);
await as('exec','select set_test_schedule_status($1,$2)',[student,'rescheduled']);
row = (await as('exec','select test_schedule_status,test_schedule_at from students where id=$1',[student]))[0];
ok('019: the 2-argument call still works and clears the date & time', row.test_schedule_status==='rescheduled' && row.test_schedule_at===null);
await expectErr('019: staff cannot write test_schedule_at directly','exec',"update students set test_schedule_at=now() where id=$1",[student],'permission denied');

const paid = (await as('exec',"select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',500,null,85,'USD') id",[student]))[0].id;
const rec = (await as('exec','select status from v_payment_records where id=$1',[paid]))[0];
ok('019: a payment saved without flags is verified immediately', rec.status==='confirmed');
const audit = await as('fin','select action from payment_audit_logs where payment_id=$1 order by id',[paid]);
ok('019: verified-on-save payments are audited (create + confirm)', audit.map(a=>a.action).join(',')==='create,confirm');

const state = async () => JSON.stringify([await snap(student,'fin'), await ledger(), (await as('fin','select count(*)::int n from activity_logs'))[0].n]);
const before = await state();
await db.exec(sql019);
ok('019 is idempotent on re-run', before === await state());
}

// ---------------------------------------------------------------- 020 Stages refinements
{
const migration020 = laterMigrations.find(name => name.startsWith('020'));
const sql020 = readSql(migration020);
const snap = async (id, user='exec') => (await as(user,'select get_student_dms($1) r',[id]))[0].r;
const filesBefore = await as('fin','select id,dms_item_id,storage_path,is_current from student_dms_files order by id');
const ledgerBefore = await as('fin','select id,status,amount from payment_transactions order by id');
const minorBefore = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values('Minor 020',$1,(current_date - interval '15 years')::date,'Kerala') returning id",[uni]))[0].id;
const adultBefore = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values('Adult 020',$1,(current_date - interval '20 years')::date,'Goa') returning id",[uni]))[0].id;
const proofBefore = (await snap(minorBefore)).items.find(i=>i.stage_number===2 && i.title==='Payment Proof');
await db.exec(sql020);
console.log('applied', migration020);

ok('020: files and payments are untouched', JSON.stringify(filesBefore)===JSON.stringify(await as('fin','select id,dms_item_id,storage_path,is_current from student_dms_files order by id'))
  && JSON.stringify(ledgerBefore)===JSON.stringify(await as('fin','select id,status,amount from payment_transactions order by id')));
const tpl = (await as('exec',"select t.tab_category from dms_item_templates t join dms_stage_templates s on s.id=t.stage_template_id where s.stage_number=2 and t.title='Payment Proof'"));
ok('020: Payment Proof template moved to Student', tpl.length===1 && tpl[0].tab_category==='student');
const proofAfter = (await snap(minorBefore)).items.find(i=>i.stage_number===2 && i.title==='Payment Proof');
ok('020: existing Payment Proof rows move to Student and keep their id', proofAfter.id===proofBefore.id && proofAfter.tab_category==='student'
  && (await as('exec',"select count(*)::int n from student_dms_items where stage_number=2 and title='Payment Proof' and tab_category<>'student'"))[0].n===0);

const bca = items => items.find(i=>i.stage_number===4 && i.title==='Birth Certificate Apostille');
const visaDoc = items => items.find(i=>i.stage_number===4 && i.is_folder && i.title==='Visa Doc');
let m = (await snap(minorBefore)).items, a = (await snap(adultBefore)).items;
ok('020: existing minors get Birth Certificate Apostille under Visa Doc (pending, counted)', bca(m)?.status==='pending' && bca(m).parent_item_id===visaDoc(m).id && !bca(m).is_optional && bca(m).condition_rule==='minor_only');
ok('020: existing adults get it as not applicable', bca(a)?.status==='not_applicable');
const minorNew = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values('Minor 020 new',$1,(current_date - interval '16 years')::date,'Goa') returning id",[uni]))[0].id;
const adultNew = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values('Adult 020 new',$1,(current_date - interval '25 years')::date,'Goa') returning id",[uni]))[0].id;
const mn = (await snap(minorNew)).items, an = (await snap(adultNew)).items;
ok('020: new enrollments snapshot the template (minor pending, adult N/A, Payment Proof under Student)', bca(mn)?.status==='pending' && bca(an)?.status==='not_applicable'
  && mn.find(i=>i.stage_number===2 && i.title==='Payment Proof').tab_category==='student');
const stage4 = async id => (await as('exec','select applicable_items from student_stage_progress where student_id=$1 and stage_number=4',[id]))[0].applicable_items;
const counted = items => items.filter(i=>i.stage_number===4 && !i.is_folder && !i.is_archived && !i.is_optional && i.status!=='not_applicable');
ok('020: the item counts toward Stage 04 for minors only', counted(mn).some(i=>i.id===bca(mn).id) && !counted(an).some(i=>i.id===bca(an).id)
  && await stage4(minorNew) === counted(mn).length && await stage4(adultNew) === counted(an).length);
await as('exec',"update students set is_minor_override=true where id=$1",[adultNew]);
ok('020: Mark as Minor makes it applicable', bca((await snap(adultNew)).items).status==='pending');
await as('exec',"update students set is_minor_override=false where id=$1",[adultNew]);
ok('020: clearing the override hides it again', bca((await snap(adultNew)).items).status==='not_applicable');

const state = async () => JSON.stringify([await snap(minorBefore,'fin'), await snap(adultBefore,'fin'),
  await as('fin','select id,tab_category,title,parent_template_id,sort_order from dms_item_templates order by id'),
  (await as('fin','select count(*)::int n from student_dms_items'))[0].n, (await as('fin','select count(*)::int n from activity_logs'))[0].n]);
const before = await state();
await db.exec(sql020);
ok('020 is idempotent on re-run', before === await state());
}

// ---------------------------------------------------------------- 021 Enrollment fields + NEET (MD / DMD) Undertaking
{
const migration021 = laterMigrations.find(name => name.startsWith('021'));
const sql021 = readSql(migration021);
const snap = async (id, user='exec') => (await as(user,'select get_student_dms($1) r',[id]))[0].r;
const filesBefore = await as('fin','select id,dms_item_id,storage_path,is_current from student_dms_files order by id');
const ledgerBefore = await as('fin','select id,status,amount from payment_transactions order by id');
const legacy = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state,city) values('Legacy 021',$1,(current_date - interval '20 years')::date,'Kerala','Kochi') returning id",[uni]))[0].id;
const undertaking = items => items.find(i=>i.stage_number===4 && i.title==='Undertaking' && !i.person);
ok('021: before 021 the Undertaking is shown to everyone', undertaking((await snap(legacy)).items).status==='pending');
const stagesBefore = await as('fin','select student_id,stage_number,status from student_stage_progress where status=\'completed\' order by 1,2');
await db.exec(sql021);
console.log('applied', migration021);

ok('021: files and payments are untouched', JSON.stringify(filesBefore)===JSON.stringify(await as('fin','select id,dms_item_id,storage_path,is_current from student_dms_files order by id'))
  && JSON.stringify(ledgerBefore)===JSON.stringify(await as('fin','select id,status,amount from payment_transactions order by id')));
const stagesAfter = await as('fin','select student_id,stage_number,status from student_stage_progress where status=\'completed\' order by 1,2');
ok('021: no completed stage reopens', stagesBefore.every(b => stagesAfter.some(a => a.student_id===b.student_id && a.stage_number===b.stage_number)));
const cols = (await as('fin',"select column_name from information_schema.columns where table_schema='public' and table_name='students'")).map(c=>c.column_name);
ok('021: new student columns exist', ['residential_country','residential_state','residential_city','passport_status','aadhaar_number','mother_passport_no','father_passport_no','neet_qualification'].every(c=>cols.includes(c)));
const leg = (await as('exec','select neet_qualification,residential_state,residential_city from students where id=$1',[legacy]))[0];
ok('021: existing students default to MD and keep their residence', leg.neet_qualification==='MD' && leg.residential_state==='Kerala' && leg.residential_city==='Kochi');
ok('021: MD students get the Undertaking as not applicable', undertaking((await snap(legacy)).items).status==='not_applicable'
  && undertaking((await snap(legacy)).items).condition_rule==='dmd_only');

const dmd = (await as('exec',`insert into students(first_name,university_id,date_of_birth,state,residential_country,residential_state,residential_city,
  neet_qualification,passport_status,aadhaar_number,mother_passport_no,father_passport_no)
  values('DMD 021',$1,(current_date - interval '19 years')::date,'Goa','India','Goa','Panaji','DMD','applied','123412341234','M1234567','F1234567') returning id`,[uni]))[0].id;
const md = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values('MD 021',$1,(current_date - interval '19 years')::date,'Goa') returning id",[uni]))[0].id;
const counted = items => items.filter(i=>i.stage_number===4 && !i.is_folder && !i.is_archived && !i.is_optional && i.status!=='not_applicable');
let d = (await snap(dmd)).items, m = (await snap(md)).items;
ok('021: DMD enrollment includes the Undertaking under Visa Doc (pending, counted)', undertaking(d).status==='pending'
  && undertaking(d).parent_item_id===d.find(i=>i.stage_number===4 && i.is_folder && i.title==='Visa Doc').id && counted(d).some(i=>i.id===undertaking(d).id));
ok('021: MD enrollment excludes it from Stage 04', undertaking(m).status==='not_applicable' && !counted(m).some(i=>i.id===undertaking(m).id));
const stage4 = async id => (await as('exec','select applicable_items from student_stage_progress where student_id=$1 and stage_number=4',[id]))[0].applicable_items;
ok('021: Stage 04 progress counts it for DMD only', await stage4(dmd)===counted(d).length && await stage4(md)===counted(m).length && counted(d).length===counted(m).length+1);
await as('exec',"update students set neet_qualification='DMD' where id=$1",[md]);
ok('021: switching MD → DMD shows the Undertaking', undertaking((await snap(md)).items).status==='pending');
await as('exec',"update students set neet_qualification='MD' where id=$1",[md]);
ok('021: switching DMD → MD hides it again', undertaking((await snap(md)).items).status==='not_applicable');
const neetLog = await as('exec',"select details from activity_logs where student_id=$1 and action='student.neet_updated' order by id",[md]);
ok('021: NEET changes are logged', neetLog.length===2 && neetLog[0].details.to==='DMD' && neetLog[1].details.to==='MD');
await expectErr('021: invalid NEET status is rejected','exec',"update students set neet_qualification='XX' where id=$1",[md],'check constraint');
await expectErr('021: invalid passport status is rejected','exec',"update students set passport_status='lost' where id=$1",[md],'check constraint');
await as('exec',"update students set passport_status='renewal_required',aadhaar_number='999988887777',residential_city='Margao' where id=$1",[md]);
const upd = await as('exec',"select details from activity_logs where student_id=$1 and action='student.updated' order by id desc limit 1",[md]);
ok('021: staff can edit and audit the new profile fields', upd[0].details.fields.includes('passport_status') && upd[0].details.fields.includes('residential_city'));

const state = async () => JSON.stringify([await snap(dmd,'fin'), await snap(md,'fin'), await snap(legacy,'fin'),
  await as('fin','select id,condition_rule from dms_item_templates order by id'),
  (await as('fin','select count(*)::int n from student_dms_items'))[0].n, (await as('fin','select count(*)::int n from activity_logs'))[0].n]);
const before = await state();
await db.exec(sql021);
ok('021 is idempotent on re-run', before === await state());
}

// ---------------------------------------------------------------- 022 Remaining payment categories
{
const migration022 = laterMigrations.find(name => name.startsWith('022'));
const sql022 = readSql(migration022);
const snap = async (id, user='exec') => (await as(user,'select get_student_dms($1) r',[id]))[0].r;
const ledger = () => as('fin','select id,student_fee_id,amount,currency,status,verified_at,verified_by,payment_channel from payment_transactions order by id');
const ledgerBefore = await ledger();
const paidFeesBefore = await as('fin',"select id,amount,amount_paid,status from student_fees where status='paid' order by id");
await db.exec(sql022);
console.log('applied', migration022);
ok('022: existing payment rows are untouched', JSON.stringify(ledgerBefore)===JSON.stringify(await ledger()));
ok('022: paid fees keep the amount they were paid against', JSON.stringify(paidFeesBefore)===JSON.stringify(await as('fin',"select id,amount,amount_paid,status from student_fees where id = any($1::uuid[]) order by id",[paidFeesBefore.map(f=>f.id)])));

const cats = Object.fromEntries((await as('exec','select key,expected_usd,allowed_channels,coverage,fee_code from payment_categories')).map(c=>[c.key,c]));
ok('022: standard amounts ($400 · $2,000 · $390 · $2,409 + 12 months)', Number(cats.second_instalment.expected_usd)===400 && Number(cats.documents_processing_fee.expected_usd)===2000
  && Number(cats.trc_fee.expected_usd)===390 && Number(cats.hostel_fee.expected_usd)===2409 && cats.hostel_fee.coverage==='12 months');
ok('022: allowed channels per category', JSON.stringify(cats.documents_processing_fee.allowed_channels)==='["wsfx"]' && JSON.stringify(cats.hostel_fee.allowed_channels)==='["link_payment"]'
  && cats.second_instalment.allowed_channels.length===2 && cats.trc_fee.allowed_channels.length===2 && cats.admission_fee.allowed_channels===null);
const tpl = Object.fromEntries((await as('exec',"select code,amount from fee_structure_items where code in ('INSTALLMENT_2','ACCOMMODATION_FEE','DOCUMENT_PROCESSING_FEE')")).map(r=>[r.code,Number(r.amount)]));
ok('022: fee templates use the new amounts', tpl.INSTALLMENT_2===400 && tpl.ACCOMMODATION_FEE===2409 && tpl.DOCUMENT_PROCESSING_FEE===2000);

const student = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values('Payments 022',$1,(current_date - interval '20 years')::date,'Goa') returning id",[uni]))[0].id;
await as('exec',"select record_admission_payment($1,'full',0,50000,now()-interval '1 hour','upi')",[student]);
const fees = Object.fromEntries((await as('exec','select code,amount from student_fees where student_id=$1',[student])).map(f=>[f.code,Number(f.amount)]));
ok('022: new enrollments snapshot the new amounts', fees.INSTALLMENT_2===400 && fees.ACCOMMODATION_FEE===2409);
const log = (cat, usd, channel) => as('exec',"select log_student_payment($1,$2,'wire_transfer',now()-interval '1 hour',$3,null,85,'USD',null,null,$4) id",[student,cat,usd,channel]);
await expectErr('022: Documents Processing Fee rejects Link Transfer','exec',"select log_student_payment($1,'documents_processing_fee','wire_transfer',now()-interval '1 hour',100,null,85,'USD',null,null,'link_payment')",[student],'INVALID_CHANNEL');
await expectErr('022: Hostel Fee rejects WSFX','exec',"select log_student_payment($1,'hostel_fee','wire_transfer',now()-interval '1 hour',100,null,85,'USD',null,null,'wsfx')",[student],'INVALID_CHANNEL');
await expectErr('022: a channel is required for channel-restricted categories','exec',"select log_student_payment($1,'trc_fee','wire_transfer',now()-interval '1 hour',100,null,85,'USD')",[student],'INVALID_CHANNEL');
await expectErr('022: overpayment beyond the remaining balance is rejected','exec',"select log_student_payment($1,'second_instalment','wire_transfer',now()-interval '1 hour',401,null,85,'USD',null,null,'wsfx')",[student],'EXCEEDS_OUTSTANDING');

const ids = {
  second_instalment: (await log('second_instalment',400,'wsfx'))[0].id,
  documents_processing_fee: (await log('documents_processing_fee',2000,'wsfx'))[0].id,
  trc_fee: (await log('trc_fee',390,'link_payment'))[0].id,
  hostel_fee: (await log('hostel_fee',2409,'link_payment'))[0].id,
};
const recs = await as('exec','select id,status,category from v_payment_records where id = any($1::uuid[])',[Object.values(ids)]);
ok('022: all four categories are verified on save', recs.length===4 && recs.every(r=>r.status==='confirmed'));
const settled = await as('exec',"select code,status,amount_paid from student_fees where student_id=$1 and code in ('INSTALLMENT_2','DOCUMENT_PROCESSING_FEE','TRC_FEE','ACCOMMODATION_FEE')",[student]);
ok('022: each fee is paid in full (TRC fee created on first payment)', settled.length===4 && settled.every(f=>f.status==='paid'));

let s = await snap(student);
for (const [cat, id] of Object.entries(ids)) {
  const item = s.items.find(i=>i.payment_category===cat && !i.is_archived && !i.is_folder);
  const path = `dms/${student}/stage-${item.stage_number}/${item.tab_category}/${item.id}/${crypto.randomUUID()}-proof.pdf`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  await as('exec',"select register_dms_file($1,$2,'proof.pdf','application/pdf',1,null,$3,'payment_proof')",[item.id,path,id]);
}
s = await snap(student);
const receipts = Object.keys(ids).map(cat => s.items.find(i=>i.payment_category===cat && !i.is_archived && !i.is_folder));
ok('022: Payment Proof files link to the payment and complete the Stage 06 receipt tasks', receipts.every(i=>i.stage_number===6 && i.status==='completed')
  && Object.values(ids).every(id=>s.files.some(f=>f.payment_id===id && f.payment_file_role==='payment_proof' && f.is_current)));
const proofIds = await as('exec','select payment_proof_file_id from payment_transactions where id = any($1::uuid[])',[Object.values(ids)]);
ok('022: payments point at their proof files', proofIds.every(p=>p.payment_proof_file_id));

const state = async () => JSON.stringify([await snap(student,'fin'), await ledger(), await as('fin','select * from payment_categories order by key'),
  await as('fin','select id,amount,status from student_fees order by id'), (await as('fin','select count(*)::int n from activity_logs'))[0].n]);
const before = await state();
await db.exec(sql022);
ok('022 is idempotent on re-run', before === await state());
}

// ---------------------------------------------------------------- 023 Second Instalment back to $2,000
{
const migration023 = laterMigrations.find(name => name.startsWith('023'));
const sql023 = readSql(migration023);
const ledger = () => as('fin','select id,student_fee_id,amount,currency,status,verified_at,payment_channel from payment_transactions order by id');
const ledgerBefore = await ledger();
const open = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values('Second 023',$1,(current_date - interval '20 years')::date,'Goa') returning id",[uni]))[0].id;
const settledBefore = await as('fin',"select id,amount,status from student_fees where code='INSTALLMENT_2' and status in ('paid','waived') order by id");
ok('023: before 023 an open Second Instalment is $400', Number((await as('exec',"select amount from student_fees where student_id=$1 and code='INSTALLMENT_2'",[open]))[0].amount)===400);
await db.exec(sql023);
console.log('applied', migration023);
ok('023: existing payment rows are untouched', JSON.stringify(ledgerBefore)===JSON.stringify(await ledger()));
const cat = (await as('exec',"select expected_usd,allowed_channels from payment_categories where key='second_instalment'"))[0];
ok('023: Second Instalment category is $2,000 and keeps WSFX / Link Transfer', Number(cat.expected_usd)===2000 && cat.allowed_channels.join()==='wsfx,link_payment');
const tpl = await as('exec',"select distinct amount from fee_structure_items where code='INSTALLMENT_2'");
ok('023: fee templates are $2,000', tpl.length===1 && Number(tpl[0].amount)===2000);
ok('023: open student fees move to $2,000', Number((await as('exec',"select amount from student_fees where student_id=$1 and code='INSTALLMENT_2'",[open]))[0].amount)===2000);
ok('023: settled Second Instalments keep their amount', JSON.stringify(settledBefore)===JSON.stringify(await as('fin',"select id,amount,status from student_fees where id = any($1::uuid[]) order by id",[settledBefore.map(r=>r.id)])));
const fresh = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values('Second 023 new',$1,(current_date - interval '20 years')::date,'Goa') returning id",[uni]))[0].id;
ok('023: new enrollments snapshot $2,000', Number((await as('exec',"select amount from student_fees where student_id=$1 and code='INSTALLMENT_2'",[fresh]))[0].amount)===2000);
await as('exec',"select record_admission_payment($1,'full',0,50000,now()-interval '1 hour','upi')",[fresh]);
await expectErr('023: Second Instalment still requires WSFX or Link Transfer','exec',"select log_student_payment($1,'second_instalment','wire_transfer',now()-interval '1 hour',100,null,85,'USD')",[fresh],'INVALID_CHANNEL');
await as('exec',"select log_student_payment($1,'second_instalment','wire_transfer',now()-interval '1 hour',2000,null,85,'USD',null,null,'link_payment')",[fresh]);
ok('023: a $2,000 Second Instalment settles the fee', (await as('exec',"select status from student_fees where student_id=$1 and code='INSTALLMENT_2'",[fresh]))[0].status==='paid');

const state = async () => JSON.stringify([await ledger(), await as('fin','select * from payment_categories order by key'),
  await as('fin','select id,amount,status from student_fees order by id'), (await as('fin','select count(*)::int n from activity_logs'))[0].n]);
const before = await state();
await db.exec(sql023);
ok('023 is idempotent on re-run', before === await state());
}

// ---------------------------------------------------------------- 024 Every university mirrors SEU
{
const migration024 = laterMigrations.find(name => name.startsWith('024'));
const sql024 = readSql(migration024);
const seuId = (await as('exec',"select id from universities where code='SEU'"))[0].id;
// Drift the non-SEU universities (inactive, no active fee structure) so 024 has real work to do.
await db.exec(`update universities set is_active=false where code<>'SEU';
  update fee_structures set is_active=false where university_id in (select id from universities where code<>'SEU')`);
const seuBefore = JSON.stringify([
  await as('fin',"select * from universities where code='SEU'"),
  await as('fin',"select i.* from fee_structure_items i join fee_structures f on f.id=i.fee_structure_id where f.university_id=$1 order by i.code",[seuId]),
  await as('fin','select id,student_id,amount,status from payment_transactions order by id'),
  await as('fin','select id,student_id,storage_path from student_dms_files order by id'),
  await as('fin','select id,university_id,status from students where university_id=$1 order by id',[seuId])]);
await db.exec(sql024);
console.log('applied', migration024);
const unis = await as('exec',"select code,is_active,workflow_template_id from universities order by code");
ok('024: every university is active', unis.length>=3 && unis.every(u=>u.is_active));
ok('024: every university shares SEU\'s workflow template', new Set(unis.map(u=>u.workflow_template_id)).size===1);
ok('024: SEU configuration, fee template, students, payments and files are untouched', seuBefore === JSON.stringify([
  await as('fin',"select * from universities where code='SEU'"),
  await as('fin',"select i.* from fee_structure_items i join fee_structures f on f.id=i.fee_structure_id where f.university_id=$1 order by i.code",[seuId]),
  await as('fin','select id,student_id,amount,status from payment_transactions order by id'),
  await as('fin','select id,student_id,storage_path from student_dms_files order by id'),
  await as('fin','select id,university_id,status from students where university_id=$1 order by id',[seuId])]));

const shape = async (id) => {
  const d = (await as('fin','select get_student_dms($1) d',[id]))[0].d;
  const items = d.items.map(i=>[i.stage_number,i.sort_order,i.title,i.tab_category,i.condition_rule,i.status,i.is_folder,i.is_optional,i.requires_upload,i.payment_category,i.person].join('|')).sort();
  const fees = (await as('fin',"select code,amount,currency,status from student_fees where student_id=$1 and retired_at is null order by code",[id])).map(f=>Object.values(f).join('|'));
  return { items, fees, stages:d.stages.map(x=>x.stage_number+x.short_name).join(), cats:d.payment_categories.map(c=>c.key).join(), count:items.length };
};
const enroll = async (code, name, years, neet, state) => {
  const u = (await as('exec',"select id from universities where code=$1",[code]))[0].id;
  return (await as('exec',"insert into students(first_name,university_id,date_of_birth,state,neet_qualification) values($1,$2,(current_date - make_interval(years=>$3))::date,$4,$5) returning id",[name,u,years,state,neet]))[0].id;
};
for (const [label, years, neet, state] of [['adult MD',22,'MD','Goa'],['adult DMD',22,'DMD','Goa'],['minor outside Goa',15,'MD','Kerala']]) {
  const ref = await shape(await enroll('SEU','Parity SEU '+label,years,neet,state));
  ok(`024: ${label} reference has 6 stages and 6 payment categories`, ref.stages.split(',').length===6 && ref.cats.split(',').length===6 && ref.count>0);
  for (const code of unis.map(u=>u.code).filter(c=>c!=='SEU')) {
    const got = await shape(await enroll(code,`Parity ${code} ${label}`,years,neet,state));
    ok(`024: ${code} ${label} snapshots the same DMS items (${got.count}), stages, fees and payment categories as SEU`, JSON.stringify(got)===JSON.stringify(ref));
  }
}
const rulesOf = async (code, label, years, neet, state) => (await shape(await enroll(code,'Rule '+label,years,neet,state))).items;
for (const code of unis.map(u=>u.code).filter(c=>c!=='SEU')) {
  const md = await rulesOf(code,'md',22,'MD','Goa'), dmd = await rulesOf(code,'dmd',22,'DMD','Goa'), minor = await rulesOf(code,'minor',15,'MD','Kerala');
  ok(`024: ${code} DMD vs MD changes the Undertaking rule exactly like SEU`, JSON.stringify(md)!==JSON.stringify(dmd) && dmd.some(i=>/Undertaking/.test(i)));
  ok(`024: ${code} minors get Birth Certificate Apostille`, minor.some(i=>/Birth Certificate Apostille/.test(i)));
}
const cnt = async () => JSON.stringify([await as('fin','select * from universities order by code'),
  await as('fin','select f.university_id,f.is_active,i.code,i.amount from fee_structures f left join fee_structure_items i on i.fee_structure_id=f.id order by 1,3,4'),
  (await as('fin','select count(*)::int n from fee_structures'))[0].n]);
const before = await cnt();
await db.exec(sql024);
ok('024 is idempotent on re-run', before === await cnt());
}

// ---------------------------------------------------------------- 025 Georgia universities · exceptions · permanent delete
{
const migration025 = laterMigrations.find(name => name.startsWith('025'));
const sql025 = readSql(migration025);
const OLD = ['SEU','AVICENNA','EW'], NEW = ['DTMU','TSMU','TMA'];
const uniId = async code => (await as('exec',"select id from universities where code=$1",[code]))[0].id;
const legacyCols = 'id,country_id,workflow_template_id,code,name,short_name,city,is_active,default_course';
const existing = (await as('fin',"select s.id from students s join universities u on u.id=s.university_id where u.code='SEU' order by s.created_at desc limit 1"))[0].id;
const frozen = async () => JSON.stringify([
  await as('fin',`select ${legacyCols} from universities where code = any($1) order by code`,[OLD]),
  await as('fin',"select f.university_id,f.name,f.is_active,i.code,i.amount,i.currency,i.sequence,i.is_gate,i.unlock_after_step_code,i.unlock_after_fee_code from fee_structures f join fee_structure_items i on i.fee_structure_id=f.id join universities u on u.id=f.university_id where u.code = any($1) order by 1,4",[OLD]),
  await as('fin','select id,university_id,status,student_code from students order by id'),
  await as('fin','select id,student_id,amount,status,category from payment_transactions order by id'),
  await as('fin','select id,student_id,storage_path,is_current from student_dms_files order by id'),
  await as('fin','select id,student_id,title,status from student_dms_items order by id'),
  (await as('fin','select get_student_dms($1) d',[existing]))[0].d]);
const before025 = await frozen();
await db.exec(sql025);
console.log('applied', migration025);
ok('025: SEU, Avicenna and East-West configs, existing students, payments, files and DMS snapshots are untouched', before025 === await frozen());

const georgia = await as('exec',"select u.code,u.display_order,u.is_active,u.workflow_template_id from universities u join countries c on c.id=u.country_id where c.code='GE' order by u.display_order,u.name");
ok('025: Georgia lists SEU · DTMU · TSMU · TMA · Avicenna · EW in display order 1..6',
  georgia.map(u=>u.code).join()==='SEU,DTMU,TSMU,TMA,AVICENNA,EW' && georgia.map(u=>u.display_order).join()==='1,2,3,4,5,6');
ok('025: all six Georgia universities are active on the one shared workflow template',
  georgia.every(u=>u.is_active) && new Set(georgia.map(u=>u.workflow_template_id)).size===1
  && (await as('fin','select count(*)::int n from workflow_templates'))[0].n===1);
const cfg = Object.fromEntries((await as('fin','select code,excluded_doc_codes,excluded_payment_categories from universities')).map(u=>[u.code,u]));
ok('025: DTMU, TSMU and TMA exclude EQE_APPLICATION and second_instalment; the others exclude nothing',
  NEW.every(c=>cfg[c].excluded_doc_codes.join()==='EQE_APPLICATION' && cfg[c].excluded_payment_categories.join()==='second_instalment')
  && OLD.every(c=>cfg[c].excluded_doc_codes.length===0 && cfg[c].excluded_payment_categories.length===0));
await expectErr('025: the Admission Fee can never be excluded','admin',"update universities set excluded_payment_categories='{admission_fee}' where code='TMA'",[],'INVALID_STATE');
await expectErr('025: unknown categories are rejected','admin',"update universities set excluded_payment_categories='{nope}' where code='TMA'",[],'INVALID_CATEGORY');

const enroll = async (code, name) => (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '22 years')::date,'Goa') returning id",[name, await uniId(code)]))[0].id;
{
  let forced;
  try { forced = (await as('exec',"insert into students(first_name,university_id,excluded_payment_categories,excluded_doc_codes) values('Sneaky',$1,'{first_instalment}','{X}') returning excluded_payment_categories c, excluded_doc_codes d",[await uniId('SEU')]))[0]; }
  catch { forced = { c: [], d: [] }; }
  ok('025: exclusions are system-controlled on enrollment (client values are ignored)', forced.c.length===0 && forced.d.length===0);
}
const shape = async id => {
  const d = (await as('fin','select get_student_dms($1) d',[id]))[0].d;
  const items = d.items.filter(i=>!i.is_archived).map(i=>[i.stage_number,i.title,i.tab_category,i.status,i.is_folder].join('|')).sort();
  const fees = Object.fromEntries((await as('fin',"select code,amount,unlock_after_step_code,unlock_after_fee_code from student_fees where student_id=$1 and retired_at is null",[id])).map(f=>[f.code,f]));
  return { d, items, fees, cats: d.payment_categories.map(c=>c.key) };
};
const ids = {};
for (const code of [...OLD, ...NEW]) ids[code] = await enroll(code, `Exceptions ${code}`);
const ref = await shape(ids.SEU);
ok('025: SEU keeps EQE Application, Second Instalment (fee + receipt task) and six categories',
  ref.items.some(i=>i.startsWith('3|EQE Application|travco_internal')) && ref.items.some(i=>i.includes('Second Instalment Receipt'))
  && ref.fees.INSTALLMENT_2 && ref.cats.length===6);
for (const code of ['AVICENNA','EW']) {
  const got = await shape(ids[code]);
  ok(`025: ${code} still snapshots exactly what SEU does`, JSON.stringify([got.items, got.cats, Object.keys(got.fees).sort()]) === JSON.stringify([ref.items, ref.cats, Object.keys(ref.fees).sort()]));
}
const expectedItems = ref.items.filter(i=>!i.startsWith('3|EQE Application|') && !i.includes('Second Instalment Receipt'));
for (const code of NEW) {
  const got = await shape(ids[code]);
  ok(`025: ${code} has SEU's checklist minus EQE Application (Stage 03) and the Second Instalment Receipt`, JSON.stringify(got.items)===JSON.stringify(expectedItems));
  ok(`025: ${code} Payments shows five categories (no Second Instalment)`, got.cats.length===5 && !got.cats.includes('second_instalment'));
  ok(`025: ${code} has no Second Instalment fee; Documents Processing unlocks after Visa Approved`, !got.fees.INSTALLMENT_2
    && got.fees.DOCUMENT_PROCESSING_FEE.unlock_after_step_code==='VISA_APPROVED' && got.fees.DOCUMENT_PROCESSING_FEE.unlock_after_fee_code===null);
  ok(`025: ${code} Admission Fee is ₹${code==='TSMU'?'75,000':'50,000'}`, Number(got.fees.ADMISSION_FEE.amount)===(code==='TSMU'?75000:50000)
    && Number(got.d.admission.original_inr)===(code==='TSMU'?75000:50000));
  const stage3 = got.d.stages.find(s=>s.stage_number===3), ref3 = ref.d.stages.find(s=>s.stage_number===3);
  ok(`025: ${code} Stage 03 progress counts one item fewer than SEU`, stage3.applicable_items===ref3.applicable_items-1);
}
const tsmu = ids.TSMU;
await expectErr('025: TSMU Full Payment must be ₹75,000','exec',"select record_admission_payment($1,'full',0,50000,now()-interval '1 hour','upi')",[tsmu],'INVALID_AMOUNT');
await as('exec',"select record_admission_payment($1,'full',0,75000,now()-interval '1 hour','upi')",[tsmu]);
ok('025: a ₹75,000 TSMU Admission Fee activates enrollment', Boolean((await as('exec','select gate0_cleared_at from students where id=$1',[tsmu]))[0].gate0_cleared_at));
for (const code of NEW) {
  await expectErr(`025: ${code} rejects a Second Instalment payment`,'exec',
    "select log_student_payment($1,'second_instalment','wire_transfer',now()-interval '1 hour',100,null,85,'USD',null,null,'wsfx')",[ids[code]],'CATEGORY_EXCLUDED');
}
ok('025: rejected attempts leave no Second Instalment fee or payment behind',
  (await as('fin',"select count(*)::int n from student_fees where student_id = any($1::uuid[]) and code='INSTALLMENT_2'",[NEW.map(c=>ids[c])]))[0].n===0
  && (await as('fin',"select count(*)::int n from payment_transactions where student_id = any($1::uuid[]) and category='second_instalment'",[NEW.map(c=>ids[c])]))[0].n===0);
await as('exec',"select log_student_payment($1,'documents_processing_fee','wire_transfer',now()-interval '1 hour',2000,null,85,'USD',null,null,'wsfx')",[tsmu]);
ok('025: other categories still work for TSMU', (await as('exec',"select status from student_fees where student_id=$1 and code='DOCUMENT_PROCESSING_FEE'",[tsmu]))[0].status==='paid');
await as('exec',"select record_admission_payment($1,'full',0,50000,now()-interval '1 hour','upi')",[ids.SEU]);
await as('exec',"select log_student_payment($1,'second_instalment','wire_transfer',now()-interval '1 hour',100,null,85,'USD',null,null,'wsfx')",[ids.SEU]);
ok('025: SEU still accepts Second Instalment payments', (await as('exec',"select status from student_fees where student_id=$1 and code='INSTALLMENT_2'",[ids.SEU]))[0].status==='partially_paid');

// Idempotent re-run (before the delete tests so they cannot mask drift).
const state = async () => JSON.stringify([await as('fin','select * from universities order by code'),
  await as('fin','select f.university_id,f.is_active,f.name,i.code,i.amount,i.unlock_after_step_code,i.unlock_after_fee_code from fee_structures f left join fee_structure_items i on i.fee_structure_id=f.id order by 1,4'),
  await as('fin','select id,code from dms_item_templates order by id'),
  await as('fin','select id,excluded_doc_codes,excluded_payment_categories from students order by id'),
  (await as('fin','select count(*)::int n from activity_logs'))[0].n]);
const beforeRerun = await state();
await db.exec(sql025);
ok('025 is idempotent on re-run', beforeRerun === await state());

// Permanent delete: a student with payments, receipts/proof files, invoices, audit history and DMS items.
const victim = (await as('fin',"select id from students where first_name='Payments 022'"))[0].id;
await db.query("insert into storage.objects(bucket_id,name) values('payment-receipts',$1)",[`${victim}/legacy/receipt.pdf`]);
await db.query("update payment_transactions set receipt_path=$2 where id=(select id from payment_transactions where student_id=$1 limit 1)",[victim,`${victim}/legacy/receipt.pdf`]);
const childTables = (await db.query(`select c.table_name from information_schema.columns c join information_schema.tables t
  on t.table_schema=c.table_schema and t.table_name=c.table_name and t.table_type='BASE TABLE' where c.table_schema='public' and c.column_name='student_id' order by 1`)).rows.map(r=>r.table_name);
const rowsFor = async id => { const out = {}; for (const t of childTables) out[t] = (await db.query(`select count(*)::int n from public.${t} where student_id=$1`,[id])).rows[0].n; return out; };
const victimRows = await rowsFor(victim);
const victimPayments = (await db.query('select id from payment_transactions where student_id=$1',[victim])).rows.map(r=>r.id);
const victimFiles = (await db.query('select storage_path from student_dms_files where student_id=$1',[victim])).rows.map(r=>'student-documents/'+r.storage_path);
ok('025: the delete fixture has payments, files, invoices, audit logs and DMS items',
  victimRows.payment_transactions>0 && victimRows.student_dms_files>0 && victimRows.payment_invoices>0 && victimRows.payment_audit_logs>0 && victimRows.student_dms_items>0);
for (const role of ['exec','fin','mgr','exec2']) await expectErr(`025: ${role} cannot permanently delete a student`, role, 'select delete_student_permanently($1)', [victim], 'FORBIDDEN');
ok('025: refused deletes change nothing', JSON.stringify(victimRows)===JSON.stringify(await rowsFor(victim)));
ok('025: can_delete_students() is true only for super_admin',
  (await as('admin','select can_delete_students() v'))[0].v===true && (await as('exec','select can_delete_students() v'))[0].v===false);
const paths = (await as('admin','select delete_student_permanently($1) p',[victim]))[0].p;
ok('025: delete returns every storage object (DMS files + legacy receipts) as bucket/path',
  victimFiles.every(p=>paths.includes(p)) && paths.includes(`payment-receipts/${victim}/legacy/receipt.pdf`) && paths.every(p=>/^(student-documents|payment-receipts)\//.test(p)));
const left = await rowsFor(victim);
ok('025: the student and every child row are gone (0 orphans in any table)', Object.values(left).every(n=>n===0)
  && (await db.query('select count(*)::int n from students where id=$1',[victim])).rows[0].n===0
  && (await db.query('select count(*)::int n from payment_audit_logs where payment_id = any($1::uuid[])',[victimPayments])).rows[0].n===0);
const trail = (await db.query("select actor_id,student_id,details from activity_logs where action='student.deleted' and entity_id=$1",[victim])).rows;
ok('025: deletion leaves one student-less audit line with the actor', trail.length===1 && trail[0].actor_id===U.admin && trail[0].student_id===null && trail[0].details.student_code);
await expectErr('025: deleting again reports NOT_FOUND','admin','select delete_student_permanently($1)',[victim],'NOT_FOUND');
// A refunded student with a refund receipt also deletes cleanly.
const refunded = (await db.query('select student_id from student_refunds limit 1')).rows[0]?.student_id;
if (refunded) {
  const refundPaths = (await as('admin','select delete_student_permanently($1) p',[refunded]))[0].p;
  ok('025: refunded students delete cleanly too', Object.values(await rowsFor(refunded)).every(n=>n===0) && Array.isArray(refundPaths));
}
const fresh = await enroll('TMA','Delete fresh');
ok('025: a just-enrolled student deletes with no storage objects', (await as('admin','select delete_student_permanently($1) p',[fresh]))[0].p.length===0
  && Object.values(await rowsFor(fresh)).every(n=>n===0));
}

// ---------------------------------------------------------------- 026 No RBAC: authenticated = full access
{
const sql026 = readSql(laterMigrations.find(name => name.startsWith('026')));
const uniId = async code => (await as('exec',"select id from universities where code=$1",[code]))[0].id;
const enroll = async (who, name) => (await as(who,"insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '22 years')::date,'Goa') returning id",[name, await uniId('TMA')]))[0].id;
// Pre-026 (state from 025): a processing executive is still refused. Proves 026 is what opens access.
const before = await enroll('exec','Pre 026');
await expectErr('026 baseline: exec is refused before 026','exec','select delete_student_permanently($1)',[before],'FORBIDDEN');
await db.exec(sql026);
console.log('applied 026');
const snapshot = async () => JSON.stringify((await db.query(`select p.proname, md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('is_staff','can_manage_payments','can_manage_visa','can_delete_students','delete_student_permanently') order by 1`)).rows);
const s1 = await snapshot();
await db.exec(sql026);
ok('026 is idempotent on re-run', s1 === await snapshot());

// Unauthenticated callers are rejected (anon: no EXECUTE; authenticated role without a user: UNAUTHENTICATED).
await expectErr('026: anon cannot delete a student','anon','select delete_student_permanently($1)',[before],'permission denied');
await db.exec("reset role; select set_config('request.jwt.claim.sub','',false); set role authenticated");
try { await db.query('select delete_student_permanently($1)',[before]); ok('026: no-uid delete is rejected', false); }
catch (e) { ok('026: no-uid delete is rejected with UNAUTHENTICATED', e.hint==='UNAUTHENTICATED' || (e.message||'').includes('UNAUTHENTICATED')); }
finally { await db.exec('reset role'); }
ok('026: a refused delete changes nothing', (await db.query('select count(*)::int n from students where id=$1',[before])).rows[0].n===1);

// Every profile role (and inactive profiles) now passes every helper; anon fails them.
const roles = (await db.query('select distinct role::text r from public.profiles')).rows.map(r=>r.r);
ok('026: fixture covers several different roles', roles.length>=3);
for (const who of ['admin','exec','fin','mgr','exec2']) {
  const h = (await as(who,'select is_staff() a, can_manage_payments() b, can_manage_visa() c, can_delete_students() d'))[0];
  ok(`026: ${who} passes every permission helper`, h.a && h.b && h.c && h.d);
}
await expectErr('026: anon cannot even call is_staff()','anon','select is_staff() v',[],'permission denied');

// Previously manager-only operations now work for a plain processing executive.
ok('026: exec can change the exchange rate (was FORBIDDEN)', (await as('exec','select set_usd_to_inr_rate(91) v')).length===1);

// Any authenticated user deletes a student (every role), with cascade + audit + storage paths intact.
for (const who of ['exec','fin','mgr','exec2','admin']) {
  const id = await enroll(who, `Delete by ${who}`);
  const paths = (await as(who,'select delete_student_permanently($1) p',[id]))[0].p;
  const trail = (await db.query("select actor_id,student_id from activity_logs where action='student.deleted' and entity_id=$1",[id])).rows;
  ok(`026: ${who} can permanently delete a student`, Array.isArray(paths)
    && (await db.query('select count(*)::int n from students where id=$1',[id])).rows[0].n===0
    && trail.length===1 && trail[0].actor_id===U[who] && trail[0].student_id===null);
}
await expectErr('026: deleting a missing student still reports NOT_FOUND','exec','select delete_student_permanently($1)',[crypto.randomUUID()],'NOT_FOUND');
const paths = (await as('exec','select delete_student_permanently($1) p',[before]))[0].p;
ok('026: the pre-026 refused student is now deletable by exec', Array.isArray(paths));
}

// ---------------------------------------------------------------- 027 Student Details expansion
{
const sql027 = readSql(laterMigrations.find(name => name.startsWith('027')));
const uniId = (await as('exec',"select id from universities where code='TMA'"))[0].id;
const legacy = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state,guardian_name,guardian_phone) values('Legacy 027',$1,(current_date - interval '20 years')::date,'Goa','Ravi','+91 98765 00000') returning id",[uniId]))[0].id;
await db.exec(sql027);
console.log('applied 027');
const cols = async () => JSON.stringify((await db.query("select column_name,data_type from information_schema.columns where table_schema='public' and table_name='students' and column_name in ('alternate_phone','father_name','father_phone','mother_name','mother_phone') order by 1")).rows);
const c1 = await cols();
ok('027: adds the five contact columns', JSON.parse(c1).length===5);
await db.exec(sql027);
ok('027 is idempotent on re-run', c1 === await cols());
const kept = (await as('exec','select guardian_name,guardian_phone,alternate_phone from students where id=$1',[legacy]))[0];
ok('027: existing guardian contact is preserved', kept.guardian_name==='Ravi' && kept.guardian_phone==='+91 98765 00000' && kept.alternate_phone===null);
const fresh = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state,alternate_phone,father_name,father_phone,mother_name,mother_phone) values('New 027',$1,(current_date - interval '19 years')::date,'Goa','+91 90000 11111','Raj','+91 90000 22222','Sita','+91 90000 33333') returning id,alternate_phone,father_phone,mother_name",[uniId]))[0];
ok('027: enrollment stores alternate + parent contacts', fresh.alternate_phone==='+91 90000 11111' && fresh.father_phone==='+91 90000 22222' && fresh.mother_name==='Sita');
await as('fin',"update students set alternate_phone='+91 90000 44444', mother_phone='+91 90000 55555' where id=$1 returning id",[fresh.id]);
const upd = (await as('exec','select alternate_phone,mother_phone from students where id=$1',[fresh.id]))[0];
ok('027: any authenticated user can edit the new fields', upd.alternate_phone==='+91 90000 44444' && upd.mother_phone==='+91 90000 55555');
const log = (await db.query("select details from activity_logs where action='student.updated' and entity_id=$1 order by created_at desc limit 1",[fresh.id])).rows[0];
ok('027: edits to the new fields are audited', log && log.details.fields.includes('alternate_phone') && log.details.fields.includes('mother_phone'));
await expectErr('027: anon cannot edit the new fields','anon',"update students set father_phone='1' where id=$1",[fresh.id],'permission denied');
}

// ---------------------------------------------------------------- 028 Manual INR on USD payments (no exchange rate)
{
const sql028 = readSql(laterMigrations.find(name => name.startsWith('028')));
const seu = (await as('exec',"select id from universities where code='SEU'"))[0].id;
const s028 = (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values('Manual INR 028',$1,(current_date - interval '20 years')::date,'Goa') returning id",[seu]))[0].id;
await as('exec',"select record_admission_payment($1,'full',0,50000,now()-interval '1 hour','upi')",[s028]);
const legacy = (await as('exec',"select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '2 hours',100,null,85,'USD',null,null,'wsfx','TT') id",[s028]))[0].id;
const ledger = async () => JSON.stringify(await as('fin','select id,amount,amount_usd,amount_inr,exchange_rate,status from payment_transactions order by id'));
const before = await ledger();
await db.exec(sql028);
console.log('applied 028');
ok('028: existing payment rows (incl. recorded rates) are untouched', before === await ledger());
await db.exec(sql028);
ok('028 is idempotent on re-run', before === await ledger());
const legacyRow = (await as('fin','select amount_inr,exchange_rate from payment_transactions where id=$1',[legacy]))[0];
ok('028: a pre-028 USD payment keeps its historical rate and INR', Number(legacyRow.exchange_rate)===85 && Number(legacyRow.amount_inr)===8500);

const manual = (await as('exec',"select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',250,21000.5,null,'USD',null,null,'wsfx','TT') id",[s028]))[0].id;
const m = (await as('fin','select amount,amount_usd,amount_inr,exchange_rate,status from payment_transactions where id=$1',[manual]))[0];
ok('028: USD and INR are stored exactly as entered with no exchange rate', Number(m.amount_usd)===250 && Number(m.amount_inr)===21000.5
  && m.exchange_rate===null && Number(m.amount)===250 && m.status==='verified');
const ignored = (await as('exec',"select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',10,999,85,'USD',null,null,'wsfx','TT') id",[s028]))[0].id;
const ig = (await as('fin','select amount_inr,exchange_rate from payment_transactions where id=$1',[ignored]))[0];
ok('028: a supplied rate is never applied or stored', Number(ig.amount_inr)===999 && ig.exchange_rate===null);
await expectErr('028: USD payments require a manual INR amount','exec',"select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',10,null,85,'USD',null,null,'wsfx','TT')",[s028],'INVALID_AMOUNT');
await expectErr('028: USD payments still require a USD amount','exec',"select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',null,500,null,'USD',null,null,'wsfx','TT')",[s028],'INVALID_AMOUNT');
await expectErr('028: WSFX / Link Transfer enforcement is unchanged','exec',"select log_student_payment($1,'hostel_fee','wire_transfer',now()-interval '1 hour',10,800,null,'USD',null,null,'wsfx')",[s028],'INVALID_CHANNEL');
await expectErr('028: USD overpayment guard is unchanged','exec',"select log_student_payment($1,'second_instalment','wire_transfer',now()-interval '1 hour',999999,1,null,'USD',null,null,'wsfx')",[s028],'EXCEEDS_OUTSTANDING');
const af = (await as('fin',"select amount_inr,exchange_rate,amount_usd from payment_transactions where student_id=$1 and category='admission_fee'",[s028]))[0];
ok('028: Admission Fee stays INR-only', Number(af.amount_inr)===50000 && af.exchange_rate===null && af.amount_usd===null);
}

// ---------------------------------------------------------------- 029 Student-specific applicable fees
{
const sql029 = readSql(laterMigrations.find(name => name.startsWith('029')));
const seu = (await as('exec',"select id from universities where code='SEU'"))[0].id;
const enroll029 = async (name, code='SEU') => {
  const uni = code==='SEU' ? seu : (await as('exec','select id from universities where code=$1',[code]))[0].id;
  return (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '20 years')::date,'Goa') returning id",[name,uni]))[0].id;
};
// Pre-029 history: a student with a verified payment and an invoice.
const legacy = await enroll029('Legacy 029');
await as('exec',"select record_admission_payment($1,'upfront',0,10000,now()-interval '1 hour','upi')",[legacy]);
const globals = async () => JSON.stringify({
  cats:(await db.query('select key,expected_usd,expected_inr from payment_categories order by key')).rows,
  items:(await db.query('select id,amount,currency from fee_structure_items order by id')).rows });
const ledger = async () => JSON.stringify((await db.query('select id,amount,amount_usd,amount_inr,status,paid_at,logged_by,verified_at from payment_transactions order by id')).rows);
const globals0 = await globals();
const ledger0 = await ledger();
await db.exec(sql029);
console.log('applied 029');
await db.exec(sql029);
ok('029 is idempotent and leaves payment rows untouched', ledger0 === await ledger());
ok('029: no override exists until a fee is edited', (await db.query('select count(*)::int n from student_fee_overrides')).rows[0].n===0);
const bal = async (sid, cat) => (await as('exec','select * from v_student_fee_balances where student_id=$1 and fee_category=$2',[sid,cat]))[0];
const legacyAf = await bal(legacy,'admission_fee');
ok('029: without an override the applicable fee is the default', Number(legacyAf.applicable_fee)===50000 && Number(legacyAf.default_amount)===50000
  && !legacyAf.is_revised && Number(legacyAf.outstanding_balance)===40000 && legacyAf.payment_status==='partial');

// 50,000 → 45,000, then 45,000 received: Paid, ₹0 outstanding, never a discount.
const a = await enroll029('Revised 029');
const set = (who, sid, cat, amount, reason=null) => as(who,'select set_student_fee_amount($1,$2,$3,$4) r',[sid,cat,amount,reason]).then(r => r[0].r);
const r1 = await set('exec', a, 'admission_fee', 45000, 'Scholarship agreed with university');
ok('029: revised Admission Fee becomes the applicable fee', Number(r1.applicable_fee)===45000 && Number(r1.default_amount)===50000 && r1.is_revised
  && Number(r1.outstanding_balance)===45000 && r1.payment_status==='pending');
const af = (await as('exec',"select amount,discount_inr,original_amount from student_fees where student_id=$1 and code='ADMISSION_FEE'",[a]))[0];
ok('029: the student ledger mirrors the revised fee (no discount)', Number(af.amount)===45000 && Number(af.discount_inr)===0 && Number(af.original_amount)===50000);
await expectErr('029: Full Payment must equal the revised fee','exec',"select record_admission_payment($1,'full',0,50000,now()-interval '1 hour','upi')",[a],'INVALID_AMOUNT');
await expectErr('029: overpaying the revised fee is refused','exec',"select log_student_payment($1,'admission_fee','upi',now()-interval '1 hour',null,45001,null,'INR')",[a],'EXCEEDS_OUTSTANDING');
await expectErr('029: a discount on a revised fee is refused','exec',"select record_admission_payment($1,'full',1000,44000,now()-interval '1 hour','upi')",[a],'FEE_REVISED');
await as('exec',"select record_admission_payment($1,'full',0,45000,now()-interval '1 hour','upi')",[a]);
const paidA = await bal(a,'admission_fee');
ok('029: ₹45,000 received on a ₹45,000 fee is Paid with ₹0 outstanding', paidA.payment_status==='paid' && Number(paidA.outstanding_balance)===0 && Number(paidA.total_received)===45000);
ok('029: Gate 0 clears on the revised fee', (await as('exec','select gate0_cleared_at from students where id=$1',[a]))[0].gate0_cleared_at!==null);
const dmsA = (await as('exec','select get_student_dms($1) d',[a]))[0].d;
ok('029: get_student_dms reports the revised fee as the Admission Fee (no discount)', Number(dmsA.admission.original_inr)===45000
  && Number(dmsA.admission.discount_inr)===0 && Number(dmsA.admission.remaining_inr)===0 && dmsA.admission.status==='paid');
ok('029: get_student_dms returns fee balances + revisions', dmsA.fee_balances.length===6 && dmsA.fee_revisions.length===1
  && dmsA.fee_balances.find(b=>b.fee_category==='admission_fee').is_revised===true);
const invA = (await as('exec',"select original_fee_inr,discount_inr,remaining_balance_inr from payment_invoices where student_id=$1 order by version desc limit 1",[a]))[0];
ok('029: invoice quotes the revised fee, no discount, ₹0 remaining', Number(invA.original_fee_inr)===45000 && Number(invA.discount_inr)===0 && Number(invA.remaining_balance_inr)===0);
ok('029: dues can be cleared at the revised fee', (await as('exec','select mark_admission_dues_cleared($1) v',[a])).length===1);
await expectErr('029: cleared dues freeze the fee upward','exec','select set_student_fee_amount($1,$2,$3)',[a,'admission_fee',46000],'DUES_CLEARED');

// Guardrails: negative, zero, below received (incl. awaiting verification), excluded categories.
const b = await enroll029('Upfront 029');
await as('exec',"select record_admission_payment($1,'upfront',0,20000,now()-interval '1 hour','upi')",[b]);
await expectErr('029: negative fee is refused','exec','select set_student_fee_amount($1,$2,$3)',[b,'admission_fee',-5],'INVALID_AMOUNT');
await expectErr('029: zero fee is refused','exec','select set_student_fee_amount($1,$2,$3)',[b,'admission_fee',0],'INVALID_AMOUNT');
await expectErr('029: fee below the amount already received is refused','exec','select set_student_fee_amount($1,$2,$3)',[b,'admission_fee',19999.99],'BELOW_RECEIVED');
const unknown = (await as('exec',"select log_student_payment($1,'admission_fee','upi',now()-interval '1 hour',null,5000,null,'INR',null,null,null,null,false) id",[b]))[0].id;
await expectErr('029: payments awaiting verification count as received','exec','select set_student_fee_amount($1,$2,$3)',[b,'admission_fee',24000],'BELOW_RECEIVED');
await as('fin',"select verify_payment_transaction($1,'rejected','duplicate entry')",[unknown]);
const ledgerB = await ledger();
const rB = await set('fin', b, 'admission_fee', 20000);
ok('029: lowering the fee to the amount received settles it', rB.payment_status==='paid' && Number(rB.outstanding_balance)===0
  && (await as('exec',"select status from student_fees where student_id=$1 and code='ADMISSION_FEE'",[b]))[0].status==='paid');
ok('029: editing a fee never rewrites historical payment rows', ledgerB === await ledger());
const invB = (await as('exec',"select original_fee_inr,remaining_balance_inr from payment_invoices where student_id=$1 order by version desc limit 1",[b]))[0];
ok('029: a fee edit after payment issues a new invoice version', Number(invB.original_fee_inr)===20000 && Number(invB.remaining_balance_inr)===0);
const tsmu = await enroll029('TSMU 029','TSMU');
await expectErr('029: excluded categories cannot be revised','exec','select set_student_fee_amount($1,$2,$3)',[tsmu,'second_instalment',100],'INVALID_CATEGORY');
ok('029: TSMU default Admission Fee is read, not hardcoded', Number((await bal(tsmu,'admission_fee')).applicable_fee)===75000);

// USD category: overpayment, raise after Paid → Partial, revert to default.
const fi0 = await bal(a,'first_instalment');
const fiDefault = Number(fi0.applicable_fee);
await set('exec', a, 'first_instalment', 1000);
await expectErr('029: USD overpayment uses the revised fee','exec',"select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',1000.01,90000,null,'USD',null,null,'wsfx','TT')",[a],'EXCEEDS_OUTSTANDING');
await as('exec',"select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',1000,88000,null,'USD',null,null,'wsfx','TT')",[a]);
ok('029: USD category Paid at the revised fee', (await bal(a,'first_instalment')).payment_status==='paid');
const up = await set('mgr', a, 'first_instalment', 1500, 'University raised the fee');
ok('029: raising a paid fee makes it Partial with the new balance', up.payment_status==='partial' && Number(up.outstanding_balance)===500
  && (await as('exec',"select status from student_fees where student_id=$1 and code='INSTALLMENT_1'",[a]))[0].status==='partially_paid');
const back = await set('exec', a, 'first_instalment', fiDefault);
ok('029: setting the default again keeps one override and clears the Revised flag', !back.is_revised && Number(back.applicable_fee)===fiDefault
  && Number(back.default_amount)===fiDefault);

// Audit trail, global defaults, direct writes.
const audit = await as('exec',"select previous_amount,revised_amount,default_amount,changed_by,reason,changed_at from student_fee_override_audit where student_id=$1 and fee_category='first_instalment' order by changed_at,id",[a]);
ok('029: every fee edit is audited with previous/revised/who/when', audit.length===3 && Number(audit[0].previous_amount)===fiDefault
  && Number(audit[0].revised_amount)===1000 && audit[0].changed_by===U.exec && audit[1].changed_by===U.mgr
  && audit[1].reason==='University raised the fee' && audit.every(r=>r.changed_at));
ok('029: fee edits are in the activity log', (await db.query("select count(*)::int n from activity_logs where action='fee.amount_revised' and student_id=$1",[a])).rows[0].n===4);
ok('029: global / university defaults are never mutated', globals0 === await globals());
const other = await enroll029('Fresh 029');
ok('029: a new student still snapshots the default fee', Number((await bal(other,'admission_fee')).applicable_fee)===50000);
await expectErr('029: clients cannot write overrides directly','exec',"insert into student_fee_overrides(student_id,fee_category,revised_amount,original_default_amount,currency) values($1,'trc_fee',1,1,'USD')",[other],'permission denied');
await expectErr('029: clients cannot write the audit log','exec',"delete from student_fee_override_audit",[],'permission denied');
await expectErr('029: anon cannot edit fees','anon','select set_student_fee_amount($1,$2,$3)',[other,'trc_fee',10],'permission denied');
try { await db.query("update student_fees set amount=99999 where student_id=$1 and code='INSTALLMENT_1'",[a]); ok('029: ledger cannot drift from the override', false); }
catch (e) { ok('029: ledger cannot drift from the override (FEE_REVISED)', e.hint==='FEE_REVISED' || (e.message||'').includes('FEE_REVISED')); }
const del = (await as('exec','select delete_student_permanently($1) p',[a]))[0].p;
ok('029: permanent delete cascades overrides + audit', Array.isArray(del)
  && (await db.query('select count(*)::int n from student_fee_overrides where student_id=$1',[a])).rows[0].n===0
  && (await db.query('select count(*)::int n from student_fee_override_audit where student_id=$1',[a])).rows[0].n===0);
}

// ---------------------------------------------------------------- 030 Forex · Personal Expenses · multi-component payments
{
const sql030 = readSql(laterMigrations.find(name => name.startsWith('030')));
const seu = (await as('exec',"select id from universities where code='SEU'"))[0].id;
const enroll030 = async (name, code='SEU') => {
  const uni = code==='SEU' ? seu : (await as('exec','select id from universities where code=$1',[code]))[0].id;
  return (await as('exec',"insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '20 years')::date,'Goa') returning id",[name,uni]))[0].id;
};
// Pre-030 history: a student with a verified USD payment, an override and stage progress.
const old = await enroll030('Legacy 030');
await as('exec',"select record_admission_payment($1,'full',0,50000,now()-interval '1 hour','upi')",[old]);
await as('exec',"select log_student_payment($1,'hostel_fee','other',now()-interval '1 hour',100,8800,null,'USD',null,null,'link_payment')",[old]);
await as('exec','select set_student_fee_amount($1,$2,$3)',[old,'trc_fee',400]);
const snapshot = async () => JSON.stringify({
  pay:(await db.query('select id,amount,amount_usd,amount_inr,status,paid_at,logged_by,verified_at,category from payment_transactions order by id')).rows,
  ovr:(await db.query('select * from student_fee_overrides order by student_id,fee_category')).rows,
  aud:(await db.query('select id,revised_amount from student_fee_override_audit order by id')).rows,
  inv:(await db.query('select id,version,remaining_balance_inr from payment_invoices order by id')).rows,
  files:(await db.query('select id,payment_id,is_current from student_dms_files order by id')).rows });
const progress = async (sid) => JSON.stringify((await db.query('select stage_number,status,completed_items,applicable_items from student_stage_progress where student_id=$1 order by stage_number',[sid])).rows);
const before = await snapshot();
const progressBefore = await progress(old);
await db.exec(sql030);
console.log('applied 030');
await db.exec(sql030);
ok('030 is idempotent and leaves payments, overrides, audit, invoices and files untouched', before === await snapshot());
ok('030: adding the optional receipt task never changes stage progress', progressBefore === await progress(old));

const pe = async (sid) => (await db.query("select * from student_fees where student_id=$1 and code='PERSONAL_EXPENSES'",[sid])).rows;
const oldPe = await pe(old);
ok('030: existing active student gets exactly one $250 Personal Expenses fee', oldPe.length===1 && Number(oldPe[0].amount)===250 && oldPe[0].currency==='USD');
ok('030: the backfill is audited once', (await db.query("select count(*)::int n from activity_logs where student_id=$1 and action='fee.created' and details->>'reason'='030_backfill'",[old])).rows[0].n===1);
const fresh = await enroll030('Fresh 030');
ok('030: new enrollments snapshot Personal Expenses from the fee structure', (await pe(fresh)).length===1 && Number((await pe(fresh))[0].amount)===250);
const cat = (await as('exec',"select * from payment_categories where key='personal_expenses'"))[0];
ok('030: personal_expenses category is USD $250, Stage 06 receipt, WSFX or Link Transfer', Number(cat.expected_usd)===250 && cat.expected_inr===null
  && cat.fee_code==='PERSONAL_EXPENSES' && cat.receipt_stage===6 && JSON.stringify(cat.allowed_channels)==='["wsfx","link_payment"]');
const receipt = (await db.query("select is_optional,payment_category from student_dms_items where student_id=$1 and title='Personal Expenses Receipt' and not is_archived",[fresh])).rows;
ok('030: Personal Expenses Receipt task exists, optional and linked to the category', receipt.length===1 && receipt[0].is_optional && receipt[0].payment_category==='personal_expenses');
const bal = async (sid, c) => (await as('exec','select * from v_student_fee_balances where student_id=$1 and fee_category=$2',[sid,c]))[0];
ok('030: v_student_fee_balances includes Personal Expenses as Pending $250', Number((await bal(fresh,'personal_expenses')).applicable_fee)===250 && (await bal(fresh,'personal_expenses')).payment_status==='pending');
const dms = (await as('exec','select get_student_dms($1) d',[fresh]))[0].d;
ok('030: get_student_dms returns 7 categories and 7 balances', dms.payment_categories.length===7 && dms.fee_balances.length===7);

// 029 fee editing covers Personal Expenses and Hostel.
const r = (await as('exec','select set_student_fee_amount($1,$2,$3,$4) r',[fresh,'personal_expenses',300,'Higher allowance']))[0].r;
ok('030: Personal Expenses is editable per student (029)', Number(r.applicable_fee)===300 && r.is_revised && Number(r.default_amount)===250);
const h = (await as('exec','select set_student_fee_amount($1,$2,$3) r',[fresh,'hostel_fee',2000]))[0].r;
ok('030: Hostel Fee stays editable per student', Number(h.applicable_fee)===2000);
ok('030: Personal Expenses edits are audited', (await db.query("select count(*)::int n from student_fee_override_audit where student_id=$1 and fee_category='personal_expenses'",[fresh])).rows[0].n===1);

// Second Instalment group: pay 2 of 3 components in one go → 2 separate records, Documentation untouched.
const combo = (sid, group, comps, channel, mode=null) => as('exec',
  "select log_combined_payment($1,$2,$3::jsonb,$4,now()-interval '1 hour','UTR-030',null,$5,$6) ids",[sid,group,JSON.stringify(comps),channel==='wsfx'?'wire_transfer':'other',channel,mode]).then(x => x[0].ids);
const count = async (sid) => (await db.query('select count(*)::int n from payment_transactions where student_id=$1',[sid])).rows[0].n;
const si0 = Number((await bal(fresh,'second_instalment')).applicable_fee);
const ids = await combo(fresh,'second_instalment',[{category:'second_instalment',amount_usd:si0,amount_inr:176000},{category:'trc_fee',amount_usd:100,amount_inr:8800}],'wsfx','TT');
ok('030: combined payment returns one record per selected component', Array.isArray(ids) && ids.length===2);
const rows = (await as('exec','select category,amount_usd,amount_inr,status,payment_group_id,payment_channel,reference_number from payment_transactions where id = any($1::uuid[]) order by category',[ids]));
ok('030: each component is a separate verified record sharing one payment group', rows.length===2 && rows.every(x => x.status==='verified' && x.payment_channel==='wsfx' && x.reference_number==='UTR-030')
  && rows[0].payment_group_id && rows[0].payment_group_id===rows[1].payment_group_id && Number(rows[1].amount_inr)===8800);
ok('030: selected component paid in full is Paid', (await bal(fresh,'second_instalment')).payment_status==='paid');
ok('030: selected component paid in part is Partial', (await bal(fresh,'trc_fee')).payment_status==='partial');
const docs = await bal(fresh,'documents_processing_fee');
ok('030: the unselected component stays Pending with no payment', docs.payment_status==='pending' && Number(docs.total_received)===0
  && (await db.query("select count(*)::int n from payment_transactions where student_id=$1 and category='documents_processing_fee'",[fresh])).rows[0].n===0);
ok('030: v_payment_records exposes the payment group', (await as('exec','select payment_group_id from v_payment_records where id=$1',[ids[0]]))[0].payment_group_id===rows[0].payment_group_id);
ok('030: combined payments are in the activity log', (await db.query("select count(*)::int n from activity_logs where student_id=$1 and action='payment.combined_logged'",[fresh])).rows[0].n===1);
// Later: pay the remaining component independently.
const later = await combo(fresh,'second_instalment',[{category:'documents_processing_fee',amount_usd:500,amount_inr:44000}],'wsfx','TT');
ok('030: a remaining component can be paid later on its own', later.length===1 && (await bal(fresh,'documents_processing_fee')).payment_status==='partial');
const single = (await as('exec',"select log_student_payment($1,'trc_fee','wire_transfer',now()-interval '1 hour',10,880,null,'USD',null,null,'wsfx','TT') id",[fresh]))[0].id;
ok('030: a single-category payment carries no payment group', (await db.query('select payment_group_id from payment_transactions where id=$1',[single])).rows[0].payment_group_id===null);

// Guardrails: all-or-nothing, membership, duplicates, settled, channels, excluded, anon.
const n0 = await count(fresh);
await expectErr('030: an over-payment on one component rolls back every component','exec',
  "select log_combined_payment($1,'second_instalment',$2::jsonb,'wire_transfer',now()-interval '1 hour',null,null,'wsfx','TT')",
  [fresh,JSON.stringify([{category:'trc_fee',amount_usd:1,amount_inr:88},{category:'documents_processing_fee',amount_usd:999999,amount_inr:1}])],'EXCEEDS_OUTSTANDING');
ok('030: nothing was recorded after the rollback', n0 === await count(fresh));
await expectErr('030: a component from another card is refused','exec',"select log_combined_payment($1,'second_instalment',$2::jsonb,'other',now()-interval '1 hour',null,null,'link_payment')",
  [fresh,JSON.stringify([{category:'hostel_fee',amount_usd:1,amount_inr:88}])],'INVALID_CATEGORY');
await expectErr('030: a component cannot be selected twice','exec',"select log_combined_payment($1,'second_instalment',$2::jsonb,'wire_transfer',now()-interval '1 hour',null,null,'wsfx','TT')",
  [fresh,JSON.stringify([{category:'trc_fee',amount_usd:1,amount_inr:88},{category:'trc_fee',amount_usd:1,amount_inr:88}])],'INVALID_STATE');
await expectErr('030: an empty selection is refused','exec',"select log_combined_payment($1,'forex','[]'::jsonb,'other',now()-interval '1 hour',null,null,'link_payment')",[fresh],'INVALID_STATE');
await expectErr('030: an unknown group is refused','exec',"select log_combined_payment($1,'other','[]'::jsonb,'other',now()-interval '1 hour')",[fresh],'INVALID_CATEGORY');
await expectErr('030: a Paid component cannot be selected again','exec',"select log_combined_payment($1,'second_instalment',$2::jsonb,'wire_transfer',now()-interval '1 hour',null,null,'wsfx','TT')",
  [fresh,JSON.stringify([{category:'second_instalment',amount_usd:1,amount_inr:88}])],'FEE_SETTLED');
await expectErr('030: USD payments still need the manual INR amount','exec',"select log_combined_payment($1,'forex',$2::jsonb,'other',now()-interval '1 hour',null,null,'link_payment')",
  [fresh,JSON.stringify([{category:'personal_expenses',amount_usd:50}])],'INVALID_AMOUNT');
const n1 = await count(fresh);
await expectErr('030: channel rules apply per component (Hostel is Link Transfer only)','exec',"select log_combined_payment($1,'forex',$2::jsonb,'wire_transfer',now()-interval '1 hour',null,null,'wsfx','TT')",
  [fresh,JSON.stringify([{category:'personal_expenses',amount_usd:50,amount_inr:4400},{category:'hostel_fee',amount_usd:50,amount_inr:4400}])],'INVALID_CHANNEL');
ok('030: the channel failure recorded nothing', n1 === await count(fresh));
const fx = await combo(fresh,'forex',[{category:'hostel_fee',amount_usd:2000,amount_inr:176000},{category:'personal_expenses',amount_usd:300,amount_inr:26400}],'link_payment');
ok('030: Forex Hostel + Personal Expenses recorded together are both Paid', fx.length===2
  && (await bal(fresh,'hostel_fee')).payment_status==='paid' && (await bal(fresh,'personal_expenses')).payment_status==='paid');
const tsmu = await enroll030('TSMU 030','TSMU');
await expectErr('030: excluded components cannot be paid in a combined payment','exec',"select log_combined_payment($1,'second_instalment',$2::jsonb,'wire_transfer',now()-interval '1 hour',null,null,'wsfx','TT')",
  [tsmu,JSON.stringify([{category:'second_instalment',amount_usd:1,amount_inr:88}])],'INVALID_CATEGORY');
ok('030: TSMU still gets Personal Expenses', (await pe(tsmu)).length===1);
await expectErr('030: anon cannot record combined payments','anon',"select log_combined_payment($1,'forex','[]'::jsonb,'other',now())",[fresh],'permission denied');
await expectErr('030: clients cannot insert fee rows directly','exec',"insert into student_fees(student_id,code,name,sequence,amount,currency) values($1,'X','X',99,1,'USD')",[fresh],'permission denied');
}

// ---------------------------------------------------------------- 031 Georgia workflow rebuild (6 stages · 22 steps)
{
const sql031 = readSql(laterMigrations.find(name => name.startsWith('031')));
const edit031 = "select edit_admission_item($1,$2,$3::jsonb)";
const uniId = async code => (await as('exec','select id from universities where code=$1',[code]))[0].id;
const enroll031 = async (name, code='SEU') => (await as('exec',
  "insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '20 years')::date,'Goa') returning id",[name,await uniId(code)]))[0].id;
const items031 = async sid => (await db.query('select * from student_dms_items where student_id=$1 order by sort_order,id',[sid])).rows;
const upload031 = async (sid, item) => {
  const path='dms/'+sid+'/stage-'+item.stage_number+'/'+item.tab_category+'/'+item.id+'/'+crypto.randomUUID()+'-doc.pdf';
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return (await as('exec',"select register_dms_file($1,$2,'doc.pdf','application/pdf',123) id",[item.id,path]))[0].id;
};
// Pre-031 legacy stage locks block later stages, so history on those items is seeded directly.
const seed031 = async (sid, item) => {
  const path='dms/'+sid+'/stage-'+item.stage_number+'/'+item.tab_category+'/'+item.id+'/'+crypto.randomUUID()+'-old.pdf';
  await db.query("insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return (await db.query("insert into student_dms_files(dms_item_id,student_id,file_name,storage_path,mime_type,file_size,uploaded_by) values($1,$2,'old.pdf',$3,'application/pdf',9,$4) returning id",[item.id,sid,path,U.exec])).rows[0].id;
};
const steps031 = async sid => (await as('exec','select * from student_dms_steps where student_id=$1 order by display_number',[sid]));

// A non-Georgia country with its own university keeps the legacy workflow.
await db.query("insert into countries(code,name,is_active) values('RU','Russia',true) on conflict do nothing");
await db.query(`insert into universities(country_id,workflow_template_id,code,name,short_name)
  select (select id from countries where code='RU'),workflow_template_id,'RU031','Russia 031','RU031' from universities where code='SEU'
  on conflict do nothing`);
await db.query(`insert into fee_structures(university_id,name) select u.id,'Russia 031' from universities u where u.code='RU031'
  and not exists(select from fee_structures f where f.university_id=u.id)`);
{ const cols = (await db.query(`select string_agg(quote_ident(column_name),',') c from information_schema.columns
    where table_schema='public' and table_name='fee_structure_items' and column_name not in ('id','fee_structure_id','created_at','updated_at')`)).rows[0].c;
  await db.query(`insert into fee_structure_items(fee_structure_id,${cols}) select (select f.id from fee_structures f join universities u on u.id=f.university_id where u.code='RU031'),${cols.split(',').map(c=>'i.'+c).join(',')}
    from fee_structure_items i join fee_structures f on f.id=i.fee_structure_id and f.is_active join universities u on u.id=f.university_id and u.code='SEU'
    where not exists(select from fee_structure_items x join fee_structures g on g.id=x.fee_structure_id join universities v on v.id=g.university_id where v.code='RU031')`); }

// Pre-031 history on legacy Georgia students: activation, payments, uploads on items that move, merge or retire.
const seuOld = await enroll031('SEU pre-031');
const dtmuOld = await enroll031('DTMU pre-031','DTMU');
const ruOld = await enroll031('Russia pre-031','RU031');
for (const sid of [seuOld, dtmuOld]) await as('exec',"select record_admission_payment($1,'full',0,50000,now()-interval '1 hour','upi')",[sid]);
const legacy = await items031(seuOld);
const byTitle = (rows,title) => rows.find(i => i.title===title && !i.is_archived);
const vpr = byTitle(legacy,'Visa Payment Receipt'), confirmation = byTitle(legacy,'Confirmation Letter'), demand = byTitle(legacy,'Demand Note');
const vprFile = await seed031(seuOld, vpr);
const confFile = await upload031(seuOld, confirmation);
await upload031(seuOld, demand);
const dtmuEqe = byTitle(await items031(dtmuOld),'EQE Documents');
ok('031 setup: legacy DTMU has the EQE Documents task', !!dtmuEqe);
const eqeFile = await seed031(dtmuOld, dtmuEqe);
const state031 = async () => JSON.stringify({
  files:(await db.query('select id,dms_item_id,storage_path,is_current,replaced_by_file_id,payment_id from student_dms_files order by id')).rows,
  objects:(await db.query('select name from storage.objects order by name')).rows,
  pays:(await db.query('select id,amount,status,category from payment_transactions order by id')).rows,
  fees:(await db.query('select id,amount,amount_paid,status from student_fees order by id')).rows,
  itemIds:(await db.query('select id from student_dms_items order by id')).rows });
const ruBefore = JSON.stringify(await items031(ruOld));
const before031 = await state031();
const itemCount = (await db.query('select count(*)::int n from student_dms_items')).rows[0].n;
await db.exec(sql031);
console.log('applied 031');
const afterFirst = { seu: JSON.stringify((await as('exec','select get_student_dms($1) d',[seuOld]))[0].d), state: await state031() };
await db.exec(sql031);
ok('031: no file, storage object, payment, fee or checklist item is deleted', JSON.parse(before031).files.length===JSON.parse(afterFirst.state).files.length
  && JSON.stringify(JSON.parse(before031).files)===JSON.stringify(JSON.parse(afterFirst.state).files)
  && JSON.stringify([JSON.parse(before031).objects,JSON.parse(before031).pays,JSON.parse(before031).fees])===JSON.stringify([JSON.parse(afterFirst.state).objects,JSON.parse(afterFirst.state).pays,JSON.parse(afterFirst.state).fees])
  && JSON.parse(before031).itemIds.every(r => JSON.parse(afterFirst.state).itemIds.some(x => x.id===r.id)));
ok('031 is idempotent: a second run preserves files, payments, items and the full DMS read model',
  afterFirst.state === await state031() && afterFirst.seu === JSON.stringify((await as('exec','select get_student_dms($1) d',[seuOld]))[0].d));
ok('031: re-running adds no items', (await db.query('select count(*)::int n from student_dms_items')).rows[0].n === JSON.parse(afterFirst.state).itemIds.length
  && JSON.parse(afterFirst.state).itemIds.length > itemCount);
ok('031: the restructure is audited once per Georgia student', (await db.query("select count(*)::int n from activity_logs where action='dms.restructured' and student_id=$1",[seuOld])).rows[0].n===1);

// Scope: Georgia only.
ok('031: Georgia is georgia_v2, other countries stay legacy', (await db.query("select code,dms_layout from countries where code in ('GE','RU') order by code")).rows.map(r=>r.dms_layout).join()==='georgia_v2,legacy');
ok('031: a non-Georgia student keeps every legacy item untouched', ruBefore === JSON.stringify((await items031(ruOld)).map(row => { const rest = { ...row }; delete rest.step_code; return rest; })) && (await items031(ruOld)).every(i => i.step_code===null));
const ruNew = await enroll031('Russia 031','RU031');
const ruItems = await items031(ruNew);
ok('031: non-Georgia enrollments still get the legacy checklist', (await db.query('select dms_layout from students where id=$1',[ruNew])).rows[0].dms_layout==='legacy'
  && ruItems.some(i=>i.title==='Confirmation Letter') && ruItems.every(i=>i.step_code===null));
ok('031: legacy stage locks still apply outside Georgia', (await as('exec','select lock_reason from student_stage_progress where student_id=$1 and stage_number=1',[ruNew]))[0].lock_reason==='activation');

// Exact structure and numbering.
const expected = ['Initial Payment','Document Collection','Test Schedule','Application Submission','Demand Note','Payment Processing',
  'EQE Application','Application Letter','EQE Document','Ministry Decree','Rector','Invitation Letter','Hostel','Insurance','Bank Statement',
  'Visa Document','Visa Application','Visa Received','Second Instalment, TRC & Documentation Fee','Hostel Receipt & Personal Expenses',
  'Flight Ticket','Endorsement Letter & NOC'];
const stagesOf = [1,1,1,1,1,2,3,3,3,3,3,3,3,3,3,4,4,5,6,6,6,6];
const nonEqe = expected.filter(t => t!=='EQE Application' && t!=='EQE Document');
const check = async (label, sid, titles) => {
  const s = await steps031(sid);
  ok(label, s.length===titles.length && s.every((x,i) => x.display_number===i+1 && x.title===titles[i] && x.stage_number===stagesOf[expected.indexOf(titles[i])]));
};
await check('031: migrated EQE student (SEU) has steps 1–22 in the exact order', seuOld, expected);
await check('031: migrated non-EQE student (DTMU) has steps 1–20 with no gaps', dtmuOld, nonEqe);
const seuNew = await enroll031('SEU 031'), tsmuNew = await enroll031('TSMU 031','TSMU'), tmaNew = await enroll031('TMA 031','TMA');
await check('031: new SEU enrollment gets 22 steps', seuNew, expected);
await check('031: new TSMU enrollment gets 20 steps', tsmuNew, nonEqe);
await check('031: new TMA enrollment gets 20 steps', tmaNew, nonEqe);
for (const code of ['AVICENNA','EW']) await check(`031: ${code} requires EQE (22 steps)`, await enroll031(code+' 031',code), expected);
ok('031: exactly DTMU, TSMU and TMA are non-EQE', (await db.query("select string_agg(u.code,',' order by u.code) c from universities u join countries c on c.id=u.country_id where c.code='GE' and not requires_eqe")).rows[0].c==='DTMU,TMA,TSMU');
ok('031: non-EQE students have no live EQE items at all', (await items031(tsmuNew)).every(i => !/EQE/.test(i.title)));
const dms = (await as('exec','select get_student_dms($1) d',[seuNew]))[0].d;
ok('031: get_student_dms exposes steps, layout and EQE flag', dms.steps.length===22 && dms.layout==='georgia_v2' && dms.requires_eqe===true
  && (await as('exec','select get_student_dms($1) d',[tsmuNew]))[0].d.requires_eqe===false);
ok('031: no Student / University / Travco Internal split in new Georgia snapshots', (await items031(seuNew)).every(i => i.tab_category==='student'));

// Data mapping.
const migrated = await items031(seuOld);
const parentTitle = i => migrated.find(p => p.id===i.parent_item_id)?.title;
const vprNow = migrated.find(i => i.id===vpr.id);
ok('031: Visa Payment Receipt moved into Stage 04 Visa Application with its id and file', vprNow.stage_number===4 && parentTitle(vprNow)==='Visa Application'
  && (await db.query('select dms_item_id,is_current from student_dms_files where id=$1',[vprFile])).rows[0].dms_item_id===vpr.id);
ok('031: Confirmation Letter is archived and its file stays readable', migrated.find(i=>i.id===confirmation.id).is_archived
  && dms && (await as('exec','select get_student_dms($1) d',[seuOld]))[0].d.files.some(f=>f.id===confFile && f.is_current));
ok('031: University Receipt is archived (not deleted)', migrated.some(i=>i.title==='University Receipt' && i.is_archived));
ok('031: non-EQE EQE Documents task is archived with its file kept', (await items031(dtmuOld)).find(i=>i.id===dtmuEqe.id).is_archived
  && (await db.query('select is_current from student_dms_files where id=$1',[eqeFile])).rows[0].is_current);
ok('031: completion history is preserved (Demand Note stays completed)', migrated.find(i=>i.id===demand.id).status==='completed'
  && (await steps031(seuOld)).find(s=>s.title==='Demand Note').status==='completed');
ok('031: Stage 02 merges three documents into one Payment Processing step', migrated.filter(i => parentTitle(i)==='Payment Processing').map(i=>i.title).sort().join()==='First Instalment Receipt,Payment Proof,TT Copy Bank Statement');
ok('031: Admission Fee (activation) lives in Initial Payment and stays completed', (() => { const a = migrated.find(i=>i.is_activation_payment); return parentTitle(a)==='Initial Payment' && a.status==='completed'; })()
  && (await steps031(seuOld))[0].status==='completed');

// Multi-document completion (Stage 06 · Endorsement Letter & NOC, uploaded while earlier stages are still open).
const pp = (await steps031(seuOld)).find(s => s.title==='Payment Processing');
ok('031: Payment Processing holds three documents in one step', pp.required_items===3);
const en = (await steps031(seuOld)).find(s => s.title==='Endorsement Letter & NOC');
const enDocs = migrated.filter(i => i.parent_item_id===en.step_item_id);
ok('031: Endorsement Letter & NOC starts Pending with 0/2 documents', en.status==='pending' && en.required_items===2 && en.completed_items===0 && enDocs.length===2);
await upload031(seuOld, enDocs[0]);
let enNow = (await steps031(seuOld)).find(s => s.title==='Endorsement Letter & NOC');
ok('031: one of two documents → In Progress 1/2', enNow.status==='in_progress' && enNow.completed_items===1 && enNow.current_files===1);
await upload031(seuOld, enDocs[1]);
enNow = (await steps031(seuOld)).find(s => s.title==='Endorsement Letter & NOC');
ok('031: both documents → Completed 2/2', enNow.status==='completed' && enNow.completed_items===2);
ok('031: stage progress counts steps (Stage 01 = 5 steps, Stage 03 = 9 for EQE)', (await as('exec','select stage_number,applicable_items from student_stage_progress where student_id=$1 and stage_number in (1,3) order by 1',[seuOld])).map(r=>r.applicable_items).join()==='5,9'
  && (await as('exec','select applicable_items from student_stage_progress where student_id=$1 and stage_number=3',[dtmuOld]))[0].applicable_items===7);
const docs = (await steps031(seuOld)).find(s => s.title==='Document Collection');
ok('031: optional documents never block a step', docs.required_items===11 && docs.optional_items===2);

// No stage locks after Enrollment Activation; Gate 0 still applies.
const flight = migrated.find(i => i.title==='Flight Ticket');
await upload031(seuOld, flight);
ok('031: Stage 06 work is possible while Stage 01 is still open', (await steps031(seuOld)).find(s=>s.title==='Flight Ticket').status==='completed');
ok('031: no Georgia stage reports a previous-stage or dues lock', (await as('exec','select count(*)::int n from student_stage_progress where student_id=$1 and status=$2',[seuOld,'locked']))[0].n===0);
const preGate = (await items031(seuNew)).find(i => i.title==='Rector');
await expectErr('031: Gate 0 still blocks storage uploads before Enrollment Activation','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",
  ['dms/'+seuNew+'/stage-3/student/'+preGate.id+'/'+crypto.randomUUID()+'-doc.pdf'],'row-level security');
await expectErr('031: Gate 0 still locks checklist edits before Enrollment Activation','exec',edit031,[seuNew,preGate.id,'{"remarks":"x"}'],'STAGE_LOCKED');
await expectErr('031: anon cannot read steps','anon','select * from student_dms_steps',[], 'permission denied');
await expectErr('031: clients cannot change a student layout','exec',"update students set dms_layout='legacy' where id=$1",[seuNew],'permission denied');

// ---------------------------------------------------------------- 032 Georgia EQE Document · Russia workflow · layout payments
{
const sql032 = readSql(laterMigrations.find(name => name.startsWith('032')));
const dms032 = async sid => (await as('exec','select get_student_dms($1) d',[sid]))[0].d;
const bal032 = async (sid, c) => (await as('exec','select * from v_student_fee_balances where student_id=$1 and fee_category=$2',[sid,c]))[0];
const fees032 = async sid => (await db.query('select code,amount::float8 amount,currency,status,is_gate from student_fees where student_id=$1 and retired_at is null order by sequence',[sid])).rows;
const pay032 = (sid, group, comps, channel) => as('exec',
  "select log_combined_payment($1,$2,$3::jsonb,'wire_transfer',now()-interval '1 hour','UTR032',null,$4,'TT') ids",[sid,group,JSON.stringify(comps),channel]).then(r=>r[0].ids);
const ruOldItems = JSON.stringify(await items031(ruOld));
const tsmuBefore = await items031(tsmuNew);
const before032 = await state031();
await db.exec(sql032);
console.log('applied 032');
const firstRun = { state: await state031(), dtmu: JSON.stringify(await dms032(dtmuOld)), seu: JSON.stringify(await dms032(seuOld)),
  logs: (await db.query('select count(*)::int n from activity_logs')).rows[0].n };
await db.exec(sql032);
ok('032 is idempotent: a second run changes no file, payment, fee, item, read model or audit row',
  firstRun.state === await state031() && firstRun.dtmu === JSON.stringify(await dms032(dtmuOld)) && firstRun.seu === JSON.stringify(await dms032(seuOld))
  && firstRun.logs === (await db.query('select count(*)::int n from activity_logs')).rows[0].n);
const b = JSON.parse(before032), a = JSON.parse(firstRun.state);
ok('032: zero data loss (files, storage objects, payments, fees and every existing item id survive)',
  JSON.stringify([b.files,b.objects,b.pays,b.fees])===JSON.stringify([a.files,a.objects,a.pays,a.fees]) && b.itemIds.every(r => a.itemIds.some(x => x.id===r.id)));

// A. Georgia: EQE Document on all six universities; EQE Application stays excluded for DTMU / TSMU / TMA.
const eqe21 = expected.filter(t => t!=='EQE Application');
ok('032: no Georgia university excludes EQE Document; DTMU / TSMU / TMA still exclude EQE Application',
  (await db.query("select count(*)::int n from universities where 'EQE_DOCUMENT'=any(excluded_doc_codes)")).rows[0].n===0
  && (await db.query("select string_agg(u.code,',' order by u.code) c from universities u join countries c on c.id=u.country_id where c.code='GE' and 'EQE_APPLICATION'=any(u.excluded_doc_codes)")).rows[0].c==='DTMU,TMA,TSMU');
await check('032: migrated SEU student still has steps 1–22', seuOld, expected);
await check('032: migrated DTMU student has steps 1–21 with EQE Document and no gaps', dtmuOld, eqe21);
await check('032: TSMU student enrolled under 031 now has 21 steps', tsmuNew, eqe21);
await check('032: TMA student enrolled under 031 now has 21 steps', tmaNew, eqe21);
for (const code of ['DTMU','TSMU','TMA']) await check(`032: new ${code} enrollment gets 21 steps`, await enroll031(code+' 032',code), eqe21);
for (const code of ['SEU','AVICENNA','EW']) await check(`032: new ${code} enrollment gets 22 steps`, await enroll031(code+' 032',code), expected);
const dtmuEqeNow = (await items031(dtmuOld)).find(i => i.id===dtmuEqe.id);
ok('032: the task 031 archived is restored in place (same id, file still current) instead of duplicated',
  !dtmuEqeNow.is_archived && dtmuEqeNow.title==='EQE Document' && dtmuEqeNow.step_code==='EQE_DOCUMENT' && dtmuEqeNow.stage_number===3
  && (await db.query('select dms_item_id,is_current from student_dms_files where id=$1',[eqeFile])).rows[0].is_current
  && (await items031(dtmuOld)).filter(i => !i.is_archived && /EQE Document/.test(i.title)).length===1
  && (await steps031(dtmuOld)).find(s => s.title==='EQE Document').current_files===1);
ok('032: EQE Application stays archived for the migrated DTMU student', (await items031(dtmuOld)).every(i => i.title!=='EQE Application' || i.is_archived));
ok('032: a student without an archived task gets exactly one new EQE Document item', (await items031(tsmuNew)).filter(i => !i.is_archived && i.title==='EQE Document').length===1
  && tsmuBefore.every(i => (a.itemIds.some(x => x.id===i.id))));
ok('032: requires_eqe still reflects EQE Application (false for DTMU / TSMU / TMA)', (await dms032(tsmuNew)).requires_eqe===false && (await dms032(seuNew)).requires_eqe===true);
ok('032: each EQE Document restore is audited once', (await db.query("select count(*)::int n from activity_logs where action='dms.step_restored' and student_id=$1",[dtmuOld])).rows[0].n===1);

// B. Russia: 5 stages · 11 steps on its own layout.
ok('032: Russia uses the russia_v1 layout; Georgia keeps georgia_v2', (await db.query("select string_agg(code||'='||dms_layout,',' order by code) c from countries where code in ('GE','RU')")).rows[0].c==='GE=georgia_v2,RU=russia_v1');
ok('032: CSMU, Syktyvkar and Volgograd are active Russia universities with one active fee structure each',
  (await db.query(`select count(*)::int n from universities u join countries c on c.id=u.country_id and c.code='RU'
    where u.code in ('CSMU','SYKTYVKAR','VOLGOGRAD') and u.is_active and (select count(*) from fee_structures f where f.university_id=u.id and f.is_active)=1`)).rows[0].n===3);
ok('032: existing Russia students keep their legacy checklist untouched', ruOldItems===JSON.stringify(await items031(ruOld))
  && (await db.query('select dms_layout from students where id=$1',[ruOld])).rows[0].dms_layout==='legacy');
const ruTitles = ['Initial Payment','Document Collection','Application Submission','Admission Letter','Invitation Letter','HIV Test',
  '10th/12th Marksheet Apostille','Visa Application','Visa Payment Receipt','Payment','Flight Ticket'];
const ruStages = [1,1,1,2,2,2,3,3,3,4,5];
const ru = {};
for (const code of ['CSMU','SYKTYVKAR','VOLGOGRAD']) {
  ru[code] = await enroll031(code+' 032',code);
  const s = await steps031(ru[code]);
  ok(`032: ${code} student gets the 11 Russia steps in order (1–11)`, (await db.query('select dms_layout from students where id=$1',[ru[code]])).rows[0].dms_layout==='russia_v1'
    && s.length===11 && s.every((x,i) => x.display_number===i+1 && x.title===ruTitles[i] && x.stage_number===ruStages[i]));
}
const csmu = ru.CSMU;
const ruStageRows = await as('exec','select stage_number,full_name,status,lock_reason,stage_kind from student_stage_progress where student_id=$1 order by stage_number',[csmu]);
ok('032: Russia has exactly 5 stages with its own names and Visa / departure kinds', ruStageRows.map(r=>r.full_name).join('|')==='Initial Processing|Admission & Invitation|Documentation & Visa|Payments|Pre-Departure'
  && ruStageRows.map(r=>r.stage_kind ?? '-').join()==='-,-,visa,-,departure' && (await dms032(csmu)).stages.length===5);
ok('032: Georgia keeps six stages (Visa 04–05, departure 06)', (await as('exec','select string_agg(coalesce(stage_kind,$2),$3 order by stage_number) k from student_stage_progress where student_id=$1',[seuNew,'-',','])).at(0).k==='-,-,-,visa,visa,departure');
ok('032: Russia stages lock only before Enrollment Activation', ruStageRows.every(r => r.status==='locked' && r.lock_reason==='activation'));
const ruItems = await items031(csmu);
ok('032: Document Collection uses the same multi-document slots as Georgia', (await steps031(csmu)).find(s=>s.title==='Document Collection').required_items===11
  && ruItems.filter(i => i.parent_item_id===ruItems.find(p=>p.title==='Document Collection').id).length===13);
const payStep = (await steps031(csmu)).find(s => s.title==='Payment');
const payDocs = ruItems.filter(i => i.parent_item_id===payStep.step_item_id);
ok('032: the Payment step holds every component receipt (Personal Expenses optional, no TRC)', payStep.required_items===5 && payStep.optional_items===1
  && payDocs.map(i=>i.payment_category).sort().join()==='documents_processing_fee,first_instalment,hostel_fee,medical_charge,personal_expenses,second_instalment');

// C. Russia payments on the shared engine.
ok('032: Russia fee schedule (INR + USD Documentation Fee, no Personal Expenses default, no TRC)', JSON.stringify((await fees032(csmu)).map(f=>[f.code,f.amount,f.currency]))===JSON.stringify([
  ['ADMISSION_FEE',50000,'INR'],['INSTALLMENT_1',300000,'INR'],['INSTALLMENT_2',300000,'INR'],['ACCOMMODATION_FEE',70000,'INR'],['MEDICAL_CHARGE',40000,'INR'],['DOCUMENT_PROCESSING_FEE',2900,'USD']]));
ok('032: Russia students exclude TRC; Georgia students (new and existing) exclude Medical Charge',
  (await db.query('select excluded_payment_categories e from students where id=$1',[csmu])).rows[0].e.join()==='trc_fee'
  && (await db.query('select excluded_payment_categories e from students where id=$1',[seuNew])).rows[0].e.includes('medical_charge')
  && (await db.query('select excluded_payment_categories e from students where id=$1',[seuOld])).rows[0].e.includes('medical_charge')
  && !(await dms032(seuOld)).payment_categories.some(c => c.key==='medical_charge'));
const ruDms = await dms032(csmu);
const ruGroup = ruDms.payment_layout.filter(l => l.group_key==='second_instalment');
ok('032: Russia Second Instalment card = Second Course Fee · Hostel · Medical Charge · Documentation Fee · optional Personal Expenses',
  ruGroup.map(l=>l.label).join('|')==='Second Course Fee|Hostel Fee|Medical Charge|Documentation Fee|Personal Expenses'
  && ruGroup.filter(l=>l.is_optional).map(l=>l.category).join()==='personal_expenses' && !ruDms.payment_layout.some(l => l.group_key==='forex'));
ok('032: categories carry the student currency (First Instalment INR for Russia, USD for Georgia)',
  ruDms.payment_categories.find(c=>c.key==='first_instalment').expected_inr===300000 && ruDms.payment_categories.find(c=>c.key==='first_instalment').expected_usd===null
  && (await dms032(seuNew)).payment_categories.find(c=>c.key==='first_instalment').expected_usd!==null);
const pe0 = await bal032(csmu,'personal_expenses');
ok('032: Personal Expenses starts optional with no applicable amount', pe0.is_optional===true && pe0.applicable_fee===null && pe0.student_fee_id===null && Number(pe0.outstanding_balance)===0);
await as('exec',"select record_admission_payment($1,'full',0,50000,now()-interval '2 hours','upi')",[csmu]);
const flightRu = ruItems.find(i => i.title==='Flight Ticket');
await upload031(csmu, flightRu);
ok('032: after activation any Russia stage is open (Flight Ticket completed while Stage 01 is open)', (await steps031(csmu)).find(s=>s.title==='Flight Ticket').status==='completed'
  && (await as('exec','select count(*)::int n from student_stage_progress where student_id=$1 and status=$2',[csmu,'locked']))[0].n===0);
await as('exec',"select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',null,300000,null,'INR',null,null,'link_payment',null) id",[csmu]);
ok('032: First Instalment is paid in INR', (await bal032(csmu,'first_instalment')).payment_status==='paid');
await expectErr('032: an INR component needs an INR amount','exec',"select log_combined_payment($1,'second_instalment',$2::jsonb,'wire_transfer',now()-interval '1 hour',null,null,'wsfx','TT')",
  [csmu,JSON.stringify([{category:'medical_charge',amount_usd:500}])],'INVALID_AMOUNT');
await expectErr('032: TRC is not part of the Russia card','exec',"select log_combined_payment($1,'second_instalment',$2::jsonb,'wire_transfer',now()-interval '1 hour',null,null,'wsfx','TT')",
  [csmu,JSON.stringify([{category:'trc_fee',amount_usd:1,amount_inr:88}])],'INVALID_CATEGORY');
const mixed = await pay032(csmu,'second_instalment',[{category:'second_instalment',amount_inr:300000},{category:'hostel_fee',amount_inr:70000},
  {category:'medical_charge',amount_inr:20000},{category:'documents_processing_fee',amount_usd:2900,amount_inr:255000}],'link_payment');
ok('032: one combined mixed-currency payment records four components (one shared group id)', mixed.length===4
  && (await db.query('select count(distinct payment_group_id)::int n from payment_transactions where id = any($1)',[mixed])).rows[0].n===1);
ok('032: component statuses are independent (Medical Charge partial, others paid, Personal Expenses untouched)',
  (await bal032(csmu,'second_instalment')).payment_status==='paid' && (await bal032(csmu,'hostel_fee')).payment_status==='paid'
  && (await bal032(csmu,'documents_processing_fee')).payment_status==='paid' && (await bal032(csmu,'medical_charge')).payment_status==='partial'
  && (await bal032(csmu,'personal_expenses')).student_fee_id===null);
await pay032(csmu,'second_instalment',[{category:'medical_charge',amount_inr:20000}],'wsfx');
ok('032: Second Instalment completes without Personal Expenses', (await Promise.all(['second_instalment','hostel_fee','medical_charge','documents_processing_fee'].map(c => bal032(csmu,c)))).every(r => r.payment_status==='paid'));
await expectErr('032: Personal Expenses needs an amount before it can be paid','exec',"select log_combined_payment($1,'second_instalment',$2::jsonb,'wire_transfer',now()-interval '1 hour',null,null,'wsfx','TT')",
  [csmu,JSON.stringify([{category:'personal_expenses',amount_inr:100}])],'INVALID_AMOUNT');
await pay032(csmu,'second_instalment',[{category:'personal_expenses',amount_usd:150,amount_inr:13000}],'wsfx');
const pePaid = await bal032(csmu,'personal_expenses');
ok('032: paying Personal Expenses creates its fee at the amount paid (USD)', pePaid.payment_status==='paid' && Number(pePaid.applicable_fee)===150 && pePaid.currency==='USD');
const syk = ru.SYKTYVKAR;
const peSet = (await as('exec',"select set_student_fee_amount($1,'personal_expenses',200,'Forex card') r",[syk]))[0].r;
ok('032: setting Personal Expenses creates the fee row and audits 0 → 200', Number(peSet.applicable_fee)===200 && peSet.payment_status==='pending'
  && (await db.query("select previous_amount::float8 p, revised_amount::float8 r from student_fee_override_audit where student_id=$1 and fee_category='personal_expenses'",[syk])).rows.map(r=>[r.p,r.r]).join()==='0,200');
await as('exec',"select set_student_fee_amount($1,'personal_expenses',250,null)",[syk]);
ok('032: Personal Expenses stays editable (029 revision 200 → 250)', Number((await bal032(syk,'personal_expenses')).applicable_fee)===250 && (await bal032(syk,'personal_expenses')).is_revised===true);
await as('exec',"select set_student_fee_amount($1,'medical_charge',45000,'Revised')",[syk]);
ok('032: Russia components reuse 029 overrides', Number((await bal032(syk,'medical_charge')).applicable_fee)===45000);
await expectErr('032: Georgia channel rules are unchanged (Documentation Fee is WSFX only)','exec',
  "select log_student_payment($1,'documents_processing_fee','wire_transfer',now()-interval '1 hour',10,880,null,'USD',null,null,'link_payment',null)",[seuNew],'INVALID_CHANNEL');
await expectErr('032: Georgia cannot pay a Medical Charge','exec',
  "select log_student_payment($1,'medical_charge','wire_transfer',now()-interval '1 hour',null,100,null,'INR',null,null,'wsfx',null)",[seuNew],'CATEGORY_EXCLUDED');
await expectErr('032: anon cannot read layouts','anon','select * from dms_layouts',[],'permission denied');
await expectErr('032: clients cannot edit payment layouts','exec',"delete from payment_layout_categories where layout='russia_v1'",[],'permission denied');
}
}

// ---------------------------------------------------------------- 033 Travel & Visa OCR records
{
const sql033 = readSql(laterMigrations.find(name => name.startsWith('033')));
const snapshot033 = async () => JSON.stringify((await db.query(`select
  (select count(*)::int from student_dms_items) items, (select count(*)::int from student_dms_files) files,
  (select count(*)::int from storage.objects) objects, (select count(*)::int from payment_transactions) pays,
  (select count(*)::int from activity_logs) logs`)).rows[0]);
const before033 = await snapshot033();
await db.exec(sql033);
console.log('applied 033');
ok('033: zero data loss (items, files, storage objects, payments and activity unchanged)', before033 === await snapshot033());
await db.exec(sql033);
ok('033 is idempotent (second run changes nothing)', before033 === await snapshot033());

const s033 = (await as('exec',"insert into students(first_name,university_id,state) values('OCR 033',$1,'Goa') returning id",[uni]))[0].id;
const tPath = n => `ocr/${s033}/flight_ticket/${crypto.randomUUID()}-${n}`;
const vPath = n => `ocr/${s033}/visa/${crypto.randomUUID()}-${n}`;
const putObj = (user, path) => as(user,"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
const register = (user, type, path, mime='application/pdf') => as(user,'select register_travel_document($1,$2,$3,$4,$5) r',[s033,type,path,path.split('/').pop(),mime]).then(r => r[0].r);
const acts = async action => (await db.query('select count(*)::int n from activity_logs where student_id=$1 and action=$2',[s033,action])).rows[0].n;

// Storage: any signed-in user can upload under ocr/<student>/<type>/; anon and malformed paths are refused.
const t1 = tPath('ticket.pdf');
await putObj('fin', t1);
ok('033: any signed-in user (finance role) can upload a ticket to the ocr/ prefix', (await as('fin','select name from storage.objects where name=$1',[t1])).length===1);
await expectErr('033: anon cannot upload OCR files','anon',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[tPath('x.pdf')],'');
await expectErr('033: unknown OCR folder is refused','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[`ocr/${s033}/boarding/${crypto.randomUUID()}-x.pdf`],'row-level security');
await expectErr('033: OCR upload for a missing student is refused','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[`ocr/${crypto.randomUUID()}/visa/x.pdf`],'row-level security');

// Register → pending row, idempotent per path, activity logged.
await expectErr('033: register needs the stored object','exec','select register_travel_document($1,$2,$3,$4,$5)',[s033,'flight_ticket',tPath('missing.pdf'),'missing.pdf','application/pdf'],'FILE_REQUIRED');
await expectErr('033: register rejects a path for another student','exec','select register_travel_document($1,$2,$3,$4,$5)',[s033,'flight_ticket',`ocr/${crypto.randomUUID()}/flight_ticket/x.pdf`,'x.pdf','application/pdf'],'VALIDATION_FAILED');
await expectErr('033: register rejects an unknown document type','exec','select register_travel_document($1,$2,$3,$4,$5)',[s033,'boarding_pass',t1,'x.pdf','application/pdf'],'VALIDATION_FAILED');
await expectErr('033: anon cannot register','anon','select register_travel_document($1,$2,$3,$4,$5)',[s033,'flight_ticket',t1,'x.pdf','application/pdf'],'permission denied');
const r1 = await register('fin','flight_ticket',t1);
ok('033: registered ticket starts pending and current', r1.ocr_status==='pending' && r1.is_current===true && r1.student_id===s033 && !('ocr_raw_json' in r1));
ok('033: registering the same upload again returns the same row (retry-safe)', (await register('fin','flight_ticket',t1)).id===r1.id
  && (await db.query('select count(*)::int n from student_flight_tickets where student_id=$1',[s033])).rows[0].n===1);
ok('033: ticket upload is logged once', await acts('travel.ticket_uploaded')===1);

// OCR result.
const extracted = (await as('exec',"select save_travel_document_ocr('flight_ticket',$1,'extracted',$2::jsonb,$3::jsonb) r",[r1.id,
  JSON.stringify({ passenger_name:' AARAV SHARMA ', airline:'Air Arabia', flight_number:'G9 463', pnr:'ABC123', departure_city:'Delhi',
    departure_airport_code:'DEL', departure_datetime:'2027-02-10T04:15:00', arrival_city:'Tbilisi', arrival_airport_code:'TBS',
    arrival_datetime:'2027-02-10T13:40:00', terminal:'', layover_summary:null, ocr_status:'manual', student_id:crypto.randomUUID() }),
  JSON.stringify({ model:'test' })]))[0].r;
ok('033: extracted fields are saved (trimmed, blanks → null, unknown keys ignored)', extracted.ocr_status==='extracted' && extracted.passenger_name==='AARAV SHARMA'
  && extracted.terminal===null && extracted.departure_datetime==='2027-02-10T04:15:00' && extracted.student_id===s033);
ok('033: raw OCR JSON is stored', (await db.query('select ocr_raw_json from student_flight_tickets where id=$1',[r1.id])).rows[0].ocr_raw_json.model==='test');
await as('exec',"select save_travel_document_ocr('flight_ticket',$1,'failed',$2::jsonb,null,'Blurry scan') r",[r1.id, JSON.stringify({ pnr:'ZZZ999' })]);
const afterFail = (await db.query('select pnr,ocr_status,ocr_error from student_flight_tickets where id=$1',[r1.id])).rows[0];
ok('033: a failed scan keeps existing fields and records the reason', afterFail.pnr==='ABC123' && afterFail.ocr_status==='failed' && afterFail.ocr_error==='Blurry scan');
ok('033: scans are logged', await acts('travel.ticket_scanned')===2);
await expectErr('033: invalid OCR status is refused','exec',"select save_travel_document_ocr('flight_ticket',$1,'pending','{}'::jsonb)",[r1.id],'VALIDATION_FAILED');

// Manual edit.
const edited = (await as('exec2',"select update_travel_document('flight_ticket',$1,$2::jsonb) r",[r1.id, JSON.stringify({ terminal:'T3', pnr:'ABC123' })]))[0].r;
ok('033: manual edit of a failed scan saves and marks it manual', edited.terminal==='T3' && edited.ocr_status==='manual' && edited.updated_by===U.exec2);
ok('033: edit log lists only the changed fields', (await db.query("select details from activity_logs where student_id=$1 and action='travel.ticket_updated'",[s033])).rows.map(r=>r.details.fields.join()).join('|')==='terminal');
const logs = await acts('travel.ticket_updated');
await as('exec',"select update_travel_document('flight_ticket',$1,$2::jsonb)",[r1.id, JSON.stringify({ terminal:'T3' })]);
ok('033: a no-op edit writes no activity', await acts('travel.ticket_updated')===logs);
await expectErr('033: invalid dates are refused with INVALID_FIELD','exec',"select update_travel_document('flight_ticket',$1,$2::jsonb)",[r1.id, JSON.stringify({ departure_datetime:'2027-02-30T10:00:00' })],'INVALID_FIELD');
await expectErr('033: clients cannot write OCR tables directly','exec',"update student_flight_tickets set pnr='HACK' where id=$1",[r1.id],'permission denied');
await expectErr('033: anon cannot read OCR tables','anon','select * from student_visa_records',[],'permission denied');

// New upload replaces the current ticket; history is kept.
const t2 = tPath('ticket-v2.png'); await putObj('exec', t2);
const r2 = await register('exec','flight_ticket',t2,'image/png');
const tickets = (await db.query('select id,is_current from student_flight_tickets where student_id=$1 order by created_at',[s033])).rows;
ok('033: a new ticket becomes current and the previous one stays as history', tickets.length===2 && tickets.find(t=>t.id===r1.id).is_current===false && tickets.find(t=>t.id===r2.id).is_current===true);

// Visa.
const v1 = vPath('visa.jpg'); await putObj('mgr', v1);
const vr = await register('mgr','visa',v1,'image/jpeg');
await as('mgr',"select save_travel_document_ocr('visa',$1,'manual','{}'::jsonb,null,'OCR is not configured') r",[vr.id]);
const visa = (await as('mgr',"select update_travel_document('visa',$1,$2::jsonb) r",[vr.id, JSON.stringify({ visa_number:'D1234567', entries:'Multiple', issue_date:'2027-01-05', expiry_date:'2028-01-04', destination_country:'Georgia' })]))[0].r;
ok('033: visa saved with typed dates and entries', visa.visa_number==='D1234567' && visa.entries==='Multiple' && visa.issue_date==='2027-01-05' && visa.ocr_status==='manual');
await expectErr('033: entries outside Single / Double / Multiple are refused','mgr',"select update_travel_document('visa',$1,$2::jsonb)",[vr.id, JSON.stringify({ entries:'Unlimited' })],'INVALID_FIELD');
ok('033: visa upload / scan / update are logged', await acts('visa.document_uploaded')===1 && await acts('visa.document_scanned')===1 && await acts('visa.document_updated')===1);
ok('033: every signed-in user reads OCR records', (await as('fin','select count(*)::int n from student_flight_tickets where student_id=$1',[s033]))[0].n===2
  && (await as('exec2','select count(*)::int n from student_visa_records where student_id=$1',[s033]))[0].n===1);

// Permanent deletion returns OCR files too.
const purged = (await as('exec','select delete_student_permanently($1) p',[s033]))[0].p;
ok('033: delete_student_permanently returns ticket and visa storage paths', [t1,t2,v1].every(p => purged.includes('student-documents/'+p))
  && (await db.query('select count(*)::int n from student_flight_tickets where student_id=$1',[s033])).rows[0].n===0);
}

// ---------------------------------------------------------------- 034 Multi-leg / layover flight tickets
{
const sql034 = readSql(laterMigrations.find(name => name.startsWith('034')));
// A direct ticket saved under 033 (before the segments column exists) must survive 034 untouched.
const s034 = (await as('exec',"insert into students(first_name,university_id,state) values('Legs 034',$1,'Goa') returning id",[uni]))[0].id;
const path034 = n => `ocr/${s034}/flight_ticket/${crypto.randomUUID()}-${n}`;
const put034 = path => as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
const reg034 = async path => { await put034(path); return (await as('exec','select register_travel_document($1,$2,$3,$4,$5) r',[s034,'flight_ticket',path,path.split('/').pop(),'application/pdf']))[0].r; };
const legacy = await reg034(path034('direct.pdf'));
await as('exec',"select save_travel_document_ocr('flight_ticket',$1,'extracted',$2::jsonb)",[legacy.id, JSON.stringify({ airline:'Air Arabia',
  flight_number:'G9 463', departure_airport_code:'DEL', departure_datetime:'2027-02-10T04:15:00', arrival_airport_code:'TBS', arrival_datetime:'2027-02-10T13:40:00' })]);
const snapshot034 = async () => JSON.stringify((await db.query(`select
  (select count(*)::int from student_flight_tickets) tickets, (select count(*)::int from storage.objects) objects,
  (select count(*)::int from activity_logs) logs,
  (select jsonb_agg(to_jsonb(t) - 'segments' order by t.id) from student_flight_tickets t) rows`)).rows[0]);
const before034 = await snapshot034();
await db.exec(sql034);
console.log('applied 034');
ok('034: zero data loss (every 033 ticket column, file and activity unchanged)', before034 === await snapshot034());
await db.exec(sql034);
ok('034 is idempotent (second run changes nothing)', before034 === await snapshot034());
const legacyRow = (await as('fin','select * from student_flight_tickets where id=$1',[legacy.id]))[0];
ok('034: existing direct tickets get an empty leg list and keep their summary', Array.isArray(legacyRow.segments) && legacyRow.segments.length===0
  && legacyRow.flight_number==='G9 463' && legacyRow.departure_airport_code==='DEL');
await expectErr('034: clients cannot write segments directly','exec',"update student_flight_tickets set segments='{}'::jsonb where id=$1",[legacy.id],'permission denied');
let constraintOk = false;
try { await db.query("update student_flight_tickets set segments='{}'::jsonb where id=$1",[legacy.id]); } catch (e) { constraintOk = /segments_array_check/.test(e.message); }
ok('034: a non-array segments value violates the check constraint', constraintOk);

// Old callers (no segments key) keep working.
const oldEdit = (await as('exec',"select update_travel_document('flight_ticket',$1,$2::jsonb) r",[legacy.id, JSON.stringify({ terminal:'T3' })]))[0].r;
ok('034: an edit without segments still saves and leaves the legs as they were', oldEdit.terminal==='T3' && Array.isArray(oldEdit.segments) && oldEdit.segments.length===0);

// OCR read of a two-leg itinerary.
const multi = await reg034(path034('fz.pdf'));
const legs = [
  { airline:'flydubai', flight_number:' fz446 ', departure_city:'Delhi', departure_airport_code:'del', departure_datetime:'2027-02-10T04:15',
    departure_terminal:'T3', arrival_city:'Dubai', arrival_airport_code:'DXB', arrival_datetime:'2027-02-10 06:35:00', arrival_terminal:'',
    flight_duration:'3h 50m', layover_after:'1h 25m', hacked:'x' },
  { airline:'flydubai', flight_number:'FZ721', departure_city:'Dubai', departure_airport_code:'DXB', departure_datetime:'2027-02-10T08:00:00',
    departure_terminal:'T2', arrival_city:'Tbilisi', arrival_airport_code:'TBS', arrival_datetime:'2027-02-10T11:30:00', arrival_terminal:null,
    flight_duration:'3h 30m', layover_after:'9h' },
  { flight_number:'', departure_city:'  ' },
];
const read = (await as('exec',"select save_travel_document_ocr('flight_ticket',$1,'extracted',$2::jsonb) r",[multi.id, JSON.stringify({
  airline:'flydubai', flight_number:'FZ446 / FZ721', departure_airport_code:'DEL', departure_datetime:'2027-02-10T04:15:00',
  arrival_airport_code:'TBS', arrival_datetime:'2027-02-10T11:30:00', layover_summary:'1 stop · DXB (1h 25m)', segments: legs })]))[0].r;
const [l1, l2] = read.segments ?? [];
ok('034: an OCR read stores every leg in order (empty legs dropped)', read.segments?.length===2 && l1.flight_number==='FZ446' && l2.flight_number==='FZ721');
ok('034: legs are normalised (IATA upper-cased, local datetimes, blanks → null, unknown keys dropped)',
  l1.departure_airport_code==='DEL' && l1.departure_datetime==='2027-02-10T04:15:00' && l1.arrival_datetime==='2027-02-10T06:35:00'
  && l1.arrival_terminal===null && !('hacked' in l1) && Object.keys(l1).length===12);
ok('034: the final leg never carries a layover', l1.layover_after==='1h 25m' && l2.layover_after===null);
ok('034: top-level summary columns are kept alongside the legs', read.flight_number==='FZ446 / FZ721' && read.departure_airport_code==='DEL'
  && read.arrival_airport_code==='TBS' && read.layover_summary==='1 stop · DXB (1h 25m)');

// Manual leg edits.
const edited = (await as('exec2',"select update_travel_document('flight_ticket',$1,$2::jsonb) r",[multi.id,
  JSON.stringify({ segments: [ { ...l1, layover_after:'2h 05m' }, l2 ], layover_summary:'1 stop · DXB (2h 05m)' })]))[0].r;
ok('034: staff can edit a leg (layover) through update_travel_document', edited.segments[0].layover_after==='2h 05m' && edited.ocr_status==='extracted');
ok('034: the edit log names segments as changed', (await db.query("select details from activity_logs where entity_id=$1 and action='travel.ticket_updated' order by created_at desc limit 1",[multi.id])).rows[0].details.fields.join()==='layover_summary,segments');
const added = (await as('exec',"select update_travel_document('flight_ticket',$1,$2::jsonb) r",[legacy.id,
  JSON.stringify({ segments: [ { flight_number:'G9 463', departure_airport_code:'DEL', arrival_airport_code:'SHJ' }, { flight_number:'G9 297', departure_airport_code:'SHJ', arrival_airport_code:'TBS' } ] })]))[0].r;
ok('034: a connecting leg can be added to a direct ticket by hand', added.segments.length===2 && added.segments[1].flight_number==='G9 297');
await expectErr('034: a bad airport code in a leg is refused','exec',"select update_travel_document('flight_ticket',$1,$2::jsonb)",[multi.id, JSON.stringify({ segments:[{ departure_airport_code:'DUBAI' }] })],'INVALID_FIELD');
await expectErr('034: an impossible leg datetime is refused','exec',"select update_travel_document('flight_ticket',$1,$2::jsonb)",[multi.id, JSON.stringify({ segments:[{ departure_datetime:'2027-02-30T10:00' }] })],'INVALID_FIELD');
await expectErr('034: a non-list segments value is refused','exec',"select update_travel_document('flight_ticket',$1,$2::jsonb)",[multi.id, JSON.stringify({ segments:'FZ446' })],'INVALID_FIELD');
await expectErr('034: more than 8 legs are refused','exec',"select update_travel_document('flight_ticket',$1,$2::jsonb)",[multi.id, JSON.stringify({ segments: Array.from({ length: 9 }, () => ({ flight_number:'X1' })) })],'INVALID_FIELD');
const cleared = (await as('exec',"select update_travel_document('flight_ticket',$1,$2::jsonb) r",[legacy.id, JSON.stringify({ segments:null })]))[0].r;
ok('034: segments null clears the legs back to a direct ticket', cleared.segments.length===0);

// A re-scan without legs replaces stale legs; a failed scan keeps them.
await as('exec',"select save_travel_document_ocr('flight_ticket',$1,'failed','{}'::jsonb,null,'Blurry')",[multi.id]);
ok('034: a failed re-scan keeps the saved legs', (await db.query('select jsonb_array_length(segments) n from student_flight_tickets where id=$1',[multi.id])).rows[0].n===2);
await as('exec',"select save_travel_document_ocr('flight_ticket',$1,'extracted',$2::jsonb)",[multi.id, JSON.stringify({ flight_number:'FZ446' })]);
ok('034: an extracted read without segments defaults them to []', (await db.query('select jsonb_array_length(segments) n from student_flight_tickets where id=$1',[multi.id])).rows[0].n===0);
await as('exec',"select save_travel_document_ocr('visa',$1,'extracted',$2::jsonb)",[(await (async () => { const vp = `ocr/${s034}/visa/${crypto.randomUUID()}-v.pdf`; await put034(vp);
  return (await as('exec','select register_travel_document($1,$2,$3,$4,$5) r',[s034,'visa',vp,'v.pdf','application/pdf']))[0].r.id; })()), JSON.stringify({ visa_number:'D1', segments:[{ flight_number:'X' }] })]);
ok('034: visas ignore a segments key', (await db.query('select visa_number from student_visa_records where student_id=$1',[s034])).rows[0].visa_number==='D1');
await expectErr('034: helpers are not callable by clients','exec',"select fn_flight_segments_clean('[]'::jsonb)",[],'permission denied');
await as('exec','select delete_student_permanently($1)',[s034]);
}

// ---------------------------------------------------------------- 035 Remove (soft-archive) the current ticket / visa
{
const sql035 = readSql(laterMigrations.find(name => name.startsWith('035')));
const s035 = (await as('exec',"insert into students(first_name,university_id,state) values('Archive 035',$1,'Goa') returning id",[uni]))[0].id;
const reg035 = async (type, name) => {
  const path = `ocr/${s035}/${type}/${crypto.randomUUID()}-${name}`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return { path, row: (await as('exec','select register_travel_document($1,$2,$3,$4,$5) r',[s035,type,path,name,'application/pdf']))[0].r };
};
const ticket = await reg035('flight_ticket','ticket.pdf');
const visaDoc = await reg035('visa','visa.pdf');
const snapshot035 = async () => JSON.stringify((await db.query(`select
  (select count(*)::int from student_flight_tickets) tickets, (select count(*)::int from student_visa_records) visas,
  (select count(*)::int from storage.objects) objects, (select count(*)::int from activity_logs) logs,
  (select jsonb_agg(to_jsonb(t) order by t.id) from student_flight_tickets t) ticket_rows,
  (select jsonb_agg(to_jsonb(v) order by v.id) from student_visa_records v) visa_rows`)).rows[0]);
const before035 = await snapshot035();
await db.exec(sql035);
console.log('applied 035');
ok('035: zero data loss (tickets, visas, files and activity unchanged)', before035 === await snapshot035());
await db.exec(sql035);
ok('035 is idempotent (second run changes nothing)', before035 === await snapshot035());

const removedLogs = async action => (await db.query('select count(*)::int n from activity_logs where student_id=$1 and action=$2',[s035,action])).rows[0].n;
const tRow = async id => (await db.query('select is_current, updated_by, storage_path from student_flight_tickets where id=$1',[id])).rows[0];
const res1 = (await as('fin','select archive_travel_document($1,$2) r',[s035,'flight_ticket']))[0].r;
ok('035: archive returns { archived: true } with the removed record', res1.archived===true && res1.record_id===ticket.row.id && res1.file==='ticket.pdf');
const archived = await tRow(ticket.row.id);
ok('035: the ticket row is kept but no longer current (soft-archive)', archived && archived.is_current===false && archived.updated_by===U.fin);
ok('035: the ticket file stays in storage', (await db.query("select count(*)::int n from storage.objects where bucket_id='student-documents' and name=$1",[ticket.path])).rows[0].n===1);
ok('035: the removal is logged once', await removedLogs('travel.ticket_removed')===1);
ok('035: no current ticket remains (the card shows the upload bar)', (await as('exec','select count(*)::int n from student_flight_tickets where student_id=$1 and is_current',[s035]))[0].n===0);
ok('035: removing the ticket leaves the visa current', (await db.query('select is_current from student_visa_records where id=$1',[visaDoc.row.id])).rows[0].is_current===true);

const res2 = (await as('exec','select archive_travel_document($1,$2) r',[s035,'flight_ticket']))[0].r;
ok('035: a second call still answers { archived: true } and changes nothing', res2.archived===true && res2.record_id===null
  && await removedLogs('travel.ticket_removed')===1 && (await tRow(ticket.row.id)).updated_by===U.fin);

const res3 = (await as('exec2','select archive_travel_document($1,$2) r',[s035,'visa']))[0].r;
ok('035: a visa is archived the same way and logged as visa.document_removed', res3.record_id===visaDoc.row.id
  && (await db.query('select is_current from student_visa_records where id=$1',[visaDoc.row.id])).rows[0].is_current===false
  && await removedLogs('visa.document_removed')===1);

const next = await reg035('flight_ticket','ticket-new.pdf');
ok('035: a new upload after removal becomes current; the archived one stays as history', next.row.is_current===true
  && (await db.query('select count(*)::int n from student_flight_tickets where student_id=$1',[s035])).rows[0].n===2
  && (await db.query("select details->>'replaced' r from activity_logs where entity_id=$1 and action='travel.ticket_uploaded'",[next.row.id])).rows[0].r==='false');

await expectErr('035: anon cannot archive','anon','select archive_travel_document($1,$2)',[s035,'flight_ticket'],'permission denied');
await expectErr('035: an unknown document type is refused','exec','select archive_travel_document($1,$2)',[s035,'boarding_pass'],'VALIDATION_FAILED');
await expectErr('035: a missing student is refused','exec','select archive_travel_document($1,$2)',[crypto.randomUUID(),'visa'],'NOT_FOUND');
const purged035 = (await as('exec','select delete_student_permanently($1) p',[s035]))[0].p;
ok('035: permanent deletion still returns archived files for purging', [ticket.path, visaDoc.path, next.path].every(p => purged035.includes('student-documents/'+p)));
}

// ---------------------------------------------------------------- 036 Visa start date (Valid From)
{
const sql036 = readSql(laterMigrations.find(name => name.startsWith('036')));
const s036 = (await as('exec',"insert into students(first_name,university_id,state) values('Start 036',$1,'Goa') returning id",[uni]))[0].id;
const reg036 = async name => {
  const path = `ocr/${s036}/visa/${crypto.randomUUID()}-${name}`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return (await as('exec','select register_travel_document($1,$2,$3,$4,$5) r',[s036,'visa',path,name,'application/pdf']))[0].r;
};
const v036 = await reg036('visa.pdf');
await as('exec',"select update_travel_document('visa',$1,$2::jsonb)",[v036.id, JSON.stringify({ issue_date:'2026-11-24', expiry_date:'2027-02-26' })]);
const snapshot036 = async () => JSON.stringify((await db.query(`select (select count(*)::int from activity_logs) logs,
  (select jsonb_agg(to_jsonb(v) order by v.id) from student_visa_records v) visa_rows,
  (select jsonb_agg(to_jsonb(t) order by t.id) from student_flight_tickets t) ticket_rows`)).rows[0]);
const before036 = await snapshot036();
await db.exec(sql036);
console.log('applied 036');
const after036 = await snapshot036();
const strip036 = json => json.replace(/"start_date": ?null,?/g, '');
ok('036: zero data loss (rows only gain the null start_date column)', strip036(before036) === strip036(after036) && before036 !== after036);
await db.exec(sql036);
ok('036 is idempotent (second run changes nothing)', after036 === await snapshot036());
ok('036: existing records keep their values and have no start date',
  (await db.query('select start_date, issue_date::text i from student_visa_records where id=$1',[v036.id])).rows.every(r => r.start_date===null && r.i==='2026-11-24'));
ok('036: start_date is a nullable date column',
  (await db.query("select data_type, is_nullable from information_schema.columns where table_name='student_visa_records' and column_name='start_date'")).rows[0]?.is_nullable==='YES');

const upd = (await as('exec',"select update_travel_document('visa',$1,$2::jsonb) r",[v036.id, JSON.stringify({ start_date:'2026-11-28' })]))[0].r;
ok('036: update_travel_document stores start_date and leaves the other dates', upd.start_date==='2026-11-28' && upd.issue_date==='2026-11-24' && upd.expiry_date==='2027-02-26');
ok('036: the edit is logged with the changed field name',
  (await db.query("select details from activity_logs where student_id=$1 and action='visa.document_updated' order by created_at desc limit 1",[s036])).rows[0].details.fields.includes('start_date'));
await expectErr('036: an impossible start_date is refused','exec',"select update_travel_document('visa',$1,$2::jsonb)",[v036.id, JSON.stringify({ start_date:'2026-02-31' })],'INVALID_FIELD');
const cleared036 = (await as('exec',"select update_travel_document('visa',$1,$2::jsonb) r",[v036.id, JSON.stringify({ start_date:'' })]))[0].r;
ok('036: an empty start_date clears it', cleared036.start_date===null);

const scanned = (await as('exec',"select save_travel_document_ocr('visa',$1,'extracted',$2::jsonb) r",[v036.id, JSON.stringify({ visa_number:'D3-1', issue_date:'2026-11-24', start_date:'2026-11-28', expiry_date:'2027-02-26' })]))[0].r;
ok('036: save_travel_document_ocr persists start_date from the scan', scanned.start_date==='2026-11-28' && scanned.visa_number==='D3-1');
await as('exec',"select save_travel_document_ocr('visa',$1,'failed','{}'::jsonb,null,'Blurry')",[v036.id]);
ok('036: a failed re-scan keeps the saved start_date', (await db.query('select start_date::text s from student_visa_records where id=$1',[v036.id])).rows[0].s==='2026-11-28');
const ignored = (await as('exec',"select update_travel_document('flight_ticket',$1,$2::jsonb) r",[(await (async () => { const p=`ocr/${s036}/flight_ticket/${crypto.randomUUID()}-t.pdf`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[p]);
  return (await as('exec','select register_travel_document($1,$2,$3,$4,$5) r',[s036,'flight_ticket',p,'t.pdf','application/pdf']))[0].r.id; })()), JSON.stringify({ start_date:'2026-11-28', pnr:'ABC123' })]))[0].r;
ok('036: flight tickets ignore start_date and keep their fields', ignored.pnr==='ABC123' && !('start_date' in ignored));
await as('exec','select delete_student_permanently($1)',[s036]);
}


// ---------------------------------------------------------------- 037 Passport Status options
{
const sql037 = readSql(laterMigrations.find(name => name.startsWith('037')));
const mk037 = async (name, status) => {
  const id = (await as('exec',"insert into students(first_name,university_id,state) values($1,$2,'Goa') returning id",[name, uni]))[0].id;
  // Legacy rows (e.g. 'pending') predate 037, so they are seeded directly like the data a live database already holds.
  if (status) await db.query('update students set passport_status=$2 where id=$1',[id, status]);
  return id;
};
const pend037 = await mk037('Pending 037', 'pending');
const appl037 = await mk037('Applied 037', 'applied');
const renew037 = await mk037('Renewal 037', 'renewal_required');
const none037 = await mk037('None 037', null);
const snapshot037 = async () => JSON.stringify((await db.query(`select
  (select count(*)::int from activity_logs) logs,
  (select jsonb_agg(to_jsonb(s) - 'passport_status' - 'updated_at' order by s.id) from students s) students,
  (select jsonb_agg(to_jsonb(i) order by i.id) from student_dms_items i) items,
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from student_dms_steps t) steps,
  (select jsonb_agg(to_jsonb(p) order by to_jsonb(p)::text) from payment_transactions p) payments`)).rows[0]);
const before037 = await snapshot037();
await db.exec(sql037);
console.log('applied 037');
const status037 = async id => (await db.query('select passport_status s from students where id=$1',[id])).rows[0].s;
ok('037: legacy pending becomes no_passport', await status037(pend037) === 'no_passport');
ok('037: applied / renewal_required / not recorded are kept', await status037(appl037) === 'applied' && await status037(renew037) === 'renewal_required' && await status037(none037) === null);
const after037 = await snapshot037();
ok('037: zero data loss (no workflow, DMS, payment, profile or activity row changes)', before037 === after037);
await db.exec(sql037);
ok('037 is idempotent (second run changes nothing)', after037 === await snapshot037());
ok('037: the students audit trigger is enabled again after the backfill',
  (await db.query("select bool_and(tgenabled <> 'D') e from pg_trigger where tgrelid='public.students'::regclass and not tgisinternal")).rows[0].e === true);
for (const v of ['no_passport','applied','active','renewal_required']) {
  await as('exec','update students set passport_status=$2 where id=$1',[none037, v]);
  ok(`037: staff can save passport status ${v}`, await status037(none037) === v);
}
const upd037 = await as('exec',"select details from activity_logs where student_id=$1 and action='student.updated' order by id desc limit 1",[none037]);
ok('037: passport status edits stay audited', upd037[0]?.details.fields.includes('passport_status'));
await expectErr('037: an unknown passport status is still rejected','exec',"update students set passport_status='valid' where id=$1",[none037],'check constraint');
for (const id of [pend037, appl037, renew037, none037]) await as('exec','select delete_student_permanently($1)',[id]);
}

// ---------------------------------------------------------------- 038 NEET scorecard records + history
{
const sql038 = readSql(laterMigrations.find(name => name.startsWith('038')));
const snapshot038 = async () => JSON.stringify((await db.query(`select
  (select count(*)::int from activity_logs) logs, (select count(*)::int from storage.objects) objects,
  (select jsonb_agg(to_jsonb(s) order by s.id) from students s) students,
  (select jsonb_agg(to_jsonb(v) order by v.id) from student_visa_records v) visas,
  (select jsonb_agg(to_jsonb(t) order by t.id) from student_flight_tickets t) tickets`)).rows[0]);
const before038 = await snapshot038();
await db.exec(sql038);
console.log('applied 038');
ok('038: zero data loss (students, tickets, visas, files and activity unchanged)', before038 === await snapshot038());
await db.exec(sql038);
ok('038 is idempotent (second run changes nothing)', before038 === await snapshot038());

const s038 = (await as('exec',"insert into students(first_name,university_id,state) values('NEET 038',$1,'Goa') returning id",[uni]))[0].id;
const nPath = n => `ocr/${s038}/neet_scorecard/${crypto.randomUUID()}-${n}`;
const putN = (user, path) => as(user,"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
const saveN = (user, path, fields, mime='application/pdf', size=120000, conf=null) =>
  as(user,'select save_neet_scorecard($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) r',[s038,path,path.split('/').pop().slice(37),mime,size,JSON.stringify(fields),conf && JSON.stringify(conf)]).then(r => r[0].r);
const hist = async () => (await db.query('select * from student_neet_history where student_id=$1 order by created_at, action',[s038])).rows;
const nActs = async action => (await db.query('select count(*)::int n from activity_logs where student_id=$1 and action=$2',[s038,action])).rows[0].n;

// Storage: the 033 ocr/ policy now also accepts neet_scorecard; other folders are still refused.
const p1 = nPath('scorecard.pdf');
await putN('fin', p1);
ok('038: any signed-in user can upload a scorecard to ocr/<student>/neet_scorecard/', (await as('fin','select name from storage.objects where name=$1',[p1])).length===1);
await expectErr('038: anon cannot upload scorecards','anon',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[nPath('x.pdf')],'');
await expectErr('038: unknown OCR folders are still refused','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[`ocr/${s038}/neet/${crypto.randomUUID()}-x.pdf`],'row-level security');
const t038 = `ocr/${s038}/flight_ticket/${crypto.randomUUID()}-t.pdf`;
await putN('exec', t038);
ok('038: ticket / visa uploads keep working under the recreated policy', (await as('exec','select name from storage.objects where name=$1',[t038])).length===1);

// Validation.
await expectErr('038: save needs the stored object','exec','select save_neet_scorecard($1,$2,$3,$4,$5,$6::jsonb)',[s038,nPath('missing.pdf'),'missing.pdf','application/pdf',100,'{}'],'FILE_REQUIRED');
await expectErr('038: save rejects a path for another student','exec','select save_neet_scorecard($1,$2,$3,$4,$5,$6::jsonb)',[s038,`ocr/${crypto.randomUUID()}/neet_scorecard/x.pdf`,'x.pdf','application/pdf',100,'{}'],'VALIDATION_FAILED');
await expectErr('038: save rejects a ticket path','exec','select save_neet_scorecard($1,$2,$3,$4,$5,$6::jsonb)',[s038,t038,'t.pdf','application/pdf',100,'{}'],'VALIDATION_FAILED');
await expectErr('038: save rejects other file types','exec','select save_neet_scorecard($1,$2,$3,$4,$5,$6::jsonb)',[s038,p1,'x.docx','application/msword',100,'{}'],'VALIDATION_FAILED');
await expectErr('038: save rejects files over 15 MB','exec','select save_neet_scorecard($1,$2,$3,$4,$5,$6::jsonb)',[s038,p1,'x.pdf','application/pdf',16*1024*1024,'{}'],'VALIDATION_FAILED');
await expectErr('038: anon cannot save','anon','select save_neet_scorecard($1,$2,$3,$4,$5,$6::jsonb)',[s038,p1,'x.pdf','application/pdf',100,'{}'],'permission denied');
await expectErr('038: edit before any upload is refused','exec','select update_neet_record($1,$2::jsonb)',[s038,'{"category":"SC"}'],'NOT_FOUND');
await expectErr('038: a missing student is refused','exec','select update_neet_record($1,$2::jsonb)',[crypto.randomUUID(),'{}'],'NOT_FOUND');
await expectErr('038: over-long values are refused','exec','select save_neet_scorecard($1,$2,$3,$4,$5,$6::jsonb)',[s038,p1,'x.pdf','application/pdf',100,JSON.stringify({ category:'x'.repeat(61) })],'INVALID_FIELD');

// First upload: record + 'uploaded' history + activity; a blank field keeps needs_review on.
const r1 = await saveN('fin', p1, { candidate_number:' 2401 0123 45 ', application_number:'240411234567', total_marks_obtained:'540 / 720',
  all_india_rank:'125430', category:null, student_id:crypto.randomUUID(), needs_review:false }, 'application/pdf', 120000, { candidate_number:0.98, category:null });
ok('038: first save creates the record (whitespace collapsed, unknown keys ignored)', r1.student_id===s038 && r1.candidate_number==='2401 0123 45'
  && r1.total_marks_obtained==='540 / 720' && r1.category===null && r1.file_size===120000 && r1.uploaded_by===U.fin && !('ocr_raw_json' in r1));
ok('038: a blank field keeps needs_review on and confidence is stored', r1.needs_review===true && r1.ocr_confidence.candidate_number===0.98);
let h = await hist();
ok('038: the upload is in history with a snapshot of the five fields', h.length===1 && h[0].action==='uploaded' && h[0].storage_path===p1
  && h[0].all_india_rank==='125430' && h[0].actor_id===U.fin && h[0].previous_storage_path===null
  && h[0].changed_fields.join()==='candidate_number,application_number,total_marks_obtained,all_india_rank');
ok('038: the upload is logged in activity', await nActs('neet.scorecard_uploaded')===1);
const again = await saveN('fin', p1, { candidate_number:'2401 0123 45', application_number:'240411234567', total_marks_obtained:'540 / 720', all_india_rank:'125430' });
ok('038: re-saving the same upload (retry) changes nothing and logs nothing', again.id===r1.id && (await hist()).length===1 && await nActs('neet.scorecard_uploaded')===1);

// Manual edit.
const e1 = (await as('exec2','select update_neet_record($1,$2::jsonb) r',[s038, JSON.stringify({ category:'OBC-NCL', all_india_rank:'125430' })]))[0].r;
ok('038: staff edit saves and clears needs_review once every field is filled', e1.category==='OBC-NCL' && e1.needs_review===false && e1.updated_by===U.exec2);
h = await hist();
ok('038: the edit is in history with only the changed field', h.length===2 && h[1].action==='edited' && h[1].changed_fields.join()==='category'
  && h[1].category==='OBC-NCL' && h[1].actor_id===U.exec2);
ok('038: the edit is logged in activity', await nActs('neet.record_updated')===1);
await as('exec','select update_neet_record($1,$2::jsonb)',[s038, JSON.stringify({ category:'OBC-NCL' })]);
ok('038: a no-op edit writes no history and no activity', (await hist()).length===2 && await nActs('neet.record_updated')===1);
const cleared = (await as('exec','select update_neet_record($1,$2::jsonb) r',[s038, JSON.stringify({ all_india_rank:'  ' })]))[0].r;
ok('038: clearing a field turns needs_review back on', cleared.all_india_rank===null && cleared.needs_review===true);

// Replacement: the record points at the new file; the previous file is kept in storage and in history.
const p2 = nPath('scorecard-v2.png'); await putN('mgr', p2);
const r2 = await saveN('mgr', p2, { candidate_number:'2401012345', application_number:'240411234567', total_marks_obtained:'560', all_india_rank:'98000', category:'OBC-NCL' }, 'image/png', 2048);
ok('038: replacing keeps one record per student pointing at the new file', r2.id===r1.id && r2.storage_path===p2 && r2.mime_type==='image/png'
  && r2.total_marks_obtained==='560' && r2.needs_review===false && r2.uploaded_by===U.mgr
  && (await db.query('select count(*)::int n from student_neet_records where student_id=$1',[s038])).rows[0].n===1);
h = await hist();
const rep = h.find(x => x.action==='replaced');
ok('038: the replacement is in history with the previous file metadata', rep && rep.storage_path===p2 && rep.previous_storage_path===p1
  && rep.previous_file_name==='scorecard.pdf' && rep.previous_mime_type==='application/pdf' && Number(rep.previous_file_size)===120000);
ok('038: the previous scorecard stays in storage', (await db.query("select count(*)::int n from storage.objects where bucket_id='student-documents' and name=$1",[p1])).rows[0].n===1);
ok('038: the replacement is logged in activity', await nActs('neet.scorecard_replaced')===1);
await expectErr('038: an already-replaced upload cannot be saved again','exec','select save_neet_scorecard($1,$2,$3,$4,$5,$6::jsonb)',[s038,p1,'scorecard.pdf','application/pdf',120000,'{}'],'VALIDATION_FAILED');

// RLS: read for every signed-in user, no direct writes, history immutable.
ok('038: every signed-in user reads the record and history', (await as('fin','select count(*)::int n from student_neet_records where student_id=$1',[s038]))[0].n===1
  && (await as('exec2','select count(*)::int n from student_neet_history where student_id=$1',[s038]))[0].n===h.length);
await expectErr('038: anon cannot read NEET records','anon','select * from student_neet_records',[],'permission denied');
await expectErr('038: anon cannot read NEET history','anon','select * from student_neet_history',[],'permission denied');
await expectErr('038: clients cannot write NEET records directly','exec',"update student_neet_records set category='SC' where student_id=$1",[s038],'permission denied');
await expectErr('038: clients cannot insert history','exec',"insert into student_neet_history(student_id,action) values($1,'edited')",[s038],'permission denied');
await expectErr('038: clients cannot delete history','exec','delete from student_neet_history where student_id=$1',[s038],'permission denied');
try { await db.query("update student_neet_history set category='SC' where student_id=$1",[s038]); ok('038: history rows are immutable (owner update refused)', false); }
catch (e) { ok('038: history rows are immutable (owner update refused)', e.hint==='IMMUTABLE'); }

// Permanent deletion returns every scorecard (current + replaced) and removes the rows.
const purged038 = (await as('exec','select delete_student_permanently($1) p',[s038]))[0].p;
ok('038: delete_student_permanently returns current and replaced scorecards', [p1, p2].every(p => purged038.includes('student-documents/'+p)));
ok('038: deleting the student removes the NEET record and history', (await db.query('select (select count(*)::int from student_neet_records where student_id=$1) + (select count(*)::int from student_neet_history where student_id=$1) n',[s038])).rows[0].n===0);
}

// ---------------------------------------------------------------- 039 NEET credentials (encrypted password) + audit
{
const sql039 = readSql(laterMigrations.find(name => name.startsWith('039')));
const snapshot039 = async () => JSON.stringify((await db.query(`select
  (select count(*)::int from activity_logs) logs,
  (select jsonb_agg(to_jsonb(s) order by s.id) from students s) students,
  (select jsonb_agg(to_jsonb(r) order by r.id) from student_neet_records r) neet`)).rows[0]);
const before039 = await snapshot039();
await db.exec(sql039);
console.log('applied 039');
ok('039: zero data loss (students, NEET records and activity unchanged)', before039 === await snapshot039());
await db.exec(sql039);
ok('039 is idempotent (second run changes nothing)', before039 === await snapshot039());

const s039 = (await as('exec',"insert into students(first_name,university_id,state) values('NEET 039',$1,'Goa') returning id",[uni]))[0].id;
// Shaped like the server's AES-256-GCM output (base64; 12-byte IV, 16-byte tag). The DB never sees plaintext.
const secret = (c) => ({ ciphertext: Buffer.from(c).toString('base64'), iv: Buffer.alloc(12, 7).toString('base64'), auth_tag: Buffer.alloc(16, 9).toString('base64'), key_version: 1 });
const saveC = (user, fields, pw=null, student=s039) =>
  as(user,'select save_neet_credentials($1,$2::jsonb,$3::jsonb) r',[student, JSON.stringify(fields), pw && JSON.stringify(pw)]).then(r => r[0].r);
const raw = async () => (await db.query('select * from student_neet_credentials where student_id=$1',[s039])).rows[0];
const audit = async () => (await db.query('select * from student_neet_credentials_audit where student_id=$1 order by created_at, action',[s039])).rows;
const cActs = async action => (await db.query('select count(*)::int n from activity_logs where student_id=$1 and action=$2',[s039,action])).rows[0].n;
async function asService(sql, params=[]) {
  await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub','',false)"); await db.exec('set role service_role');
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); }
}

ok('039: no credentials before the first save', (await as('exec','select get_neet_credentials($1) r',[s039]))[0].r === null);
await expectErr('039: an empty first save is refused','exec','select save_neet_credentials($1,$2::jsonb)',[s039,'{}'],'VALIDATION_FAILED');
await expectErr('039: an invalid email is refused','exec','select save_neet_credentials($1,$2::jsonb)',[s039,JSON.stringify({ email:'not-an-email' })],'INVALID_FIELD');
await expectErr('039: a malformed encrypted password is refused','exec','select save_neet_credentials($1,$2::jsonb,$3::jsonb)',
  [s039,JSON.stringify({ candidate_name:'A' }),JSON.stringify({ ciphertext:'plain text!', iv:'x', auth_tag:'y', key_version:1 })],'VALIDATION_FAILED');
await expectErr('039: a missing student is refused','exec','select save_neet_credentials($1,$2::jsonb)',[crypto.randomUUID(),JSON.stringify({ candidate_name:'A' })],'NOT_FOUND');
await expectErr('039: anon cannot save','anon','select save_neet_credentials($1,$2::jsonb)',[s039,JSON.stringify({ candidate_name:'A' })],'permission denied');
await expectErr('039: anon cannot read','anon','select get_neet_credentials($1)',[s039],'permission denied');

const pw1 = secret('ciphertext-one');
const c1 = await saveC('exec', { candidate_name:'  Aarav   Sharma ', application_number:'240411234567', email:'aarav@example.com', registration_number:'' }, pw1);
ok('039: the first save stores the cleaned fields and reports has_password only', c1.candidate_name==='Aarav Sharma' && c1.registration_number===null
  && c1.has_password===true && c1.updated_by===U.exec && c1.updated_by_name==='exec');
ok('039: the safe shape never contains ciphertext, IV or tag', !Object.keys(c1).some(k => k.startsWith('password_')) && !JSON.stringify(c1).includes(pw1.ciphertext));
let r = await raw();
ok('039: only the encrypted parts are stored', r.password_ciphertext===pw1.ciphertext && r.password_iv===pw1.iv && r.password_auth_tag===pw1.auth_tag && r.password_key_version===1);
let a = await audit();
ok('039: the first save is audited as created with field names only', a.length===1 && a[0].action==='created' && a[0].actor_id===U.exec
  && a[0].changed_fields.join()==='candidate_name,application_number,email,password');
ok('039: the save is logged in activity without any secret', await cActs('neet.credentials_created')===1
  && !(await db.query("select details::text d from activity_logs where student_id=$1 and action like 'neet.credentials_%'",[s039])).rows.some(x => x.d.includes(pw1.ciphertext)));

const c2 = await saveC('exec2', { email:'new@example.com' });
r = await raw();
ok('039: editing a field without a password keeps the encrypted password untouched', c2.email==='new@example.com' && c2.has_password
  && r.password_ciphertext===pw1.ciphertext && r.password_iv===pw1.iv && r.password_auth_tag===pw1.auth_tag && c2.updated_by===U.exec2);
a = await audit();
ok('039: the edit is audited as updated with only the changed field', a.length===2 && a[1].action==='updated' && a[1].changed_fields.join()==='email' && a[1].actor_id===U.exec2);
await saveC('exec', { email:'new@example.com', candidate_name:'Aarav Sharma' });
ok('039: a no-op save writes no audit and no activity', (await audit()).length===2 && await cActs('neet.credentials_updated')===1);
const pw2 = { ...secret('ciphertext-two'), iv: Buffer.alloc(12, 3).toString('base64') };
await saveC('fin', {}, pw2);
r = await raw();
a = await audit();
ok('039: a new password replaces ciphertext, IV and tag and is audited as a password change', r.password_ciphertext===pw2.ciphertext && r.password_iv===pw2.iv
  && a.length===3 && a[2].changed_fields.join()==='password');
ok('039: one credentials row per student', (await db.query('select count(*)::int n from student_neet_credentials where student_id=$1',[s039])).rows[0].n===1);
ok('039: every signed-in user reads the safe fields', (await as('fin','select get_neet_credentials($1) r',[s039]))[0].r.email==='new@example.com');

// Zero client access to the credentials table (ciphertext can never reach PostgREST / the browser).
await expectErr('039: clients cannot select the credentials table','exec','select password_ciphertext from student_neet_credentials',[],'permission denied');
await expectErr('039: anon cannot select the credentials table','anon','select * from student_neet_credentials',[],'permission denied');
await expectErr('039: clients cannot insert credentials','exec','insert into student_neet_credentials(student_id) values($1)',[s039],'permission denied');
await expectErr('039: clients cannot update credentials','exec',"update student_neet_credentials set email='x@y.z'",[],'permission denied');
await expectErr('039: clients cannot delete credentials','exec','delete from student_neet_credentials',[],'permission denied');
await expectErr('039: signed-in users cannot call the reveal RPC','exec','select reveal_neet_credential_secret($1,$2)',[s039,U.exec],'permission denied');
await expectErr('039: anon cannot call the reveal RPC','anon','select reveal_neet_credential_secret($1,$2)',[s039,U.exec],'permission denied');
await expectErr('039: internal helpers are not callable','exec','select fn_neet_credentials_safe($1)',[s039],'permission denied');

// Reveal (service role, after the Server Action checked the staff session): audited, returns ciphertext only.
try { await asService('select reveal_neet_credential_secret($1,$2)',[s039, crypto.randomUUID()]); ok('039: reveal needs an active staff actor', false); }
catch (e) { ok('039: reveal needs an active staff actor', e.hint==='FORBIDDEN'); }
const rev = (await asService('select reveal_neet_credential_secret($1,$2) r',[s039, U.mgr]))[0].r;
a = await audit();
ok('039: reveal returns the encrypted parts for server-side decryption', rev.ciphertext===pw2.ciphertext && rev.iv===pw2.iv && rev.auth_tag===pw2.auth_tag && rev.key_version===1);
ok('039: reveal is audited as password_revealed with the actor and no values', a.length===4 && a[3].action==='password_revealed' && a[3].actor_id===U.mgr && a[3].changed_fields.length===0);
const s039b = (await as('exec',"insert into students(first_name,university_id,state) values('NEET 039 B',$1,'Goa') returning id",[uni]))[0].id;
await saveC('exec', { candidate_name:'No Password' }, null, s039b);
try { await asService('select reveal_neet_credential_secret($1,$2)',[s039b, U.exec]); ok('039: reveal without a stored password is refused', false); }
catch (e) { ok('039: reveal without a stored password is refused', e.hint==='NOT_FOUND'); }

// Audit: readable, never writable, immutable even for the owner.
ok('039: signed-in users can read the audit trail', (await as('exec2','select count(*)::int n from student_neet_credentials_audit where student_id=$1',[s039]))[0].n===4);
await expectErr('039: clients cannot insert audit rows','exec',"insert into student_neet_credentials_audit(student_id,action) values($1,'created')",[s039],'permission denied');
await expectErr('039: clients cannot delete audit rows','exec','delete from student_neet_credentials_audit where student_id=$1',[s039],'permission denied');
try { await db.query("update student_neet_credentials_audit set action='updated' where student_id=$1",[s039]); ok('039: audit rows are immutable (owner update refused)', false); }
catch (e) { ok('039: audit rows are immutable (owner update refused)', e.hint==='IMMUTABLE'); }
try { await db.query('delete from student_neet_credentials_audit where student_id=$1',[s039]); ok('039: audit rows cannot be deleted while the student exists', false); }
catch (e) { ok('039: audit rows cannot be deleted while the student exists', e.hint==='IMMUTABLE'); }

// Cascade: deleting the student removes the credentials and their audit trail.
await as('exec','select delete_student_permanently($1)',[s039]);
ok('039: deleting the student cascades to credentials and audit', (await db.query('select (select count(*)::int from student_neet_credentials where student_id=$1) + (select count(*)::int from student_neet_credentials_audit where student_id=$1) n',[s039])).rows[0].n===0);
await as('fin','select delete_student_permanently($1)',[s039b]);
ok('039: deleting a student without a password cascades too', (await db.query('select count(*)::int n from student_neet_credentials where student_id=$1',[s039b])).rows[0].n===0);
}

// ---------------------------------------------------------------- 040 Courier & Document Tracking
{
const sql040 = readSql(laterMigrations.find(name => name.startsWith('040')));
const snapshot040 = async () => JSON.stringify((await db.query(`select
  (select count(*)::int from activity_logs) logs,
  (select jsonb_agg(to_jsonb(s) order by s.id) from students s) students,
  (select jsonb_agg(to_jsonb(i) order by i.id) from student_dms_items i) items,
  (select jsonb_agg(to_jsonb(f) order by f.id) from student_dms_files f) files`)).rows[0]);
const before040 = await snapshot040();
await db.exec(sql040);
console.log('applied 040');
ok('040: zero data loss (students, DMS items, files and activity unchanged)', before040 === await snapshot040());
await db.exec(sql040);
ok('040 is idempotent (second run changes nothing)', before040 === await snapshot040());

const s040 = (await as('exec',"insert into students(first_name,university_id,state) values('Courier 040',$1,'Goa') returning id",[uni]))[0].id;
const other040 = (await as('exec',"insert into students(first_name,university_id,state) values('Courier Other',$1,'Goa') returning id",[uni]))[0].id;
const item = async (title, sid=s040) => (await db.query('select id, stage_short_name from student_dms_items where student_id=$1 and title=$2 and not is_archived',[sid,title])).rows[0];
const birth = await item('Birth Certificate');
const passport = await item('Student Passport');
const folder = (await db.query('select id from student_dms_items where student_id=$1 and is_folder limit 1',[s040])).rows[0];
const otherBirth = await item('Birth Certificate', other040);
ok('040: fixture items exist', Boolean(birth && passport && folder && otherBirth));

const ship = { courier_slug:'bluedart', courier_name:'Blue Dart', tracking_number:' 7890 1234 56 ', dispatch_date:'2026-12-01', origin:'Panaji', destination:'Delhi', notes:'Originals', tracking_provider:'manual' };
const create = (user, s, docs, sid=s040) => as(user,'select create_courier_shipment($1,$2::jsonb,$3::jsonb) r',[sid, JSON.stringify(s), JSON.stringify(docs)]).then(r => r[0].r);
const p1 = await create('exec', ship, [{ student_dms_item_id: birth.id, is_custom:false }, { document_name:'  Sponsor  Affidavit ', is_custom:true }]);
ok('040: the parcel is saved with a normalised tracking number, Pending Sync, no source', p1.tracking_number==='7890123456' && p1.status_bucket==='pending_sync'
  && p1.status_source==='none' && p1.tracking_provider==='manual' && p1.external_tracker_id===null && p1.created_by===U.exec && !('raw_provider_payload' in p1));
const d1 = p1.documents.find(d => !d.is_custom), c1 = p1.documents.find(d => d.is_custom);
ok('040: a linked document snapshots the checklist title and stage', d1.student_dms_item_id===birth.id && d1.document_name==='Birth Certificate' && d1.stage_name===birth.stage_short_name);
ok('040: a custom document keeps its cleaned name and the custom category', c1.document_name==='Sponsor Affidavit' && c1.student_dms_item_id===null && c1.document_category==='custom');
const acts040 = async action => (await db.query('select count(*)::int n from activity_logs where student_id=$1 and action=$2',[s040,action])).rows[0].n;
ok('040: creating a parcel is logged in activity', await acts040('courier.shipment_created')===1);

await expectErr('040: anon cannot create parcels','anon','select create_courier_shipment($1,$2::jsonb,$3::jsonb)',[s040,JSON.stringify(ship),'[]'],'permission denied');
await expectErr('040: an unknown courier is refused','exec','select create_courier_shipment($1,$2::jsonb,$3::jsonb)',[s040,JSON.stringify({...ship,courier_slug:'pigeon',tracking_number:'AB123'}),JSON.stringify([{document_name:'X',is_custom:true}])],'VALIDATION_FAILED');
await expectErr('040: an invalid tracking number is refused','exec','select create_courier_shipment($1,$2::jsonb,$3::jsonb)',[s040,JSON.stringify({...ship,tracking_number:'#$'}),JSON.stringify([{document_name:'X',is_custom:true}])],'VALIDATION_FAILED');
await expectErr('040: a parcel needs at least one document','exec','select create_courier_shipment($1,$2::jsonb,$3::jsonb)',[s040,JSON.stringify({...ship,tracking_number:'AB124'}),'[]'],'VALIDATION_FAILED');
await expectErr('040: another student\'s document is refused','exec','select create_courier_shipment($1,$2::jsonb,$3::jsonb)',[s040,JSON.stringify({...ship,tracking_number:'AB125'}),JSON.stringify([{student_dms_item_id:otherBirth.id,is_custom:false}])],'VALIDATION_FAILED');
await expectErr('040: a folder is not a document','exec','select create_courier_shipment($1,$2::jsonb,$3::jsonb)',[s040,JSON.stringify({...ship,tracking_number:'AB126'}),JSON.stringify([{student_dms_item_id:folder.id,is_custom:false}])],'VALIDATION_FAILED');
await expectErr('040: the same document twice in one parcel is refused','exec','select create_courier_shipment($1,$2::jsonb,$3::jsonb)',[s040,JSON.stringify({...ship,tracking_number:'AB127'}),JSON.stringify([{student_dms_item_id:birth.id,is_custom:false},{student_dms_item_id:birth.id,is_custom:false}])],'VALIDATION_FAILED');
await expectErr('040: the same tracking number twice for a student is refused','exec','select create_courier_shipment($1,$2::jsonb,$3::jsonb)',[s040,JSON.stringify({...ship,tracking_number:'7890123456'}),JSON.stringify([{document_name:'X',is_custom:true}])],'DUPLICATE_TRACKING');
ok('040: refused attempts left no partial parcel', (await db.query('select count(*)::int n from student_courier_shipments where student_id=$1',[s040])).rows[0].n===1);

// Re-dispatch: the same document in a NEW parcel; the earlier parcel and its documents stay as they were.
const p1Before = JSON.stringify((await db.query('select * from student_courier_shipment_documents where shipment_id=$1 order by id',[p1.id])).rows);
const p2 = await create('fin', { ...ship, courier_slug:'dhl', courier_name:'DHL Express', tracking_number:'JD0146000012' }, [{ student_dms_item_id: birth.id, is_custom:false }, { student_dms_item_id: passport.id, is_custom:false }]);
ok('040: re-dispatching a document creates a new parcel and keeps the old one', p2.id!==p1.id && p2.documents.length===2
  && p1Before===JSON.stringify((await db.query('select * from student_courier_shipment_documents where shipment_id=$1 order by id',[p1.id])).rows));

// RLS: every signed-in user reads, nobody writes directly.
ok('040: every signed-in user reads parcels, documents and events', (await as('exec2','select count(*)::int n from student_courier_shipments where student_id=$1',[s040]))[0].n===2
  && (await as('fin','select count(*)::int n from student_courier_shipment_documents where shipment_id=$1',[p1.id]))[0].n===2);
await expectErr('040: anon cannot read parcels','anon','select * from student_courier_shipments',[],'permission denied');
await expectErr('040: anon cannot read events','anon','select * from student_courier_events',[],'permission denied');
await expectErr('040: clients cannot update parcels directly','exec',"update student_courier_shipments set status_bucket='delivered' where id=$1",[p1.id],'permission denied');
await expectErr('040: clients cannot insert events directly','exec',"insert into student_courier_events(shipment_id,event_fingerprint,source,event_title) values($1,'x','api','Fake')",[p1.id],'permission denied');
await expectErr('040: clients cannot delete parcels directly','exec','delete from student_courier_shipments where id=$1',[p1.id],'permission denied');
await expectErr('040: internal helpers are not callable','exec','select fn_courier_apply($1,$2::jsonb,null)',[p1.id,'{}'],'permission denied');
await expectErr('040: signed-in users cannot call the webhook RPC','exec',"select apply_courier_webhook('ship24','t','x','{}'::jsonb)",[],'permission denied');

// Refresh cooldown (60 s) — enforced in the database.
const begin = user => as(user,'select begin_courier_refresh($1) r',[p1.id]).then(r => r[0].r);
ok('040: the first refresh proceeds', (await begin('exec')).proceed===true);
await expectErr('040: a second refresh within 60 s is refused','exec2','select begin_courier_refresh($1)',[p1.id],'COOLDOWN');
const expireCooldown = id => db.query("update student_courier_shipments set last_sync_attempt_at=now()-interval '61 seconds' where id=$1",[id]);
await expireCooldown(p1.id);
ok('040: after the cooldown a refresh proceeds again', (await begin('exec')).proceed===true);

// API results: real events stored once (fingerprint), provider fields from the provider only.
const ev = (fp, bucket, title, at, loc='Mumbai Hub') => ({ fingerprint: fp, status_bucket: bucket, title, code: bucket, location: loc, event_at: at, raw: { t: title } });
const apiResult = (events, extra={}) => ({ ok:true, provider:'ship24', external_tracker_id:'trk-1', status_bucket:'in_transit', provider_status_text:'Shipment in transit',
  provider_status_code:'in_transit', latest_location:'Mumbai Hub', latest_event_at:'2026-12-02T10:00:00Z', expected_delivery_date:'2026-12-06', delivered_at:null,
  events, raw:{ full:true }, ...extra });
const sync = (user, id, result) => as(user,'select record_courier_sync($1,$2::jsonb) r',[id, JSON.stringify(result)]).then(r => r[0].r);
const evs1 = [ev('ship24:id:e1','awaiting_pickup','Shipment information received','2026-12-01T09:00:00Z','Panaji'), ev('ship24:id:e2','in_transit','In transit','2026-12-02T10:00:00Z')];
let s1 = await sync('exec', p1.id, apiResult(evs1));
ok('040: an API sync stores its events and status (source api)', s1.ok && s1.inserted_events===2 && s1.shipment.status_bucket==='in_transit' && s1.shipment.status_source==='api'
  && s1.shipment.tracking_provider==='ship24' && s1.shipment.external_tracker_id==='trk-1' && s1.shipment.expected_delivery_date==='2026-12-06'
  && s1.shipment.events.length===2 && s1.shipment.events[0].event_title==='In transit' && s1.shipment.consecutive_failures===0);
ok('040: the raw provider payload stays out of the parcel JSON', !('raw_provider_payload' in s1.shipment) && !('raw_event' in s1.shipment.events[0]));
ok('040: a status change from the API is logged in activity', await acts040('courier.status_changed')===1);
s1 = await sync('exec', p1.id, apiResult(evs1));
ok('040: re-applying the same events inserts nothing (fingerprint dedupe)', s1.inserted_events===0
  && (await db.query('select count(*)::int n from student_courier_events where shipment_id=$1',[p1.id])).rows[0].n===2 && await acts040('courier.status_changed')===1);
s1 = await sync('exec', p1.id, apiResult([], { status_bucket:null, provider_status_text:null, latest_location:null, latest_event_at:null, expected_delivery_date:null, external_tracker_id:'other' }));
ok('040: missing provider values never erase earlier API data, and the tracker id is never replaced', s1.shipment.status_bucket==='in_transit'
  && s1.shipment.latest_location==='Mumbai Hub' && s1.shipment.expected_delivery_date==='2026-12-06' && s1.shipment.external_tracker_id==='trk-1');

// Transient failure: history kept, error recorded, status unchanged.
s1 = await sync('exec', p1.id, { ok:false, provider:'ship24', error_code:'NETWORK_ERROR', error_message:'Could not reach Ship24.' });
ok('040: a failed sync keeps history and status and records the error', s1.ok===false && s1.shipment.status_bucket==='in_transit' && s1.shipment.events.length===2
  && s1.shipment.last_sync_error==='Could not reach Ship24.' && s1.shipment.consecutive_failures===1);
s1 = await sync('exec', p1.id, apiResult(evs1));
ok('040: the next successful sync clears the error', s1.shipment.last_sync_error===null && s1.shipment.consecutive_failures===0);
await expectErr('040: an unknown provider bucket is refused','exec','select record_courier_sync($1,$2::jsonb)',[p1.id,JSON.stringify(apiResult([], { status_bucket:'lost' }))],'VALIDATION_FAILED');

// Manual milestones: tagged manual, provider fields untouched; an older API scan does not override a newer manual one.
const manual = (user, id, status, title, at=null, loc=null) => as(user,'select add_manual_courier_update($1,$2,$3,$4,$5::timestamptz,$6) r',[id,status,title,loc,at,'Called the branch']).then(r => r[0].r);
await expectErr('040: Pending Sync cannot be logged manually','exec','select add_manual_courier_update($1,$2,$3)',[p1.id,'pending_sync','x'],'VALIDATION_FAILED');
await expectErr('040: a manual update needs a description','exec','select add_manual_courier_update($1,$2,$3)',[p1.id,'in_transit','  '],'VALIDATION_FAILED');
await expectErr('040: a manual update cannot be in the future','exec',"select add_manual_courier_update($1,$2,$3,null,now()+interval '1 day')",[p1.id,'in_transit','x'],'VALIDATION_FAILED');
const m1 = await manual('exec2', p1.id, 'out_for_delivery', 'Branch confirms out for delivery', '2026-12-03T08:00:00Z', 'Delhi');
const mEv = m1.events.find(e => e.source==='manual');
ok('040: a manual update is stored as a manual event and sets the status (source manual)', m1.status_bucket==='out_for_delivery' && m1.status_source==='manual'
  && mEv && mEv.event_title==='Branch confirms out for delivery' && mEv.created_by===U.exec2 && mEv.event_fingerprint.startsWith('manual:'));
ok('040: a manual update never touches the provider fields', m1.provider_status_text==='In transit' || m1.provider_status_text==='Shipment in transit');
ok('040: a manual update is logged in activity', await acts040('courier.manual_update')===1);
s1 = await sync('exec', p1.id, apiResult(evs1));
ok('040: an older API scan does not override a newer manual milestone', s1.shipment.status_bucket==='out_for_delivery' && s1.shipment.status_source==='manual');

// Delivered (API): delivered_at from the provider, polling stops, refresh skips the provider.
s1 = await sync('exec', p1.id, apiResult([...evs1, ev('ship24:id:e3','delivered','Delivered','2026-12-04T12:30:00Z','Delhi')],
  { status_bucket:'delivered', provider_status_text:'Delivered', latest_event_at:'2026-12-04T12:30:00Z', delivered_at:'2026-12-04T12:30:00Z', latest_location:'Delhi' }));
ok('040: delivered (API) stops polling and stores the provider delivery time', s1.shipment.status_bucket==='delivered' && s1.shipment.status_source==='api'
  && s1.shipment.polling_stopped===true && new Date(s1.shipment.delivered_at).toISOString()==='2026-12-04T12:30:00.000Z' && s1.inserted_events===1);
await expireCooldown(p1.id);
const done = await begin('exec');
ok('040: a delivered parcel is not refreshed (no provider call)', done.proceed===false && done.reason==='tracking_complete');

// Manual Delivered also stops polling, but never invents delivered_at.
const m2 = await manual('exec', p2.id, 'delivered', 'Handed over at embassy counter');
ok('040: manual delivered stops polling without a provider delivery time', m2.polling_stopped===true && m2.delivered_at===null && m2.status_source==='manual');

// Events are append-only.
try { await db.query("update student_courier_events set event_title='edited' where shipment_id=$1",[p1.id]); ok('040: events are immutable (owner update refused)', false); }
catch (e) { ok('040: events are immutable (owner update refused)', e.hint==='IMMUTABLE'); }

// Webhook (service role): matched by tracker id, deduplicated; unknown trackers are acknowledged with 0.
const p3 = await create('exec', { ...ship, courier_slug:'fedex', courier_name:'FedEx', tracking_number:'794600000001' }, [{ document_name:'Embassy file', is_custom:true }]);
await sync('exec', p3.id, apiResult([ev('17track:h:a','in_transit','Departed','2026-12-02T01:00:00Z')], { provider:'17track', external_tracker_id:'794600000001:100003' }));
const asSvc = async (sql, params=[]) => { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub','',false)"); await db.exec('set role service_role');
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); } };
const hook = (provider, ext, num, result) => asSvc('select apply_courier_webhook($1,$2,$3,$4::jsonb) n',[provider,ext,num,JSON.stringify(result)]).then(r => r[0].n);
const pushed = apiResult([ev('17track:h:a','in_transit','Departed','2026-12-02T01:00:00Z'), ev('17track:h:b','out_for_delivery','Out for delivery','2026-12-03T06:00:00Z')],
  { status_bucket:'out_for_delivery', latest_event_at:'2026-12-03T06:00:00Z', provider:'17track', external_tracker_id:'794600000001:100003' });
ok('040: a webhook push updates the parcel matched by tracker id', await hook('17track','794600000001:100003','794600000001', pushed)===1);
const p3now = (await db.query('select status_bucket, updated_by, (select count(*)::int from student_courier_events where shipment_id=$1) n from student_courier_shipments where id=$1',[p3.id])).rows[0];
ok('040: webhook events are deduplicated against polled ones', p3now.status_bucket==='out_for_delivery' && p3now.n===2);
ok('040: a duplicate webhook push changes nothing', await hook('17track','794600000001:100003','794600000001', pushed)===1
  && (await db.query('select count(*)::int n from student_courier_events where shipment_id=$1',[p3.id])).rows[0].n===2);
ok('040: an unknown tracker is acknowledged without changes', await hook('ship24','nope','NOPE123', apiResult([]))===0);
ok('040: a webhook status change is logged with no actor', (await db.query("select count(*)::int n from activity_logs where entity_id=$1 and action='courier.status_changed' and actor_id is null",[p3.id])).rows[0].n===1);

// Permanent deletion: parcels, documents and events cascade; DMS links were set null first; no storage paths owned.
const purged040 = (await as('exec','select delete_student_permanently($1) p',[s040]))[0].p;
ok('040: deleting the student removes every parcel, document and event', (await db.query(`select
  (select count(*)::int from student_courier_shipments where student_id=$1)
  + (select count(*)::int from student_courier_shipment_documents where shipment_id = any($2::uuid[]))
  + (select count(*)::int from student_courier_events where shipment_id = any($2::uuid[])) n`,[s040,[p1.id,p2.id,p3.id]])).rows[0].n===0);
ok('040: courier tracking adds no storage paths to purge', !purged040.some(p => p.includes('courier')));
ok('040: the other student is untouched', (await db.query('select count(*)::int n from students where id=$1',[other040])).rows[0].n===1);
await as('exec','select delete_student_permanently($1)',[other040]);
}

// ---------------------------------------------------------------- 041 Courier tracker recovery
{
const sql041 = readSql(laterMigrations.find(name => name.startsWith('041')));
const snap041 = async () => JSON.stringify((await db.query(`select (select count(*)::int from activity_logs) logs,
  (select jsonb_agg(to_jsonb(s) order by s.id) from student_courier_shipments s) parcels,
  (select jsonb_agg(to_jsonb(e) order by e.id) from student_courier_events e) events`)).rows[0]);
const before041 = await snap041();
await db.exec(sql041);
console.log('applied 041');
await db.exec(sql041);
ok('041 is idempotent and changes no parcel or event', before041 === await snap041());

const s041 = (await as('exec',"insert into students(first_name,university_id,state) values('Courier 041',$1,'Goa') returning id",[uni]))[0].id;
const create = (s) => as('exec','select create_courier_shipment($1,$2::jsonb,$3::jsonb) r',[s041, JSON.stringify(s), JSON.stringify([{ document_name:'Originals', is_custom:true }])]).then(r => r[0].r);
const base = { courier_slug:'bluedart', courier_name:'Blue Dart', tracking_number:'17991319850', tracking_provider:'manual' };
const q1 = await create(base);
ok('041: DHL eCommerce is a valid courier', (await create({ ...base, courier_slug:'dhl_ecommerce', courier_name:'DHL eCommerce' })).courier_slug==='dhl_ecommerce');
await expectErr('041: an unknown courier is still refused','exec','select create_courier_shipment($1,$2::jsonb,$3::jsonb)',[s041,JSON.stringify({...base,courier_slug:'pigeon',tracking_number:'AB999'}),JSON.stringify([{document_name:'X',is_custom:true}])],'VALIDATION_FAILED');
await expectErr('041: fn_courier_slugs is internal','exec','select fn_courier_slugs()',[],'permission denied');

// Cooldown: 15 s while waiting for the first courier scan.
const begin = id => as('exec','select begin_courier_refresh($1) r',[id]).then(r => r[0].r);
const attemptAgo = (id, s) => db.query(`update student_courier_shipments set last_sync_attempt_at=now()-make_interval(secs => $2) where id=$1`,[id, s]);
ok('041: first refresh proceeds', (await begin(q1.id)).proceed===true);
await expectErr('041: a pending parcel still has a short cooldown','exec','select begin_courier_refresh($1)',[q1.id],'COOLDOWN');
await attemptAgo(q1.id, 16);
ok('041: a pending parcel can be refreshed again after 15 s', (await begin(q1.id)).proceed===true);

// A tracker registered without hints and with no scans: an empty sync keeps the parcel Pending Sync…
const sync = (id, result) => as('exec','select record_courier_sync($1,$2::jsonb) r',[id, JSON.stringify(result)]).then(r => r[0].r);
const res = (extra) => ({ ok:true, provider:'ship24', external_tracker_id:'old-trk', status_bucket:'pending_sync', provider_status_text:null, provider_status_code:null,
  latest_location:null, latest_event_at:null, expected_delivery_date:null, delivered_at:null, route_origin:null, route_destination:null, events:[], raw:null, ...extra });
let r = await sync(q1.id, res({}));
ok('041: an empty sync stays Pending Sync with the first tracker id', r.shipment.status_bucket==='pending_sync' && r.shipment.external_tracker_id==='old-trk' && r.shipment.status_source==='none');
// …and the re-created (hinted) tracker is adopted together with its real scans and the courier-reported route.
const ev = (id, bucket, title, at, loc) => ({ fingerprint:`ship24:id:${id}`, status_bucket:bucket, title, code:null, location:loc, event_at:at, raw:{} });
r = await sync(q1.id, res({ external_tracker_id:'new-trk', status_bucket:'delivered', provider_status_text:'Shipment Delivered', provider_status_code:'delivery_delivered',
  latest_location:'Mahendragarh', latest_event_at:'2026-12-05T06:11:00Z', delivered_at:'2026-12-05T06:11:00Z', route_origin:'Goa', route_destination:'Mahendragarh',
  events:[ev('a','in_transit','Shipment Picked Up','2026-12-02T13:11:00Z','Goa'), ev('b','delivered','Shipment Delivered','2026-12-05T06:11:00Z','Mahendragarh')] }));
ok('041: a parcel with no courier scans adopts the re-created tracker', r.shipment.external_tracker_id==='new-trk' && r.inserted_events===2
  && r.shipment.status_bucket==='delivered' && r.shipment.polling_stopped===true);
ok('041: the courier-reported route is stored; staff origin / destination untouched', r.shipment.route_origin==='Goa' && r.shipment.route_destination==='Mahendragarh'
  && r.shipment.origin===null && r.shipment.destination===null);
r = await sync(q1.id, res({ external_tracker_id:'third-trk', route_origin:null, route_destination:null }));
ok('041: once real scans exist the tracker id and route are kept', r.shipment.external_tracker_id==='new-trk' && r.shipment.route_origin==='Goa' && r.shipment.status_bucket==='delivered');

// A parcel with real scans keeps the 60 s cooldown.
const q2 = await create({ ...base, tracking_number:'AB1000' });
await sync(q2.id, res({ external_tracker_id:'t2', status_bucket:'in_transit', events:[ev('c','in_transit','Arrived','2026-12-02T10:00:00Z','Delhi')] }));
await attemptAgo(q2.id, 20);
await expectErr('041: a parcel with courier scans keeps the 60 s cooldown','exec','select begin_courier_refresh($1)',[q2.id],'COOLDOWN');
await attemptAgo(q2.id, 61);
ok('041: …and refreshes after 60 s', (await begin(q2.id)).proceed===true);
await as('exec','select delete_student_permanently($1)',[s041]);
}

// ---------------------------------------------------------------- 042 Student Affidavit Generator (versioned, append-only)
{
const sql042 = readSql(laterMigrations.find(name => name.startsWith('042')));
const snap042 = async () => JSON.stringify((await db.query(`select (select count(*)::int from activity_logs) logs,
  (select jsonb_agg(to_jsonb(s) order by s.id) from students s) students,
  (select jsonb_agg(to_jsonb(f) order by f.id) from student_dms_files f) files,
  (select jsonb_agg(to_jsonb(r) order by r.id) from student_neet_records r) neet`)).rows[0]);
const before042 = await snap042();
await db.exec(sql042);
console.log('applied 042');
ok('042: zero data loss (students, DMS files, NEET records and activity unchanged)', before042 === await snap042());
await db.exec(sql042);
ok('042 is idempotent (second run changes nothing)', before042 === await snap042());
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const mimes = (await db.query("select allowed_mime_types m from storage.buckets where id='student-documents'")).rows[0].m;
ok('042: the private bucket accepts DOCX once and keeps its other types', mimes.filter(m => m===DOCX).length===1
  && ['application/pdf','image/jpeg','image/png','image/webp'].every(m => mimes.includes(m)));

const sA = (await as('exec',"insert into students(first_name,university_id,state) values('Affidavit A',$1,'Goa') returning id",[uni]))[0].id;
const sB = (await as('exec',"insert into students(first_name,university_id,state) values('Affidavit B',$1,'Goa') returning id",[uni]))[0].id;
const folder = (s, id) => `affidavits/${s}/${id}/`;
const put = (user, name) => as(user,"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[name]);
const record = (user, { id, student, slug='financial-sponsorship', snapshot={ student_name:'Affidavit A' }, docx, docxSize=24000, pdf=null, pdfSize=null, status='unavailable', error=null }) =>
  as(user,'select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11) r',
    [id, student, slug, 'Affidavit of Financial Support', JSON.stringify(snapshot), docx, docxSize, pdf, pdfSize, status, error]).then(r => r[0].r);
const fresh = async (student, withPdf = true, user = 'exec') => {
  const id = crypto.randomUUID();
  const docx = folder(student, id) + 'financial-sponsorship.docx', pdf = folder(student, id) + 'financial-sponsorship.pdf';
  await put(user, docx); if (withPdf) await put(user, pdf);
  return { id, docx, pdf };
};

// Storage: insert-only affidavits/<student>/<new id>/<file>.docx|pdf.
const f1 = await fresh(sA);
ok('042: any signed-in user can upload generated files to affidavits/<student>/<id>/', (await as('fin','select count(*)::int n from storage.objects where name in ($1,$2)',[f1.docx, f1.pdf]))[0].n===2);
await expectErr('042: an unknown student folder is refused','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[`affidavits/${crypto.randomUUID()}/${crypto.randomUUID()}/a.docx`],'row-level security');
await expectErr('042: a non-uuid affidavit folder is refused','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[`affidavits/${sA}/latest/a.docx`],'row-level security');
await expectErr('042: other file types are refused','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[folder(sA, crypto.randomUUID())+'a.exe'],'row-level security');
await expectErr('042: nested folders are refused','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[folder(sA, crypto.randomUUID())+'x/a.pdf'],'row-level security');
await expectErr('042: anon cannot upload','anon',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[folder(sA, crypto.randomUUID())+'a.pdf'],'permission denied');

// Guardrails.
await expectErr('042: the DOCX must be uploaded first','exec','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7)',
  [crypto.randomUUID(), sA, 'financial-sponsorship', 'X', '{}', folder(sA, crypto.randomUUID())+'a.docx', 100],'VALIDATION_FAILED');
{ const id = crypto.randomUUID();
  await expectErr('042: a missing DOCX object is refused','exec','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7)',[id, sA, 'financial-sponsorship', 'X', '{}', folder(sA, id)+'a.docx', 100],'FILE_REQUIRED'); }
await expectErr('042: a path in another student\'s folder is refused (isolation)','exec','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7)',[f1.id, sB, 'financial-sponsorship', 'X', '{}', f1.docx, 100],'VALIDATION_FAILED');
await expectErr('042: ready needs a PDF','exec','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7,null,null,$8)',[f1.id, sA, 'financial-sponsorship', 'X', '{}', f1.docx, 100, 'ready'],'VALIDATION_FAILED');
await expectErr('042: a PDF cannot be attached unless ready','exec','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10)',[f1.id, sA, 'financial-sponsorship', 'X', '{}', f1.docx, 100, f1.pdf, 50, 'failed'],'VALIDATION_FAILED');
await expectErr('042: unknown PDF status is refused','exec','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7,null,null,$8)',[f1.id, sA, 'financial-sponsorship', 'X', '{}', f1.docx, 100, 'maybe'],'VALIDATION_FAILED');
await expectErr('042: the snapshot must be an object','exec','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7)',[f1.id, sA, 'financial-sponsorship', 'X', '[]', f1.docx, 100],'VALIDATION_FAILED');
await expectErr('042: a bad template slug is refused','exec','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7)',[f1.id, sA, 'Financial Sponsorship', 'X', '{}', f1.docx, 100],'VALIDATION_FAILED');
await expectErr('042: a missing student is refused','exec','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7)',[f1.id, crypto.randomUUID(), 'financial-sponsorship', 'X', '{}', f1.docx, 100],'NOT_FOUND');
await expectErr('042: anon cannot record','anon','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7)',[f1.id, sA, 'financial-sponsorship', 'X', '{}', f1.docx, 100],'permission denied');

// Versioning: regenerating creates version + 1 and never overwrites the earlier version.
const v1 = await record('exec', { id: f1.id, student: sA, docx: f1.docx, pdf: f1.pdf, pdfSize: 9000, status: 'ready', snapshot: { student_name:'Affidavit A', sponsor_aadhaar_number:'1234 5678 9012' } });
ok('042: first generation is version 1 with its PDF', v1.version===1 && v1.pdf_status==='ready' && v1.pdf_storage_path===f1.pdf && v1.generated_by===U.exec && v1.pdf_error===null);
const v1Row = JSON.stringify((await db.query('select * from student_generated_affidavits where id=$1',[v1.id])).rows[0]);
const f2 = await fresh(sA, false, 'mgr');
const v2 = await record('mgr', { id: f2.id, student: sA, docx: f2.docx, status: 'unavailable', error: 'No PDF converter is configured.', snapshot: { student_name:'Affidavit A (edited)' } });
ok('042: regenerating creates version 2 (PDF unavailable keeps its reason)', v2.version===2 && v2.pdf_status==='unavailable' && v2.pdf_storage_path===null && v2.pdf_error==='No PDF converter is configured.');
ok('042: version 1 is unchanged after regenerating', v1Row === JSON.stringify((await db.query('select * from student_generated_affidavits where id=$1',[v1.id])).rows[0]));
const f3 = await fresh(sA, false);
const other = await record('exec', { id: f3.id, student: sA, slug: 'undertaking', docx: f3.docx });
ok('042: versions count per template', other.version===1);
const fb = await fresh(sB, false);
const b1 = await record('exec', { id: fb.id, student: sB, docx: fb.docx, snapshot: { student_name:'Affidavit B' } });
ok('042: versions count per student (isolation)', b1.version===1 && b1.student_id===sB);
await expectErr('042: the same affidavit id cannot be recorded twice','exec','select record_student_affidavit($1,$2,$3,$4,$5::jsonb,$6,$7)',[f1.id, sA, 'financial-sponsorship', 'X', '{}', f1.docx, 100],'DUPLICATE');
await expectErr('042: a recorded version\'s folder cannot receive new files','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[folder(sA, v1.id)+'financial-sponsorship-2.docx'],'row-level security');
const acts = (await db.query("select details from activity_logs where student_id=$1 and action='affidavit.generated' order by created_at, id",[sA])).rows;
ok('042: every generation is logged in activity without the entered values', acts.length===3 && acts[0].details.version===1 && acts[1].details.version===2
  && !JSON.stringify(acts).includes('1234 5678 9012'));

// RLS: every signed-in user reads; no direct writes; rows immutable.
ok('042: every signed-in user reads the history', (await as('fin','select count(*)::int n from student_generated_affidavits where student_id=$1',[sA]))[0].n===3);
await expectErr('042: anon cannot read affidavits','anon','select * from student_generated_affidavits',[],'permission denied');
await expectErr('042: clients cannot insert directly','exec',"insert into student_generated_affidavits(student_id,template_slug,affidavit_name,version,docx_storage_path,docx_file_size,pdf_status) values($1,'x','x',9,'p',1,'unavailable')",[sA],'permission denied');
await expectErr('042: clients cannot update','exec',"update student_generated_affidavits set version=9 where student_id=$1",[sA],'permission denied');
await expectErr('042: clients cannot delete','exec','delete from student_generated_affidavits where student_id=$1',[sA],'permission denied');
try { await db.query("update student_generated_affidavits set affidavit_name='x' where id=$1",[v1.id]); ok('042: rows are immutable (owner update refused)', false); }
catch (e) { ok('042: rows are immutable (owner update refused)', e.hint==='IMMUTABLE'); }
ok('042: no student profile column was written', (await db.query('select first_name from students where id=$1',[sA])).rows[0].first_name==='Affidavit A');

// Permanent deletion returns every DOCX + PDF and removes the rows; the other student is untouched.
const purged042 = (await as('exec','select delete_student_permanently($1) p',[sA]))[0].p;
ok('042: delete_student_permanently returns every generated DOCX and PDF', [f1.docx, f1.pdf, f2.docx, f3.docx].every(p => purged042.includes('student-documents/'+p)));
ok('042: deleting the student removes its affidavit rows', (await db.query('select count(*)::int n from student_generated_affidavits where student_id=$1',[sA])).rows[0].n===0);
ok('042: the other student\'s affidavit is untouched', (await db.query('select count(*)::int n from student_generated_affidavits where student_id=$1',[sB])).rows[0].n===1);
await as('exec','select delete_student_permanently($1)',[sB]);
}

// ---------------------------------------------------------------- 043 Name Diversion Details (per student, per person)
{
const sql043 = readSql(laterMigrations.find(name => name.startsWith('043')));
const snap043 = async () => JSON.stringify((await db.query(`select (select count(*)::int from activity_logs) logs,
  (select jsonb_agg(to_jsonb(s) order by s.id) from students s) students,
  (select jsonb_agg(to_jsonb(a) order by a.id) from student_generated_affidavits a) affidavits`)).rows[0]);
const before043 = await snap043();
await db.exec(sql043);
console.log('applied 043');
ok('043: zero data loss (students, generated affidavits and activity unchanged)', before043 === await snap043());
await db.exec(sql043);
ok('043 is idempotent (second run changes nothing)', before043 === await snap043());

const sA = (await as('exec',"insert into students(first_name,university_id,state) values('Diversion A',$1,'Goa') returning id",[uni]))[0].id;
const sB = (await as('exec',"insert into students(first_name,university_id,state) values('Diversion B',$1,'Goa') returning id",[uni]))[0].id;
const save = (user, student, role, passport, aadhaar, pan, bank) =>
  as(user,'select save_name_diversion_profile($1,$2,$3,$4,$5,$6) r',[student, role, passport, aadhaar, pan, bank]).then(r => r[0].r);
const rowOf = async (student, role) => (await db.query('select * from student_name_diversion_profiles where student_id=$1 and person_role=$2',[student, role])).rows[0];

// Upsert per (student, person); blanks become null; whitespace is collapsed.
const m1 = await save('exec', sA, 'mother', '  SUNITA   RAMESH NAIK ', 'SUNITA NAIK', '', null);
ok('043: saves a person\'s names (blank → null, whitespace collapsed)', m1.person_role==='mother' && m1.passport_name==='SUNITA RAMESH NAIK'
  && m1.aadhaar_name==='SUNITA NAIK' && m1.pan_name===null && m1.bank_statement_name===null && m1.updated_by===U.exec);
const m2 = await save('fin', sA, 'mother', 'SUNITA RAMESH NAIK', null, 'SUNITA R NAIK', 'MRS SUNITA NAIK');
ok('043: saving again updates the same row (one per student + person)', m2.id===m1.id && m2.aadhaar_name===null && m2.pan_name==='SUNITA R NAIK'
  && m2.bank_statement_name==='MRS SUNITA NAIK' && m2.updated_by===U.fin);
for (const role of ['student','father','sponsor']) await save('mgr', sA, role, null, null, null, null);
ok('043: all four persons are stored separately; an all-null row is allowed', (await db.query('select count(*)::int n from student_name_diversion_profiles where student_id=$1',[sA])).rows[0].n===4
  && (await rowOf(sA, 'sponsor')).passport_name===null);
const unchanged = await rowOf(sA, 'mother');
await save('exec', sA, 'mother', 'SUNITA RAMESH NAIK', null, 'SUNITA R NAIK', 'MRS SUNITA NAIK');
ok('043: a save without changes keeps updated_at / updated_by', JSON.stringify(unchanged) === JSON.stringify(await rowOf(sA, 'mother')));

// Student isolation.
await save('exec', sB, 'mother', 'LATA RAO', 'LATA S RAO', null, null);
ok('043: another student\'s mother is a separate row', (await rowOf(sA, 'mother')).passport_name==='SUNITA RAMESH NAIK' && (await rowOf(sB, 'mother')).passport_name==='LATA RAO');
ok('043: the student\'s CRM profile is never written', (await db.query('select first_name from students where id=$1',[sA])).rows[0].first_name==='Diversion A');

// Validation.
await expectErr('043: unknown person is refused','exec','select save_name_diversion_profile($1,$2,null,null,null,null)',[sA,'uncle'],'VALIDATION_FAILED');
await expectErr('043: missing student is refused','exec','select save_name_diversion_profile($1,$2,null,null,null,null)',[crypto.randomUUID(),'father'],'NOT_FOUND');
await expectErr('043: names over 120 characters are refused','exec','select save_name_diversion_profile($1,$2,$3,null,null,null)',[sA,'father','X'.repeat(121)],'VALIDATION_FAILED');
await expectErr('043: braces / angle brackets are refused','exec','select save_name_diversion_profile($1,$2,$3,null,null,null)',[sA,'father','{student_name}'],'VALIDATION_FAILED');

// Activity: person + changed field names only, never the names themselves.
const acts043 = (await db.query("select details from activity_logs where student_id=$1 and action='name_diversion.saved' order by created_at, id",[sA])).rows;
ok('043: changes are logged with field names only', acts043.length===2 && acts043[0].details.person==='mother'
  && JSON.stringify(acts043[1].details.fields)===JSON.stringify(['aadhaar_name','pan_name','bank_statement_name']) && !JSON.stringify(acts043).includes('SUNITA'));

// RLS: every signed-in user reads; no direct writes; anon nothing.
ok('043: every signed-in user reads the details', (await as('fin','select count(*)::int n from student_name_diversion_profiles where student_id=$1',[sA]))[0].n===4);
await expectErr('043: anon cannot read','anon','select * from student_name_diversion_profiles',[],'permission denied');
await expectErr('043: anon cannot save','anon','select save_name_diversion_profile($1,$2,null,null,null,null)',[sA,'father'],'permission denied');
await expectErr('043: clients cannot insert directly','exec',"insert into student_name_diversion_profiles(student_id,person_role) values($1,'father')",[sB],'permission denied');
await expectErr('043: clients cannot update directly','exec',"update student_name_diversion_profiles set passport_name='X' where student_id=$1",[sA],'permission denied');
await expectErr('043: clients cannot delete directly','exec','delete from student_name_diversion_profiles where student_id=$1',[sA],'permission denied');
try { await db.query("insert into student_name_diversion_profiles(student_id,person_role) values($1,'mother')",[sA]); ok('043: one row per (student, person)', false); }
catch (e) { ok('043: one row per (student, person)', /unique|duplicate/i.test(e.message)); }
try { await db.query("insert into student_name_diversion_profiles(student_id,person_role) values($1,'uncle')",[sB]); ok('043: the person check constraint holds', false); }
catch (e) { ok('043: the person check constraint holds', /check/i.test(e.message)); }

// Cascade: permanent deletion removes the student's rows; the other student keeps theirs.
await as('exec','select delete_student_permanently($1)',[sA]);
ok('043: deleting the student removes its name details (cascade)', (await db.query('select count(*)::int n from student_name_diversion_profiles where student_id=$1',[sA])).rows[0].n===0);
ok('043: the other student\'s details are untouched', (await db.query('select count(*)::int n from student_name_diversion_profiles where student_id=$1',[sB])).rows[0].n===1);
await as('exec','select delete_student_permanently($1)',[sB]);
}

// ---------------------------------------------------------------- 044 Saved Person Details (student / mother / father)
{
const sql044 = readSql(laterMigrations.find(name => name.startsWith('044')));
// Rows that exist before 044: a sponsor row (must be removed) and a father row (must survive with its names).
const pre = (await as('exec',"insert into students(first_name,university_id,state) values('Profile Pre',$1,'Goa') returning id",[uni]))[0].id;
await as('exec','select save_name_diversion_profile($1,$2,$3,null,null,null)',[pre,'sponsor','UNCLE SPONSOR']);
await as('exec','select save_name_diversion_profile($1,$2,$3,$4,null,null)',[pre,'father','RAMESH NAIK','RAMESH K NAIK']);
const snap044 = async () => JSON.stringify((await db.query(`select (select jsonb_agg(to_jsonb(s) order by s.id) from students s) students,
  (select jsonb_agg(to_jsonb(a) order by a.id) from student_generated_affidavits a) affidavits`)).rows[0]);
const before044 = await snap044();
await db.exec(sql044);
console.log('applied 044');
ok('044: students and generated affidavits unchanged', before044 === await snap044());
const afterFirst = JSON.stringify((await db.query('select * from student_name_diversion_profiles order by id')).rows);
await db.exec(sql044);
ok('044 is idempotent (second run changes nothing)', afterFirst === JSON.stringify((await db.query('select * from student_name_diversion_profiles order by id')).rows));
const preRows = (await db.query('select * from student_name_diversion_profiles where student_id=$1 order by person_role',[pre])).rows;
ok('044: sponsor rows are deleted, other persons keep their names', preRows.length===1 && preRows[0].person_role==='father'
  && preRows[0].passport_name==='RAMESH NAIK' && preRows[0].aadhaar_name==='RAMESH K NAIK' && preRows[0].passport_number===null);
ok('044: the old 043 save function is dropped', (await db.query("select count(*)::int n from pg_proc where proname='save_name_diversion_profile'")).rows[0].n===0);
try { await db.query("insert into student_name_diversion_profiles(student_id,person_role) values($1,'sponsor')",[pre]); ok('044: sponsor is rejected by the check constraint', false); }
catch (e) { ok('044: sponsor is rejected by the check constraint', /check/i.test(e.message)); }

const sA = (await as('exec',"insert into students(first_name,university_id,state,passport_number) values('Profile A',$1,'Goa','Z1234567') returning id",[uni]))[0].id;
const sB = (await as('exec',"insert into students(first_name,university_id,state) values('Profile B',$1,'Goa') returning id",[uni]))[0].id;
const save = (user, student, role, details) => as(user,'select save_affidavit_person_profile($1,$2,$3::jsonb) r',[student, role, JSON.stringify(details)]).then(r => r[0].r);
const rowOf = async (student, role) => (await db.query('select * from student_name_diversion_profiles where student_id=$1 and person_role=$2',[student, role])).rows[0];

const father = await save('exec', sA, 'father', {
  passport_name: '  RAMESH   NAIK ', aadhaar_name: 'Ramesh Krishna Naik', pan_name: 'RAMESH K NAIK', bank_statement_name: 'R K NAIK',
  marksheet_name: 'RAMESH NAIK', passport_number: 'n 1234567', passport_issue_date: '2018-04-02', passport_expiry_date: '2028-04-01',
  passport_issuing_authority: 'Passport Office, Panaji', date_of_birth: '1975-06-15', nationality: 'Indian',
  aadhaar_number: '1234 5678 9012', pan_number: 'abcde1234f', passport_address: 'H No 12, Margao, Goa' });
ok('044: saves every detail, cleaned (whitespace, Aadhaar digits, upper-case PAN / passport)', father.passport_name==='RAMESH NAIK'
  && father.aadhaar_number==='123456789012' && father.pan_number==='ABCDE1234F' && father.passport_number==='N1234567'
  && father.passport_issue_date==='2018-04-02' && father.date_of_birth==='1975-06-15' && father.marksheet_name==='RAMESH NAIK');
await save('exec', sA, 'mother', { aadhaar_name: 'SUNITA NAIK' });
await save('fin', sA, 'student', {});
const three = (await db.query('select person_role from student_name_diversion_profiles where student_id=$1 order by person_role',[sA])).rows.map(r => r.person_role);
ok('044: student, mother and father are stored separately (an empty row is allowed)', JSON.stringify(three)===JSON.stringify(['father','mother','student']));
const student = await rowOf(sA, 'student');
ok('044: every detail is nullable', ['passport_name','aadhaar_name','pan_name','bank_statement_name','marksheet_name','passport_number','passport_issue_date',
  'passport_expiry_date','passport_issuing_authority','date_of_birth','nationality','aadhaar_number','pan_number','passport_address'].every(k => student[k]===null));

// Full replace: keys left out are cleared; a save without changes keeps updated_at / updated_by.
const replaced = await save('exec', sA, 'father', { aadhaar_name: 'Ramesh Krishna Naik', passport_number: 'N1234567' });
ok('044: a save replaces the person\'s details (missing keys cleared)', replaced.id===father.id && replaced.pan_name===null && replaced.date_of_birth===null && replaced.passport_number==='N1234567');
const unchanged = await rowOf(sA, 'father');
await save('mgr', sA, 'father', { aadhaar_name: 'Ramesh Krishna Naik', passport_number: 'N1234567' });
ok('044: a save without changes keeps updated_at / updated_by', JSON.stringify(unchanged)===JSON.stringify(await rowOf(sA, 'father')));

// Isolation: another student's father is a separate row; students is never written.
await save('exec', sB, 'father', { aadhaar_name: 'VIJAY RAO' });
ok('044: another student\'s details are a separate row', (await rowOf(sA, 'father')).aadhaar_name==='Ramesh Krishna Naik' && (await rowOf(sB, 'father')).aadhaar_name==='VIJAY RAO');
const crm = (await db.query('select first_name, passport_number, aadhaar_number, father_name from students where id=$1',[sA])).rows[0];
ok('044: the student\'s CRM profile is never written', crm.first_name==='Profile A' && crm.passport_number==='Z1234567' && crm.aadhaar_number===null && crm.father_name===null);

// Validation.
await expectErr('044: sponsor is refused by the RPC','exec','select save_affidavit_person_profile($1,$2,$3::jsonb)',[sA,'sponsor','{}'],'VALIDATION_FAILED');
await expectErr('044: unknown person is refused','exec','select save_affidavit_person_profile($1,$2,$3::jsonb)',[sA,'uncle','{}'],'VALIDATION_FAILED');
await expectErr('044: unknown detail keys are refused','exec','select save_affidavit_person_profile($1,$2,$3::jsonb)',[sA,'father','{"full_name":"X"}'],'VALIDATION_FAILED');
await expectErr('044: non-text values are refused','exec','select save_affidavit_person_profile($1,$2,$3::jsonb)',[sA,'father','{"aadhaar_number":123}'],'VALIDATION_FAILED');
await expectErr('044: missing student is refused','exec','select save_affidavit_person_profile($1,$2,$3::jsonb)',[crypto.randomUUID(),'father','{}'],'NOT_FOUND');
await expectErr('044: a bad Aadhaar number is refused','exec','select save_affidavit_person_profile($1,$2,$3::jsonb)',[sA,'father','{"aadhaar_number":"1234"}'],'VALIDATION_FAILED');
await expectErr('044: a bad PAN is refused','exec','select save_affidavit_person_profile($1,$2,$3::jsonb)',[sA,'father','{"pan_number":"12345ABCDE"}'],'VALIDATION_FAILED');
await expectErr('044: a bad date is refused','exec','select save_affidavit_person_profile($1,$2,$3::jsonb)',[sA,'father','{"date_of_birth":"15/06/1975"}'],'VALIDATION_FAILED');
await expectErr('044: expiry before issue is refused','exec','select save_affidavit_person_profile($1,$2,$3::jsonb)',[sA,'father','{"passport_issue_date":"2020-01-01","passport_expiry_date":"2019-01-01"}'],'VALIDATION_FAILED');
await expectErr('044: braces are refused','exec','select save_affidavit_person_profile($1,$2,$3::jsonb)',[sA,'father','{"aadhaar_name":"{student_name}"}'],'VALIDATION_FAILED');

// Activity: field names only, never values.
const acts044 = (await db.query("select details from activity_logs where student_id=$1 and action='affidavit_profile.saved' order by created_at, id",[sA])).rows;
ok('044: changes are logged with field names only', acts044.length===3 && acts044[0].details.person==='father'
  && acts044[0].details.fields.includes('aadhaar_number') && !JSON.stringify(acts044).includes('123456789012') && !JSON.stringify(acts044).includes('RAMESH'));

// RLS: every signed-in user reads; anon nothing; no direct writes.
ok('044: every signed-in user reads the details', (await as('fin','select count(*)::int n from student_name_diversion_profiles where student_id=$1',[sA]))[0].n===3);
await expectErr('044: anon cannot read','anon','select * from student_name_diversion_profiles',[],'permission denied');
await expectErr('044: anon cannot save','anon','select save_affidavit_person_profile($1,$2,$3::jsonb)',[sA,'father','{}'],'permission denied');
await expectErr('044: clients cannot insert directly','exec',"insert into student_name_diversion_profiles(student_id,person_role) values($1,'mother')",[sB],'permission denied');
await expectErr('044: clients cannot update directly','exec',"update student_name_diversion_profiles set passport_number='X1234567' where student_id=$1",[sA],'permission denied');
await expectErr('044: clients cannot delete directly','exec','delete from student_name_diversion_profiles where student_id=$1',[sA],'permission denied');

// Cascade.
await as('exec','select delete_student_permanently($1)',[sA]);
ok('044: deleting the student removes its saved details (cascade)', (await db.query('select count(*)::int n from student_name_diversion_profiles where student_id=$1',[sA])).rows[0].n===0);
ok('044: the other student\'s details are untouched', (await db.query('select count(*)::int n from student_name_diversion_profiles where student_id=$1',[sB])).rows[0].n===1);
await as('exec','select delete_student_permanently($1)',[sB]);
await as('exec','select delete_student_permanently($1)',[pre]);
}

// ---------------------------------------------------------------- 045 Admission Fee dues clear automatically
{
const sql045 = readSql(laterMigrations.find(name => name.startsWith('045')));
const snap = async (id) => (await as('exec','select get_student_dms($1) r',[id]))[0].r;
const at = () => new Date(Date.now()-3600e3).toISOString();
const admit = (student, type, amount) =>
  as('exec',"select record_admission_payment($1,$2,0,$3,$4::timestamptz,'upi','UTR-045','note') id",[student,type,amount,at()]).then(r=>r[0].id);
const received = async (id) => Number((await as('exec',"select coalesce(sum(t.amount),0) n from payment_transactions t join student_fees f on f.id=t.student_fee_id where f.student_id=$1 and f.code='ADMISSION_FEE' and t.status='verified'",[id]))[0].n);
const cleared = async (id) => (await as('exec',"select admission_dues_cleared_at c, admission_dues_cleared_by b from student_fees where student_id=$1 and code='ADMISSION_FEE' and retired_at is null",[id]))[0];

// Before 045: a settled upfront fee still waits for the manual step.
const pre = (await as('exec',"insert into students(first_name,university_id,state) values('Dues Pre 045',$1,'Goa') returning id",[uni]))[0].id;
await admit(pre, 'upfront', 20000);
await admit(pre, 'upfront', Number((await snap(pre)).admission.remaining_inr));
const prePaid = await received(pre);
const partial = (await as('exec',"insert into students(first_name,university_id,state) values('Dues Partial 045',$1,'Goa') returning id",[uni]))[0].id;
await admit(partial, 'upfront', 10000);
ok('045 (pre): settled upfront fee is not yet cleared', (await snap(pre)).admission.dues_cleared_at === null && Number((await snap(pre)).admission.remaining_inr) === 0);
const ledger = () => as('fin','select id,student_fee_id,amount,status from payment_transactions order by id');
const ledgerBefore = JSON.stringify(await ledger());

await db.exec(sql045);
console.log('applied 045');
ok('045: settled fees are backfilled as cleared (system actor)', (await cleared(pre)).c !== null && (await cleared(pre)).b === null);
ok('045: the backfill is logged', (await as('exec',"select count(*)::int n from activity_logs where student_id=$1 and action='fee.dues_cleared' and details->>'note'='Settled automatically'",[pre]))[0].n===1);
ok('045: a fee with a balance is never cleared by the backfill', (await cleared(partial)).c === null && Number((await snap(partial)).admission.remaining_inr) > 0);
ok('045: payment records are untouched (no payment invented)', ledgerBefore === JSON.stringify(await ledger()) && await received(pre) === prePaid);
await db.exec(sql045);
ok('045 is idempotent (no second activity entry)', (await as('exec',"select count(*)::int n from activity_logs where student_id=$1 and action='fee.dues_cleared'",[pre]))[0].n===1);

// After 045: logging the balance clears dues with no manual step.
await expectErr('045: dues still cannot be cleared with a balance','exec','select mark_admission_dues_cleared($1)',[partial],'DUES_OUTSTANDING');
const remaining = Number((await snap(partial)).admission.remaining_inr);
await admit(partial, 'upfront', remaining);
const s = await snap(partial);
ok('045: paying the actual balance clears dues automatically', s.admission.dues_cleared_at !== null && Number(s.admission.remaining_inr) === 0 && s.admission.status === 'paid');
ok('045: the automatic clearance records the staff actor', (await cleared(partial)).b === U.exec);
ok('045: Stage 06 is no longer held for Admission Fee dues', s.stages.every(st => st.lock_reason !== 'admission_dues'));
ok('045: received total equals the money actually logged', await received(partial) === 10000 + remaining);
await expectErr('045: the manual RPC refuses already-cleared dues','exec','select mark_admission_dues_cleared($1)',[partial],'INVALID_STATE');
await expectErr('045: cleared dues still freeze the fee upward','exec','select set_student_fee_amount($1,$2,$3)',[partial,'admission_fee',remaining+10000+5000],'DUES_CLEARED');

// A part-payment alone never clears dues.
const part = (await as('exec',"insert into students(first_name,university_id,state) values('Dues Part 045',$1,'Goa') returning id",[uni]))[0].id;
await admit(part, 'upfront', 5000);
ok('045: a part-payment leaves dues uncleared', (await snap(part)).admission.dues_cleared_at === null);
for (const id of [pre, partial, part]) await as('exec','select delete_student_permanently($1)',[id]);
}

// ---------------------------------------------------------------- 046 Departure itineraries (versioned, multi-leg, OCR hook)
{
const sql046 = readSql(laterMigrations.find(name => name.startsWith('046')));
const ticketPath = s => `ocr/${s}/flight_ticket/${crypto.randomUUID()}-ticket.pdf`;
const uploadTicket = async (s, user='exec') => {
  const p = ticketPath(s);
  await as(user,"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[p]);
  return (await as(user,'select register_travel_document($1,$2,$3,$4,$5) r',[s,'flight_ticket',p,'ticket.pdf','application/pdf']))[0].r;
};
const scan = (id, fields, status='extracted') => as('exec',"select save_travel_document_ocr('flight_ticket',$1,$2,$3::jsonb) r",[id,status,JSON.stringify(fields)]).then(r=>r[0].r);
const seg = (flight, from, to, dep, arr=null, terminal=null) => ({ flight_number: flight, departure_airport_code: from, arrival_airport_code: to,
  departure_datetime: dep, arrival_datetime: arr, departure_terminal: terminal });
const itins = async s => (await db.query('select * from student_flight_itineraries where student_id=$1 order by version',[s])).rows;
const current = async s => (await db.query('select * from student_flight_itineraries where student_id=$1 and is_current',[s])).rows[0] ?? null;
const newStudent = async name => (await as('exec',"insert into students(first_name,university_id,state) values($1,$2,'Goa') returning id",[name,uni]))[0].id;

// Tickets that exist BEFORE 046: a replaced one + a current direct one (summary only, no legs), and an archived one.
const pre = await newStudent('Itinerary Pre 046');
const old1 = await uploadTicket(pre);
await scan(old1.id, { flight_number:'AI 101', departure_airport_code:'BOM', arrival_airport_code:'DEL', departure_datetime:'2027-02-01T09:00:00' });
const cur1 = await uploadTicket(pre);
await scan(cur1.id, { flight_number:'ai-0123', departure_airport_code:'del', arrival_airport_code:'tbs', departure_datetime:'2027-02-10T04:15:00', terminal:'T3' });
const archived = await newStudent('Itinerary Archived 046');
const arc = await uploadTicket(archived);
await scan(arc.id, { flight_number:'G9 463', departure_airport_code:'GOI', arrival_airport_code:'SHJ', departure_datetime:'2027-02-10T01:00:00' });
await as('exec',"select archive_travel_document($1,'flight_ticket')",[archived]);
const snap046 = async () => JSON.stringify((await db.query(`select (select count(*)::int from activity_logs) logs,
  (select jsonb_agg(to_jsonb(t) order by t.id) from student_flight_tickets t) tickets,
  (select jsonb_agg(to_jsonb(s) order by s.id) from students s) students`)).rows[0]);
const before046 = await snap046();
await db.exec(sql046);
console.log('applied 046');
ok('046: tickets, students and activity are unchanged by the migration', before046 === await snap046());
const back = await itins(pre);
ok('046: backfill keeps every existing ticket as a version, in upload order', back.length===2 && back[0].document_id===old1.id && back[1].document_id===cur1.id
  && back.map(r=>r.version).join()==='1,2');
ok('046: backfill marks only the current ticket\'s version current', !back[0].is_current && back[1].is_current);
ok('046: backfill normalises a summary-only ticket into one complete leg', back[1].itinerary_signature==='AI123/DEL-TBS/2027-02-10/04:15'
  && back[1].ocr_status==='complete' && back[1].primary_flight_number==='AI123' && back[1].terminal==='T3' && back[1].departure_time==='04:15'
  && back[1].legs[0].carrier_code==='AI' && back[1].final_destination_airport==='TBS');
ok('046: an archived ticket leaves no current itinerary', (await itins(archived)).length===1 && (await current(archived))===null);
const rows046 = JSON.stringify((await db.query('select * from student_flight_itineraries order by id')).rows);
await db.exec(sql046);
ok('046 is idempotent (second run changes nothing)', rows046 === JSON.stringify((await db.query('select * from student_flight_itineraries order by id')).rows));

// Normalisation parity with src/lib/departures-model.ts (same inputs, same strings as tests/visa-departures.test.mjs).
const build = async (legs, strict=false) => (await db.query('select public.fn_flight_itinerary_build($1::jsonb,$2) r',[JSON.stringify(legs),strict])).rows[0].r;
const b1 = await build([{ flight_number:'ai 0123', origin_airport:' del ', destination_airport:'dxb', departure_date:'10/02/2027', departure_time:'10:30 AM' },
  { flight_number:'FZ-721', origin_airport:'DXB', destination_airport:'TBS', departure_date:'2027-02-10', departure_time:'2:05 pm' }]);
ok('046: signature joins every leg in order (FLIGHT/ORIG-DEST/DATE/TIME)', b1.signature==='AI123/DEL-DXB/2027-02-10/10:30|FZ721/DXB-TBS/2027-02-10/14:05');
ok('046: 12 AM / 12 PM / HHMM normalise without any zone shift', (await db.query(
  "select public.fn_flight_time_norm('12:05 AM') a, public.fn_flight_time_norm('12:05 pm') b, public.fn_flight_time_norm('0415') c, public.fn_flight_time_norm('10:30') d, public.fn_flight_time_norm('25:00') e")).rows
  .every(r => r.a==='00:05' && r.b==='12:05' && r.c==='04:15' && r.d==='10:30' && r.e===null));
const b2 = await build([{ flight_number:'AI123', origin_airport:'DEL', destination_airport:'DXB', departure_date:'2027-02-10' }]);
ok('046: a missing departure time leaves no signature and names the field', b2.signature===null && JSON.stringify(b2.missing)==='["leg1.departure_time"]');
ok('046: no legs → missing "legs"', JSON.stringify((await build([])).missing)==='["legs"]');
await expectErr('046: strict input refuses an unreadable airport','exec',"select save_flight_itinerary($1,$2::jsonb)",[pre, JSON.stringify([{ flight_number:'AI1', origin_airport:'Delhi' }])],'INVALID_FIELD');
await expectErr('046: strict input refuses an impossible date','exec',"select save_flight_itinerary($1,$2::jsonb)",[pre, JSON.stringify([{ flight_number:'AI1', departure_date:'2027-02-31' }])],'INVALID_FIELD');

// OCR hook: a new upload → placeholder needs_review version; the scan fills it (one version per upload).
const s = await newStudent('Itinerary OCR 046');
const t1 = await uploadTicket(s);
let c = await current(s);
ok('046: a new ticket upload makes a needs_review placeholder linked to the ticket', c.document_id===t1.id && c.ocr_status==='needs_review'
  && c.itinerary_signature===null && c.missing_fields.length===1 && c.missing_fields[0]==='legs');
await scan(t1.id, { flight_number:'FZ 446 / FZ 721', segments:[seg('FZ 446','DEL','DXB','2027-02-10T04:15:00','2027-02-10T06:30:00','T3'), seg('FZ721','DXB','TBS','2027-02-10T09:00:00','2027-02-10T12:40:00')] });
let all = await itins(s);
c = await current(s);
ok('046: the scan replaces the placeholder (still one version for one upload)', all.length===1 && c.version===1 && c.extraction_source==='ocr');
ok('046: the scan stores every leg in order with the summary of leg 1', c.legs.length===2 && c.legs[1].leg_index===2 && c.origin_airport==='DEL'
  && c.destination_airport==='DXB' && c.final_destination_airport==='TBS' && c.departure_date && c.terminal==='T3'
  && c.itinerary_signature==='FZ446/DEL-DXB/2027-02-10/04:15|FZ721/DXB-TBS/2027-02-10/09:00');
await scan(t1.id, { flight_number:'FZ 446 / FZ 721', segments:[seg('FZ 446','DEL','DXB','2027-02-10T04:15:00','2027-02-10T06:30:00','T3'), seg('FZ721','DXB','TBS','2027-02-10T09:00:00','2027-02-10T12:40:00')] });
ok('046: re-scanning the same legs adds no version', (await itins(s)).length===1);
await as('exec',"select update_travel_document('flight_ticket',$1,$2::jsonb)",[t1.id, JSON.stringify({ pnr:'PNR046', baggage_allowance:'30 kg' })]);
ok('046: editing PNR / baggage on the ticket adds no version', (await itins(s)).length===1);
await as('exec',"select update_travel_document('flight_ticket',$1,$2::jsonb)",[t1.id, JSON.stringify({ segments:[seg('FZ 446','DEL','DXB','2027-02-10T05:15:00'), seg('FZ721','DXB','TBS','2027-02-10T09:00:00')] })]);
all = await itins(s);
c = await current(s);
ok('046: a staff edit of the ticket legs is a new ocr_corrected version; v1 is kept unchanged', all.length===2 && c.version===2 && c.extraction_source==='ocr_corrected'
  && all[0].itinerary_signature==='FZ446/DEL-DXB/2027-02-10/04:15|FZ721/DXB-TBS/2027-02-10/09:00' && !all[0].is_current
  && c.itinerary_signature.startsWith('FZ446/DEL-DXB/2027-02-10/05:15'));

// A replacement upload whose OCR misses a time → new version in review; the old versions stay as history.
const t2 = await uploadTicket(s);
await scan(t2.id, { flight_number:'FZ446', departure_airport_code:'DEL', arrival_airport_code:'TBS', layover_summary:'1 stop · DXB' });
c = await current(s);
all = await itins(s);
ok('046: a connecting ticket without legs is ambiguous → needs_review, never grouped', c.document_id===t2.id && c.ocr_status==='needs_review' && c.itinerary_signature===null);
ok('046: replacing the ticket never overwrites earlier versions', all.length===3 && all.filter(r=>r.is_current).length===1 && all[0].document_id===t1.id && all[1].document_id===t1.id);
const failed = await uploadTicket(s);
await scan(failed.id, {}, 'failed');
c = await current(s);
ok('046: a failed scan keeps the new ticket in review', c.document_id===failed.id && c.ocr_status==='needs_review' && c.missing_fields.includes('legs'));

// Staff correction / verification via update_flight_itinerary.
const legsOk = [{ flight_number:'FZ 446', origin_airport:'DEL', destination_airport:'DXB', departure_date:'2027-02-10', departure_time:'04:15 AM', terminal:'T3' },
  { flight_number:'FZ721', origin_airport:'DXB', destination_airport:'TBS', departure_date:'2027-02-10', departure_time:'09:00' }];
await expectErr('046: verifying an incomplete itinerary is refused','exec','select update_flight_itinerary($1,null,true)',[c.id],'ITINERARY_INCOMPLETE');
const fixed = (await as('fin','select update_flight_itinerary($1,$2::jsonb,true) r',[c.id, JSON.stringify(legsOk)]))[0].r;
ok('046: a correction is a new verified ocr_corrected version with the signature recomputed', fixed.extraction_source==='ocr_corrected' && fixed.verified_by===U.fin
  && fixed.verified_at && fixed.itinerary_signature==='FZ446/DEL-DXB/2027-02-10/04:15|FZ721/DXB-TBS/2027-02-10/09:00' && fixed.ocr_status==='complete'
  && fixed.document_id===failed.id && fixed.is_current);
await expectErr('046: correcting a version that is no longer current is refused','exec','select update_flight_itinerary($1,$2::jsonb,false)',[c.id, JSON.stringify(legsOk)],'INVALID_STATE');
ok('046: the correction is logged without flight values', (await db.query("select details from activity_logs where student_id=$1 and action='departure.itinerary_corrected'",[s])).rows
  .every(r => !JSON.stringify(r.details).includes('FZ')));

// Manual save on a student with no ticket.
const m = await newStudent('Itinerary Manual 046');
const saved = (await as('exec','select save_flight_itinerary($1,$2::jsonb) r',[m, JSON.stringify(legsOk)]))[0].r;
ok('046: manual save → version 1, manual, complete, no ticket', saved.version===1 && saved.extraction_source==='manual' && saved.document_id===null && saved.ocr_status==='complete');
const saved2 = (await as('exec','select save_flight_itinerary($1,$2::jsonb) r',[m, JSON.stringify([legsOk[0]])]))[0].r;
ok('046: saving again replaces as version 2 and keeps version 1', saved2.version===2 && (await itins(m)).length===2 && (await itins(m)).filter(r=>r.is_current).length===1);
const corrected = (await as('exec','select update_flight_itinerary($1,null,true) r',[saved2.id]))[0].r;
ok('046: verifying a manual itinerary keeps it manual', corrected.extraction_source==='manual' && corrected.verified_by===U.exec && corrected.version===3);
await expectErr('046: a ticket of another student is refused','exec','select save_flight_itinerary($1,$2::jsonb,$3,$4)',[m, JSON.stringify(legsOk),'manual',failed.id],'VALIDATION_FAILED');
await expectErr('046: anon cannot save','anon','select save_flight_itinerary($1,$2::jsonb)',[m, JSON.stringify(legsOk)],'permission denied');
await expectErr('046: unknown source refused','exec','select save_flight_itinerary($1,$2::jsonb,$3)',[m, JSON.stringify(legsOk),'ocr'],'VALIDATION_FAILED');

// Single current version + immutability + RLS.
let dup = false;
try { await db.query('update student_flight_itineraries set is_current=true where student_id=$1',[m]); } catch { dup = true; }
ok('046: at most one current itinerary per student (unique index)', dup);
let immut = false;
try { await db.query("update student_flight_itineraries set legs='[]'::jsonb where id=$1",[saved.id]); } catch (e) { immut = e.hint === 'IMMUTABLE'; }
ok('046: a stored version is immutable', immut);
await expectErr('046: clients cannot write itineraries','exec',"update student_flight_itineraries set is_current=false where student_id=$1",[m],'permission denied');
await expectErr('046: clients cannot insert itineraries','exec',"insert into student_flight_itineraries(student_id,version,extraction_source,ocr_status) values($1,9,'manual','needs_review')",[m],'permission denied');
await expectErr('046: anon cannot read itineraries','anon','select * from student_flight_itineraries',[],'permission denied');
ok('046: any signed-in user can read itineraries', (await as('fin','select id from student_flight_itineraries where student_id=$1',[m])).length===3);
await expectErr('046: internal builders are not callable','exec',"select fn_flight_itinerary_build('[]'::jsonb,true)",[],'permission denied');

// Archive → no current itinerary; cascade on permanent deletion.
await as('exec',"select archive_travel_document($1,'flight_ticket')",[s]);
ok('046: archiving the ticket leaves no current itinerary (history kept)', (await current(s))===null && (await itins(s)).length===5);
const paths = (await as('exec','select delete_student_permanently($1) p',[s]))[0].p;
ok('046: permanent deletion still returns the ticket files', paths.filter(p => p.includes('/flight_ticket/')).length===3);
ok('046: permanent deletion removes the student\'s itineraries (cascade)', (await db.query('select count(*)::int n from student_flight_itineraries where student_id=$1',[s])).rows[0].n===0);
ok('046: other students keep theirs', (await itins(m)).length===3);
for (const id of [pre, archived, m]) await as('exec','select delete_student_permanently($1)',[id]);
}

// ---------------------------------------------------------------- 047 Workflow sync · First Instalment · canonical documents · visa config
{
const sql047 = readSql(laterMigrations.find(name => name.startsWith('047')));
const uniId = async code => (await as('exec','select id from universities where code=$1',[code]))[0].id;
const enroll = async (name, code='SEU') => (await as('exec',
  "insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '20 years')::date,'Goa') returning id",[name,await uniId(code)]))[0].id;
const activate = sid => as('exec',"select record_admission_payment($1,'full',0,(select amount from student_fees where student_id=$1 and code='ADMISSION_FEE' and retired_at is null),now()-interval '3 hours','upi')",[sid]);
const items = async sid => (await db.query('select * from student_dms_items where student_id=$1 order by sort_order,id',[sid])).rows;
const byCode = async (sid, code) => (await db.query('select i.* from student_dms_items i join dms_item_templates t on t.id=i.template_item_id where i.student_id=$1 and t.code=$2 and not i.is_archived',[sid,code])).rows[0];
const steps = async sid => as('exec','select * from student_dms_steps where student_id=$1 order by display_number',[sid]);
const fiFee = async sid => Number((await as('exec',"select applicable_fee from v_student_fee_balances where student_id=$1 and fee_category='first_instalment'",[sid]))[0].applicable_fee);
const payFI = (sid, usd, channel='wsfx', confirm=true) => as('exec',
  "select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',$2,$5,null,'USD',null,null,$3,null,$4) id",[sid,usd,channel,confirm,usd*88]).then(r=>r[0].id);
const putFile = async (sid, item, name) => {
  const path = `dms/${sid}/stage-${item.stage_number}/${item.tab_category}/${item.id}/${crypto.randomUUID()}-${name}.pdf`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return path;
};
const register = async (sid, item, name, payment=null, role=null, replace=null) =>
  (await as('exec',"select register_dms_file($1,$2,$3,'application/pdf',321,$4,$5,$6) id",[item.id, await putFile(sid,item,name), name+'.pdf', replace, payment, role]))[0].id;
const links = async sid => (await as('exec','select * from v_student_document_links where student_id=$1',[sid]));
const linkOf = async (sid, code) => { const it = await byCode(sid, code); return (await links(sid)).find(l => l.item_id===it.id); };
const fiStep = async sid => (await steps(sid)).find(s => s.step_code==='PAYMENT_PROCESSING');
const state047 = async () => JSON.stringify({
  files:(await db.query('select id,storage_path,payment_id,payment_file_role,is_current,replaced_by_file_id,version_number from student_dms_files order by id')).rows,
  objects:(await db.query('select name from storage.objects order by name')).rows,
  pays:(await db.query('select id,amount,status,category,payment_proof_file_id,tt_copy_file_id,swift_receipt_file_id from payment_transactions order by id')).rows,
  fees:(await db.query('select id,amount,amount_paid,status from student_fees order by id')).rows,
  itemIds:(await db.query('select id from student_dms_items order by id')).rows });

// ---- Before 047: Payments puts Payment Proof / TT Copy on the First Instalment Receipt item; Stage 02 checks two other items.
const g = await enroll('Georgia Pre 047');
await activate(g);
const gPay = await payFI(g, await fiFee(g));
const gReceipt = await byCode(g,'FIRST_INSTALMENT_RECEIPT');
const gProof = await register(g, gReceipt, 'proof', gPay, 'payment_proof');
const gTt = await register(g, gReceipt, 'tt', gPay, 'tt_copy');
ok('047 (pre): Payments files land on the receipt item while Stage 02 still asks for Payment Proof + TT Copy',
  (await byCode(g,'PAYMENT_PROOF')).status==='pending' && (await byCode(g,'TT_COPY_BANK_STATEMENT')).status==='pending'
  && (await fiStep(g)).status!=='completed');
// Stage 01 progress before 047: Application Submission uploaded (file kept), Test Schedule still open.
const gApp = await byCode(g,'APPLICATION_SUBMISSION');
const gAppFile = await register(g, gApp, 'application');
// A Payment Proof uploaded directly in Stages (no payment link), with one payment → unambiguous link.
const h = await enroll('Georgia Stage Upload 047');
await activate(h);
const hPay = await payFI(h, 500);
const hProofItem = await byCode(h,'PAYMENT_PROOF');
const hFile = await register(h, hProofItem, 'stage-proof');
// Same, but two payments → ambiguous (kept as-is, listed for review).
const k = await enroll('Georgia Ambiguous 047');
await activate(k);
await payFI(k, 400); await payFI(k, 300);
const kFile = await register(k, await byCode(k,'PAYMENT_PROOF'), 'stage-proof');
// A Georgia flight ticket already in Travel; the Stage 06 Flight Ticket item has no file.
const ticket = async (sid) => { const p = `ocr/${sid}/flight_ticket/${crypto.randomUUID()}-t.pdf`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[p]);
  return (await as('exec',"select register_travel_document($1,'flight_ticket',$2,'t.pdf','application/pdf') r",[sid,p]))[0].r; };
await ticket(g);
ok('047 (pre): a Travel flight ticket does not satisfy the Stage 06 Flight Ticket step', (await byCode(g,'FLIGHT_TICKET')).status==='pending');
const ru = await enroll('Russia 047','CSMU');
const SLOT_TITLES = ['First Instalment Receipt','Payment Proof','TT Copy Bank Statement','Flight Ticket','Visa Received'];
const legacyStatuses = async sid => (await items(sid)).filter(i => !i.is_folder && !SLOT_TITLES.includes(i.title)).sort((a,b) => a.id.localeCompare(b.id)).map(i => i.id+':'+i.status).join();
const gOthersBefore = await legacyStatuses(g);
const before = JSON.parse(await state047());

await db.exec(sql047);
console.log('applied 047');
const first = await state047();
await db.exec(sql047);
ok('047 is idempotent (files, objects, payments, fees and items unchanged by a second run)', first === await state047());
const after = JSON.parse(first);
ok('047: zero data loss — every file (path, version chain, payment link), storage object, payment, fee and item survives',
  JSON.stringify(before.objects)===JSON.stringify(after.objects) && JSON.stringify(before.fees)===JSON.stringify(after.fees)
  && before.files.every(f => after.files.some(x => x.id===f.id && x.storage_path===f.storage_path && x.is_current===f.is_current && x.version_number===f.version_number
    && (f.payment_id===null || x.payment_id===f.payment_id)))
  && before.itemIds.every(r => after.itemIds.some(x => x.id===r.id)) && before.files.length===after.files.length);

// ---- 1. Visa readiness from template configuration
const visaCfg = async layout => (await as('exec','select code,visa_readiness_label l from dms_item_templates where layout=$1 and required_for_visa_readiness order by visa_readiness_order',[layout])).map(r=>r.code+'='+r.l).join('|');
ok('047: georgia_v2 requires 9 visa documents', await visaCfg('georgia_v2')==='STUDENT_PASSPORT=Student Passport|CLASS_12_LEAVING_CERTIFICATE=12th Leaving Certificate|EQE_DOCUMENT=EQE|MINISTRY_DECREE=Ministry Decree|RECTOR=Rector Decree|INVITATION_LETTER=Invitation Letter|INSURANCE=Insurance|HOSTEL=Hostel|BANK_STATEMENT=Bank Statement');
ok('047: russia_v1 requires 3 visa documents (Admission Letter · Invitation Letter · HIV Report)', await visaCfg('russia_v1')==='ADMISSION_LETTER=Admission Letter|INVITATION_LETTER=Invitation Letter|HIV_TEST=HIV Report');
const req = async sid => (await as('exec','select code from v_student_visa_requirements where student_id=$1 order by readiness_order',[sid])).map(r=>r.code);
ok('047: a Georgia student resolves 9 requirements, a Russia student 3 with zero Georgian documents',
  (await req(g)).length===9 && (await req(ru)).join()==='ADMISSION_LETTER,INVITATION_LETTER,HIV_TEST'
  && !(await req(ru)).some(c => ['EQE_DOCUMENT','MINISTRY_DECREE','RECTOR','INSURANCE','HOSTEL','BANK_STATEMENT'].includes(c)));
ok('047: every Russia requirement exists in the Russia checklist', (await Promise.all((await req(ru)).map(c => byCode(ru,c)))).every(Boolean));
const legacyStudent = (await db.query("select id from students where dms_layout='legacy' limit 1")).rows[0]?.id;
ok('047: a legacy-checklist student has no visa requirements (never a fake count)', !legacyStudent || (await req(legacyStudent)).length===0);
ok('047: get_student_dms exposes visa_requirements', (await as('exec','select get_student_dms($1) d',[ru]))[0].d.visa_requirements.length===3);
await expectErr('047: anon cannot read visa requirements','anon','select * from v_student_visa_requirements',[],'permission denied');

// ---- 2. Georgia Stage 01 order
const stage1 = async sid => (await steps(sid)).filter(s => s.stage_number===1).map(s => s.display_number+'.'+s.title).join('|');
const order1 = '1.Initial Payment|2.Document Collection|3.Application Submission|4.Test Schedule|5.Demand Note';
ok('047: existing Georgia student Stage 01 = Initial Payment → Document Collection → Application Submission → Test Schedule → Demand Note', await stage1(g)===order1);
ok('047: the reorder keeps the same item, its completion and its file', (await byCode(g,'APPLICATION_SUBMISSION')).id===gApp.id
  && (await byCode(g,'APPLICATION_SUBMISSION')).status==='completed' && (await db.query('select is_current,dms_item_id from student_dms_files where id=$1',[gAppFile])).rows[0].dms_item_id===gApp.id
  && (await steps(g)).find(s => s.step_code==='APPLICATION_SUBMISSION').status==='completed');
const n = await enroll('Georgia New 047');
ok('047: a new Georgia enrollment gets the corrected Stage 01 order', await stage1(n)===order1);
ok('047: the template order is corrected too', (await db.query("select string_agg(code,',' order by sort_order) c from dms_item_templates where layout='georgia_v2' and parent_template_id is null and code in ('APPLICATION_SUBMISSION','TEST_SCHEDULE')")).rows[0].c==='APPLICATION_SUBMISSION,TEST_SCHEDULE');

// ---- 3. Stage 02 = First Instalment
const stageNames = async sid => (await as('exec','select stage_number,short_name,stage_kind from student_stage_progress where student_id=$1 order by stage_number',[sid]));
for (const [label, sid] of [['existing', g], ['new', n]]) {
  const s = await stageNames(sid);
  ok(`047: ${label} Georgia student — Stage 02 is "First Instalment"; visa 04–05 and departure 06 kinds kept`,
    s.length===6 && s[1].short_name==='First Instalment' && s.map(r => r.stage_kind ?? '-').join()==='-,-,-,visa,visa,departure');
  ok(`047: ${label} Georgia student — the Stage 02 step is titled First Instalment (code PAYMENT_PROCESSING)`, (await fiStep(sid)).title==='First Instalment');
}
ok('047: Georgia items of Stage 02 carry the new stage name', (await items(g)).filter(i => i.stage_number===2).every(i => i.stage_short_name==='First Instalment'));
ok('047: Russia stage names are untouched', (await stageNames(ru)).map(r=>r.short_name).join('|')==='Initial Processing|Admission & Invitation|Documentation & Visa|Payments|Pre-Departure');

// ---- 4. Canonical documents: backfill
const gProofItem = await byCode(g,'PAYMENT_PROOF'), gTtItem = await byCode(g,'TT_COPY_BANK_STATEMENT');
const fileRow = async id => (await db.query('select * from student_dms_files where id=$1',[id])).rows[0];
ok('047: Payments-uploaded Payment Proof / TT Copy now live on their Stage 02 slots (same file ids, paths and payment link)',
  (await fileRow(gProof)).dms_item_id===gProofItem.id && (await fileRow(gTt)).dms_item_id===gTtItem.id
  && (await fileRow(gProof)).payment_id===gPay && (await fileRow(gTt)).payment_file_role==='tt_copy');
const gPayRow = (await as('exec','select * from v_payment_records where id=$1',[gPay]))[0];
ok('047: Payments / Finance read the same canonical records', gPayRow.payment_proof_file_id===gProof && gPayRow.tt_copy_file_id===gTt);
ok('047: Stage 02 First Instalment is complete from the payment + linked documents (3/3)', (await fiStep(g)).status==='completed' && (await fiStep(g)).completed_items===3);
ok('047: the backfill never touched unrelated steps', gOthersBefore===await legacyStatuses(g));
ok('047: an unambiguous Stage upload is linked to the payment (canonical pointer set)', (await fileRow(hFile)).payment_id===hPay && (await fileRow(hFile)).payment_file_role==='payment_proof'
  && (await as('exec','select payment_proof_file_id p from payment_transactions where id=$1',[hPay]))[0].p===hFile);
ok('047: an ambiguous Stage upload (two payments) stays unlinked, still counts, and is listed for review',
  (await fileRow(kFile)).payment_id===null && (await byCode(k,'PAYMENT_PROOF')).status==='completed'
  && (await db.query("select count(*)::int n from activity_logs where action='dms.document_link_review' and entity_id=$1",[kFile])).rows[0].n===1);
ok('047: a current Travel flight ticket satisfies the Flight Ticket step', (await byCode(g,'FLIGHT_TICKET')).status==='completed'
  && (await linkOf(g,'FLIGHT_TICKET')).state==='uploaded');

// ---- 4. Canonical documents: live flow (Payments ↔ Stages in the same transaction)
await activate(n);
const fee = await fiFee(n);
ok('047: no payment yet → First Instalment slots await the payment', (await Promise.all(['FIRST_INSTALMENT_RECEIPT','PAYMENT_PROOF','TT_COPY_BANK_STATEMENT']
  .map(c => linkOf(n,c)))).every(l => l.state==='awaiting_payment'));
{ const slot = await byCode(n,'PAYMENT_PROOF');
  await expectErr('047: Payment Proof cannot be stored in Stages before the payment is logged (storage policy)','exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",
    [`dms/${n}/stage-2/${slot.tab_category}/${slot.id}/${crypto.randomUUID()}-early.pdf`],'row-level security');
  const early = `dms/${n}/stage-2/${slot.tab_category}/${slot.id}/${crypto.randomUUID()}-early.pdf`;
  await db.query("insert into storage.objects(bucket_id,name) values('student-documents',$1)",[early]);
  await expectErr('047: … nor registered (PAYMENT_REQUIRED)','exec',"select register_dms_file($1,$2,'p.pdf','application/pdf',1)",[slot.id, early],'PAYMENT_REQUIRED'); }
const othersBefore = await legacyStatuses(n);
const p1 = await payFI(n, 1000);
ok('047: a part-payment reports the remaining balance and the genuinely missing documents',
  (await linkOf(n,'FIRST_INSTALMENT_RECEIPT')).state==='balance_due' && Number((await linkOf(n,'FIRST_INSTALMENT_RECEIPT')).fee_remaining)===fee-1000
  && (await linkOf(n,'PAYMENT_PROOF')).state==='missing' && (await linkOf(n,'TT_COPY_BANK_STATEMENT')).state==='missing');
await expectErr('047: a Payment Proof is never stored a second time on the receipt item','exec',"select register_dms_file($1,$2,'p.pdf','application/pdf',1,null,$3,'payment_proof')",
  [(await byCode(n,'FIRST_INSTALMENT_RECEIPT')).id, await putFile(n, await byCode(n,'FIRST_INSTALMENT_RECEIPT'), 'dup'), p1],'PAYMENT_FILE_SLOT');
const nProof = await register(n, await byCode(n,'PAYMENT_PROOF'), 'proof', p1, 'payment_proof');
ok('047: Payment Proof logged from Payments completes its Stage 02 slot at once', (await byCode(n,'PAYMENT_PROOF')).status==='completed'
  && (await as('exec','select payment_proof_file_id p from payment_transactions where id=$1',[p1]))[0].p===nProof);
await expectErr('047: the same payment cannot get a second current Payment Proof','exec',"select register_dms_file($1,$2,'p.pdf','application/pdf',1,null,$3,'payment_proof')",
  [(await byCode(n,'PAYMENT_PROOF')).id, await putFile(n, await byCode(n,'PAYMENT_PROOF'), 'dup2'), p1],'RECEIPT_EXISTS');
const nTt = await register(n, await byCode(n,'TT_COPY_BANK_STATEMENT'), 'tt', p1);
ok('047: a Stage upload on the TT slot defaults to the tt_copy role and links the payment', (await fileRow(nTt)).payment_file_role==='tt_copy' && (await fileRow(nTt)).payment_id===p1
  && (await as('exec','select tt_copy_file_id t from payment_transactions where id=$1',[p1]))[0].t===nTt);
ok('047: with a balance left the step stays open on the receipt only', (await fiStep(n)).status==='in_progress' && (await fiStep(n)).completed_items===2
  && (await byCode(n,'FIRST_INSTALMENT_RECEIPT')).status==='pending');
await payFI(n, fee-1000);
ok('047: paying the balance completes Stage 02 First Instalment (3/3) with exactly two stored files',
  (await fiStep(n)).status==='completed' && (await fiStep(n)).completed_items===3
  && (await db.query("select count(*)::int c from student_dms_files where student_id=$1 and payment_id is not null",[n])).rows[0].c===2);
const nDms = (await as('exec','select get_student_dms($1) d',[n]))[0].d;
ok('047: get_student_dms exposes document_links with the shared file ids', nDms.document_links.find(l => l.payment_file_role==='payment_proof').file_ids.join()===nProof
  && nDms.document_links.find(l => l.payment_category==='first_instalment' && l.payment_file_role==='receipt').file_ids.length===2);
ok('047: payments never complete unrelated steps', othersBefore===await legacyStatuses(n));

// Replacing keeps one canonical record (new version, pointer moves, slot stays complete).
const nProof2 = (await as('exec',"select register_dms_file($1,$2,'p2.pdf','application/pdf',9,$3) id",[(await byCode(n,'PAYMENT_PROOF')).id, await putFile(n, await byCode(n,'PAYMENT_PROOF'),'proof-v2'), nProof]))[0].id;
ok('047: replacing a Payment Proof versions the same record and moves the payment pointer', (await fileRow(nProof2)).version_number===2 && !(await fileRow(nProof)).is_current
  && (await as('exec','select payment_proof_file_id p from payment_transactions where id=$1',[p1]))[0].p===nProof2 && (await byCode(n,'PAYMENT_PROOF')).status==='completed');

// Link Transfer: TT Copy is not required; deleting the (unconfirmed) payment re-evaluates.
const lt = await enroll('Georgia Link 047');
await activate(lt);
const ltOthers = await legacyStatuses(lt);
const ltPay = await payFI(lt, 600, 'link_payment', false);
ok('047: TT Copy is Not Applicable when every payment is a Link Transfer (system-set)', (await linkOf(lt,'TT_COPY_BANK_STATEMENT')).state==='not_required'
  && (await byCode(lt,'TT_COPY_BANK_STATEMENT')).status==='not_applicable' && (await byCode(lt,'TT_COPY_BANK_STATEMENT')).payment_auto_na===true);
await as('exec','select delete_student_payment($1,$2)',[ltPay,'Logged by mistake']);
ok('047: deleting the payment re-evaluates Stage 02 (back to awaiting payment, TT Copy pending again)',
  (await linkOf(lt,'TT_COPY_BANK_STATEMENT')).state==='awaiting_payment' && (await byCode(lt,'TT_COPY_BANK_STATEMENT')).status==='pending'
  && (await byCode(lt,'PAYMENT_PROOF')).status==='pending' && ltOthers===await legacyStatuses(lt));
// Travel archive re-evaluates the Flight Ticket step.
await as('exec',"select archive_travel_document($1,'flight_ticket')",[g]);
ok('047: removing the Travel ticket reopens the Flight Ticket step (no file on the item)', (await byCode(g,'FLIGHT_TICKET')).status==='pending');

// Russia keeps one receipt slot per component (Payments files complete it as before).
await activate(ru);
const ruPay = (await as('exec',"select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',null,300000,null,'INR',null,null,'link_payment',null) id",[ru]))[0].id;
await register(ru, await byCode(ru,'FIRST_INSTALMENT_RECEIPT'), 'ru-proof', ruPay, 'payment_proof');
ok('047: Russia First Instalment Receipt is completed by the Payments proof (single slot)', (await byCode(ru,'FIRST_INSTALMENT_RECEIPT')).status==='completed');

// ---- 5. Realtime + privileges
ok('047: Realtime publishes the canonical tables', (await db.query("select string_agg(tablename,',' order by tablename) t from pg_publication_tables where pubname='supabase_realtime'")).rows[0].t
  ==='payment_transactions,student_dms_files,student_dms_items,student_fees,student_flight_tickets,student_visa_records');
await expectErr('047: the sync is internal','exec','select fn_sync_document_links($1)',[g],'permission denied');
await expectErr('047: anon cannot read document links','anon','select * from v_student_document_links',[],'permission denied');
for (const id of [g, h, k, n, lt, ru]) await as('exec','select delete_student_permanently($1)',[id]);
ok('047: permanent deletion still works with the deferred sync', (await db.query('select count(*)::int c from students where id = any($1)',[[g,h,k,n,lt,ru]])).rows[0].c===0);
}

// ---------------------------------------------------------------- 048 Process Timeline (deadlines · reminders · delay tracking)
{
const sql048 = readSql(laterMigrations.find(name => name.startsWith('048')));
const uniId = async code => (await as('exec','select id from universities where code=$1',[code]))[0].id;
const enroll = async (name, code='SEU') => (await as('exec',
  "insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '20 years')::date,'Goa') returning id",[name,await uniId(code)]))[0].id;
const activate = (sid, ago='3 hours') => as('exec',`select record_admission_payment($1,'full',0,(select amount from student_fees where student_id=$1 and code='ADMISSION_FEE' and retired_at is null),now()-interval '${ago}','upi')`,[sid]);
const byCode = async (sid, code) => (await db.query('select i.* from student_dms_items i join dms_item_templates t on t.id=i.template_item_id where i.student_id=$1 and t.code=$2 and not i.is_archived',[sid,code])).rows[0];
const putFile = async (sid, item, name) => {
  const path = `dms/${sid}/stage-${item.stage_number}/${item.tab_category}/${item.id}/${crypto.randomUUID()}-${name}.pdf`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return path;
};
const register = async (sid, item, name, replace=null) =>
  (await as('exec',"select register_dms_file($1,$2,$3,'application/pdf',321,$4) id",[item.id, await putFile(sid,item,name), name+'.pdf', replace]))[0].id;
/** Completes a checklist step the way staff do: a file on every open required document of the step. */
const completeStep = async (sid, code) => {
  const root = await byCode(sid, code);
  const docs = root.is_folder ? (await db.query("select * from student_dms_items where parent_item_id=$1 and not is_archived and not is_optional and not is_folder and status not in ('completed','not_applicable') order by sort_order",[root.id])).rows : [root];
  for (const it of docs) await register(sid, it, code.toLowerCase()+'-'+it.sort_order);
};
const payUsd = (sid, category, usd, ago='1 hour') => as('exec',
  `select log_student_payment($1,$2,'wire_transfer',now()-interval '${ago}',$3,$4,null,'USD',null,null,'wsfx',null) id`,[sid,category,usd,usd*88]).then(r=>r[0].id);
const fee = async (sid, category) => Number((await as('exec','select applicable_fee from v_student_fee_balances where student_id=$1 and fee_category=$2',[sid,category]))[0].applicable_fee);
const tl = async sid => Object.fromEntries((await as('exec',`select rule_code, rule_kind, step_order, status, overdue_days, is_applicable, visa_processing_days, delay_days,
  due_date_ist::text due, completed_date_ist::text done, trigger_date_ist::text trig, completed_at from v_student_timeline_steps where student_id=$1`,[sid])).map(r => [r.rule_code, r]));
const events = async (sid, type=null, rule=null) => (await db.query(`select * from student_timeline_events where student_id=$1 and ($2::text is null or event_type=$2)
  and ($3::text is null or rule_code=$3) order by id`,[sid,type,rule])).rows;
const reminders = async (sid, type=null) => (await db.query('select * from student_timeline_reminders where student_id=$1 and ($2::text is null or reminder_type=$2) order by triggered_at, id',[sid,type])).rows;
const counts = async sid => (await db.query(`select (select count(*) from student_timeline_steps where student_id=$1)::int s,
  (select count(*) from student_timeline_reminders where student_id=$1)::int r, (select count(*) from student_timeline_events where student_id=$1)::int e`,[sid])).rows[0];
const asSvc = async (sql, params=[]) => { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub','',false)"); await db.exec('set role service_role');
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); } };
const D = s => Date.UTC(+s.slice(0,4), +s.slice(5,7)-1, +s.slice(8,10));
const diff = (a, b) => Math.round((D(a) - D(b)) / 86400000);
const plus = (s, n) => new Date(D(s) + n*86400000).toISOString().slice(0,10);
const istOf = async ts => (await db.query('select fn_ist_date($1::timestamptz)::text d',[ts])).rows[0].d;
const paidDate = async (sid, category) => (await db.query(`select fn_ist_date(paid_at)::text d from payment_transactions where student_id=$1 and category=$2 and status='verified'
  order by paid_at desc limit 1`,[sid,category])).rows[0].d;

// ---- Before 048: real history the backfill must read (never invent).
const bf = await enroll('Timeline Backfill 048');
await activate(bf, '30 days');
await completeStep(bf, 'APPLICATION_SUBMISSION');
await completeStep(bf, 'MINISTRY_DECREE');                       // decree on file, bank statement missing → reminder
const bf2 = await enroll('Timeline Backfill Bank 048');
await activate(bf2, '30 days');
await completeStep(bf2, 'MINISTRY_DECREE'); await completeStep(bf2, 'BANK_STATEMENT');   // nothing left to remind
const ruPre = await enroll('Timeline Russia Pre 048', 'CSMU');
await activate(ruPre, '10 days');
const crmState = async () => JSON.stringify({
  pays:(await db.query('select id,amount,status,paid_at,category from payment_transactions order by id')).rows,
  fees:(await db.query('select id,amount,amount_paid,status from student_fees order by id')).rows,
  items:(await db.query('select id,status,is_archived,updated_at from student_dms_items order by id')).rows,
  files:(await db.query('select id,dms_item_id,is_current from student_dms_files order by id')).rows,
  visas:(await db.query('select id,is_current from student_visa_records order by id')).rows });
const crmBefore = await crmState();

await db.exec(sql048);
console.log('applied 048');
const timelineState = async () => JSON.stringify({ steps:(await db.query('select * from student_timeline_steps order by id')).rows,
  rem:(await db.query('select * from student_timeline_reminders order by id')).rows, ev:(await db.query('select * from student_timeline_events order by id')).rows });
const firstRun = await timelineState();
await db.exec(sql048);
ok('048 is idempotent (a second run changes no rule, step, reminder or event)', firstRun === await timelineState());
ok('048: zero CRM data touched (payments, fees, checklist items, files, visa records)', crmBefore === await crmState());

// ---- Rules = configuration (only georgia_v2)
const rules = (await as('exec','select layout, rule_code, rule_kind, step_order, step_code, anchor_rule_code, offset_days, offset_source from workflow_timeline_rules order by eval_order'));
ok('048: georgia_v2 has exactly 15 numbered steps + the Stage 1 window; no other workflow has rules',
  rules.every(r => r.layout==='georgia_v2') && rules.filter(r => r.rule_kind==='step').map(r => r.step_order).join()==='1,2,3,4,5,6,7,8,9,10,11,12,13,14,15'
  && rules.filter(r => r.rule_kind==='stage_window').map(r => r.rule_code).join()==='STAGE_1_WINDOW');
ok('048: the 15 steps track the real georgia_v2 step codes in order',
  rules.filter(r => r.rule_kind==='step').map(r => r.step_code).join()===
  'INITIAL_PAYMENT,DOCUMENT_COLLECTION,APPLICATION_SUBMISSION,TEST_SCHEDULE,DEMAND_NOTE,PAYMENT_PROCESSING,EQE_APPLICATION,APPLICATION_LETTER,EQE_DOCUMENT,MINISTRY_DECREE,RECTOR,INVITATION_LETTER,VISA_APPLICATION,VISA_RECEIVED,SECOND_INSTALMENT_TRC_DOCUMENTATION');
ok('048: anchors and offsets as specified', rules.map(r => `${r.rule_code}<${r.anchor_rule_code ?? '-'}+${r.offset_source==='fixed' ? r.offset_days : 'visa'}`).join('|')===
  'INITIAL_PAYMENT<-+0|DOCUMENT_COLLECTION<INITIAL_PAYMENT+0|APPLICATION_SUBMISSION<INITIAL_PAYMENT+0|TEST_SCHEDULE<INITIAL_PAYMENT+7|DEMAND_NOTE<INITIAL_PAYMENT+7'
  +'|STAGE_1_WINDOW<INITIAL_PAYMENT+9|FIRST_INSTALMENT<STAGE_1_WINDOW+10|EQE_APPLICATION<FIRST_INSTALMENT+0|APPLICATION_LETTER<EQE_APPLICATION+7|EQE_DOCUMENT<APPLICATION_LETTER+7'
  +'|MINISTRY_DECREE<EQE_DOCUMENT+7|RECTOR<MINISTRY_DECREE+7|INVITATION_LETTER<RECTOR+7|VISA_APPLICATION<INVITATION_LETTER+1|VISA_RECEIVED<VISA_APPLICATION+visa|SECOND_INSTALMENT<VISA_RECEIVED+10');
ok('048: Hostel and Insurance are never timeline steps (nor Bank Statement)', !rules.some(r => ['HOSTEL','INSURANCE','BANK_STATEMENT'].includes(r.step_code)));

// ---- Backfill
const today = (await db.query('select fn_ist_today()::text t')).rows[0].t;
{ const t = await tl(bf); const P = await paidDate(bf,'admission_fee');
  ok('048 backfill: Initial Payment completes on the real payment date; Stage 1 deadlines from it', t.INITIAL_PAYMENT.done===P && t.INITIAL_PAYMENT.status==='completed_on_time'
    && t.DOCUMENT_COLLECTION.due===P && t.TEST_SCHEDULE.due===plus(P,7) && t.STAGE_1_WINDOW.due===plus(P,9));
  ok('048 backfill: an already-completed step keeps its real completion date and delay', t.APPLICATION_SUBMISSION.done===today
    && t.APPLICATION_SUBMISSION.delay_days===diff(today,P) && t.APPLICATION_SUBMISSION.status==='completed_late');
  ok('048 backfill: open steps are overdue from history, nothing is invented downstream', t.DOCUMENT_COLLECTION.status==='overdue'
    && t.DOCUMENT_COLLECTION.overdue_days===diff(today,P) && t.FIRST_INSTALMENT.status==='not_started' && t.FIRST_INSTALMENT.due===null);
  const ev = await events(bf);
  ok('048 backfill: one timeline_backfilled event, no fabricated per-step history', ev.filter(e => e.event_type==='timeline_backfilled').length===1
    && !ev.some(e => ['step_activated','deadline_calculated','step_completed','step_completed_late'].includes(e.event_type)));
  ok('048 backfill: Ministry Decree already received + Bank Statement missing → one persistent reminder',
    (await reminders(bf,'ministry_decree_bank_statement')).length===1 && (await reminders(bf,'ministry_decree_bank_statement'))[0].is_persistent_modal===true);
  ok('048 backfill: Bank Statement already on file → no retro pop-up', (await reminders(bf2)).length===0);
  const ru = await counts(ruPre);
  ok('048 backfill: a Russia (russia_v1) student gets zero steps, reminders or events', ru.s===0 && ru.r===0 && ru.e===0); }

// ---- Status maths (IST calendar days) — parity string pinned in tests/process-timeline.test.mjs
const matrix = (await db.query(`select string_agg(fn_timeline_status(a,v,d::date,c::date,'2027-03-10'::date)||':'||fn_timeline_overdue_days(d::date,c::date,'2027-03-10'::date),',' order by n) s
  from (values (1,false,true,'2027-03-10',null),(2,true,false,null,null),(3,true,true,null,null),(4,true,true,'2027-03-11',null),(5,true,true,'2027-03-10',null),
    (6,true,true,'2027-03-09',null),(7,true,true,'2027-03-08',null),(8,true,true,'2027-03-10','2027-03-10'),(9,true,true,'2027-03-10','2027-03-12'),
    (10,true,true,'2027-03-10','2027-03-01'),(11,true,true,null,'2027-03-05')) x(n,a,v,d,c)`)).rows[0].s;
ok('048: fn_timeline_status / overdue_days matrix', matrix===
  'not_applicable:0,not_started:0,awaiting_input:0,upcoming:0,due_today:0,overdue:1,overdue:2,completed_on_time:0,completed_late:0,completed_on_time:0,completed_on_time:0');
ok('048: IST calendar boundary — 18:29:59 UTC is still the same IST day, 18:30 UTC is the next',
  await istOf('2027-03-09T18:29:59Z')==='2027-03-09' && await istOf('2027-03-09T18:30:00Z')==='2027-03-10');

// ---- Live end-to-end: all 15 Georgia steps
const g = await enroll('Timeline Georgia 048');
await activate(g, '20 days');
const P = await paidDate(g,'admission_fee');
let t = await tl(g);
ok('048 step 1: the Initial Payment activates Stage 1 — Steps 2 & 3 due +0, Steps 4 & 5 due +7, Stage 1 window +9',
  t.INITIAL_PAYMENT.done===P && t.INITIAL_PAYMENT.due===P && t.DOCUMENT_COLLECTION.due===P && t.APPLICATION_SUBMISSION.due===P
  && t.TEST_SCHEDULE.due===plus(P,7) && t.DEMAND_NOTE.due===plus(P,7) && t.STAGE_1_WINDOW.due===plus(P,9));
ok('048: overdue counts against today in IST', t.DOCUMENT_COLLECTION.status==='overdue' && t.DOCUMENT_COLLECTION.overdue_days===diff(today,P)
  && t.TEST_SCHEDULE.overdue_days===diff(today,P)-7 && t.STAGE_1_WINDOW.overdue_days===diff(today,P)-9);
ok('048: later steps are not started (no false deadlines)', ['FIRST_INSTALMENT','EQE_APPLICATION','VISA_RECEIVED','SECOND_INSTALMENT'].every(c => t[c].status==='not_started' && t[c].due===null));
ok('048: activation is audited (step_activated + deadline_calculated per Stage 1 step; payment_logged + step_completed for Step 1)',
  (await events(g,'step_activated')).length===6 && (await events(g,'deadline_calculated')).length===6
  && (await events(g,'payment_logged','INITIAL_PAYMENT')).length===1 && (await events(g,'step_completed','INITIAL_PAYMENT')).length===1
  && (await events(g,'deadline_calculated','TEST_SCHEDULE'))[0].metadata.due_date===plus(P,7));

await completeStep(g, 'APPLICATION_SUBMISSION');
t = await tl(g);
ok('048 steps 2 & 3 independent: Application Submission completes late, Document Collection stays overdue',
  t.APPLICATION_SUBMISSION.status==='completed_late' && t.APPLICATION_SUBMISSION.delay_days===diff(today,P) && t.DOCUMENT_COLLECTION.status==='overdue'
  && (await events(g,'step_completed_late','APPLICATION_SUBMISSION'))[0].metadata.delay_days===diff(today,P)
  && (await events(g,'document_received','APPLICATION_SUBMISSION')).length===1);
await as('exec',"select set_test_schedule_status($1,'passed',now())",[g]);
t = await tl(g);
ok('048 steps 4 & 5 independent: Test Schedule completes (late by N−7), Demand Note does NOT', t.TEST_SCHEDULE.status==='completed_late'
  && t.TEST_SCHEDULE.delay_days===diff(today,P)-7 && t.DEMAND_NOTE.status==='overdue' && t.DEMAND_NOTE.done===null && t.STAGE_1_WINDOW.done===null);
await completeStep(g, 'DOCUMENT_COLLECTION');
ok('048: Stage 1 stays open until every step is done', (await tl(g)).STAGE_1_WINDOW.done===null && (await tl(g)).FIRST_INSTALMENT.status==='not_started');
await completeStep(g, 'DEMAND_NOTE');
t = await tl(g);
ok('048 Stage 1 window: completes with the last Stage 1 step and keeps its 9-day delay', t.STAGE_1_WINDOW.done===today && t.STAGE_1_WINDOW.delay_days===diff(today,P)-9
  && t.STAGE_1_WINDOW.status==='completed_late');
ok('048 step 6: Stage 1 completion activates First Instalment (+10 days)', t.FIRST_INSTALMENT.due===plus(today,10) && t.FIRST_INSTALMENT.status==='upcoming');

// Hostel & Insurance never block or trigger anything.
const evBefore = (await events(g)).length;
await completeStep(g, 'HOSTEL'); await completeStep(g, 'INSURANCE');
ok('048: uploading Hostel / Insurance creates no timeline step, deadline or event', (await events(g)).length===evBefore
  && !Object.values(await tl(g)).some(r => ['HOSTEL','INSURANCE'].includes(r.rule_code)));

const fiPay = await payUsd(g, 'first_instalment', await fee(g,'first_instalment'), '5 days');
const FI = await paidDate(g,'first_instalment');
t = await tl(g);
ok('048 step 6: the First Instalment payment record completes Step 6 (on time) — no separate proof needed', t.FIRST_INSTALMENT.done===FI && t.FIRST_INSTALMENT.status==='completed_on_time'
  && (await events(g,'payment_logged','FIRST_INSTALMENT'))[0].metadata.payment_id===fiPay);
ok('048 step 7: EQE Application is due the same day as the First Instalment payment (+0)', t.EQE_APPLICATION.due===FI && t.EQE_APPLICATION.status==='overdue');
await completeStep(g, 'EQE_APPLICATION');
t = await tl(g);
const eqeCompletedAt = t.EQE_APPLICATION.completed_at;
ok('048 step 7 late + step 8 activated (+7 from EQE Application)', t.EQE_APPLICATION.delay_days===diff(today,FI) && t.APPLICATION_LETTER.due===plus(today,7));

// Upstream correction: confirmed payments are frozen (014), so a First Instalment date moves when the fee is revised up
// (balance reopens) and a later payment settles it again — Step 6's completion date changes and only its dependants follow.
const appLetterDue = t.APPLICATION_LETTER.due;
const stage1Rows = tl0 => JSON.stringify(['INITIAL_PAYMENT','DOCUMENT_COLLECTION','APPLICATION_SUBMISSION','TEST_SCHEDULE','DEMAND_NOTE','STAGE_1_WINDOW'].map(c => tl0[c]));
const stage1Before = stage1Rows(t);
await as('exec','select set_student_fee_amount($1,$2,$3,$4)',[g, 'first_instalment', (await fee(g,'first_instalment'))+50, 'Revised by the university']);
t = await tl(g);
ok('048: reopening the First Instalment balance reopens Step 6 (audited) while completed Step 7 keeps its deadline and delay',
  t.FIRST_INSTALMENT.done===null && t.FIRST_INSTALMENT.status==='upcoming' && t.EQE_APPLICATION.due===FI && t.EQE_APPLICATION.delay_days===diff(today,FI)
  && (await events(g,'step_reopened','FIRST_INSTALMENT')).length===1);
await payUsd(g, 'first_instalment', 50, '10 minutes');
const FI2 = await paidDate(g,'first_instalment');
t = await tl(g);
const recalc = (await events(g,'deadline_recalculated','EQE_APPLICATION')).at(-1);
ok('048 recalculation: the new First Instalment date moves Step 7\'s deadline and re-evaluates its delay (previous + new due logged)',
  FI2!==FI && t.FIRST_INSTALMENT.done===FI2 && t.EQE_APPLICATION.due===FI2 && t.EQE_APPLICATION.delay_days===diff(today,FI2)
  && recalc.metadata.previous_due_date===FI && recalc.metadata.new_due_date===FI2 && recalc.metadata.new_delay_days===diff(today,FI2));
ok('048 recalculation: actual completion timestamps are preserved and unrelated steps are never reset',
  t.EQE_APPLICATION.completed_at.getTime()===eqeCompletedAt.getTime() && t.APPLICATION_LETTER.due===appLetterDue
  && (await events(g,'deadline_recalculated','APPLICATION_LETTER')).length===0 && stage1Before===stage1Rows(t));

await completeStep(g, 'APPLICATION_LETTER');
ok('048 step 9: EQE Document due +7 after Application Letter', (await tl(g)).EQE_DOCUMENT.due===plus(today,7) && (await tl(g)).APPLICATION_LETTER.status==='completed_on_time');
await completeStep(g, 'EQE_DOCUMENT');
ok('048 step 10: Ministry Decree due +7 after EQE Document', (await tl(g)).MINISTRY_DECREE.due===plus(today,7));
ok('048: no Bank Statement reminder before the Ministry Decree', (await reminders(g)).length===0);
await completeStep(g, 'MINISTRY_DECREE');
let md = await reminders(g,'ministry_decree_bank_statement');
ok('048: receiving the Ministry Decree raises the persistent Bank Statement reminder in the same transaction', md.length===1 && md[0].is_persistent_modal
  && md[0].acknowledged_at===null && (await events(g,'reminder_generated','MINISTRY_DECREE')).length===1);
ok('048: the pop-up copy is exact', md[0].title==='Ministry Decree Received'
  && md[0].message==="The Ministry Decree has been received successfully. Please collect the student's parents' Bank Statement and keep it ready for the next processing requirements.");
ok('048 step 11: Rector Decree due +7 after Ministry Decree', (await tl(g)).RECTOR.due===plus(today,7));
await completeStep(g, 'RECTOR');
ok('048: the reminder survives other activity until it is acknowledged', (await reminders(g,'ministry_decree_bank_statement'))[0].acknowledged_at===null);
ok('048 step 12: Invitation Letter due +7 after Rector Decree', (await tl(g)).INVITATION_LETTER.due===plus(today,7));
await expectErr('048: acknowledging another student\'s reminder is refused','exec','select acknowledge_timeline_reminder($1,$2)',[bf, md[0].id],'NOT_FOUND');
await expectErr('048: anon cannot acknowledge','anon','select acknowledge_timeline_reminder($1,$2)',[g, md[0].id],'permission denied');
const ack = (await as('fin','select acknowledge_timeline_reminder($1,$2) r',[g, md[0].id]))[0].r;
ok('048: Done stores acknowledged_at + acknowledged_by and logs reminder_acknowledged', ack.acknowledged_at && ack.acknowledged_by===U.fin
  && (await events(g,'reminder_acknowledged')).length===1 && (await events(g,'reminder_acknowledged'))[0].actor_id===U.fin);
await as('exec','select acknowledge_timeline_reminder($1,$2)',[g, md[0].id]);
ok('048: Done twice is idempotent (no second audit line, first acknowledger kept)', (await events(g,'reminder_acknowledged')).length===1
  && (await reminders(g,'ministry_decree_bank_statement'))[0].acknowledged_by===U.fin);
const mdItem = await byCode(g,'MINISTRY_DECREE');
const mdFile = (await db.query('select id from student_dms_files where dms_item_id=$1 and is_current',[mdItem.id])).rows[0].id;
await register(g, mdItem, 'ministry-v2', mdFile);
await db.query("select fn_sync_student_timeline($1)",[g]);
ok('048: replacing the Ministry Decree / re-syncing never re-triggers the acknowledged reminder', (await reminders(g,'ministry_decree_bank_statement')).length===1
  && (await db.query("select fn_timeline_reminder($1,'ministry_decree_bank_statement','MINISTRY_DECREE','MINISTRY_DECREE','x','y',true,'{}') r",[g])).rows[0].r===null);
let immutable = false;
try { await db.query('update student_timeline_reminders set acknowledged_at=null, acknowledged_by=null where id=$1',[md[0].id]); } catch (e) { immutable = e.hint==='IMMUTABLE'; }
ok('048: an acknowledgement can never be cleared', immutable);

await completeStep(g, 'INVITATION_LETTER');
t = await tl(g);
ok('048 step 13: Visa Application due +1 after Invitation Letter', t.VISA_APPLICATION.due===plus(today,1) && t.VISA_APPLICATION.status==='upcoming');
await completeStep(g, 'VISA_APPLICATION');
t = await tl(g);
ok('048 step 14: Visa Received activates on Visa Application completion and waits for the Visa Duration', t.VISA_RECEIVED.status==='awaiting_input'
  && t.VISA_RECEIVED.trig===today && t.VISA_RECEIVED.due===null);
await expectErr('048: Visa Duration must be 10, 15 or 30','exec','select set_visa_processing_days($1,12)',[g],'INVALID_DURATION');
await as('exec','select set_visa_processing_days($1,15)',[g]);
t = await tl(g);
ok('048: Visa Duration 15 → Visa Received due +15, stored on the Visa Application row', t.VISA_APPLICATION.visa_processing_days===15 && t.VISA_RECEIVED.due===plus(today,15)
  && (await events(g,'visa_duration_selected')).at(-1).metadata.new_days===15 && (await events(g,'deadline_calculated','VISA_RECEIVED')).at(-1).metadata.due_date===plus(today,15));
await as('mgr','select set_visa_processing_days($1,30)',[g]);
const vr = (await events(g,'deadline_recalculated','VISA_RECEIVED')).at(-1);
ok('048: updating the Visa Duration recalculates only Visa Received (previous + new due dates logged)', (await tl(g)).VISA_RECEIVED.due===plus(today,30)
  && vr.metadata.previous_due_date===plus(today,15) && vr.metadata.new_due_date===plus(today,30) && vr.actor_id===U.mgr);
const evCount = (await events(g)).length;
await as('exec','select set_visa_processing_days($1,30)',[g]);
ok('048: setting the same duration again is a no-op', (await events(g)).length===evCount);
await as('exec','select set_visa_processing_days($1,10)',[g]);
ok('048: Visa Duration 10 → +10', (await tl(g)).VISA_RECEIVED.due===plus(today,10));
const visaPath = `ocr/${g}/visa/${crypto.randomUUID()}-v.pdf`;
await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[visaPath]);
await as('exec',"select register_travel_document($1,'visa',$2,'v.pdf','application/pdf')",[g, visaPath]);
t = await tl(g);
ok('048 step 14: the existing visa record completes Visa Received automatically', t.VISA_RECEIVED.done===today && t.VISA_RECEIVED.status==='completed_on_time');
ok('048 step 15: Visa Received activates Second Instalment (+10)', t.SECOND_INSTALMENT.due===plus(today,10) && t.SECOND_INSTALMENT.status==='upcoming');
const siPay = await payUsd(g, 'second_instalment', await fee(g,'second_instalment'));
t = await tl(g);
ok('048 step 15: the Second Instalment payment record completes Step 15', t.SECOND_INSTALMENT.status==='completed_on_time'
  && (await events(g,'payment_logged','SECOND_INSTALMENT'))[0].metadata.payment_id===siPay);
const all = Object.values(t);
ok('048: all 15 steps + the Stage 1 window are complete, with delays kept permanently', all.length===16 && all.every(r => r.done!==null)
  && t.APPLICATION_SUBMISSION.delay_days===diff(today,P) && t.TEST_SCHEDULE.delay_days===diff(today,P)-7 && t.STAGE_1_WINDOW.delay_days===diff(today,P)-9);
{ const types = new Set((await events(g)).map(e => e.event_type));
  ok('048: the audit log holds every lifecycle event type, each with its actor', ['step_activated','deadline_calculated','deadline_recalculated','reminder_generated',
    'reminder_acknowledged','document_received','payment_logged','visa_duration_selected','step_completed','step_completed_late','step_reopened']
    .every(type => types.has(type)) && (await events(g,'document_received')).every(e => e.actor_id===U.exec)); }
let histImmutable = false;
try { await db.query("update student_timeline_events set metadata='{}' where student_id=$1",[g]); } catch (e) { histImmutable = e.hint==='IMMUTABLE'; }
ok('048: timeline events are append-only', histImmutable);

// ---- University exceptions (DTMU / TSMU / TMA): no EQE Application, no Second Instalment
const ts = await enroll('Timeline TSMU 048', 'TSMU');
await activate(ts, '4 days');
for (const c of ['DOCUMENT_COLLECTION','APPLICATION_SUBMISSION','DEMAND_NOTE']) await completeStep(ts, c);
await as('exec',"select set_test_schedule_status($1,'passed',now())",[ts]);
await payUsd(ts, 'first_instalment', await fee(ts,'first_instalment'), '1 day');
const tsFI = await paidDate(ts,'first_instalment');
t = await tl(ts);
ok('048 exceptions: EQE Application and Second Instalment are not applicable (no deadline, no reminder)', t.EQE_APPLICATION.status==='not_applicable'
  && t.EQE_APPLICATION.due===null && t.SECOND_INSTALMENT.status==='not_applicable');
ok('048 exceptions: Application Letter is anchored where EQE Application would have started (First Instalment + 7)', t.APPLICATION_LETTER.due===plus(tsFI,7));

// ---- Russia (russia_v1): nothing at all
const ru = await enroll('Timeline Russia 048', 'CSMU');
await activate(ru, '15 days');
await completeStep(ru, 'APPLICATION_SUBMISSION'); await completeStep(ru, 'INVITATION_LETTER');
const ruc = await counts(ru);
ok('048: a Russia student gets zero Georgia timeline steps, reminders or events', ruc.s===0 && ruc.r===0 && ruc.e===0
  && (await as('exec','select get_student_timeline($1) r',[ru]))[0].r.configured===false);
await expectErr('048: Visa Duration on a workflow without a timeline is refused','exec','select set_visa_processing_days($1,15)',[ru],'TIMELINE_NOT_CONFIGURED');

// ---- Daily overdue sweep (no profile needs to be opened)
const o = await enroll('Timeline Overdue 048');
await activate(o, '3 days');
const oP = await paidDate(o,'admission_fee');
await expectErr('048: the sweep is not callable by signed-in users','exec','select fn_sync_overdue_timeline_events()',[],'permission denied');
const sweep1 = (await asSvc('select fn_sync_overdue_timeline_events() r'))[0].r;
const oMarks = async () => (await events(o,'task_marked_overdue')).map(e => e.rule_code+'@'+e.metadata.as_of).sort().join();
ok('048 sweep: one task_marked_overdue per overdue step for today, plus an overdue reminder each', sweep1.today===today
  && await oMarks()===['APPLICATION_SUBMISSION@'+today,'DOCUMENT_COLLECTION@'+today].sort().join()
  && (await reminders(o,'step_overdue')).length===2 && (await reminders(o,'step_overdue')).every(r => r.metadata.overdue_days===diff(today,oP) && !r.is_persistent_modal));
await asSvc('select fn_sync_overdue_timeline_events()');
ok('048 sweep: running again the same day duplicates nothing', (await events(o,'task_marked_overdue')).length===2 && (await reminders(o)).length===2);
await asSvc('select fn_sync_overdue_timeline_events($1::date)',[plus(today,1)]);
ok('048 sweep: the next day adds one mark per step and updates (not duplicates) the reminder', (await events(o,'task_marked_overdue')).length===4
  && (await reminders(o,'step_overdue')).length===2 && (await reminders(o,'step_overdue')).every(r => r.metadata.overdue_days===diff(today,oP)+1));
await asSvc('select fn_sync_overdue_timeline_events($1::date)',[plus(oP,7)]);
ok('048 sweep: steps due that day get a Due Today reminder', (await reminders(o,'step_due_today')).map(r => r.rule_code).sort().join()==='DEMAND_NOTE,TEST_SCHEDULE');
await completeStep(o, 'APPLICATION_SUBMISSION');
ok('048: completing a step resolves its overdue reminder', (await reminders(o,'step_overdue')).find(r => r.rule_code==='APPLICATION_SUBMISSION').resolved_at!==null
  && (await reminders(o,'step_overdue')).find(r => r.rule_code==='DOCUMENT_COLLECTION').resolved_at===null);

// ---- Read model, privileges, realtime, deletion
const snapG = (await as('exec','select get_student_timeline($1) r',[g]))[0].r;
ok('048: get_student_timeline returns stage-ordered steps, reminders and audit', snapG.configured && snapG.steps.length===16 && snapG.steps[0].rule_code==='INITIAL_PAYMENT'
  && snapG.steps.at(-1).rule_code==='SECOND_INSTALMENT' && snapG.reminders.length===1 && snapG.events.length>20 && snapG.today===today);
await expectErr('048: anon cannot read timeline steps','anon','select * from student_timeline_steps',[],'permission denied');
await expectErr('048: anon cannot read the timeline','anon','select get_student_timeline($1)',[g],'permission denied');
await expectErr('048: clients cannot write timeline steps','exec','update student_timeline_steps set due_date_ist=current_date where student_id=$1',[g],'permission denied');
await expectErr('048: clients cannot insert reminders','exec',"insert into student_timeline_reminders(student_id,reminder_type,dedupe_key,title,message) values($1,'x','x','x','x')",[g],'permission denied');
await expectErr('048: clients cannot write rules','exec','delete from workflow_timeline_rules',[],'permission denied');
await expectErr('048: the sync is internal','exec','select fn_sync_student_timeline($1)',[g],'permission denied');
ok('048: any signed-in user reads rules and the live view', (await as('fin','select count(*)::int n from workflow_timeline_rules'))[0].n===16
  && (await as('fin','select count(*)::int n from v_student_timeline_steps where student_id=$1',[g]))[0].n===16);
ok('048: Realtime publishes the three timeline tables', (await db.query("select count(*)::int n from pg_publication_tables where pubname='supabase_realtime' and tablename in ('student_timeline_steps','student_timeline_reminders','student_timeline_events')")).rows[0].n===3);
for (const id of [bf, bf2, ruPre, g, ts, ru, o]) await as('exec','select delete_student_permanently($1)',[id]);
ok('048: permanent deletion removes timeline steps, reminders and events (cascade)', (await db.query(`select
  (select count(*) from student_timeline_steps where student_id=any($1)) + (select count(*) from student_timeline_reminders where student_id=any($1))
  + (select count(*) from student_timeline_events where student_id=any($1)) n`,[[bf, bf2, ruPre, g, ts, ru, o]])).rows[0].n==0);
}

// ---------------------------------------------------------------- 049 Parent identity OCR (Document Collection → Affidavit Generator)
{
const sql049 = readSql(laterMigrations.find(name => name.startsWith('049')));
const uniId = async code => (await as('exec','select id from universities where code=$1',[code]))[0].id;
const enroll = async (name, code='SEU') => (await as('exec',
  "insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '20 years')::date,'Goa') returning id",[name,await uniId(code)]))[0].id;
const activate = sid => as('exec',"select record_admission_payment($1,'full',0,(select amount from student_fees where student_id=$1 and code='ADMISSION_FEE' and retired_at is null),now()-interval '3 hours','upi')",[sid]);
const byCode = async (sid, code) => (await db.query('select i.* from student_dms_items i join dms_item_templates t on t.id=i.template_item_id where i.student_id=$1 and t.code=$2 and not i.is_archived',[sid,code])).rows[0];
const putFile = async (sid, item, name) => {
  const path = `dms/${sid}/stage-${item.stage_number}/${item.tab_category}/${item.id}/${crypto.randomUUID()}-${name}.pdf`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return path;
};
const register = async (sid, item, name, replace=null) =>
  (await as('exec',"select register_dms_file($1,$2,$3,'application/pdf',321,$4) id",[item.id, await putFile(sid,item,name), name+'.pdf', replace]))[0].id;
const completeStep = async (sid, code) => {
  const root = await byCode(sid, code);
  const docs = root.is_folder ? (await db.query("select * from student_dms_items where parent_item_id=$1 and not is_archived and not is_optional and not is_folder and status not in ('completed','not_applicable') order by sort_order",[root.id])).rows : [root];
  for (const it of docs) await register(sid, it, code.toLowerCase()+'-'+it.sort_order);
};
const stepOf = async (sid, code) => (await as('exec','select * from student_dms_steps where student_id=$1 and step_code=$2',[sid,code]))[0];
const ext = async fileId => (await db.query('select * from student_parent_doc_extractions where dms_file_id=$1',[fileId])).rows[0];
const slotRows = async (sid, role, doc) => (await db.query('select * from student_parent_doc_extractions where student_id=$1 and person_role=$2 and document_type=$3 order by created_at, id',[sid,role,doc])).rows;
const record = (id, outcome, fields={}, confidence={}, error=null) =>
  as('exec','select record_parent_doc_extraction($1,$2,$3::jsonb,$4::jsonb,$5) r',[id,outcome,JSON.stringify(fields),JSON.stringify(confidence),error]).then(r => r[0].r);
const verify = (sid, id, fields) => as('exec','select verify_parent_doc_extraction($1,$2,$3::jsonb) r',[sid,id,JSON.stringify(fields)]).then(r => r[0].r);
const begin = (sid, file, role, doc) => as('exec','select begin_parent_doc_extraction($1,$2,$3,$4) r',[sid,file,role,doc]).then(r => r[0].r);
const high = keys => Object.fromEntries(keys.map(k => [k,'high']));
const PARENT_CODES = { MOTHER_AADHAAR_CARD:'mother/aadhaar', MOTHER_PAN_CARD:'mother/pan', MOTHER_PASSPORT:'mother/passport',
  FATHER_AADHAAR_CARD:'father/aadhaar', FATHER_PAN_CARD:'father/pan', FATHER_PASSPORT:'father/passport' };

// ---- Before 049: Georgia + Russia students whose Document Collection is already complete (no parent passports).
const pre = await enroll('Parent OCR Pre 049');
await activate(pre); await completeStep(pre, 'DOCUMENT_COLLECTION');
const preRu = await enroll('Parent OCR Russia Pre 049', 'CSMU');
await activate(preRu); await completeStep(preRu, 'DOCUMENT_COLLECTION');
ok('049 fixture: Document Collection is complete before the migration', (await stepOf(pre,'DOCUMENT_COLLECTION')).status==='completed'
  && (await stepOf(preRu,'DOCUMENT_COLLECTION')).status==='completed');
const visaCount = async sid => (await as('exec','select count(*)::int n from v_student_visa_requirements where student_id=$1',[sid]))[0].n;
const state049 = async () => JSON.stringify({
  items:(await db.query('select id,status,is_optional,is_archived,updated_at,title,sort_order from student_dms_items order by id')).rows,
  files:(await db.query('select id,dms_item_id,is_current,version_number from student_dms_files order by id')).rows,
  steps:(await db.query('select * from student_dms_steps order by student_id, display_number')).rows,
  timeline:(await db.query('select * from student_timeline_steps order by id')).rows,
  tlEvents:(await db.query('select * from student_timeline_events order by id')).rows,
  tlRem:(await db.query('select * from student_timeline_reminders order by id')).rows,
  visa:(await db.query('select * from v_student_visa_requirements order by student_id, readiness_order')).rows,
  students:(await db.query('select * from students order by id')).rows,
  profiles:(await db.query('select * from student_name_diversion_profiles order by id')).rows,
  affidavits:(await db.query('select * from student_generated_affidavits order by id')).rows });
const before049 = await state049();
const visaBefore = [await visaCount(pre), await visaCount(preRu)];

await db.exec(sql049);
console.log('applied 049');
const tags049 = async () => JSON.stringify((await db.query('select id,parent_identity_role,parent_identity_doc from student_dms_items where parent_identity_role is not null order by id')).rows);
const firstTags = await tags049();
await db.exec(sql049);
ok('049 is idempotent (second run changes no tag)', firstTags === await tags049());
ok('049: zero existing CRM state touched — item statuses / updated_at, files, steps, 048 timeline, 047 visa readiness, students, saved details, affidavits',
  before049 === await state049());
ok('049: visa readiness counters unchanged (Georgia 9, Russia 3)', JSON.stringify(visaBefore)==='[9,3]' && (await visaCount(pre))===9 && (await visaCount(preRu))===3);
ok('049: no parent document is a visa readiness document', (await db.query(`select count(*)::int n from dms_item_templates
  where parent_identity_role is not null and required_for_visa_readiness`)).rows[0].n===0);
ok('049: no extraction is invented for files uploaded before 049', (await db.query('select count(*)::int n from student_parent_doc_extractions')).rows[0].n===0);

// ---- Slots: the six EXISTING Document Collection items, tagged (never duplicated) in every layout.
const tpl = (await db.query(`select t.layout, t.code, t.title, t.is_optional, t.parent_identity_role||'/'||t.parent_identity_doc tag,
  (select p.code from dms_item_templates p where p.id=t.parent_template_id) parent from dms_item_templates t where t.parent_identity_role is not null order by t.layout, t.sort_order`)).rows;
for (const layout of ['georgia_v2','russia_v1']) {
  const rows = tpl.filter(r => r.layout===layout);
  ok(`049: ${layout} tags exactly the six parent documents under DOCUMENT_COLLECTION`, rows.length===6
    && rows.every(r => PARENT_CODES[r.code]===r.tag && r.parent==='DOCUMENT_COLLECTION' && r.is_optional===(r.tag.endsWith('passport'))));
}
ok('049: legacy templates are tagged by their frozen titles', tpl.filter(r => r.layout==='legacy').length===6);
for (const sid of [pre, preRu]) {
  const tagged = (await db.query(`select t.code, i.parent_identity_role||'/'||i.parent_identity_doc tag, i.is_optional from student_dms_items i
    join dms_item_templates t on t.id=i.template_item_id where i.student_id=$1 and i.parent_identity_role is not null`,[sid])).rows;
  ok('049: existing student items tagged in place (6, one per person × document)', tagged.length===6 && tagged.every(r => PARENT_CODES[r.code]===r.tag)
    && new Set(tagged.map(r => r.tag)).size===6);
}
await expectErr('049: a parent passport can never become required', 'exec',
  "update student_dms_items set is_optional=false where student_id=$1 and parent_identity_doc='passport'",[pre],'permission denied');
try { await db.query("update student_dms_items set is_optional=false where student_id=$1 and parent_identity_doc='passport'",[pre]); ok('049: passport optional constraint', false); }
catch (e) { ok('049: passport optional constraint (even for the owner)', /parent_passport_optional/.test(e.message)); }

// ---- New students: provisioning snapshots the tags; passports never block Document Collection / 048.
const g = await enroll('Parent OCR 049');
await activate(g);
ok('049: a new student gets the six tagged items from provisioning', (await db.query('select count(*)::int n from student_dms_items where student_id=$1 and parent_identity_role is not null',[g])).rows[0].n===6);
await completeStep(g, 'DOCUMENT_COLLECTION');
const docStep = await stepOf(g, 'DOCUMENT_COLLECTION');
ok('049: Document Collection completes without either parent passport', docStep.status==='completed'
  && (await byCode(g,'MOTHER_PASSPORT')).status==='pending' && (await byCode(g,'FATHER_PASSPORT')).status==='pending');
ok('049: the 048 Document Collection deadline completes without the passports',
  (await as('exec',"select status from v_student_timeline_steps where student_id=$1 and rule_code='DOCUMENT_COLLECTION'",[g]))[0].status.startsWith('completed'));

// ---- Upload stages a pending extraction in the same transaction (Aadhaar + PAN of both parents).
const fileOf = async (sid, code) => (await db.query('select id from student_dms_files where dms_item_id=$1 and is_current',[(await byCode(sid,code)).id])).rows[0].id;
const fAad = await fileOf(g,'FATHER_AADHAAR_CARD'), mAad = await fileOf(g,'MOTHER_AADHAAR_CARD');
const fPan = await fileOf(g,'FATHER_PAN_CARD'), mPan = await fileOf(g,'MOTHER_PAN_CARD');
const staged = (await db.query('select person_role||"/"||document_type k, status, is_latest from student_parent_doc_extractions where student_id=$1 order by 1'.replaceAll('"',"'"),[g])).rows;
ok('049: each parent upload stages one pending, latest extraction (4: Aadhaar + PAN × Mother / Father)', staged.map(r => r.k).join()==='father/aadhaar,father/pan,mother/aadhaar,mother/pan'
  && staged.every(r => r.status==='pending' && r.is_latest));
ok('049: non-parent uploads (Student Passport, marksheets) stage nothing', (await db.query(`select count(*)::int n from student_parent_doc_extractions e
  join student_dms_files f on f.id=e.dms_file_id join student_dms_items i on i.id=f.dms_item_id where e.student_id=$1 and i.parent_identity_role is null`,[g])).rows[0].n===0);

// ---- Extraction results: strict per-document keys, mother / father isolation, confidence rules.
const FA = { aadhaar_name:'Ramesh Krishna Naik', aadhaar_number:'2345 6789 0123', dob:'1975-06-15', address:'H No 12, Margao, Goa' };
const fa = await record((await ext(fAad)).id, 'extracted', FA, high(Object.keys(FA)));
ok('049: a clean high-confidence Aadhaar read → extracted, digits normalised', fa.status==='extracted' && fa.extracted_fields.aadhaar_number==='234567890123'
  && fa.low_confidence_fields.length===0 && fa.missing_fields.length===0 && fa.person_role==='father');
const MA = { aadhaar_name:'Sunita Ramesh Naik', aadhaar_number:'345678901234' };
const ma = await record((await ext(mAad)).id, 'extracted', MA, high(Object.keys(MA)));
ok('049: optional Aadhaar fields absent (address / dob) are not flagged', ma.status==='extracted' && ma.field_confidence.dob==='missing' && ma.missing_fields.length===0);
ok('049: mother and father rows never share values', fa.extracted_fields.aadhaar_name!==ma.extracted_fields.aadhaar_name
  && (await db.query("select count(*)::int n from student_parent_doc_extractions where student_id=$1 and person_role='mother' and extracted_fields::text like '%Ramesh Krishna%'",[g])).rows[0].n===0);
await expectErr('049: a PAN field is refused on an Aadhaar extraction', 'exec', 'select record_parent_doc_extraction($1,$2,$3::jsonb,$4::jsonb,null)',
  [(await ext(fPan)).id,'extracted',JSON.stringify({ aadhaar_name:'X' }),'{}'], 'VALIDATION_FAILED');
await expectErr('049: a malformed PAN is refused, never stored', 'exec', 'select record_parent_doc_extraction($1,$2,$3::jsonb,$4::jsonb,null)',
  [(await ext(fPan)).id,'extracted',JSON.stringify({ pan_number:'ABCDE12345' }),'{}'], 'VALIDATION_FAILED');
const fp = await record((await ext(fPan)).id, 'extracted', { pan_name:'RAMESH K NAIK', pan_number:'abcpn1234k' }, { pan_name:'medium', pan_number:'high' });
ok('049: medium confidence keeps the value but flags it → needs_review', fp.status==='needs_review' && fp.extracted_fields.pan_name==='RAMESH K NAIK'
  && fp.extracted_fields.pan_number==='ABCPN1234K' && JSON.stringify(fp.low_confidence_fields)==='["pan_name"]');
const mp = await record((await ext(mPan)).id, 'extracted', { pan_name:'SUNITA NAIK', pan_number:'BCDPN2345L' }, { pan_name:'low', pan_number:'high' });
ok('049: low confidence drops the value (never passed through) and flags it', mp.status==='needs_review' && mp.extracted_fields.pan_name===null
  && mp.field_confidence.pan_name==='low' && JSON.stringify(mp.low_confidence_fields)==='["pan_name"]');
await expectErr('049: a stored result cannot be overwritten', 'exec', "select record_parent_doc_extraction($1,'failed','{}'::jsonb,'{}'::jsonb,null)",[fa.id], 'INVALID_STATE');

// Passport (optional item) — the parent's OWN passport, all three document types independent.
const fPassItem = await byCode(g,'FATHER_PASSPORT');
const fPass = await register(g, fPassItem, 'father-passport');
const FP = { passport_holder_name:'RAMESH KRISHNA NAIK', passport_number:'n 1234567', nationality:'Indian', dob:'1975-06-15',
  passport_issue_date:'2018-04-02', passport_expiry_date:'2028-04-01' };
const fpp = await record((await ext(fPass)).id, 'extracted', FP, high(Object.keys(FP)));
ok('049: passport missing an expected field (authority) → needs_review, listed as missing', fpp.status==='needs_review'
  && JSON.stringify(fpp.missing_fields)==='["passport_authority"]' && fpp.extracted_fields.passport_number==='N1234567' && fpp.extracted_fields.passport_address===null);
await expectErr('049: passport expiry must follow issue', 'exec', 'select verify_parent_doc_extraction($1,$2,$3::jsonb)',
  [g, fpp.id, JSON.stringify({ ...FP, passport_issue_date:'2028-04-02', passport_expiry_date:'2018-04-01' })], 'VALIDATION_FAILED');
ok('049: all three father documents are stored independently', (await db.query("select count(distinct document_type)::int n from student_parent_doc_extractions where student_id=$1 and person_role='father'",[g])).rows[0].n===3);

// Failed scan → nothing kept; re-scan resets to pending.
const mPass = await register(g, await byCode(g,'MOTHER_PASSPORT'), 'mother-passport');
const mpf = await record((await ext(mPass)).id, 'failed', {}, {}, 'OCR_UNAVAILABLE');
ok('049: a failed scan keeps no values and a generic error code', mpf.status==='failed' && mpf.error_code==='OCR_UNAVAILABLE'
  && Object.values(mpf.extracted_fields).every(v => v===null) && mpf.missing_fields.length===7);
const rescan = await begin(g, mPass, 'mother', 'passport');
ok('049: re-scan resets a failed extraction to pending', rescan.status==='pending' && rescan.id===mpf.id && rescan.error_code===null);
const bogus = await record(rescan.id, 'failed', {}, {}, 'not a code; 123456789012');
ok('049: a non-code error string is never stored', bogus.error_code==='OCR_FAILED');
await expectErr('049: begin refuses the wrong person / document for a file', 'exec', 'select begin_parent_doc_extraction($1,$2,$3,$4)',[g,mPass,'father','passport'], 'PARENT_DOC_MISMATCH');
await expectErr('049: begin refuses a non-parent file', 'exec', 'select begin_parent_doc_extraction($1,$2,$3,$4)',[g,await fileOf(g,'STUDENT_PASSPORT'),'father','passport'], 'NOT_FOUND');
await expectErr('049: begin refuses another student\'s file', 'exec', 'select begin_parent_doc_extraction($1,$2,$3,$4)',[pre,fAad,'father','aadhaar'], 'NOT_FOUND');

// ---- Staff verification: corrections, field-name-only audit, nothing else written.
const crmBefore = JSON.stringify({ s:(await db.query('select * from students where id=$1',[g])).rows, p:(await db.query('select * from student_name_diversion_profiles where student_id=$1',[g])).rows,
  a:(await db.query('select * from student_generated_affidavits where student_id=$1',[g])).rows });
const v1 = await verify(g, fa.id, { ...FA, aadhaar_name:'Ramesh K Naik' });
ok('049: verify → verified + active, reviewed values stored', v1.status==='verified' && v1.is_active_verified && v1.verified_fields.aadhaar_name==='Ramesh K Naik'
  && v1.verified_by===U.exec && v1.verified_at!==null && v1.extracted_fields.aadhaar_name==='Ramesh Krishna Naik');
const audit = async (action, id) => (await db.query('select * from activity_logs where action=$1 and entity_id=$2 order by created_at, id',[action,id])).rows;
ok('049: parent_ocr.corrected names only the corrected fields', JSON.stringify((await audit('parent_ocr.corrected', fa.id)).map(a => a.details.fields))==='[["aadhaar_name"]]'
  && (await audit('parent_ocr.verified', fa.id))[0].actor_id===U.exec);
const again = await verify(g, fa.id, { ...FA, aadhaar_name:'Ramesh K Naik' });
ok('049: re-verifying unchanged values writes nothing', again.updated_at===v1.updated_at && (await audit('parent_ocr.verified', fa.id)).length===1);
await expectErr('049: verify needs at least one value', 'exec', 'select verify_parent_doc_extraction($1,$2,$3::jsonb)',[g, fp.id, '{}'], 'VALIDATION_FAILED');
await expectErr('049: verify checks the student', 'exec', 'select verify_parent_doc_extraction($1,$2,$3::jsonb)',[pre, fp.id, JSON.stringify({ pan_name:'X' })], 'NOT_FOUND');
await verify(g, fp.id, { pan_name:'RAMESH K NAIK', pan_number:'ABCPN1234K' });
await verify(g, fpp.id, { ...FP, passport_authority:'Regional Passport Office, Panaji' });
ok('049: verification never writes students, Saved Person Details or generated affidavits', crmBefore === JSON.stringify({ s:(await db.query('select * from students where id=$1',[g])).rows,
  p:(await db.query('select * from student_name_diversion_profiles where student_id=$1',[g])).rows, a:(await db.query('select * from student_generated_affidavits where student_id=$1',[g])).rows }));
await expectErr('049: a verified extraction is never reset by a re-scan', 'exec', 'select begin_parent_doc_extraction($1,$2,$3,$4)',[g,fAad,'father','aadhaar'], 'ALREADY_VERIFIED');

// ---- Replacement: a new upload stages needs_review; the verified record stays in force until the new one is verified.
const fAad2 = await register(g, await byCode(g,'FATHER_AADHAAR_CARD'), 'father-aadhaar-v2', fAad);
const pend2 = await ext(fAad2);
const oldRow = await ext(fAad);
ok('049: replacement → new pending latest; the verified row is still active and unchanged', pend2.status==='pending' && pend2.is_latest && !oldRow.is_latest
  && oldRow.is_active_verified && oldRow.verified_fields.aadhaar_name==='Ramesh K Naik' && oldRow.status==='verified');
const r2 = await record(pend2.id, 'extracted', { aadhaar_name:'RAMESH KRISHNA NAIK', aadhaar_number:'234567890123' }, high(['aadhaar_name','aadhaar_number']));
ok('049: a clean read of a replacement still needs review (verified values exist)', r2.status==='needs_review' && r2.low_confidence_fields.length===0);
await expectErr('049: the superseded extraction cannot be verified again', 'exec', 'select verify_parent_doc_extraction($1,$2,$3::jsonb)',[g, fa.id, JSON.stringify(FA)], 'STALE_VERSION');
await expectErr('049: begin refuses a replaced (non-current) file', 'exec', 'select begin_parent_doc_extraction($1,$2,$3,$4)',[g,fAad,'father','aadhaar'], 'STALE_VERSION');
const v2 = await verify(g, r2.id, { aadhaar_name:'RAMESH KRISHNA NAIK', aadhaar_number:'234567890123', dob:null, address:null });
const slot = await slotRows(g,'father','aadhaar');
ok('049: approving the new version switches is_active_verified cleanly (one active, one latest)', v2.is_active_verified
  && slot.filter(r => r.is_active_verified).map(r => r.id).join()===v2.id && slot.filter(r => r.is_latest).map(r => r.id).join()===v2.id
  && slot.find(r => r.id===fa.id).verified_fields.aadhaar_name==='Ramesh K Naik' && slot.find(r => r.id===fa.id).status==='verified');
ok('049: the switch is audited (replaced_verified)', (await audit('parent_ocr.verified', v2.id))[0].details.replaced_verified===true);

// ---- Audit hygiene: no Aadhaar / PAN / passport number or name ever reaches the activity log.
const logs = (await db.query("select action, details::text d from activity_logs where action like 'parent_ocr.%' or (action='guardrail.blocked' and details::text ilike '%parent%')")).rows;
const SECRETS = ['234567890123','2345 6789 0123','345678901234','ABCPN1234K','abcpn1234k','BCDPN2345L','N1234567','n 1234567','Ramesh','RAMESH','SUNITA','Sunita','Margao','Panaji'];
ok('049: activity holds field names only — zero raw IDs, names or addresses', logs.length>=10 && logs.every(l => SECRETS.every(s => !l.d.includes(s)))
  && logs.every(l => !/\d{8,}/.test(l.d)));
ok('049: audit lines carry person + document type', logs.filter(l => l.action!=='guardrail.blocked').every(l => /"person_role": "(mother|father)"/.test(l.d) && /"document_type": "(aadhaar|pan|passport)"/.test(l.d)));

// ---- RLS, privileges, realtime, cascade.
await expectErr('049: anon cannot read extractions','anon','select * from student_parent_doc_extractions',[],'permission denied');
await expectErr('049: clients cannot insert extractions','exec',"insert into student_parent_doc_extractions(student_id,person_role,document_type,dms_file_id) values($1,'father','pan',$2)",[g,fPan],'permission denied');
await expectErr('049: clients cannot update extractions','exec',"update student_parent_doc_extractions set verified_fields='{}' where student_id=$1",[g],'permission denied');
await expectErr('049: clients cannot delete extractions','exec','delete from student_parent_doc_extractions where student_id=$1',[g],'permission denied');
await expectErr('049: staging is internal','exec',"select fn_stage_parent_doc_extraction($1,$2,'father','pan')",[g,fPan],'permission denied');
await expectErr('049: anon cannot verify','anon','select verify_parent_doc_extraction($1,$2,$3::jsonb)',[g,v2.id,'{}'],'permission denied');
ok('049: any signed-in user reads extractions (026: no RBAC)', (await as('fin','select count(*)::int n from student_parent_doc_extractions where student_id=$1',[g]))[0].n===7);
ok('049: Realtime publishes student_parent_doc_extractions', (await db.query("select count(*)::int n from pg_publication_tables where pubname='supabase_realtime' and tablename='student_parent_doc_extractions'")).rows[0].n===1);
try { await db.query('update student_parent_doc_extractions set person_role=$2 where id=$1',[v2.id,'mother']); ok('049: identity guard', false); }
catch (e) { ok('049: an extraction can never move to another person / file', e.hint==='INVALID_STATE'); }
for (const id of [pre, preRu, g]) await as('exec','select delete_student_permanently($1)',[id]);
ok('049: permanent deletion cascades the extractions', (await db.query('select count(*)::int n from student_parent_doc_extractions where student_id=any($1)',[[pre, preRu, g]])).rows[0].n===0);
}

// ---------------------------------------------------------------- 050 Student identity OCR (Student Passport / Aadhaar / PAN)
{
const sql050 = readSql(laterMigrations.find(name => name.startsWith('050')));
const uniId = async code => (await as('exec','select id from universities where code=$1',[code]))[0].id;
const enroll = async (name, code='SEU') => (await as('exec',
  "insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '20 years')::date,'Goa') returning id",[name,await uniId(code)]))[0].id;
const activate = sid => as('exec',"select record_admission_payment($1,'full',0,(select amount from student_fees where student_id=$1 and code='ADMISSION_FEE' and retired_at is null),now()-interval '3 hours','upi')",[sid]);
const byCode = async (sid, code) => (await db.query('select i.* from student_dms_items i join dms_item_templates t on t.id=i.template_item_id where i.student_id=$1 and t.code=$2 and not i.is_archived',[sid,code])).rows[0];
const register = async (sid, item, name, replace=null) => {
  const path = `dms/${sid}/stage-${item.stage_number}/${item.tab_category}/${item.id}/${crypto.randomUUID()}-${name}.pdf`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return (await as('exec',"select register_dms_file($1,$2,$3,'application/pdf',321,$4) id",[item.id, path, name+'.pdf', replace]))[0].id;
};
const completeStep = async (sid, code) => {
  const root = await byCode(sid, code);
  const docs = (await db.query("select * from student_dms_items where parent_item_id=$1 and not is_archived and not is_optional and not is_folder and status not in ('completed','not_applicable') order by sort_order",[root.id])).rows;
  for (const it of docs) await register(sid, it, code.toLowerCase()+'-'+it.sort_order);
};
const stepOf = async (sid, code) => (await as('exec','select * from student_dms_steps where student_id=$1 and step_code=$2',[sid,code]))[0];
const fileOf = async (sid, code) => (await db.query('select id from student_dms_files where dms_item_id=$1 and is_current',[(await byCode(sid,code)).id])).rows[0].id;
const ext = async fileId => (await db.query('select * from student_parent_doc_extractions where dms_file_id=$1',[fileId])).rows[0];
const record = (id, outcome, fields={}, confidence={}, error=null) =>
  as('exec','select record_parent_doc_extraction($1,$2,$3::jsonb,$4::jsonb,$5) r',[id,outcome,JSON.stringify(fields),JSON.stringify(confidence),error]).then(r => r[0].r);
const verify = (sid, id, fields) => as('exec','select verify_parent_doc_extraction($1,$2,$3::jsonb) r',[sid,id,JSON.stringify(fields)]).then(r => r[0].r);
const begin = (sid, file, role, doc) => as('exec','select begin_parent_doc_extraction($1,$2,$3,$4) r',[sid,file,role,doc]).then(r => r[0].r);
const high = keys => Object.fromEntries(keys.map(k => [k,'high']));
const visaCount = async sid => (await as('exec','select count(*)::int n from v_student_visa_requirements where student_id=$1',[sid]))[0].n;
const STUDENT_CODES = { STUDENT_PASSPORT:'student/passport', AADHAAR_CARD:'student/aadhaar', PAN_CARD:'student/pan' };

// ---- Before 050: Georgia + Russia students with a complete Document Collection (Student Passport / Aadhaar / PAN uploaded).
const pre = await enroll('Student OCR Pre 050');
await activate(pre); await completeStep(pre, 'DOCUMENT_COLLECTION');
const preRu = await enroll('Student OCR Russia Pre 050', 'CSMU');
await activate(preRu); await completeStep(preRu, 'DOCUMENT_COLLECTION');
ok('050 fixture: Document Collection complete before the migration', (await stepOf(pre,'DOCUMENT_COLLECTION')).status==='completed'
  && (await stepOf(preRu,'DOCUMENT_COLLECTION')).status==='completed');
const state050 = async () => JSON.stringify({
  items:(await db.query('select id,status,is_optional,is_archived,updated_at,title,sort_order,special_kind from student_dms_items order by id')).rows,
  files:(await db.query('select id,dms_item_id,is_current,version_number from student_dms_files order by id')).rows,
  steps:(await db.query('select * from student_dms_steps order by student_id, display_number')).rows,
  timeline:(await db.query('select * from student_timeline_steps order by id')).rows,
  tlEvents:(await db.query('select * from student_timeline_events order by id')).rows,
  tlRem:(await db.query('select * from student_timeline_reminders order by id')).rows,
  visa:(await db.query('select * from v_student_visa_requirements order by student_id, readiness_order')).rows,
  students:(await db.query('select * from students order by id')).rows,
  profiles:(await db.query('select * from student_name_diversion_profiles order by id')).rows,
  affidavits:(await db.query('select * from student_generated_affidavits order by id')).rows,
  extractions:(await db.query('select * from student_parent_doc_extractions order by id')).rows });
const before050 = await state050();
const visaBefore = [await visaCount(pre), await visaCount(preRu)];

await db.exec(sql050);
console.log('applied 050');
const tags050 = async () => JSON.stringify((await db.query('select id,parent_identity_role,parent_identity_doc from student_dms_items where parent_identity_role is not null order by id')).rows);
const firstTags = await tags050();
await db.exec(sql050);
ok('050 is idempotent (second run changes no tag)', firstTags === await tags050());
ok('050: zero existing CRM state touched — item statuses / is_optional / updated_at, files, steps, 048 timeline, 047 visa readiness, students, saved details, affidavits, extractions',
  before050 === await state050());
ok('050: visa readiness counters unchanged (Georgia 9, Russia 3)', JSON.stringify(visaBefore)==='[9,3]' && (await visaCount(pre))===9 && (await visaCount(preRu))===3);
ok('050: no extraction is invented for Student files uploaded before 050', (await db.query("select count(*)::int n from student_parent_doc_extractions where person_role='student'")).rows[0].n===0);

// ---- Slots: the three EXISTING Student documents, tagged in every layout; nothing duplicated, the passport stays required.
const tpl = (await db.query(`select t.layout, t.code, t.title, t.is_optional, t.parent_identity_doc doc,
  (select p.code from dms_item_templates p where p.id=t.parent_template_id) parent from dms_item_templates t where t.parent_identity_role='student' order by t.layout, t.sort_order`)).rows;
for (const layout of ['georgia_v2','russia_v1']) {
  const rows = tpl.filter(r => r.layout===layout);
  ok(`050: ${layout} tags exactly STUDENT_PASSPORT / AADHAAR_CARD / PAN_CARD under DOCUMENT_COLLECTION (required, unchanged)`, rows.length===3
    && rows.every(r => STUDENT_CODES[r.code]==='student/'+r.doc && r.parent==='DOCUMENT_COLLECTION' && r.is_optional===false));
  ok(`050: ${layout} gained no template item`, (await db.query("select count(*)::int n from dms_item_templates where layout=$1 and code in ('STUDENT_PASSPORT','AADHAAR_CARD','PAN_CARD')",[layout])).rows[0].n===3);
}
ok('050: legacy templates are tagged by their frozen titles', JSON.stringify(tpl.filter(r => r.layout==='legacy').map(r => r.title+'='+r.doc).sort())
  === JSON.stringify(['Aadhaar Card=aadhaar','PAN Card=pan','Student Passport=passport']));
for (const sid of [pre, preRu]) {
  const tagged = (await db.query(`select t.code, i.parent_identity_role||'/'||i.parent_identity_doc tag, i.is_optional from student_dms_items i
    join dms_item_templates t on t.id=i.template_item_id where i.student_id=$1 and i.parent_identity_role='student'`,[sid])).rows;
  ok('050: existing student items tagged in place (3)', tagged.length===3 && tagged.every(r => STUDENT_CODES[r.code]===r.tag && !r.is_optional));
  ok('050: parent tags unchanged (6)', (await db.query("select count(*)::int n from student_dms_items where student_id=$1 and parent_identity_role in ('mother','father')",[sid])).rows[0].n===6);
}
try { await db.query("update student_dms_items set is_optional=false where student_id=$1 and parent_identity_role='mother' and parent_identity_doc='passport'",[pre]); ok('050: parent passports stay optional', false); }
catch (e) { ok('050: parent passports stay optional', /parent_passport_optional/.test(e.message)); }
try { await db.query("update student_dms_items set parent_identity_role='guardian' where student_id=$1 and parent_identity_role='student'",[pre]); ok('050: role check', false); }
catch (e) { ok('050: only student / mother / father are identity roles', /parent_identity_check/.test(e.message)); }

// ---- Files uploaded before 050: "Read details" starts a read of the existing file (no re-upload).
const prePass = await fileOf(pre,'STUDENT_PASSPORT');
const read0 = await begin(pre, prePass, 'student', 'passport');
ok('050: a Student Passport uploaded before 050 can be read in one call', read0.status==='pending' && read0.person_role==='student' && read0.is_latest);
await expectErr('050: begin refuses the wrong person for a Student file', 'exec', 'select begin_parent_doc_extraction($1,$2,$3,$4)',[pre,prePass,'father','passport'], 'PARENT_DOC_MISMATCH');
await expectErr('050: begin refuses an unknown role', 'exec', 'select begin_parent_doc_extraction($1,$2,$3,$4)',[pre,prePass,'guardian','passport'], 'VALIDATION_FAILED');

// ---- New students: provisioning snapshots nine tags; Student uploads stage student extractions; nothing blocks Stage 1 / 048.
const g = await enroll('Student OCR 050');
await activate(g);
ok('050: a new student gets 9 tagged items (3 student + 6 parent)', (await db.query(`select count(*) filter (where parent_identity_role='student')::int s,
  count(*)::int n from student_dms_items where student_id=$1 and parent_identity_role is not null`,[g])).rows[0].n===9);
await completeStep(g, 'DOCUMENT_COLLECTION');
ok('050: Document Collection completes exactly as before', (await stepOf(g,'DOCUMENT_COLLECTION')).status==='completed');
ok('050: the 048 Document Collection deadline completes',
  (await as('exec',"select status from v_student_timeline_steps where student_id=$1 and rule_code='DOCUMENT_COLLECTION'",[g]))[0].status.startsWith('completed'));
const sPass = await fileOf(g,'STUDENT_PASSPORT'), sAad = await fileOf(g,'AADHAAR_CARD'), sPan = await fileOf(g,'PAN_CARD');
const staged = (await db.query("select document_type, status from student_parent_doc_extractions where student_id=$1 and person_role='student' order by 1",[g])).rows;
ok('050: each Student upload stages one pending extraction', staged.map(r => r.document_type).join()==='aadhaar,pan,passport' && staged.every(r => r.status==='pending'));

// ---- Reads: front + back page, barcode-only last page, Aadhaar, PAN; strict per-person keys.
const SP = { passport_holder_name:'PRAGS NAIK', passport_number:'z 7654321', nationality:'INDIAN', dob:'2006-04-12',
  passport_issue_date:'2022-01-10', passport_expiry_date:'2032-01-09', passport_authority:'PANAJI',
  passport_address:'H No 12, Altinho, Panaji, Goa', father_name_on_student_passport:'RAMESH NAIK', mother_name_on_student_passport:'SUNITA NAIK' };
const sp = await record((await ext(sPass)).id, 'extracted', SP, high(Object.keys(SP)));
ok('050: Student Passport front + back page → extracted with the parents\' names', sp.status==='extracted' && sp.extracted_fields.passport_number==='Z7654321'
  && sp.extracted_fields.father_name_on_student_passport==='RAMESH NAIK' && sp.extracted_fields.mother_name_on_student_passport==='SUNITA NAIK');
const FRONT = Object.fromEntries(Object.entries(SP).slice(0,7));
const rp = await record(read0.id, 'extracted', { ...FRONT, passport_address:null, father_name_on_student_passport:null, mother_name_on_student_passport:null }, high(Object.keys(FRONT)));
ok('050: barcode-only / single-page scan → back-page fields null and never flagged', rp.status==='extracted' && rp.missing_fields.length===0
  && rp.field_confidence.father_name_on_student_passport==='missing' && rp.extracted_fields.passport_address===null);
const sa = await record((await ext(sAad)).id, 'extracted', { aadhaar_name:'Prags Ramesh Naik', aadhaar_number:'4567 8901 2345' }, high(['aadhaar_name','aadhaar_number']));
ok('050: Student Aadhaar read (digits normalised)', sa.status==='extracted' && sa.extracted_fields.aadhaar_number==='456789012345');
await expectErr('050: a malformed Student PAN is refused', 'exec', 'select record_parent_doc_extraction($1,$2,$3::jsonb,$4::jsonb,null)',
  [(await ext(sPan)).id,'extracted',JSON.stringify({ pan_number:'CDEPN34567' }),'{}'], 'VALIDATION_FAILED');
await expectErr('050: Student-passport parent names are refused on an Aadhaar read', 'exec', 'select record_parent_doc_extraction($1,$2,$3::jsonb,$4::jsonb,null)',
  [(await ext(sPan)).id,'extracted',JSON.stringify({ father_name_on_student_passport:'X' }),'{}'], 'VALIDATION_FAILED');
const fPass = await register(g, await byCode(g,'FATHER_PASSPORT'), 'father-passport');
await expectErr("050: a parent's OWN passport never takes the Student-passport fields", 'exec', 'select record_parent_doc_extraction($1,$2,$3::jsonb,$4::jsonb,null)',
  [(await ext(fPass)).id,'extracted',JSON.stringify({ father_name_on_student_passport:'RAMESH NAIK' }),'{}'], 'VALIDATION_FAILED');
const span = await record((await ext(sPan)).id, 'extracted', { pan_name:'PRAGS R NAIK', pan_number:'cdepn3456m' }, high(['pan_name','pan_number']));
ok('050: Student PAN read', span.status==='extracted' && span.extracted_fields.pan_number==='CDEPN3456M');
ok('050: Student and parent rows stay separate', (await db.query("select count(*)::int n from student_parent_doc_extractions where student_id=$1 and person_role<>'student' and extracted_fields::text like '%PRAGS%'",[g])).rows[0].n===0);

// ---- Verify: field names only in Activity; nothing written to students / saved details / affidavits.
const crmBefore = JSON.stringify({ s:(await db.query('select * from students where id=$1',[g])).rows, p:(await db.query('select * from student_name_diversion_profiles where student_id=$1',[g])).rows,
  a:(await db.query('select * from student_generated_affidavits where student_id=$1',[g])).rows });
const v = await verify(g, sp.id, { ...SP, mother_name_on_student_passport:'SUNITA R NAIK' });
ok('050: verify a Student Passport (back-page correction kept)', v.status==='verified' && v.is_active_verified && v.verified_fields.mother_name_on_student_passport==='SUNITA R NAIK');
ok('050: parent_ocr.corrected names only the corrected field', JSON.stringify((await db.query("select details->'fields' f from activity_logs where action='parent_ocr.corrected' and entity_id=$1",[sp.id])).rows.map(r => r.f))
  ==='[["mother_name_on_student_passport"]]');
ok('050: verification never writes students, Saved Person Details or generated affidavits', crmBefore === JSON.stringify({ s:(await db.query('select * from students where id=$1',[g])).rows,
  p:(await db.query('select * from student_name_diversion_profiles where student_id=$1',[g])).rows, a:(await db.query('select * from student_generated_affidavits where student_id=$1',[g])).rows }));
const logs = (await db.query("select details::text d from activity_logs where action like 'parent_ocr.%' and details->>'person_role'='student'")).rows;
const SECRETS = ['456789012345','4567 8901 2345','CDEPN3456M','cdepn3456m','Z7654321','z 7654321','PRAGS','Prags','RAMESH','SUNITA','Altinho','PANAJI'];
ok('050: Student activity holds field names only — zero raw IDs, names or addresses', logs.length>=5 && logs.every(l => SECRETS.every(s => !l.d.includes(s)) && !/\d{8,}/.test(l.d)));

for (const id of [pre, preRu, g]) await as('exec','select delete_student_permanently($1)',[id]);
ok('050: permanent deletion cascades the Student extractions', (await db.query('select count(*)::int n from student_parent_doc_extractions where student_id=any($1)',[[pre, preRu, g]])).rows[0].n===0);
}

// ---------------------------------------------------------------- 051 Student Marksheet OCR (Class 12th Marksheet → marksheet_name)
{
const sql051 = readSql(laterMigrations.find(name => name.startsWith('051')));
const uniId = async code => (await as('exec','select id from universities where code=$1',[code]))[0].id;
const enroll = async (name, code='SEU') => (await as('exec',
  "insert into students(first_name,university_id,date_of_birth,state) values($1,$2,(current_date - interval '20 years')::date,'Goa') returning id",[name,await uniId(code)]))[0].id;
const activate = sid => as('exec',"select record_admission_payment($1,'full',0,(select amount from student_fees where student_id=$1 and code='ADMISSION_FEE' and retired_at is null),now()-interval '3 hours','upi')",[sid]);
const byCode = async (sid, code) => (await db.query('select i.* from student_dms_items i join dms_item_templates t on t.id=i.template_item_id where i.student_id=$1 and t.code=$2 and not i.is_archived',[sid,code])).rows[0];
const register = async (sid, item, name, replace=null) => {
  const path = `dms/${sid}/stage-${item.stage_number}/${item.tab_category}/${item.id}/${crypto.randomUUID()}-${name}.pdf`;
  await as('exec',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[path]);
  return (await as('exec',"select register_dms_file($1,$2,$3,'application/pdf',321,$4) id",[item.id, path, name+'.pdf', replace]))[0].id;
};
const completeStep = async (sid, code) => {
  const root = await byCode(sid, code);
  const docs = (await db.query("select * from student_dms_items where parent_item_id=$1 and not is_archived and not is_optional and not is_folder and status not in ('completed','not_applicable') order by sort_order",[root.id])).rows;
  for (const it of docs) await register(sid, it, code.toLowerCase()+'-'+it.sort_order);
};
const stepOf = async (sid, code) => (await as('exec','select * from student_dms_steps where student_id=$1 and step_code=$2',[sid,code]))[0];
const fileOf = async (sid, code) => (await db.query('select id from student_dms_files where dms_item_id=$1 and is_current',[(await byCode(sid,code)).id])).rows[0].id;
const ext = async fileId => (await db.query('select * from student_parent_doc_extractions where dms_file_id=$1',[fileId])).rows[0];
const record = (id, outcome, fields={}, confidence={}, error=null) =>
  as('exec','select record_parent_doc_extraction($1,$2,$3::jsonb,$4::jsonb,$5) r',[id,outcome,JSON.stringify(fields),JSON.stringify(confidence),error]).then(r => r[0].r);
const verify = (sid, id, fields) => as('exec','select verify_parent_doc_extraction($1,$2,$3::jsonb) r',[sid,id,JSON.stringify(fields)]).then(r => r[0].r);
const begin = (sid, file, role, doc) => as('exec','select begin_parent_doc_extraction($1,$2,$3,$4) r',[sid,file,role,doc]).then(r => r[0].r);
const visaCount = async sid => (await as('exec','select count(*)::int n from v_student_visa_requirements where student_id=$1',[sid]))[0].n;

// ---- Before 051: Georgia + Russia students with a complete Document Collection (Class 12th Marksheet uploaded).
const pre = await enroll('Marksheet OCR Pre 051');
await activate(pre); await completeStep(pre, 'DOCUMENT_COLLECTION');
const preRu = await enroll('Marksheet OCR Russia Pre 051', 'CSMU');
await activate(preRu); await completeStep(preRu, 'DOCUMENT_COLLECTION');
ok('051 fixture: Document Collection complete before the migration', (await stepOf(pre,'DOCUMENT_COLLECTION')).status==='completed'
  && (await stepOf(preRu,'DOCUMENT_COLLECTION')).status==='completed');
const state051 = async () => JSON.stringify({
  items:(await db.query('select id,status,is_optional,is_archived,updated_at,title,sort_order,special_kind,apostille_status from student_dms_items order by id')).rows,
  files:(await db.query('select id,dms_item_id,is_current,version_number from student_dms_files order by id')).rows,
  steps:(await db.query('select * from student_dms_steps order by student_id, display_number')).rows,
  timeline:(await db.query('select * from student_timeline_steps order by id')).rows,
  tlEvents:(await db.query('select * from student_timeline_events order by id')).rows,
  tlRem:(await db.query('select * from student_timeline_reminders order by id')).rows,
  visa:(await db.query('select * from v_student_visa_requirements order by student_id, readiness_order')).rows,
  students:(await db.query('select * from students order by id')).rows,
  profiles:(await db.query('select * from student_name_diversion_profiles order by id')).rows,
  affidavits:(await db.query('select * from student_generated_affidavits order by id')).rows,
  extractions:(await db.query('select * from student_parent_doc_extractions order by id')).rows });
const before051 = await state051();
const visaBefore = [await visaCount(pre), await visaCount(preRu)];
const tplCount = async () => (await db.query("select layout, count(*)::int n from dms_item_templates where code in ('CLASS_10_MARKSHEET','CLASS_12_MARKSHEET','CLASS_12_LEAVING_CERTIFICATE') group by 1 order by 1")).rows;
const tplBefore = JSON.stringify(await tplCount());

await db.exec(sql051);
console.log('applied 051');
const tags051 = async () => JSON.stringify((await db.query('select id,parent_identity_role,parent_identity_doc from student_dms_items where parent_identity_role is not null order by id')).rows);
const firstTags = await tags051();
await db.exec(sql051);
ok('051 is idempotent (second run changes no tag)', firstTags === await tags051());
ok('051: zero existing CRM state touched — item statuses / is_optional / updated_at, files, steps, 048 timeline, 047 visa readiness, students, saved details, affidavits, extractions',
  before051 === await state051());
ok('051: visa readiness counters unchanged (Georgia 9, Russia 3)', JSON.stringify(visaBefore)==='[9,3]' && (await visaCount(pre))===9 && (await visaCount(preRu))===3);
ok('051: no extraction is invented for marksheets uploaded before 051', (await db.query("select count(*)::int n from student_parent_doc_extractions where document_type='marksheet'")).rows[0].n===0);
ok('051: no checklist template added or duplicated', tplBefore === JSON.stringify(await tplCount()));

// ---- Slot: the EXISTING Class 12th Marksheet only (never Class 10th, never the Leaving Certificate), required as before.
const tpl = (await db.query(`select t.layout, t.code, t.title, t.is_optional, t.special_kind,
  (select p.code from dms_item_templates p where p.id=t.parent_template_id) parent from dms_item_templates t where t.parent_identity_doc='marksheet' order by t.layout`)).rows;
for (const layout of ['georgia_v2','russia_v1']) {
  const rows = tpl.filter(r => r.layout===layout);
  ok(`051: ${layout} tags exactly CLASS_12_MARKSHEET under DOCUMENT_COLLECTION (required, unchanged)`, rows.length===1 && rows[0].code==='CLASS_12_MARKSHEET'
    && rows[0].parent==='DOCUMENT_COLLECTION' && rows[0].is_optional===false && rows[0].special_kind==='marksheet');
}
ok('051: legacy is tagged by its frozen title', JSON.stringify(tpl.filter(r => r.layout==='legacy').map(r => r.title))==='["Class 12th Marksheet"]');
ok('051: Class 10th Marksheet and the Leaving Certificate stay untagged', (await db.query(
  "select count(*)::int n from dms_item_templates where code in ('CLASS_10_MARKSHEET','CLASS_12_LEAVING_CERTIFICATE') and parent_identity_doc is not null")).rows[0].n===0);
for (const sid of [pre, preRu]) {
  const tagged = (await db.query(`select t.code, i.parent_identity_role role, i.is_optional, i.status from student_dms_items i
    join dms_item_templates t on t.id=i.template_item_id where i.student_id=$1 and i.parent_identity_doc='marksheet'`,[sid])).rows;
  ok('051: the existing Class 12th Marksheet item is tagged in place (student, required, still completed)', tagged.length===1
    && tagged[0].code==='CLASS_12_MARKSHEET' && tagged[0].role==='student' && !tagged[0].is_optional && tagged[0].status==='completed');
  ok('051: the 050 Student + 049 parent tags are unchanged (3 + 6)', (await db.query(`select count(*) filter (where parent_identity_role='student' and parent_identity_doc<>'marksheet')::int s,
    count(*) filter (where parent_identity_role<>'student')::int p from student_dms_items where student_id=$1`,[sid])).rows.every(r => r.s===3 && r.p===6));
}

// ---- A marksheet is the Student's only: parents never accept it (items, templates, extractions, RPC).
try { await db.query("update student_dms_items set parent_identity_role='mother' where student_id=$1 and parent_identity_doc='marksheet'",[pre]); ok('051: parent marksheet item', false); }
catch (e) { ok('051: a Mother / Father marksheet item is refused (check)', /parent_identity_check/.test(e.message)); }
try { await db.query("update dms_item_templates set parent_identity_role='father' where parent_identity_doc='marksheet' and layout='georgia_v2'"); ok('051: parent marksheet template', false); }
catch (e) { ok('051: a Mother / Father marksheet template is refused (check)', /parent_identity_check/.test(e.message)); }
const preMark = await fileOf(pre,'CLASS_12_MARKSHEET');
try { await db.query("insert into student_parent_doc_extractions(student_id,person_role,document_type,dms_file_id) values($1,'father','marksheet',$2)",[pre,preMark]); ok('051: parent marksheet extraction', false); }
catch (e) { ok('051: a Mother / Father marksheet extraction is refused (check)', /doc_check/.test(e.message)); }
await expectErr('051: begin refuses a parent marksheet', 'exec', 'select begin_parent_doc_extraction($1,$2,$3,$4)',[pre,preMark,'father','marksheet'], 'VALIDATION_FAILED');
await expectErr('051: begin refuses a marksheet file read as a passport', 'exec', 'select begin_parent_doc_extraction($1,$2,$3,$4)',[pre,preMark,'student','passport'], 'PARENT_DOC_MISMATCH');
ok('051: key sets — Student marksheet = {marksheet_name}; a parent marksheet has none',
  JSON.stringify((await db.query("select fn_identity_ocr_keys('student','marksheet') a, fn_identity_ocr_keys('student','marksheet',true) e, fn_identity_ocr_keys('mother','marksheet') m")).rows[0])
  === '{"a":["marksheet_name"],"e":["marksheet_name"],"m":null}');

// ---- Files uploaded before 051: "Read details" reads the existing file (no re-upload).
const read0 = await begin(pre, preMark, 'student', 'marksheet');
ok('051: a marksheet uploaded before 051 can be read in one call', read0.status==='pending' && read0.person_role==='student' && read0.document_type==='marksheet' && read0.is_latest);

// ---- New students: provisioning snapshots ten tags; the marksheet upload stages a read; nothing blocks Stage 1 / 048.
const g = await enroll('Marksheet OCR 051');
await activate(g);
ok('051: a new student gets 10 tagged items (4 student incl. the marksheet + 6 parent)', (await db.query(`select count(*) filter (where parent_identity_role='student')::int s,
  count(*)::int n from student_dms_items where student_id=$1 and parent_identity_role is not null`,[g])).rows.every(r => r.s===4 && r.n===10));
await completeStep(g, 'DOCUMENT_COLLECTION');
ok('051: Document Collection completes exactly as before', (await stepOf(g,'DOCUMENT_COLLECTION')).status==='completed');
ok('051: the 048 Document Collection deadline completes',
  (await as('exec',"select status from v_student_timeline_steps where student_id=$1 and rule_code='DOCUMENT_COLLECTION'",[g]))[0].status.startsWith('completed'));
ok('051: visa readiness count unchanged for a new Georgia student (9)', (await visaCount(g))===9);
const mark1 = await fileOf(g,'CLASS_12_MARKSHEET');
const m1 = await ext(mark1);
ok('051: the marksheet upload stages one pending Student marksheet extraction', m1?.status==='pending' && m1.person_role==='student' && m1.document_type==='marksheet');
ok('051: the Class 10th Marksheet upload stages nothing', !(await ext(await fileOf(g,'CLASS_10_MARKSHEET'))));

// ---- Reads: exact spelling kept (only whitespace collapsed); unknown keys refused; medium → review; low → dropped.
await expectErr('051: an Aadhaar field on a marksheet read is refused', 'exec', 'select record_parent_doc_extraction($1,$2,$3::jsonb,$4::jsonb,null)',
  [m1.id,'extracted',JSON.stringify({ aadhaar_name:'PRAGS NAIK' }),'{}'], 'VALIDATION_FAILED');
await expectErr('051: a parent name key on a marksheet read is refused', 'exec', 'select record_parent_doc_extraction($1,$2,$3::jsonb,$4::jsonb,null)',
  [m1.id,'extracted',JSON.stringify({ father_name_on_student_passport:'RAMESH NAIK' }),'{}'], 'VALIDATION_FAILED');
const r1 = await record(m1.id, 'extracted', { marksheet_name:'NAIK  PRAGS R.' }, { marksheet_name:'high' });
ok('051: marksheet read → extracted, spelling / initials kept (whitespace collapsed)', r1.status==='extracted' && r1.extracted_fields.marksheet_name==='NAIK PRAGS R.'
  && JSON.stringify(Object.keys(r1.extracted_fields))==='["marksheet_name"]');

// ---- Verify; activity holds field names only; nothing written to students / saved details / affidavits.
const crmBefore = JSON.stringify({ s:(await db.query('select * from students where id=$1',[g])).rows, p:(await db.query('select * from student_name_diversion_profiles where student_id=$1',[g])).rows,
  a:(await db.query('select * from student_generated_affidavits where student_id=$1',[g])).rows });
const v1 = await verify(g, r1.id, { marksheet_name:'NAIK PRAGS R.' });
ok('051: verify the marksheet', v1.status==='verified' && v1.is_active_verified && v1.verified_fields.marksheet_name==='NAIK PRAGS R.');
ok('051: verification never writes students, Saved Person Details or generated affidavits', crmBefore === JSON.stringify({ s:(await db.query('select * from students where id=$1',[g])).rows,
  p:(await db.query('select * from student_name_diversion_profiles where student_id=$1',[g])).rows, a:(await db.query('select * from student_generated_affidavits where student_id=$1',[g])).rows }));

// ---- Replacement: a new upload is read as needs_review; the verified name stays in force until staff approve.
const mark2 = await register(g, await byCode(g,'CLASS_12_MARKSHEET'), 'marksheet-v2', mark1);
const m2 = await ext(mark2);
ok('051: a replacement marksheet stages a new latest read; the verified row stays active', m2.status==='pending' && m2.is_latest
  && (await ext(mark1)).is_active_verified && !(await ext(mark1)).is_latest);
const r2 = await record(m2.id, 'extracted', { marksheet_name:'PRAGS RAMESH NAIK' }, { marksheet_name:'high' });
ok('051: a clean read of a replaced verified marksheet still needs review', r2.status==='needs_review');
ok('051: the previously verified marksheet name stays in force until approved', (await db.query(
  "select verified_fields->>'marksheet_name' n from student_parent_doc_extractions where student_id=$1 and document_type='marksheet' and is_active_verified",[g])).rows.map(r => r.n).join()==='NAIK PRAGS R.');
await expectErr('051: the superseded marksheet read cannot be verified', 'exec', 'select verify_parent_doc_extraction($1,$2,$3::jsonb)',[g,r1.id,JSON.stringify({ marksheet_name:'X Y' })], 'STALE_VERSION');
const v2 = await verify(g, r2.id, { marksheet_name:'PRAGS R NAIK' });
ok('051: approving the replacement retires the earlier verified name', v2.is_active_verified && !(await ext(mark1)).is_active_verified
  && (await db.query("select count(*)::int n from student_parent_doc_extractions where student_id=$1 and document_type='marksheet' and is_active_verified",[g])).rows[0].n===1);
ok('051: parent_ocr.corrected names only marksheet_name', JSON.stringify((await db.query("select details->'fields' f from activity_logs where action='parent_ocr.corrected' and entity_id=$1",[r2.id])).rows.map(r => r.f))
  ==='[["marksheet_name"]]');
const v2log = (await db.query("select details from activity_logs where action='parent_ocr.verified' and entity_id=$1",[r2.id])).rows[0].details;
ok('051: parent_ocr.verified records the replacement', v2log.replaced_verified===true && v2log.document_type==='marksheet' && v2log.person_role==='student');

// ---- Low confidence → dropped, failed read stores no value.
const r0 = await record(read0.id, 'extracted', { marksheet_name:'PRAGS NAIK' }, { marksheet_name:'low' });
ok('051: a low-confidence marksheet name is never passed through', r0.status==='needs_review' && r0.extracted_fields.marksheet_name===null
  && JSON.stringify(r0.low_confidence_fields)==='["marksheet_name"]');
const mark3 = await register(preRu, await byCode(preRu,'CLASS_12_MARKSHEET'), 'marksheet-ru-v2', await fileOf(preRu,'CLASS_12_MARKSHEET'));
const r3 = await record((await ext(mark3)).id, 'failed', {}, {}, 'OCR_UNREADABLE');
ok('051: a failed marksheet read keeps no value and flags the name as missing', r3.status==='failed' && r3.extracted_fields.marksheet_name===null
  && JSON.stringify(r3.missing_fields)==='["marksheet_name"]');

const logs = (await db.query("select details::text d from activity_logs where action like 'parent_ocr.%' and details->>'document_type'='marksheet'")).rows;
const SECRETS = ['PRAGS','Prags','NAIK','RAMESH'];
ok('051: marksheet activity holds field names only — zero names', logs.length>=6 && logs.every(l => SECRETS.every(s => !l.d.includes(s))));

for (const id of [pre, preRu, g]) await as('exec','select delete_student_permanently($1)',[id]);
ok('051: permanent deletion cascades the marksheet extractions', (await db.query('select count(*)::int n from student_parent_doc_extractions where student_id=any($1)',[[pre, preRu, g]])).rows[0].n===0);
}

// ---------------------------------------------------------------- 052 Owner-based user management · Deleted Students Log · login rate limiting
{
const sql052 = readSql(laterMigrations.find(name => name.startsWith('052')));
const OWNER_EMAIL = 'jadengomindes@gmail.com';
Object.assign(U, { owner:'00000000-0000-0000-0000-000000000521', std:'00000000-0000-0000-0000-000000000522',
  std2:'00000000-0000-0000-0000-000000000523', orphan:'00000000-0000-0000-0000-000000000524' });
// The Owner already exists in auth.users (mixed case) BEFORE 052; one auth user has lost its profile row.
await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,'JadenGoMindes@Gmail.com',$2)",[U.owner,{ full_name:'Jaden Owner' }]);
await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,'std@travco.test',$2)",[U.std,{ full_name:'Sana Standard' }]);
await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,'orphan@travco.test',$2)",[U.orphan,{ full_name:'Orphan User' }]);
await db.query('delete from profiles where id=$1',[U.orphan]);
await db.query("update profiles set is_active=false where id=$1",[U.exec2]);
const profilesBefore = (await db.query('select count(*)::int n from profiles')).rows[0].n;

await db.exec(sql052);
console.log('applied 052');
const state052 = async () => JSON.stringify({
  p:(await db.query('select id,email,full_name,crm_role,status,is_active,removed_at from profiles order by id')).rows,
  f:(await db.query(`select p.proname, md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname in ('is_staff','fn_is_active_crm_user','fn_is_crm_owner','delete_student_permanently','fn_profiles_guard','fn_check_and_record_login_attempt') order by 1`)).rows });
const s052 = await state052();
await db.exec(sql052);
ok('052 is idempotent on re-run', s052 === await state052());

const prof = async id => (await db.query('select * from profiles where id=$1',[id])).rows[0];
ok('052: backfill gives a missing auth user a profile', (await db.query('select count(*)::int n from profiles')).rows[0].n === profilesBefore + 1
  && (await prof(U.orphan))?.crm_role === 'standard');
const owners = (await db.query("select id, email from profiles where crm_role='owner'")).rows;
ok('052: exactly one Owner until 056 — the pinned address (case-insensitive)', owners.length===1 && owners[0].id===U.owner && owners[0].email.toLowerCase()===OWNER_EMAIL);
ok('052: every other existing user is standard / active', (await db.query("select count(*)::int n from profiles where id<>$1 and (crm_role<>'standard' or status<>'active' or not is_active)",[U.owner])).rows[0].n===0);

// ---- Owner guarantees hold even for the database superuser running normal statements.
const superErr = async (label, sql, params=[], hint='OWNER_PROTECTED') => {
  try { await db.query(sql, params); ok(label+' (no error)', false); }
  catch (e) { const good = e.hint===hint || (e.message||'').includes(hint); console.log(good?'ok  ':'FAIL', label, '->', e.hint??'', e.message); if (!good) process.exitCode = 1; } };
await superErr('052: a Standard User cannot be promoted to Owner', "update profiles set crm_role='owner' where id=$1",[U.std]);
await db.query("insert into auth.users(id,email) values($1,'std2@travco.test')",[U.std2]);
ok('052: an account created after 052 starts without access', (await prof(U.std2)).status==='removed' && (await prof(U.std2)).removed_by===null);
await superErr('052: an Owner with another address cannot be inserted', "insert into profiles(id,email,crm_role) values(gen_random_uuid(),'second@travco.test','owner')");
await superErr('052: the Owner cannot be demoted', "update profiles set crm_role='standard' where id=$1",[U.owner]);
await superErr('052: the Owner cannot be removed', "update profiles set status='removed' where id=$1",[U.owner]);
await superErr('052: the Owner email cannot change', "update profiles set email='someone@travco.test' where id=$1",[U.owner]);
await superErr('052: the Owner cannot be deleted', 'delete from profiles where id=$1',[U.owner]);
await superErr('052: the Owner cannot be deleted through auth.users either', 'delete from auth.users where id=$1',[U.owner]);
await superErr('052: the Owner address cannot be moved onto another account', 'update profiles set email=$2 where id=$1',[U.std, OWNER_EMAIL.toUpperCase()]);
// Layer 2: even with triggers bypassed, the CHECK constraint and the single-owner index refuse.
await db.exec('set session_replication_role = replica');
try {
  await superErr('052: CHECK refuses an owner with any other email (trigger bypassed)', "update profiles set crm_role='owner' where id=$1",[U.std], 'profiles_owner_email_check');
  await superErr('052: CHECK refuses a removed owner (trigger bypassed)', "update profiles set status='removed', removed_at=now(), is_active=false where id=$1",[U.owner], 'profiles_owner_active_check');
} finally { await db.exec('set session_replication_role = origin'); }
ok('052: the single-owner partial unique index exists (replaced by 056)', (await db.query("select indexdef from pg_indexes where indexname='profiles_single_owner_key'")).rows[0]?.indexdef.includes("WHERE (crm_role = 'owner'"));
await expectErr('052: a client cannot write its own role', 'std', "update profiles set crm_role='owner' where id=$1",[U.std],'permission denied');
await expectErr('052: a client cannot write its own status', 'std', "update profiles set status='active' where id=$1",[U.std],'permission denied');
ok('052: owner / active helpers', (await as('owner','select fn_is_crm_owner() o, fn_is_active_crm_user() a'))[0].o===true
  && (await as('std','select fn_is_crm_owner() o, fn_is_active_crm_user() a'))[0].o===false && (await as('std','select fn_is_active_crm_user() a'))[0].a===true
  && (await as('anon','select fn_is_active_crm_user() a').then(()=>false).catch(()=>true)));
ok('052: get_my_crm_status reports the caller only', (await as('std','select get_my_crm_status() s'))[0].s.role==='standard'
  && (await as('owner','select get_my_crm_status() s'))[0].s.role==='owner');

// ---- Standard Users keep full operational access (no approval queue).
const uni052 = (await as('std',"select id from universities where code='SEU'"))[0].id;
const enroll052 = async (who, name) => (await as(who,"insert into students(first_name,last_name,university_id,date_of_birth,state) values($1,'Log',$2,(current_date - interval '20 years')::date,'Goa') returning id, student_code",[name, uni052]))[0];
const st052 = await enroll052('std','Kept');
await as('std',"update students set phone='9999999999' where id=$1",[st052.id]);
await as('std',"select record_admission_payment($1,'full',0,(select amount from student_fees where student_id=$1 and code='ADMISSION_FEE' and retired_at is null),now()-interval '3 hours','upi')",[st052.id]);
ok('052: a Standard User reads / edits students, logs payments and reads documents', (await as('std','select phone, gate0_cleared_at from students where id=$1',[st052.id]))[0].gate0_cleared_at!==null
  && (await as('std','select count(*)::int n from payment_transactions where student_id=$1',[st052.id]))[0].n>=1
  && (await as('std','select get_student_dms($1) d',[st052.id]))[0].d!==null);

// ---- Deleting a student writes one immutable Deleted Students Log row from server-side identity.
const victim = await enroll052('std','Removed Student');
const meta = (await db.query('select c.name cn, c.code cc, u.name un, u.code uc from universities u join countries c on c.id=u.country_id where u.id=$1',[uni052])).rows[0];
const t0 = (await db.query('select now() t')).rows[0].t;
await as('std','select delete_student_permanently($1)',[victim.id]);
const logRow = (await db.query('select * from deleted_students_log where student_id_snapshot=$1',[victim.id])).rows;
ok('052: deletion writes exactly one log row with the student snapshot', logRow.length===1 && logRow[0].student_name==='Removed Student Log' && logRow[0].trv_id===victim.student_code
  && logRow[0].country_name===meta.cn && logRow[0].country_code===meta.cc && logRow[0].university_name===meta.un && logRow[0].university_code===meta.uc);
ok('052: the deleting user comes from auth.uid() (profile name + email), timestamp from the server', logRow[0].deleted_by_user_id===U.std
  && logRow[0].deleted_by_name==='Sana Standard' && logRow[0].deleted_by_email==='std@travco.test' && new Date(logRow[0].deleted_at) >= new Date(t0));
ok('052: the log row survives the student row', (await db.query('select count(*)::int n from students where id=$1',[victim.id])).rows[0].n===0);
ok('052: delete_student_permanently takes no identity parameters', (await db.query("select pg_get_function_arguments(p.oid) a from pg_proc p where p.proname='delete_student_permanently'")).rows.map(r=>r.a).join()==='p_student_id uuid');
ok('052: deleted_students_log has no foreign keys (no cascades)', (await db.query("select count(*)::int n from pg_constraint where conrelid='public.deleted_students_log'::regclass and contype='f'")).rows[0].n===0);

const missing = crypto.randomUUID();
await expectErr('052: a failed delete writes no log row', 'std','select delete_student_permanently($1)',[missing],'NOT_FOUND');
ok('052: … and leaves the log unchanged', (await db.query('select count(*)::int n from deleted_students_log where student_id_snapshot=$1',[missing])).rows[0].n===0);

ok('052: a Standard User sees zero log rows', (await as('std','select count(*)::int n from deleted_students_log'))[0].n===0);
await expectErr('052: a Standard User cannot update the log', 'std',"update deleted_students_log set student_name='x'",[],'permission denied');
await expectErr('052: a Standard User cannot delete the log', 'std','delete from deleted_students_log',[],'permission denied');
await expectErr('052: a Standard User cannot insert into the log', 'std',"insert into deleted_students_log(student_id_snapshot,student_name,deleted_by_name,deleted_by_email) values(gen_random_uuid(),'Fake','x','x@x')",[],'permission denied');
await expectErr('052: anon cannot read the log', 'anon','select * from deleted_students_log',[],'permission denied');
ok('052: the Owner sees every deletion', (await as('owner','select count(*)::int n from deleted_students_log'))[0].n===(await db.query('select count(*)::int n from deleted_students_log')).rows[0].n
  && (await as('owner','select count(*)::int n from deleted_students_log where student_id_snapshot=$1',[victim.id]))[0].n===1);
await expectErr('052: even the Owner cannot edit the log', 'owner',"update deleted_students_log set student_name='x'",[],'permission denied');
await superErr('052: the log is immutable for every role (UPDATE)', "update deleted_students_log set student_name='x'",[],'LOG_IMMUTABLE');
await superErr('052: the log is immutable for every role (DELETE)', 'delete from deleted_students_log',[],'LOG_IMMUTABLE');
await superErr('052: the log is immutable for every role (TRUNCATE)', 'truncate deleted_students_log',[],'LOG_IMMUTABLE');

// ---- Owner-only user management RPCs.
await expectErr('052: a Standard User cannot list users', 'std','select crm_list_users()',[],'FORBIDDEN');
await expectErr('052: a Standard User cannot remove users', 'std','select crm_remove_user($1)',[U.std2],'FORBIDDEN');
await expectErr('052: a Standard User cannot register users', 'std',"select crm_register_user($1,'X')",[U.std2],'FORBIDDEN');
await expectErr('052: the Owner cannot remove the Owner', 'owner','select crm_remove_user($1)',[U.owner],'OWNER_PROTECTED');
await expectErr('052: the Owner cannot re-register the Owner', 'owner',"select crm_register_user($1,'X')",[U.owner],'OWNER_PROTECTED');
const reg = (await as('owner',"select crm_register_user($1,' Nia New ') r",[U.std2]))[0].r;
ok('052: register = standard / active, created_by = Owner', reg.role==='standard' && reg.status==='active' && !reg.reactivated && reg.full_name==='Nia New' && (await prof(U.std2)).created_by===U.owner);
const list = (await as('owner','select crm_list_users() l'))[0].l;
ok('052: the user list puts the Owner first and holds no secrets', list[0].id===U.owner && list.every(u => Object.keys(u).sort().join()==='created_at,created_by,email,full_name,id,removed_at,removed_by,role,status'));

// ---- Removing a Standard User blocks them at once and preserves everything they did.
const kept = (await db.query('select created_by from students where id=$1',[st052.id])).rows[0].created_by;
const actsBefore = (await db.query('select count(*)::int n from activity_logs where actor_id=$1',[U.std])).rows[0].n;
const rm = (await as('owner','select crm_remove_user($1) r',[U.std]))[0].r;
ok('052: removal marks the user removed with a stamp', rm.status==='removed' && !rm.already_removed && (await prof(U.std)).removed_by===U.owner && (await prof(U.std)).is_active===false);
ok('052: removing twice is a no-op', (await as('owner','select crm_remove_user($1) r',[U.std]))[0].r.already_removed===true);
ok('052: the removed user is no longer active (stale JWT)', (await as('std','select fn_is_active_crm_user() a, is_staff() s'))[0].a===false);
ok('052: RLS hides every student from a removed user', (await as('std','select count(*)::int n from students'))[0].n===0);
await expectErr('052: a removed user cannot create students (staff trigger, then RLS)', 'std',"insert into students(first_name,university_id) values('Nope',$1)",[uni052],'FORBIDDEN');
await expectErr('052: a removed user cannot delete students', 'std','select delete_student_permanently($1)',[st052.id],'ACCOUNT_REMOVED');
await expectErr('052: the PostgREST pre-request hook refuses a removed user', 'std','select fn_crm_pre_request()',[],'ACCOUNT_REMOVED');
ok('052: the pre-request hook lets active users and anon through', await as('owner','select fn_crm_pre_request()').then(()=>true) && await as('anon','select fn_crm_pre_request()').then(()=>true));
ok('052: a removed user can still read their own status (for a clean sign-out)', (await as('std','select get_my_crm_status() s'))[0].s.status==='removed');
ok('052: removal preserves students, attribution, activity and the deletion log', kept===U.std
  && (await db.query('select created_by from students where id=$1',[st052.id])).rows[0].created_by===U.std
  && (await db.query('select count(*)::int n from activity_logs where actor_id=$1',[U.std])).rows[0].n===actsBefore+0
  && (await db.query('select count(*)::int n from deleted_students_log where deleted_by_user_id=$1',[U.std])).rows[0].n===1
  && (await db.query('select count(*)::int n from payment_transactions where student_id=$1',[st052.id])).rows[0].n>=1);
ok('052: user.created / user.removed are audited by the Owner', (await db.query("select string_agg(action, ',' order by id) a from activity_logs where entity_type='user' and actor_id=$1",[U.owner])).rows[0].a==='user.created,user.removed');
const again = (await as('owner',"select crm_register_user($1,'Sana Standard') r",[U.std]))[0].r;
ok('052: the Owner can re-activate a removed user', again.reactivated===true && again.status==='active' && (await as('std','select fn_is_active_crm_user() a'))[0].a===true);
await as('owner','select crm_remove_user($1)',[U.std]);

// ---- New auth accounts: the Owner address alone becomes owner; everyone else standard.
const late = crypto.randomUUID();
await db.query("insert into auth.users(id,email) values($1,'late@travco.test')",[late]);
ok('052: a new auth account is standard and has NO access until the Owner registers it', (await prof(late)).crm_role==='standard' && (await prof(late)).status==='removed'
  && (await db.query("select count(*)::int n from profiles where id=$1 and is_active",[late])).rows[0].n===0);
Object.assign(U, { late });
ok('052: … RLS returns nothing to it', (await as('late','select count(*)::int n from students'))[0].n===0 && (await as('late','select fn_is_active_crm_user() a'))[0].a===false);
const lateReg = (await as('owner',"select crm_register_user($1,'Late Joiner') r",[late]))[0].r;
ok('052: registering a new account activates it (not a re-activation)', lateReg.status==='active' && lateReg.reactivated===false && (await as('late','select fn_is_active_crm_user() a'))[0].a===true);

// ---- Login rate limiting (service role only).
const { createHash } = await import('node:crypto');
const h = s => createHash('sha256').update(s).digest('hex');
const svc = async (sql, params=[]) => { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub','',false)"); await db.exec('set role service_role');
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); } };
const attempt = (e, ip, outcome) => svc('select fn_check_and_record_login_attempt($1,$2,$3) r',[h(e), h(ip), outcome]).then(r => r[0].r);
await expectErr('052: anon cannot call the login limiter', 'anon','select fn_check_and_record_login_attempt($1,$2,$3)',[h('a'),h('b'),'check'],'permission denied');
await expectErr('052: authenticated users cannot call the login limiter', 'owner','select fn_check_and_record_login_attempt($1,$2,$3)',[h('a'),h('b'),'check'],'permission denied');
await expectErr('052: clients cannot read login attempts', 'owner','select * from auth_login_attempts',[],'permission denied');
try { await svc('select fn_check_and_record_login_attempt($1,$2,$3)',['plain@travco.test', h('ip'), 'check']); ok('052: plaintext email refused', false); }
catch (e) { ok('052: the limiter refuses anything but SHA-256 hex', e.hint==='VALIDATION_FAILED'); }
const results = []; for (let i=0;i<5;i++) results.push(await attempt('victim@travco.test','10.0.0.1','failure'));
ok('052: four failures are allowed, the fifth locks', results.slice(0,4).every(r => r.allowed) && !results[4].allowed && results[4].retry_after_seconds>0 && results[4].retry_after_seconds<=900);
ok('052: the lock holds on check', !(await attempt('victim@travco.test','10.0.0.1','check')).allowed);
ok('052: another IP is not locked out for that email', (await attempt('victim@travco.test','10.0.0.2','check')).allowed);
ok('052: the table holds only hashes', (await db.query("select count(*)::int n from auth_login_attempts where email_hash like '%@%' or ip_hash like '%.%'")).rows[0].n===0);
await db.query("update auth_login_attempts set attempted_at = attempted_at - interval '16 minutes' where email_hash=$1",[h('victim@travco.test')]);
ok('052: the sliding window expires', (await attempt('victim@travco.test','10.0.0.1','check')).allowed);
for (let i=0;i<5;i++) await attempt('victim@travco.test','10.0.0.1','failure');
ok('052: … and locks again', !(await attempt('victim@travco.test','10.0.0.1','check')).allowed);
ok('052: success clears the email + IP', (await attempt('victim@travco.test','10.0.0.1','success')).allowed && (await attempt('victim@travco.test','10.0.0.1','check')).allowed);
for (let i=0;i<25;i++) await attempt(`spray${i}@travco.test`,'10.9.9.9','failure');
ok('052: password spraying from one IP is capped across emails', !(await attempt('fresh@travco.test','10.9.9.9','check')).allowed && (await attempt('fresh@travco.test','10.9.9.8','check')).allowed);
}

// ---------------------------------------------------------------- 053 TOTP MFA enforcement (Owner, optional per account)
{
const sql053 = readSql(laterMigrations.find(name => name.startsWith('053')));
await db.exec(sql053);
const fnHash053 = async () => JSON.stringify((await db.query(`select p.proname, md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in ('fn_is_active_crm_user','fn_crm_mfa_satisfied','fn_crm_pre_request','get_my_crm_status') order by 1`)).rows);
const h053 = await fnHash053(); await db.exec(sql053);
ok('053 is idempotent on re-run', h053 === await fnHash053());
const asAal = async (user, aal, sql, params=[]) => {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)`, [U[user], JSON.stringify({ sub: U[user], aal })]);
  await db.exec('set role authenticated');
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); await db.query("select set_config('request.jwt.claims','',false)"); } };
ok('053: without an Auth factor table nobody is MFA-enrolled (aal1 is enough)', (await asAal('owner','aal1','select fn_is_active_crm_user() a'))[0].a===true);
await db.exec("create table if not exists auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null, status text not null)");
await db.query("insert into auth.mfa_factors(user_id,status) values($1,'unverified')",[U.owner]);
ok('053: an unverified factor never changes access', (await asAal('owner','aal1','select fn_is_active_crm_user() a, get_my_crm_status() s'))[0].a===true
  && (await asAal('owner','aal1','select get_my_crm_status() s'))[0].s.mfa_enrolled===false);
await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')",[U.owner]);
const st1 = (await asAal('owner','aal1','select get_my_crm_status() s'))[0].s;
ok('053: an enrolled Owner at aal1 is reported as needing the code', st1.mfa_enrolled===true && st1.mfa_satisfied===false && st1.status==='active' && st1.role==='owner');
ok('053: … and is refused by every RLS-gated read', (await asAal('owner','aal1','select fn_is_active_crm_user() a, fn_is_crm_owner() o, (select count(*)::int from students) n'))
  .every(r => r.a===false && r.o===false && r.n===0));
try { await asAal('owner','aal1','select fn_crm_pre_request()'); ok('053: pre-request refuses aal1', false); }
catch (e) { ok('053: the pre-request hook answers MFA_REQUIRED at aal1', e.hint==='MFA_REQUIRED'); }
try { await asAal('owner','aal1','select crm_list_users()'); ok('053: owner RPC refuses aal1', false); }
catch (e) { ok('053: Owner RPCs answer MFA_REQUIRED at aal1', e.hint==='MFA_REQUIRED'); }
ok('053: the Deleted Students Log is empty to an aal1 Owner', (await asAal('owner','aal1','select count(*)::int n from deleted_students_log'))[0].n===0);
const st2 = (await asAal('owner','aal2','select get_my_crm_status() s, fn_is_active_crm_user() a, fn_is_crm_owner() o, (select count(*)::int from deleted_students_log) n'))[0];
ok('053: at aal2 the Owner has full access again', st2.s.mfa_satisfied===true && st2.a===true && st2.o===true && st2.n>=1);
await asAal('owner','aal2','select fn_crm_pre_request()');
ok('053: accounts without a factor are unaffected at aal1', (await asAal('late','aal1','select fn_is_active_crm_user() a'))[0].a===true);
ok('053: a removed user is still reported as removed first', await asAal('std','aal2','select fn_crm_pre_request()').then(()=>false).catch(e => e.hint==='ACCOUNT_REMOVED'));
await expectErr('053: clients cannot probe other users\' factors', 'late','select fn_crm_mfa_enrolled($1)',[U.owner],'permission denied');
await db.query("delete from auth.mfa_factors where user_id=$1",[U.owner]);
ok('053: removing the factor restores aal1 access', (await asAal('owner','aal1','select fn_is_active_crm_user() a'))[0].a===true);
}

// ---------------------------------------------------------------- 054 read performance + get_student_roster
{
const RLS054 = ['student_stages','student_steps','student_fees','student_documents','student_document_versions','payment_transactions','student_interviews','payment_invoices'];
const policy054 = async () => (await db.query(`select tablename, qual from pg_policies where schemaname='public' and policyname=tablename||'_select' and tablename=any($1) order by 1`,[RLS054])).rows;
const counts054 = async user => (await as(user, `select ${RLS054.map(t => `(select count(*)::int from public.${t}) as ${t}`).join(',')}`))[0];
const before054 = await counts054('late');
const sql054 = readSql(laterMigrations.find(name => name.startsWith('054')));
await db.exec(sql054);
const policies = await policy054(); await db.exec(sql054);
ok('054 is idempotent on re-run', JSON.stringify(policies) === JSON.stringify(await policy054()));
ok('054: all 8 policies check is_staff() once per statement, never per row', policies.length===8 && policies.every(p => /^\( SELECT is_staff\(\)/.test(p.qual) && !/can_access_student/.test(p.qual)));
ok('054: every one of those tables has student_id NOT NULL → students (so the dropped "student exists" test was always true)',
  (await db.query(`select count(distinct c.conrelid)::int n from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=any(c.conkey)
    where c.contype='f' and c.confrelid='public.students'::regclass and a.attname='student_id' and a.attnotnull and c.conrelid=any($1::regclass[])`,[RLS054.map(t=>'public.'+t)])).rows[0].n===8);
ok('054: an active user reads exactly the same rows as before', JSON.stringify(before054) === JSON.stringify(await counts054('late')) && before054.student_steps>0);
ok('054: a removed user still reads nothing', Object.values(await counts054('std')).every(n => n===0));
await expectErr('054: anon still has no access', 'anon', 'select count(*) from student_steps', [], 'permission denied');
ok('054: clients still cannot write these tables', await as('late','update public.student_fees set amount_paid=0').then(()=>false).catch(()=>true));
const plan = (await as('late','explain select * from v_student_overview')).map(r => r['QUERY PLAN']).join('\n');
ok('054: the overview plan has no per-row access function left', !/can_access_student/.test(plan));

const roster = (await as('late','select get_student_roster(200,0) r'))[0].r;
const expected = (await as('late',"select id from students where status<>'refunded' order by created_at desc, id")).map(r => r.id);
ok('054: roster = every non-refunded student, newest first', roster.total===expected.length && JSON.stringify(roster.rows.map(r=>r.overview.id))===JSON.stringify(expected.slice(0,200)));
let same = true;
for (const r of roster.rows) {
  const d = (await as('late','select get_student_dms($1) d',[r.overview.id]))[0].d;
  for (const k of ['stages','steps','progress','payment_categories','payment_layout','admission','payments','layout']) if (JSON.stringify(r.dms[k]) !== JSON.stringify(d[k])) { same = false; console.log('roster differs', k); }
  if (d.layout==='legacy' ? JSON.stringify(r.dms.items)!==JSON.stringify(d.items) : r.dms.items.length) same = false;
  const o = (await as('late','select to_jsonb(v) o from v_student_overview v where id=$1',[r.overview.id]))[0].o;
  if (JSON.stringify(o) !== JSON.stringify(r.overview)) same = false;
}
ok('054: roster rows equal get_student_dms + v_student_overview (nothing recomputed)', same && roster.rows.length>0);
const p2 = (await as('late','select get_student_roster(1,1) r'))[0].r;
ok('054: paging keeps the total and the order', p2.total===roster.total && p2.rows.length===1 && p2.rows[0].overview.id===expected[1]);
await expectErr('054: a session that is not an active user gets an error, not an empty list', 'std', 'select get_student_roster()', [], 'ACCESS_NOT_CONFIRMED');
await expectErr('054: anon cannot call the roster', 'anon', 'select get_student_roster()', [], 'permission denied');
}

// ---------------------------------------------------------------- 055 Owner / Admin roles · user management · Activity Logs
{
const rows055 = async (sql, params=[]) => (await db.query(sql, params)).rows;
const superErr055 = async (label, sql, params=[], hint='OWNER_PROTECTED') => {
  try { await db.query(sql, params); ok(label+' (no error)', false); }
  catch (e) { const good = e.hint===hint || (e.message||'').includes(hint); console.log(good?'ok  ':'FAIL', label, '->', e.hint??'', e.message); if (!good) process.exitCode = 1; } };
const before = (await rows055("select (select count(*)::int from students) s, (select count(*)::int from payment_transactions) p, (select count(*)::int from activity_logs) a, (select count(*)::int from deleted_students_log) d"))[0];
const access = await rows055("select id, status, crm_role from profiles order by id");
const sql055 = readSql(laterMigrations.find(name => name.startsWith('055')));
await db.exec(sql055);
const state055 = async () => JSON.stringify([await rows055("select id,crm_role,status,updated_at from profiles order by id"), await rows055('select id,created_at,summary from system_activity_logs order by id'),
  await rows055(`select p.proname, md5(pg_get_functiondef(p.oid)) h from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f' order by 1,2`), await rows055("select tablename,policyname,qual from pg_policies order by 1,2")]);
const s055 = await state055(); await db.exec(sql055);
ok('055 is idempotent on re-run (no duplicate backfill)', s055 === await state055());

// ---- Roles
const after = await rows055("select id, status, crm_role from profiles order by id");
ok('055: every standard user became admin; status and the Owner are unchanged', access.some(p => p.crm_role==='standard') && after.length===access.length
  && after.every((p,i) => p.status===access[i].status && p.crm_role===(access[i].crm_role==='standard' ? 'admin' : access[i].crm_role)));
ok('055: no student, payment or activity row was touched', JSON.stringify(before)===JSON.stringify((await rows055("select (select count(*)::int from students) s, (select count(*)::int from payment_transactions) p, (select count(*)::int from activity_logs) a, (select count(*)::int from deleted_students_log) d"))[0]));
await superErr055('055: standard is no longer a role', "update profiles set crm_role='standard' where id=$1",[U.late],'profiles_crm_role_check');
await superErr055('055: there is no staff role', "update profiles set crm_role='staff' where id=$1",[U.late],'profiles_crm_role_check');
await superErr055('055: an Admin cannot be promoted to Owner', "update profiles set crm_role='owner' where id=$1",[U.late]);
await superErr055('055: an Owner with another address cannot be inserted', "insert into profiles(id,email,crm_role) values(gen_random_uuid(),'second@travco.test','owner')");
await superErr055('055: the Owner cannot be demoted', "update profiles set crm_role='admin' where id=$1",[U.owner]);
await superErr055('055: the Owner cannot be removed', "update profiles set status='removed' where id=$1",[U.owner]);
await superErr055('055: the Owner email cannot change', "update profiles set email='x@travco.test' where id=$1",[U.owner]);
await superErr055('055: the Owner cannot be deleted', 'delete from profiles where id=$1',[U.owner]);
await expectErr('055: an Admin cannot promote themselves', 'late', "update profiles set crm_role='owner' where id=$1",[U.late],'permission denied');
await expectErr('055: an Admin cannot change anyone\'s legacy role', 'late', "select admin_set_profile_role($1,'super_admin')",[U.std2],'FORBIDDEN');
ok('055: an Admin still reads every student', (await as('late','select count(*)::int n from students'))[0].n===before.s && before.s>1);
ok('055: no department or service column exists on profiles', (await rows055("select count(*)::int n from information_schema.columns where table_schema='public' and table_name='profiles' and column_name ~ '(service|department)'"))[0].n===0);

// ---- Backfill
const back = await rows055("select s.*, d.deleted_by_name n, d.deleted_at at, d.trv_id trv from system_activity_logs s join deleted_students_log d on d.student_id_snapshot=s.entity_id");
ok('055: earlier deletions were copied once, with their own actor and time', back.length===before.d && before.d>0
  && back.every(r => r.action==='student.deleted' && r.actor_name===r.n && +r.created_at===+r.at && r.metadata.trv_id===(r.trv ?? undefined) && r.metadata.backfilled===true));

// ---- Automatic logging
const mark = async () => (await rows055("select coalesce(array_agg(id),'{}') a from system_activity_logs"))[0].a;
const since = (seen) => rows055('select * from system_activity_logs where not (id = any($1)) order by created_at, action',[seen]);
const doing = async (work) => { const seen = await mark(); const result = await work(); return { result, logs: await since(seen) }; };
const names = (logs) => logs.map(l => l.action).sort().join();
const uni = (await rows055("select u.id, u.name, c.name country from universities u join countries c on c.id=u.country_id where u.code='SEU'"))[0];
const t0 = (await rows055('select now() t'))[0].t;
const created = await doing(async () => (await as('late',"insert into students(first_name,last_name,university_id,date_of_birth,state) values('Audit','Trail',$1,(current_date - interval '20 years')::date,'Goa') returning id, student_code",[uni.id]))[0]);
const sid = created.result.id; const c0 = created.logs[0];
ok('055: adding a student logs exactly student.created', names(created.logs)==='student.created', created.logs);
ok('055: … with the name, TRV ID, country, university, actor and server time', c0.entity_id===sid && c0.entity_label===`Audit Trail (${created.result.student_code})` && c0.metadata.trv_id===created.result.student_code
  && c0.metadata.country===uni.country && c0.metadata.university===uni.name && c0.actor_user_id===U.late && c0.actor_name==='Late Joiner' && c0.actor_email==='late@travco.test' && c0.actor_role==='admin'
  && c0.category==='student' && new Date(c0.created_at)>=new Date(t0));
const edited = await doing(() => as('late',"update students set phone='9811122233', passport_number='Z9988776', aadhaar_number='123412341234', notes='Private remark' where id=$1",[sid]));
ok('055: an edit logs field names only', names(edited.logs)==='student.updated' && ['phone','passport_number','aadhaar_number'].every(f => edited.logs[0].metadata.changed_fields.includes(f)), edited.logs);
ok('055: a save that changes nothing logs nothing', (await doing(() => as('late',"update students set phone='9811122233' where id=$1",[sid]))).logs.length===0);
const paid = await doing(() => as('late',"select record_admission_payment($1,'full',0,(select amount from student_fees where student_id=$1 and code='ADMISSION_FEE' and retired_at is null),now()-interval '1 hour','upi','REF-778899')",[sid]));
ok('055: a payment is one entry plus the activation, not ten', names(paid.logs)==='payment.logged,student.activated' && /INR 50,000/.test(paid.logs.find(l => l.action==='payment.logged').summary), paid.logs);
const combined = await doing(() => as('late',"select log_combined_payment($1,'second_instalment_bundle','[]'::jsonb,'upi',now())",[sid]).catch(() => null));
ok('055: a refused operation logs nothing', combined.logs.length===0);
const bundle = await doing(() => as('late',"select log_combined_payment($1,'second_instalment',$2::jsonb,'wire_transfer',now()-interval '1 hour',null,null,'wsfx','TT')",
  [sid, JSON.stringify([{ category:'trc_fee', amount_usd:10, amount_inr:850 }, { category:'documents_processing_fee', amount_usd:20, amount_inr:1700 }])]));
ok('055: a combined payment is one entry that lists its parts', names(bundle.logs)==='payment.combined_logged' && bundle.logs[0].metadata.payments.length===2 && bundle.logs[0].metadata.payments.every(x => Number(x.amount)>0), bundle.logs);
const fee = await doing(() => as('late',"select set_student_fee_amount($1,'first_instalment',600,'Scholarship agreed')",[sid]));
ok('055: a fee change is logged with the amounts', names(fee.logs)==='fee.updated' && Number(fee.logs[0].metadata.amount)===600, fee.logs);
const step = (await rows055("select id, stage_number, tab_category from student_dms_items where student_id=$1 and step_code='APPLICATION_SUBMISSION'",[sid]))[0];
const filePath = `dms/${sid}/stage-${step.stage_number}/${step.tab_category}/${step.id}/${crypto.randomUUID()}-Z9988776.pdf`;
await as('late',"insert into storage.objects(bucket_id,name) values('student-documents',$1)",[filePath]);
const uploaded = await doing(() => as('late',"select register_dms_file($1,$2,'passport Z9988776.pdf','application/pdf',10)",[step.id, filePath]));
ok('055: an upload is logged by document title', uploaded.logs.some(l => l.action==='document.uploaded' && l.summary==='Uploaded Application Submission'), uploaded.logs);
const done = await doing(() => as('late',"update student_dms_items set status='completed' where id=$1 and status<>'completed'",[step.id]).catch(() => null));
ok('055: a completed checklist step is logged once', [...uploaded.logs, ...done.logs].filter(l => l.action==='step.completed').length===1, [names(uploaded.logs), names(done.logs)]);
const refund = await doing(() => as('late',"select mark_student_refunded($1,900,'USD',current_date,'UPI','Family emergency')",[sid]));
ok('055: a refund is logged', names(refund.logs)==='refund.recorded' && /USD 900/.test(refund.logs[0].summary), refund.logs);
const gone = await doing(() => as('late','select delete_student_permanently($1)',[sid]));
ok('055: a deletion logs student.deleted once, beside deleted_students_log', names(gone.logs)==='student.deleted' && gone.logs[0].entity_label===c0.entity_label && gone.logs[0].actor_user_id===U.late
  && (await rows055('select count(*)::int n from deleted_students_log where student_id_snapshot=$1',[sid]))[0].n===1, gone.logs);
ok('055: the student\'s whole history survives the deletion', (await rows055("select count(*)::int n from system_activity_logs where metadata->>'student_id'=$1",[sid]))[0].n>=8);
await expectErr('055: a failed deletion logs nothing', 'late','select delete_student_permanently($1)',[sid],'NOT_FOUND');
const everything = JSON.stringify(await rows055('select * from system_activity_logs'));
ok('055: no identity number, file name, reference or free-text note is stored', ['Z9988776','123412341234','9811122233','REF-778899','Private remark','Family emergency','Scholarship agreed'].every(s => !everything.includes(s)));
ok('055: changes without a signed-in user are not logged', (await doing(async () => { await db.query("select set_config('request.jwt.claim.sub','',false)"); await db.query("select fn_log_activity(null,'user.removed','user',$1)",[U.late]); })).logs.length===0);

// ---- User management
await db.exec('create table if not exists auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null)');
const sessions = async (id) => (await rows055('select count(*)::int n from auth.sessions where user_id=$1',[id]))[0].n;
const fresh = crypto.randomUUID(); U.fresh = fresh;
await db.query("insert into auth.users(id,email) values($1,'fresh@travco.test')",[fresh]);
ok('055: a new auth account is an Admin without access', (await rows055('select crm_role,status from profiles where id=$1',[fresh]))[0].crm_role==='admin' && (await as('fresh','select fn_is_active_crm_user() a'))[0].a===false);
await expectErr('055: an account nobody added cannot be "reactivated"', 'owner','select crm_reactivate_user($1)',[fresh],'INVALID_STATE');
const add = await doing(async () => (await as('owner',"select crm_register_user($1,'Fresh Admin') r",[fresh]))[0].r);
ok('055: user.created names the user, the role and the Owner', add.result.role==='admin' && names(add.logs)==='user.created' && add.logs[0].entity_label==='Fresh Admin (fresh@travco.test)'
  && add.logs[0].metadata.target_email==='fresh@travco.test' && add.logs[0].metadata.target_role==='admin' && add.logs[0].actor_user_id===U.owner && add.logs[0].actor_role==='owner', add.logs);
const rename = await doing(async () => (await as('owner',"select crm_update_user($1,'  Fresh Name ') r",[fresh]))[0].r);
ok('055: user.updated', rename.result.full_name==='Fresh Name' && names(rename.logs)==='user.updated' && rename.logs[0].metadata.changed_fields.join()==='full_name', rename.logs);
const selfEdit = await doing(() => as('fresh',"update profiles set full_name='Jaden Owner' where id=$1",[fresh]));
ok('055: renaming yourself is logged too, with your own email', names(selfEdit.logs)==='user.updated' && selfEdit.logs[0].actor_email==='fresh@travco.test' && selfEdit.logs[0].actor_role==='admin');
await as('owner',"select crm_update_user($1,'Fresh Name')",[fresh]);
ok('055: the Owner can edit their own name and stays Owner', (await as('owner',"select crm_update_user($1,'Jaden Owner') r",[U.owner]))[0].r.role==='owner');
await db.query('insert into auth.sessions(user_id) values($1),($2)',[fresh,U.owner]);
await as('owner','select crm_check_password_reset($1)',[fresh]);
ok('055: checking a reset changes nothing', await sessions(fresh)===1);
const reset = await doing(() => as('owner','select crm_record_password_reset($1)',[fresh]));
ok('055: a password reset is logged and signs that user out everywhere', names(reset.logs)==='user.password_reset' && await sessions(fresh)===0 && await sessions(U.owner)===1);
await db.query('insert into auth.sessions(user_id) values($1)',[fresh]);
const rem = await doing(() => as('owner','select crm_remove_user($1)',[fresh]));
ok('055: user.removed; sessions revoked and access gone at once', names(rem.logs)==='user.removed' && await sessions(fresh)===0 && (await as('fresh','select count(*)::int n from students'))[0].n===0);
await expectErr('055: a removed user is refused by the pre-request hook', 'fresh','select fn_crm_pre_request()',[],'ACCOUNT_REMOVED');
ok('055: removing twice logs once', (await doing(() => as('owner','select crm_remove_user($1)',[fresh]))).logs.length===0);
await expectErr('055: a removed user cannot be edited', 'owner',"select crm_update_user($1,'Nope Nope')",[fresh],'INVALID_STATE');
await expectErr('055: a removed user\'s password cannot be reset', 'owner','select crm_check_password_reset($1)',[fresh],'INVALID_STATE');
const back2 = await doing(async () => (await as('owner','select crm_reactivate_user($1) r',[fresh]))[0].r);
ok('055: user.reactivated gives full access back', back2.result.status==='active' && names(back2.logs)==='user.reactivated' && (await as('fresh','select count(*)::int n from students'))[0].n>0);
for (const [fn, args] of [['crm_list_users()',[]],['crm_register_user($1,\'X Y\')',[fresh]],['crm_update_user($1,\'X Y\')',[fresh]],['crm_reactivate_user($1)',[fresh]],['crm_check_password_reset($1)',[fresh]],['crm_record_password_reset($1)',[fresh]],['crm_remove_user($1)',[fresh]],['get_system_activity_feed()',[]]]) {
  await expectErr(`055: an Admin cannot call ${fn}`, 'late', `select ${fn}`, args, 'FORBIDDEN');
  await expectErr(`055: anon cannot call ${fn}`, 'anon', `select ${fn}`, args, 'permission denied');
}
for (const fn of ['crm_remove_user','crm_reactivate_user','crm_check_password_reset','crm_record_password_reset']) await expectErr(`055: ${fn} refuses the Owner account`, 'owner',`select ${fn}($1)`,[U.owner],'OWNER_PROTECTED');

// ---- Owner-only, immutable
const total = (await rows055('select count(*)::int n from system_activity_logs'))[0].n;
ok('055: the Owner reads every entry', (await as('owner','select count(*)::int n from system_activity_logs'))[0].n===total && total>15);
ok('055: an Admin reads zero entries', (await as('late','select count(*)::int n from system_activity_logs'))[0].n===0);
await expectErr('055: anon is refused', 'anon','select * from system_activity_logs',[],'permission denied');
for (const who of ['late','owner']) {
  await expectErr(`055: ${who} cannot insert`, who,"insert into system_activity_logs(action,category,entity_type,entity_label,summary,actor_name,actor_email,actor_role) values('a.b','user','x','x','x','x','x','owner')",[],'permission denied');
  await expectErr(`055: ${who} cannot update`, who,"update system_activity_logs set summary='x'",[],'permission denied');
  await expectErr(`055: ${who} cannot delete`, who,'delete from system_activity_logs',[],'permission denied');
  await expectErr(`055: ${who} cannot write through the helper`, who,"select fn_log_crm_activity('a.b','user','x',null,'x','x')",[],'permission denied');
}
await superErr055('055: UPDATE is refused for every role', "update system_activity_logs set summary='x'",[],'LOG_IMMUTABLE');
await superErr055('055: DELETE is refused for every role', 'delete from system_activity_logs',[],'LOG_IMMUTABLE');
await superErr055('055: TRUNCATE is refused for every role', 'truncate system_activity_logs',[],'LOG_IMMUTABLE');
ok('055: no foreign keys', (await rows055("select count(*)::int n from pg_constraint where conrelid='public.system_activity_logs'::regclass and contype='f'"))[0].n===0);
ok('055: the backbone\'s user / deletion rows are Owner-only as well', (await as('late',"select count(*)::int n from activity_logs where entity_type in ('user','profile') or action='student.deleted'"))[0].n===0
  && (await as('owner',"select count(*)::int n from activity_logs where entity_type='user'"))[0].n>0 && (await as('late','select count(*)::int n from activity_logs'))[0].n>0);
await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')",[U.owner]);
const aal = async (level, sql) => { await db.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)",[U.owner, JSON.stringify({ sub:U.owner, aal:level })]); await db.exec('set role authenticated');
  try { return (await db.query(sql)).rows; } finally { await db.exec('reset role'); await db.query("select set_config('request.jwt.claims','',false)"); } };
ok('055: 053 MFA applies — an aal1 Owner session reads nothing', (await aal('aal1','select count(*)::int n from system_activity_logs'))[0].n===0
  && await aal('aal1','select get_system_activity_feed()').then(() => false).catch(e => e.hint==='MFA_REQUIRED') && (await aal('aal2','select count(*)::int n from system_activity_logs'))[0].n===total);
await db.query('delete from auth.mfa_factors where user_id=$1',[U.owner]);

// ---- Feed
const feed = async (args='') => (await as('owner',`select get_system_activity_feed(${args}) f`))[0].f;
const all = await feed('p_limit:=5');
ok('055: feed pages newest first with the full total', all.total===total && all.rows.length===5 && all.rows.every((r,i) => !i || r.created_at<=all.rows[i-1].created_at) && !('search_text' in all.rows[0]));
const page2 = await feed('p_limit:=5,p_offset:=5');
ok('055: pages do not overlap', page2.rows.every(r => !all.rows.some(x => x.id===r.id)));
ok('055: category counts add up and ignore the chosen category', Object.values(all.counts).reduce((a,b) => a+b,0)===total && JSON.stringify((await feed("p_category:='user'")).counts)===JSON.stringify(all.counts) && (await feed("p_category:='user'")).total===all.counts.user);
ok('055: search, action, actor and date filters', (await feed(`p_search:='${created.result.student_code.toLowerCase()}',p_action:='student.deleted'`)).total===1
  && (await feed(`p_actor:='${U.late}'`)).rows.every(r => r.actor_user_id===U.late) && (await feed("p_until:=now()-interval '10 years'")).total===0 && (await feed("p_search:='%'")).total===0);
ok('055: the actor list names everyone once', new Set(all.actors.map(a => a.id)).size===all.actors.length && all.actors.some(a => a.id===U.late));

// ---- Every backbone action is either shown or left out on purpose; every action 055 writes has a label in the app.
const LEFT_OUT = new Set(['student.deleted' /* via deleted_students_log */,'fee.created','fee.dues_cleared','fee.paid','fee.unlocked','invoice.issued','stage.unlocked','parent_ocr.extracted','parent_ocr.corrected','courier.status_changed','profile.role_changed']);
const source055 = (await rows055("select prosrc from pg_proc where proname='fn_activity_log_project'"))[0].prosrc;
const emitted = (await rows055(`select distinct m[1] a from pg_proc p, regexp_matches(p.prosrc, 'fn_log_activity\\([^,]+,\\s*(?:case when [^'']*then )?''([a-z_0-9]+\\.[a-z_]+)''','g') m where p.pronamespace='public'::regnamespace
  union select distinct m[1] from pg_proc p, regexp_matches(p.prosrc, 'current_app_role\\(\\),\\s*''([a-z_0-9]+\\.[a-z_]+)''','g') m where p.pronamespace='public'::regnamespace`)).map(r => r.a);
// 'neet.credentials_' || … is a prefix: any mapped name that starts with it counts.
const unhandled = emitted.filter(a => !source055.includes(a.endsWith('_') ? `'${a}` : `'${a}'`) && !LEFT_OUT.has(a));
ok(`055: all ${emitted.length} backbone actions are mapped or deliberately left out`, emitted.length>30 && unhandled.length===0); if (unhandled.length) console.log(unhandled);
// A logging error would roll back the user's change, so no action may ever raise, whatever its details hold.
const anyStudent = (await rows055('select id from students order by created_at limit 1'))[0].id;
const mapped055 = [...new Set([...source055.matchAll(/'([a-z_0-9]+\.[a-z_]+)'/g)].map(m => m[1]))].filter(a => !['settings.exchange_rate_updated'].includes(a));
const crashed = [];
await db.query("select set_config('request.jwt.claim.sub',$1,false)",[U.late]);
for (const action of [...mapped055, ...emitted, 'something.new']) for (const student of [anyStudent, null]) for (const details of [{}, { fields: null, name: null, amount: null }, { fields: 'x', categories: ['trc_fee'], amount: 12.5, currency: 'USD', from: null, to: 'completed' }]) {
  await db.exec('begin');
  try { await db.query('insert into activity_logs(student_id,actor_id,action,entity_type,entity_id,details) values($1,$2,$3,$4,gen_random_uuid(),$5)',[student, U.late, action, action.split('.')[0], JSON.stringify(details)]); }
  catch (e) { crashed.push(`${action} ${JSON.stringify(details)}: ${e.message}`); }
  await db.exec('rollback');
}
ok(`055: no action can make logging fail (${mapped055.length} mapped names, missing or odd details)`, mapped055.length>50 && crashed.length===0); if (crashed.length) console.log(crashed.slice(0,10));
const model = fs.readFileSync(new URL('../../src/lib/activity-log-model.ts', import.meta.url),'utf8');
const written = (await rows055('select distinct action, category from system_activity_logs'));
ok('055: every written action has a label and the same category in the app', written.every(w => new RegExp(`"${w.action.replace('.','\\.')}": \\{ label: "[^"]+", category: "${w.category}"`).test(model)));
}

// ---------------------------------------------------------------- 056 two permanent Owners
{
const JADEN = 'jadengomindes@gmail.com', DHRUV = 'heisdhruv7@gmail.com';
const rows056 = async (sql, params=[]) => (await db.query(sql, params)).rows;
const prof = async id => (await rows056('select * from profiles where id=$1',[id]))[0];
const superErr = async (label, sql, params=[], hint='OWNER_PROTECTED') => {
  try { await db.query(sql, params); ok(label+' (no error)', false); }
  catch (e) { const good = e.hint===hint || (e.message||'').includes(hint); console.log(good?'ok  ':'FAIL', label, '->', e.hint??'', e.message); if (!good) process.exitCode = 1; } };
const asAal = async (user, aal, sql, params=[]) => {
  await db.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)", [U[user], JSON.stringify({ sub: U[user], aal })]);
  await db.exec('set role authenticated');
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); await db.query("select set_config('request.jwt.claims','',false)"); } };
const hintOf = work => work.then(() => 'no error').catch(e => e.hint ?? e.message);

// ---- The second Owner is an ordinary Admin with history before 056.
Object.assign(U, { dhruv:'00000000-0000-0000-0000-000000000561', third:'00000000-0000-0000-0000-000000000562', newbie:'00000000-0000-0000-0000-000000000563' });
await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,'HeisDhruv7@Gmail.com',$2),($3,'third@travco.test',$4)",[U.dhruv,{ full_name:'Dhruv K' },U.third,{ full_name:'Third Admin' }]);
for (const id of ['dhruv','third']) await as('owner',"select crm_register_user($1,$2)",[U[id], id==='dhruv' ? 'Dhruv K' : 'Third Admin']);
const seu = (await rows056("select id from universities where code='SEU'"))[0].id;
const own = (await as('dhruv',"insert into students(first_name,last_name,university_id,date_of_birth,state) values('Kept','History',$1,(current_date - interval '20 years')::date,'Goa') returning id",[seu]))[0].id;
const beforeRow = await prof(U.dhruv);
ok('056: before the migration the second address is an Admin', beforeRow.crm_role==='admin' && beforeRow.status==='active');
await expectErr('056: … who cannot manage users yet', 'dhruv','select crm_list_users()',[],'FORBIDDEN');
const others = () => rows056('select id,email,full_name,crm_role,status,is_active,created_by,removed_at,removed_by,updated_at from profiles where id<>$1 order by id',[U.dhruv]);
const othersBefore = JSON.stringify(await others());
const logsBefore = JSON.stringify(await rows056('select * from system_activity_logs order by id'));

const sql056 = readSql(laterMigrations.find(name => name.startsWith('056')));
await db.exec(sql056);
const state056 = async () => JSON.stringify([await rows056('select * from profiles order by id'), await rows056("select p.proname, md5(pg_get_functiondef(p.oid)) h, p.proacl::text acl from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f' order by 1,2"),
  await rows056("select conname, pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.profiles'::regclass order by 1"), await rows056("select indexname, indexdef from pg_indexes where tablename='profiles' order by 1"), await rows056('select count(*) from system_activity_logs')]);
const s056 = await state056(); await db.exec(sql056);
ok('056 is idempotent on re-run', s056 === await state056());

// ---- Promotion in place
const promoted = await prof(U.dhruv);
ok('056: the existing account became owner / active in place, history kept', promoted.crm_role==='owner' && promoted.status==='active' && promoted.is_active && promoted.removed_at===null && promoted.removed_by===null
  && promoted.full_name===beforeRow.full_name && promoted.created_by===U.owner && +promoted.created_at===+beforeRow.created_at && (await rows056('select created_by from students where id=$1',[own]))[0].created_by===U.dhruv);
ok('056: every other user and every log entry is untouched', othersBefore===JSON.stringify(await others()) && logsBefore===JSON.stringify(await rows056('select * from system_activity_logs order by id')));
ok('056: exactly the two permanent Owners', (await rows056("select lower(email) e from profiles where crm_role='owner' order by 1")).map(r => r.e).join()===[DHRUV,JADEN].join());
ok('056: the single-owner index and the one-address helper are gone', (await rows056("select (select count(*) from pg_indexes where indexname='profiles_single_owner_key')::int i, to_regprocedure('public.fn_crm_owner_email()') f"))[0].i===0
  && (await rows056("select to_regprocedure('public.fn_crm_owner_email()') f"))[0].f===null && (await rows056("select count(*)::int n from pg_proc where pronamespace='public'::regnamespace and prosrc like '%fn_crm_owner_email%'"))[0].n===0);
ok('056: the allow-list trims, ignores case and matches nothing else', (await rows056("select array_agg(public.fn_is_permanent_owner_email(e) order by o) a from unnest(array[' JadenGoMindes@GMAIL.com ','HEISDHRUV7@gmail.com','heisdhruv@gmail.com','heisdhruv7@gmail.com.in','',null]) with ordinality t(e,o)"))[0].a.join()==='true,true,false,false,false,false');

// ---- Equal access
for (const who of ['owner','dhruv']) {
  const r = (await as(who,'select fn_is_crm_owner() o, fn_is_active_crm_user() a, get_my_crm_status() s, crm_list_users() u, (get_system_activity_feed()->>\'total\')::int feed, (select count(*)::int from system_activity_logs) logs, (select count(*)::int from deleted_students_log) del'))[0];
  ok(`056: ${who} is an Owner with User Management and the Activity Logs`, r.o && r.a && r.s.role==='owner' && r.feed>0 && r.feed===r.logs && r.del>0
    && r.u.slice(0,2).every(u => u.role==='owner' && u.status==='active') && r.u.filter(u => u.role==='owner').length===2);
}
await as('dhruv','select crm_check_password_reset($1)',[U.third]); await as('dhruv','select crm_record_password_reset($1)',[U.third]);
await as('dhruv','select crm_remove_user($1)',[U.third]);
ok('056: the second Owner can reset, remove and reactivate an Admin', (await prof(U.third)).status==='removed' && (await prof(U.third)).removed_by===U.dhruv && (await as('owner','select crm_reactivate_user($1) r',[U.third]))[0].r.status==='active');
ok('056: their entries are logged with the Owner role from now on', (await rows056("select distinct actor_role r from system_activity_logs where actor_user_id=$1 and action like 'user.%'",[U.dhruv])).map(r => r.r).join()==='owner');

// ---- Neither Owner can touch the other, or themselves; only the display name is editable.
for (const [who, target] of [['owner','dhruv'],['dhruv','owner'],['owner','owner'],['dhruv','dhruv']]) {
  for (const fn of ['crm_remove_user($1)','crm_check_password_reset($1)','crm_record_password_reset($1)','crm_reactivate_user($1)',"crm_register_user($1,'X Y')"])
    await expectErr(`056: ${who} → ${target}: ${fn} is refused`, who, `select ${fn}`, [U[target]], 'OWNER_PROTECTED');
  const name = (await prof(U[target])).full_name;
  ok(`056: ${who} can edit the display name of ${target}, who stays Owner`, (await as(who,"select crm_update_user($1,'New Name') r",[U[target]]))[0].r.role==='owner' && (await prof(U[target])).full_name==='New Name' && (await as(who,'select crm_update_user($1,$2) r',[U[target],name]))[0].r.full_name===name);
}
await expectErr('056: a client cannot write an Owner row directly', 'dhruv',"update profiles set crm_role='admin' where id=$1",[U.owner],'permission denied');
ok('056: … nor edit the other Owner\'s row through the table', (await as('dhruv',"update profiles set full_name='X' where id=$1 returning id",[U.owner])).length===0);
ok('056: people still edit their own name (CHECK + guard run as the signed-in user)', (await as('third',"update profiles set full_name='Third Self' where id=$1 returning full_name",[U.third]))[0].full_name==='Third Self'
  && (await as('dhruv',"update profiles set full_name='Dhruv K' where id=$1 returning full_name",[U.dhruv]))[0].full_name==='Dhruv K');

// ---- Locks hold for the database superuser too.
for (const who of ['owner','dhruv']) {
  await superErr(`056: ${who} cannot be demoted`, "update profiles set crm_role='admin' where id=$1",[U[who]]);
  await superErr(`056: ${who} cannot be removed`, "update profiles set status='removed' where id=$1",[U[who]]);
  await superErr(`056: ${who}: the email cannot change`, "update profiles set email='x@travco.test' where id=$1",[U[who]]);
  await superErr(`056: ${who} cannot be deleted`, 'delete from profiles where id=$1',[U[who]]);
  await superErr(`056: ${who} cannot be deleted through auth.users`, 'delete from auth.users where id=$1',[U[who]]);
}
await superErr('056: the Owners cannot swap addresses', 'update profiles set email=$2 where id=$1',[U.owner, DHRUV]);
await superErr('056: a third account cannot be promoted', "update profiles set crm_role='owner' where id=$1",[U.third]);
await superErr('056: a third account cannot be inserted as Owner', "insert into profiles(id,email,crm_role) values(gen_random_uuid(),'x3@travco.test','owner')");
for (const email of [JADEN.toUpperCase(), ` ${DHRUV} `]) await superErr(`056: a third account cannot take "${email}"`, "update profiles set crm_role='owner', email=$2 where id=$1",[U.third, email]);
await expectErr('056: an Admin cannot promote themselves', 'third',"update profiles set crm_role='owner' where id=$1",[U.third],'permission denied');
await db.exec('set session_replication_role = replica');
try {
  await superErr('056: CHECK refuses a third Owner (trigger bypassed)', "update profiles set crm_role='owner' where id=$1",[U.third],'profiles_owner_email_check');
  await superErr('056: the index refuses a padded copy of an Owner address (trigger bypassed)', "update profiles set crm_role='owner', email=$2 where id=$1",[U.third, ` ${DHRUV}`],'profiles_owner_email_key');
  await superErr('056: CHECK refuses a removed Owner (trigger bypassed)', "update profiles set status='removed', removed_at=now(), is_active=false where id=$1",[U.dhruv],'profiles_owner_active_check');
} finally { await db.exec('set session_replication_role = origin'); }
await db.query("insert into auth.users(id,email) values($1,'newbie@travco.test')",[U.newbie]);
ok('056: any other new auth account is an Admin without access', (await prof(U.newbie)).crm_role==='admin' && (await prof(U.newbie)).status==='removed');
await expectErr('056: an Admin still cannot manage users', 'third','select crm_list_users()',[],'FORBIDDEN');
await expectErr('056: anon cannot call the allow-list', 'anon',"select fn_is_permanent_owner_email('x')",[],'permission denied');

// ---- 2FA is per Owner
for (const [on, off] of [['owner','dhruv'],['dhruv','owner']]) {
  await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')",[U[on]]);
  ok(`056: 2FA on ${on}: a password-only session gets MFA_REQUIRED and reads nothing`, await hintOf(asAal(on,'aal1','select crm_list_users()'))==='MFA_REQUIRED' && await hintOf(asAal(on,'aal1','select get_system_activity_feed()'))==='MFA_REQUIRED'
    && await hintOf(asAal(on,'aal1','select fn_crm_pre_request()'))==='MFA_REQUIRED' && (await asAal(on,'aal1','select count(*)::int n from students'))[0].n===0);
  ok(`056: 2FA on ${on}: full access with the code`, (await asAal(on,'aal2','select fn_is_crm_owner() o, jsonb_array_length(crm_list_users()) n'))[0].o===true);
  const free = (await asAal(off,'aal1','select fn_is_crm_owner() o, jsonb_array_length(crm_list_users()) n, get_my_crm_status() s, (select count(*)::int from students) st'))[0];
  ok(`056: 2FA on ${on} leaves ${off} unaffected`, free.o===true && free.n>2 && free.st>0 && free.s.mfa_enrolled===false && free.s.mfa_satisfied===true && await hintOf(asAal(off,'aal1','select fn_crm_pre_request()'))==='no error');
  await db.query('delete from auth.mfa_factors where user_id=$1',[U[on]]);
}
}
