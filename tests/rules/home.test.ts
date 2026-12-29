/** EC-037: what Home reads, with the real rules and database. */
import { readFileSync } from 'node:fs';
import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  deleteDoc,
  doc,
  setDoc,
  Timestamp,
  type DocumentData,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { FirebaseBusiness } from '../../src/adapters/firebase-business.ts';
import { FirebaseCampaigns } from '../../src/adapters/firebase-campaigns.ts';
import { FirebaseCustomers } from '../../src/adapters/firebase-customers.ts';
import { FirebaseDailyLimit } from '../../src/adapters/firebase-daily-limit.ts';
import { FirebaseSenders } from '../../src/adapters/firebase-senders.ts';
import { FirebaseTemplates } from '../../src/adapters/firebase-templates.ts';
import { loadHome } from '../../src/modules/campaigns/home.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const NOW = new Date('2026-01-05T09:00:00.000Z');
const minutesAgo = (minutes: number) =>
  Timestamp.fromDate(new Date(NOW.getTime() - minutes * 60_000));
const counts = { total: 10, sent: 1, failed: 1, uncertain: 1, skipped: 1 };
let environment: RulesTestEnvironment;

const withoutRules = (change: (database: Firestore) => Promise<unknown>) =>
  environment.withSecurityRulesDisabled(async (context) => {
    await change(context.firestore() as unknown as Firestore);
  });
const put = (path: string, data: DocumentData) =>
  withoutRules((database) => setDoc(doc(database, path), data));

beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...FIRESTORE, rules: readFileSync('firestore.rules', 'utf8') },
  });
});
afterAll(() => environment.cleanup());
beforeEach(async () => {
  await environment.clearFirestore();
  await put(`allowedUsers/${OWNER}`, {});
});

const servicesOf = (email: string) => {
  const database = environment
    .authenticatedContext('someone', { email, email_verified: true })
    .firestore() as unknown as Firestore;
  return {
    business: new FirebaseBusiness(database),
    campaigns: new FirebaseCampaigns(database),
    customers: new FirebaseCustomers(database),
    dailyLimit: new FirebaseDailyLimit(database),
    senders: new FirebaseSenders(database),
    templates: new FirebaseTemplates(database),
    clock: { now: () => NOW },
  };
};
const open = () => loadHome(servicesOf(OWNER));

it('EC-037 AC-1, AC-2: works out the steps, and opens one again', async () => {
  expect(await open()).toMatchObject({ kind: 'steps', next: 'details' });
  await put('settings/business', { name: 'Shop', address: '1 Main Street', email: '', phone: '1' });
  await put('customers/ana', { email: 'ana@example.com', createdAt: minutesAgo(1) });
  await put('campaigns/draft', { name: 'May', status: 'draft' });
  expect(await open()).toMatchObject({ kind: 'steps', next: 'template' });
  await put('templates/news', { name: 'News' });
  expect(await open()).toMatchObject({ next: 'sender', sending: { status: 'none-chosen' } });
  await put('settings/sender', { senderId: 'shop' });
  expect(await open()).toMatchObject({ next: 'sender', sending: { status: 'not-connected' } });
  await put('senders/shop', {
    ...{ email: 'shop@example.com', lastRunAt: minutesAgo(5), emailsLeft: 5 },
  });
  expect(await open()).toMatchObject({ next: 'campaign', sending: { status: 'ready' } });
  await withoutRules((database) => deleteDoc(doc(database, 'templates/news')));
  expect(await open()).toMatchObject({ kind: 'steps', next: 'template' });
});

it('EC-037 AC-4: finds the running campaigns, and otherwise the last one with any status', async () => {
  const shared = { name: 'Sale', counts };
  await put('campaigns/a', { ...shared, status: 'finished', confirmedAt: minutesAgo(3) });
  await put('campaigns/b', { ...shared, status: 'a new status', confirmedAt: minutesAgo(2) });
  await put('campaigns/c', { ...shared, status: 'finished', confirmedAt: minutesAgo(4) });
  const last = { id: 'b', name: 'Sale', status: 'a new status', counts };
  expect(await open()).toEqual({ kind: 'last', campaign: last });
  await put('campaigns/d', { ...shared, status: 'running', confirmedAt: minutesAgo(8) });
  await put('campaigns/e', { ...shared, status: 'running', confirmedAt: minutesAgo(9) });
  const home = await open();
  expect(home.kind === 'current' && home.campaigns.map(({ id }) => id)).toEqual(['e', 'd']);
});

it('EC-037 AC-4, AC-5: reads running campaigns before paused ones, whatever their IDs are', async () => {
  const { campaigns } = servicesOf(OWNER);
  const statuses = { a: 'paused', b: 'preparing', c: 'running', d: 'cancelled', e: 'paused' };
  for (const [id, status] of Object.entries({ ...statuses, f: 'running', g: 'draft' })) {
    await put(`campaigns/${id}`, { name: 'Sale', counts, status, confirmedAt: minutesAgo(1) });
  }
  const list = async (atMost: number) => {
    const { campaigns: found, isMore } = await campaigns.listCurrent(atMost);
    return [found.map(({ status }) => status), isMore];
  };
  expect(await list(2)).toEqual([['running', 'running'], true]);
  expect(await list(3)).toEqual([['running', 'running', 'paused'], true]);
  expect(await list(6)).toEqual([['running', 'running', 'paused', 'paused'], false]);
});

it('EC-037: an account that is not approved can read nothing of it', async () => {
  const { campaigns, senders, templates } = servicesOf('stranger@example.com');
  await assertFails(campaigns.listCurrent(1));
  await assertFails(campaigns.lastConfirmed());
  await assertFails(senders.get('shop'));
  await assertFails(templates.hasAny());
});
