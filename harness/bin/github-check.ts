// Usage: node harness/bin/github-check.ts <ticket>
// Waits for the full check of the pushed ticket branch on GitHub, and saves the result for the
// ticket tracker. It counts only for exactly the code that is here now.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { repositoryOf, resultOf, type GithubRun } from '../lib/github-result.ts';
import { codeFingerprint } from '../lib/workspace.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const stop = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const ticket = process.argv[2] ?? '';
const branch = git('branch', '--show-current');
if (branch !== `ticket/${ticket}`) stop(`This is the branch "${branch}", not "ticket/${ticket}".`);
if (git('status', '--porcelain')) stop('Commit everything first.');
const commit = git('rev-parse', 'HEAD');
const fingerprint = codeFingerprint('.');
const repository = repositoryOf(git('remote', 'get-url', 'origin'));
const address = `https://api.github.com/repos/${repository}/actions/runs?head_sha=${commit}`;

// Without signing in, GitHub allows 60 questions an hour for all copies of the project together.
const giveUp = Date.now() + 50 * 60_000;
while (Date.now() < giveUp) {
  const response = await fetch(address, { headers: { 'User-Agent': 'ci-check' } });
  if (response.ok) {
    const { workflow_runs: runs } = (await response.json()) as { workflow_runs: GithubRun[] };
    const result = resultOf(runs, commit, branch);
    if (result.status !== 'waiting') {
      const ok = result.status === 'passed';
      const summary = { mode: 'full', ticket, ok, fingerprint, checks: [], url: result.url };
      mkdirSync('harness/state', { recursive: true });
      writeFileSync('harness/state/verify.json', `${JSON.stringify(summary, null, 2)}\n`);
      console.log(`${ok ? 'All checks passed' : 'Some checks failed'} on GitHub: ${result.url}`);
      process.exit(ok ? 0 : 1);
    }
  } else console.log(`GitHub answered ${response.status}. Trying again.`);
  await wait(3 * 60_000);
}
stop('GitHub did not finish within 50 minutes.');
