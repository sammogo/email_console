import { describe, expect, it } from 'vitest';
import { guard } from './guard.ts';
import type { Role } from './roles.ts';

const ROOT = 'C:\\Users\\Someone\\Project';
const call = (tool: string, input: Record<string, unknown>, role?: Role) =>
  guard({ tool, input, role, root: ROOT });
const bash = (command: string, role?: Role) => call('Bash', { command }, role);

const PRIVATE = 'Secrets are off limits.';
const SIMPLE = 'Use one simple command. To change a file, use the Edit or Write tool.';

describe('secrets', () => {
  it.each([
    ['Read', { file_path: 'config/.env.local' }],
    ['Grep', { pattern: 'x', path: 'my-service-account.json' }],
    ['Grep', { pattern: 'x', glob: '*.pem' }],
    ['Glob', { pattern: '**/client_secret*' }],
    ['NotebookEdit', { notebook_path: '.clasprc.json' }],
    ['Bash', { command: 'cat .env.local; ls' }],
    ['Bash', { command: 'cat "client_secret_1.json"' }],
    ['PowerShell', { command: 'Get-Content .ENV.LOCAL' }],
    ['Read', { file_path: 'certs/site.pem' }],
    ['Read', { file_path: 'serviceaccount-key.json' }],
    ['Read', { file_path: 'keys/a.p12' }],
  ])('blocks %s %j for everyone', (tool, input) => {
    expect(call(tool, input)).toEqual({ decision: 'deny', reason: PRIVATE });
    expect(call(tool, input, 'developer')).toEqual({ decision: 'deny', reason: PRIVATE });
  });

  it.each([
    ['Read', { file_path: '.env' }],
    ['Read', { file_path: 'C:\\Users\\Someone\\Project\\.env' }],
    ['Bash', { command: 'cat .env; ls' }],
    ['Bash', { command: 'cat .env' }],
    ['PowerShell', { command: 'Get-Content .ENV' }],
  ])('blocks %s %j only for ticket agents', (tool, input) => {
    expect(call(tool, input)).toBeUndefined();
    expect(call(tool, input, 'developer')).toEqual({ decision: 'deny', reason: PRIVATE });
  });

  it.each([
    ['Read', { file_path: '.env.example' }],
    ['Read', { file_path: 'tests/fixtures/customers.csv' }],
    ['Read', { file_path: 'src/environment.ts' }],
    ['Read', { file_path: '../Darina-private/clients.csv' }],
    ['Bash', { command: 'head -5 ../Darina-private/clients.csv' }],
    ['Grep', { pattern: 'clients.csv', path: 'docs' }],
    ['Bash', { command: 'cat .env.example' }],
  ])('allows %s %j', (tool, input) => {
    expect(call(tool, input)).toBeUndefined();
  });
});

