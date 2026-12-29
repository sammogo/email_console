import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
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
  await environment.withSecurityRulesDisabled(async (context) => {
    const database = context.firestore() as unknown as Firestore;
    await setDoc(doc(database, 'allowedUsers', OWNER), {});
    await setDoc(doc(database, 'worker', 'state'), { sentAt: [] });
  });
});

it.each([
  ['an approved account', OWNER],
  ['an account without approval', 'stranger@example.com'],
])('EC-029: %s cannot see or change what the cloud job counts', async (_name, email) => {
  const database = environment
    .authenticatedContext('someone', { email, email_verified: true })
    .firestore() as unknown as Firestore;
  // The approval itself works, so the refusals below come from the rules of `worker`.
  const approved = getDoc(doc(database, 'settings', 'sending'));
  await (email === OWNER ? assertSucceeds(approved) : assertFails(approved));
  const state = doc(database, 'worker', 'state');
  await assertFails(getDoc(state));
  await assertFails(getDocs(collection(database, 'worker')));
  await assertFails(getDocs(collectionGroup(database, 'worker')));
  await assertFails(setDoc(state, { sentAt: [] }));
  await assertFails(updateDoc(state, { sentAt: [] }));
  await assertFails(deleteDoc(state));
  await assertFails(setDoc(doc(database, 'worker', 'other'), { sentAt: [] }));
  await environment.withSecurityRulesDisabled(async (context) => {
    const saved = await getDoc(doc(context.firestore() as unknown as Firestore, 'worker/state'));
    expect(saved.data()).toEqual({ sentAt: [] });
  });
});
