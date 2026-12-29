import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase, type WatchSteps } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import type { StoredRecord } from './job-database.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import { OwnReport, type OwnAccount } from './own-account.ts';
import { SendLimit, START_TRIES } from './send-limit.ts';

const DAY = 24 * 60;
const MILLISECOND = 1 / 60_000;
const ANA = 'campaigns/one/recipients/ana';
const BEA = 'campaigns/one/recipients/bea';
const SHOP = { id: 'shop-id', email: 'shop@example.com' };

/** `limit` and `sentAt` are saved as they are, and left out when they are undefined. */
const setUp = (limit?: unknown, sentAt?: unknown) => {
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  if (limit !== undefined) store.put('settings/sending', { dailyLimit: limit });
  if (sentAt !== undefined) store.put('worker/state', { sentAt });
  for (const path of [ANA, BEA]) store.put(path, { status: 'waiting' });
  const choose = (senderId: unknown) => store.put('settings/sender', { senderId });
  choose(SHOP.id);
  const asked: number[] = [];
  /** A run of its own, for which Gmail tells how many emails are left. */
  const connect = (
    emailsLeft: () => number = () => 1000,
    watch: WatchSteps = () => {},
    account: OwnAccount | undefined = SHOP,
  ) =>
    new SendLimit({
      account,
      database: store.connect(watch),
      gmail: {
        emailsLeft: () => {
          asked.push(store.reads);
          return emailsLeft();
        },
      },
      clock,
    });
  const open = (...how: Parameters<typeof connect>) => {
    const limit = connect(...how);
    limit.open();
    return limit;
  };
  const record = (path: string): StoredRecord => store.read([path])[0]!;
  const sentTimes = () => store.data('worker/state')?.['sentAt'];
  const at = (minutes: number) => new Date(clock.now().getTime() + minutes * 60_000);
  return { clock, store, choose, asked, connect, open, record, sentTimes, at };
};
type World = ReturnType<typeof setUp>;

/** A list of the same time, so many minutes from the start of the test. */
const times = (count: number, minutes = 0): Date[] =>
  Array.from({ length: count }, () => new Date(new FakeClock().now().getTime() + minutes * 60_000));
const problemOf = (work: () => unknown): JobProblem | undefined => {
  try {
    work();
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(JobError);
    return (error as JobError).problem;
  }
};
/** How many emails a run can start now, up to 1,000. */
const placesLeft = (world: World, emailsLeft?: () => number): number => {
  const limit = world.open(emailsLeft);
  let started = 0;
  while (started < 1000 && !limit.isReached()) {
    expect(limit.start(world.record(ANA), {}).status).toBe('started');
    started += 1;
  }
  expect(limit.start(world.record(ANA), {})).toEqual({ status: 'not-started' });
  return started;
};

