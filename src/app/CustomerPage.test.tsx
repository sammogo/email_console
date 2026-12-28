// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer } from '../modules/contacts/customers.ts';
import { CustomerPage } from './CustomerPage.tsx';

afterEach(cleanup);

const openAna = async (firstName: string) => {
  const services = fakeServices();
  await addCustomer(services, { email: 'ana@example.com', firstName, lastName: '' });
  const id = await services.sha256('ana@example.com');
  render(<CustomerPage customers={services.customers} id={id} />);
  await screen.findByText('ana@example.com');
};
const details = () => screen.getAllByRole('definition').map(({ textContent }) => textContent);
const backLink = () => screen.getByRole('link', { name: 'Back to Customers' }).getAttribute('href');

it.each([
  ['Ana <b>', 'Ana <b>'],
  ['', 'No name'],
])('EC-004 AC-6: shows the existing customer (first name "%s")', async (firstName, shown) => {
  await openAna(firstName);
  expect(details()).toEqual([shown, 'ana@example.com']);
  expect(backLink()).toBe('#/customers');
});

it('explains that a customer does not exist', async () => {
  render(<CustomerPage customers={fakeServices().customers} id="unknown" />);
  expect(await screen.findByText('This customer does not exist.')).toBeTruthy();
  expect(backLink()).toBe('#/customers');
});

it('can try again without a connection', async () => {
  const { customers } = fakeServices();
  customers.offline = true;
  render(<CustomerPage customers={customers} id="unknown" />);
  expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});
