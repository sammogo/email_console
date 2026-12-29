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
  setDoc,
  updateDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirebaseTemplates } from '../../src/adapters/firebase-templates.ts';
import type { TemplatePicture } from '../../src/modules/templates/pictures.ts';
import {
  changeTemplate,
  copyTemplate,
  createTemplate,
  type TemplateContent,
} from '../../src/modules/templates/templates.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const NOW = new Date('2026-01-05T09:00:00.000Z');
const content: TemplateContent = {
  name: 'Spring news',
  subject: 'Hello {{firstName}}',
  heading: 'Spring is here',
  text: 'Hi {{firstName}},\n\nWe have news.',
  buttonLabel: 'See more',
  buttonUrl: 'https://example.com/spring',
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
};
const spring = { ...content, id: 'one', updatedAt: NOW };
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
  await environment.withSecurityRulesDisabled((context) =>
    setDoc(doc(context.firestore() as unknown as Firestore, 'allowedUsers', OWNER), {}),
  );
});

const signedIn = (email: string, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
/** Each call is another device. */
const connect = () => ({
  templates: new FirebaseTemplates(signedIn(OWNER)),
  clock: { now: () => NOW },
});

describe('EC-016 AC-7: without approval', () => {
  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read, create, change or delete templates', async (_name, visitor) => {
    const store = new FirebaseTemplates(visitor());
    const { templates } = connect();
    await templates.add(spring, []);
    await assertFails(store.get('one'));
    await assertFails(store.list());
    await assertFails(store.add({ ...spring, id: 'two' }, []));
    await assertFails(store.add({ ...spring, name: 'Changed' }, []));
    await assertFails(store.replace({ ...spring, name: 'Changed' }, []));
    await assertFails(store.remove('one'));
    expect(await templates.list()).toEqual([spring]);
  });
});

describe('EC-016: the saved fields', () => {
  it.each([
    ['another field', { note: 'x' }],
    ['a missing heading', { heading: deleteField() }],
    ['a missing time', { updatedAt: deleteField() }],
    ['a time that is text', { updatedAt: '2026-01-05' }],
    ['a name that is not text', { name: 1 }],
    ['a subject that is not text', { subject: ['x'] }],
    ['a heading that is not text', { heading: null }],
    ['a text that is not text', { text: 1 }],
    ['a button label that is not text', { buttonLabel: 1 }],
    ['a button address that is not text', { buttonUrl: 1 }],
    ['an empty name', { name: '' }],
    ['an empty subject', { subject: '' }],
    ['an empty text', { text: '' }],
    ['a name with 101 characters', { name: 'a'.repeat(101) }],
    ['a subject with 151 characters', { subject: 'a'.repeat(151) }],
    ['a heading with 151 characters', { heading: 'a'.repeat(151) }],
    ['a text with 10,001 characters', { text: 'a'.repeat(10_001) }],
    ['a button label with 51 characters', { buttonLabel: 'a'.repeat(51) }],
    ['a button address with 2,001 characters', { buttonUrl: 'https://'.padEnd(2001, 'a') }],
    ['an unsafe button address', { buttonUrl: 'http://example.com' }],
    ['a script as button address', { buttonUrl: 'javascript:alert("https://example.com")' }],
    ['a button without an address', { buttonUrl: '' }],
    ['a button without a label', { buttonLabel: '' }],
    ['fallbacks that are text', { fallbacks: 'there' }],
    ['another fallback', { 'fallbacks.nickname': 'x' }],
    ['a missing fallback', { 'fallbacks.lastName': deleteField() }],
    ['a first name that is not text', { 'fallbacks.firstName': 1 }],
    ['a last name that is not text', { 'fallbacks.lastName': 1 }],
    ['a full name that is not text', { 'fallbacks.fullName': 1 }],
    ['a first name with 101 characters', { 'fallbacks.firstName': 'a'.repeat(101) }],
    ['a last name with 101 characters', { 'fallbacks.lastName': 'a'.repeat(101) }],
    ['a full name with 101 characters', { 'fallbacks.fullName': 'a'.repeat(101) }],
  ])('cannot have %s', async (_name, change) => {
    const { templates } = connect();
    await templates.add(spring, []);
    await assertFails(updateDoc(doc(signedIn(OWNER), 'templates', 'one'), change));
    expect(await templates.get('one')).toEqual(spring);
  });

  it('can be as long as the app allows', async () => {
    const services = connect();
    const longest = {
      name: 'é'.repeat(100),
      subject: 'é'.repeat(150),
      heading: 'é'.repeat(150),
      text: 'é'.repeat(10_000),
      buttonLabel: 'é'.repeat(50),
      buttonUrl: 'https://example.com/'.padEnd(2000, 'a'),
      fallbacks: {
        firstName: 'é'.repeat(100),
        lastName: 'é'.repeat(100),
        fullName: 'é'.repeat(100),
      },
    };
    expect((await createTemplate(services, 'one', longest)).status).toBe('saved');
    expect(await services.templates.get('one')).toEqual({ ...longest, id: 'one', updatedAt: NOW });
  });

  it('can leave out the heading, the button and the fallbacks', async () => {
    const services = connect();
    const shortest = {
      ...content,
      heading: '',
      buttonLabel: '',
      buttonUrl: '',
      fallbacks: { firstName: '', lastName: '', fullName: '' },
    };
    expect((await createTemplate(services, 'one', shortest)).status).toBe('saved');
    expect(await services.templates.get('one')).toEqual({ ...shortest, id: 'one', updatedAt: NOW });
  });
});

