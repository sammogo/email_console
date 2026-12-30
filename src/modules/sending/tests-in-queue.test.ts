/** Test emails in whole runs of the job, together with a campaign and with two Gmail accounts. */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase, type DatabaseStep } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import type { TemplatePicture } from '../templates/pictures.ts';
import { DailyLimitError, TemporarySendError, type EmailMessage } from './email-sender.ts';
import { readMailError } from './hand-over.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import type { OwnAccount } from './own-account.ts';
import { sendQueue } from './send-queue.ts';
import { readTestStatus } from './test-status.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MILLISECOND = 1 / MINUTE;
const OLD: OwnAccount = { id: 'old-id', email: 'old@example.com' };
const NEW: OwnAccount = { id: 'new-id', email: 'new@example.com' };
const OWNER = 'owner@example.com';
const APPROVAL = `allowedUsers/${OWNER}`;
const TEST = 'testEmails/one';
const DEAD = new Error('The program is gone.');
const DETAILS = { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' };
const TEMPLATE = {
  subject: 'News for {{firstName}}',
  heading: '',
  text: 'Hi {{fullName}}, we have news.',
  buttonLabel: '',
  buttonUrl: '',
  fallbacks: { firstName: 'there', lastName: '', fullName: 'friend' },
};
const picture = (content: number, position: TemplatePicture['position']): TemplatePicture => ({
  data: new Uint8Array([255, content]),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt: `Picture ${content}`,
  position,
});
const PICTURES = [picture(1, 'above'), picture(2, 'below')];
const IN_EMAIL = PICTURES.map(({ data, type }, index) => ({
  name: `picture${index + 1}`,
  type,
  data,
}));

type Moment = 'before' | 'after';
/** Something that happens at a step of a run, or right before and after an email leaves. */
type Interrupt = (step: DatabaseStep | 'gmail', moment: Moment) => void;
const NOTHING: Interrupt = () => {};

const isStart = (step: DatabaseStep | 'gmail') =>
  step !== 'gmail' && step.changes[0]?.data['status'] === 'sending';
const isCheck = (step: DatabaseStep | 'gmail') =>
  step !== 'gmail' && step.kind === 'read' && step.paths[0] === APPROVAL;
const isDeleting = (step: DatabaseStep | 'gmail') =>
  step !== 'gmail' && step.kind === 'save' && step.paths.some((path) => path.includes('/pictures'));

/** The old account is chosen, and the owner may use the panel. */
class World {
  readonly clock = new FakeClock();
  readonly store = new FakeJobDatabase(this.clock);
  readonly sent: (EmailMessage & { from: string; at: number })[] = [];
  /** What Gmail answers to the next emails. After these, it accepts them. */
  readonly answers: Error[] = [];
  /** Tests without a check that saw the choice and the approval. There must never be one. */
  readonly unchecked: string[] = [];
  emailsLeft = 1000;

  constructor(dailyLimit = 400) {
    this.store.put('settings/sending', { dailyLimit });
    this.store.put('worker/state', { sentAt: [] });
    this.store.put(APPROVAL, {});
    this.choose(OLD);
  }

  choose = ({ id }: OwnAccount) => this.store.put('settings/sender', { senderId: id });

  addTest(id = 'one', change: Record<string, unknown> = {}, pictures = PICTURES): this {
    this.store.put(`testEmails/${id}`, {
      ...{ to: OWNER, template: TEMPLATE, details: DETAILS, customerId: 'ana' },
      ...{ firstName: 'Ana', lastName: 'Lopez', pictureCount: pictures.length },
      ...{ status: 'waiting', attempts: 0, needsJob: true, requestedAt: this.clock.now() },
      ...change,
    });
    pictures.forEach((one, index) => {
      this.store.put(`testEmails/${id}/pictures/${index + 1}`, { ...one });
    });
    return this;
  }

  addCampaign(names: string[]): this {
    this.store.put('campaigns/one', {
      ...{ status: 'running', confirmedAt: this.clock.now(), counts: newCounts(names.length) },
      ...{ template: TEMPLATE, details: DETAILS, pictureCount: 0 },
    });
    for (const name of names) {
      const person = { email: `${name}@example.com`, firstName: name, lastName: '' };
      const fields = { ...person, linkCode: `code${name}` };
      const waiting = { ...fields, status: 'waiting', attempts: 0 };
      this.store.put(`campaigns/one/recipients/${name}`, waiting);
      this.store.put(`customers/${name}`, fields);
    }
    return this;
  }

  test = (id = 'one') => this.store.data(`testEmails/${id}`)!;
  pictures = (id = 'one') => this.store.list(`testEmails/${id}/pictures`).length;
  people = () => this.store.list('campaigns/one/recipients').map(({ status }) => status);
  places = () => (this.store.data('worker/state')!['sentAt'] as Date[]).length;
  sentTo = () => this.sent.map(({ to }) => to.split('@')[0]);
  tests = () => this.sent.filter(({ to }) => to === OWNER);

  /** One run. Returns the problem that it ended with, if there is one. */
  run(interrupt = NOTHING, account: OwnAccount | undefined = OLD): JobProblem | 'dead' | undefined {
    let mayGo = false;
    const database = this.store.connect((step, moment) => {
      if (moment === 'before' && step.kind === 'read' && step.paths.includes('settings/sender')) {
        const isChosen = this.store.data('settings/sender')?.['senderId'] === account?.id;
        const isApproved = this.store.data(APPROVAL) !== undefined;
        mayGo = step.paths.includes(APPROVAL) && isChosen && isApproved;
      }
      interrupt(step, moment);
    });
    const gmail = {
      emailsLeft: () => this.emailsLeft,
      send: (message: EmailMessage) => {
        if (message.to === OWNER && !mayGo) this.unchecked.push(message.subject);
        mayGo = false;
        interrupt('gmail', 'before');
        const problem = this.answers.shift();
        if (problem) throw problem;
        this.sent.push({ ...message, from: account.id, at: this.clock.now().getTime() });
        interrupt('gmail', 'after');
      },
    };
    const siteAddress = 'https://shop.example.com';
    try {
      sendQueue({ database, gmail, clock: this.clock, siteAddress, account });
      return undefined;
    } catch (error) {
      if (error === DEAD) return 'dead';
      if (!(error instanceof JobError)) throw error;
      return error.problem;
    } finally {
      expect(this.unchecked).toEqual([]);
    }
  }
}

/** Does something once, at the first step that fits. */
const once = (
  fits: (step: DatabaseStep | 'gmail') => boolean,
  when: Moment,
  act: () => void,
): Interrupt => {
  let isDone = false;
  return (step, moment) => {
    if (isDone || moment !== when || !fits(step)) return;
    isDone = true;
    act();
  };
};
const actAt = (place: number, act: Interrupt): Interrupt => {
  let count = 0;
  return (step, moment) => {
    if (count++ === place) act(step, moment);
  };
};
/** Ends the run at this place, as when Google stops it. */
const stopAt = (place: number): Interrupt => {
  let count = 0;
  return () => {
    if (count++ >= place) throw DEAD;
  };
};
const setUp = () => new World().addTest().addCampaign(['ana', 'bea']);
const PLACES = (() => {
  let count = 0;
  setUp().run(() => (count += 1));
  return Array.from({ length: count }, (_, place) => place);
})();
const sentWithReport = { needsJob: false, status: 'sent' };

describe('EC-030 AC-3, AC-4: the test email', () => {
  it('goes once from the chosen account to the owner, with [Test], the name and the pictures', () => {
    const world = new World().addTest();
    expect(world.run(NOTHING, NEW)).toBeUndefined();
    expect(world.sent).toEqual([]);
    expect(world.run()).toBeUndefined();
    expect(world.sent).toHaveLength(1);
    const [email] = world.sent;
    expect(email).toMatchObject({
      from: 'old-id',
      to: OWNER,
      senderName: 'Shop',
      subject: '[Test] News for Ana',
      pictures: IN_EMAIL,
    });
    expect(email!.text).toBe(
      'Picture: Picture 1\n\nHi Ana Lopez, we have news.\n\nPicture: Picture 2\n\nShop\n1 Main Street\nshop@example.com\nUnsubscribe: https://shop.example.com/unsubscribe#test',
    );
    // AC-4: the only link in it.
    expect(email!.html.match(/href="[^"]*"/g)).toEqual([
      'href="https://shop.example.com/unsubscribe#test"',
    ]);
    expect(world.test()).toMatchObject({
      ...{ ...sentWithReport, attempts: 1 },
      ...{ sendingAt: world.clock.now(), senderId: 'old-id' },
    });
    expect(world.run()).toBeUndefined();
    expect(world.sent).toHaveLength(1);
  });

  it('uses the neutral greeting, and has no pictures when the template has none', () => {
    const world = new World().addTest('one', { neutralGreeting: true }, []);
    world.run();
    expect(world.sent[0]).toMatchObject({ subject: '[Test] News for there' });
    expect(world.sent[0]).not.toHaveProperty('pictures');
    expect(world.test()).toMatchObject(sentWithReport);
  });

  it('is sent also when the owner is on the do-not-send list, and when no template exists', () => {
    const world = new World().addTest();
    world.store.put('suppressions/owner', { bouncedAt: world.clock.now() });
    world.run();
    expect(world.sentTo()).toEqual(['owner']);
  });

  it('sends several tests, the oldest first', () => {
    const world = new World();
    world.clock.advanceMinutes(5);
    world.addTest('a', { firstName: 'Second' }, []);
    world.addTest('b', { firstName: 'First', requestedAt: new Date(0) }, []);
    world.run();
    expect(world.sent.map(({ subject }) => subject)).toEqual([
      '[Test] News for First',
      '[Test] News for Second',
    ]);
  });
});