describe('EC-029: how many emails may be sent', () => {
  it.each([
    ['the saved limit', 5, 0, 5],
    ['the highest limit', 400, 0, 400],
    ['the default for a missing setting', undefined, 0, 100],
    ['what is left of the limit', 5, 3, 2],
    ['nothing at the limit', 5, 5, 0],
    ['nothing when the limit was lowered below what is already sent', 3, 5, 0],
  ])('is %s', (_name, limit, already, expected) => {
    expect(placesLeft(setUp(limit, times(already)))).toBe(expected);
  });

  it('uses the default when the setting has no limit in it', () => {
    const world = setUp(undefined, []);
    world.store.put('settings/sending', {});
    expect(placesLeft(world)).toBe(100);
  });

  it.each([
    [20, 20],
    [1, 1],
    [0, 0],
    [-1, 0],
    [0.5, 0],
    [NaN, 0],
    [1000, 100],
  ])('AC-4: when Gmail reports %d left, it is %i', (left, expected) => {
    expect(placesLeft(setUp(100, []), () => left)).toBe(expected);
  });

  it('AC-4: asks Gmail once in a run, after reading 3 records', () => {
    const world = setUp(3, []);
    expect(placesLeft(world)).toBe(3);
    expect(world.asked).toEqual([3]);
  });

  it('does not ask Gmail when the own limit is reached', () => {
    const world = setUp(3, times(3));
    expect(world.open().isReached()).toBe(true);
    expect(world.asked).toEqual([]);
    expect([world.store.reads, world.store.writes]).toEqual([3, 0]);
  });

  it('may send nothing before it is opened', () => {
    const world = setUp(100, []);
    expect(world.connect().isReached()).toBe(true);
    expect(world.connect().start(world.record(ANA), {})).toEqual({ status: 'not-started' });
  });

  it.each([0, -1, 2.5, 401, '100', null, [100]])(
    'sends nothing when the saved limit is damaged: %j',
    (limit) => {
      const world = setUp(limit, []);
      const run = world.connect();
      expect(problemOf(() => run.open())).toBe('damaged-limit');
      expect(run.isReached()).toBe(true);
    },
  );

  it.each<[JobProblem, JobProblem]>([
    // Otherwise it would look like the fault of one recipient, and the run would go on.
    ['damaged-record', 'damaged-limit'],
    ['no-answer', 'no-answer'],
  ])('EC-028: reports "%s" as "%s" when the limit cannot be read', (problem, reported) => {
    const world = setUp(100, []);
    const run = world.connect(undefined, () => {
      throw new JobError(problem);
    });
    expect(problemOf(() => run.open())).toBe(reported);
    expect(run.isReached()).toBe(true);
  });

  it('passes on the problem when Gmail does not tell how many are left', () => {
    const fail = () => {
      throw new JobError('no-email-count');
    };
    const world = setUp(100, []);
    const run = world.connect(fail);
    expect(problemOf(() => run.open())).toBe('no-email-count');
    expect(run.isReached()).toBe(true);
  });
});

describe('EC-029: the places of the last 24 hours', () => {
  it('AC-2: frees a place after exactly 24 hours', () => {
    const world = setUp(2, [...times(1), ...times(1, 1)]);
    world.clock.advanceMinutes(DAY - MILLISECOND);
    expect(placesLeft(world)).toBe(0);
    world.clock.advanceMinutes(MILLISECOND);
    expect(placesLeft(world)).toBe(1);
  });

  it('saves the record and its place in one step, and forgets old times', () => {
    const world = setUp(5, [...times(2, -DAY), ...times(1, -DAY + 1)]);
    world.store.put('worker/state', { sentAt: world.sentTimes(), other: 'stays' });
    const limit = world.open();
    const { store } = world;
    // The caller gives the time, because its check is older than this step.
    const data = { status: 'sending', attempts: 1, sendingAt: world.at(-0.5) };
    const { updateTime } = world.record(ANA);
    expect(limit.start(world.record(ANA), data)).toEqual({
      status: 'started',
      updateTime: world.record(ANA).updateTime,
    });
    expect(store.data(ANA)).toEqual(data);
    // Google stops a run after 6 minutes, so the email leaves before that.
    const sentAt = [...times(1, -DAY + 1), world.at(6)];
    const started = [{ path: ANA, updateTime }];
    expect(store.data('worker/state')).toEqual({ sentAt, started, other: 'stays' });
    expect(store.writes).toBe(2);
  });

  it('AC-3: keeps the latest possible time after a crash, and the real one otherwise', () => {
    const world = setUp(5, []);
    const { clock } = world;
    const limit = world.open();
    limit.start(world.record(ANA), {});
    const [first, crashed] = [world.at(2), world.at(9)];
    clock.advanceMinutes(2);
    limit.settle();
    clock.advanceMinutes(1);
    limit.start(world.record(BEA), {});
    expect(world.sentTimes()).toEqual([first, crashed]);
  });

  it('gives back only the last place', () => {
    const world = setUp(3, times(1));
    const limit = world.open();
    world.clock.advanceMinutes(1);
    limit.start(world.record(ANA), {});
    limit.settle();
    const settled = world.clock.now();
    limit.start(world.record(BEA), {});
    expect(limit.isReached()).toBe(true);
    limit.giveBack();
    expect(world.sentTimes()).toEqual([...times(1), settled]);
    expect(limit.isReached()).toBe(false);
    // It can go on with the new time of the state, without reading.
    const { reads } = world.store;
    const bea = world.record(BEA);
    expect(limit.start(bea, {}).status).toBe('started');
    expect(world.store.reads).toBe(reads + 1);
    expect(world.sentTimes()).toEqual([...times(1), settled, world.at(6)]);
  });

  it('keeps its place when another copy took one before it could give it back', () => {
    const world = setUp(3, []);
    const [one, two] = [world.open(), world.open()];
    one.start(world.record(ANA), {});
    expect(two.start(world.record(BEA), {}).status).toBe('started');
    one.giveBack();
    expect(world.sentTimes()).toHaveLength(2);
    expect(one.start(world.record(ANA), {}).status).toBe('started');
    expect(world.sentTimes()).toHaveLength(3);
    expect(one.isReached()).toBe(true);
  });
});

