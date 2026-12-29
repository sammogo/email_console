/** Two Gmail accounts, each with its own copy of the job, on one shared database. */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase, type WatchSteps } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { DailyLimitError, TemporarySendError } from './email-sender.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import type { OwnAccount } from './own-account.ts';
import { sendQueue } from './send-queue.ts';
import { checkSending, readSender } from './sending-account.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MILLISECOND = 1 / MINUTE;
const RECIPIENTS = 'campaigns/one/recipients';
const OLD: OwnAccount = { id: 'old-id', email: 'old@example.com' };
const NEW: OwnAccount = { id: 'new-id', email: 'new@example.com' };
const NAMES = ['ana', 'bea', 'cleo'];

/** Something that happens at a step of a run, or right before and after an email leaves. */
type Interrupt = (kind: 'find' | 'read' | 'save' | 'gmail', moment: 'before' | 'after') => void;
const NOTHING: Interrupt = () => {};
const DEAD = new Error('The program is gone.');

/** One database, clock and campaign. The old account is chosen, and each has its own Gmail. */
class World {
  readonly clock = new FakeClock();
  readonly store = new FakeJobDatabase(this.clock);
  readonly sent: { from: string; name: string; at: number }[] = [];
  /** Emails without a check that saw this account as the chosen one. There must never be one. */
  readonly unchecked: string[] = [];
  /** What Gmail answers for a name, one entry for each try. After these, it accepts the email. */
  readonly problems: Record<string, Error[]> = {};
  /** How many emails each account may send in a day, as Gmail counts them. */
  readonly gmailLimits: Record<string, number> = { [OLD.id]: 1000, [NEW.id]: 1000 };

  constructor(names = NAMES, dailyLimit = 400) {
    const { store, clock } = this;
    store.put('settings/sending', { dailyLimit });
    store.put('worker/state', { sentAt: [] });
    this.choose(OLD);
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
      const linkCode = `code${name}`;
      store.put(`${RECIPIENTS}/${name}`, { ...person, linkCode, status: 'waiting', attempts: 0 });
      store.put(`customers/${name}`, { ...person, linkCode });
      store.put(`unsubscribeLinks/${linkCode}`, { customerIds: [name] });
    }
  }

  choose = ({ id }: OwnAccount) => this.store.put('settings/sender', { senderId: id });
  chosen = () => this.store.data('settings/sender')?.['senderId'];
  person = (name: string) => this.store.data(`${RECIPIENTS}/${name}`)!;
  statuses = () => this.store.list(RECIPIENTS).map(({ status }) => status);
  senders = () => this.sent.map(({ from, name }) => [from, name]);

  emailsLeft(id: string): number {
    const now = this.clock.now().getTime();
    const recent = this.sent.filter(({ from, at }) => from === id && now - at < DAY);
    return this.gmailLimits[id]! - recent.length;
  }

  /** One run. Every email needs its own check that saw this account as the chosen one. */
  run(account: OwnAccount | undefined, interrupt = NOTHING, watch: WatchSteps = () => {}) {
    const from = account?.id ?? 'unknown';
    let mayGo = false;
    const database = this.store.connect((step, moment) => {
      const isCheck = step.kind === 'read' && step.paths[0]!.startsWith('customers/');
      if (isCheck && moment === 'after') {
        mayGo = step.paths.includes('settings/sender') && this.chosen() === from;
      }
      watch(step, moment);
      interrupt(step.kind, moment);
    });
    const gmail = {
      emailsLeft: () => this.emailsLeft(from),
      send: ({ to }: { to: string }) => {
        const name = to.split('@')[0]!;
        // Failing here would look like a problem of Gmail.
        if (!mayGo) this.unchecked.push(`${from} sends to ${name}`);
        mayGo = false;
        interrupt('gmail', 'before');
        const problem = this.problems[name]?.shift();
        if (problem) throw problem;
        this.sent.push({ from, name, at: this.clock.now().getTime() });
        interrupt('gmail', 'after');
      },
    };
    const siteAddress = 'https://shop.example.com';
    const result = sendQueue({ database, gmail, clock: this.clock, siteAddress, account });
    expect(this.unchecked).toEqual([]);
    return result;
  }

  /** The same, for a run that can end with a problem. */
  try(account: OwnAccount | undefined, interrupt = NOTHING): JobProblem | 'dead' | undefined {
    try {
      this.run(account, interrupt);
      return undefined;
    } catch (error) {
      if (error === DEAD) return 'dead';
      if (!(error instanceof JobError)) throw error;
      return error.problem;
    }
  }

  expectNobodyTwice(when: string): void {
    expect(this.unchecked, when).toEqual([]);
    const names = this.sent.map(({ name }) => name);
    expect(new Set(names).size, when).toBe(names.length);
  }

  /** Each recipient names the account that sent to her, and the counts are right. */
  expectFinished(when: string): void {
    this.expectNobodyTwice(when);
    const people = this.store.list(RECIPIENTS);
    for (const { firstName, status, senderId } of people) {
      const email = this.sent.find(({ name }) => name === firstName);
      if (status === 'sent') expect(email?.from, when).toBe(senderId);
      else expect(status, when).toBe('uncertain');
    }
    const count = (status: string) => people.filter((one) => one['status'] === status).length;
    expect(this.store.data('campaigns/one'), when).toMatchObject({
      status: 'finished',
      counts: { ...newCounts(people.length), sent: count('sent'), uncertain: count('uncertain') },
    });
  }
}

