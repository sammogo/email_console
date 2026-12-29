/** EC-031: what the page of a campaign follows and reads, with the real rules and database. */
import { readFileSync } from 'node:fs';
import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  disableNetwork,
  doc,
  enableNetwork,
  getDoc,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseCampaigns } from '../../src/adapters/firebase-campaigns.ts';
import { FirebaseDailyLimit } from '../../src/adapters/firebase-daily-limit.ts';
import { problemOf } from '../../src/adapters/firebase-problem.ts';
import { FirebaseSenders } from '../../src/adapters/firebase-senders.ts';
import type { StopWatching, Watcher } from '../../src/shared/watcher.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const NOW = new Date('2026-01-05T09:00:00.000Z');
const counts = { total: 200, sent: 10, failed: 120, uncertain: 1, skipped: 1 };
const idOf = (number: number) => `${number}`.padStart(64, '0');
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
  await withoutRules(async (database) => {
    const batch = writeBatch(database);
    batch.set(doc(database, 'allowedUsers', OWNER), {});
    batch.set(doc(database, 'campaigns', 'one'), { status: 'running', counts });
    batch.set(doc(database, 'settings', 'sender'), { senderId: 'shop' });
    batch.set(doc(database, 'senders', 'shop'), {
      ...{ email: 'shop@example.com', lastRunAt: Timestamp.fromDate(NOW), emailsLeft: 0 },
      limitReached: {
        until: Timestamp.fromDate(NOW),
        queue: [{ campaignId: 'one', emails: 68 }],
      },
    });
    for (let number = 0; number < 125; number++) {
      batch.set(doc(database, 'campaigns', 'one', 'recipients', idOf(number)), {
        ...{ email: `c${number}@example.com`, firstName: `C${number}`, lastName: '' },
        ...(number < 120 ? { status: 'failed', reason: 'refused-by-gmail' } : { status: 'sent' }),
      });
    }
    await batch.commit();
  });
});

const signedIn = (email: string) =>
  environment
    .authenticatedContext('someone', { email, email_verified: true })
    .firestore() as unknown as Firestore;
/** Collects what a watcher is told. */
const follow = <T>(watch: (watcher: Watcher<T>) => StopWatching) => {
  const told: unknown[] = [];
  const stop = watch({
    onValue: (value, isLive) => told.push([value, isLive]),
    onError: (error) => told.push(problemOf(error)),
  });
  return { told, stop };
};
const waitForLast = (told: unknown[], expected: unknown) =>
  vi.waitFor(() => expect(told.at(-1)).toEqual(expected), { timeout: 15_000, interval: 50 });

describe('EC-031: an approved account', () => {
  it('AC-2: gets each change of the numbers, and nothing after it stopped', async () => {
    const campaigns = new FirebaseCampaigns(signedIn(OWNER));
    const { told, stop } = follow<unknown>((watcher) => campaigns.watchCampaign('one', watcher));
    const live = (sent: number): unknown[] => [
      expect.objectContaining({ status: 'running', counts: { ...counts, sent } }),
      true,
    ];
    await waitForLast(told, live(10));
    const change = (sent: number) =>
      withoutRules((database) =>
        updateDoc(doc(database, 'campaigns', 'one'), { 'counts.sent': sent }),
      );
    await change(11);
    await waitForLast(told, live(11));
    stop();
    const before = told.length;
    await change(12);
    await campaigns.getCampaign('one');
    expect(told).toHaveLength(before);
  });

  it('knows when the connection is lost and when it is back', async () => {
    const database = signedIn(OWNER);
    const limit = new FirebaseDailyLimit(database);
    const { told, stop } = follow<number>((watcher) => limit.watch(watcher));
    await waitForLast(told, [100, true]);
    await disableNetwork(database);
    await waitForLast(told, [100, false]);
    await withoutRules((other) => setDoc(doc(other, 'settings', 'sending'), { dailyLimit: 70 }));
    await enableNetwork(database);
    await waitForLast(told, [70, true]);
    expect(told).not.toContain('no-connection');
    stop();
  });

  it('does not take a campaign for deleted when it starts without a connection', async () => {
    const database = signedIn(OWNER);
    await disableNetwork(database);
    const campaigns = new FirebaseCampaigns(database);
    const { told, stop } = follow<unknown>((watcher) => campaigns.watchCampaign('one', watcher));
    await waitForLast(told, 'no-connection');
    await enableNetwork(database);
    await waitForLast(told, [expect.objectContaining({ status: 'running' }), true]);
    expect(told).not.toContainEqual([undefined, expect.anything()]);
    stop();
  });

  it('AC-5, AC-6: follows the chosen account with its limit, but cannot read the state', async () => {
    const database = signedIn(OWNER);
    const senders = new FirebaseSenders(database);
    const choice = follow<unknown>((watcher) => senders.watchChosenId(watcher));
    await waitForLast(choice.told, ['shop', true]);
    const account = follow<unknown>((watcher) => senders.watchSender('shop', watcher));
    const shop = { id: 'shop', email: 'shop@example.com', lastRunAt: NOW, emailsLeft: 0 };
    const limitReached = { until: NOW, queue: [{ campaignId: 'one', emails: 68 }] };
    await waitForLast(account.told, [{ ...shop, limitReached }, true]);
    expect(choice.told).toEqual([['shop', true]]);
    choice.stop();
    account.stop();
    await assertFails(getDoc(doc(database, 'worker', 'state')));
    await assertFails(updateDoc(doc(database, 'senders', 'shop'), { limitReached: null }));
  });

  it('AC-3, AC-7: reads everybody with one result once, 50 at a time', async () => {
    const campaigns = new FirebaseCampaigns(signedIn(OWNER));
    const first = await campaigns.listResults('one', 'failed');
    const second = await campaigns.listResults('one', 'failed', first.at(-1)!.id);
    const third = await campaigns.listResults('one', 'failed', second.at(-1)!.id);
    expect([first, second, third].map(({ length }) => length)).toEqual([50, 50, 20]);
    expect(first[0]).toEqual({
      ...{ id: idOf(0), email: 'c0@example.com', firstName: 'C0', lastName: '' },
      reason: 'refused-by-gmail',
    });
    const ids = [...first, ...second, ...third].map(({ id }) => id);
    expect(ids).toEqual(Array.from({ length: 120 }, (_, number) => idOf(number)));
    expect(await campaigns.listResults('one', 'skipped')).toEqual([]);
  });
});

it('EC-031: an account that is not approved can follow and read nothing', async () => {
  const database = signedIn('stranger@example.com');
  const campaigns = new FirebaseCampaigns(database);
  const senders = new FirebaseSenders(database);
  const limit = new FirebaseDailyLimit(database);
  const all = [
    follow<unknown>((watcher) => campaigns.watchCampaign('one', watcher)),
    follow<unknown>((watcher) => senders.watchChosenId(watcher)),
    follow<unknown>((watcher) => senders.watchSender('shop', watcher)),
    follow<unknown>((watcher) => limit.watch(watcher)),
  ];
  for (const { told } of all) await waitForLast(told, 'no-permission');
  expect(all.map(({ told }) => told)).toEqual(all.map(() => ['no-permission']));
  await assertFails(campaigns.listResults('one', 'failed'));
});
