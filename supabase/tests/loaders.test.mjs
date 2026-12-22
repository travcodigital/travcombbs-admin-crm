// Loader + Veco smoke test: runs the app's REAL page loaders and Veco tools (src/lib) through a real supabase-js client
// against a database with every migration applied and seeded students. Any .select() column, filter or RPC that does not
// match the schema fails here. Then it breaks the schema on purpose (drops 036's start_date, the production incident)
// and proves the pages report an error and Veco still answers, saying what could not be read.
// Run: npm run test:db (or: npm run test:db:loaders)
import { createClient } from '@supabase/supabase-js';
import { createMigratedDb } from './harness/migrated-db.mjs';
import { createPostgrestFetch } from './harness/postgrest.mjs';
import { setTestClient } from './harness/supabase-clients.mjs';

let failures = 0;
const ok = (label, cond, detail) => { console.log(cond ? 'ok  ' : 'FAIL', label); if (!cond) { failures++; if (detail !== undefined) console.log('     ', JSON.stringify(detail)?.slice(0, 600)); } };
const logged = []; const realError = console.error;
console.error = (...args) => { logged.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')); };
process.on('uncaughtException', (e) => { realError('FAIL', e.message, e.hint ?? '', e.query ?? e.stack); process.exit(1); });

// ---------------------------------------------------------------- database + signed-in users
const db = await createMigratedDb();
const U = { owner: '00000000-0000-0000-0000-0000000000a1', owner2: '00000000-0000-0000-0000-0000000000a3', staff: '00000000-0000-0000-0000-0000000000a2' };
await db.query('insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,$3)', [U.owner, 'jadengomindes@gmail.com', { full_name: 'Test Owner' }]);
await db.query('insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,$3)', [U.owner2, 'heisdhruv7@gmail.com', { full_name: 'Second Owner' }]);
await db.query('insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,$3)', [U.staff, 'staff@travco.test', { full_name: 'Test Staff' }]);
async function as(user, sql, params = []) {
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [U[user]]); await db.exec('set role authenticated');
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); }
}
await as('owner', "select crm_register_user($1,'Test Staff')", [U.staff]);

let signedIn = 'staff';
const asked = new Set();
const client = createClient('http://test.local', 'test-key', {
  auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: createPostgrestFetch(db, () => U[signedIn], asked) },
});
client.auth.getUser = async () => ({ data: { user: { id: U[signedIn], email: null } }, error: null });
setTestClient(client);

// ---------------------------------------------------------------- seed through the app's own RPCs
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const dmy = (iso) => iso.split('-').reverse().join('/');
const enroll = async (name, last, code = 'SEU', passport = null) => (await as('staff', `insert into students(first_name,last_name,university_id,date_of_birth,state,passport_number)
  values($1,$2,(select id from universities where code=$3),(current_date - interval '20 years')::date,'Goa',$4) returning id`, [name, last, code, passport]))[0].id;
