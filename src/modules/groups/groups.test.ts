import { describe, expect, it, vi } from 'vitest';
import { fakeError } from '../../adapters/fakes/fake-error.ts';
import { FakeGroups } from '../../adapters/fakes/fake-groups.ts';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import { addCustomer, editCustomer } from '../contacts/customers.ts';
import {
  changeGroup,
  createGroup,
  deleteGroup,
  groupsWithSizes,
  renameGroup,
  sortByName,
} from './groups.ts';

type Fakes = ReturnType<typeof fakeServices>;

const create = async (services: Fakes, name: string) => {
  const created = await createGroup(services, name);
  if (created.status !== 'saved') throw new Error(`The group was not created: ${created.status}`);
  return created.group;
};
const addTo = async (services: Fakes, groupIds: string[], email = 'ana@example.com') => {
  const added = await addCustomer(services, { email, firstName: '', lastName: '' });
  if (added.status !== 'added') throw new Error(`The customer was not added: ${added.status}`);
  for (const id of groupIds) await services.customers.setInGroup(added.customer, id, true);
  return added.customer;
};
const setUp = async () => {
  const services = fakeServices();
  const loyal = await create(services, 'Loyal customers');
  const summer = await create(services, 'Summer guests');
  return { services, loyal, summer };
};

describe('names', () => {
  it('EC-011 AC-1: creates a group with a random ID and no customers', async () => {
    const services = fakeServices();
    const group = { id: '01'.repeat(16), name: 'Loyal customers' };
    expect(await createGroup(services, 'Loyal customers')).toEqual({ status: 'saved', group });
    expect(await groupsWithSizes(services)).toEqual([{ ...group, size: 0 }]);
  });

  it.each([' loyal CUSTOMERS ', 'Loyal customers', 'Loyal   customers'])(
    'EC-011 AC-4: refuses to create or rename another group to "%s"',
    async (name) => {
      const { services, loyal, summer } = await setUp();
      expect(await createGroup(services, name)).toEqual({ status: 'taken' });
      expect(await renameGroup(services, summer.id, name)).toEqual({ status: 'taken' });
      expect(await services.groups.list()).toEqual([loyal, summer]);
    },
  );

  it('EC-011 AC-4: refuses a name that differs only in how its accent is stored', async () => {
    const services = fakeServices();
    const joined = await create(services, 'Caf\u00e9');
    const other = await create(services, 'Other');
    expect(await createGroup(services, 'Cafe\u0301')).toEqual({ status: 'taken' });
    expect(await renameGroup(services, other.id, 'CAFE\u0301')).toEqual({ status: 'taken' });
    const renamed = await renameGroup(services, joined.id, 'Cafe\u0301');
    expect(renamed).toEqual({ status: 'saved', group: joined });
  });

  it('EC-011 AC-4: can change the capitals in the name of the same group', async () => {
    const { services, loyal, summer } = await setUp();
    const group = { id: loyal.id, name: 'loyal CUSTOMERS' };
    expect(await renameGroup(services, loyal.id, ' loyal  CUSTOMERS ')).toEqual({
      status: 'saved',
      group,
    });
    expect(await services.groups.list()).toEqual([group, summer]);
  });

  it('EC-011 AC-4: a name is free again after a rename or a delete', async () => {
    const { services, loyal, summer } = await setUp();
    await renameGroup(services, loyal.id, 'Regulars');
    expect((await renameGroup(services, summer.id, 'Loyal customers')).status).toBe('saved');
    await deleteGroup(services, summer.id);
    expect((await createGroup(services, 'Loyal customers')).status).toBe('saved');
  });

  it.each([
    ['', 'empty-name'],
    ['   ', 'empty-name'],
    ['a'.repeat(61), 'name-too-long'],
  ])('saves nothing for the name "%s"', async (name, status) => {
    const { services, loyal, summer } = await setUp();
    expect(await createGroup(services, name)).toEqual({ status });
    expect(await renameGroup(services, loyal.id, name)).toEqual({ status });
    expect(await services.groups.list()).toEqual([loyal, summer]);
  });

  it('accepts 60 characters, without counting the spaces around them', async () => {
    const result = await createGroup(fakeServices(), ` ${'a'.repeat(60)} `);
    expect(result).toMatchObject({ status: 'saved', group: { name: 'a'.repeat(60) } });
  });

  it('does not bring back a group that was deleted meanwhile', async () => {
    const { services, loyal, summer } = await setUp();
    await deleteGroup(services, loyal.id);
    expect(await renameGroup(services, loyal.id, 'Regulars')).toEqual({ status: 'missing' });
    expect(await services.groups.list()).toEqual([summer]);
  });

  it('sorts names without looking at capitals, and leaves the given list alone', () => {
    const groups = ['b', 'C', 'a'].map((name) => ({ id: name, name }));
    expect(sortByName(groups).map(({ name }) => name)).toEqual(['a', 'b', 'C']);
    expect(groups.map(({ name }) => name)).toEqual(['b', 'C', 'a']);
  });
});

