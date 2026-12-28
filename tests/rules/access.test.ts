import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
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
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const SHOP = { name: 'Shop', address: '', email: '', phone: '' };
/** The rules accept these fields, so only the visitor can be the reason for a refusal. */
const CHANGED = { ...SHOP, name: 'Changed' };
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
  await asAdmin(async (database) => {
    await setDoc(doc(database, 'allowedUsers', OWNER), {});
    await setDoc(doc(database, 'allowedUsers', 'helper@example.com'), {});
    await setDoc(doc(database, 'settings', 'business'), SHOP);
  });
});

const asAdmin = (change: (database: Firestore) => Promise<void>) =>
  environment.withSecurityRulesDisabled((context) =>
    change(context.firestore() as unknown as Firestore),
  );

const signedIn = (email: string, verified = true) =>
  environment.authenticatedContext('someone', { email, email_verified: verified }).firestore();

describe('AC-1: without approval', () => {
  it.each([
    ['a signed-out visitor', () => environment.unauthenticatedContext().firestore()],
    ['an account without an address', () => environment.authenticatedContext('x').firestore()],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read or write the settings', async (_name, visitor) => {
    const settings = doc(visitor(), 'settings', 'business');
    await assertFails(getDoc(settings));
    await assertFails(setDoc(settings, CHANGED));
    await assertFails(deleteDoc(settings));
  });
});

describe('AC-2: with approval', () => {
  it.each([OWNER, 'Owner@Example.COM'])('%s reads and writes the settings', async (address) => {
    const settings = doc(signedIn(address), 'settings', 'business');
    expect((await assertSucceeds(getDoc(settings))).data()).toEqual(SHOP);
    await assertSucceeds(setDoc(settings, CHANGED));
    expect((await getDoc(settings)).data()).toEqual(CHANGED);
  });

  it('loses access at the next request when the entry is removed', async () => {
    const settings = doc(signedIn(OWNER), 'settings', 'business');
    await assertSucceeds(getDoc(settings));
    await asAdmin((database) => deleteDoc(doc(database, 'allowedUsers', OWNER)));
    await assertFails(getDoc(settings));
    await assertFails(setDoc(settings, CHANGED));
  });
});

describe('AC-3: the approved list', () => {
  it('lets an approved account read only its own entry', async () => {
    const database = signedIn('OWNER@example.com');
    const own = await assertSucceeds(getDoc(doc(database, 'allowedUsers', OWNER)));
    expect(own.exists()).toBe(true);
    await assertFails(getDoc(doc(database, 'allowedUsers', 'helper@example.com')));
  });

  it('cannot be listed or changed by an approved account', async () => {
    const database = signedIn(OWNER);
    await assertFails(getDocs(collection(database, 'allowedUsers')));
    await assertFails(setDoc(doc(database, 'allowedUsers', 'new@example.com'), {}));
    await assertFails(setDoc(doc(database, 'allowedUsers', OWNER), { changed: true }));
    await assertFails(deleteDoc(doc(database, 'allowedUsers', OWNER)));
  });

  it('cannot be read by an account that is not approved', async () => {
    const database = signedIn('stranger@example.com');
    await assertFails(getDoc(doc(database, 'allowedUsers', 'stranger@example.com')));
    await assertFails(getDoc(doc(database, 'allowedUsers', OWNER)));
  });
});
