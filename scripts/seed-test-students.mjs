#!/usr/bin/env node
/**
 * Travco Ops Portal — reversible TEST-DATA seed (20 students, Georgia + Russia).
 *
 *   node scripts/seed-test-students.mjs           seed (replaces any previous seed run first, so it is idempotent)
 *   node scripts/seed-test-students.mjs --clean   delete ONLY the seeded students (+ all their dependent rows)
 *
 * Isolation: every seeded student has an email ending in @seed.travco.test. Nothing else is ever read-modify-written:
 * clean selects `email ilike '%@seed.travco.test'` and deletes through the app's own `delete_student_permanently` RPC.
 * No migration, no schema change.
 *
 * How it stays consistent with the CRM's guardrails
 *   - Students are INSERTed (service role is the sanctioned import path in fn_students_before_insert) so the DB triggers
 *     snapshot the workflow / fees / DMS checklist exactly like onboarding does.
 *   - Payments, test schedule and the refund go through the real SECURITY DEFINER RPCs (log_student_payment,
 *     record_admission_payment, set_test_schedule_status, mark_student_refunded). Those need `auth.uid()`, so the script
 *     signs in as a dedicated seed user (seed-bot@seed.travco.test, random per-run password, deleted by --clean).
 *   - Checklist progress follows the student's OWN snapshot (student_dms_steps) — step codes come from the DB per layout,
 *     never copied between Georgia and Russia. Uploaded files are DB rows pointing at `seed/…` paths (no storage object
 *     exists, so "open file" on a seeded document will not resolve a signed URL).
 *
 * Side effect worth knowing: onboarding consumes TRV-<year>-NNNN codes from student_code_counters. --clean rewinds the
 * counter only when no real student was created after the seed (so real students keep contiguous codes).
 */
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
try { process.loadEnvFile(path.join(root, ".env.local")); } catch { /* fall back to the process environment */ }

const SEED_DOMAIN = "@seed.travco.test";
const BOT_EMAIL = `seed-bot${SEED_DOMAIN}`;
const URL_ = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
if (!URL_ || !SERVICE) { console.error("Missing SUPABASE_URL / NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (SUPABASE_SECRET_KEY) in .env.local"); process.exit(1); }
if (!ANON) { console.error("Missing NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local (needed to sign the seed user in for the payment RPCs)"); process.exit(1); }

const noSession = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const admin = createClient(URL_, SERVICE, noSession);
let bot = null; // user-scoped client, set by signInBot()
let botId = null;

// ---------------------------------------------------------------- helpers
const DAY = 86_400_000;
const istDay = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d); // YYYY-MM-DD
const addDays = (n, from = new Date()) => new Date(from.getTime() + n * DAY);
const pad = (n, w = 2) => String(n).padStart(w, "0");
const must = (res, what) => {
  if (res.error) throw new Error(`${what}: ${res.error.message}${res.error.hint ? ` [${res.error.hint}]` : ""}`);
  return res.data;
};
const rpc = async (what, fn, args) => must(await bot.rpc(fn, args), `${what} (${fn})`);
const warnings = [];
const warn = (m) => warnings.push(m);

async function ensureBot() {
  const { data } = await admin.from("profiles").select("id").eq("email", BOT_EMAIL).maybeSingle();
  const password = randomBytes(24).toString("base64url");
  if (data) {
    botId = data.id;
    must(await admin.auth.admin.updateUserById(botId, { password, email_confirm: true }), "reset seed user");
  } else {
    const res = await admin.auth.admin.createUser({ email: BOT_EMAIL, password, email_confirm: true, user_metadata: { full_name: "Seed Bot (test data)" } });
    if (res.error) throw new Error(`create seed user: ${res.error.message}`);
    botId = res.data.user.id;
  }
  bot = createClient(URL_, ANON, noSession);
  must(await bot.auth.signInWithPassword({ email: BOT_EMAIL, password }), "sign in seed user");
}

// ---------------------------------------------------------------- clean
async function findSeedStudents() {
  return must(await admin.from("students").select("id, student_code, full_name").ilike("email", `%${SEED_DOMAIN}`), "list seed students");
}

