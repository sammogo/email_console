// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer, editCustomer } from '../modules/contacts/customers.ts';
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

  it('EC-006 QA: forgets a failed undo when something else is done', async () => {
    const { services } = await openAna('Ana', { bouncedAt: at });
    services.suppressions.offline = true;
    await press('Undo bounced');
    expect(screen.getByRole('alert')).toBeTruthy();
    services.suppressions.offline = false;
    await press('Unsubscribe');
    await confirm('Unsubscribe');
    expect(status()).toHaveLength(3);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('EC-007 QA: forgets an undo that failed while the next question was already open', async () => {
    const { services } = await openAna('Ana', { bouncedAt: at });
    const reply = Promise.withResolvers<never>();
    vi.spyOn(services.suppressions, 'update').mockReturnValueOnce(reply.promise);
    await press('Undo bounced');
    await press('Unsubscribe');
    reply.reject(fakeError('unavailable'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await confirm('Unsubscribe');
    expect(status()).toHaveLength(3);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('EC-007 QA: ignores an undo that fails after the next action succeeded, but not a new one', async () => {
    const { services } = await openAna('Ana', { bouncedAt: at });
    const reply = Promise.withResolvers<never>();
    vi.spyOn(services.suppressions, 'update').mockReturnValueOnce(reply.promise);
    await press('Undo bounced');
    await press('Unsubscribe');
    await confirm('Unsubscribe');
    expect(status()).toHaveLength(3);
    const undo = screen.getByRole('button', { name: 'Undo bounced' });
    expect(undo.getAttribute('aria-disabled')).toBe('true');
    reply.reject(fakeError('unavailable'));
    await waitFor(() => expect(undo.getAttribute('aria-disabled')).toBe('false'));
    expect(screen.queryByRole('alert')).toBeNull();

    services.suppressions.offline = true;
    await press('Undo bounced');
    expect(screen.getByRole('alert').textContent).toContain('internet connection');
  });

  it('EC-007 QA: still explains a failed undo when the next question is cancelled', async () => {
    const { services } = await openAna('Ana', { bouncedAt: at });
    services.suppressions.offline = true;
    await press('Undo bounced');
    await press('Unsubscribe');
    await confirm('Cancel');
    expect(screen.getByRole('alert').textContent).toContain('internet connection');
  });

  it('EC-006 QA: moves the focus to the result when the pressed button disappears', async () => {
    await openAna('Ana');
    expect(document.activeElement).toBe(document.body);
    await press('Unsubscribe');
    await confirm('Unsubscribe');
    expect(document.activeElement).toBe(screen.getByRole('status'));
  });

  it('EC-006 QA: leaves the focus on a button that stays', async () => {
    await openAna('Ana');
    const back = screen.getByRole('button', { name: 'Mark as bounced' });
    await press('Mark as bounced');
    // A real browser gives the focus back when the dialog closes, but jsdom does not.
    HTMLDialogElement.prototype.close = function () {
      back.focus();
      this.dispatchEvent(new Event('close'));
    };
    await confirm('Mark as bounced');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Undo bounced' }));
  });
});

describe('EC-007: a page that is out of date', () => {
  const CHANGED =
    'Nothing was done, because the email address of this customer was changed on another device. Show this customer';
  const openMoved = async () => {
    const { services, id } = await openAna('Ana');
    const ana = (await services.customers.get(id))!;
    await editCustomer(services, ana, { ...ana, email: 'new@example.com' });
    return { services, id, newId: await services.sha256('new@example.com') };
  };

  it('does not claim to unsubscribe her, and leads to her current record', async () => {
    const { services, newId } = await openMoved();
    await press('Unsubscribe');
    await confirm('Unsubscribe');
    expect(screen.queryByRole('dialog')).toBeNull();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(CHANGED);
    expect(within(alert).getByRole('link').getAttribute('href')).toBe(`#/customers/${newId}`);
    expect(status()).toEqual([]);
    expect(services.suppressions.entries.size).toBe(0);
  });

  it('marks only the old address as bounced, and forgets the earlier message', async () => {
    const { services, id } = await openMoved();
    await press('Unsubscribe');
    await confirm('Unsubscribe');
    await press('Mark as bounced');
    expect(screen.queryByRole('alert')).toBeNull();
    await confirm('Mark as bounced');
    expect([...services.suppressions.entries.keys()]).toEqual([id]);

    await press('Unsubscribe');
    await confirm('Unsubscribe');
    expect(screen.getByRole('alert').textContent).toBe(CHANGED);
    await press('Undo bounced');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('explains that she was deleted', async () => {
    const { services, id } = await openAna('Ana');
    await services.customers.remove((await services.customers.get(id))!);
    await press('Unsubscribe');
    await confirm('Unsubscribe');
    expect(screen.getByRole('alert').textContent).toBe(
      'Nothing was done, because this customer was deleted on another device.',
    );
    expect(services.suppressions.entries.size).toBe(0);
  });
});

it('EC-007: links to the page where she can be changed', async () => {
  const { id } = await openAna('Ana');
  expect(screen.getByRole('link', { name: 'Edit or delete' }).getAttribute('href')).toBe(
    `#/customers/${id}/edit`,
  );
});
