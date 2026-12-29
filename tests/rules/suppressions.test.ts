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
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirebaseCustomers } from '../../src/adapters/firebase-customers.ts';
import { FirebaseSuppressions } from '../../src/adapters/firebase-suppressions.ts';
import {
  markBounced,
  undoBounced,
  unsubscribe as unsubscribeCustomer,
} from '../../src/modules/suppression/do-not-send.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const ID = 'ab'.repeat(32);
const FIRST = new Date('2026-01-05T09:00:00.000Z');
const LATER = new Date('2026-01-06T09:00:00.000Z');
const unsubscribed = { unsubscribedAt: FIRST, unsubscribedVia: 'owner' };
const bounced = { bouncedAt: FIRST };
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
const signedIn = (email = OWNER, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
const saved = async (data: object) => {
  await asAdmin(async (database) => {
    await setDoc(doc(database, 'suppressions', ID), data);
  });
  return doc(signedIn(), 'suppressions', ID);
};

describe('EC-006 AC-3: an unsubscribe is permanent', () => {
  it.each([
    ['alone', unsubscribed],
    ['with a bounce', { ...unsubscribed, ...bounced }],
  ])('cannot be deleted, removed or changed (%s)', async (_name, data) => {
    const entry = await saved(data);
    await assertFails(deleteDoc(entry));
    await assertFails(setDoc(entry, bounced));
    await assertFails(
      updateDoc(entry, {
        unsubscribedAt: deleteField(),
        unsubscribedVia: deleteField(),
        bouncedAt: FIRST,
      }),
    );
    await assertFails(updateDoc(entry, { unsubscribedAt: LATER }));
    await assertFails(updateDoc(entry, { unsubscribedAt: null }));
    await assertFails(updateDoc(entry, { unsubscribedVia: 'other' }));
    expect((await getDoc(entry)).data()).toMatchObject({ unsubscribedVia: 'owner' });
  });

  it('still allows adding and removing a bounce', async () => {
    const entry = await saved(unsubscribed);
    await assertSucceeds(updateDoc(entry, { bouncedAt: LATER }));
    await assertSucceeds(updateDoc(entry, { bouncedAt: deleteField() }));
  });

  it('EC-028: also when the cloud job saved it for a link, and the panel may copy it', async () => {
    const byLink = { ...unsubscribed, unsubscribedVia: 'link' };
    const entry = await saved(byLink);
    await assertSucceeds(updateDoc(entry, { bouncedAt: LATER }));
    await assertSucceeds(updateDoc(entry, { bouncedAt: deleteField() }));
    await assertFails(updateDoc(entry, { unsubscribedVia: 'owner' }));
    await assertFails(deleteDoc(entry));
    await assertSucceeds(setDoc(doc(signedIn(), 'suppressions', 'cd'.repeat(32)), byLink));
  });

  it('allows deleting an entry that is only bounced', async () => {
    await assertSucceeds(deleteDoc(await saved(bounced)));
  });
});

describe('the saved fields', () => {
  it.each([
    ['another field', { ...bounced, email: 'ana@example.com' }],
    ['no reason', {}],
    ['an unsubscribe without its way', { unsubscribedAt: FIRST }],
    ['a way without an unsubscribe', { ...bounced, unsubscribedVia: 'owner' }],
    ['an unknown way', { ...unsubscribed, unsubscribedVia: 'ana@example.com' }],
    ['an unsubscribe date that is text', { ...unsubscribed, unsubscribedAt: '2026-01-05' }],
    ['a bounce date that is text', { bouncedAt: '2026-01-05' }],
  ])('cannot have %s', async (_name, data) => {
    await assertFails(setDoc(doc(signedIn(), 'suppressions', ID), data));
    await assertFails(setDoc(await saved(bounced), data));
  });

  it('cannot have an address as the ID', async () => {
    await assertFails(setDoc(doc(signedIn(), 'suppressions', 'ana@example.com'), bounced));
  });
});

describe('EC-006 AC-7: without approval', () => {
  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read, list or change', async (_name, visitor) => {
    await saved(bounced);
    const database = visitor();
    const entry = doc(database, 'suppressions', ID);
    await assertFails(getDoc(entry));
    await assertFails(getDocs(collection(database, 'suppressions')));
    await assertFails(setDoc(doc(database, 'suppressions', 'cd'.repeat(32)), bounced));
    await assertFails(updateDoc(entry, { bouncedAt: LATER }));
    await assertFails(deleteDoc(entry));
  });
});

describe('the do-not-send store with the real rules', () => {
  const device = (now = FIRST) => {
    const database = signedIn();
    return {
      suppressions: new FirebaseSuppressions(database),
      customers: new FirebaseCustomers(database),
      clock: { now: () => now },
    };
  };
  const linkCode = 'cd'.repeat(16);
  const unsubscribe = (services: ReturnType<typeof device>, id: string) =>
    unsubscribeCustomer(services, { id, linkCode });
  // Unsubscribing checks that the customer exists.
  beforeEach(() =>
    asAdmin(async (database) => {
      for (const id of [ID, ...ids]) {
        await setDoc(doc(database, 'customers', id), { linkCode, createdAt: FIRST });
      }
    }),
  );

  it('EC-006 AC-3: keeps the unsubscribe when a bounce is added and undone', async () => {
    const first = device();
    const later = device(LATER);
    expect(await first.suppressions.get(ID)).toBeUndefined();
    await unsubscribe(first, ID);
    await unsubscribe(later, ID);
    await markBounced(later, ID);
    expect(await first.suppressions.get(ID)).toEqual({ ...unsubscribed, bouncedAt: LATER });
    await undoBounced(first, ID);
    expect(await first.suppressions.get(ID)).toEqual(unsubscribed);
  });

  it('removes an entry that was only bounced', async () => {
    await markBounced(device(), ID);
    await undoBounced(device(), ID);
    expect(await device().suppressions.get(ID)).toBeUndefined();
  });

  // Which device wins differs, so each of these runs with several customers.
  const ids = Array.from({ length: 10 }, (_, index) => `${index}`.repeat(64));

  it.each(ids)('keeps both reasons when two devices save at the same moment (%#)', async (id) => {
    await Promise.all([unsubscribe(device(), id), markBounced(device(LATER), id)]);
    expect(await device().suppressions.get(id)).toEqual({ ...unsubscribed, bouncedAt: LATER });
  });

  it.each(ids)('keeps an unsubscribe while another device undoes a bounce (%#)', async (id) => {
    await markBounced(device(), id);
    await Promise.all([undoBounced(device(), id), unsubscribe(device(), id)]);
    expect(await device().suppressions.get(id)).toEqual(unsubscribed);
  });
});
