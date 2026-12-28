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
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FirebaseCustomers } from '../../src/adapters/firebase-customers.ts';
import { FirebaseSuppressions } from '../../src/adapters/firebase-suppressions.ts';
import { sha256 } from '../../src/adapters/web-crypto.ts';
import {
  editCustomer,
  findCustomers,
  type Customer,
} from '../../src/modules/contacts/customers.ts';
import {
  markBounced,
  unsubscribe,
  type SuppressionServices,
} from '../../src/modules/suppression/do-not-send.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const CODE = 'ab'.repeat(16);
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

const fields = {
  email: 'ana@example.com',
  firstName: 'Ana',
  lastName: 'Lopez',
  linkCode: CODE,
  createdAt: new Date('2026-01-05T09:00:00.000Z'),
};
type OtherDevice = SuppressionServices & { customers: FirebaseCustomers };
/** What the database holds. The lower-case names are for searching. */
const record = { ...fields, firstNameLower: 'ana', lastNameLower: 'lopez' };
const customer = async (change: Partial<Customer> = {}): Promise<Customer> => ({
  ...fields,
  id: await sha256(change.email ?? fields.email),
  ...change,
});

describe('EC-004 AC-3: the customer ID', () => {
  it('must be the SHA-256 value of the address', async () => {
    const database = signedIn(OWNER);
    const otherId = await sha256('mia@example.com');
    await assertFails(setDoc(doc(database, 'customers', otherId), record));
    await assertFails(setDoc(doc(database, 'customers', 'ana@example.com'), record));
    await assertSucceeds(setDoc(doc(database, 'customers', await sha256(fields.email)), record));
  });

  it('cannot come from an address with capitals', async () => {
    const database = signedIn(OWNER);
    const email = 'Ana@example.com';
    for (const id of [await sha256(email), await sha256(fields.email)]) {
      await assertFails(setDoc(doc(database, 'customers', id), { ...record, email }));
    }
  });
});

describe('the saved fields', () => {
  it.each([
    ['another field', { note: 'x' }],
    ['a name with 101 characters', { firstName: 'a'.repeat(101) }],
    ['a last name with 101 characters', { lastName: 'a'.repeat(101) }],
    ['a name that is not text', { firstName: 1 }],
    ['a last name that is not text', { lastName: null }],
    ['a lower-case name with 201 characters', { firstNameLower: 'a'.repeat(201) }],
    ['a lower-case last name with 201 characters', { lastNameLower: 'a'.repeat(201) }],
    ['a lower-case name that is not text', { firstNameLower: 1 }],
    ['a lower-case last name that is not text', { lastNameLower: null }],
    ['a link code that is too short', { linkCode: 'ab' }],
    ['a time that is only text', { createdAt: '2026-01-05' }],
    ['a neutral greeting that is false', { neutralGreeting: false }],
    ['a neutral greeting that is text', { neutralGreeting: 'true' }],
  ])('cannot have %s', async (_name, change) => {
    const entry = doc(signedIn(OWNER), 'customers', await sha256(fields.email));
    await assertFails(setDoc(entry, { ...record, ...change }));
    await assertSucceeds(setDoc(entry, record));
    await assertFails(setDoc(entry, { ...record, ...change }));
  });

  it.each(Object.keys(record))('cannot miss %s', async (field) => {
    const entry = doc(signedIn(OWNER), 'customers', await sha256(fields.email));
    const rest = Object.fromEntries(Object.entries(record).filter(([name]) => name !== field));
    await assertFails(setDoc(entry, rest));
  });

  it('can have an address with 254 characters, but not more', async () => {
    const database = signedIn(OWNER);
    const longest = 'a'.repeat(242) + '@example.com';
    for (const [email, check] of [
      [`a${longest}`, assertFails],
      [longest, assertSucceeds],
    ] as const) {
      const names = { firstName: 'a'.repeat(100), lastName: '' };
      const entry = doc(database, 'customers', await sha256(email));
      await check(setDoc(entry, { ...record, ...names, email }));
    }
    expect((await getDocs(collection(database, 'customers'))).size).toBe(1);
  });

  it('EC-007: can change, except the address and link code, and can be deleted', async () => {
    const entry = doc(signedIn(OWNER), 'customers', await sha256(fields.email));
    await setDoc(entry, record);
    await assertSucceeds(setDoc(entry, { ...record, firstName: 'Mia', firstNameLower: 'mia' }));
    await assertFails(setDoc(entry, { ...record, email: 'mia@example.com' }));
    await assertFails(setDoc(entry, { ...record, linkCode: 'cd'.repeat(16) }));
    await assertSucceeds(deleteDoc(entry));
  });
});

