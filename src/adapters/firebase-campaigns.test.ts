import {
  Bytes,
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  onSnapshot,
  runTransaction,
  type Firestore,
} from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { FirebaseCampaigns } from './firebase-campaigns.ts';

// Queries and paths become plain text here. tests/rules/campaigns.test.ts uses a real database.
vi.mock('firebase/firestore', () => ({
  Bytes: class Bytes {
    saved: Uint8Array;
    constructor(value: Uint8Array) {
      this.saved = value;
    }
    static fromUint8Array(value: Uint8Array) {
      return new Bytes(value);
    }
    toUint8Array() {
      return this.saved;
    }
  },
  collection: (_database: unknown, ...path: string[]) => path.join('/'),
  // The parent is the database or a collection.
  doc: (parent: string, ...path: string[]) =>
    (parent === 'database' ? path : [parent, ...path]).join('/'),
  deleteField: () => 'no value',
  serverTimestamp: () => 'time of the database',
  where: (...condition: string[]) => condition.join(' '),
  query: (...parts: string[]) => parts.join(' where '),
  documentId: () => 'ID',
  orderBy: (...order: string[]) => `sorted by ${order.join(' ')}`,
  startAfter: (last: string | { id: string }) =>
    typeof last === 'string' ? `after ${last}` : `after the entry ${last.id}`,
  limit: (count: number) => `at most ${count}`,
  onSnapshot: vi.fn(),
  getCountFromServer: vi.fn(),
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
const rose: TemplatePicture = {
  data: new Uint8Array([1]),
  type: 'image/jpeg',
  width: 10,
  height: 10,
  alt: 'A rose',
  position: 'above',
};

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
        ...(status !== 'draft' && { attemptId: 'mine' }),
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

it('EC-037 AC-4, AC-5: reads only a few running and paused campaigns', async () => {
  const find = async (atMost: number, ...answers: [status: string, ...ids: string[]][]) => {
    vi.mocked(getDocsFromServer).mockClear();
    for (const [status, ...ids] of answers) {
      const docs = ids.map((id) => ({ id, data: () => ({ status }) }));
      vi.mocked(getDocsFromServer).mockResolvedValueOnce({ docs } as never);
    }
    const { campaigns, isMore } = await store.listCurrent(atMost);
    const queries = vi.mocked(getDocsFromServer).mock.calls.map(([query]) => query);
    return { found: campaigns.map(({ id, status }) => `${id} ${status}`), isMore, queries };
  };
  const running = (count: number) => `campaigns where status == running where at most ${count}`;
  const paused = (count: number) => `campaigns where status == paused where at most ${count}`;
  expect(await find(4, ['running', 'a'], ['paused', 'b'])).toEqual({
    ...{ found: ['a running', 'b paused'], isMore: false },
    queries: [running(4), paused(3)],
  });
  // No place is left for the paused ones.
  expect(await find(2, ['running', 'a', 'b'])).toEqual({
    ...{ found: ['a running', 'b running'], isMore: true },
    queries: [running(2)],
  });
  // Finding nothing costs a read too.
  expect(await find(3, ['running'], ['paused', 'a', 'b'])).toEqual({
    ...{ found: ['a paused', 'b paused'], isMore: true },
    queries: [running(3), paused(2)],
  });
  // The owner paused "a" between the two queries.
  expect(await find(5, ['running', 'a', 'b'], ['paused', 'a'])).toEqual({
    ...{ found: ['b running', 'a paused'], isMore: false },
    queries: [running(5), paused(3)],
  });
});

it('EC-037 AC-5: reads only the last confirmed campaign, also with a new or damaged status', async () => {
  const counts = { total: 3, sent: 1, failed: 0, uncertain: 0, skipped: 0 };
  const find = (...docs: object[]) => {
    vi.mocked(getDocsFromServer).mockResolvedValueOnce({ docs } as never);
    return store.lastConfirmed();
  };
  const data = { name: 'May sale', status: 'a new status', counts };
  expect(await find({ id: 'one', data: () => data })).toEqual({ id: 'one', ...data });
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith(
    'campaigns where sorted by confirmedAt desc where at most 1',
  );
  expect(await find({ id: 'two', data: () => ({}) })).toEqual({
    ...{ id: 'two', name: '', status: '' },
    counts: { ...counts, total: 0, sent: 0 },
  });
  expect(await find()).toBeUndefined();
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

it('EC-044 AC-2: makes the pictures equal to the list, only as the current attempt', async () => {
  const save = (pictures: TemplatePicture[], attemptId = 'mine') =>
    store.savePictures('one', attemptId, pictures);
  const progress = { attemptId: 'mine', progressAt: 'time of the database' };
  const tulip = { ...rose, alt: 'A tulip', data: new Uint8Array([2]) };
  expect(await calls('preparing', () => save([rose, tulip]))).toEqual({
    result: true,
    done: [
      read,
      ['set', 'campaigns/one/pictures/1', { ...rose, data: { saved: rose.data } }],
      ['set', 'campaigns/one/pictures/2', { ...tulip, data: { saved: tulip.data } }],
      ['delete', 'campaigns/one/pictures/3'],
      ['update', 'campaigns/one', progress],
    ],
  });
  // Also without pictures, because a stopped attempt can have left some.
  expect((await calls('preparing', () => save([]))).done).toEqual([
    read,
    ...[1, 2, 3].map((number) => ['delete', `campaigns/one/pictures/${number}`]),
    ['update', 'campaigns/one', progress],
  ]);
  for (const status of [undefined, 'draft', 'running']) {
    expect(await calls(status, () => save([rose]))).toEqual({ result: false, done: [read] });
  }
  const old = await calls('preparing', () => save([rose], 'old'));
  expect(old).toEqual({ result: false, done: [read] });
});

it.each([
  ['damaged-pictures', { problem: 'damaged-pictures' }],
  [null, {}],
  ['something new', {}],
])('EC-044 AC-6: gets the problem of a campaign (%s)', async (problem, expected) => {
  const data = () => ({ status: 'running', problem });
  vi.mocked(getDocFromServer).mockResolvedValue({ id: 'one', data } as never);
  const { problem: found } = (await store.getCampaign('one')) as { problem?: string };
  expect(found === undefined ? {} : { problem: found }).toEqual(expected);
});

it('EC-021 AC-6: deletes a draft with leftover pictures, and does nothing when it is gone', async () => {
  expect((await calls('draft', () => store.removeDraft('one'))).done).toEqual([
    read,
    ['delete', 'campaigns/one'],
    ...[1, 2, 3].map((number) => ['delete', `campaigns/one/pictures/${number}`]),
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

const NOT_MINE = [undefined, 'draft', 'running'];
const shared = { id: 'one', name: 'Spring news', createdAt: created.createdAt };

it('EC-024 AC-5: starts to prepare a draft only while it is unchanged', async () => {
  const start = (isUnchanged: boolean, attemptId = 'mine') =>
    store.startAttempt('one', attemptId, (saved) => {
      expect(saved).toEqual(draft);
      return isUnchanged;
    });
  const started = { status: 'preparing', attemptId: 'mine', progressAt: 'time of the database' };
  expect(await calls('draft', () => start(true))).toEqual({
    result: 'started',
    done: [read, ['update', 'campaigns/one', started]],
  });
  expect(await calls('draft', () => start(false))).toEqual({ result: 'changed', done: [read] });
  // The answer to the same attempt was lost.
  expect(await calls('preparing', () => start(true))).toEqual({ result: 'started', done: [read] });
  const other = await calls('preparing', () => start(true, 'other'));
  expect(other).toEqual({ result: 'not-a-draft', done: [read] });
  for (const status of [undefined, 'running']) {
    const { result, done } = await calls(status, () => start(true));
    expect([result, done]).toEqual(['not-a-draft', [read]]);
  }
});

it('EC-024 AC-5: changes the list only as the current attempt, and shows its progress', async () => {
  const ana = {
    email: 'ana@example.com',
    firstName: 'Ana',
    lastName: '',
    linkCode: 'code of ana',
    status: 'waiting' as const,
    attempts: 0,
  };
  const change = (attemptId = 'mine') =>
    store.changeRecipients('one', attemptId, { save: [{ id: 'ana', ...ana }], remove: ['bea'] });
  expect(await calls('preparing', change)).toEqual({
    result: true,
    done: [
      read,
      ['delete', 'campaigns/one/recipients/bea'],
      ['set', 'campaigns/one/recipients/ana', { ...ana, attemptId: 'mine' }],
      ['update', 'campaigns/one', { attemptId: 'mine', progressAt: 'time of the database' }],
    ],
  });
  for (const status of NOT_MINE) {
    expect(await calls(status, change)).toEqual({ result: false, done: [read] });
  }
  const old = await calls('preparing', () => change('old'));
  expect(old).toEqual({ result: false, done: [read] });
});

it('EC-024 AC-5: finishes only the current attempt', async () => {
  const frozen = {
    template: { ...EMPTY_TEMPLATE, updatedAt: created.createdAt },
    details: { name: 'Example Shop', address: '', email: '', phone: '' },
    counts: { total: 1, sent: 0, failed: 0, uncertain: 0, skipped: 0 },
    pictureCount: 0,
    confirmedBy: 'owner@example.com',
  };
  const finish = (attemptId = 'mine') => store.finishAttempt('one', attemptId, frozen);
  const running = {
    ...frozen,
    status: 'running',
    attemptId: 'mine',
    progressAt: 'no value',
    confirmedAt: 'time of the database',
  };
  expect(await calls('preparing', finish)).toEqual({
    result: true,
    done: [read, ['update', 'campaigns/one', running]],
  });
  for (const status of NOT_MINE) {
    expect(await calls(status, finish)).toEqual({ result: false, done: [read] });
  }
  const old = await calls('preparing', () => finish('old'));
  expect(old).toEqual({ result: false, done: [read] });
});

it('EC-024 AC-3: makes a stopped campaign a draft again, without its attempt', async () => {
  const release = () => store.releaseStopped('one');
  const change = { status: 'draft', attemptId: 'no value', progressAt: 'no value' };
  expect(await calls('preparing', release)).toEqual({
    result: true,
    done: [read, ['update', 'campaigns/one', change]],
  });
  expect(await calls('draft', release)).toEqual({ result: true, done: [read] });
  for (const status of [undefined, 'running']) {
    expect(await calls(status, release)).toEqual({ result: false, done: [read] });
  }
});

it('EC-024 AC-4: lists everybody who is saved, and removes leftovers only from a draft', async () => {
  vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [{ id: 'ana' }, { id: 'bea' }] } as never);
  expect(await store.listRecipientIds('one')).toEqual(['ana', 'bea']);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('campaigns/one/recipients');
  const remove = () => store.removeLeftovers('one', ['ana', 'bea']);
  expect((await calls('draft', remove)).done).toEqual([
    read,
    ['delete', 'campaigns/one/recipients/ana'],
    ['delete', 'campaigns/one/recipients/bea'],
  ]);
  for (const status of [undefined, 'preparing', 'running']) {
    expect((await calls(status, remove)).done).toEqual([read]);
  }
});

it.each([
  ['draft', { ...shared, status: 'draft' }],
  ['preparing', { ...shared, status: 'preparing', attemptId: 'mine' }],
  ['another status', undefined],
  [undefined, undefined],
])('EC-024: gets a campaign with its status (%s)', async (status, expected) => {
  vi.mocked(getDocFromServer).mockResolvedValue(entry(status));
  expect(await store.getCampaign('one')).toEqual(expected);
  expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('campaigns/one');
});

it('EC-024 AC-1: lists all campaigns, also a damaged one', async () => {
  const counts = { total: 3, sent: 0, failed: 0, uncertain: 0, skipped: 0 };
  const confirmedAt = new Date('2026-01-05T10:00:00.000Z');
  const running = {
    ...shared,
    createdAt: { toDate: () => created.createdAt },
    status: 'running',
    attemptId: 'mine',
    template: { subject: 'Hello' },
    counts,
    confirmedBy: 'owner@example.com',
    confirmedAt: { toDate: () => confirmedAt },
  };
  const docs = [
    entry('draft'),
    { id: 'one', data: () => running },
    { id: 'two', data: () => ({ status: 'running' }) },
  ];
  vi.mocked(getDocsFromServer).mockResolvedValue({ docs } as never);
  expect(await store.listCampaigns()).toEqual([
    { ...shared, status: 'draft' },
    {
      ...shared,
      status: 'running',
      attemptId: 'mine',
      subject: 'Hello',
      counts,
      confirmedBy: 'owner@example.com',
      confirmedAt,
    },
    {
      id: 'two',
      name: '',
      createdAt: new Date(0),
      status: 'running',
      attemptId: '',
      subject: '',
      counts: { ...counts, total: 0 },
      confirmedBy: '',
      confirmedAt: new Date(0),
    },
  ]);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith(
    'campaigns where status in draft,preparing,running,paused,cancelled,finished',
  );
});

it('EC-032: reads the counts of paused campaigns only', async () => {
  const counts = { total: 10, sent: 1, failed: 1, uncertain: 1, skipped: 1 };
  vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [{ data: () => ({ counts }) }] } as never);
  expect(await store.pausedCounts()).toEqual([counts]);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('campaigns where status == paused');
});

it('EC-032: changes only the status, and only from the given ones', async () => {
  const cancel = () => store.changeStatus('one', ['running', 'paused'], 'cancelled');
  for (const status of ['running', 'paused']) {
    expect(await calls(status, cancel)).toEqual({
      result: 'cancelled',
      done: [read, ['update', 'campaigns/one', { status: 'cancelled' }]],
    });
  }
  for (const status of ['cancelled', 'finished', 'draft', undefined]) {
    expect(await calls(status, cancel)).toEqual({ result: status, done: [read] });
  }
});

it.each(['paused', 'cancelled'])('EC-032: gets a campaign that is %s', async (status) => {
  const counts = { total: 3, sent: 1, failed: 0, uncertain: 0, skipped: 0 };
  const data = () => ({ status, counts });
  vi.mocked(getDocFromServer).mockResolvedValue({ id: 'one', data } as never);
  expect(await store.getCampaign('one')).toMatchObject({ id: 'one', status, counts });
});

it('EC-031 AC-2: follows a campaign', () => {
  const onValue = vi.fn();
  store.watchCampaign('one', { onValue, onError: vi.fn() });
  const [path, , next] = vi.mocked(onSnapshot).mock.lastCall as unknown as [
    string,
    object,
    (snapshot: unknown) => void,
  ];
  expect(path).toBe('campaigns/one');
  const metadata = { fromCache: false };
  next({ ...(entry('draft') as object), metadata });
  next({ ...(entry('another status') as object), metadata });
  expect(onValue.mock.calls).toEqual([
    [{ ...shared, status: 'draft' }, true],
    [undefined, true],
  ]);
});

it('EC-031 AC-3, AC-7: reads at most 50 recipients with one result, without an index', async () => {
  const saved = { email: 'ana@example.com', firstName: 'Ana', lastName: 'Example' };
  vi.mocked(getDocsFromServer).mockResolvedValue({
    docs: [
      { id: 'ana', data: () => ({ ...saved, reason: 'bounced', linkCode: 'secret' }) },
      { id: 'bea', data: () => ({ email: 1, reason: 2, isErased: 'yes' }) },
      // EC-045: a deleted customer.
      { id: 'cleo', data: () => ({ email: '', reason: 'bounced', isErased: true }) },
    ],
  } as never);
  const nothing = { email: '', firstName: '', lastName: '' };
  expect(await store.listResults('one', 'skipped')).toEqual([
    { id: 'ana', ...saved, reason: 'bounced' },
    { id: 'bea', ...nothing, reason: undefined },
    { id: 'cleo', ...nothing, reason: 'bounced', isErased: true },
  ]);
  const first = 'campaigns/one/recipients where status == skipped where sorted by ID';
  expect(getDocsFromServer).toHaveBeenLastCalledWith(`${first} where at most 50`);
  await store.listResults('one', 'skipped', 'bea');
  expect(getDocsFromServer).toHaveBeenLastCalledWith(`${first} where after bea where at most 50`);
});

describe('EC-033: the history', () => {
  const time = (value: string) => ({ toDate: () => new Date(value) });
  /** Some confirmed campaigns, with the numbers from `first` on as their IDs. */
  const confirmed = (first: number, count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${first + index}`,
      data: () => ({ status: 'finished', confirmedAt: time('2026-01-05T09:00:00.000Z') }),
    }));
  const answer = (docs: object[], isMore: boolean) => {
    vi.mocked(getDocsFromServer).mockResolvedValueOnce({ docs } as never);
    const data = () => ({ count: isMore ? 1 : 0 });
    vi.mocked(getCountFromServer).mockResolvedValueOnce({ data } as never);
  };
  const HISTORY = 'campaigns where sorted by confirmedAt desc where sorted by ID desc';

  it('AC-5: reads 20 of 60, and each next page after the last entry of the one before', async () => {
    answer(confirmed(1, 20), true);
    answer(confirmed(21, 20), true);
    answer(confirmed(41, 20), false);
    const first = await store.listHistory();
    expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith(`${HISTORY} where at most 20`);
    const second = await first.next!();
    const third = await second.next!();
    const ids = [first, second, third].flatMap(({ campaigns }) => campaigns.map(({ id }) => id));
    expect(ids).toEqual(Array.from({ length: 60 }, (_, index) => `${index + 1}`));
    expect(third.next).toBeUndefined();
    expect(vi.mocked(getDocsFromServer).mock.calls).toEqual([
      [`${HISTORY} where at most 20`],
      [`${HISTORY} where after the entry 20 where at most 20`],
      [`${HISTORY} where after the entry 40 where at most 20`],
    ]);
    // It only asks whether there is one more.
    expect(vi.mocked(getCountFromServer).mock.calls).toEqual([
      [`${HISTORY} where after the entry 20 where at most 1`],
      [`${HISTORY} where after the entry 40 where at most 1`],
      [`${HISTORY} where after the entry 60 where at most 1`],
    ]);
  });

  it('AC-5: has no next page, and counts nothing, when a page is not full', async () => {
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs: confirmed(1, 19) } as never);
    const page = await store.listHistory();
    expect([page.campaigns.length, page.unreadable, page.next]).toEqual([19, 0, undefined]);
    expect(getCountFromServer).not.toHaveBeenCalled();
  });

  it('counts damaged entries, and still shows the others', async () => {
    const entries = [
      { status: 'finished', confirmedAt: 'yesterday', finishedAt: 5, counts: 7, template: null },
      { status: 'something new' },
      { status: 'draft' },
      { status: 'cancelled', confirmedAt: null },
    ].map((data, index) => ({ id: `${index}`, data: () => data }));
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs: entries } as never);
    const { campaigns, unreadable } = await store.listHistory();
    expect(unreadable).toBe(2);
    expect(campaigns.map(({ id, confirmedAt }) => [id, confirmedAt])).toEqual([
      ['0', new Date(0)],
      ['3', new Date(0)],
    ]);
    expect(campaigns.map((one) => 'finishedAt' in one || 'email' in one)).toEqual([false, false]);
  });

  it('fails with the reason that counting gives, or else with its own', async () => {
    const [lost, used] = [new Error('unavailable'), new Error('resource-exhausted')];
    vi.mocked(getDocsFromServer).mockRejectedValue(lost);
    vi.mocked(getCountFromServer).mockRejectedValueOnce(used);
    await expect(store.listHistory()).rejects.toBe(used);
    expect(getCountFromServer).toHaveBeenCalledExactlyOnceWith(`${HISTORY} where at most 1`);
    vi.mocked(getCountFromServer).mockResolvedValueOnce({} as never);
    await expect(store.listHistory()).rejects.toBe(lost);
  });

  it('AC-1, AC-3: gets the finish date and the email as it was confirmed', async () => {
    const email = {
      template: { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'We have news.' },
      details: { name: 'Example Shop', address: '1 Main Street', email: '', phone: '555-0100' },
      pictureCount: 2,
    };
    const finishedAt = time('2026-01-06T10:00:00.000Z');
    const data = () => ({ status: 'finished', finishedAt, ...email });
    vi.mocked(getDocFromServer).mockResolvedValue({ id: 'one', data } as never);
    const campaign = await store.getCampaign('one');
    expect(campaign).toMatchObject({ finishedAt: new Date('2026-01-06T10:00:00.000Z') });
    expect((campaign as { email?: object }).email).toEqual(email);
  });

  it('AC-3: reads as many pictures as were confirmed, in their order', async () => {
    const { data, ...fields } = rose;
    const saved: Record<string, object | undefined> = {
      'campaigns/one/pictures/1': { ...fields, data: Bytes.fromUint8Array(data) },
      // Damaged.
      'campaigns/one/pictures/2': { ...fields, data: 'AAAA' },
    };
    vi.mocked(getDocFromServer).mockImplementation((path) =>
      Promise.resolve({ data: () => saved[path as unknown as string] } as never),
    );
    expect(await store.getPictures('one', 3)).toEqual([rose, undefined, undefined]);
    expect(vi.mocked(getDocFromServer).mock.calls).toEqual(
      [1, 2, 3].map((number) => [`campaigns/one/pictures/${number}`]),
    );
    expect(await store.getPictures('one', 0)).toEqual([]);
    expect(getDocFromServer).toHaveBeenCalledTimes(3);
  });
});

it('EC-027: gets a finished campaign with its counts', async () => {
  const counts = { total: 3, sent: 1, failed: 1, uncertain: 1, skipped: 0 };
  const data = () => ({ status: 'finished', counts });
  vi.mocked(getDocFromServer).mockResolvedValue({ id: 'one', data } as never);
  expect(await store.getCampaign('one')).toMatchObject({ id: 'one', status: 'finished', counts });
});
