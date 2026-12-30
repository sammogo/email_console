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
  getCountFromServer,
  getDoc,
  getDocs,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fakeServices } from '../../src/adapters/fakes/fake-services.ts';
import { FirebaseCustomers } from '../../src/adapters/firebase-customers.ts';
import { FirebaseSuppressions } from '../../src/adapters/firebase-suppressions.ts';
import { randomBytes, sha256 } from '../../src/adapters/web-crypto.ts';
import { addCustomer, editCustomer } from '../../src/modules/contacts/customers.ts';
import {
  importCustomers,
  ITEMS_PER_STEP,
  type ImportReport,
} from '../../src/modules/contacts/import-customers.ts';
import { markBounced, unsubscribe } from '../../src/modules/suppression/do-not-send.ts';
import type { CombinedCustomer } from '../../src/modules/suppression/same-address.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';

const OWNER = 'owner@example.com';
const FIRST = new Date('2026-01-05T09:00:00.000Z');
const LATER = new Date('2026-01-06T09:00:00.000Z');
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
const device = (now = FIRST, email = OWNER) => {
  const database = environment
    .authenticatedContext('someone', { email, email_verified: true })
    .firestore() as unknown as Firestore;
  return {
    customers: new FirebaseCustomers(database),
    suppressions: new FirebaseSuppressions(database),
    clock: { now: () => now },
    sha256,
    randomBytes,
  };
};
const row = (email: string, names: Partial<CombinedCustomer> = {}): CombinedCustomer => ({
  email,
  rows: [2],
  statuses: [''],
  firstName: '',
  lastName: '',
  ...names,
});
const run = (
  services: ReturnType<typeof device>,
  customers: CombinedCustomer[],
  unsubscribed: string[] = [],
) => importCustomers(services, customers, new Set(unsubscribed), () => undefined);
const report = (counts: Partial<ImportReport>, total: number) => ({
  added: 0,
  updated: 0,
  unchanged: 0,
  finished: total,
  total,
  ...counts,
});
const savedCount = async () => {
  const counts: number[] = [];
  await asAdmin(async (database) => {
    for (const name of ['customers', 'unsubscribeLinks', 'suppressions']) {
      counts.push((await getCountFromServer(collection(database, name))).data().count);
    }
  });
  return counts;
};

describe('EC-010: a step of the largest size', () => {
  const emails = Array.from({ length: ITEMS_PER_STEP }, (_, index) => `c${index}@example.com`);
  const file = emails.map((email) => row(email, { firstName: 'Ana', lastName: 'Lopez' }));

  it('AC-2, AC-5: saves 125 blocked customers together, and nothing the second time', async () => {
    expect(await run(device(), file, emails)).toEqual(
      report({ added: ITEMS_PER_STEP }, ITEMS_PER_STEP),
    );
    expect(await savedCount()).toEqual([125, 125, 125]);
    const id = await sha256('c124@example.com');
    const before = await device().customers.get(id);
    expect(before).toMatchObject({ firstName: 'Ana', lastName: 'Lopez', createdAt: FIRST });

    expect(await run(device(LATER), file, emails)).toEqual(
      report({ unchanged: ITEMS_PER_STEP }, ITEMS_PER_STEP),
    );
    expect(await savedCount()).toEqual([125, 125, 125]);
    expect(await device().customers.get(id)).toEqual(before);
    expect(await device().suppressions.get(id)).toEqual({
      unsubscribedAt: FIRST,
      unsubscribedVia: 'import',
    });
  }, 60_000);

  it('AC-6: changes and blocks that many existing customers together', async () => {
    const withoutLastName = emails.map((email) => row(email, { firstName: 'ANA' }));
    await run(device(), withoutLastName);
    await asAdmin(async (database) => {
      for (const email of emails) {
        await setDoc(doc(database, 'suppressions', await sha256(email)), { bouncedAt: FIRST });
      }
    });
    expect(await run(device(LATER), file, emails)).toEqual(
      report({ updated: ITEMS_PER_STEP }, ITEMS_PER_STEP),
    );
    expect(await savedCount()).toEqual([125, 125, 125]);
    const id = await sha256('c124@example.com');
    expect(await device().customers.get(id)).toMatchObject({ firstName: 'ANA', lastName: 'Lopez' });
    expect(await device().suppressions.get(id)).toEqual({
      bouncedAt: FIRST,
      unsubscribedAt: LATER,
      unsubscribedVia: 'import',
    });
  }, 60_000);

  // Each address needs 5 records here, so 100 of them are exactly 500.
  it.each([
    [100, [0, 100]],
    [125, [0, 63, 125]],
  ])(
    'AC-5: blocks both addresses of %i customers who moved',
    async (size, expected) => {
      const moved = emails.slice(0, size);
      await asAdmin(async (database) => {
        await Promise.all(
          moved.map(async (email, index) => {
            const linkCode = index.toString(16).padStart(32, '0');
            const ids = [await sha256(email), await sha256(`new-${email}`)];
            await setDoc(doc(database, 'movedAddresses', ids[0]!), { linkCode });
            await setDoc(doc(database, 'unsubscribeLinks', linkCode), { customerIds: ids });
          }),
        );
      });
      const steps: number[] = [];
      const result = await importCustomers(
        device(),
        file.slice(0, size),
        new Set(moved),
        ({ finished }) => steps.push(finished),
      );
      expect(result).toEqual(report({ updated: size }, size));
      expect(steps).toEqual(expected);
      expect(await savedCount()).toEqual([0, size, 2 * size]);
    },
    60_000,
  );
});