async function clean({ quiet = false } = {}) {
  const list = await findSeedStudents();
  if (!list.length && !(await admin.from("profiles").select("id").eq("email", BOT_EMAIL).maybeSingle()).data) {
    if (!quiet) console.log("Nothing to clean — no @seed.travco.test students found.");
    return 0;
  }
  if (list.length) await ensureBot();
  const codes = list.map((s) => Number(s.student_code.split("-")[2]));
  const year = list[0]?.student_code.split("-")[1];
  for (const s of list) {
    const paths = await rpc(`delete ${s.student_code}`, "delete_student_permanently", { p_student_id: s.id });
    // Seeded files have no storage objects; purge is best-effort in case someone uploaded to a seeded student by hand.
    const real = (paths ?? []).filter((p) => !p.split("/").slice(1).join("/").startsWith("seed/") && !p.includes("/seed-"));
    for (const p of real) { const [bucket, ...rest] = p.split("/"); await admin.storage.from(bucket).remove([rest.join("/")]); }
  }
  // Remove the seed user (its profile cascades). All rows that referenced it were deleted with the students above.
  const { data: prof } = await admin.from("profiles").select("id").eq("email", BOT_EMAIL).maybeSingle();
  if (prof) {
    const res = await admin.auth.admin.deleteUser(prof.id);
    if (res.error) console.warn(`  ! could not delete seed user (${res.error.message}); it is inert and can be removed from Supabase Auth manually.`);
  }
  // Rewind the TRV counter if no real student was created after the seed.
  if (year && codes.length) {
    const remaining = must(await admin.from("students").select("student_code").like("student_code", `TRV-${year}-%`), "codes");
    const maxRemaining = Math.max(0, ...remaining.map((r) => Number(r.student_code.split("-")[2])));
    if (maxRemaining < Math.min(...codes)) {
      await admin.from("student_code_counters").update({ last_value: maxRemaining }).eq("year", Number(year));
    }
  }
  if (!quiet) console.log(`Cleaned ${list.length} seeded student(s) and the seed user.`);
  return list.length;
}

