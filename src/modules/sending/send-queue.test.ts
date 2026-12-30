import { describe, expect, it } from 'vitest';
import { runOnTimer } from '../../../harness/lib/worker-simulator.ts';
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
/** The account that all runs here belong to, and that the owner chose. */
const ACCOUNT = { id: 'shop-id', email: 'shop@example.com' };
/** The check before an email. Finding out whom a request concerns also reads customers. */
const isCheck = ({ kind, paths }: DatabaseStep) =>
  kind === 'read' && paths[0]!.startsWith('customers/') && paths.at(-1) === 'settings/sender';

/** One database, one Gmail and one clock, which any number of runs share. */
class World {
  readonly clock = new FakeClock();
  readonly store = new FakeJobDatabase(this.clock);
  readonly gmail: FakeGmail;
  /** What Gmail answers for a name, one entry for each try. After these, it accepts the email. */
  readonly problems: Record<string, Error[]> = {};
  /** Everybody whose email reached Gmail, also when it was not accepted. */
  readonly tried: string[] = [];
  /** Emails that were handed over without a check that allowed it. There must never be one. */
  readonly unchecked: string[] = [];
  /** Emails to somebody who was blocked after the check. Nobody can prevent these. */
  readonly tooLate: string[] = [];

  /** The links in all emails that somebody ever got, also from before she was added again. */
  readonly codes = new Map<string, string[]>();

  /** What Gmail answers when the job asks how many emails are left. */
  emailsLeft = () => 10_000;

  /** `dailyLimit` is that of Gmail. The own limit is the highest one, unless a test changes it. */
  constructor(dailyLimit = 10_000, hasState = true) {
    this.gmail = new FakeGmail(this.clock, dailyLimit);
    this.setLimit(400);
    this.store.put('settings/sender', { senderId: ACCOUNT.id });
    if (hasState) this.setSentAt([]);
  }

  setLimit(dailyLimit: number): this {
    this.store.put('settings/sending', { dailyLimit });
    return this;
  }

  setSentAt(sentAt: unknown): this {
    this.store.put('worker/state', { sentAt });
    return this;
  }

  sentAt = () => this.store.data('worker/state')!['sentAt'] as Date[];

  /** The most emails that Gmail accepted in any period of 24 hours. */
  mostInOneDay(): number {
    const times = this.gmail.sent.map(({ at }) => at.getTime());
    const inDayUntil = (end: number) =>
      times.filter((time) => time <= end && end - time < 24 * 60 * 60_000).length;
    return Math.max(0, ...times.map(inDayUntil));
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
    for (const name of names) {
      this.put(id, name);
      this.store.put(`customers/${name}`, customer(name));
      if (!this.codes.has(name)) this.addLink(name, `code${name}`);
    }
    return this;
  }

  /** `ids` are the addresses that belong to the link. */
  addLink(name: string, code: string, ids = [name]): void {
    this.store.put(`unsubscribeLinks/${code}`, { customerIds: ids });
    this.codes.set(name, [...(this.codes.get(name) ?? []), code]);
  }

  /** She presses "Unsubscribe" in an email. A second press changes nothing. */
  request(name: string, code = `code${name}`): void {
    const path = `unsubscribes/${code}`;
    if (!this.store.data(path)) this.store.put(path, { at: this.clock.now(), applied: false });
  }

  requestsOf = (name: string): Record<string, unknown>[] =>
    (this.codes.get(name) ?? [])
      .map((code) => this.store.data(`unsubscribes/${code}`))
      .filter((request) => request !== undefined);

  /** The owner changes her do-not-send entry. What is already there stays. */
  block(name: string, reasons: Record<string, unknown>): void {
    const path = `suppressions/${name}`;
    this.store.put(path, { ...reasons, ...this.store.data(path) });
  }
  bounce = (name: string) => this.block(name, { bouncedAt: this.clock.now() });
  unsubscribe = (name: string) =>
    this.block(name, { unsubscribedAt: this.clock.now(), unsubscribedVia: 'owner' });
  remove = (name: string) => this.store.remove(`customers/${name}`);

  /** The owner deletes her and adds her again, so that she gets another link. */
  readd(name: string): void {
    const code = `new${name}`;
    this.store.put(`customers/${name}`, { ...customer(name), linkCode: code });
    if (!this.codes.get(name)!.includes(code)) this.addLink(name, code);
  }

  /** Whether she may get an email of the campaigns here, apart from her requests. */
  isCustomer = (name: string) =>
    this.store.data(`customers/${name}`)?.['linkCode'] === `code${name}` &&
    this.store.data(`suppressions/${name}`) === undefined;
  isReachable = (name: string) => this.isCustomer(name) && this.requestsOf(name).length === 0;

  put(id: string, name: string, change: Record<string, unknown> = {}): void {
    this.store.put(`campaigns/${id}/recipients/${name}`, { ...waiting(name), ...change });
  }

  person = (name: string, id = 'one') => this.store.data(`campaigns/${id}/recipients/${name}`)!;
  campaign = (id = 'one') => this.store.data(`campaigns/${id}`)!;
  statuses = (id = 'one') => this.store.list(`campaigns/${id}/recipients`).map((one) => one.status);
  sentTo = () => this.gmail.sent.map(({ to }) => to.split('@')[0]);

  readonly sender = {
    send: (message: EmailMessage) => {
      const name = message.to.split('@')[0]!;
      this.tried.push(name);
      const problem = this.problems[name]?.shift();
      if (problem) throw problem;
      this.gmail.send(message);
    },
  };

  run = (): { sent: number } => this.runWith(NOTHING);

