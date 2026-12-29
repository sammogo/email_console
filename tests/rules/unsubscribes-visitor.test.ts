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
  documentId,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const CODE = 'ab'.repeat(16);
const OTHER = 'cd'.repeat(16);
const ID = 'ef'.repeat(32);
const RULES = readFileSync('firestore.rules', 'utf8');

/** An existing entry in every collection of the rules, except the requests themselves. */
const CLOSED: Record<string, string> = {
  allowedUsers: 'owner@example.com',
  settings: 'business',
  senders: 'one',
  campaigns: 'one',
  customers: ID,
  groups: 'one',
  groupNames: 'vip',
  templates: 'one',
  testEmails: 'one',
  unsubscribeLinks: CODE,
  movedAddresses: ID,
  erasures: CODE,
  suppressions: ID,
  worker: 'state',
};

let environment: RulesTestEnvironment;
const visitor = () => environment.unauthenticatedContext().firestore() as unknown as Firestore;
const request = () => ({ at: serverTimestamp(), applied: false });

beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...FIRESTORE, rules: RULES },
  });
});
afterAll(() => environment.cleanup());
beforeEach(async () => {
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async (context) => {
    const database = context.firestore() as unknown as Firestore;
    for (const [name, id] of Object.entries(CLOSED)) {
      await setDoc(doc(database, name, id), { name: 'made up' });
    }
    await setDoc(doc(database, 'unsubscribeLinks', OTHER), { customerIds: [ID] });
  });
});

it('EC-025 AC-5: the list of closed collections is complete', () => {
  const inRules = [...RULES.matchAll(/match \/(\w+)\//g)].map(([, name]) => name);
  expect(new Set(inRules)).toEqual(new Set(['databases', 'unsubscribes', ...Object.keys(CLOSED)]));
});

it.each(Object.entries(CLOSED))(
  'EC-025 AC-5: a signed-out visitor cannot read or change %s',
  async (name, id) => {
    const database = visitor();
    const entry = doc(database, name, id);
    await assertFails(getDoc(entry));
    await assertFails(getDocs(collection(database, name)));
    await assertFails(getDocs(query(collection(database, name), limit(1))));
    await assertFails(getDocs(collectionGroup(database, name)));
    await assertFails(setDoc(entry, { name: 'changed' }));
    await assertFails(updateDoc(entry, { name: 'changed' }));
    await assertFails(deleteDoc(entry));
  },
);

it('EC-025 AC-5: a signed-out visitor cannot list requests with a filter', async () => {
  const database = visitor();
  await assertSucceeds(setDoc(doc(database, 'unsubscribes', CODE), request()));
  const requests = collection(database, 'unsubscribes');
  await assertFails(getDocs(query(requests, where('applied', '==', false))));
  await assertFails(getDocs(query(requests, where(documentId(), '==', CODE))));
  await assertFails(getDocs(query(requests, limit(1))));
  await assertFails(getDocs(collectionGroup(database, 'unsubscribes')));
});

it('EC-025 AC-4: a visitor cannot create the link of a request together with it', async () => {
  const database = visitor();
  const code = '12'.repeat(16);
  const batch = writeBatch(database);
  batch.set(doc(database, 'unsubscribeLinks', code), { customerIds: [ID] });
  batch.set(doc(database, 'unsubscribes', code), request());
  await assertFails(batch.commit());
});

it('EC-025 AC-4: one wrong request in a batch refuses all of them', async () => {
  const database = visitor();
  const batch = writeBatch(database);
  batch.set(doc(database, 'unsubscribes', CODE), request());
  batch.set(doc(database, 'unsubscribes', OTHER), { ...request(), note: 'extra' });
  await assertFails(batch.commit());
  expect((await getDoc(doc(database, 'unsubscribes', CODE))).exists()).toBe(false);
});

it('EC-025 AC-5: a visitor cannot save anything below a request', async () => {
  const database = visitor();
  await assertSucceeds(setDoc(doc(database, 'unsubscribes', CODE), request()));
  const below = doc(database, 'unsubscribes', CODE, 'notes', 'one');
  await assertFails(setDoc(below, request()));
  await assertFails(getDoc(below));
});
