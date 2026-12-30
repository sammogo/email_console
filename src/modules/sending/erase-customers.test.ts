/** EC-045: erasing alone. erase-in-queue.test.ts has the whole runs, with sending. */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  FakeJobDatabase,
  type DatabaseStep,
  type WatchSteps,
} from '../../adapters/fakes/fake-job-database.ts';
import { newCounts, remaining, type CampaignCounts } from '../campaigns/counts.ts';
import { eraseCustomers } from './erase-customers.ts';
import { JobError, type JobProblem } from './job-problem.ts';

const NOTHING: WatchSteps = () => {};
const OPEN = ['waiting', 'sending'];
const NOBODY = { customerId: '', firstName: '', lastName: '' };

class World {
  readonly clock = new FakeClock();
  readonly store = new FakeJobDatabase(this.clock);

  /** A campaign with these recipients and their statuses. Everybody has the code of her name. */
  add(id: string, status: string, people: Record<string, string>): this {
    const statuses = Object.values(people);
    const count = (one: string) => statuses.filter((other) => other === one).length;
    const [sent, failed] = [count('sent'), count('failed')];
    const results = { sent, failed, uncertain: count('uncertain'), skipped: count('skipped') };
    this.store.put(`campaigns/${id}`, {
      status,
      counts: { ...newCounts(statuses.length), ...results },
      audience: { customerIds: Object.keys(people) },
    });
    for (const [name, one] of Object.entries(people)) this.put(id, name, { status: one });
    return this;
  }
  put(id: string, name: string, change: object = {}): void {
    const person = { email: `${name}@example.com`, firstName: name, lastName: 'Example' };
    const entry = { ...person, linkCode: `code${name}`, status: 'waiting', attempts: 0 };
    this.store.put(this.pathOf(id, name), { ...entry, ...change });
  }
  addTest(id: string, customerId: string, status: string): this {
    const names = { firstName: customerId, lastName: 'Example' };
    this.store.put(`testEmails/${id}`, { customerId, ...names, status });
    return this;
  }
  /** What the panel does. `ids` are all addresses that she ever had. */
  delete(name: string, ids: unknown = [name]): this {
    this.store.put(`unsubscribeLinks/code${name}`, { customerIds: ids });
    const requestedAt = this.clock.now();
    this.store.put(`erasures/code${name}`, { customerId: name, requestedAt, done: false });
    return this;
  }
  /** The same, long enough ago that no draft can still get her. */
  deleted(name: string, ids?: unknown): this {
    this.delete(name, ids).clock.advanceMinutes(5);
    return this;
  }

  run = (watch: WatchSteps = NOTHING) => eraseCustomers(this.store.connect(watch), this.clock);
  problem = (watch?: WatchSteps): JobProblem | undefined => {
    try {
      this.run(watch);
      return undefined;
    } catch (error) {
      if (!(error instanceof JobError)) throw error;
      return error.problem;
    }
  };

  pathOf = (id: string, name: string) => `campaigns/${id}/recipients/${name}`;
  person = (id: string, name: string) => this.store.data(this.pathOf(id, name));
  campaign = (id: string) =>
    this.store.data(`campaigns/${id}`) as { status: string; counts: CampaignCounts };
  test = (id: string) => this.store.data(`testEmails/${id}`);
  request = (name: string) => this.store.data(`erasures/code${name}`)!;
  isDone = (name: string) => this.request(name)['done'];
}

/** She has no name or address any more, and everything else is as before. */
const erased = (name: string, status: string, more: object = {}) => ({
  ...{ email: '', firstName: '', lastName: '', isErased: true },
  ...{ linkCode: `code${name}`, status, attempts: 0, ...more },
});
const DELETED = { reason: 'customer-deleted' };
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
const fail = (problem: JobProblem) => () => {
  throw new JobError(problem);
};
const isSaving =
  (path: string) =>
  ({ kind, paths }: DatabaseStep) =>
    kind === 'save' && paths.includes(path);

