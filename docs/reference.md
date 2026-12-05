# Travco Ops Portal — full reference (not auto-loaded)

Moved verbatim from CLAUDE.md. Read the relevant section on demand; per-migration details are in supabase/migrations/NNN_*.sql.


# Travco Ops Portal — Internal Admission Processing CRM

Internal CRM for Travco Education's admission processing team. Tracks MBBS students (Georgia, Russia)
from admission-fee collection → interviews → financial onboarding → regulatory clearance → visa → departure.
**UI/UX quality is priority #1. Correctness of workflow guardrails is non-negotiable.**

## Stack
- Next.js **16.4** App Router (Turbopack), React 19, strict TypeScript, Tailwind CSS **v4** (tokens in `src/app/globals.css` `@theme`).
- `cacheComponents` is **OFF** (deliberately): every portal route is session-scoped; prerender validation flagged Supabase's
  `Date.now()` token checks as dev-overlay errors. Routes render dynamically; use `loading.tsx` for skeletons.
- Supabase: Postgres + Auth + Storage via `@supabase/ssr` / `@supabase/supabase-js`.
- `zod` v4, `lucide-react`, `sonner` (toasts), `cmdk` (⌘K), `clsx` + `tailwind-merge` (`cn()`).

## Commands
- `npm run dev` / `npm run build` / `npm run lint` / `npx tsc --noEmit` / `npm run test:db` — all must pass before reporting work done.
- If Tailwind tokens look missing in `next dev` after editing `globals.css` `@theme`, restart the dev server (Turbopack CSS cache).
- Env: copy `.env.example` → `.env.local`. `NEXT_PUBLIC_*` values are inlined at **build** time.

## Architecture

### Master Template + Per-Student Snapshot (zero hardcoding)
- **Templates** (editable by all active staff): `countries`, `workflow_templates`, `workflow_stage_templates`,
  `workflow_step_templates`, `document_templates`, `universities`, `fee_structures` (one active per university),
  `fee_structure_items`.
- **Snapshots**: inserting into `students` fires `trg_students_before_insert` (resolves workflow + active fee
  structure server-side, generates `TRV-YYYY-NNNN`, forces system fields) and `trg_students_snapshot` (copies
  templates into `student_stages`, `student_steps`, `student_documents`, `student_fees`, validates codes,
  runs Gate 0 sync) — atomically.
- Editing a template **never** changes existing students. New universities/countries = data only, no code.
- Cross-references between templates use stable **codes** (`DEMAND_NOTE_ISSUED`, `INSTALLMENT_2`, `PASSPORT`),
  not ids, so fee structures and workflows can be versioned independently.

### Workflow engine = Postgres RPCs + `src/lib/workflow-engine.ts`
- Clients have **SELECT-only** access to snapshot/ledger tables (privileges revoked + RLS). The only write path is
  `SECURITY DEFINER` RPCs which re-check active staff access, `SELECT … FOR UPDATE` the student row, evaluate guardrails,
  mutate, auto-propagate unlocks (`fn_sync_student_workflow`) and write `activity_logs` in one transaction.
- RPCs: `get_operations_dashboard` (002 — ONE statement feeding every dashboard KPI/chart/queue; SECURITY INVOKER),
  `schedule_student_interview`, `update_interview_status` (002), `complete_student_step`, `log_payment_transaction`, `verify_payment_transaction`,
  `register_document_upload`, `review_document`, `request_additional_document`, `admin_set_profile_role`,
  `get_student_gatekeeper_summary` (single source of truth for "where is this student / what blocks them").
- Guardrail errors are raised with SQLSTATE `P0001` and a machine code in `HINT`
  (`GATE0_LOCKED`, `STEP_LOCKED`, `STAGE_LOCKED`, `PAYMENT_REQUIRED`, `DOCUMENT_APPROVAL_REQUIRED`, `FEE_LOCKED`,
  `EXCEEDS_OUTSTANDING`, `OVERPAYMENT`, `REASON_REQUIRED`, `NOTE_REQUIRED`, `FORBIDDEN`…).
- `src/lib/workflow-engine.ts` (server-only) wraps every RPC: Zod validation → active staff session check →
  RPC with the **user-scoped** client (so `auth.uid()` attribution + RLS hold) → typed `EngineResult<T>`.
  Blocked attempts are additionally audited as `guardrail.blocked` via the service-role client (best effort).
- **Never** mutate workflow state any other way. Never call RPCs with the admin client on behalf of a user.
- Server Actions (Phase 2+) should be thin: parse `FormData` → call engine → `revalidatePath`/`updateTag` → return result.

### Auth & clients
- `src/proxy.ts` (Next 16 replacement for middleware) → `updateSession()` refreshes the session with
  `auth.getClaims()` and redirects unauthenticated requests to `/login?next=…`. No public signup.
- `src/lib/supabase/client.ts` (browser), `server.ts` (per-request SSR, reads cookies), `admin.ts`
  (service role, `server-only`, system jobs only).
- `src/lib/auth.ts` → `getStaffContext()` (React `cache`d DAL: verifies JWT + loads `profiles`), `requireStaff()`.
- Types: `src/types/database.ts` (hand-written in `supabase gen types` shape). **Update it with every migration**
  or regenerate: `npx supabase gen types typescript --project-id <ref> --schema public > src/types/database.ts`.

### Phase 2 data model (002_operations_dashboard.sql)
- `students.course/academic_year/city/state`; `universities.default_course` (auto-fills course on insert).
- `workflow_step_templates.milestone` → snapshotted to `student_steps.milestone` (e.g. `EQE` on `EQE_ELIGIBLE`) —
  never hardcode step codes in UI; use milestones.
- `student_interviews` (interview | grammar_test; one open slot per student per kind; requires Gate 0).
- `v_student_overview` v2: per-student stage/next step, doc counts, fee state (`payment_state`: gate0_pending |
  partially_paid | fully_paid), `eqe_status`. Students page + dashboard both read it.

### Phase 3 (003_workflow_refinements.sql)
- EQE Document gate lives on **3.3 Degree Recognition Cleared** (not 3.2). Applied to template + open snapshots.
- `students.passport_updated`; `trg_students_audit_update` logs `student.updated` / `student.reassigned` /
  `student.partner_linked` automatically — profile edits go through `updateStudentProfile` (engine) as plain UPDATEs.
- RPCs `set_student_status` (note required; on_hold/withdrawn freezes workflow) and `reschedule_student_interview`.

### Refunds and executive reporting (004_open_access_and_refunds.sql)
- The cockpit Action menu and Settings tab open the refund form. Verified payments prefill each currency independently.
- `mark_student_refunded` and `restore_refunded_student` lock the student and audit both transitions. Each student can have one active refund. Restoring requires a reason, returns the student to active status, and preserves the historical row.
- Receipts use the private `payment-receipts/<student_id>/refunds/` prefix and 60-second signed links.
- `/refunds` lists current refunds with search, filters, currency totals and CSV export. Regular student lists, queues and sidebar processing counts exclude refunded students. Global search includes them.
- The executive cards count all registrations, verified paid `INSTALLMENT_1` students, visa approvals / Stage 5, and current refunds. Historical payment and visa achievements survive a refund.

### Finance Hub (006_finance_hub.sql)
- `/finance` uses the authenticated, RLS-scoped `get_finance_dashboard()` snapshot for the transaction ledger, verification queue, receivables and KPI membership. All totals are grouped by currency.
- Date filters use payment dates (`paid_on`) and refund dates in the selected period. The pending verification queue spans all dates. Due-now balances include unlocked fees for active students. Full remaining schedules include future installments and exclude refunded students.
- In-flight receipts reduce what staff can log. Verified payments reduce the amount owed. The Finance and cockpit drawers share the same upload, verification, and audit flow. Receipt previews use 60-second signed URLs.
- Workspace tabs use `?view=ledger|pending|receivables`. CSV export follows the filters on the active tab.

## Business rules (enforced in DB — keep UI consistent with them)
- **Access**: Every authenticated user with an active profile has full access to all students, Settings, and workflow actions, except payment management (see Fees). Otherwise roles are display and audit metadata. RLS blocks anonymous and inactive users.
- **Gate 0**: Admission Fee (₹50,000, `is_gate`) is `due` on enrollment. All 5 stages and all documents stay
  `locked` until it is verified `paid`.
- **Stages/steps**: 5 stages, 23 sub-stages, strictly sequential. Only the next step is `pending`.
  Optional steps (`Bank Loan Documents`) may be `not_applicable` with a ≥5-char note.
  `payment_gate`: `specific_fees` (First Installment Fee Completed → `INSTALLMENT_1`) or `all_fees`
  (Pre-Departure Payment Confirmed). `required_document_codes` must be `approved` before completion.
  Finishing a stage unlocks the next stage + its documents; finishing stage 5 marks the student `completed`.
- **Documents**: `locked → pending_upload → uploaded → in_review → approved | rejected`. Rejection needs a reason;
  re-upload creates a new row in `student_document_versions`. Ad-hoc `additional_request` docs carry tags
  (EQE, APOSTILLE, TRC) and require Gate 0.
- **Fees**: `locked → due → partially_paid → paid` (`waived` reserved). Unlock rule = `unlock_after_step_code` AND
  `unlock_after_fee_code` (null = satisfied). Partial payments via `payment_transactions`
  (`pending_verification → verified | rejected`); fee is `paid` when verified sum ≥ amount. Logged amount can't
  exceed outstanding minus pending. Since 014, only payment managers (`can_manage_payments()`) can
  confirm/verify from the Finance queue, reject, edit or delete payments or change the default USD→INR rate. Since 017, payments saved in the
  Student Payments tab are confirmed on save by any active staff member (`p_auto_confirm`, audited).
