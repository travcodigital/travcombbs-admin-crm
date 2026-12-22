import fs from 'node:fs';
import ts from 'typescript';

const CLIENTS = new URL('./supabase-clients.mjs', import.meta.url).href;

export async function resolve(specifier, context, next) {
  if (specifier === '@/lib/supabase/server' || specifier === '@/lib/supabase/admin') return { url: CLIENTS, shortCircuit: true };
  // Next serves this build to server code; Node alone would load the browser one.
  if (specifier === 'next/navigation') return next('next/dist/client/components/navigation.react-server.js', context);
  return next(specifier, context);
}

/** Full TypeScript syntax (Node's own type stripping refuses parameter properties, which src/lib/auth.ts uses). */
export async function load(url, context, next) {
  if (!url.startsWith('file:') || !/\.ts$/.test(url) || url.includes('/node_modules/')) return next(url, context);
  const { outputText } = ts.transpileModule(fs.readFileSync(new URL(url), 'utf8'), {
    fileName: url, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, inlineSourceMap: true },
  });
  return { format: 'module', source: outputText, shortCircuit: true };
}
