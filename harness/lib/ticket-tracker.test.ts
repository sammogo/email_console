import { describe, expect, it } from 'vitest';
import type { VerifySummary } from './checks.ts';
import {
  STATUSES,
  TicketError,
  approve,
  fail,
  findActive,
  findNext,
  pass,
  start,
  statusOf,
  submit,
  revise,
  unblock,
  type Status,
  type Tracker,
} from './ticket-tracker.ts';
import type { Ticket } from './tickets.ts';

const AT = '2026-01-01T00:00:00.000Z';
const FINGERPRINT = 'abcdef1234567890';

const ticket = (id: string, more: Partial<Ticket> = {}): Ticket => ({
  id,
  title: 'A',
  path: `${id}.md`,
  dependsOn: [],
  requirements: [],
  critical: false,
  hash: 'h1',
  blockingQuestions: [],
  ...more,
});
const a = ticket('EC-001');
const b = ticket('EC-002', { dependsOn: ['EC-001'] });
const inStatus = (status: Status, failures = 0): Tracker => ({
  'EC-001': { status, failures, ticketHash: 'h1', history: [] },
});
const verify = (more: Partial<VerifySummary> = {}): VerifySummary => ({
  mode: 'full',
  ok: true,
  fingerprint: FINGERPRINT,
  checks: [],
  ...more,
});
const evidence = (more: Partial<VerifySummary> = {}) => ({
  verify: verify(more),
  fingerprint: FINGERPRINT,
});

const actions: Record<
  string,
  { allowed: Status[]; result: Status; run: (tracker: Tracker) => Tracker }
> = {
  approve: { allowed: ['draft'], result: 'approved', run: (t) => approve(t, a, AT) },
  start: { allowed: ['approved'], result: 'in_progress', run: (t) => start(t, a, [a], AT) },
  submit: { allowed: ['in_progress'], result: 'qa', run: (t) => submit(t, a, evidence(), AT) },
  pass: { allowed: ['qa'], result: 'done', run: (t) => pass(t, a, evidence(), AT) },
  fail: {
    allowed: ['in_progress', 'qa'],
    result: 'in_progress',
    run: (t) => fail(t, a, 'Broken', AT),
  },
  unblock: {
    allowed: ['blocked'],
    result: 'in_progress',
    run: (t) => unblock(t, a, 'plan', AT, 2),
  },
};

describe('allowed status changes', () => {
  const cases = Object.entries(actions).flatMap(([name, { allowed }]) =>
    STATUSES.map((status) => ({ name, status, ok: allowed.includes(status) })),
  );

  it.each(cases)('$name from $status: $ok', ({ name, status, ok }) => {
    const { allowed, result, run } = actions[name]!;
    if (ok) {
      expect(statusOf(run(inStatus(status)), a)).toBe(result);
    } else {
      expect(() => run(inStatus(status))).toThrow(
        new TicketError(`EC-001 is "${status}", but must be "${allowed.join('" or "')}".`),
      );
    }
  });

  it('follows the whole path and records the history', () => {
    let tracker = approve({}, a, AT);
    tracker = start(tracker, a, [a], AT);
    tracker = fail(tracker, a, ' Lint failed ', AT);
    tracker = submit(tracker, a, evidence({ mode: 'quick' }), AT);
    expect(tracker['EC-001']?.failures).toBe(1);
    tracker = pass(tracker, a, evidence(), AT);
    expect(tracker).toEqual({
      'EC-001': {
        status: 'done',
        failures: 1,
        ticketHash: 'h1',
        history: [
          { at: AT, status: 'approved', note: 'Approved by the project owner.' },
          { at: AT, status: 'in_progress', note: 'Work started.' },
          { at: AT, status: 'in_progress', note: 'Lint failed' },
          { at: AT, status: 'qa', note: 'Gates passed (quick) for code abcdef123456.' },
          { at: AT, status: 'done', note: 'QA passed. Gates passed (full) for code abcdef123456.' },
        ],
      },
    });
  });
});

describe('approval', () => {
  it('needs every blocking question to be answered', () => {
    const open = ticket('EC-001', { blockingQuestions: ['Who?', 'When?'] });
    expect(() => approve({}, open, AT)).toThrow('Answer this first: Who? When?');
  });

  it('is lost when the ticket is edited, except when it is done', () => {
    const edited = { ...a, hash: 'h2' };
    for (const status of ['approved', 'in_progress', 'qa', 'blocked'] as const) {
      expect(statusOf(inStatus(status), edited)).toBe('draft');
    }
    expect(statusOf(inStatus('done'), edited)).toBe('done');
    expect(statusOf(approve(inStatus('approved'), edited, AT), edited)).toBe('approved');
    expect(statusOf({}, a)).toBe('draft');
  });
});

describe('start', () => {
  it('waits for dependencies, including missing ones', () => {
    const tracker = approve(inStatus('qa'), b, AT);
    expect(() => start(approve({}, b, AT), b, [a, b], AT)).toThrow('Waiting for EC-001.');
    expect(() => start(approve({}, b, AT), b, [b], AT)).toThrow('Waiting for EC-001.');
    expect(() => start(tracker, b, [a, b], AT)).toThrow('Finish EC-001 first.');
    const ready = approve(inStatus('done'), b, AT);
    expect(statusOf(start(ready, b, [a, b], AT), b)).toBe('in_progress');
  });

  it('looks at the right dependency when another ticket is done', () => {
    const c = ticket('EC-003', { dependsOn: ['EC-002'] });
    const tracker = approve(approve(inStatus('done'), b, AT), c, AT);
    expect(() => start(tracker, c, [a, b, c], AT)).toThrow('Waiting for EC-002.');
  });

  it('lists every missing dependency', () => {
    const c = ticket('EC-003', { dependsOn: ['EC-001', 'EC-002'] });
    expect(() => start(approve({}, c, AT), c, [a, b, c], AT)).toThrow(
      'Waiting for EC-001, EC-002.',
    );
  });
});