describe('EC-010: a customer with an earlier address', () => {
  const OLD = 'old@example.com';
  const NEW = 'new@example.com';
  const typed = { email: NEW, firstName: '', lastName: '' };
  const imported = { unsubscribedAt: LATER, unsubscribedVia: 'import' };
  const setUp = async () => {
    const services = device();
    await run(services, [row(OLD)]);
    const [oldId, newId] = [await sha256(OLD), await sha256(NEW)];
    return { services, oldId, newId, before: (await services.customers.get(oldId))! };
  };

  it('AC-2: is not added again, and every address is blocked when she unsubscribes', async () => {
    const { services, oldId, newId, before } = await setUp();
    expect((await editCustomer(services, before, typed)).status).toBe('saved');
    expect(await run(services, [row(OLD)])).toEqual(report({ unchanged: 1 }, 1));
    expect(await savedCount()).toEqual([1, 1, 0]);
    const current = (await services.customers.get(newId))!;
    const owner = { unsubscribedAt: FIRST, unsubscribedVia: 'owner' };
    expect(await unsubscribe(services, current)).toEqual(owner);
    for (const id of [oldId, newId]) expect(await services.suppressions.get(id)).toEqual(owner);
    await services.customers.remove(current);
    expect(await run(device(LATER), [row(OLD)], [OLD])).toEqual(report({ unchanged: 1 }, 1));
    expect(await savedCount()).toEqual([0, 1, 2]);
  });

  it('AC-5: moves twice and back, and a file then blocks all of her addresses', async () => {
    const { services, oldId, newId, before } = await setUp();
    const third = 'third@example.com';
    let current = before;
    for (const email of [NEW, third, OLD]) {
      const edited = await editCustomer(services, current, { ...typed, email });
      expect(edited.status).toBe('saved');
      current = (await services.customers.get(await sha256(email)))!;
    }
    expect(await run(device(LATER), [row(third)], [third])).toEqual(report({ updated: 1 }, 1));
    for (const id of [oldId, newId, await sha256(third)]) {
      expect(await services.suppressions.get(id)).toEqual(imported);
    }
  });

  it('can be added by hand with the earlier address, which stays blocked', async () => {
    const { services, oldId, before } = await setUp();
    await editCustomer(services, before, typed);
    await run(device(LATER), [], [OLD]);
    const added = await addCustomer(services, { ...typed, email: OLD });
    expect(added.status).toBe('added');
    expect(await services.suppressions.get(oldId)).toEqual(imported);
  });

  // Which window wins differs, so this runs several times.
  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'AC-3: is blocked once everywhere when a file is imported while she moves (%i)',
    async () => {
      const { services, oldId, newId, before } = await setUp();
      const [edited, result] = await Promise.all([
        editCustomer(services, before, typed),
        run(device(LATER), [row(OLD)], [OLD]),
      ]);
      expect(edited.status).toBe('saved');
      expect(result).toEqual(report({ updated: 1 }, 1));
      expect((await services.customers.list(5)).map(({ email }) => email)).toEqual([NEW]);
      expect(await services.suppressions.get(oldId)).toEqual(imported);
      expect(await services.suppressions.get(newId)).toEqual(imported);
    },
  );
});

