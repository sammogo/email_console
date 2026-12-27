/** Runs the quality checks a few at a time and summarizes the results. */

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

export function summarize(
  mode: string,
  results: readonly CheckResult[],
  before: string,
  after: string,
): VerifySummary {
  return {
    mode,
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
