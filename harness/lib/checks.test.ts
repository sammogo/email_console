import { describe, expect, it } from 'vitest';
import { report, runChecks, summarize, type CheckResult } from './checks.ts';

const result = (name: string, ok: boolean): CheckResult => ({
  name,
  ok,
  seconds: 1.5,
  output: `${name} output\n`,
  help: `Fix ${name}.`,
});

describe('runChecks', () => {
  it('keeps the order, times each check and respects the limit', async () => {
    let active = 0;
    let most = 0;
    let clock = 0;
    const checks = ['a', 'b', 'c', 'd'].map((name) => ({ name, command: `run ${name}`, help: '' }));
    const results = await runChecks(
      checks,
      async (command) => {
        most = Math.max(most, ++active);
        await Promise.resolve();
        active--;
        return { ok: command !== 'run c', output: command };
      },
      2,
      () => (clock += 250),
    );
    expect(most).toBe(2);
    expect(results.map(({ name, ok, output }) => [name, ok, output])).toEqual([
      ['a', true, 'run a'],
      ['b', true, 'run b'],
      ['c', false, 'run c'],
      ['d', true, 'run d'],
    ]);
    expect(results.every(({ seconds }) => seconds > 0)).toBe(true);
  });

  it('measures seconds with one decimal', async () => {
    const times = [1000, 3460];
    const [only] = await runChecks(
      [{ name: 'a', command: 'a', help: '' }],
      () => Promise.resolve({ ok: true, output: '' }),
      1,
      () => times.shift()!,
    );
    expect(only?.seconds).toBe(2.5);
  });
});

describe('summarize', () => {
  it('passes only when every check passes and no file changed', () => {
    const good = [result('a', true)];
    expect(summarize('quick', good, 'x', 'x')).toEqual({
      mode: 'quick',
      ok: true,
      fingerprint: 'x',
      checks: [{ name: 'a', ok: true, seconds: 1.5 }],
    });
    expect(summarize('quick', good, 'x', 'y').ok).toBe(false);
    expect(summarize('quick', [...good, result('b', false)], 'x', 'x').ok).toBe(false);
    expect(summarize('quick', [], 'x', 'x').ok).toBe(false);
  });
});

describe('report', () => {
  it('explains failures', () => {
    expect(report([result('a', true), result('b', false)], false)).toBe(
      'PASS  a (1.5s)\nFAIL  b (1.5s)\n\n--- b failed ---\nb output\nHow to fix: Fix b.',
    );
  });

  it('warns when files changed during the run', () => {
    expect(report([result('a', true)], true)).toContain('Files changed while the checks');
  });
});