/** Does something at this place, and then the run continues. */
const actAt = (place: number, act: Interrupt): Interrupt => {
  let count = 0;
  return (kind, moment) => {
    if (count++ === place) act(kind, moment);
  };
};
/** Ends the run at this place, as when Google stops it. */
const stopAt = (place: number): Interrupt => {
  let count = 0;
  return () => {
    if (count++ >= place) throw DEAD;
  };
};
/** Every place of a run that sends to everybody, in order. */
const placesOf = (world: World): number[] => {
  let count = 0;
  world.run(OLD, () => (count += 1));
  return Array.from({ length: count }, (_, place) => place);
};
const PLACES = placesOf(new World());
/** Tests with every two places are 4 tests, because one takes long on a busy computer. */
const PARTS = [0, 1, 2, 3];
const placesIn = (part: number) => PLACES.filter((place) => place % PARTS.length === part);

it('has enough places to be a useful test', () => {
  // For each email a search, the check, saving "sending", Gmail and the result.
  expect(PLACES.length).toBeGreaterThan(3 * 10);
});

describe('EC-043 AC-1: the report of a connected account', () => {
  it('holds the address, the time and the emails left after the run, and nothing else', () => {
    const world = new World();
    world.gmailLimits[OLD.id] = 100;
    world.clock.advanceMinutes(7);
    expect(world.run(OLD)).toEqual({ sent: 3 });
    const saved = world.store.data('senders/old-id')!;
    const now = new Date('2026-01-05T09:07:00.000Z');
    expect(saved).toEqual({ email: 'old@example.com', lastRunAt: now, emailsLeft: 97 });
    // The panel understands it.
    const sender = readSender('old-id', saved);
    expect(checkSending([sender], OLD.id, now)).toEqual({ status: 'ready', sender });
  });

  it('comes from every account, and each run brings its own up to date', () => {
    const world = new World();
    world.run(NEW);
    world.run(OLD);
    world.clock.advanceMinutes(10);
    world.run(NEW);
    expect(world.store.list('senders')).toEqual([
      { email: NEW.email, lastRunAt: new Date('2026-01-05T09:10:00.000Z'), emailsLeft: 1000 },
      { email: OLD.email, lastRunAt: new Date('2026-01-05T09:00:00.000Z'), emailsLeft: 997 },
    ]);
  });

  it('is saved in the first run ever, which sends nothing and chooses nobody', () => {
    const world = new World();
    world.store.remove('settings/sender');
    world.store.remove('worker/state');
    expect(world.run(OLD)).toEqual({ sent: 0 });
    expect(world.store.data('senders/old-id')).toMatchObject({ email: OLD.email });
    expect(world.chosen()).toBeUndefined();
    expect(world.store.data('worker/state')).toBeUndefined();
    world.choose(OLD);
    expect(world.run(OLD)).toEqual({ sent: 3 });
  });

  it('is saved although the run has a problem, which is still the one that is thrown', () => {
    const world = new World();
    world.store.put('settings/sending', { dailyLimit: 'damaged' });
    expect(world.try(OLD)).toBe('damaged-limit');
    expect(world.store.data('senders/old-id')).toMatchObject({ email: OLD.email });
    // When reporting fails too, the first problem counts.
    const fail: WatchSteps = ({ paths }) => {
      if (paths[0]!.startsWith('senders/')) throw new JobError('no-answer');
    };
    expect(() => world.run(OLD, NOTHING, fail)).toThrow(new JobError('damaged-limit'));
  });

  it.each(['read', 'save'])('sends no second email when its %s fails', (kind) => {
    for (const moment of ['before', 'after']) {
      const world = new World();
      const fail: WatchSteps = (step, when) => {
        const isReport = step.paths[0]!.startsWith('senders/');
        if (isReport && step.kind === kind && when === moment) throw new JobError('maybe-saved');
      };
      expect(() => world.run(OLD, NOTHING, fail)).toThrow(new JobError('maybe-saved'));
      expect(world.statuses()).toEqual(['sent', 'sent', 'sent']);
      expect(world.run(OLD)).toEqual({ sent: 0 });
      world.expectFinished(`${kind} ${moment}`);
    }
  });

  it('ends without a problem when another copy of the same account reports first', () => {
    const world = new World([]);
    world.store.remove('campaigns/one');
    let isDone = false;
    const other: WatchSteps = ({ kind }, moment) => {
      if (isDone || kind !== 'save' || moment !== 'before') return;
      isDone = true;
      world.run(OLD);
      world.clock.advanceMinutes(1);
    };
    expect(world.run(OLD, NOTHING, other)).toEqual({ sent: 0 });
    expect(world.store.data('senders/old-id')).toMatchObject({
      lastRunAt: new Date('2026-01-05T09:00:00.000Z'),
    });
  });
});

