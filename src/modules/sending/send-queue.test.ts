import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeGmail } from '../../adapters/fakes/fake-gmail.ts';
import {
  FakeJobDatabase,
  type DatabaseStep,
  type WatchSteps,
} from '../../adapters/fakes/fake-job-database.ts';
import { newCounts, type CampaignCounts } from '../campaigns/counts.ts';
import { STANDARD_FALLBACKS } from '../templates/name-fields.ts';
import { buildEmail } from './build-email.ts';
import {
  DailyLimitError,
  FailedSendError,
  TemporarySendError,
  type EmailMessage,
  type EmailSender,
} from './email-sender.ts';
import type { JobDatabase } from './job-database.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import { sendQueue } from './send-queue.ts';

const MILLISECOND = 1 / 60_000;
const SITE = 'https://shop.example.com';
const TEMPLATE = {
  subject: 'Hello {{firstName}}',
  heading: '',
  text: 'Hi {{firstName}}, we have news.',
  buttonLabel: '',
  buttonUrl: '',
  fallbacks: STANDARD_FALLBACKS,
};
const DETAILS = {
  name: 'Example Shop',
  address: '1 Main Street',
  email: 'shop@example.com',
  phone: '',
};
const customer = (name: string) => ({
  email: `${name}@example.com`,
  firstName: name,
  lastName: 'Example',
  linkCode: `code${name}`,
});
const waiting = (name: string) => ({ ...customer(name), status: 'waiting', attempts: 0 });
const numbered = (count: number) => Array.from({ length: count }, (_, index) => `c${1000 + index}`);
const NOTHING: WatchSteps = () => {};

/** One database, one Gmail and one clock, which any number of runs share. */
class World {
  readonly clock = new FakeClock();
  readonly store = new FakeJobDatabase(this.clock);
  readonly gmail: FakeGmail;
  /** What Gmail answers for a name, one entry for each try. After these, it accepts the email. */
  readonly problems: Record<string, Error[]> = {};
  /** Everybody whose email reached Gmail, also when it was not accepted. */
  readonly tried: string[] = [];

  constructor(dailyLimit = 10_000) {
    this.gmail = new FakeGmail(this.clock, dailyLimit);
  }

  addCampaign(id: string, names: string[], change: Record<string, unknown> = {}): this {
    this.store.put(`campaigns/${id}`, {
      status: 'running',
      confirmedAt: this.clock.now(),
      template: TEMPLATE,
      details: DETAILS,
      counts: newCounts(names.length),
      pictureCount: 0,
      ...change,
    });
    for (const name of names) this.put(id, name);
    return this;
  }

  put(id: string, name: string, change: Record<string, unknown> = {}): void {
    this.store.put(`campaigns/${id}/recipients/${name}`, { ...waiting(name), ...change });
  }

  person = (name: string, id = 'one') => this.store.data(`campaigns/${id}/recipients/${name}`)!;
  campaign = (id = 'one') => this.store.data(`campaigns/${id}`)!;
  statuses = (id = 'one') => this.store.list(`campaigns/${id}/recipients`).map((one) => one.status);
  sentTo = () => this.gmail.sent.map(({ to }) => to.split('@')[0]);

  readonly sender: EmailSender = {
    send: (message) => {
      const name = message.to.split('@')[0]!;
      this.tried.push(name);
      const problem = this.problems[name]?.shift();
      if (problem) throw problem;
      this.gmail.send(message);
    },
  };

  run(database: JobDatabase = this.store, gmail: EmailSender = this.sender): { sent: number } {
    return sendQueue({ database, gmail, clock: this.clock, siteAddress: SITE });
  }

  /** One run that another run or a problem interrupts. */
  runWith(watch: WatchSteps, send?: (message: EmailMessage) => void): { sent: number } {
    return this.run(this.store.connect(watch), send && { send });
  }

  /** Fails when the counts or the status of a campaign do not match its recipients. */
  expectConsistent(id = 'one'): void {
    const statuses = this.statuses(id);
    const count = (status: string) => statuses.filter((one) => one === status).length;
    const { counts, status } = this.campaign(id);
    expect(counts).toEqual({
      total: statuses.length,
      sent: count('sent'),
      failed: count('failed'),
      uncertain: count('uncertain'),
      skipped: count('skipped'),
    });
    const open = count('waiting') + count('sending');
    expect(status).toBe(open === 0 ? 'finished' : 'running');
  }

