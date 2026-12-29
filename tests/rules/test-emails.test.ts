/** EC-030: test emails with the real rules. */
import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Bytes,
  collection,
  deleteDoc,
  deleteField,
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
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseTestEmails } from '../../src/adapters/firebase-test-emails.ts';
import type { NewTestEmail } from '../../src/modules/sending/test-email.ts';
import type { TestStatus } from '../../src/modules/sending/test-status.ts';
import type { TemplatePicture } from '../../src/modules/templates/pictures.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const OTHER = 'other@example.com';
const CONTENT = 'a'.repeat(64);
const ID = `${CONTENT}-1`;
const TEMPLATE = {
  ...{ subject: 'Hello', heading: '', text: 'Hi', buttonLabel: '', buttonUrl: '' },
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
};
const DETAILS = { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' };
const NEW: NewTestEmail = {
  ...{ to: OWNER, template: TEMPLATE, details: DETAILS, customerId: 'b'.repeat(64) },
  ...{ firstName: 'Ana', lastName: 'Lopez', pictureCount: 0 },
  ...{ status: 'waiting', attempts: 0, needsJob: true },
};
const fields = (change: object = {}) => ({ ...NEW, requestedAt: serverTimestamp(), ...change });
const picture = (content: number, size = 10): TemplatePicture => ({
  ...{ data: new Uint8Array(size).fill(content), type: 'image/jpeg', width: 1000, height: 750 },
  ...{ alt: `Picture ${content}`, position: 'below' },
});
const saved = (change: object = {}) => {
  const one = picture(1);
  return { ...one, data: Bytes.fromUint8Array(one.data), ...change };
};

let environment: RulesTestEnvironment;
beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...FIRESTORE, rules: readFileSync('firestore.rules', 'utf8') },
  });
});
afterAll(() => environment.cleanup());

const withoutRules = (change: (database: Firestore) => Promise<unknown>) =>
  environment.withSecurityRulesDisabled(async (context) => {
    await change(context.firestore() as unknown as Firestore);
  });
beforeEach(async () => {
  await environment.clearFirestore();
  await withoutRules(async (database) => {
    await setDoc(doc(database, 'allowedUsers', OWNER), {});
    await setDoc(doc(database, 'allowedUsers', OTHER), {});
  });
});