describe('EC-030 AC-2: a test can never reach a customer', () => {
  it.each([
    ['of a customer', 'ana@example.com'],
    ['with a slash', `x/../${OWNER}`],
    ['that is no address', 'ana'],
    ['that is empty', ''],
    ['that is missing', undefined],
  ])('sends nothing to an address %s, and ends the test', (_name, to) => {
    const world = new World().addTest('one', { to });
    world.addCampaign(['ana']);
    world.store.put('campaigns/one', { status: 'finished' });
    expect(world.run()).toBeUndefined();
    expect(world.sent).toEqual([]);
    const reason = to === 'ana@example.com' ? 'not-approved' : 'cannot-be-built';
    expect(world.test()).toMatchObject({ status: 'failed', reason, needsJob: false, attempts: 0 });
    expect(world.pictures()).toBe(0);
    expect(world.places()).toBe(0);
  });

  it('cleans the address as the security rules do', () => {
    const world = new World().addTest('one', { to: ' Owner@Example.com ' });
    world.run();
    expect(world.sentTo()).toEqual(['owner']);
  });

  it('ends the test when the approval cannot be read', () => {
    const world = new World().addTest();
    const damaged = once(isCheck, 'before', () => {
      throw new JobError('damaged-record');
    });
    expect(world.run(damaged)).toBeUndefined();
    expect(world.sent).toEqual([]);
    expect(world.test()).toMatchObject({ status: 'failed', reason: 'not-approved' });
  });

  it('keeps the test when the approval was not answered', () => {
    const world = new World().addTest();
    const lost = once(isCheck, 'after', () => {
      throw new JobError('no-answer');
    });
    expect(world.run(lost)).toBe('no-answer');
    expect(world.test()['status']).toBe('waiting');
    world.run();
    expect(world.sentTo()).toEqual(['owner']);
  });

  it('checks the approval again after a refused save', () => {
    const world = new World().addTest();
    const change = once(isStart, 'before', () => {
      world.store.put('worker/state', { sentAt: [world.clock.now()] });
      world.store.remove(APPROVAL);
    });
    expect(world.run(change)).toBeUndefined();
    expect(world.sent).toEqual([]);
    expect(world.test()['status']).toBe('waiting');
    // It does not wait for ever.
    world.run();
    expect(world.sent).toEqual([]);
    expect(world.test()).toMatchObject({ status: 'failed', reason: 'not-approved' });
  });
});