  /** One run that another run or a problem interrupts. */
  runWith(
    watch: WatchSteps,
    send: (message: EmailMessage) => void = (message) => this.sender.send(message),
  ): { sent: number } {
    /** Whom the last check of this run allowed, and when. Each email needs its own new check. */
    const allowed = new Map<string, number>();
    /** Whose request existed when the run last searched for requests. Each check needs a new one. */
    let look: { at: number; requested: Set<string> } | undefined;
    const lookNow = () => {
      const requested = [...this.codes.keys()].filter((name) => this.requestsOf(name).length > 0);
      return { at: this.clock.now().getTime(), requested: new Set(requested) };
    };
    const database = this.store.connect((step, moment) => {
      if (moment === 'after' && step.paths[0] === 'unsubscribes') look = lookNow();
      if (moment === 'after' && isCheck(step)) {
        const name = step.paths[0]!.split('/')[1]!;
        const { at, requested } = look ?? lookNow();
        look = undefined;
        if (this.isCustomer(name) && !requested.has(name)) allowed.set(name, at);
        else allowed.delete(name);
      }
      watch(step, moment);
    });
    const gmail: EmailSender = {
      emailsLeft: () => this.emailsLeft(),
      send: (message) => {
        const name = message.to.split('@')[0]!;
        const checkedAt = allowed.get(name) ?? -Infinity;
        allowed.delete(name);
        if (this.clock.now().getTime() - checkedAt >= 60_000) this.unchecked.push(name);
        if (!this.isReachable(name)) this.tooLate.push(name);
        send(message);
      },
    };
    const services = { database, gmail, clock: this.clock, siteAddress: SITE, account: ACCOUNT };
    const result = sendQueue(services);
    expect(this.unchecked).toEqual([]);
    return result;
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
    expect(this.unchecked).toEqual([]);
    expect(new Set(this.sentTo()).size).toBe(this.gmail.sent.length);
  }
}

