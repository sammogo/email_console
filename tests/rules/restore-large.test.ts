/** EC-035: a restore of a realistic size, and everything that the new rights allow together. */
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
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirestoreRest } from '../../src/adapters/apps-script/firestore-rest.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import { FakeBackups } from '../../src/adapters/fakes/fake-backups.ts';
import { FakeClock } from '../../src/adapters/fakes/fake-clock.ts';
import { FakeGmail } from '../../src/adapters/fakes/fake-gmail.ts';
import {
  FAKE_DATE,
  fakeBackupFile,
  fakeCampaign,
  fakeCode,
  fakeCounts,
  fakeCustomer,
  fakeDraft,
  fakeId,
  fakePicture,
  fakeRecipient,
  fakeTemplate,
  hashOf,
  putCustomer,
} from '../../src/adapters/fakes/fake-records.ts';
import { fakeServices } from '../../src/adapters/fakes/fake-services.ts';
import { FirebaseBackups } from '../../src/adapters/firebase-backups.ts';
import { FirebaseCampaigns } from '../../src/adapters/firebase-campaigns.ts';
import { planRestore } from '../../src/modules/backup/plan-restore.ts';
import { openBackup } from '../../src/modules/backup/read-backup.ts';
import { summarize } from '../../src/modules/backup/restore-summary.ts';
import { restore } from '../../src/modules/backup/restore.ts';
import { confirmCampaign, openReview } from '../../src/modules/campaigns/confirm.ts';
import { sendQueue } from '../../src/modules/sending/send-queue.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { EMULATOR_TOKEN, fetchFromEmulator } from './apps-script-emulator.ts';

type Fields = Record<string, unknown>;
const OWNER = 'owner@example.com';
const MINE = 'b'.repeat(32);
const LONG = 120_000;
const DETAILS = { name: 'Sunny Shop', address: '1 Main Street', email: '', phone: '555' };
const byOwner = { unsubscribedAt: FAKE_DATE, unsubscribedVia: 'owner' };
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

const put = (records: Record<string, Fields>) =>
  environment.withSecurityRulesDisabled(async (context) => {
    const database = context.firestore() as unknown as Firestore;
    const all = Object.entries(records);
    for (let start = 0; start < all.length; start += 400) {
      const batch = writeBatch(database);
      for (const [path, data] of all.slice(start, start + 400))
        batch.set(doc(database, path), data);
      await batch.commit();
    }
  });
const signedIn = () =>
  environment
    .authenticatedContext('someone', { email: OWNER, email_verified: true })
    .firestore() as unknown as Firestore;
const always = () => true;
const services = () => ({
  backups: new FirebaseBackups(signedIn()),
  clock: new FakeClock(),
  sha256: (text: string) => Promise.resolve(hashOf(text)),
});
const planOf = async (source: FakeBackups) => {
  const file = new Blob([await fakeBackupFile(source)]);
  const opened = await openBackup(file, services().sha256);
  if (opened.status !== 'opened') throw new Error(opened.status);
  return (await planRestore(services(), opened.backup, always))!;
};
const run = async (source: FakeBackups, isWanted = always) =>
  restore(services(), await planOf(source), isWanted, () => {});
/** Everything in these collections, by path. */
const stored = async (...collections: string[]) => {
  const database = signedIn();
  const all = await Promise.all(collections.map((one) => getDocs(collection(database, one))));
  return new Map(all.flatMap(({ docs }) => docs.map((one) => [one.ref.path, one.data()] as const)));
};

/** One run of the real job on the local Firestore, which returns whom it emailed. */
const send = (clock = new FakeClock()) => {
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const gmail = new FakeGmail(clock);
  sendQueue({
    database: new FirestoreRest(apps, PROJECT_ID),
    ...{ gmail, clock, siteAddress: 'https://shop.example.com' },
    account: { id: 'shop', email: 'shop@example.com' },
  });
  return gmail.sent.map(({ to }) => to);
};

