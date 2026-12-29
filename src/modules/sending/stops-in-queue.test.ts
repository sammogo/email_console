/** EC-032: campaigns that the owner pauses, resumes or cancels, also between any two steps of a run. */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  FakeJobDatabase,
  type DatabaseStep,
  type WatchSteps,
} from '../../adapters/fakes/fake-job-database.ts';
import { newCounts, type CampaignCounts } from '../campaigns/counts.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { DailyLimitError, TemporarySendError, type EmailMessage } from './email-sender.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import { sendQueue } from './send-queue.ts';

const SHOP = { id: 'shop-id', email: 'shop@example.com' };
const DAY = 24 * 60;
const NAMES = ['ana', 'bea', 'cleo'];
const NOTHING: WatchSteps = () => {};
const DEAD = new Error('The program is gone.');

class World {
  readonly clock = new FakeClock();
  readonly store = new FakeJobDatabase(this.clock);
  readonly sent: string[] = [];
  /** What Gmail answers for a name, one entry for each try. After these, it accepts the email. */
  readonly problems: Record<string, Error[]> = {};

  constructor(dailyLimit = 400) {
    this.store.put('settings/sending', { dailyLimit });
    this.store.put('settings/sender', { senderId: SHOP.id });
    this.store.put('worker/state', { sentAt: [] });
  }

  /** `sent` of them already have their email. */
  add(id: string, names: string[], sent = 0): this {
    this.store.put(`campaigns/${id}`, {
      status: 'running',
      confirmedAt: this.clock.now(),
      template: { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'We have news.' },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      counts: { ...newCounts(names.length), sent },
      pictureCount: 0,
    });
    names.forEach((name, index) => {
      const person = { email: `${name}@example.com`, firstName: name, lastName: '' };
      const linkCode = `code${name}`;
      const status = index < sent ? 'sent' : 'waiting';
      this.store.put(this.pathOf(name, id), { ...person, linkCode, status, attempts: 0 });
      this.store.put(`customers/${name}`, { ...person, linkCode });
    });
    return this;
  }

  pathOf = (name: string, id = 'one') => `campaigns/${id}/recipients/${name}`;
  person = (name: string, id = 'one') => this.store.data(this.pathOf(name, id))!;
  statuses = (id = 'one') => this.store.list(`campaigns/${id}/recipients`).map((one) => one.status);
  status = (id = 'one') => this.store.data(`campaigns/${id}`)!['status'];
  counts = (id = 'one') => this.store.data(`campaigns/${id}`)!['counts'] as CampaignCounts;
  places = () => (this.store.data('worker/state')!['sentAt'] as Date[]).length;
  started = () =>
    ((this.store.data('worker/state')!['started'] ?? []) as { path: string }[]).map(
      ({ path }) => path,
    );
  reportedQueue = () =>
    (this.store.data('senders/shop-id')!['limitReached'] as { queue: unknown } | undefined)?.queue;

  /** What the panel does, as far as the rules allow it. Returns whether it changed something. */
  set(status: 'running' | 'paused' | 'cancelled', id = 'one'): boolean {
    const now = this.status(id);
    const isAllowed =
      (status === 'running' && now === 'paused') ||
      (status === 'paused' && now === 'running') ||
      (status === 'cancelled' && (now === 'running' || now === 'paused'));
    if (isAllowed)
      this.store.put(`campaigns/${id}`, { ...this.store.data(`campaigns/${id}`), status });
    return isAllowed;
  }

  run(
    watch = NOTHING,
    gmail: (message: EmailMessage, send: () => void) => void = (_, send) => send(),
  ) {
    return sendQueue({
      database: this.store.connect(watch),
      gmail: {
        emailsLeft: () => 1000,
        send: (message) =>
          gmail(message, () => {
            const name = message.to.split('@')[0]!;
            const problem = this.problems[name]?.shift();
            if (problem) throw problem;
            this.sent.push(name);
          }),
      },
      clock: this.clock,
      siteAddress: 'https://shop.example.com',
      account: SHOP,
    });
  }

