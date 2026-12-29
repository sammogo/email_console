/** The daily limit in whole runs of the job, which are interrupted at every possible place. */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeGmail } from '../../adapters/fakes/fake-gmail.ts';
import { FakeJobDatabase, type WatchSteps } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { DailyLimitError, TemporarySendError, type EmailMessage } from './email-sender.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import { sendQueue } from './send-queue.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const RECIPIENTS = 'campaigns/one/recipients';

/** A campaign for these people, with an empty state. */
const setUp = (limit: unknown, names: string[]) => {
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  const gmail = new FakeGmail(clock, 10_000);
  /** What Gmail answers for a name, one entry for each try. After these, it accepts the email. */
  const problems: Record<string, Error[]> = {};
  store.put('settings/sending', { dailyLimit: limit });
  store.put('settings/sender', { senderId: 'shop-id' });
  store.put('worker/state', { sentAt: [] });
  store.put('campaigns/one', {
    status: 'running',
    confirmedAt: clock.now(),
    template: { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'We have news.' },
    details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
    counts: newCounts(names.length),
    pictureCount: 0,
  });
  for (const name of names) {
    const person = { email: `${name}@example.com`, firstName: name, lastName: '' };
    const waiting = { status: 'waiting', attempts: 0, linkCode: `code${name}` };
    store.put(`${RECIPIENTS}/${name}`, { ...person, ...waiting });
    store.put(`customers/${name}`, { ...person, linkCode: waiting.linkCode });
  }
  const send = (message: EmailMessage) => {
    const problem = problems[message.to.split('@')[0]!]?.shift();
    if (problem) throw problem;
    gmail.send(message);
  };
  const run = (watch: WatchSteps = () => {}, how = send, emailsLeft = () => 1000) =>
    sendQueue({
      database: store.connect(watch),
      gmail: { send: how, emailsLeft },
      clock,
      siteAddress: 'https://shop.example.com',
      account: { id: 'shop-id', email: 'shop@example.com' },
    });
  const places = () => (store.data('worker/state')!['sentAt'] as Date[]).map((at) => at.getTime());
  const statuses = () => store.list(RECIPIENTS).map(({ status }) => status);
  const attempts = () => store.list(RECIPIENTS).map((one) => one['attempts']);
  return { clock, store, gmail, problems, send, run, places, statuses, attempts };
};
type World = ReturnType<typeof setUp>;

const problemOf = (work: () => unknown): JobProblem | undefined => {
  try {
    work();
    return undefined;
  } catch (error) {
    if (!(error instanceof JobError)) throw error;
    return error.problem;
  }
};