describe('EC-010: an address that someone else uses now', () => {
  type AllServices = ReturnType<typeof device>;
  const X = 'x@example.com';
  const Y = 'y@example.com';
  const Z = 'z@example.com';
  const NO_NAMES = { firstName: '', lastName: '' };
  const change = async (services: AllServices, from: string, to: string) => {
    const customer = (await services.customers.get(await sha256(from)))!;
    const edited = await editCustomer(services, customer, { ...NO_NAMES, email: to });
    expect(edited.status).toBe('saved');
  };

  it('AC-2, AC-3: the old file adds nobody, and all blocks stay when she moves too', async () => {
    const services = device();
    await run(services, [row(X)]);
    await change(services, X, Y);
    expect((await addCustomer(services, { ...NO_NAMES, email: X })).status).toBe('added');
    await unsubscribe(services, (await services.customers.get(await sha256(Y)))!);
    await change(services, X, Z);
    expect(await run(device(LATER), [row(X), row(Y)])).toEqual(report({ unchanged: 2 }, 2));
    expect((await savedCount())[0]).toBe(2);
    for (const email of [X, Y, Z]) {
      expect(await services.suppressions.get(await sha256(email))).toEqual({
        unsubscribedAt: FIRST,
        unsubscribedVia: 'owner',
      });
    }
  });

  // The unit tests rely on the fake store, so it must behave like the database in every order.
  it.each([1, 2, 3, 4, 5, 6])(
    'AC-2, AC-3: nobody is added twice or reachable again after any changes (%i)',
    async (seed) => {
      let state = seed;
      const pick = (size: number) => {
        state = (state * 48271) % 2147483647;
        return state % size;
      };
      const all = [X, Y, Z, 'w@example.com'];
      const actions = ['import', 'block', 'add', 'unsubscribe', 'remove', 'edit', 'edit'];
      const fake = { ...fakeServices(), clock: { now: () => FIRST } };
      const real = device();
      /** The link codes of everyone who unsubscribed. */
      const stopped = new Set<string>();

      const act = async (
        services: AllServices | typeof fake,
        action: string,
        from: string,
        to: string,
      ) => {
        if (action === 'import' || action === 'block') {
          const blocked = new Set(action === 'block' ? [from] : []);
          const file = all.map((email) => row(email));
          return importCustomers(services, file, blocked, () => undefined);
        }
        if (action === 'add') {
          return (await addCustomer(services, { ...NO_NAMES, email: from })).status;
        }
        const customer = await services.customers.get(await sha256(from));
        if (!customer) return 'nobody';
        if (action === 'remove') return services.customers.remove(customer);
        if (action === 'edit') {
          return (await editCustomer(services, customer, { ...NO_NAMES, email: to })).status;
        }
        stopped.add(customer.linkCode);
        return unsubscribe(services, customer);
      };
      const look = async ({ customers, suppressions }: AllServices | typeof fake) => {
        const listed = await customers.list(50);
        const entries = await Promise.all(
          all.map(async (email) => suppressions.get(await sha256(email))),
        );
        const reachable = listed
          .filter(({ email }) => entries[all.indexOf(email)] === undefined)
          .filter(({ linkCode }) => stopped.has(linkCode));
        return { emails: listed.map(({ email }) => email).sort(), entries, reachable };
      };

      const log: string[] = [];
      for (let step = 0; step < 40; step += 1) {
        // Blocks are permanent, so they come later. Otherwise everyone is blocked at once.
        const action = actions[pick(actions.length)]!;
        const [from, to] = [all[pick(all.length)]!, all[pick(all.length)]!];
        if (step < 15 && (action === 'block' || action === 'unsubscribe')) continue;
        log.push(`${action} ${from} ${to}`);
        const steps = log.join('\n');

        const before = await fake.customers.list(50);
        const theirs = before.flatMap(({ linkCode }) => fake.customers.links.get(linkCode)!);
        const expected = await act(fake, action, from, to);
        expect(await act(real, action, from, to), steps).toEqual(expected);
        const after = await look(fake);
        expect(await look(real), steps).toEqual(after);
        expect(after.reachable, steps).toEqual([]);
        if (action === 'import' || action === 'block') {
          const known = new Set(before.map(({ id }) => id));
          const twice = (await fake.customers.list(50)).filter(
            ({ id }) => !known.has(id) && theirs.includes(id),
          );
          expect(twice, steps).toEqual([]);
        }
      }
      expect(log.length).toBeGreaterThan(20);
    },
    60_000,
  );
});