describe('EC-045 AC-2: somebody whose email is decided', () => {
  it.each(['sent', 'failed', 'uncertain', 'skipped'])(
    'loses only her name and address when she was %s',
    (status) => {
      const world = new World().add('one', 'finished', { ana: status, bea: 'sent' });
      world.put('one', 'ana', { status, reason: 'the reason', neutralGreeting: true });
      const before = world.campaign('one');
      world.deleted('ana').run();
      const more = { reason: 'the reason', neutralGreeting: true };
      expect(world.person('one', 'ana')).toEqual(erased('ana', status, more));
      expect(world.person('one', 'bea')).toMatchObject({ email: 'bea@example.com' });
      expect(world.campaign('one')).toEqual(before);
      expect(world.isDone('ana')).toBe(true);
    },
  );

  it('changes the campaign itself in no way, also while it is running', () => {
    const world = new World().add('one', 'running', { ana: 'sent', bea: 'waiting' });
    const [before] = world.store.read(['campaigns/one']);
    world.deleted('ana').run();
    expect(world.store.read(['campaigns/one'])).toEqual([before]);
    expect(world.person('one', 'ana')).toEqual(erased('ana', 'sent'));
  });

  it('finds her under each address that she ever had, in every campaign', () => {
    const world = new World();
    for (let index = 10; index < 35; index++) {
      world.add(`c${index}`, 'finished', { bea: 'sent' });
      world.put(`c${index}`, index % 2 ? 'old' : 'ana', { linkCode: 'codeana', status: 'sent' });
    }
    world.deleted('ana', ['old', 'ana']).run();
    for (let index = 10; index < 35; index++) {
      const entry = world.person(`c${index}`, index % 2 ? 'old' : 'ana');
      expect(entry).toEqual(erased('ana', 'sent'));
    }
    expect(world.request('ana')).toMatchObject({ done: true, isListed: true, left: [] });
  });

  it('costs one read for each empty search, and nothing after it is done', () => {
    const world = new World().add('one', 'finished', { ana: 'sent' }).deleted('ana');
    world.store.reads = 0;
    world.run();
    // The request, her link, no test, the campaign and her entry.
    expect([world.store.reads, world.store.writes]).toEqual([5, 2]);
    world.run();
    expect([world.store.reads, world.store.writes]).toEqual([6, 2]);
  });

  it('keeps the link and the do-not-send entry, so that an old email can still unsubscribe', () => {
    const world = new World().add('one', 'finished', { ana: 'sent' }).deleted('ana');
    world.store.put('suppressions/ana', { bouncedAt: world.clock.now() });
    const before = world.store.read(['suppressions/ana', 'unsubscribeLinks/codeana']);
    world.run();
    expect(world.store.read(['suppressions/ana', 'unsubscribeLinks/codeana'])).toEqual(before);
  });
});

