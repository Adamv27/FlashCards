// Minimal test runner (works on Node 16+, which lacks node:test).
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { tests } from './harness.js';

for (const f of process.argv.slice(2)) await import(pathToFileURL(path.resolve(f)).href);

let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`ok    ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${err.message.split('\n').join('\n      ')}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
