// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import {
  addCustomer,
  type Customer,
  type ManyInGroupStatus,
} from '../modules/contacts/customers.ts';
import { CustomersPage } from './CustomersPage.tsx';

afterEach(cleanup);

type Fakes = ReturnType<typeof fakeServices>;

/** Customer 1 is the oldest, so the highest number comes first in the list. */
const withCustomers = async (count: number): Promise<Fakes> => {
  const services = fakeServices();
  for (let number = 1; number <= count; number++) {
    const typed = { email: `c${number}@example.com`, firstName: `C${number}`, lastName: '' };
    services.randomBytes = () => Uint8Array.of(number >> 8, number & 255);
    await addCustomer(services, typed);
    services.clock.advanceMinutes(1);
  }
  return services;
};
const open = (services: Fakes) => render(<CustomersPage services={services} />);
const list = () => screen.findByRole('list', { name: 'Customers' });
const rows = async () =>
  within(await list())
    .getAllByRole('listitem')
    .map(({ textContent }) => textContent);
const numbered = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, index) => {
    const number = from - index;
    return `C${number}c${number}@example.com`;
  });
const button = (name: string) => screen.getByRole('button', { name });
const type = async (label: string, text: string) => {
  await userEvent.click(await screen.findByLabelText(label));
  await userEvent.paste(text);
};
const add = async (email: string, firstName = '', lastName = '') => {
  if (firstName) await type('First name (optional)', firstName);
  if (lastName) await type('Last name (optional)', lastName);
  if (email) await type('Email address', email);
  await userEvent.click(await screen.findByRole('button', { name: 'Add customer' }));
};
const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;