describe('EC-045 AC-3: somebody who is waiting', () => {
  it.each(['running', 'paused'])('is skipped in a %s campaign', (status) => {
    const world = new World().add('one', status, { ana: 'waiting', bea: 'waiting', cleo: 'sent' });
    world.deleted('ana').run();
    expect(world.person('one', 'ana')).toEqual(erased('ana', 'skipped', DELETED));
    const counts = { ...newCounts(3), sent: 1, skipped: 1 };
    expect(world.campaign('one')).toMatchObject({ status, counts });
    expect(world.person('one', 'bea')).toMatchObject({ status: 'waiting', firstName: 'bea' });
    expect(world.isDone('ana')).toBe(true);
  });

  it.each(['running', 'paused'])('finishes a %s campaign when she was the last one', (status) => {
    const world = new World().add('one', status, { ana: 'waiting', bea: 'sent' });
    world.deleted('ana').run();
    const counts = { ...newCounts(2), sent: 1, skipped: 1 };
    // EC-033: erasing her was the last result, so the campaign finished now.
    const finishedAt = world.clock.now();
    expect(world.campaign('one')).toMatchObject({ status: 'finished', counts, finishedAt });
    world.clock.advanceMinutes(10);
    world.run();
    expect(world.campaign('one')).toMatchObject({ finishedAt });
  });

  it('EC-033: saves no finish date in a cancelled campaign, or while somebody is waiting', () => {
    const world = new World()
      .add('one', 'cancelled', { ana: 'waiting', bea: 'sent' })
      .add('two', 'running', { ana: 'waiting', bea: 'waiting' })
      .add('three', 'running', { ana: 'waiting' });
    const cancel = () =>
      world.store.put('campaigns/three', { ...world.campaign('three'), status: 'cancelled' });
    world.deleted('ana').run(once(isSaving('campaigns/three'), 'before', cancel));
    world.run();
    for (const [id, status] of [
      ['one', 'cancelled'],
      ['two', 'running'],
      ['three', 'cancelled'],
    ] as const) {
      expect(world.person(id, 'ana')).toMatchObject({ isErased: true });
      expect(world.campaign(id).status).toBe(status);
      expect(world.campaign(id)).not.toHaveProperty('finishedAt');
    }
  });

  it('counts several customers of one campaign', () => {
    const people = { ana: 'waiting', bea: 'waiting', cleo: 'waiting' };
    const world = new World().add('one', 'running', people);
    let saves = 0;
    world.deleted('ana').deleted('bea').deleted('cleo');
    world.run(({ kind, paths }, moment) => {
      if (kind === 'save' && moment === 'before' && paths.includes('campaigns/one')) saves += 1;
    });
    const counts = { ...newCounts(3), skipped: 3 };
    expect(world.campaign('one')).toMatchObject({ status: 'finished', counts });
    // Each knew the counts of the one before.
    expect(saves).toBe(3);
  });

  it('stays as she is in a cancelled campaign, without her name', () => {
    const world = new World().add('one', 'cancelled', { ana: 'waiting', bea: 'sent' });
    const before = world.campaign('one');
    world.deleted('ana').run();
    expect(world.person('one', 'ana')).toEqual(erased('ana', 'waiting'));
    expect(world.campaign('one')).toEqual(before);
    expect(world.isDone('ana')).toBe(true);
  });

  it('is not counted when the campaign is cancelled at the same moment', () => {
    const world = new World().add('one', 'running', { ana: 'waiting', bea: 'waiting' });
    const cancel = () =>
      world.store.put('campaigns/one', { ...world.campaign('one'), status: 'cancelled' });
    world.deleted('ana').run(once(isSaving('campaigns/one'), 'before', cancel));
    const cancelled = { status: 'cancelled', counts: newCounts(2) };
    expect(world.campaign('one')).toMatchObject(cancelled);
    expect(world.request('ana')).toMatchObject({ done: false, left: ['campaigns/one'] });
    world.run();
    expect(world.campaign('one')).toMatchObject(cancelled);
    expect(world.person('one', 'ana')).toEqual(erased('ana', 'waiting'));
    expect(world.isDone('ana')).toBe(true);
  });
});

describe('EC-045 AC-4: somebody whose email is being sent', () => {
  it.each(['running', 'paused', 'cancelled'])('is not touched in a %s campaign', (status) => {
    const world = new World().add('one', status, { ana: 'sending', bea: 'waiting' });
    const before = world.store.read([world.pathOf('one', 'ana'), 'campaigns/one']);
    world.deleted('ana').run();
    // The update times are the same too, so that her result can be saved.
    expect(world.store.read([world.pathOf('one', 'ana'), 'campaigns/one'])).toEqual(before);
    expect(world.request('ana')).toMatchObject({ done: false, left: ['campaigns/one'] });
  });

  it.each(['sent', 'failed', 'uncertain'])('is erased after she is %s', (status) => {
    const world = new World().add('one', 'running', { ana: 'sending', bea: 'waiting' });
    world.add('two', 'finished', { cleo: 'sent' }).deleted('ana').run();
    world.put('one', 'ana', { status });
    world.store.reads = 0;
    world.run();
    expect(world.person('one', 'ana')).toEqual(erased('ana', status));
    expect(world.isDone('ana')).toBe(true);
    // The request, her link, this one campaign and her entry. No other campaign again.
    expect(world.store.reads).toBe(4);
  });

  it('is not touched when sending starts right before the change', () => {
    const world = new World().add('one', 'running', { ana: 'waiting' });
    const start = () => world.put('one', 'ana', { status: 'sending' });
    world.deleted('ana').run(once(isSaving(world.pathOf('one', 'ana')), 'before', start));
    expect(world.person('one', 'ana')).toMatchObject({ status: 'sending', firstName: 'ana' });
    expect(world.campaign('one').counts).toEqual(newCounts(1));
    expect(world.isDone('ana')).toBe(false);
  });

  it('writes nothing more while it waits', () => {
    const world = new World().add('one', 'running', { ana: 'sending' }).deleted('ana');
    world.run();
    const { writes } = world.store;
    world.run();
    world.run();
    expect(world.store.writes).toBe(writes);
  });
});

