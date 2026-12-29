import { readFileSync } from 'node:fs';
import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, setDoc, writeBatch, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { fakeServices } from '../../src/adapters/fakes/fake-services.ts';
import { FirebaseCustomers } from '../../src/adapters/firebase-customers.ts';
import { FirebaseGroups } from '../../src/adapters/firebase-groups.ts';
import { FirebaseSuppressions } from '../../src/adapters/firebase-suppressions.ts';
import { workOutRecipients, type Audience } from '../../src/modules/campaigns/recipients.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const AT = new Date('2026-01-05T09:00:00.000Z');
let environment: RulesTestEnvironment;

beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...FIRESTORE, rules: readFileSync('firestore.rules', 'utf8') },
  });
});
afterAll(() => environment.cleanup());

const connect = (email: string) => {
  const database = environment
    .authenticatedContext('someone', { email, email_verified: true })
    .firestore() as unknown as Firestore;
  return {
    customers: new FirebaseCustomers(database),
    groups: new FirebaseGroups(database),
    suppressions: new FirebaseSuppressions(database),
  };
};
const idOf = (number: number) => number.toString(16).padStart(64, '0');
const ids = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => idOf(from + index));

// 100 customers. The first 40 are loyal, and 30 to 49 are summer guests. Numbers 0 and 30
// unsubscribed, and number 60 bounced.
beforeEach(async () => {
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async (context) => {
    const database = context.firestore() as unknown as Firestore;
    const batch = writeBatch(database);
    batch.set(doc(database, 'allowedUsers', OWNER), {});
    for (const id of ['loyal', 'summer']) batch.set(doc(database, 'groups', id), { name: id });
    for (let number = 0; number < 100; number++) {
      batch.set(doc(database, 'customers', idOf(number)), {
        email: `c${number}@example.com`,
        firstName: '',
        lastName: '',
        linkCode: `code${number}`,
        createdAt: AT,
        groupIds: [
          ...(number < 40 ? ['loyal'] : []),
          ...(number >= 30 && number < 50 ? ['summer'] : []),
        ],
      });
    }
    for (const number of [0, 30]) {
      const entry = { unsubscribedAt: AT, unsubscribedVia: 'owner' };
      batch.set(doc(database, 'suppressions', idOf(number)), entry);
    }
    await batch.commit();
    await setDoc(doc(database, 'suppressions', idOf(60)), { bouncedAt: AT });
  });
});

const summary = async (choice: Partial<Audience>) => {
  const { recipients, skipped, missing } = await workOutRecipients(connect(OWNER), {
    everyone: false,
    groupIds: [],
    customerIds: [],
    linkCodes: (choice.customerIds ?? []).map((id) => `code${parseInt(id, 16)}`),
    excludedGroupIds: [],
    ...choice,
  });
  const skippedFor = (wanted: string) =>
    skipped.filter(({ reason }) => reason === wanted).map(({ customer }) => customer.id);
  return {
    recipients: recipients.map(({ id }) => id).sort(),
    unsubscribed: skippedFor('unsubscribed').sort(),
    bounced: skippedFor('bounced'),
    excluded: skippedFor('excluded-group').sort(),
    missing,
  };
};

it('EC-020 AC-1, AC-3: works out everyone but a group with the real database', async () => {
  expect(await summary({ everyone: true, excludedGroupIds: ['summer'] })).toEqual({
    recipients: [...ids(1, 30), ...ids(50, 60), ...ids(61, 100)],
    unsubscribed: [idOf(0), idOf(30)],
    bounced: [idOf(60)],
    excluded: ids(31, 50),
    missing: { groupIds: [], customerIds: [] },
  });
});

it('EC-020 AC-2: works out a group and more than 30 selected customers', async () => {
  const customerIds = [...ids(35, 75), idOf(500)];
  expect(await summary({ groupIds: ['loyal', 'gone'], customerIds })).toEqual({
    recipients: [...ids(1, 30), ...ids(31, 60), ...ids(61, 75)],
    unsubscribed: [idOf(0), idOf(30)],
    bounced: [idOf(60)],
    excluded: [],
    missing: { groupIds: ['gone'], customerIds: [idOf(500)] },
  });
});

it('EC-020: the fakes read the same as the real database', async () => {
  const real = connect(OWNER);
  await environment.withSecurityRulesDisabled(async (context) => {
    const database = context.firestore() as unknown as Firestore;
    await setDoc(doc(database, 'suppressions', idOf(70)), { note: 'damaged' });
  });
  const everyone = await real.customers.listAll();
  expect(everyone.map(({ id }) => id)).toEqual(ids(0, 100));
  const fake = fakeServices();
  for (const customer of everyone) await fake.customers.add(customer);

  expect(await fake.customers.listAll()).toEqual(everyone);
  const others = Array.from({ length: 28 }, (_, index) => `gone ${index}`);
  const memberships: [string[], string[]][] = [
    [['loyal'], ids(0, 40)],
    [['loyal', 'summer'], ids(0, 50)],
    [['gone'], []],
    [[...others, 'loyal', 'summer'], ids(0, 50)],
  ];
  for (const [groupIds, expected] of memberships) {
    const members = await real.customers.listInGroups(groupIds);
    expect(members.map(({ id }) => id)).toEqual(expected);
    expect(await fake.customers.listInGroups(groupIds)).toEqual(members);
  }
  for (const groupIds of [[], [...others, 'loyal', 'summer', 'gone']]) {
    const refused = { code: 'invalid-argument' };
    await expect(real.customers.listInGroups(groupIds)).rejects.toMatchObject(refused);
    await expect(fake.customers.listInGroups(groupIds)).rejects.toMatchObject(refused);
  }
  expect(await real.customers.getMany([])).toEqual([]);
  for (const count of [0, 29, 30, 31, 60, 61]) {
    // The first ones are asked twice. With many IDs, that is in different steps.
    const asked = [...ids(0, count), idOf(500), ...ids(0, Math.min(count, 5))];
    const found = await real.customers.getMany(asked);
    expect(found.map(({ id }) => id)).toEqual(ids(0, count));
    expect(await fake.customers.getMany(asked)).toEqual(found);
  }
  const unsubscribed = { unsubscribedAt: AT, unsubscribedVia: 'owner' };
  expect(await real.suppressions.list()).toEqual(
    new Map<string, unknown>([
      [idOf(0), unsubscribed],
      [idOf(30), unsubscribed],
      [idOf(60), { bouncedAt: AT }],
      [idOf(70), 'damaged'],
    ]),
  );
});

it('EC-020: an account that is not approved reads nothing', async () => {
  const { customers, suppressions } = connect('stranger@example.com');
  await assertFails(customers.listAll());
  await assertFails(customers.listInGroups(['loyal']));
  await assertFails(customers.getMany([idOf(1)]));
  await assertFails(suppressions.list());
});