  expectNobodyTwice(): void {
    expect(new Set(this.sentTo()).size).toBe(this.gmail.sent.length);
  }
}

const isStart = ({ changes }: DatabaseStep) => changes[0]?.data['status'] === 'sending';
const isResult = ({ changes }: DatabaseStep) => changes.length === 2;
const problemOf = (work: () => unknown): JobProblem | undefined => {
  try {
    work();
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(JobError);
    return (error as JobError).problem;
  }
};
/** Does something once, at the first step that fits. */
const once = (
  fits: (step: DatabaseStep) => boolean,
  when: 'before' | 'after',
  act: () => void,
): WatchSteps => {
  let isDone = false;
  return (step, moment) => {
    if (isDone || moment !== when || !fits(step)) return;
    isDone = true;
    act();
  };
};

describe('EC-027: sending a campaign', () => {
  it('AC-1: sends each of 3 recipients exactly one email, and finishes the campaign', () => {
    const world = new World().addCampaign('one', ['ana', 'bea', 'cleo'], { name: 'Spring' });
    expect(world.run()).toEqual({ sent: 3 });
    expect(world.sentTo()).toEqual(['ana', 'bea', 'cleo']);
    const real = buildEmail({
      template: TEMPLATE,
      details: DETAILS,
      customer: customer('ana'),
      siteAddress: SITE,
      pictures: [],
    });
    const { at: _at, ...email } = world.gmail.sent[0]!;
    expect({ status: 'built', email }).toEqual(real);
    expect(world.person('ana')).toEqual({
      ...waiting('ana'),
      status: 'sent',
      attempts: 1,
      sendingAt: world.clock.now(),
    });
    expect(world.statuses()).toEqual(['sent', 'sent', 'sent']);
    expect(world.campaign()).toEqual({
      name: 'Spring',
      status: 'finished',
      confirmedAt: world.clock.now(),
      template: TEMPLATE,
      details: DETAILS,
      counts: { ...newCounts(3), sent: 3 },
      pictureCount: 0,
    });
    expect(world.run()).toEqual({ sent: 0 });
    expect(world.gmail.sent).toHaveLength(3);
  });

  it('AC-2: saves "sending" with the time before Gmail gets the email', () => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    const seen: unknown[] = [];
    world.runWith(NOTHING, (message) => {
      const { status, attempts, sendingAt } = world.person(message.to.split('@')[0]!);
      seen.push([status, attempts, sendingAt, (world.campaign().counts as CampaignCounts).sent]);
      world.clock.advanceMinutes(0.5);
    });
    expect(seen).toEqual([
      ['sending', 1, new Date('2026-01-05T09:00:00.000Z'), 0],
      ['sending', 1, new Date('2026-01-05T09:00:30.000Z'), 1],
    ]);
  });

  it('AC-3: never sends again after a crash right after Gmail accepted the email', () => {
    const world = new World().addCampaign('one', ['ana']);
    let isDead = false;
    const die = () => {
      if (isDead) throw new Error('The program is gone.');
    };
    expect(() =>
      world.runWith(die, (message) => {
        world.gmail.send(message);
        isDead = true;
        die();
      }),
    ).toThrow('The program is gone.');
    expect(world.statuses()).toEqual(['sending']);
    expect(world.gmail.sent).toHaveLength(1);

    world.clock.advanceMinutes(11);
    for (let runs = 0; runs < 11; runs++) {
      expect(world.run()).toEqual({ sent: 0 });
      expect(world.statuses()).toEqual(['uncertain']);
      world.expectConsistent();
      world.clock.advanceMinutes(10);
    }
    expect(world.gmail.sent).toHaveLength(1);
    expect(world.campaign().counts).toEqual({ ...newCounts(1), uncertain: 1 });
  });

  it('AC-3: waits until more than 10 minutes have passed', () => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    world.put('one', 'ana', { status: 'sending', attempts: 1, sendingAt: world.clock.now() });
    world.clock.advanceMinutes(10);
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.statuses()).toEqual(['sending', 'sent']);
    world.expectConsistent();
    world.clock.advanceMinutes(MILLISECOND);
    expect(world.run()).toEqual({ sent: 0 });
    expect(world.statuses()).toEqual(['uncertain', 'sent']);
    world.expectConsistent();
    expect(world.sentTo()).toEqual(['bea']);
  });

  it('AC-3: uses the time of the change when the saved time is damaged', () => {
    const world = new World().addCampaign('one', ['ana']);
    world.put('one', 'ana', { status: 'sending', sendingAt: 'yesterday' });
    world.clock.advanceMinutes(10);
    world.run();
    expect(world.statuses()).toEqual(['sending']);
    world.clock.advanceMinutes(1);
    world.run();
    expect(world.statuses()).toEqual(['uncertain']);
    expect(world.sentTo()).toEqual([]);
  });

  it('AC-4: only the run that saved "sending" first sends the email', () => {
    const world = new World().addCampaign('one', ['ana', 'bea', 'cleo']);
    const results: unknown[] = [];
    // The other run starts when this one has read everybody and is about to save "sending".
    const other = once(isStart, 'before', () => results.push(world.run()));
    results.push(world.runWith(other));
    expect(results).toEqual([{ sent: 3 }, { sent: 0 }]);
    expect(world.sentTo()).toEqual(['ana', 'bea', 'cleo']);
    world.expectConsistent();
  });

  it('AC-4: two runs share the work, and both count correctly', () => {
    const names = numbered(6);
    const world = new World().addCampaign('one', names);
    const results: unknown[] = [];
    // The other run sends everything else while this one waits for Gmail.
    const isSending = once(isResult, 'before', () => results.push(world.run()));
    results.push(world.runWith(isSending));
    expect(results).toEqual([{ sent: 5 }, { sent: 1 }]);
    world.expectNobodyTwice();
    world.expectConsistent();
    expect(world.campaign()).toMatchObject({
      status: 'finished',
      counts: { ...newCounts(6), sent: 6 },
    });
  });

  it('AC-5: tries a temporary problem again in the next run, 3 times in total', () => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    world.problems['ana'] = [1, 2, 3].map(() => new TemporarySendError());
    const seen = [1, 2, 3, 4].map(() => {
      const { sent } = world.run();
      world.expectConsistent();
      world.clock.advanceMinutes(10);
      return [sent, world.person('ana').status, world.person('ana').attempts];
    });
    expect(seen).toEqual([
      [1, 'waiting', 1],
      [0, 'waiting', 2],
      [0, 'failed', 3],
      [0, 'failed', 3],
    ]);
    expect(world.tried).toEqual(['ana', 'bea', 'ana', 'ana']);
    expect(world.campaign().counts).toEqual({ ...newCounts(2), sent: 1, failed: 1 });
    expect(world.campaign().status).toBe('finished');
  });

  it('AC-5: can still succeed the third time', () => {
    const world = new World().addCampaign('one', ['ana']);
    world.problems['ana'] = [new TemporarySendError(), new TemporarySendError()];
    expect([1, 2, 3].map(() => world.run().sent)).toEqual([0, 0, 1]);
    expect(world.person('ana')).toMatchObject({ status: 'sent', attempts: 3 });
    world.expectConsistent();
  });

  it.each<[JobProblem, 'before' | 'after']>([
    ['maybe-saved', 'before'],
    ['maybe-saved', 'after'],
    ['free-limit', 'before'],
    ['no-permission', 'before'],
  ])('AC-6: sends nothing after "%s" (%s saving "sending")', (problem, moment) => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    const fail = once(isStart, moment, () => {
      throw new JobError(problem);
    });
    expect(problemOf(() => world.runWith(fail))).toBe(problem);
    expect(world.tried).toEqual([]);
    expect(world.statuses()).toEqual([moment === 'after' ? 'sending' : 'waiting', 'waiting']);
    world.clock.advanceMinutes(11);
    world.run();
    expect(world.statuses()).toEqual([moment === 'after' ? 'uncertain' : 'sent', 'sent']);
    world.expectConsistent();
  });

  it('AC-6: goes on with the next recipient when only one "sending" is refused', () => {
    const world = new World().addCampaign('one', ['ana', 'bea', 'cleo']);
    const refuse: WatchSteps = (step) => {
      if (isStart(step) && step.paths[0]!.endsWith('ana')) throw new JobError('refused-request');
    };
    expect(problemOf(() => world.runWith(refuse))).toBe('refused-request');
    expect(world.sentTo()).toEqual(['bea', 'cleo']);
    expect(world.statuses()).toEqual(['waiting', 'sent', 'sent']);
    world.expectConsistent();
  });

  it('AC-6: ends the run with an unexpected error, and sends nothing', () => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    const fail = once(isStart, 'before', () => {
      throw new TypeError('Something else');
    });
    expect(() => world.runWith(fail)).toThrow('Something else');
    expect(world.tried).toEqual([]);
  });

  it('AC-7: the results add up to the total', () => {
    const names = ['ana', 'bea', 'cleo', 'dora', 'emma', 'fay'];
    const world = new World().addCampaign('one', names);
    world.put('one', 'dora', { linkCode: '' });
    world.store.put('campaigns/one/recipients/fay', { status: 'skipped' });
    world.store.put('campaigns/one', {
      ...world.campaign(),
      counts: { ...newCounts(6), skipped: 1 },
    });
    world.problems['bea'] = [new FailedSendError()];
    world.problems['cleo'] = [new Error('Nobody knows')];
    expect(world.run()).toEqual({ sent: 2 });
    expect(world.statuses()).toEqual(['sent', 'failed', 'uncertain', 'failed', 'sent', 'skipped']);
    expect(world.campaign()).toMatchObject({
      status: 'finished',
      counts: { total: 6, sent: 2, failed: 2, uncertain: 1, skipped: 1 },
    });
    // Her email could not be built, so Gmail never saw it.
    expect(world.person('dora').attempts).toBe(0);
    expect(world.tried).toEqual(['ana', 'bea', 'cleo', 'emma']);
  });
});