describe('EC-010: the rules for moved addresses and links', () => {
  const ID = 'ab'.repeat(32);
  const CODE = 'cd'.repeat(16);
  const as = (email: string, verified = true) =>
    environment
      .authenticatedContext('someone', { email, email_verified: verified })
      .firestore() as unknown as Firestore;

  it('EC-034: an approved user can read, list and save entries, but not delete', async () => {
    const entry = doc(as(OWNER), 'movedAddresses', ID);
    await assertSucceeds(getDoc(entry));
    await assertSucceeds(setDoc(entry, { linkCode: CODE }));
    await assertSucceeds(setDoc(entry, { linkCode: 'ef'.repeat(16) }));
    await assertSucceeds(getDoc(entry));
    await assertSucceeds(getDocs(collection(as(OWNER), 'movedAddresses')));
    await assertFails(deleteDoc(entry));
  });

  it.each([
    ['another field', ID, { linkCode: CODE, email: 'ana@example.com' }],
    ['no code', ID, {}],
    ['a short code', ID, { linkCode: 'ab' }],
    ['a code that is not text', ID, { linkCode: 1 }],
    ['an address as the ID', 'ana@example.com', { linkCode: CODE }],
  ])('an entry cannot have %s', async (_name, id, data) => {
    const entry = doc(as(OWNER), 'movedAddresses', id);
    await assertFails(setDoc(entry, data));
  });

  it('EC-034: an approved user can read one link and list them, but not delete', async () => {
    const entry = doc(as(OWNER), 'unsubscribeLinks', CODE);
    await assertSucceeds(getDoc(entry));
    await assertSucceeds(getDocs(collection(as(OWNER), 'unsubscribeLinks')));
    await assertFails(deleteDoc(entry));
  });

  it.each([
    [
      'a signed-out visitor',
      () => environment.unauthenticatedContext().firestore() as unknown as Firestore,
    ],
    ['an unlisted address', () => as('stranger@example.com')],
    ['a listed but unverified address', () => as(OWNER, false)],
  ])('%s can neither read nor save anything', async (_name, visitor) => {
    await asAdmin(async (database) => {
      await setDoc(doc(database, 'movedAddresses', ID), { linkCode: CODE });
    });
    const database = visitor();
    const entry = doc(database, 'movedAddresses', ID);
    await assertFails(getDoc(entry));
    await assertFails(getDocs(collection(database, 'movedAddresses')));
    await assertFails(setDoc(entry, { linkCode: CODE }));
    await assertFails(setDoc(doc(database, 'movedAddresses', 'ef'.repeat(32)), { linkCode: CODE }));
    await assertFails(deleteDoc(entry));
    await assertFails(getDoc(doc(database, 'unsubscribeLinks', CODE)));
    await assertFails(getDocs(collection(database, 'unsubscribeLinks')));
  });
});