  /** Fails when the counts or the status do not match the recipients. */
  expectConsistent(when: string, id = 'one'): void {
    const statuses = this.statuses(id);
    const count = (status: string) => statuses.filter((one) => one === status).length;
    expect(this.counts(id), when).toEqual({
      total: statuses.length,
      sent: count('sent'),
      failed: count('failed'),
      uncertain: count('uncertain'),
      skipped: count('skipped'),
    });
    const isOpen = count('waiting') + count('sending') > 0;
    if (this.status(id) !== 'cancelled') expect(this.status(id) === 'finished', when).toBe(!isOpen);
  }
}

const isStart = ({ changes }: DatabaseStep) => changes[0]?.data['status'] === 'sending';
/** The last question before an email. */
const isLastRead = ({ kind, paths }: DatabaseStep) =>
  kind === 'read' && paths.length === 1 && paths[0] === 'campaigns/one';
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
const problemOf = (work: () => unknown): JobProblem | 'dead' | undefined => {
  try {
    work();
    return undefined;
  } catch (error) {
    if (error === DEAD) return 'dead';
    if (!(error instanceof JobError)) throw error;
    return error.problem;
  }
};

describe('EC-032: pausing, resuming and cancelling', () => {
  it.each(['paused', 'cancelled'] as const)(
    'AC-1: starts no other email after the one during which it is %s',
    (status) => {
      const world = new World().add('one', NAMES);
      const result = world.run(NOTHING, (_message, send) => {
        world.set(status);
        send();
      });
      expect(result).toEqual({ sent: 1 });
      expect(world.sent).toEqual(['ana']);
      expect(world.statuses()).toEqual(['sent', 'waiting', 'waiting']);
      expect(world.status()).toBe(status);
      expect(world.places()).toBe(1);
      world.expectConsistent(status);
    },
  );

  it('AC-2: sends only to the other 6 after 4 of 10 and a pause', () => {
    const names = Array.from({ length: 10 }, (_, index) => `c${index}`);
    const world = new World().add('one', names, 4);
    world.set('paused');
    expect(world.run()).toEqual({ sent: 0 });
    world.set('running');
    expect(world.run()).toEqual({ sent: 6 });
    expect(world.sent).toEqual(names.slice(4));
    expect(world.status()).toBe('finished');
    expect(world.run()).toEqual({ sent: 0 });
  });

  it('AC-3: sends nothing of a cancelled campaign on the following days', () => {
    const world = new World().add('one', NAMES, 1);
    world.set('cancelled');
    const before = world.store.list('campaigns/one/recipients');
    for (let day = 0; day < 4; day++) {
      expect(world.run()).toEqual({ sent: 0 });
      world.clock.advanceMinutes(DAY);
    }
    expect(world.store.list('campaigns/one/recipients')).toEqual(before);
    expect([world.status(), world.places()]).toEqual(['cancelled', 0]);
  });

  it.each(['paused', 'cancelled'] as const)(
    'AC-7: continues only the running one when the other is %s',
    (status) => {
      const world = new World().add('one', ['ana', 'bea']).add('two', ['cleo', 'dora']);
      world.set(status);
      expect(world.run()).toEqual({ sent: 2 });
      expect(world.sent).toEqual(['cleo', 'dora']);
      expect([world.status('one'), world.status('two')]).toEqual([status, 'finished']);
    },
  );

  it('AC-7: goes on with the other campaign when the first one is paused during the run', () => {
    const world = new World().add('one', NAMES).add('two', ['dora']);
    let checks = 0;
    const watch: WatchSteps = ({ paths }, moment) => {
      if (moment === 'before' && paths[0]!.startsWith('customers/')) checks += 1;
    };
    world.run(watch, (_message, send) => {
      world.set('paused');
      send();
    });
    expect(world.sent).toEqual(['ana', 'dora']);
    // Saving Ana's result already showed the pause, so nobody else of the first one was checked.
    expect(checks).toBe(2);
  });

  it('checks only one recipient of a campaign that was paused before its turn', () => {
    const world = new World().add('one', ['dora']).add('two', NAMES);
    let checks = 0;
    const watch: WatchSteps = ({ paths }, moment) => {
      if (moment === 'before' && paths[0]!.startsWith('customers/')) checks += 1;
    };
    world.run(watch, (_message, send) => {
      world.set('paused', 'two');
      send();
    });
    expect(world.sent).toEqual(['dora']);
    expect(checks).toBe(2);
    expect(world.statuses('two')).toEqual(['waiting', 'waiting', 'waiting']);
  });

  it('shows "finished" when the last email is sent while she presses "Pause"', () => {
    const world = new World().add('one', ['ana']);
    world.run(NOTHING, (_message, send) => {
      send();
      world.set('paused');
    });
    expect([world.status(), world.statuses()]).toEqual(['finished', ['sent']]);
  });

  it('stays cancelled when the last email is sent meanwhile', () => {
    const world = new World().add('one', ['ana']);
    world.run(NOTHING, (_message, send) => {
      send();
      world.set('cancelled');
    });
    expect([world.status(), world.statuses()]).toEqual(['cancelled', ['sent']]);
  });

  it('stays paused when the only one left must be tried again', () => {
    const world = new World().add('one', ['ana']);
    world.problems['ana'] = [new TemporarySendError()];
    world.run(NOTHING, (_message, send) => {
      world.set('paused');
      send();
    });
    expect(world.status()).toBe('paused');
    expect(world.person('ana')).toMatchObject({ status: 'waiting', attempts: 1 });
    world.set('running');
    expect(world.run()).toEqual({ sent: 1 });
  });

  it('gives back the place and the attempt when it is paused after "sending" was saved', () => {
    const world = new World(1).add('one', NAMES);
    expect(world.run(once(isStart, 'after', () => world.set('paused')))).toEqual({ sent: 0 });
    expect(world.person('ana')).toMatchObject({ status: 'waiting', attempts: 0 });
    expect([world.places(), world.started()]).toEqual([0, []]);
    world.set('running');
    // The limit is 1, so a lost place would show here.
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.sent).toEqual(['ana']);
  });

  it.each<[JobProblem, string[]]>([
    ['no-answer', []],
    // This concerns only one campaign.
    ['refused-request', ['dora']],
  ])('sends nothing when it cannot ask again (%s), and undoes the start', (problem, sent) => {
    const world = new World().add('one', NAMES).add('two', ['dora']);
    const fail = once(isLastRead, 'before', () => {
      throw new JobError(problem);
    });
    expect(problemOf(() => world.run(fail))).toBe(problem);
    expect(world.sent).toEqual(sent);
    expect(world.person('ana')).toMatchObject({ status: 'waiting', attempts: 0 });
    expect(world.places()).toBe(sent.length);
    expect(world.run()).toEqual({ sent: 4 - sent.length });
  });

  it('is too late when the last question takes a minute', () => {
    const world = new World().add('one', ['ana']);
    const wait = once(isLastRead, 'after', () => world.clock.advanceMinutes(1));
    expect(world.run(wait)).toEqual({ sent: 0 });
    expect([world.statuses(), world.places()]).toEqual([['waiting'], 0]);
  });

  it('names only campaigns that continue when the limit is reached', () => {
    const world = new World(1).add('one', NAMES).add('two', ['dora']);
    world.run(NOTHING, (_message, send) => {
      world.set('paused');
      send();
    });
    expect(world.reportedQueue()).toEqual([{ campaignId: 'two', emails: 1 }]);
  });
});

