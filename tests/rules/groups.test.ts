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
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirebaseCustomers } from '../../src/adapters/firebase-customers.ts';
import { FirebaseGroups } from '../../src/adapters/firebase-groups.ts';
import { randomBytes, sha256 } from '../../src/adapters/web-crypto.ts';
import { editCustomer } from '../../src/modules/contacts/customers.ts';
import {
  changeGroup,
  createGroup,
  deleteGroup,
  groupsWithSizes,
  renameGroup,
} from '../../src/modules/groups/groups.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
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
  await asAdmin(async (database) => {
    await setDoc(doc(database, 'allowedUsers', OWNER), {});
  });
});

const asAdmin = (change: (database: Firestore) => Promise<void>) =>
  environment.withSecurityRulesDisabled((context) =>
    change(context.firestore() as unknown as Firestore),
  );
const signedIn = (email: string, verified = true) =>
  environment
    .authenticatedContext('someone', { email, email_verified: verified })
    .firestore() as unknown as Firestore;
/** Each call is another window. */
const connect = () => {
  const database = signedIn(OWNER);
  return {
    customers: new FirebaseCustomers(database),
    groups: new FirebaseGroups(database),
    randomBytes,
    sha256,
  };
};
type Services = ReturnType<typeof connect>;
const create = async (services: Services, name: string) => {
  const created = await createGroup(services, name);
  if (created.status !== 'saved') throw new Error(`The group was not created: ${created.status}`);
  return created.group;
};
const customer = async (number: number) => ({
  id: await sha256(`c${number}@example.com`),
  email: `c${number}@example.com`,
  firstName: '',
  lastName: '',
  linkCode: number.toString(16).padStart(32, '0'),
  createdAt: new Date('2026-01-05T09:00:00.000Z'),
});
/** How many entries reserve a name. */
const reservedNames = async () => {
  let count = -1;
  await asAdmin(async (database) => {
    count = (await getDocs(collection(database, 'groupNames'))).size;
  });
  return count;
};

describe('EC-011 AC-7: without approval', () => {
  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read, list, add, change or delete', async (_name, visitor) => {
    const data = { groups: { name: 'Loyal' }, groupNames: { groupId: 'one' } };
    await asAdmin(async (database) => {
      for (const [name, fields] of Object.entries(data)) {
        await setDoc(doc(database, name, 'one'), fields);
      }
    });
    const database = visitor();
    for (const [name, fields] of Object.entries(data)) {
      await assertFails(getDoc(doc(database, name, 'one')));
      await assertFails(getDocs(collection(database, name)));
      await assertFails(setDoc(doc(database, name, 'one'), fields));
      await assertFails(setDoc(doc(database, name, 'two'), fields));
      await assertFails(deleteDoc(doc(database, name, 'one')));
    }
    await assertFails(new FirebaseCustomers(database).countInGroup('one'));
    await assertFails(new FirebaseCustomers(database).listInGroup('one', 1));
  });
});

describe('EC-011: the saved fields', () => {
  it.each([
    ['no name', {}],
    ['an empty name', { name: '' }],
    ['a name with 61 characters', { name: 'a'.repeat(61) }],
    ['a name that is not text', { name: 1 }],
    ['another field', { name: 'Loyal', note: 'x' }],
  ])('a group cannot have %s', async (_name, data) => {
    const entry = doc(signedIn(OWNER), 'groups', 'one');
    await assertFails(setDoc(entry, data));
    await assertSucceeds(setDoc(entry, { name: 'a'.repeat(60) }));
    await assertFails(setDoc(entry, data));
  });

  it('a reserved name cannot be taken over', async () => {
    const entry = doc(signedIn(OWNER), 'groupNames', 'name');
    await assertFails(setDoc(entry, { groupId: 1 }));
    await assertFails(setDoc(entry, { groupId: 'one', name: 'x' }));
    await assertSucceeds(setDoc(entry, { groupId: 'one' }));
    await assertFails(setDoc(entry, { groupId: 'two' }));
  });

  it('the groups of a customer must be a list', async () => {
    const database = signedIn(OWNER);
    const ana = await customer(1);
    await new FirebaseCustomers(database).add(ana);
    const entry = doc(database, 'customers', ana.id);
    await assertFails(updateDoc(entry, { groupIds: 'one' }));
    await assertSucceeds(updateDoc(entry, { groupIds: ['one'] }));
  });
});

