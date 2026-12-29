// Usage: node harness/bin/verify.ts [--full [ticket]]
// Runs every quality gate and saves the result for the ticket tracker.
// With a ticket, only the browser tests of that ticket run, and the mutation tests reuse earlier
// results. Without one, everything runs from the start.
import { spawn } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import {
  browserTestsOf,
  report,
  runChecks,
  summarize,
  type Check,
  type CommandResult,
} from '../lib/checks.ts';
import { codeFingerprint } from '../lib/workspace.ts';
import { readTicketFiles } from './ticket-files.ts';

const full = process.argv.includes('--full');
const ticket = process.argv.slice(2).find((argument) => argument !== '--full');
const emulated = ticket ? browserTestsOf(ticket, readTicketFiles()) : 'test:emulated';
const quick: Check[] = [
  { name: 'Format', command: 'check:format', help: 'Run "npm run format".' },
  { name: 'Lint', command: 'check:lint', help: 'Fix the reported lines.' },
  { name: 'Types', command: 'typecheck', help: 'Fix the reported type errors.' },
  { name: 'Architecture', command: 'check:architecture', help: 'See ARCHITECTURE.md.' },
  { name: 'Integrity', command: 'check:integrity', help: 'Write real tests. Do not weaken gates.' },
  { name: 'Private data', command: 'check:private-data', help: 'Remove the data or secret.' },
  { name: 'Tickets', command: 'tickets:check', help: 'See docs/tickets/_template.md.' },
  { name: 'Unit tests, 100% coverage', command: 'test:coverage', help: 'Test the listed lines.' },
  { name: 'Build', command: 'build', help: 'Fix the build error.' },
];
const slow: Check[] = [
  { name: 'E2E and security rules', command: emulated, help: 'See playwright-report/.' },
  {
    name: 'Mutation tests',
    command: ticket ? 'test:mutation -- --reuse' : 'test:mutation',
    help: 'Add checks that catch the changes.',
  },
];

// VS Code can start in "c:" instead of "C:", which breaks Vitest.
const cwd = realpathSync.native('.');
const run = (command: string) =>
  new Promise<CommandResult>((resolve) => {
    const child = spawn(`npm run --silent ${command}`, { shell: true, cwd });
    let output = '';
    child.stdout.on('data', (data: Buffer) => (output += data.toString()));
    child.stderr.on('data', (data: Buffer) => (output += data.toString()));
    child.on('close', (code) => resolve({ ok: code === 0, output }));
  });

// The report of an earlier failed browser test contains generated code, which would fail Lint.
rmSync('playwright-report', { recursive: true, force: true });

const before = codeFingerprint('.');
const results = await runChecks(quick, run, 4, Date.now);
// The slow checks use many processor cores, so they run after the quick ones.
if (full && results.every(({ ok }) => ok)) {
  results.push(...(await runChecks(slow, run, 2, Date.now)));
}
const after = codeFingerprint('.');

const summary = summarize(full ? 'full' : 'quick', results, before, after, ticket);
mkdirSync('harness/state', { recursive: true });
writeFileSync('harness/state/verify.json', `${JSON.stringify(summary, null, 2)}\n`);
console.log(report(results, before !== after));
if (full && ticket) {
  console.log(`\nBrowser tests: only those of ${ticket}.`);
  console.log('Mutation tests: earlier results of unchanged code were reused.');
}
console.log(summary.ok ? '\nAll checks passed.' : '\nSome checks failed.');
process.exit(summary.ok ? 0 : 1);
