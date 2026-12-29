import {
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
  type Firestore,
} from 'firebase/firestore';
import { beforeEach, expect, it, vi } from 'vitest';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { FirebaseCampaigns } from './firebase-campaigns.ts';

// Queries and paths become plain text here. tests/rules/campaigns.test.ts uses a real database.
vi.mock('firebase/firestore', () => ({
  Bytes: { fromUint8Array: (value: Uint8Array) => ({ saved: value }) },
  collection: (_database: unknown, name: string) => name,
  doc: (_database: unknown, ...path: string[]) => path.join('/'),
  where: (...condition: string[]) => condition.join(' '),
  query: (...parts: string[]) => parts.join(' where '),
  getDocFromServer: vi.fn(),
  getDocsFromServer: vi.fn(),
  runTransaction: vi.fn(),
}));

const store = new FirebaseCampaigns('database' as unknown as Firestore);
const content = {
  name: 'Spring news',
  templateId: 'spring',
  audience: {
    everyone: false,
    groupIds: [],
    customerIds: ['ana'],
    linkCodes: ['code of ana'],
    excludedGroupIds: ['summer'],
  },
};
const created = { createdBy: 'owner@example.com', createdAt: new Date('2026-01-05T09:00:00.000Z') };
const draft = { id: 'one', ...content, ...created };

beforeEach(() => vi.clearAllMocks());

/** An entry as the database gives it. Without a status, there is no such entry. */
const entry = (status?: string) =>
  ({
    id: 'one',
    exists: () => status !== undefined,
    data: () =>
      status && {
        ...content,
        ...created,
        createdAt: { toDate: () => created.createdAt },
        status,
      },
  }) as never;

/** Runs a change while the entry has this status, and returns its result and everything it does. */
const calls = async <T>(status: string | undefined, change: () => Promise<T>) => {
  const done: unknown[][] = [];
  const transaction = {
    get: (path: string) => {
      done.push(['get', path]);
      return Promise.resolve(entry(status));
    },
    set: (...values: unknown[]) => done.push(['set', ...values]),
    update: (...values: unknown[]) => done.push(['update', ...values]),
    delete: (...values: unknown[]) => done.push(['delete', ...values]),
  };
  vi.mocked(runTransaction).mockImplementation((_database, run) => run(transaction as never));
  return { result: await change(), done };
};
const read = ['get', 'campaigns/one'];

it('EC-042 AC-6: reads the counts of running campaigns only', async () => {
  const counts = { total: 10, sent: 1, failed: 1, uncertain: 1, skipped: 1 };
  vi.mocked(getDocsFromServer).mockResolvedValue({
    docs: [{ data: () => ({ status: 'running', counts }) }],
  } as never);
  expect(await store.runningCounts()).toEqual([counts]);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('campaigns where status == running');
});

it('EC-021 AC-1: saves a new campaign as a draft', async () => {
  expect((await calls(undefined, () => store.addDraft(draft))).done).toEqual([
    read,
    ['set', 'campaigns/one', { ...content, ...created, status: 'draft' }],
  ]);
});

it('EC-021: keeps who made it and when, when it was already saved', async () => {
  expect((await calls('draft', () => store.addDraft(draft))).done).toEqual([
    read,
    ['update', 'campaigns/one', content],
  ]);
});

it('EC-021: changes only the content, and only while it is a draft', async () => {
  expect(await calls('draft', () => store.replaceDraft('one', draft))).toEqual({
    result: true,
    done: [read, ['update', 'campaigns/one', content]],
  });
  for (const status of [undefined, 'running']) {
    expect(await calls(status, () => store.replaceDraft('one', content))).toEqual({
      result: false,
      done: [read],
    });
  }
});

it('EC-047 AC-6: adds a template, and in the same step chooses it only in a draft', async () => {
  const fields = { ...EMPTY_TEMPLATE, name: 'News', updatedAt: created.createdAt };
  const rose: TemplatePicture = {
    data: new Uint8Array([1]),
    type: 'image/jpeg',
    width: 10,
    height: 10,
    alt: 'A rose',
    position: 'above',
  };
  const add = () => store.addTemplate('one', { id: 'new', ...fields }, [rose]);
  const template = [
    ['set', 'templates/new', fields],
    ['set', 'templates/new/pictures/1', { ...rose, data: { saved: rose.data } }],
    ['delete', 'templates/new/pictures/2'],
    ['delete', 'templates/new/pictures/3'],
  ];
  expect(await calls('draft', add)).toEqual({
    result: true,
    done: [read, ...template, ['update', 'campaigns/one', { templateId: 'new' }]],
  });
  expect(runTransaction).toHaveBeenCalledOnce();
  for (const status of [undefined, 'running']) {
    expect(await calls(status, add)).toEqual({ result: false, done: [read, ...template] });
  }
});

it('EC-021 AC-6: deletes a draft, and does nothing when it is gone', async () => {
  expect((await calls('draft', () => store.removeDraft('one'))).done).toEqual([
    read,
    ['delete', 'campaigns/one'],
  ]);
  expect((await calls(undefined, () => store.removeDraft('one'))).done).toEqual([read]);
});

it.each([
  ['draft', draft],
  ['running', undefined],
  [undefined, undefined],
])('EC-021: gets a campaign only while it is a draft (status: %s)', async (status, expected) => {
  vi.mocked(getDocFromServer).mockResolvedValue(entry(status));
  expect(await store.getDraft('one')).toEqual(expected);
  expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('campaigns/one');
});

it('EC-021 AC-1: lists only the drafts', async () => {
  vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [entry('draft')] } as never);
  expect(await store.listDrafts()).toEqual([draft]);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('campaigns where status == draft');
});
