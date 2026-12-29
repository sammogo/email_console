/** Decides whether an agent may use a tool. Runs before every tool call. */
import { mayChange, type Role } from './roles.ts';

export interface ToolCall {
  tool: string;
  input: Readonly<Record<string, unknown>>;
  /** Undefined when the project owner works with Claude directly. */
  role: Role | undefined;
  /** The project folder. */
  root: string;
}

export interface Decision {
  /** Never a question to the project owner, because nobody may be there to answer it. */
  decision: 'deny';
  reason: string;
}

const PRIVATE =
  /(^|[\s/\\'"=:])\.env(?!\.example\b)\.\w+(?=$|[\s'";|&)])|service-?account[^\s/\\]*\.json|\.clasprc|client_secret|\.(pem|p12)\b/i;

/** The project owner lets Claude read this file directly. Ticket agents may not. */
const ENV_FILE = /(^|[\s/\\'"=:])\.env(?=$|[\s'";|&)])/i;

/** Actions only the project owner may take. */
const OWNER_ONLY: { pattern: RegExp; reason: string; agentsOnly?: true }[] = [
  {
    pattern: /\bticket(\.ts)?(\s+--)?\s+approve\b/,
    reason: 'Only the project owner approves tickets.',
    agentsOnly: true,
  },
  {
    pattern: /gates:approve|approve-gates|gates\.lock/,
    reason: 'Only the project owner approves changes to the quality gates.',
  },
  {
    pattern: /\bgit(\s+-\S+(\s+[^-\s]\S*)?)*\s+push\b/,
    reason: 'Only the project owner pushes code.',
    agentsOnly: true,
  },
  {
    pattern:
      /\bgit(\s+-\S+(\s+[^-\s]\S*)?)*\s+push\b[^|;&\n]*\s(-\w*[fd]|--(force|delete|mirror|prune)|[+:])/,
    reason: 'This push can replace or delete work on GitHub.',
  },
  {
    pattern: /\bfirebase\b[^|;&\n]*\bdeploy\b|\bclasp\b|\bnpm\s+publish\b|\bgh\s/,
    reason: 'Only the project owner deploys or publishes.',
  },
  {
    pattern: /--no-verify|core\.hooksPath/,
    reason: 'The check for private data must not be skipped.',
  },
];

const READ_COMMANDS = [
  /^(ls|cat|head|tail|wc|pwd|echo|grep|rg|sort|uniq|diff|true)\b/,
  /^cd( |$)/,
  /^sed -n /,
  /^find (?!.*(-delete|-exec|-ok|-fprint))/,
  /^git (status|diff|log|show|branch --show-current|rev-parse|ls-files)\b/,
  /^npm test\b/,
  /^npm run (--silent |-s )?ticket -- (list|next)\b/,
  /^npx (vitest|prettier|eslint|tsc)\b/,
];

const SCRIPTS = new Set([
  ...['verify', 'verify:full', 'format', 'typecheck', 'build', 'build:web', 'build:worker'],
  ...['test', 'test:coverage', 'test:rules', 'test:e2e', 'test:emulated', 'test:mutation'],
  ...['check:format', 'check:lint', 'check:architecture', 'check:integrity', 'check:private-data'],
  ...['tickets:check', 'tickets:coverage'],
]);

const ROLE_COMMANDS: Record<Role, RegExp[]> = {
  po: [],
  developer: [/^npm (install|i|uninstall|ci)\b/],
  qa: [/^npx playwright test\b/],
  orchestrator: [
    /^npm run (--silent |-s )?ticket -- (start|submit|pass|fail|unblock|revise)\b/,
    /^npm run (--silent |-s )?role -- /,
    /^git (switch|add|commit|merge)\b/,
    /^git checkout (ticket\/[A-Z]+-\d+|integration) -- harness\/tickets\.json$/,
  ],
};

const deny = (reason: string): Decision => ({ decision: 'deny', reason });

function toProjectPath(path: string, root: string): string | undefined {
  const clean = (text: string) => text.replaceAll('\\', '/').replace(/^\/([a-z])\//i, '$1:/');
  const file = clean(path);
  const folder = `${clean(root).replace(/\/$/, '')}/`;
  const relative = file.toLowerCase().startsWith(folder.toLowerCase())
    ? file.slice(folder.length)
    : file;
  // Several tickets are built at the same time, each in its own copy of the project.
  const inCopy = relative.replace(/^\.claude\/worktrees\/[\w-]+\//i, '');
  const isOutside = /^([a-z]:)?\//i.test(inCopy) || inCopy.split('/').includes('..');
  return isOutside ? undefined : inCopy.replace(/^(\.\/)+/, '');
}

/** Splits a command line into single commands, treating quoted text as one word. */
function splitCommands(command: string): string[] {
  return command
    .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, (text) =>
      text.startsWith('"') && /\$\(|`/.test(text) ? '$(' : 'TEXT',
    )
    .replace(/\d?>(&\d|\s*\/dev\/null)(?=[\s;|&]|$)/g, ' ')
    .split(/&&|\|\||[;|\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function isAllowed(command: string, role: Role): boolean {
  const script = /^npm run (?:--silent |-s )?(\S+)/.exec(command)?.[1];
  return (
    (script !== undefined && SCRIPTS.has(script)) ||
    [...READ_COMMANDS, ...ROLE_COMMANDS[role]].some((pattern) => pattern.test(command))
  );
}

function checkCommand(command: string, role: Role): Decision | undefined {
  for (const part of splitCommands(command)) {
    if (/\$\(|[`<>&]/.test(part)) {
      return deny('Use one simple command. To change a file, use the Edit or Write tool.');
    }
    if (!isAllowed(part, role)) {
      return deny(`"${part.slice(0, 80)}" is not on the list of commands for the ${role} role.`);
    }
  }
  return undefined;
}

export function guard({ tool, input, role, root }: ToolCall): Decision | undefined {
  const text = (name: string) => (typeof input[name] === 'string' ? input[name] : '');
  const command = text('command');
  const path = text('file_path') || text('notebook_path') || text('path');

  const target = `${path}\n${command}\n${text('glob')}\n${tool === 'Glob' ? text('pattern') : ''}`;
  if (PRIVATE.test(target) || (role && ENV_FILE.test(target))) {
    return deny('Secrets are off limits.');
  }
  const owner = OWNER_ONLY.find(
    ({ pattern, agentsOnly }) => (role || !agentsOnly) && pattern.test(command),
  );
  if (owner) return deny(owner.reason);
  if (!role) return undefined;

  if (tool === 'Bash') return checkCommand(command, role);
  if (tool === 'PowerShell') return deny('Use the Bash tool.');
  if (['Edit', 'Write', 'NotebookEdit'].includes(tool)) {
    const file = toProjectPath(path, root);
    if (file === undefined || !mayChange(role, file)) {
      return deny(`The ${role} role may not change ${file ?? 'files outside the project'}.`);
    }
  }
  return undefined;
}
