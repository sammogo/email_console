/** What the job tells the owner about a limit, in whole runs. The panel reads it with readSender(). */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase, type WatchSteps } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { DailyLimitError, type EmailMessage } from './email-sender.ts';
import { JobError } from './job-problem.ts';
import { sendQueue } from './send-queue.ts';
import { readSender } from './sending-account.ts';

const DAY = 24 * 60;

interface RunOptions {
  id?: string;
  send?: (message: EmailMessage) => void;
  emailsLeft?: () => number;
  watch?: WatchSteps;
}

/** Two campaigns with 3 recipients each. "second" was confirmed later, but is found first. */
const setUp = (dailyLimit: unknown) => {
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  store.put('settings/sending', { dailyLimit });
  store.put('settings/sender', { senderId: 'shop-id' });
  store.put('worker/state', { sentAt: [] });
  const add = (id: string, change: object = {}) => {
    store.put(`campaigns/${id}`, {
      status: 'running',
      confirmedAt: clock.now(),
      template: { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'We have news.' },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      counts: newCounts(3),
      pictureCount: 0,
      ...change,
    });
    for (const name of ['ana', 'bea', 'cleo']) {
      const person = { email: `${name}@example.com`, firstName: name, lastName: '' };
      const waiting = { linkCode: `code${name}`, status: 'waiting', attempts: 0 };
      store.put(`campaigns/${id}/recipients/${name}`, { ...person, ...waiting });
      store.put(`customers/${name}`, { ...person, linkCode: waiting.linkCode });
    }
  };
  add('zinnia');
  clock.advanceMinutes(1);
  add('aster');
  const run = ({
    id = 'shop-id',
    send = () => {},
    emailsLeft = () => 1000,
    watch = () => {},
  }: RunOptions = {}) =>
    sendQueue({
      database: store.connect(watch),
      gmail: { send, emailsLeft },
      clock,
      siteAddress: 'https://shop.example.com',
      account: { id, email: 'shop@example.com' },
    });
  const saved = (id = 'shop-id') => store.data(`senders/${id}`)!;
  const report = (id = 'shop-id') => readSender(id, saved(id)).limitReached;
  const inMinutes = (minutes: number) => new Date(clock.now().getTime() + minutes * 60_000);
  return { clock, store, add, run, saved, report, inMinutes };
};

