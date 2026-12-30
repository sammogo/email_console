/** EC-045: requests to erase a deleted customer, with the real rules and the real connections. */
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
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirestoreRest } from '../../src/adapters/apps-script/firestore-rest.ts';
import { connectPublic } from '../../src/adapters/connect-public.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import { FakeClock } from '../../src/adapters/fakes/fake-clock.ts';
import { FirebaseCampaigns } from '../../src/adapters/firebase-campaigns.ts';
import { FirebaseCustomers } from '../../src/adapters/firebase-customers.ts';
import { FirebaseLinkRequests } from '../../src/adapters/firebase-link-requests.ts';
import { sha256 } from '../../src/adapters/web-crypto.ts';
import { newCounts } from '../../src/modules/campaigns/counts.ts';
import type { Customer } from '../../src/modules/contacts/customers.ts';
import { eraseCustomers } from '../../src/modules/sending/erase-customers.ts';
import { unsubscribeByLink } from '../../src/modules/suppression/link-requests.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { EMULATOR_TOKEN, fetchFromEmulator } from './apps-script-emulator.ts';

const OWNER = 'owner@example.com';
const CODE = 'ab'.repeat(16);
const OTHER = 'cd'.repeat(16);
let environment: RulesTestEnvironment;
let ana: Customer;

beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...FIRESTORE, rules: readFileSync('firestore.rules', 'utf8') },
  });
  const person = { email: 'ana@example.com', firstName: 'Ana', lastName: 'Lopez' };
  const createdAt = new Date('2026-01-05T09:00:00.000Z');
  ana = { id: await sha256(person.email), ...person, linkCode: CODE, createdAt };
});
afterAll(() => environment.cleanup());

const asAdmin = async <T>(use: (database: Firestore) => Promise<T>): Promise<T> => {
  let result: T;
  await environment.withSecurityRulesDisabled(async (context) => {
    result = await use(context.firestore() as unknown as Firestore);
  });
  return result!;
};
const put = (path: string, data: object) =>
  asAdmin((database) => setDoc(doc(database, path), data));
const stored = (path: string) =>
  asAdmin(async (database) => (await getDoc(doc(database, path))).data());