// ---------------------------------------------------------------- roster
// `at`: current step code (null = Pending Activation, nothing paid). Codes are per layout — resolved from each student's
// own snapshot, and the script aborts for a student whose snapshot does not contain the code.
// `docs`: for a Document Collection–style current step, how many required leaf documents are completed / uploaded-in-review.
// `pay`: [category, fraction of the applicable fee] paid after activation.   `payAll`: pay every non-optional fee in full.
// Georgia layout (georgia_v2) codes: INITIAL_PAYMENT DOCUMENT_COLLECTION TEST_SCHEDULE APPLICATION_SUBMISSION DEMAND_NOTE
//   PAYMENT_PROCESSING [EQE_APPLICATION] APPLICATION_LETTER EQE_DOCUMENT MINISTRY_DECREE RECTOR INVITATION_LETTER HOSTEL
//   INSURANCE BANK_STATEMENT VISA_DOCUMENT VISA_APPLICATION VISA_RECEIVED SECOND_INSTALMENT_TRC_DOCUMENTATION
//   HOSTEL_RECEIPT_PERSONAL_EXPENSES FLIGHT_TICKET ENDORSEMENT_LETTER_NOC
// Russia layout (russia_v1) codes: INITIAL_PAYMENT DOCUMENT_COLLECTION APPLICATION_SUBMISSION ADMISSION_LETTER
//   INVITATION_LETTER HIV_TEST MARKSHEET_APOSTILLE VISA_APPLICATION VISA_PAYMENT_RECEIPT PAYMENT FLIGHT_TICKET
const ROSTER = [
  // ---- Georgia (12)
  { n: "Aarav Mehta", g: "male", dob: "2007-03-14", st: "Maharashtra", city: "Mumbai", c: "GE", u: "SEU", age: 4, bucket: "Pending Activation", at: null },
  { n: "Diya Nair", g: "female", dob: "2007-08-22", st: "Kerala", city: "Kochi", c: "GE", u: "TSMU", age: 2, bucket: "Pending Activation", at: null },
  { n: "Rohan Deshmukh", g: "male", dob: "2006-11-05", st: "Maharashtra", city: "Pune", c: "GE", u: "AVICENNA", age: 21, bucket: "Stage 01 · Documents", at: "DOCUMENT_COLLECTION", docs: [6, 2] },
  { n: "Ananya Iyer", g: "female", dob: "2007-01-30", st: "Tamil Nadu", city: "Chennai", c: "GE", u: "EW", age: 26, bucket: "Stage 01 · Documents", at: "DOCUMENT_COLLECTION", docs: [1, 1], neet: "DMD" },
  { n: "Kabir Singh", g: "male", dob: "2007-06-18", st: "Punjab", city: "Ludhiana", c: "GE", u: "DTMU", age: 14, bucket: "Stage 01 · Documents", at: "DOCUMENT_COLLECTION", docs: [12, 1] },
  { n: "Meera Reddy", g: "female", dob: "2006-12-09", st: "Telangana", city: "Hyderabad", c: "GE", u: "SEU", age: 33, bucket: "Mid-workflow · Interview", at: "TEST_SCHEDULE", testIn: 3 },
  { n: "Vikram Joshi", g: "male", dob: "2007-02-27", st: "Goa", city: "Panaji", c: "GE", u: "TMA", age: 41, bucket: "Mid-workflow · Payment", at: "PAYMENT_PROCESSING", pay: [["first_instalment", 0.5]] },
  { n: "Sneha Kulkarni", g: "female", dob: "2007-09-12", st: "Maharashtra", city: "Nagpur", c: "GE", u: "AVICENNA", age: 52, bucket: "Mid-workflow · Invitation", at: "INVITATION_LETTER", pay: [["first_instalment", 1]] },
  { n: "Arjun Patel", g: "male", dob: "2006-10-21", st: "Gujarat", city: "Ahmedabad", c: "GE", u: "SEU", age: 70, bucket: "Visa Stage", at: "VISA_RECEIVED", pay: [["first_instalment", 1]], visa: { issued: 70, start: 65, expiresIn: 15 } },
  { n: "Ishita Bose", g: "female", dob: "2007-04-03", st: "West Bengal", city: "Kolkata", c: "GE", u: "EW", age: 78, bucket: "Visa Approved", at: "SECOND_INSTALMENT_TRC_DOCUMENTATION", pay: [["first_instalment", 1], ["second_instalment", 1], ["documents_processing_fee", 0.5]], visa: { issued: 12, start: 8, expiresIn: 110 } },
  { n: "Yash Malhotra", g: "male", dob: "2007-07-25", st: "Delhi", city: "New Delhi", c: "GE", u: "DTMU", age: 60, bucket: "Visa Stage", at: "VISA_RECEIVED", pay: [["first_instalment", 1]], visa: { issued: 9, start: 4, expiresIn: 120 }, neet: "DMD" },
  { n: "Pooja Sharma", g: "female", dob: "2006-09-16", st: "Rajasthan", city: "Jaipur", c: "GE", u: "TSMU", age: 85, bucket: "Pre-Departure", at: "ENDORSEMENT_LETTER_NOC", payAll: true, visa: { issued: 30, start: 25, expiresIn: 150 }, flight: "multi" },
  // ---- Russia (8)
  { n: "Rahul Verma", g: "male", dob: "2007-05-08", st: "Uttar Pradesh", city: "Lucknow", c: "RU", u: "SYKTYVKAR", age: 3, bucket: "Pending Activation", at: null },
  { n: "Tanvi Gupta", g: "female", dob: "2009-02-10", st: "Madhya Pradesh", city: "Indore", c: "RU", u: "CSMU", age: 18, bucket: "Stage 01 · Documents", at: "DOCUMENT_COLLECTION", docs: [3, 3] },
  { n: "Siddharth Rao", g: "male", dob: "2007-03-29", st: "Karnataka", city: "Bengaluru", c: "RU", u: "VOLGOGRAD", age: 24, bucket: "Stage 01 · Documents", at: "DOCUMENT_COLLECTION", docs: [0, 0] },
  { n: "Kavya Menon", g: "female", dob: "2007-10-11", st: "Kerala", city: "Thiruvananthapuram", c: "RU", u: "CSMU", age: 38, bucket: "Mid-workflow · Admission", at: "ADMISSION_LETTER", pay: [["first_instalment", 1]] },
  { n: "Aditya Chauhan", g: "male", dob: "2006-12-30", st: "Uttarakhand", city: "Dehradun", c: "RU", u: "SYKTYVKAR", age: 47, bucket: "On Hold · Invitation", at: "INVITATION_LETTER", pay: [["first_instalment", 0.5]], hold: true },
  { n: "Nisha Pillai", g: "female", dob: "2007-06-02", st: "Tamil Nadu", city: "Coimbatore", c: "RU", u: "VOLGOGRAD", age: 66, bucket: "Visa Stage", at: "VISA_PAYMENT_RECEIPT", pay: [["first_instalment", 1], ["second_instalment", 0.5], ["hostel_fee", 0.4]], visa: { issued: 20, start: 15, expiresIn: 75 } },
  { n: "Harsh Vardhan", g: "male", dob: "2006-08-19", st: "Bihar", city: "Patna", c: "RU", u: "SYKTYVKAR", age: 90, bucket: "Completed", at: "FLIGHT_TICKET", finish: true, payAll: true, visa: { issued: 60, start: 55, expiresIn: 200 }, flight: "single" },
  { n: "Riya Kapoor", g: "female", dob: "2007-11-14", st: "Chandigarh", city: "Chandigarh", c: "RU", u: "CSMU", age: 35, bucket: "Refund", at: "ADMISSION_LETTER", pay: [["first_instalment", 0.5]], refund: true },
];

