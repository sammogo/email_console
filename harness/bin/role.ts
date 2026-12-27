// Usage: npm run role -- begin <role>   before an agent starts
//        npm run role -- end <role>     after it finishes
// Finds files that an agent changed outside its folders, in any way.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { findOutsideChanges, isRole, type Snapshot } from '../lib/roles.ts';
import { hashText, listFiles } from '../lib/workspace.ts';

const FILE = 'harness/state/role.json';
const [action, role] = process.argv.slice(2);
if (!isRole(role) || (action !== 'begin' && action !== 'end')) {
  console.error('Usage: npm run role -- <begin|end> <po|developer|qa>');
  process.exit(1);
}
const now = Object.fromEntries(
  listFiles('.').map((path) => [path, hashText(readFileSync(path, 'utf8'))]),
);
if (action === 'begin') {
  mkdirSync('harness/state', { recursive: true });
  writeFileSync(FILE, JSON.stringify({ role, files: now }));
  console.log(`Watching the files for ${role}.`);
} else {
  const saved = JSON.parse(readFileSync(FILE, 'utf8')) as { role: string; files: Snapshot };
  const outside = findOutsideChanges(role, saved.files, now);
  if (saved.role !== role) outside.unshift(`(the check was started for ${saved.role})`);
  if (outside.length > 0) {
    console.error(`${role} changed files outside its role:\n  ${outside.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`${role} changed only its own files.`);
}
