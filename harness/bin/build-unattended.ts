// Usage: npm run build:unattended -- [budget in dollars, default 20]
// Works through the approved tickets without supervision.
import { spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { homedir } from 'node:os';

const budget = Number(process.argv[2] ?? 20);
if (!(budget > 0)) {
  console.error('The budget must be a number above 0.');
  process.exit(1);
}
const works = (program: string) => spawnSync(program, ['--version']).status === 0;
const inVsCode = globSync(
  '.vscode/extensions/anthropic.claude-code-*/resources/native-binary/claude{,.exe}',
  { cwd: homedir() },
).map((path) => `${homedir()}/${path}`);
const claude = [process.env.CLAUDE_PATH ?? 'claude', ...inVsCode.sort().reverse()].find(works);
if (!claude) {
  console.error('Claude Code was not found. Set CLAUDE_PATH to its program file.');
  process.exit(1);
}
const { status } = spawnSync(
  claude,
  [
    '-p',
    '/build',
    '--permission-mode',
    'dontAsk',
    '--settings',
    '.claude/settings.json',
    '--max-budget-usd',
    String(budget),
  ],
  {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, HARNESS_ROLE: 'orchestrator' },
  },
);
process.exit(status ?? 1);