const activate = (sid) => as('staff', `select record_admission_payment($1,'full',0,(select amount from student_fees where student_id=$1 and code='ADMISSION_FEE' and retired_at is null),now()-interval '3 hours','upi')`, [sid]);
const itemOf = async (sid, code) => (await db.query('select i.* from student_dms_items i join dms_item_templates t on t.id=i.template_item_id where i.student_id=$1 and t.code=$2 and not i.is_archived', [sid, code])).rows[0];
const object = (path) => as('staff', "insert into storage.objects(bucket_id,name) values('student-documents',$1)", [path]);
const upload = async (sid, code, name) => {
  const item = await itemOf(sid, code); const path = `dms/${sid}/stage-${item.stage_number}/${item.tab_category}/${item.id}/${crypto.randomUUID()}-${name}`; await object(path);
  return (await as('staff', "select register_dms_file($1,$2,$3,'application/pdf',321) id", [item.id, path, name]))[0].id;
};
const travelDoc = async (sid, type, name, fields) => {
  const path = `ocr/${sid}/${type}/${crypto.randomUUID()}-${name}`; await object(path);
  const row = (await as('staff', "select register_travel_document($1,$2,$3,$4,'application/pdf') r", [sid, type, path, name]))[0].r;
  if (fields) await as('staff', "select save_travel_document_ocr($1,$2,'extracted',$3::jsonb)", [type, row.id, JSON.stringify(fields)]);
};
const LEG1 = `${day(12)}T04:15:00`, LEG2 = `${day(12)}T09:40:00`;
const segments = [
  { airline: 'flydubai', flight_number: 'FZ446', departure_airport_code: 'DEL', departure_city: 'Delhi', departure_datetime: LEG1, departure_terminal: 'T3', arrival_airport_code: 'DXB', arrival_city: 'Dubai', arrival_datetime: `${day(12)}T06:30:00`, layover_after: '3h 10m' },
  { airline: 'flydubai', flight_number: 'FZ721', departure_airport_code: 'DXB', departure_city: 'Dubai', departure_datetime: LEG2, arrival_airport_code: 'TBS', arrival_city: 'Tbilisi', arrival_datetime: `${day(12)}T13:00:00` },
];
const georgia = await enroll('Asha', 'Flyer', 'SEU', 'P7654321'); await activate(georgia);
await upload(georgia, 'APPLICATION_SUBMISSION', 'application.pdf');
await upload(georgia, 'STUDENT_PASSPORT', 'passport.pdf'); // 050: queues the identity OCR row
const ready = (await db.query('select code from v_student_visa_requirements where student_id=$1 order by readiness_order limit 1', [georgia])).rows[0].code;
await upload(georgia, ready, 'visa-ready.pdf');
await as('staff', "select log_student_payment($1,'first_instalment','wire_transfer',now()-interval '1 hour',500,42500,null,'USD',null,null,'wsfx','TT',true)", [georgia]);
await travelDoc(georgia, 'flight_ticket', 'ticket.pdf', { airline: 'flydubai', flight_number: 'FZ446 / FZ721', pnr: 'PNR123', departure_airport_code: 'DEL', departure_city: 'Delhi',
  departure_datetime: LEG1, arrival_airport_code: 'TBS', arrival_city: 'Tbilisi', arrival_datetime: `${day(12)}T13:00:00`, terminal: 'T3', segments });
await travelDoc(georgia, 'visa', 'visa.pdf', { holder_name: 'ASHA FLYER', visa_number: 'GEO-778', passport_number: 'P7654321', destination_country: 'Georgia', visa_type: 'D3', entries: 'Multiple',
  issue_date: day(-10), start_date: day(-3), expiry_date: day(20), duration_of_stay: '90 days' });
await as('staff', `select create_courier_shipment($1,$2::jsonb,$3::jsonb)`, [georgia, JSON.stringify({ courier_slug: 'other', courier_name: 'Local courier', tracking_number: 'LC12345678', dispatch_date: day(0), origin: 'Goa', destination: 'Delhi', tracking_provider: 'manual' }),
  JSON.stringify([{ document_name: 'Passport', is_custom: true }])]);
await as('staff', "select save_affidavit_person_profile($1,'father','{\"passport_name\":\"RAJ FLYER\"}'::jsonb)", [georgia]);
// The same flights typed in by staff: no ticket file at all, so only student_flight_itineraries knows about it.
const manual = await enroll('Bina', 'Manual'); await activate(manual);
await as('staff', "select save_flight_itinerary($1,$2::jsonb,'manual',null)", [manual, JSON.stringify([
  { flight_number: 'FZ446', origin_airport: 'DEL', destination_airport: 'DXB', departure_date: day(12), departure_time: '04:15' },
  { flight_number: 'FZ721', origin_airport: 'DXB', destination_airport: 'TBS', departure_date: day(12), departure_time: '09:40' }])]);
const russia = await enroll('Chetan', 'Russia', 'CSMU'); await activate(russia); // no ticket, no visa
const refunded = await enroll('Devi', 'Refunded'); await activate(refunded);
await as('staff', "select mark_student_refunded($1,900,'USD',current_date,'UPI','Cancelled')", [refunded]);
await as('staff', 'select delete_student_permanently($1)', [await enroll('Esha', 'Deleted')]);

// ---------------------------------------------------------------- page loaders
const lib = (name) => import(new URL(`../../src/lib/${name}.ts`, import.meta.url).href);
const [dashboard, commandCenter, studentsLib, roster, nav, cockpit, timeline, visaLib, departures, finance, logs, refunds, settings, affidavits, veco, activity] = await Promise.all(
  ['dashboard', 'command-center', 'students', 'roster', 'nav-counts', 'cockpit', 'process-timeline', 'visa', 'departures', 'finance-master', 'payment-logs', 'refunds', 'settings-data', 'affidavits/generator', 'veco-tools', 'activity-logs'].map(lib));

