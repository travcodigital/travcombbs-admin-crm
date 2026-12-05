@AGENTS.md

# Travco Ops Portal — Internal Admission Processing CRM
Internal CRM tracking MBBS students (Georgia, Russia) from admission fee → interviews → onboarding → clearance → visa → departure.
**UI/UX quality is priority #1. Workflow guardrail correctness is non-negotiable.**

> **No RBAC / No Role Restrictions:** Every authenticated user has full access to all CRM features, including deleting students, managing payments/documents, and editing settings. Never add role-based or ownership-based access checks; require authentication (`auth.uid() IS NOT NULL`) only.
Full details (migrations 001–040, UI standard, per-feature rules): `docs/reference.md` — read the relevant section on demand, don't preload.

## Stack
Next.js 16.4 App Router (Turbopack), React 19, strict TS, Tailwind v4 (tokens in `src/app/globals.css` `@theme`), Supabase (Postgres/Auth/Storage via `@supabase/ssr`), zod v4, lucide-react, sonner, cmdk, `cn()` (clsx+tailwind-merge).
`cacheComponents` is OFF deliberately (session-scoped routes); use `loading.tsx` for skeletons.

## Commands (all must pass before reporting done)
`npm run dev` · `npm run build` · `npm run lint` · `npx tsc --noEmit` · `npm run test:db` (PGlite; applies ALL migrations) · `npm run test:unit` (Node: Finance Master model + NEET crypto + courier tracking; `tests/ts-paths.mjs` resolves `@/` imports)
- Restart dev server after editing `@theme` in globals.css. Env: copy `.env.example` → `.env.local`; `NEXT_PUBLIC_*` inlined at build. `NEET_CREDENTIALS_KEY` (64 hex, server-only) is required to save/reveal NEET passwords.

## Architecture rules
- Templates (countries, workflows, document/fee templates, universities) are snapshotted per student on insert (DB triggers). Editing a template never changes existing students. Cross-reference by stable **codes**, not ids. Never hardcode step codes in UI; use milestones.
- **All workflow/ledger mutations go through SECURITY DEFINER Postgres RPCs**, wrapped by `src/lib/workflow-engine.ts` (the ONLY mutation path: Zod → staff check → RPC with the user-scoped client → `EngineResult<T>`). Clients are SELECT-only on snapshot tables. Never call RPCs with the admin client on behalf of a user.
- Guardrail errors: SQLSTATE `P0001` + machine code in `HINT` (`GATE0_LOCKED`, `STEP_LOCKED`, `PAYMENT_REQUIRED`, `FORBIDDEN`…).
- Server Actions (`src/app/actions/`) stay thin: parse FormData → engine → revalidate → return result.
- KPIs/queues read from the same RPCs/views (`get_operations_dashboard`, `v_student_overview`, `get_student_gatekeeper_summary`, `get_student_dms`) — never recompute state separately.
- Migrations: `supabase/migrations/NNN_name.sql`, forward-only, never edit applied ones; update `src/types/database.ts` with each; extend `supabase/tests/workflow.test.mjs`.
- Auth: `src/proxy.ts` (Next 16 replaces middleware), `getStaffContext()`/`requireStaff()` in `src/lib/auth.ts`; clients in `src/lib/supabase/{client,server,admin}.ts` (admin = service role, system jobs only).