// ---------------------------------------------------------------- per-student building blocks
const slug = (n) => n.toLowerCase().replace(/[^a-z]+/g, ".");
const fileRow = (item, studentId) => ({
  dms_item_id: item.id, student_id: studentId, file_name: `${slug(item.title)}.pdf`, storage_path: `seed/${studentId}/${item.id}.pdf`,
  mime_type: "application/pdf", file_size: 120_000 + (item.sort_order % 50) * 1_000, uploaded_by: botId,
});

/** Complete (or move to in_progress) the given leaf items. Files first (the DB requires one before completing). */
async function setItems(studentId, items, status, label) {
  if (!items.length) return;
  const need = items.filter((i) => i.requires_upload);
  if (need.length) {
    const res = await admin.from("student_dms_files").upsert(need.map((i) => fileRow(i, studentId)), { onConflict: "storage_path", ignoreDuplicates: true });
    if (res.error) { warn(`${label}: files — ${res.error.message}`); return; }
  }
  const ids = items.map((i) => i.id);
  const bulk = await admin.from("student_dms_items").update({ status }).in("id", ids);
  if (!bulk.error) return;
  for (const i of items) { // fall back item-by-item so one blocked task doesn't hide the rest
    const r = await admin.from("student_dms_items").update({ status }).eq("id", i.id);
    if (r.error) warn(`${label}: "${i.title}" → ${status}: ${r.error.message}`);
  }
}

async function loadModel(studentId) {
  const [steps, items] = await Promise.all([
    admin.from("student_dms_steps").select("step_item_id, step_code, stage_number, title, display_number, status").eq("student_id", studentId).order("display_number"),
    admin.from("student_dms_items").select("id, parent_item_id, title, status, is_folder, is_optional, is_activation_payment, special_kind, requires_upload, sort_order").eq("student_id", studentId).eq("is_archived", false),
  ]);
  const itemRows = must(items, "items");
  const byId = new Map(itemRows.map((i) => [i.id, i]));
  const rootOf = (i) => { const p = i.parent_item_id ? byId.get(i.parent_item_id) : null; const g = p?.parent_item_id ? byId.get(p.parent_item_id) : null; return (g ?? p ?? i).id; };
  const leaves = (stepItemId) => itemRows
    .filter((i) => !i.is_folder && rootOf(i) === stepItemId && !i.is_optional && !i.is_activation_payment && i.special_kind !== "test_schedule"
      && i.status !== "not_applicable" && i.status !== "completed")
    .sort((a, b) => a.sort_order - b.sort_order);
  return { steps: must(steps, "steps"), leaves };
}

/** Fee balance rows the Payments tab uses (so exclusions, optional fees and per-layout currencies are respected). */
async function balance(studentId, category) {
  const { data } = await admin.from("v_student_fee_balances")
    .select("fee_category, currency, applicable_fee, outstanding_balance, display_name, is_optional").eq("student_id", studentId).eq("fee_category", category).maybeSingle();
  return data;
}

async function payCategory(student, category, fraction, whenISO, i) {
  const b = await balance(student.id, category);
  if (!b || b.applicable_fee == null || Number(b.outstanding_balance) <= 0) return null; // excluded / optional-without-amount / settled
  const applicable = Number(b.applicable_fee);
  const outstanding = Number(b.outstanding_balance);
  let amount = fraction >= 1 ? outstanding : Math.min(outstanding, Math.round((applicable * fraction) / (b.currency === "USD" ? 50 : 5000)) * (b.currency === "USD" ? 50 : 5000) || outstanding);
  amount = Math.round(amount * 100) / 100;
  const { data: cfgRow } = await admin.from("payment_layout_categories").select("allowed_channels").eq("layout", student.layout).eq("category", category).maybeSingle();
  const { data: catRow } = await admin.from("payment_categories").select("allowed_channels").eq("key", category).maybeSingle();
  const allowed = cfgRow?.allowed_channels ?? catRow?.allowed_channels ?? null;
  const channel = allowed ? allowed[i % allowed.length] : null;
  const paidInInr = b.currency === "USD" && i % 3 === 0; // some USD fees settled in INR at the stored rate
  const rate = 88;
  const args = { p_student: student.id, p_category: category, p_method: b.currency === "USD" ? "wire_transfer" : (i % 2 ? "upi" : "bank_transfer"),
    p_paid_at: whenISO, p_reference: `SEED-${category.toUpperCase().slice(0, 4)}-${student.code.slice(-4)}`, p_remarks: "Seeded test payment",
    p_payment_channel: channel, p_payment_mode: null, p_auto_confirm: true };
  if (b.currency === "USD") Object.assign(args, { p_amount_usd: amount, p_amount_inr: Math.round(amount * rate * 100) / 100, p_paid_currency: paidInInr ? "INR" : "USD" });
  else Object.assign(args, { p_amount_inr: amount });
  await rpc(`${student.code} ${category}`, "log_student_payment", args);
  return { category, amount, currency: b.currency };
}