describe('EC-031 AC-6: the report of the daily limit', () => {
  it('says until when, and what is left of each campaign in the order of sending', () => {
    const { clock, run, report, saved, inMinutes } = setUp(2);
    const until = inMinutes(DAY);
    expect(run()).toEqual({ sent: 2 });
    const queue = [
      { campaignId: 'zinnia', emails: 1 },
      { campaignId: 'aster', emails: 3 },
    ];
    expect(report()).toEqual({ until, dailyLimit: 2, queue });
    clock.advanceMinutes(10);
    expect(run()).toEqual({ sent: 0 });
    // The time does not move with each run.
    expect(report()).toEqual({ until, dailyLimit: 2, queue });
    // The last email of a run counts up to 6 minutes longer.
    clock.advanceMinutes(DAY - 10 + 6);
    expect(run()).toEqual({ sent: 2 });
    expect(report()!.queue).toEqual([{ campaignId: 'aster', emails: 2 }]);
    clock.advanceMinutes(DAY + 6);
    expect(run()).toEqual({ sent: 2 });
    // Nobody is waiting, so the owner needs no message. The old one is gone.
    expect(report()).toBeUndefined();
    expect(saved()['limitReached']).toBeNull();
  });

  it('is not there when no limit was reached', () => {
    const { run, saved } = setUp(100);
    expect(run()).toEqual({ sent: 6 });
    expect(Object.keys(saved())).toEqual(['email', 'lastRunAt', 'emailsLeft']);
  });

  it('is also there when Gmail refuses an email because of its own limit', () => {
    const { run, report, inMinutes } = setUp(100);
    const send = () => {
      throw new DailyLimitError();
    };
    expect(run({ send })).toEqual({ sent: 0 });
    expect(report()).toEqual({
      until: inMinutes(DAY),
      dailyLimit: 100,
      queue: [
        { campaignId: 'zinnia', emails: 3 },
        { campaignId: 'aster', emails: 3 },
      ],
    });
  });

  it('leaves out a campaign with a problem, because it uses up nothing', () => {
    const { add, run, report } = setUp(2);
    add('zinnia', { problem: 'damaged-pictures', pictureCount: 1 });
    expect(run()).toEqual({ sent: 2 });
    expect(report()!.queue).toEqual([{ campaignId: 'aster', emails: 1 }]);
  });

  it('leaves out a campaign whose picture turns out to be damaged in the same run', () => {
    const { add, run, report, store } = setUp(2);
    // It comes first, and the picture that the owner confirmed is not there.
    add('zinnia', { pictureCount: 1, confirmedAt: new Date(0) });
    expect(() => run()).toThrow(new JobError('damaged-pictures'));
    expect(store.data('campaigns/zinnia')).toMatchObject({ problem: 'damaged-pictures' });
    expect(report()!.queue).toEqual([{ campaignId: 'aster', emails: 1 }]);
  });

  it('leaves it out also when another copy changed that campaign, so that nothing was saved', () => {
    const { add, run, report, store } = setUp(2);
    add('zinnia', { pictureCount: 1, confirmedAt: new Date(0) });
    const watch: WatchSteps = ({ kind, changes }, moment) => {
      if (kind !== 'save' || moment !== 'before' || !changes[0]?.data['problem']) return;
      store.put('campaigns/zinnia', store.data('campaigns/zinnia')!);
    };
    expect(() => run({ watch })).toThrow(new JobError('damaged-pictures'));
    expect(store.data('campaigns/zinnia')).not.toHaveProperty('problem');
    expect(report()!.queue).toEqual([{ campaignId: 'aster', emails: 1 }]);
  });

  it('includes a campaign whose picture is repaired in the same run', () => {
    const { add, run, report, store } = setUp(2);
    const zinnia = { pictureCount: 1, confirmedAt: new Date(0), problem: 'damaged-pictures' };
    add('zinnia', zinnia);
    store.put('campaigns/zinnia/pictures/1', {
      ...{ data: new Uint8Array([255, 1]), type: 'image/jpeg', width: 1000, height: 750 },
      ...{ alt: 'A rose', position: 'above' },
    });
    expect(run()).toEqual({ sent: 2 });
    expect(store.data('campaigns/zinnia')).toMatchObject({ problem: null });
    expect(report()!.queue).toEqual([
      { campaignId: 'zinnia', emails: 1 },
      { campaignId: 'aster', emails: 3 },
    ]);
  });

  it('says nothing from an account that is not chosen, or with a damaged limit', () => {
    const other = setUp(2);
    other.run();
    other.run({ id: 'other-id' });
    expect(other.saved('other-id')).not.toHaveProperty('limitReached');
    const damaged = setUp('2');
    expect(() => damaged.run()).toThrow(new JobError('damaged-limit'));
    expect(damaged.saved()).not.toHaveProperty('limitReached');
  });
});

const REPORT = 'senders/shop-id';
const refuse = () => {
  throw new DailyLimitError();
};

