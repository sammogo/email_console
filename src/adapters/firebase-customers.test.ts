import {
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseCustomers } from './firebase-customers.ts';

// Paths and queries become plain text here. tests/rules/customers.test.ts uses a real database.
vi.mock('firebase/firestore', async (original) => ({
  Timestamp: (await original<typeof import('firebase/firestore')>()).Timestamp,
  collection: (_database: unknown, name: string) => name,
  doc: (_database: unknown, name: string, id: string) => `${name}/${id}`,
  documentId: () => 'id',
  limit: (count: number) => `limit ${count}`,
  orderBy: (field: string, direction: string) => `order ${field} ${direction}`,
  query: (...parts: unknown[]) => parts,
  startAfter: (...values: unknown[]) => ['after', ...values],
  getCountFromServer: vi.fn(),
  getDocFromServer: vi.fn(),
  getDocsFromServer: vi.fn(),
  runTransaction: vi.fn(),
}));

const database = 'database' as unknown as Firestore;
const store = new FirebaseCustomers(database);
const { id, ...fields } = {
  id: 'ana-id',
  email: 'ana@example.com',
  firstName: 'Ana',
  lastName: 'Lopez',
  linkCode: 'code',
  createdAt: new Date('2026-01-05T09:00:00.000Z'),
};
const ana = { id, ...fields };
const entry = (exists: boolean) =>
  ({
    id,
    exists: () => exists,
    data: () => ({ ...fields, createdAt: Timestamp.fromDate(fields.createdAt) }),
  }) as never;

beforeEach(() => vi.clearAllMocks());

describe('adding', () => {
  const add = async (exists: boolean) => {
    const transaction = { get: vi.fn().mockResolvedValue(entry(exists)), set: vi.fn() };
    vi.mocked(runTransaction).mockImplementation((_database, change) =>
      change(transaction as never),
    );
    const added = await store.add(ana);
    expect(runTransaction).toHaveBeenCalledExactlyOnceWith(database, expect.any(Function));
    expect(transaction.get.mock.calls).toEqual([['customers/ana-id']]);
    return { added, saved: transaction.set.mock.calls };
  };

  it('EC-004 AC-5: saves the customer and her link in one transaction', async () => {
    expect(await add(false)).toEqual({
      added: true,
      saved: [
        ['customers/ana-id', fields],
        ['unsubscribeLinks/code', { customerIds: ['ana-id'] }],
      ],
    });
  });

  it('EC-004 AC-6: saves nothing when the customer exists', async () => {
    expect(await add(true)).toEqual({ added: false, saved: [] });
  });
});

describe('reading', () => {
  it.each([
    [true, ana],
    [false, undefined],
  ])('gets one customer (exists: %s)', async (exists, expected) => {
    vi.mocked(getDocFromServer).mockResolvedValue(entry(exists));
    expect(await store.get(id)).toEqual(expected);
    expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('customers/ana-id');
  });

  it('EC-004 AC-7: counts without reading the customers', async () => {
    vi.mocked(getCountFromServer).mockResolvedValue({ data: () => ({ count: 1400 }) } as never);
    expect(await store.count()).toBe(1400);
    expect(getCountFromServer).toHaveBeenCalledExactlyOnceWith('customers');
    expect(getDocsFromServer).not.toHaveBeenCalled();
  });

  it('EC-004 AC-7: lists one page and continues after its last customer', async () => {
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [entry(true)] } as never);
    expect(await store.list(50)).toEqual([ana]);
    await store.list(50, ana);
    const order = ['customers', 'order createdAt desc', 'order id desc'];
    expect(vi.mocked(getDocsFromServer).mock.calls).toEqual([
      [[...order, 'limit 50']],
      [[...order, ['after', fields.createdAt, 'ana-id'], 'limit 50']],
    ]);
  });
});