describe('EC-035: full steps', () => {
  const names = Array.from({ length: 450 }, (_, index) => `c${index}`);

  /** 450 customers in 5 groups, 230 of them blocked and 210 with 3 addresses, and 1 campaign. */
  const fill = ({ records }: FakeBackups) => {
    for (let index = 0; index < 5; index++) records.set(`groups/g${index}`, { name: `G ${index}` });
    names.forEach((name, index) => {
      putCustomer(records, name, {
        ...{ firstName: 'Zoë 🌷'.repeat(10), firstNameLower: 'zoë 🌷'.repeat(10) },
        groupIds: [`g${index % 5}`, `g${(index + 1) % 5}`],
        ...(index % 7 === 0 && { neutralGreeting: true }),
      });
      if (index < 230) records.set(`suppressions/${fakeId(name)}`, byOwner);
      if (index < 210) {
        const customerIds = [name, `${name}-old`, `${name}-older`].map(fakeId);
        records.set(`unsubscribeLinks/${fakeCode(name)}`, { customerIds });
        records.set(`movedAddresses/${fakeId(`${name}-old`)}`, { linkCode: fakeCode(name) });
      }
      records.set(`campaigns/may/recipients/${fakeId(name)}`, fakeRecipient(name, 'waiting'));
    });
    records.set('campaigns/may', fakeCampaign('May', 'running', { counts: fakeCounts(450) }));
  };

  it(
    'into an empty database: everything is there once',
    async () => {
      const source = new FakeBackups();
      fill(source);
      expect(await run(source)).toEqual({ status: 'done' });
      const people = await stored('customers');
      expect(people.size).toBe(450);
      const blocks = await stored('suppressions');
      for (const name of names.slice(0, 210)) {
        for (const one of [name, `${name}-old`, `${name}-older`]) {
          expect(blocks.has(`suppressions/${fakeId(one)}`), one).toBe(true);
        }
      }
      expect(blocks.size).toBe(230 + 2 * 210);
      const list = await stored('campaigns/may/recipients');
      expect(list.size).toBe(450);
      expect(new Set([...list.values()].map(({ status }) => status as string))).toEqual(
        new Set(['cancelled']),
      );
      expect(summarize(await planOf(source)).writes).toBe(0);
    },
    LONG,
  );

  it(
    'over data that is there: changes full steps, and each link in several turns',
    async () => {
      const source = new FakeBackups();
      fill(source);
      const now: Record<string, Fields> = {};
      for (const name of names) {
        now[`customers/${fakeId(name)}`] = fakeCustomer(name, { firstName: 'Other' });
        now[`unsubscribeLinks/${fakeCode(name)}`] = { customerIds: [fakeId(name)] };
        // The bounce stays, and the unsubscribe from the backup is added.
        now[`suppressions/${fakeId(name)}`] = { bouncedAt: FAKE_DATE };
      }
      await put(now);
      const { tallies } = summarize(await planOf(source));
      expect(tallies.customers).toEqual({ add: 0, change: 450, same: 0 });
      expect(tallies.links).toEqual({ add: 0, change: 210, same: 240 });
      expect(await run(source)).toEqual({ status: 'done' });
      const links = await stored('unsubscribeLinks');
      const sizes = [...links.values()].map((link) => (link['customerIds'] as unknown[]).length);
      expect(sizes.filter((size) => size === 3)).toHaveLength(210);
      const blocks = await stored('suppressions');
      expect(blocks.get(`suppressions/${fakeId('c5')}`)).toMatchObject({
        ...{ unsubscribedVia: 'owner', bouncedAt: expect.anything() as unknown },
      });
      expect(Object.keys(blocks.get(`suppressions/${fakeId('c449')}`)!)).toEqual(['bouncedAt']);
      expect(summarize(await planOf(source)).writes).toBe(0);
    },
    LONG,
  );

  it(
    'the largest records: 20 long templates and a draft with 1,500 customers',
    async () => {
      const source = new FakeBackups();
      for (let index = 0; index < 21; index++) {
        const text = '✿'.repeat(10_000);
        source.records.set(`templates/t${index}`, fakeTemplate(`T ${index}`, { text }));
      }
      const some = Array.from({ length: 1500 }, (_, index) => `s${index}`);
      const audience = {
        ...{ everyone: false, groupIds: [], excludedGroupIds: [] },
        ...{ customerIds: some.map(fakeId), linkCodes: some.map(fakeCode) },
      };
      source.records.set('campaigns/draft', fakeDraft('Draft', { audience }));
      expect(await run(source)).toEqual({ status: 'done' });
      expect((await stored('templates')).size).toBe(21);
      expect(summarize(await planOf(source)).writes).toBe(0);
    },
    LONG,
  );
});

