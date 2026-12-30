/** Runs the quality checks a few at a time and summarizes the results. */
import type { FileContent } from './private-data.ts';

export interface Check {
  name: string;
  command: string;
  help: string;
}

export interface CheckResult {
  name: string;
  ok: boolean;
  seconds: number;
  output: string;
  help: string;
}

export interface CommandResult {
  ok: boolean;
  output: string;
}

export interface VerifySummary {
  mode: string;
  /** Set when only the browser tests of this ticket ran. */
  ticket?: string;
  ok: boolean;
  fingerprint: string;
  checks: { name: string; ok: boolean; seconds: number }[];
}

export async function runChecks(
  checks: readonly Check[],
  run: (command: string) => Promise<CommandResult>,
  limit: number,
  now: () => number,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const queue = [...checks.entries()];
  const runNext = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [index, { name, command, help }] = next;
      const started = now();
      const { ok, output } = await run(command);
      const seconds = Math.round((now() - started) / 100) / 10;
      results[index] = { name, ok, seconds, output, help };
    }
  };
  await Promise.all(Array.from({ length: limit }, runNext));
  return results;
}

/**
 * Limits the browser tests to those with the ticket's ID in their name. When the ticket has a
 * criterion for browser tests, finding no such test is a failure.
 */
export function browserTestsOf(id: string, tickets: readonly FileContent[]): string {
  const ticket = tickets.find(({ content }) => new RegExp(`^id: ${id}$`, 'm').test(content));
  if (!/^EC-\d{3}$/.test(id) || !ticket) throw new Error(`There is no ticket "${id}".`);
  const optional = /^- \*\*AC-\d+\*\* \(e2e\)/m.test(ticket.content) ? '' : ' --pass-with-no-tests';
  return `test:emulated -- --grep ${id}${optional}`;
}

/** Decides who gets an email. A mistake here cannot be taken back. */
const SENDING_CODE = ['src/modules/sending/', 'src/modules/suppression/', 'src/worker/'];
/** Any of these can change every result. */
const TEST_SETUP =
  /^(package(-lock)?\.json|vitest\.config\.ts|stryker\.config\.mjs|harness\/gates\.json)$/;

export interface MutationRun {
  files: string[];
  /** Tests everything again, instead of reusing earlier results. */
  force: boolean;
}

/**
 * The mutation tests of one ticket. They reuse the earlier results of code and tests that did not
 * change. When the ticket touches the sending code, all of that code is tested again. `changed` is
 * undefined when nobody knows what changed.
 */
export function mutationRunsOf(files: string[], changed: string[] | undefined): MutationRun[] {
  if (!changed || changed.some((path) => TEST_SETUP.test(path))) return [{ files, force: true }];
  const isSending = (path: string) => SENDING_CODE.some((folder) => path.startsWith(folder));
  const reusing = { files, force: false };
  if (!changed.some(isSending)) return [reusing];
  return [{ files: files.filter(isSending), force: true }, reusing];
}

export function summarize(
  mode: string,
  results: readonly CheckResult[],
  before: string,
  after: string,
  ticket?: string,
): VerifySummary {
  return {
    mode,
    ...(ticket && { ticket }),
    ok: before === after && results.length > 0 && results.every(({ ok }) => ok),
    fingerprint: after,
    checks: results.map(({ name, ok, seconds }) => ({ name, ok, seconds })),
  };
}

export function report(results: readonly CheckResult[], filesChanged: boolean): string {
  const lines = results.map(
    ({ name, ok, seconds }) => `${ok ? 'PASS' : 'FAIL'}  ${name} (${seconds}s)`,
  );
  for (const { name, output, help } of results.filter(({ ok }) => !ok)) {
    lines.push('', `--- ${name} failed ---`, output.trim(), `How to fix: ${help}`);
  }
  if (filesChanged) {
    lines.push('', 'FAIL  Files changed while the checks were running. Run them again.');
  }
  return lines.join('\n');
}
