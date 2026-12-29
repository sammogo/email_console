// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer, editCustomer } from '../modules/contacts/customers.ts';
import { EditCustomerPage } from './EditCustomerPage.tsx';

beforeEach(() => {
  window.history.replaceState(null, '', '/#/customers/ana/edit');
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

const openAna = async (names = { firstName: 'Ana', lastName: 'Lopez' }) => {
  const services = fakeServices();
  await addCustomer(services, { email: 'ana@example.com', ...names });
  const id = await services.sha256('ana@example.com');
  render(<EditCustomerPage services={services} id={id} />);
  await screen.findByRole('button', { name: 'Save' });
  return { services, id };
};
const LABELS = ['First name (optional)', 'Last name (optional)', 'Email address'];
const values = () => LABELS.map((label) => screen.getByLabelText<HTMLInputElement>(label).value);
const change = async (label: string, text: string) => {
  await userEvent.clear(screen.getByLabelText(label));
  await userEvent.type(screen.getByLabelText(label), text);
};
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const confirm = (name: string) =>
  userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
const alert = () => screen.getByRole('alert').textContent;
const pageAddress = () => window.location.hash;
const STILL_HERE = '#/customers/ana/edit';

it('EC-007 AC-3: saves another name and shows the customer', async () => {
  const { services, id } = await openAna();
  expect(values()).toEqual(['Ana', 'Lopez', 'ana@example.com']);
  await change('First name (optional)', 'Anna');
  await press('Save');
  expect(await services.customers.get(id)).toMatchObject({ firstName: 'Anna', lastName: 'Lopez' });
  expect(pageAddress()).toBe(`#/customers/${id}`);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('EC-007: shows the customer at her new address', async () => {
  const { services, id } = await openAna();
  const newId = await services.sha256('new@example.com');
  await change('Email address', 'new@example.com');
  await press('Save');
  expect(await services.customers.get(id)).toBeUndefined();
  expect((await services.customers.get(newId))?.email).toBe('new@example.com');
  expect(pageAddress()).toBe(`#/customers/${newId}`);
});

it('EC-007 AC-6: names the problem when another customer has the address', async () => {
  const { services, id } = await openAna();
  await addCustomer(services, { email: 'mia@example.com', firstName: 'Mia', lastName: '' });
  await change('Email address', 'mia@example.com');
  await press('Save');
  expect(alert()).toBe('A customer with this email address already exists. Show this customer');
  expect(within(screen.getByRole('alert')).getByRole('link').getAttribute('href')).toBe(
    `#/customers/${await services.sha256('mia@example.com')}`,
  );
  expect((await services.customers.get(id))?.email).toBe('ana@example.com');
  expect(values()).toEqual(['Ana', 'Lopez', 'mia@example.com']);
  expect(pageAddress()).toBe(STILL_HERE);
});

it('explains an invalid address', async () => {
  await openAna();
  await change('Email address', 'ana@example');
  await press('Save');
  expect(alert()).toBe('Please check the email address. It should look like ana@example.com.');
});

it('explains that she was deleted on another device', async () => {
  const { services, id } = await openAna();
  await services.customers.remove((await services.customers.get(id))!);
  await press('Save');
  expect(alert()).toBe(
    'Nothing was saved. This customer was deleted, or her email address was changed on another device.',
  );
  expect(await services.customers.count()).toBe(0);
  expect(pageAddress()).toBe(STILL_HERE);
});

it('explains a damaged do-not-send entry', async () => {
  const { services, id } = await openAna();
  services.suppressions.entries.set(id, 'damaged');
  await change('Email address', 'new@example.com');
  await press('Save');
  expect(alert()).toBe(
    'Nothing was saved. The email address cannot be changed, because a do-not-send entry is damaged.',
  );
});

it('keeps what was typed when saving fails', async () => {
  const { services } = await openAna();
  await change('First name (optional)', 'Anna');
  services.customers.offline = true;
  await press('Save');
  expect(alert()).toContain('internet connection');
  expect(values()).toEqual(['Anna', 'Lopez', 'ana@example.com']);
  expect(pageAddress()).toBe(STILL_HERE);
});

it('EC-007 AC-7: deletes her after confirming and shows the list', async () => {
  const { services, id } = await openAna();
  await press('Delete customer');
  const dialog = within(screen.getByRole('dialog', { name: 'Delete customer?' }));
  // EC-045 AC-8: it explains the effect on past campaigns.
  for (const text of [
    'Ana will be deleted. If she unsubscribed, her address stays blocked.',
    'Her name and address are also removed from past campaigns, usually within 10 minutes. This cannot be undone. Emails in your Gmail and backup files you already downloaded still contain them.',
  ]) {
    expect(dialog.getByText(text)).toBeTruthy();
  }
  await confirm('Cancel');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(await services.customers.get(id)).toBeDefined();
  expect(pageAddress()).toBe(STILL_HERE);

  await press('Delete customer');
  await confirm('Delete');
  expect(await services.customers.get(id)).toBeUndefined();
  expect(pageAddress()).toBe('#/customers');
});

it('EC-007: does not claim to delete a customer whose address changed on another device', async () => {
  const { services, id } = await openAna();
  const ana = (await services.customers.get(id))!;
  await press('Save');
  window.history.replaceState(null, '', `/${STILL_HERE}`);
  await editCustomer(services, ana, { ...ana, email: 'new@example.com' });

  await press('Delete customer');
  await confirm('Delete');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(alert()).toBe(
    'Nothing was done, because the email address of this customer was changed on another device. Show this customer',
  );
  const newId = await services.sha256('new@example.com');
  expect(within(screen.getByRole('alert')).getByRole('link').getAttribute('href')).toBe(
    `#/customers/${newId}`,
  );
  expect(await services.customers.get(newId)).toBeDefined();
  expect(pageAddress()).toBe(STILL_HERE);

  await press('Save');
  expect(alert()).toContain('Nothing was saved.');
  await press('Delete customer');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('EC-007: goes to the list when another device already deleted her', async () => {
  const { services, id } = await openAna();
  await services.customers.remove((await services.customers.get(id))!);
  await press('Delete customer');
  await confirm('Delete');
  expect(pageAddress()).toBe('#/customers');
});

it('forgets a failed save when something else is done', async () => {
  const { services } = await openAna();
  services.customers.offline = true;
  await press('Save');
  expect(alert()).toContain('internet connection');
  await press('Delete customer');
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([
  ['', 'Lopez', 'Lopez will be deleted.'],
  ['', '', 'ana@example.com will be deleted.'],
])('names a customer without a first name (%#)', async (firstName, lastName, text) => {
  await openAna({ firstName, lastName });
  await press('Delete customer');
  expect(screen.getByRole('dialog').textContent).toContain(text);
});

it('stays when deleting fails', async () => {
  const { services } = await openAna();
  services.customers.offline = true;
  await press('Delete customer');
  await confirm('Delete');
  expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeTruthy();
  expect(pageAddress()).toBe(STILL_HERE);
});

it('offers a way back without saving', async () => {
  const { id } = await openAna();
  const link = screen.getByRole('link', { name: 'Back without saving' });
  expect(link.getAttribute('href')).toBe(`#/customers/${id}`);
});

it('explains that a customer does not exist', async () => {
  render(<EditCustomerPage services={fakeServices()} id="unknown" />);
  expect(await screen.findByText('This customer does not exist.')).toBeTruthy();
  expect(screen.getByRole('link').getAttribute('href')).toBe('#/customers');
});

it('can try again when she could not be read', async () => {
  const services = fakeServices();
  services.customers.offline = true;
  render(<EditCustomerPage services={services} id="unknown" />);
  expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
  services.customers.offline = false;
  await press('Try again');
  expect(await screen.findByText('This customer does not exist.')).toBeTruthy();
});
