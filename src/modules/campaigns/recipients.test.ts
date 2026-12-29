import { describe, expect, it, vi } from 'vitest';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import { addCustomer, editCustomer, type Customer } from '../contacts/customers.ts';
import { unsubscribe, type Entry } from '../suppression/do-not-send.ts';
import { workOutRecipients, type Audience, type WorkedOut } from './recipients.ts';

type Fakes = ReturnType<typeof fakeServices>;

const AT = new Date('2026-01-05T09:00:00.000Z');
const unsubscribed = { unsubscribedAt: AT, unsubscribedVia: 'owner' };
const bounced = { bouncedAt: AT };
const NOBODY: Audience = { everyone: false, groupIds: [], customerIds: [], excludedGroupIds: [] };
const EVERYONE: Audience = { ...NOBODY, everyone: true };
const nothing: WorkedOut = {
  recipients: [],
  skipped: [],
  missing: { groupIds: [], customerIds: [] },
};

/** The groups "loyal", "summer" and "empty" exist. */
const setUp = async () => {
  const services = fakeServices();
  for (const id of ['loyal', 'summer', 'empty']) await services.groups.add({ id, name: id });
  return services;
};
const add = async (
  services: Fakes,
  id: string,
  groupIds?: string[],
  entry?: Entry,
  email = `${id}@example.com`,
): Promise<Customer> => {
  const customer: Customer = {
    id,
    email,
    firstName: id,
    lastName: '',
    linkCode: `code of ${id}`,
    createdAt: AT,
    ...(groupIds && { groupIds }),
  };
  await services.customers.add(customer);
  if (entry) services.suppressions.entries.set(id, entry);
  return customer;
};
/** With more than 30 groups, the customers are read in several steps. */
const addGroups = async (services: Fakes, count: number) => {
  const ids = Array.from({ length: count }, (_, index) => `group ${index}`);
  for (const id of ids) await services.groups.add({ id, name: id });
  return ids;
};
const work = (services: Fakes, choice: Partial<Audience>) =>
  workOutRecipients(services, { ...NOBODY, ...choice });

describe('EC-020 AC-1: everyone', () => {
  it('includes all customers with a valid address who are not blocked', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana');
    const bea = await add(services, 'bea', ['loyal'], unsubscribed);
    const cleo = await add(services, 'cleo', [], bounced);
    const dora = await add(services, 'dora', undefined, undefined, 'dora@example');
    const eva = await add(services, 'eva', ['summer']);
    expect(await workOutRecipients(services, EVERYONE)).toEqual({
      ...nothing,
      recipients: [ana, eva],
      skipped: [
        { customer: bea, reason: 'unsubscribed' },
        { customer: cleo, reason: 'bounced' },
        { customer: dora, reason: 'invalid-address' },
      ],
    });
  });

  it('leaves out an excluded group', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana', ['loyal']);
    const bea = await add(services, 'bea', ['loyal', 'summer']);
    expect(await work(services, { everyone: true, excludedGroupIds: ['summer'] })).toEqual({
      ...nothing,
      recipients: [ana],
      skipped: [{ customer: bea, reason: 'excluded-group' }],
    });
  });

  it('reads each customer and each entry once, whatever else is chosen', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana', ['loyal'], bounced);
    const bea = await add(services, 'bea', ['loyal']);
    services.suppressions.entries.set('deleted', unsubscribed);
    const list = vi.spyOn(services.suppressions, 'list');
    const choice = { everyone: true, groupIds: ['loyal', 'gone'], customerIds: ['ana', 'gone'] };
    expect(await work(services, choice)).toEqual({
      ...nothing,
      recipients: [bea],
      skipped: [{ customer: ana, reason: 'bounced' }],
    });
    expect(services.customers.reads).toBe(2);
    expect(services.groups.reads).toBe(0);
    expect(services.suppressions.reads).toBe(2);
    expect(list).toHaveBeenCalledOnce();
  });
});

