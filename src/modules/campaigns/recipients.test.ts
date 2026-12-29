import { describe, expect, it, vi } from 'vitest';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import { addCustomer, editCustomer, type Customer } from '../contacts/customers.ts';
import { unsubscribe, type Entry } from '../suppression/do-not-send.ts';
import { workOutRecipients, type Audience, type WorkedOut } from './recipients.ts';

type Fakes = ReturnType<typeof fakeServices>;

const AT = new Date('2026-01-05T09:00:00.000Z');
const unsubscribed = { unsubscribedAt: AT, unsubscribedVia: 'owner' };
const bounced = { bouncedAt: AT };
const NOBODY: Audience = {
  everyone: false,
  groupIds: [],
  customerIds: [],
  linkCodes: [],
  excludedGroupIds: [],
};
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
/** The selected customers have the link codes of add(), unless the choice gives others. */
const work = (services: Fakes, choice: Partial<Audience>) => {
  const linkCodes = (choice.customerIds ?? []).map((id) => `code of ${id}`);
  return workOutRecipients(services, { ...NOBODY, linkCodes, ...choice });
};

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
    const choice = { customerIds: [ana.id], linkCodes: [ana.linkCode] };
    expect(await work(services, choice)).toEqual({
      ...nothing,
      missing: { groupIds: [], customerIds: [ana.id] },
    });
  });

  it('EC-021: does not choose somebody else who has the address of a selected customer', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana');
    const bea = await add(services, 'bea');
    await services.customers.remove(ana);
    await services.customers.add({ ...ana, linkCode: 'code of somebody else' });
    expect(await work(services, { customerIds: ['ana', 'bea'] })).toEqual({
      recipients: [bea],
      skipped: [],
      missing: { groupIds: [], customerIds: ['ana'] },
    });
  });

  it('EC-021: finds a selected customer in a chosen group after her address changed', async () => {
    const services = await setUp();
    const ana = await add(services, 'ana', ['loyal']);
    const names = { firstName: 'ana', lastName: '' };
    await services.customers.edit(ana, { id: 'new', email: 'new@example.com', ...names });
    expect(await work(services, { groupIds: ['loyal'], customerIds: ['ana'] })).toEqual({
      ...nothing,
      recipients: [{ ...ana, id: 'new', email: 'new@example.com' }],
    });
  });

  it.each([
    ['before', 'zoe'],
    ['after', 'bea'],
  ])(
    'EC-021: includes a customer who was selected again at a new address that is sorted %s the old one',
    async (_name, oldId) => {
      const services = await setUp();
      const old = await add(services, oldId);
      const names = { firstName: oldId, lastName: '' };
      await services.customers.edit(old, { id: 'new', email: 'new@example.com', ...names });
      // The screen saves the IDs in this order, and tells her to select a moved customer again.
      const customerIds = [oldId, 'new'].sort();
      const linkCodes = [old.linkCode, old.linkCode];
      const { recipients, skipped } = await work(services, { customerIds, linkCodes });
      expect(recipients).toEqual([{ ...old, id: 'new', email: 'new@example.com' }]);
      expect(skipped).toEqual([]);
    },
  );

  describe.each([
    ['the old ID first', ['old', 'new']],
    ['the new ID first', ['new', 'old']],
  ])('EC-021: a customer who is selected with two IDs, %s', (_name, customerIds) => {
    const linkCodes = ['code of old', 'code of old'];
    /** She has the ID "new" by now. */
    const move = async (services: Fakes, groupIds?: string[]) => {
      const old = await add(services, 'old', groupIds);
      const after = { id: 'new', email: 'new@example.com', firstName: 'old', lastName: '' };
      expect(await services.customers.edit(old, after)).toBe('saved');
      return { ...old, ...after };
    };

    it.each([
      ['with', ['loyal']],
      ['without', []],
    ])('is included once %s her group chosen too, and is not missing', async (_with, groupIds) => {
      const services = await setUp();
      const now = await move(services, ['loyal']);
      const choice = { customerIds, linkCodes, groupIds };
      expect(await work(services, choice)).toEqual({ ...nothing, recipients: [now] });
      expect(services.customers.reads).toBe(1);
    });

    it('does not bring in somebody else who has her old address', async () => {
      const services = await setUp();
      const now = await move(services);
      await services.customers.add({ ...now, id: 'old', linkCode: 'code of somebody else' });
      expect(await work(services, { customerIds, linkCodes })).toEqual({
        ...nothing,
        recipients: [now],
      });
    });

    it('is found when her IDs are read in different steps', async () => {
      const services = await setUp();
      const now = await move(services);
      const others = Array.from({ length: 40 }, (_, index) => `c${index}`);
      for (const id of others) await add(services, id);
      const { recipients, missing } = await work(services, {
        customerIds: [customerIds[0]!, ...others, customerIds[1]!],
        linkCodes: ['code of old', ...others.map((id) => `code of ${id}`), 'code of old'],
      });
      expect(recipients).toHaveLength(41);
      expect(recipients).toContainEqual(now);
      expect(missing.customerIds).toEqual([]);
    });

    it('is missing once when she was deleted', async () => {
      const services = await setUp();
      await services.customers.remove(await move(services));
      const result = await work(services, { customerIds, linkCodes });
      expect([result.recipients, result.skipped]).toEqual([[], []]);
      expect(result.missing.customerIds).toHaveLength(1);
    });
  });

  /** The addresses she has had, from the first to the current one, in every order of their IDs. */
  const histories = ['abc', 'acb', 'bac', 'bca', 'cab', 'cba'].map((ids) => ids.split(''));
  /** Which of these addresses were selected, by position. */
  const selections = [[0], [1], [2], [0, 1], [0, 2], [2, 0], [1, 2], [0, 1, 2], [2, 1, 0]];

  describe.each(['not chosen', 'chosen', 'left out'])('EC-021: her group is %s', (group) => {
    describe.each(['nobody', 'a stranger', 'a selected stranger'])(
      'and %s has her first address',
      (stranger) => {
        it.each(['never', 'before moving', 'after moving'])(
          'counts exactly who was chosen, once, with every order of three IDs (unsubscribed: %s)',
          async (unsubscribes) => {
            for (const history of histories) {
              for (const positions of selections) {
                const services = await setUp();
                const [first, , current] = history as [string, string, string];
                let her = await add(services, first, ['loyal']);
                const other: Customer = { ...her, linkCode: 'stranger', groupIds: [] };
                if (unsubscribes === 'before moving') await unsubscribe(services, her);
                for (const id of history.slice(1)) {
                  const after = { id, email: `${id}@example.com`, firstName: 'Her', lastName: '' };
                  expect(await services.customers.edit(her, after)).toBe('saved');
                  her = { ...her, ...after };
                }
                if (unsubscribes === 'after moving') await unsubscribe(services, her);
                if (stranger !== 'nobody') {
                  expect(await services.customers.add(other)).toBe(true);
                }

                const keys = positions.map((at) => ({ id: history[at]!, linkCode: her.linkCode }));
                const isSelected = stranger === 'a selected stranger';
                if (isSelected) keys.push({ id: first, linkCode: 'stranger' });
                const { recipients, skipped, missing } = await work(services, {
                  customerIds: keys.map(({ id }) => id),
                  linkCodes: keys.map(({ linkCode }) => linkCode),
                  groupIds: group === 'chosen' ? ['loyal'] : [],
                  excludedGroupIds: group === 'left out' ? ['loyal'] : [],
                });

                const isFound = group === 'chosen' || positions.includes(2);
                // The do-not-send list belongs to the address, so it also blocks the stranger.
                const block = unsubscribes === 'never' ? undefined : 'unsubscribed';
                const herResult = block ?? (group === 'left out' ? 'excluded-group' : 'receives');
                const expected = [
                  ...(isFound ? [`${current} ${herResult}`] : []),
                  ...(isSelected ? [`stranger ${block ?? 'receives'}`] : []),
                ];
                const nameOf = ({ id, linkCode }: Customer) =>
                  linkCode === 'stranger' ? linkCode : id;
                const actual = [
                  ...recipients.map((customer) => `${nameOf(customer)} receives`),
                  ...skipped.map(({ customer, reason }) => `${nameOf(customer)} ${reason}`),
                ];
                const situation = `${history.join()} with ${positions.join()}`;
                expect(actual.sort(), situation).toEqual(expected.sort());
                expect(missing.customerIds, situation).toHaveLength(isFound ? 0 : 1);
              }
            }
          },
        );
      },
    );
  });

  it('EC-021: uses her last record when she moves between two steps of reading', async () => {
    const services = await setUp();
    const old = await add(services, 'old', []);
    const now = { ...old, id: 'new', email: 'new@example.com', groupIds: ['summer'] };
    vi.spyOn(services.customers, 'getMany').mockResolvedValue([old, now]);
    const linkCodes = [old.linkCode, old.linkCode];
    const choice = { customerIds: ['old', 'new'], linkCodes, excludedGroupIds: ['summer'] };
    expect(await work(services, choice)).toEqual({
      ...nothing,
      skipped: [{ customer: now, reason: 'excluded-group' }],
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
    // Another customer had the new address when she was selected, and was deleted later.
    const choice = { groupIds: ['loyal'], customerIds: ['new'], excludedGroupIds: ['empty'] };
    expect(await work(services, choice)).toEqual({
      recipients: [],
      skipped: [{ customer: now, reason: 'excluded-group' }],
      missing: { groupIds: [], customerIds: ['new'] },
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