describe('unsubscribe links', () => {
  it('can be added, but not taken over', async () => {
    const link = doc(signedIn(OWNER), 'unsubscribeLinks', CODE);
    await assertSucceeds(setDoc(link, { customerIds: ['one'] }));
    await assertFails(setDoc(link, { customerIds: ['two'] }));
    await assertFails(deleteDoc(link));
  });

  it('EC-007 AC-5: can get one more customer ID, but never lose one', async () => {
    const link = doc(signedIn(OWNER), 'unsubscribeLinks', CODE);
    await setDoc(link, { customerIds: ['one'] });
    await assertSucceeds(setDoc(link, { customerIds: ['one', 'two'] }));
    await assertFails(setDoc(link, { customerIds: ['one'] }));
    await assertFails(setDoc(link, { customerIds: ['one', 'three'] }));
    await assertFails(setDoc(link, { customerIds: ['one', 'two', 'three', 'four'] }));
    await assertFails(setDoc(link, { customerIds: ['one', 'two'], email: 'ana@example.com' }));
    await assertFails(setDoc(link, { customerIds: 'one two' }));
  });

  it.each([
    ['a short code', 'ab', { customerIds: ['one'] }],
    ['another field', CODE, { customerIds: ['one'], email: 'ana@example.com' }],
    ['no list', CODE, { customerIds: 'one' }],
    ['no customer', CODE, { customerIds: [] }],
  ])('cannot have %s', async (_name, code, data) => {
    await assertFails(setDoc(doc(signedIn(OWNER), 'unsubscribeLinks', code), data));
  });
});

describe('EC-004 AC-4: without approval', () => {
  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => signedIn('stranger@example.com')],
    ['a listed but unverified address', () => signedIn(OWNER, false)],
  ])('%s cannot read, list, add, change or delete', async (_name, visitor) => {
    const id = await sha256(fields.email);
    await asAdmin(async (database) => {
      await setDoc(doc(database, 'customers', id), record);
      await setDoc(doc(database, 'unsubscribeLinks', CODE), { customerIds: [id] });
    });
    const database = visitor();
    for (const [name, entry] of [
      ['customers', id],
      ['unsubscribeLinks', CODE],
    ] as const) {
      await assertFails(getDoc(doc(database, name, entry)));
      await assertFails(getDocs(collection(database, name)));
    }
    await assertFails(new FirebaseCustomers(database).count());
    await assertFails(new FirebaseCustomers(database).startingWith('firstName', 'ana', 1));
    await assertFails(setDoc(doc(database, 'customers', id), record));
    await assertFails(deleteDoc(doc(database, 'customers', id)));
    await assertFails(
      setDoc(doc(database, 'unsubscribeLinks', CODE), { customerIds: [id, 'another'] }),
    );
    const mia = { ...record, email: 'mia@example.com' };
    await assertFails(setDoc(doc(database, 'customers', await sha256(mia.email)), mia));
    await assertFails(
      setDoc(doc(database, 'unsubscribeLinks', 'cd'.repeat(16)), { customerIds: [id] }),
    );
  });
});

