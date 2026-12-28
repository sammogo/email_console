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
  arrayRemove: (...values: unknown[]) => ['remove', ...values],
  arrayUnion: (...values: unknown[]) => ['add', ...values],
  collection: (_database: unknown, name: string) => name,
  doc: (_database: unknown, name: string, id: string) => `${name}/${id}`,
  documentId: () => 'id',
  limit: (count: number) => `limit ${count}`,
  endAt: (text: string) => `to ${text}`,
  orderBy: (field: string, direction = 'asc') => `order ${field} ${direction}`,
  query: (...parts: unknown[]) => parts,
  startAt: (text: string) => `from ${text}`,
  startAfter: (...values: unknown[]) => ['after', ...values],
  where: (...parts: unknown[]) => parts.join(' '),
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
const lower = { firstNameLower: 'ana', lastNameLower: 'lopez' };
const saved = { ...fields, ...lower, createdAt: Timestamp.fromDate(fields.createdAt) };
const entry = (exists: boolean) => ({ id, exists: () => exists, data: () => saved }) as never;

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
        ['customers/ana-id', { ...fields, ...lower }],
        ['unsubscribeLinks/code', { customerIds: ['ana-id'] }],
      ],
    });
  });

  it('EC-004 AC-6: saves nothing when the customer exists', async () => {
    expect(await add(true)).toEqual({ added: false, saved: [] });
  });
});

/** Runs a change on a database with these documents, and returns what it writes. */
const writes = async <T>(documents: Record<string, object>, change: () => Promise<T>) => {
  const calls: unknown[][] = [];
  const record =
    (name: string) =>
    (...values: unknown[]) =>
      calls.push([name, ...values]);
  const transaction = {
    get: (path: string) =>
      Promise.resolve({
        id: path.split('/')[1],
        exists: () => path in documents,
        data: () => documents[path],
      }),
    set: record('set'),
    update: record('update'),
    delete: record('delete'),
  };
  vi.mocked(runTransaction).mockImplementation((_database, run) => run(transaction as never));
  const result = await change();
  expect(runTransaction).toHaveBeenCalledExactlyOnceWith(database, expect.any(Function));
  return { result, calls };
};

describe('changing', () => {
  const NEW = { id: 'new-id', email: 'new@example.com', firstName: 'Ána', lastName: 'Diaz' };
  const { id: _id, ...typed } = NEW;
  const newFields = { ...typed, firstNameLower: 'ána', lastNameLower: 'diaz' };
  const at = Timestamp.fromDate(new Date('2026-01-05T10:00:00.000Z'));
  const move = [
    ['set', 'customers/new-id', { ...saved, groupIds: ['loyal'], ...newFields }],
    ['delete', 'customers/ana-id'],
    ['set', 'unsubscribeLinks/code', { customerIds: ['add', 'ana-id', 'new-id'] }, { merge: true }],
  ];
  const stored = { 'customers/ana-id': { ...saved, groupIds: ['loyal'] } };

  it('EC-007 AC-3: saves only the changed fields when the address stays', async () => {
    const change = { ...ana, firstName: 'Ána', lastName: 'Diaz' };
    const { email, firstName, lastName } = change;
    const edited = { id, email, firstName, lastName };
    expect(await writes(stored, () => store.edit(ana, edited))).toEqual({
      result: 'saved',
      calls: [['update', 'customers/ana-id', { ...newFields, email }]],
    });
  });

  it('EC-007 AC-5: moves everything to the new address and extends the link', async () => {
    expect(await writes(stored, () => store.edit(ana, NEW))).toEqual({
      result: 'saved',
      calls: move,
    });
  });

  it('EC-007 AC-4: blocks the new address in the same step', async () => {
    const documents = {
      ...stored,
      'suppressions/ana-id': { unsubscribedAt: at, unsubscribedVia: 'owner' },
      'suppressions/new-id': { bouncedAt: at },
    };
    const reasons = {
      unsubscribedAt: at.toDate(),
      unsubscribedVia: 'owner',
      bouncedAt: at.toDate(),
    };
    expect(await writes(documents, () => store.edit(ana, NEW))).toEqual({
      result: 'saved',
      calls: [['set', 'suppressions/new-id', reasons], ...move],
    });
  });

  it.each([
    ['exists', { ...stored, 'customers/new-id': { ...saved, linkCode: 'other' } }],
    ['missing', {}],
    ['missing', { 'customers/ana-id': { ...saved, linkCode: 'other' } }],
    ['damaged-entry', { ...stored, 'suppressions/ana-id': {} }],
  ])('EC-007 AC-6: writes nothing when the result is "%s"', async (result, documents) => {
    expect(await writes(documents, () => store.edit(ana, NEW))).toEqual({ result, calls: [] });
  });

  it('finds her at the new address when the first answer was lost', async () => {
    const documents = { 'customers/new-id': saved };
    expect(await writes(documents, () => store.edit(ana, NEW))).toEqual({
      result: 'saved',
      calls: [['update', 'customers/new-id', newFields]],
    });
  });

  it('EC-007 AC-7: deletes only the customer', async () => {
    expect(await writes(stored, () => store.remove(ana))).toEqual({
      result: true,
      calls: [['delete', 'customers/ana-id']],
    });
  });

  it('EC-007: changes her do-not-send entry while she has this address', async () => {
    const after = { bouncedAt: at.toDate() };
    expect(await writes(stored, () => store.changeEntry(ana, () => after))).toEqual({
      result: after,
      calls: [['set', 'suppressions/ana-id', after]],
    });
  });

  it.each([
    ['nobody', {}],
    ['another customer', { 'customers/ana-id': { ...saved, linkCode: 'other' } }],
  ])('EC-007: changes and deletes nothing when %s has the address', async (_name, documents) => {
    const change = vi.fn();
    expect(await writes(documents, () => store.changeEntry(ana, change))).toEqual({
      result: 'changed-elsewhere',
      calls: [],
    });
    expect(change).not.toHaveBeenCalled();
    vi.mocked(runTransaction).mockClear();
    expect(await writes(documents, () => store.remove(ana))).toEqual({ result: false, calls: [] });
  });
});