/** The live DB may lag the repo's migrations (e.g. 034 segments / 036 start_date). Probe once and degrade instead of failing. */
const caps = { visaStartDate: true, flightSegments: true };
async function probeCapabilities() {
  const v = await admin.from("student_visa_records").select("start_date").limit(1);
  if (v.error) { caps.visaStartDate = false; warn("DB has no student_visa_records.start_date (migration 036 not applied) — visa 'Valid From' left empty."); }
  const f = await admin.from("student_flight_tickets").select("segments").limit(1);
  if (f.error) { caps.flightSegments = false; warn("DB has no student_flight_tickets.segments (migration 034 not applied) — multi-leg tickets get only the layover summary."); }
}

const visaNumber = (n) => `${n % 2 ? "GEO" : "RUV"}${pad(1_000_000 + n * 7919 % 9_000_000, 7)}`;
async function insertVisa(student, v, passport) {
  const ge = student.country === "GE";
  const row = {
    student_id: student.id, storage_path: `ocr/${student.id}/visa/seed-visa.pdf`, file_name: `${slug(student.name)}-visa.pdf`, mime_type: "application/pdf",
    is_current: true, holder_name: student.name.toUpperCase(), visa_number: visaNumber(student.n), passport_number: passport,
    destination_country: ge ? "Georgia" : "Russia", visa_type: ge ? "D3 – Study" : "Student (Study)", entries: ge ? "Multiple" : "Single",
    issue_date: istDay(addDays(-v.issued)), ...(caps.visaStartDate ? { start_date: istDay(addDays(-v.start)) } : {}), expiry_date: istDay(addDays(v.expiresIn)),
    duration_of_stay: ge ? "1 year" : "12 months", issuing_authority: ge ? "Ministry of Foreign Affairs of Georgia" : "Consulate General of the Russian Federation, Mumbai",
    ocr_status: "extracted", ocr_raw_json: { seed: true }, created_by: botId, updated_by: botId,
  };
  must(await admin.from("student_visa_records").insert(row), `${student.code} visa`);
}