describe('EC-045 AC-6: the same address was added again', () => {
  it('leaves the new customer alone, also when the old request comes later', () => {
    const world = new World().add('old', 'finished', { ana: 'sent' });
    world.add('new', 'running', { ana: 'waiting' }).deleted('ana');
    world.put('new', 'ana', { linkCode: 'codenew' });
    const before = world.store.read([world.pathOf('new', 'ana'), 'campaigns/new']);
    world.run();
    expect(world.store.read([world.pathOf('new', 'ana'), 'campaigns/new'])).toEqual(before);
    expect(world.person('old', 'ana')).toEqual(erased('ana', 'sent'));
    expect(world.isDone('ana')).toBe(true);
  });
});

describe('EC-045: campaigns that are not confirmed', () => {
  it('deletes what a stopped attempt left in a draft, and changes nothing else', () => {
    const world = new World().add('one', 'draft', { ana: 'waiting', bea: 'waiting' });
    const before = world.campaign('one');
    world.deleted('ana').run();
    expect(world.person('one', 'ana')).toBeUndefined();
    expect(world.person('one', 'bea')).toBeDefined();
    expect(world.campaign('one')).toEqual(before);
    expect(world.isDone('ana')).toBe(true);
  });

  it('deletes several leftovers of one draft in one run', () => {
    const world = new World().add('one', 'draft', { ana: 'waiting', bea: 'waiting' });
    world.deleted('ana').deleted('bea').run();
    expect(world.store.list('campaigns/one/recipients')).toEqual([]);
    expect([world.isDone('ana'), world.isDone('bea')]).toEqual([true, true]);
  });

  it('deletes nobody when a new attempt started meanwhile', () => {
    const world = new World().add('one', 'draft', { ana: 'waiting' });
    const start = () =>
      world.store.put('campaigns/one', { ...world.campaign('one'), status: 'preparing' });
    world.deleted('ana').run(once(isSaving('campaigns/one'), 'before', start));
    expect(world.person('one', 'ana')).toMatchObject({ firstName: 'ana' });
    expect(world.request('ana')).toMatchObject({ done: false, left: ['campaigns/one'] });
  });

  it('waits while a campaign is prepared, and then skips her in it', () => {
    const world = new World().add('one', 'preparing', { ana: 'waiting', bea: 'waiting' });
    world.add('two', 'finished', { ana: 'sent' }).deleted('ana');
    world.run();
    expect(world.person('one', 'ana')).toMatchObject({ firstName: 'ana', status: 'waiting' });
    expect(world.person('two', 'ana')).toEqual(erased('ana', 'sent'));
    expect(world.isDone('ana')).toBe(false);
    world.add('one', 'running', { ana: 'waiting', bea: 'waiting' }).run();
    expect(world.person('one', 'ana')).toEqual(erased('ana', 'skipped', DELETED));
    expect(world.isDone('ana')).toBe(true);
  });

  it('looks for 5 minutes at each draft again, because an attempt can still start with her', () => {
    const world = new World().add('one', 'draft', { ana: 'waiting' }).delete('ana');
    world.clock.advanceMinutes(5 - 1 / 60_000);
    world.run();
    expect(world.person('one', 'ana')).toBeUndefined();
    expect(world.request('ana')).toMatchObject({ done: false, left: ['campaigns/one'] });
    world.clock.advanceMinutes(1 / 60_000);
    world.run();
    expect(world.isDone('ana')).toBe(true);
  });

  it('is done when the owner deleted the draft', () => {
    const world = new World().add('one', 'preparing', { bea: 'waiting' }).deleted('ana');
    world.run();
    expect(world.isDone('ana')).toBe(false);
    world.store.remove('campaigns/one');
    world.run();
    expect(world.isDone('ana')).toBe(true);
  });
});