describe('EC-029: the places while a run is interrupted anywhere', () => {
  const LIMIT = 3;
  type Interrupt = (kind: 'find' | 'read' | 'save' | 'gmail') => void;

  /** One run in which places are used, given back because of the time, and given back by Gmail. */
  const setUpHistory = () => {
    const world = setUp(LIMIT, ['ana', 'bea', 'cleo', 'dora', 'emma']);
    world.problems['cleo'] = [new TemporarySendError()];
    world.problems['dora'] = [new DailyLimitError()];
    return world;
  };

  /**
   * Every accepted email has a saved place already, which does not end before the email is 24 hours
   * old. This fails when a place is saved too late, is lost, or becomes free too early.
   */
  const expectPlaces = ({ clock, gmail, places }: World, when: string) => {
    const now = clock.now().getTime();
    const newestFirst = (times: number[]) =>
      times.filter((time) => now - time < DAY).sort((a, b) => b - a);
    const saved = newestFirst(places());
    const accepted = newestFirst(gmail.sent.map(({ at }) => at.getTime()));
    const uncovered = accepted.filter((time, index) => !(saved[index]! >= time));
    expect(uncovered, when).toEqual([]);
    expect(accepted.length, when).toBeLessThanOrEqual(LIMIT);
  };

  const runWith = (world: World, interrupt: Interrupt, when: string) => {
    let isSlow = true;
    return problemOf(() =>
      world.run(
        ({ kind, paths, changes }, moment) => {
          const isBea = paths[0]!.endsWith('/bea') && changes[0]?.data['status'] === 'sending';
          if (isSlow && isBea && moment === 'after') {
            isSlow = false;
            world.clock.advanceMinutes(1);
          }
          expectPlaces(world, when);
          interrupt(kind);
        },
        (message) => {
          interrupt('gmail');
          world.send(message);
          expectPlaces(world, when);
          interrupt('gmail');
        },
      ),
    );
  };

  const PLACES = (() => {
    let count = 0;
    runWith(setUpHistory(), () => (count += 1), 'counting');
    return Array.from({ length: count }, (_, place) => place);
  })();

  const actAt = (place: number, act: Interrupt): Interrupt => {
    let count = 0;
    return (kind) => {
      if (count++ === place) act(kind);
    };
  };

  /** Goes to each moment when a place becomes free, until everybody had her turn. */
  const expectGoodEnd = (world: World, when: string) => {
    for (let runs = 0; runs < 12; runs++) {
      const now = world.clock.now().getTime();
      const waits = world.places().map((time) => time + DAY - now);
      const next = Math.min(...waits.filter((wait) => wait > 0));
      world.clock.advanceMinutes(runs % 2 === 0 || next === Infinity ? 11 : next / MINUTE);
      expect(problemOf(world.run), when).toBeUndefined();
      expectPlaces(world, when);
    }
    expect(world.store.data('campaigns/one')!['status'], when).toBe('finished');
    const sentTo = world.gmail.sent.map(({ to }) => to);
    expect(new Set(sentTo).size, when).toBe(sentTo.length);
    // Nobody lost her turn because of the limit or the time.
    const isLost = (status: unknown) => status !== 'sent' && status !== 'uncertain';
    expect(world.statuses().filter(isLost), when).toEqual([]);
  };

  it('uses one place for each attempt, and gives back those of emails that never left', () => {
    const world = setUpHistory();
    expect(runWith(world, () => {}, 'alone')).toBeUndefined();
    // Bea was too late, and Gmail refused Dora. Ana and Cleo used a place.
    expect(world.statuses()).toEqual(['sent', 'waiting', 'waiting', 'waiting', 'waiting']);
    expect(world.attempts()).toEqual([1, 0, 1, 0, 0]);
    expect(world.places()).toHaveLength(2);
    expect(PLACES.length).toBeGreaterThan(30);
    expectGoodEnd(world, 'alone');
    expect(world.statuses()).toEqual(Array(5).fill('sent'));
  });

  it('AC-1, AC-3: every email has its place when the run stops there', () => {
    for (const place of PLACES) {
      const world = setUpHistory();
      let count = 0;
      const stop = () => {
        if (count++ >= place) throw new JobError('no-answer');
      };
      runWith(world, stop, `stopped at ${place}`);
      expectGoodEnd(world, `stopped at ${place}`);
    }
  });

  it('AC-1, AC-3: every email has its place when an answer is lost there', () => {
    for (const place of PLACES) {
      const world = setUpHistory();
      const lose: Interrupt = (kind) => {
        if (kind === 'gmail') throw new Error('Nobody knows');
        throw new JobError(kind === 'save' ? 'maybe-saved' : 'no-answer');
      };
      runWith(world, actAt(place, lose), `lost at ${place}`);
      expectGoodEnd(world, `lost at ${place}`);
    }
  });

  it.each([0, 2, 5])(
    'AC-1: every email has its place when another copy works there, %i minutes later',
    (minutes) => {
      for (const place of PLACES) {
        const world = setUpHistory();
        const when = `another copy at ${place}`;
        const other = () => {
          world.clock.advanceMinutes(minutes);
          runWith(world, () => {}, when);
        };
        runWith(world, actAt(place, other), when);
        expectGoodEnd(world, when);
      }
    },
  );
});

describe('EC-029: a job that cannot send for a while', () => {
  it('a damaged limit stops only the sending, until the owner saves it again', () => {
    const world = setUp('100', ['ana', 'bea']);
    const { clock, store } = world;
    const ana = store.data(`${RECIPIENTS}/ana`)!;
    const sendingAt = new Date(clock.now().getTime() - 11 * MINUTE);
    store.put(`${RECIPIENTS}/ana`, { ...ana, status: 'sending', attempts: 1, sendingAt });
    for (let runs = 0; runs < 3; runs++) {
      expect(problemOf(world.run)).toBe('damaged-limit');
      expect(world.statuses()).toEqual(['uncertain', 'waiting']);
      expect(world.attempts()).toEqual([1, 0]);
      expect(world.gmail.sent).toEqual([]);
      clock.advanceMinutes(10);
    }
    store.put('settings/sending', { dailyLimit: 100 });
    expect(world.run()).toEqual({ sent: 1 });
    expect(store.data('campaigns/one')!['status']).toBe('finished');
  });

  it('AC-4, AC-5: a day without any emails left at Gmail costs little and loses nobody', () => {
    const world = setUp(100, ['ana', 'bea']);
    const { reads, writes } = world.store;
    for (let runs = 0; runs < 144; runs++) {
      expect(world.run(undefined, undefined, () => 0)).toEqual({ sent: 0 });
      world.clock.advanceMinutes(10);
    }
    // No request, nobody left behind, nobody to erase, the campaign, nobody who is "sending", no test,
    // the limit with its state and the chosen account, and the report.
    expect([world.store.reads - reads, world.store.writes - writes]).toEqual([144 * 10, 144]);
    expect(world.statuses()).toEqual(['waiting', 'waiting']);
    expect(world.attempts()).toEqual([0, 0]);
    expect(world.places()).toEqual([]);
    expect(world.run()).toEqual({ sent: 2 });
  });
});
