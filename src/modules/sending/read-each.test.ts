import { expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase, type WatchSteps } from '../../adapters/fakes/fake-job-database.ts';
import { JobError } from './job-problem.ts';
import { readEach } from './read-each.ts';

const setUp = (watch: WatchSteps) => {
  const store = new FakeJobDatabase(new FakeClock());
  store.put('a/1', { x: 1 });
  store.put('a/2', { x: 2 });
  const calls: string[][] = [];
  const database = store.connect((step, moment) => {
    if (moment === 'before') calls.push(step.paths);
    watch(step, moment);
  });
  return { database, calls };
};

it('EC-045: reads everything in one call, and calls nobody for nothing', () => {
  const { database, calls } = setUp(() => {});
  const found = readEach(database, ['a/1', 'a/9', 'a/2']);
  expect(found.map((record) => record?.data)).toEqual([{ x: 1 }, undefined, { x: 2 }]);
  expect(readEach(database, [])).toEqual([]);
  expect(calls).toEqual([['a/1', 'a/9', 'a/2']]);
});

it('EC-045: gives a damaged record without data, and all others', () => {
  const { database, calls } = setUp(({ paths }) => {
    if (paths.includes('a/1')) throw new JobError('damaged-record');
  });
  const found = readEach(database, ['a/1', 'a/2']);
  expect(found[0]).toEqual({ path: 'a/1', updateTime: '', data: {} });
  expect(found[1]).toMatchObject({ path: 'a/2', data: { x: 2 } });
  expect(calls).toEqual([['a/1', 'a/2'], ['a/1'], ['a/2']]);
});

it.each([new JobError('no-answer'), new TypeError('Something else')])(
  'EC-045: passes on another problem (%s)',
  (error) => {
    const { database, calls } = setUp(() => {
      throw error;
    });
    expect(() => readEach(database, ['a/1', 'a/2'])).toThrow(error);
    expect(calls).toHaveLength(1);
  },
);
