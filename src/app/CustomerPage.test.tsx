// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer } from '../modules/contacts/customers.ts';
import type { Suppression } from '../modules/suppression/do-not-send.ts';
import { CustomerPage } from './CustomerPage.tsx';

beforeEach(() => {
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

const openAna = async (firstName: string, entry?: Suppression | 'damaged') => {
  const services = fakeServices();
  await addCustomer(services, { email: 'ana@example.com', firstName, lastName: '' });
  const id = await services.sha256('ana@example.com');
  if (entry) services.suppressions.entries.set(id, entry);
  render(<CustomerPage services={services} id={id} />);
  await screen.findByText('ana@example.com');
  return { services, id };
};
const details = () => screen.getAllByRole('definition').map(({ textContent }) => textContent);
const backLink = () => screen.getByRole('link', { name: 'Back to Customers' }).getAttribute('href');
const buttons = () => screen.queryAllByRole('button').map(({ textContent }) => textContent);
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const confirm = (name: string) =>
  userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
const status = () =>
  within(screen.getByRole('status'))
    .queryAllByRole('paragraph')
    .map(({ textContent }) => textContent);
const BLOCKED = 'This address does not receive campaigns.';

it.each([
  ['Ana <b>', 'Ana <b>'],
  ['', 'No name'],
])('EC-004 AC-6: shows the existing customer (first name "%s")', async (firstName, shown) => {
  await openAna(firstName);
  expect(details()).toEqual([shown, 'ana@example.com']);
  expect(backLink()).toBe('#/customers');
});

it('explains that a customer does not exist', async () => {
  render(<CustomerPage services={fakeServices()} id="unknown" />);
  expect(await screen.findByText('This customer does not exist.')).toBeTruthy();
  expect(backLink()).toBe('#/customers');
  expect(buttons()).toEqual([]);
});

it.each(['customers', 'suppressions'] as const)(
  'can try again when the %s could not be read',
  async (store) => {
    const services = fakeServices();
    services[store].offline = true;
    render(<CustomerPage services={services} id="unknown" />);
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    expect(buttons()).toEqual(['Try again']);
  },
);

describe('the do-not-send list', () => {
  const at = new Date(2026, 0, 5, 12);

  it('EC-006 AC-4: marks her as bounced after confirming, and undoes it', async () => {
    const { services, id } = await openAna('Ana');
    expect(status()).toEqual([]);
    expect(buttons()).toEqual(['Mark as bounced', 'Unsubscribe']);

    await press('Mark as bounced');
    const dialog = screen.getByRole('dialog', { name: 'Mark as bounced?' });
    expect(dialog.textContent).toContain(
      'ana@example.com will not receive any campaigns. You can undo this later.',
    );
    expect(services.suppressions.entries.size).toBe(0);
    await confirm('Mark as bounced');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(status()).toEqual(['Bounced on January 5, 2026', BLOCKED]);
    expect(services.suppressions.entries.get(id)).toEqual({ bouncedAt: services.clock.now() });
    // The page shows what was saved without reading it again.
    expect(services.suppressions.reads).toBe(2);

    await press('Undo bounced');
    expect(status()).toEqual([]);
    expect(buttons()).toEqual(['Mark as bounced', 'Unsubscribe']);
    expect(services.suppressions.entries.size).toBe(0);
  });

  it('EC-006 AC-5: unsubscribes her after a warning, without a way back', async () => {
    const { services, id } = await openAna('Ana');
    await press('Unsubscribe');
    const dialog = screen.getByRole('dialog', { name: 'Unsubscribe?' });
    expect(dialog.textContent).toContain(
      'ana@example.com will not receive any campaigns. This cannot be undone.',
    );
    await confirm('Unsubscribe');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(status()).toEqual(['Unsubscribed on January 5, 2026', BLOCKED]);
    expect(buttons()).toEqual(['Mark as bounced']);
    expect(services.suppressions.entries.get(id)).toEqual({
      unsubscribedAt: services.clock.now(),
      unsubscribedVia: 'owner',
    });
  });

  it('changes nothing when cancelled', async () => {
    const { services } = await openAna('Ana');
    await press('Unsubscribe');
    await confirm('Cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(services.suppressions.entries.size).toBe(0);
    expect(status()).toEqual([]);
  });

  it('EC-006 AC-6: shows the entry of an address that was added again', async () => {
    await openAna('Ana', { unsubscribedAt: at, unsubscribedVia: 'owner' });
    expect(status()).toEqual(['Unsubscribed on January 5, 2026', BLOCKED]);
  });

  it('stays blocked when "bounced" is undone for an unsubscribed customer', async () => {
    await openAna('Ana', { unsubscribedAt: at, unsubscribedVia: 'owner', bouncedAt: at });
    expect(status()).toEqual([
      'Unsubscribed on January 5, 2026',
      'Bounced on January 5, 2026',
      BLOCKED,
    ]);
    await press('Undo bounced');
    expect(status()).toEqual(['Unsubscribed on January 5, 2026', BLOCKED]);
    expect(buttons()).toEqual(['Mark as bounced']);
  });

  it('shows what another device saved meanwhile', async () => {
    const { services, id } = await openAna('Ana');
    services.suppressions.entries.set(id, { unsubscribedAt: at, unsubscribedVia: 'owner' });
    await press('Mark as bounced');
    await confirm('Mark as bounced');
    expect(status()).toEqual([
      'Unsubscribed on January 5, 2026',
      'Bounced on January 5, 2026',
      BLOCKED,
    ]);
  });

  it('EC-006 AC-2: explains a damaged entry and offers no change', async () => {
    await openAna('Ana', 'damaged');
    expect(status()).toEqual(['The do-not-send entry is damaged', BLOCKED]);
    expect(buttons()).toEqual([]);
  });

  it('explains a failed undo and keeps the label', async () => {
    const { services } = await openAna('Ana', { bouncedAt: at });
    services.suppressions.offline = true;
    await press('Undo bounced');
    expect(screen.getByRole('alert').textContent).toContain('internet connection');
    expect(status()).toEqual(['Bounced on January 5, 2026', BLOCKED]);
    expect(buttons()).toEqual(['Undo bounced', 'Unsubscribe']);
  });
});