describe('EC-045: test emails', () => {
  it.each(['waiting', 'sent', 'failed', 'uncertain'])(
    'erases the name in one that is %s',
    (status) => {
      const world = new World().addTest('one', 'old', status).addTest('two', 'bea', status);
      world.deleted('ana', ['old', 'ana']).run();
      expect(world.test('one')).toEqual({ ...NOBODY, status });
      expect(world.test('two')).toMatchObject({ customerId: 'bea', firstName: 'bea' });
      expect(world.isDone('ana')).toBe(true);
    },
  );

  it('does not touch one that is being sent, and looks again', () => {
    const world = new World().addTest('one', 'ana', 'sending').addTest('two', 'ana', 'sent');
    const before = world.store.read(['testEmails/one']);
    world.deleted('ana').run();
    expect(world.store.read(['testEmails/one'])).toEqual(before);
    expect(world.test('two')).toEqual({ ...NOBODY, status: 'sent' });
    expect(world.request('ana')).toMatchObject({ done: false, left: ['testEmails'] });
    world.addTest('one', 'ana', 'sent').run();
    expect(world.test('one')).toEqual({ ...NOBODY, status: 'sent' });
    expect(world.isDone('ana')).toBe(true);
  });

  it('looks again when a test starts right before the change', () => {
    const world = new World().addTest('one', 'ana', 'waiting').deleted('ana');
    const start = () => void world.addTest('one', 'ana', 'sending');
    world.run(once(isSaving('testEmails/one'), 'before', start));
    expect(world.test('one')).toMatchObject({ firstName: 'ana', status: 'sending' });
    expect(world.isDone('ana')).toBe(false);
  });

  it('erases more than one page of them', () => {
    const world = new World();
    for (let index = 10; index < 35; index++) {
      world.addTest(`t${index}`, 'ana', index === 12 ? 'sending' : 'sent');
    }
    world.deleted('ana').run();
    const named = world.store.list('testEmails').filter((one) => one['firstName'] !== '');
    expect(named).toEqual([expect.objectContaining({ status: 'sending' })]);
  });

  it('continues in the next run when there are very many', () => {
    const world = new World();
    for (let index = 100; index < 350; index++) world.addTest(`t${index}`, 'ana', 'sent');
    world.deleted('ana').run();
    const named = () =>
      world.store.list('testEmails').filter((one) => one['firstName'] !== '').length;
    expect([named(), world.isDone('ana')]).toEqual([50, false]);
    world.run();
    expect([named(), world.isDone('ana')]).toEqual([0, true]);
  });
});

