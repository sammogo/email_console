import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  collectionGroup,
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
import { fakeServices } from '../../src/adapters/fakes/fake-services.ts';
import { FirebaseCampaigns } from '../../src/adapters/firebase-campaigns.ts';
import { loadCampaign, loadCampaigns } from '../../src/modules/campaigns/campaigns.ts';
import {
  confirmCampaign,
  deleteDraft,
  openReview,
  type FrozenContent,
  type Recipient,
} from '../../src/modules/campaigns/confirm.ts';
import { newCounts } from '../../src/modules/campaigns/counts.ts';
import { EMPTY_DRAFT } from '../../src/modules/campaigns/drafts.ts';
import { EMPTY_TEMPLATE } from '../../src/modules/templates/templates.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const HELPER = 'helper@example.com';
const NOW = new Date('2026-01-05T09:00:00.000Z');
const MINE = 'a'.repeat(32);
const OLD = 'b'.repeat(32);
const DETAILS = {
  name: 'Example Shop',
  address: '1 Main Street',
  email: 'shop@example.com',
  phone: '',
};
const TEMPLATE = {
  ...EMPTY_TEMPLATE,
  name: 'Spring news',
  subject: 'Hello',
  text: 'Hi {{firstName}}',
  updatedAt: NOW,
};
const frozen = (total = 1): FrozenContent => ({
  template: TEMPLATE,
  details: DETAILS,
  counts: newCounts(total),
  pictureCount: 0,
  confirmedBy: OWNER,
});
/** As the database holds a draft. */
const DRAFT = {
  name: 'May sale',
  templateId: 'spring',
  audience: { ...EMPTY_DRAFT.audience, everyone: true },
  status: 'draft',
  createdBy: OWNER,
  createdAt: Timestamp.fromDate(NOW),
};
const minutesAgo = (minutes: number) => Timestamp.fromMillis(Date.now() - minutes * 60_000);
const preparing = (minutes = 0) => ({
  ...DRAFT,
  status: 'preparing',
  attemptId: MINE,
  progressAt: minutesAgo(minutes),
});
const running = {
  ...DRAFT,
  ...frozen(),
  status: 'running',
  attemptId: MINE,
  confirmedAt: Timestamp.fromDate(NOW),
};
/** What turns a campaign that is being prepared into one that is sent. */
const finish = () => ({
  ...frozen(),
  status: 'running',
  attemptId: MINE,
  progressAt: deleteField(),
  confirmedAt: serverTimestamp(),
});
const progress = (attemptId = MINE) => ({ attemptId, progressAt: serverTimestamp() });
const release = () => ({ status: 'draft', attemptId: deleteField(), progressAt: deleteField() });

const idOf = (email: string) => createHash('sha256').update(email).digest('hex');
const recipient = (name: string): Recipient => ({
  id: idOf(`${name}@example.com`),
  email: `${name}@example.com`,
  firstName: name,
  lastName: 'Example',
  linkCode: idOf(name),
  status: 'waiting',
  attempts: 0,
});
const ANA = recipient('ana');
const BEA = recipient('bea');
/** As the database holds it. */
const saved = ({ id: _id, ...fields }: Recipient, attemptId = MINE) => ({ ...fields, attemptId });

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
    await setDoc(doc(database, 'allowedUsers', HELPER), {});
  });
});