it(
  'EC-046 AC-4: the largest pictures and many requests, in full steps',
  async () => {
    const source = new FakeBackups();
    const { records } = source;
    const largest = (content: number) => {
      const data = new Uint8Array(100 * 1024).fill(content);
      data.set([0xff, 0xd8, 0xff]);
      return fakePicture(content, { data });
    };
    const text = '✿'.repeat(10_000);
    // One full step of templates and one more.
    for (let index = 0; index < 6; index++) {
      records.set(`templates/t${index}`, fakeTemplate(`T ${index}`, { text }));
      for (const number of [1, 2, 3]) {
        records.set(`templates/t${index}/pictures/${number}`, largest(index * 3 + number));
      }
    }
    records.set('campaigns/may', fakeCampaign('May', 'running', { pictureCount: 3 }));
    for (const number of [1, 2, 3]) {
      records.set(`campaigns/may/pictures/${number}`, largest(100 + number));
    }
    const gone = Array.from({ length: 11 }, (_, index) => `gone${index}`);
    for (const name of gone) {
      records.set(`unsubscribeLinks/${fakeCode(name)}`, { customerIds: [fakeId(name)] });
      records.set(`erasures/${fakeCode(name)}`, {
        ...{ customerId: fakeId(name), requestedAt: FAKE_DATE, done: true },
      });
    }
    // The rules look at the customer too, so these addresses belong to somebody else by now.
    await put(
      Object.fromEntries(
        gone.map((name) => [
          `customers/${fakeId(name)}`,
          fakeCustomer(name, { linkCode: fakeCode(`${name} again`) }),
        ]),
      ),
    );
    expect(await run(source)).toEqual({ status: 'done' });
    const { backups } = services();
    const pictures = [...records].filter(([path]) => path.includes('/pictures/'));
    expect(pictures).toHaveLength(21);
    for (const [path, data] of pictures) {
      const found = await backups.read(path);
      // Comparing 100 KB with toEqual() is slow.
      const isEqual = Buffer.from(found!.data['data'] as Uint8Array).equals(
        Buffer.from(data['data'] as Uint8Array),
      );
      expect(isEqual, path).toBe(true);
      expect({ ...found!.data, data: 0 }).toEqual({ ...data, data: 0 });
    }
    expect((await stored('erasures')).size).toBe(11);
    expect(summarize(await planOf(source)).writes).toBe(0);
  },
  LONG,
);

