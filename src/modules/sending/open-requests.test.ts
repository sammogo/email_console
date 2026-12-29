import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  FakeJobDatabase,
  type DatabaseStep,
  type WatchSteps,
} from '../../adapters/fakes/fake-job-database.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import { MAX_OPEN, OpenRequests } from './open-requests.ts';

const MILLISECOND = 1 / 60_000;

const setUp = (watch: WatchSteps = () => {}) => {
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  const requests = new OpenRequests({ database: store.connect(watch), clock });
  const link = (name: string, customerIds: unknown = [name]) =>
    store.put(`unsubscribeLinks/code${name}`, { customerIds });
  const request = (name: string, at: Date = clock.now(), applied = false) =>
    store.put(`unsubscribes/code${name}`, { at, applied });
  /** The number of reads for one look. */
  const look = () => {
    const { reads } = store;
    expect(requests.look()).toBe(true);
    return store.reads - reads;
  };
  return { clock, store, requests, link, request, look };
};

describe('EC-028: the requests that are open during a run', () => {
  it('knows whom they concern, and reads them once', () => {
    const { clock, requests, link, request, look } = setUp();
    for (const name of ['ana', 'bea']) {
      link(name);
      request(name);
    }
    clock.advanceMinutes(60);
    // 2 requests, 2 links, and for both who has the address and who left it.
    expect(look()).toBe(2 + 2 + 4);
    expect(['ana', 'bea', 'cleo'].map((id) => requests.concerns(id))).toEqual([true, true, false]);
    // They stay open, but only new ones are searched.
    expect(look()).toBe(1);
    expect(requests.concerns('ana')).toBe(true);
  });

  it('finds a new one with the next look, and reads whom it concerns once', () => {
    const { clock, requests, link, request, look } = setUp();
    expect(look()).toBe(1);
    clock.advanceMinutes(1);
    link('ana');
    request('ana');
    expect(look()).toBe(1 + 3);
    expect(requests.concerns('ana')).toBe(true);
    expect(look()).toBe(1);
  });

  it.each([
    [0, true],
    [MILLISECOND, false],
  ])('finds one that became visible late, up to a minute (and %d minutes)', (more, isFound) => {
    const { clock, requests, link, request, look } = setUp();
    look();
    link('ana');
    request('ana', new Date(clock.now().getTime() - 60_000 - more * 60_000));
    look();
    expect(requests.concerns('ana')).toBe(isFound);
  });

  it('counts the minute from the start of the last look, which can be slow', () => {
    let isSlow = false;
    const world = setUp(({ kind }, moment) => {
      if (isSlow && kind === 'find' && moment === 'after') world.clock.advanceMinutes(3);
    });
    const { clock, requests, link, request } = world;
    const at = clock.now();
    isSlow = true;
    requests.look();
    link('ana');
    request('ana', at);
    requests.look();
    expect(requests.concerns('ana')).toBe(true);
  });

  it('does not follow one that another run applied, because she is on the list already', () => {
    const { requests, link, request, look } = setUp();
    look();
    link('ana');
    request('ana', undefined, true);
    expect(look()).toBe(1);
    expect(requests.concerns('ana')).toBe(false);
  });

  it('does not know everybody when there are too many', () => {
    const { store, requests, link, request } = setUp();
    for (let one = 0; one < MAX_OPEN; one++) {
      link(`${one}`);
      request(`${one}`);
    }
    expect(requests.look()).toBe(false);
    store.remove('unsubscribes/code0');
    expect(requests.look()).toBe(true);
    expect(requests.concerns('1')).toBe(true);
  });

  it('still knows the others when a link has damaged parts', () => {
    const { requests, link, request, look } = setUp();
    link('ana', 'damaged');
    link('bea', [5, 'bea']);
    link('cleo');
    for (const name of ['ana', 'bea', 'cleo']) request(name);
    look();
    expect(['ana', 'bea', 'cleo'].map((id) => requests.concerns(id))).toEqual([false, true, true]);
  });

  /** Fails as Firestore's answer does when one of the records has a value of an unknown kind. */
  const failFor = (path: string, problem: JobProblem): WatchSteps => {
    return ({ kind, paths }: DatabaseStep, moment) => {
      if (kind === 'read' && moment === 'before' && paths.includes(path)) {
        throw new JobError(problem);
      }
    };
  };

  it('reads the others alone when a record cannot be read', () => {
    const { requests, link, request, look } = setUp(
      failFor('unsubscribeLinks/codeana', 'damaged-record'),
    );
    for (const name of ['ana', 'bea']) {
      link(name);
      request(name);
    }
    look();
    expect(['ana', 'bea'].map((id) => requests.concerns(id))).toEqual([false, true]);
    expect(look()).toBe(2);
  });

  it('takes a customer who cannot be read for somebody who has the address', () => {
    const { store, requests, link, request, look } = setUp(
      failFor('customers/bea', 'damaged-record'),
    );
    link('bea');
    link('ana', ['bea', 'ana']);
    store.put('movedAddresses/bea', { linkCode: 'codeana' });
    request('bea');
    look();
    expect(['ana', 'bea'].map((id) => requests.concerns(id))).toEqual([false, true]);
  });

  it.each<JobProblem>(['no-answer', 'refused-request'])(
    'fails with "%s", and looks at the same request again',
    (problem) => {
      let isBroken = true;
      const fail = failFor('unsubscribeLinks/codeana', problem);
      const { requests, link, request, look } = setUp((step, moment) => {
        if (isBroken) fail(step, moment);
      });
      link('ana');
      request('ana');
      expect(() => requests.look()).toThrow(expect.objectContaining({ problem }));
      isBroken = false;
      look();
      expect(requests.concerns('ana')).toBe(true);
    },
  );
});
