import {
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
  type Firestore,
} from 'firebase/firestore';
import { beforeEach, expect, it, vi } from 'vitest';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { FirebaseTemplates } from './firebase-templates.ts';

// Paths become plain text here. tests/rules/templates.test.ts uses a real database.
vi.mock('firebase/firestore', () => ({
  Bytes: { fromUint8Array: (value: Uint8Array) => ({ saved: value }) },
  collection: (_database: unknown, name: string) => name,
  doc: (_database: unknown, ...path: string[]) => path.join('/'),
  query: (...parts: string[]) => parts.join(', '),
  limit: (count: number) => `at most ${count}`,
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
const picture = (alt: string): TemplatePicture => ({
  data: new Uint8Array([alt.length]),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt,
  position: 'below',
});
const rose = picture('A rose');
const tulips = picture('Red tulips');
/** As the database holds it. */
const stored = (one: TemplatePicture) => ({ ...one, data: { saved: one.data } });

beforeEach(() => vi.clearAllMocks());

const entry = (exists: boolean) =>
  ({
    id: 'one',
    exists: () => exists,
    data: () => ({ ...fields, updatedAt: { toDate: () => fields.updatedAt } }),
  }) as never;
const pictureEntry = (one: TemplatePicture | undefined) => ({
  exists: () => one !== undefined,
  data: () => ({ ...one, data: { toUint8Array: () => one!.data } }),
});

/** Runs a change on a database with these entries, and returns its result and everything it does. */
const calls = async <T>(entries: Record<string, unknown>, change: () => Promise<T>) => {
  const done: unknown[][] = [];
  const transaction = {
    get: (path: string) => {
      done.push(['get', path]);
      return Promise.resolve(entries[path] ?? entry(false));
    },
    set: (...values: unknown[]) => done.push(['set', ...values]),
    delete: (...values: unknown[]) => done.push(['delete', ...values]),
  };
  vi.mocked(runTransaction).mockImplementation((_database, run) => run(transaction as never));
  const result = await change();
  // One transaction is one step.
  expect(runTransaction).toHaveBeenCalledExactlyOnceWith(database, expect.any(Function));
  return { result, done };
};

it('EC-016 AC-1: saves a new template under its own ID, also when this runs again', async () => {
  expect((await calls({}, () => store.add(spring, []))).done).toEqual([
    ['set', 'templates/one', fields],
    ['delete', 'templates/one/pictures/1'],
    ['delete', 'templates/one/pictures/2'],
    ['delete', 'templates/one/pictures/3'],
  ]);
});

it('EC-040 AC-1: saves the pictures in their order, in the same step as the text', async () => {
  expect((await calls({}, () => store.add(spring, [rose, tulips, rose]))).done).toEqual([
    ['set', 'templates/one', fields],
    ['set', 'templates/one/pictures/1', stored(rose)],
    ['set', 'templates/one/pictures/2', stored(tulips)],
    ['set', 'templates/one/pictures/3', stored(rose)],
  ]);
});

it('EC-016, EC-040 AC-6: replaces a template only while it exists, and deletes unused pictures', async () => {
  const exists = { 'templates/one': entry(true) };
  expect(await calls(exists, () => store.replace(spring, [tulips]))).toEqual({
    result: true,
    done: [
      ['get', 'templates/one'],
      ['set', 'templates/one', fields],
      ['set', 'templates/one/pictures/1', stored(tulips)],
      ['delete', 'templates/one/pictures/2'],
      ['delete', 'templates/one/pictures/3'],
    ],
  });
  vi.clearAllMocks();
  expect(await calls({}, () => store.replace(spring, [tulips]))).toEqual({
    result: false,
    done: [['get', 'templates/one']],
  });
});

it('EC-016 AC-3, EC-040 AC-6: deletes a template and its pictures in one step', async () => {
  expect((await calls({}, () => store.remove('one'))).done).toEqual([
    ['delete', 'templates/one'],
    ['delete', 'templates/one/pictures/1'],
    ['delete', 'templates/one/pictures/2'],
    ['delete', 'templates/one/pictures/3'],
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

it('EC-040: gets a template with its pictures in one step', async () => {
  const entries = {
    'templates/one': entry(true),
    'templates/one/pictures/1': pictureEntry(rose),
    'templates/one/pictures/2': pictureEntry(tulips),
    'templates/one/pictures/3': pictureEntry(undefined),
  };
  expect((await calls(entries, () => store.getWithPictures('one'))).result).toEqual({
    template: spring,
    pictures: [rose, tulips],
  });
  vi.clearAllMocks();
  expect(await calls({}, () => store.getWithPictures('one'))).toEqual({
    result: undefined,
    done: [['get', 'templates/one']],
  });
});

it.each([
  [[entry(true)], true],
  [[], false],
])('EC-037 AC-5: reads one template to know whether there is any', async (docs, expected) => {
  vi.mocked(getDocsFromServer).mockResolvedValue({ docs } as never);
  expect(await store.hasAny()).toBe(expected);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('templates, at most 1');
});

it('EC-040: lists all templates without reading a picture', async () => {
  vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [entry(true)] } as never);
  expect(await store.list()).toEqual([spring]);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('templates');
  expect(getDocFromServer).not.toHaveBeenCalled();
  expect(runTransaction).not.toHaveBeenCalled();
});