describe('EC-029: two copies of the job', () => {
  it('never use the last free place both', () => {
    const world = setUp(1, []);
    const [one, two] = [world.open(), world.open()];
    expect([one.isReached(), two.isReached()]).toEqual([false, false]);
    expect(one.start(world.record(ANA), { status: 'sending' }).status).toBe('started');
    expect(two.start(world.record(BEA), { status: 'sending' })).toEqual({ status: 'not-started' });
    expect(world.store.data(BEA)).toEqual({ status: 'waiting' });
    expect(two.isReached()).toBe(true);
  });

  it('a recipient keeps her turn when only the places changed', () => {
    const world = setUp(3, []);
    const [one, two] = [world.open(), world.open()];
    one.start(world.record(ANA), {});
    world.clock.advanceMinutes(1);
    const bea = world.record(BEA);
    const { reads } = world.store;
    expect(two.start(bea, {}).status).toBe('started');
    // The limit, its state, the chosen account and the recipient.
    expect(world.store.reads).toBe(reads + 4);
    expect(world.sentTimes()).toEqual([...times(1, 6), world.at(6)]);
  });

  it('EC-028: the place counts from the last try, but the time of the caller stays', () => {
    const world = setUp(3, []);
    let saves = 0;
    const limit = world.open(undefined, ({ kind }, moment) => {
      if (kind !== 'save' || moment !== 'before') return;
      saves += 1;
      if (saves > 2) return;
      world.clock.advanceMinutes(1);
      world.store.put('worker/state', { sentAt: [] });
    });
    const sendingAt = world.clock.now();
    expect(limit.start(world.record(ANA), { sendingAt }).status).toBe('started');
    expect(world.store.data(ANA)).toEqual({ status: 'waiting', sendingAt });
    // Two tries took a minute each, and the email can leave until 6 minutes after the third.
    expect(world.sentTimes()).toEqual(times(1, 8));
  });

  it('uses a limit that was lowered as soon as it reads again', () => {
    const world = setUp(3, []);
    const [one, two] = [world.open(), world.open()];
    one.start(world.record(ANA), {});
    world.store.put('settings/sending', { dailyLimit: 1 });
    expect(two.start(world.record(BEA), {})).toEqual({ status: 'not-started' });
  });

  it('starts nothing when the recipient changed or is gone', () => {
    const world = setUp(3, []);
    const limit = world.open();
    const ana = world.record(ANA);
    world.store.put(ANA, { status: 'skipped' });
    expect(limit.start(ana, { status: 'sending' })).toEqual({ status: 'not-started' });
    const nobody = { path: 'campaigns/one/recipients/nobody', updateTime: 'earlier' };
    expect(limit.start(nobody, { status: 'sending' })).toEqual({ status: 'not-started' });
    expect(world.store.data(ANA)).toEqual({ status: 'skipped' });
    expect([world.sentTimes(), limit.isReached()]).toEqual([[], false]);
  });

  /** Another copy changes the places before each of the first saves. */
  const disturb = (world: World, count: number) => {
    let saves = 0;
    const limit = world.open(undefined, ({ kind }, moment) => {
      if (kind !== 'save' || moment !== 'before') return;
      saves += 1;
      if (saves <= count) world.store.put('worker/state', { sentAt: [] });
    });
    return { limit, saves: () => saves };
  };

  it('tries 5 times', () => {
    const world = setUp(3, []);
    const { limit, saves } = disturb(world, START_TRIES - 1);
    expect(limit.start(world.record(ANA), {}).status).toBe('started');
    expect([saves(), START_TRIES]).toEqual([5, 5]);
  });

  it('ends the run when the places change all the time, and starts nothing', () => {
    const world = setUp(3, []);
    const { limit, saves } = disturb(world, START_TRIES);
    const start = () => limit.start(world.record(ANA), { status: 'sending' });
    expect(problemOf(start)).toBe('places-not-saved');
    expect(saves()).toBe(START_TRIES);
    expect(world.store.data(ANA)).toEqual({ status: 'waiting' });
  });
});