- **Storage** (private): `student-documents/<student_id>/<document_id>/v<n>-<file>`,
  `payment-receipts/<student_id>/<student_fee_id>/<ts>-<file>`. Upload allowed only while the document is
  `pending_upload|rejected` / fee is `due|partially_paid`. No update/delete. Read via short-lived signed URLs
  (`createSignedFileUrl` in the engine).
- **Partner bridge**: `students.external_partner_id` + `partner_sync_logs` (service-role writes) for future CRM sync.

## Folder conventions
```
supabase/migrations/NNN_name.sql   # forward-only, numbered; never edit an applied migration
supabase/tests/workflow.test.mjs   # PGlite lifecycle test (npm run test:db) — applies ALL migrations
src/proxy.ts                       # session refresh + auth redirects
src/app/login/                     # public staff login (only public route)
src/app/(portal)/                  # authenticated: / (Operations Dashboard, ?tab=overview|interviews|documents|eqe),
                                   #   /students (Countries hub | ?view=all flat sheet), /students/country/[cc] (universities),
                                   #   /students/country/[cc]/[uni] (student sheet), /students/[id] (cockpit, ?tab=overview|stages|payments|documents|visa|travel|activity|settings), /settings, /refunds, /finance
src/app/actions/                   # "use server" actions (thin; delegate to lib/workflow-engine)
src/lib/workflow-engine.ts         # the ONLY workflow mutation path (incl. onboardStudent, interviews)
src/lib/schemas/                   # zod schemas shared by client forms + server (no server-only imports)
src/lib/{dashboard,students}.ts    # server loaders (RLS-scoped)
src/lib/supabase/{client,server,admin,proxy}.ts
src/components/ui/                 # design-system primitives (no data fetching)
src/components/shell/              # rail, top bar, ⌘K palette, user menu, PortalShell
src/components/dashboard/          # KPI strip, tabs, cards, drawers
src/components/students/           # hub cards, student sheet, flat table, and the dashboard enrollment drawer
src/components/cockpit/            # Student Processing Cockpit: rail, hero, 7 tabs, dialogs (tabs.ts is server-safe)
src/lib/{cockpit,uploads,student-metrics}.ts  # cockpit loader · browser→private-bucket uploads · pipeline buckets
src/types/database.ts
```
- Documents, Interviews, and EQE are available as Command Center tabs. `/payments` and the former Command Center Payments URL redirect to `/finance`.
- Dates/times always render in **Asia/Kolkata** via `src/lib/utils.ts` formatters (SSR = CSR, no hydration drift).
- Never export helpers used by Server Components from a `"use client"` module (e.g. `isCockpitTab` lives in `cockpit/tabs.ts`).
- Uploads: browser uploads straight to the private bucket (storage RLS enforces locks), then a Server Action registers it.
- Components: PascalCase exports, kebab-case filenames. Client components only where interactivity is needed.
- KPIs/queues must read from the same RPC/views (`get_operations_dashboard`, `v_student_overview`,
  `get_student_gatekeeper_summary`) — never recompute business state from separate queries ("zero data drift").

## Next 16 rules (this is NOT older Next.js — read `node_modules/next/dist/docs/` first)
- `middleware.ts` is now **`proxy.ts`** exporting `proxy()`.
- Cache Components is disabled here; if you ever re-enable it, every session read must move inside `<Suspense>`
  and `Date.now()` must not run during prerender.
- Don't rely on generated `PageProps`/`LayoutProps` globals — type `params`/`searchParams` explicitly as Promises.

## UI standard — "Travco Ops" identity (Linear/Stripe/Vercel-grade, light workspace + dark executive rail)
- Shell: dark `bg-rail` #0B1220 sidebar (240px / 72px collapsed via `<html data-rail>` + `rail-collapsed:` variant,
  Workspace links for Command Center, Students, Finance, and Refunds, and an Admin link for Settings & Fees.
  Finance shows pending verifications and Refunds shows the current refund count from `lib/nav-counts.ts`. Cmd+K shares the sidebar links.
  The rail includes a docked profile card and sign out),
  64px command bar with the Command Center title and sync status or a contextual breadcrumb, plus ⌘K search, refresh and bell,
  porcelain canvas `bg-canvas` #F3F5F9 behind white `shadow-card` cards.
- Student enrollment starts exclusively from **Enroll Student** on `/`. The drawer opens on the dashboard and refreshes it after creation.
- Use **Enrollment Activation**, **Activation**, and **Pending Activation** in UI copy. Keep existing workflow keys such as `GATE0_LOCKED`, `gate0_pending`, and `gate0_cleared_at` in internal contracts.
- Type: Plus Jakarta Sans (UI + headings, bold display titles `-0.025em`); JetBrains Mono `.figure` for TRV/STU/passport/phone/money;
  tabular numerals everywhere. `.micro-label` for uppercase micro labels.
- Accent #2563EB; `.bg-brand` (#2563EB→#4F46E5 gradient) ONLY for primary CTAs, hero badges, active agenda day.
- Cards: `rounded-xl border-line bg-surface shadow-card`, hover `shadow-card-hover`. Overlays: `backdrop-blur-[3px]` + `shadow-overlay`.
- Dashboard = Operations Command Center: 4 metric cards → 7/5 bento (from the `xl` breakpoint, stacked below)
  with unified Action Queue + Agenda + Pipeline Health. Tabs are URL-driven (`?tab=`). The sidebar links directly to Overview and Finance.
- Cockpit: full-width architectural hero (indigo wash + meridian SVG, contextual primary CTA, Activation + six-stage journey bar),
  main workspace left, sticky 330px stage rail RIGHT (drawer below lg).
- KPI cards open the shared `KpiDrilldownDrawer`. Derive each count and drawer from the same student set, with document quantities and currency totals labeled separately from student counts. Migration 005 returns executive KPI membership with dashboard counts in one snapshot.
- Status pills: always `<StatusBadge>`. SLA aging: <3d slate · 3–6d amber · 7+d rose.
- Never clip silently; verify at 1280 and 1440 (headless Chrome + temporary fixture routes, deleted afterwards).

## Verifying SQL changes
The migration was validated end-to-end in PGlite (Postgres WASM) with stubbed `auth`/`storage` schemas,
running the whole student lifecycle under each role. Re-run a similar harness for any workflow SQL change.

### Student document workspace (007_advanced_dms.sql)
- Settings → Document Templates configures stages, folders, category, conditions, upload requirements and display order for future enrollments. Every student receives independent stage headings and item snapshots, including existing students when 007 runs.
- The cockpit Documents tab shows Student, University and Travco Internal checklists in each stage. Progress counts completed applicable leaves. DOB, Residential State, and the minor override recalculate conditional tasks while preserving completed work and files.
- Uploads use the private student-documents bucket under `dms/{student_id}/stage-{stage_number}/{tab_category}/{item_id}/`. Replacements preserve each file’s version chain. Staff preview and download through 60-second signed URLs. Status changes and file operations appear in the activity log.

### Unified Admission Progress (008_unified_6_stage_dms.sql)
- The cockpit hero, Admission Progress rail, and Documents workspace share one RLS-scoped `get_student_dms` snapshot. The snapshot reads `student_stage_progress`, which counts completed applicable leaves against all applicable leaves in each of the six numbered stages.
- Verifying the Admission Fee uses the existing payment flow and completes the Stage 01 payment item in the same transaction. A stage opens after all preceding stages are complete. DOB and Goa residency changes can reopen an earlier stage while preserving uploaded files and completed items.
- The numbered stage sequence is fixed. Document Templates can customize names and checklist contents for future enrollments. The Documents tab renders the six-stage checklist.

### Registration documents and automatic rules (009_dms_doc_collection_and_auto_rules.sql)
- Stage 01 Document Collection contains eleven required uploads and two optional parent passports. Optional items stay uploadable and do not enter progress counts. Files already attached to Document Collection remain available in the folder.
- Enrollment requires Residential State and stores it in `students.state`. The database derives Goa residency and Stage 04 applicability from state, DOB, and the Mark as Minor override. Excluded documents retain their files and restore prior completion if they become applicable again.

### Upload completion and apostilles (010_dms_refinements_and_apostille.sql)
- The six stages are Onboarding, Payment Processing, Documentation, Visa Application, Visa Approval, and Pre-Departure. Moved checklist items retain their IDs and storage paths.
- Original uploads complete checklist items. Student Passport alone supports a manual In Progress state. Name Diversion completes when every selected person has uploaded a file. Existing documents with no file return to Pending when they have no profile-based exclusion.
- Visa Application links to the original Onboarding marksheet records. Apostille uploads form separate file version chains on those same records and contribute to Visa Application progress.

### Visa Application apostille requirements (011_enforce_apostille_gate.sql)
- Stage 04 always shows two apostille slots (Class 10th / 12th). Each needs the matching Onboarding marksheet and a current apostille file on that record.
- 013_apostille_non_blocking.sql: apostille slots are optional. They are excluded from `student_stage_progress` and the frontend `progress()` count, so they never lock Visa Approval. Staff can attach them at any time.