describe('EC-045: many deletions and many campaigns', () => {
  const NAMES = Array.from({ length: 35 }, (_, index) => `p${index + 10}`);
  const setUp = (campaigns: number) => {
    const world = new World();
    const people = Object.fromEntries(NAMES.map((name) => [name, 'sent']));
    for (let index = 0; index < campaigns; index++) {
      world.add(`c${index + 10}`, 'finished', people);
    }
    for (const name of NAMES) world.delete(name);
    world.clock.advanceMinutes(5);
    return world;
  };
  const named = (world: World, campaigns: number) =>
    Array.from({ length: campaigns }, (_, index) =>
      world.store.list(`campaigns/c${index + 10}/recipients`),
    )
      .flat()
      .filter((one) => one['email'] !== '').length;

  it('erases all of them within the limits of each run, and continues where it stopped', () => {
    const world = setUp(25);
    let runs = 0;
    while (named(world, 25) > 0 || !NAMES.every(world.isDone)) {
      const { reads } = world.store;
      world.run();
      runs += 1;
      // A step that has begun is finished: 10 campaigns, and 10 people in each.
      expect(world.store.reads - reads).toBeLessThan(200 + 10 + 100 + 10);
      expect(runs).toBeLessThan(12);
    }
    expect(runs).toBeGreaterThan(3);
    // Everybody was looked for once in every campaign, although the runs stopped in between.
    expect(world.store.reads).toBeLessThan(35 * 25 + 400);
  });

  it('stops after a minute, and continues in the next run', () => {
    const world = setUp(3);
    const slow: WatchSteps = ({ kind, paths }, moment) => {
      if (kind === 'find' && paths[0] === 'campaigns' && moment === 'after') {
        world.clock.advanceMinutes(1);
      }
    };
    world.run(slow);
    expect(NAMES.filter(world.isDone)).toEqual(NAMES.slice(0, 10));
    world.run(slow);
    expect(NAMES.filter(world.isDone)).toEqual(NAMES.slice(0, 20));
    world.run();
    expect([named(world, 3), NAMES.every(world.isDone)]).toEqual([0, true]);
  });

  it('starts another page a moment before the minute is over', () => {
    const world = setUp(1);
    const slow = once(
      ({ paths }) => paths[0] === 'campaigns',
      'after',
      () => world.clock.advanceMinutes(1 - 1 / 60_000),
    );
    world.run(slow);
    expect(NAMES.every(world.isDone)).toBe(true);
  });

  it('looks at each campaign that is left, also when there are many', () => {
    const world = new World();
    for (let index = 10; index < 35; index++)
      world.add(`c${index}`, 'preparing', { ana: 'waiting' });
    world.deleted('ana').run();
    expect(world.request('ana')['left']).toHaveLength(25);
    for (let index = 10; index < 35; index++) world.add(`c${index}`, 'running', { ana: 'waiting' });
    // The time is over after the first 10.
    world.run(
      once(
        ({ paths }) => paths.includes('campaigns/c10') && paths.length === 10,
        'after',
        () => world.clock.advanceMinutes(1),
      ),
    );
    expect(world.request('ana')['left']).toHaveLength(15);
    world.run();
    expect([world.isDone('ana'), world.request('ana')['left']]).toEqual([true, []]);
  });

  it('saves more than 100 changes in several steps', () => {
    const world = new World();
    const ids = Array.from({ length: 15 }, (_, index) => `old${index + 10}`);
    for (let index = 10; index < 20; index++) {
      world.add(`c${index}`, 'finished', { bea: 'sent' });
      for (const id of ids) world.put(`c${index}`, id, { linkCode: 'codeana', status: 'sent' });
    }
    const sizes: number[] = [];
    world.deleted('ana', [...ids, 'ana']).run(({ kind, paths }, moment) => {
      if (kind === 'save' && moment === 'before') sizes.push(paths.length);
    });
    expect(sizes).toEqual([100, 50, 1]);
    expect(world.isDone('ana')).toBe(true);
  });

  it('handles requests that got differently far together', () => {
    const world = new World();
    for (let index = 10; index < 35; index++) {
      world.add(`c${index}`, 'finished', { ana: 'sent', bea: 'sent' });
    }
    world.deleted('ana').deleted('bea');
    const progress = { after: 'campaigns/c24', isListed: false, left: [] };
    world.store.put('erasures/codeana', { ...world.request('ana'), ...progress });
    const slow = once(
      ({ paths }) => paths[0] === 'campaigns',
      'after',
      () => world.clock.advanceMinutes(1),
    );
    world.run(slow);
    // The first page brings only Bea further.
    expect(world.request('ana')).toMatchObject({ after: 'campaigns/c24', done: false });
    expect(world.request('bea')).toMatchObject({ after: 'campaigns/c19', done: false });
    world.run();
    // Ana was already looked for up to here.
    expect(world.person('c24', 'ana')).toMatchObject({ firstName: 'ana' });
    expect(world.person('c25', 'ana')).toEqual(erased('ana', 'sent'));
    expect(world.person('c10', 'bea')).toEqual(erased('bea', 'sent'));
    expect([world.isDone('ana'), world.isDone('bea')]).toEqual([true, true]);
  });
});

