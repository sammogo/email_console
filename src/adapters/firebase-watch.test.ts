import { onSnapshot, type DocumentReference } from 'firebase/firestore';
import { beforeEach, expect, it, vi } from 'vitest';
import { problemOf } from './firebase-problem.ts';
import { watchEntry } from './firebase-watch.ts';

// tests/rules/progress.test.ts uses a real database.
vi.mock('firebase/firestore', () => ({ onSnapshot: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

/** Starts watching, and returns what the screen is told. */
const start = () => {
  const told: unknown[] = [];
  const stop = vi.fn();
  vi.mocked(onSnapshot).mockReturnValue(stop);
  const watcher = {
    onValue: (value: unknown, isLive: boolean) => told.push([value, isLive]),
    onError: (error: unknown) => told.push(problemOf(error)),
  };
  const end = watchEntry('settings/one' as unknown as DocumentReference, watcher, (entry) =>
    entry.data(),
  );
  const [entry, options, next, fail] = vi.mocked(onSnapshot).mock.lastCall as unknown as [
    string,
    object,
    (snapshot: unknown) => void,
    (error: unknown) => void,
  ];
  /** What Firestore gives. Without data, it says that there is no such entry. */
  const give = (data: unknown, fromCache: boolean) =>
    next({ metadata: { fromCache }, exists: () => data !== undefined, data: () => data });
  return { told, stop, end, entry, options, give, fail };
};

it('EC-031 AC-2: passes on each change, until it is stopped', () => {
  const { told, stop, end, entry, options, give } = start();
  expect([entry, options]).toEqual(['settings/one', { includeMetadataChanges: true }]);
  give('first', false);
  give('second', false);
  give(undefined, false);
  expect(told).toEqual([
    ['first', true],
    ['second', true],
    [undefined, true],
  ]);
  expect(stop).not.toHaveBeenCalled();
  end();
  expect(stop).toHaveBeenCalledOnce();
});

it('EC-031: says when the connection is lost, and never that an unread entry does not exist', () => {
  const { told, give } = start();
  give(undefined, true);
  expect(told).toEqual(['no-connection']);
  give('first', false);
  give('first', true);
  give('second', false);
  expect(told.slice(1)).toEqual([
    ['first', true],
    ['first', false],
    ['second', true],
  ]);
});

it('EC-031: knows that an entry is missing after a real answer, also without a connection', () => {
  const { told, give } = start();
  give(undefined, false);
  give(undefined, true);
  expect(told).toEqual([
    [undefined, true],
    [undefined, false],
  ]);
});

it('EC-031: uses what Firestore remembers of an entry, but not as live', () => {
  const { told, give } = start();
  give('remembered', true);
  expect(told).toEqual([['remembered', false]]);
});

it('EC-031: passes on an error', () => {
  const { told, fail } = start();
  fail(new Error('Details.'));
  expect(told).toEqual(['unknown']);
});