### Payment management (014_payment_management_rebuild.sql)
- One ledger. The five fixed `payment_categories` (admission_fee ₹50,000 · first_instalment $1,950 · documents_processing_fee $2,000 · trc_fee $350 · hostel_fee $250) map to `student_fees.code` and extend `payment_transactions`, so Finance, Refunds and Activation keep reading the same rows. TRC_FEE is created on first payment. Fees outside the five categories stay under "Other scheduled fees".
- `log_student_payment` saves **Logged** records (= `pending_verification`) with `paid_at` (the actual payment time, entered in IST), `logged_at/by`, `amount_usd`, `amount_inr`, the frozen `exchange_rate` (pre-filled from `app_settings.usd_to_inr_rate`) and the `paid_currency`. Confirming = `verify_payment_transaction`. Confirmed rows are immutable (trigger). Logging against a locked fee unlocks it.
- Read model: `v_payment_records` (spec names: status logged|confirmed|rejected, remarks, linked receipt). `get_student_dms` also returns `payment_categories`, `payments` and `usd_to_inr_rate`. Every insert, confirm, reject, edit and delete writes `payment_audit_logs` with actor and before/after snapshots.
- Receipt gate: DMS items whose title matches a category's `receipt_title` carry `payment_category`. Uploads (storage policy + `register_dms_file(..., p_payment)`) require a non-rejected payment in that category and bypass the stage lock. Each receipt links one payment via `student_dms_files.payment_id` (one current file per payment). A single eligible payment is auto-selected. Replacements keep the original link. "Admission Fee Receipt" is optional in Onboarding, so existing Stage 01 progress is unchanged.
- Stage 01 still opens only when the Admission Fee is logged **and** confirmed (Gate 0 via verification).
- Test harness: 001–009 apply in the first loop, 010/011 after the DMS lifecycle, then 012+ in order.

### Fee schedule update (015_update_second_remove_third_installment.sql)
- Second Installment (`INSTALLMENT_2`) is **$2,000** in every template and in every open student fee. Paid rows keep the amount they were paid against.
- Third Installment (`INSTALLMENT_3`) no longer exists in templates. Fees that unlocked after it (Document Processing Fee) now unlock after `INSTALLMENT_2`. Unpaid student rows without transactions are deleted. Rows with payment history get `student_fees.retired_at` (and `waived` unless already paid), so ledger history survives while balances, gates and the Payments tab ignore them.


### Architecture separation (016_architecture_separation.sql)
- Student Profile tabs: Overview · Stages · Payments · Documents · Travel & Visa · Activity · Settings (no Interviews tab; interview data is untouched).
- **Stages** = operational tasks (`components/dms/workspace.tsx` `StagesWorkspace`). Payment tasks (category receipts, activation item, `isPaymentDocument` receipt-type items, Stage 06 "Admission Fee Dues Cleared") are read-only indicators linking to Payments — never upload payment files in Stages.
- **Documents** = read-only repository (`components/dms/repository.tsx`) over current `student_dms_files` + legacy `payment-receipts`. It has a 6-stage selector with counts and search, shows one stage at a time as a file grid (Preview / Download, version badge only from v2), and has no category filter. Files are stored once where they are uploaded.
- Test Schedule: `students.test_schedule_status` (pending|passed|rescheduled) is the source of truth; `set_test_schedule_status` syncs the Stage 01 `special_kind='test_schedule'` task (passed→completed, rescheduled→in_progress) and logs `student.test_schedule_updated`. No uploads. Existing students whose Stage 01 was complete got it as optional.
- Upload-free manual tasks (`requires_upload=false`, no special kind/payment/condition) accept Pending/In Progress/Completed/Not Applicable via `edit_admission_item`; N/A needs a ≥5-char remark (`NOTE_REQUIRED`).
- Admission Fee terms on `student_fees`: `payment_type` (full|upfront), `original_amount`, `discount_inr` (`amount` = net), `admission_dues_cleared_at/by`. RPCs `set_admission_fee_terms`, `mark_admission_dues_cleared` (`DUES_OUTSTANDING` while balance > 0). Upfront fees activate Gate 0 on a confirmed part-payment (`fn_sync_student_workflow`).
- `student_stage_progress.lock_reason` (activation|previous_stage|admission_dues): Stage 06 is locked while the Admission Fee has a balance or an upfront fee lacks dues clearance.
- `payment_invoices`: versioned, insert-only; a new version on each confirmed Admission Fee payment and on terms changes after money is received.
- Payments: `payment_channel` (wsfx|link_payment), `payment_mode`, and linked files via `student_dms_files.payment_file_role` (receipt|swift_receipt|payment_proof|tt_copy; one current per payment+role) mirrored to `payment_transactions.*_file_id`. Only receipts complete the receipt task.
- `log_student_payment(..., p_auto_confirm)` saves straight to confirmed through `verify_payment_transaction` (fully audited) — payment managers only. `can_manage_payments()` = super_admin, accounts_finance, payment_department. `visa_department` is display/audit only.

### Payments workspace (017_payments_auto_verify.sql)
- Payments tab: active workflows are **Admission Fee** and **First Instalment** only; Second Instalment, Documents Processing, TRC, Hostel and Other Additional Fees render as Coming Soon cards. Payment history still lists every record.
- Saving in the Payments tab = confirmed immediately for any active staff (`fn_confirm_payment`, the same path as Finance; `payment_audit_logs` records create + confirm). `verify_payment_transaction` (Finance queue) stays manager-only.
- Admission Fee entry → `record_admission_payment` (terms + confirmed payment in one transaction ⇒ exactly one invoice version). Full Payment must equal the remaining payable. Discounts need a payment manager. Terms (`TERMS_LOCKED`) are fixed after the first payment.
- First Instalment entry: WSFX (date, payment mode, payment proof, optional TT copy) or Link Payment (date + time, payment proof). Files are linked to the payment after save via `sendFile(..., paymentId, role)`.
- Any linked payment file completes the category receipt task (`trg_payment_file_completes_task`), so Stages syncs.
- `mark_admission_dues_cleared`: any active staff, only at ₹0 balance. Invoices download as PDF client-side (`lib/invoice-pdf.ts`, dependency-free; ASCII text with "INR").

### Department permissions (018_department_permissions.sql)
- `can_manage_visa()` = super_admin, processing_manager, processing_executive, visa_department. Stages 04–06 task edits, Name Diversion, uploads and apostilles require it (RPCs, `trg_dms_file_visa_guard`, storage policy). Payment Department / Accounts & Finance read visa stages only, except receipt-type documents (`fn_is_payment_document`) which payment managers keep.
- UI mirrors this via `lib/permissions.ts` (`canEditStage`). Travel & Visa renders the Travel Profile card plus `VisaProcessing` (`components/dms/visa-workspace.tsx`): a 3-step selector (04–06) and one stage panel. It reuses the Stages rows (`Checklist`, `OperationalRow`, `MarksheetApostille`) on the same records and excludes every payment row (category items, activation, `isPaymentDocument`, Admission Fee Dues). There are no category tabs. `?tab=travel-visa` is the URL (`travel` is still accepted).
- Activity shows actor, department (`actor_role`) and IST time.

### Test date & time, verified-on-save payments, Stages/Payments rebuild (019_test_datetime_and_clean_payments.sql)
- `students.test_schedule_at` (IST in UI) is written only by `set_test_schedule_status(p_student, p_status, p_at default null)`, which saves status + date & time together and logs both (`at_from`/`at_to`). Overview Student Details shows `Passed · 05 Dec, 11:00 AM` (`formatShortDateTime`).
- `log_student_payment` defaults `p_auto_confirm` to true (engine default too): a payment saved in the Student Payments tab is verified immediately. Rows saved as logged before 019 are untouched. Payment managers can verify them in the payment entry.
- Stages: one horizontal 6-stage bar plus one stage card. Initial Payment comes first, then Document Collection, then the Test Schedule (status pills, date, time, no upload). Quiet All/Student/University/Internal filter pills appear only when a stage has more than one category. Receipt-type documents outside the five categories (e.g. Second Instalment Receipt) are uploaded in Stages, since Payments no longer has a Payment Documents section.
- Payments: 3 pastel KPI tiles → Admission Fee + First Instalment cards (stat strip, dues control, expandable payment entries with their files and invoice PDF inline) → one Coming Soon strip. There is no separate Payment History or Payment Documents section, and the UI has no Logged or awaiting-confirmation states.

### Stages refinements, global steps, Visa / Travel split (020_stages_refinements.sql)
- Stage 02 Payment Proof is a **Student** task (template + snapshots; ids, files and paths unchanged). Stage 04 Visa Doc has a minor-only **Birth Certificate Apostille** (`condition_rule='minor_only'`): pending for minors / Mark as Minor, `not_applicable` and hidden for adults. Students whose Stage 04 was already complete got it as optional.
- Global step numbers: `indexSteps()` in `lib/dms.ts` numbers every counted step (`isCountedStep` = `student_stage_progress` rule) 1…N across all six stages in render order (stage → Student/University/Travco Internal → checklist tree, `taskOrder`). Optional items and profile-excluded items get no number, so there are no gaps. Exposed as `steps` on the cockpit context; `StepBadge` renders `#01`.
- Stages header shows `X/N Steps Completed` (from `steps`) above the 6-stage bar. The final stage circle (06 Pre-Departure) always shows an airplane, never a tick: slate when locked, blue when in progress, emerald with a takeoff tilt when complete. Overview has no stage tracker.
- Overview: action strip (Next Step 6 | Visa Documents 3, rose until Stage 05 completes then emerald, opens Visa | Next Payment 3, next unpaid fee by `sequence`) → Student Details header (NEET + Test pills, Edit Details) → 2×2 cards: Personal Profile · Contact & Residence · Identity & Travel · Parents' Contact. No Documents Status / Quick Actions.
- Stages: flight bar + 6-stage bar, then the selected stage as three columns (Student · University · Travco Internal, `xl:grid-cols-3`) — no category filters. Condition-excluded N/A items stay hidden unless they hold files.
- Tabs: `Visa` (`?tab=visa`, Stages 04–05, `VisaProcessing`) and `Travel` (`?tab=travel`, Travel Profile + Stage 06 `VisaStagePanel`), no payment rows. `?tab=travel-visa` resolves to `visa` (`resolveCockpitTab`).