describe('EC-045: damaged records and refused changes', () => {
  const setUp = () =>
    new World()
      .add('one', 'finished', { ana: 'sent', bea: 'sent', cleo: 'sent' })
      .deleted('ana')
      .deleted('bea')
      .deleted('cleo');
  const others = (world: World) => ['bea', 'cleo'].map(world.isDone);

  it.each<[string, (world: World) => void]>([
    ['a link without a list', (world) => world.store.put('unsubscribeLinks/codeana', {})],
    ['a link with a number', (world) => world.deleted('ana', ['ana', 5])],
    ['a link with a path', (world) => world.deleted('ana', ['ana', 'a/b'])],
    ['a link with an empty text', (world) => world.deleted('ana', ['ana', ''])],
  ])('erases what it can with %s, and keeps the request open', (_name, damage) => {
    const world = setUp();
    damage(world);
    expect(world.problem()).toBe('damaged-record');
    expect(world.person('one', 'ana')).toEqual(erased('ana', 'sent'));
    expect([world.isDone('ana'), ...others(world)]).toEqual([false, true, true]);
  });

  it('needs no link when she never had another address', () => {
    const world = setUp();
    world.store.remove('unsubscribeLinks/codeana');
    world.run();
    expect(world.person('one', 'ana')).toEqual(erased('ana', 'sent'));
    expect(world.isDone('ana')).toBe(true);
  });

  it('never guesses whose entry it is without a link code', () => {
    const world = setUp();
    world.put('one', 'ana', { status: 'sent', linkCode: 5 });
    expect(world.problem()).toBe('damaged-record');
    expect(world.person('one', 'ana')).toMatchObject({ firstName: 'ana' });
    expect([world.isDone('ana'), ...others(world)]).toEqual([false, true, true]);
  });

  it('reads the others when one entry cannot be read', () => {
    const world = setUp();
    const watch: WatchSteps = ({ kind, paths }, moment) => {
      if (kind === 'read' && moment === 'before' && paths.includes(world.pathOf('one', 'ana'))) {
        throw new JobError('damaged-record');
      }
    };
    expect(world.problem(watch)).toBe('damaged-record');
    expect([world.isDone('ana'), ...others(world)]).toEqual([false, true, true]);
  });

  it('leaves her waiting while the counts are damaged, and goes on with other campaigns', () => {
    const world = new World().add('one', 'running', { ana: 'waiting' });
    world.add('two', 'running', { ana: 'waiting' }).deleted('ana');
    world.store.put('campaigns/one', { status: 'running', counts: { total: 1 } });
    expect(world.problem()).toBe('damaged-campaign');
    expect(world.person('one', 'ana')).toMatchObject({ status: 'waiting', firstName: 'ana' });
    expect(world.person('two', 'ana')).toEqual(erased('ana', 'skipped', DELETED));
    expect(world.request('ana')).toMatchObject({ done: false, left: ['campaigns/one'] });
  });

  it('erases everybody else when one change is refused', () => {
    const world = setUp();
    const refuse: WatchSteps = (step, moment) => {
      if (moment === 'before' && isSaving(world.pathOf('one', 'ana'))(step)) {
        throw new JobError('refused-request');
      }
    };
    expect(world.problem(refuse)).toBe('refused-request');
    expect(world.person('one', 'bea')).toEqual(erased('bea', 'sent'));
    expect([world.isDone('ana'), ...others(world)]).toEqual([false, true, true]);
    world.run();
    expect(world.isDone('ana')).toBe(true);
  });

  it('goes on when a request itself cannot be saved', () => {
    const world = setUp();
    const refuse: WatchSteps = (step, moment) => {
      if (moment === 'before' && isSaving('erasures/codeana')(step)) {
        throw new JobError('refused-request');
      }
    };
    expect(world.problem(refuse)).toBe('refused-request');
    expect(others(world)).toEqual([true, true]);
    world.run();
    expect(world.isDone('ana')).toBe(true);
  });

  it.each([
    ['a strange place', { after: 5, isListed: true, left: [] }],
    ['a strange mark', { after: 'campaigns/x', isListed: 'yes', left: [] }],
    ['a strange list', { after: 'campaigns/x', isListed: true, left: 'campaigns/one' }],
    ['a strange campaign', { after: 'campaigns/x', isListed: true, left: ['customers/ana'] }],
    ['an entry of a campaign', { after: 'z', isListed: true, left: ['campaigns/one/recipients'] }],
    ['a strange date', { requestedAt: 'yesterday' }],
  ])('starts again with %s in the request', (_name, change) => {
    const world = setUp();
    world.store.put('erasures/codeana', { ...world.request('ana'), ...change });
    world.run();
    expect(world.person('one', 'ana')).toEqual(erased('ana', 'sent'));
    expect(world.isDone('ana')).toBe(true);
  });

  it('erases in a campaign with a status that nobody knows', () => {
    const world = new World().add('one', 'strange', { ana: 'waiting' }).deleted('ana');
    world.run();
    expect(world.person('one', 'ana')).toEqual(erased('ana', 'waiting'));
  });

  it.each<JobProblem>(['no-answer', 'free-limit', 'maybe-saved'])(
    'ends at once with "%s", because it is not the fault of one record',
    (problem) => {
      const world = setUp();
      let saves = 0;
      const watch: WatchSteps = ({ kind }, moment) => {
        if (kind !== 'save' || moment === 'after') return;
        saves += 1;
        throw new JobError(problem);
      };
      expect(world.problem(watch)).toBe(problem);
      expect(saves).toBe(1);
    },
  );

  it('passes on an unexpected error', () => {
    const world = setUp();
    const watch = once(isSaving('erasures/codeana'), 'before', () => {
      throw new TypeError('Something else');
    });
    expect(() => world.run(watch)).toThrow(TypeError);
  });
});

