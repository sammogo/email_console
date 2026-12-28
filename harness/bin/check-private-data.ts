// Usage: node harness/bin/check-private-data.ts [--all]
// Checks staged content by default, or every file that git does not ignore with --all, as it is on disk now.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { findPrivateData, formatProblems } from '../lib/private-data.ts';

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const all = process.argv.includes('--all');
const list = all
  ? git('ls-files', '-z', '--cached', '--others', '--exclude-standard')
  : git('diff', '--cached', '--name-only', '-z', '--diff-filter=ACMRT');
const allowlistUrl = new URL('../private-data-allowlist.json', import.meta.url);
const { emails } = JSON.parse(readFileSync(allowlistUrl, 'utf8')) as { emails: string[] };

const read = (path: string) => (all ? readFileSync(path, 'utf8') : git('show', `:${path}`));

const problems = list
  .split('\0')
  .filter((path) => path && (!all || existsSync(path)))
  .flatMap((path) => findPrivateData({ path, content: read(path) }, emails));

if (problems.length > 0) {
  console.error(`Blocked: possible customer data or secrets.\n${formatProblems(problems)}`);
  process.exit(1);
}