const signedIn = (email = OWNER, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
const signedOut = () => environment.unauthenticatedContext().firestore() as unknown as Firestore;

beforeEach(async () => {
  await environment.clearFirestore();
  await put(`allowedUsers/${OWNER}`, {});
  await new FirebaseCustomers(signedIn()).add(ana);
});

const request = () => ({ customerId: ana.id, requestedAt: serverTimestamp(), done: false });
/** Deletes Ana and saves this request in one step. */
const deleteWith = (database: Firestore, data: object, code = CODE, isDeleted = true) => {
  const batch = writeBatch(database);
  if (isDeleted) batch.delete(doc(database, 'customers', ana.id));
  batch.set(doc(database, 'erasures', code), data);
  return batch.commit();
};

describe('EC-045 AC-7: who may use the requests', () => {
  it('lets an approved account save one together with deleting her, and read it', async () => {
    await assertSucceeds(deleteWith(signedIn(), request()));
    const entry = await assertSucceeds(getDoc(doc(signedIn(), 'erasures', CODE)));
    expect(entry.data()).toEqual({
      ...{ customerId: ana.id, done: false },
      requestedAt: expect.any(Timestamp) as Timestamp,
    });
    expect((await assertSucceeds(getDocs(collection(signedIn(), 'erasures')))).size).toBe(1);
  });

  it('lets no approved account change, replace or delete an existing one', async () => {
    await deleteWith(signedIn(), request());
    const before = await stored(`erasures/${CODE}`);
    const entry = doc(signedIn(), 'erasures', CODE);
    await assertFails(updateDoc(entry, { done: true }));
    await assertFails(updateDoc(entry, { requestedAt: serverTimestamp() }));
    await assertFails(updateDoc(entry, { left: [] }));
    await assertFails(setDoc(entry, request()));
    await assertFails(deleteDoc(entry));
    expect(await stored(`erasures/${CODE}`)).toEqual(before);
  });

  it.each([
    ['a signed-out visitor', signedOut],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('denies everything to %s', async (_name, visitor) => {
    const database = visitor();
    await assertFails(deleteWith(database, request()));
    await assertFails(deleteWith(database, request(), CODE, false));
    await deleteWith(signedIn(), request());
    const entry = doc(database, 'erasures', CODE);
    await assertFails(getDoc(entry));
    await assertFails(getDocs(collection(database, 'erasures')));
    await assertFails(updateDoc(entry, { done: true }));
    await assertFails(deleteDoc(entry));
  });

  it.each<[string, () => object]>([
    ['a name', () => ({ ...request(), firstName: 'Ana' })],
    ['an address', () => ({ ...request(), email: 'ana@example.com' })],
    ['an address as the ID', () => ({ ...request(), customerId: 'ana@example.com' })],
    ['another customer', () => ({ ...request(), customerId: 'e'.repeat(64) })],
    ['no customer', () => ({ requestedAt: serverTimestamp(), done: false })],
    // With these, the job would believe that it looked at all campaigns already.
    ['saved progress', () => ({ ...request(), after: 'campaigns/z', isListed: true, left: [] })],
    ['another time', () => ({ ...request(), requestedAt: new Date() })],
    ['no time', () => ({ customerId: ana.id, done: false })],
    ['"done" already true', () => ({ ...request(), done: true })],
    ['no "done"', () => ({ customerId: ana.id, requestedAt: serverTimestamp() })],
  ])('refuses a request with %s, and then deletes nobody', async (_name, data) => {
    await assertFails(deleteWith(signedIn(), data()));
    expect(await stored(`customers/${ana.id}`)).toBeDefined();
  });

  it('refuses one for a customer who stays, and one with another code', async () => {
    await assertFails(deleteWith(signedIn(), request(), CODE, false));
    await assertFails(deleteWith(signedIn(), request(), OTHER));
    await assertFails(deleteWith(signedIn(), request(), 'short'));
  });
});

describe('EC-046: a request from a backup', () => {
  const link = (code: string) => `unsubscribeLinks/${code}`;
  const ask = (data: object = request(), code = CODE, database = signedIn()) =>
    setDoc(doc(database, 'erasures', code), data);
  const remove = () => asAdmin((database) => deleteDoc(doc(database, 'customers', ana.id)));
  const person = (linkCode: string) => {
    const { id: _id, ...fields } = ana;
    return { ...fields, linkCode, firstNameLower: 'ana', lastNameLower: 'lopez' };
  };

  it('is accepted for somebody who is no customer any more, but only once', async () => {
    await remove();
    await assertSucceeds(ask());
    expect(await stored(`erasures/${CODE}`)).toEqual({
      ...{ customerId: ana.id, done: false },
      requestedAt: expect.any(Timestamp) as Timestamp,
    });
    await assertFails(ask());
  });

  it('is accepted for her old code after she was added again with a new one', async () => {
    await remove();
    await put(`customers/${ana.id}`, person(OTHER));
    await put(link(OTHER), { customerIds: [ana.id] });
    await assertSucceeds(ask());
    await assertFails(ask(request(), OTHER));
    expect(await stored(`customers/${ana.id}`)).toBeDefined();
  });

  it('is refused for a customer, and without a link that has her address', async () => {
    await assertFails(ask());
    await remove();
    await assertFails(ask(request(), OTHER));
    await put(link(OTHER), { customerIds: ['e'.repeat(64)] });
    await assertFails(ask(request(), OTHER));
    await assertFails(ask({ ...request(), customerId: 'e'.repeat(64) }));
    expect(await stored(`erasures/${OTHER}`)).toBeUndefined();
  });

  it('looks up 2 documents for each one, and Firestore allows 20 in one step', async () => {
    const database = signedIn();
    const askFor = async (size: number) => {
      const batch = writeBatch(database);
      for (let index = 0; index < size; index++) {
        const code = `${size}`.padStart(16, 'a') + `${index}`.padStart(16, 'b');
        const customerId = code.repeat(2);
        await put(link(code), { customerIds: [customerId] });
        batch.set(doc(database, 'erasures', code), { ...request(), customerId });
      }
      return batch.commit();
    };
    // A restore saves 5 at a time. The refusal of 10 shows that the emulator really counts.
    await assertSucceeds(askFor(5));
    await assertFails(askFor(10));
  });

  it('is refused in the step that adds her, which would erase a customer', async () => {
    await remove();
    const addWith = (linkCode: string) => {
      const database = signedIn();
      const batch = writeBatch(database);
      batch.set(doc(database, 'customers', ana.id), person(linkCode));
      batch.set(doc(database, 'erasures', CODE), request());
      return batch.commit();
    };
    await assertFails(addWith(CODE));
    // With another code she is somebody new, so only the old request is worked on.
    await assertSucceeds(addWith(OTHER));
  });

  it.each<[string, () => object]>([
    ['a name', () => ({ ...request(), firstName: 'Ana' })],
    ['saved progress', () => ({ ...request(), after: 'campaigns/z' })],
    ['the time of the backup', () => ({ ...request(), requestedAt: new Date() })],
    ['"done" already true', () => ({ ...request(), done: true })],
  ])('is refused with %s', async (_name, data) => {
    await remove();
    await assertFails(ask(data()));
  });

  it.each([
    ['a signed-out visitor', signedOut],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('is refused from %s', async (_name, visitor) => {
    await remove();
    await assertFails(ask(request(), CODE, visitor()));
  });
});

describe('EC-045: the panel with the real database', () => {
  it('AC-1: deletes her and saves the request in one step', async () => {
    const store = new FirebaseCustomers(signedIn());
    expect(await store.hasOpenErasures()).toBe(false);
    expect(await store.remove(ana)).toBe(true);
    expect(await stored(`customers/${ana.id}`)).toBeUndefined();
    expect(await stored(`erasures/${CODE}`)).toEqual({
      ...{ customerId: ana.id, done: false },
      requestedAt: expect.any(Timestamp) as Timestamp,
    });
    expect(await store.hasOpenErasures()).toBe(true);
    // A second device is too late, and changes nothing.
    expect(await store.remove(ana)).toBe(false);
    await asAdmin((database) => updateDoc(doc(database, 'erasures', CODE), { done: true }));
    expect(await store.hasOpenErasures()).toBe(false);
  });

  it('can delete somebody who came back with the same code', async () => {
    const store = new FirebaseCustomers(signedIn());
    await put(`erasures/${CODE}`, { customerId: ana.id, done: true });
    expect(await store.remove(ana)).toBe(true);
    expect(await stored(`erasures/${CODE}`)).toEqual({ customerId: ana.id, done: true });
  });

  it('deletes somebody on the do-not-send list, and that entry stays', async () => {
    const entry = {
      unsubscribedAt: new Date('2026-01-06T09:00:00.000Z'),
      unsubscribedVia: 'owner',
    };
    await put(`suppressions/${ana.id}`, entry);
    const before = await stored(`suppressions/${ana.id}`);
    expect(await new FirebaseCustomers(signedIn()).remove(ana)).toBe(true);
    expect(await stored(`suppressions/${ana.id}`)).toEqual(before);
    expect(await stored(`erasures/${CODE}`)).toMatchObject({ customerId: ana.id, done: false });
  });

  it('deletes somebody again who was added again, with a second request', async () => {
    const store = new FirebaseCustomers(signedIn());
    expect(await store.remove(ana)).toBe(true);
    const again = { ...ana, linkCode: OTHER };
    expect(await store.add(again)).toBe(true);
    // An old page still shows the first one, and must not delete the second one.
    expect(await store.remove(ana)).toBe(false);
    expect(await stored(`erasures/${OTHER}`)).toBeUndefined();
    expect(await store.remove(again)).toBe(true);
    for (const code of [CODE, OTHER]) {
      expect(await stored(`erasures/${code}`)).toMatchObject({ customerId: ana.id, done: false });
    }
  });

  it('two devices delete her at the same moment', async () => {
    const results = await Promise.all(
      [1, 2].map(() => new FirebaseCustomers(signedIn()).remove(ana)),
    );
    expect(results.sort()).toEqual([false, true]);
    expect(await stored(`erasures/${CODE}`)).toMatchObject({ done: false });
  });
});

describe('EC-045: the cloud job with the real database', () => {
  const connect = () => {
    const apps = new FakeAppsScript();
    apps.token = EMULATOR_TOKEN;
    apps.UrlFetchApp.fetch = fetchFromEmulator;
    return new FirestoreRest(apps, PROJECT_ID);
  };
  /** The emulator uses the real time, so this is always later than the request. */
  const later = () => {
    const clock = new FakeClock();
    clock.advanceMinutes((Date.now() - clock.now().getTime()) / 60_000 + 10);
    return clock;
  };
  const addCampaign = async (id: string, status: string, entry: object) => {
    await put(`campaigns/${id}`, { status, counts: { ...newCounts(2), sent: 1 } });
    const { email, firstName, lastName, linkCode } = ana;
    const person = { email, firstName, lastName, linkCode, attempts: 0 };
    await put(`campaigns/${id}/recipients/${ana.id}`, { ...person, ...entry });
  };
  const person = (id: string) => stored(`campaigns/${id}/recipients/${ana.id}`);

  it('finds pages in the order of the IDs, with and without a condition', async () => {
    for (const id of ['c', 'a', 'd', 'b']) await put(`groups/${id}`, { isOdd: 'ac'.includes(id) });
    const database = connect();
    const page = { collection: 'groups', limit: 3 };
    const pathsAfter = (after: string) => database.find({ ...page, after }).map(({ path }) => path);
    expect(pathsAfter('')).toEqual(['groups/a', 'groups/b', 'groups/c']);
    expect(pathsAfter('groups/c')).toEqual(['groups/d']);
    expect(pathsAfter('groups/d')).toEqual([]);
    const odd = database.find({ ...page, field: 'isOdd', is: true, after: 'groups/a' });
    expect(odd.map(({ path }) => path)).toEqual(['groups/c']);
  }, 60_000);

  it('AC-2, AC-3: erases her everywhere, and the panel shows a deleted customer', async () => {
    // More than one page of campaigns.
    for (let index = 10; index < 21; index++) {
      await addCampaign(`c${index}`, 'finished', { status: 'failed', reason: 'refused-by-gmail' });
    }
    await addCampaign('paused', 'paused', { status: 'waiting' });
    await addCampaign('draft', 'draft', { status: 'waiting' });
    const names = { firstName: 'Ana', lastName: 'Lopez' };
    await put('testEmails/one', { customerId: ana.id, ...names, status: 'sent' });
    await new FirebaseCustomers(signedIn()).remove(ana);

    const clock = later();
    eraseCustomers(connect(), clock);
    const nobody = { email: '', firstName: '', lastName: '', isErased: true };
    expect(await person('c10')).toEqual({
      ...nobody,
      ...{ linkCode: CODE, attempts: 0, status: 'failed', reason: 'refused-by-gmail' },
    });
    expect(await person('c20')).toMatchObject(nobody);
    expect(await person('paused')).toMatchObject({
      ...nobody,
      ...{ status: 'skipped', reason: 'customer-deleted' },
    });
    expect(await stored('campaigns/paused')).toEqual({
      status: 'finished',
      counts: { ...newCounts(2), sent: 1, skipped: 1 },
      // EC-033: she was the last one, so the campaign finished in this run.
      finishedAt: Timestamp.fromDate(clock.now()),
    });
    expect(await person('draft')).toBeUndefined();
    expect(await stored('campaigns/draft')).toMatchObject({ status: 'draft' });
    expect(await stored('testEmails/one')).toEqual({
      ...{ customerId: '', firstName: '', lastName: '', status: 'sent' },
    });
    expect(await stored(`erasures/${CODE}`)).toMatchObject({ customerId: ana.id, done: true });
    const shown = await new FirebaseCampaigns(signedIn()).listResults('paused', 'skipped');
    expect(shown).toEqual([{ id: ana.id, ...nobody, reason: 'customer-deleted' }]);
  }, 60_000);

  it('AC-4: leaves somebody alone whose email is being sent', async () => {
    await addCampaign('one', 'running', { status: 'sending' });
    await new FirebaseCustomers(signedIn()).remove(ana);
    const before = await person('one');
    eraseCustomers(connect(), later());
    expect(await person('one')).toEqual(before);
    expect(await stored(`erasures/${CODE}`)).toMatchObject({
      ...{ done: false, left: ['campaigns/one'] },
    });
  }, 60_000);

  it('still accepts an unsubscribe through her old link', async () => {
    await addCampaign('one', 'finished', { status: 'sent' });
    await new FirebaseCustomers(signedIn()).remove(ana);
    eraseCustomers(connect(), later());
    const page = new FirebaseLinkRequests(connectPublic);
    expect(await unsubscribeByLink(page, CODE)).toBe('unsubscribed');
    expect(await stored(`unsubscribes/${CODE}`)).toMatchObject({ applied: false });
  }, 60_000);
});
