import {
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
  type Firestore,
} from 'firebase/firestore';
import { beforeEach, expect, it, vi } from 'vitest';
import { FirebaseTemplates } from './firebase-templates.ts';

// Paths become plain text here. tests/rules/templates.test.ts uses a real database.
vi.mock('firebase/firestore', () => ({
  collection: (_database: unknown, name: string) => name,
  doc: (_database: unknown, name: string, id: string) => `${name}/${id}`,
  getDocFromServer: vi.fn(),
  getDocsFromServer: vi.fn(),
  runTransaction: vi.fn(),
}));

const database = 'database' as unknown as Firestore;
const store = new FirebaseTemplates(database);
const fields = {
  name: 'Spring news',
  subject: 'Hello',
  heading: '',
  text: 'Hi',
  buttonLabel: '',
  buttonUrl: '',
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
  updatedAt: new Date('2026-01-05T09:00:00.000Z'),
};
const spring = { id: 'one', ...fields };

beforeEach(() => vi.clearAllMocks());

/** Runs a change on a database with or without the template, and returns what it writes. */
const writes = async <T>(exists: boolean, change: () => Promise<T>) => {
  const calls: unknown[][] = [];
  const transaction = {
    get: (path: string) => {
      calls.push(['get', path]);
      return Promise.resolve({ exists: () => exists });
    },
    set: (...values: unknown[]) => calls.push(['set', ...values]),
    delete: (...values: unknown[]) => calls.push(['delete', ...values]),
  };
  vi.mocked(runTransaction).mockImplementation((_database, run) => run(transaction as never));
  const result = await change();
  expect(runTransaction).toHaveBeenCalledExactlyOnceWith(database, expect.any(Function));
  return { result, calls };
};
const entry = (exists: boolean) =>
  ({
    id: 'one',
    exists: () => exists,
    data: () => ({ ...fields, updatedAt: { toDate: () => fields.updatedAt } }),
  }) as never;

it('EC-016 AC-1: saves a new template under its own ID, also when this runs again', async () => {
  expect((await writes(false, () => store.add(spring))).calls).toEqual([
    ['set', 'templates/one', fields],
  ]);
});

it('EC-016: replaces a template only while it exists', async () => {
  expect(await writes(true, () => store.replace(spring))).toEqual({
    result: true,
    calls: [
      ['get', 'templates/one'],
      ['set', 'templates/one', fields],
    ],
  });
  vi.clearAllMocks();
  expect(await writes(false, () => store.replace(spring))).toEqual({
    result: false,
    calls: [['get', 'templates/one']],
  });
});

it('EC-016 AC-3: deletes a template', async () => {
  expect((await writes(true, () => store.remove('one'))).calls).toEqual([
    ['delete', 'templates/one'],
  ]);
});

it.each([
  [true, spring],
  [false, undefined],
])('gets one template (exists: %s)', async (exists, expected) => {
  vi.mocked(getDocFromServer).mockResolvedValue(entry(exists));
  expect(await store.get('one')).toEqual(expected);
  expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('templates/one');
});

it('lists all templates', async () => {
  vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [entry(true)] } as never);
  expect(await store.list()).toEqual([spring]);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('templates');
});