async function insertFlight(student, kind, depart /* Date */) {
  const iso = (d) => d.toISOString().slice(0, 19); // local airport wall-clock, stored without a zone
  const at = (base, h, m) => { const d = new Date(base); d.setUTCHours(h, m, 0, 0); return d; };
  const day = new Date(Date.UTC(depart.getUTCFullYear(), depart.getUTCMonth(), depart.getUTCDate()));
  const ge = student.country === "GE";
  const pnr = randomBytes(3).toString("hex").toUpperCase();
  let row;
  if (kind === "multi") {
    const next = addDays(0, day); // same calendar day arrivals; leg 2 leaves the same morning
    const segments = [
      { airline: "Emirates", flight_number: "EK 513", departure_city: "New Delhi", departure_airport_code: "DEL", departure_datetime: iso(at(day, 3, 40)), departure_terminal: "T3",
        arrival_city: "Dubai", arrival_airport_code: "DXB", arrival_datetime: iso(at(next, 6, 5)), arrival_terminal: "T3", flight_duration: "3h 55m", layover_after: "3h 50m" },
      { airline: "flydubai", flight_number: "FZ 711", departure_city: "Dubai", departure_airport_code: "DXB", departure_datetime: iso(at(next, 9, 55)), departure_terminal: "T2",
        arrival_city: "Tbilisi", arrival_airport_code: "TBS", arrival_datetime: iso(at(next, 13, 20)), arrival_terminal: null, flight_duration: "3h 25m", layover_after: null },
    ];
    row = { airline: "Emirates / flydubai", flight_number: "EK 513 · FZ 711", departure_city: "New Delhi", departure_airport_code: "DEL", departure_datetime: segments[0].departure_datetime,
      arrival_city: "Tbilisi", arrival_airport_code: "TBS", arrival_datetime: segments[1].arrival_datetime, terminal: "T3", baggage_allowance: "30 kg check-in · 7 kg cabin",
      layover_summary: "1 stop · DXB (3h 50m)", segments };
  } else {
    const dest = ge ? ["Tbilisi", "TBS"] : ["Moscow", "SVO"];
    const arr = at(day, 9, 40);
    const segments = [{ airline: "Aeroflot", flight_number: "SU 233", departure_city: "New Delhi", departure_airport_code: "DEL", departure_datetime: iso(at(day, 4, 30)), departure_terminal: "T3",
      arrival_city: dest[0], arrival_airport_code: dest[1], arrival_datetime: iso(arr), arrival_terminal: "D", flight_duration: "5h 10m", layover_after: null }];
    row = { airline: "Aeroflot", flight_number: "SU 233", departure_city: "New Delhi", departure_airport_code: "DEL", departure_datetime: segments[0].departure_datetime,
      arrival_city: dest[0], arrival_airport_code: dest[1], arrival_datetime: segments[0].arrival_datetime, terminal: "T3", baggage_allowance: "23 kg check-in · 8 kg cabin",
      layover_summary: null, segments };
  }
  if (!caps.flightSegments) delete row.segments;
  must(await admin.from("student_flight_tickets").insert({
    student_id: student.id, storage_path: `ocr/${student.id}/flight_ticket/seed-ticket.pdf`, file_name: `${slug(student.name)}-ticket.pdf`, mime_type: "application/pdf",
    is_current: true, passenger_name: student.name.toUpperCase(), pnr, ticket_number: `098-${pad(2_000_000_000 + student.n * 104729 % 900_000_000, 10)}`,
    ocr_status: "extracted", ocr_raw_json: { seed: true }, created_by: botId, updated_by: botId, ...row,
  }), `${student.code} flight`);
}

