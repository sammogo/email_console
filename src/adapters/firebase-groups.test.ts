import { createHash } from 'node:crypto';
import {
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
  type Firestore,
} from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseGroups } from './firebase-groups.ts';

// Paths become plain text here. tests/rules/groups.test.ts uses a real database.
vi.mock('firebase/firestore', () => ({
  collection: (_database: unknown, name: string) => name,
  doc: (_database: unknown, name: string, id: string) => `${name}/${id}`,
  getDocFromServer: vi.fn(),
  getDocsFromServer: vi.fn(),
  runTransaction: vi.fn(),
}));

const database = 'database' as unknown as Firestore;
const store = new FirebaseGroups(database);
const nameEntry = (name: string) => `groupNames/${createHash('sha256').update(name).digest('hex')}`;
const LOYAL = nameEntry('loyal');
const REGULARS = nameEntry('regulars');
const loyal = { id: 'one', name: 'Loyal' };
const stored = { 'groups/one': { name: 'Loyal' }, [LOYAL]: { groupId: 'one' } };

beforeEach(() => vi.clearAllMocks());

/** Runs a change on a database with these documents, and returns what it writes. */
const writes = async <T>(documents: Record<string, object>, change: () => Promise<T>) => {
  const calls: unknown[][] = [];
  const transaction = {
    get: (path: string) =>
      Promise.resolve({
        id: path.split('/')[1],
        exists: () => path in documents,
        data: () => documents[path],
      }),
    set: (...values: unknown[]) => calls.push(['set', ...values]),
    delete: (...values: unknown[]) => calls.push(['delete', ...values]),
  };
  vi.mocked(runTransaction).mockImplementation((_database, run) => run(transaction as never));
  const result = await change();
  expect(runTransaction).toHaveBeenCalledExactlyOnceWith(database, expect.any(Function));
  return { result, calls };
};

describe('EC-011 AC-4: names', () => {
  it('saves a group and its name in one transaction', async () => {
    expect(await writes({}, () => store.add(loyal))).toEqual({
      result: true,
      calls: [
        ['set', LOYAL, { groupId: 'one' }],
        ['set', 'groups/one', { name: 'Loyal' }],
      ],
    });
  });

  it('adds nothing when the name is taken, also with other capitals', async () => {
    const add = () => store.add({ id: 'two', name: 'LOYAL' });
    expect(await writes(stored, add)).toEqual({ result: false, calls: [] });
  });

  it('EC-011 AC-1: reports a group as added when the first answer was lost', async () => {
    // Firestore runs the change again, and finds the name in use by this very group.
    expect((await writes(stored, () => store.add(loyal))).result).toBe(true);
  });

  it('moves the name in the same transaction as the rename', async () => {
    expect(await writes(stored, () => store.rename({ id: 'one', name: 'Regulars' }))).toEqual({
      result: 'saved',
      calls: [
        ['delete', LOYAL],
        ['set', REGULARS, { groupId: 'one' }],
        ['set', 'groups/one', { name: 'Regulars' }],
      ],
    });
  });

  it('changes only the group when just the capitals differ', async () => {
    expect(await writes(stored, () => store.rename({ id: 'one', name: 'LOYAL' }))).toEqual({
      result: 'saved',
      calls: [['set', 'groups/one', { name: 'LOYAL' }]],
    });
  });

  it.each([
    ['taken', { ...stored, [REGULARS]: { groupId: 'two' } }],
    ['missing', {}],
  ])('renames nothing when the result is "%s"', async (result, documents) => {
    const rename = () => store.rename({ id: 'one', name: 'Regulars' });
    expect(await writes(documents, rename)).toEqual({ result, calls: [] });
  });

  it('frees the name of a deleted group', async () => {
    expect((await writes(stored, () => store.remove('one'))).calls).toEqual([
      ['delete', LOYAL],
      ['delete', 'groups/one'],
    ]);
  });

  it('EC-011 AC-6: deletes nothing when the group is already gone', async () => {
    expect((await writes({}, () => store.remove('one'))).calls).toEqual([]);
  });
});

describe('reading', () => {
  const entry = (exists: boolean) =>
    ({ id: 'one', exists: () => exists, data: () => ({ name: 'Loyal' }) }) as never;

  it.each([
    [true, loyal],
    [false, undefined],
  ])('gets one group (exists: %s)', async (exists, expected) => {
    vi.mocked(getDocFromServer).mockResolvedValue(entry(exists));
    expect(await store.get('one')).toEqual(expected);
    expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('groups/one');
  });

  it('lists all groups', async () => {
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [entry(true)] } as never);
    expect(await store.list()).toEqual([loyal]);
    expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('groups');
  });
});