it(
  'EC-046 AC-1, AC-2: a full step of deleted customers and recipients, also at the last moment',
  async () => {
    const source = new FakeBackups();
    const { records } = source;
    const names = Array.from({ length: 401 }, (_, index) => `c${index}`);
    for (const name of names) {
      putCustomer(records, name);
      records.set(`campaigns/may/recipients/${fakeId(name)}`, fakeRecipient(name, 'sent'));
    }
    const counts = fakeCounts(401, { sent: 401 });
    records.set('campaigns/may', fakeCampaign('May', 'finished', { counts, pictureCount: 3 }));
    for (const number of [1, 2, 3]) {
      records.set(`campaigns/may/pictures/${number}`, fakePicture(number));
    }
    const request = (name: string) => ({
      [`erasures/${fakeCode(name)}`]: {
        ...{ customerId: fakeId(name), requestedAt: FAKE_DATE, done: true },
      },
    });
    const requestsOf = (some: string[]) =>
      Object.assign({}, ...some.map(request)) as Record<string, Fields>;
    // 200 of them were deleted before the plan, and all others while the campaign is saved.
    await put(requestsOf(names.slice(0, 200)));
    const planned = await planOf(source);
    expect(summarize(planned).leftOut).toBe(200);
    const all = services();
    const { backups } = all;
    let steps = 0;
    const change = backups.change.bind(backups);
    backups.change = async (work) => {
      const before = await backups.read('campaigns/may/pictures/1');
      if (before && steps++ === 0) await put(requestsOf(names.slice(200)));
      return change(work);
    };
    expect(await restore(all, planned, always, () => {})).toEqual({ status: 'done' });
    // The step that erases the other 201, and the step with the campaign.
    expect(steps).toBe(2);
    expect((await stored('customers')).size).toBe(201);
    const list = [...(await stored('campaigns/may/recipients')).values()];
    expect(list).toHaveLength(401);
    const nobody = { email: '', firstName: '', lastName: '', isErased: true, status: 'sent' };
    for (const one of list) expect(one).toMatchObject(nobody);
    expect((await stored('campaigns')).get('campaigns/may')).toMatchObject({
      ...{ status: 'finished', counts },
    });
  },
  LONG,
);

describe('EC-035: the new rights together', () => {
  const LIST = 'campaigns/may/recipients';
  const one = (name: string) => `${LIST}/${fakeId(name)}`;
  const start = () => ({ status: 'preparing', attemptId: MINE, progressAt: serverTimestamp() });
  const finish = () => ({
    ...{ status: 'running', attemptId: MINE, progressAt: deleteField(), pictureCount: 0 },
    ...{ template: fakeTemplate('May'), details: DETAILS, counts: fakeCounts(1) },
    ...{ confirmedBy: OWNER, confirmedAt: serverTimestamp() },
  });
  const waiting = async () =>
    [...(await stored(LIST))]
      .filter(([, { status }]) => status === 'waiting')
      .map(([path]) => path);

  it('leftovers of a restore are never sent, also when a draft with that ID skips the app', async () => {
    const database = signedIn();
    const campaign = doc(database, 'campaigns/may');
    for (const [name, status] of Object.entries({ ana: 'cancelled', bea: 'sent' })) {
      await assertSucceeds(setDoc(doc(database, one(name)), fakeRecipient(name, status)));
    }
    await assertSucceeds(setDoc(campaign, fakeDraft('May')));
    await assertSucceeds(updateDoc(campaign, start()));
    // While the campaign is there, the list can only be changed as a part of the attempt.
    for (const status of ['waiting', 'sent', 'cancelled']) {
      await assertFails(setDoc(doc(database, one('ana')), fakeRecipient('ana', status)));
    }
    await assertSucceeds(updateDoc(campaign, finish()));
    expect(await waiting()).toEqual([]);
    for (const name of ['ana', 'bea', 'new']) {
      await assertFails(setDoc(doc(database, one(name)), fakeRecipient(name, 'cancelled')));
      await assertFails(updateDoc(doc(database, one(name)), { status: 'waiting' }));
    }
    // It cannot be deleted either, so its ID never becomes free for another list.
    await assertFails(deleteDoc(campaign));
  });

  it('a draft that is deleted and made again cannot carry anybody over as "waiting"', async () => {
    const database = signedIn();
    const campaign = doc(database, 'campaigns/may');
    await assertSucceeds(setDoc(campaign, fakeDraft('May')));
    await assertSucceeds(deleteDoc(campaign));
    for (const status of ['waiting', 'sending']) {
      await assertFails(setDoc(doc(database, one('ana')), fakeRecipient('ana', status)));
      await assertFails(
        setDoc(doc(database, one('ana')), fakeRecipient('ana', status, { attempts: 0 })),
      );
    }
    await assertSucceeds(setDoc(doc(database, one('ana')), fakeRecipient('ana', 'cancelled')));
    // Deleting a finished or cancelled campaign, to restore it with other people, is impossible.
    await assertSucceeds(setDoc(campaign, fakeCampaign('May', 'cancelled')));
    await assertFails(deleteDoc(campaign));
    await assertFails(deleteDoc(doc(database, one('ana'))));
  });

  it('the app replaces leftovers by exactly the people of the review', async () => {
    // A restore stopped after the recipients, and then a draft with that ID was made.
    const source = new FakeBackups();
    source.records.set('campaigns/may', fakeCampaign('May', 'running'));
    for (const name of ['ana', 'gone']) {
      source.records.set(one(name), fakeRecipient(name, 'waiting'));
    }
    let steps = 0;
    // 3 reads for the blocks, and then the step with the recipients.
    expect(await run(source, () => ++steps <= 4)).toEqual({ status: 'stopped' });
    expect((await stored(LIST)).size).toBe(2);
    await put({ 'campaigns/may': fakeDraft('May') });

    const { campaigns: _fake, ...others } = fakeServices();
    await others.business.save(DETAILS);
    others.senders.entries = [
      { id: 's', email: 'shop@example.com', lastRunAt: others.clock.now(), emailsLeft: 9 },
    ];
    others.senders.chosen = 's';
    const { updatedAt: _date, ...content } = fakeTemplate('Spring');
    await others.templates.add(
      { ...(content as object), id: 'spring', updatedAt: FAKE_DATE } as Parameters<
        typeof others.templates.add
      >[0],
      [],
    );
    for (const name of ['ana', 'bea']) {
      await others.customers.add({
        ...{ id: fakeId(name), email: `${name}@example.com`, firstName: name, lastName: '' },
        ...{ linkCode: fakeCode(name), createdAt: FAKE_DATE },
      });
    }
    const all = { ...others, campaigns: new FirebaseCampaigns(signedIn()) };
    const { review } = await openReview(all, 'may');
    expect(await confirmCampaign(all, review!, OWNER)).toEqual({ status: 'confirmed' });
    const list = await stored(LIST);
    expect([...list.keys()].sort()).toEqual([one('ana'), one('bea')].sort());
    expect([...list.values()].map(({ status }) => status as string)).toEqual([
      'waiting',
      'waiting',
    ]);
    // The same backup cannot touch it any more.
    expect(summarize(await planOf(source)).writes).toBe(0);
  });
});

