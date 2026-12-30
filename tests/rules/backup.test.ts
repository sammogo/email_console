/** EC-034: a backup with the real rules and the real connection. */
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
  collectionGroup,
  doc,
  getCountFromServer,
  getDocs,
  setDoc,
  Timestamp,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/adapters/fakes/fake-clock.ts';
import { FirebaseBackups } from '../../src/adapters/firebase-backups.ts';
import { makeBackup, type BackupFile, type SavedRecord } from '../../src/modules/backup/backup.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const CODE = 'ab'.repeat(16);
const ID = 'ef'.repeat(32);
const TIME = 1_767_604_000_123;
const LISTED = ['unsubscribeLinks', 'unsubscribes', 'movedAddresses'];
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
  await put({ [`allowedUsers/${OWNER}`]: {} });
});

const put = (records: Record<string, Record<string, unknown>>) =>
  environment.withSecurityRulesDisabled(async (context) => {
    const database = context.firestore() as unknown as Firestore;
    const batch = writeBatch(database);
    for (const [path, data] of Object.entries(records)) batch.set(doc(database, path), data);
    await batch.commit();
  });
const signedIn = (email = OWNER, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
const signedOut = () => environment.unauthenticatedContext().firestore() as unknown as Firestore;
const make = (database: Firestore) =>
  makeBackup({ backups: new FirebaseBackups(database), clock: new FakeClock() }, () => true);

describe('the rules', () => {
  it.each(LISTED)('an approved account can list and count %s', async (name) => {
    await put({ [`${name}/${CODE}`]: { linkCode: CODE } });
    const all = collection(signedIn(), name);
    expect((await assertSucceeds(getDocs(all))).size).toBe(1);
    expect((await assertSucceeds(getCountFromServer(all))).data().count).toBe(1);
  });

  it.each([
    ['a signed-out visitor', signedOut],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s can neither list nor count them, nor make a backup', async (_name, visitor) => {
    const database = visitor();
    for (const name of LISTED) {
      await assertFails(getDocs(collection(database, name)));
      await assertFails(getCountFromServer(collection(database, name)));
      await assertFails(getDocs(collectionGroup(database, name)));
    }
    await assertFails(make(database));
  });

  it('an approved account still cannot save a wrong request or read the shared state', async () => {
    await assertFails(setDoc(doc(signedIn(), 'unsubscribes', CODE), { applied: true }));
    await assertFails(getDocs(collection(signedIn(), 'worker')));
  });
});

it('AC-2, AC-3: a backup of the real database holds every record as it was saved', async () => {
  const date = Timestamp.fromMillis(TIME);
  const $date = TIME;
  const picture = { type: 'image/jpeg', width: 10, height: 10, alt: 'A rose', position: 'above' };
  const saved = { ...picture, data: Bytes.fromUint8Array(new Uint8Array([0, 128, 255])) };
  const inFile = { ...picture, data: { $bytes: 'AID/' } };
  const customer = { email: 'ana@example.com', linkCode: CODE };
  const template = { subject: 'Hello' };
  const audience = { everyone: false, customerIds: [ID], linkCodes: [CODE] };
  await put({
    [`customers/${ID}`]: { ...customer, createdAt: date },
    'groups/loyal': { name: 'Loyal' },
    'groupNames/hash': { groupId: 'loyal' },
    'templates/t': { ...template, updatedAt: date },
    'templates/t/pictures/1': saved,
    'campaigns/a': {
      ...{ status: 'finished', audience, confirmedAt: date, finishedAt: date },
      template: { ...template, updatedAt: date },
    },
    [`campaigns/a/recipients/${ID}`]: { ...customer, status: 'sent', senderId: 'account-1' },
    'campaigns/a/pictures/1': saved,
    'settings/business': { name: 'Sunny Shop' },
    'settings/sending': { dailyLimit: 50 },
    'settings/sender': { senderId: 'account-1' },
    'senders/account-1': { email: 'shop@example.com' },
    [`suppressions/${ID}`]: { unsubscribedAt: date, unsubscribedVia: 'link' },
    [`unsubscribeLinks/${CODE}`]: { customerIds: [ID] },
    // The server saves more than milliseconds.
    [`unsubscribes/${CODE}`]: { at: new Timestamp(1_767_604_000, 123_456_000), applied: true },
    [`movedAddresses/${ID}`]: { linkCode: CODE },
    [`erasures/${CODE}`]: { customerId: ID, requestedAt: date, done: false },
    'testEmails/one': { to: OWNER },
    'worker/state': { sent: [] },
  });
  const result = await make(signedIn());
  if (result.status !== 'ready') throw new Error(result.status);
  const { records } = JSON.parse(result.parts.join('')) as BackupFile;
  const one = (path: string, data: Record<string, unknown>) => [{ path, data }];
  expect(records).toEqual({
    customers: one(`customers/${ID}`, { ...customer, createdAt: { $date } }),
    groups: one('groups/loyal', { name: 'Loyal' }),
    templates: one('templates/t', { ...template, updatedAt: { $date } }),
    templatePictures: one('templates/t/pictures/1', inFile),
    campaigns: one('campaigns/a', {
      ...{ status: 'finished', audience, confirmedAt: { $date }, finishedAt: { $date } },
      template: { ...template, updatedAt: { $date } },
    }),
    campaignRecipients: one(`campaigns/a/recipients/${ID}`, { ...customer, status: 'sent' }),
    campaignPictures: one('campaigns/a/pictures/1', inFile),
    settings: [
      ...one('settings/business', { name: 'Sunny Shop' }),
      ...one('settings/sending', { dailyLimit: 50 }),
    ],
    suppressions: one(`suppressions/${ID}`, {
      unsubscribedAt: { $date },
      unsubscribedVia: 'link',
    }),
    unsubscribeLinks: one(`unsubscribeLinks/${CODE}`, { customerIds: [ID] }),
    unsubscribes: one(`unsubscribes/${CODE}`, { at: { $date }, applied: true }),
    movedAddresses: one(`movedAddresses/${ID}`, { linkCode: CODE }),
    erasures: one(`erasures/${CODE}`, { customerId: ID, requestedAt: { $date }, done: false }),
  });
  expect(result.hasOpenErasures).toBe(true);
});

it('reads an empty database', async () => {
  expect((await make(signedIn())).status).toBe('ready');
});

it.each([
  ['the ID', 'campaigns/a/recipients', undefined, ['a', 'b', 'c', 'd', 'e']],
  ['the link code', 'customers', 'linkCode', ['e', 'd', 'c', 'b', 'a']],
])('reads page by page in the order of %s', async (_name, name, orderBy, expected) => {
  // The codes are in the opposite order of the IDs.
  const entries = ['a', 'b', 'c', 'd', 'e'].map((id, index) => [
    `${name}/${id}`,
    { linkCode: `${9 - index}` },
  ]);
  await put(Object.fromEntries(entries) as Record<string, Record<string, unknown>>);
  const backups = new FirebaseBackups(signedIn());
  expect(await backups.count(name)).toBe(5);
  const pages: string[][] = [];
  let after: SavedRecord | undefined;
  do {
    const query = { collection: name, limit: 2, ...(orderBy && { orderBy }) };
    const page: SavedRecord[] = await backups.readPage({ ...query, ...(after && { after }) });
    pages.push(page.map(({ path }) => path.slice(name.length + 1)));
    after = page.at(-1);
  } while (after);
  expect(pages.map(({ length }) => length)).toEqual([2, 2, 1, 0]);
  expect(pages.flat()).toEqual(expected);
});