const isStart = ({ changes }: DatabaseStep) => changes[0]?.data['status'] === 'sending';
const isResult = ({ changes }: DatabaseStep) => changes[1]?.data['counts'] !== undefined;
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
      senderId: 'shop-id',
    });
    expect(world.statuses()).toEqual(['sent', 'sent', 'sent']);
    expect(world.campaign()).toEqual({
      name: 'Spring',
      status: 'finished',
      confirmedAt: world.clock.now(),
      // EC-033
      finishedAt: world.clock.now(),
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
  it('reads 6 documents when there is nothing to do', () => {
    const world = new World();
    expect(world.run()).toEqual({ sent: 0 });
    // It looks for requests, for whom an earlier run left behind (EC-032), for deleted customers
    // (EC-045), for running campaigns and for tests, and reports its account (EC-043).
    expect([world.store.reads, world.store.writes]).toEqual([6, 1]);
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
    // No request, nobody left behind, nobody to erase, the campaign, nobody who is "sending", no test,
    // the limit with its state and the chosen account, 6 searches for 20 who wait, for each email 1 to
    // look for new requests, 5 for the check and 1 right before Gmail (EC-032), and the report.
    expect(world.store.reads).toBe(1 + 1 + 1 + 1 + 1 + 1 + 3 + 6 * 20 + 7 * 101 + 1);
    // 4 for each email. For the one that Gmail refused, 2 to start and 2 to undo it. The report.
    expect(world.store.writes).toBe(4 * 100 + 4 + 1);
  });

  it('does not search again after a search that found everybody', () => {
    const world = new World().addCampaign('one', numbered(20));
    world.run();
    expect(world.store.reads).toBe(10 + 20 + 7 * 20 + 1);
    const smaller = new World().addCampaign('one', numbered(19));
    smaller.run();
    expect(smaller.store.reads).toBe(10 + 19 + 7 * 19);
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
      if (searches.length === 5) world.clock.advanceMinutes(5);
    });
    // The requests of both kinds, the running campaigns, those who are "sending" in each of them, and
    // the tests.
    expect(searches).toEqual([
      'unsubscribes',
      'erasures',
      'campaigns',
      'campaigns/one/recipients',
      'campaigns/two/recipients',
      'testEmails',
    ]);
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
    ['damaged-pictures', { pictureCount: 1 }],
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
    const world = new World().addCampaign('one', ['ana'], { details: undefined });
    world.addCampaign('two', ['bea'], { pictureCount: 1 });
    expect(problemOf(() => world.run())).toBe('damaged-campaign');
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
    // No request, nobody left behind, nobody to erase, 2 campaigns, nobody who is "sending" in both, no
    // test, the limit with its state and the chosen account, one search for 20 who wait, Bea, 4 checks,
    // each with a look for new requests, the campaign right before Bea's email, and the report.
    expect(world.store.reads).toBe(1 + 1 + 1 + 2 + 2 + 1 + 3 + 20 + 1 + 4 * 6 + 1 + 1);
    world.expectConsistent('one');
    world.expectConsistent('two');
  });

  it('does not search again when the third refusal is the last one of a search', () => {
    const names = numbered(30);
    const world = new World().addCampaign('one', names);
    const refused = names.slice(17, 20);
    const starts = refuseStarts(world, (path) => refused.some((name) => path.endsWith(name)));
    expect(starts).toEqual(names.slice(0, 20));
    // 20 checks, and 17 of them led to an email.
    expect(world.store.reads).toBe(10 + 20 + 6 * 20 + 17);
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

describe('EC-028: checking right before each email', () => {
  const expectSkipped = (world: World, name: string, reason: string) => {
    expect(world.person(name)).toEqual({ ...waiting(name), status: 'skipped', reason });
    expect(world.tried).not.toContain(name);
    world.expectConsistent();
  };

  it.each<[string, (world: World) => void, string]>([
    ['AC-1: unsubscribed with the link', (world) => world.request('ana'), 'unsubscribed'],
    ['AC-1: was unsubscribed by the owner', (world) => world.unsubscribe('ana'), 'unsubscribed'],
    ['AC-3: was marked as bounced', (world) => world.bounce('ana'), 'bounced'],
    ['AC-3: was deleted', (world) => world.remove('ana'), 'customer-gone'],
    [
      'got another address',
      (world) => {
        world.remove('ana');
        world.store.put('customers/new', { ...customer('ana'), email: 'new@example.com' });
      },
      'customer-gone',
    ],
    [
      'AC-3: was deleted, and her address belongs to a new customer',
      (world) => world.store.put('customers/ana', { ...customer('ana'), linkCode: 'code2' }),
      'customer-gone',
    ],
  ])('skips a waiting recipient who %s', (_name, change, reason) => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    change(world);
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.sentTo()).toEqual(['bea']);
    expectSkipped(world, 'ana', reason);
    expect(world.campaign()).toMatchObject({
      status: 'finished',
      counts: { ...newCounts(2), sent: 1, skipped: 1 },
    });
  });

  it('AC-2: skips the second recipient who unsubscribes while the first email is sent', () => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    const send = (message: EmailMessage) => {
      world.request('bea');
      world.sender.send(message);
    };
    expect(world.runWith(NOTHING, send)).toEqual({ sent: 1 });
    expect(world.sentTo()).toEqual(['ana']);
    expectSkipped(world, 'bea', 'unsubscribed');
    // Her request is applied by the next run, although no campaign is running any more.
    expect(world.store.data('unsubscribes/codebea')!.applied).toBe(false);
    world.run();
    expect(world.store.data('unsubscribes/codebea')!.applied).toBe(true);
  });

  it('checks again before a second try', () => {
    const world = new World().addCampaign('one', ['ana']);
    world.problems['ana'] = [new TemporarySendError()];
    world.run();
    world.bounce('ana');
    expect(world.run()).toEqual({ sent: 0 });
    expect(world.person('ana')).toMatchObject({
      status: 'skipped',
      reason: 'bounced',
      attempts: 1,
    });
    expect(world.tried).toEqual(['ana']);
  });

  it('finishes a campaign in which everybody is skipped', () => {
    const names = numbered(45);
    const world = new World().addCampaign('one', names);
    for (const name of names) world.remove(name);
    expect(world.run()).toEqual({ sent: 0 });
    expect(world.campaign()).toMatchObject({
      status: 'finished',
      counts: { ...newCounts(45), skipped: 45 },
    });
  });

  const isCheckOf = (step: DatabaseStep, name: string) => step.paths[0] === `customers/${name}`;

  it.each<JobProblem>(['no-answer', 'damaged-answer', 'free-limit', 'no-permission'])(
    'AC-4: sends nothing and ends the run when the check fails with "%s"',
    (problem) => {
      const world = new World().addCampaign('one', ['ana', 'bea']);
      const fail = once(
        (step) => isCheckOf(step, 'ana'),
        'after',
        () => {
          throw new JobError(problem);
        },
      );
      expect(problemOf(() => world.runWith(fail))).toBe(problem);
      expect(world.tried).toEqual([]);
      expect(world.person('ana')).toEqual(waiting('ana'));
      expect(world.person('bea')).toEqual(waiting('bea'));
      expect(world.run()).toEqual({ sent: 2 });
    },
  );

  it('keeps recipients with a damaged entry waiting, and sends to all others', () => {
    // More than 3 in a row, and more than one search finds.
    const damaged = numbered(23);
    const world = new World().addCampaign('one', [...damaged, 'x', 'y']);
    world.addCampaign('two', ['z'], { confirmedAt: new Date('2026-01-06T09:00:00.000Z') });
    for (const name of damaged) world.block(name, { bouncedAt: 'yesterday' });
    for (let runs = 0; runs < 2; runs++) {
      expect(problemOf(() => world.run())).toBe('damaged-record');
      expect(world.sentTo()).toEqual(['x', 'y', 'z']);
    }
    expect(world.person(damaged[0]!)).toEqual(waiting(damaged[0]!));
    world.expectConsistent();
    // After somebody repaired them, she gets her email.
    for (const name of damaged) world.store.remove(`suppressions/${name}`);
    expect(world.run()).toEqual({ sent: 23 });
    world.expectNobodyTwice();
  });

  it('leaves a campaign after 3 checks that Firestore refuses, with few reads', () => {
    const world = new World().addCampaign('one', numbered(1400));
    const checks: string[] = [];
    const refuse: WatchSteps = ({ paths }, moment) => {
      if (moment === 'after' || !paths[0]!.startsWith('customers/')) return;
      checks.push(paths[0]!);
      throw new JobError('refused-request');
    };
    expect(problemOf(() => world.runWith(refuse))).toBe('refused-request');
    expect(checks).toHaveLength(3);
    expect(world.tried).toEqual([]);
  });

  it.each([
    [1, 0],
    [1 - MILLISECOND, 1],
  ])('when the check took %d minutes, it sends %i', (minutes, sent) => {
    const world = new World().addCampaign('one', ['ana']);
    const wait = once(
      (step) => isCheckOf(step, 'ana'),
      'after',
      () => world.clock.advanceMinutes(minutes),
    );
    expect(world.runWith(wait)).toEqual({ sent });
    expect(world.tried).toHaveLength(sent);
  });

  it('sends the email when she unsubscribes after the check, and it is the last one', () => {
    const world = new World().addCampaign('one', ['ana']);
    world.runWith(once(isStart, 'before', () => world.request('ana')));
    expect(world.sentTo()).toEqual(['ana']);
    expect(world.person('ana').status).toBe('sent');
    world.addCampaign('two', ['ana']);
    world.run();
    expect(world.person('ana', 'two')).toMatchObject({ status: 'skipped', reason: 'unsubscribed' });
    expect(world.sentTo()).toEqual(['ana']);
  });

  it('saves a reason for everybody who may not have the email', () => {
    const world = new World().addCampaign('one', ['ana', 'bea', 'cleo', 'dora', 'emma']);
    world.put('one', 'ana', { linkCode: '' });
    world.problems['bea'] = [new FailedSendError()];
    world.problems['cleo'] = [new Error('Nobody knows')];
    world.problems['dora'] = [1, 2, 3].map(() => new TemporarySendError());
    const sendingAt = new Date('2026-01-05T08:00:00.000Z');
    world.put('one', 'emma', { status: 'sending', attempts: 1, sendingAt });
    for (let runs = 0; runs < 3; runs++) world.run();
    const result = world.store
      .list('campaigns/one/recipients')
      .map(({ firstName, status, reason }) => [firstName, status, reason]);
    expect(result).toEqual([
      ['ana', 'failed', 'cannot-be-built'],
      ['bea', 'failed', 'refused-by-gmail'],
      ['cleo', 'uncertain', 'unknown-answer'],
      ['dora', 'failed', 'tried-3-times'],
      ['emma', 'uncertain', 'run-stopped'],
    ]);
  });

  it('AC-5: applies a request without a running campaign', () => {
    const world = new World().addCampaign('one', ['ana'], { status: 'finished' });
    world.request('ana');
    const at = world.clock.now();
    world.clock.advanceMinutes(10);
    expect(world.run()).toEqual({ sent: 0 });
    expect(world.store.data('suppressions/ana')).toEqual({
      unsubscribedAt: at,
      unsubscribedVia: 'link',
    });
    expect(world.store.data('unsubscribes/codeana')).toEqual({ at, applied: true });
  });

  it('sends to the others when one request cannot be applied', () => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    world.store.put('unsubscribeLinks/codeana', { customerIds: 'ana' });
    world.request('ana');
    expect(problemOf(() => world.run())).toBe('damaged-record');
    expect(world.sentTo()).toEqual(['bea']);
    expectSkipped(world, 'ana', 'unsubscribed');
  });

  it('sends nothing when the requests cannot be read', () => {
    const world = new World().addCampaign('one', ['ana']);
    const lose = once(
      ({ paths }) => paths[0] === 'unsubscribes',
      'before',
      () => {
        throw new JobError('no-answer');
      },
    );
    expect(problemOf(() => world.runWith(lose))).toBe('no-answer');
    expect(world.tried).toEqual([]);
  });

  it('pays only once for requests that stay open', () => {
    const names = numbered(100);
    const world = new World().addCampaign('one', names);
    // Nobody can know whom these concern, so everybody else still gets the email.
    for (const name of ['x', 'y', 'z']) {
      world.store.put(`unsubscribeLinks/code${name}`, { customerIds: 'damaged' });
      world.request(name);
    }
    // 2 minutes later, a new request is not hidden by them.
    world.clock.advanceMinutes(2);
    const { reads } = world.store;
    expect(problemOf(() => world.run())).toBe('damaged-record');
    expect(world.gmail.sent).toHaveLength(100);
    const { reads: withoutOpen } = (() => {
      const other = new World().addCampaign('one', names);
      other.run();
      return other.store;
    })();
    // Trying to apply them, and 2 more reads and 3 links at the first look. Not 3 for each email.
    expect(world.store.reads - reads - withoutOpen).toBeLessThan(25);
  });

  it('sends nothing while too many requests are open, and continues after they are applied', () => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    for (const name of numbered(150)) world.request(name);
    const isApplied = ({ kind, paths }: DatabaseStep) =>
      kind === 'save' && paths[0]!.startsWith('unsubscribes/');
    const wait = once(isApplied, 'after', () => world.clock.advanceMinutes(2));
    const searches: string[] = [];
    const watch: WatchSteps = (step, moment) => {
      if (step.kind === 'find' && moment === 'before') searches.push(step.paths[0]!);
      wait(step, moment);
    };
    // 100 are still open, and there can be more.
    expect(world.runWith(watch)).toEqual({ sent: 0 });
    expect(world.tried).toEqual([]);
    // It does not go on with Bea.
    expect(searches.slice(-2)).toEqual(['campaigns/one/recipients', 'unsubscribes']);
    expect(world.run()).toEqual({ sent: 2 });
  });

  it('skips her without a check when she used an older link', () => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    world.addLink('bea', 'oldbea');
    let checks = 0;
    const watch: WatchSteps = (step, moment) => {
      if (moment === 'before' && isCheck(step)) checks += 1;
    };
    world.runWith(watch, (message) => {
      world.request('bea', 'oldbea');
      world.sender.send(message);
    });
    expect(world.sentTo()).toEqual(['ana']);
    expect(checks).toBe(1);
    expectSkipped(world, 'bea', 'unsubscribed');
    world.run();
    expect(world.store.data('suppressions/bea')).toMatchObject({ unsubscribedVia: 'link' });
  });

  it.each([
    [1, 0],
    [1 - MILLISECOND, 1],
  ])('when looking for requests took %d minutes, it sends %i', (minutes, sent) => {
    const world = new World().addCampaign('one', ['ana']);
    let looks = 0;
    // The first search is the one at the start of the run.
    const wait = once(
      ({ paths }) => paths[0] === 'unsubscribes' && ++looks === 2,
      'after',
      () => world.clock.advanceMinutes(minutes),
    );
    expect(world.runWith(wait)).toEqual({ sent });
  });

  /** Bea was deleted and added again, so her older emails have another link than this campaign. */
  describe('AC-1: sends nothing to somebody who used the link of an older email', () => {
    const setUp = () => {
      const world = new World().addCampaign('one', ['ana', 'bea']);
      world.store.put('unsubscribeLinks/oldbea', { customerIds: ['bea'] });
      return world;
    };
    const requestByOldLink = ({ store, clock }: World) =>
      store.put('unsubscribes/oldbea', { at: clock.now(), applied: false });

    it('while the job is already sending', () => {
      const world = setUp();
      world.runWith(NOTHING, (message) => {
        if (message.to === 'ana@example.com') requestByOldLink(world);
        world.sender.send(message);
        world.clock.advanceMinutes(1);
      });
      expect(world.sentTo()).toEqual(['ana']);
    });

    it('when Firestore refused to save her block at the start of the run', () => {
      const world = setUp();
      requestByOldLink(world);
      const refuse: WatchSteps = ({ kind, paths }, moment) => {
        if (kind === 'save' && moment === 'before' && paths.includes('suppressions/bea')) {
          throw new JobError('refused-request');
        }
      };
      problemOf(() => world.runWith(refuse));
      expect(world.sentTo()).not.toContain('bea');
    });

    it('when the time for applying requests ended before her turn', () => {
      const world = setUp();
      // One search finds 50 requests, and hers is not among them.
      for (const name of numbered(50)) {
        world.store.put(`unsubscribeLinks/code${name}`, { customerIds: [name] });
        world.request(name);
      }
      requestByOldLink(world);
      const wait = once(
        ({ kind, paths }) => kind === 'save' && paths[0]!.startsWith('unsubscribes/'),
        'after',
        () => world.clock.advanceMinutes(2),
      );
      world.runWith(wait);
      expect(world.sentTo()).not.toContain('bea');
    });
  });
});

