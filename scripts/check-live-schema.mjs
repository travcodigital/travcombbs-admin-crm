// Compares the LIVE Supabase project with supabase/migrations: every table / view column and every function argument the
// migrations create must exist there. This is the check for "the code was deployed but a migration was never applied"
// (036, December 2026), which no local test can see. Read-only: it downloads the API's schema description, never rows.
// Run before every deploy: npm run check:live-schema
// The Vercel build runs it with --vercel-production (vercel.json buildCommand): enforced only when VERCEL_ENV is
// "production", skipped for preview / local builds. Any failure there, including a missing key, stops the deploy.
// Needs NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY. It cannot see function bodies, RLS or triggers.
import { createMigratedDb, migrationFiles, readMigration, readSchema } from '../supabase/tests/harness/migrated-db.mjs';

if (process.argv.includes('--vercel-production') && process.env.VERCEL_ENV !== 'production') {
  console.log(`skip live schema: enforced on Vercel Production only (VERCEL_ENV=${process.env.VERCEL_ENV || 'not set'})`);
  process.exit(0);
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error('FAIL live schema: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) are required.'); process.exit(2); }

/** Three tries, so a network blip or a brief 5xx does not fail a deploy. */
async function readLiveSchema() {
  for (let attempt = 1; ; attempt++) {
    let problem;
    try {
      const response = await fetch(new URL('/rest/v1/', url), { headers: { apikey: key, ...(key.startsWith('ey') ? { Authorization: `Bearer ${key}` } : {}) }, signal: AbortSignal.timeout(20_000) });
      if (response.ok) return await response.json();
      problem = `the API answered ${response.status}`;
      if (response.status < 500 && response.status !== 429) attempt = 3;
    } catch (cause) { problem = `the API could not be reached (${cause.cause?.code ?? cause.name})`; }
    if (attempt >= 3) { console.error(`FAIL live schema: ${problem}.`); process.exit(2); }
    await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
  }
}
const live = await readLiveSchema();
const { relations, rpcs } = await readSchema(await createMigratedDb());

/** The migration that introduced a name, to say exactly what to apply. */
const source = (...names) => migrationFiles().find((f) => { const sql = readMigration(f); return names.every((n) => new RegExp(`\\b${n}\\b`).test(sql)); }) ?? 'unknown migration';
const missing = [];
for (const [table, columns] of relations) {
  const have = live.definitions?.[table]?.properties;
  if (!have) { missing.push(`${table} (table / view) · ${source(table)}`); continue; }
  for (const c of columns) if (!(c in have)) missing.push(`${table}.${c} · ${source(table, c)}`);
}
for (const [name, overloads] of rpcs) {
  const post = live.paths?.[`/rpc/${name}`]?.post;
  if (!post) { missing.push(`${name}() · ${source(name)}`); continue; }
  const have = post.parameters?.find((p) => p.in === 'body')?.schema?.properties ?? {};
  // The API describes one overload per name, so arguments are compared only when there is exactly one.
  if (overloads.length === 1) for (const a of overloads[0].args) if (a && !(a in have)) missing.push(`${name}(${a}) · ${source(name, a)}`);
}
for (const m of missing) console.log('MISSING', m);
console.log(missing.length ? `FAIL live schema: ${missing.length} item(s) missing. Apply the migrations above, in order, before deploying.`
  : `ok   live schema: ${relations.size} tables / views and ${rpcs.size} functions match the migrations`);
process.exit(missing.length ? 1 : 0);
