import { readFileSync } from 'node:fs';
import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  Timestamp,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirebaseCampaigns } from '../../src/adapters/firebase-campaigns.ts';
import { FirebaseSenders } from '../../src/adapters/firebase-senders.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const FIRST = 'a'.repeat(64);
const SECOND = 'b'.repeat(64);
const lastRunAt = new Date('2026-01-05T09:00:00.000Z');
const entry = (email: string) => ({
  email,
  lastRunAt: Timestamp.fromDate(lastRunAt),
  emailsLeft: 100,
});
const counts = { total: 10, sent: 1, failed: 1, uncertain: 1, skipped: 1 };
let environment: RulesTestEnvironment;

beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...FIRESTORE, rules: readFileSync('firestore.rules', 'utf8') },
  });
});
afterAll(() => environment.cleanup());
beforeEach(async () => {
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async (context) => {
    const database = context.firestore() as unknown as Firestore;
    await setDoc(doc(database, 'allowedUsers', OWNER), {});
    await setDoc(doc(database, 'senders', FIRST), entry('ana@example.com'));
    await setDoc(doc(database, 'senders', SECOND), entry('shop@example.com'));
    await setDoc(doc(database, 'campaigns', 'one'), { status: 'running', counts });
    await setDoc(doc(database, 'campaigns', 'two'), { status: 'paused', counts });
    await setDoc(doc(database, 'campaigns', 'three'), { status: 'draft' });
  });
});

const signedIn = (email: string, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
/** Each call is another device. */
const connect = () => new FirebaseSenders(signedIn(OWNER));

describe('EC-042 AC-3: an approved account', () => {
  it('reads the connected accounts, but cannot create, change or delete one', async () => {
    const database = signedIn(OWNER);
    const first = doc(database, 'senders', FIRST);
    await assertFails(setDoc(doc(database, 'senders', 'c'.repeat(64)), entry('new@example.com')));
    await assertFails(setDoc(first, entry('ana@example.com')));
    await assertFails(updateDoc(first, { emailsLeft: 5 }));
    await assertFails(deleteDoc(first));
    expect((await getDoc(first)).data()).toEqual(entry('ana@example.com'));
    expect(await connect().list()).toEqual([
      { id: FIRST, email: 'ana@example.com', lastRunAt, emailsLeft: 100 },
      { id: SECOND, email: 'shop@example.com', lastRunAt, emailsLeft: 100 },
    ]);
  });
});

describe('EC-042 AC-4: choosing', () => {
  it('keeps only the last choice of two devices', async () => {
    expect(await connect().chosenId()).toBeUndefined();
    await connect().choose(FIRST);
    expect(await connect().chosenId()).toBe(FIRST);
    await connect().choose(SECOND);
    expect(await connect().chosenId()).toBe(SECOND);
  });

  it.each([
    ['an account that is not connected', { senderId: 'c'.repeat(64) }],
    ['an empty ID', { senderId: '' }],
    ['an ID that is not text', { senderId: 1 }],
    ['no ID', {}],
    ['another field', { senderId: SECOND, email: 'shop@example.com' }],
  ])('is denied for %s, first and later', async (_name, data) => {
    const choice = doc(signedIn(OWNER), 'settings', 'sender');
    await assertFails(setDoc(choice, data));
    await connect().choose(FIRST);
    await assertFails(setDoc(choice, data));
    expect(await connect().chosenId()).toBe(FIRST);
  });

  it('cannot be undone by deleting the choice', async () => {
    await connect().choose(FIRST);
    await assertFails(deleteDoc(doc(signedIn(OWNER), 'settings', 'sender')));
    expect(await connect().chosenId()).toBe(FIRST);
  });
});

describe('EC-042 AC-4: without approval', () => {
  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read the accounts, the choice or campaigns, or choose', async (_name, visitor) => {
    await connect().choose(FIRST);
    const database = visitor();
    const store = new FirebaseSenders(database);
    await assertFails(store.list());
    await assertFails(getDoc(doc(database, 'senders', FIRST)));
    await assertFails(store.chosenId());
    await assertFails(store.choose(SECOND));
    await assertFails(setDoc(doc(database, 'senders', FIRST), entry('ana@example.com')));
    await assertFails(new FirebaseCampaigns(database).runningCounts());
    expect(await connect().chosenId()).toBe(FIRST);
  });
});

describe('EC-042 AC-6: campaigns', () => {
  it('gives an approved account the counts of running campaigns, without changing them', async () => {
    const database = signedIn(OWNER);
    expect(await new FirebaseCampaigns(database).runningCounts()).toEqual([counts]);
    await assertFails(updateDoc(doc(database, 'campaigns', 'one'), { status: 'draft' }));
    await assertFails(setDoc(doc(database, 'campaigns', 'four'), { status: 'running', counts }));
    await assertFails(deleteDoc(doc(database, 'campaigns', 'one')));
    // EC-024 lets the panel read the recipients, but not change them.
    const recipients = collection(database, 'campaigns', 'one', 'recipients');
    expect((await getDocs(recipients)).size).toBe(0);
    await assertFails(setDoc(doc(recipients, FIRST), { status: 'waiting' }));
  });
});
