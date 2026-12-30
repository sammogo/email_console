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
  Timestamp,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirebaseCampaigns } from '../../src/adapters/firebase-campaigns.ts';
import { FirebaseTemplates } from '../../src/adapters/firebase-templates.ts';
import {
  changeDraft,
  createDraft,
  createTemplateForDraft,
  EMPTY_DRAFT,
  type DraftContent,
} from '../../src/modules/campaigns/drafts.ts';
import type { TemplatePicture } from '../../src/modules/templates/pictures.ts';
import type { TemplateContent } from '../../src/modules/templates/templates.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const HELPER = 'helper@example.com';
const NOW = new Date('2026-01-05T09:00:00.000Z');
const LATER = new Date('2026-01-06T09:00:00.000Z');
const content: DraftContent = {
  name: 'Spring news',
  templateId: 'a'.repeat(32),
  audience: {
    everyone: false,
    groupIds: ['loyal'],
    customerIds: ['b'.repeat(64)],
    linkCodes: ['c'.repeat(32)],
    excludedGroupIds: ['summer'],
  },
};
const spring = { ...content, id: 'one', createdBy: OWNER, createdAt: NOW };
/** As the database holds it. */
const stored = {
  ...content,
  status: 'draft',
  createdBy: OWNER,
  createdAt: Timestamp.fromDate(NOW),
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
    await setDoc(doc(database, 'allowedUsers', HELPER), {});
  });
});

const signedIn = (email: string, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
/** Each call is another device. */
const connect = (email = OWNER, now = NOW) => ({
  campaigns: new FirebaseCampaigns(signedIn(email)),
  clock: { now: () => now },
});
const campaign = (id = 'one', email = OWNER) => doc(signedIn(email), 'campaigns', id);

describe('EC-021 AC-7: without approval', () => {
  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read, create, change or delete campaigns', async (_name, visitor) => {
    await connect().campaigns.addDraft(spring);
    const database = visitor();
    const store = new FirebaseCampaigns(database);
    const one = doc(database, 'campaigns', 'one');
    await assertFails(store.getDraft('one'));
    await assertFails(store.listDrafts());
    await assertFails(getDocs(collection(database, 'campaigns')));
    await assertFails(setDoc(doc(database, 'campaigns', 'two'), stored));
    await assertFails(setDoc(one, { ...stored, name: 'Changed' }));
    await assertFails(updateDoc(one, { name: 'Changed' }));
    await assertFails(deleteDoc(one));
    expect(await connect().campaigns.listDrafts()).toEqual([spring]);
  });
});