// ---------------------------------------------------------------- seed one student
async function seedStudent(def, idx, ctx) {
  const uni = ctx.unis.get(`${def.c}:${def.u}`);
  if (!uni) throw new Error(`University ${def.u} not found / inactive under ${def.c}`);
  const [first, ...rest] = def.n.split(" ");
  const k = idx + 1;
  const passport = `ZS${pad(4_100_000 + k * 137, 7)}`;
  const createdAt = addDays(-def.age);
  const ins = must(await admin.from("students").insert({
    first_name: first, last_name: rest.join(" "), gender: def.g, date_of_birth: def.dob, phone: `+91 9${pad(8_100_000_000 + k * 1_234_567, 9)}`,
    email: `${slug(def.n)}${SEED_DOMAIN}`, nationality: "Indian", residential_country: "India", residential_state: def.st, residential_city: def.city, state: def.st, city: def.city,
    guardian_name: `${rest[0]} ${k % 2 ? "Senior" : "Parent"}`, guardian_phone: `+91 9${pad(7_200_000_000 + k * 987_654, 9)}`,
    father_name: `Mr. ${rest[0]}`, mother_name: `Mrs. ${rest[0]}`, passport_number: passport, aadhaar_number: pad(300_000_000_000 + k * 7_654_321, 12),
    neet_qualification: def.neet ?? "MD", university_id: uni.id, academic_year: "2026-27", intake: "September 2026",
    notes: "SEED TEST DATA — safe to delete with `node scripts/seed-test-students.mjs --clean`.",
  }).select("id, student_code, dms_layout").single(), `insert ${def.n}`);
  const s = { id: ins.id, code: ins.student_code, layout: ins.dms_layout, name: def.n, n: k, country: def.c };
  // Backdate so ageing queues / timelines vary (best-effort; a failure only costs realism).
  const bd = await admin.from("students").update({ created_at: createdAt.toISOString() }).eq("id", s.id);
  if (bd.error) warn(`${s.code}: backdate created_at — ${bd.error.message}`);
  const when = (offsetDays) => new Date(Math.min(createdAt.getTime() + offsetDays * DAY, Date.now() - 60_000)).toISOString();

  if (def.at === null) return { ...s, def, payments: [] };

  const payments = [];
  // 1. Admission fee → Enrollment Activation (the verified fee flips gate0 and completes the activation task).
  const adm = await balance(s.id, "admission_fee");
  const admPaidAt = when(1);
  await rpc(`${s.code} admission`, "record_admission_payment", {
    p_student: s.id, p_payment_type: "full", p_discount_inr: 0, p_amount_inr: Number(adm.outstanding_balance), p_paid_at: admPaidAt,
    p_method: idx % 2 ? "upi" : "bank_transfer", p_reference: `SEED-ADM-${s.code.slice(-4)}`, p_remarks: "Seeded test payment",
  });
  payments.push({ category: "admission_fee", amount: Number(adm.outstanding_balance), currency: "INR" });
  await admin.from("students").update({ gate0_cleared_at: admPaidAt }).eq("id", s.id);

  // 2. Checklist progress from the student's own snapshot.
  let model = await loadModel(s.id);
  const atIdx = model.steps.findIndex((x) => x.step_code === def.at);
  if (atIdx < 0) throw new Error(`${s.code} (${def.c}/${s.layout}) has no step ${def.at}; available: ${model.steps.map((x) => x.step_code).join(", ")}`);
  const tsIdx = model.steps.findIndex((x) => x.step_code === "TEST_SCHEDULE");
  if (tsIdx >= 0 && tsIdx < atIdx) await rpc(`${s.code} test passed`, "set_test_schedule_status", { p_student: s.id, p_status: "passed", p_at: when(9) });
  if (tsIdx >= 0 && tsIdx === atIdx) await rpc(`${s.code} test scheduled`, "set_test_schedule_status", { p_student: s.id, p_status: "pending", p_at: addDays(def.testIn ?? 3).toISOString() });

  const upTo = def.finish ? model.steps.length : atIdx;
  for (const st of model.steps.slice(0, upTo)) await setItems(s.id, model.leaves(st.step_item_id), "completed", `${s.code} step ${st.step_code}`);
  if (def.docs && !def.finish) {
    const cur = model.leaves(model.steps[atIdx].step_item_id);
    // Leave ≥2 required documents pending (checklist length varies by student: minor / DMD / university) so the step stays open.
    const total = cur.length;
    const done = Math.min(def.docs[0], Math.max(0, total - 2));
    const review = Math.min(def.docs[1], Math.max(0, total - 1 - done));
    await setItems(s.id, cur.slice(0, done), "completed", `${s.code} docs done`);
    await setItems(s.id, cur.slice(done, done + review), "in_progress", `${s.code} docs in review`);
  }

  // 3. Payments (real RPCs, backdated within the student's lifetime).
  let i = 0;
  const plan = def.payAll
    ? (await admin.from("v_student_fee_balances").select("fee_category, is_optional, sort_order").eq("student_id", s.id).order("sort_order")).data
        .filter((r) => r.fee_category !== "admission_fee" && !r.is_optional).map((r) => [r.fee_category, 1])
    : def.pay ?? [];
  for (const [category, fraction] of plan) {
    const p = await payCategory(s, category, fraction, when(5 + i * 3), i);
    if (p) payments.push({ ...p, partial: fraction < 1 });
    i++;
  }

  // 4. Visa & flight records.
  if (def.visa) await insertVisa(s, def.visa, passport);
  if (def.flight) await insertFlight(s, def.flight, addDays(def.finish ? -5 : 9));

  // 5. Terminal / special statuses last (RPCs above need an active student).
  if (def.refund) {
    await rpc(`${s.code} refund`, "mark_student_refunded", {
      p_student_id: s.id, p_amount: 50000, p_currency: "INR", p_date: istDay(addDays(-3)), p_method: "Bank Transfer",
      p_reason: "Family relocation — student withdrew admission (seeded test refund).", p_reference: `SEED-RFD-${s.code.slice(-4)}`, p_notes: null, p_receipt: null,
    });
  }
  if (def.hold) must(await admin.from("students").update({ status: "on_hold" }).eq("id", s.id), `${s.code} hold`);
  if (def.finish) must(await admin.from("students").update({ status: "completed", completed_at: new Date().toISOString() }).eq("id", s.id), `${s.code} complete`);
  return { ...s, def, payments };
}

