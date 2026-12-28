import { describe, expect, it } from 'vitest';
import { FakeCustomers } from '../../adapters/fakes/fake-customers.ts';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import { markBounced, unsubscribe } from '../suppression/do-not-send.ts';
import { addCustomer, editCustomer, findCustomers, fullName } from './customers.ts';

const ANA = { email: ' Ana@Example.COM ', firstName: ' Ana ', lastName: 'Lopez' };

describe('adding a customer', () => {
  it('EC-004 AC-5: saves her and her unsubscribe link in one step', async () => {
    const services = fakeServices();
    const id = await services.sha256('ana@example.com');
    const customer = {
      id,
      email: 'ana@example.com',
      firstName: 'Ana',
      lastName: 'Lopez',
      linkCode: '01'.repeat(16),
      createdAt: services.clock.now(),
    };
    expect(await addCustomer(services, ANA)).toEqual({ status: 'added', customer });
    expect(await services.customers.get(id)).toEqual(customer);
    expect([...services.customers.links]).toEqual([['01'.repeat(16), [id]]]);
  });

  it('EC-004 AC-5: gives every customer another code', async () => {
    const services = fakeServices();
    await addCustomer(services, ANA);
    await addCustomer(services, { ...ANA, email: 'mia@example.com' });
    expect([...services.customers.links.keys()]).toEqual(['01'.repeat(16), '02'.repeat(16)]);
  });

  it('EC-004 AC-6: keeps the first customer when the address is taken', async () => {
    const services = fakeServices();
    await addCustomer(services, ANA);
    const id = await services.sha256('ana@example.com');
    const second = { email: 'ANA@example.com', firstName: 'Other', lastName: '' };
    expect(await addCustomer(services, second)).toEqual({ status: 'exists', id });
    expect(await services.customers.count()).toBe(1);
    expect((await services.customers.get(id))?.firstName).toBe('Ana');
    expect(services.customers.links.size).toBe(1);
  });

  it('EC-010: finds herself, not another customer, when she was already saved', async () => {
    const services = fakeServices();
    const added = await addCustomer(services, ANA);
    if (added.status !== 'added') throw new Error('Ana was not added.');
    expect(await services.customers.add(added.customer)).toBe(true);
    expect(await services.customers.count()).toBe(1);
  });

  it('needs only the address', async () => {
    const result = await addCustomer(fakeServices(), { ...ANA, firstName: ' ', lastName: '' });
    expect(result).toMatchObject({ status: 'added', customer: { firstName: '', lastName: '' } });
  });

  it('keeps accents, apostrophes and HTML characters', async () => {
    const names = { firstName: 'Zoë <b>', lastName: "O'Neil & Söhne" };
    const result = await addCustomer(fakeServices(), { ...ANA, ...names });
    expect(result).toMatchObject({ status: 'added', customer: names });
  });

  it('EC-004 AC-2: saves nothing for an invalid address', async () => {
    const services = fakeServices();
    const result = await addCustomer(services, { ...ANA, email: 'ana@example' });
    expect(result).toEqual({ status: 'invalid-address' });
    expect(await services.customers.count()).toBe(0);
  });

  it.each(['firstName', 'lastName'])('accepts up to 100 characters as %s', async (field) => {
    const services = fakeServices();
    const tooLong = await addCustomer(services, { ...ANA, [field]: 'a'.repeat(101) });
    expect(tooLong).toEqual({ status: 'name-too-long' });
    expect(await services.customers.count()).toBe(0);
    const longest = await addCustomer(services, { ...ANA, [field]: 'a'.repeat(100) });
    expect(longest.status).toBe('added');
  });
});