describe('EC-043: the chosen account', () => {
  it.each<[string, unknown, OwnAccount | undefined]>([
    ['another account is chosen', 'other-id', SHOP],
    ['the choice is damaged', undefined, SHOP],
    ['the own address is unknown', 'shop-id', undefined],
    ['the own address is unknown and the choice is damaged', undefined, undefined],
  ])('AC-2: has no place, asks nobody and saves nothing when %s', (_name, choice, account) => {
    // Neither the damaged limit nor the missing state is the business of this copy.
    const world = setUp('damaged');
    world.store.put('settings/sender', choice === undefined ? {} : { senderId: choice });
    const { gmail, clock, database } = {
      gmail: { emailsLeft: () => world.asked.push(0) },
      clock: world.clock,
      database: world.store,
    };
    const run = new SendLimit({ gmail, clock, database, account });
    run.open();
    expect(run.isReached()).toBe(true);
    expect(run.start(world.record(ANA), {})).toEqual({ status: 'not-started' });
    expect(world.asked).toEqual([]);
    expect(world.store.writes).toBe(0);
  });

  it('AC-3: starts nothing when the choice changed before a save that was refused', () => {
    const world = setUp(5, []);
    const [one, two] = [
      world.open(),
      world.open(undefined, undefined, { id: 'other-id', email: 'other@example.com' }),
    ];
    // The other account was not chosen when its run began.
    expect(two.isReached()).toBe(true);
    world.choose('other-id');
    world.store.put('worker/state', { sentAt: times(1) });
    expect(one.start(world.record(ANA), { status: 'sending' })).toEqual({ status: 'not-started' });
    expect(one.isReached()).toBe(true);
    expect(world.store.data(ANA)).toEqual({ status: 'waiting' });
    expect(world.sentTimes()).toEqual(times(1));
  });
});

