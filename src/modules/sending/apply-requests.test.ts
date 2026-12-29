import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  FakeJobDatabase,
  type DatabaseStep,
  type WatchSteps,
} from '../../adapters/fakes/fake-job-database.ts';
import { applyRequests } from './apply-requests.ts';
import { JobError, type JobProblem } from './job-problem.ts';

const AT = new Date('2026-01-05T08:00:00.000Z');
const LATER = new Date('2026-01-05T08:30:00.000Z');
const byLink = (at = AT) => ({ unsubscribedAt: at, unsubscribedVia: 'link' });
const NOTHING: WatchSteps = () => {};

class World {
  readonly clock = new FakeClock();
  readonly store = new FakeJobDatabase(this.clock);

  link(code: string, ...customerIds: string[]): this {
    this.store.put(`unsubscribeLinks/${code}`, { customerIds });
    return this;
  }
  request(code: string, at: unknown = AT): this {
    this.store.put(`unsubscribes/${code}`, { at, applied: false });
    return this;
  }
  moved(id: string, linkCode: unknown): this {
    this.store.put(`movedAddresses/${id}`, { linkCode });
    return this;
  }
  /** What the panel does when a customer gets another address. */
  changeAddress(from: string, to: string, code: string): void {
    const { customerIds } = this.store.data(`unsubscribeLinks/${code}`) as {
      customerIds: string[];
    };
    const entry = this.entry(from);
    if (entry) this.store.put(`suppressions/${to}`, entry);
    this.moved(from, code).link(code, ...customerIds, to);
  }
  run = (watch: WatchSteps = NOTHING) => applyRequests(this.store.connect(watch), this.clock);
  problem = (watch?: WatchSteps): JobProblem | undefined => {
    try {
      this.run(watch);
      return undefined;
    } catch (error) {
      if (!(error instanceof JobError)) throw error;
      return error.problem;
    }
  };
  entry = (id: string) => this.store.data(`suppressions/${id}`);
  isApplied = (code: string) => this.store.data(`unsubscribes/${code}`)!.applied;
}

const isBlocking = ({ paths, kind }: DatabaseStep) =>
  kind === 'save' && paths[0]!.startsWith('suppressions/');
const isMarking = ({ paths, kind }: DatabaseStep) =>
  kind === 'save' && paths[0]!.startsWith('unsubscribes/');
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

describe('EC-028: applying requests to unsubscribe', () => {
  it('AC-5: blocks the address with the time of the request, and marks it as applied', () => {
    const world = new World().link('c1', 'ana').request('c1');
    world.run();
    expect(world.entry('ana')).toEqual(byLink());
    expect(world.store.data('unsubscribes/c1')).toEqual({ at: AT, applied: true });
    // The request, then her link, who has the address, who left it and its entry, and then the first
    // three again.
    expect([world.store.reads, world.store.writes]).toEqual([1 + 4 + 3, 2]);
    world.run();
    expect([world.store.reads, world.store.writes]).toEqual([9, 2]);
  });

  it('AC-6: blocks the old and the new address of a link', () => {
    const world = new World().link('c1', 'old', 'new').request('c1');
    world.run();
    expect([world.entry('old'), world.entry('new')]).toEqual([byLink(), byLink()]);
    expect(world.isApplied('c1')).toBe(true);
  });

  it('follows a customer who was deleted, added again and moved, more than once', () => {
    const world = new World().link('c1', 'a').moved('a', 'c2').link('c2', 'a', 'b');
    world.moved('b', 'c3').link('c3', 'b', 'c').moved('c', 'c1').link('c4', 'd').request('c1');
    world.run();
    expect(['a', 'b', 'c'].map(world.entry)).toEqual([byLink(), byLink(), byLink()]);
    expect(world.entry('d')).toBeUndefined();
  });

  it('keeps the first date, also when two requests lead to one address', () => {
    const world = new World().link('c1', 'ana', 'bea').request('c1', LATER);
    world.link('c2', 'ana').request('c2', AT);
    world.run();
    expect([world.entry('ana'), world.entry('bea')]).toEqual([byLink(AT), byLink(LATER)]);
    expect([world.isApplied('c1'), world.isApplied('c2')]).toEqual([true, true]);
  });

  it('does not block another customer who had the address before', () => {
    // Ana was saved with the address of Bea by mistake. The owner corrected it, and added Bea.
    const world = new World().link('c1', 'shared').link('c2', 'shared');
    world.changeAddress('shared', 'ana', 'c1');
    world.store.put('customers/ana', { linkCode: 'c1' });
    world.store.put('customers/shared', { linkCode: 'c2' });
    world.request('c2').run();
    expect(world.entry('shared')).toEqual(byLink());
    expect(world.entry('ana')).toBeUndefined();
  });

  it.each([
    ['an earlier unsubscribe', { unsubscribedAt: LATER, unsubscribedVia: 'owner' }],
    ['a damaged entry', { bouncedAt: 'yesterday' }],
    ['an empty entry', {}],
  ])('changes nothing in %s, and finishes the request', (_name, entry) => {
    const world = new World().link('c1', 'ana').request('c1');
    world.store.put('suppressions/ana', entry);
    world.run();
    expect(world.entry('ana')).toEqual(entry);
    expect(world.isApplied('c1')).toBe(true);
    expect(world.store.writes).toBe(1);
  });

  it('keeps a bounce', () => {
    const world = new World().link('c1', 'ana').request('c1');
    world.store.put('suppressions/ana', { bouncedAt: LATER });
    world.run();
    expect(world.entry('ana')).toEqual({ bouncedAt: LATER, ...byLink() });
  });

  it('finishes a request with a code that no customer has', () => {
    const world = new World().request('c1').link('c2', 'bea').request('c2');
    world.run();
    expect([world.isApplied('c1'), world.isApplied('c2')]).toEqual([true, true]);
    expect(world.store.list('suppressions')).toEqual([byLink()]);
  });

  it('uses the time of the record when the date is damaged', () => {
    const world = new World().link('c1', 'ana').request('c1', 'yesterday');
    world.run();
    expect(world.entry('ana')).toEqual(byLink(new Date('2026-01-05T09:00:00.000Z')));
  });
});