describe('EC-027: the queue', () => {
  it('reads one document when there is nothing to do', () => {
    const world = new World();
    expect(world.run()).toEqual({ sent: 0 });
    expect([world.store.reads, world.store.writes]).toEqual([1, 0]);
  });

  it('sends the oldest confirmed campaign first, and only running ones', () => {
    const world = new World(3);
    const at = (day: number) => ({ confirmedAt: new Date(`2026-01-0${day}T09:00:00.000Z`) });
    world.addCampaign('a', ['ana'], at(4)).addCampaign('b', ['bea', 'bob'], at(2));
    world.addCampaign('c', ['cleo'], at(3)).addCampaign('d', ['dora'], { status: 'preparing' });
    expect(world.run()).toEqual({ sent: 3 });
    expect(world.sentTo()).toEqual(['bea', 'bob', 'cleo']);
    expect(['a', 'b', 'c', 'd'].map((id) => world.campaign(id).status)).toEqual([
      'running',
      'finished',
      'finished',
      'preparing',
    ]);
    expect(world.person('dora', 'd').status).toBe('waiting');
  });

  it('ends without losing an attempt when the limit is reached', () => {
    const world = new World(1).addCampaign('one', ['ana', 'bea', 'cleo']);
    world.addCampaign('two', ['dora'], { confirmedAt: new Date('2026-01-06T09:00:00.000Z') });
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.tried).toEqual(['ana', 'bea']);
    expect(world.statuses()).toEqual(['sent', 'waiting', 'waiting']);
    expect(world.person('bea').attempts).toBe(0);
    expect(world.statuses('two')).toEqual(['waiting']);
    world.expectConsistent();
    // She never becomes "failed", however long it takes.
    for (let runs = 0; runs < 5; runs++) expect(world.run()).toEqual({ sent: 0 });
    expect(world.person('bea')).toMatchObject({ status: 'waiting', attempts: 0 });
    world.clock.advanceMinutes(24 * 60);
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.sentTo()).toEqual(['ana', 'bea']);
  });

  it('keeps the earlier attempts when the limit is reached', () => {
    const world = new World().addCampaign('one', ['ana']);
    world.problems['ana'] = [new TemporarySendError(), new DailyLimitError()];
    world.run();
    world.run();
    expect(world.person('ana')).toMatchObject({ status: 'waiting', attempts: 1 });
  });

  it.each([
    ['temporary', () => new TemporarySendError(), 'waiting'],
    ['unclear', () => new Error('Nobody knows'), 'uncertain'],
  ])('ends after 3 %s problems in a row', (_name, problem, status) => {
    const names = ['ana', 'bea', 'cleo', 'dora', 'emma', 'fay', 'gil'];
    const world = new World().addCampaign('one', names);
    for (const name of names) world.problems[name] = [problem()];
    world.problems['cleo'] = [];
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.tried).toEqual(['ana', 'bea', 'cleo', 'dora', 'emma', 'fay']);
    expect(world.statuses()).toEqual([status, status, 'sent', status, status, status, 'waiting']);
    world.expectConsistent();
  });

  it('works through more recipients than one search finds, and gives each one turn', () => {
    const names = numbered(65);
    const world = new World().addCampaign('one', names);
    // Two of three have a temporary problem, so more than 20 of them stay in the way.
    names.forEach((name, index) => {
      if (index % 3 > 0) world.problems[name] = [new TemporarySendError()];
    });
    expect(world.run()).toEqual({ sent: 22 });
    expect(world.tried).toEqual(names);
    world.expectConsistent();
    world.tried.length = 0;
    expect(world.run()).toEqual({ sent: 43 });
    expect(world.tried).toHaveLength(43);
    expect(world.campaign().status).toBe('finished');
  });

  it('reads and writes little for 100 emails of a campaign with 1,400 recipients', () => {
    const world = new World(100).addCampaign('one', numbered(1400));
    expect(world.run()).toEqual({ sent: 100 });
    // The campaign, nobody who is "sending", and 6 searches for 20 who wait.
    expect(world.store.reads).toBe(1 + 1 + 6 * 20);
    // 3 for each email, and 2 for the one that Gmail refused.
    expect(world.store.writes).toBe(3 * 100 + 2);
  });

  it('does not search again after a search that found everybody', () => {
    const world = new World().addCampaign('one', numbered(20));
    world.run();
    expect(world.store.reads).toBe(1 + 1 + 20 + 1);
    const smaller = new World().addCampaign('one', numbered(19));
    smaller.run();
    expect(smaller.store.reads).toBe(1 + 1 + 19);
  });
});

