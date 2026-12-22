// Shared by the database tests: a throwaway Postgres (PGlite) with every migration applied, in order.
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';

/** The parts of Supabase the migrations rely on (roles, auth, storage). */
export const supabaseStub = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage;
grant usage on schema public, auth, storage to anon, authenticated;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant execute on function auth.uid() to anon, authenticated;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
grant select, insert on storage.objects to authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
grant execute on function storage.foldername(text) to authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

export const migrationsDir = new URL('../../migrations/', import.meta.url);
export const migrationFiles = () => fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
export const readMigration = (file) => fs.readFileSync(new URL(file, migrationsDir), 'utf8');

export async function createMigratedDb() {
  const db = new PGlite();
  await db.exec(supabaseStub);
  for (const file of migrationFiles()) {
    try { await db.exec(readMigration(file)); } catch (cause) { throw new Error(`Migration ${file} failed: ${cause.message}`, { cause }); }
  }
  return db;
}

/** What the API exposes: every public table / view with its columns, every function with its overloads' argument names. */
export async function readSchema(db) {
  const columns = (await db.query(`select c.relname rel, a.attname col from pg_class c join pg_namespace n on n.oid=c.relnamespace
    join pg_attribute a on a.attrelid=c.oid where n.nspname='public' and c.relkind in ('r','v','m','p') and a.attnum>0 and not a.attisdropped order by 1, a.attnum`)).rows;
  const functions = (await db.query(`select p.proname name, coalesce(p.proargnames[1:p.pronargs], '{}') args, p.pronargdefaults::int defaults
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' and p.prorettype<>'trigger'::regtype`)).rows;
  const relations = new Map(); const rpcs = new Map();
  for (const { rel, col } of columns) relations.set(rel, (relations.get(rel) ?? new Set()).add(col));
  for (const f of functions) rpcs.set(f.name, [...(rpcs.get(f.name) ?? []), { args: f.args, required: f.args.slice(0, f.args.length - f.defaults) }]);
  return { relations, rpcs };
}