describe('EC-031 AC-6: until when a limit is reached', () => {
  /** Sent this many minutes after the start of the test. */
  const sent = (...minutes: number[]) => minutes.flatMap((minute) => times(1, minute));

  it.each<[string, number, Date[], number | undefined]>([
    ['there is a place left', 3, sent(-30, -20), undefined],
    ['all places are taken', 3, sent(-30, -20, -10), DAY - 30],
    ['two copies saved them in another order', 3, sent(-10, -30, -20), DAY - 30],
    ['an old one is free again', 3, sent(-DAY, -30, -20, -10), DAY - 30],
    ['the limit was lowered', 1, sent(-30, -20, -10), DAY - 10],
  ])('is right when %s', (_name, limit, sentAt, expected) => {
    const world = setUp(limit, sentAt);
    const until = expected === undefined ? undefined : world.at(expected);
    expect(world.open().reachedUntil(false)).toEqual(until);
  });

  it('is at most 24 hours when Gmail sends no more', () => {
    const world = setUp(3, sent(-30));
    expect(world.open(() => 0).reachedUntil(false)).toEqual(world.at(DAY));
    const run = world.open(() => 1);
    expect(run.reachedUntil(false)).toBeUndefined();
    // Gmail refused an email, although it said something else before.
    expect(run.reachedUntil(true)).toEqual(world.at(DAY));
    run.start(world.record(ANA), {});
    expect(run.reachedUntil(false)).toEqual(world.at(DAY));
  });

  it('is unknown when this account is not chosen, or before everything was read', () => {
    const world = setUp(1, sent(-30));
    expect(world.connect().reachedUntil(false)).toBeUndefined();
    world.choose('other-id');
    expect(world.open().reachedUntil(true)).toBeUndefined();
    const damaged = setUp('damaged', sent(-30));
    const run = damaged.connect();
    expect(problemOf(() => run.open())).toBe('damaged-limit');
    expect(run.reachedUntil(false)).toBeUndefined();
    const silent = setUp(3, []).connect(() => {
      throw new JobError('no-email-count');
    });
    expect(problemOf(() => silent.open())).toBe('no-email-count');
    expect(silent.reachedUntil(false)).toBeUndefined();
  });
});

describe('EC-030: what a test email needs', () => {
  const APPROVAL = 'allowedUsers/owner@example.com';

  it.each([
    [true, 'started'],
    [false, 'not-started'],
  ])('a new try needs the required record (there: %s)', (isThere, status) => {
    const world = setUp(5, []);
    world.store.put(APPROVAL, {});
    const limit = world.open();
    const ana = world.record(ANA);
    world.store.put('worker/state', { sentAt: times(1) });
    if (!isThere) world.store.remove(APPROVAL);
    expect(limit.start(ana, { status: 'sending' }, [APPROVAL]).status).toBe(status);
    expect(world.store.data(ANA)).toEqual({ status: isThere ? 'sending' : 'waiting' });
    expect(world.sentTimes()).toHaveLength(isThere ? 2 : 1);
  });

  /** Another copy changes the state before each of the first saves, and `act` does something more. */
  const startWithReport = (conflicts: number, act: (world: World, save: number) => void) => {
    const world = setUp(5, []);
    world.store.put(APPROVAL, {});
    const report = `senders/${SHOP.id}`;
    world.store.put(report, { limitReached: 'old' });
    const saves: string[][] = [];
    const database = world.store.connect(({ kind, paths }, moment) => {
      if (kind !== 'save' || moment !== 'before') return;
      saves.push(paths);
      if (saves.length > conflicts) return;
      world.store.put('worker/state', { sentAt: [] });
      act(world, saves.length);
    });
    const gmail = { emailsLeft: () => 1000 };
    const services = { database, gmail, clock: world.clock, account: SHOP };
    const own = new OwnReport(services);
    const limit = new SendLimit(services);
    limit.open();
    own.look();
    const { status } = limit.start(world.record(ANA), { status: 'sending' }, [APPROVAL], own);
    const removed = saves.map((paths) => paths.includes(report));
    return { status, removed, isOld: world.store.data(report)!['limitReached'] === 'old', world };
  };

  it.each([
    [0, [true], false],
    [3, [true, true, true, true], false],
    // The last try goes without it, because the email is more important.
    [4, [true, true, true, true, false], true],
  ])('EC-031: after %i conflicts, it starts, and the old report is', (conflicts, saves, isOld) => {
    const { world: _world, ...result } = startWithReport(conflicts, () => {});
    expect(result).toEqual({ status: 'started', removed: saves, isOld });
  });

  it.each<[string, (world: World) => void]>([
    ['the approval is gone', ({ store }) => store.remove(APPROVAL)],
    ['another account is chosen', ({ choose }) => choose('other-id')],
    ['the record changed', ({ store }) => store.put(ANA, { status: 'waiting' })],
  ])('EC-031: no try starts when %s, also the last one', (_name, change) => {
    for (const at of [1, 2, 3, 4]) {
      const result = startWithReport(4, (world, save) => {
        if (save === at) change(world);
      });
      expect(result.status).toBe('not-started');
      expect(result.removed).toEqual(Array(at).fill(true));
      expect(result.isOld).toBe(true);
      expect(result.world.store.data(ANA)).toEqual({ status: 'waiting' });
    }
  });

  it('only the chosen account can be full', () => {
    const world = setUp(1, times(1));
    expect(world.open().isFull()).toBe(true);
    world.choose('other-id');
    const other = world.open();
    expect([other.isFull(), other.isReached()]).toEqual([false, true]);
    expect(setUp(1, []).open().isFull()).toBe(false);
    expect(
      setUp(1, [])
        .open(() => 0)
        .isFull(),
    ).toBe(true);
  });
});

