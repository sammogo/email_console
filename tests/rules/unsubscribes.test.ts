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
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectPublic } from '../../src/adapters/connect-public.ts';
import { FirebaseCustomers } from '../../src/adapters/firebase-customers.ts';
import { FirebaseLinkRequests } from '../../src/adapters/firebase-link-requests.ts';
import { sha256 } from '../../src/adapters/web-crypto.ts';
import { unsubscribeByLink } from '../../src/modules/suppression/link-requests.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const CODE = 'ab'.repeat(16);
const UNKNOWN = 'cd'.repeat(16);
const ID = 'ef'.repeat(32);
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
    await setDoc(doc(database, 'unsubscribeLinks', CODE), { customerIds: [ID] });
    await setDoc(doc(database, 'customers', ID), { email: 'ana@example.com' });
    await setDoc(doc(database, 'suppressions', ID), { bouncedAt: new Date() });
  });
});

const asAdmin = (change: (database: Firestore) => Promise<void>) =>
  environment.withSecurityRulesDisabled((context) =>
    change(context.firestore() as unknown as Firestore),
  );
const signedOut = () => environment.unauthenticatedContext().firestore() as unknown as Firestore;
const signedIn = () =>
  environment
    .authenticatedContext('someone', { email: OWNER, email_verified: true })
    .firestore() as unknown as Firestore;
const request = () => ({ at: serverTimestamp(), applied: false });
const savedRequest = async (code: string) => {
  let data: Record<string, unknown> | undefined;
  await asAdmin(async (database) => {
    data = (await getDoc(doc(database, 'unsubscribes', code))).data();
  });
  return data;
};

describe.each([
  ['a signed-out visitor', signedOut],
  ['the signed-in owner', signedIn],
])('EC-025: %s', (_name, visitor) => {
  it('AC-2: can save a request for a real code and see it', async () => {
    const entry = doc(visitor(), 'unsubscribes', CODE);
    expect((await assertSucceeds(getDoc(entry))).exists()).toBe(false);
    await assertSucceeds(setDoc(entry, request()));
    expect((await assertSucceeds(getDoc(entry))).data()).toEqual({
      at: expect.any(Timestamp) as Timestamp,
      applied: false,
    });
  });

  it('AC-4: cannot save a request for a code that does not exist', async () => {
    await assertFails(setDoc(doc(visitor(), 'unsubscribes', UNKNOWN), request()));
    expect(await savedRequest(UNKNOWN)).toBeUndefined();
  });

  it('AC-4: cannot save a request for a text that is not a code', async () => {
    await asAdmin((database) =>
      setDoc(doc(database, 'unsubscribeLinks', 'test'), { customerIds: [ID] }),
    );
    await assertFails(setDoc(doc(visitor(), 'unsubscribes', 'test'), request()));
  });

  it.each([
    ['another field', () => ({ ...request(), email: 'ana@example.com' })],
    ['no date', () => ({ applied: false })],
    ['no "applied"', () => ({ at: serverTimestamp() })],
    ['nothing', () => ({})],
    ['the time of the device', () => ({ ...request(), at: new Date() })],
    ['an early date', () => ({ ...request(), at: new Date('2026-01-05T09:00:00.000Z') })],
    ['a date that is text', () => ({ ...request(), at: '2026-01-05' })],
    ['"applied" already true', () => ({ ...request(), applied: true })],
    ['"applied" as text', () => ({ ...request(), applied: 'false' })],
  ])('AC-4: cannot save a request with %s', async (_field, data) => {
    await assertFails(setDoc(doc(visitor(), 'unsubscribes', CODE), data()));
    expect(await savedRequest(CODE)).toBeUndefined();
  });

  it('AC-5: cannot list, change or delete requests', async () => {
    const database = visitor();
    const entry = doc(database, 'unsubscribes', CODE);
    await setDoc(entry, request());
    await assertFails(getDocs(collection(database, 'unsubscribes')));
    await assertFails(setDoc(entry, request()));
    await assertFails(updateDoc(entry, { applied: true }));
    await assertFails(deleteDoc(entry));
  });
});

it.each([
  ['customers', ID],
  ['unsubscribeLinks', CODE],
  ['suppressions', ID],
])('EC-025 AC-5: a signed-out visitor cannot read or change %s', async (name, id) => {
  const database = signedOut();
  await assertFails(getDoc(doc(database, name, id)));
  await assertFails(getDocs(collection(database, name)));
  await assertFails(setDoc(doc(database, name, id), { a: 1 }));
  await assertFails(deleteDoc(doc(database, name, id)));
});

describe('EC-025: the unsubscribe page with the real rules', () => {
  const page = new FirebaseLinkRequests(connectPublic);

  it('AC-2, AC-3: saves once, and a second press keeps the first date', async () => {
    expect(await page.exists(CODE)).toBe(false);
    expect(await unsubscribeByLink(page, CODE)).toBe('unsubscribed');
    expect(await page.exists(CODE)).toBe(true);
    const first = await savedRequest(CODE);
    expect(first).toEqual({ at: expect.any(Timestamp) as Timestamp, applied: false });
    expect(await unsubscribeByLink(page, CODE)).toBe('unsubscribed');
    expect(await savedRequest(CODE)).toEqual(first);
  });

  it('two tabs at the same moment both end at "unsubscribed"', async () => {
    const results = await Promise.all([
      unsubscribeByLink(page, CODE),
      unsubscribeByLink(page, CODE),
    ]);
    expect(results).toEqual(['unsubscribed', 'unsubscribed']);
  });

  it('AC-6: recognizes a wrong code', async () => {
    expect(await unsubscribeByLink(page, UNKNOWN)).toBe('wrong-link');
    expect(await savedRequest(UNKNOWN)).toBeUndefined();
  });

  it('works for a customer who was deleted', async () => {
    const customers = new FirebaseCustomers(signedIn());
    const mia = {
      id: await sha256('mia@example.com'),
      email: 'mia@example.com',
      firstName: 'Mia',
      lastName: '',
      linkCode: '12'.repeat(16),
      createdAt: new Date('2026-01-05T09:00:00.000Z'),
    };
    expect(await customers.add(mia)).toBe(true);
    expect(await customers.remove(mia)).toBe(true);
    expect(await customers.get(mia.id)).toBeUndefined();
    expect(await unsubscribeByLink(page, mia.linkCode)).toBe('unsubscribed');
    expect(await savedRequest(mia.linkCode)).toMatchObject({ applied: false });
  });
});
