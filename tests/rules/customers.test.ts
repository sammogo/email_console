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
import { FirebaseCustomers } from '../../src/adapters/firebase-customers.ts';
import { sha256 } from '../../src/adapters/web-crypto.ts';
import type { Customer } from '../../src/modules/contacts/customers.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const CODE = 'ab'.repeat(16);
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
  });
});

const asAdmin = (change: (database: Firestore) => Promise<void>) =>
  environment.withSecurityRulesDisabled((context) =>
    change(context.firestore() as unknown as Firestore),
  );
const signedIn = (email: string, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;

const fields = {
  email: 'ana@example.com',
  firstName: 'Ana',
  lastName: 'Lopez',
  linkCode: CODE,
  createdAt: new Date('2026-01-05T09:00:00.000Z'),
};
const customer = async (change: Partial<Customer> = {}): Promise<Customer> => ({
  ...fields,
  id: await sha256(change.email ?? fields.email),
  ...change,
});

describe('EC-004 AC-3: the customer ID', () => {
  it('must be the SHA-256 value of the address', async () => {
    const database = signedIn(OWNER);
    const otherId = await sha256('mia@example.com');
    await assertFails(setDoc(doc(database, 'customers', otherId), fields));
    await assertFails(setDoc(doc(database, 'customers', 'ana@example.com'), fields));
    await assertSucceeds(setDoc(doc(database, 'customers', await sha256(fields.email)), fields));
  });

  it('cannot come from an address with capitals', async () => {
    const database = signedIn(OWNER);
    const email = 'Ana@example.com';
    for (const id of [await sha256(email), await sha256(fields.email)]) {
      await assertFails(setDoc(doc(database, 'customers', id), { ...fields, email }));
    }
  });
});

describe('the saved fields', () => {
  it.each([
    ['another field', { note: 'x' }],
    ['a name with 101 characters', { firstName: 'a'.repeat(101) }],
    ['a last name with 101 characters', { lastName: 'a'.repeat(101) }],
    ['a name that is not text', { firstName: 1 }],
    ['a last name that is not text', { lastName: null }],
    ['a link code that is too short', { linkCode: 'ab' }],
    ['a time that is only text', { createdAt: '2026-01-05' }],
  ])('cannot have %s', async (_name, change) => {
    const entry = doc(signedIn(OWNER), 'customers', await sha256(fields.email));
    await assertFails(setDoc(entry, { ...fields, ...change }));
  });

  it.each(Object.keys(fields))('cannot miss %s', async (field) => {
    const entry = doc(signedIn(OWNER), 'customers', await sha256(fields.email));
    const rest = Object.fromEntries(Object.entries(fields).filter(([name]) => name !== field));
    await assertFails(setDoc(entry, rest));
  });

  it('can have an address with 254 characters, but not more', async () => {
    const database = signedIn(OWNER);
    const longest = 'a'.repeat(242) + '@example.com';
    for (const [email, check] of [
      [`a${longest}`, assertFails],
      [longest, assertSucceeds],
    ] as const) {
      const names = { firstName: 'a'.repeat(100), lastName: '' };
      const entry = doc(database, 'customers', await sha256(email));
      await check(setDoc(entry, { ...fields, ...names, email }));
    }
    expect((await getDocs(collection(database, 'customers'))).size).toBe(1);
  });

  it('cannot be changed or deleted yet', async () => {
    const entry = doc(signedIn(OWNER), 'customers', await sha256(fields.email));
    await setDoc(entry, fields);
    await assertFails(setDoc(entry, { ...fields, firstName: 'Mia' }));
    await assertFails(deleteDoc(entry));
  });
});

describe('unsubscribe links', () => {
  it('can be added, but not taken over', async () => {
    const link = doc(signedIn(OWNER), 'unsubscribeLinks', CODE);
    await assertSucceeds(setDoc(link, { customerIds: ['one'] }));
    await assertFails(setDoc(link, { customerIds: ['two'] }));
    await assertFails(deleteDoc(link));
  });

  it.each([
    ['a short code', 'ab', { customerIds: ['one'] }],
    ['another field', CODE, { customerIds: ['one'], email: 'ana@example.com' }],
    ['no list', CODE, { customerIds: 'one' }],
    ['no customer', CODE, { customerIds: [] }],
  ])('cannot have %s', async (_name, code, data) => {
    await assertFails(setDoc(doc(signedIn(OWNER), 'unsubscribeLinks', code), data));
  });
});

describe('EC-004 AC-4: without approval', () => {
  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read, list or add', async (_name, visitor) => {
    const id = await sha256(fields.email);
    await asAdmin(async (database) => {
      await setDoc(doc(database, 'customers', id), fields);
      await setDoc(doc(database, 'unsubscribeLinks', CODE), { customerIds: [id] });
    });
    const database = visitor();
    for (const [name, entry] of [
      ['customers', id],
      ['unsubscribeLinks', CODE],
    ] as const) {
      await assertFails(getDoc(doc(database, name, entry)));
      await assertFails(getDocs(collection(database, name)));
    }
    await assertFails(new FirebaseCustomers(database).count());
    const mia = { ...fields, email: 'mia@example.com' };
    await assertFails(setDoc(doc(database, 'customers', await sha256(mia.email)), mia));
    await assertFails(
      setDoc(doc(database, 'unsubscribeLinks', 'cd'.repeat(16)), { customerIds: [id] }),
    );
  });
});