describe('actions for the project owner', () => {
  it.each([
    ['npm run gates:approve', 'Only the project owner approves changes to the quality gates.'],
    [
      'node harness/bin/approve-gates.ts',
      'Only the project owner approves changes to the quality gates.',
    ],
    [
      'cat x > harness/gates.lock.json',
      'Only the project owner approves changes to the quality gates.',
    ],
    ['npx firebase deploy --only hosting', 'Only the project owner deploys or publishes.'],
    ['npx clasp run', 'Only the project owner deploys or publishes.'],
    ['npm publish', 'Only the project owner deploys or publishes.'],
    ['npm  publish', 'Only the project owner deploys or publishes.'],
    ['firebase deploy', 'Only the project owner deploys or publishes.'],
    ['gh pr create', 'Only the project owner deploys or publishes.'],
    ['git commit --no-verify -m x', 'The check for private data must not be skipped.'],
    ['git config core.hooksPath x', 'The check for private data must not be skipped.'],
  ])('%s is denied for everyone, without a question', (command, reason) => {
    const denied = { decision: 'deny', reason };
    expect(bash(command)).toEqual(denied);
    expect(bash(command, 'orchestrator')).toEqual(denied);
  });

  it.each([
    'npm run ticket -- approve all',
    'npm run ticket approve EC-001',
    'node harness/bin/ticket.ts approve H-01',
  ])('%s is free on the word of the owner and denied for agents', (command) => {
    expect(bash(command)).toBeUndefined();
    for (const role of ['po', 'developer', 'qa', 'orchestrator'] as const) {
      expect(bash(command, role)).toEqual({
        decision: 'deny',
        reason: 'Only the project owner approves tickets.',
      });
    }
  });

  it.each([
    'npm run ticket -- unblock EC-001 "Compare the headings first"',
    'npm run ticket -- revise EC-001 "AC-2 now matches REQ-004"',
    'git checkout integration -- harness/tickets.json',
  ])('%s is free for the orchestrator and denied for the ticket agents', (command) => {
    expect(bash(command)).toBeUndefined();
    expect(bash(command, 'orchestrator')).toBeUndefined();
    for (const role of ['po', 'developer', 'qa'] as const) {
      expect(bash(command, role)?.decision).toBe('deny');
    }
  });

  it.each([
    'git push',
    'git --no-pager push',
    'git  -c a=b -C .  push',
    'git -C . push -u origin main 2>&1',
  ])('%s is free for the owner and denied for agents', (command) => {
    expect(bash(command)).toBeUndefined();
    expect(bash(command, 'orchestrator')).toEqual({
      decision: 'deny',
      reason: 'Only the project owner pushes code.',
    });
  });

  it.each([
    'git push -f',
    'git push -uf origin main',
    'git push origin -d main',
    'git push --force-with-lease',
    'git push origin --delete main',
    'git push --mirror',
    'git push --prune origin',
    'git push origin +main',
    'git push origin :main',
    'git -C . push --force',
  ])('%s is denied, because it can destroy work', (command) => {
    expect(bash(command)).toEqual({
      decision: 'deny',
      reason: 'This push can replace or delete work on GitHub.',
    });
    expect(bash(command, 'orchestrator')?.decision).toBe('deny');
  });

  it('denies a push that skips the checks', () => {
    expect(bash('git push --no-verify')?.decision).toBe('deny');
  });

  it.each([
    'npm run ticket -- fail EC-001 "The owner must approve or unblock this"',
    'git commit -m "Explain push and approve"',
  ])('allows the words in a note: %s', (command) => {
    expect(bash(command, 'orchestrator')).toBeUndefined();
  });

  it.each([
    "npm run ticket -- 'approve' EC-001",
    'bash -c "git push"',
    'git "push"',
    'git checkout ticket/EC-001 -- harness/tickets.json src',
  ])('still denies %s for agents', (command) => {
    expect(bash(command, 'orchestrator')?.decision).toBe('deny');
  });

  it('does not limit other commands of the project owner', () => {
    expect(bash('node -e "1" > out.txt')).toBeUndefined();
    expect(call('PowerShell', { command: 'Get-Date' })).toBeUndefined();
    expect(call('Edit', { file_path: 'harness/gates.json' })).toBeUndefined();
  });
});

