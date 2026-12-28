import { getDocFromServer, runTransaction, type Firestore } from 'firebase/firestore';
import { beforeEach, expect, it, vi } from 'vitest';
import { FirebaseBusiness } from './firebase-business.ts';

// Paths become plain text here. tests/rules/business.test.ts uses a real database.
vi.mock('firebase/firestore', () => ({
  doc: (_database: unknown, name: string, id: string) => `${name}/${id}`,
  getDocFromServer: vi.fn(),
  runTransaction: vi.fn(),
}));

const database = 'database' as unknown as Firestore;
const store = new FirebaseBusiness(database);
const details = {
  name: 'Sunny Shop',
  address: '1 Example Street',
  email: 'shop@example.com',
  phone: '',
};

beforeEach(() => vi.clearAllMocks());

it.each([
  ['all fields', details, details],
  ['one field', { name: 'Shop' }, { name: 'Shop', address: '', email: '', phone: '' }],
  ['nothing', undefined, { name: '', address: '', email: '', phone: '' }],
])('EC-015 AC-1: reads the details when %s was saved', async (_name, data, expected) => {
  vi.mocked(getDocFromServer).mockResolvedValue({ data: () => data } as never);
  expect(await store.get()).toEqual(expected);
  expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('settings/business');
});

it('EC-015: saves without reading, so the last device wins', async () => {
  const transaction = { get: vi.fn(), set: vi.fn() };
  vi.mocked(runTransaction).mockImplementation((_database, run) => run(transaction as never));
  await store.save(details);
  expect(runTransaction).toHaveBeenCalledExactlyOnceWith(database, expect.any(Function));
  expect(transaction.set).toHaveBeenCalledExactlyOnceWith('settings/business', details);
  expect(transaction.get).not.toHaveBeenCalled();
});