describe('the customer store with the real rules', () => {
  it('EC-004 AC-5: saves a customer with her link and reads her again', async () => {
    const store = new FirebaseCustomers(signedIn(OWNER));
    const ana = await customer();
    expect(await store.add(ana)).toBe(true);
    expect(await store.get(ana.id)).toEqual(ana);
    expect(await store.get(await sha256('mia@example.com'))).toBeUndefined();
    await asAdmin(async (database) => {
      const link = await getDoc(doc(database, 'unsubscribeLinks', CODE));
      expect(link.data()).toEqual({ customerIds: [ana.id] });
    });
  });

  it('EC-004 AC-5: saves no customer when her link cannot be saved', async () => {
    const store = new FirebaseCustomers(signedIn(OWNER));
    await store.add(await customer());
    const mia = await customer({ email: 'mia@example.com' });
    await expect(store.add(mia)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(await store.count()).toBe(1);
  });

  it('EC-004 AC-6: two devices add the same address at the same moment', async () => {
    const first = await customer({ firstName: 'Ana', linkCode: '01'.repeat(16) });
    const second = await customer({ firstName: 'Anna', linkCode: '02'.repeat(16) });
    const saved = await Promise.all(
      [first, second].map((ana) => new FirebaseCustomers(signedIn(OWNER)).add(ana)),
    );
    expect([...saved].sort()).toEqual([false, true]);
    const store = new FirebaseCustomers(signedIn(OWNER));
    expect(await store.list(50)).toEqual([saved[0] ? first : second]);
    await asAdmin(async (database) => {
      expect((await getDocs(collection(database, 'unsubscribeLinks'))).size).toBe(1);
    });
  });

  it('EC-004 AC-7: counts all and lists the newest first, page by page', async () => {
    const store = new FirebaseCustomers(signedIn(OWNER));
    const all = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        customer({
          email: `customer${index}@example.com`,
          linkCode: `${index}`.repeat(32),
          // The first three have the same time, as after an import.
          createdAt: new Date(Date.UTC(2026, 0, 5, 9, 0, Math.max(0, index - 2))),
        }),
      ),
    );
    for (const one of all) await store.add(one);
    const sameTime = all.slice(0, 3).sort((a, b) => (a.id < b.id ? 1 : -1));
    const expected = [all[4]!, all[3]!, ...sameTime];

    expect(await store.count()).toBe(5);
    const first = await store.list(3);
    expect(first).toEqual(expected.slice(0, 3));
    expect(await store.list(3, first[2])).toEqual(expected.slice(3));
  });
});