describe('EC-030, EC-031: the report of the limit together with test emails', () => {
  const OWNER = 'owner@example.com';
  const TEST = 'testEmails/one';
  const addTest = ({ store, clock }: ReturnType<typeof setUp>) => {
    store.put(`allowedUsers/${OWNER}`, {});
    store.put(TEST, {
      ...{ to: OWNER, firstName: 'Ana', lastName: 'Lopez', customerId: 'ana', pictureCount: 0 },
      template: { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'We have news.' },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      ...{ status: 'waiting', attempts: 0, needsJob: true, requestedAt: clock.now() },
    });
  };
  /** One campaign email used up the limit, and then the owner raised it and asked for a test. */
  const setUpRaised = (dailyLimit = 100) => {
    const world = setUp(1);
    world.run();
    expect(world.report()).toBeDefined();
    world.store.put('settings/sending', { dailyLimit });
    world.clock.advanceMinutes(10);
    addTest(world);
    return world;
  };
  const finishCampaigns = ({ store }: ReturnType<typeof setUp>) => {
    for (const id of ['zinnia', 'aster']) {
      const path = `campaigns/${id}`;
      store.put(path, { ...store.data(path), status: 'finished' });
    }
  };

  it('a waiting test removes the old report in the step that starts it', () => {
    const world = setUpRaised();
    const starts: string[][] = [];
    const during: [string, unknown][] = [];
    const watch: WatchSteps = ({ paths, changes }, moment) => {
      if (moment === 'before' && changes[0]?.data['status'] === 'sending') starts.push(paths);
    };
    const send = ({ to }: EmailMessage) => during.push([to, world.report()]);
    expect(world.run({ watch, send })).toEqual({ sent: 6 });
    expect(starts[0]).toEqual([TEST, 'worker/state', REPORT]);
    // The emails after it have nothing left to remove.
    expect(starts.slice(1).every((paths) => paths.length === 2)).toBe(true);
    expect(during[0]).toEqual([OWNER, undefined]);
    expect(during.map(([, report]) => report)).toEqual(Array(6).fill(undefined));
  });

  it('never stands while a test leaves, wherever Google stops the run', () => {
    let places = 0;
    setUpRaised().run({ watch: () => (places += 1) });
    let left = 0;
    for (let place = 0; place < places; place++) {
      const world = setUpRaised();
      const during: [string, unknown][] = [];
      let count = 0;
      const watch = () => {
        if (count++ >= place) throw new Error('This run was stopped.');
      };
      const send = ({ to }: EmailMessage) => during.push([to, world.report()]);
      expect(() => world.run({ watch, send })).toThrow('This run was stopped.');
      expect(during.filter(([, report]) => report !== undefined)).toEqual([]);
      if (during[0]?.[0] !== OWNER) continue;
      left += 1;
      expect(world.report()).toBeUndefined();
    }
    expect(left).toBeGreaterThan(20);
  });

  it('is gone before a test leaves, when reading it failed only once', () => {
    const world = setUpRaised();
    const steps: string[] = [];
    const watch: WatchSteps = ({ kind, paths }, moment) => {
      if (moment !== 'before') return;
      steps.push(`${kind} ${paths[0]}`);
      const isFirst = steps.filter((step) => step === `read ${REPORT}`).length === 1;
      if (isFirst && steps.at(-1) === `read ${REPORT}`) throw new JobError('no-answer');
    };
    const during: [string, unknown][] = [];
    const send = ({ to }: EmailMessage) => during.push([to, world.report()]);
    expect(world.run({ watch, send })).toEqual({ sent: 6 });
    expect(during[0]).toEqual([OWNER, undefined]);
    // The new read comes before the check, which stays the last step before saving.
    const start = steps.indexOf(`save ${TEST}`);
    expect(steps.slice(start - 3, start)).toEqual([
      `read ${REPORT}`,
      `read ${REPORT}`,
      `read allowedUsers/${OWNER}`,
    ]);
  });

  it('a test that uses the last place leaves a new report for the campaigns', () => {
    const world = setUpRaised(2);
    const sent: string[] = [];
    const first = world.store.data('worker/state')!['sentAt'] as Date[];
    expect(world.run({ send: ({ to }) => sent.push(to) })).toEqual({ sent: 1 });
    expect(sent).toEqual([OWNER]);
    // The test is not in the queue, because the queue is only about campaigns.
    expect(world.report()).toEqual({
      until: new Date(first[0]!.getTime() + DAY * 60_000),
      dailyLimit: 2,
      queue: [
        { campaignId: 'zinnia', emails: 2 },
        { campaignId: 'aster', emails: 3 },
      ],
    });
  });

  it('a test that Gmail refuses because of its limit leaves a new report too', () => {
    const world = setUpRaised();
    const tried: string[] = [];
    const send = ({ to }: EmailMessage) => {
      tried.push(to);
      expect(world.report()).toBeUndefined();
      refuse();
    };
    expect(world.run({ send })).toEqual({ sent: 0 });
    expect(tried).toEqual([OWNER]);
    expect(world.store.data(TEST)).toMatchObject({
      ...{ status: 'waiting', attempts: 0, isDelayed: true },
    });
    expect(world.report()).toMatchObject({
      until: world.inMinutes(DAY),
      queue: [{ emails: 2 }, { emails: 3 }],
    });
  });

  it('a test that waits for the limit changes nothing about the report', () => {
    const world = setUpRaised(1);
    const before = world.report();
    const [place] = world.store.data('worker/state')!['sentAt'] as Date[];
    // The last email of a run counts up to 6 minutes longer in the next runs.
    const until = new Date(place!.getTime() + DAY * 60_000);
    expect(until).toEqual(new Date(before!.until.getTime() + 6 * 60_000));
    expect(world.run()).toEqual({ sent: 0 });
    expect(world.store.data(TEST)).toMatchObject({ status: 'waiting', isDelayed: true });
    expect(world.report()).toEqual({ ...before, until });
  });

  it('says nothing when only a test is waiting, because the page is about campaigns', () => {
    const full = setUpRaised(1);
    finishCampaigns(full);
    expect(full.run()).toEqual({ sent: 0 });
    expect(full.store.data(TEST)).toMatchObject({ status: 'waiting', isDelayed: true });
    expect(full.saved()['limitReached']).toBeNull();

    const raised = setUpRaised();
    finishCampaigns(raised);
    const during: unknown[] = [];
    expect(raised.run({ send: () => during.push(raised.report()) })).toEqual({ sent: 1 });
    expect(during).toEqual([undefined]);
    expect(raised.saved()['limitReached']).toBeNull();
  });
});