describe('evidence', () => {
  const quickly = (more: Partial<VerifySummary>) => () =>
    submit(inStatus('in_progress'), a, evidence(more), AT);
  const fully = (more: Partial<VerifySummary>) => () => pass(inStatus('qa'), a, evidence(more), AT);

  it('rejects missing, failed and old results', () => {
    expect(() =>
      submit(inStatus('in_progress'), a, { verify: undefined, fingerprint: FINGERPRINT }, AT),
    ).toThrow('Run "npm run verify" first.');
    expect(quickly({ ok: false })).toThrow(
      'The quality gates failed. Fix them and run "npm run verify".',
    );
    expect(quickly({ fingerprint: 'old' })).toThrow(
      'The code changed after the last check. Run "npm run verify" again.',
    );
    expect(fully({ fingerprint: 'old' })).toThrow(
      'The code changed after the last check. Run "npm run verify:full -- EC-001" again.',
    );
  });

  it('needs the full checks before a ticket is done', () => {
    expect(fully({ mode: 'quick' })).toThrow(
      'E2E and mutation tests are needed too. Run "npm run verify:full -- EC-001".',
    );
  });

  it('accepts the browser tests of this ticket, but not of another one', () => {
    const passWith = (id: string) => pass(inStatus('qa'), a, evidence({ ticket: id }), AT);
    expect(statusOf(passWith('EC-001'), a)).toBe('done');
    expect(() => passWith('EC-002')).toThrow(
      'The browser tests of EC-002 ran. Run "npm run verify:full -- EC-001".',
    );
  });
});

describe('failures', () => {
  it('blocks the ticket at the third failure and starts again after unblocking', () => {
    let tracker = inStatus('qa');
    tracker = fail(tracker, a, 'one', AT);
    expect(statusOf(tracker, a)).toBe('in_progress');
    tracker = fail(tracker, a, 'two', AT);
    expect(statusOf(tracker, a)).toBe('in_progress');
    tracker = fail(tracker, a, 'three', AT);
    expect(tracker['EC-001']).toMatchObject({ status: 'blocked', failures: 3 });
    tracker = unblock(tracker, a, ' Read the rows first ', AT, 2);
    expect(tracker['EC-001']).toMatchObject({ status: 'in_progress', failures: 0 });
    expect(tracker['EC-001']?.history.at(-1)?.note).toBe('Unblocked: Read the rows first');
  });

  it('unblocks only with a new approach, and not without end', () => {
    const block = (tracker: Tracker) =>
      ['one', 'two', 'three'].reduce((current, reason) => fail(current, a, reason, AT), tracker);
    let tracker = block(inStatus('qa'));
    expect(() => unblock(tracker, a, ' ', AT, 2)).toThrow('Explain the new approach.');
    tracker = block(unblock(tracker, a, 'first', AT, 2));
    tracker = block(unblock(tracker, a, 'second', AT, 2));
    expect(() => unblock(tracker, a, 'third', AT, 2)).toThrow(
      'EC-001 was unblocked 2 times. Report it and continue.',
    );
    expect(statusOf(unblock(tracker, a, 'third', AT, Infinity), a)).toBe('in_progress');
  });

  it('keeps the approval of a corrected ticket', () => {
    const edited = { ...a, hash: 'edited' };
    const tracker = inStatus('blocked');
    expect(statusOf(tracker, edited)).toBe('draft');
    const revised = revise(tracker, edited, ' AC-2 fits REQ-004 ', AT);
    expect(revised['EC-001']).toMatchObject({ status: 'approved', failures: 0 });
    expect(revised['EC-001']?.history.at(-1)?.note).toBe('Corrected: AC-2 fits REQ-004');

    expect(() => revise(tracker, edited, ' ', AT)).toThrow('Explain what was corrected.');
    expect(() => revise(tracker, a, 'x', AT)).toThrow('EC-001 is "blocked"');
    expect(() => revise(inStatus('done'), edited, 'x', AT)).toThrow('EC-001 is "done"');
    expect(() => revise({}, edited, 'x', AT)).toThrow('was never approved by the project owner.');
    const open = { ...edited, blockingQuestions: ['Who?'] };
    expect(() => revise(tracker, open, 'x', AT)).toThrow('Answer this first: Who?');
  });

  it('needs a reason', () => {
    expect(() => fail(inStatus('qa'), a, '  ', AT)).toThrow('Explain what failed.');
  });
});

describe('finding work', () => {
  it('finds the active ticket', () => {
    expect(findActive(inStatus('in_progress'), [b, a])).toBe(a);
    expect(findActive(inStatus('qa'), [a])).toBe(a);
    expect(findActive(inStatus('blocked'), [a])).toBeUndefined();
  });

  it('finds the first approved ticket that is ready', () => {
    const c = ticket('EC-003');
    const tracker = approve(approve(inStatus('blocked'), b, AT), c, AT);
    expect(findNext(tracker, [a, b, c])).toBe(c);
    expect(findNext(approve(inStatus('done'), b, AT), [a, b, c])).toBe(b);
    expect(findNext({}, [a, b, c])).toBeUndefined();
  });
});
