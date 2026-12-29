import { onSnapshot, runTransaction, type Firestore } from 'firebase/firestore';
import { beforeEach, expect, it, vi } from 'vitest';
import type { NewTestEmail } from '../modules/sending/test-email.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { FirebaseTestEmails } from './firebase-test-emails.ts';

// Paths become plain text here. tests/rules/test-emails.test.ts uses a real database.
vi.mock('firebase/firestore', () => ({
  Bytes: { fromUint8Array: (value: Uint8Array) => ({ saved: value }) },
  doc: (_database: unknown, ...path: string[]) => path.join('/'),
  onSnapshot: vi.fn(),
  runTransaction: vi.fn(),
  serverTimestamp: () => 'now',
}));
beforeEach(() => vi.clearAllMocks());

const database = 'database' as unknown as Firestore;
const store = new FirebaseTestEmails(database);
const test = { to: 'owner@example.com', status: 'waiting', pictureCount: 1 } as NewTestEmail;
const rose: TemplatePicture = {
  ...{ data: new Uint8Array([1]), type: 'image/jpeg', width: 10, height: 10 },
  ...{ alt: 'A rose', position: 'below' },
};
const entry = (status?: string) => ({
  exists: () => status !== undefined,
  data: () => ({ status }),
});

/** Asks in a database where the tests of this content have these statuses. */
const ask = async (...statuses: string[]) => {
  const done: unknown[][] = [];
  const transaction = {
    get: (path: string) => {
      done.push(['get', path]);
      return Promise.resolve(entry(statuses[Number(path.split('-')[1]) - 1]));
    },
    set: (...values: unknown[]) => done.push(['set', ...values]),
  };
  vi.mocked(runTransaction).mockImplementation((_database, run) => run(transaction as never));
  const id = await store.request('abc', test, [rose]);
  expect(runTransaction).toHaveBeenCalledExactlyOnceWith(database, expect.any(Function));
  return { id, done };
};

it('EC-030: saves a test and its pictures in one step', async () => {
  expect(await ask()).toEqual({
    id: 'abc-1',
    done: [
      ['get', 'testEmails/abc-1'],
      ['set', 'testEmails/abc-1', { ...test, requestedAt: 'now' }],
      ['set', 'testEmails/abc-1/pictures/1', { ...rose, data: { saved: rose.data } }],
    ],
  });
});

it.each(['waiting', 'sending'])('EC-030: saves nothing while one is "%s"', async (status) => {
  expect(await ask('sent', status)).toEqual({
    id: 'abc-2',
    done: [
      ['get', 'testEmails/abc-1'],
      ['get', 'testEmails/abc-2'],
    ],
  });
});

it('EC-030: uses the next number when the earlier ones have a final status', async () => {
  const { id, done } = await ask('sent', 'failed', 'uncertain');
  expect(id).toBe('abc-4');
  expect(done.filter(([kind]) => kind === 'set').map(([, path]) => path)).toEqual([
    'testEmails/abc-4',
    'testEmails/abc-4/pictures/1',
  ]);
});

it('EC-030: watches one test until it is told to stop', () => {
  const stop = vi.fn();
  vi.mocked(onSnapshot).mockReturnValue(stop);
  const [onStatus, onError] = [vi.fn(), vi.fn()];
  expect(store.watch('abc-1', onStatus, onError)).toBe(stop);
  expect(onSnapshot).toHaveBeenCalledExactlyOnceWith(
    'testEmails/abc-1',
    expect.any(Function),
    onError,
  );
  const onEntry = vi.mocked(onSnapshot).mock.calls[0]![1] as unknown as (one: object) => void;
  onEntry(entry());
  expect(onStatus).not.toHaveBeenCalled();
  onEntry(entry('sent'));
  expect(onStatus).toHaveBeenCalledExactlyOnceWith({ status: 'sent' });
});
