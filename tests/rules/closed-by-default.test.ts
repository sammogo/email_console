import { readFileSync } from 'node:fs';
import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

let environment: RulesTestEnvironment;

beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...FIRESTORE, rules: readFileSync('firestore.rules', 'utf8') },
  });
});
afterAll(() => environment.cleanup());
beforeEach(() => environment.clearFirestore());

describe.each([
  ['a signed-out visitor', () => environment.unauthenticatedContext()],
  ['an unknown signed-in user', () => environment.authenticatedContext('stranger')],
])('%s', (_name, visitor) => {
  it.each(['clients', 'campaigns', 'anything'])('cannot read or change %s', async (name) => {
    const database = visitor().firestore();
    await assertFails(getDoc(doc(database, name, 'one')));
    await assertFails(getDocs(collection(database, name)));
    await assertFails(setDoc(doc(database, name, 'one'), { a: 1 }));
  });
});