## Business rules (DB-enforced; keep UI consistent)
- Migration 026: `is_staff()`, `can_manage_payments()`, `can_manage_visa()`, `can_delete_students()` all resolve to `auth.uid() is not null`. `src/lib/permissions.ts` helpers always return true. Finance-queue verify/reject/edit/delete and visa stages are open to everyone signed in.
- Gate 0: Admission Fee (₹50,000) must be verified before stages/documents unlock. Six fixed numbered stages, sequential.
- Payments: six categories, confirmed on save from the Payments tab; Finance-queue actions are open to every authenticated user (026).
- 032: layouts (`dms_layouts`, `dms_layout_stages.stage_kind`, `payment_layout_categories`) separate countries — Georgia `georgia_v2` (22/21 steps), Russia `russia_v1` (5 stages / 11 steps, mixed INR/USD Second Instalment). Use `isStepLayout`/`visaStages`/`departureStage`/`paymentPlan`; never hardcode a layout or stage number.
- 025: per-university exceptions (`universities.excluded_doc_codes` / `excluded_payment_categories`, snapshotted onto `students`) — never clone the workflow. DTMU/TSMU/TMA skip EQE Application (EQE Document applies to all, 032) + Second Instalment; TSMU Admission Fee ₹75,000 (always read the fee, never hardcode). Georgia order via `display_order`. `delete_student_permanently` (any authenticated user; TRV-code confirm dialog stays) returns storage paths; `deleteStudentAction` purges them after commit.
- Storage is private; use 60-second signed URLs. Dates render in Asia/Kolkata via `src/lib/utils.ts` as DD/MM/YYYY (`formatDateIN` / `formatDateTimeIN`); date fields use `IndianDateInput` (Monday-first, emits ISO). Never use native `type="date"` inputs or month-name formats.
- 037: Passport Status = No Passport · Applied · Active · Renewal Required (`normalizePassportStatus` for legacy values). After activation, No Passport / Renewal Required show "No Passport" in the /students STAGE column + Stage filter (display only; never touch the workflow). Guardian field is now Alternative Number (`alternate_phone`; read-fallback `guardian_phone`).
- 038: NEET tab (between Activity and Settings): `student_neet_records` (one per student, five fields + original scorecard at `ocr/<id>/neet_scorecard/`) + immutable `student_neet_history` (uploaded · replaced · edited). Writes only via `save_neet_scorecard` / `update_neet_record`; `/api/ocr/extract` `neet_scorecard` only reads (unsure fields → null + "Needs review", never guessed).
- 039: NEET Credentials card (NEET tab, below the scorecard): `student_neet_credentials` has NO client grant (password = AES-256-GCM ciphertext/IV/tag only, encrypted in `src/lib/neet-credentials.ts` with `NEET_CREDENTIALS_KEY`; never plaintext, never a fallback) + immutable `student_neet_credentials_audit` (created · updated · password_revealed, field names only). Read via `get_neet_credentials` (safe fields + `has_password`), write via `save_neet_credentials` (null password = keep). Reveal = `revealNeetCredentialPassword` → `requireStaff()` → service-role-only `reveal_neet_credential_secret` (the one sanctioned admin-client call for a user). Never put the password or ciphertext in RSC props, logs, activity, exports or Veco.
- 040: Courier & Document Tracking — `student_courier_shipments` (1 row per parcel; re-dispatch = new parcel) + `student_courier_shipment_documents` + append-only `student_courier_events` (UNIQUE fingerprint). Writes only via `create_courier_shipment` / `begin_courier_refresh` (60 s cooldown) / `record_courier_sync` / `add_manual_courier_update`; webhooks via service-role-only `apply_courier_webhook` (`/api/webhooks/courier`, public path, signature = auth). Providers in `src/lib/courier/` (Ship24 → 17TRACK on quota only; no key → `PROVIDER_NOT_CONFIGURED`). Never fabricate provider fields/events; manual updates are `source: 'manual'` and never touch `provider_*`. Trackable docs via `classifyTrackableDocuments` (codes first, never item ids). Env: `SHIP24_API_KEY`, `SHIP24_WEBHOOK_SECRET`, `SEVENTEENTRACK_API_KEY` (server-only, optional).
- Finance Master (`/finance/master`): a **paid-records-only ledger** — loader starts from non-rejected `v_payment_records`, then reads only students owning one (`buildMasterStudents`); a student without a logged record is never a row, unlogged slots show `—`, and no `Pending` exists anywhere (UI, filters, counters, Excel). 2 tabs: Admission Fee & First Instalment · Second Instalment [Consolidated (Course & Processing = Second Course + Documentation + TRC · Hostel Fee · Personal Expenses) | Separate Payments (actual transactions only; `isSeparatePayer` excludes no-transaction students and a single consolidated course transfer)]. Bundles grouped by `payment_group_id` (030), every record counted once. Excel export (`exceljs`) = exact filtered rows + on-screen totals. Details: `docs/reference.md` → Finance Master.
- Payment loggers: USD | INR side by side + `ForexCalcButton` (in-place calculator; writes amounts only). Russia (country RU) shows the live Remaining breakdown; Georgia payment logic unchanged.

## Conventions
- Next 16: don't use `PageProps`/`LayoutProps` globals; type `params`/`searchParams` as Promises. Read `node_modules/next/dist/docs/` first.
- Never export helpers used by Server Components from a `"use client"` module. PascalCase components, kebab-case filenames.
- UI copy: "Enrollment Activation / Pending Activation" (keep internal keys `GATE0_*`, `gate0_pending`). Status pills via `<StatusBadge>`.
- UI identity: dark `bg-rail` sidebar, `bg-canvas` background, white `shadow-card` cards, accent #2563EB, Plus Jakarta Sans + JetBrains Mono `.figure` for money/IDs. Verify layouts at 1280 and 1440; never clip silently.
- Layout: routes in `src/app/(portal)/`, engine/loaders in `src/lib/`, UI in `src/components/{ui,shell,dashboard,students,cockpit,dms}/`.
