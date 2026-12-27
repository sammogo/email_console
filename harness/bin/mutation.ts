// Makes small deliberate errors in critical code and checks that the tests notice.
import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import type { Gates } from '../lib/integrity.ts';

const { criticalCode } = JSON.parse(readFileSync('harness/gates.json', 'utf8')) as Gates;
const files = globSync(criticalCode)
  .map((path) => path.replaceAll('\\', '/'))
  .filter((path) => !path.endsWith('.test.ts'));
if (files.length === 0) {
  console.error('No critical code was found. Check "criticalCode" in harness/gates.json.');
  process.exit(1);
}
const { status } = spawnSync('npx', ['stryker', 'run', '--mutate', files.join(',')], {
  shell: true,
  stdio: 'inherit',
});
process.exit(status ?? 1);