const ops = await dashboard.loadOperationsDashboard();
ok('/ Command Center: dashboard RPC', ops.ok && ops.data.students.length >= 3, ops);
const center = ops.ok && await commandCenter.loadCommandCenterData(ops.data, await commandCenter.loadCommandCenterReference());
ok('/ Command Center: queues and flow, with the visa expiring in 20 days', center?.ok && JSON.stringify(center.data).includes('Visa expires in'), center);
const options = await studentsLib.loadOnboardingOptions();
ok('/ enrollment options', options.error === null && options.data.universities.length > 0, options.error);
await nav.loadNavCounts();
ok('sidebar counts read without an error', logged.length === 0, logged);

const list = await roster.loadStudentRoster();
ok('/students: roster', list.error === null && [georgia, manual, russia].every((id) => list.rows.some((r) => r.id === id)), list.error);
const rows = await studentsLib.loadStudentRows();
const slow = await roster.loadRoster(rows.rows);
ok('/students: fallback reads give the same rows', rows.error === null && slow.error === null && slow.rows.length === list.rows.length, [rows.error, slow.error]);

const profile = await cockpit.loadCockpit(georgia);
ok('/students/[id]: ticket, visa (with Valid From), payments, files', profile?.flightTicket?.pnr === 'PNR123' && profile.visaRecord?.start_date === day(-3) && profile.payments.length > 0 && profile.dmsFiles.length === 3, profile && [profile.flightTicket, profile.visaRecord]);
ok('/students/[id]: no section silently unavailable', profile.courier.available && profile.courier.shipments.length === 1 && profile.affidavits.available && profile.personDetails.available
  && profile.personDetails.profiles.length === 1 && profile.parentIdentity.available && profile.timeline.error === null && profile.timeline.configured, [profile.courier.available, profile.timeline.error]);
ok('/students/[id]: a Russian student loads too', (await cockpit.loadCockpit(russia))?.timeline.configured === false);
await timeline.loadStageDeadlineBadges(georgia);
const prepared = await affidavits.prepareAffidavit(georgia, 'financial-sponsorship');
ok('affidavit pre-fill', prepared.ok, prepared);

const board = await visaLib.loadVisaBoard();
const onBoard = board.students.find((s) => s.id === georgia);
ok('/visa: board loads with the visa record', board.error === null && Boolean(JSON.stringify(onBoard?.visa)?.includes('GEO-778')), [board.error, onBoard?.visa]);
ok('/visa: readiness Georgia 1/9, Russia 0/3', onBoard?.readiness.uploadedCount === 1 && onBoard.readiness.requiredCount === 9 && board.students.find((s) => s.id === russia)?.readiness.requiredCount === 3, onBoard?.readiness);

const dep = await departures.loadDepartureBoard();
ok('/visa/departure: the ticket and the manual itinerary form one departure', dep.error === null && dep.groups.length === 1 && dep.groups[0].members.length === 2, dep.error ?? dep.groups);
ok('/visa/departure: Excel export', dep.groups[0] && (await departures.exportDepartureGroup(dep.groups[0].signature)).ok);

const master = await finance.loadFinanceMaster();
ok('/finance', master.ok && master.data.students.length >= 3, master);
const paymentLogs = await logs.loadPaymentLogs();
ok('/finance/logs', paymentLogs.ok && paymentLogs.data.records.length >= 4, paymentLogs);
ok('/settings: refunds register', (await refunds.loadRefundRegister()).rows.length === 1);
const templates = await settings.loadDocumentTemplates(); const catalog = await settings.loadSettingsCatalog();
ok('/settings: document templates and catalog', templates.items.length > 0 && templates.stages.length > 0 && catalog.universities.length > 0 && Object.values(catalog.catalog).every(Array.isArray));
signedIn = 'owner';
const activityAll = await activity.loadActivityLogs();
ok('/activity-logs: unfiltered', activityAll.total > 10 && activityAll.rows.length > 0 && activityAll.counts.user === 1 && activityAll.actors.length === 2, activityAll.counts);
ok('/activity-logs: 25 per page; page 2 continues', activityAll.pageSize === 25 && activityAll.rows.length === Math.min(25, activityAll.total) && (await activity.loadActivityLogs({}, 2)).rows.every((r) => !activityAll.rows.some((a) => a.id === r.id)));
ok('/activity-logs: actors carry Owner / Admin', activityAll.actors.find((a) => a.id === U.owner)?.role === 'owner' && activityAll.actors.find((a) => a.id === U.staff)?.role === 'admin', activityAll.actors);
const activityDeleted = await activity.loadActivityLogs({ action: 'student.deleted' });
ok('/activity-logs: a pill narrows the rows but not the pill counts', activityDeleted.total === 1 && JSON.stringify(activityDeleted.counts) === JSON.stringify(activityAll.counts)
  && activityDeleted.actionCounts['student.deleted'] === 1 && activityDeleted.actionCounts['student.created'] === activityAll.actionCounts['student.created'] && activityAll.actionCounts['student.created'] >= 5, activityDeleted);
