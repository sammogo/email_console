/** EC-035: restoring a backup with the real rules and the real connection. */
import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Bytes,
  collectionGroup,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type Firestore,
  type Query,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeBackups } from '../../src/adapters/fakes/fake-backups.ts';
import { FakeClock } from '../../src/adapters/fakes/fake-clock.ts';
import {
  FAKE_DATE,
  fakeBackupFile,
  fakeCampaign,
  fakeCode,
  fakeCounts,
  fakeDraft,
  fakeId,
  fakePicture,
  fakeRecipient,
  fakeTemplate,
  hashOf,
  putCustomer,
} from '../../src/adapters/fakes/fake-records.ts';
import { FirebaseBackups } from '../../src/adapters/firebase-backups.ts';
import { FirebaseCustomers } from '../../src/adapters/firebase-customers.ts';
import { planRestore } from '../../src/modules/backup/plan-restore.ts';
import { openBackup } from '../../src/modules/backup/read-backup.ts';
import { summarize } from '../../src/modules/backup/restore-summary.ts';
import { restore } from '../../src/modules/backup/restore.ts';
import type { Customer } from '../../src/modules/contacts/customers.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

type Fields = Record<string, unknown>;
const OWNER = 'owner@example.com';
const ANA = fakeId('ana');
const LATER = new Date('2026-01-04T10:00:00.000Z');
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

const withoutRules = async <T>(work: (database: Firestore) => Promise<T>): Promise<T> => {
  let result: T;
  await environment.withSecurityRulesDisabled(async (context) => {
    result = await work(context.firestore() as unknown as Firestore);
  });
  return result!;
};
const put = (records: Record<string, Fields>) =>
  withoutRules(async (database) => {
    const batch = writeBatch(database);
    for (const [path, data] of Object.entries(records)) batch.set(doc(database, path), data);
    await batch.commit();
  });
