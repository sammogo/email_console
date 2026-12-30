/** EC-044: the campaign's own copies of the pictures with the real rules. */
import { createHash } from 'node:crypto';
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
import { FirebaseTemplates } from '../../src/adapters/firebase-templates.ts';
import { confirmCampaign, deleteDraft, openReview } from '../../src/modules/campaigns/confirm.ts';
import { newCounts } from '../../src/modules/campaigns/counts.ts';
import { EMPTY_DRAFT } from '../../src/modules/campaigns/drafts.ts';
import type { TemplatePicture } from '../../src/modules/templates/pictures.ts';
import { EMPTY_TEMPLATE } from '../../src/modules/templates/templates.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const NOW = new Date('2026-01-05T09:00:00.000Z');
const MINE = 'a'.repeat(32);
const OLD = 'b'.repeat(32);
const DETAILS = { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' };
const TEMPLATE = {
  ...EMPTY_TEMPLATE,
  ...{ name: 'Spring news', subject: 'Hello', text: 'Hi', updatedAt: NOW },
};
const DRAFT = {
  name: 'May sale',
  templateId: 'spring',
  audience: { ...EMPTY_DRAFT.audience, everyone: true },
  status: 'draft',
  createdBy: OWNER,
  createdAt: Timestamp.fromDate(NOW),
};
const PREPARING = {
  ...DRAFT,
  status: 'preparing',
  attemptId: MINE,
  progressAt: Timestamp.fromDate(NOW),
};
const FROZEN = {
  template: TEMPLATE,
  details: DETAILS,
  counts: newCounts(1),
  pictureCount: 1,
  confirmedBy: OWNER,
};
const RUNNING = {
  ...DRAFT,
  ...FROZEN,
  status: 'running',
  attemptId: MINE,
  confirmedAt: Timestamp.fromDate(NOW),
};
const progress = (attemptId = MINE) => ({ attemptId, progressAt: serverTimestamp() });
const finish = () => ({
  ...FROZEN,
  status: 'running',
  attemptId: MINE,
  progressAt: deleteField(),
  confirmedAt: serverTimestamp(),
});

const picture = (content: number, size = 10): TemplatePicture => ({
  data: new Uint8Array(size).fill(content),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt: `Picture ${content}`,
  position: 'below',
});
/** As the database holds it. */
const saved = (one: TemplatePicture = picture(1)) => ({
  ...one,
  data: Bytes.fromUint8Array(one.data),
});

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
  await withoutRules((database) => setDoc(doc(database, 'allowedUsers', OWNER), {}));
});