describe('EC-027: the time of a run', () => {
  const slow = (minutes: number, ...names: string[]) => {
    const world = new World().addCampaign('one', names);
    const result = world.runWith(NOTHING, (message) => {
      world.gmail.send(message);
      world.clock.advanceMinutes(minutes);
    });
    world.expectConsistent();
    return { world, sent: result.sent };
  };

  it('starts no email after 4 minutes and 30 seconds, and a later run continues', () => {
    const { world, sent } = slow(1, ...numbered(8));
    expect(sent).toBe(5);
    expect(world.run()).toEqual({ sent: 3 });
    world.expectNobodyTwice();
    world.expectConsistent();
  });

  it.each([
    [4.5, 1],
    [4.5 - MILLISECOND, 2],
  ])('after %d minutes, it has sent %i emails', (minutes, expected) => {
    expect(slow(minutes, 'ana', 'bea').sent).toBe(expected);
  });

  it('does not even search when the time is over', () => {
    const world = new World().addCampaign('one', ['ana']).addCampaign('two', ['bea']);
    const searches: string[] = [];
    world.runWith(({ kind, paths }, moment) => {
      if (kind !== 'find' || moment !== 'after') return;
      searches.push(paths[0]!);
      if (searches.length === 3) world.clock.advanceMinutes(5);
    });
    // The running campaigns, and then those who are "sending" in each of them.
    expect(searches).toEqual(['campaigns', 'campaigns/one/recipients', 'campaigns/two/recipients']);
    expect(world.tried).toEqual([]);
  });

  it.each([
    [1, 0, 'waiting', 0],
    [1 - MILLISECOND, 1, 'sent', 1],
  ])('when saving "sending" took %d minutes, it sends %i', (minutes, sent, status, attempts) => {
    const world = new World().addCampaign('one', ['ana']);
    const wait = once(isStart, 'after', () => world.clock.advanceMinutes(minutes));
    expect(world.runWith(wait)).toEqual({ sent });
    expect(world.gmail.sent).toHaveLength(sent);
    expect(world.person('ana')).toMatchObject({ status, attempts });
    world.expectConsistent();
  });

  it('a slow run never sends after another run made her "uncertain"', () => {
    const world = new World().addCampaign('one', ['ana']);
    const sleep = once(isStart, 'after', () => {
      world.clock.advanceMinutes(11);
      world.run();
    });
    expect(world.runWith(sleep)).toEqual({ sent: 0 });
    expect(world.tried).toEqual([]);
    expect(world.statuses()).toEqual(['uncertain']);
    world.expectConsistent();
  });
});