describe('EC-004 AC-7: the list', () => {
  it('reads 50 of 1,400 customers, shows the total, and reads 50 more on request', async () => {
    const services = await withCustomers(1400);
    open(services);
    expect(await rows()).toEqual(numbered(1400, 1351));
    expect(screen.getByText('1,400 customers')).toBeTruthy();
    expect(services.customers.reads).toBe(50);

    await userEvent.click(button('Show more'));
    expect(await rows()).toEqual(numbered(1400, 1301));
    expect(services.customers.reads).toBe(100);
  });

  it('EC-006: links every customer to her own page', async () => {
    const services = await withCustomers(2);
    open(services);
    const links = within(await list()).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      `#/customers/${await services.sha256('c2@example.com')}`,
      `#/customers/${await services.sha256('c1@example.com')}`,
    ]);
  });

  it.each([
    [1, '1 customer'],
    [50, '50 customers'],
  ])('offers no more after all %i are shown', async (count, total) => {
    open(await withCustomers(count));
    expect(await rows()).toHaveLength(count);
    expect(screen.getByText(total)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('offers no more after the last page, even if customers were deleted meanwhile', async () => {
    const services = await withCustomers(51);
    vi.spyOn(services.customers, 'count').mockResolvedValue(60);
    open(services);
    await list();
    await userEvent.click(button('Show more'));
    expect(await rows()).toEqual(numbered(51, 1));
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('explains a failed "Show more" and keeps the list', async () => {
    const services = await withCustomers(51);
    open(services);
    await list();
    services.customers.offline = true;
    await userEvent.click(button('Show more'));
    expect(screen.getByRole('alert').textContent).toContain('Check your internet connection');
    expect(await rows()).toHaveLength(50);

    services.customers.offline = false;
    await userEvent.click(button('Show more'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await rows()).toHaveLength(51);
  });

  it('can try again when it could not be read', async () => {
    const services = await withCustomers(1);
    services.customers.offline = true;
    open(services);
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    services.customers.offline = false;
    await userEvent.click(button('Try again'));
    expect(await rows()).toEqual(numbered(1, 1));
  });

  it('names the free limit, which only counting reports reliably', async () => {
    const services = fakeServices();
    vi.spyOn(services.customers, 'count').mockRejectedValue(fakeError('resource-exhausted'));
    vi.spyOn(services.customers, 'list').mockRejectedValue(fakeError('unavailable'));
    open(services);
    expect((await screen.findByRole('alert')).textContent).toContain("Today's free limit");
  });
});

describe('searching', () => {
  const LABEL = 'Search by first name, last name or email';
  const setUp = async () => {
    const services = fakeServices();
    await addCustomer(services, { email: 'ana@example.com', firstName: 'Ana', lastName: 'Lopez' });
    await addCustomer(services, { email: 'mia@example.com', firstName: 'Mia', lastName: 'Stone' });
    open(services);
    await list();
    return services;
  };
  const search = async (text: string) => {
    await userEvent.clear(screen.getByLabelText(LABEL));
    await userEvent.type(screen.getByLabelText(LABEL), `${text}{Enter}`);
  };
  const status = () => screen.getByRole('status').textContent;

  it.each(['lop', 'ANA', 'ana@'])('EC-007 AC-1: lists only Ana for "%s"', async (text) => {
    await setUp();
    await search(text);
    expect(await rows()).toEqual(['Ana Lopezana@example.com']);
    expect(status()).toBe('1 customer found');
    expect(screen.queryByText('2 customers')).toBeNull();
  });

  it('says when nobody was found, and goes back to the list', async () => {
    const services = await setUp();
    const { reads } = services.customers;
    await search('nobody');
    expect(status()).toBe('No customers found');
    expect(screen.queryByRole('list')).toBeNull();

    await userEvent.click(button('Clear search'));
    expect(await rows()).toHaveLength(2);
    expect(screen.getByText('2 customers')).toBeTruthy();
    expect(value(LABEL)).toBe('');
    expect(document.activeElement).toBe(screen.getByLabelText(LABEL));
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    expect(services.customers.reads).toBe(reads);
  });

  it('shows the normal list for only spaces', async () => {
    await setUp();
    await search('ana');
    await search('   ');
    expect(await rows()).toHaveLength(2);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('EC-007 AC-2: says when there can be more matches than it read', async () => {
    const services = await withCustomers(60);
    open(services);
    await list();
    const { reads } = services.customers;
    await search('c');
    expect(status()).toMatch(
      /^The first \d+ matches are shown\. Type more letters to find the others\.$/,
    );
    expect(services.customers.reads - reads).toBe(100);
    await search('c1');
    expect(status()).toBe('11 customers found');
  });

  it('explains a failure, keeps the last result, and forgets it when cleared', async () => {
    const services = await setUp();
    await search('ana');
    services.customers.offline = true;
    await search('mia');
    expect(screen.getByRole('alert').textContent).toContain('internet connection');
    expect(await rows()).toEqual(['Ana Lopezana@example.com']);
    await userEvent.click(button('Clear search'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await rows()).toHaveLength(2);
  });

  it('ends when a customer is added, so that the list shows her', async () => {
    await setUp();
    await search('zoe');
    await add('zoe@example.com', 'Zoe');
    expect(status()).toBe('Zoe was added.');
    expect(value(LABEL)).toBe('');
    expect((await rows())[0]).toBe('Zoezoe@example.com');
  });
});

describe('EC-012: selecting customers', () => {
  const LOYAL = { id: 'loyal', name: 'Loyal customers' };
  const SUMMER = { id: 'summer', name: 'Summer guests' };
  const setUp = async (count: number) => {
    const services = await withCustomers(count);
    await services.groups.add(SUMMER);
    await services.groups.add(LOYAL);
    open(services);
    await list();
    return services;
  };
  const box = (number: number) =>
    screen.getByRole<HTMLInputElement>('checkbox', {
      name: `Select C${number} c${number}@example.com`,
    });
  const tick = async (...numbers: number[]) => {
    for (const number of numbers) await userEvent.click(box(number));
  };
  const search = (text: string) => userEvent.type(screen.getByRole('searchbox'), `${text}{Enter}`);
  const selected = () =>
    within(screen.getByRole('region', { name: 'Selected customers' })).getByText(/selected$/)
      .textContent;
  const choose = (name: string) => userEvent.selectOptions(screen.getByLabelText('Group'), name);
  const press = (name: string) => userEvent.click(button(name));
  const status = () => screen.getByRole('status').textContent;
  const alerts = () => screen.queryAllByRole('alert').map(({ textContent }) => textContent);
  const isDisabled = (name: string) => button(name).getAttribute('aria-disabled') === 'true';

  it('AC-1: adds 3 of 5 customers to the chosen group, and then selects nobody', async () => {
    const { customers } = await setUp(5);
    await tick(5, 3, 1);
    expect(selected()).toBe('3 customers selected');
    await choose(LOYAL.name);
    await press('Add to group');
    expect(status()).toBe('3 customers were added to Loyal customers.');
    expect(alerts()).toEqual([]);
    expect(selected()).toBe('No customers selected');
    expect(box(3).checked).toBe(false);
    const members = await customers.listInGroup('loyal', 50);
    expect(members.map(({ firstName }) => firstName).sort()).toEqual(['C1', 'C3', 'C5']);
    expect(await customers.countInGroup('summer')).toBe(0);
  });

  it('AC-3: keeps the selection while searching, clearing and showing more', async () => {
    await setUp(60);
    await tick(60, 59);
    await search('c12');
    expect(selected()).toBe('2 customers selected');
    await tick(12);
    expect(selected()).toBe('3 customers selected');
    await press('Clear search');
    expect([box(60).checked, box(59).checked, box(58).checked]).toEqual([true, true, false]);
    await press('Show more');
    expect(box(12).checked).toBe(true);
    expect(selected()).toBe('3 customers selected');
    await tick(12);
    expect(selected()).toBe('2 customers selected');
    await add('ana@example.com');
    expect(selected()).toBe('2 customers selected');
  });

  it('selects only the customers shown, and everyone as a separate choice', async () => {
    const services = await setUp(60);
    await press('Select all shown');
    expect(selected()).toBe('50 customers selected');
    await press('Clear selection');
    expect(selected()).toBe('No customers selected');
    expect(box(60).checked).toBe(false);

    await search('c1');
    await press('Select all shown');
    expect(selected()).toBe('11 customers selected');

    services.customers.reads = 0;
    await press('Select all customers');
    expect(selected()).toBe('60 customers selected');
    expect(services.customers.reads).toBe(60);
  });

  it('explains when not everyone could be read, and keeps the selection', async () => {
    const services = await setUp(2);
    await tick(1);
    services.customers.offline = true;
    await press('Select all customers');
    expect(alerts()[0]).toContain('internet connection');
    expect(selected()).toBe('1 customer selected');
  });

  it('EC-021: waits until everyone is selected, before it adds them to a group', async () => {
    const { customers } = await setUp(3);
    await tick(1);
    await choose(LOYAL.name);
    const everyone = await customers.list(50);
    const reading = Promise.withResolvers<Customer[]>();
    vi.spyOn(customers, 'list').mockReturnValueOnce(reading.promise);
    await press('Select all customers');
    expect(isDisabled('Add to group')).toBe(true);
    await press('Add to group');
    expect(document.activeElement).toBe(button('Add to group'));
    expect(await customers.countInGroup('loyal')).toBe(0);
    reading.resolve(everyone);
    expect(await screen.findByText('3 customers selected')).toBeTruthy();
    await press('Add to group');
    expect(await customers.countInGroup('loyal')).toBe(3);
  });

  it('works with the keyboard', async () => {
    const { customers } = await setUp(1);
    box(1).focus();
    await userEvent.keyboard(' ');
    expect(selected()).toBe('1 customer selected');
    await choose(LOYAL.name);
    button('Add to group').focus();
    await userEvent.keyboard('{Enter}');
    expect(await customers.countInGroup('loyal')).toBe(1);
    expect(document.activeElement).toBe(button('Add to group'));
  });

  it('disables the button until a customer and a group are chosen', async () => {
    const services = await setUp(1);
    const change = vi.spyOn(services.customers, 'setManyInGroup');
    expect(isDisabled('Clear selection')).toBe(true);
    await choose(LOYAL.name);
    expect(isDisabled('Add to group')).toBe(true);
    await press('Add to group');
    await tick(1);
    expect(isDisabled('Add to group')).toBe(false);
    expect(isDisabled('Clear selection')).toBe(false);
    await choose('Choose a group');
    expect(isDisabled('Add to group')).toBe(true);
    await press('Add to group');
    expect(change).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('lists the groups by name, or leads to them when there are none', async () => {
    await setUp(1);
    const options = within(screen.getByLabelText('Group')).getAllByRole('option');
    expect(options.map(({ textContent }) => textContent)).toEqual([
      'Choose a group',
      LOYAL.name,
      SUMMER.name,
    ]);
    cleanup();
    open(await withCustomers(1));
    const link = await screen.findByRole('link', { name: 'Create a group' });
    expect(link.getAttribute('href')).toBe('#/groups');
    expect(screen.queryByRole('button', { name: 'Add to group' })).toBeNull();
  });

  it('AC-4: says who was already in the group', async () => {
    await setUp(3);
    await choose(LOYAL.name);
    await tick(1);
    await press('Add to group');
    expect(status()).toBe('1 customer was added to Loyal customers.');
    await press('Select all shown');
    await press('Add to group');
    expect(status()).toBe(
      '2 customers were added to Loyal customers. 1 customer was already in it.',
    );
  });

  it('AC-6: says how many were changed, and keeps only the rest selected', async () => {
    const { customers } = await setUp(300);
    const realStep = customers.setManyInGroup.bind(customers);
    vi.spyOn(customers, 'setManyInGroup')
      .mockImplementationOnce(realStep)
      .mockRejectedValueOnce(fakeError('unavailable'));
    await press('Select all customers');
    await choose(LOYAL.name);
    await press('Add to group');
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toContain('internet connection');
    expect(status()).toBe(
      '249 customers were added to Loyal customers. Still selected: 51 customers. Press “Add to group” to continue.',
    );
    expect(selected()).toBe('51 customers selected');

    await press('Add to group');
    expect(status()).toBe('51 customers were added to Loyal customers.');
    expect(alerts()).toEqual([]);
    expect(await customers.countInGroup('loyal')).toBe(300);
  });

  it('does not ask for a reload after an unknown failure, which would end the selection', async () => {
    const { customers } = await setUp(1);
    vi.spyOn(customers, 'setManyInGroup').mockRejectedValue(new Error('Details.'));
    await tick(1);
    await choose(LOYAL.name);
    await press('Add to group');
    expect(alerts()).toEqual(['Something went wrong. Please try again.']);
    expect(selected()).toBe('1 customer selected');
  });

  it('shows that it is saving, and ignores a second press', async () => {
    const { customers } = await setUp(2);
    const reply = Promise.withResolvers<ManyInGroupStatus[]>();
    const change = vi.spyOn(customers, 'setManyInGroup').mockReturnValue(reply.promise);
    await tick(1);
    await choose(LOYAL.name);
    await press('Add to group');
    expect(status()).toBe('Saving… Keep this page open.');
    expect(isDisabled('Add to group')).toBe(true);
    await press('Add to group');
    // Selected while saving, so she is not a part of it.
    await tick(2);
    reply.resolve(['changed']);
    expect(await screen.findByText('1 customer was added to Loyal customers.')).toBeTruthy();
    expect(selected()).toBe('1 customer selected');
    expect(box(2).checked).toBe(true);
    expect(change).toHaveBeenCalledOnce();
  });

  it('EC-021: keeps a customer who is ticked at her new address while her old one is saved', async () => {
    const { customers } = await setUp(1);
    const reply = Promise.withResolvers<ManyInGroupStatus[]>();
    vi.spyOn(customers, 'setManyInGroup').mockReturnValue(reply.promise);
    await tick(1);
    await choose(LOYAL.name);
    await press('Add to group');
    const [before] = await customers.list(1);
    const after = { id: 'new', email: 'new@example.com', firstName: 'C1', lastName: '' };
    expect(await customers.edit(before!, after)).toBe('saved');
    await type('Search by first name, last name or email', 'new');
    await press('Search');
    const moved = await screen.findByRole<HTMLInputElement>('checkbox', {
      name: 'Select C1 new@example.com',
    });
    await userEvent.click(moved);
    expect(selected()).toBe('1 customer selected');
    reply.resolve(['missing']);
    expect(await screen.findByText(/^1 customer was skipped/)).toBeTruthy();
    expect(moved.checked).toBe(true);
    expect(selected()).toBe('1 customer selected');
  });

  it('EC-021: keeps the new owner of an address who is ticked while the earlier one is saved', async () => {
    const { customers } = await setUp(1);
    const reply = Promise.withResolvers<ManyInGroupStatus[]>();
    const change = vi.spyOn(customers, 'setManyInGroup').mockReturnValueOnce(reply.promise);
    await tick(1);
    await choose(LOYAL.name);
    await press('Add to group');
    const [before] = await customers.list(1);
    const moved = { id: 'new', email: 'new@example.com', firstName: 'C1', lastName: '' };
    expect(await customers.edit(before!, moved)).toBe('saved');
    const zoe = { ...before!, firstName: 'Zoe', linkCode: 'zoe' };
    expect(await customers.add(zoe)).toBe(true);
    await search('zoe');
    const zoeBox = await screen.findByRole<HTMLInputElement>('checkbox', {
      name: 'Select Zoe c1@example.com',
    });
    expect(zoeBox.checked).toBe(false);
    await userEvent.click(zoeBox);
    expect(selected()).toBe('2 customers selected');
    reply.resolve(['missing']);
    expect(await screen.findByText(/^1 customer was skipped/)).toBeTruthy();
    expect(zoeBox.checked).toBe(true);
    expect(selected()).toBe('1 customer selected');
    await press('Add to group');
    expect(change).toHaveBeenLastCalledWith([zoe], 'loyal', true);
    expect((await customers.listInGroup('loyal', 50)).map(({ id }) => id)).toEqual([zoe.id]);
    expect(selected()).toBe('No customers selected');
  });

  it('keeps everyone selected when the group was deleted on another device', async () => {
    const { groups } = await setUp(2);
    await tick(1, 2);
    await choose(LOYAL.name);
    await groups.remove('loyal');
    await press('Add to group');
    expect(alerts()).toEqual([
      'The group Loyal customers was deleted on another device, so nobody is in it. The customers are still selected.',
    ]);
    await choose(SUMMER.name);
    await press('Add to group');
    expect(alerts()).toEqual([]);
    expect(status()).toBe('2 customers were added to Summer guests.');
  });

  it.each([
    [1, '1 customer was skipped', 'c1@example.com'],
    [5, '5 customers were skipped', [1, 2, 3, 4, 5].map((n) => `c${n}@example.com`).join(', ')],
    [
      7,
      '7 customers were skipped',
      `${[1, 2, 3, 4, 5].map((n) => `c${n}@example.com`).join(', ')} and 2 more`,
    ],
  ])('saves the others and names who is gone (%i)', async (count, skipped, names) => {
    const { customers } = await setUp(8);
    const gone = Array.from({ length: count }, (_, index) => index + 1);
    await tick(...gone, 8);
    await choose(LOYAL.name);
    for (const customer of await customers.list(50)) {
      if (gone.includes(Number(customer.firstName.slice(1)))) await customers.remove(customer);
    }
    await press('Add to group');
    expect(status()).toBe('1 customer was added to Loyal customers.');
    expect(alerts()).toEqual([
      `${skipped}, because they were deleted or got another email address on another device: ${names}. Reload the page to see the current list.`,
    ]);
    expect(selected()).toBe('No customers selected');
  });

  it('forgets the selection when the page is left', async () => {
    const services = await setUp(1);
    await tick(1);
    cleanup();
    open(services);
    await list();
    expect(selected()).toBe('No customers selected');
  });
});

describe('adding a customer', () => {
  it('explains an empty list, and replaces it with the first customer', async () => {
    const services = fakeServices();
    open(services);
    expect((await screen.findByText(/^There are no customers yet/)).textContent).toBe(
      'There are no customers yet. Add the first one with the form above, or check a file with customers.',
    );
    const importLink = () => screen.getByRole('link', { name: /check a file with customers/i });
    expect(importLink().getAttribute('href')).toBe('#/customers/import');
    expect(screen.queryByRole('list')).toBeNull();

    await add(' Ana@Example.COM ', 'Ana', 'Lopez');
    expect(importLink().getAttribute('href')).toBe('#/customers/import');
    expect((await screen.findByRole('status')).textContent).toBe('Ana Lopez was added.');
    expect(await rows()).toEqual(['Ana Lopezana@example.com']);
    expect(screen.getByText('1 customer')).toBeTruthy();
    expect(screen.queryByText(/^There are no customers yet/)).toBeNull();
    expect(['First name (optional)', 'Last name (optional)', 'Email address'].map(value)).toEqual([
      '',
      '',
      '',
    ]);
  });

  it('puts her first in the list without reading it again', async () => {
    const services = await withCustomers(60);
    open(services);
    await list();
    await add('ana@example.com');
    expect((await screen.findByRole('status')).textContent).toBe('ana@example.com was added.');
    expect(await rows()).toEqual(['ana@example.com', ...numbered(60, 11)]);
    expect(screen.getByText('61 customers')).toBeTruthy();
    expect(services.customers.reads).toBe(50);

    await userEvent.click(button('Show more'));
    expect(await rows()).toEqual(['ana@example.com', ...numbered(60, 1)]);
  });

  it('shows her once, even if the clock of this device is behind', async () => {
    const services = await withCustomers(51);
    open(services);
    await list();
    services.clock.advanceMinutes(-600);
    await add('ana@example.com');
    await screen.findByRole('status');
    await userEvent.click(button('Show more'));
    expect(await rows()).toEqual(['ana@example.com', ...numbered(51, 1)]);
  });

  it('shows accents, apostrophes and HTML characters as typed', async () => {
    open(fakeServices());
    await add('zoe@example.com', 'Zoë <b>x</b>', "O'Neil & Söhne");
    expect(await rows()).toEqual(["Zoë <b>x</b> O'Neil & Söhnezoe@example.com"]);
  });

  it('EC-004 AC-6: links to the customer who already has the address', async () => {
    const services = fakeServices();
    await addCustomer(services, { email: 'ana@example.com', firstName: 'Ana', lastName: '' });
    open(services);
    await list();
    await add('ANA@example.com', 'Other');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'A customer with this email address already exists. Show this customer',
    );
    expect(within(alert).getByRole('link').getAttribute('href')).toBe(
      `#/customers/${await services.sha256('ana@example.com')}`,
    );
    expect(await rows()).toEqual(['Anaana@example.com']);
    expect(value('Email address')).toBe('ANA@example.com');
  });

  it('EC-004 AC-2: explains an invalid address, and forgets it at the next try', async () => {
    open(fakeServices());
    await add('ana@example', 'Ana');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Please check the email address. It should look like ana@example.com.',
    );
    expect(value('First name (optional)')).toBe('Ana');
    await add('.com');
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('explains a name that is too long', async () => {
    open(fakeServices());
    await add('ana@example.com', 'a'.repeat(101));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'A name can have up to 100 characters.',
    );
  });

  it('keeps what was typed when saving fails', async () => {
    const services = fakeServices();
    open(services);
    await screen.findByText(/^There are no customers yet/);
    services.customers.offline = true;
    await add('ana@example.com');
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    expect(value('Email address')).toBe('ana@example.com');
  });
});