describe('the group store with the real rules', () => {
  const times = Array.from({ length: 10 }, (_, index) => index);

  it('EC-011 AC-1, AC-3, AC-4: creates and renames, and never holds a name twice', async () => {
    const services = connect();
    const loyal = await create(services, 'Loyal customers');
    const summer = await create(services, 'Summer guests');
    const taken = ' loyal CUSTOMERS ';
    expect(await createGroup(services, taken)).toEqual({ status: 'taken' });
    expect(await renameGroup(services, summer.id, taken)).toEqual({ status: 'taken' });
    expect((await renameGroup(services, loyal.id, 'LOYAL customers')).status).toBe('saved');
    expect((await renameGroup(services, loyal.id, 'Élite')).status).toBe('saved');
    expect(await createGroup(services, 'éLITE')).toEqual({ status: 'taken' });
    expect((await renameGroup(services, summer.id, 'Loyal customers')).status).toBe('saved');
    expect(await groupsWithSizes(services)).toEqual([
      { id: loyal.id, name: 'Élite', size: 0 },
      { id: summer.id, name: 'Loyal customers', size: 0 },
    ]);
    expect(await reservedNames()).toBe(2);
  });

  it.each(times)('EC-011 AC-4: two windows create one name at the same moment (%i)', async () => {
    const results = await Promise.all([
      createGroup(connect(), 'Loyal customers'),
      createGroup(connect(), 'loyal customers'),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual(['saved', 'taken']);
    expect(await connect().groups.list()).toHaveLength(1);
  });

  it.each(times)(
    'EC-011 AC-4: two windows rename to one name at the same moment (%i)',
    async () => {
      const services = connect();
      const first = await create(services, 'First');
      const second = await create(services, 'Second');
      const results = await Promise.all([
        renameGroup(connect(), first.id, 'Loyal'),
        renameGroup(connect(), second.id, 'LOYAL'),
      ]);
      expect(results.map(({ status }) => status).sort()).toEqual(['saved', 'taken']);
      const names = (await services.groups.list()).map(({ name }) => name.toLowerCase());
      expect(new Set(names).size).toBe(2);
      expect(await reservedNames()).toBe(2);
    },
  );

  it.each(times)('EC-011: two windows rename one group at the same moment (%i)', async () => {
    const services = connect();
    const { id } = await create(services, 'First');
    const results = await Promise.all([
      renameGroup(connect(), id, 'Second'),
      renameGroup(connect(), id, 'Third'),
    ]);
    expect(results.map(({ status }) => status)).toEqual(['saved', 'saved']);
    // No old name stays reserved.
    expect(await reservedNames()).toBe(1);
  });

  it('EC-011 AC-2: a customer without groups gets two, and keeps them at a new address', async () => {
    const services = connect();
    const loyal = await create(services, 'Loyal customers');
    const summer = await create(services, 'Summer guests');
    const ana = await customer(1);
    await services.customers.add(ana);
    // Two windows, so that neither can overwrite the choice of the other.
    const results = await Promise.all(
      [loyal, summer].map(({ id }) => connect().customers.setInGroup(ana, id, true)),
    );
    expect(results).toEqual(['saved', 'saved']);
    expect(await groupsWithSizes(services)).toEqual([
      { ...loyal, size: 1 },
      { ...summer, size: 1 },
    ]);

    await editCustomer(services, ana, { ...ana, firstName: 'Ana' });
    const moved = await editCustomer(services, ana, { ...ana, email: 'new@example.com' });
    expect(moved.status).toBe('saved');
    const [member] = await services.customers.listInGroup(loyal.id, 50);
    expect(member?.email).toBe('new@example.com');
    expect([...member!.groupIds!].sort()).toEqual([loyal.id, summer.id].sort());
    expect(await services.customers.setInGroup(ana, loyal.id, false)).toBe('changed-elsewhere');
    expect(await services.customers.setInGroup(member!, 'gone', true)).toBe('group-missing');
    expect(await services.customers.setInGroup(member!, loyal.id, false)).toBe('saved');
    expect((await services.customers.get(member!.id))?.groupIds).toEqual([summer.id]);
  });

  it('EC-011: lists a group page by page', async () => {
    const services = connect();
    const { id } = await create(services, 'Loyal customers');
    const all = await Promise.all([1, 2, 3, 4, 5, 6].map(customer));
    for (const one of all) await services.customers.add(one);
    const members = all.slice(1);
    for (const one of members) await services.customers.setInGroup(one, id, true);
    const expected = members.map((one) => one.id).sort();
    const first = await services.customers.listInGroup(id, 3);
    const second = await services.customers.listInGroup(id, 3, first[2]);
    expect(first.map((one) => one.id)).toEqual(expected.slice(0, 3));
    expect(second.map((one) => one.id)).toEqual(expected.slice(3));
  });

  /** Saves this many customers, all in the same groups. */
  const withCustomers = async (count: number, groupIds?: string[]) => {
    const all = await Promise.all(Array.from({ length: count }, (_, number) => customer(number)));
    await asAdmin(async (database) => {
      for (let start = 0; start < count; start += 300) {
        const batch = writeBatch(database);
        for (const { id, ...fields } of all.slice(start, start + 300)) {
          const names = { firstNameLower: '', lastNameLower: '' };
          const data = { ...fields, ...names, ...(groupIds && { groupIds }) };
          batch.set(doc(database, 'customers', id), data);
        }
        await batch.commit();
      }
    });
    return all;
  };

  it('EC-012 AC-5: adds and removes 600 customers in full steps', async () => {
    const services = connect();
    const { customers } = services;
    const loyal = await create(services, 'Loyal customers');
    const summer = await create(services, 'Summer guests');
    const all = await withCustomers(600, [summer.id]);
    const done = { changed: [], unchanged: [], missing: [], rest: [] };

    // One full step: 249 customers and the group.
    const first = all.slice(0, 249);
    const step = await customers.setManyInGroup(first, loyal.id, true);
    expect(step).toEqual(first.map(() => 'changed'));
    expect(await customers.countInGroup(loyal.id)).toBe(249);

    expect(await changeGroup(services, all, loyal.id, true)).toEqual({
      ...done,
      changed: all.slice(249),
      unchanged: first,
    });
    expect(await groupsWithSizes(services)).toEqual([
      { ...loyal, size: 600 },
      { ...summer, size: 600 },
    ]);
    const member = await customers.get(all[0]!.id);
    expect(member?.groupIds).toEqual([summer.id, loyal.id]);

    expect(await changeGroup(services, all, loyal.id, false)).toEqual({ ...done, changed: all });
    expect(await groupsWithSizes(services)).toEqual([
      { ...loyal, size: 0 },
      { ...summer, size: 600 },
    ]);
    expect(await customers.count()).toBe(600);
  }, 60_000);

  it('EC-012: skips who was deleted or moved, and saves the others', async () => {
    const services = connect();
    const loyal = await create(services, 'Loyal customers');
    const all = await withCustomers(3);
    const [ana, mia, zoe] = all;
    await services.customers.remove(ana!);
    await editCustomer(services, mia!, { ...mia!, email: 'new@example.com' });
    const change = (groupId: string) => connect().customers.setManyInGroup(all, groupId, true);
    expect(await change(loyal.id)).toEqual(['missing', 'missing', 'changed']);
    const members = await services.customers.listInGroup(loyal.id, 50);
    expect(members.map(({ id }) => id)).toEqual([zoe!.id]);
    expect(await change('gone')).toBe('group-missing');
    expect((await services.customers.get(zoe!.id))?.groupIds).toEqual([loyal.id]);
  });

  it.each(times)('EC-012: two windows add customers at the same moment (%i)', async () => {
    const services = connect();
    const loyal = await create(services, 'Loyal customers');
    const summer = await create(services, 'Summer guests');
    const all = await withCustomers(20);
    const reports = await Promise.all(
      [loyal, summer].map(({ id }) => changeGroup(connect(), all, id, true)),
    );
    expect(reports.map(({ changed }) => changed.length)).toEqual([20, 20]);
    expect(await groupsWithSizes(services)).toEqual([
      { ...loyal, size: 20 },
      { ...summer, size: 20 },
    ]);
  });

  it('EC-012: an account that is not approved changes nothing', async () => {
    const services = connect();
    const loyal = await create(services, 'Loyal customers');
    const all = await withCustomers(1);
    const stranger = new FirebaseCustomers(signedIn('stranger@example.com'));
    await assertFails(stranger.setManyInGroup(all, loyal.id, true));
    expect(await services.customers.countInGroup(loyal.id)).toBe(0);
  });

  it('EC-011 AC-5, AC-6: deletes a group with 600 customers in several steps', async () => {
    const services = connect();
    const loyal = await create(services, 'Loyal customers');
    const summer = await create(services, 'Summer guests');
    await withCustomers(600, [loyal.id, summer.id]);

    // The first step alone is what remains when a delete stops halfway.
    expect(await services.customers.emptyGroup(loyal.id, 250)).toBe(250);
    expect(await services.customers.countInGroup(loyal.id)).toBe(350);
    await deleteGroup(services, loyal.id);
    expect(await services.customers.countInGroup(loyal.id)).toBe(0);
    expect(await groupsWithSizes(services)).toEqual([{ ...summer, size: 600 }]);
    expect(await services.customers.count()).toBe(600);
    expect(await reservedNames()).toBe(1);
    await deleteGroup(services, loyal.id);
    expect((await createGroup(services, 'Loyal customers')).status).toBe('saved');
  }, 60_000);
});
