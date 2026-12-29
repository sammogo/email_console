import { FirebaseError } from 'firebase/app';
import {
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Suppression } from '../modules/suppression/do-not-send.ts';
import { FirebaseSuppressions } from './firebase-suppressions.ts';

// Paths become plain text here. tests/rules/suppressions.test.ts uses a real database.
vi.mock('firebase/firestore', async (original) => ({
  Timestamp: (await original<typeof import('firebase/firestore')>()).Timestamp,
  collection: (_database: unknown, name: string) => name,
  doc: (_database: unknown, name: string, id: string) => `${name}/${id}`,
  getDocFromServer: vi.fn(),
  getDocsFromServer: vi.fn(),
  runTransaction: vi.fn(),
}));

const database = 'database' as unknown as Firestore;
const store = new FirebaseSuppressions(database);
const at = new Date('2026-01-05T09:00:00.000Z');
const saved = { unsubscribedAt: Timestamp.fromDate(at), unsubscribedVia: 'owner' };
const unsubscribed = { unsubscribedAt: at, unsubscribedVia: 'owner' };
const snapshot = (data?: object) => ({ exists: () => data !== undefined, data: () => data });

beforeEach(() => vi.clearAllMocks());

describe('EC-006 AC-2: reading an entry', () => {
  it.each([
    ['none', undefined, undefined],
    ['a valid one', saved, unsubscribed],
    ['a damaged one', { bouncedAt: 'yesterday' }, 'damaged'],
  ])('finds %s', async (_name, data, expected) => {
    vi.mocked(getDocFromServer).mockResolvedValue(snapshot(data) as never);
    expect(await store.get('ana-id')).toEqual(expected);
    expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('suppressions/ana-id');
  });

  it('fails when it could not be read, which is not the same as no entry', async () => {
    vi.mocked(getDocFromServer).mockRejectedValue(new Error('No answer.'));
    await expect(store.get('ana-id')).rejects.toThrow('No answer.');
  });
});

describe('EC-020: reading the whole list', () => {
  it('gives every entry by customer ID, also a damaged one', async () => {
    const docs = [
      { id: 'ana-id', ...snapshot(saved) },
      { id: 'mia-id', ...snapshot({}) },
    ];
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs } as never);
    expect(await store.list()).toEqual(
      new Map<string, unknown>([
        ['ana-id', unsubscribed],
        ['mia-id', 'damaged'],
      ]),
    );
    expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('suppressions');
  });

  it('fails when it could not be read, which is not the same as an empty list', async () => {
    vi.mocked(getDocsFromServer).mockRejectedValue(new Error('No answer.'));
    await expect(store.list()).rejects.toThrow('No answer.');
  });
});

describe('changing an entry in one transaction', () => {
  const update = async (data: object | undefined, after: Suppression | undefined | 'same') => {
    const transaction = {
      get: vi.fn().mockResolvedValue(snapshot(data)),
      set: vi.fn(),
      delete: vi.fn(),
    };
    vi.mocked(runTransaction).mockImplementation((_database, change) =>
      change(transaction as never),
    );
    const change = vi.fn((entry: Suppression | 'damaged' | undefined) =>
      after === 'same' ? entry : after,
    );
    const result = await store.update('ana-id', change);
    expect(runTransaction).toHaveBeenCalledExactlyOnceWith(database, expect.any(Function));
    expect(transaction.get.mock.calls).toEqual([['suppressions/ana-id']]);
    return {
      before: change.mock.calls,
      result,
      set: transaction.set.mock.calls,
      deleted: transaction.delete.mock.calls,
    };
  };

  it('saves the changed entry', async () => {
    const both = { ...unsubscribed, bouncedAt: at };
    expect(await update(saved, both)).toEqual({
      before: [[unsubscribed]],
      result: both,
      set: [['suppressions/ana-id', both]],
      deleted: [],
    });
  });

  it('starts again once when the rules refuse, because another device may have saved', async () => {
    const refused = new FirebaseError('permission-denied', 'Refused.');
    vi.mocked(runTransaction).mockRejectedValueOnce(refused).mockResolvedValueOnce(unsubscribed);
    expect(await store.update('ana-id', (entry) => entry)).toEqual(unsubscribed);
    expect(runTransaction).toHaveBeenCalledTimes(2);

    vi.mocked(runTransaction).mockReset().mockRejectedValue(refused);
    await expect(store.update('ana-id', (entry) => entry)).rejects.toBe(refused);
    expect(runTransaction).toHaveBeenCalledTimes(2);
  });

  it.each([new FirebaseError('unavailable', 'No connection.'), new Error('Broken.')])(
    'does not start again after another failure (%#)',
    async (failure) => {
      vi.mocked(runTransaction).mockRejectedValue(failure);
      await expect(store.update('ana-id', (entry) => entry)).rejects.toBe(failure);
      expect(runTransaction).toHaveBeenCalledOnce();
    },
  );

  it('deletes an entry without reasons', async () => {
    expect(await update({ bouncedAt: Timestamp.fromDate(at) }, undefined)).toEqual({
      before: [[{ bouncedAt: at }]],
      result: undefined,
      set: [],
      deleted: [['suppressions/ana-id']],
    });
  });

  it.each([
    [undefined, undefined],
    [saved, unsubscribed],
    [{ bouncedAt: 1 }, 'damaged'],
  ])('writes nothing when nothing changes (%#)', async (data, expected) => {
    expect(await update(data, 'same')).toEqual({
      before: [[expected]],
      result: expected,
      set: [],
      deleted: [],
    });
  });
});
