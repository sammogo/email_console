// Usage: node harness/bin/mutation.ts [--reuse]
// Makes small deliberate errors in critical code and checks that the tests notice.
// With --reuse, code and tests that did not change since an earlier run keep their results. This can
// miss a problem between files, so the complete run without it is needed at the end of a build.
import { execFileSync, spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mutationRunsOf, type MutationRun } from '../lib/checks.ts';
import type { Gates } from '../lib/integrity.ts';

const { criticalCode } = JSON.parse(readFileSync('harness/gates.json', 'utf8')) as Gates;
const files = globSync(criticalCode)
  .map((path) => path.replaceAll('\\', '/'))
  .filter((path) => !path.endsWith('.test.ts'));
if (files.length === 0) {
  console.error('No critical code was found. Check "criticalCode" in harness/gates.json.');
  process.exit(1);
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/** The files that differ from the branch "integration", or undefined without that branch. */
function findChanged(): string[] | undefined {
  try {
    const base = git('merge-base', 'integration', 'HEAD');
    const changed = git('diff', '--name-only', base);
    const added = git('ls-files', '--others', '--exclude-standard');
    return [...changed.split('\n'), ...added.split('\n')].filter(Boolean);
  } catch {
    return undefined;
  }
}

function test({ files, force }: MutationRun, reuse: string[]): void {
  const options = [
    '--mutate',
    files.join(','),
    ...reuse,
    ...(force && reuse.length ? ['--force'] : []),
  ];
  const { status } = spawnSync('npx', ['stryker', 'run', ...options], {
    shell: true,
    stdio: 'inherit',
  });
  if (status !== 0) process.exit(status ?? 1);
}

if (process.argv.includes('--reuse')) {
  // All copies of the project share these results.
  const results = resolve(git('rev-parse', '--git-common-dir'), 'mutation-results.json');
  const reuse = ['--incremental', '--incrementalFile', `"${results}"`];
  for (const run of mutationRunsOf(files, findChanged())) test(run, reuse);
} else {
  test({ files, force: true }, []);
}
