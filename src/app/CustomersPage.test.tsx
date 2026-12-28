// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer } from '../modules/contacts/customers.ts';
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