const signedIn = (email = OWNER, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
const signedOut = () => environment.unauthenticatedContext().firestore() as unknown as Firestore;
const save = (path: string, data: Fields, database = signedIn()) =>
  setDoc(doc(database, path), data);
const statusesIn = async (all: Query) =>
  (await getDocs(all)).docs.map((one) => one.data()['status'] as string);
const without = (data: Fields, ...names: string[]): Fields =>
  Object.fromEntries(Object.entries(data).filter(([name]) => !names.includes(name)));

const services = () => ({
  backups: new FirebaseBackups(signedIn()),
  clock: new FakeClock(),
  sha256: (text: string) => Promise.resolve(hashOf(text)),
});
const open = async (source: FakeBackups) => {
  const file = new Blob([await fakeBackupFile(source)]);
  const opened = await openBackup(file, services().sha256);
  if (opened.status !== 'opened') throw new Error(opened.status);
  return opened.backup;
};
const planOf = async (source: FakeBackups) =>
  (await planRestore(services(), await open(source), () => true))!;
const run = async (source: FakeBackups, isWanted = () => true) =>
  restore(services(), await planOf(source), isWanted, () => {});

describe('a restore with the real rules', () => {
  const fill = ({ records }: FakeBackups) => {
    putCustomer(records, 'ana', { groupIds: ['loyal'], neutralGreeting: true });
    putCustomer(records, 'bea');
    records.set('groups/loyal', { name: 'Loyal' });
    records.set(
      'templates/spring',
      fakeTemplate('Spring', { buttonLabel: 'Go', buttonUrl: 'https://example.com' }),
    );
    const details = { name: 'Sunny Shop', address: '1 Main Street', email: '', phone: '555' };
    records.set('settings/business', details);
    records.set('settings/sending', { dailyLimit: 70 });
    records.set(`suppressions/${fakeId('bea')}`, {
      ...{ unsubscribedAt: FAKE_DATE, unsubscribedVia: 'import', bouncedAt: LATER },
    });
    records.set(`movedAddresses/${fakeId('old')}`, { linkCode: fakeCode('ana') });
    records.set(`unsubscribes/${fakeCode('ana')}`, { at: FAKE_DATE, applied: false });
    records.set('campaigns/draft', fakeDraft('Draft', { createdBy: 'helper@example.com' }));
    const finished = { counts: fakeCounts(2, { sent: 1, failed: 1 }), finishedAt: LATER };
    records.set('campaigns/done', fakeCampaign('Done', 'finished', finished));
    records.set(`campaigns/done/recipients/${ANA}`, fakeRecipient('ana', 'sent'));
    records.set(
      `campaigns/done/recipients/${fakeId('gone')}`,
      fakeRecipient('gone', 'failed', {
        ...{ email: '', firstName: '', lastName: '', isErased: true },
        ...{ reason: 'refused-by-gmail', sendingAt: FAKE_DATE, neutralGreeting: true },
      }),
    );
    records.set('campaigns/going', fakeCampaign('Going', 'running', { problem: null }));
    records.set(`campaigns/going/recipients/${ANA}`, fakeRecipient('ana', 'waiting'));
    const bea = `campaigns/going/recipients/${fakeId('bea')}`;
    records.set(bea, fakeRecipient('bea', 'sending'));
    records.set('campaigns/half', {
      ...fakeDraft('Half', { status: 'preparing', attemptId: 'a'.repeat(32) }),
      progressAt: FAKE_DATE,
    });
    // EC-046: pictures, and somebody who was deleted before the backup.
    records.set('templates/spring/pictures/1', fakePicture(1));
    records.set('templates/spring/pictures/2', fakePicture(2, { position: 'below' }));
    records.set('campaigns/done/pictures/1', fakePicture(3));
    records.set(`unsubscribeLinks/${fakeCode('dora')}`, { customerIds: [fakeId('dora')] });
    records.set(`erasures/${fakeCode('dora')}`, {
      ...{ customerId: fakeId('dora'), requestedAt: FAKE_DATE, done: true },
    });
  };

  it('AC-1: brings back everything into an empty database, and then there is nothing to do', async () => {
    const source = new FakeBackups();
    fill(source);
    expect(await run(source)).toMatchObject({ status: 'done' });
    // The same restore with the fake gives the same records, so the fake can be trusted.
    const fake = { backups: new FakeBackups(), clock: new FakeClock(), sha256: services().sha256 };
    const planned = await planRestore(fake, await open(source), () => true);
    await restore(
      fake,
      planned!,
      () => true,
      () => {},
    );
    const real = new FirebaseBackups(signedIn());
    const request = `erasures/${fakeCode('dora')}`;
    for (const [path, data] of fake.backups.records) {
      // Each database has a time of its own.
      if (path === request) data['requestedAt'] = expect.any(Date);
      expect(await real.read(path).catch(() => 'hidden'), path).toEqual(
        // The panel can only save these entries, and not list them.
        path.startsWith('groupNames/') ? expect.anything() : { path, data },
      );
    }
    expect(fake.backups.records.get(`suppressions/${ANA}`)).toEqual({
      ...{ unsubscribedAt: FAKE_DATE, unsubscribedVia: 'link' },
    });
    expect(fake.backups.records.get(request)).toMatchObject({ done: false });
    expect(summarize(await planOf(source)).writes).toBe(0);
  });

  it('EC-046 AC-4: replaces the pictures of a template, also when the backup has fewer', async () => {
    const source = new FakeBackups();
    source.records.set('templates/a', fakeTemplate('A'));
    source.records.set('templates/a/pictures/1', fakePicture(1));
    source.records.set('templates/b', fakeTemplate('B'));
    await put({ 'templates/a': fakeTemplate('A'), 'templates/b': fakeTemplate('B') });
    const [old, second] = [7, 8].map((content) => {
      const { data, ...fields } = fakePicture(content);
      return { ...fields, data: Bytes.fromUint8Array(data as Uint8Array) };
    });
    await put({
      ...{ 'templates/a/pictures/1': old!, 'templates/a/pictures/2': second! },
      'templates/b/pictures/1': old!,
    });
    expect(await run(source)).toEqual({ status: 'done' });
    const read = async (path: string) => (await services().backups.read(path))?.data;
    expect(await read('templates/a/pictures/1')).toEqual(fakePicture(1));
    expect(await read('templates/a/pictures/2')).toBeUndefined();
    expect(await read('templates/b/pictures/1')).toBeUndefined();
    expect(summarize(await planOf(source)).writes).toBe(0);
  });

  it('EC-046 AC-1, AC-2, AC-3: leaves deleted customers out, and keeps who was added again', async () => {
    const source = new FakeBackups();
    const { records } = source;
    for (const name of ['ana', 'bea', 'cleo']) {
      putCustomer(records, name);
      records.set(`campaigns/a/recipients/${fakeId(name)}`, fakeRecipient(name, 'sent'));
    }
    const counts = fakeCounts(3, { sent: 3 });
    records.set('campaigns/a', fakeCampaign('A', 'finished', { counts }));
    // The panel deletes two of them, and one is added again.
    const store = new FirebaseCustomers(signedIn());
    const person = (name: string, linkCode = fakeCode(name)): Customer => ({
      ...{ id: fakeId(name), email: `${name}@example.com`, firstName: name, lastName: '' },
      ...{ linkCode, createdAt: FAKE_DATE },
    });
    for (const name of ['ana', 'bea']) {
      expect(await store.add(person(name))).toBe(true);
      expect(await store.remove(person(name))).toBe(true);
    }
    expect(await store.add(person('bea', fakeCode('new')))).toBe(true);
    const read = async (path: string) => (await services().backups.read(path))?.data;
    const bea = await read(`customers/${fakeId('bea')}`);

    expect(summarize(await planOf(source)).leftOut).toBe(1);
    expect(await run(source)).toEqual({ status: 'done' });
    expect(await read(`customers/${ANA}`)).toBeUndefined();
    expect(await read(`customers/${fakeId('bea')}`)).toEqual(bea);
    expect(await read(`customers/${fakeId('cleo')}`)).toMatchObject({ firstName: 'CLEO' });
    for (const name of ['ana', 'bea']) {
      expect(await read(`campaigns/a/recipients/${fakeId(name)}`)).toEqual({
        ...fakeRecipient(name, 'sent'),
        ...{ email: '', firstName: '', lastName: '', isErased: true },
      });
    }
    expect(await read('campaigns/a')).toMatchObject({ status: 'finished', counts });
    expect(summarize(await planOf(source)).writes).toBe(0);
  });

  it('AC-2, AC-3, AC-5: replaces what is there, and keeps blocks and campaigns', async () => {
    const source = new FakeBackups();
    fill(source);
    const running = fakeCampaign('Going', 'running');
    const bea = { bouncedAt: FAKE_DATE };
    const { records } = new FakeBackups();
    putCustomer(records, 'ana', { firstName: 'Other', linkCode: fakeCode('new') });
    records.set(`unsubscribeLinks/${fakeCode('ana')}`, { customerIds: [fakeId('x')] });
    records.set('groups/loyal', { name: 'Best' });
    records.set(`groupNames/${hashOf('best')}`, { groupId: 'loyal' });
    records.set('groups/other', { name: 'Loyal' });
    records.set(`groupNames/${hashOf('loyal')}`, { groupId: 'other' });
    records.set('templates/spring', fakeTemplate('Other'));
    records.set('settings/sending', { dailyLimit: 20 });
    records.set(`suppressions/${fakeId('bea')}`, bea);
    records.set(`suppressions/${ANA}`, { unsubscribedAt: LATER, unsubscribedVia: 'owner' });
    records.set('campaigns/going', running);
    await put(Object.fromEntries(records));

    expect(await run(source)).toMatchObject({ status: 'done' });
    const read = async (path: string) => (await services().backups.read(path))?.data;
    expect(await read(`customers/${ANA}`)).toMatchObject({
      ...{ firstName: 'ANA', linkCode: fakeCode('new') },
    });
    const { customerIds } = (await read(`unsubscribeLinks/${fakeCode('ana')}`))!;
    expect(customerIds).toEqual(expect.arrayContaining([fakeId('x'), ANA]));
    expect(await read(`suppressions/${ANA}`)).toEqual({
      ...{ unsubscribedAt: LATER, unsubscribedVia: 'owner' },
    });
    expect(await read(`suppressions/${fakeId('bea')}`)).toEqual({
      ...{ unsubscribedAt: FAKE_DATE, unsubscribedVia: 'import' },
      ...bea,
    });
    expect(await read('settings/sending')).toEqual({ dailyLimit: 20 });
    expect(await read('groups/loyal')).toEqual({ name: 'Best' });
    expect(await read('templates/spring')).toEqual(source.records.get('templates/spring'));
    expect(await read('campaigns/going')).toEqual(running);
    expect(await read(`campaigns/going/recipients/${ANA}`)).toBeUndefined();
    expect(summarize(await planOf(source)).writes).toBe(0);
  });

  it('AC-7: saves full steps, stops between them, and continues', async () => {
    const source = new FakeBackups();
    for (let index = 0; index < 201; index++) putCustomer(source.records, `c${index}`);
    source.records.set('campaigns/a', fakeCampaign('May', 'paused'));
    for (let index = 0; index < 401; index++) {
      const name = `c${index}`;
      const path = `campaigns/a/recipients/${fakeId(name)}`;
      source.records.set(path, fakeRecipient(name, 'waiting'));
    }
    let steps = 0;
    const statuses = async () => statusesIn(collection(signedIn(), 'campaigns/a/recipients'));
    // 2 steps of links, 3 reads for the blocks, 2 steps of customers, and the first 400 recipients.
    expect(await run(source, () => ++steps <= 8)).toEqual({ status: 'stopped' });
    expect(await statuses()).toEqual(Array.from({ length: 400 }, () => 'cancelled'));
    expect(await services().backups.read('campaigns/a')).toBeUndefined();

    expect(await run(source)).toEqual({ status: 'done' });
    expect(await statuses()).toEqual(Array.from({ length: 401 }, () => 'cancelled'));
    expect(summarize(await planOf(source)).writes).toBe(0);
  });

  it.each([
    ['a signed-out visitor', signedOut],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s can save nothing of it', async (_name, visitor) => {
    const database = visitor();
    await assertFails(save('campaigns/a', fakeCampaign('A', 'cancelled'), database));
    await assertFails(save('campaigns/a', fakeDraft('A'), database));
    await assertFails(
      save(`campaigns/a/recipients/${ANA}`, fakeRecipient('ana', 'sent'), database),
    );
    const backups = new FirebaseBackups(database);
    await assertFails(
      planRestore({ backups, clock: new FakeClock() }, await open(new FakeBackups()), () => true),
    );
  });
});

describe('campaigns from a backup', () => {
  const cancelled = fakeCampaign('May', 'cancelled');
  const finished = fakeCampaign('May', 'finished', {
    ...{ counts: fakeCounts(2, { sent: 2 }), finishedAt: LATER },
  });
  const never = without(
    cancelled,
    ...['template', 'details', 'pictureCount', 'confirmedBy', 'confirmedAt'],
  );
  const countsOf = (change: Fields) => ({ counts: fakeCounts(2, change) });

  it.each<[string, Fields]>([
    ['cancelled', cancelled],
    ['finished', finished],
    ['finished without a date', without(finished, 'finishedAt')],
    ['cancelled before it was confirmed', never],
    ['confirmed by somebody else', { ...cancelled, confirmedBy: 'helper@example.com' }],
  ])('can come back: %s', async (_name, data) => {
    await assertSucceeds(save('campaigns/a', data));
  });

  it.each(['running', 'paused', 'preparing', 'sent'])(
    'cannot come back as "%s"',
    async (status) => {
      await assertFails(save('campaigns/a', { ...cancelled, status }));
      await assertFails(save('campaigns/a', { ...finished, status }));
      await assertFails(save('campaigns/a', { ...never, status, progressAt: serverTimestamp() }));
    },
  );

  it.each<[string, Fields]>([
    ['another field', { ...cancelled, note: 'x' }],
    ['a problem', { ...cancelled, problem: null }],
    ['a finish date, but cancelled', { ...cancelled, finishedAt: LATER }],
    ['a finish date that is text', { ...finished, finishedAt: 'today' }],
    ['somebody left, but finished', { ...finished, ...countsOf({ sent: 1 }) }],
    ['nobody, but finished', { ...finished, counts: fakeCounts(0) }],
    ['more results than recipients', { ...cancelled, ...countsOf({ sent: 3 }) }],
    ['a negative number', { ...cancelled, ...countsOf({ sent: -1 }) }],
    ['numbers with another field', { ...cancelled, ...countsOf({ note: 1 }) }],
    ['no numbers', without(cancelled, 'counts')],
    ['no attempt', without(cancelled, 'attemptId')],
    ['a wrong attempt', { ...cancelled, attemptId: 'a' }],
    ['no email, but finished', { ...never, status: 'finished', ...countsOf({ sent: 2 }) }],
    ['a part of what was confirmed', without(cancelled, 'template')],
    ['a wrong template', { ...cancelled, template: { subject: 'Hello' } }],
    ['4 pictures', { ...cancelled, pictureCount: 4 }],
    ['a long name', { ...cancelled, name: 'a'.repeat(101) }],
    ['wrong recipients', { ...cancelled, audience: 'everyone' }],
  ])('cannot have %s', async (_name, data) => {
    await assertFails(save('campaigns/a', data));
  });

  it('can never be sent afterwards, and never replaces another one', async () => {
    const one = doc(signedIn(), 'campaigns/a');
    for (const data of [cancelled, finished]) {
      await put({ 'campaigns/a': data });
      for (const status of ['draft', 'preparing', 'running', 'paused']) {
        await assertFails(updateDoc(one, { status }));
      }
      await assertFails(setDoc(one, fakeDraft('May')));
      await assertFails(deleteDoc(one));
    }
    for (const status of ['running', 'paused']) {
      await put({ 'campaigns/a': fakeCampaign('May', status) });
      await assertFails(setDoc(one, finished));
      await assertFails(setDoc(one, { ...cancelled, name: 'Other' }));
    }
  });
});

describe('recipients from a backup', () => {
  const PATH = `campaigns/a/recipients/${ANA}`;
  const sent = fakeRecipient('ana', 'sent');
  const erased = { ...sent, email: '', firstName: '', lastName: '', isErased: true };

  it.each(['sent', 'failed', 'uncertain', 'skipped', 'cancelled'])(
    'can be "%s" while there is no such campaign, also a second time',
    async (status) => {
      await assertSucceeds(save(PATH, { ...sent, status }));
      await assertSucceeds(save(PATH, { ...sent, status, attempts: 2 }));
      await assertSucceeds(save(PATH, { ...erased, status }));
    },
  );

  it.each<[string, Fields]>([
    ['waiting', { ...sent, status: 'waiting' }],
    ['sending', { ...sent, status: 'sending' }],
    ['waiting for the first time', { ...sent, status: 'waiting', attempts: 0 }],
    ['of another status', { ...sent, status: 'new' }],
    ['with another field', { ...sent, senderId: 'one' }],
    ['with another address', { ...sent, email: 'bea@example.com' }],
    ['erased, but with a name', { ...erased, firstName: 'Ana' }],
    ['without an address, but not erased', without(erased, 'isErased')],
    ['with "isErased" that is false', { ...sent, isErased: false }],
    ['with a wrong link code', { ...sent, linkCode: 'a' }],
    ['with a wrong attempt', { ...sent, attemptId: 'a' }],
    ['with negative attempts', { ...sent, attempts: -1 }],
    ['with a long reason', { ...sent, reason: 'a'.repeat(101) }],
    ['with a wrong time', { ...sent, sendingAt: 'today' }],
    ['with a wrong greeting', { ...sent, neutralGreeting: false }],
    ['with a long name', { ...sent, firstName: 'a'.repeat(101) }],
  ])('cannot be %s', async (_name, data) => {
    await assertFails(save(PATH, data));
  });

  it.each(['draft', 'preparing', 'running', 'paused', 'cancelled', 'finished'])(
    'AC-5: nobody can add or change one while the campaign is "%s"',
    async (status) => {
      const data = status === 'draft' ? fakeDraft('May') : fakeCampaign('May', status);
      await put({ 'campaigns/a': data });
      await assertFails(save(PATH, sent));
      await put({ [PATH]: fakeRecipient('ana', 'waiting') });
      await assertFails(save(PATH, sent));
      expect((await getDoc(doc(signedIn(), PATH))).data()?.['status']).toBe('waiting');
    },
  );

  it('cannot be saved in the same step as their campaign', async () => {
    const database = signedIn();
    for (const data of [fakeDraft('May'), fakeCampaign('May', 'cancelled')]) {
      const batch = writeBatch(database);
      batch.set(doc(database, 'campaigns/a'), data);
      batch.set(doc(database, PATH), sent);
      await assertFails(batch.commit());
    }
  });

  it('cannot be deleted without their campaign', async () => {
    await put({ [PATH]: sent });
    await assertFails(deleteDoc(doc(signedIn(), PATH)));
  });

  it('nobody who was saved before a draft is ever "waiting" because of that', async () => {
    await assertSucceeds(save(PATH, { ...sent, status: 'cancelled' }));
    await assertSucceeds(save('campaigns/a', fakeDraft('May')));
    await assertFails(updateDoc(doc(signedIn(), PATH), { status: 'waiting' }));
    const all = await withoutRules((database) =>
      statusesIn(collectionGroup(database, 'recipients')),
    );
    expect(all).toEqual(['cancelled']);
  });
});

it('visitors still cannot save a request with a time or an answer of their own', async () => {
  const path = `unsubscribes/${fakeCode('ana')}`;
  await put({ [`unsubscribeLinks/${fakeCode('ana')}`]: { customerIds: [ANA] } });
  for (const database of [signedOut(), signedIn()]) {
    await assertFails(save(path, { at: FAKE_DATE, applied: false }, database));
    await assertFails(save(path, { at: FAKE_DATE, applied: true }, database));
  }
});