describe('EC-016: the template store with the real rules', () => {
  it('AC-1, AC-2: keeps a template, and a changed copy leaves it alone', async () => {
    const services = connect();
    expect(await services.templates.list()).toEqual([]);
    await createTemplate(services, 'one', content);
    const copy = await copyTemplate(services, 'one', 'two');
    expect(copy?.name).toBe('Spring news (copy)');
    await changeTemplate(services, 'two', { ...content, name: copy!.name, text: 'Changed' }, []);
    expect(await connect().templates.list()).toEqual([
      spring,
      { ...spring, id: 'two', name: 'Spring news (copy)', text: 'Changed' },
    ]);
  });

  it('AC-3: deletes a template, also twice, and a later save does not bring it back', async () => {
    const services = connect();
    await services.templates.add(spring, []);
    await services.templates.remove('one');
    await services.templates.remove('one');
    expect(await services.templates.get('one')).toBeUndefined();
    expect(await changeTemplate(connect(), 'one', content, [])).toEqual({ status: 'missing' });
    expect(await services.templates.list()).toEqual([]);
  });

  it('the last of two devices wins, also when both save at the same moment', async () => {
    const [first, second] = ['First', 'Second'].map((name) => ({ ...spring, name, text: name }));
    await connect().templates.add(spring, []);
    await connect().templates.replace(first!, []);
    await connect().templates.replace(second!, []);
    expect(await connect().templates.get('one')).toEqual(second);
    const saves = [
      { template: first!, pictures: [picture(1)] },
      { template: second!, pictures: [picture(2), picture(3)] },
    ];
    await Promise.all(
      saves.map(({ template, pictures }) => connect().templates.replace(template, pictures)),
    );
    // Never a mix of the two.
    expect(saves).toContainEqual(await connect().templates.getWithPictures('one'));
  });
});

const picture = (content: number, size = 10): TemplatePicture => ({
  data: new Uint8Array(size).fill(content),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt: `Picture ${content}`,
  position: 'above',
});
const pictureAt = (database: Firestore, number: string, template = 'one') =>
  doc(database, 'templates', template, 'pictures', number);
/** As the database holds it. */
const stored = (change: object = {}) => ({
  ...picture(1),
  data: Bytes.fromUint8Array(new Uint8Array(10)),
  ...change,
});
/** Reads the database itself, so that pictures without a template are found too. */
const storedNumbers = async (template = 'one') => {
  const entries = await getDocs(collection(signedIn(OWNER), 'templates', template, 'pictures'));
  return entries.docs.map(({ id }) => id);
};

describe('EC-040: the pictures of a template with the real rules', () => {
  it('AC-1: saves and reads the 3 largest pictures together with the text', async () => {
    const pictures = [1, 2, 3].map((content) => ({
      ...picture(content, 100 * 1024),
      alt: 'é'.repeat(200),
      position: content === 1 ? ('above' as const) : ('below' as const),
    }));
    const saved = await createTemplate(connect(), 'one', content, pictures);
    expect(saved.status).toBe('saved');
    expect(await connect().templates.getWithPictures('one')).toEqual({
      template: spring,
      pictures,
    });
    // An emoji counts as two characters in the app.
    const flowers = pictures.map((one) => ({ ...one, alt: '🌷'.repeat(100) }));
    expect((await changeTemplate(connect(), 'one', content, flowers)).status).toBe('saved');
  });

  it('AC-5: a copy keeps its pictures after the original was deleted', async () => {
    const services = connect();
    const pictures = [picture(1), picture(2)];
    await createTemplate(services, 'one', content, pictures);
    await copyTemplate(services, 'one', 'two');
    await services.templates.remove('one');
    expect((await connect().templates.getWithPictures('two'))?.pictures).toEqual(pictures);
    expect(await storedNumbers()).toEqual([]);
  });

  it('AC-6: deletes unused pictures when saving, and all of them with the template', async () => {
    const services = connect();
    await createTemplate(services, 'one', content, [picture(1), picture(2), picture(3)]);
    await changeTemplate(services, 'one', content, [picture(3)]);
    expect((await services.templates.getWithPictures('one'))?.pictures).toEqual([picture(3)]);
    expect(await storedNumbers()).toEqual(['1']);
    await services.templates.remove('one');
    expect(await storedNumbers()).toEqual([]);
    expect(await services.templates.getWithPictures('one')).toBeUndefined();
  });

  it('a refused picture changes neither the text nor the other pictures', async () => {
    const { templates } = connect();
    await templates.add(spring, [picture(1)]);
    const tooLarge = picture(2, 100 * 1024 + 1);
    const changed = { ...spring, text: 'Changed' };
    await assertFails(templates.replace(changed, [picture(3), tooLarge]));
    await assertFails(
      templates.replace(
        changed,
        [1, 2, 3, 4].map((number) => picture(number)),
      ),
    );
    expect(await templates.getWithPictures('one')).toEqual({
      template: spring,
      pictures: [picture(1)],
    });
  });
});