describe('customers in groups', () => {
  it('EC-011 AC-2: counts her in each of her groups without reading her', async () => {
    const { services, loyal, summer } = await setUp();
    await addTo(services, [loyal.id, summer.id]);
    await addTo(services, [summer.id], 'mia@example.com');
    const { reads } = services.customers;
    expect(await groupsWithSizes(services)).toEqual([
      { ...loyal, size: 1 },
      { ...summer, size: 2 },
    ]);
    expect(services.customers.reads).toBe(reads);
  });

  it('is in a group once, and leaves only the group she is taken out of', async () => {
    const { services, loyal, summer } = await setUp();
    const ana = await addTo(services, [loyal.id, summer.id, loyal.id]);
    expect(await services.customers.countInGroup(loyal.id)).toBe(1);
    expect(await services.customers.setInGroup(ana, loyal.id, false)).toBe('saved');
    expect((await services.customers.get(ana.id))?.groupIds).toEqual([summer.id]);
  });

  it('is refused for a deleted group, and for a customer with another address by now', async () => {
    const { services, loyal, summer } = await setUp();
    const ana = await addTo(services, [loyal.id]);
    await services.groups.remove(summer.id);
    expect(await services.customers.setInGroup(ana, summer.id, true)).toBe('group-missing');
    // Leaving a deleted group is harmless.
    expect(await services.customers.setInGroup(ana, summer.id, false)).toBe('saved');
    await editCustomer(services, ana, { ...ana, email: 'new@example.com' });
    expect(await services.customers.setInGroup(ana, loyal.id, false)).toBe('changed-elsewhere');
    expect(await services.customers.countInGroup(loyal.id)).toBe(1);
  });

  it('EC-011: keeps her groups when her name or address changes', async () => {
    const { services, loyal } = await setUp();
    const ana = await addTo(services, [loyal.id]);
    await editCustomer(services, ana, { ...ana, firstName: 'Ana' });
    await editCustomer(services, ana, { ...ana, email: 'new@example.com' });
    expect(await services.customers.listInGroup(loyal.id, 50)).toEqual([
      {
        ...ana,
        id: await services.sha256('new@example.com'),
        email: 'new@example.com',
        groupIds: [loyal.id],
      },
    ]);
  });
});