describe('finding customers', () => {
  const setUp = async () => {
    const services = fakeServices();
    await addCustomer(services, ANA);
    await addCustomer(services, { email: 'mia@example.com', firstName: 'Mia', lastName: 'Stone' });
    return services.customers;
  };
  const find = async (typed: string) => {
    const found = await findCustomers(await setUp(), typed);
    return found && { ...found, customers: found.customers.map(({ email }) => email) };
  };

  it.each(['lop', 'ANA', 'ana@', ' Lopez '])(
    'EC-007 AC-1: finds only Ana with "%s", and lists her once',
    async (typed) => {
      expect(await find(typed)).toEqual({ customers: ['ana@example.com'], complete: true });
    },
  );

  it.each(['opez', 'example', 'nobody'])('finds nobody with "%s"', async (typed) => {
    expect(await find(typed)).toEqual({ customers: [], complete: true });
  });

  it.each(['', '   '])('does not search for "%s"', async (typed) => {
    const store = await setUp();
    expect(await findCustomers(store, typed)).toBeUndefined();
    expect(store.reads).toBe(0);
  });

  it('EC-007 AC-2: reads at most 150 of 1,400 customers', async () => {
    const services = fakeServices();
    // Everyone matches, with a different third of the customers for each field.
    const fields = ['firstName', 'lastName', 'email'];
    for (let number = 0; number < 1400; number++) {
      const field = fields[number % 3]!;
      const typed = { firstName: '', lastName: '', email: `c${number}@example.com` };
      const match = field === 'email' ? `x${number}@example.com` : `X${number}`;
      await addCustomer(services, { ...typed, [field]: match });
    }
    const found = await findCustomers(services.customers, 'x');
    expect(found?.customers).toHaveLength(150);
    expect(found?.complete).toBe(false);
    expect(services.customers.reads).toBe(150);
  });

  it.each([
    [49, true],
    [50, false],
  ])('with %i matches, is certain to have found all: %s', async (count, complete) => {
    const services = fakeServices();
    for (let number = 0; number < count; number++) {
      const email = `c${number}@example.com`;
      await addCustomer(services, { email, firstName: '', lastName: 'Stone' });
    }
    const found = await findCustomers(services.customers, 'stone');
    expect(found?.customers).toHaveLength(count);
    expect(found?.complete).toBe(complete);
  });
});