describe('EC-020 AC-2: groups and selected customers', () => {
  it('includes her once, and nobody who was not chosen', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana', ['loyal', 'summer']);
    const bea = await add(services, 'bea', ['summer']);
    const cleo = await add(services, 'cleo');
    await add(services, 'dora', ['empty']);
    await add(services, 'eva');
    const choice = {
      groupIds: ['loyal', 'summer', 'loyal'],
      customerIds: ['ana', 'cleo', 'cleo'],
    };
    const list = vi.spyOn(services.suppressions, 'list');
    expect(await work(services, choice)).toEqual({ ...nothing, recipients: [ana, bea, cleo] });
    // Ana is read once, although she is in both groups and selected too.
    expect(services.customers.reads).toBe(3);
    expect(services.groups.reads).toBe(2);
    expect(list).toHaveBeenCalledOnce();
  });

  it.each([
    [30, [30]],
    [31, [30, 1]],
  ])('reads %i groups in steps of at most 30', async (count, steps) => {
    const services = await setUp();
    const groupIds = await addGroups(services, count);
    const ana = await add(services, 'ana', [groupIds[0]!, groupIds.at(-1)!]);
    const bea = await add(services, 'bea', [groupIds.at(-1)!]);
    const list = vi.spyOn(services.customers, 'listInGroups');
    expect(await work(services, { groupIds })).toEqual({ ...nothing, recipients: [ana, bea] });
    expect(list.mock.calls.map(([ids]) => ids.length)).toEqual(steps);
    expect(list.mock.calls.flatMap(([ids]) => ids)).toEqual(groupIds);
  });

  it('reads only the selected customers', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana');
    await add(services, 'bea');
    expect(await work(services, { customerIds: ['ana'] })).toEqual({
      ...nothing,
      recipients: [ana],
    });
    expect(services.customers.reads).toBe(1);
    expect(services.groups.reads).toBe(0);
  });
});

describe('EC-020 AC-3: an excluded group', () => {
  it('wins over a chosen group and over a selection by hand', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana', ['loyal', 'summer']);
    const bea = await add(services, 'bea', ['summer']);
    const cleo = await add(services, 'cleo', ['loyal']);
    const choice = {
      groupIds: ['loyal'],
      customerIds: ['bea'],
      excludedGroupIds: ['summer', 'empty'],
    };
    expect(await work(services, choice)).toEqual({
      ...nothing,
      recipients: [cleo],
      skipped: [
        { customer: ana, reason: 'excluded-group' },
        { customer: bea, reason: 'excluded-group' },
      ],
    });
  });

  it('includes nobody when the same group is chosen and excluded', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana', ['loyal']);
    const choice = { groupIds: ['loyal'], excludedGroupIds: ['loyal'] };
    expect(await work(services, choice)).toEqual({
      ...nothing,
      skipped: [{ customer: ana, reason: 'excluded-group' }],
    });
    expect(services.groups.reads).toBe(1);
  });
});

describe('EC-020 AC-4, AC-5: one reason for each skipped customer', () => {
  const both = { ...unsubscribed, ...bounced };
  const bad = 'ana@example';
  it.each<[string, Entry, string[], string | undefined, string]>([
    ['unsubscribed', unsubscribed, [], undefined, 'unsubscribed'],
    ['bounced', bounced, [], undefined, 'bounced'],
    ['no valid address', undefined, [], bad, 'invalid-address'],
    ['a damaged entry', 'damaged', [], undefined, 'damaged-entry'],
    ['unsubscribed, bounced and excluded', both, ['summer'], undefined, 'unsubscribed'],
    ['every reason', both, ['summer'], bad, 'unsubscribed'],
    ['bounced, excluded and no valid address', bounced, ['summer'], bad, 'bounced'],
    ['a damaged entry and excluded', 'damaged', ['summer'], bad, 'damaged-entry'],
    ['excluded and no valid address', undefined, ['summer'], bad, 'excluded-group'],
  ])('%s', async (_name, entry, groupIds, email, reason) => {
    const services = await setUp();
    const ana = await add(services, 'ana', groupIds, entry, email);
    const choice = { customerIds: ['ana'], excludedGroupIds: ['summer'] };
    expect(await work(services, choice)).toEqual({
      ...nothing,
      skipped: [{ customer: ana, reason }],
    });
  });
});

describe('EC-020 AC-6: included plus skipped', () => {
  it.each<[string, Partial<Audience>, number, number]>([
    ['everyone', { everyone: true }, 4, 3],
    ['everyone but a group', { everyone: true, excludedGroupIds: ['summer'] }, 2, 5],
    ['a group', { groupIds: ['loyal'] }, 2, 2],
    ['two groups', { groupIds: ['loyal', 'summer'] }, 3, 3],
    [
      'a mix of everything',
      { groupIds: ['loyal'], customerIds: ['c1', 'c5', 'c7'], excludedGroupIds: ['summer'] },
      2,
      4,
    ],
  ])('equals the number of customers for %s', async (_name, choice, included, skipped) => {
    const services = await setUp();
    await add(services, 'c1', ['loyal']);
    await add(services, 'c2', ['loyal', 'summer']);
    await add(services, 'c3', ['loyal'], unsubscribed);
    await add(services, 'c4', ['loyal', 'summer'], bounced);
    await add(services, 'c5', ['summer']);
    await add(services, 'c6', ['summer'], undefined, 'c6@example');
    await add(services, 'c7');
    const result = await work(services, choice);
    expect([result.recipients.length, result.skipped.length]).toEqual([included, skipped]);
    const people = [...result.recipients, ...result.skipped.map(({ customer }) => customer)];
    expect(new Set(people.map(({ id }) => id)).size).toBe(included + skipped);
  });

  it('does not count a selected customer who was deleted, but names her ID', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana');
    const bea = await add(services, 'bea');
    await services.customers.remove(bea);
    expect(await work(services, { customerIds: ['ana', 'bea'] })).toEqual({
      recipients: [ana],
      skipped: [],
      missing: { groupIds: [], customerIds: ['bea'] },
    });
  });
});