describe('EC-030, EC-043: only the chosen account sends a test', () => {
  it.each([
    ['right before the check', isCheck, 0],
    ['at a refused save', isStart, 1],
  ])('when the choice changes %s, the new account sends it', (_name, fits, places) => {
    const world = setUp();
    const change = once(fits, 'before', () => {
      if (places > 0) world.store.put('worker/state', { sentAt: [world.clock.now()] });
      world.choose(NEW);
    });
    expect(world.run(change)).toBeUndefined();
    // The campaign waits too.
    expect(world.sent).toEqual([]);
    expect(world.test()).toMatchObject({ status: 'waiting', attempts: 0 });
    expect(world.places()).toBe(places);
    world.run(NOTHING, NEW);
    expect(world.sent.map(({ from }) => from)).toEqual(['new-id', 'new-id', 'new-id']);
  });

  it('nobody sends one while no account is chosen, or without an own address', () => {
    const world = new World().addTest();
    expect(world.run(NOTHING, { id: '', email: '' })).toBeUndefined();
    world.store.remove('settings/sender');
    expect(world.run()).toBeUndefined();
    expect(world.sent).toEqual([]);
    expect(world.test()).not.toHaveProperty('isDelayed');
  });
});

describe('EC-030 AC-6: a test and a running campaign', () => {
  it('sends the test first, and it counts toward the daily limit', () => {
    const world = new World(2).addCampaign(['ana', 'bea']);
    world.clock.advanceMinutes(5);
    world.addTest();
    world.run();
    expect(world.sentTo()).toEqual(['owner', 'ana']);
    expect(world.people()).toEqual(['sent', 'waiting']);
    expect(world.places()).toBe(2);
    world.clock.advanceMinutes(24 * 60 - 1);
    world.run();
    expect(world.sent).toHaveLength(2);
    world.clock.advanceMinutes(8);
    world.run();
    expect(world.sentTo()).toEqual(['owner', 'ana', 'bea']);
  });

  it('says once that the test waits for the daily limit, and then sends it', () => {
    const world = new World(1).addTest('first', {}, []);
    world.run();
    world.addTest().addCampaign(['ana']);
    world.run();
    expect(world.test()).toMatchObject({ status: 'waiting', isDelayed: true, attempts: 0 });
    expect(world.pictures()).toBe(2);
    const { writes } = world.store;
    world.run();
    // Only the report of the account.
    expect(world.store.writes).toBe(writes + 1);
    world.clock.advanceMinutes(24 * 60 + 7);
    world.run();
    expect(world.sentTo()).toEqual(['owner', 'owner']);
    expect(world.test()).toMatchObject(sentWithReport);
  });

  it.each([
    ['Gmail has a temporary problem', 'waiting'],
    ['the run stops while sending', 'sending'],
  ])('no longer blames the daily limit when it is over and %s', (_name, status) => {
    const world = new World(1).addTest('first', {}, []);
    world.run();
    world.addTest();
    world.run();
    expect(readTestStatus(world.test())).toEqual({ status: 'waiting', isDelayed: true });
    world.clock.advanceMinutes(24 * 60 + 7);
    world.answers.push(new TemporarySendError());
    let isDead = false;
    world.run((step) => {
      isDead ||= step === 'gmail' && status === 'sending';
      if (isDead) throw DEAD;
    });
    expect(world.test()).toMatchObject({ status, attempts: 1 });
    expect(readTestStatus(world.test())).toEqual({ status: 'waiting', isDelayed: false });
  });

  it('a copy that is not chosen says nothing about the limit', () => {
    const world = new World(1).addTest();
    world.store.put('worker/state', { sentAt: [world.clock.now()] });
    world.run(NOTHING, NEW);
    expect(world.test()).not.toHaveProperty('isDelayed');
  });

  it('waits without using a place or an attempt when Gmail accepts no more', () => {
    const world = new World().addTest('a', { requestedAt: new Date(0) }).addTest('b');
    world.addCampaign(['ana']);
    world.answers.push(new DailyLimitError());
    expect(world.run()).toBeUndefined();
    expect(world.sent).toEqual([]);
    for (const id of ['a', 'b']) {
      const expected = { status: 'waiting', isDelayed: true, attempts: 0 };
      expect(world.test(id)).toMatchObject(expected);
      expect(world.pictures(id)).toBe(2);
    }
    expect(world.places()).toBe(0);
    world.run();
    expect(world.sentTo()).toEqual(['owner', 'owner', 'ana']);
  });

  it('waits when Gmail has no emails left at the start', () => {
    const world = new World().addTest();
    world.emailsLeft = 0;
    world.run();
    expect(world.test()).toMatchObject({ status: 'waiting', isDelayed: true });
  });

  it('is sent although the campaign is damaged', () => {
    const world = setUp();
    world.store.put('campaigns/one', { status: 'running' });
    expect(world.run()).toBe('damaged-campaign');
    expect(world.sentTo()).toEqual(['owner']);
  });

  it('starts no test when the time of the run is over', () => {
    const world = new World().addTest('a', { requestedAt: new Date(0) }).addTest('b');
    const slow = once(
      (step) => step === 'gmail',
      'after',
      () => world.clock.advanceMinutes(4.5),
    );
    world.run(slow);
    expect(world.sent).toHaveLength(1);
    expect(world.test('b')).toMatchObject({ status: 'waiting', attempts: 0 });
    expect(world.test('b')).not.toHaveProperty('isDelayed');
    // There was no time for the pictures either.
    expect(world.test('a')).toMatchObject({ status: 'sent', needsJob: true });
    expect(world.pictures('a')).toBe(2);
    world.run();
    expect([world.pictures('a'), world.pictures('b')]).toEqual([0, 0]);
    expect(world.sent).toHaveLength(2);
  });

  it('hands over nothing when saving "sending" took a minute', () => {
    // An earlier run had to wait for the daily limit.
    const world = new World().addTest('one', { isDelayed: true });
    world.run(once(isStart, 'after', () => world.clock.advanceMinutes(1)));
    expect(world.sent).toEqual([]);
    expect(world.test()).toMatchObject({ status: 'waiting', attempts: 0, isDelayed: false });
    expect(world.places()).toBe(0);
  });

  it('still says that a test is delayed when Gmail accepts no more again', () => {
    const world = new World().addTest('one', { isDelayed: true });
    world.answers.push(new DailyLimitError());
    world.run();
    expect(world.test()).toMatchObject({ status: 'waiting', attempts: 0, isDelayed: true });
  });
});

