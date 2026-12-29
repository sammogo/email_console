import {
  getDocFromServer,
  getDocsFromServer,
  onSnapshot,
  runTransaction,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';
import { beforeEach, expect, it, vi } from 'vitest';
import { FirebaseSenders } from './firebase-senders.ts';

// Paths become plain text here. tests/rules/senders.test.ts uses a real database.
vi.mock('firebase/firestore', async (original) => ({
  Timestamp: (await original<typeof import('firebase/firestore')>()).Timestamp,
  collection: (_database: unknown, name: string) => name,
  doc: (_database: unknown, name: string, id: string) => `${name}/${id}`,
  getDocFromServer: vi.fn(),
  getDocsFromServer: vi.fn(),
  onSnapshot: vi.fn(),
  runTransaction: vi.fn(),
}));

const database = 'database' as unknown as Firestore;
const store = new FirebaseSenders(database);
const lastRunAt = new Date('2026-01-05T09:00:00.000Z');

beforeEach(() => vi.clearAllMocks());

it('EC-042: reads the connected accounts, also a damaged one', async () => {
  const email = 'ana@example.com';
  const entry = (id: string, data: object) => ({ id, data: () => data });
  vi.mocked(getDocsFromServer).mockResolvedValue({
    docs: [
      entry('one', { email, lastRunAt: Timestamp.fromDate(lastRunAt), emailsLeft: 20 }),
      entry('two', { email, lastRunAt: 'yesterday', emailsLeft: 20 }),
    ],
  } as never);
  expect(await store.list()).toEqual([
    { id: 'one', email, lastRunAt, emailsLeft: 20 },
    { id: 'two', email, lastRunAt: undefined, emailsLeft: 20 },
  ]);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('senders');
});

it.each([
  ['a choice', { senderId: 'one' }, 'one'],
  ['a strange choice', { senderId: 1 }, undefined],
  ['no choice', undefined, undefined],
])('EC-042: reads %s', async (_name, data, expected) => {
  vi.mocked(getDocFromServer).mockResolvedValue({ data: () => data } as never);
  expect(await store.chosenId()).toBe(expected);
  expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('settings/sender');
});

it('EC-037 AC-5: reads one account alone', async () => {
  const data = {
    email: 'ana@example.com',
    lastRunAt: Timestamp.fromDate(lastRunAt),
    emailsLeft: 2,
  };
  vi.mocked(getDocFromServer).mockResolvedValueOnce({ data: () => data } as never);
  expect(await store.get('one')).toEqual({ id: 'one', ...data, lastRunAt });
  expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('senders/one');
  vi.mocked(getDocFromServer).mockResolvedValueOnce({ data: () => undefined } as never);
  expect(await store.get('two')).toBeUndefined();
});

/** Gives this to the last watcher, as a live answer. */
const give = (data: unknown) => {
  const [entry, , next] = vi.mocked(onSnapshot).mock.lastCall as unknown as [
    string,
    object,
    (snapshot: unknown) => void,
  ];
  next({ metadata: { fromCache: false }, exists: () => data !== undefined, data: () => data });
  return entry;
};

it('EC-031 AC-5: follows the choice', () => {
  const onValue = vi.fn();
  store.watchChosenId({ onValue, onError: vi.fn() });
  expect(give({ senderId: 'one' })).toBe('settings/sender');
  give({ senderId: 1 });
  give(undefined);
  expect(onValue.mock.calls).toEqual([
    ['one', true],
    [undefined, true],
    [undefined, true],
  ]);
});

it('EC-031 AC-5, AC-6: follows one account, with the limit that it reached', () => {
  const onValue = vi.fn();
  store.watchSender('one', { onValue, onError: vi.fn() });
  const data = { email: 'ana@example.com', emailsLeft: 0 };
  const time = Timestamp.fromDate(lastRunAt);
  const queue = [{ campaignId: 'may', emails: 3 }];
  expect(give({ ...data, lastRunAt: time, limitReached: { until: time, queue } })).toBe(
    'senders/one',
  );
  give({ ...data, lastRunAt: time, limitReached: null });
  give(undefined);
  expect(onValue.mock.calls).toEqual([
    [{ id: 'one', ...data, lastRunAt, limitReached: { until: lastRunAt, queue } }, true],
    [{ id: 'one', ...data, lastRunAt }, true],
    [undefined, true],
  ]);
});

it('EC-042: chooses without reading, so the last device wins', async () => {
  const transaction = { get: vi.fn(), set: vi.fn() };
  vi.mocked(runTransaction).mockImplementation((_database, run) => run(transaction as never));
  await store.choose('two');
  expect(runTransaction).toHaveBeenCalledExactlyOnceWith(database, expect.any(Function));
  expect(transaction.set).toHaveBeenCalledExactlyOnceWith('settings/sender', { senderId: 'two' });
  expect(transaction.get).not.toHaveBeenCalled();
});
