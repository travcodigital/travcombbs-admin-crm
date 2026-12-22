// npm run test:db: the three independent database checks, at the same time. Each prints as one block; any failure fails the run.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = (file) => fileURLToPath(new URL(file, import.meta.url));
const suites = {
  'query audit (src vs schema)': [here('query-audit.test.mjs')],
  'page loaders + Veco': ['--conditions=react-server', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--import', new URL('./harness/register.mjs', import.meta.url).href, here('loaders.test.mjs')],
  'workflow lifecycle': [here('workflow.test.mjs')],
};
const results = await Promise.all(Object.entries(suites).map(([name, args]) => new Promise((resolve) => {
  const started = Date.now(); const output = [];
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => output.push(d)); child.stderr.on('data', (d) => output.push(d));
  child.on('close', (code) => {
    const seconds = Math.round((Date.now() - started) / 1000);
    console.log(`\n===== ${name} (${seconds}s)\n${Buffer.concat(output)}`);
    resolve({ name, passed: code === 0, seconds });
  });
})));
console.log('\n===== test:db');
for (const r of results) console.log(r.passed ? 'ok  ' : 'FAIL', `${r.name} (${r.seconds}s)`);
process.exit(results.every((r) => r.passed) ? 0 : 1);