describe('EC-030 AC-5: never a second email', () => {
  it('a crash right after sending makes the test "uncertain" after 10 minutes', () => {
    const world = new World().addTest();
    let isDead = false;
    const crash: Interrupt = (step, moment) => {
      if (step === 'gmail' && moment === 'after') isDead = true;
      if (isDead) throw DEAD;
    };
    expect(world.run(crash)).toBe('dead');
    expect(world.test()).toMatchObject({ status: 'sending', attempts: 1, needsJob: true });
    world.clock.advanceMinutes(10);
    world.run(NOTHING, NEW);
    expect(world.test()['status']).toBe('sending');
    world.clock.advanceMinutes(MILLISECOND);
    // Every copy may end it, also one that is not chosen.
    world.run(NOTHING, NEW);
    const end = { status: 'uncertain', reason: 'run-stopped', needsJob: false };
    expect(world.test()).toMatchObject(end);
    expect(world.pictures()).toBe(0);
    for (let runs = 0; runs < 5; runs++) {
      world.clock.advanceMinutes(10);
      world.run();
    }
    expect(world.sent).toHaveLength(1);
    expect(world.test()).toMatchObject(end);
  });

  /** Everybody got at most one email, and what is saved is true. */
  const expectRight = (world: World, when: string) => {
    expect(world.unchecked, when).toEqual([]);
    expect(new Set(world.sentTo()).size, when).toBe(world.sent.length);
    expect(['sent', 'uncertain'], when).toContain(world.test()['status']);
    if (world.test()['status'] === 'sent') {
      expect(world.tests(), when).toMatchObject([
        { from: world.test()['senderId'], pictures: IN_EMAIL },
      ]);
    }
    expect(world.test()['needsJob'], when).toBe(false);
    expect(world.pictures(), when).toBe(0);
    expect(world.store.data('campaigns/one')!['status'], when).toBe('finished');
  };

  it('has enough places to be a useful test', () => {
    expect(PLACES.length).toBeGreaterThan(40);
  });

  it('not when a run stops at any place, and the other account goes on', () => {
    const results = new Set<unknown>();
    for (const place of PLACES) {
      const world = setUp();
      world.run(stopAt(place));
      world.choose(NEW);
      for (let runs = 0; runs < 2; runs++) {
        world.clock.advanceMinutes(11);
        world.run(NOTHING, NEW);
      }
      expectRight(world, `place ${place}`);
      results.add(world.test()['status']);
    }
    expect(results).toEqual(new Set(['sent', 'uncertain']));
  });

  it('not when one answer is lost at any place', () => {
    for (const place of PLACES) {
      const world = setUp();
      const lose = actAt(place, (step) => {
        if (step === 'gmail') throw new Error('Nobody knows');
        throw new JobError(step.kind === 'save' ? 'maybe-saved' : 'no-answer');
      });
      world.run(lose);
      for (let runs = 0; runs < 2; runs++) {
        world.clock.advanceMinutes(11);
        world.run();
      }
      expectRight(world, `place ${place}`);
    }
  });

  it.each([
    ['of the same account', OLD],
    ['of another account that is chosen just then', NEW],
  ])('not when a second copy %s runs at any place, with one place left', (_name, other) => {
    const senders = new Set<unknown>();
    for (const place of PLACES) {
      const world = new World(1).addTest().addCampaign(['ana', 'bea']);
      world.run(
        actAt(place, () => {
          world.choose(other);
          world.run(NOTHING, other);
        }),
      );
      world.run(NOTHING, other);
      expect(world.sentTo(), `place ${place}`).toEqual(['owner']);
      expect(world.test(), `place ${place}`).toMatchObject(sentWithReport);
      expect(world.pictures(), `place ${place}`).toBe(0);
      senders.add(world.sent[0]!.from);
    }
    expect(senders).toEqual(new Set(['old-id', other.id]));
  });

  it('not when both copies stop, anywhere', () => {
    for (const place of PLACES.filter((one) => one % 2 === 0)) {
      for (const second of PLACES.filter((one) => one % 3 === 0)) {
        const world = setUp();
        const other = actAt(place, () => {
          world.choose(NEW);
          world.run(stopAt(second), NEW);
        });
        world.run(other);
        for (let runs = 0; runs < 2; runs++) {
          world.clock.advanceMinutes(11);
          world.run(NOTHING, NEW);
        }
        expectRight(world, `places ${place}, ${second}`);
      }
    }
  });

  it('saves the result although the first answers to it are lost', () => {
    const world = new World().addTest();
    let lost = 0;
    const lose: Interrupt = (step, moment) => {
      const isResult = step !== 'gmail' && step.changes[0]?.data['status'] === 'sent';
      if (!isResult || moment !== 'before' || lost === 9) return;
      lost += 1;
      throw new JobError('maybe-saved');
    };
    expect(world.run(lose)).toBeUndefined();
    expect(lost).toBe(9);
    expect(world.test()).toMatchObject(sentWithReport);
  });

  it('ends the run when the result cannot be saved, and it becomes "uncertain" later', () => {
    const world = new World().addTest();
    let tries = 0;
    const fail: Interrupt = (step, moment) => {
      const isResult = step !== 'gmail' && step.changes[0]?.data['status'] === 'sent';
      if (!isResult || moment !== 'before') return;
      tries += 1;
      throw new JobError('no-answer');
    };
    expect(world.run(fail)).toBe('no-answer');
    expect(tries).toBe(10);
    world.clock.advanceMinutes(11);
    world.run();
    expect(world.test()).toMatchObject({ status: 'uncertain', reason: 'run-stopped' });
    expect(world.sent).toHaveLength(1);
  });

  it('goes on with the campaign when the database is too busy to save the result', () => {
    const world = setUp();
    const { store } = world;
    const save = store.save.bind(store);
    store.save = (changes, removed) =>
      changes[0]!.path === TEST && changes[0]!.data['status'] === 'sent'
        ? { status: 'changed' }
        : save(changes, removed);
    expect(world.run()).toBe('result-not-saved');
    expect(world.people()).toEqual(['sent', 'sent']);
    expect(world.test()['status']).toBe('sending');
  });
});