describe('EC-021: the draft store with the real rules', () => {
  it('AC-1: keeps a draft with all its choices', async () => {
    expect(await connect().campaigns.listDrafts()).toEqual([]);
    const created = { id: 'one', createdBy: 'Owner@Example.com' };
    expect(await createDraft(connect(), created, content)).toBe('saved');
    expect(await connect().campaigns.getDraft('one')).toEqual(spring);
    expect(await connect().campaigns.listDrafts()).toEqual([spring]);
  });

  it('keeps an incomplete draft', async () => {
    await createDraft(connect(), { id: 'one', createdBy: OWNER }, EMPTY_DRAFT);
    expect(await connect().campaigns.getDraft('one')).toEqual({ ...spring, ...EMPTY_DRAFT });
  });

  it('fits 1,500 selected customers with the longest IDs, first and later', async () => {
    const people = (digit: string): DraftContent => ({
      ...content,
      name: 'é'.repeat(100),
      audience: {
        ...content.audience,
        customerIds: Array.from({ length: 1500 }, (_, index) => `${index}`.padStart(64, digit)),
        linkCodes: Array.from({ length: 1500 }, (_, index) => `${index}`.padStart(64, digit)),
      },
    });
    const created = { id: 'one', createdBy: OWNER };
    expect(await createDraft(connect(), created, people('a'))).toBe('saved');
    expect(await connect().campaigns.getDraft('one')).toEqual({ ...spring, ...people('a') });
    expect(await changeDraft(connect(), 'one', people('b'))).toBe('saved');
    expect(await connect().campaigns.getDraft('one')).toEqual({ ...spring, ...people('b') });
  });

  it('another approved account can change a draft, and who made it when stays', async () => {
    await connect().campaigns.addDraft(spring);
    const helper = connect(HELPER, LATER);
    expect(await changeDraft(helper, 'one', EMPTY_DRAFT)).toBe('saved');
    expect(await connect().campaigns.getDraft('one')).toEqual({ ...spring, ...EMPTY_DRAFT });
  });

  it('saving a new draft again does not make a second one', async () => {
    const created = { id: 'one', createdBy: OWNER };
    await createDraft(connect(), created, EMPTY_DRAFT);
    await createDraft(connect(OWNER, LATER), created, content);
    expect(await connect().campaigns.listDrafts()).toEqual([spring]);
  });

  it('AC-6: deletes a draft, also twice, and a later save does not bring it back', async () => {
    await connect().campaigns.addDraft(spring);
    await connect().campaigns.removeDraft('one');
    await connect().campaigns.removeDraft('one');
    expect(await changeDraft(connect(), 'one', content)).toBe('missing');
    expect(await connect().campaigns.listDrafts()).toEqual([]);
  });

  it('leaves a campaign alone that is no longer a draft', async () => {
    const running = { ...stored, status: 'running' };
    await withoutRules((database) => setDoc(doc(database, 'campaigns', 'one'), running));
    const { campaigns } = connect();
    expect(await campaigns.getDraft('one')).toBeUndefined();
    expect(await campaigns.listDrafts()).toEqual([]);
    expect(await campaigns.replaceDraft('one', EMPTY_DRAFT)).toBe(false);
    await assertFails(campaigns.addDraft(spring));
    await assertFails(campaigns.removeDraft('one'));
    await assertFails(updateDoc(campaign(), { name: 'Changed' }));
    await assertFails(setDoc(campaign(), stored));
    expect((await getDoc(campaign())).data()).toEqual(running);
  });
});

describe('EC-047: a new template for a draft with the real rules', () => {
  const news: TemplateContent = {
    name: 'é'.repeat(100),
    subject: 'é'.repeat(150),
    heading: 'é'.repeat(150),
    text: 'é'.repeat(10_000),
    buttonLabel: 'é'.repeat(50),
    buttonUrl: 'https://example.com/'.padEnd(2000, 'a'),
    fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
  };
  /** The largest that the app allows. */
  const pictures = [1, 2, 3].map((byte): TemplatePicture => ({
    data: new Uint8Array(100 * 1024).fill(byte),
    type: 'image/jpeg',
    width: 1000,
    height: 750,
    alt: 'é'.repeat(200),
    position: 'below',
  }));
  const saved = { template: { ...news, id: 'new', updatedAt: NOW }, pictures };
  const templates = () => new FirebaseTemplates(signedIn(OWNER));
  const create = (services = connect()) =>
    createTemplateForDraft(services, 'one', 'new', news, pictures);

  it('AC-1, AC-3: saves the largest template and chooses it in the largest draft, also twice', async () => {
    const many = Array.from({ length: 1500 }, (_, index) => `${index}`.padStart(64, 'a'));
    const large = {
      ...spring,
      audience: { ...spring.audience, customerIds: many, linkCodes: many },
    };
    await connect().campaigns.addDraft(large);
    for (const services of [connect(), connect(HELPER)]) {
      expect(await create(services)).toMatchObject({ status: 'saved', isChosen: true });
      expect(await templates().getWithPictures('new')).toEqual(saved);
      expect(await connect().campaigns.listDrafts()).toEqual([{ ...large, templateId: 'new' }]);
    }
    expect(await templates().list()).toHaveLength(1);
  });

  it('AC-6: keeps only the template when the draft was deleted', async () => {
    expect(await create()).toMatchObject({ status: 'saved', isChosen: false });
    expect(await templates().getWithPictures('new')).toEqual(saved);
    expect((await getDoc(campaign())).exists()).toBe(false);
  });

  it('AC-6: keeps only the template when the draft was confirmed', async () => {
    const running = { ...stored, status: 'running' };
    await withoutRules((database) => setDoc(doc(database, 'campaigns', 'one'), running));
    expect(await create()).toMatchObject({ status: 'saved', isChosen: false });
    expect(await templates().getWithPictures('new')).toEqual(saved);
    expect((await getDoc(campaign())).data()).toEqual(running);
  });

  it('keeps recipients that another device saves at the same moment', async () => {
    await connect().campaigns.addDraft(spring);
    const audience = { ...EMPTY_DRAFT.audience, everyone: true };
    const [result] = await Promise.all([
      create(),
      updateDoc(campaign('one', HELPER), { audience }),
    ]);
    expect(result).toMatchObject({ status: 'saved', isChosen: true });
    expect(await connect().campaigns.getDraft('one')).toEqual({
      ...spring,
      audience,
      templateId: 'new',
    });
  });

  it('saves neither when a picture is refused', async () => {
    await connect().campaigns.addDraft(spring);
    const tooLarge = { ...pictures[0]!, data: new Uint8Array(100 * 1024 + 1) };
    await assertFails(connect().campaigns.addTemplate('one', saved.template, [tooLarge]));
    expect(await templates().list()).toEqual([]);
    expect(await connect().campaigns.listDrafts()).toEqual([spring]);
  });
});

