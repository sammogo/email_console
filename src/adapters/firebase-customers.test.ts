import {
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportItem } from '../modules/contacts/import-customers.ts';
import { unsubscribe } from '../modules/suppression/do-not-send.ts';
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
  serverTimestamp: () => 'time of the server',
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
    const other = { ...saved, linkCode: 'other' };
    expect(await writes({ 'customers/ana-id': other }, () => store.add(ana))).toEqual({
      result: false,
      calls: [],
    });
  });

  it('EC-010: knows her by her link code when the answer to the save was lost', async () => {
    expect(await writes({ 'customers/ana-id': saved }, () => store.add(ana))).toEqual({
      result: true,
      calls: [],
    });
  });
});

describe('EC-010: importing', () => {
  const imported = { unsubscribedAt: fields.createdAt, unsubscribedVia: 'import' };
  const item = { id, customer: ana };
  const blockedItem = { ...item, unsubscribedAt: fields.createdAt };
  const unnamed = { ...saved, lastName: '', lastNameLower: '', linkCode: 'other' };
  const created = [
    ['set', 'customers/ana-id', { ...fields, ...lower }],
    ['set', 'unsubscribeLinks/code', { customerIds: ['ana-id'] }],
  ];
  const block = ['set', 'suppressions/ana-id', imported];

  it('AC-5: saves a customer, her link and her block in one transaction', async () => {
    const mia = { id: 'mia-id', unsubscribedAt: fields.createdAt };
    expect(await writes({}, () => store.saveImport([blockedItem, mia]))).toEqual({
      result: ['added', 'only-blocked'],
      calls: [block, ['set', 'suppressions/mia-id', imported], ...created],
    });
  });

  it('AC-6: changes only the names of an existing customer', async () => {
    const documents = { 'customers/ana-id': { ...unnamed, groupIds: ['loyal'] } };
    const names = { firstName: 'Ana', lastName: 'Lopez', ...lower };
    expect(await writes(documents, () => store.saveImport([item]))).toEqual({
      result: ['updated'],
      calls: [['update', 'customers/ana-id', names]],
    });
  });

  it('saves the choice for a neutral greeting, and reads it again', async () => {
    const noNames = { firstName: '', lastName: '', firstNameLower: '', lastNameLower: '' };
    const neutral = { ...ana, firstName: '', lastName: '', neutralGreeting: true as const };
    const documents = { 'customers/ana-id': { ...unnamed, ...noNames } };
    const change = () => store.saveImport([{ id, customer: neutral }]);
    expect(await writes(documents, change)).toEqual({
      result: ['updated'],
      calls: [['update', 'customers/ana-id', { ...noNames, neutralGreeting: true }]],
    });
    const data = () => ({ ...saved, ...noNames, neutralGreeting: true });
    vi.mocked(getDocFromServer).mockResolvedValue({ id, exists: () => true, data } as never);
    expect(await store.get(id)).toEqual(neutral);
  });

  it('AC-2, AC-3: writes nothing for a known customer with a block', async () => {
    const at = Timestamp.fromDate(new Date('2026-01-01T09:00:00.000Z'));
    const documents = {
      'customers/ana-id': { ...saved, linkCode: 'other' },
      'suppressions/ana-id': { unsubscribedAt: at, unsubscribedVia: 'owner' },
    };
    expect(await writes(documents, () => store.saveImport([blockedItem]))).toEqual({
      result: ['unchanged'],
      calls: [],
    });
  });

  /** Imports with these documents in the database, and returns the paths that were read. */
  const readsOf = async (documents: Record<string, object>, items: ImportItem[]) => {
    const reads: string[] = [];
    const get = (path: string) => {
      reads.push(path);
      return Promise.resolve({ exists: () => path in documents, data: () => documents[path] });
    };
    vi.mocked(runTransaction).mockImplementation((_database, change) =>
      change({ get, set: vi.fn() } as never),
    );
    const results = await store.saveImport(items);
    return { reads, results };
  };

  it('AC-2: reads one record for a known customer, and two for a new one', async () => {
    const known = { 'customers/ana-id': { ...saved, linkCode: 'other' } };
    expect((await readsOf(known, [item])).reads).toEqual(['customers/ana-id']);
    expect((await readsOf({}, [item])).reads).toEqual([
      'customers/ana-id',
      'movedAddresses/ana-id',
    ]);
  });

  const moved = {
    'movedAddresses/ana-id': { linkCode: 'other' },
    'unsubscribeLinks/other': { customerIds: ['ana-id', 'new-id'] },
  };

  it('AC-2: does not add an address that a customer moved away from', async () => {
    expect(await writes(moved, () => store.saveImport([item]))).toEqual({
      result: ['unchanged'],
      calls: [],
    });
  });

  it('AC-5: blocks all addresses of a customer who moved, each only once', async () => {
    const documents = { ...moved, 'customers/new-id': { ...saved, linkCode: 'other' } };
    const newItem = { ...blockedItem, id: 'new-id', customer: { ...ana, id: 'new-id' } };
    const change = () => store.saveImport([blockedItem, newItem]);
    expect(await writes(documents, change)).toEqual({
      result: ['updated', 'updated'],
      calls: [block, ['set', 'suppressions/new-id', imported]],
    });
  });

  it('saves only the first half when the items need more than 500 records', async () => {
    const documents: Record<string, object> = {};
    const items = Array.from({ length: 125 }, (_, index) => {
      const linkCode = `code${index}`;
      documents[`movedAddresses/${index}`] = { linkCode };
      documents[`unsubscribeLinks/${linkCode}`] = { customerIds: [`${index}`, `new${index}`] };
      return { id: `${index}`, customer: ana, unsubscribedAt: fields.createdAt };
    });
    // Each of them needs 5 records, so 100 still fit.
    expect((await readsOf(documents, items.slice(0, 100))).results).toHaveLength(100);
    expect(runTransaction).toHaveBeenCalledTimes(1);
    expect((await readsOf(documents, items)).results).toEqual(Array(63).fill('updated'));
    expect(runTransaction).toHaveBeenCalledTimes(3);
  });

  it('still tries a single address that needs more than 500 records', async () => {
    const customerIds = Array.from({ length: 500 }, (_, index) => `id${index}`);
    const documents = { ...moved, 'unsubscribeLinks/other': { customerIds } };
    expect((await readsOf(documents, [blockedItem])).results).toEqual(['updated']);
  });

  it('counts the link of a new customer as a record too', async () => {
    const items = Array.from({ length: 126 }, (_, index) => ({
      ...blockedItem,
      id: `${index}`,
      customer: { ...ana, id: `${index}`, linkCode: `code${index}` },
    }));
    expect((await readsOf({}, items.slice(0, 125))).results).toHaveLength(125);
    expect((await readsOf({}, items)).results).toHaveLength(63);
  });

  it('passes on a failure', async () => {
    vi.mocked(runTransaction).mockRejectedValue(new Error('No answer.'));
    await expect(store.saveImport([item])).rejects.toThrow('No answer.');
  });

  it.each([
    ['added', {}],
    ['updated', { 'customers/ana-id': unnamed }],
  ])('still counts her as %s when the answer to the save was lost', async (result, before) => {
    const documents: Record<string, object> = { ...before };
    const calls: string[] = [];
    const save = (path: string, data: object) => {
      calls.push(path);
      documents[path] = { ...documents[path], ...data };
    };
    const transaction = {
      get: (path: string) =>
        Promise.resolve({ id, exists: () => path in documents, data: () => documents[path] }),
      // The database returns its own kind of date.
      set: (path: string, data: object) =>
        save(path, 'createdAt' in data ? { ...data, createdAt: saved.createdAt } : data),
      update: save,
    };
    vi.mocked(runTransaction).mockImplementation(async (_database, change) => {
      await change(transaction as never);
      calls.length = 0;
      return change(transaction as never);
    });
    expect(await store.saveImport([item])).toEqual([result]);
    expect(calls).toEqual([]);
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
    ['set', 'movedAddresses/ana-id', { linkCode: 'code' }],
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

  it('EC-045 AC-1: deletes her and asks to erase her in one step, without name or address', async () => {
    const request = { customerId: 'ana-id', requestedAt: 'time of the server', done: false };
    expect(await writes(stored, () => store.remove(ana))).toEqual({
      result: true,
      calls: [
        ['delete', 'customers/ana-id'],
        ['set', 'erasures/code', request],
      ],
    });
  });

  it('EC-045: still deletes her when an old request exists, which nobody may change', async () => {
    const documents = { ...stored, 'erasures/code': { done: true } };
    expect(await writes(documents, () => store.remove(ana))).toEqual({
      result: true,
      calls: [['delete', 'customers/ana-id']],
    });
  });

  it.each([true, false])('EC-045: asks with one read whether a request is open: %s', async (is) => {
    vi.mocked(getDocsFromServer).mockResolvedValue({ empty: !is } as never);
    expect(await store.hasOpenErasures()).toBe(is);
    expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith([
      'erasures',
      'done == false',
      'limit 1',
    ]);
  });

  it('EC-007: changes her do-not-send entry while she has this address', async () => {
    const after = { bouncedAt: at.toDate() };
    expect(await writes(stored, () => store.changeEntries(ana, () => after))).toEqual({
      result: after,
      calls: [['set', 'suppressions/ana-id', after]],
    });
  });

  it('EC-010: unsubscribes every address she has had, and keeps the entries that exist', async () => {
    const owner = { unsubscribedAt: at, unsubscribedVia: 'owner' };
    const documents = {
      ...stored,
      'unsubscribeLinks/code': { customerIds: ['old-id', 'first-id', 'bad-id', 'ana-id'] },
      'suppressions/first-id': owner,
      'suppressions/bad-id': {},
    };
    const later = { now: () => new Date('2026-01-06T10:00:00.000Z') };
    const after = { unsubscribedAt: later.now(), unsubscribedVia: 'owner' };
    const change = () => unsubscribe({ customers: store, clock: later }, ana);
    expect(await writes(documents, change)).toEqual({
      result: after,
      calls: [
        ['set', 'suppressions/ana-id', after],
        ['set', 'suppressions/old-id', after],
      ],
    });
  });

  it.each([
    ['nobody', {}],
    ['another customer', { 'customers/ana-id': { ...saved, linkCode: 'other' } }],
  ])('EC-007: changes and deletes nothing when %s has the address', async (_name, documents) => {
    const change = vi.fn();
    expect(await writes(documents, () => store.changeEntries(ana, change))).toEqual({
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

describe('EC-012: many customers in a group', () => {
  const mia = { id: 'mia-id', linkCode: 'mia' };
  const zoe = { id: 'zoe-id', linkCode: 'zoe' };
  const all = [ana, mia, zoe];
  const stored = {
    'groups/loyal': { name: 'Loyal' },
    'customers/ana-id': { ...saved, groupIds: ['summer', 'loyal'] },
    'customers/mia-id': { ...saved, linkCode: 'mia', groupIds: ['summer'] },
    'customers/zoe-id': { ...saved, linkCode: 'zoe' },
  };
  const update = (id: string, change: string) => [
    'update',
    `customers/${id}`,
    { groupIds: [change, 'loyal'] },
  ];

  it('AC-4: writes only those who are not in the group yet, in one transaction', async () => {
    expect(await writes(stored, () => store.setManyInGroup(all, 'loyal', true))).toEqual({
      result: ['unchanged', 'changed', 'changed'],
      calls: [update('mia-id', 'add'), update('zoe-id', 'add')],
    });
  });

  it('AC-2: writes only those who are in the group when it takes them out', async () => {
    expect(await writes(stored, () => store.setManyInGroup(all, 'loyal', false))).toEqual({
      result: ['changed', 'unchanged', 'unchanged'],
      calls: [update('ana-id', 'remove')],
    });
  });

  it('saves the others when one was deleted and one has another address', async () => {
    const { 'customers/mia-id': _deleted, ...others } = stored;
    const documents = { ...others, 'customers/ana-id': { ...saved, linkCode: 'other' } };
    expect(await writes(documents, () => store.setManyInGroup(all, 'loyal', true))).toEqual({
      result: ['missing', 'missing', 'changed'],
      calls: [update('zoe-id', 'add')],
    });
  });

  it.each([true, false])('writes nothing when the group is gone (add: %s)', async (isMember) => {
    const { 'groups/loyal': _group, ...documents } = stored;
    expect(await writes(documents, () => store.setManyInGroup(all, 'loyal', isMember))).toEqual({
      result: 'group-missing',
      calls: [],
    });
  });

  it('still counts who was changed when the answer to the save was lost', async () => {
    const documents: Record<string, object> = { ...stored };
    const calls: string[] = [];
    const transaction = {
      get: (path: string) => {
        const data = documents[path];
        return Promise.resolve({ exists: () => data !== undefined, data: () => data });
      },
      update: (path: string) => {
        calls.push(path);
        documents[path] = { ...documents[path], groupIds: ['loyal'] };
      },
    };
    vi.mocked(runTransaction).mockImplementation(async (_database, change) => {
      await change(transaction as never);
      return change(transaction as never);
    });
    const result = await store.setManyInGroup(all, 'loyal', true);
    expect(result).toEqual(['unchanged', 'changed', 'changed']);
    expect(calls).toEqual(['customers/mia-id', 'customers/zoe-id']);
  });
});

describe('EC-020: reading for a campaign', () => {
  it.each([
    ['all customers', () => store.listAll(), 'customers'],
    [
      'everyone in several groups',
      () => store.listInGroups(['loyal', 'summer']),
      ['customers', 'groupIds array-contains-any loyal,summer'],
    ],
  ])('reads %s with one query', async (_name, read, asked) => {
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [entry(true)] } as never);
    expect(await read()).toEqual([ana]);
    expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith(asked);
  });

  it('reads selected customers with at most 30 IDs in each query', async () => {
    vi.mocked(getDocsFromServer)
      .mockResolvedValueOnce({ docs: [entry(true)] } as never)
      .mockResolvedValueOnce({ docs: [] } as never);
    const ids = Array.from({ length: 60 }, (_, index) => `id${index}`);
    expect(await store.getMany(ids)).toEqual([ana]);
    expect(vi.mocked(getDocsFromServer).mock.calls).toEqual([
      [['customers', `id in ${ids.slice(0, 30).join()}`]],
      [['customers', `id in ${ids.slice(30).join()}`]],
    ]);
  });

  it('reads an ID once when it is given twice, and one step after the other', async () => {
    let running = 0;
    let most = 0;
    vi.mocked(getDocsFromServer).mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await Promise.resolve();
      running -= 1;
      return { docs: [] } as never;
    });
    const ids = Array.from({ length: 31 }, (_, index) => `id${index}`);
    await store.getMany([...ids, 'id0']);
    expect(vi.mocked(getDocsFromServer).mock.calls).toEqual([
      [['customers', `id in ${ids.slice(0, 30).join()}`]],
      [['customers', 'id in id30']],
    ]);
    expect(most).toBe(1);
  });

  it('asks nothing when nobody is selected, because Firestore refuses an empty list', async () => {
    expect(await store.getMany([])).toEqual([]);
    expect(getDocsFromServer).not.toHaveBeenCalled();
  });

  it('fails when one of the queries fails', async () => {
    vi.mocked(getDocsFromServer)
      .mockResolvedValueOnce({ docs: [entry(true)] } as never)
      .mockRejectedValueOnce(new Error('No answer.'));
    const ids = Array.from({ length: 31 }, (_, index) => `id${index}`);
    await expect(store.getMany(ids)).rejects.toThrow('No answer.');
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