describe('EC-027: damaged data', () => {
  const later = { confirmedAt: new Date('2026-01-06T09:00:00.000Z') };

  it.each<[JobProblem, Record<string, unknown>]>([
    ['damaged-campaign', { template: undefined }],
    ['campaign-with-pictures', { pictureCount: 1 }],
  ])('sends nothing for one campaign (%s), but sends the others', (problem, change) => {
    const world = new World().addCampaign('one', ['ana'], change);
    world.addCampaign('two', ['bea'], later);
    expect(problemOf(() => world.run())).toBe(problem);
    expect(world.sentTo()).toEqual(['bea']);
    expect(world.statuses('one')).toEqual(['waiting']);
    expect(world.campaign('one').status).toBe('running');
    world.expectConsistent('two');
  });

  it('reports the first problem', () => {
    const world = new World().addCampaign('one', ['ana'], { pictureCount: 1 });
    world.addCampaign('two', ['bea'], { details: undefined });
    expect(problemOf(() => world.run())).toBe('campaign-with-pictures');
  });

  it('makes a damaged recipient "failed", and sends to the others', () => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    world.put('one', 'ana', { email: 5 });
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.statuses()).toEqual(['failed', 'sent']);
    world.expectConsistent();
  });

  it('goes on with the next campaign when Firestore refuses a search in one', () => {
    const world = new World().addCampaign('one', ['ana']).addCampaign('two', ['bea'], later);
    const refuse: WatchSteps = ({ paths }) => {
      if (paths[0] === 'campaigns/one/recipients') throw new JobError('refused-request');
    };
    expect(problemOf(() => world.runWith(refuse))).toBe('refused-request');
    expect(world.sentTo()).toEqual(['bea']);
  });

  /** Firestore refuses to save "sending" for these recipients. Returns whom the run tried. */
  const refuseStarts = (world: World, isRefused: (path: string) => boolean) => {
    const starts: string[] = [];
    const refuse: WatchSteps = (step, moment) => {
      if (!isStart(step) || moment === 'after') return;
      starts.push(step.paths[0]!.split('/').at(-1)!);
      if (isRefused(step.paths[0]!)) throw new JobError('refused-request');
    };
    expect(problemOf(() => world.runWith(refuse))).toBe('refused-request');
    return starts;
  };

  it('leaves a campaign after 3 refusals in a row, with few reads, and sends the others', () => {
    const names = numbered(1400);
    const world = new World().addCampaign('one', names).addCampaign('two', ['bea'], later);
    const starts = refuseStarts(world, (path) => path.startsWith('campaigns/one/'));
    expect(starts).toEqual([...names.slice(0, 3), 'bea']);
    expect(world.sentTo()).toEqual(['bea']);
    // 2 campaigns, nobody who is "sending" in both, one search for 20 who wait, and Bea.
    expect(world.store.reads).toBe(2 + 2 + 20 + 1);
    world.expectConsistent('one');
    world.expectConsistent('two');
  });

  it('does not search again when the third refusal is the last one of a search', () => {
    const names = numbered(30);
    const world = new World().addCampaign('one', names);
    const refused = names.slice(17, 20);
    const starts = refuseStarts(world, (path) => refused.some((name) => path.endsWith(name)));
    expect(starts).toEqual(names.slice(0, 20));
    expect(world.store.reads).toBe(1 + 1 + 20);
  });

  it('counts only refusals in a row, and separately for each campaign', () => {
    const world = new World().addCampaign('one', ['a', 'b', 'c', 'd', 'e']);
    world.addCampaign('two', ['f', 'g'], later);
    const refused = ['a', 'b', 'd', 'e', 'f'];
    const starts = refuseStarts(world, (path) => refused.includes(path.split('/').at(-1)!));
    expect(starts).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(world.sentTo()).toEqual(['c', 'g']);
  });

  it('sends nothing more for a campaign whose results cannot be saved', () => {
    const world = new World().addCampaign('one', ['ana', 'bea', 'cleo']);
    world.addCampaign('two', ['dora'], later);
    const refuse: WatchSteps = (step) => {
      if (step.paths[1] === 'campaigns/one') throw new JobError('refused-request');
    };
    const run = () => problemOf(() => world.runWith(refuse));
    expect(run()).toBe('refused-request');
    expect(world.sentTo()).toEqual(['ana', 'dora']);
    expect(world.statuses()).toEqual(['sending', 'waiting', 'waiting']);
    // As long as this lasts, no other email is started for it.
    world.clock.advanceMinutes(11);
    expect(run()).toBe('refused-request');
    expect(world.sentTo()).toEqual(['ana', 'dora']);
    expect(world.run()).toEqual({ sent: 2 });
    expect(world.statuses()).toEqual(['uncertain', 'sent', 'sent']);
    world.expectConsistent();
  });

  it('ends the whole run when Firestore does not answer', () => {
    const world = new World().addCampaign('one', ['ana']).addCampaign('two', ['bea'], later);
    const lose = once(
      ({ paths }) => paths[0] === 'campaigns/one/recipients',
      'before',
      () => {
        throw new JobError('no-answer');
      },
    );
    expect(problemOf(() => world.runWith(lose))).toBe('no-answer');
    expect(world.tried).toEqual([]);
  });
});

