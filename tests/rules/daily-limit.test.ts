import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirebaseDailyLimit } from '../../src/adapters/firebase-daily-limit.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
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
  await environment.withSecurityRulesDisabled((context) =>
    setDoc(doc(context.firestore() as unknown as Firestore, 'allowedUsers', OWNER), {}),
  );
});

const signedIn = (email: string, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
const entry = (database: Firestore) => doc(database, 'settings', 'sending');
/** Each call is another device. */
const connect = () => new FirebaseDailyLimit(signedIn(OWNER));

describe('EC-022 AC-3: an approved account', () => {
  it('saves 1 and 400, and reads 100 at first', async () => {
    expect(await connect().get()).toBe(100);
    for (const limit of [1, 400]) {
      await assertSucceeds(connect().save(limit));
      expect(await connect().get()).toBe(limit);
    }
    expect((await getDoc(entry(signedIn(OWNER)))).data()).toEqual({ dailyLimit: 400 });
  });

  it.each([
    ['0', { dailyLimit: 0 }],
    ['-5', { dailyLimit: -5 }],
    ['401', { dailyLimit: 401 }],
    ['2.5', { dailyLimit: 2.5 }],
    ['a text', { dailyLimit: '100' }],
    ['null', { dailyLimit: null }],
    ['no limit', {}],
    ['another field', { dailyLimit: 100, note: 'x' }],
  ])('cannot save %s, first and later', async (_name, data) => {
    const saved = entry(signedIn(OWNER));
    await assertFails(setDoc(saved, data));
    await connect().save(70);
    await assertFails(setDoc(saved, data));
    expect(await connect().get()).toBe(70);
  });

  it('cannot delete the limit', async () => {
    await connect().save(70);
    await assertFails(deleteDoc(entry(signedIn(OWNER))));
    expect(await connect().get()).toBe(70);
  });
});

describe('EC-022 AC-3: without approval', () => {
  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read, create, change or delete the limit', async (_name, visitor) => {
    const database = visitor();
    const store = new FirebaseDailyLimit(database);
    await assertFails(store.get());
    await assertFails(store.save(100));
    await connect().save(70);
    await assertFails(store.get());
    await assertFails(store.save(100));
    await assertFails(deleteDoc(entry(database)));
    expect(await connect().get()).toBe(70);
  });
});