const activityAdded = await activity.loadActivityLogs({ action: 'student.created' });
ok('/activity-logs: only existing students are linked', activityAdded.liveStudentIds.includes(georgia) && activityAdded.rows.some((r) => r.entity_label.includes('Esha') && !activityAdded.liveStudentIds.includes(r.entity_id)) && activityDeleted.liveStudentIds.length === 0, activityAdded.liveStudentIds);
const activityOne = await activity.loadActivityLogs({ q: 'Esha', category: 'student', action: 'student.deleted', actor: U.staff, from: day(-2), to: day(2) });
ok('/activity-logs: with every filter', activityOne.total === 1 && activityOne.rows[0].entity_label.includes('Esha') && activityOne.rows[0].actor_name === 'Test Staff' && activityOne.rows[0].actor_role === 'admin', activityOne);
ok('/activity-logs: junk filters are ignored, a page past the end keeps the total', (await activity.loadActivityLogs({ category: 'x', actor: 'y', from: 'z' }, 99)).total === activityAll.total);
const direct = await client.from('system_activity_logs').select('id, action, category, entity_type, entity_id, entity_label, summary, metadata, actor_user_id, actor_name, actor_email, actor_role, created_at').limit(1);
ok('system_activity_logs: every column the app types exists', direct.error === null && direct.data.length === 1, direct.error);
// 056: the second Owner (created after the migration, so by the auth trigger) sees the same log, and each Owner sees both as Owners.
signedIn = 'owner2';
await as('owner2', "select crm_update_user($1,'Second Owner Dhruv')", [U.owner2]);
const activityOwner2 = await activity.loadActivityLogs();
const { requireOwner } = await lib('auth');
ok('/activity-logs: the second Owner has full read access', (await requireOwner()).role === 'owner' && activityOwner2.total === activityAll.total + 1, activityOwner2.total);
signedIn = 'owner';
const rolesFor = (log) => log.actors.map((a) => `${a.email}:${a.role}`).sort().join();
ok('/activity-logs: both Owners are grouped as Owners for either viewer', rolesFor(activityOwner2) === 'heisdhruv7@gmail.com:owner,jadengomindes@gmail.com:owner,staff@travco.test:admin' && rolesFor(await activity.loadActivityLogs()) === rolesFor(activityOwner2), activityOwner2.actors);
signedIn = 'staff';
ok('an Admin gets 403 from the Activity Logs loader', await activity.loadActivityLogs().then(() => false).catch((e) => e.status === 403 && e.code === 'FORBIDDEN'));
ok('an Admin gets nothing by calling the API directly', (await client.rpc('get_system_activity_feed')).error?.hint === 'FORBIDDEN' && (await client.from('system_activity_logs').select('id')).data?.length === 0);
ok('no loader logged an error', logged.length === 0, logged);