describe('EC-040 AC-7: a picture', () => {
  beforeEach(() => connect().templates.add(spring, []));

  it.each(['1', '2', '3'])('can have the number %s', async (number) => {
    await assertSucceeds(setDoc(pictureAt(signedIn(OWNER), number), stored()));
  });

  it.each(['0', '4', '01', 'first'])('cannot have the number %s', async (number) => {
    await assertFails(setDoc(pictureAt(signedIn(OWNER), number), stored()));
  });

  it('cannot be saved without its template', async () => {
    await assertFails(setDoc(pictureAt(signedIn(OWNER), '1', 'unknown'), stored()));
  });

  it('cannot be saved in the step that deletes its template, or for another template', async () => {
    const database = signedIn(OWNER);
    const batch = writeBatch(database);
    batch.delete(doc(database, 'templates', 'one'));
    batch.set(pictureAt(database, '1'), stored());
    await assertFails(batch.commit());
    // The template "one" exists, but the picture belongs to "two".
    const other = writeBatch(database);
    other.set(pictureAt(database, '1'), stored());
    other.set(pictureAt(database, '1', 'two'), stored());
    await assertFails(other.commit());
    expect((await connect().templates.getWithPictures('one'))?.pictures).toEqual([]);
    await assertFails(setDoc(doc(pictureAt(database, '1'), 'more', '1'), stored()));
  });

  const bytes = (size: number) => Bytes.fromUint8Array(new Uint8Array(size));
  const wrong: [string, object][] = [
    ['another field', { note: 'x' }],
    ['the type PNG', { type: 'image/png' }],
    ['more than 100 KB', { data: bytes(100 * 1024 + 1) }],
    ['no content', { data: bytes(0) }],
    ['text as content', { data: 'x' }],
    ['a width of 1,001', { width: 1001 }],
    ['a width of 0', { width: 0 }],
    ['a width that is not whole', { width: 10.5 }],
    ['a height of 0', { height: 0 }],
    ['a height that is text', { height: '10' }],
    ['an empty description', { alt: '' }],
    ['a description with 201 characters', { alt: 'a'.repeat(201) }],
    ['a description that is not text', { alt: 1 }],
    ['another place', { position: 'left' }],
  ];
  it.each(wrong)('cannot have %s', async (_name, change) => {
    const entry = pictureAt(signedIn(OWNER), '1');
    await assertFails(setDoc(entry, stored(change)));
    await assertSucceeds(setDoc(entry, stored()));
    await assertFails(setDoc(entry, stored(change)));
  });

  it.each(['data', 'type', 'width', 'height', 'alt', 'position'])(
    'cannot leave out the field %s',
    async (field) => {
      const entry = pictureAt(signedIn(OWNER), '1');
      await assertSucceeds(setDoc(entry, stored()));
      await assertFails(updateDoc(entry, { [field]: deleteField() }));
    },
  );

  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('is closed for %s', async (_name, visitor) => {
    await connect().templates.replace(spring, [picture(1)]);
    const database = visitor();
    await assertFails(getDoc(pictureAt(database, '1')));
    await assertFails(getDocs(collection(database, 'templates', 'one', 'pictures')));
    await assertFails(setDoc(pictureAt(database, '1'), stored({ alt: 'Changed' })));
    await assertFails(setDoc(pictureAt(database, '2'), stored()));
    await assertFails(deleteDoc(pictureAt(database, '1')));
    expect((await connect().templates.getWithPictures('one'))?.pictures).toEqual([picture(1)]);
  });
});