describe('EC-043 AC-2: an account that may not send', () => {
  it.each<[string, OwnAccount | undefined, (world: World) => void, JobProblem | undefined]>([
    ['no account is chosen', OLD, ({ store }) => store.remove('settings/sender'), undefined],
    ['the choice is damaged', OLD, ({ store }) => store.put('settings/sender', {}), undefined],
    ['another account is chosen', NEW, () => {}, undefined],
    ['it cannot read its own address', undefined, () => {}, 'no-own-address'],
    [
      'it cannot read its own address and nobody is chosen',
      undefined,
      ({ store }) => store.put('settings/sender', {}),
      'no-own-address',
    ],
  ])('sends nothing when %s, and changes nobody', (_name, account, prepare, problem) => {
    const world = new World();
    prepare(world);
    // The chosen account decides about these two.
    world.store.put(`${RECIPIENTS}/bea`, { ...world.person('bea'), linkCode: '' });
    world.store.remove('customers/cleo');
    const before = world.store.list(RECIPIENTS);
    for (let runs = 0; runs < 3; runs++) {
      expect(world.try(account)).toBe(problem);
      world.clock.advanceMinutes(10);
    }
    expect(world.sent).toEqual([]);
    expect(world.store.list(RECIPIENTS)).toEqual(before);
    expect(world.statuses()).toEqual(['waiting', 'waiting', 'waiting']);
    expect(world.store.data('worker/state')).toEqual({ sentAt: [] });
  });

  it('does not search who waits, so that a second account costs little', () => {
    const world = new World();
    const { reads } = world.store;
    world.run(NEW);
    // No request, nobody left behind, nobody to erase, the campaign, nobody who is "sending", no test,
    // the 3 settings and the report.
    expect(world.store.reads - reads).toBe(10);
  });
});