describe('EC-020 AC-7: never everyone by mistake', () => {
  it.each<[string, Partial<Audience>, string[]]>([
    ['an empty choice', {}, []],
    ['only an excluded group', { excludedGroupIds: ['loyal'] }, []],
    ['an empty group', { groupIds: ['empty'] }, []],
    // Ana still has the ID of this group.
    ['a deleted group', { groupIds: ['gone'] }, ['gone']],
  ])('gives 0 recipients for %s', async (_name, choice, groupIds) => {
    const services = await setUp();
    await add(services, 'ana', ['loyal', 'gone']);
    expect(await work(services, choice)).toEqual({
      ...nothing,
      missing: { groupIds, customerIds: [] },
    });
    expect(services.customers.reads).toBe(0);
  });

  it('ignores a deleted group that is excluded, and reports it', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana', ['loyal', 'gone']);
    expect(await work(services, { groupIds: ['loyal'], excludedGroupIds: ['gone'] })).toEqual({
      recipients: [ana],
      skipped: [],
      missing: { groupIds: ['gone'], customerIds: [] },
    });
  });
});

describe('EC-020: when something cannot be read', () => {
  it.each(['suppressions', 'customers', 'groups'] as const)(
    'fails without the %s instead of giving a part of the list',
    async (name) => {
      const services = await setUp();
      await add(services, 'ana', ['loyal'], unsubscribed);
      await add(services, 'bea');
      services[name].offline = true;
      const choice = { groupIds: ['loyal'], customerIds: ['bea'] };
      await expect(work(services, choice)).rejects.toMatchObject({ code: 'unavailable' });
    },
  );

  it.each(['listInGroups', 'getMany'] as const)('fails when only %s() fails', async (name) => {
    const services = await setUp();
    await add(services, 'ana', ['loyal']);
    await add(services, 'bea');
    vi.spyOn(services.customers, name).mockRejectedValue(new Error('No answer.'));
    const choice = { groupIds: ['loyal'], customerIds: ['bea'] };
    await expect(work(services, choice)).rejects.toThrow('No answer.');
  });
});