// ---------------------------------------------------------------- Veco
const crm = veco.createReadOnlyCrm(client);
const ask = (name, args) => veco.runVecoTool(crm, name, args);
const has = (value, ...parts) => parts.every((p) => JSON.stringify(value).includes(p));
const trip = await ask('get_student_travel_and_visa', { student_id: 'Asha Flyer' });
ok('Veco flight: date, local time, legs, route, terminal, status', has(trip.current_itinerary, dmy(day(12)), '04:15', 'DEL → DXB → TBS', 'FZ721', 'T3', 'Complete') && trip.current_itinerary.legs.length === 2, trip.current_itinerary);
ok('Veco flight: the uploaded ticket and the departure group', has(trip.flight_ticket, 'PNR123', 'ticket.pdf') && has(trip.departure_group, 'Departure 1', 'Bina Manual'), trip.departure_group);
ok('Veco visa: number, dates, validity, duration', has(trip.visa, 'GEO-778', dmy(day(-10)), dmy(day(-3)), dmy(day(20)), 'Expires in 20d', '90 days'), trip.visa);
ok('Veco visa: document readiness 1/9', trip.visa_document_readiness.uploaded === '1/9', trip.visa_document_readiness);
const typed = await ask('get_student_travel_and_visa', { student_id: manual });
ok('Veco sees a flight entered by staff without a ticket file', has(typed.current_itinerary, dmy(day(12)), 'Entered manually') && has(typed.flight_ticket, 'No ticket file uploaded; see current_itinerary'), typed);
const none = await ask('get_student_travel_and_visa', { student_id: russia });
ok('Veco: a real "nothing uploaded" still says so', has(none, 'No flight ticket uploaded yet', 'No visa uploaded yet', '0/3') && veco.lookupFailures(none).length === 0, none);
const docs = await ask('get_student_documents_and_steps', { student_id: georgia });
ok('Veco documents: checklist files, ticket, visa and OCR status', has(docs.uploaded_documents, 'application.pdf', 'passport.pdf', 'ticket.pdf', 'visa.pdf', 'Not read yet'), docs.uploaded_documents);
const plan = await ask('get_student_timeline', { student_id: georgia });
ok('Veco timeline: steps and current step', plan.all_steps?.length === 15 && has(plan, 'overdue'), plan);
ok('Veco timeline: Russia has no deadlines', has(await ask('get_student_timeline', { student_id: russia }), 'no configured deadlines'));
ok('Veco payments', has(await ask('get_student_payments', { student_id: georgia }), '₹50,000', '$500'));
const person = await ask('get_student_overview', { student_id: georgia });
const search = await ask('search_students', { query: 'asha', country: 'Georgia', university: 'SEU' });
ok('Veco overview and search', person.student?.full_name === 'Asha Flyer' && search.count === 1, [person, search]);
ok('Veco never returns a full passport number', !has([trip, docs, person, search], 'P7654321') && has(person, 'XXXXX321'), person.student?.passport);
const flights = await ask('get_crm_analytics', { metric: 'upcoming_flights' });
ok('Veco upcoming flights include tickets and manual itineraries', flights.count === 2, flights);
ok('Veco expiring visas', (await ask('get_crm_analytics', { metric: 'expiring_visas' })).expiring_count === 1);
for (const metric of ['pending_documents_summary', 'pending_payments_summary', 'student_counts']) { const r = await ask('get_crm_analytics', { metric }); ok(`Veco ${metric}`, !r.error && !veco.lookupFailures(r).length, r); }
ok('Veco page context', (await veco.describeActiveStudent(crm, georgia))?.name === 'Asha Flyer');
ok('Veco logged no error', logged.length === 0, logged);

// ---------------------------------------------------------------- the incident: a column the code needs is missing
await db.exec('alter table public.student_visa_records drop column start_date');
const broken = await visaLib.loadVisaBoard();
ok('drift: /visa reports the missing column (this test would have failed)', broken.error === 'column "start_date" does not exist' && broken.students.length === 0, broken.error);
const partial = await ask('get_student_travel_and_visa', { student_id: georgia });
ok('drift: Veco still answers the flight', has(partial.current_itinerary, dmy(day(12))) && has(partial.flight_ticket, 'PNR123'), partial);
ok('drift: Veco says the visa lookup FAILED, never "no visa"', partial.visa.lookup_failed === true && partial.visa.error_code === '42703' && has(partial.visa, 'does NOT mean') && !has(partial.visa, 'No visa uploaded'), partial.visa);
ok('drift: the chat route gets the failure to tell the user', veco.lookupFailures(partial).length === 1 && veco.lookupFailures(partial)[0].code === '42703');
ok('drift: the error code is logged, without student data', logged.some((l) => l.includes('42703')) && !logged.some((l) => /Asha|P7654321|GEO-778/.test(l)), logged);
const wholeTool = await ask('get_crm_analytics', { metric: 'expiring_visas' });
ok('drift: a report that needs the column fails loudly', wholeTool.lookup_failed === true && wholeTool.error_code === '42703', wholeTool);

console.log(`${failures ? 'FAIL' : 'ok  '} loaders: ${asked.size} tables / views / RPCs read · ${failures} failure(s)`);
process.exit(failures ? 1 : 0);