// ---------------------------------------------------------------- summary
const money = (n, cur) => (cur === "USD" ? `$${Number(n).toLocaleString("en-US")}` : `₹${Number(n).toLocaleString("en-IN")}`);
async function summarize(seeded) {
  const rows = [];
  for (const s of seeded) {
    const { data: stu } = await admin.from("students").select("status, gate0_cleared_at").eq("id", s.id).single();
    const { data: steps } = await admin.from("student_dms_steps").select("display_number, title, status, stage_number").eq("student_id", s.id).order("display_number");
    const live = steps ?? [];
    const next = live.find((x) => x.status !== "completed");
    const stage = !stu.gate0_cleared_at ? "Pending Activation" : next ? `S${next.stage_number} · ${next.display_number}. ${next.title}` : "All steps done";
    const { data: visa } = await admin.from("student_visa_records").select("expiry_date").eq("student_id", s.id).eq("is_current", true).maybeSingle();
    const { data: ticket } = await admin.from("student_flight_tickets").select("segments").eq("student_id", s.id).eq("is_current", true).maybeSingle();
    const left = visa?.expiry_date ? Math.round((new Date(visa.expiry_date) - new Date(istDay(new Date()))) / DAY) : null;
    const { data: bal } = await admin.from("v_student_fee_balances").select("fee_category, currency, applicable_fee, total_received, outstanding_balance").eq("student_id", s.id);
    const paidBy = {}; const dueBy = {};
    for (const b of bal ?? []) { if (b.applicable_fee == null) continue; paidBy[b.currency] = (paidBy[b.currency] ?? 0) + Number(b.total_received); dueBy[b.currency] = (dueBy[b.currency] ?? 0) + Number(b.outstanding_balance); }
    const adm = (bal ?? []).find((b) => b.fee_category === "admission_fee");
    const pay = !stu.gate0_cleared_at ? `Activation unpaid (${money(adm?.outstanding_balance ?? 0, "INR")})`
      : `paid ${Object.entries(paidBy).map(([c, v]) => money(v, c)).join(" + ") || "—"} · due ${Object.entries(dueBy).filter(([, v]) => v > 0).map(([c, v]) => money(v, c)).join(" + ") || "—"}`;
    const visaTxt = left === null ? "—" : `${left < 0 ? "expired" : `${left}d left`}${ticket ? ` · ✈ ${ticket.segments?.length > 1 ? `${ticket.segments.length} legs` : "direct"}` : ""}`;
    rows.push({ Name: s.name, Country: s.country === "GE" ? "Georgia" : "Russia", University: s.def.u, Code: s.code, Bucket: s.def.bucket, "Current step": stage, Status: stu.status, Visa: visaTxt, Payments: pay });
  }
  console.table(rows);
}

// ---------------------------------------------------------------- main
async function main() {
  if (process.argv.includes("--clean")) { await clean(); return; }

  // Idempotent: replace any previous seed run.
  const prior = await findSeedStudents();
  if (prior.length) { console.log(`Found ${prior.length} existing seeded students — replacing them.`); await clean({ quiet: true }); }

  // Live reference data (never hardcoded ids).
  const [countries, universities, layoutStages] = await Promise.all([
    admin.from("countries").select("id, code, name, dms_layout, is_active"),
    admin.from("universities").select("id, country_id, code, short_name, is_active"),
    admin.from("dms_layout_stages").select("layout, stage_number, short_name, stage_kind"),
  ]);
  const cs = must(countries, "countries").filter((c) => c.is_active);
  const unis = new Map();
  for (const u of must(universities, "universities").filter((x) => x.is_active)) {
    const c = cs.find((x) => x.id === u.country_id);
    if (c) unis.set(`${c.code}:${u.code}`, u);
  }
  must(layoutStages, "dms_layout_stages");
  console.log(`Live data: ${cs.map((c) => `${c.name} (${c.dms_layout})`).join(", ")} · ${unis.size} active universities`);

  await probeCapabilities();
  await ensureBot();
  const seeded = [];
  try {
    for (const [idx, def] of ROSTER.entries()) {
      process.stdout.write(`  [${pad(idx + 1)}/${ROSTER.length}] ${def.n.padEnd(16)} ${def.c} ${def.u.padEnd(10)} ${def.bucket} … `);
      seeded.push(await seedStudent(def, idx, { unis }));
      console.log("ok");
    }
  } catch (e) {
    console.log("FAILED");
    console.error(`\n${e.message}\nRolling back the partial seed…`);
    await clean({ quiet: true });
    process.exit(1);
  }
  console.log("");
  await summarize(seeded);
  if (warnings.length) { console.log(`\n${warnings.length} non-fatal warning(s):`); for (const w of warnings.slice(0, 25)) console.log("  - " + w); }
  console.log(`\nSeeded ${seeded.length} students (${seeded.filter((s) => s.country === "GE").length} Georgia, ${seeded.filter((s) => s.country === "RU").length} Russia).`);
  console.log("Remove them any time with:  node scripts/seed-test-students.mjs --clean");
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