/** Each call is another device. */
const signedIn = (email = OWNER, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
const visitor = () => environment.unauthenticatedContext().firestore() as unknown as Firestore;
const entry = (database: Firestore, id = ID) => doc(database, 'testEmails', id);
const pictureAt = (database: Firestore, number: string, id = ID) =>
  doc(database, 'testEmails', id, 'pictures', number);
/** What the cloud job does. */
const change = (id: string, data: object) =>
  withoutRules((database) => updateDoc(entry(database, id), data));
const list = async (path: string) => {
  const found: Record<string, unknown>[] = [];
  await withoutRules(async (database) => {
    const { docs } = await getDocs(collection(database, path));
    found.push(...docs.map((one) => one.data()));
  });
  return found;
};

describe('EC-030 AC-2: who gets a test', () => {
  it('is only the signed-in owner herself', async () => {
    const database = signedIn();
    for (const to of [OTHER, 'ana@example.com', 'Owner@example.com', '', null, [OWNER]]) {
      await assertFails(setDoc(entry(database), fields({ to })));
    }
    await assertFails(setDoc(entry(database), fields({ to: deleteField() }), { merge: true }));
    expect(await list('testEmails')).toEqual([]);
    await assertSucceeds(setDoc(entry(database), fields()));
  });

  it('ignores capitals in the address of her account', async () => {
    await assertSucceeds(setDoc(entry(signedIn('Owner@Example.com')), fields()));
  });

  it.each<[string, () => Firestore]>([
    ['an account that is not approved', () => signedIn('ana@example.com')],
    ['an address that is not confirmed', () => signedIn(OWNER, false)],
    ['a visitor', visitor],
  ])('nothing can be asked or read by %s', async (_name, connect) => {
    const database = connect();
    await assertFails(setDoc(entry(database), fields()));
    await assertFails(setDoc(entry(database), fields({ to: 'ana@example.com' })));
    await withoutRules((all) => setDoc(entry(all), fields()));
    await assertFails(getDoc(entry(database)));
    await assertFails(setDoc(pictureAt(database, '1'), saved()));
  });
});

describe('EC-030: what the panel can save', () => {
  it.each<[string, object]>([
    ['a made-up customer', { customerId: '' }],
    ['a neutral greeting', { neutralGreeting: true }],
    ['a customer without a name', { firstName: '', lastName: '' }],
  ])('allows %s', async (_name, data) => {
    await assertSucceeds(setDoc(entry(signedIn()), fields(data)));
  });

  it.each<[string, object]>([
    ['the link code of a customer', { linkCode: 'c'.repeat(32) }],
    ['a link code in the template', { template: { ...TEMPLATE, linkCode: 'c'.repeat(32) } }],
    ['another ID than that of a customer', { customerId: 'c'.repeat(32) }],
    ['another status', { status: 'sending' }],
    ['a final status', { status: 'sent' }],
    ['earlier attempts', { attempts: 1 }],
    ['a test that the job does not find', { needsJob: false }],
    ['another time', { requestedAt: Timestamp.fromDate(new Date(0)) }],
    ['a time of sending', { sendingAt: serverTimestamp() }],
    ['a neutral greeting that is false', { neutralGreeting: false }],
    ['too many pictures', { pictureCount: 4 }],
    ['a negative number of pictures', { pictureCount: -1 }],
    ['a name that is too long', { firstName: 'x'.repeat(101) }],
    ['a last name that is too long', { lastName: 'x'.repeat(101) }],
    ['no subject', { template: { ...TEMPLATE, subject: '' } }],
    ['a text that is too long', { template: { ...TEMPLATE, text: 'x'.repeat(10_001) } }],
    ['unknown business details', { details: { ...DETAILS, more: '' } }],
  ])('refuses %s', async (_name, data) => {
    await assertFails(setDoc(entry(signedIn()), fields(data)));
  });

  it.each(['one', CONTENT, `${CONTENT}-0`, `${CONTENT}-x`, `${'A'.repeat(64)}-1`])(
    'refuses the ID %s',
    async (id) => {
      await assertFails(setDoc(entry(signedIn(), id), fields()));
    },
  );

  it.each(['waiting', 'sending', 'sent'])(
    'changes nothing of a test that is "%s"',
    async (status) => {
      await withoutRules(async (database) => {
        await setDoc(entry(database), fields({ status, pictureCount: 2 }));
        await setDoc(pictureAt(database, '1'), saved());
      });
      const database = signedIn();
      await assertSucceeds(getDoc(entry(database)));
      await assertFails(getDocs(collection(database, 'testEmails')));
      for (const data of [
        { to: OTHER },
        { status: 'waiting', attempts: 0, needsJob: true, requestedAt: serverTimestamp() },
        { status: 'sent' },
        { template: { ...TEMPLATE, text: 'Other' } },
      ]) {
        await assertFails(updateDoc(entry(database), data));
      }
      await assertFails(setDoc(entry(database), fields()));
      await assertFails(deleteDoc(entry(database)));
      // Its pictures stay as they are too.
      await assertFails(setDoc(pictureAt(database, '1'), saved({ alt: 'Other' })));
      await assertFails(setDoc(pictureAt(database, '2'), saved()));
      await assertFails(deleteDoc(pictureAt(database, '1')));
    },
  );
});

describe('EC-030: the pictures of a test', () => {
  const together = (count: number, number: string, data: object = saved()) => {
    const database = signedIn();
    const batch = writeBatch(database);
    batch.set(entry(database), fields({ pictureCount: count }));
    batch.set(pictureAt(database, number), data);
    return batch.commit();
  };

  it('can be saved only together with the test', async () => {
    await assertFails(setDoc(pictureAt(signedIn(), '1'), saved()));
    await assertSucceeds(together(1, '1'));
  });

  it.each<[string, number, string, object?]>([
    ['one more than the test has', 1, '2'],
    ['the number 0', 3, '0'],
    ['the number 4', 3, '4'],
    ['a name', 3, 'one'],
    ['another kind of file', 1, '1', saved({ type: 'image/png' })],
    [
      'one that is too large',
      1,
      '1',
      saved({ data: Bytes.fromUint8Array(new Uint8Array(102_401)) }),
    ],
    ['one without a description', 1, '1', saved({ alt: '' })],
  ])('refuses %s', async (_name, count, number, data) => {
    await assertFails(together(count, number, data));
    expect(await list('testEmails')).toEqual([]);
  });
});

describe('EC-030: asking with the real store', () => {
  const ask = (database = signedIn(), pictures: TemplatePicture[] = []) =>
    new FirebaseTestEmails(database).request(
      CONTENT,
      { ...NEW, pictureCount: pictures.length },
      pictures,
    );
  const open = async () =>
    (await list('testEmails')).filter(({ status }) => status === 'waiting' || status === 'sending');

  it('saves the 3 largest pictures with the test', async () => {
    const pictures = [1, 2, 3].map((content) => picture(content, 100 * 1024));
    expect(await ask(signedIn(), pictures)).toBe(ID);
    expect(await list('testEmails')).toEqual([
      { ...NEW, pictureCount: 3, requestedAt: expect.any(Timestamp) as Timestamp },
    ]);
    const stored = await list(`testEmails/${ID}/pictures`);
    expect(stored.map(({ data }) => (data as Bytes).toUint8Array())).toEqual(
      pictures.map(({ data }) => data),
    );
  });

  it('pressed twice: returns the open test, and makes a new one after a final status', async () => {
    expect(await ask()).toBe(ID);
    await change(ID, { status: 'sending' });
    expect(await ask()).toBe(ID);
    await change(ID, { status: 'failed' });
    expect(await ask()).toBe(`${CONTENT}-2`);
    expect(await ask()).toBe(`${CONTENT}-2`);
    expect(await list('testEmails')).toHaveLength(2);
  });

  it('two devices at the same moment make one test', async () => {
    const devices = [signedIn(), signedIn(), signedIn()];
    const ids = await Promise.all(devices.map((device) => ask(device, [picture(1)])));
    expect(ids).toEqual([ID, ID, ID]);
    expect(await list('testEmails')).toHaveLength(1);
  });

  it('two devices make at most one new test right when the old one becomes final', async () => {
    const devices = [signedIn(), signedIn()];
    let last = await ask(devices[0]);
    for (let round = 0; round < 8; round++) {
      await Promise.all([ask(devices[0]), change(last, { status: 'sent' }), ask(devices[1])]);
      expect((await open()).length).toBeLessThanOrEqual(1);
      last = await ask(devices[round % 2]);
      expect(await open()).toHaveLength(1);
    }
  }, 60_000);

  it('AC-5: follows a test until told to stop', async () => {
    const store = new FirebaseTestEmails(signedIn());
    const id = await store.request(CONTENT, NEW, []);
    const seen: TestStatus[] = [];
    const onError = vi.fn();
    const stop = store.watch(id, (status) => seen.push(status), onError);
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({ status: 'waiting', isDelayed: false }));
    await change(id, { status: 'uncertain', reason: 'run-stopped' });
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({ status: 'uncertain' }));
    stop();
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports that a test cannot be followed', async () => {
    const onError = vi.fn();
    const store = new FirebaseTestEmails(signedIn('ana@example.com'));
    const stop = store.watch(ID, vi.fn(), onError);
    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: 'permission-denied' }),
      ),
    );
    stop();
  });
});
