// Rejects testing shortcuts and unapproved changes to the quality gates.
import { existsSync, readFileSync } from 'node:fs';
import { findChangedGates, findShortcuts, findWeakGates, lockGates } from '../lib/integrity.ts';
import type { Gates } from '../lib/integrity.ts';
import { formatProblems } from '../lib/private-data.ts';
import { listFiles } from '../lib/workspace.ts';

const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);
const json = (path: string): unknown => JSON.parse(read(path) ?? '{}');

const shortcuts = listFiles('.')
  .filter((path) => /^(src|tests|harness)\/.*\.(ts|tsx|js|mjs|cjs)$/.test(path))
  .flatMap((path) => findShortcuts({ path, content: readFileSync(path, 'utf8') }));
const gates = [
  ...findWeakGates(json('harness/gates.json') as Gates),
  ...findChangedGates(json('harness/gates.lock.json') as Record<string, string>, lockGates(read)),
];

if (shortcuts.length + gates.length > 0) {
  console.error([formatProblems(shortcuts), ...gates.map((text) => `  ${text}`)].join('\n').trim());
  process.exit(1);
}