describe('the customer store with the real rules', () => {
  it('EC-004 AC-5: saves a customer with her link and reads her again', async () => {
    const store = new FirebaseCustomers(signedIn(OWNER));
    const ana = await customer();
    expect(await store.add(ana)).toBe(true);
    expect(await store.get(ana.id)).toEqual(ana);
    expect(await store.get(await sha256('mia@example.com'))).toBeUndefined();
    await asAdmin(async (database) => {
      const link = await getDoc(doc(database, 'unsubscribeLinks', CODE));
      expect(link.data()).toEqual({ customerIds: [ana.id] });
    });
  });

  it('EC-004 AC-5: saves no customer when her link cannot be saved', async () => {
    const store = new FirebaseCustomers(signedIn(OWNER));
    await store.add(await customer());
    const mia = await customer({ email: 'mia@example.com' });
    await expect(store.add(mia)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(await store.count()).toBe(1);
  });

  it('EC-004 AC-6: two devices add the same address at the same moment', async () => {
    const first = await customer({ firstName: 'Ana', linkCode: '01'.repeat(16) });
    const second = await customer({ firstName: 'Anna', linkCode: '02'.repeat(16) });
    const saved = await Promise.all(
      [first, second].map((ana) => new FirebaseCustomers(signedIn(OWNER)).add(ana)),
    );
    expect([...saved].sort()).toEqual([false, true]);
    const store = new FirebaseCustomers(signedIn(OWNER));
    expect(await store.list(50)).toEqual([saved[0] ? first : second]);
    await asAdmin(async (database) => {
      expect((await getDocs(collection(database, 'unsubscribeLinks'))).size).toBe(1);
    });
  });

  it('EC-007 AC-1: finds the start of a name or address in the real order of letters', async () => {
    const store = new FirebaseCustomers(signedIn(OWNER));
    const people = [
      ['ana@example.com', 'Ana', 'Lopez'],
      ['mia@example.com', 'Mia', 'Stone'],
      ['zoe@example.com', 'ZOË', ''],
      ['lee@example.com', 'Lee \u{1f33b}', "O'Neil"],
    ] as const;
    for (const [index, [email, firstName, lastName]] of people.entries()) {
      const linkCode = `${index}`.repeat(32);
      await store.add(await customer({ email, firstName, lastName, linkCode }));
    }
    const find = async (typed: string) =>
      (await findCustomers(store, typed))?.customers.map(({ email }) => email);
    for (const typed of ['lop', 'ANA', 'ana@']) expect(await find(typed)).toEqual([people[0][0]]);
    expect(await find('zoë')).toEqual(['zoe@example.com']);
    expect(await find('lee ')).toEqual(['lee@example.com']);
    expect(await find("O'n")).toEqual(['lee@example.com']);
    expect(await find('opez')).toEqual([]);
  });

  describe('changing a customer', () => {
    const NEW = 'ana.new@example.com';
    const at = new Date('2026-01-05T09:00:00.000Z');
    const clock = { now: () => at };
    const setUp = async () => {
      const database = signedIn(OWNER);
      const customers = new FirebaseCustomers(database);
      const suppressions = new FirebaseSuppressions(database);
      const ana = await customer();
      await customers.add(ana);
      const services = { customers, suppressions, clock, sha256 };
      return { services, ana, newId: await sha256(NEW) };
    };
    const linked = async () => {
      let ids: unknown;
      await asAdmin(async (database) => {
        ids = (await getDoc(doc(database, 'unsubscribeLinks', CODE))).data()?.['customerIds'];
      });
      return ids;
    };

    it('EC-007 AC-3: saves another name, which can then be found', async () => {
      const { services, ana } = await setUp();
      const result = await editCustomer(services, ana, { ...ana, firstName: 'Bea' });
      expect(result).toEqual({ status: 'saved', id: ana.id });
      const bea = { ...ana, firstName: 'Bea' };
      expect(await services.customers.list(50)).toEqual([bea]);
      expect(await services.customers.startingWith('firstName', 'bea', 50)).toEqual([bea]);
      expect(await services.customers.startingWith('firstName', 'ana', 50)).toEqual([]);
    });

    it('EC-007 AC-4, AC-5: moves her with her reasons and link, and back again', async () => {
      const { services, ana, newId } = await setUp();
      await unsubscribe(services, ana);
      await markBounced(services, ana.id);
      const reasons = { unsubscribedAt: at, unsubscribedVia: 'owner', bouncedAt: at };

      const result = await editCustomer(services, ana, { ...ana, email: NEW });
      expect(result).toEqual({ status: 'saved', id: newId });
      const moved = { ...ana, id: newId, email: NEW };
      expect(await services.customers.list(50)).toEqual([moved]);
      expect(await services.suppressions.get(ana.id)).toEqual(reasons);
      expect(await services.suppressions.get(newId)).toEqual(reasons);
      expect(await linked()).toEqual([ana.id, newId]);

      expect((await editCustomer(services, moved, ana)).status).toBe('saved');
      expect(await services.customers.list(50)).toEqual([ana]);
      expect(await linked()).toEqual([ana.id, newId]);
    });

    it('EC-007 AC-6: changes nothing when another customer has the address', async () => {
      const { services, ana } = await setUp();
      const mia = await customer({ email: 'mia@example.com', linkCode: 'cd'.repeat(16) });
      await services.customers.add(mia);
      const result = await editCustomer(services, ana, { ...ana, email: mia.email });
      expect(result).toEqual({ status: 'exists', id: mia.id });
      expect(await services.customers.get(ana.id)).toEqual(ana);
      expect(await services.customers.get(mia.id)).toEqual(mia);
      expect(await linked()).toEqual([ana.id]);
    });

    it('EC-007 AC-7: deleting keeps the block and the link', async () => {
      const { services, ana } = await setUp();
      await unsubscribe(services, ana);
      expect(await services.customers.remove(ana)).toBe(true);
      expect(await services.customers.get(ana.id)).toBeUndefined();
      expect(await services.suppressions.get(ana.id)).toMatchObject({ unsubscribedAt: at });
      expect(await linked()).toEqual([ana.id]);
      expect((await editCustomer(services, ana, { ...ana, email: NEW })).status).toBe('missing');
      expect(await services.customers.count()).toBe(0);
    });

    it('EC-007: an old page unsubscribes and deletes nobody, and finds her new address', async () => {
      const { services, ana, newId } = await setUp();
      await editCustomer(services, ana, { ...ana, email: NEW });
      // Another customer got the old address.
      const other = await customer({ firstName: 'Other', linkCode: 'cd'.repeat(16) });
      await services.customers.add(other);

      expect(await unsubscribe(services, ana)).toBe('changed-elsewhere');
      expect(await services.customers.remove(ana)).toBe(false);
      const third = await editCustomer(services, ana, { ...ana, email: 'third@example.com' });
      expect(third.status).toBe('missing');
      expect(await services.customers.get(ana.id)).toEqual(other);
      const moved = { ...ana, id: newId, email: NEW };
      expect(await services.customers.withLinkCode(CODE)).toEqual(moved);

      await markBounced(services, ana.id);
      expect(await services.suppressions.get(ana.id)).toEqual({ bouncedAt: at });
      expect(await services.suppressions.get(newId)).toBeUndefined();
    });

    describe('while another device changes her address at the same moment', () => {
      // Which device wins differs, so each of these runs several times.
      const times = Array.from({ length: 10 }, (_, index) => index);
      const race = async <T>(act: (services: OtherDevice, ana: Customer) => Promise<T>) => {
        const all = await setUp();
        const database = signedIn(OWNER);
        const other = {
          customers: new FirebaseCustomers(database),
          suppressions: new FirebaseSuppressions(database),
          clock,
        };
        const [edited, result] = await Promise.all([
          editCustomer(all.services, all.ana, { ...all.ana, email: NEW }),
          act(other, all.ana),
        ]);
        return { ...all, edited, result };
      };

      it.each(times)(
        'EC-007: an unsubscribe blocks both addresses or is refused (%i)',
        async () => {
          const { services, ana, newId, edited, result } = await race(unsubscribe);
          expect(edited.status).toBe('saved');
          const expected =
            result === 'changed-elsewhere'
              ? undefined
              : { unsubscribedAt: at, unsubscribedVia: 'owner' };
          expect(await services.suppressions.get(ana.id)).toEqual(expected);
          expect(await services.suppressions.get(newId)).toEqual(expected);
        },
      );

      it.each(times)('EC-007: a delete removes her completely or is refused (%i)', async () => {
        const { services, edited, result } = await race(({ customers }, ana) =>
          customers.remove(ana),
        );
        expect(edited.status).toBe(result ? 'missing' : 'saved');
        expect(await services.customers.count()).toBe(result ? 0 : 1);
      });

      it.each(times)('EC-007: a bounce is always saved for the old address (%i)', async () => {
        const { services, ana, newId, edited } = await race((other, { id }) =>
          markBounced(other, id),
        );
        expect(edited.status).toBe('saved');
        const bounced = { bouncedAt: at };
        expect(await services.suppressions.get(ana.id)).toEqual(bounced);
        // If the bounce came first, changing the address carries it over (AC-4).
        expect([undefined, bounced]).toContainEqual(await services.suppressions.get(newId));
      });
    });

    it.each([1, 2, 3, 4, 5])(
      'EC-007 AC-4: keeps an entry that is made for the new address at the same moment (%i)',
      async () => {
        const { services, ana, newId } = await setUp();
        await unsubscribe(services, ana);
        const other = { suppressions: new FirebaseSuppressions(signedIn(OWNER)), clock };
        const [result] = await Promise.all([
          editCustomer(services, ana, { ...ana, email: NEW }),
          markBounced(other, newId),
        ]);
        expect(result.status).toBe('saved');
        expect(await services.suppressions.get(newId)).toEqual({
          unsubscribedAt: at,
          unsubscribedVia: 'owner',
          bouncedAt: at,
        });
      },
    );
  });

  it('EC-004 AC-7: counts all and lists the newest first, page by page', async () => {
    const store = new FirebaseCustomers(signedIn(OWNER));
    const all = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        customer({
          email: `customer${index}@example.com`,
          linkCode: `${index}`.repeat(32),
          // The first three have the same time, as after an import.
          createdAt: new Date(Date.UTC(2026, 0, 5, 9, 0, Math.max(0, index - 2))),
        }),
      ),
    );
    for (const one of all) await store.add(one);
    const sameTime = all.slice(0, 3).sort((a, b) => (a.id < b.id ? 1 : -1));
    const expected = [all[4]!, all[3]!, ...sameTime];

    expect(await store.count()).toBe(5);
    const first = await store.list(3);
    expect(first).toEqual(expected.slice(0, 3));
    expect(await store.list(3, first[2])).toEqual(expected.slice(3));
  });
});