describe('commands of agents', () => {
  it.each([
    'npm run verify',
    'npm run verify:full 2>&1 | tail -50',
    'npm run -s test:coverage',
    'npm run --silent check:private-data',
    'npm test -- src/a.test.ts',
    'npx vitest run src/a.test.ts > /dev/null',
    'ls -la src && cat src/a.ts; pwd',
    "grep -rn 'a > b; c' src || true",
    'find src -name "*.ts"',
    'sed -n 1,20p src/a.ts',
    'git status\ngit diff',
    'cd src',
    'npm run ticket -- next',
    'ls;',
    'ls >/dev/null',
    'ls 2>  /dev/null; pwd',
    'ls 1>&2 && pwd',
    'ls >&2|cat',
    "grep '`$(x)`' src/a.ts",
    'grep "say \\"hi; there\\"" src/a.ts',
  ])('allows every role to run %s', (command) => {
    for (const role of ['po', 'developer', 'qa', 'orchestrator'] as const) {
      expect(bash(command, role)).toBeUndefined();
    }
  });

  it.each([
    ...['ls', 'cat a', 'head a', 'tail a', 'wc a', 'pwd', 'echo a', 'grep a', 'rg a', 'sort a'],
    ...['uniq a', 'diff a b', 'true', 'cd', 'cd src', 'sed -n 1p a', 'find src', 'git status'],
    ...['git diff', 'git log', 'git show', 'git branch --show-current', 'git rev-parse HEAD'],
    ...['git ls-files', 'npm test', 'npm run verify', 'npm run ticket -- list', 'npx tsc'],
    ...['npx vitest', 'npx prettier a', 'npx eslint a', 'npm run tickets:coverage'],
  ])('allows %s only at the start of a command', (command) => {
    expect(bash(command, 'qa')).toBeUndefined();
    expect(bash(`sudo ${command}`, 'qa')?.decision).toBe('deny');
  });

  it.each([
    ...['build:unattended', 'gates', 'prepare', 'setup:java', 'verify:other', 'role', 'dev'],
  ])('does not allow agents to run the script %s', (script) => {
    expect(bash(`npm run ${script}`, 'developer')?.decision).toBe('deny');
  });

  it.each([
    ...['verify', 'verify:full', 'format', 'typecheck', 'build', 'build:web', 'build:worker'],
    ...['test', 'test:coverage', 'test:rules', 'test:e2e', 'test:emulated', 'test:mutation'],
    ...['check:format', 'check:lint', 'check:architecture', 'check:integrity'],
    ...['check:private-data', 'tickets:check', 'tickets:coverage'],
  ])('allows agents to run the script %s', (script) => {
    expect(bash(`npm run -s ${script}`, 'developer')).toBeUndefined();
  });

  it.each(['-exec rm x', '-ok rm x', '-fprint x'])('blocks find with %s', (option) => {
    expect(bash(`find . -name a ${option}`, 'qa')?.decision).toBe('deny');
  });

  it.each<[Role, string]>([
    ['developer', 'npm install zod'],
    ['developer', 'npm ci'],
    ['qa', 'npx playwright test --list'],
    ['orchestrator', 'npm run ticket -- start EC-001'],
    ['orchestrator', 'npm run -s ticket -- fail EC-001 "Lint failed; see log"'],
    ['orchestrator', 'npm run role -- begin qa'],
    ['orchestrator', 'git add -A && git commit -m "EC-001: Add x"'],
    ['orchestrator', 'git switch main'],
    ['orchestrator', 'git checkout ticket/EC-001 -- harness/tickets.json'],
  ])('allows only %s to run %s', (role, command) => {
    for (const other of ['po', 'developer', 'qa', 'orchestrator'] as const) {
      expect(bash(command, other)?.decision).toBe(other === role ? undefined : 'deny');
    }
    expect(bash(`sudo ${command}`, role)?.decision).toBe('deny');
  });

  it.each([
    ['node -e "1"', '"node -e TEXT" is not on the list of commands for the qa role.'],
    ['ls && rm -rf src', '"rm -rf src" is not on the list of commands for the qa role.'],
    [
      'curl https://example.com',
      '"curl https://example.com" is not on the list of commands for the qa role.',
    ],
    [
      'git checkout ticket/EC-001 -- harness/tickets.json src',
      '"git checkout ticket/EC-001 -- harness/tickets.json src" is not on the list of commands for the qa role.',
    ],
    ['git checkout .', '"git checkout ." is not on the list of commands for the qa role.'],
    ['git reset --hard', '"git reset --hard" is not on the list of commands for the qa role.'],
    ['find . -delete', '"find . -delete" is not on the list of commands for the qa role.'],
    [
      'sed -i s/a/b/ src/a.ts',
      '"sed -i s/a/b/ src/a.ts" is not on the list of commands for the qa role.',
    ],
    ['catalog x', '"catalog x" is not on the list of commands for the qa role.'],
    ['echo x > src/a.ts', SIMPLE],
    ['echo $(rm x)', SIMPLE],
    ['echo "$(rm x)"', SIMPLE],
    ['echo `rm x`', SIMPLE],
    ['echo "`rm x`"', SIMPLE],
    ['cat <(ls)', SIMPLE],
    ['ls & rm x', SIMPLE],
    ['ls& rm x', SIMPLE],
    ['ls &', SIMPLE],
    ['cat < src/a.ts', SIMPLE],
    ['ls > /dev/nullified', SIMPLE],
    ['ls 2>&1x', SIMPLE],
    ['grep \'it\' "$(rm x)"', SIMPLE],
  ])('blocks %s', (command, reason) => {
    expect(bash(command, 'qa')).toEqual({ decision: 'deny', reason });
  });

  it('shortens long commands in the message', () => {
    expect(bash(`x${'y'.repeat(200)}`, 'po')?.reason).toBe(
      `"x${'y'.repeat(79)}" is not on the list of commands for the po role.`,
    );
  });

  it('allows only one shell', () => {
    expect(call('PowerShell', { command: 'ls' }, 'qa')?.reason).toBe('Use the Bash tool.');
  });
});