describe('EC-021: the saved fields', () => {
  const many = (length: number) => Array.from({ length }, (_, index) => `${index}`);
  it.each<[string, Record<string, unknown>]>([
    ['another field', { note: 'x' }],
    ['another status', { status: 'running' }],
    ['no status', { status: deleteField() }],
    ['no name', { name: deleteField() }],
    ['a name that is not text', { name: 1 }],
    ['a name with 101 characters', { name: 'a'.repeat(101) }],
    ['no template', { templateId: deleteField() }],
    ['a template that is not text', { templateId: 1 }],
    ['a template ID with 101 characters', { templateId: 'a'.repeat(101) }],
    ['recipients that are text', { audience: 'everyone' }],
    ['another field in the recipients', { 'audience.note': 'x' }],
    ['"everyone" that is text', { 'audience.everyone': 'true' }],
    ['no "everyone"', { 'audience.everyone': deleteField() }],
    ['groups that are text', { 'audience.groupIds': 'loyal' }],
    ['no groups', { 'audience.groupIds': deleteField() }],
    ['excluded groups that are text', { 'audience.excludedGroupIds': 'summer' }],
    ['no excluded groups', { 'audience.excludedGroupIds': deleteField() }],
    ['customers that are text', { 'audience.customerIds': 'b' }],
    ['no customers', { 'audience.customerIds': deleteField() }],
    ['link codes that are text', { 'audience.linkCodes': 'c' }],
    ['no link codes', { 'audience.linkCodes': deleteField() }],
    ['a customer without a link code', { 'audience.linkCodes': [] }],
    ['1,501 customers', { 'audience.customerIds': many(1501), 'audience.linkCodes': many(1501) }],
    ['another creator', { createdBy: HELPER }],
    ['no creator', { createdBy: deleteField() }],
    ['another creation time', { createdAt: Timestamp.fromDate(LATER) }],
    ['no creation time', { createdAt: deleteField() }],
  ])('cannot get %s', async (_name, change) => {
    await connect().campaigns.addDraft(spring);
    await assertFails(updateDoc(campaign(), change));
    expect((await getDoc(campaign())).data()).toEqual(stored);
  });

  it.each<[string, object]>([
    ['another field', { note: 'x' }],
    ['another status', { status: 'running' }],
    ['a name that is too long', { name: 'a'.repeat(101) }],
    ['recipients that are text', { audience: 'everyone' }],
    ['a creator that is no text', { createdBy: 5 }],
    ['a creation time that is text', { createdAt: '2026-01-05' }],
  ])('cannot start with %s', async (_name, change) => {
    await assertFails(setDoc(campaign(), { ...stored, ...change }));
    await assertSucceeds(setDoc(campaign(), stored));
  });

  it('EC-035: can start with another creator, because a restore brings back all drafts', async () => {
    await assertSucceeds(setDoc(campaign(), { ...stored, createdBy: HELPER }));
    // Nobody can change it afterwards.
    await assertFails(updateDoc(campaign(), { createdBy: OWNER }));
  });
});