describe('EC-012: changing many customers at once', () => {
  const withCustomers = async (count: number) => {
    const all = await setUp();
    const selected = [];
    for (let number = 0; number < count; number++) {
      selected.push(await addTo(all.services, [], `c${number}@example.com`));
    }
    return { ...all, selected };
  };
  const nothing = { changed: [], unchanged: [], missing: [], rest: [] };

  it('AC-4: writes only the customer who is not in the group yet', async () => {
    const { services, loyal, summer, selected } = await withCustomers(3);
    const [ana, mia, zoe] = selected;
    for (const one of [ana!, mia!]) await services.customers.setInGroup(one, loyal.id, true);
    await services.customers.setInGroup(zoe!, summer.id, true);
    expect(await changeGroup(services, selected, loyal.id, true)).toEqual({
      ...nothing,
      changed: [zoe],
      unchanged: [ana, mia],
    });
    expect(services.customers.writes).toBe(1);
    const groupsOf = async (id: string) => (await services.customers.get(id))?.groupIds;
    expect(await groupsOf(ana!.id)).toEqual([loyal.id]);
    expect(await groupsOf(mia!.id)).toEqual([loyal.id]);
    expect(await groupsOf(zoe!.id)).toEqual([summer.id, loyal.id]);
  });

  it('AC-2: takes customers out of one group, and keeps them and their other groups', async () => {
    const { services, loyal, summer, selected } = await withCustomers(3);
    await changeGroup(services, selected, loyal.id, true);
    await changeGroup(services, selected, summer.id, true);
    const two = selected.slice(0, 2);
    const remove = () => changeGroup(services, two, loyal.id, false);
    expect(await remove()).toEqual({ ...nothing, changed: two });
    expect(await remove()).toEqual({ ...nothing, unchanged: two });
    expect(await groupsWithSizes(services)).toEqual([
      { ...loyal, size: 1 },
      { ...summer, size: 3 },
    ]);
    expect(await services.customers.count()).toBe(3);
  });

  it('AC-5: saves 1,200 customers in steps of at most 500 writes', async () => {
    const { services, loyal, selected } = await withCustomers(1200);
    const step = vi.spyOn(services.customers, 'setManyInGroup');
    const { changed } = await changeGroup(services, selected, loyal.id, true);
    expect(changed).toEqual(selected);
    expect(await services.customers.countInGroup(loyal.id)).toBe(1200);
    // Each customer can count as two writes, and the group is checked too: 2 * 249 + 1 = 499.
    const sizes = step.mock.calls.map(([customers]) => customers.length);
    expect(sizes).toEqual([249, 249, 249, 249, 204]);
  });

  it('AC-6: returns who was changed and who is left when the second step fails', async () => {
    const { services, loyal, selected } = await withCustomers(600);
    const { customers } = services;
    const error = fakeError('unavailable');
    const realStep = customers.setManyInGroup.bind(customers);
    vi.spyOn(customers, 'setManyInGroup')
      .mockImplementationOnce(realStep)
      .mockRejectedValueOnce(error);
    const report = await changeGroup(services, selected, loyal.id, true);
    expect(report).toEqual({
      ...nothing,
      changed: selected.slice(0, 249),
      rest: selected.slice(249),
      problem: { error },
    });
    expect(await customers.countInGroup(loyal.id)).toBe(249);

    const second = await changeGroup(services, report.rest, loyal.id, true);
    expect(second).toEqual({ ...nothing, changed: selected.slice(249) });
    expect(await customers.countInGroup(loyal.id)).toBe(600);
  });

  it('saves the others when a customer was deleted or got another address', async () => {
    const { services, loyal, selected } = await withCustomers(3);
    const [ana, mia, zoe] = selected;
    await services.customers.remove(ana!);
    await editCustomer(services, mia!, { ...mia!, email: 'new@example.com' });
    expect(await changeGroup(services, selected, loyal.id, true)).toEqual({
      ...nothing,
      changed: [zoe],
      missing: [ana, mia],
    });
    expect(await services.customers.countInGroup(loyal.id)).toBe(1);
  });

  it.each([true, false])('returns everyone when the group is gone (add: %s)', async (isMember) => {
    const { services, loyal, selected } = await withCustomers(300);
    const { customers } = services;
    const realStep = customers.setManyInGroup.bind(customers);
    // The group is deleted on another device between the two steps.
    vi.spyOn(customers, 'setManyInGroup').mockImplementationOnce(async (...values) => {
      const results = await realStep(...values);
      await deleteGroup(services, loyal.id);
      return results;
    });
    expect(await changeGroup(services, selected, loyal.id, isMember)).toEqual({
      ...nothing,
      rest: selected,
      problem: 'group-missing',
    });
  });
});