const signedIn = (email = OWNER, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
const campaign = (database = signedIn()) => doc(database, 'campaigns', 'one');
const entry = (number: string, database = signedIn()) =>
  doc(database, 'campaigns', 'one', 'pictures', number);
/** Puts a campaign with the pictures 1 and 2 into the database. */
const put = (data: object) =>
  withoutRules(async (database) => {
    await setDoc(campaign(database), data);
    await setDoc(entry('1', database), saved());
    await setDoc(entry('2', database), saved(picture(2)));
  });
const stored = async () => {
  const { docs } = await getDocs(collection(signedIn(), 'campaigns', 'one', 'pictures'));
  return docs.map((one) => {
    const { data, ...fields } = one.data() as { data: Bytes };
    return { ...fields, data: data.toUint8Array() };
  });
};
/** Changes a picture together with the campaign. Without data, it is deleted. */
const changeWith = (change: object, number: string, data?: object, database = signedIn()) => {
  const batch = writeBatch(database);
  if (data) batch.set(entry(number, database), data);
  else batch.delete(entry(number, database));
  batch.update(campaign(database), change);
  return batch.commit();
};

describe('EC-044: confirming with the real rules', () => {
  const setUp = async (pictures: TemplatePicture[]) => {
    const services = {
      ...fakeServices(),
      campaigns: new FirebaseCampaigns(signedIn()),
      templates: new FirebaseTemplates(signedIn()),
    };
    await services.business.save(DETAILS);
    services.senders.entries = [
      { id: 's', email: 'sender@example.com', lastRunAt: services.clock.now(), emailsLeft: 9 },
    ];
    services.senders.chosen = 's';
    await services.customers.add({
      id: createHash('sha256').update('ana@example.com').digest('hex'),
      email: 'ana@example.com',
      firstName: 'Ana',
      lastName: '',
      linkCode: 'c'.repeat(32),
      createdAt: NOW,
    });
    await services.templates.add({ ...TEMPLATE, id: 'spring' }, pictures);
    await withoutRules((database) => setDoc(campaign(database), DRAFT));
    return services;
  };
  type Services = Awaited<ReturnType<typeof setUp>>;
  const confirm = async (services: Services) => {
    const { review } = await openReview(services, 'one');
    return confirmCampaign(services, review!, OWNER);
  };
  /** The attempt stops right after its pictures were saved, and becomes a draft again. */
  const stop = async (services: Services) => {
    vi.spyOn(services.campaigns, 'finishAttempt').mockRejectedValueOnce(new Error('stopped'));
    expect(await confirm(services)).toMatchObject({ status: 'stopped' });
    await withoutRules((database) =>
      updateDoc(campaign(database), { progressAt: Timestamp.fromDate(NOW) }),
    );
    expect(await services.campaigns.releaseStopped('one')).toBe(true);
  };

  it('AC-1: keeps the 3 largest pictures after the template was deleted', async () => {
    const pictures = [1, 2, 3].map((content) => picture(content, 100 * 1024));
    const services = await setUp(pictures);
    expect(await confirm(services)).toEqual({ status: 'confirmed' });
    await services.templates.replace({ ...TEMPLATE, id: 'spring' }, [picture(9)]);
    await services.templates.remove('spring');
    expect(await stored()).toEqual(pictures);
    expect((await getDoc(campaign())).data()).toMatchObject({ pictureCount: 3 });
  });

  it('AC-2: replaces the pictures of a stopped attempt', async () => {
    const services = await setUp([picture(1), picture(2), picture(3)]);
    await stop(services);
    expect(await stored()).toHaveLength(3);
    await services.templates.replace({ ...TEMPLATE, id: 'spring' }, [picture(4)]);
    expect(await confirm(services)).toEqual({ status: 'confirmed' });
    expect(await stored()).toEqual([picture(4)]);
  });

  it.each([
    ['another picture', [picture(4)]],
    ['no picture', []],
  ])(
    'EC-046: replaces the pictures that a restore left behind by those of the review: %s',
    async (_name, pictures) => {
      // The restore stopped before the campaign, and then a draft with that ID was made.
      for (const number of [1, 2, 3]) {
        await assertSucceeds(setDoc(entry(`${number}`), saved(picture(number))));
      }
      const services = await setUp(pictures);
      expect(await stored()).toHaveLength(3);
      expect(await confirm(services)).toEqual({ status: 'confirmed' });
      expect(await stored()).toEqual(pictures);
      const { pictureCount } = (await getDoc(campaign())).data() as { pictureCount: number };
      expect(pictureCount).toBe(pictures.length);
    },
  );

  it('deletes them together with the draft', async () => {
    const services = await setUp([picture(1), picture(2), picture(3)]);
    await stop(services);
    await deleteDraft(services.campaigns, 'one');
    expect(await stored()).toEqual([]);
    expect((await getDoc(campaign())).exists()).toBe(false);
  });
});

describe('EC-044 AC-3: the pictures of a campaign', () => {
  it('can be saved, replaced and deleted by the current attempt', async () => {
    await put(PREPARING);
    await assertSucceeds(changeWith(progress(), '3', saved(picture(3))));
    await assertSucceeds(changeWith(progress(), '1', saved(picture(4))));
    await assertSucceeds(changeWith(progress(), '2'));
    expect(await stored()).toEqual([picture(4), picture(3)]);
  });

  it.each<[string, object]>([
    ['a draft', DRAFT],
    ['a campaign that is prepared, without its progress', PREPARING],
    ['a running campaign', RUNNING],
    ['a paused campaign', { ...RUNNING, status: 'paused' }],
    ['a cancelled campaign', { ...RUNNING, status: 'cancelled' }],
    ['a finished campaign', { ...RUNNING, status: 'finished' }],
  ])('cannot be added, changed or deleted in %s', async (_name, data) => {
    await put(data);
    await assertFails(setDoc(entry('3'), saved(picture(3))));
    await assertFails(setDoc(entry('1'), saved(picture(3))));
    await assertFails(updateDoc(entry('1'), { alt: 'Other' }));
    if (data === DRAFT) {
      // Only what a stopped attempt left there.
      await assertSucceeds(deleteDoc(entry('2')));
      return;
    }
    await assertFails(deleteDoc(entry('1')));
    await assertFails(new FirebaseCampaigns(signedIn()).removeDraft('one'));
    expect(await stored()).toEqual([picture(1), picture(2)]);
  });

  it('cannot be changed by an old attempt, or together with another step', async () => {
    await put(PREPARING);
    await assertFails(changeWith(progress(OLD), '1', saved(picture(3))));
    await assertFails(changeWith(progress(OLD), '1'));
    await assertFails(changeWith(finish(), '1', saved(picture(3))));
    await assertFails(changeWith(finish(), '1'));
    await put(RUNNING);
    await assertFails(changeWith(progress(), '1', saved(picture(3))));
    await assertFails(changeWith(progress(), '1'));
    expect(await stored()).toEqual([picture(1), picture(2)]);
  });

  it('EC-046: can be saved and replaced while there is no campaign, but not deleted', async () => {
    await assertSucceeds(setDoc(entry('1'), saved()));
    await assertSucceeds(setDoc(entry('1'), saved(picture(5, 100 * 1024))));
    await assertFails(deleteDoc(entry('1')));
    expect(await stored()).toEqual([picture(5, 100 * 1024)]);
  });

  it.each<[string, string, object]>([
    ['the number 0', '0', {}],
    ['the number 4', '4', {}],
    ['another field', '1', { note: 'x' }],
    ['too many bytes', '1', { data: saved(picture(1, 100 * 1024 + 1)).data }],
    ['a text instead of bytes', '1', { data: 'AAAA' }],
    ['another type', '1', { type: 'image/png' }],
    ['an empty description', '1', { alt: '' }],
    ['another position', '1', { position: 'left' }],
  ])('EC-046: cannot have %s without a campaign either', async (_name, number, change) => {
    await assertFails(setDoc(entry(number), { ...saved(), ...change }));
  });

  it('EC-046: cannot be saved in the same step as a new campaign', async () => {
    const cancelled = { ...RUNNING, status: 'cancelled' };
    for (const data of [DRAFT, cancelled]) {
      const database = signedIn();
      const batch = writeBatch(database);
      batch.set(campaign(database), data);
      batch.set(entry('1', database), saved());
      await assertFails(batch.commit());
      // The campaign alone is accepted, so it is the picture that was refused.
      await environment.clearFirestore();
      await withoutRules((all) => setDoc(doc(all, 'allowedUsers', OWNER), {}));
      await assertSucceeds(setDoc(campaign(), data));
      await assertFails(setDoc(entry('1'), saved()));
    }
  });

  it('EC-046: that a restore left behind go away with a draft that has their ID', async () => {
    await assertSucceeds(setDoc(entry('1'), saved()));
    await assertSucceeds(setDoc(campaign(), DRAFT));
    await assertFails(setDoc(entry('1'), saved(picture(2))));
    await deleteDraft(new FirebaseCampaigns(signedIn()), 'one');
    expect(await stored()).toEqual([]);
  });

  it.each<[string, string, object]>([
    ['the number 0', '0', {}],
    ['the number 4', '4', {}],
    ['another field', '3', { note: 'x' }],
    ['no bytes', '3', { data: Bytes.fromUint8Array(new Uint8Array()) }],
    ['too many bytes', '3', { data: saved(picture(1, 100 * 1024 + 1)).data }],
    ['a text instead of bytes', '3', { data: 'AAAA' }],
    ['another type', '3', { type: 'image/png' }],
    ['a width that is too large', '3', { width: 1001 }],
    ['no height', '3', { height: 0 }],
    ['an empty description', '3', { alt: '' }],
    ['another position', '3', { position: 'left' }],
  ])('cannot have %s', async (_name, number, change) => {
    await put(PREPARING);
    await assertFails(changeWith(progress(), number, { ...saved(), ...change }));
    await assertSucceeds(changeWith(progress(), '3', saved()));
  });

  it.each<[string, () => Firestore]>([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('cannot be read or changed by %s', async (_name, visitor) => {
    // EC-046: also not while there is no campaign.
    await assertFails(setDoc(entry('1', visitor()), saved()));
    for (const data of [DRAFT, PREPARING, RUNNING]) {
      await put(data);
      const database = visitor();
      await assertFails(getDoc(entry('1', database)));
      await assertFails(getDocs(collection(database, 'campaigns', 'one', 'pictures')));
      await assertFails(getDocs(collectionGroup(database, 'pictures')));
      await assertFails(setDoc(entry('3', database), saved()));
      await assertFails(deleteDoc(entry('1', database)));
      await assertFails(changeWith(progress(), '3', saved(), database));
      await assertFails(changeWith(progress(), '1', undefined, database));
    }
    expect(await stored()).toEqual([picture(1), picture(2)]);
  });
});

describe('EC-044 AC-6: the problem of a campaign', () => {
  const problem = { problem: 'damaged-pictures' };

  it.each<[string, object, () => object]>([
    ['a draft', DRAFT, () => problem],
    ['the progress of an attempt', PREPARING, () => ({ ...progress(), ...problem })],
    ['the last step', PREPARING, () => ({ ...finish(), ...problem })],
    ['a running campaign', RUNNING, () => problem],
    ['a problem that is there', { ...RUNNING, ...problem }, () => ({ problem: null })],
    ['a problem to remove', { ...RUNNING, ...problem }, () => ({ problem: deleteField() })],
  ])('cannot be changed by the panel: %s', async (_name, data, change) => {
    await put(data);
    await assertFails(updateDoc(campaign(), change() as Record<string, never>));
  });
});

describe('EC-044 AC-3: the number of pictures of a campaign', () => {
  // The job compares the pictures with this number, so a wrong one would send without a picture.
  it.each<[string, object, () => object]>([
    ['a draft', DRAFT, () => ({ pictureCount: 0 })],
    ['the progress of an attempt', PREPARING, () => ({ ...progress(), pictureCount: 0 })],
    ['a running campaign', RUNNING, () => ({ pictureCount: 0 })],
    ['a finished campaign', { ...RUNNING, status: 'finished' }, () => ({ pictureCount: 0 })],
    ['4 in the last step', PREPARING, () => ({ ...finish(), pictureCount: 4 })],
    ['no number in the last step', PREPARING, () => ({ ...finish(), pictureCount: deleteField() })],
  ])('cannot be changed or wrong: %s', async (_name, data, change) => {
    await put(data);
    await assertFails(updateDoc(campaign(), change() as Record<string, never>));
  });

  it('is saved by the last step of the current attempt', async () => {
    await put(PREPARING);
    await assertSucceeds(updateDoc(campaign(), finish()));
    expect((await getDoc(campaign())).data()).toMatchObject({ status: 'running', pictureCount: 1 });
  });
});
