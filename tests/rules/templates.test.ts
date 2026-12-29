import { readFileSync } from 'node:fs';
import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { deleteField, doc, setDoc, updateDoc, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirebaseTemplates } from '../../src/adapters/firebase-templates.ts';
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
    await templates.add(spring);
    await assertFails(store.get('one'));
    await assertFails(store.list());
    await assertFails(store.add({ ...spring, id: 'two' }));
    await assertFails(store.add({ ...spring, name: 'Changed' }));
    await assertFails(store.replace({ ...spring, name: 'Changed' }));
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
    await templates.add(spring);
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
    await changeTemplate(services, 'two', { ...content, name: copy!.name, text: 'Changed' });
    expect(await connect().templates.list()).toEqual([
      spring,
      { ...spring, id: 'two', name: 'Spring news (copy)', text: 'Changed' },
    ]);
  });

  it('AC-3: deletes a template, also twice, and a later save does not bring it back', async () => {
    const services = connect();
    await services.templates.add(spring);
    await services.templates.remove('one');
    await services.templates.remove('one');
    expect(await services.templates.get('one')).toBeUndefined();
    expect(await changeTemplate(connect(), 'one', content)).toEqual({ status: 'missing' });
    expect(await services.templates.list()).toEqual([]);
  });

  it('the last of two devices wins, also when both save at the same moment', async () => {
    const [first, second] = ['First', 'Second'].map((name) => ({ ...spring, name, text: name }));
    await connect().templates.add(spring);
    await connect().templates.replace(first!);
    await connect().templates.replace(second!);
    expect(await connect().templates.get('one')).toEqual(second);
    await Promise.all([connect().templates.replace(first!), connect().templates.replace(second!)]);
    // Never a mix of the two.
    expect([first, second]).toContainEqual(await connect().templates.get('one'));
  });
});