describe('EC-020: customers who change', () => {
  const typed = { email: 'ana@example.com', firstName: 'Ana', lastName: '' };
  const addAna = async (services: Fakes) => {
    const added = await addCustomer(services, typed);
    if (added.status !== 'added') throw new Error(`Ana was not added: ${added.status}`);
    return added.customer;
  };

  it('skips her at a new address when she unsubscribed before or after the change', async () => {
    for (const isBefore of [true, false]) {
      const services = await setUp();
      const ana = await addAna(services);
      if (isBefore) await unsubscribe(services, ana);
      const email = 'new@example.com';
      await editCustomer(services, ana, { ...typed, email });
      const moved = { ...ana, id: await services.sha256(email), email };
      if (!isBefore) await unsubscribe(services, moved);
      expect(await workOutRecipients(services, EVERYONE)).toEqual({
        ...nothing,
        skipped: [{ customer: moved, reason: 'unsubscribed' }],
      });
    }
  });

  it('does not guess who a selected customer is after her address changed', async () => {
    const services = await setUp();
    const ana = await addAna(services);
    await editCustomer(services, ana, { ...typed, email: 'new@example.com' });
    expect(await work(services, { customerIds: [ana.id] })).toEqual({
      ...nothing,
      missing: { groupIds: [], customerIds: [ana.id] },
    });
  });

  it('skips who unsubscribes while the customers are read', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana');
    vi.spyOn(services.customers, 'getMany').mockImplementation(() => {
      services.suppressions.entries.set('ana', unsubscribed);
      return Promise.resolve([ana]);
    });
    expect(await work(services, { customerIds: ['ana'] })).toEqual({
      ...nothing,
      skipped: [{ customer: ana, reason: 'unsubscribed' }],
    });
  });

  /** Reads more than 30 groups in as many steps as given here, and each step gives these records. */
  const readInSteps = async (services: Fakes, ...steps: Customer[][]) => {
    const list = vi.spyOn(services.customers, 'listInGroups');
    for (const step of steps) list.mockResolvedValueOnce(step);
    const groupIds = await addGroups(services, (steps.length - 1) * 30 + 1);
    const result = await work(services, { groupIds, excludedGroupIds: ['empty'] });
    expect(list).toHaveBeenCalledTimes(steps.length);
    return result;
  };

  it.each(['Bea', 'Ana'])(
    'keeps an excluded customer out when she gets the address of a deleted customer (%s first)',
    async (first) => {
      const services = await setUp();
      const bea = await add(services, 'bea', ['empty']);
      const ana = await add(services, 'ana');
      // Between the two reads, Ana is deleted and Bea gets the address that Ana had.
      const moved = { ...bea, id: ana.id, email: ana.email };
      const before = first === 'Bea' ? [bea, ana] : [ana, bea];
      expect(await readInSteps(services, before, [moved])).toEqual({
        ...nothing,
        skipped: [{ customer: moved, reason: 'excluded-group' }],
      });
    },
  );

  it.each([
    ['before', 'ana'],
    ['after', 'zoe'],
  ])(
    'keeps Bea out when she really gets a deleted address that is sorted %s hers',
    async (_name, deletedId) => {
      const services = await setUp();
      const groupIds = await addGroups(services, 31);
      const deleted = await add(services, deletedId, [groupIds[0]!]);
      const bea = await add(services, 'bea', [groupIds[0]!, groupIds[30]!, 'empty']);
      const read = services.customers.listInGroups.bind(services.customers);
      const steps: string[][] = [];
      vi.spyOn(services.customers, 'listInGroups').mockImplementation(async (step) => {
        const found = await read(step);
        steps.push(found.map(({ id }) => id));
        if (steps.length === 1) {
          expect(await services.customers.remove(deleted)).toBe(true);
          const after = { id: deletedId, email: deleted.email, firstName: 'bea', lastName: '' };
          expect(await services.customers.edit(bea, after)).toBe('saved');
        }
        return found;
      });
      const result = await work(services, { groupIds, excludedGroupIds: ['empty'] });
      expect(steps).toEqual([[deletedId, 'bea'].sort(), [deletedId]]);
      expect(result).toEqual({
        ...nothing,
        skipped: [
          {
            customer: { ...bea, id: deletedId, email: deleted.email },
            reason: 'excluded-group',
          },
        ],
      });
    },
  );

  it('leaves out who had an address before someone who already moved on', async () => {
    const services = await setUp();
    const cleo = await add(services, 'cleo');
    const bea = await add(services, 'bea', ['empty']);
    // Cleo is deleted, Bea gets her address, and then Bea gets another one.
    const between = { ...bea, id: cleo.id, email: cleo.email };
    expect(await readInSteps(services, [cleo], [between], [bea])).toEqual({
      ...nothing,
      skipped: [{ customer: bea, reason: 'excluded-group' }],
    });
  });

  const ana = { id: 'ana', email: 'ana@example.com', linkCode: 'code of ana' };
  const moved = { ...ana, id: 'new', email: 'new@example.com' };
  const addedAgain = { ...ana, linkCode: 'new code' };
  it.each([
    ['her address changes', ana, moved],
    ['her address changes back', moved, ana],
    ['she is deleted and added again', ana, addedAgain],
    ['the codes come in the other order', addedAgain, ana],
  ])('includes her once, as she was read last, when %s', async (_name, before, after) => {
    const services = await setUp();
    const names = { firstName: 'Ana', lastName: '', createdAt: AT };
    const last = { ...names, ...after };
    expect(await readInSteps(services, [{ ...names, ...before }], [last])).toEqual({
      ...nothing,
      recipients: [last],
    });
  });

  it('uses the later record of a selected customer who was in a group before', async () => {
    const services = await setUp();
    const old = await add(services, 'old', ['loyal']);
    const now = { ...old, id: 'new', email: 'new@example.com', groupIds: ['loyal', 'empty'] };
    vi.spyOn(services.customers, 'getMany').mockResolvedValue([now]);
    const choice = { groupIds: ['loyal'], customerIds: ['new'], excludedGroupIds: ['empty'] };
    expect(await work(services, choice)).toEqual({
      ...nothing,
      skipped: [{ customer: now, reason: 'excluded-group' }],
    });
  });
});

it.each([0, 31])('EC-020: the fake refuses %i groups, as Firestore does', async (count) => {
  const services = await setUp();
  const groupIds = await addGroups(services, count);
  await expect(services.customers.listInGroups(groupIds)).rejects.toMatchObject({
    code: 'invalid-argument',
  });
});