describe('EC-011: groups', () => {
  const IN_LOYAL = ['customers', 'groupIds array-contains loyal'];
  const stored = { 'customers/ana-id': saved, 'groups/loyal': { name: 'Loyal' } };

  it.each([
    [true, 'add'],
    [false, 'remove'],
  ])('AC-2: changes only this one group of hers (member: %s)', async (isMember, change) => {
    expect(await writes(stored, () => store.setInGroup(ana, 'loyal', isMember))).toEqual({
      result: 'saved',
      calls: [['update', 'customers/ana-id', { groupIds: [change, 'loyal'] }]],
    });
  });

  it.each([
    ['group-missing', { 'customers/ana-id': saved }],
    ['changed-elsewhere', { 'groups/loyal': {} }],
    ['changed-elsewhere', { ...stored, 'customers/ana-id': { ...saved, linkCode: 'other' } }],
  ])('writes nothing when the result is "%s"', async (result, documents) => {
    const add = () => store.setInGroup(ana, 'loyal', true);
    expect(await writes(documents, add)).toEqual({ result, calls: [] });
  });

  it('can take her out of a group that is gone', async () => {
    const documents = { 'customers/ana-id': saved };
    const { result } = await writes(documents, () => store.setInGroup(ana, 'loyal', false));
    expect(result).toBe('saved');
  });

  it('AC-6: takes the customers it found out of the group in one transaction', async () => {
    const docs = [{ ref: 'customers/ana-id' }, { ref: 'customers/mia-id' }];
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs } as never);
    expect(await writes({}, () => store.emptyGroup('loyal', 250))).toEqual({
      result: 2,
      calls: [
        ['update', 'customers/ana-id', { groupIds: ['remove', 'loyal'] }],
        ['update', 'customers/mia-id', { groupIds: ['remove', 'loyal'] }],
      ],
    });
    expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith([IN_LOYAL, 'limit 250']);
  });

  it('AC-6: saves nothing when the group is empty', async () => {
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [] } as never);
    expect(await store.emptyGroup('loyal', 250)).toBe(0);
    expect(runTransaction).not.toHaveBeenCalled();
  });

  it('counts a group without reading its customers', async () => {
    vi.mocked(getCountFromServer).mockResolvedValue({ data: () => ({ count: 7 }) } as never);
    expect(await store.countInGroup('loyal')).toBe(7);
    expect(getCountFromServer).toHaveBeenCalledExactlyOnceWith(IN_LOYAL);
    expect(getDocsFromServer).not.toHaveBeenCalled();
  });

  it('lists a group page by page in an order that needs no extra index', async () => {
    const member = { id, data: () => ({ ...saved, groupIds: ['loyal'] }) };
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [member] } as never);
    expect(await store.listInGroup('loyal', 50)).toEqual([{ ...ana, groupIds: ['loyal'] }]);
    await store.listInGroup('loyal', 50, ana);
    expect(vi.mocked(getDocsFromServer).mock.calls).toEqual([
      [[IN_LOYAL, 'order id asc', 'limit 50']],
      [[IN_LOYAL, 'order id asc', ['after', 'ana-id'], 'limit 50']],
    ]);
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

  it.each([
    [[entry(true)], ana],
    [[], undefined],
  ])('EC-007: finds a customer by her link code (%#)', async (docs, expected) => {
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs } as never);
    expect(await store.withLinkCode('code')).toEqual(expected);
    expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith([
      'customers',
      'linkCode == code',
      'limit 1',
    ]);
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

  it.each([
    ['firstName', 'firstNameLower'],
    ['lastName', 'lastNameLower'],
    ['email', 'email'],
  ] as const)('EC-007 AC-2: searches the start of %s with a limit', async (field, savedField) => {
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [entry(true)] } as never);
    expect(await store.startingWith(field, 'an', 50)).toEqual([ana]);
    expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith([
      'customers',
      `order ${savedField} asc`,
      'from an',
      'to an\u{10ffff}',
      'limit 50',
    ]);
  });
});