describe('EC-045 AC-5: stopping anywhere, and two copies at once', () => {
  const setUp = () =>
    new World()
      .add('a', 'finished', { ana: 'sent', bea: 'failed', cleo: 'sent' })
      .add('b', 'running', { ana: 'waiting', bea: 'waiting', cleo: 'waiting' })
      .add('c', 'paused', { ana: 'waiting', bea: 'sent' })
      .add('d', 'cancelled', { ana: 'waiting', cleo: 'sent' })
      .add('e', 'draft', { ana: 'waiting', cleo: 'waiting' })
      .addTest('one', 'ana', 'sent')
      .deleted('ana')
      .deleted('bea');
  const places = (() => {
    let count = 0;
    setUp().run(() => {
      count += 1;
    });
    return Array.from({ length: count }, (_, place) => place);
  })();
  const at = (place: number, act: () => void): WatchSteps => {
    let count = 0;
    return () => {
      if (count++ === place) act();
    };
  };
  /** From this place on, nothing works any more. */
  const stopAt = (place: number): WatchSteps => {
    let count = 0;
    return () => {
      if (count++ >= place) throw new JobError('no-answer');
    };
  };
  const expectDone = (world: World, when: string) => {
    const texts = ['campaigns/a', 'campaigns/b', 'campaigns/c', 'campaigns/d', 'campaigns/e']
      .flatMap((path) => world.store.list(`${path}/recipients`))
      .concat(world.store.list('testEmails'));
    expect(JSON.stringify(texts), when).not.toMatch(/(ana|bea)@|"(ana|bea)"/);
    const counts = ['a', 'b', 'c', 'd'].map((id) => world.campaign(id).counts);
    expect(counts, when).toEqual([
      { ...newCounts(3), sent: 2, failed: 1 },
      { ...newCounts(3), skipped: 2 },
      { ...newCounts(2), sent: 1, skipped: 1 },
      { ...newCounts(2), sent: 1 },
    ]);
    const statuses = ['a', 'b', 'c', 'd', 'e'].map((id) => world.campaign(id).status);
    expect(statuses, when).toEqual(['finished', 'running', 'finished', 'cancelled', 'draft']);
    for (const id of ['a', 'b', 'c', 'd']) {
      const open = world.store
        .list(`campaigns/${id}/recipients`)
        .filter((one) => OPEN.includes(one['status'] as string));
      expect(remaining(world.campaign(id).counts), `${when}, ${id}`).toBe(open.length);
    }
    expect(world.person('b', 'cleo'), when).toMatchObject({ status: 'waiting', firstName: 'cleo' });
    expect([world.isDone('ana'), world.isDone('bea')], when).toEqual([true, true]);
  };

  it('erases everything after a stop at any place', () => {
    expect(places.length).toBeGreaterThan(20);
    for (const place of places) {
      const world = setUp();
      expect(world.problem(stopAt(place))).toBe('no-answer');
      world.run();
      expectDone(world, `place ${place}`);
    }
  });

  it('erases everything after a single answer was lost at any place', () => {
    for (const place of places) {
      const world = setUp();
      world.problem(at(place, fail('maybe-saved')));
      world.run();
      expectDone(world, `place ${place}`);
    }
  });

  it('erases everything once when a second copy does the same at any place', () => {
    for (const place of places) {
      const world = setUp();
      world.run(at(place, () => world.run()));
      world.run();
      expectDone(world, `place ${place}`);
    }
  });

  it('erases everything once when the second copy stops anywhere too', () => {
    for (const place of places) {
      for (const other of places) {
        const world = setUp();
        world.run(at(place, () => void world.problem(stopAt(other))));
        world.run();
        expectDone(world, `places ${place} and ${other}`);
      }
    }
  });
});