describe('EC-010: an import with the real rules', () => {
  const ANA = 'ana@example.com';

  it('AC-3: leaves an existing block exactly as it is, also a damaged one', async () => {
    const entries = [
      ['owner@example.org', { unsubscribedAt: FIRST, unsubscribedVia: 'owner' }],
      ['bounced@example.org', { bouncedAt: FIRST }],
      ['damaged@example.org', { bouncedAt: 'yesterday' }],
    ] as const;
    await asAdmin(async (database) => {
      for (const [email, entry] of entries) {
        await setDoc(doc(database, 'suppressions', await sha256(email)), entry);
      }
    });
    const file = entries.map(([email]) => row(email));
    const unsubscribed = ['owner@example.org', 'damaged@example.org'];
    expect(await run(device(LATER), file, unsubscribed)).toEqual(report({ added: 3 }, 3));
    await asAdmin(async (database) => {
      for (const [email, entry] of entries) {
        const saved = await getDoc(doc(database, 'suppressions', await sha256(email)));
        const data = saved.data()!;
        expect(Object.keys(data).sort()).toEqual(Object.keys(entry).sort());
      }
    });
    const [owner, bounced, damaged] = await Promise.all(
      entries.map(async ([email]) => device().suppressions.get(await sha256(email))),
    );
    expect(owner).toEqual({ unsubscribedAt: FIRST, unsubscribedVia: 'owner' });
    expect(bounced).toEqual({ bouncedAt: FIRST });
    expect(damaged).toBe('damaged');
  });

  it('AC-5: blocks an address that is no customer', async () => {
    expect(await run(device(), [], [ANA])).toEqual(report({}, 1));
    expect(await savedCount()).toEqual([0, 0, 1]);
  });

  it('keeps a neutral greeting when she is edited, moved and imported again', async () => {
    const services = device();
    await run(services, [row(ANA, { neutralGreeting: true })]);
    const ana = (await services.customers.get(await sha256(ANA)))!;
    expect(ana.neutralGreeting).toBe(true);
    const typed = { email: ANA, firstName: '', lastName: 'Lopez' };
    expect((await editCustomer(services, ana, typed)).status).toBe('saved');
    const moved = await editCustomer(services, ana, { ...typed, email: 'new@example.com' });
    expect(moved.status).toBe('saved');
    const file = [row('new@example.com', { firstName: 'Mia', lastName: 'Stone' })];
    expect(await run(services, file)).toEqual(report({ unchanged: 1 }, 1));
    const id = await sha256('new@example.com');
    expect(await services.customers.get(id)).toEqual({
      ...ana,
      id,
      email: 'new@example.com',
      lastName: 'Lopez',
    });
  });

  it('adds a customer again who was deleted in another window, and keeps her blocked', async () => {
    const services = device();
    await run(services, [row(ANA)], [ANA]);
    const ana = (await services.customers.get(await sha256(ANA)))!;
    await services.customers.remove(ana);
    expect(await run(device(LATER), [row(ANA)])).toEqual(report({ added: 1 }, 1));
    expect(await services.suppressions.get(ana.id)).toEqual({
      unsubscribedAt: FIRST,
      unsubscribedVia: 'import',
    });
  });

  it.each([1, 2, 3, 4, 5])(
    'AC-3: two imports and a bounce at the same moment add her once and block her (%i)',
    async () => {
      const id = await sha256(ANA);
      const reports = await Promise.all([
        run(device(), [row(ANA)], [ANA]),
        run(device(), [row(ANA)], [ANA]),
        markBounced(device(), id).then(() => undefined),
      ]);
      expect(reports.map((one) => one?.failure)).toEqual([undefined, undefined, undefined]);
      expect(reports.reduce((sum, one) => sum + (one?.added ?? 0), 0)).toBe(1);
      expect(await savedCount()).toEqual([1, 1, 1]);
      expect(await device().suppressions.get(id)).toEqual({
        bouncedAt: FIRST,
        unsubscribedAt: FIRST,
        unsubscribedVia: 'import',
      });
    },
  );

  it('saves nothing for an account that is not approved', async () => {
    const stranger = device(FIRST, 'stranger@example.com');
    const { failure, finished } = await run(stranger, [row(ANA)], [ANA]);
    expect(finished).toBe(0);
    expect(failure?.error).toMatchObject({ code: 'permission-denied' });
    expect(await savedCount()).toEqual([0, 0, 0]);
  });

  it('accepts "import" but no unknown way of unsubscribing, and never replaces the first', async () => {
    const database = environment
      .authenticatedContext('someone', { email: OWNER, email_verified: true })
      .firestore() as unknown as Firestore;
    const entry = doc(database, 'suppressions', await sha256(ANA));
    for (const way of ['Import', 'file', '']) {
      await assertFails(setDoc(entry, { unsubscribedAt: FIRST, unsubscribedVia: way }));
    }
    await assertSucceeds(setDoc(entry, { unsubscribedAt: FIRST, unsubscribedVia: 'import' }));
    await assertFails(setDoc(entry, { unsubscribedAt: FIRST, unsubscribedVia: 'owner' }));
    await assertFails(setDoc(entry, { unsubscribedAt: LATER, unsubscribedVia: 'import' }));
  });
});