describe('changing a customer', () => {
  const at = new Date('2026-01-01T09:00:00.000Z');
  const unsubscribed = { unsubscribedAt: at, unsubscribedVia: 'owner' };
  const NEW = 'ana.new@example.com';
  const setUp = async () => {
    const services = fakeServices();
    const added = await addCustomer(services, ANA);
    if (added.status !== 'added') throw new Error('Ana was not added.');
    const ana = added.customer;
    services.clock.advanceMinutes(5);
    const newId = await services.sha256(NEW);
    return { services, ana, newId, entries: services.suppressions.entries };
  };

  it('EC-007 AC-3: saves another name and keeps everything else', async () => {
    const { services, ana } = await setUp();
    const typed = { email: ' ANA@example.com', firstName: ' Anna ', lastName: 'Diaz' };
    expect(await editCustomer(services, ana, typed)).toEqual({ status: 'saved', id: ana.id });
    const saved = { ...ana, firstName: 'Anna', lastName: 'Diaz' };
    expect(await services.customers.list(50)).toEqual([saved]);
    expect([...services.customers.links]).toEqual([[ana.linkCode, [ana.id]]]);
  });

  it.each([
    ['unsubscribed', unsubscribed],
    ['bounced', { bouncedAt: at }],
    ['both', { ...unsubscribed, bouncedAt: at }],
  ])('EC-007 AC-4: blocks the new address of a customer who is %s', async (_name, entry) => {
    const { services, ana, newId, entries } = await setUp();
    entries.set(ana.id, entry);
    const result = await editCustomer(services, ana, { ...ana, email: NEW });
    expect(result).toEqual({ status: 'saved', id: newId });
    expect([...entries]).toEqual([
      [ana.id, entry],
      [newId, entry],
    ]);
  });

  it('EC-007 AC-5: keeps the link, which then points to both addresses', async () => {
    const { services, ana, newId, entries } = await setUp();
    await editCustomer(services, ana, { ...ana, email: NEW });
    const moved = { ...ana, id: newId, email: NEW };
    expect(await services.customers.list(50)).toEqual([moved]);
    expect([...services.customers.links]).toEqual([[ana.linkCode, [ana.id, newId]]]);
    expect(entries.size).toBe(0);

    await editCustomer(services, moved, ana);
    expect(await services.customers.list(50)).toEqual([ana]);
    expect([...services.customers.links]).toEqual([[ana.linkCode, [ana.id, newId]]]);
  });

  it('EC-007 AC-6: saves nothing when another customer has the address', async () => {
    const { services, ana, entries } = await setUp();
    entries.set(ana.id, unsubscribed);
    await addCustomer(services, { email: 'mia@example.com', firstName: 'Mia', lastName: '' });
    const before = await services.customers.list(50);
    const typed = { ...ana, firstName: 'Other', email: 'MIA@example.com' };
    expect(await editCustomer(services, ana, typed)).toEqual({
      status: 'exists',
      id: await services.sha256('mia@example.com'),
    });
    expect(await services.customers.list(50)).toEqual(before);
    expect(entries.size).toBe(1);
  });

  it.each([
    [{ email: 'ana@example' }, 'invalid-address'],
    [{ firstName: 'a'.repeat(101) }, 'name-too-long'],
  ])('saves nothing for a typing mistake (%#)', async (change, status) => {
    const { services, ana } = await setUp();
    expect(await editCustomer(services, ana, { ...ana, ...change })).toEqual({ status });
    expect(await services.customers.list(50)).toEqual([ana]);
  });

  it.each(['ana@example.com', NEW])(
    'does not bring back a customer who was deleted meanwhile (%s)',
    async (email) => {
      const { services, ana } = await setUp();
      await services.customers.remove(ana);
      const result = await editCustomer(services, ana, { ...ana, email });
      expect(result.status).toBe('missing');
      expect(await services.customers.count()).toBe(0);
    },
  );

  it('finishes a change whose first answer was lost', async () => {
    const { services, ana, newId } = await setUp();
    await editCustomer(services, ana, { ...ana, email: NEW });
    const again = await editCustomer(services, ana, { ...ana, email: NEW });
    expect(again).toEqual({ status: 'saved', id: newId });
    expect(await services.customers.count()).toBe(1);
  });

  it('refuses another address while her do-not-send entry is damaged', async () => {
    const { services, ana, entries } = await setUp();
    entries.set(ana.id, 'damaged');
    const result = await editCustomer(services, ana, { ...ana, email: NEW });
    expect(result.status).toBe('damaged-entry');
    expect(await services.customers.list(50)).toEqual([ana]);
    expect([...entries]).toEqual([[ana.id, 'damaged']]);
  });

  it('EC-007 AC-7: deleting keeps the link and the do-not-send entry', async () => {
    const { services, ana, entries } = await setUp();
    entries.set(ana.id, unsubscribed);
    expect(await services.customers.remove(ana)).toBe(true);
    expect(await services.customers.count()).toBe(0);
    expect([...services.customers.links]).toEqual([[ana.linkCode, [ana.id]]]);
    expect([...entries]).toEqual([[ana.id, unsubscribed]]);
  });

  describe('with a page that is out of date', () => {
    /** Ana has a new address. In the second case, another customer got the old one. */
    const setUpMoved = async (reused: boolean) => {
      const all = await setUp();
      const { services, ana } = all;
      await editCustomer(services, ana, { ...ana, email: NEW });
      if (reused) await addCustomer(services, { ...ANA, firstName: 'Other' });
      return { ...all, before: await services.customers.list(50) };
    };

    it.each([false, true])(
      'EC-007: refuses to unsubscribe or delete her, or anyone else (address reused: %s)',
      async (reused) => {
        const { services, ana, newId, entries, before } = await setUpMoved(reused);
        expect(await unsubscribe(services, ana)).toBe('changed-elsewhere');
        expect(await services.customers.remove(ana)).toBe(false);
        expect(entries.size).toBe(0);
        expect(await services.customers.list(50)).toEqual(before);
        expect((await services.customers.withLinkCode(ana.linkCode))?.id).toBe(newId);
      },
    );

    it.each([false, true])(
      'EC-007: does not give anyone a third address (address reused: %s)',
      async (reused) => {
        const { services, ana, before } = await setUpMoved(reused);
        const result = await editCustomer(services, ana, { ...ana, email: 'third@example.com' });
        expect(result.status).toBe('missing');
        expect(await services.customers.list(50)).toEqual(before);
      },
    );

    it('EC-007: marks only the old address as bounced', async () => {
      const { services, ana, entries } = await setUpMoved(false);
      await markBounced(services, ana.id);
      expect([...entries]).toEqual([[ana.id, { bouncedAt: services.clock.now() }]]);
    });

    it('EC-007: refuses to unsubscribe a deleted customer', async () => {
      const { services, ana, entries } = await setUp();
      await services.customers.remove(ana);
      expect(await unsubscribe(services, ana)).toBe('changed-elsewhere');
      expect(await services.customers.withLinkCode(ana.linkCode)).toBeUndefined();
      expect(entries.size).toBe(0);
    });
  });
});

it.each([
  ['Ana', 'Lopez', 'Ana Lopez'],
  ['Ana', '', 'Ana'],
  ['', 'Lopez', 'Lopez'],
  ['', '', ''],
])('joins the names "%s" and "%s"', (firstName, lastName, expected) => {
  expect(fullName({ firstName, lastName })).toBe(expected);
});

it('the fake store refuses everything without a connection', async () => {
  const store = new FakeCustomers();
  store.offline = true;
  const offline = { code: 'unavailable' };
  await expect(store.count()).rejects.toMatchObject(offline);
  await expect(store.list(50)).rejects.toMatchObject(offline);
  await expect(store.get('one')).rejects.toMatchObject(offline);
  const one = { id: 'one', linkCode: 'code' };
  await expect(store.remove(one)).rejects.toMatchObject(offline);
  await expect(store.withLinkCode('code')).rejects.toMatchObject(offline);
  await expect(store.changeEntries(one, (entry) => entry)).rejects.toMatchObject(offline);
  await expect(findCustomers(store, 'ana')).rejects.toMatchObject(offline);
  await expect(addCustomer({ ...fakeServices(), customers: store }, ANA)).rejects.toMatchObject(
    offline,
  );
});
