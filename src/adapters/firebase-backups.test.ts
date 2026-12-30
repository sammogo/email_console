import {
  Bytes,
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
  serverTimestamp,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';
import { beforeEach, expect, it, vi } from 'vitest';
import { fakeError } from './fakes/fake-error.ts';
import { FirebaseBackups } from './firebase-backups.ts';

// Queries become plain lists here. tests/rules/backup.test.ts uses a real database.
vi.mock('firebase/firestore', async (original) => ({
  ...(await original<typeof import('firebase/firestore')>()),
  collection: (_database: unknown, path: string) => path,
  doc: (_database: unknown, path: string) => path,
  documentId: () => 'the ID',
  query: (...parts: unknown[]) => parts,
  orderBy: (field: string) => `by ${field}`,
  startAfter: (...values: unknown[]) => `after ${values.join(', ')}`,
  limit: (count: number) => `limit ${count}`,
  getCountFromServer: vi.fn(),
  getDocFromServer: vi.fn(),
  getDocsFromServer: vi.fn(),
  runTransaction: vi.fn(),
}));

const backups = new FirebaseBackups('database' as unknown as Firestore);
const RECIPIENTS = 'campaigns/a/recipients';

beforeEach(() => vi.clearAllMocks());

it('EC-034: counts a collection', async () => {
  vi.mocked(getCountFromServer).mockResolvedValue({ data: () => ({ count: 7 }) } as never);
  expect(await backups.count(RECIPIENTS)).toBe(7);
  expect(getCountFromServer).toHaveBeenCalledExactlyOnceWith(RECIPIENTS);
});

it('EC-034 AC-2: reads a page, with dates and bytes at any depth', async () => {
  const time = new Timestamp(1_767_604_000, 123_456_000);
  const date = new Date(1_767_604_000_123);
  const data = {
    ...{ name: 'Ana', count: 2, isNew: true, nothing: null, at: time },
    picture: Bytes.fromUint8Array(new Uint8Array([0, 255])),
    template: { updatedAt: time, texts: ['a', { at: time }] },
  };
  vi.mocked(getDocsFromServer).mockResolvedValue({
    docs: [{ ref: { path: `${RECIPIENTS}/ana` }, data: () => data }],
  } as never);
  expect(await backups.readPage({ collection: RECIPIENTS, limit: 5 })).toEqual([
    {
      path: `${RECIPIENTS}/ana`,
      data: {
        ...{ name: 'Ana', count: 2, isNew: true, nothing: null, at: date },
        picture: new Uint8Array([0, 255]),
        template: { updatedAt: date, texts: ['a', { at: date }] },
      },
    },
  ]);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith([RECIPIENTS, 'by the ID', 'limit 5']);
  expect(getCountFromServer).not.toHaveBeenCalled();
});

it.each([
  ['the ID', {}, ['by the ID', 'after ana']],
  ['a field', { orderBy: 'linkCode' }, ['by linkCode', 'by the ID', 'after ab, ana']],
])('EC-034: continues after the last record in the order of %s', async (_name, order, parts) => {
  vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [] } as never);
  const after = { path: 'customers/ana', data: { linkCode: 'ab' } };
  expect(await backups.readPage({ collection: 'customers', limit: 5, after, ...order })).toEqual(
    [],
  );
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith(['customers', ...parts, 'limit 5']);
});

it('EC-034 AC-4: a failed page names the free limit when that is the cause', async () => {
  const page = { collection: 'customers', limit: 5 };
  vi.mocked(getDocsFromServer).mockRejectedValue(fakeError('unavailable'));
  vi.mocked(getCountFromServer).mockRejectedValue(fakeError('resource-exhausted'));
  await expect(backups.readPage(page)).rejects.toMatchObject({ code: 'resource-exhausted' });
  expect(getCountFromServer).toHaveBeenCalledExactlyOnceWith(['customers', 'limit 1']);

  vi.mocked(getCountFromServer).mockResolvedValue({ data: () => ({ count: 1 }) } as never);
  await expect(backups.readPage(page)).rejects.toMatchObject({ code: 'unavailable' });
});

it('EC-035: reads and saves in one step, with dates as Date', async () => {
  const saved = new Map<string, unknown>([
    ['customers/ana', { createdAt: Timestamp.fromMillis(5), groupIds: ['a'] }],
  ]);
  const transaction = {
    get: vi.fn((path: string) => Promise.resolve({ data: () => saved.get(path) })),
    set: vi.fn(),
    delete: vi.fn(),
  };
  vi.mocked(runTransaction).mockImplementation((_database, work) => work(transaction as never));
  const result = await backups.change(async (step) => {
    const found = [await step.read('customers/ana'), await step.read('customers/bea')];
    step.save('customers/bea', { createdAt: new Date(7) });
    step.remove('groupNames/old');
    return found;
  });
  expect(result).toEqual([{ createdAt: new Date(5), groupIds: ['a'] }, undefined]);
  expect(transaction.set).toHaveBeenCalledExactlyOnceWith('customers/bea', {
    createdAt: new Date(7),
  });
  expect(transaction.delete).toHaveBeenCalledExactlyOnceWith('groupNames/old');
});

it('EC-046: saves pictures as bytes, and a field with the time of the database', async () => {
  const transaction = { set: vi.fn() };
  vi.mocked(runTransaction).mockImplementation((_database, work) => work(transaction as never));
  const bytes = new Uint8Array([0, 128, 255]);
  await backups.change((step) => {
    step.save('templates/a/pictures/1', { data: bytes, alt: 'A rose' });
    step.saveWithTime('erasures/ab', { done: false }, 'requestedAt');
    return Promise.resolve();
  });
  expect(transaction.set.mock.calls).toEqual([
    ['templates/a/pictures/1', { data: Bytes.fromUint8Array(bytes), alt: 'A rose' }],
    ['erasures/ab', { done: false, requestedAt: serverTimestamp() }],
  ]);
});

it('EC-034: reads one record, which can be missing', async () => {
  vi.mocked(getDocFromServer).mockResolvedValue({ data: () => ({ dailyLimit: 50 }) } as never);
  expect(await backups.read('settings/sending')).toEqual({
    path: 'settings/sending',
    data: { dailyLimit: 50 },
  });
  expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('settings/sending');
  vi.mocked(getDocFromServer).mockResolvedValue({ data: () => undefined } as never);
  expect(await backups.read('settings/business')).toBeUndefined();
});
