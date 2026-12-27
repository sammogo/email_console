// Project owner only: accepts the current quality gate settings.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { lockGates } from '../lib/integrity.ts';

const lock = lockGates((path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined));
writeFileSync('harness/gates.lock.json', `${JSON.stringify(lock, null, 2)}\n`);
console.log('The current gate settings are approved. Commit harness/gates.lock.json.');