describe('EC-030: the answers of Gmail', () => {
  it('tries a temporary problem again in later runs, 3 times in total', () => {
    const world = new World().addTest();
    world.answers.push(...[1, 2, 3].map(() => new TemporarySendError()));
    const seen = [1, 2, 3, 4].map(() => {
      world.run();
      return [world.test()['status'], world.test()['attempts'], world.pictures()];
    });
    expect(seen).toEqual([
      ['waiting', 1, 2],
      ['waiting', 2, 2],
      ['failed', 3, 0],
      ['failed', 3, 0],
    ]);
    expect(world.test()['reason']).toBe('tried-3-times');
    expect(world.sent).toEqual([]);
    expect(world.places()).toBe(3);
  });

  it.each([
    ['Limit exceeded: Email Body Size.', { status: 'failed', reason: 'refused-by-gmail' }],
    [
      'Límite excedido: tamaño del cuerpo del correo.',
      { status: 'uncertain', reason: 'unknown-answer' },
    ],
  ])('a test that is too large ends with "%s" and is never tried again', (message, end) => {
    const fallbacks = { ...TEMPLATE.fallbacks, fullName: '"'.repeat(100) };
    const template = { ...TEMPLATE, text: '{{fullName}}'.repeat(833), fallbacks };
    const world = new World().addTest('one', { template, firstName: '', lastName: '' });
    let tries = 0;
    const count: Interrupt = (step, moment) => {
      if (step === 'gmail' && moment === 'before') tries += 1;
    };
    world.answers.push(readMailError(new Error(message)));
    for (let runs = 0; runs < 5; runs++) {
      expect(world.run(count)).toBeUndefined();
      world.clock.advanceMinutes(11);
    }
    expect(tries).toBe(1);
    expect(world.test()).toMatchObject({ ...end, needsJob: false });
    expect(world.pictures()).toBe(0);
  });

  it('stops the run after 3 problems in a row', () => {
    const world = new World().addCampaign(['ana']);
    for (const id of ['a', 'b', 'c', 'd']) world.addTest(id, {}, []);
    world.answers.push(...[1, 2, 3].map(() => new TemporarySendError()));
    world.run();
    expect(world.sent).toEqual([]);
    expect(world.test('d')).toMatchObject({ status: 'waiting', attempts: 0 });
    expect(world.people()).toEqual(['waiting']);
  });
});