describe('deleting', () => {
  const withMembers = async (count: number) => {
    const all = await setUp();
    for (let number = 0; number < count; number++) {
      await addTo(all.services, [all.loyal.id, all.summer.id], `c${number}@example.com`);
    }
    return all;
  };

  it('EC-011 AC-5: keeps the customers and their other groups', async () => {
    const { services, loyal, summer } = await withMembers(2);
    await deleteGroup(services, loyal.id);
    expect(await groupsWithSizes(services)).toEqual([{ ...summer, size: 2 }]);
    const customers = await services.customers.list(50);
    expect(customers.map(({ groupIds }) => groupIds)).toEqual([[summer.id], [summer.id]]);
  });

  it('EC-011 AC-6: finishes when it is repeated after stopping halfway', async () => {
    const { services, loyal, summer } = await withMembers(501);
    const { customers } = services;
    const realStep = customers.emptyGroup.bind(customers);
    const empty = vi
      .spyOn(customers, 'emptyGroup')
      .mockImplementationOnce(realStep)
      .mockRejectedValueOnce(fakeError('unavailable'));

    await expect(deleteGroup(services, loyal.id)).rejects.toMatchObject({ code: 'unavailable' });
    // The group is still there to delete again.
    expect(await groupsWithSizes(services)).toEqual([
      { ...loyal, size: 251 },
      { ...summer, size: 501 },
    ]);

    await deleteGroup(services, loyal.id);
    expect(await customers.countInGroup(loyal.id)).toBe(0);
    expect(await groupsWithSizes(services)).toEqual([{ ...summer, size: 501 }]);
    expect(await customers.count()).toBe(501);
    expect(empty.mock.calls.every(([, limit]) => limit === 250)).toBe(true);
  });

  it('EC-011 AC-6: finishes when only the group itself was left', async () => {
    const { services, loyal, summer } = await withMembers(1);
    vi.spyOn(services.groups, 'remove').mockRejectedValueOnce(fakeError('unavailable'));
    await expect(deleteGroup(services, loyal.id)).rejects.toMatchObject({ code: 'unavailable' });
    await deleteGroup(services, loyal.id);
    expect(await groupsWithSizes(services)).toEqual([{ ...summer, size: 1 }]);
  });

  it('does nothing when the group is already gone', async () => {
    const { services, loyal, summer } = await withMembers(1);
    await deleteGroup(services, loyal.id);
    await deleteGroup(services, loyal.id);
    expect(await groupsWithSizes(services)).toEqual([{ ...summer, size: 1 }]);
  });
});

it('the fake stores refuse everything without a connection', async () => {
  const offline = { code: 'unavailable' };
  const groups = new FakeGroups();
  groups.offline = true;
  const services = { ...fakeServices(), groups };
  await expect(groups.list()).rejects.toMatchObject(offline);
  await expect(groups.get('one')).rejects.toMatchObject(offline);
  await expect(groups.remove('one')).rejects.toMatchObject(offline);
  await expect(createGroup(services, 'Loyal')).rejects.toMatchObject(offline);
  await expect(renameGroup(services, 'one', 'Loyal')).rejects.toMatchObject(offline);

  const { customers } = services;
  customers.offline = true;
  const ana = { id: 'one', linkCode: 'code' };
  await expect(customers.countInGroup('one')).rejects.toMatchObject(offline);
  await expect(customers.listInGroup('one', 50)).rejects.toMatchObject(offline);
  await expect(customers.setInGroup(ana, 'one', true)).rejects.toMatchObject(offline);
  await expect(customers.emptyGroup('one', 50)).rejects.toMatchObject(offline);
  await expect(customers.setManyInGroup([ana], 'one', true)).rejects.toMatchObject(offline);
});
