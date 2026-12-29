/** EC-033: how much the history reads and in which order, with the real rules and database. */
import { readFileSync } from 'node:fs';
import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Bytes,
  doc,
  getDocsFromServer,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { FirebaseCampaigns } from '../../src/adapters/firebase-campaigns.ts';
import type { HistoryPage } from '../../src/modules/campaigns/campaigns.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

// Everything stays real. This only remembers what each search gave.
vi.mock('firebase/firestore', async (importOriginal) => {
  const real = await importOriginal<typeof import('firebase/firestore')>();
  return { ...real, getDocsFromServer: vi.fn(real.getDocsFromServer) };
});

const OWNER = 'owner@example.com';
const START = 1_767_604_000;
let environment: RulesTestEnvironment;

beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...FIRESTORE, rules: readFileSync('firestore.rules', 'utf8') },
  });
});
afterAll(() => environment.cleanup());

const withoutRules = (change: (database: Firestore) => Promise<unknown>) =>
  environment.withSecurityRulesDisabled(async (context) => {
    await change(context.firestore() as unknown as Firestore);
  });
beforeEach(async () => {
  await environment.clearFirestore();
  vi.mocked(getDocsFromServer).mockClear();
  await withoutRules((database) => setDoc(doc(database, 'allowedUsers', OWNER), {}));
});
const signedIn = (email = OWNER) =>
  environment
    .authenticatedContext('someone', { email, email_verified: true })
    .firestore() as unknown as Firestore;

const idOf = (number: number) => `c${`${number}`.padStart(3, '0')}`;
const STATUSES = ['running', 'paused', 'cancelled', 'finished'];
/** Saves campaigns with the numbers from 0 on. A higher number was confirmed later, or together. */
const put = (count: number, confirmedAt: (number: number) => unknown) =>
  withoutRules(async (database) => {
    const batch = writeBatch(database);
    for (let number = 0; number < count; number++) {
      batch.set(doc(database, 'campaigns', idOf(number)), {
        status: STATUSES[number % 4],
        confirmedAt: confirmedAt(number),
      });
    }
    batch.set(doc(database, 'campaigns', 'draft'), { status: 'draft', name: 'Draft' });
    batch.set(doc(database, 'campaigns', 'preparing'), { status: 'preparing', name: 'Next' });
    await batch.commit();
  });
/** Reads all pages. Returns the IDs of each. */
const readAll = async () => {
  const pages: string[][] = [];
  let next: HistoryPage['next'] = () => new FirebaseCampaigns(signedIn()).listHistory();
  while (next) {
    const page: HistoryPage = await next();
    pages.push(page.campaigns.map(({ id }) => id));
    next = page.next;
  }
  return pages;
};
const reads = async () => {
  const found = await Promise.all(
    vi
      .mocked(getDocsFromServer)
      .mock.results.map(({ value }) => value as Promise<{ size: number }>),
  );
  return found.map(({ size }) => size);
};
const newestFirst = (count: number) =>
  Array.from({ length: count }, (_, index) => idOf(count - 1 - index));

it('AC-4, AC-5: reads 60 campaigns 20 at a time, newest first, and no drafts', async () => {
  await put(60, (number) => new Timestamp(START + number, 0));
  const first = await new FirebaseCampaigns(signedIn()).listHistory();
  expect(first.campaigns.map(({ id }) => id)).toEqual(newestFirst(60).slice(0, 20));
  expect(await reads()).toEqual([20]);
  vi.mocked(getDocsFromServer).mockClear();
  const pages = await readAll();
  expect(pages.flat()).toEqual(newestFirst(60));
  // The last page is full too, and no empty one is read after it.
  expect(await reads()).toEqual([20, 20, 20]);
});

it.each<[string, (number: number) => Timestamp]>([
  ['all have the same time', () => new Timestamp(START, 0)],
  ['three at a time have the same time', (n) => new Timestamp(START + Math.floor(n / 3), 0)],
  // A Date would lose this difference.
  ['they are a microsecond apart', (number) => new Timestamp(START, number * 1000)],
])('AC-5: leaves nobody out and repeats nobody when %s', async (_name, confirmedAt) => {
  await put(45, confirmedAt);
  const pages = await readAll();
  expect(pages.map(({ length }) => length)).toEqual([20, 20, 5]);
  expect(pages.flat()).toEqual(newestFirst(45));
});

it('AC-5: a campaign that is confirmed meanwhile neither repeats nor hides another one', async () => {
  await put(41, (number) => new Timestamp(START + number, 0));
  const first = await new FirebaseCampaigns(signedIn()).listHistory();
  await withoutRules((database) =>
    setDoc(doc(database, 'campaigns', 'new'), {
      status: 'running',
      confirmedAt: new Timestamp(START + 100, 0),
    }),
  );
  const second = await first.next!();
  const third = await second.next!();
  const ids = [first, second, third].flatMap(({ campaigns }) => campaigns.map(({ id }) => id));
  expect(ids).toEqual(newestFirst(41));
  expect(third.next).toBeUndefined();
});

it.each([
  [0, [0]],
  [19, [19]],
  [20, [20]],
  [21, [20, 1]],
  [40, [20, 20]],
])('AC-5, AC-6: reads no page for nothing with %i campaigns', async (count, expected) => {
  await put(count, (number) => new Timestamp(START + number, 0));
  await readAll();
  expect(await reads()).toEqual(expected);
});

it('shows the others when some entries are damaged', async () => {
  await put(3, (number) => new Timestamp(START + number, 0));
  await withoutRules(async (database) => {
    await setDoc(doc(database, 'campaigns', 'text'), { status: 'finished', confirmedAt: 'May' });
    await setDoc(doc(database, 'campaigns', 'odd'), {
      ...{ status: 'unknown', confirmedAt: new Timestamp(START, 0) },
    });
  });
  const { campaigns, unreadable } = await new FirebaseCampaigns(signedIn()).listHistory();
  expect(campaigns.map(({ id }) => id).sort()).toEqual(['c000', 'c001', 'c002', 'text']);
  expect(unreadable).toBe(1);
});

it('AC-3: reads the campaign’s own pictures', async () => {
  const fields = {
    ...{ type: 'image/jpeg', width: 10, height: 10 },
    ...{ alt: 'A rose', position: 'above' },
  };
  await put(1, () => new Timestamp(START, 0));
  await withoutRules((database) =>
    setDoc(doc(database, 'campaigns', 'c000', 'pictures', '1'), {
      ...{ ...fields, data: Bytes.fromUint8Array(new Uint8Array([1, 2])) },
    }),
  );
  expect(await new FirebaseCampaigns(signedIn()).getPictures('c000', 2)).toEqual([
    { ...fields, data: new Uint8Array([1, 2]) },
    undefined,
  ]);
});

it('AC-1: the panel cannot set or change the finish date', async () => {
  await put(4, () => new Timestamp(START, 0));
  for (let number = 0; number < 4; number++) {
    const change = { finishedAt: new Timestamp(START, 0) };
    await assertFails(updateDoc(doc(signedIn(), 'campaigns', idOf(number)), change));
  }
});

it('an account that is not approved can read neither the history nor the pictures', async () => {
  await put(1, () => new Timestamp(START, 0));
  const campaigns = new FirebaseCampaigns(signedIn('stranger@example.com'));
  await assertFails(campaigns.listHistory());
  await assertFails(campaigns.getPictures('c000', 1));
});