describe('EC-032: a recipient whom a crash left behind', () => {
  /** The program stops while Gmail gets the first email. */
  const crash = (world: World) => {
    let isDead = false;
    const die = () => {
      if (isDead) throw DEAD;
    };
    const work = () =>
      world.run(die, () => {
        isDead = true;
        die();
      });
    expect(problemOf(work)).toBe('dead');
  };

  it.each(['paused', 'cancelled'] as const)(
    'becomes "uncertain" in a campaign that was %s after it',
    (status) => {
      const world = new World().add('one', NAMES);
      crash(world);
      world.set(status);
      expect(world.started()).toEqual([world.pathOf('ana')]);
      world.clock.advanceMinutes(10);
      world.run();
      expect(world.statuses()).toEqual(['sending', 'waiting', 'waiting']);
      world.clock.advanceMinutes(1);
      world.run();
      expect(world.person('ana')).toMatchObject({ status: 'uncertain', reason: 'run-stopped' });
      expect([world.status(), world.sent]).toEqual([status, []]);
      world.expectConsistent(status);
    },
  );

  it.each([
    ['paused', 'finished'],
    ['cancelled', 'cancelled'],
  ] as const)('as the last one of a %s campaign, ends it as "%s"', (status, end) => {
    const world = new World().add('one', ['ana']);
    crash(world);
    world.set(status);
    world.clock.advanceMinutes(11);
    world.run();
    expect([world.statuses(), world.status()]).toEqual([['uncertain'], end]);
  });

  it('is still known after another campaign sent emails', () => {
    const world = new World().add('one', NAMES).add('two', ['dora', 'emma']);
    crash(world);
    world.set('cancelled');
    expect(world.run()).toEqual({ sent: 2 });
    expect(world.started()).toEqual([world.pathOf('ana'), world.pathOf('emma', 'two')]);
    world.clock.advanceMinutes(11);
    world.run();
    expect(world.person('ana').status).toBe('uncertain');
    // The next email removes both from the list.
    world.add('three', ['fay']).run();
    expect(world.started()).toEqual([world.pathOf('fay', 'three')]);
  });

  it('does not stop the others when her campaign is gone or cannot be read', () => {
    const world = new World().add('one', NAMES).add('two', ['dora']);
    crash(world);
    world.store.remove('campaigns/one');
    world.clock.advanceMinutes(11);
    expect(problemOf(() => world.run())).toBe('damaged-campaign');
    expect(world.sent).toEqual(['dora']);
  });

  it('is forgotten when she does not exist any more', () => {
    const world = new World().add('one', NAMES).add('two', ['dora']);
    crash(world);
    world.set('cancelled');
    world.store.remove(world.pathOf('ana'));
    expect(world.run()).toEqual({ sent: 1 });
    expect(world.started()).toEqual([world.pathOf('dora', 'two')]);
  });

  it('sends to nobody when it is not known whom to close, and the database does not answer', () => {
    const world = new World().add('one', NAMES);
    const fail = once(
      ({ paths }) => paths[0] === 'worker/state',
      'before',
      () => {
        throw new JobError('no-answer');
      },
    );
    expect(problemOf(() => world.run(fail))).toBe('no-answer');
    expect(world.sent).toEqual([]);
  });

  it('goes on when Firestore refuses to say whom to close', () => {
    const world = new World().add('one', ['ana']);
    const refuse = once(
      ({ paths }) => paths[0] === 'worker/state',
      'before',
      () => {
        throw new JobError('refused-request');
      },
    );
    expect(problemOf(() => world.run(refuse))).toBe('refused-request');
    expect(world.sent).toEqual(['ana']);
  });
});

