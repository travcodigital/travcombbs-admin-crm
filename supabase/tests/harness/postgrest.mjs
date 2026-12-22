// A small PostgREST for tests: turns the HTTP requests supabase-js really sends into SQL on a PGlite database, as the
// `authenticated` role with RLS and the crm pre-request hook. Column / table / function errors come from Postgres itself.
// It covers the read syntax the app uses and THROWS on anything else, so a query is never silently half-tested.
import { readSchema } from './migrated-db.mjs';

const ident = (name) => {
  if (!/^[A-Za-z_]\w*$/.test(name)) throw new Error(`test PostgREST: unsupported identifier "${name}"`);
  return `"${name}"`;
};
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;

/** Splits on commas outside parentheses and double quotes. */
function splitTop(text) {
  const out = []; let depth = 0, quoted = false, part = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === '\\') { part += c + text[++i]; continue; }
    if (c === '"') quoted = !quoted;
    if (!quoted && c === '(') depth++;
    if (!quoted && c === ')') depth--;
    if (c === ',' && !depth && !quoted) { out.push(part); part = ''; } else part += c;
  }
  if (part) out.push(part);
  return out;
}
const unquote = (v) => (/^".*"$/s.test(v) ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v);

function column(spec) {
  const [, alias, path] = /^(?:(\w+):(?!:))?(.+)$/.exec(spec.trim());
  const [name, ...rest] = path.split(/(->>?)/);
  let sql = ident(name);
  for (let i = 0; i < rest.length; i += 2) sql += `${rest[i]}${literal(rest[i + 1])}`;
  return rest.length || alias ? `${sql} as ${ident(alias ?? rest.at(-1))}` : sql;
}
const selectList = (text) => splitTop(text).map((c) => (c.trim() === '*' ? '*' : column(c))).join(', ');

const COMPARE = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
function condition(col, expression) {
  let rest = expression; let not = '';
  if (rest.startsWith('not.')) { not = 'not '; rest = rest.slice(4); }
  const op = rest.slice(0, rest.indexOf('.')); const raw = rest.slice(op.length + 1);
  if (COMPARE[op]) return `${not}(${ident(col)} ${COMPARE[op]} ${literal(raw)})`;
  if (op === 'like' || op === 'ilike') return `${not}(${ident(col)} ${op} ${literal(raw.replaceAll('*', '%'))})`;
  if (op === 'is' && /^(null|true|false)$/.test(raw)) return `${not}(${ident(col)} is ${raw})`;
  if (op === 'in') {
    const values = splitTop(raw.replace(/^\(|\)$/g, '')).map((v) => literal(unquote(v)));
    return `${not}(${values.length ? `${ident(col)} in (${values.join(', ')})` : 'false'})`;
  }
  throw new Error(`test PostgREST: unsupported filter ${col}=${expression}`);
}
const orGroup = (text) => `(${splitTop(text.replace(/^\(|\)$/g, '')).map((term) => {
  if (/^(and|or|not)\W/.test(term)) throw new Error(`test PostgREST: unsupported nested logic ${term}`);
  const dot = term.indexOf('.');
  const value = term.slice(dot + 1).replace(/^(\w+)\.(".*")$/s, (_, op, v) => `${op}.${unquote(v)}`);
  return condition(term.slice(0, dot), value);
}).join(' or ')})`;
const orderBy = (text) => text.split(',').map((o) => {
  const [col, ...flags] = o.split('.');
  return ident(col) + flags.map((f) => ({ asc: ' asc', desc: ' desc', nullsfirst: ' nulls first', nullslast: ' nulls last' })[f] ?? (() => { throw new Error(`test PostgREST: order ${o}`); })()).join('');
}).join(', ');

