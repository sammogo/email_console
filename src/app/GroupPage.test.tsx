// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer, type ManyInGroupStatus } from '../modules/contacts/customers.ts';
import { GroupPage } from './GroupPage.tsx';

beforeEach(() => {
  window.history.replaceState(null, '', '/#/groups/loyal');
  // jsdom does not have these two functions of the browser.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(cleanup);

const setUp = async (members: number) => {
  const services = fakeServices();
  await services.groups.add({ id: 'loyal', name: 'Loyal customers' });
  await services.groups.add({ id: 'summer', name: 'Summer guests' });
  for (let number = 0; number < members; number++) {
    const typed = { email: `c${number}@example.com`, firstName: '', lastName: '' };
    const added = await addCustomer(services, typed);
    if (added.status !== 'added') throw new Error('The customer was not added.');
    await services.customers.setInGroup(added.customer, 'loyal', true);
  }
  services.customers.reads = 0;
  return services;
};
const open = async (members: number) => {
  const services = await setUp(members);
  render(<GroupPage services={services} id="loyal" />);
  await screen.findByRole('heading', { name: 'Loyal customers' });
  return services;
};
const headings = () => screen.getAllByRole('heading').map(({ textContent }) => textContent);
const rows = () => within(screen.getByRole('list', { name: 'Customers' })).getAllByRole('listitem');
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const confirm = (name: string) =>
  userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
const rename = async (name: string) => {
  const input = screen.getByLabelText('Group name');
  await userEvent.clear(input);
  await userEvent.type(input, `${name}{Enter}`);
};
const alert = () => screen.getByRole('alert').textContent;

describe('the customers of a group', () => {
  it('EC-011: reads 50 at a time, and shows each once', async () => {
    const services = await open(120);
    expect(screen.getByText('120 customers')).toBeTruthy();
    expect(rows()).toHaveLength(50);
    expect(services.customers.reads).toBe(50);
    await press('Show more');
    expect(rows()).toHaveLength(100);
    await press('Show more');
    expect(new Set(rows().map(({ textContent }) => textContent)).size).toBe(120);
    expect(rows()).toHaveLength(120);
    expect(services.customers.reads).toBe(120);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('explains an empty group', async () => {
    await open(0);
    expect(screen.getByText(/^This group has no customers/).textContent).toBe(
      'This group has no customers. To add some, select them in Customers.',
    );
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove from group' })).toBeNull();
  });

  it('explains that a group does not exist', async () => {
    render(<GroupPage services={fakeServices()} id="unknown" />);
    expect(await screen.findByText('This group does not exist.')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.getByRole('link', { name: 'Back to Groups' }).getAttribute('href')).toBe(
      '#/groups',
    );
  });

  it('names the free limit, which only counting reports reliably', async () => {
    const services = await setUp(1);
    vi.spyOn(services.customers, 'countInGroup').mockRejectedValueOnce(
      fakeError('resource-exhausted'),
    );
    services.groups.offline = true;
    render(<GroupPage services={services} id="loyal" />);
    expect((await screen.findByRole('alert')).textContent).toContain("Today's free limit");
    services.groups.offline = false;
    await press('Try again');
    expect(await screen.findByText('1 customer')).toBeTruthy();
  });
});

type Customers = ReturnType<typeof fakeServices>['customers'];

describe('EC-012: removing many customers', () => {
  const status = () => screen.getByRole('status').textContent;
  const tick = async (...indexes: number[]) => {
    const boxes = screen.getAllByRole('checkbox');
    for (const index of indexes) await userEvent.click(boxes[index]!);
  };

  it('AC-2: removes 2 of 3 customers, who all still exist', async () => {
    const { customers } = await open(3);
    const [, stays] = await customers.listInGroup('loyal', 50);
    await tick(0, 2);
    await press('Remove from group');
    expect(status()).toBe('2 customers were removed from Loyal customers.');
    expect(screen.getByText('1 customer')).toBeTruthy();
    expect(rows().map(({ textContent }) => textContent)).toEqual([stays!.email]);
    expect(await customers.listInGroup('loyal', 50)).toEqual([stays]);
    expect(await customers.count()).toBe(3);
  });

  it('removes the shown ones, then all others, and still shows the result', async () => {
    const { customers } = await open(120);
    await press('Select all shown');
    await press('Remove from group');
    expect(screen.getByText('70 customers')).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
    await press('Show more');
    expect(rows()).toHaveLength(50);

    customers.reads = 0;
    await press('Select all customers');
    expect(customers.reads).toBe(70);
    await press('Remove from group');
    expect(status()).toBe('70 customers were removed from Loyal customers.');
    expect(screen.getByText(/^This group has no customers/)).toBeTruthy();
    expect(await customers.countInGroup('loyal')).toBe(0);
    expect(await customers.count()).toBe(120);
  });

  it('counts correctly when others joined or left the group on another device', async () => {
    const services = await open(2);
    const { customers } = services;
    const [ana] = await customers.listInGroup('loyal', 50);
    const added = await addCustomer(services, {
      email: 'z@example.com',
      firstName: '',
      lastName: '',
    });
    if (added.status !== 'added') throw new Error('The customer was not added.');
    await customers.setInGroup(added.customer, 'loyal', true);
    await press('Select all customers');
    expect(screen.getByText('3 customers')).toBeTruthy();
    await customers.setInGroup(ana!, 'loyal', false);
    await press('Remove from group');
    expect(status()).toBe(
      '2 customers were removed from Loyal customers. 1 customer was not in it any more.',
    );
    expect(screen.getByText(/^This group has no customers/)).toBeTruthy();
  });

  it('EC-021: keeps a customer who is selected at her new address while her old one is saved', async () => {
    const { customers } = await open(1);
    const reply = Promise.withResolvers<ManyInGroupStatus[]>();
    const change = vi.spyOn(customers, 'setManyInGroup').mockReturnValueOnce(reply.promise);
    await tick(0);
    await press('Remove from group');
    const [before] = await customers.list(1);
    const moved = { id: 'new', email: 'new@example.com', firstName: '', lastName: '' };
    expect(await customers.edit(before!, moved)).toBe('saved');
    await press('Select all customers');
    reply.resolve(['missing']);
    expect(await screen.findByText(/^1 customer was skipped/)).toBeTruthy();
    expect(screen.getByText('1 customer selected')).toBeTruthy();
    await press('Remove from group');
    expect(change.mock.lastCall![0]).toMatchObject([{ id: 'new', linkCode: before!.linkCode }]);
    expect(await customers.countInGroup('loyal')).toBe(0);
    expect(screen.getByText('No customers selected')).toBeTruthy();
  });

  /** Keeps back every reply of this function until the returned one is called. */
  const holdReply = <K extends 'setManyInGroup' | 'listInGroup'>(customers: Customers, name: K) => {
    const held = Promise.withResolvers<void>();
    const real = customers[name].bind(customers) as (...given: unknown[]) => Promise<unknown>;
    const reply = async (...given: unknown[]) => {
      const result = await real(...given);
      await held.promise;
      return result;
    };
    vi.spyOn(customers, name).mockImplementationOnce(reply as never);
    return () =>
      act(async () => {
        held.resolve();
        // Lets everything that waited for the reply finish.
        await new Promise((resolve) => setTimeout(resolve));
      });
  };

  it('EC-021: waits until everyone is selected, before it removes them', async () => {
    const { customers } = await open(3);
    await tick(0);
    const finishReading = holdReply(customers, 'listInGroup');
    await press('Select all customers');
    const remove = screen.getByRole('button', { name: 'Remove from group' });
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    await press('Remove from group');
    expect(document.activeElement).toBe(remove);
    expect(screen.queryByRole('status')).toBeNull();
    expect(await customers.countInGroup('loyal')).toBe(3);
    await finishReading();
    expect(remove.getAttribute('aria-disabled')).toBe('false');
    await press('Remove from group');
    expect(await customers.countInGroup('loyal')).toBe(0);
  });

  it('EC-021: does not select removed customers again by a late answer', async () => {
    const { customers } = await open(3);
    await tick(0);
    const finishRemoving = holdReply(customers, 'setManyInGroup');
    await press('Remove from group');
    const finishReading = holdReply(customers, 'listInGroup');
    await press('Select all customers');
    await finishRemoving();
    expect(screen.getByText('No customers selected')).toBeTruthy();
    await finishReading();
    expect(screen.getByText('No customers selected')).toBeTruthy();
    expect(screen.getByText('2 customers')).toBeTruthy();
  });

  it.each(['Select all customers', 'Show more'])(
    'EC-021: subtracts removed customers once when "%s" already left them out',
    async (name) => {
      const { customers } = await open(60);
      await press('Select all customers');
      // Two who are shown stay.
      await tick(0, 1);
      const finishRemoving = holdReply(customers, 'setManyInGroup');
      await press('Remove from group');
      await press(name);
      await finishRemoving();
      expect(screen.getByText('2 customers')).toBeTruthy();
      expect(rows()).toHaveLength(2);
      expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    },
  );

  it('EC-021: does not show removed customers again by a late "Show more"', async () => {
    const { customers } = await open(120);
    await press('Select all customers');
    await tick(0);
    const finishReading = holdReply(customers, 'listInGroup');
    await press('Show more');
    await press('Remove from group');
    expect(rows()).toHaveLength(1);
    await finishReading();
    expect(rows()).toHaveLength(1);
    expect(screen.getByText('1 customer')).toBeTruthy();
  });

  it('uses the new name after a rename', async () => {
    await open(1);
    await rename('Regulars');
    await tick(0);
    await press('Remove from group');
    expect(screen.getByText('1 customer was removed from Regulars.')).toBeTruthy();
  });
});

describe('renaming', () => {
  it('EC-011 AC-3: shows the new name, and changes nothing at the customers', async () => {
    const services = await open(1);
    const before = await services.customers.list(50);
    await rename(' Regulars ');
    expect(screen.getByRole('status').textContent).toBe('The group is now called Regulars.');
    expect(headings()).toEqual(['Regulars', 'Rename or delete']);
    expect(screen.getByLabelText<HTMLInputElement>('Group name').value).toBe('Regulars');
    expect(await services.groups.get('loyal')).toEqual({ id: 'loyal', name: 'Regulars' });
    expect(await services.customers.list(50)).toEqual(before);
  });

  it('EC-011 AC-4: explains that a name is taken, and keeps the old one', async () => {
    await open(0);
    await rename('summer GUESTS');
    expect(alert()).toBe('There is already a group with this name.');
    expect(headings()).toEqual(['Loyal customers', 'Rename or delete']);
    await press('Delete group');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('explains that the group was deleted meanwhile', async () => {
    const services = await open(0);
    await services.groups.remove('loyal');
    await rename('Regulars');
    expect(alert()).toBe('Nothing was saved. This group was deleted on another device.');
  });

  it('explains a failure, and forgets it when something else is done', async () => {
    const services = await open(0);
    services.groups.offline = true;
    await rename('Regulars');
    expect(alert()).toContain('internet connection');
    await press('Delete group');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('deleting', () => {
  it('EC-011 AC-5: deletes after confirming, keeps the customers and returns to the list', async () => {
    const services = await open(2);
    await press('Delete group');
    expect(screen.getByRole('dialog', { name: 'Delete group?' }).textContent).toContain(
      'Loyal customers will be deleted. This cannot be undone. Its customers are not deleted.',
    );
    expect(await services.customers.countInGroup('loyal')).toBe(2);
    await confirm('Delete');
    expect(window.location.hash).toBe('#/groups');
    expect(await services.groups.get('loyal')).toBeUndefined();
    const customers = await services.customers.list(50);
    expect(customers.map(({ groupIds }) => groupIds)).toEqual([[], []]);
  });

  it('changes nothing when cancelled', async () => {
    const services = await open(2);
    await press('Delete group');
    await confirm('Cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(rows()).toHaveLength(2);
    expect(services.customers.reads).toBe(2);
    expect(await services.customers.countInGroup('loyal')).toBe(2);
  });

  it('EC-011 AC-6: shows what is left after stopping halfway, and can then finish', async () => {
    const services = await open(251);
    const { customers } = services;
    const realStep = customers.emptyGroup.bind(customers);
    vi.spyOn(customers, 'emptyGroup')
      .mockImplementationOnce(realStep)
      .mockRejectedValueOnce(fakeError('unavailable'));
    await press('Delete group');
    await confirm('Delete');
    expect(alert()).toContain('internet connection');
    await confirm('Cancel');
    expect(await screen.findByText('1 customer')).toBeTruthy();
    expect(window.location.hash).toBe('#/groups/loyal');

    await press('Delete group');
    await confirm('Delete');
    expect(window.location.hash).toBe('#/groups');
    expect(await customers.countInGroup('loyal')).toBe(0);
    expect(await services.groups.get('loyal')).toBeUndefined();
  });
});