describe('EC-043 AC-3: choosing another account while a run is sending', () => {
  it('the old account ends before the next recipient, and the new one continues with her', () => {
    const world = new World();
    const change: Interrupt = (kind, moment) => {
      if (kind === 'gmail' && moment === 'after') world.choose(NEW);
    };
    expect(world.run(OLD, change)).toEqual({ sent: 1 });
    expect(world.statuses()).toEqual(['sent', 'waiting', 'waiting']);
    expect(world.person('bea')).toMatchObject({ attempts: 0 });
    expect(world.person('bea')).not.toHaveProperty('senderId');
    expect(world.run(OLD)).toEqual({ sent: 0 });
    expect(world.run(NEW)).toEqual({ sent: 2 });
    expect(world.senders()).toEqual([
      ['old-id', 'ana'],
      ['new-id', 'bea'],
      ['new-id', 'cleo'],
    ]);
    world.expectFinished('changed after Ana');
  });

  it('ends the whole run, also for the other campaigns, after one check', () => {
    const world = new World();
    world.store.put('campaigns/two', world.store.data('campaigns/one')!);
    for (const name of NAMES)
      world.store.put(`campaigns/two/recipients/${name}`, world.person(name));
    let checks = 0;
    const watch: WatchSteps = ({ kind, paths }, moment) => {
      if (kind !== 'read' || moment !== 'before' || !paths[0]!.startsWith('customers/')) return;
      checks += 1;
      world.choose(NEW);
    };
    expect(world.run(OLD, NOTHING, watch)).toEqual({ sent: 0 });
    expect(checks).toBe(1);
  });

  it('a choice that is taken back during the run changes nothing', () => {
    const world = new World();
    const change: Interrupt = (kind, moment) => {
      if (kind === 'gmail') world.choose(moment === 'before' ? NEW : OLD);
    };
    expect(world.run(OLD, change)).toEqual({ sent: 3 });
    world.expectFinished('taken back');
  });

  it.each(['after the old run', 'at the same moment'])(
    'sends each email once when the choice changes at any place and the new account runs %s',
    (when) => {
      const shares = new Set<number>();
      for (const place of PLACES) {
        const world = new World();
        let before = 0;
        const change = () => {
          before = world.sent.length;
          world.choose(NEW);
          if (when === 'at the same moment') world.run(NEW);
        };
        world.run(OLD, actAt(place, change));
        // Only the email whose check came before the change can still leave.
        const fromOld = world.sent.filter(({ from }) => from === OLD.id).length;
        expect(fromOld - before, `place ${place}`).toBeLessThanOrEqual(1);
        expect(world.run(OLD), `place ${place}`).toEqual({ sent: 0 });
        world.run(NEW);
        // Nothing crashed, so everybody certainly got her email.
        expect(world.statuses(), `place ${place}`).toEqual(['sent', 'sent', 'sent']);
        world.expectFinished(`place ${place}`);
        shares.add(fromOld);
      }
      expect([...shares].sort()).toEqual([0, 1, 2, 3]);
    },
  );

  it.each(PARTS)(
    'sends each email once when the choice changes twice, anywhere (part %i)',
    (part) => {
      for (const place of placesIn(part)) {
        for (const second of PLACES) {
          const world = new World();
          const back = actAt(second, () => {
            world.choose(OLD);
            world.run(OLD);
          });
          const change = actAt(place, () => {
            world.choose(NEW);
            world.run(NEW, back);
          });
          world.run(OLD, change);
          for (const account of [OLD, NEW]) world.run(account);
          expect(world.statuses(), `places ${place}, ${second}`).toEqual(['sent', 'sent', 'sent']);
          world.expectFinished(`places ${place}, ${second}`);
        }
      }
    },
  );

  it('a save that was refused is not repeated after the change', () => {
    const world = new World();
    let isDone = false;
    // The new account takes a place for somebody else, so only `worker/state` has changed.
    const change: WatchSteps = ({ changes }, moment) => {
      if (isDone || moment !== 'before' || changes[0]?.data['status'] !== 'sending') return;
      isDone = true;
      world.choose(NEW);
      world.store.put('worker/state', { sentAt: [world.clock.now()] });
    };
    expect(world.run(OLD, NOTHING, change)).toEqual({ sent: 0 });
    expect(isDone).toBe(true);
    expect(world.statuses()).toEqual(['waiting', 'waiting', 'waiting']);
    expect(world.run(NEW)).toEqual({ sent: 3 });
  });

  it('a second try after a temporary problem comes from the new account, and is saved so', () => {
    const world = new World(['ana']);
    world.problems['ana'] = [new TemporarySendError()];
    world.run(OLD);
    expect(world.person('ana')).toMatchObject({ status: 'waiting', attempts: 1 });
    world.choose(NEW);
    world.run(NEW);
    expect(world.person('ana')).toMatchObject({ status: 'sent', attempts: 2, senderId: 'new-id' });
  });
});