describe('EC-030: damaged tests', () => {
  it.each<[string, Record<string, unknown>, string]>([
    ['no template', { template: undefined }, 'cannot-be-built'],
    ['no fallbacks', { template: { ...TEMPLATE, fallbacks: null } }, 'cannot-be-built'],
    ['no details', { details: null }, 'cannot-be-built'],
    ['incomplete details', { details: { ...DETAILS, address: '' } }, 'cannot-be-built'],
    ['no name', { firstName: 1 }, 'cannot-be-built'],
    ['no attempts', { attempts: '0' }, 'cannot-be-built'],
    ['no number of pictures', { pictureCount: null }, 'cannot-be-built'],
    ['a negative number of pictures', { pictureCount: -1 }, 'cannot-be-built'],
    ['more than 3 pictures', { pictureCount: 4 }, 'cannot-be-built'],
    ['a missing picture', { pictureCount: 3 }, 'damaged-pictures'],
    ['a picture too many', { pictureCount: 1 }, 'damaged-pictures'],
    ['a damaged time', { requestedAt: 'yesterday', details: {} }, 'cannot-be-built'],
  ])(
    'one with %s ends, and stops neither other tests nor the campaign',
    (_name, change, reason) => {
      const world = new World().addTest('one', change).addTest('two').addCampaign(['ana']);
      expect(world.run()).toBeUndefined();
      expect(world.sentTo()).toEqual(['owner', 'ana']);
      const end = { status: 'failed', reason, needsJob: false };
      expect(world.test()).toMatchObject(end);
      expect(world.pictures()).toBe(0);
      // It took no place, and nothing is done for it any more.
      expect(world.places()).toBe(2);
      const { reads } = world.store;
      world.run();
      // EC-032: one more for Ana, who is remembered until the next email.
      expect(world.store.reads - reads).toBe(6 + 1);
    },
  );

  it('one without readable data is never sent, and ends as "uncertain"', () => {
    const world = new World().addTest().addTest('two').addCampaign(['ana']);
    world.store.put(TEST, { needsJob: true });
    expect(world.run()).toBeUndefined();
    expect(world.sentTo()).toEqual(['owner', 'ana']);
    expect(world.store.data(TEST)).toEqual({
      ...{ status: 'uncertain', reason: 'run-stopped', needsJob: false },
      ...{ customerId: '', firstName: '', lastName: '' },
    });
    expect(world.pictures()).toBe(0);
  });

  it('more damaged ones than a search finds do not hide a later test for long', () => {
    const world = new World();
    for (let index = 0; index < 45; index++) {
      world.addTest(`a${100 + index}`, { template: undefined }, []);
    }
    world.addTest('z');
    for (let runs = 0; runs < 3; runs++) world.run();
    expect(world.sentTo()).toEqual(['owner']);
  });

  it.each<[string, JobProblem, string[]]>([
    ['only concerns the tests', 'damaged-record', ['ana']],
    ['ends the run', 'no-answer', []],
  ])('a problem of the search that %s', (_name, problem, sent) => {
    const world = setUp();
    const fail = once(
      (step) => step !== 'gmail' && step.kind === 'find' && step.paths[0] === 'testEmails',
      'before',
      () => {
        throw new JobError(problem);
      },
    );
    expect(world.run(fail)).toBe(problem);
    expect(world.sentTo()).toEqual(sent.flatMap(() => ['ana', 'bea']));
    expect(world.test()['status']).toBe('waiting');
  });

  /** Two tests whose run stopped, and a third one that waits together with a campaign. */
  const withOldTests = () => {
    const world = setUp();
    const sendingAt = new Date(world.clock.now().getTime() - 11 * MINUTE);
    world.addTest('a', { status: 'sending', sendingAt }, []);
    return world.addTest('b', { status: 'sending', sendingAt }, []);
  };

  it('an old one that can never be ended does not stop the others', () => {
    const world = withOldTests();
    const refuse: Interrupt = (step, moment) => {
      const isEnd = step !== 'gmail' && step.kind === 'save' && step.paths[0] === 'testEmails/a';
      if (isEnd && moment === 'before') throw new JobError('refused-request');
    };
    expect(world.run(refuse)).toBe('refused-request');
    expect(world.sentTo()).toEqual(['owner', 'ana', 'bea']);
    expect(world.test()).toMatchObject(sentWithReport);
    expect(world.test('b')).toMatchObject({ status: 'uncertain', reason: 'run-stopped' });
    // It is never sent, and ends when saving works again.
    expect(world.test('a')['status']).toBe('sending');
    expect(world.run()).toBeUndefined();
    expect(world.test('a')).toMatchObject({ status: 'uncertain', reason: 'run-stopped' });
    expect(world.sent).toHaveLength(3);
  });

  it.each<JobProblem>([
    'refused-request',
    'no-answer',
    'free-limit',
    'no-permission',
    'maybe-saved',
  ])('sends nothing when no result can be saved at all (%s)', (problem) => {
    const world = withOldTests();
    const refuse: Interrupt = (step, moment) => {
      const isSave = step !== 'gmail' && step.kind === 'save';
      if (isSave && moment === 'before') throw new JobError(problem);
    };
    expect(world.run(refuse)).toBe(problem);
    expect(world.sent).toEqual([]);
    expect(world.test()).toMatchObject({ status: 'waiting', attempts: 0 });
  });
});

