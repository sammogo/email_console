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
  deleteField,
  doc,
  getDocs,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirebaseBusiness } from '../../src/adapters/firebase-business.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const details = {
  name: 'Sunny Shop',
  address: '1 Example Street\nSampletown',
  email: 'shop@example.com',
  phone: '555 0100',
};
const nothing = { name: '', address: '', email: '', phone: '' };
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
/** Each call is another device. */
const connect = () => new FirebaseBusiness(signedIn(OWNER));

describe('EC-015 AC-5: without approval', () => {
  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read, create, change or delete the details', async (_name, visitor) => {
    const database = visitor();
    const store = new FirebaseBusiness(database);
    await assertFails(store.get());
    await assertFails(store.save(details));
    await connect().save(details);
    await assertFails(store.get());
    await assertFails(getDocs(collection(database, 'settings')));
    await assertFails(store.save({ ...details, name: 'Changed' }));
    await assertFails(deleteDoc(doc(database, 'settings', 'business')));
    expect(await connect().get()).toEqual(details);
  });
});

describe('EC-015: the saved fields', () => {
  it.each([
    ['another field', { note: 'x' }],
    ['a missing field', { phone: deleteField() }],
    ['a name that is not text', { name: 1 }],
    ['an address that is not text', { address: ['x'] }],
    ['an email that is not text', { email: null }],
    ['a phone number that is not text', { phone: 5550100 }],
    ['a name with 101 characters', { name: 'a'.repeat(101) }],
    ['an address with 501 characters', { address: 'a'.repeat(501) }],
    ['an email with 255 characters', { email: 'a'.repeat(255) }],
    ['a phone number with 51 characters', { phone: 'a'.repeat(51) }],
  ])('cannot have %s', async (_name, change) => {
    await connect().save(details);
    await assertFails(updateDoc(doc(signedIn(OWNER), 'settings', 'business'), change));
    expect(await connect().get()).toEqual(details);
  });

  it('can be as long as the app allows', async () => {
    const longest = {
      name: 'é'.repeat(100),
      address: 'é'.repeat(500),
      email: 'a'.repeat(254),
      phone: '5'.repeat(50),
    };
    await assertSucceeds(connect().save(longest));
    expect(await connect().get()).toEqual(longest);
  });

  it('cannot be deleted, and no other settings can be added', async () => {
    const database = signedIn(OWNER);
    await connect().save(details);
    await assertFails(deleteDoc(doc(database, 'settings', 'business')));
    await assertFails(setDoc(doc(database, 'settings', 'other'), details));
  });
});

describe('the business store with the real rules', () => {
  it('EC-015 AC-1: is empty at first, and keeps complete and incomplete details', async () => {
    expect(await connect().get()).toEqual(nothing);
    await connect().save(details);
    expect(await connect().get()).toEqual(details);
    await connect().save(nothing);
    expect(await connect().get()).toEqual(nothing);
  });

  it('EC-015: the last of two devices wins, also when both save at the same moment', async () => {
    const other = { ...details, name: 'Other name', phone: '' };
    await connect().save(details);
    await connect().save(other);
    expect(await connect().get()).toEqual(other);
    await Promise.all([connect().save(details), connect().save(other)]);
    // Never a mix of the two.
    expect([details, other]).toContainEqual(await connect().get());
  });
});