it(
  'EC-035 AC-2, AC-4: the real job sends nothing of a restored campaign, and respects the blocks',
  async () => {
    const source = new FakeBackups();
    const { records } = source;
    for (const name of ['ana', 'bea', 'cleo']) {
      putCustomer(records, name);
      records.set(`campaigns/old/recipients/${fakeId(name)}`, fakeRecipient(name, 'waiting'));
    }
    records.set('campaigns/old', fakeCampaign('Old', 'running', { counts: fakeCounts(3) }));
    records.set(`suppressions/${fakeId('bea')}`, byOwner);
    records.set(`unsubscribes/${fakeCode('cleo')}`, { at: FAKE_DATE, applied: false });
    await put({
      'settings/sender': { senderId: 'shop' },
      'settings/sending': { dailyLimit: 100 },
      'worker/state': { sentAt: [] },
    });
    expect(await run(source)).toMatchObject({ status: 'done' });
    expect(send()).toEqual([]);
    // A campaign that was confirmed before the blocks came back.
    const recipients = ['ana', 'bea', 'cleo'].map((name) => [
      `campaigns/new/recipients/${fakeId(name)}`,
      fakeRecipient(name, 'waiting', { attempts: 0 }),
    ]);
    await put({
      ...(Object.fromEntries(recipients) as Record<string, Fields>),
      'campaigns/new': fakeCampaign('New', 'running', { counts: fakeCounts(3) }),
    });
    expect(send()).toEqual(['ana@example.com']);
    const campaigns = await stored('campaigns');
    expect(campaigns.get('campaigns/new')).toMatchObject({
      ...{ status: 'finished', counts: fakeCounts(3, { sent: 1, skipped: 2 }) },
    });
    expect(campaigns.get('campaigns/old')).toMatchObject({
      ...{ status: 'cancelled', counts: fakeCounts(3) },
    });
  },
  LONG,
);
