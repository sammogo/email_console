import { getDocFromServer, runTransaction, type Firestore } from 'firebase/firestore';
import { beforeEach, expect, it, vi } from 'vitest';
import { fakeError } from './fakes/fake-error.ts';
import { FirebaseDailyLimit } from './firebase-daily-limit.ts';

// Paths become plain text here. tests/rules/daily-limit.test.ts uses a real database.
vi.mock('firebase/firestore', () => ({
  doc: (_database: unknown, name: string, id: string) => `${name}/${id}`,
  getDocFromServer: vi.fn(),
  runTransaction: vi.fn(),
}));

const database = 'database' as unknown as Firestore;
const store = new FirebaseDailyLimit(database);

beforeEach(() => vi.clearAllMocks());

it.each([
  ['a saved limit', { dailyLimit: 150 }, 150],
  ['a damaged limit', { dailyLimit: '150' }, 100],
  ['an entry without a limit', {}, 100],
  ['no entry', undefined, 100],
])('EC-022 AC-1: reads %s', async (_name, data, expected) => {
  vi.mocked(getDocFromServer).mockResolvedValue({ data: () => data } as never);
  expect(await store.get()).toBe(expected);
  expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('settings/sending');
});

it('EC-022 AC-1: reports a failed read instead of answering 100', async () => {
  vi.mocked(getDocFromServer).mockRejectedValue(fakeError('unavailable'));
  await expect(store.get()).rejects.toMatchObject({ code: 'unavailable' });
});

it('EC-022: saves only the limit, without reading, so the last device wins', async () => {
  const transaction = { get: vi.fn(), set: vi.fn() };
  vi.mocked(runTransaction).mockImplementation((_database, run) => run(transaction as never));
  await store.save(150);
  expect(runTransaction).toHaveBeenCalledExactlyOnceWith(database, expect.any(Function));
  expect(transaction.set).toHaveBeenCalledExactlyOnceWith('settings/sending', { dailyLimit: 150 });
  expect(transaction.get).not.toHaveBeenCalled();
});