/** Every place where a run can be interrupted, in the order in which it reaches them. */
type Interrupt = (kind: DatabaseStep['kind'] | 'gmail', moment: 'before' | 'after') => void;

describe('EC-027: a run that is interrupted at any place', () => {
  const setUp = () => {
    const world = new World().addCampaign('one', ['ana', 'bea', 'cleo', 'dora']);
    // One result of each kind, and one who gets a second try.
    world.problems['bea'] = [new TemporarySendError()];
    world.put('one', 'cleo', { linkCode: '' });
    // A run that stopped long ago left her behind.
    const sendingAt = new Date('2026-01-05T08:00:00.000Z');
    world.put('one', 'dora', { status: 'sending', attempts: 1, sendingAt });
    return world;
  };
  const runWith = (world: World, interrupt: Interrupt) => {
    try {
      world.runWith(
        ({ kind }, moment) => {
          // Nothing is ever saved that does not add up.
          world.expectConsistent();
          interrupt(kind, moment);
        },
        (message) => {
          interrupt('gmail', 'before');
          world.sender.send(message);
          interrupt('gmail', 'after');
        },
      );
    } catch (error) {
      if (!(error instanceof JobError)) throw error;
    }
  };
  /** Ends the run at this place, as when Google stops it. */
  const stopAt = (place: number): Interrupt => {
    let places = 0;
    return () => {
      if (places++ >= place) throw new JobError('no-answer');
    };
  };
  /** Does something at this place, and then the run continues. */
  const actAt = (place: number, act: Interrupt): Interrupt => {
    let places = 0;
    return (kind, moment) => {
      if (places++ === place) act(kind, moment);
    };
  };
  const PLACES = (() => {
    let places = 0;
    runWith(setUp(), () => {
      places += 1;
    });
    return Array.from({ length: places }, (_, place) => place);
  })();

  /** Lets later runs do the rest, and checks everything that must be true in the end. */
  const expectGoodEnd = (world: World) => {
    world.expectConsistent();
    for (let runs = 0; runs < 4; runs++) {
      world.clock.advanceMinutes(11);
      world.run();
      world.expectConsistent();
    }
    world.expectNobodyTwice();
    expect(world.campaign().status).toBe('finished');
    const sent = world.sentTo();
    for (const { email, status } of world.store.list('campaigns/one/recipients')) {
      const name = (email as string).split('@')[0];
      if (status === 'sent') expect(sent).toContain(name);
      if (status === 'failed') expect(sent).not.toContain(name);
    }
    expect(world.person('cleo').status).toBe('failed');
    expect(world.person('dora').status).toBe('uncertain');
    expect(sent).not.toContain('dora');
  };

  it('has enough places to be a useful test', () => {
    expect(PLACES.length).toBeGreaterThan(20);
  });

  it('AC-3: nobody gets a second email when it stops there', () => {
    for (const place of PLACES) {
      const world = setUp();
      runWith(world, stopAt(place));
      expectGoodEnd(world);
    }
  });

  it('AC-6: nobody gets a second email when one answer is lost there', () => {
    for (const place of PLACES) {
      const world = setUp();
      runWith(
        world,
        actAt(place, (kind) => {
          if (kind === 'gmail') throw new Error('Nobody knows');
          throw new JobError(kind === 'save' ? 'maybe-saved' : 'no-answer');
        }),
      );
      expectGoodEnd(world);
    }
  });

  it.each([0, 5, 11])(
    'AC-4: nobody gets a second email when another run works there, %i minutes later',
    (minutes) => {
      for (const place of PLACES) {
        const world = setUp();
        const other = () => {
          world.clock.advanceMinutes(minutes);
          world.run();
        };
        runWith(world, actAt(place, other));
        expectGoodEnd(world);
      }
    },
  );

  it('AC-4: nobody gets a second email when another run starts there and stops anywhere', () => {
    for (const place of PLACES) {
      for (const otherPlace of PLACES) {
        const world = setUp();
        runWith(
          world,
          actAt(place, () => runWith(world, stopAt(otherPlace))),
        );
        expectGoodEnd(world);
      }
    }
  });
});