describe('EC-031 AC-6: the report of an earlier run, while this one sends', () => {
  /** The limit was reached with one email, and the owner raised it. */
  const setUpRaised = () => {
    const world = setUp(1);
    world.run();
    expect(world.report()!.dailyLimit).toBe(1);
    world.store.put('settings/sending', { dailyLimit: 100 });
    world.clock.advanceMinutes(10);
    return world;
  };

  it('is gone before the first email leaves, after the limit was raised', () => {
    const { run, report, saved } = setUpRaised();
    const during: unknown[] = [];
    expect(run({ send: () => during.push(report()) })).toEqual({ sent: 5 });
    expect(during).toEqual(Array(5).fill(undefined));
    expect(saved()['limitReached']).toBeNull();
  });

  it('is gone before the first email leaves, after Gmail refused one, and comes back', () => {
    const { run, report, clock, inMinutes } = setUp(100);
    run({ send: refuse });
    clock.advanceMinutes(10);
    const during: unknown[] = [];
    const send = () => {
      during.push(report());
      if (during.length === 3) refuse();
    };
    expect(run({ send })).toEqual({ sent: 2 });
    expect(during).toEqual([undefined, undefined, undefined]);
    expect(report()!.until).toEqual(inMinutes(DAY));
  });

  it('stays while no email can leave', () => {
    const { run, report, clock } = setUp(100);
    run({ emailsLeft: () => 0 });
    clock.advanceMinutes(10);
    const steps: string[] = [];
    run({ emailsLeft: () => 0, watch: ({ kind, paths }) => steps.push(`${kind} ${paths[0]}`) });
    expect(steps.filter((step) => step.endsWith(REPORT))).toHaveLength(4);
    expect(report()).toBeDefined();
  });

  it('costs one more read and one more write, and nothing in a normal run', () => {
    const cost = (world: ReturnType<typeof setUp>) => {
      const { reads, writes } = world.store;
      expect(world.run()).toEqual({ sent: 5 });
      return [world.store.reads - reads, world.store.writes - writes];
    };
    const normal = setUpRaised();
    normal.store.put(REPORT, { ...normal.saved(), limitReached: null });
    const [reads, writes] = cost(normal);
    expect(cost(setUpRaised())).toEqual([reads! + 1, writes! + 1]);
  });

  it('never stands while an email leaves, wherever Google stops the run', () => {
    let places = 0;
    setUpRaised().run({ watch: () => (places += 1) });
    expect(places).toBeGreaterThan(30);
    for (let place = 0; place < places; place++) {
      const world = setUpRaised();
      const during: unknown[] = [];
      let count = 0;
      const watch = () => {
        if (count++ >= place) throw new Error('This run was stopped.');
      };
      const send = () => during.push(world.report());
      expect(() => world.run({ watch, send })).toThrow('This run was stopped.');
      expect(during).toEqual(during.map(() => undefined));
      // Nothing left, or the old report is gone.
      expect(during.length === 0 || world.report() === undefined).toBe(true);
    }
  });

  it.each(['before', 'after'])('a failing read %s an answer stops no email', (when) => {
    const world = setUpRaised();
    const sent: string[] = [];
    let isDone = false;
    const watch: WatchSteps = ({ kind, paths }, moment) => {
      if (isDone || kind !== 'read' || paths[0] !== REPORT || moment !== when) return;
      isDone = true;
      throw new JobError('damaged-record');
    };
    // The problem is gone at the end of the run, so nobody has to know about it.
    expect(world.run({ watch, send: ({ to }) => sent.push(to) })).toEqual({ sent: 5 });
    expect(isDone).toBe(true);
    expect(new Set(sent.map((to, index) => `${to} ${index < 2}`)).size).toBe(5);
    expect(world.saved()['limitReached']).toBeNull();
  });

  it('is gone at the latest before the second email, when reading it failed only once', () => {
    const world = setUp(100);
    // Gmail's own limit, so the page cannot notice by the owner's limit that the report is old.
    world.run({ send: refuse });
    world.clock.advanceMinutes(10);
    let isDone = false;
    const watch: WatchSteps = ({ kind, paths }) => {
      if (isDone || kind !== 'read' || paths[0] !== REPORT) return;
      isDone = true;
      throw new JobError('no-answer');
    };
    const during: boolean[] = [];
    const send = () => during.push(world.report() !== undefined);
    expect(world.run({ watch, send })).toEqual({ sent: 6 });
    expect(isDone).toBe(true);
    expect(during.slice(1)).toEqual(Array(5).fill(false));
  });

  it('a record that stays damaged stops no email, and is reported at the end', () => {
    const world = setUpRaised();
    let sent = 0;
    const watch: WatchSteps = ({ kind, paths }) => {
      if (kind === 'read' && paths[0] === REPORT) throw new JobError('damaged-record');
    };
    expect(() => world.run({ watch, send: () => (sent += 1) })).toThrow(
      new JobError('damaged-record'),
    );
    expect(sent).toBe(5);
  });

  /** Reading the report fails so many times. Returns the steps of the run. */
  const runWithFailures = (world: ReturnType<typeof setUp>, failures: number) => {
    const steps: string[] = [];
    let failed = 0;
    const watch: WatchSteps = ({ kind, paths }, moment) => {
      if (moment !== 'before') return;
      steps.push(`${kind} ${paths[0]}`);
      if (kind !== 'read' || paths[0] !== REPORT || failed >= failures) return;
      failed += 1;
      throw new JobError('no-answer');
    };
    const during: boolean[] = [];
    let problem: unknown;
    try {
      world.run({ watch, send: () => during.push(world.report() !== undefined) });
    } catch (error) {
      problem = error;
    }
    const looks = steps.filter((step) => step === `read ${REPORT}`).length;
    return { steps, during, problem, looks };
  };

  it('one failed read is repeated before the check of the first email', () => {
    const world = setUpRaised();
    const { steps, during, problem, looks } = runWithFailures(world, 1);
    expect(during).toEqual(Array(5).fill(false));
    expect(problem).toBeUndefined();
    // The one that failed, the new one, and the one for the final report after the removal.
    expect(looks).toBe(3);
    const start = steps.findIndex((step) => /^save campaigns.*recipients/.test(step));
    expect(steps.slice(start - 3, start)).toEqual([
      `read ${REPORT}`,
      'find unsubscribes',
      expect.stringMatching(/^read customers\//),
    ]);
    expect(world.saved()['limitReached']).toBeNull();
  });

  it('a read that always fails is tried 3 times, stops no email, and is reported at the end', () => {
    const world = setUpRaised();
    const { during, problem, looks } = runWithFailures(world, Infinity);
    expect(during).toEqual(Array(5).fill(true));
    expect(problem).toEqual(new JobError('no-answer'));
    // And once more for the final report.
    expect(looks).toBe(4);
    // The next run repairs it.
    world.clock.advanceMinutes(10);
    expect(world.run()).toEqual({ sent: 0 });
    expect(world.saved()['limitReached']).toBeNull();
  });

  it('the final report works when only the reads before sending failed', () => {
    const world = setUpRaised();
    const { during, problem, looks } = runWithFailures(world, 3);
    expect([during.length, problem, looks]).toEqual([5, undefined, 4]);
    expect(world.saved()).toMatchObject({ lastRunAt: world.clock.now(), limitReached: null });
  });

  it('a failed read after a conflict is repeated in the next try', () => {
    const world = setUpRaised();
    const starts: boolean[] = [];
    let isFailed = false;
    const watch: WatchSteps = ({ kind, paths }, moment) => {
      if (moment !== 'before') return;
      if (kind === 'read' && paths[0] === REPORT && starts.length === 1 && !isFailed) {
        isFailed = true;
        throw new JobError('no-answer');
      }
      if (kind !== 'save' || paths[1] !== 'worker/state' || starts.length >= 2) return;
      starts.push(paths.includes(REPORT));
      world.store.put('worker/state', world.store.data('worker/state')!);
    };
    const during: unknown[] = [];
    expect(world.run({ watch, send: () => during.push(world.report()) })).toEqual({ sent: 5 });
    expect([isFailed, starts]).toEqual([true, [true, false]]);
    expect(during).toEqual(Array(5).fill(undefined));
  });

  /** Another copy of the same account changes the record before each of the first saves. */
  const disturb = (world: ReturnType<typeof setUp>, times: number) => {
    const attempts: boolean[] = [];
    const watch: WatchSteps = ({ kind, paths }, moment) => {
      if (kind !== 'save' || moment !== 'before' || !paths[0]!.includes('/recipients/')) return;
      if (paths[1] !== 'worker/state' || attempts.length >= times) return;
      attempts.push(paths.includes(REPORT));
      world.store.put(REPORT, world.saved());
      world.store.put('worker/state', world.store.data('worker/state')!);
    };
    return { attempts, watch };
  };

  it('is removed in a later try when the record changed meanwhile', () => {
    const world = setUpRaised();
    const { attempts, watch } = disturb(world, 3);
    const during: unknown[] = [];
    expect(world.run({ watch, send: () => during.push(world.report()) })).toEqual({ sent: 5 });
    expect(attempts).toEqual([true, true, true]);
    expect(during).toEqual(Array(5).fill(undefined));
  });

  it('does not stop an email when it cannot be removed, and is removed with the next one', () => {
    const world = setUpRaised();
    const watch: WatchSteps = ({ kind, paths }, moment) => {
      if (kind !== 'save' || moment !== 'before' || !paths.includes(REPORT)) return;
      if (paths.length === 3 && during.length === 0) world.store.put(REPORT, world.saved());
    };
    const during: boolean[] = [];
    const send = () => during.push(world.report() !== undefined);
    expect(world.run({ watch, send })).toEqual({ sent: 5 });
    expect(during).toEqual([true, false, false, false, false]);
  });

  it('a lost answer ends the run, and the next one never sends that email again', () => {
    const world = setUpRaised();
    let isDone = false;
    const watch: WatchSteps = ({ kind, paths }, moment) => {
      if (isDone || kind !== 'save' || moment !== 'after' || !paths.includes(REPORT)) return;
      isDone = true;
      throw new JobError('maybe-saved');
    };
    let sent = 0;
    const send = () => (sent += 1);
    expect(() => world.run({ watch, send })).toThrow(new JobError('maybe-saved'));
    expect(sent).toBe(0);
    expect(world.report()).toBeUndefined();
    world.clock.advanceMinutes(11);
    expect(world.run({ send })).toEqual({ sent: 4 });
    expect(sent).toBe(4);
  });

  it('reports the end of the run also when another copy reported meanwhile', () => {
    const world = setUp(100);
    let sent = 0;
    const send = () => {
      sent += 1;
      if (sent === 1) world.store.put(REPORT, { email: 'shop@example.com', limitReached: 'old' });
      if (sent === 2) world.clock.advanceMinutes(1);
    };
    expect(world.run({ send })).toEqual({ sent: 6 });
    expect(world.saved()).toEqual({
      ...{ email: 'shop@example.com', lastRunAt: world.clock.now(), emailsLeft: 1000 },
      limitReached: null,
    });
  });
});