describe('EC-032: who was started', () => {
  const TEST = 'testEmails/one';
  const startedIn = ({ store }: World) =>
    (store.data('worker/state')!['started'] as { path: string }[]).map(({ path }) => path);

  it('remembers each recipient until her result is saved, but no test email', () => {
    const world = setUp(9, []);
    world.store.put(TEST, { status: 'waiting' });
    const limit = world.open();
    const ana = world.record(ANA);
    limit.start(ana, {});
    limit.start(world.record(BEA), {});
    expect(startedIn(world)).toEqual([ANA, BEA]);
    limit.forget(ana);
    limit.start(world.record(TEST), {});
    expect(startedIn(world)).toEqual([BEA]);
    // Another run knows her too, but it may only forget what it checked.
    const other = world.open();
    expect(other.listStarted().map(({ path }) => path)).toEqual([BEA]);
    other.forget(other.listStarted()[0]!);
    other.start(world.record(ANA), {});
    expect(startedIn(world)).toEqual([ANA]);
  });

  it('forgets her together with the place that is given back', () => {
    const world = setUp(9, []);
    const limit = world.open();
    const ana = world.record(ANA);
    limit.start(ana, {});
    limit.forget(ana);
    limit.giveBack();
    expect(world.store.data('worker/state')).toEqual({ sentAt: [], started: [] });
  });

  it('does not forget a later start of the same recipient in another run', () => {
    const world = setUp(9, []);
    const limit = world.open();
    const before = world.record(ANA);
    limit.start(before, {});
    limit.forget(before);
    world.open().start(world.record(ANA), {});
    limit.start(world.record(BEA), {});
    expect(startedIn(world)).toEqual([ANA, BEA]);
  });

  it.each<[JobProblem, unknown]>([
    // Whoever sends reports this one.
    ['damaged-record', []],
    ['no-answer', 'no-answer'],
  ])('names nobody or fails when the state cannot be read (%s)', (problem, expected) => {
    const run = setUp(9, []).connect(undefined, () => {
      throw new JobError(problem);
    });
    let result: unknown;
    const found = problemOf(() => (result = run.listStarted()));
    expect(found ?? result).toEqual(expected);
  });
});

