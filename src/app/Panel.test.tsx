// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { createDraft, EMPTY_DRAFT } from '../modules/campaigns/drafts.ts';
import { addCustomer } from '../modules/contacts/customers.ts';
import { createTemplate, EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { Panel } from './Panel.tsx';

const OWNER = 'owner@example.com';

beforeEach(() => window.history.replaceState(null, '', '/'));
afterEach(cleanup);

const open = (hash: string, services = fakeServices()) => {
  window.history.replaceState(null, '', `/${hash}`);
  return render(<Panel address={OWNER} services={services} />);
};
const goTo = (hash: string) =>
  act(() => {
    window.history.replaceState(null, '', `/${hash}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const menu = () => within(screen.getByRole('navigation', { name: 'Menu' })).getAllByRole('link');
const current = () =>
  menu()
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map(({ textContent }) => textContent);

it('lists every screen in the menu', () => {
  open('');
  expect(menu().map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Home', '#/'],
    ['Customers', '#/customers'],
    ['Groups', '#/groups'],
    ['Templates', '#/templates'],
    ['Campaigns', '#/campaigns'],
    ['Settings', '#/settings'],
  ]);
});

it.each([
  ['', 'Home'],
  ['#/', 'Home'],
])('opens the address "%s" as %s and marks it in the menu', async (hash, name) => {
  open(hash);
  expect(heading()).toBe(name);
  expect(current()).toEqual([name]);
  expect(await screen.findByRole('list', { name: 'Next steps' })).toBeTruthy();
});

it('EC-037 AC-7: moves the focus to the new heading when the pressed link is gone', async () => {
  open('');
  expect(document.activeElement).toBe(document.body);
  (await screen.findByRole('link', { name: 'Create a template' })).focus();
  goTo('#/templates');
  expect(heading()).toBe('Templates');
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));

  // A link in the menu stays, and so does its focus.
  const groups = screen.getByRole('link', { name: 'Groups' });
  groups.focus();
  goTo('#/groups');
  expect(document.activeElement).toBe(groups);
});

it('EC-021: opens the campaigns, a new one, and each at its own address', async () => {
  const services = fakeServices();
  const [may, june] = ['a', 'b'].map((digit) => digit.repeat(32));
  await createDraft(services, { id: may!, createdBy: OWNER }, { ...EMPTY_DRAFT, name: 'May' });
  await createDraft(services, { id: june!, createdBy: OWNER }, { ...EMPTY_DRAFT, name: 'June' });
  open('#/campaigns', services);
  expect(heading()).toBe('Campaigns');
  expect(current()).toEqual(['Campaigns']);
  expect(await screen.findByText('May')).toBeTruthy();
  expect(screen.queryByText('Coming soon')).toBeNull();

  goTo('#/campaigns/new');
  expect(heading()).toBe('New campaign');
  expect(current()).toEqual(['Campaigns']);
  await userEvent.click(await screen.findByRole('button', { name: 'Save' }));
  const saved = (await services.campaigns.listDrafts()).find(({ name }) => name === '');
  expect(saved?.createdBy).toBe(OWNER);

  goTo(`#/campaigns/${may}`);
  expect(heading()).toBe('Edit campaign');
  expect(current()).toEqual(['Campaigns']);
  expect(await screen.findByDisplayValue('May')).toBeTruthy();

  goTo(`#/campaigns/${june}`);
  expect(screen.queryByDisplayValue('May')).toBeNull();
  expect(await screen.findByDisplayValue('June')).toBeTruthy();
});

it('EC-033: opens the history of campaigns at its own address', async () => {
  open('#/campaigns/history');
  expect(heading()).toBe('Campaign history');
  expect(current()).toEqual(['Campaigns']);
  expect(await screen.findByText(/^No campaigns have been sent yet/)).toBeTruthy();
});

it('EC-037 AC-7: moves the focus to the heading of the history, and of the page after it', async () => {
  open('#/campaigns');
  (await screen.findByRole('link', { name: 'Campaign history' })).focus();
  goTo('#/campaigns/history');
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Campaign history' }));
  (await screen.findByRole('link', { name: 'Back to Campaigns' })).focus();
  goTo('#/campaigns');
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Campaigns' }));
});

it.each([
  '#/campaigns/',
  '#/campaigns/may',
  `#/campaigns/${'a'.repeat(33)}`,
  `#/campaigns/${'a'.repeat(32)}/reviews`,
])('EC-021: does not look up a campaign at "%s"', (hash) => {
  const services = fakeServices();
  open(hash, services);
  expect(heading()).toBe('Page not found');
  expect(services.campaigns.reads).toBe(0);
});

it('EC-004: opens the customer list, and one customer at her own address', async () => {
  const services = fakeServices();
  await addCustomer(services, { email: 'ana@example.com', firstName: 'Ana', lastName: '' });
  await addCustomer(services, { email: 'mia@example.com', firstName: 'Mia', lastName: '' });
  open('#/customers', services);
  expect(heading()).toBe('Customers');
  expect(current()).toEqual(['Customers']);
  expect(await screen.findByText('2 customers')).toBeTruthy();

  goTo(`#/customers/${await services.sha256('ana@example.com')}`);
  expect(heading()).toBe('Customer');
  expect(current()).toEqual(['Customers']);
  expect(await screen.findByText('ana@example.com')).toBeTruthy();

  goTo(`#/customers/${await services.sha256('mia@example.com')}`);
  expect(screen.queryByText('ana@example.com')).toBeNull();
  expect(await screen.findByText('mia@example.com')).toBeTruthy();
});

it('EC-007: opens the edit page of a customer at its own address', async () => {
  const services = fakeServices();
  await addCustomer(services, { email: 'ana@example.com', firstName: 'Ana', lastName: '' });
  open(`#/customers/${await services.sha256('ana@example.com')}/edit`, services);
  expect(heading()).toBe('Edit customer');
  expect(current()).toEqual(['Customers']);
  expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
});

it('EC-008 AC-6: opens the file check without reading or changing the customers', async () => {
  const services = fakeServices();
  await addCustomer(services, { email: 'ana@example.com', firstName: 'Ana', lastName: '' });
  open('#/customers/import', services);
  expect(heading()).toBe('Check a customer file');
  expect(current()).toEqual(['Customers']);
  const file = new File(['Email\nmia@example.com'], 'customers.csv');
  await userEvent.upload(screen.getByLabelText('Customer file (CSV)'), file);
  expect(await screen.findByText('mia@example.com')).toBeTruthy();
  expect(services.customers.reads).toBe(0);

  goTo('#/customers');
  expect(await screen.findByText('1 customer')).toBeTruthy();
  expect(screen.queryByText('mia@example.com')).toBeNull();
});

it('EC-011: opens the groups, and each group at its own address', async () => {
  const services = fakeServices();
  const [loyal, summer] = ['a', 'b'].map((digit) => digit.repeat(32));
  await services.groups.add({ id: loyal!, name: 'Loyal customers' });
  await services.groups.add({ id: summer!, name: 'Summer guests' });
  open('#/groups', services);
  expect(heading()).toBe('Groups');
  expect(current()).toEqual(['Groups']);
  expect(await screen.findByText('Loyal customers')).toBeTruthy();

  goTo(`#/groups/${loyal}`);
  expect(heading()).toBe('Group');
  expect(current()).toEqual(['Groups']);
  expect(await screen.findByRole('heading', { name: 'Loyal customers' })).toBeTruthy();

  goTo(`#/groups/${summer}`);
  expect(screen.queryByRole('heading', { name: 'Loyal customers' })).toBeNull();
  expect(await screen.findByRole('heading', { name: 'Summer guests' })).toBeTruthy();
});

it('EC-015: opens the settings', async () => {
  open('#/settings');
  expect(heading()).toBe('Settings');
  expect(current()).toEqual(['Settings']);
  expect(await screen.findByLabelText('Business name')).toBeTruthy();
  expect(screen.queryByText('Coming soon')).toBeNull();
});

it('EC-016: opens the templates, a new one, and each at its own address', async () => {
  const services = fakeServices();
  const [spring, summer] = ['a', 'b'].map((digit) => digit.repeat(32));
  const content = { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'Hi' };
  await createTemplate(services, spring!, { ...content, name: 'Spring news' });
  await createTemplate(services, summer!, { ...content, name: 'Summer news' });
  open('#/templates', services);
  expect(heading()).toBe('Templates');
  expect(current()).toEqual(['Templates']);
  expect(await screen.findByText('Spring news')).toBeTruthy();
  expect(screen.queryByText('Coming soon')).toBeNull();

  goTo('#/templates/new');
  expect(heading()).toBe('New template');
  expect(current()).toEqual(['Templates']);
  expect(screen.getByLabelText<HTMLInputElement>('Template name').value).toBe('');

  goTo(`#/templates/${spring}`);
  expect(heading()).toBe('Edit template');
  expect(current()).toEqual(['Templates']);
  expect(await screen.findByDisplayValue('Spring news')).toBeTruthy();

  goTo(`#/templates/${summer}`);
  expect(screen.queryByDisplayValue('Spring news')).toBeNull();
  expect(await screen.findByDisplayValue('Summer news')).toBeTruthy();
});

it.each(['#/templates/', '#/templates/news', `#/templates/${'a'.repeat(33)}`])(
  'EC-016: does not look up a template at "%s"',
  (hash) => {
    const services = fakeServices();
    open(hash, services);
    expect(heading()).toBe('Page not found');
    expect(services.templates.reads).toBe(0);
  },
);

it.each(['#/groups/', '#/groups/loyal', `#/groups/${'a'.repeat(33)}`])(
  'EC-011: does not look up a group at "%s"',
  (hash) => {
    const services = fakeServices();
    open(hash, services);
    expect(heading()).toBe('Page not found');
    expect(services.groups.reads).toBe(0);
  },
);

it.each([
  '#/customers/',
  '#/customers/ana',
  `#/customers/${'a'.repeat(65)}`,
  `#/customers/${'a'.repeat(64)}/edits`,
])('EC-004: does not look up a customer at "%s"', (hash) => {
  const services = fakeServices();
  open(hash, services);
  expect(heading()).toBe('Page not found');
  expect(services.customers.reads).toBe(0);
});

it('follows the address until it closes', () => {
  const stop = vi.spyOn(window, 'removeEventListener');
  const { unmount } = open('#/groups');
  goTo('#/settings');
  expect(heading()).toBe('Settings');
  expect(document.title).toBe('Settings · Email Console');
  goTo('#/groups');
  expect(heading()).toBe('Groups');
  unmount();
  expect(stop.mock.calls.filter(([name]) => name === 'hashchange')).toHaveLength(1);
});

it('offers a way back to Home from an unknown address', () => {
  open('#/nothing-here');
  expect(heading()).toBe('Page not found');
  expect(current()).toEqual([]);
  expect(screen.queryByText('Coming soon')).toBeNull();
  expect(screen.getByRole('link', { name: 'Back to Home' }).getAttribute('href')).toBe('#/');
});

it('explains when signing out fails', async () => {
  const services = fakeServices();
  vi.spyOn(services.access, 'signOut').mockRejectedValue(fakeError('internal'));
  open('', services);
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(screen.getByRole('alert').textContent).toBe(
    'Something went wrong. Reload the page and try again.',
  );
});
