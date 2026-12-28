// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer } from '../modules/contacts/customers.ts';
import { createGroup } from '../modules/groups/groups.ts';
import { GroupsPage } from './GroupsPage.tsx';

afterEach(cleanup);

const open = (services = fakeServices()) => {
  render(<GroupsPage services={services} />);
  return services;
};
const input = () => screen.findByLabelText<HTMLInputElement>('Group name');
const create = async (name: string) => {
  await userEvent.type(await input(), `${name}{Enter}`);
};
const rows = async () =>
  within(await screen.findByRole('list', { name: 'Groups' }))
    .getAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')]);
const alert = async () => (await screen.findByRole('alert')).textContent;

it('EC-011 AC-1: explains an empty list, and lists a new group with 0 customers', async () => {
  open();
  expect(await screen.findByText(/^There are no groups yet/)).toBeTruthy();
  await create(' Loyal customers ');
  expect((await screen.findByRole('status')).textContent).toBe('Loyal customers was created.');
  expect(await rows()).toEqual([['Loyal customers0 customers', `#/groups/${'01'.repeat(16)}`]]);
  expect(screen.queryByText(/^There are no groups yet/)).toBeNull();
  expect((await input()).value).toBe('');
});

it('EC-011 AC-2: shows the size of each group, sorted by name', async () => {
  const services = fakeServices();
  await createGroup(services, 'Summer guests');
  await createGroup(services, 'Loyal customers');
  const typed = { email: 'ana@example.com', firstName: 'Ana', lastName: '' };
  const added = await addCustomer(services, typed);
  if (added.status !== 'added') throw new Error('Ana was not added.');
  await services.customers.setInGroup(added.customer, '01'.repeat(16), true);
  open(services);
  await create('new friends');
  expect((await rows()).map(([text]) => text)).toEqual([
    'Loyal customers0 customers',
    'new friends0 customers',
    'Summer guests1 customer',
  ]);
});

it('EC-011 AC-4: explains that a name is taken, and forgets it at the next try', async () => {
  const services = fakeServices();
  await createGroup(services, 'Loyal customers');
  open(services);
  await create(' loyal CUSTOMERS ');
  expect(await alert()).toBe('There is already a group with this name.');
  expect(await rows()).toHaveLength(1);
  expect((await input()).value).toBe(' loyal CUSTOMERS ');
  await create('2');
  expect(await screen.findByRole('status')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([
  [' ', 'Please type a name for the group.'],
  ['a'.repeat(61), 'A group name can have up to 60 characters.'],
])('explains why "%s" cannot be a name', async (name, reason) => {
  open();
  await create(name);
  expect(await alert()).toBe(reason);
  expect(screen.queryByRole('list')).toBeNull();
});

it('keeps what was typed when saving fails', async () => {
  const services = open();
  await input();
  services.groups.offline = true;
  await create('Loyal customers');
  expect(await alert()).toContain('internet connection');
  expect((await input()).value).toBe('Loyal customers');
});

it('can try again when the groups could not be read', async () => {
  const services = fakeServices();
  await createGroup(services, 'Loyal customers');
  services.groups.offline = true;
  open(services);
  expect(await alert()).toContain('internet connection');
  services.groups.offline = false;
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await rows()).toHaveLength(1);
});