describe('files of agents', () => {
  it.each([
    'src/a.ts',
    './src/a.ts',
    'C:\\Users\\Someone\\Project\\src\\a.ts',
    'c:/users/someone/project/src/a.ts',
    '/c/Users/Someone/Project/src/a.ts',
  ])('recognizes the project file %s', (file_path) => {
    expect(call('Edit', { file_path }, 'developer')).toBeUndefined();
    expect(call('Write', { file_path }, 'qa')).toEqual({
      decision: 'deny',
      reason: 'The qa role may not change src/a.ts.',
    });
  });

  it.each([
    '/etc/hosts',
    'D:\\src\\a.ts',
    '../src/a.ts',
    'src/../../a.ts',
    '/c/Users/Someone/Project2/src/a.ts',
  ])('blocks the outside file %s', (file_path) => {
    expect(call('Write', { file_path }, 'developer')?.reason).toBe(
      'The developer role may not change files outside the project.',
    );
  });

  it.each([
    'C:\\Users\\Someone\\Project\\.claude\\worktrees\\EC-019\\src\\a.ts',
    '.claude/worktrees/EC-019/src/a.ts',
  ])('allows the same files in a copy of the project: %s', (file_path) => {
    expect(call('Write', { file_path }, 'developer')).toBeUndefined();
  });

  it.each([
    ['.claude/worktrees/EC-019/harness/lib/guard.ts', 'harness/lib/guard.ts'],
    ['.claude/worktrees/EC-019/.claude/settings.json', '.claude/settings.json'],
    ['.claude/worktrees/EC-019/../../settings.json', 'files outside the project'],
  ])('blocks %s in a copy of the project', (file_path, name) => {
    expect(call('Write', { file_path }, 'developer')?.reason).toBe(
      `The developer role may not change ${name}.`,
    );
  });

  it('works with a Linux project folder that ends with a slash', () => {
    const input = { file_path: '/home/me/project/src/a.ts' };
    expect(
      guard({ tool: 'Edit', input, role: 'developer', root: '/home/me/project/' }),
    ).toBeUndefined();
  });

  it.each([
    ['././src/a.ts', 'src/a.ts'],
    ['src/a/b.ts', 'src/a/b.ts'],
    ['src/./a.ts', 'src/./a.ts'],
  ])('names %s in the message', (file_path, name) => {
    expect(call('Write', { file_path }, 'qa')?.reason).toBe(`The qa role may not change ${name}.`);
  });

  it('checks notebooks and leaves reading open', () => {
    expect(call('NotebookEdit', { notebook_path: 'harness/a.ipynb' }, 'po')?.decision).toBe('deny');
    expect(call('Read', { file_path: 'harness/gates.json' }, 'po')).toBeUndefined();
    expect(call('Edit', { file_path: 5 }, 'developer')?.decision).toBe('deny');
  });
});
