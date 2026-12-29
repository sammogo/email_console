import { describe, expect, it } from 'vitest';
import {
  browserTestsOf,
  mutationRunsOf,
  report,
  runChecks,
  summarize,
  type CheckResult,
} from './checks.ts';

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

describe('browserTestsOf', () => {
  const file = (id: string, kind: string) => ({
    path: `docs/tickets/${id}-x.md`,
    content: `---\nid: ${id}\n---\n- **AC-1** (unit): x\n- **AC-2** (${kind}): x\n`,
  });
  const tickets = [file('EC-001', 'e2e'), file('EC-002', 'unit')];

  it('runs only the tests of the ticket, and needs one when a criterion asks for it', () => {
    expect(browserTestsOf('EC-001', tickets)).toBe('test:emulated -- --grep EC-001');
    expect(browserTestsOf('EC-002', tickets)).toBe(
      'test:emulated -- --grep EC-002 --pass-with-no-tests',
    );
  });

  it.each(['EC-009', 'EC-00', '.*', ''])('refuses "%s"', (id) => {
    expect(() => browserTestsOf(id, tickets)).toThrow(`There is no ticket "${id}".`);
  });
});

describe('mutationRunsOf', () => {
  const sending = ['src/modules/sending/a.ts', 'src/modules/suppression/b.ts', 'src/worker/c.ts'];
  const files = [...sending, 'src/modules/campaigns/d.ts'];

  it('reuses earlier results when the sending code did not change', () => {
    const changed = ['src/modules/campaigns/d.ts', 'src/app/sending/x.tsx', 'docs/package.json'];
    expect(mutationRunsOf(files, changed)).toEqual([{ files, force: false }]);
    expect(mutationRunsOf(files, [])).toEqual([{ files, force: false }]);
  });

  it.each([...sending, 'src/modules/sending/a.test.ts'])(
    'tests all sending code again after a change of %s',
    (path) => {
      expect(mutationRunsOf(files, ['docs/x.md', path])).toEqual([
        { files: sending, force: true },
        { files, force: false },
      ]);
    },
  );

  it.each([
    'package.json',
    'package-lock.json',
    'vitest.config.ts',
    'stryker.config.mjs',
    'harness/gates.json',
  ])('tests everything again after a change of %s', (path) => {
    expect(mutationRunsOf(files, [path])).toEqual([{ files, force: true }]);
  });

  it('tests everything again when nobody knows what changed', () => {
    expect(mutationRunsOf(files, undefined)).toEqual([{ files, force: true }]);
  });
});

describe('summarize', () => {
  it('names the ticket when only its browser tests ran', () => {
    expect(summarize('full', [result('a', true)], 'x', 'x', 'EC-001').ticket).toBe('EC-001');
  });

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