/** Always gives the same numbers for the same start, so that a failure can be repeated. */
const randomFrom = (start: number) => {
  let state = start;
  /** From 0 up to 1. */
  return (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
};

describe('EC-027: many problems at once', () => {
  const NAMES = ['ana', 'bea', 'cleo', 'dora', 'emma'];
  const IDS = ['one', 'two'];

  /** The same people get two campaigns. The subject tells which email it was. */
  const setUp = () => {
    const world = new World();
    for (const id of IDS) {
      world.addCampaign(id, NAMES, { template: { ...TEMPLATE, subject: `${id} {{firstName}}` } });
    }
    return world;
  };

  /** One run in which steps fail, are slow, lose their answers, or meet other runs. */
  const runBadly = (world: World, random: () => number, depth = 0): void => {
    const startedAt = world.clock.now().getTime();
    const gone = new Error('The program is gone.');
    let isGone = false;
    const live = () => {
      // Google stops a run after 6 minutes.
      isGone ||= world.clock.now().getTime() - startedAt > 6 * 60_000 || random() < 0.01;
      if (isGone) throw gone;
    };
    const meanwhile = () => {
      if (random() < 0.1) world.clock.advanceMinutes(random() * 7);
      if (depth < 3 && random() < 0.06) runBadly(world, random, depth + 1);
      live();
    };
    const database = world.store.connect(({ kind }, moment) => {
      live();
      for (const id of IDS) world.expectConsistent(id);
      meanwhile();
      if (random() < 0.03) throw new JobError(kind === 'save' ? 'maybe-saved' : 'no-answer');
      if (moment === 'before' && random() < 0.02) throw new JobError('refused-request');
    });
    const send = (message: EmailMessage) => {
      meanwhile();
      const chance = random();
      if (chance < 0.1) throw new TemporarySendError();
      if (chance < 0.15) throw new FailedSendError();
      if (chance < 0.17) throw new DailyLimitError();
      world.gmail.send(message);
      meanwhile();
      if (chance > 0.95) throw new Error('Nobody knows');
    };
    try {
      world.run(database, { send });
    } catch (error) {
      if (error !== gone && !(error instanceof JobError)) throw error;
    }
  };

  it('AC-3, AC-4, AC-7: nobody gets a second email or is forgotten, and the counts are right', () => {
    const seen = new Set<string>();
    for (let start = 0; start < 400; start++) {
      const world = setUp();
      const random = randomFrom(start);
      for (let runs = 0; runs < 4; runs++) {
        runBadly(world, random);
        world.clock.advanceMinutes(random() * 12);
      }
      // Then everything works again.
      for (let runs = 0; runs < 3; runs++) {
        world.clock.advanceMinutes(11);
        world.run();
      }
      const subjects = world.gmail.sent.map(({ subject }) => subject);
      expect(new Set(subjects).size, `start ${start}`).toBe(subjects.length);
      for (const id of IDS) {
        world.expectConsistent(id);
        expect(world.campaign(id).status, `start ${start}`).toBe('finished');
        for (const name of NAMES) {
          const status = world.person(name, id).status as string;
          const isAccepted = subjects.includes(`${id} ${name}`);
          seen.add(`${status}, ${isAccepted ? 'accepted' : 'not accepted'}`);
        }
      }
    }
    // Whoever may have an email is never "failed", and "sent" is always true. All four really
    // happen, so the problems above are not too rare to prove something.
    expect([...seen].sort()).toEqual([
      'failed, not accepted',
      'sent, accepted',
      'uncertain, accepted',
      'uncertain, not accepted',
    ]);
  });
});