### Enrollment fields + NEET MD / DMD (021_add_student_fields_and_md_dmd.sql)
- `students`: `residential_country/state/city` (state/city backfilled once from `state`/`city`; the engine writes both pairs so Goa residency keeps working), `passport_status` (pending|applied|renewal_required; superseded by 037), `aadhaar_number`, `father/mother_passport_no`, `neet_qualification` (MD default | DMD). All audited by `fn_students_audit_update`.
- New DMS condition `dmd_only` (5-arg `dms_condition_excluded(..., neet)`). Stage 04 → Visa Doc **Undertaking** is `dmd_only`: required/counted for DMD, `not_applicable` + hidden for MD. `provision_dms` also fires on `neet_qualification`; changes log `student.neet_updated`.
- Enroll Student = `components/students/add-student-modal.tsx` (bento `Modal size="lg"`): placement + 6-option course + NEET toggle · identity + Country→State→City (`/api/geo`, server-side `country-state-city`, `SearchSelect`) · passport and/or Aadhaar (at least one) + parents' passports · partner ID. No Processing Executive field (`assigned_executive_id` stays nullable). Edit Student uses the same cards (`student-fields.tsx`).

### Remaining payment categories (022_unlock_remaining_payments.sql)
- Six categories: Admission Fee ₹50,000 · First Instalment $1,950 · **Second Instalment** (new `second_instalment` → `INSTALLMENT_2`, receipt "Second Instalment Receipt", Stage 06) · Documents Processing $2,000 · TRC $390 · Hostel $2,409 (`coverage` "12 months"). Fee templates and open, under-paid student fees moved to these amounts; paid rows keep theirs.
- `payment_categories.allowed_channels` is enforced by `trg_payment_method_guard` on every `payment_transactions` insert/channel edit (`INVALID_CHANNEL`): instalments + TRC wsfx|link_payment, Documents Processing wsfx only, Hostel link_payment only. `link_payment` is displayed as **Link Transfer** (`PAYMENT_CHANNELS`, `categoryChannels`, `channelSummary` in `lib/dms.ts`).
- Payments tab: slim green Payment Progress strip (category complete only at ₹0/$0 remaining; Admission also needs dues cleared when upfront) → compact cards for all six categories (`CategoryCard`). No KPI tiles or Coming Soon strip. `CategoryPaymentDrawer` (payment-entry.tsx) offers only the allowed channels: WSFX = date + mode + Payment Proof + TT Copy, Link Transfer = date & time + Payment Proof. Saved = verified; linked files complete the Stage 06 receipt task.

