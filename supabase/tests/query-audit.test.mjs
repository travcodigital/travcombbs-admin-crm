// Static audit: every .from() / .rpc() / .select() / filter / insert / update in src, and every row type in
// src/types/database.ts, against the schema the migrations really create. A name that does not exist fails the run.
// Queries whose text is only known at run time are listed in RUNTIME_ONLY and must be run by loaders.test.mjs.
// Run: npm run test:db (or: node supabase/tests/query-audit.test.mjs)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createMigratedDb, readSchema } from './harness/migrated-db.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { relations, rpcs } = await readSchema(await createMigratedDb());

/** Calls whose argument is computed, counted per file and method. A new one fails until loaders.test.mjs runs it and it is added here. */
const RUNTIME_ONLY = {
  'src/lib/courier/loader.ts .select': 1, 'src/lib/cockpit.ts .select': 1, 'src/lib/affidavits/generator.ts .select': 2,
  'src/lib/visa.ts .or': 1, 'src/lib/veco-tools.ts .or': 2, 'src/lib/deleted-students.ts .or': 1,
};
const computed = new Map();

const config = ts.getParsedCommandLineOfConfigFile(path.join(root, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(String(d.messageText)); } });
const program = ts.createProgram(config.fileNames.filter((f) => !f.includes('/.next/')), { ...config.options, incremental: false });
const checker = program.getTypeChecker();
const problems = new Set(); const seen = { from: 0, rpc: 0, select: 0, column: 0, types: 0 };

const strings = (type) => (type.isUnion() ? type.types : [type]).map((t) => (t.isStringLiteral() ? t.value : null));
const literals = (node) => { const v = strings(checker.getTypeAtLocation(node)); return v.length && v.every((x) => x !== null) ? v : null; };
const COLUMN_METHODS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'not', 'order', 'contains', 'filter']);

function builderRelations(type) {
  const name = type.symbol?.name ?? type.aliasSymbol?.name ?? '';
  if (!/^Postgrest\w*Builder$/.test(name)) return null;
  return checker.getTypeArguments(type).flatMap((a) => strings(a)).filter((v) => v && relations.has(v));
}
/** "a, b, alias:col->>key" → real column names. */
const columnsOf = (select) => select.split(',').map((c) => c.trim().replace(/^\w+:(?!:)/, '').split(/->|::/)[0]).filter((c) => c && c !== '*');

for (const file of program.getSourceFiles()) {
  const rel = path.relative(root, file.fileName).split(path.sep).join('/');
  if (!rel.startsWith('src/') || rel === 'src/types/database.ts') continue;
  const report = (node, text) => problems.add(`${rel}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}  ${text}`);
  const dynamic = (node, method) => {
    const key = `${rel} .${method}`; const count = (computed.get(key) ?? 0) + 1;
    computed.set(key, count);
    if (count > (RUNTIME_ONLY[key] ?? 0)) report(node, `.${method}() has a computed argument the audit cannot read: use a constant, or cover it in loaders.test.mjs and list it in RUNTIME_ONLY`);
  };
  const visit = (node) => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const method = node.expression.name.text; const [first, second] = node.arguments;
    const receiver = checker.getTypeAtLocation(node.expression.expression);
    if ((method === 'from' || method === 'rpc') && receiver.symbol?.name === 'SupabaseClient') {
      seen[method]++;
      const names = literals(first);
      if (!names) return dynamic(node, method);
      for (const name of names) {
        if (method === 'from') { if (!relations.has(name)) report(first, `relation "${name}" does not exist`); continue; }
        const overloads = rpcs.get(name);
        if (!overloads) { report(first, `function ${name}() does not exist`); continue; }
        const argType = second && checker.getTypeAtLocation(second);
        const given = argType && !(argType.flags & ts.TypeFlags.Undefined) ? checker.getPropertiesOfType(argType).map((p) => p.name) : [];
        if (!overloads.some((f) => given.every((a) => f.args.includes(a)) && f.required.every((a) => given.includes(a)))) {
          report(first, `${name}(${given.join(', ')}) does not match ${overloads.map((f) => `(${f.args.join(', ')})`).join(' or ')}`);
        }
      }
      return;
    }
    const targets = builderRelations(receiver);
    if (!targets?.length || !first) return;
    const check = (cols) => { for (const t of targets) for (const c of cols) { seen.column++; if (!relations.get(t).has(c)) report(first, `column ${t}.${c} does not exist (.${method})`); } };
    if (method === 'select') {
      seen.select++;
      const lists = literals(first);
      if (!lists) return dynamic(node, 'select');
      for (const list of lists) check(columnsOf(list));
    } else if (method === 'or') {
      const lists = literals(first);
      if (!lists) return dynamic(node, 'or');
      for (const list of lists) check([...list.matchAll(/(?:^|[,(])(\w+)\.(?:not\.)?(?:eq|neq|gte?|lte?|i?like|is|in)\./g)].map((m) => m[1]));
    } else if (COLUMN_METHODS.has(method)) {
      const cols = literals(first);
      if (cols) check(cols); else dynamic(node, method);
    } else if (method === 'insert' || method === 'update' || method === 'upsert') {
      const type = checker.getTypeAtLocation(first);
      check([...new Set((type.isUnion() ? type.types : [type]).flatMap((t) => checker.getPropertiesOfType(t).map((p) => p.name)))]);
    }
  };
  visit(file);
}

// src/types/database.ts is hand-written: every relation, column, function and argument it promises must exist.
const typesFile = program.getSourceFile(path.join(root, 'src/types/database.ts'));
const databaseAlias = checker.getExportsOfModule(checker.getSymbolAtLocation(typesFile)).find((s) => s.name === 'Database');
const prop = (type, name) => { const s = type.getProperty(name); return s && checker.getTypeOfSymbolAtLocation(s, typesFile); };
const publicSchema = prop(checker.getDeclaredTypeOfSymbol(databaseAlias), 'public');
for (const kind of ['Tables', 'Views']) for (const table of prop(publicSchema, kind).getProperties()) {
  const have = relations.get(table.name);
  if (!have) { problems.add(`src/types/database.ts  ${kind}.${table.name} does not exist`); continue; }
  for (const c of checker.getPropertiesOfType(prop(checker.getTypeOfSymbolAtLocation(table, typesFile), 'Row'))) {
    seen.types++;
    if (!have.has(c.name)) problems.add(`src/types/database.ts  ${table.name}.${c.name} does not exist`);
  }
}
for (const fn of prop(publicSchema, 'Functions').getProperties()) if (!rpcs.has(fn.name)) problems.add(`src/types/database.ts  function ${fn.name}() does not exist`);

if (seen.from < 60 || seen.rpc < 40 || seen.select < 60) problems.add(`The audit found too few queries to be trusted: ${JSON.stringify(seen)}`);
for (const p of problems) console.log('FAIL', p);
console.log(`${problems.size ? 'FAIL' : 'ok  '} query audit: ${seen.from} from · ${seen.rpc} rpc · ${seen.select} select · ${seen.column} column uses · ${seen.types} typed columns · ${problems.size} problem(s)`);
process.exit(problems.size ? 1 : 0);