describe('EC-028, EC-029: checks together with the daily limit', () => {
  /** Another copy changes the places 4 times, so that only the last of the 5 tries succeeds. */
  it.each([
    [0.25, 0, 'waiting'],
    [0.25 - MILLISECOND, 1, 'sent'],
  ])(
    'the minute counts from the check when 4 tries take %d minutes each',
    (minutes, sent, status) => {
      const world = new World().addCampaign('one', ['ana']);
      let saves = 0;
      const slow: WatchSteps = (step, moment) => {
        if (moment === 'after' || !isStart(step)) return;
        saves += 1;
        if (saves > 4) return;
        world.clock.advanceMinutes(minutes);
        world.setSentAt([]);
      };
      const checkedAt = world.clock.now();
      expect(world.runWith(slow)).toEqual({ sent });
      expect(saves).toBe(5);
      expect(world.tried).toHaveLength(sent);
      expect(world.person('ana')).toMatchObject({ status, attempts: sent, sendingAt: checkedAt });
      // An email that was not sent takes no place.
      expect(world.sentAt()).toHaveLength(sent);
    },
  );

  it('takes no place for somebody who is skipped', () => {
    const world = new World().setLimit(1).addCampaign('one', ['ana', 'bea', 'cleo']);
    world.request('ana');
    world.remove('bea');
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.sentTo()).toEqual(['cleo']);
    expect(world.statuses()).toEqual(['skipped', 'skipped', 'sent']);
    expect(world.sentAt()).toHaveLength(1);
  });

  it('a first campaign that skips everybody does not make the next one wait for 24 hours', () => {
    const world = new World(undefined, false).addCampaign('one', ['ana', 'bea']);
    world.bounce('ana');
    world.remove('bea');
    const hadState: boolean[] = [];
    const watch: WatchSteps = (step, moment) => {
      if (moment === 'before' && isCheck(step)) {
        hadState.push(world.store.data('worker/state') !== undefined);
      }
    };
    expect(world.runWith(watch)).toEqual({ sent: 0 });
    // The state is saved before anybody can be skipped, so a crash changes nothing.
    expect(hadState).toEqual([true, true]);
    expect(world.statuses()).toEqual(['skipped', 'skipped']);
    expect(world.campaign().status).toBe('finished');
    expect(world.sentAt()).toEqual([]);
    world.addCampaign('two', ['cleo']);
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.sentTo()).toEqual(['cleo']);
  });

  it('applies requests at the limit, but checks and searches nobody', () => {
    const world = new World().setLimit(1).addCampaign('one', ['ana', 'bea']);
    world.run();
    world.request('bea');
    const steps: DatabaseStep[] = [];
    const watch: WatchSteps = (step, moment) => {
      if (moment === 'before') steps.push(step);
    };
    expect(world.runWith(watch)).toEqual({ sent: 0 });
    expect(world.store.data('unsubscribes/codebea')!.applied).toBe(true);
    expect(world.store.data('suppressions/bea')).toBeDefined();
    expect(steps.filter(isCheck)).toEqual([]);
    // The last 6 steps look for campaigns, for who is "sending", for tests, and for the limit, and
    // report the account.
    expect(steps.slice(-6).map(({ kind, paths }) => [kind, ...paths])).toEqual([
      ['find', 'campaigns'],
      ['find', 'campaigns/one/recipients'],
      ['find', 'testEmails'],
      ['read', 'settings/sending', 'worker/state', 'settings/sender'],
      ['read', 'senders/shop-id'],
      ['save', 'senders/shop-id'],
    ]);
    expect(world.person('bea')).toEqual(waiting('bea'));
  });

  it('checks nobody else after the run took the last place', () => {
    const world = new World().setLimit(2).addCampaign('one', numbered(10));
    let checks = 0;
    const watch: WatchSteps = (step, moment) => {
      if (moment === 'before' && isCheck(step)) checks += 1;
    };
    expect(world.runWith(watch)).toEqual({ sent: 2 });
    expect(checks).toBe(2);
  });

  it('ends the run when the limit cannot be read again, instead of trying everybody', () => {
    const world = new World().addCampaign('one', numbered(10));
    let checks = 0;
    const watch: WatchSteps = (step, moment) => {
      if (moment === 'after') return;
      if (isCheck(step)) checks += 1;
      if (isStart(step)) world.setSentAt([]);
      if (checks > 0 && step.paths.includes('settings/sending'))
        throw new JobError('damaged-record');
    };
    expect(problemOf(() => world.runWith(watch))).toBe('damaged-limit');
    expect(checks).toBe(1);
    expect(world.tried).toEqual([]);
  });
});

