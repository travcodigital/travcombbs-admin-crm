# Travco Ops Portal

Internal admission processing CRM for Travco Education. See **CLAUDE.md** for architecture, business rules and UI standards.

```bash
cp .env.example .env.local   # fill in Supabase URL + keys
npm install
npm run dev                  # http://localhost:3000
npm run test:db              # PGlite lifecycle test of supabase/migrations/001_initial_schema.sql
```

Database setup: run the migrations **in order** in the Supabase SQL Editor:
1. `supabase/migrations/001_initial_schema.sql` — schema, RLS, workflow RPCs, private storage buckets + policies, seed data
2. `supabase/migrations/002_operations_dashboard.sql` — interviews, profile fields, EQE milestone, `get_operations_dashboard()`
3. `supabase/migrations/003_workflow_refinements.sql` — EQE gate move, passport flag, profile audit, status + reschedule RPCs