### Second Instalment amount (023_fix_second_instalment_amount.sql)
- Second Instalment is **$2,000** (corrects 022's $400): category, fee templates and unsettled student rows with verified amount_paid < 2000. Settled rows and payment records are untouched; 022's channel rules stay.
- Payment card header (`CardAction`): "+ Record" while verified + unverified < fee; when unverified rows cover the verified balance, payment managers get **Verify pending** (expands + highlights the row with its Verify button) and others see **Awaiting verify**; nothing once the verified balance is 0.

### University parity (024_activate_remaining_universities.sql)
- Every university mirrors SEU: active (in an active country), bound to SEU's workflow template (shared 6-stage DMS, Documentation Processing, MD/DMD Undertaking, minor Birth Certificate Apostille), one active fee structure with any missing SEU fee items copied by code. Data-driven and idempotent; SEU rows, students, payments and files are never written. Seeded universities: SEU, EW (East-West), AVICENNA — all Georgia. Russia has none yet.
- Nothing in `src/` is hardcoded to SEU. `UniversityAvatar` has curated palettes for SEU/Avicenna/East-West and a hash fallback for new codes.

### Georgia universities, per-university exceptions, permanent delete (025_georgia_universities_and_delete_student.sql)
- New active Georgia universities **DTMU**, **TSMU**, **TMA** on SEU's shared workflow template. `universities.display_order` drives country pages, pickers and the Enroll modal (`loadOnboardingOptions` sorts by `display_order`, then name): SEU 1 · DTMU 2 · TSMU 3 · TMA 4 · Avicenna 5 · EW 6.
- Exceptions without cloning templates: `universities.excluded_doc_codes` (matches `dms_item_templates.code`, e.g. `EQE_APPLICATION`) and `universities.excluded_payment_categories` (`payment_categories.key`; `admission_fee` is refused by `trg_universities_exclusions_guard`). Both are snapshotted onto `students` at enrollment (`trg_students_snapshot_exclusions`, forced), so later template edits never touch existing students.
- `dms_provision` skips excluded templates and the receipt task of excluded categories, so step numbering (`indexSteps`) and stage progress have no gaps. `get_student_dms.payment_categories` omits excluded categories, so the Payments tab `X / N Completed` and roster `n/N settled` follow automatically (5 for DTMU/TSMU/TMA, 6 elsewhere). `trg_student_fees_scope_guard` + `trg_payment_scope_guard` raise `CATEGORY_EXCLUDED` on every write path.
- Fee structures for the three are SEU's minus `INSTALLMENT_2`; Documents Processing inherits its rule (unlocks after Visa Approved). Admission Fee: TSMU ₹75,000, DTMU/TMA ₹50,000. UI never hardcodes the amount (reads `student_fees` / `admission.original_inr`).
- `delete_student_permanently(p_student_id) → text[]` (`can_delete_students()` = super_admin): collects `bucket/path` for DMS files, legacy documents/versions, payment and refund receipts, then deletes leaf-first (payment↔file links, files, invoices, payments, payment audit logs, DMS items, refunds, student → cascades) in one transaction and writes a student-less `student.deleted` activity line. `deleteStudentAction` purges storage after commit via `lib/storage-purge.ts` (service role; missing files are fine). UI: Settings → Danger Zone and Action ▾ → Delete Student (super admin only, type the TRV code to unlock).

### Student-specific applicable fees (029_student_fee_overrides.sql)
- `student_fee_overrides (student_id, fee_category)` holds `revised_amount` + `original_default_amount`; **applicable_fee = coalesce(revised_amount, default)**, **outstanding_balance = applicable_fee − total_received**. A revised fee is the price, never a discount (₹50,000 → ₹45,000 with ₹45,000 received = Paid, ₹0 outstanding).
- `set_student_fee_amount(p_student, p_category, p_amount, p_reason)` is the only write path (any signed-in user): refuses ≤ 0 (`INVALID_AMOUNT`), below verified + awaiting-verification received (`BELOW_RECEIVED`), excluded categories, raises after Admission dues cleared (`DUES_CLEARED`). It writes the override, mirrors it onto `student_fees.amount` (re-deriving Paid / Partial), appends `student_fee_override_audit` + a `fee.amount_revised` activity line, issues a new Admission Fee invoice version when money was received, and syncs the workflow (Gate 0 / Stage 06).
- Because the ledger mirrors the override, every existing guard (log/edit/confirm payment, overpayment, Full Payment amount, dues clearance, dashboards, roster, Overview Next Payment) uses the revised fee unchanged. `trg_student_fee_override_guard` raises `FEE_REVISED` on any other write that would drift from it; `set_admission_fee_terms` / `record_admission_payment` refuse a discount on a revised fee. Global defaults and payment rows are never written; overrides are kept (not deleted) when set back to the default, so `is_revised` is false then.
- Read model: `v_student_fee_balances` (one row per student × category) and `get_student_dms.fee_balances / fee_revisions` → `CockpitData.feeBalances / feeRevisions`; `summarizeCategory` exposes `expected` (applicable), `defaultAmount`, `isRevised`.
- Payments tab: slim progress bar + 2×3 grid of compact cards (header · Applicable Fee ✎ / Received / Remaining · footer with Dues Cleared / History (N)). Payment rows, files, verify/edit, invoices and the fee-revision audit log live in the History drawer so all six cards fit one viewport.

### Forex · Personal Expenses · multi-component payments (030_forex_personal_expenses.sql)
- New category `personal_expenses` (fee code `PERSONAL_EXPENSES`, USD $250 default, WSFX or Link Transfer, optional "Personal Expenses Receipt" task in Stage 06, so stage progress is unchanged). Active fee structures gain the item (same unlock rule as the Hostel Fee), so new enrollments snapshot it. Existing **active** students got the $250 row once (locked while their Hostel Fee is locked, otherwise due; `fee.created` with reason `030_backfill`). Completed or inactive students were left as they were. 029 overrides, `set_student_fee_amount`, `v_student_fee_balances` and the revision audit cover it unchanged.
- Payments tab is **4 cards** (2×2): Admission Fee · First Instalment (single categories) · **Second Instalment** = Second Course Fee (`second_instalment`) + Documentation Fee (`documents_processing_fee`) + TRC Fee (`trc_fee`) · **Forex** = Hostel Fee (`hostel_fee`) + Personal Expenses (`personal_expenses`). Groups are `PAYMENT_GROUPS` in `src/lib/dms.ts`, mirrored by `public.payment_group_members()`. UI labels come from `COMPONENT_LABELS`; DB display names are unchanged. A grouped card is Paid only when every component is Paid; progress counts X / 4.
- `log_combined_payment(p_student, p_group, p_components jsonb, …)` records the ticked components in one transaction as **one verified record per component** through `log_student_payment`. Every per-component guard still applies (channel, overpayment, settled, excluded, date), and any failure rolls back all of them. Unticked components are never touched. Records share `payment_transactions.payment_group_id` (on `v_payment_records`); a `payment.combined_logged` activity line lists them. The shared Payment Proof / TT Copy is uploaded once per component record, to that component's receipt task.
- New payments for grouped categories (`actions.logCategoryPayment`, `focusFee`, `logPayment`) open `GroupPaymentDrawer` with that component ticked; `actions.logGroupPayment(group)` ticks every open component. Only methods every ticked component accepts are offered (Documentation → WSFX only; Hostel → Link Transfer only).

### Georgia workflow rebuild · 6 stages / 22 steps (031_georgia_workflow_rebuild.sql)
- `countries.dms_layout` (`legacy` | `georgia_v2`) is snapshotted onto `students.dms_layout` at insert. Georgia is `georgia_v2`, and every other country keeps the legacy templates and stage locks. `dms_item_templates.layout` separates the two template sets, and codes are unique per `(layout, code)`.
- **Step = root checklist item** (`student_dms_items.step_code`). Its requirements are the non-folder items in its subtree, so one step holds many documents. `student_dms_steps` returns one row per step: required, completed and optional counts, current files, a status (completed / in_progress / pending), and a gap-free `display_number`. `get_student_dms` returns it as `steps`, along with `layout` and `requires_eqe`.
- **Numbering is never hard-coded.** `universities.requires_eqe` is derived from `excluded_doc_codes`. DTMU, TSMU and TMA exclude `EQE_APPLICATION` and `EQE_DOCUMENT`, so those steps are never provisioned and steps run 1–20. Other Georgia universities run 1–22. The UI numbers steps with `liveSteps()` (lib/dms).
- **No stage locks for georgia_v2.** `student_stage_progress` counts steps, and a stage locks only before Enrollment Activation (Gate 0). The previous-stage and admission-dues locks no longer apply, so the RPCs and the `dms_upload` storage policy open up through the view.
- **Backfill (once per provisioned Georgia student, idempotent):**
  - Items are matched by their frozen titles, then renamed, re-parented and re-ordered in place. Ids, files, storage paths, payment links and statuses are unchanged.
  - New folder containers are added for the merged steps.
  - Visa Payment Receipt moves from Stage 05 into Stage 04 Visa Application.
  - Confirmation Letter, University Receipt and the EQE items of non-EQE students are archived, not deleted, and their files stay in Documents.
  - Custom Settings items remain as extra steps.
  - Each restructure is logged as `dms.restructured`.
- **Uploads:** browser XHR to Storage with progress and abort, then `POST /api/dms/files` (engine `registerDmsFile`). Do not register files through a Server Action or `revalidatePath`.

### Georgia EQE fix · Russia workflow · layout-driven payments (032_georgia_eqe_fix_and_russia_workflow.sql)
- **Layout registry.** `dms_layouts` (`legacy` | `georgia_v2` | `russia_v1`, FK from countries / students / item templates) and `dms_layout_stages` (a layout's own stage list with `stage_kind` = `visa` | `departure`). `dms_provision` snapshots the layout's stages; `student_stage_progress` exposes `stage_kind`. UI uses `isStepLayout()`, `visaStages()` and `departureStage()` (lib/dms), never `=== "georgia_v2"` or stage numbers 4/5/6. A new country = new layout rows + templates + `payment_layout_categories` rows, no code change.
- **Georgia EQE Document** applies to every Georgia university again; only `EQE_APPLICATION` stays excluded for DTMU / TSMU / TMA. SEU / Avicenna / EW = 22 steps, DTMU / TSMU / TMA = 21. Backfill un-archives the student's archived EQE Document in place (files kept) or provisions it; logged as `dms.step_restored`.
- **Russia (`russia_v1`): 5 stages / 11 steps.** 01 Initial Processing (Initial Payment ₹50,000 · Document Collection · Application Submission) · 02 Admission & Invitation (Admission Letter · Invitation Letter · HIV Test) · 03 Documentation & Visa [visa] (10th/12th Marksheet Apostille · Visa Application · Visa Payment Receipt) · 04 Payments (Payment) · 05 Pre-Departure [departure] (Flight Ticket). Universities: CSMU, Syktyvkar, Volgograd.
- **Payments per layout.** `payment_layout_categories(layout, category, group_key, label, is_optional, allowed_channels, currency)` + `payment_groups`; `get_student_dms.payment_layout` drives the cards (`paymentPlan()` in lib/dms). Russia: Admission ₹50,000 · First Instalment ₹3,00,000 · Second Instalment card = Second Course Fee ₹3,00,000 + Hostel ₹70,000 + Medical Charge ₹40,000 (new `medical_charge`) + Documentation Fee $2,900 + Personal Expenses (optional, USD, no default). Categories a layout doesn't use are added to the student's `excluded_payment_categories` (Medical Charge for Georgia, TRC for Russia).
- **Mixed currency.** Fees in INR take INR only (`amount_usd` null); USD fees take USD + INR paid. `log_combined_payment` mixes both in one atomic call; the drawer shows one INR amount for INR components and USD + INR paid for USD components. Card totals are per currency (`totalsByCurrency`).
- **Optional components** never block completion. Setting an amount (`set_student_fee_amount`) or paying one creates its fee row (audited 0 → amount); until then the card shows "Optional · Not set".

### Travel & Visa document OCR (033_travel_visa_ocr.sql)
- **Tables.** `student_flight_tickets` and `student_visa_records`: one row per uploaded file, newest `is_current` (partial unique index), older uploads kept as history. Fields stay editable; `ocr_status` = `pending` | `extracted` | `manual` (OCR unavailable / staff-entered) | `failed`, `ocr_error` holds the readable reason, `ocr_raw_json` the model output (never sent to the browser). Flight times are **local airport times** (`timestamp` without zone) — format with `splitLocalDateTime()` (lib/travel-docs), never the IST helpers.
- **Storage.** Private `student-documents` bucket at `ocr/<student_id>/<flight_ticket|visa>/<uuid>-<name>` (policies `ocr_upload` / `ocr_read`, any signed-in user). Uploaded with `putObject` from `lib/dms-upload` (XHR progress) via `lib/ocr-upload`.
- **Writes are RPC-only** (SELECT-only RLS for clients): `register_travel_document` (idempotent per path — Retry posts the same path), `save_travel_document_ocr` (only `extracted` writes fields; `failed` / `manual` keep staff input), `update_travel_document` (logs changed field names only). Activity: `travel.ticket_*` / `visa.document_*` (`uploaded`, `scanned`, `updated`). `delete_student_permanently` returns the OCR paths for purging.
- **`POST /api/ocr/extract`** (Route Handler, not a Server Action): register → download with the user's session → Gemini (`@google/genai`, `GEMINI_OCR_MODEL` default `gemini-2.5-flash`, inline bytes, `responseJsonSchema` with nullable fields, 30 s abort) → `normaliseFields()` (real dates, IATA codes, entries) → save. Always answers with the saved record plus `warning` when details must be typed in. `GEMINI_API_KEY` missing → `manual` with a warning, never an error.
- **UI.** `TravelDocOcrCard` (components/cockpit/travel-doc-ocr.tsx): Travel tab below Travel Profile (`tab-travel.tsx`), Visa tab above Visa Processing (`tab-visa.tsx`). Upload → Read (OCR) → Done, inline Retry; edits via `updateTravelDocumentAction` (actions/travel.ts).

### Multi-leg / layover flight tickets (034_flight_ticket_segments.sql)
- **`student_flight_tickets.segments`** (jsonb array, default `[]`, check `jsonb_typeof = 'array'`): every leg in chronological order — `airline`, `flight_number`, `departure_/arrival_` `city` · `airport_code` · `datetime` (local airport time) · `terminal`, `flight_duration`, `layover_after` (null on the final leg). The 033 columns stay the journey summary: `departure_*` = first leg, `arrival_*` = final leg, `flight_number` = `"FZ446 / FZ721"`, `layover_summary` = `"1 stop · DXB (1h 25m)"` / `"Direct"`. Tickets saved before 034 keep `[]` and render as direct.
- **Writes.** `segments` travels inside `p_fields` (RPC signatures unchanged). `fn_flight_segments_clean` validates (≤ 8 legs, 3-letter IATA, real local datetimes → `INVALID_FIELD`), drops unknown keys and empty legs, nulls the last `layover_after`. `save_travel_document_ocr` 'extracted' without `segments` stores `[]` (no stale legs after a re-scan); `update_travel_document` without `segments` leaves the legs untouched; `segments: null` clears them.
- **OCR.** Gemini schema has `segments[]`; `normaliseSegments()` (lib/ocr) cleans each leg and `summaryFromSegments()` (lib/travel-docs) derives the summary columns. Same helper derives the summary when staff edit legs.
- **UI.** `FlightBoardingPass`: ≤ 1 leg = the 033 single-row pass; > 1 leg = `Airline · FZ446 → FZ721` + `N Stop(s)` pill, stacked leg rows (Leg badge, endpoints, duration) and a `Layover in Dubai (DXB) · 1h 25m` pill between legs. Edit Flight: "Add connecting leg" turns a direct ticket into legs; with legs the route fields are derived and hidden. Veco `get_student_travel_and_visa` returns `legs[]` and `stops`.

### Remove (soft-archive) ticket / visa (035_archive_travel_document.sql)
- **`archive_travel_document(p_student_id, p_doc_type)`** (SECURITY DEFINER, any signed-in user): sets `is_current = false, updated_by, updated_at` on the student's current ticket / visa row; the row and its storage file are kept (history), and `travel.ticket_removed` / `visa.document_removed` is logged. Idempotent: with nothing current it logs nothing and still returns `{ archived: true, record_id: null, file: null }`. `delete_student_permanently` still purges archived files.
- **Path.** `POST /api/ocr/archive` `{ studentId, docType }` → `archiveTravelDocument()` (workflow-engine) → RPC. Client helper `archiveScan()` (lib/ocr-upload).
- **UI.** The card header's `Delete` (in `TravelDocRecordActions`, replaces `Upload New`) asks "Remove this flight ticket / visa so you can upload a new one?", then clears the record locally (empty upload bar), stops any scan in flight, and refreshes; removed ids are never re-adopted from a stale refresh. A re-scan of an archived record is not offered.

### Visa start date / Valid From (036_visa_start_date.sql)
- **`student_visa_records.start_date`** (date, nullable): the first day the visa is usable, distinct from `issue_date` (Date of Issue) and `expiry_date` (Valid Until). Existing rows stay untouched (null). `fn_travel_doc_fields('visa')` now lists it, so `save_travel_document_ocr` / `update_travel_document` (signatures unchanged) persist it through `fn_travel_doc_apply`; an impossible date raises `INVALID_FIELD`, `''` clears it, flight tickets ignore it.
- **OCR / Veco.** Gemini's visa schema + prompt keep the three dates apart (never copy the issue date into `start_date`); `normaliseFields` validates it like the other dates. `get_student_travel_and_visa` returns `start_date_valid_from`.
- **Validity.** `visaValidity()` opens the window on `start_date`, falling back to `issue_date` for older records: `Valid · Nd left` (emerald) · `Expires in Nd` (amber, ≤ 30 d) · `Expired` (rose) · `Not yet valid` (blue).
- **UI.** Both cards share `DocActionBar` (travel-doc-ocr.tsx). Travel & Flight = boarding-pass hero (airline + PNR badge, route panel, Passenger / Ticket / Baggage tiles) + Travel Profile footer. Visa Record = identity strip (country, type badge, validity pill, Visa No.) + Issue → Start → Expiry timeline + details footer. Edit Visa dialog has `Start Date (Valid From)` between Issue and Expiry.

### Passport Status options · CRM-wide UI updates (037_passport_status_options.sql)
- **`students.passport_status`** now accepts `no_passport | applied | active | renewal_required` (null = not recorded). Legacy `pending` rows were remapped to `no_passport` once (triggers silenced for the remap only, so no synthetic audit rows); `pending` stays accepted by the CHECK so an older client never fails a save. Idempotent; no workflow, DMS, payment or activity row changes.
- **App.** `PASSPORT_STATUSES` (schemas/student.ts) is the only option list (No Passport · Applied · Active · Renewal Required). `normalizePassportStatus()` maps any stored/legacy value (pending · not updated → No Passport, valid → Active, expiring soon · expired → Renewal Required) for badges, selects and Veco; the zod schemas normalise on input too.
- **Master sheet stage rule (display only).** `loadRoster()` sets `passportBlocked = activated && (no_passport | renewal_required)`. `/students` shows a rose **No Passport** pill (sub-line "Renewal Required" / "Passport not available") instead of the workflow stage; Applied / Active shows the real stage + step again; before activation the Pending Activation display is unchanged. `student_dms_steps` / items / checklists / history are never touched. The **Stage** filter (beside Country / University, `?stage=` supported) lists the effective stages present (Pending Activation, No Passport, workflow stages, Completed, On Hold…) with counts and combines with search, Country, University and the KPI cards.
- **Contacts.** The Guardian row is now **Alternative Number** (`students.alternate_phone`), the only alternative contact field (the separate "Alternative mobile" input is gone). `guardian_name` / `guardian_phone` are never written or cleared; displays fall back to `guardian_phone` when `alternate_phone` is empty, and a differing legacy guardian contact stays visible read-only.
- **Dates.** UI shows Indian **DD/MM/YYYY** (`formatDateIN`) and **DD/MM/YYYY, hh:mm AM/PM** IST (`formatDateTimeIN`); `formatDate` / `formatDateTime` / `formatShortDateTime` are aliases, travel-doc dates and Veco answers follow it. Every date field uses `IndianDateInput` / `IndianDateTimeInput` (components/ui/indian-date-input.tsx): masked DD/MM/YYYY text + portalled Monday-first calendar; values stay ISO `YYYY-MM-DD` / `YYYY-MM-DDTHH:mm` in form state, actions and the DB.
- **Payment loggers.** USD and INR sit side by side (`UsdInrRow`, `MoneyInput` h-9 with `$` / `₹`, components/cockpit/payment-fields.tsx). Each logger has a **Forex** button opening `InPlaceForexModal` (components/forex/in-place-forex-modal.tsx): live `/api/forex/rates` quote, custom rate override, +1 markup, optional Processing ₹250 + SWIFT ₹1,530; **Apply to Payment** writes only the amount fields (USD only when converting from USD) — no navigation, every other form value is kept. Esc/Tab are captured so the drawer underneath stays open.
- **Russia (country code RU) only:** the loggers show `RemainingBreakdown` per component — Applicable · Previously Paid (verified + awaiting) · Amount Being Received · Remaining = max(0, applicable − previous − receiving), live; status pill Paid only at 0 remaining, else Partially Paid / Pending. Each entry is still a new payment record (never overwrites); the DB's existing fee status logic is unchanged. Georgia payment logic is untouched.

### NEET Scorecard records (038_student_neet_records.sql)
- **Tables.** `student_neet_records` — one current record per student (unique `student_id`): `candidate_number`, `application_number`, `total_marks_obtained` (text, as printed: `540` or `540 / 720`), `all_india_rank`, `category`, the original file (`storage_path`, `file_name`, `mime_type`, `file_size`), `ocr_confidence` (jsonb, 0–1 per field), `ocr_raw_json` (never sent to the browser), `needs_review` (true while any of the five fields is blank), `uploaded_by`, `updated_by`. `student_neet_history` — append-only audit (`action` = `uploaded` | `replaced` | `edited`, snapshot of the five fields, `changed_fields`, the file + `previous_*` file metadata on a replacement, `actor_id`); a `BEFORE UPDATE` trigger raises `IMMUTABLE`, rows only go with the student (cascade). SELECT-only RLS (`is_staff()`), like 033.
- **Storage.** Same private bucket and `ocr/` prefix: `ocr/<student_id>/neet_scorecard/<uuid>-<name>` (038 recreates `ocr_upload` with the extra folder; `ocr_read` already covers it). Files are never deleted — a replaced scorecard stays downloadable from history. `delete_student_permanently` returns current + replaced scorecard paths.
- **Writes are RPC-only:** `save_neet_scorecard(p_student, p_path, p_name, p_mime, p_size, p_fields, p_confidence, p_raw)` — first upload (`uploaded`) or replacement (`replaced`); validates path/mime/size (≤ 15 MB)/stored object, refuses a file that was already replaced, and treats a re-save of the current file (retry) as an edit. `update_neet_record(p_student, p_fields)` — logs `edited` with changed fields only (no-op = no log). Values: whitespace collapsed, `''` → null, > 60 chars → `INVALID_FIELD`. Activity: `neet.scorecard_uploaded` · `neet.scorecard_replaced` · `neet.record_updated`. Engine: `saveNeetScorecard` / `updateNeetRecord` → actions/neet.ts.
- **OCR.** `POST /api/ocr/extract` with `docType: "neet_scorecard"` is **read-only**: downloads with the user's session → `extractNeetScorecard()` (lib/ocr; each field is `{ value, confidence }` + `is_neet_scorecard`) → `normaliseNeet()` / `cleanNeetValue()` (lib/neet): a value that is not shaped like the field becomes null, never "fixed". Answers `{ fields, confidence, review, warning }`; `review` = blank or below `NEET_REVIEW_THRESHOLD` (0.85). OCR failure / missing key still answers ok with empty fields + warning so staff can type the values.
- **UI.** Student Profile tab order: Overview · Stages · Payments · Documents · Visa · Travel · Activity · **NEET** · Settings. `tab-neet.tsx`: drag-and-drop / click upload → Uploading → Reading → inline **Review & Save** (subtle amber "Needs review" on blank / low-confidence fields until edited) → **Save NEET Record**. Saved record: five tiles, Complete / Needs review pill, Preview (60-second signed URL modal + open in new tab), Download, Edit, **Replace Scorecard** (drop on the card works too). **Upload & Update History** (collapsible timeline): action, actor, file links (current + previous), changed values, `DD/MM/YYYY, hh:mm AM/PM IST`.

### NEET Credentials (039_student_neet_credentials.sql)
- **Tables.** `student_neet_credentials` — one row per student (unique `student_id`, cascade): `candidate_name`, `application_number`, `email`, `registration_number`, and the NEET portal password **only** as `password_ciphertext` + `password_iv` + `password_auth_tag` (base64) + `password_key_version` (all three parts present together or not at all). `student_neet_credentials_audit` — immutable (`created` · `updated` · `password_revealed`, `changed_fields` = field **names** only, `actor_id`); a trigger refuses UPDATE, and DELETE unless the student is being deleted (cascade).
- **No client access to the credentials table** (no grant for anon/authenticated, RLS with no policy; deliberately not in `src/types/database.ts` Tables), so PostgREST, the browser, analytics, Finance exports and Veco (fixed sources, lib/veco-tools.ts) can never read it. The audit table is SELECT-only for signed-in users.
- **RPCs:** `get_neet_credentials(p_student)` → safe JSON (`candidate_name`, `application_number`, `email`, `registration_number`, `has_password`, `created_at`, `updated_at`, `updated_by`, `updated_by_name`) — read by `loadCockpit()` as `neetCredentials`. `save_neet_credentials(p_student, p_fields, p_password)` — upsert; `p_password` null keeps the stored password, else `{ciphertext, iv, auth_tag, key_version}` (validated shape); cleans fields (whitespace, `''` → null, Name ≤ 120, Email valid ≤ 254, numbers ≤ 60 → `INVALID_FIELD`); logs `created` / `updated` (audit) + activity `neet.credentials_created` / `neet.credentials_updated` with field names only; a no-op logs nothing. `reveal_neet_credential_secret(p_student, p_actor)` — **service_role only**; requires an active profile, logs `password_revealed`, returns the encrypted parts.
- **Encryption** (`src/lib/neet-credentials.ts`, `server-only`): AES-256-GCM, 32-byte key from `NEET_CREDENTIALS_KEY` (64 hex chars, server env, never `NEXT_PUBLIC_`; generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`), fresh random 12-byte IV per save, 16-byte tag, the student id bound as AAD (a ciphertext copied to another student fails). Missing / malformed key → `CONFIG_MISSING` with an admin message; there is no plaintext fallback. Key version 1 = `NEET_CREDENTIALS_KEY`; a rotation would add `NEET_CREDENTIALS_KEY_V<n>`. Losing the key makes saved passwords unrecoverable (re-enter them).
- **Engine / actions:** `saveNeetCredentials` (Zod → encrypt → user-scoped RPC) → `saveNeetCredentialsAction`. `revealNeetCredentialPassword(studentId)` (actions/neet.ts) runs `requireStaff()` then `revealNeetPassword(studentId, staff.id)` — the **one deliberate admin-client RPC on behalf of a user**, so the ciphertext never reaches a user-token endpoint; it checks the key before the audited call, decrypts on the server and returns the plaintext to the caller only (never logged, cached or revalidated).
- **UI** (`components/cockpit/neet-credentials-card.tsx`, rendered in `tab-neet.tsx` directly below the NEET Scorecard card): 2-column form — Candidate Name · Application Number · Email · Password · Registration Number. The password box is empty with a `••••••••` placeholder when one is saved; leaving it untouched keeps the stored password. The eye toggle unmasks typed text, or reveals the saved password via the action (audited) into local state; it is dropped on Hide, after 30 s, on save and on unmount. **Save Credentials** / **Update Credentials** (disabled until something changed) and `Last updated DD/MM/YYYY, hh:mm AM/PM IST by <name>`.
- **Tests:** `npm run test:db` (039 block: RLS, reveal grants, audit immutability, cascade) and `npm run test:unit` (`tests/finance-neet.test.mjs`: AES-GCM round-trip / tamper / wrong student / missing key, and the Finance Master ledger cases).

### Courier & Document Tracking (040_courier_tracking.sql)
- **Tables (additive; no existing table touched).** `student_courier_shipments` — one row per parcel (many per student; a re-dispatch is a **new** parcel, older parcels + timelines are never overwritten; unique per student + courier + tracking number → `DUPLICATE_TRACKING`): `courier_slug` (`bluedart` · `dtdc` · `delhivery` · `india_post` · `dhl` · `fedex` · `aramex` · `xpressbees` · `trackon` · `professional_courier` · `other`), `courier_name`, `tracking_number` (whitespace stripped, upper-case, indexed), `dispatch_date`, `origin`, `destination`, `notes`, `tracking_provider` (`ship24` | `17track` | `manual`), `external_tracker_id` (Ship24 `trackerId` / 17TRACK `number[:carrier]`; kept once known so a parcel is never re-registered), `status_bucket` (`awaiting_pickup` · `in_transit` · `out_for_delivery` · `delivered` · `tracking_issue` · `pending_sync`), `status_source` (`api` · `manual` · `none`), provider fields (`provider_status_text/code`, `latest_location`, `latest_event_at`, `expected_delivery_date`, `delivered_at` — written only from provider data, never invented), sync fields (`last_synced_at`, `last_sync_attempt_at`, `last_sync_error`, `consecutive_failures`, `polling_stopped`, `raw_provider_payload` — never returned by `fn_courier_row`). `student_courier_shipment_documents` — 1..20 documents per parcel: `student_dms_item_id` (ON DELETE SET NULL; name / stage snapshotted) or `is_custom`. `student_courier_events` — timeline, `UNIQUE (shipment_id, event_fingerprint)`, `source` api | manual, append-only (UPDATE → `IMMUTABLE`). SELECT-only RLS (`is_staff()`); cascade from `students`, so `delete_student_permanently` needs no change (no storage objects).
- **RPCs** (SECURITY DEFINER; each returns the parcel with `documents` + `events`): `create_courier_shipment(p_student, p_shipment, p_documents)` (activity `courier.shipment_created`); `begin_courier_refresh(p_shipment)` → `{ proceed, reason, shipment }` — **60 s cooldown** (`COOLDOWN`), `proceed = false` once `polling_stopped`; `record_courier_sync(p_shipment, p_result)` → `{ ok, inserted_events, shipment }`; `add_manual_courier_update(p_shipment, p_status, p_title, p_location, p_event_at, p_note)` (activity `courier.manual_update`); `apply_courier_webhook(p_provider, p_external_id, p_tracking_number, p_result)` — **service_role only**. Shared `fn_courier_apply`: events inserted `on conflict do nothing`; a value the provider did not send keeps the previous API value; a newer manual milestone keeps its status until the API reports something newer (or Delivered); `delivered` sets `polling_stopped`; a failed sync only stamps `last_sync_error` / `consecutive_failures` (status and history untouched); a status change from the API logs `courier.status_changed`. Manual updates never write `provider_*` / `delivered_at` (manual Delivered still stops polling).
- **Providers** (`src/lib/courier/`, server-only except `model.ts` / `carriers.ts`): `CourierProvider` (`register` / `refresh`, never throw). `Ship24Provider` — `POST /public/v1/trackers/track` once, then `GET /public/v1/trackers/{trackerId}/results` (no new shipment credit); parses `events[]` (`eventId`, `status`, `occurrenceDatetime`, `location`, `statusCode`, `statusMilestone`), `shipment.statusMilestone`, `originCountryCode` / `destinationCountryCode`, `delivery.estimatedDeliveryDate`, `statistics.timestamps.deliveredDatetime`. `SeventeenTrackProvider` — header `17token`, v2.4 `POST /register` (`-18019901` already registered → just read) and `POST /gettrackinfo`; parses `track_info.latest_status`, `latest_event`, `time_metrics.estimated_delivery_date`, `milestone[]`, `tracking.providers[].events[]` (a scan listed by two providers is kept once). `registry.ts` — Ship24 (`SHIP24_API_KEY`) → 17TRACK (`SEVENTEENTRACK_API_KEY`); the next provider is tried only on quota / rate limit (Ship24 402 · 403 quota · 422 subscription · 429; 17TRACK `-18019907` / `-18019908` / 429); no key → `PROVIDER_NOT_CONFIGURED` with no network call. Times without an offset are read as UTC. Fingerprints (`fingerprint.ts`): `ship24:id:<eventId>`, else `sha256(provider | UTC time | code | title | location)` normalised, so polls, webhooks and retries dedupe. `carriers.ts`: official tracking pages, deep links only where the carrier supports them (`carrierTrackingUrl`), free public Ship24 / 17TRACK links (`universalTrackingUrls`); provider courier codes are null (auto-detect) unless verified (17TRACK FedEx `100003`).
- **Webhook** `POST /api/webhooks/courier[?provider=ship24|17track]` (public in `lib/supabase/proxy.ts`; the signature is the auth): Ship24 `Authorization: Bearer <SHIP24_WEBHOOK_SECRET>`; 17TRACK header `sign` = sha256(`<raw body>/<SEVENTEENTRACK_API_KEY>`) — both constant-time. Applies via `applyCourierWebhookUpdate` (service role, a system job). 200 also for unknown trackers; 401 bad signature; 503 not configured; 500 DB error (provider retries).
- **Engine / actions:** `createCourierShipmentRecord` · `beginCourierRefresh` · `recordCourierSync` · `logManualCourierUpdate` · `applyCourierWebhookUpdate` (workflow-engine.ts). `lib/courier/service.ts` orchestrates (create → register; begin → provider → record). Server Actions (`actions/courier.ts`): `createCourierShipment` (returns `{ shipment, tracking: { mode: live | manual | error } }` — the parcel is saved even when tracking is unavailable), `refreshCourierShipment`, `addManualCourierUpdate`. Read model: `loadCourierTracking(studentId, dms?)` (`lib/courier/loader.ts`) → `{ shipments, trackableDocuments, liveProviders }`.
- **Trackable documents** (`src/lib/courier-documents.ts`, plain): `classifyTrackableDocuments({ items, files, templateCodes, dispatches })` — template **code** first (`TRACKABLE_CODE_RULES`; every georgia_v2 / russia_v1 code is decided, the rest are in `DIGITAL_ONLY_CODES`), then exact legacy **title** (`TRACKABLE_TITLE_RULES`), then keywords (exclusions first). Skips folders, archived and Not Applicable items (minor-only / non-Goa / DMD-only rules apply automatically). Name Diversion offers its people (`NAME_DIVERSION:child` …). Each document carries `dms_item_id`, stage, category, `apostilled`, current CRM `files` (preview / download via the existing signed-URL route; never re-uploaded) and earlier `dispatches`. Trackable codes — **Georgia:** STUDENT_PASSPORT · CLASS_10_MARKSHEET · CLASS_12_MARKSHEET · CLASS_12_LEAVING_CERTIFICATE · BIRTH_CERTIFICATE · INVITATION_LETTER · FINANCIAL_SPONSOR · NAME_DIVERSION · UNDERTAKING · VISA_NOC · POWER_OF_ATTORNEY · LETTER_OF_AUTHORITY · BIRTH_CERTIFICATE_APOSTILLE · VISA_RECEIVED · TRC · NOC_UNIVERSITY. **Russia:** STUDENT_PASSPORT · CLASS_10/12_MARKSHEET · CLASS_12_LEAVING_CERTIFICATE · BIRTH_CERTIFICATE · INVITATION_LETTER · HIV_TEST · CLASS_10/12_MARKSHEET_APOSTILLE.
- **Env (server-only, all optional):** `SHIP24_API_KEY`, `SHIP24_WEBHOOK_SECRET`, `SEVENTEENTRACK_API_KEY` (also verifies 17TRACK pushes); webhooks also need `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY`. Webhook URL: `https://<host>/api/webhooks/courier?provider=ship24` / `?provider=17track`.
- **Tests:** `npm run test:db` (040 block: idempotency, validation, RLS, cooldown, dedupe, manual vs API precedence, delivered stop, webhook RPC grants, cascade) and `npm run test:unit` (`tests/courier-tracking.test.mjs`; `tests/ts-paths.mjs` resolves `@/` + extensionless imports for type-stripped TS).

### Finance Master (`/finance/master`)
- **Paid-records-only ledger — never a receivables / Pending list. No new tables or migrations.** `loadFinanceMaster()` (`lib/finance-master.ts`) reads the actual saved records first: `v_payment_records` in the seven master categories with `status <> 'rejected'` (`logged` = pending_verification, `confirmed` = verified; Payments-tab saves are confirmed on save). Only the students owning at least one of them (`payingStudentIds`) are then read from `v_student_overview` + `v_student_fee_balances` (chunks of 150 ids). `buildMasterStudents` (pure, `lib/finance-master-model.ts`) never emits a student without a logged record; fee balances only say whether a component applies (025/032) / is billed and settled (Paid vs Partial) and never create a row or a value. The same model feeds the tables and the Excel export, so the export always equals the screen.
- **Hard rules:** a student is a row on a sheet only with ≥1 logged record in that sheet's categories (`sheetRows`); an unlogged component on an included student shows a quiet `—` (blank in Excel); no `Pending` label, pill, row, counter, filter option or Excel text exists anywhere. Empty sheets show a clean empty state (`No … payments recorded yet.`), or the filtered empty state with **Reset filters** when filters hide existing rows.
- **Bundled payments already have a group id (030):** `log_combined_payment` stamps one `payment_transactions.payment_group_id` on the per-component records of one transfer, each record holding only its own allocated USD/INR. Summing records therefore never double-counts. Historical records without a group id are merged into one transaction only when student + `paid_on` + non-empty reference + channel + mode + method all match and the categories differ; otherwise each stays its own row.
- **Two sheets.** (1) **Admission Fee & First Instalment** (`admission_fee`, `first_instalment`): STUDENT | APF (Amount · Date · Mode) | 1ST INSTALMENT (USD · INR · Date · Mode). (2) **Second Instalment** = five categories: *Course & Processing* (`second_instalment` + `documents_processing_fee` + `trc_fee`, consolidated) + `hostel_fee` + `personal_expenses`. (The former Accommodation sheet is gone; its two categories live here.)
  - *Consolidated Sheet* (default): one row per student with ≥1 logged record in any of the five — STUDENT (sticky left) | COURSE & PROCESSING | HOSTEL FEE | PERSONAL EXPENSES, each USD · INR · DATE (latest) · MODE (`Multiple` when modes differ). Course & Processing carries chips of only the logged components (`Course · Docs · TRC`). `consolidatedRow` / `summarize`.
  - *Separate Payments*: one row per **actual** transaction (`studentTransactions`; no synthetic rows) of students who paid separately (`isSeparatePayer`): excluded with no transaction, or with exactly one transaction that is purely Course & Processing and covers every applicable, billed course component (one consolidated transfer); included otherwise (a subset, a Hostel / Personal Expenses transfer, or 2+ transfers), showing every one of their transactions. Columns: Student Name · Payment Components · USD · INR · Payment Date · Payment Mode · Transaction Reference · Status (`Paid` = all records verified, `Awaiting` = any logged). Empty: `No separate payments recorded yet.`
- **Row status** (`rowStatus`, filter only): Awaiting = every record awaiting verification; Paid = every applicable, billed component settled in `v_student_fee_balances`; Partial otherwise. Separate Payments filters Paid / Awaiting.
- **Filters** are independent per sheet / sub-view (Search · Country · University · Intake · Payment status · Payment date · Reset); filter options come only from students on the view. Header pill: `Showing N students · R payment records` (Separate: `N transactions · M students`). **Filtered Total** footers sum the logged USD / INR of the filtered rows across all pages (each record once) — identical to the Excel column SUM.
- **Export Excel** (`lib/finance-master-export.ts`, `exceljs` loaded on click) writes the active view's exact filtered rows (Sheet 1, Second Instalment Consolidated, or Separate Payments): two-row grouped header, unlogged cells blank, `dd/mm/yyyy` dates, `"$"#,##0.00` USD, lakh-grouped `₹` INR, frozen header, autofilter, and a Total row (`SUM` formula whose cached result is the on-screen Filtered Total). File: `Finance_Master_<Sheet>_DD-MM-YYYY.xlsx`.
- **Tests:** `npm run test:unit` (`tests/finance-neet.test.mjs`) builds cohorts through `buildMasterStudents` and covers: no payment → on no sheet; APF only → Sheet 1 only; separate Documentation Fee → Consolidated + Separate; no separate transfer / one consolidated transfer → not Separate; Hostel-only student among unpaid ones; multiple transfers summed once; empty states.

### Visa Management / Command Centre (`/visa`)
- **No new tables or migrations.** `/visa` is a read-model over the rows the Student Profile already owns: `student_stage_progress` (`stage_kind` = visa | departure), `student_dms_steps`, `student_dms_items`, `student_visa_records` (current row). `loadVisaBoard()` (`lib/visa.ts`) fetches them set-based (chunks of 120 students), `deriveVisa()` (`lib/visa-model.ts`, plain module shared by server and client) turns them into phase, journey nodes, pending documents and next action. Nothing is stored separately, so the profile and this page can never disagree.
- **Layout-driven.** Journey nodes = the visa stages' numbered steps (Georgia: Visa Document · Visa Application · Visa Received; Russia: apostille · Visa Application · Visa Payment Receipt + a synthetic "Visa Issued" milestone because Russia has a single visa stage) + the departure stage. Never hardcode stage numbers. Phase: `pending_activation` → `not_started` → `preparing` → `awaiting` → `approved`; approved = a current visa record exists, or (several visa stages) the last one is complete.
- **Pending documents** are counted items of the visa stages; payment documents (e.g. Visa Payment Receipt) are listed as "via Payments" and link to the Payments tab.
- **Work happens in the drawer** (`?student=<id>`): `loadCockpit()` + `VisaCockpitHost` mounts the profile's own `TravelDocOcrCard` and `VisaProcessing` (checklist, uploads, apostilles) in a `CockpitContext` + `UploadProvider`. Uploads therefore go through the same central repository, `/api/dms/files` route and Server Actions as the profile (those revalidate `/visa` too). Profile-navigation actions inside those components deep-link to `/students/<id>?tab=…`.
- **UI.** `components/visa/`: dark overview hero (funnel tiles double as status filters, proportional pipeline bar, per-country split, approval ring, secondary metrics), filter pills (Country, University, Visa stage, Visa status, Pending docs) + search, compact 5-column rows with an animated `MiniTrack`, and an animated vertical journey timeline in the drawer. Motion classes `visa-*` live at the end of `globals.css` (reduced-motion handled globally). Default sort: awaiting → preparing → not started → locked → approved, then most pending documents.