const signedIn = (email = OWNER, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
/** Each call is another device. */
const connect = (email = OWNER) => new FirebaseCampaigns(signedIn(email));
const campaign = (database = signedIn()) => doc(database, 'campaigns', 'one');
const entry = ({ id }: Recipient, database = signedIn()) =>
  doc(database, 'campaigns', 'one', 'recipients', id);
/** Puts a campaign with this list into the database. */
const put = (data: object, ...people: Recipient[]) =>
  withoutRules(async (database) => {
    await setDoc(campaign(database), data);
    for (const one of people) await setDoc(entry(one, database), saved(one));
  });
const stored = async () => (await getDoc(campaign())).data();
const storedList = async () => {
  const { docs } = await getDocs(collection(signedIn(), 'campaigns', 'one', 'recipients'));
  return Object.fromEntries(docs.map((one) => [one.id, one.data()]));
};
/** Saves a recipient together with this change of the campaign. */
const saveWith = (change: object, one = ANA, data: object = saved(one)) => {
  const database = signedIn();
  const batch = writeBatch(database);
  batch.set(entry(one, database), data);
  batch.update(campaign(database), change);
  return batch.commit();
};
const deleteWith = (change: object, one = ANA) => {
  const database = signedIn();
  const batch = writeBatch(database);
  batch.delete(entry(one, database));
  batch.update(campaign(database), change);
  return batch.commit();
};

/** Everything except the campaigns comes from fakes. */
const setUp = async (count: number) => {
  const { campaigns: _fake, ...others } = fakeServices();
  await others.business.save(DETAILS);
  others.senders.entries = [
    { id: 's', email: 'sender@example.com', lastRunAt: others.clock.now(), emailsLeft: 9 },
  ];
  others.senders.chosen = 's';
  await others.templates.add({ ...TEMPLATE, id: 'spring' }, []);
  const people = Array.from({ length: count }, (_, index) => recipient(`c${index}`));
  for (const { status: _status, attempts: _attempts, ...one } of people) {
    await others.customers.add({ ...one, createdAt: NOW });
  }
  await put(DRAFT);
  return { people, services: { ...others, campaigns: connect() } };
};

describe('EC-024: confirming with the real rules', () => {
  it('AC-1, AC-4: saves 1,400 recipients, and replaces the leftovers of a stopped attempt', async () => {
    const { people, services } = await setUp(1400);
    const { review } = await openReview(services, 'one');
    const { campaigns } = services;
    const change = campaigns.changeRecipients.bind(campaigns);
    let steps = 0;
    vi.spyOn(campaigns, 'changeRecipients').mockImplementation((...values) => {
      steps += 1;
      return steps > 2 ? Promise.reject(new Error('stopped')) : change(...values);
    });
    expect(await confirmCampaign(services, review!, OWNER)).toMatchObject({ status: 'stopped' });
    expect(Object.keys(await storedList())).toHaveLength(800);
    expect(await campaigns.runningCounts()).toEqual([]);
    expect(await loadCampaigns(campaigns)).toMatchObject([{ status: 'preparing' }]);

    await withoutRules((database) => updateDoc(campaign(database), { progressAt: minutesAgo(5) }));
    // A customer whom the stopped attempt had saved is gone by now.
    const removed = Object.keys(await storedList())[0]!;
    const gone = people.find(({ id }) => id === removed)!;
    await services.customers.remove(gone);
    const again = { ...services, campaigns: connect() };
    const second = await openReview(again, 'one');
    expect(await confirmCampaign(again, second.review!, 'Owner@Example.com')).toEqual({
      status: 'confirmed',
    });
    const { attemptId, confirmedAt, ...others } = (await stored())!;
    expect(others).toEqual({
      ...DRAFT,
      ...frozen(1399),
      template: { ...TEMPLATE, updatedAt: Timestamp.fromDate(NOW) },
      status: 'running',
    });
    expect(attemptId).toMatch(/^[0-9a-f]{32}$/);
    expect(confirmedAt).toBeInstanceOf(Timestamp);
    expect(await storedList()).toEqual(
      Object.fromEntries(
        people
          .filter((one) => one !== gone)
          .map((one) => [one.id, saved(one, attemptId as string)]),
      ),
    );
    expect(await connect(HELPER).runningCounts()).toEqual([newCounts(1399)]);
  }, 60_000);

  it('AC-5: only one of two devices confirms at the same moment', async () => {
    const { people, services } = await setUp(3);
    const { review } = await openReview(services, 'one');
    const results = await Promise.all(
      [OWNER, HELPER].map((email) =>
        confirmCampaign({ ...services, campaigns: connect(email) }, review!, email),
      ),
    );
    expect(results.map(({ status }) => status).sort()).toEqual(['confirmed', 'elsewhere']);
    expect(Object.keys(await storedList()).sort()).toEqual(people.map(({ id }) => id).sort());
    expect(await services.campaigns.runningCounts()).toEqual([newCounts(3)]);
  });

  it('AC-3: a stopped attempt becomes a draft after 5 minutes, and not before', async () => {
    await put(preparing(4));
    expect(await loadCampaign(connect(), 'one')).toMatchObject({ status: 'preparing' });
    await put(preparing(5));
    expect(await loadCampaign(connect(HELPER), 'one')).toMatchObject({ status: 'draft' });
    expect(await stored()).toEqual(DRAFT);
    expect(await connect().releaseStopped('one')).toBe(true);
  });

  it('AC-4: deletes a draft with its leftovers', async () => {
    await put(DRAFT, ANA, BEA);
    await deleteDraft(connect(), 'one');
    expect([await stored(), await storedList()]).toEqual([undefined, {}]);
  });

  it('AC-5: an old attempt can do nothing any more', async () => {
    await put(preparing(), ANA);
    const before = await stored();
    const change = { save: [BEA], remove: [ANA.id] };
    expect(await connect().changeRecipients('one', OLD, change)).toBe(false);
    expect(await connect().finishAttempt('one', OLD, frozen())).toBe(false);
    expect(await stored()).toEqual(before);
    expect(await storedList()).toEqual({ [ANA.id]: saved(ANA) });
  });
});

describe('EC-024 AC-6: every change of the status', () => {
  const start = () => ({ status: 'preparing', attemptId: MINE, progressAt: serverTimestamp() });

  it('allows draft to preparing to running', async () => {
    await put(DRAFT);
    await assertSucceeds(updateDoc(campaign(), start()));
    await assertSucceeds(updateDoc(campaign(), progress()));
    await assertSucceeds(updateDoc(campaign(), { ...finish(), pictureCount: 3 }));
    expect(await stored()).toMatchObject({ status: 'running', pictureCount: 3 });
  });

  it('allows preparing to draft after 5 minutes only', async () => {
    await put(preparing(4.9));
    await assertFails(updateDoc(campaign(), release()));
    await put(preparing(5));
    await assertSucceeds(updateDoc(campaign(), release()));
    expect(await stored()).toEqual(DRAFT);
  });

  it.each<[string, object, () => object]>([
    ['draft to running', DRAFT, () => ({ ...finish(), progressAt: deleteField() })],
    ['draft to another status', DRAFT, () => ({ status: 'paused' })],
    ['draft to preparing without an attempt', DRAFT, () => ({ status: 'preparing' })],
    ['a strange attempt ID', DRAFT, () => ({ ...start(), attemptId: 'mine' })],
    ['an attempt ID that is not text', DRAFT, () => ({ ...start(), attemptId: 1 })],
    ['a start in the future', DRAFT, () => ({ ...start(), progressAt: minutesAgo(-60) })],
    ['a start that changes the draft', DRAFT, () => ({ ...start(), name: 'June sale' })],
    ['a start with another field', DRAFT, () => ({ ...start(), note: 'x' })],
    ['a new attempt before the old one is released', preparing(9), () => progress(OLD)],
    [
      'a new start before the old one is released',
      preparing(9),
      () => ({ ...start(), attemptId: OLD }),
    ],
    ['progress in the future', preparing(), () => ({ progressAt: minutesAgo(-60) })],
    ['a change while preparing', preparing(), () => ({ ...progress(), name: 'June sale' })],
    ['a new template while preparing', preparing(), () => ({ ...progress(), templateId: 'x' })],
    ['a release that changes the draft', preparing(9), () => ({ ...release(), name: 'June sale' })],
    ['a release that keeps the attempt', preparing(9), () => ({ status: 'draft' })],
    ['preparing to another status', preparing(9), () => ({ status: 'paused' })],
    ['a finish by an old attempt', preparing(), () => ({ ...finish(), attemptId: OLD })],
    ['a finish without a new status', preparing(), () => ({ ...finish(), status: 'preparing' })],
    ['a finish that changes the name', preparing(), () => ({ ...finish(), name: 'June sale' })],
    ['a finish that keeps the progress', preparing(), () => ({ ...finish(), ...progress() })],
    ['a finish in the name of others', preparing(), () => ({ ...finish(), confirmedBy: HELPER })],
    ['a finish at another time', preparing(), () => ({ ...finish(), confirmedAt: NOW })],
    ['a finish without a template', preparing(), () => ({ ...finish(), template: {} })],
    ['a finish without details', preparing(), () => ({ ...finish(), details: 'none' })],
    ['a finish without recipients', preparing(), () => ({ ...finish(), counts: newCounts(0) })],
    [
      'a finish with emails that are already sent',
      preparing(),
      () => ({ ...finish(), counts: { ...newCounts(3), sent: 1 } }),
    ],
    [
      'a finish with another count',
      preparing(),
      () => ({ ...finish(), counts: { ...newCounts(3), opened: 1 } }),
    ],
    [
      'a finish that does not say whether there are pictures',
      preparing(),
      () => ({ ...finish(), pictureCount: deleteField() }),
    ],
    ['a finish with too many pictures', preparing(), () => ({ ...finish(), pictureCount: 4 })],
    ['a finish with fewer than 0 pictures', preparing(), () => ({ ...finish(), pictureCount: -1 })],
    ['a finish with half a picture', preparing(), () => ({ ...finish(), pictureCount: 0.5 })],
    ['a finish with a strange status', preparing(), () => ({ ...finish(), status: 'finished' })],
    ['the pictures of a running campaign', running, () => ({ pictureCount: 1 })],
    ['draft to finished', DRAFT, () => ({ status: 'finished' })],
    ['finished to running', { ...running, status: 'finished' }, () => ({ status: 'running' })],
    ['finished to draft', { ...running, status: 'finished' }, () => ({ status: 'draft' })],
    [
      'the counters of a finished campaign',
      { ...running, status: 'finished' },
      () => ({ 'counts.sent': 1 }),
    ],
    ['running to draft', running, () => ({ status: 'draft' })],
    [
      'running to a complete draft',
      running,
      () => ({
        ...release(),
        ...Object.fromEntries(
          ['template', 'details', 'counts', 'confirmedBy', 'confirmedAt'].map((name) => [
            name,
            deleteField(),
          ]),
        ),
      }),
    ],
    ['running to preparing', running, start],
    ['running to running', running, finish],
    ['running to paused', running, () => ({ status: 'paused' })],
    ['running to finished', running, () => ({ status: 'finished' })],
    ['the email of a running campaign', running, () => ({ 'template.text': 'Other' })],
    ['the details of a running campaign', running, () => ({ 'details.name': 'Other' })],
    ['the counters of a running campaign', running, () => ({ 'counts.sent': 1 })],
    ['the name of a running campaign', running, () => ({ name: 'Other' })],
  ])('denies %s', async (_name, data, change) => {
    await put(data);
    const before = await stored();
    await assertFails(updateDoc(campaign(), change() as Record<string, never>));
    expect(await stored()).toEqual(before);
  });

  it.each(['preparing', 'running', 'paused', 'cancelled', 'finished'])(
    'denies deleting a campaign that is %s, and replacing it with a draft',
    async (status) => {
      await put({ ...running, status, progressAt: minutesAgo(0) });
      await assertFails(deleteDoc(campaign()));
      await assertFails(setDoc(campaign(), DRAFT));
      await assertFails(connect().removeDraft('one'));
      expect((await stored())!['status']).toBe(status);
    },
  );

  it.each([preparing(), running])(
    'denies starting with a status that is not draft',
    async (data) => {
      await assertFails(setDoc(campaign(), data));
      await assertFails(setDoc(campaign(), { ...data, progressAt: serverTimestamp() }));
    },
  );
});

describe('EC-024 AC-6: the recipients', () => {
  it('can be saved, replaced and deleted by the current attempt', async () => {
    await put(preparing());
    await assertSucceeds(saveWith(progress()));
    await assertSucceeds(saveWith(progress(), BEA, { ...saved(BEA), neutralGreeting: true }));
    await assertSucceeds(saveWith(progress(), ANA, { ...saved(ANA), firstName: 'Anna' }));
    expect(Object.keys(await storedList())).toHaveLength(2);
    await assertSucceeds(deleteWith(progress()));
    expect(await storedList()).toEqual({ [BEA.id]: { ...saved(BEA), neutralGreeting: true } });
  });

  it('cannot be changed by an old attempt, whatever it sends', async () => {
    await put(preparing(), BEA);
    const before = await stored();
    await assertFails(saveWith(progress(OLD), ANA, saved(ANA, OLD)));
    await assertFails(saveWith(progress(OLD), ANA, saved(ANA)));
    await assertFails(saveWith(progress(), ANA, saved(ANA, OLD)));
    await assertFails(deleteWith(progress(OLD), BEA));
    expect(await stored()).toEqual(before);
    expect(await storedList()).toEqual({ [BEA.id]: saved(BEA) });
  });

  it.each<[string, object]>([
    ['a draft', DRAFT],
    ['a campaign that is prepared, without its progress', preparing()],
    ['a running campaign', running],
    ['a paused campaign', { ...running, status: 'paused' }],
    ['a cancelled campaign', { ...running, status: 'cancelled' }],
    ['a finished campaign', { ...running, status: 'finished' }],
  ])('cannot be added or changed in %s', async (_name, data) => {
    await put(data, ANA);
    await assertFails(setDoc(entry(BEA), saved(BEA)));
    await assertFails(setDoc(entry(ANA), saved(ANA)));
    await assertFails(updateDoc(entry(ANA), { firstName: 'Other' }));
    await assertFails(updateDoc(entry(ANA), { status: 'sent' }));
    await assertFails(updateDoc(entry(ANA), { attempts: 1 }));
    if (data === DRAFT) await assertSucceeds(deleteDoc(entry(ANA)));
    else await assertFails(deleteDoc(entry(ANA)));
  });

  it('cannot be changed together with the first or the last step', async () => {
    await put(preparing(), BEA);
    await assertFails(saveWith(finish()));
    await assertFails(deleteWith(finish(), BEA));
    await put(running, BEA);
    await assertFails(saveWith(progress()));
    await assertFails(deleteWith(progress(), BEA));
    expect(await storedList()).toEqual({ [BEA.id]: saved(BEA) });
  });

  it('cannot be saved without a campaign', async () => {
    await assertFails(setDoc(entry(ANA), saved(ANA)));
  });

  it.each<[string, object]>([
    ['another field', { note: 'x' }],
    ['the address of somebody else', { email: BEA.email }],
    ['an address that is not text', { email: 1 }],
    ['a name that is too long', { firstName: 'a'.repeat(101) }],
    ['a last name that is not text', { lastName: null }],
    ['a short link code', { linkCode: 'abc' }],
    ['a greeting that is false', { neutralGreeting: false }],
    ['another status', { status: 'sent' }],
    ['earlier attempts', { attempts: 1 }],
  ])('cannot have %s', async (_name, change) => {
    await put(preparing());
    await assertFails(saveWith(progress(), ANA, { ...saved(ANA), ...change }));
    await assertSucceeds(saveWith(progress()));
  });
});

describe('EC-024 AC-7: without approval', () => {
  it.each<[string, () => Firestore]>([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read or write recipients or the status', async (_name, visitor) => {
    for (const data of [DRAFT, preparing(9), running]) {
      await put(data, ANA);
      const database = visitor();
      const before = await stored();
      await assertFails(getDoc(entry(ANA, database)));
      await assertFails(getDocs(collection(database, 'campaigns', 'one', 'recipients')));
      await assertFails(getDocs(collectionGroup(database, 'recipients')));
      await assertFails(setDoc(entry(BEA, database), saved(BEA)));
      await assertFails(updateDoc(entry(ANA, database), { firstName: 'Other' }));
      await assertFails(deleteDoc(entry(ANA, database)));
      const batch = writeBatch(database);
      batch.set(entry(BEA, database), saved(BEA));
      batch.update(campaign(database), progress());
      await assertFails(batch.commit());
      await assertFails(updateDoc(campaign(database), finish()));
      await assertFails(updateDoc(campaign(database), release()));
      expect(await stored()).toEqual(before);
      expect(await storedList()).toEqual({ [ANA.id]: saved(ANA) });
    }
  });
});