describe('EC-028: many requests', () => {
  const many = (count: number) => {
    const world = new World();
    for (let one = 1000; one < 1000 + count; one++) {
      world.link(`c${one}`, `p${one}`).request(`c${one}`);
    }
    return world;
  };
  const applied = (world: World) =>
    world.store.list('unsubscribes').filter((one) => one.applied === true).length;

  it('applies more than 100 at once, with few steps', () => {
    const world = many(120);
    const steps: string[] = [];
    world.run(({ kind }, moment) => {
      if (moment === 'before') steps.push(kind);
    });
    expect(applied(world)).toBe(120);
    expect(world.store.list('suppressions')).toHaveLength(120);
    // One search, 2 calls to read, one to block, 2 to look again and one to mark, for 50 at once.
    const batch = ['find', 'read', 'read', 'save', 'read', 'read', 'save'];
    expect(steps).toEqual([...batch, ...batch, ...batch]);
  });

  it('searches again only when there can be more', () => {
    const world = many(50);
    const searches: number[] = [];
    world.run(({ kind }, moment) => {
      if (kind === 'find' && moment === 'before') searches.push(applied(world));
    });
    expect(searches).toEqual([0, 50]);
  });

  it.each([
    [2, 50],
    [2 - 1 / 60_000, 120],
  ])('starts no other batch after 2 minutes (%d minutes, %i applied)', (minutes, expected) => {
    const world = many(120);
    world.run(once(isMarking, 'after', () => world.clock.advanceMinutes(minutes)));
    expect(applied(world)).toBe(expected);
    world.run();
    expect(applied(world)).toBe(120);
  });

  it('also ends after 2 minutes while it looks for the request with a problem', () => {
    const world = many(8);
    let saves = 0;
    const watch: WatchSteps = (step, moment) => {
      if (moment === 'after' || !isBlocking(step)) return;
      saves += 1;
      world.clock.advanceMinutes(1);
      throw new JobError('refused-request');
    };
    expect(world.problem(watch)).toBeUndefined();
    expect(saves).toBe(2);
    expect(applied(world)).toBe(0);
  });

  it.each<[string, (world: World, code: string) => void]>([
    ['a link without a list', (world, code) => world.store.put(`unsubscribeLinks/${code}`, {})],
    [
      'a link with a strange ID',
      (world, code) => world.store.put(`unsubscribeLinks/${code}`, { customerIds: [5] }),
    ],
    ['a strange code in a moved address', (world, code) => world.moved(code.replace('c', 'p'), 5)],
  ])('applies all others when one has %s', (_name, damage) => {
    const world = many(120);
    damage(world, 'c1003');
    damage(world, 'c1077');
    expect(world.problem()).toBe('damaged-record');
    expect(applied(world)).toBe(118);
    expect([world.isApplied('c1003'), world.isApplied('c1077')]).toEqual([false, false]);
  });

  it('stops searching when a whole batch has problems, and reports the first', () => {
    const world = many(200);
    let searches = 0;
    const refuse: WatchSteps = (step, moment) => {
      if (step.kind === 'find' && moment === 'before') searches += 1;
      if (step.kind === 'read' && moment === 'before') throw new JobError('refused-request');
    };
    expect(world.problem(refuse)).toBe('refused-request');
    expect(searches).toBe(1);
  });

  it('tries a request with a problem once in a run', () => {
    const world = many(50);
    world.store.put('unsubscribeLinks/c1000', {});
    const limits: number[] = [];
    const reads: number[] = [];
    const database = world.store.connect(({ kind, paths }, moment) => {
      if (kind === 'read' && moment === 'before' && paths.includes('unsubscribeLinks/c1000')) {
        reads.push(paths.length);
      }
    });
    const find = database.find.bind(database);
    database.find = (query) => {
      limits.push(query.limit);
      return find(query);
    };
    expect(() => applyRequests(database, world.clock)).toThrow(JobError);
    expect(limits).toEqual([50, 51]);
    // It is found by halving: 50, 25, 13, 7, 4, 2 and then alone.
    expect(reads).toEqual([50, 25, 13, 7, 4, 2, 1]);
    expect(applied(world)).toBe(49);
  });

  it.each<JobProblem>(['no-answer', 'free-limit', 'maybe-saved'])(
    'ends at once with "%s", because it is not the fault of a request',
    (problem) => {
      const world = many(3);
      let saves = 0;
      const watch: WatchSteps = (step, moment) => {
        if (moment === 'after' || !isBlocking(step)) return;
        saves += 1;
        throw new JobError(problem);
      };
      expect(world.problem(watch)).toBe(problem);
      expect(saves).toBe(1);
    },
  );

  it('passes on an unexpected error', () => {
    const world = many(1);
    const watch = once(isBlocking, 'before', () => {
      throw new TypeError('Something else');
    });
    expect(() => world.run(watch)).toThrow(TypeError);
  });
});