/** `fetch` for createClient(url, key, { global: { fetch } }). `userId()` is the signed-in user; `calls` records what was asked. */
export function createPostgrestFetch(db, userId, calls = new Set()) {
  let queue = Promise.resolve(); // PGlite is one connection: one request at a time.
  let schema = null;
  const reply = (status, body, headers = {}) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

  async function answer(url, method, headers, body) {
    const path = url.pathname.replace(/^\/rest\/v1\//, '');
    if (path === url.pathname) throw new Error(`test PostgREST: unexpected request ${url.pathname}`);
    schema ??= await readSchema(db);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [userId()]);
    await db.exec('set role authenticated');
    try {
      await db.query('select public.fn_crm_pre_request()');
      if (path.startsWith('rpc/')) {
        const name = path.slice(4); calls.add(`rpc ${name}`);
        const args = method === 'POST' ? JSON.parse(body || '{}') : Object.fromEntries(url.searchParams);
        const given = Object.keys(args);
        const match = (schema.rpcs.get(name) ?? []).some((f) => given.every((a) => f.args.includes(a)) && f.required.every((a) => given.includes(a)));
        if (!match) return reply(404, { code: 'PGRST202', message: `Could not find the function public.${name}(${given.join(', ')}) in the schema cache`, details: null, hint: null });
        const list = given.map((a) => `${ident(a)} := ${args[a] === null ? 'null' : literal(typeof args[a] === 'object' ? JSON.stringify(args[a]) : args[a])}`).join(', ');
        const kind = (await db.query("select proretset s from pg_proc where proname=$1 and pronamespace='public'::regnamespace limit 1", [name])).rows[0];
        const sql = kind.s ? `select coalesce(json_agg(t), '[]')::text j from public.${ident(name)}(${list}) t` : `select to_json(public.${ident(name)}(${list}))::text j`;
        return reply(200, JSON.parse((await db.query(sql)).rows[0].j));
      }
      if (method !== 'GET' && method !== 'HEAD') throw new Error(`test PostgREST: ${method} ${path} (loaders must only read)`);
      calls.add(path);
      if (!schema.relations.has(path)) return reply(404, { code: 'PGRST205', message: `Could not find the table 'public.${path}' in the schema cache`, details: null, hint: null });
      const where = []; let columns = '*', order = '', limit = '', offset = '';
      for (const [key, value] of url.searchParams) {
        if (key === 'select') columns = selectList(value);
        else if (key === 'order') order = ` order by ${orderBy(value)}`;
        else if (key === 'limit') limit = ` limit ${Number(value)}`;
        else if (key === 'offset') offset = ` offset ${Number(value)}`;
        else if (key === 'or') where.push(orGroup(value));
        else where.push(condition(key, value));
      }
      const from = ` from public.${ident(path)}${where.length ? ` where ${where.join(' and ')}` : ''}`;
      const rows = JSON.parse((await db.query(`select coalesce(json_agg(t), '[]')::text j from (select ${columns}${from}${order}${limit}${offset}) t`)).rows[0].j);
      const counted = /count=exact/.test(headers.get('Prefer') ?? '');
      const total = counted ? (await db.query(`select count(*)::int n${from}`)).rows[0].n : '*';
      const range = { 'Content-Range': `${rows.length ? `0-${rows.length - 1}` : '*'}/${total}` };
      if (/pgrst\.object/.test(headers.get('Accept') ?? '')) {
        return rows.length === 1 ? reply(200, rows[0], range) : reply(406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: `The result contains ${rows.length} rows`, hint: null });
      }
      return reply(200, rows, range);
    } catch (e) {
      if (!e.code || !/^[0-9A-Z]{5}$/.test(e.code)) throw e;
      return reply(e.code === '42501' ? 403 : 400, { code: e.code, message: e.message, details: e.detail ?? null, hint: e.hint ?? null });
    } finally {
      await db.exec('reset role');
    }
  }
  return (input, init = {}) => {
    const run = queue.then(() => answer(new URL(input), (init.method ?? 'GET').toUpperCase(), new Headers(init.headers), init.body));
    queue = run.catch(() => {});
    return run;
  };
}