describe('EC-029: the daily limit', () => {
  const DAY = 24 * 60;
  const later = { confirmedAt: new Date('2026-01-06T09:00:00.000Z') };

  it('AC-1: spreads 250 emails over 3 days, with at most 100 in any 24 hours', () => {
    const world = new World().setLimit(100).addCampaign('one', numbered(250));
    const send = (message: EmailMessage) => {
      world.sender.send(message);
      world.clock.advanceMinutes(0.05);
    };
    const job = () => world.runWith(NOTHING, send);
    const { runs, errors } = runOnTimer(job, world.clock, { everyMinutes: 10, forDays: 3 });
    expect([runs, errors]).toEqual([432, []]);
    expect(world.gmail.sent).toHaveLength(250);
    world.expectNobodyTwice();
    world.expectConsistent();
    expect(world.campaign().status).toBe('finished');
    expect(world.mostInOneDay()).toBe(100);
    // 250 emails with their checks, and 432 runs of which most find the limit reached. Free are
    // 150,000 and 60,000. EC-045: each run also looks once for deleted customers.
    expect(world.store.reads).toBeLessThan(6000 + 432);
    // EC-031: on days 2 and 3, places become free during 2 runs. Each first removes the old limit
    // from the report of the account.
    expect(world.store.writes).toBe(4 * 250 + 432 + 4);
  });

  it('AC-2: continues exactly 24 hours after the first email', () => {
    const world = new World().setLimit(100).addCampaign('one', numbered(150));
    expect(world.run()).toEqual({ sent: 100 });
    world.clock.advanceMinutes(DAY - 1);
    expect(world.run()).toEqual({ sent: 0 });
    world.clock.advanceMinutes(1);
    expect(world.run()).toEqual({ sent: 50 });
    world.expectConsistent();
  });

  it.each([
    ['Gmail', 'accepted it', 1],
    ['the database', 'the answer was lost', 0],
  ])('AC-3: counts an email after a crash in %s, when %s', (place, _what, accepted) => {
    const world = new World().setLimit(1).addCampaign('one', ['ana', 'bea']);
    let isDead = false;
    const die = () => {
      if (isDead) throw new Error('The program is gone.');
    };
    const watch: WatchSteps = (step, moment) => {
      if (place === 'the database' && isStart(step) && moment === 'after') isDead = true;
      die();
    };
    const crash = () =>
      world.runWith(watch, (message) => {
        world.gmail.send(message);
        isDead = true;
        die();
      });
    expect(crash).toThrow('The program is gone.');
    expect(world.gmail.sent).toHaveLength(accepted);
    expect(world.sentAt()).toEqual([new Date('2026-01-05T09:06:00.000Z')]);
    // Nobody knows when it was accepted, so its place is taken until the latest possible time.
    for (const minutes of [11, DAY - 6]) {
      world.clock.advanceMinutes(minutes);
      expect(world.run()).toEqual({ sent: 0 });
    }
    expect(world.statuses()).toEqual(['uncertain', 'waiting']);
    world.clock.advanceMinutes(1);
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.mostInOneDay()).toBe(1);
    world.expectConsistent();
  });

  it('AC-4: sends only as many as Gmail has left', () => {
    const world = new World(20).setLimit(100).addCampaign('one', numbered(50));
    world.emailsLeft = () => world.gmail.emailsLeft();
    expect(world.run()).toEqual({ sent: 20 });
    expect(world.run()).toEqual({ sent: 0 });
    // Gmail never had to refuse one.
    expect(world.tried).toHaveLength(20);
    expect(world.sentAt()).toHaveLength(20);
  });

  it('AC-4: sends nothing when Gmail does not tell how many are left', () => {
    const world = new World().addCampaign('one', ['ana']);
    world.emailsLeft = () => {
      throw new JobError('no-email-count');
    };
    expect(problemOf(() => world.run())).toBe('no-email-count');
    expect(world.tried).toEqual([]);
    expect(world.person('ana')).toEqual(waiting('ana'));
  });

  it('AC-5: a refusal of Gmail costs no attempt and no place, and later runs continue', () => {
    const world = new World().setLimit(2).addCampaign('one', ['ana', 'bea']);
    world.problems['ana'] = [new DailyLimitError(), new DailyLimitError(), new DailyLimitError()];
    for (let runs = 0; runs < 3; runs++) {
      expect(world.run()).toEqual({ sent: 0 });
      expect(world.person('ana')).toMatchObject({ status: 'waiting', attempts: 0 });
      expect(world.sentAt()).toEqual([]);
    }
    expect(world.run()).toEqual({ sent: 2 });
    world.expectConsistent();
  });

  it('gives back the place of an email that started too late', () => {
    const world = new World().setLimit(1).addCampaign('one', ['ana', 'bea']);
    const wait = once(isStart, 'after', () => world.clock.advanceMinutes(1));
    expect(world.runWith(wait)).toEqual({ sent: 1 });
    expect(world.sentTo()).toEqual(['bea']);
    expect(world.sentAt()).toHaveLength(1);
  });

  it('AC-6: starts no other email 4 minutes and 30 seconds after the start of the run', () => {
    const world = new World().addCampaign('one', ['ana', 'bea']);
    const send = (message: EmailMessage) => {
      world.sender.send(message);
      world.clock.advanceMinutes(4.5);
    };
    expect(world.runWith(NOTHING, send)).toEqual({ sent: 1 });
    expect(world.person('bea')).toEqual(waiting('bea'));
    expect(world.sentAt()).toHaveLength(1);
  });

  it('AC-7: reads 6 documents for an empty queue, and asks Gmail only for the report', () => {
    const world = new World().addCampaign('one', ['ana'], { status: 'finished' });
    let asked = 0;
    world.emailsLeft = () => (asked += 1);
    expect(world.run()).toEqual({ sent: 0 });
    expect([world.store.reads, world.store.writes]).toEqual([6, 1]);
    expect(asked).toBe(1);
  });

  // EC-032: one of them is the last recipient, who is remembered until the next email.
  it('reads 11 documents and writes only its report at the limit, without searching who waits', () => {
    const world = new World().setLimit(3).addCampaign('one', numbered(50));
    world.run();
    const { reads, writes } = world.store;
    expect(world.run()).toEqual({ sent: 0 });
    expect([world.store.reads - reads, world.store.writes - writes]).toEqual([11, 1]);
  });

  it('counts an attempt that failed', () => {
    const world = new World().setLimit(3).addCampaign('one', ['ana', 'bea', 'cleo', 'dora']);
    world.problems['ana'] = [new TemporarySendError()];
    world.problems['bea'] = [new FailedSendError()];
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.tried).toEqual(['ana', 'bea', 'cleo']);
    expect(world.run()).toEqual({ sent: 0 });
  });

  it('closes an old "sending" although the limit is reached', () => {
    const world = new World().setLimit(1).addCampaign('one', ['ana', 'bea']);
    world.put('one', 'ana', { status: 'sending', attempts: 1, sendingAt: world.clock.now() });
    world.setSentAt([world.clock.now()]).clock.advanceMinutes(11);
    expect(world.run()).toEqual({ sent: 0 });
    expect(world.statuses()).toEqual(['uncertain', 'waiting']);
  });

  it('two campaigns share one limit', () => {
    const world = new World().setLimit(3).addCampaign('one', ['ana', 'bea']);
    world.addCampaign('two', ['cleo', 'dora'], later);
    expect(world.run()).toEqual({ sent: 3 });
    expect(world.sentTo()).toEqual(['ana', 'bea', 'cleo']);
    world.clock.advanceMinutes(DAY);
    expect(world.run()).toEqual({ sent: 1 });
  });

  it('waits when the limit is lowered below the number already sent', () => {
    const world = new World().setLimit(3).addCampaign('one', numbered(8));
    expect(world.run()).toEqual({ sent: 3 });
    world.clock.advanceMinutes(60);
    world.setLimit(5);
    expect(world.run()).toEqual({ sent: 2 });
    world.setLimit(2);
    expect(world.run()).toEqual({ sent: 0 });
    // The first 3 are more than 24 hours ago, but the other 2 are not.
    world.clock.advanceMinutes(DAY - 30);
    expect(world.run()).toEqual({ sent: 0 });
    world.clock.advanceMinutes(40);
    expect(world.run()).toEqual({ sent: 2 });
  });

  it('sends nothing when the free limit of Firestore is reached, and continues later', () => {
    const world = new World().addCampaign('one', ['ana']);
    const refuse = once(
      ({ paths }) => paths.includes('worker/state'),
      'before',
      () => {
        throw new JobError('free-limit');
      },
    );
    expect(problemOf(() => world.runWith(refuse))).toBe('free-limit');
    expect(world.tried).toEqual([]);
    expect(world.run()).toEqual({ sent: 1 });
  });

  it('two runs at the same moment send only one email for the last place', () => {
    const world = new World().setLimit(1).addCampaign('one', ['ana']);
    world.addCampaign('two', ['bea'], { confirmedAt: new Date('2026-01-04T09:00:00.000Z') });
    // The first run wants to send to Bea. Meanwhile, her campaign ends and the other one sends.
    const other = once(isStart, 'before', () => {
      const bea = world.campaign('two');
      world.store.put('campaigns/two', { ...bea, status: 'draft' });
      expect(world.run()).toEqual({ sent: 1 });
      world.store.put('campaigns/two', bea);
    });
    expect(world.runWith(other)).toEqual({ sent: 0 });
    expect(world.sentTo()).toEqual(['ana']);
    expect(world.person('bea', 'two')).toEqual(waiting('bea'));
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
          // Nothing is ever saved that does not add up. Only a save can change that.
          if (kind === 'save' && moment === 'after') world.expectConsistent();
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

  it.each<[string, (world: World, name: string) => void, string]>([
    ['presses "Unsubscribe"', (world, name) => world.request(name), 'unsubscribed'],
    ['is unsubscribed by the owner', (world, name) => world.unsubscribe(name), 'unsubscribed'],
    ['is marked as bounced', (world, name) => world.bounce(name), 'bounced'],
    ['is deleted', (world, name) => world.remove(name), 'customer-gone'],
  ])('EC-028: only the check decides when somebody %s there', (_name, change, reason) => {
    const seen = new Set<string>();
    for (const place of PLACES) {
      for (const name of ['ana', 'bea']) {
        const world = setUp();
        runWith(
          world,
          actAt(place, () => change(world, name)),
        );
        expectGoodEnd(world);
        const person = world.person(name);
        // Ana gets an email only when she was still reachable at her check.
        if (person.status === 'skipped') {
          expect(person.reason).toBe(reason);
          expect(world.sentTo()).not.toContain(name);
        } else expect(person.status).toBe('sent');
        seen.add(world.tooLate.includes(name) ? 'too late' : (person.status as string));
      }
    }
    expect([...seen].sort()).toEqual(['sent', 'skipped', 'too late']);
  });

  // These are 4 tests, because one takes long on a busy computer. Together they do all places.
  it.each([0, 1, 2, 3])(
    'AC-4: nobody gets a second email when another run starts there and stops anywhere (part %i)',
    (part) => {
      for (const place of PLACES.filter((one) => one % 4 === part)) {
        for (const otherPlace of PLACES) {
          const world = setUp();
          runWith(
            world,
            actAt(place, () => runWith(world, stopAt(otherPlace))),
          );
          expectGoodEnd(world);
        }
      }
    },
  );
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
  const OFTEN_BLOCKED = ['ana', 'bea', 'cleo', 'dora', 'emma'];
  /** The others are rarely blocked, so that enough emails are left to reach the limit. */
  const NAMES = [...OFTEN_BLOCKED, 'fay', 'gina', 'hana'];
  const IDS = ['one', 'two'];

  const isWaiting = (world: World, name: string, id: string) =>
    world.person(name, id)['status'] === 'waiting';

  /** What can have happened to somebody and her address before the campaigns. */
  const addPast = (world: World, random: () => number, name: string) => {
    const { store } = world;
    // First, somebody else was saved with her address by mistake, and then got the right one.
    if (random() < 0.4) {
      store.put(`unsubscribeLinks/wrong${name}`, { customerIds: [name, `other${name}`] });
      store.put(`movedAddresses/${name}`, { linkCode: `wrong${name}` });
      store.put(`customers/other${name}`, { linkCode: `wrong${name}` });
    }
    const former = random() < 0.4 ? `former${name}` : undefined;
    // Then she was deleted and added again, so the link of that time misses what came later.
    const isAgain = random() < 0.4;
    if (isAgain) world.addLink(name, `old${name}`, [former ?? name]);
    // Then she got another address, and her current link has both.
    world.addLink(name, `code${name}`, former ? [former, name] : [name]);
    if (!former) return;
    store.put(`movedAddresses/${former}`, { linkCode: `code${name}` });
    // At last, somebody else got her former address, and left it too. After that, the records
    // cannot tell any more who used an even older link, so this happens only without one.
    if (isAgain) return;
    store.put(`unsubscribeLinks/later${name}`, { customerIds: [former, `later${name}`] });
    store.put(`movedAddresses/${former}`, { linkCode: `later${name}` });
    store.put(`customers/later${name}`, { linkCode: `later${name}` });
  };

  /** The same people get two campaigns. The subject tells which email it was. */
  const setUp = (random: () => number, hasState = true) => {
    const world = new World(undefined, hasState);
    for (const name of NAMES) addPast(world, random, name);
    for (const id of IDS) {
      world.addCampaign(id, NAMES, { template: { ...TEMPLATE, subject: `${id} {{firstName}}` } });
    }
    return world;
  };

  /** A customer or the owner does something that ends her emails. */
  const blockSomebody = (
    world: World,
    random: () => number,
    name = OFTEN_BLOCKED[Math.floor(random() * OFTEN_BLOCKED.length)]!,
  ) => {
    const kind = random();
    const codes = world.codes.get(name)!;
    if (kind < 0.5) world.request(name, codes[Math.floor(random() * codes.length)]);
    else if (kind < 0.7) world.bounce(name);
    else if (kind < 0.85) world.unsubscribe(name);
    else if (kind < 0.93) world.remove(name);
    else world.readd(name);
  };

  /**
   * One run in which steps fail, are slow, lose their answers, or meet other runs. With `harm` 2,
   * these problems are twice as likely, so more of them come together and fewer runs reach Gmail.
   */
  const runBadly = (world: World, random: () => number, harm = 1, depth = 0): void => {
    const startedAt = world.clock.now().getTime();
    const gone = new Error('The program is gone.');
    let isGone = false;
    const live = () => {
      // Google stops a run after 6 minutes.
      isGone ||= world.clock.now().getTime() - startedAt > 6 * 60_000 || random() < 0.005 * harm;
      if (isGone) throw gone;
    };
    const meanwhile = () => {
      if (random() < 0.03) blockSomebody(world, random);
      if (random() < 0.05 * harm) world.clock.advanceMinutes(random() * 7);
      if (depth < 3 && random() < 0.06) runBadly(world, random, harm, depth + 1);
      live();
    };
    const watch: WatchSteps = (step, moment) => {
      const { kind } = step;
      live();
      // The moment between her check and her email is short, so it needs its own chance.
      if (isStart(step) && random() < 0.05) {
        blockSomebody(world, random, step.changes[0]!.path.split('/').at(-1));
      }
      // So does the moment before her turn, in which she uses the link of an older email.
      if (isResult(step) && random() < 0.1) {
        const next = NAMES.find((name) => IDS.some((id) => isWaiting(world, name, id)));
        if (next && world.codes.get(next)!.includes(`old${next}`)) {
          world.request(next, `old${next}`);
        }
      }
      // Only a save can change the counts or a status.
      if (kind === 'save') for (const id of IDS) world.expectConsistent(id);
      meanwhile();
      // EC-032: rare enough that many runs still get as far as Gmail.
      if (random() < 0.015 * harm) {
        throw new JobError(kind === 'save' ? 'maybe-saved' : 'no-answer');
      }
      if (moment === 'before' && random() < 0.01 * harm) throw new JobError('refused-request');
      // A link stays damaged, unlike here, and then nobody can know whom it concerns.
      const isLink = step.paths.some((path) => /^(unsubscribeLinks|movedAddresses)\//.test(path));
      if (kind === 'read' && !isLink && random() < 0.01 * harm) {
        throw new JobError('damaged-record');
      }
    };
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
      world.runWith(watch, send);
    } catch (error) {
      if (error !== gone && !(error instanceof JobError)) throw error;
    }
  };

  /** Everything that must be true after some runs without problems, whatever happened before. */
  const expectAllPromises = (world: World, start: number, seen = new Set<string>()) => {
    const subjects = world.gmail.sent.map(({ subject }) => subject);
    expect(new Set(subjects).size, `start ${start}`).toBe(subjects.length);
    // EC-028: nobody gets an email after a check that could already see that she is blocked.
    expect(world.unchecked, `start ${start}`).toEqual([]);
    if (world.tooLate.length > 0) seen.add('blocked after the check');
    for (const name of NAMES) {
      // Whoever had her address by mistake did not unsubscribe.
      expect(world.store.data(`suppressions/other${name}`), `start ${start}`).toBeUndefined();
      // Neither did the one who had her former address later. When she herself was deleted, the
      // records look as if she was the one who came back to it.
      if (world.store.data(`customers/${name}`)?.['linkCode'] === `code${name}`) {
        expect(world.store.data(`suppressions/later${name}`), `start ${start}`).toBeUndefined();
      }
      const requests = world.requestsOf(name);
      const entry = world.store.data(`suppressions/${name}`);
      if (requests.length === 0) {
        expect(entry?.unsubscribedVia, `start ${start}`).not.toBe('link');
        continue;
      }
      if (world.store.data(`unsubscribes/old${name}`)) seen.add('old link');
      // Every request is applied, with its date, although runs stopped anywhere.
      const isOpen = requests.some((request) => request['applied'] !== true);
      expect(isOpen, `start ${start}`).toBe(false);
      expect(entry?.unsubscribedAt, `start ${start}`).toBeInstanceOf(Date);
      if (!entry) continue;
      if (entry.unsubscribedVia === 'link') {
        const dates = requests.map((request) => request['at']);
        expect(dates).toContainEqual(entry.unsubscribedAt);
      }
      seen.add(`${entry.unsubscribedVia as string}${entry.bouncedAt ? ' and bounced' : ''}`);
    }
    for (const id of IDS) {
      world.expectConsistent(id);
      expect(world.campaign(id).status, `start ${start}`).toBe('finished');
      for (const name of NAMES) {
        const status = world.person(name, id).status as string;
        const isAccepted = subjects.includes(`${id} ${name}`);
        seen.add(`${status}, ${isAccepted ? 'accepted' : 'not accepted'}`);
      }
    }
  };

  /** What happened in all 800 histories. They are 8 tests, because one takes long on a busy computer. */
  const seenInAll = new Set<string>();

  it.each([
    ...[0, 100, 200, 300].map((first) => ({ first, harm: 1 })),
    // The rates before EC-032.
    ...[0, 100, 200, 300].map((first) => ({ first, harm: 2 })),
  ])(
    'AC-3, AC-4, AC-7: nobody gets a second email or is forgotten, and the counts are right (from $first, harm $harm)',
    ({ first, harm }) => {
      for (let start = first; start < first + 100; start++) {
        const random = randomFrom(start);
        const world = setUp(random);
        for (let runs = 0; runs < 4; runs++) {
          runBadly(world, random, harm);
          world.clock.advanceMinutes(random() * 12);
        }
        // Then everything works again.
        for (let runs = 0; runs < 3; runs++) {
          world.clock.advanceMinutes(11);
          world.run();
        }
        expectAllPromises(world, start, seenInAll);
      }
    },
  );

  it('everything that can happen really happened in the 8 tests above', () => {
    // Whoever may have an email is never "failed" or "skipped", and "sent" is always true. All of
    // these really happen, so the problems above are not too rare to prove something.
    expect([...seenInAll].sort()).toEqual([
      'blocked after the check',
      'failed, not accepted',
      'link',
      'link and bounced',
      'old link',
      'owner',
      'owner and bounced',
      'sent, accepted',
      'skipped, not accepted',
      'uncertain, accepted',
      'uncertain, not accepted',
    ]);
  });

  it('EC-028, EC-029: with everything together, no email comes after a visible request or above the limit', () => {
    const seen = new Set<string>();
    let fullDays = 0;
    let damages = 0;
    /** Moves the clock to the moment when a place becomes free. A place freed too early shows here. */
    const goToFreePlace = (world: World) => {
      const places = world.store.data('worker/state')?.['sentAt'];
      const first = Array.isArray(places) ? (places[0] as Date | undefined) : undefined;
      const passed = first ? world.clock.now().getTime() - first.getTime() : 0;
      const minutes = 24 * 60 - passed / 60_000;
      world.clock.advanceMinutes(first && minutes > 0 ? minutes : 11);
    };
    for (let start = 0; start < 100; start++) {
      const random = randomFrom(start);
      const limit = 1 + Math.floor(random() * 4);
      // Without the state of World, half of the histories begin with the first run ever.
      const world = setUp(random, start % 2 === 0);
      world.setLimit(limit);
      for (let runs = 0; runs < 14; runs++) {
        runBadly(world, random);
        if (random() < 0.5) goToFreePlace(world);
        else world.clock.advanceMinutes(random() * 12);
        if (random() < 0.02) {
          damages += 1;
          world.setSentAt('damaged');
        }
      }
      // Then everything works again. Only a damaged state is still reported, once.
      const errors: unknown[] = [];
      for (let runs = 0; runs < 20; runs++) {
        const problem = problemOf(() => world.run());
        if (problem) errors.push(problem);
        goToFreePlace(world);
      }
      expect(errors.length, `start ${start}`).toBeLessThanOrEqual(1);
      expect(world.mostInOneDay(), `start ${start}`).toBeLessThanOrEqual(limit);
      if (world.mostInOneDay() === limit) fullDays += 1;
      expectAllPromises(world, start, seen);
    }
    expect([...seen]).toEqual(
      expect.arrayContaining([
        'blocked after the check',
        'link',
        'old link',
        'sent, accepted',
        'skipped, not accepted',
      ]),
    );
    // The limit was really used, and the state was really damaged sometimes.
    expect(fullDays).toBeGreaterThan(75);
    expect(damages).toBeGreaterThan(10);
  });
});