describe('EC-028: applying while something else happens', () => {
  const setUp = () => {
    const world = new World().link('c1', 'a', 'b').request('c1');
    world.link('c2', 'c').moved('c', 'c3').link('c3', 'c', 'd').request('c2', LATER);
    world.store.put('suppressions/b', { bouncedAt: AT });
    return world;
  };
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
  const expectDone = (world: World) => {
    expect(['a', 'b', 'c', 'd'].map(world.entry)).toEqual([
      byLink(),
      { bouncedAt: AT, ...byLink() },
      byLink(LATER),
      byLink(LATER),
    ]);
    expect([world.isApplied('c1'), world.isApplied('c2')]).toEqual([true, true]);
  };

  it('AC-7: continues after a crash at any place, and keeps the first date', () => {
    expect(places.length).toBeGreaterThan(15);
    for (const place of places) {
      const world = setUp();
      expect(world.problem(at(place, fail('no-answer')))).toBe('no-answer');
      world.clock.advanceMinutes(11);
      world.run();
      expectDone(world);
    }
  });

  it('two runs apply the same requests at the same time', () => {
    for (const place of places) {
      const world = setUp();
      world.run(at(place, () => world.run()));
      expectDone(world);
    }
  });

  it('another run that stops anywhere changes nothing', () => {
    for (const place of places) {
      for (const other of places) {
        const world = setUp();
        world.run(at(place, () => void world.problem(at(other, fail('no-answer')))));
        expectDone(world);
      }
    }
  });

  it('never misses a new address, whenever the owner saves it', () => {
    for (const place of places) {
      const world = setUp();
      world.run(at(place, () => world.changeAddress('a', 'new', 'c1')));
      expect(world.entry('new'), `place ${place}`).toEqual(byLink());
      // This customer has the address of the old link, but another link.
      const second = setUp();
      second.link('c5', 'c');
      second.run(at(place, () => second.changeAddress('d', 'new', 'c3')));
      expect(second.entry('new'), `place ${place}`).toEqual(byLink(LATER));
    }
  });

  it('never misses a new address of somebody who was added again', () => {
    for (const place of places) {
      const world = setUp().link('c5', 'a');
      world.run(at(place, () => world.changeAddress('a', 'new', 'c5')));
      expect(world.entry('new'), `place ${place}`).toEqual(byLink());
    }
  });

  it('goes on with the open requests when another run marked some of them', () => {
    const world = setUp();
    const mark = () => world.store.put('unsubscribes/c1', { at: AT, applied: true });
    const marked: string[][] = [];
    const first = once(isMarking, 'before', mark);
    world.run((step, moment) => {
      if (moment === 'before' && isMarking(step)) marked.push(step.paths);
      first(step, moment);
    });
    expect(marked).toEqual([['unsubscribes/c1', 'unsubscribes/c2'], ['unsubscribes/c2']]);
    expectDone(world);
  });

  it('is done when a request is gone', () => {
    const world = new World().link('c1', 'ana').request('c1');
    world.run(once(isMarking, 'before', () => world.store.remove('unsubscribes/c1')));
    expect(world.store.data('unsubscribes/c1')).toBeUndefined();
  });

  it('gives up after 10 tries when the entry changes all the time, and leaves it open', () => {
    const world = new World().link('c1', 'ana').request('c1');
    let saves = 0;
    const watch: WatchSteps = (step, moment) => {
      if (moment === 'after' || !isBlocking(step)) return;
      saves += 1;
      world.store.put('suppressions/ana', { bouncedAt: new Date(saves) });
    };
    expect(world.problem(watch)).toBe('result-not-saved');
    expect(saves).toBe(10);
    expect(world.isApplied('c1')).toBe(false);
  });
});