describe('EC-030: deleting the pictures', () => {
  it.each<JobProblem>(['refused-request', 'free-limit', 'maybe-saved'])(
    'a problem with it (%s) stops no email, costs one try in a run, and ends by itself',
    (problem) => {
      const world = setUp();
      let tries = 0;
      const fail: Interrupt = (step, moment) => {
        if (!isDeleting(step) || moment !== 'before') return;
        tries += 1;
        throw new JobError(problem);
      };
      expect(world.run(fail)).toBe(problem);
      expect(tries).toBe(1);
      expect(world.sentTo()).toEqual(['owner', 'ana', 'bea']);
      expect(world.test()).toMatchObject({ status: 'sent', needsJob: true });
      // A later test and the report still have their turn.
      world.addTest('two');
      const { reads } = world.store;
      expect(world.run(fail)).toBe(problem);
      expect(world.tests()).toHaveLength(2);
      expect(world.store.reads - reads).toBeLessThan(20);
      expect(world.store.list('senders')).toHaveLength(1);
      expect(world.run()).toBeUndefined();
      expect([world.pictures(), world.pictures('two')]).toEqual([0, 0]);
      expect(world.test()).toMatchObject(sentWithReport);
    },
  );

  it('keeps the first problem of the run', () => {
    const world = setUp();
    world.store.put('campaigns/one', { status: 'running' });
    const fail: Interrupt = (step) => {
      if (isDeleting(step)) throw new JobError('free-limit');
    };
    expect(world.run(fail)).toBe('damaged-campaign');
  });

  it('keeps the pictures of a test that is still waiting', () => {
    const world = new World().addTest();
    world.answers.push(new TemporarySendError());
    world.run();
    expect(world.test()).toMatchObject({ status: 'waiting', needsJob: true });
    expect(world.pictures()).toBe(2);
  });
});

it('EC-029 AC-7: an empty queue costs 6 reads, also with old tests', () => {
  const world = new World().addTest();
  world.run();
  const { reads } = world.store;
  world.clock.advanceMinutes(DAY / MINUTE);
  world.run();
  expect(world.store.reads - reads).toBe(6);
});
