// Usage: node harness/bin/check-private-data.ts [--all]
// Checks staged content by default, or every tracked file with --all.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { findPrivateData, formatProblems } from '../lib/private-data.ts';

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const all = process.argv.includes('--all');
const list = all
  ? git('ls-files', '-z')
  : git('diff', '--cached', '--name-only', '-z', '--diff-filter=ACMRT');
const allowlistUrl = new URL('../private-data-allowlist.json', import.meta.url);
const { emails } = JSON.parse(readFileSync(allowlistUrl, 'utf8')) as { emails: string[] };

const problems = list
  .split('\0')
  .filter(Boolean)
  .flatMap((path) => findPrivateData({ path, content: git('show', `:${path}`) }, emails));

if (problems.length > 0) {
  console.error(`Blocked: possible customer data or secrets.\n${formatProblems(problems)}`);
  process.exit(1);
}