describe('EC-029: a missing or damaged state', () => {
  const addCampaign = ({ store }: World, status: string, counts: unknown = newCounts(2)) =>
    store.put('campaigns/one', { status, counts });

  it('is created in the first run ever, which may send at once', () => {
    const world = setUp(2);
    addCampaign(world, 'running', { ...newCounts(3), skipped: 1 });
    const limit = world.open();
    expect(world.sentTimes()).toEqual([]);
    // The setting, the state, the chosen account, the finished campaigns, the tests with 4 kinds of
    // status, the running, paused and cancelled campaigns, and who is "sending".
    expect([world.store.reads, world.store.writes]).toEqual([12, 1]);
    expect(limit.start(world.record(ANA), {}).status).toBe('started');
    // It did not have to read again.
    expect(world.store.reads).toBe(13);
    expect(world.sentTimes()).toEqual([world.at(6)]);
  });

  it.each([
    ['sending', true],
    ['sent', true],
    ['uncertain', true],
    ['failed', true],
    ['waiting', false],
  ])('EC-030: a test that is "%s" shows that an email may have left: %s', (status, expected) => {
    const world = setUp(2);
    world.store.put('testEmails/one', { status });
    expect(problemOf(() => world.open())).toBe(expected ? 'lost-places' : undefined);
    expect(world.sentTimes()).toHaveLength(expected ? 400 : 0);
  });

  it.each(['paused', 'cancelled'])(
    'EC-032: a %s campaign without any email changes nothing',
    (status) => {
      const world = setUp(2);
      addCampaign(world, status);
      expect(placesLeft(world)).toBe(2);
    },
  );

  /** Fails unless nothing can be sent for 24 hours, and then everything works again. */
  const expectPause = (world: World) => {
    const run = world.connect();
    expect(problemOf(() => run.open())).toBe('lost-places');
    expect(run.isReached()).toBe(true);
    // An email that another copy was sending just now is included.
    expect(world.sentTimes()).toEqual(Array(400).fill(world.at(6)));
    world.clock.advanceMinutes(DAY + 6 - MILLISECOND);
    expect(placesLeft(world)).toBe(0);
    world.clock.advanceMinutes(MILLISECOND);
    expect(placesLeft(world)).toBe(400);
  };

  it.each<[string, (world: World) => void]>([
    ['a finished campaign', (world) => addCampaign(world, 'finished')],
    ['a sent email', (world) => addCampaign(world, 'running', { ...newCounts(2), sent: 1 })],
    ['damaged counts', (world) => addCampaign(world, 'running', 'damaged')],
    [
      'an email that is being sent',
      (world) => {
        addCampaign(world, 'running');
        world.store.put(BEA, { status: 'sending' });
      },
    ],
    [
      'a sent email in a paused campaign',
      (world) => addCampaign(world, 'paused', { ...newCounts(2), sent: 1 }),
    ],
    [
      'a sent email in a cancelled campaign',
      (world) => addCampaign(world, 'cancelled', { ...newCounts(2), sent: 1 }),
    ],
  ])('stops sending for 24 hours when it is missing, but there is %s', (_name, prepare) => {
    const world = setUp(400);
    prepare(world);
    expectPause(world);
  });

  it.each([
    ['no list', 'yesterday'],
    ['a text in the list', [...times(1), 'yesterday']],
    ['a damaged time', [new Date(NaN)]],
    ['a time that would never end', times(1, DAY + MILLISECOND)],
  ])('stops sending for 24 hours when it holds %s', (_name, sentAt) => {
    expectPause(setUp(400, sentAt));
  });

  it('stops sending for 24 hours when it holds no times at all', () => {
    const world = setUp(400);
    world.store.put('worker/state', {});
    expectPause(world);
  });

  it('accepts times that are a little later, because the clocks of two copies can differ', () => {
    expect(placesLeft(setUp(5, times(2, DAY)))).toBe(3);
  });

  it('only one of two copies creates it, and the other one ends its run', () => {
    const world = setUp(5);
    let isDone = false;
    const other: WatchSteps = ({ kind }, moment) => {
      if (kind !== 'save' || moment !== 'before' || isDone) return;
      isDone = true;
      world.open().start(world.record(ANA), {});
    };
    expect(problemOf(() => world.open(undefined, other))).toBe('places-not-saved');
    expect(world.sentTimes()).toEqual([world.at(6)]);
    expect(placesLeft(world)).toBe(4);
  });
});
