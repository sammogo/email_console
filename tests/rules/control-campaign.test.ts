/** EC-032: pausing, resuming and cancelling with the real rules. */
import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, Timestamp, updateDoc, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirebaseCampaigns } from '../../src/adapters/firebase-campaigns.ts';
import { controlCampaign } from '../../src/modules/campaigns/control.ts';
import { newCounts } from '../../src/modules/campaigns/counts.ts';
import { EMPTY_DRAFT } from '../../src/modules/campaigns/drafts.ts';
import { EMPTY_TEMPLATE } from '../../src/modules/templates/templates.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const HELPER = 'helper@example.com';
const NOW = Timestamp.fromDate(new Date('2026-01-05T09:00:00.000Z'));
const counts = { ...newCounts(10), sent: 4 };
const campaignWith = (status: string) => ({
  name: 'May sale',
  templateId: 'spring',
  audience: { ...EMPTY_DRAFT.audience, everyone: true },
  createdBy: OWNER,
  createdAt: NOW,
  template: { ...EMPTY_TEMPLATE, name: 'News', subject: 'Hello', text: 'Hi', updatedAt: NOW },
  details: { name: 'Example Shop', address: '1 Main Street', email: '', phone: '' },
  counts,
  pictureCount: 0,
  confirmedBy: OWNER,
  confirmedAt: NOW,
  attemptId: 'a'.repeat(32),
  status,
});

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
    await setDoc(doc(database, 'allowedUsers', OWNER), {});
    await setDoc(doc(database, 'allowedUsers', HELPER), {});
  });
});

const signedIn = (email = OWNER, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
const campaign = (database = signedIn()) => doc(database, 'campaigns', 'one');
const put = (status: string) =>
  withoutRules((database) => setDoc(campaign(database), campaignWith(status)));
const stored = async () => (await getDoc(campaign())).data();

const STATUSES = ['draft', 'preparing', 'running', 'paused', 'cancelled', 'finished'];
const ALLOWED = [
  'running to paused',
  'running to cancelled',
  'paused to running',
  'paused to cancelled',
];
const CHANGES = STATUSES.flatMap((from) =>
  [...STATUSES, 'strange'].map((to) => ({ from, to, name: `${from} to ${to}` })),
);

describe('EC-032 AC-4: every change of the status alone', () => {
  it.each(CHANGES.filter(({ name }) => ALLOWED.includes(name)))(
    'allows $name',
    async ({ from, to }) => {
      await put(from);
      await assertSucceeds(updateDoc(campaign(signedIn(HELPER)), { status: to }));
      expect(await stored()).toEqual(campaignWith(to));
    },
  );

  it.each(CHANGES.filter(({ name }) => !ALLOWED.includes(name)))(
    'denies $name',
    async ({ from, to }) => {
      await put(from);
      await assertFails(updateDoc(campaign(), { status: to }));
      expect(await stored()).toEqual(campaignWith(from));
    },
  );

  it.each(CHANGES.filter(({ name }) => ALLOWED.includes(name)))(
    'denies $name together with any other change',
    async ({ from, to }) => {
      await put(from);
      for (const other of [
        { 'counts.sent': 5 },
        { 'template.text': 'Other' },
        { 'details.name': 'Other' },
        { name: 'Other' },
        { confirmedAt: Timestamp.now() },
        { attemptId: 'b'.repeat(32) },
        { problem: 'damaged-pictures' },
        { note: 'x' },
      ]) {
        await assertFails(updateDoc(campaign(), { status: to, ...other }));
      }
      expect(await stored()).toEqual(campaignWith(from));
    },
  );

  it.each<[string, () => Firestore]>([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('denies all of them to %s', async (_name, visitor) => {
    for (const { from, to } of CHANGES.filter(({ name }) => ALLOWED.includes(name))) {
      await put(from);
      await assertFails(updateDoc(campaign(visitor()), { status: to }));
      expect(await stored()).toEqual(campaignWith(from));
    }
  });
});

describe('EC-032: the panel with the real database', () => {
  /** Each call is another device. */
  const connect = (email = OWNER) => new FirebaseCampaigns(signedIn(email));

  it('pauses, resumes and cancels, and reads the campaign back', async () => {
    await put('running');
    const store = connect();
    const shown = async () => (await store.getCampaign('one'))!.status;
    expect(await controlCampaign(store, 'one', 'pause')).toEqual({ status: 'done' });
    expect(await shown()).toBe('paused');
    expect([await store.runningCounts(), await store.pausedCounts()]).toEqual([[], [counts]]);
    expect(await controlCampaign(store, 'one', 'resume')).toEqual({ status: 'done' });
    expect(await shown()).toBe('running');
    expect([await store.runningCounts(), await store.pausedCounts()]).toEqual([[counts], []]);
    expect(await controlCampaign(store, 'one', 'cancel')).toEqual({ status: 'done' });
    expect(await shown()).toBe('cancelled');
    expect([await store.runningCounts(), await store.pausedCounts()]).toEqual([[], []]);
    expect(await controlCampaign(store, 'one', 'resume')).toEqual({
      status: 'refused',
      now: 'cancelled',
    });
    expect(await stored()).toEqual(campaignWith('cancelled'));
  });

  it('refuses everything for a campaign that is finished or missing', async () => {
    for (const control of ['pause', 'resume', 'cancel'] as const) {
      expect(await controlCampaign(connect(), 'one', control)).toEqual({
        status: 'refused',
        now: undefined,
      });
    }
    await put('finished');
    for (const control of ['pause', 'resume', 'cancel'] as const) {
      expect(await controlCampaign(connect(), 'one', control)).toEqual({
        status: 'refused',
        now: 'finished',
      });
    }
    expect(await stored()).toEqual(campaignWith('finished'));
  });

  it.each([
    ['running', 'pause'],
    ['paused', 'resume'],
  ] as const)(
    'always ends as cancelled when one device cancels a %s campaign and another presses %s',
    async (from, other) => {
      for (let round = 0; round < 10; round++) {
        await put(from);
        const [cancelled, result] = await Promise.all([
          controlCampaign(connect(), 'one', 'cancel'),
          controlCampaign(connect(HELPER), 'one', other),
        ]);
        expect(cancelled).toEqual({ status: 'done' });
        expect([{ status: 'done' }, { status: 'refused', now: 'cancelled' }]).toContainEqual(
          result,
        );
        expect(await stored()).toEqual(campaignWith('cancelled'));
      }
    },
    60_000,
  );
});