describe('EC-043 AC-4: the daily limit after choosing another account', () => {
  it('the new account waits until 24 hours after the first of 100 emails', () => {
    const names = Array.from({ length: 105 }, (_, index) => `c${1000 + index}`);
    const world = new World(names, 100);
    const second: Interrupt = (kind, moment) => {
      if (kind === 'gmail' && moment === 'before') world.clock.advanceMinutes(1 / 60);
    };
    expect(world.run(OLD, second)).toEqual({ sent: 100 });
    world.choose(NEW);
    const first = world.sent[0]!.at;
    const goTo = (time: number) => {
      world.clock.advanceMinutes((time - world.clock.now().getTime()) / MINUTE);
    };
    expect(world.run(NEW)).toEqual({ sent: 0 });
    goTo(first + DAY / 2);
    expect(world.run(NEW)).toEqual({ sent: 0 });
    goTo(first + DAY - 1);
    expect(world.run(NEW)).toEqual({ sent: 0 });
    goTo(first + DAY);
    expect(world.run(NEW)).toEqual({ sent: 1 });
    expect(world.sent.at(-1)).toMatchObject({ from: 'new-id' });
    world.expectNobodyTwice('100 emails');
  });

  it('is never exceeded when the choice changes at any place', () => {
    const names = [...NAMES, 'dora', 'emma'];
    for (const place of placesOf(new World(names, 2))) {
      const world = new World(names, 2);
      const change = actAt(place, () => {
        world.choose(NEW);
        world.run(NEW);
      });
      world.run(OLD, change);
      for (const account of [OLD, NEW]) world.run(account);
      expect(world.sent, `place ${place}`).toHaveLength(2);
      world.clock.advanceMinutes(24 * 60 - 1);
      expect(world.run(NEW), `place ${place}`).toEqual({ sent: 0 });
      // The last email of a run counts up to 6 minutes longer.
      world.clock.advanceMinutes(7);
      expect(world.run(NEW), `place ${place}`).toEqual({ sent: 2 });
      world.expectNobodyTwice(`place ${place}`);
    }
  });

  it('sends only as many as Gmail has left for the new account', () => {
    const world = new World(NAMES, 100);
    world.gmailLimits[NEW.id] = 1;
    world.choose(NEW);
    expect(world.run(NEW)).toEqual({ sent: 1 });
    expect(world.run(NEW)).toEqual({ sent: 0 });
    expect(world.store.data('senders/new-id')).toMatchObject({ emailsLeft: 0 });
    expect(world.statuses()).toEqual(['sent', 'waiting', 'waiting']);
  });
});

describe('EC-043 AC-5: two copies at the same moment, with 1 email left under the limit', () => {
  it.each([
    ['of the same account', OLD],
    ['of two accounts, of which the second is chosen just then', NEW],
  ])('send exactly 1 email %s', (_name, other) => {
    const senders = new Set<unknown>();
    for (const place of placesOf(new World(NAMES, 1))) {
      const world = new World(NAMES, 1);
      const results: { sent: number }[] = [];
      const second = () => {
        world.choose(other);
        results.push(world.run(other));
      };
      results.push(world.run(OLD, actAt(place, second)));
      expect(world.sent, `place ${place}`).toHaveLength(1);
      expect(results[0]!.sent + results[1]!.sent, `place ${place}`).toBe(1);
      expect(world.statuses().sort(), `place ${place}`).toEqual(['sent', 'waiting', 'waiting']);
      expect(world.store.data('worker/state')!['sentAt'], `place ${place}`).toHaveLength(1);
      // Which of the two runs it was.
      senders.add(results[0]!.sent);
    }
    expect(senders).toEqual(new Set([0, 1]));
  });

  it('send exactly 1 email when Gmail refuses the first one of the old account', () => {
    for (const place of PLACES) {
      const world = new World(NAMES, 1);
      world.problems['ana'] = [new DailyLimitError()];
      const second = () => {
        world.choose(NEW);
        world.run(NEW);
      };
      world.run(OLD, actAt(place, second));
      world.choose(NEW);
      // The refused email used no place for long.
      for (let runs = 0; runs < 2; runs++) world.run(NEW);
      expect(world.sent, `place ${place}`).toHaveLength(1);
    }
  });
});