describe('EC-032: a change between any two steps', () => {
  /** One result of each kind. */
  const setUp = () => {
    const world = new World().add('one', [...NAMES, 'dora']);
    world.problems['bea'] = [new TemporarySendError()];
    world.problems['dora'] = [new DailyLimitError()];
    return world;
  };
  type Act = (step: DatabaseStep | 'gmail', moment: 'before' | 'after') => void;
  const runWith = (world: World, act: Act) =>
    problemOf(() =>
      world.run(act, (_message, send) => {
        act('gmail', 'before');
        send();
        act('gmail', 'after');
      }),
    );
  const PLACES = (() => {
    let count = 0;
    runWith(setUp(), () => (count += 1));
    return Array.from({ length: count }, (_, place) => place);
  })();
  const actAt = (place: number, act: Act): Act => {
    let count = 0;
    return (step, moment) => {
      if (count++ === place) act(step, moment);
    };
  };
  /** Everybody got exactly one email, and each email has one place in the daily limit. */
  const expectAllSent = (world: World, when: string) => {
    for (let runs = 0; runs < 3; runs++) world.run();
    expect([...world.sent].sort(), when).toEqual([...NAMES, 'dora']);
    expect([world.status(), world.statuses()], when).toEqual(['finished', Array(4).fill('sent')]);
    // Bea needed two.
    expect(world.places(), when).toBe(5);
    world.expectConsistent(when);
  };

  it('has enough places to be a useful test', () => {
    expect(PLACES.length).toBeGreaterThan(50);
    const world = setUp();
    runWith(world, () => {});
    expectAllSent(world, 'alone');
  });

  it.each(['paused', 'cancelled'] as const)(
    'AC-1: no email starts after it is %s, except the one being sent',
    (status) => {
      let during = 0;
      for (const place of PLACES) {
        const world = setUp();
        const when = `${status} at ${place}`;
        /** Emails that were accepted after the change. */
        let before: number | undefined;
        let isBeingSent = false;
        const change: Act = (step, moment) => {
          if (!world.set(status)) return;
          before = world.sent.length;
          isBeingSent =
            moment === 'after' ? step !== 'gmail' && isLastRead(step) : step === 'gmail';
        };
        expect(runWith(world, actAt(place, change)), when).toBeUndefined();
        world.expectConsistent(when);
        if (before === undefined) continue;
        const after = world.sent.length - before;
        expect(after, when).toBeLessThanOrEqual(isBeingSent ? 1 : 0);
        during += after;
        const { length } = world.sent;
        world.run();
        expect(world.sent, when).toHaveLength(length);
        // The state names nobody who still waits for a result.
        expect(world.statuses(), when).not.toContain('sending');
        if (status === 'cancelled') continue;
        world.set('running');
        expectAllSent(world, when);
      }
      // It really happened during an email.
      expect(during).toBeGreaterThan(2);
    },
  );

  it('sends everything once when it is paused at one step and resumed at any later one', () => {
    for (const place of PLACES) {
      for (let gap = 1; gap < 12; gap++) {
        const world = setUp();
        const pause = actAt(place, () => world.set('paused'));
        const resume = actAt(place + gap, () => world.set('running'));
        runWith(world, (step, moment) => {
          pause(step, moment);
          resume(step, moment);
        });
        world.set('running');
        expectAllSent(world, `paused at ${place}, resumed ${gap} later`);
      }
    }
  });

  it.each(['paused', 'cancelled'] as const)(
    'closes everybody after a crash at any step, when it was then %s',
    (status) => {
      const seen = new Set<unknown>();
      for (const place of PLACES) {
        const world = setUp();
        const when = `crash at ${place}`;
        let count = 0;
        runWith(world, () => {
          if (count++ >= place) throw DEAD;
        });
        world.set(status);
        const sent = [...world.sent];
        world.clock.advanceMinutes(11);
        world.run();
        for (const one of world.statuses()) seen.add(one);
        expect(world.statuses(), when).not.toContain('sending');
        expect(world.sent, when).toEqual(sent);
        world.expectConsistent(when);
        if (status === 'cancelled') continue;
        world.set('running');
        for (let runs = 0; runs < 4; runs++) world.run();
        expect(new Set(world.sent).size, when).toBe(world.sent.length);
        expect(world.status(), when).toBe('finished');
      }
      expect(seen).toContain('uncertain');
    },
  );
});
