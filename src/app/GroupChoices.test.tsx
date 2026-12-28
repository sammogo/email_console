// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer, editCustomer, type InGroupStatus } from '../modules/contacts/customers.ts';
import { CustomerPage } from './CustomerPage.tsx';

afterEach(cleanup);

const open = async (groupIds: string[] = []) => {
  const services = fakeServices();
  await services.groups.add({ id: 'summer', name: 'Summer guests' });
  await services.groups.add({ id: 'loyal', name: 'Loyal customers' });
  await services.groups.add({ id: 'gone', name: 'Old group' });
  const typed = { email: 'ana@example.com', firstName: 'Ana', lastName: '' };
  const added = await addCustomer(services, typed);
  if (added.status !== 'added') throw new Error('Ana was not added.');
  const ana = added.customer;
  for (const id of groupIds) await services.customers.setInGroup(ana, id, true);
  await services.groups.remove('gone');
  render(<CustomerPage services={services} id={ana.id} />);
  await screen.findByRole('heading', { name: 'Groups' });
  const saved = async () => (await services.customers.get(ana.id))?.groupIds;
  return { services, ana, saved };
};
const boxes = () => screen.getAllByRole<HTMLInputElement>('checkbox');
const choices = () =>
  boxes().map(({ labels, checked }) => [labels![0]!.textContent, checked] as const);
const box = (name: string) => screen.getByRole('checkbox', { name });
const LOYAL = 'Loyal customers';
const SUMMER = 'Summer guests';

it('EC-011 AC-2: puts a customer who never had a group in two groups', async () => {
  const { services, saved } = await open();
  expect(await saved()).toBeUndefined();
  expect(choices()).toEqual([
    [LOYAL, false],
    [SUMMER, false],
  ]);
  await userEvent.click(box(LOYAL));
  await userEvent.click(box(SUMMER));
  expect(choices()).toEqual([
    [LOYAL, true],
    [SUMMER, true],
  ]);
  expect(await saved()).toEqual(['loyal', 'summer']);
  expect(await services.customers.countInGroup('loyal')).toBe(1);
  expect(await services.customers.countInGroup('summer')).toBe(1);
});

it('EC-011: shows her groups, ignores a deleted one, and takes her out again', async () => {
  const { saved } = await open(['gone', 'loyal']);
  expect(choices()).toEqual([
    [LOYAL, true],
    [SUMMER, false],
  ]);
  await userEvent.click(box(LOYAL));
  expect(choices()).toEqual([
    [LOYAL, false],
    [SUMMER, false],
  ]);
  expect(await saved()).toEqual(['gone']);
});

it('shows the choice while it is being saved, and ignores a second press', async () => {
  const { services } = await open();
  const reply = Promise.withResolvers<InGroupStatus>();
  const set = vi.spyOn(services.customers, 'setInGroup').mockReturnValue(reply.promise);
  await userEvent.click(box(LOYAL));
  await userEvent.click(box(LOYAL));
  expect(choices()[0]).toEqual([LOYAL, true]);
  expect(box(LOYAL).getAttribute('aria-disabled')).toBe('true');
  expect(box(SUMMER).getAttribute('aria-disabled')).toBe('false');
  reply.resolve('saved');
  await waitFor(() => expect(box(LOYAL).getAttribute('aria-disabled')).toBe('false'));
  expect(choices()[0]).toEqual([LOYAL, true]);
  expect(set).toHaveBeenCalledOnce();
});

it('takes the choice back when saving fails', async () => {
  const { services, saved } = await open();
  services.customers.offline = true;
  await userEvent.click(box(LOYAL));
  expect(screen.getByRole('alert').textContent).toContain('internet connection');
  expect(choices()[0]).toEqual([LOYAL, false]);
  services.customers.offline = false;
  await userEvent.click(box(LOYAL));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(await saved()).toEqual(['loyal']);
});

it('explains that a group was deleted meanwhile, until the next choice', async () => {
  const { services, saved } = await open();
  await services.groups.remove('loyal');
  await userEvent.click(box(LOYAL));
  expect(screen.getByRole('alert').textContent).toBe(
    'Nothing was saved. This group was deleted on another device.',
  );
  expect(choices()[0]).toEqual([LOYAL, false]);
  await userEvent.click(box(SUMMER));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(await saved()).toEqual(['summer']);
});

it('leads to her current record when her address was changed meanwhile', async () => {
  const { services, ana } = await open();
  await editCustomer(services, ana, { ...ana, email: 'new@example.com' });
  await userEvent.click(box(LOYAL));
  const link = within(screen.getByRole('alert')).getByRole('link', { name: 'Show this customer' });
  expect(link.getAttribute('href')).toBe(`#/customers/${await services.sha256('new@example.com')}`);
  expect(choices()[0]).toEqual([LOYAL, false]);
  expect(await services.customers.countInGroup('loyal')).toBe(0);
});

it('links to the groups when there are none', async () => {
  const services = fakeServices();
  await addCustomer(services, { email: 'ana@example.com', firstName: '', lastName: '' });
  render(<CustomerPage services={services} id={await services.sha256('ana@example.com')} />);
  const link = await screen.findByRole('link', { name: 'Create a group' });
  expect(link.getAttribute('href')).toBe('#/groups');
  expect(screen.queryByRole('checkbox')).toBeNull();
});