describe('EC-043 AC-6: requests to unsubscribe', () => {
  const AT = new Date('2026-01-05T08:00:00.000Z');
  const request = ({ store }: World) =>
    store.put('unsubscribes/codebea', { at: AT, applied: false });
  const expectApplied = ({ store }: World, when = '') => {
    const entry = { unsubscribedAt: AT, unsubscribedVia: 'link' };
    expect(store.data('suppressions/bea'), when).toEqual(entry);
    expect(store.data('unsubscribes/codebea'), when).toEqual({ at: AT, applied: true });
    expect(store.list('suppressions'), when).toHaveLength(1);
  };

  it.each([
    ['is not chosen', NEW, undefined],
    ['cannot read its own address', undefined, 'no-own-address'],
  ])('are applied by a copy that %s, and a second copy changes nothing', (_name, account, end) => {
    const world = new World();
    request(world);
    expect(world.try(account)).toBe(end);
    expectApplied(world);
    expect(world.sent).toEqual([]);
    const saved = world.store.read(['suppressions/bea', 'unsubscribes/codebea']);
    world.clock.advanceMinutes(1);
    expect(world.run(OLD)).toEqual({ sent: 2 });
    // Not even the time of the last change.
    expect(world.store.read(['suppressions/bea', 'unsubscribes/codebea'])).toEqual(saved);
    expect(world.statuses()).toEqual(['sent', 'skipped', 'sent']);
  });

  it('are applied once when the second copy works at any place of the first one', () => {
    const setUp = () => {
      const world = new World();
      request(world);
      return world;
    };
    let places = 0;
    setUp().run(NEW, () => (places += 1));
    expect(places).toBeGreaterThan(10);
    for (let place = 0; place < places; place++) {
      const world = setUp();
      const second = () => {
        world.clock.advanceMinutes(1);
        world.run(OLD);
      };
      world.run(NEW, actAt(place, second));
      expectApplied(world, `place ${place}`);
      expect(world.senders(), `place ${place}`).toEqual([
        ['old-id', 'ana'],
        ['old-id', 'cleo'],
      ]);
    }
  });
});

describe('EC-043 AC-7: a crash of the old account', () => {
  it('leaves an email that the new account never sends, and makes "uncertain" after 10 minutes', () => {
    const world = new World();
    let isDead = false;
    const crash: Interrupt = (kind, moment) => {
      if (kind === 'gmail' && moment === 'after') isDead = true;
      if (isDead) throw DEAD;
    };
    expect(world.try(OLD, crash)).toBe('dead');
    expect(world.statuses()).toEqual(['sending', 'waiting', 'waiting']);
    world.choose(NEW);
    world.clock.advanceMinutes(10);
    expect(world.run(NEW)).toEqual({ sent: 2 });
    expect(world.statuses()).toEqual(['sending', 'sent', 'sent']);
    world.clock.advanceMinutes(MILLISECOND);
    expect(world.run(NEW)).toEqual({ sent: 0 });
    expect(world.person('ana')).toMatchObject({
      status: 'uncertain',
      reason: 'run-stopped',
      // It still names the account that may have sent it.
      senderId: 'old-id',
    });
    expect(world.senders().filter(([, name]) => name === 'ana')).toEqual([['old-id', 'ana']]);
    world.expectFinished('crash after Gmail');
  });

  it('causes no second email when it happens at any place', () => {
    const results = new Set<unknown>();
    for (const place of PLACES) {
      const world = new World();
      world.try(OLD, stopAt(place));
      const left = NAMES.filter((name) => world.person(name)['status'] === 'sending');
      world.choose(NEW);
      world.clock.advanceMinutes(11);
      world.run(NEW);
      for (const name of left) {
        expect(world.person(name)['status'], `place ${place}`).toBe('uncertain');
        expect(world.senders(), `place ${place}`).not.toContainEqual(['new-id', name]);
      }
      expect(world.run(OLD), `place ${place}`).toEqual({ sent: 0 });
      world.expectFinished(`place ${place}`);
      for (const status of world.statuses()) results.add(status);
    }
    expect(results).toEqual(new Set(['sent', 'uncertain']));
  });

  it.each(PARTS)('causes no second email when both copies stop, anywhere (part %i)', (part) => {
    for (const place of placesIn(part)) {
      for (const other of PLACES) {
        const world = new World();
        const second = actAt(place, () => {
          world.choose(NEW);
          world.try(NEW, stopAt(other));
        });
        world.try(OLD, second);
        world.clock.advanceMinutes(11);
        world.run(NEW);
        expect(world.run(OLD), `places ${place}, ${other}`).toEqual({ sent: 0 });
        world.expectFinished(`places ${place}, ${other}`);
      }
    }
  });

  it('causes no second email when one answer is lost at any place', () => {
    for (const place of PLACES) {
      const world = new World();
      const lose = actAt(place, (kind) => {
        world.choose(NEW);
        if (kind === 'gmail') throw new Error('Nobody knows');
        throw new JobError(kind === 'save' ? 'maybe-saved' : 'no-answer');
      });
      world.try(OLD, lose);
      world.run(NEW);
      world.clock.advanceMinutes(11);
      world.run(NEW);
      expect(world.run(OLD), `place ${place}`).toEqual({ sent: 0 });
      world.expectFinished(`place ${place}`);
    }
  });
});
