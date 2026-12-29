// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer } from '../modules/contacts/customers.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { EmailPreview } from './EmailPreview.tsx';

afterEach(cleanup);

const DETAILS = { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' };
const TEMPLATE = { ...EMPTY_TEMPLATE, subject: 'News', text: 'Hi {{firstName}}' };
const setUp = async (change: Partial<typeof TEMPLATE> = {}) => {
  const services = fakeServices();
  await services.business.save(DETAILS);
  const lastRunAt = services.clock.now();
  services.senders.entries = [{ id: 's', email: 'sender@example.com', lastRunAt, emailsLeft: 9 }];
  services.senders.chosen = 's';
  const { unmount } = render(
    <EmailPreview
      services={services}
      account="owner@example.com"
      template={{ ...TEMPLATE, ...change }}
      pictures={[]}
    />,
  );
  await screen.findByRole('button', { name: 'Send me a test' });
  return { services, unmount };
};
const button = () => screen.getByRole('button', { name: 'Send me a test' });
/** Waits until the answer is shown and the test is followed. */
const settle = async () => {
  await waitFor(() => expect(button().getAttribute('aria-disabled')).toBe('false'));
  await act(() => Promise.resolve());
};
const press = async () => {
  await userEvent.click(button());
  await settle();
};
const area = () => screen.getByRole('region', { name: 'Test email' });
/** The paragraphs of the status, in their order. */
const status = () =>
  [...within(area()).getByRole('status').querySelectorAll('p')].map(
    ({ textContent }) => textContent,
  );
const reasons = async () =>
  within(await screen.findByRole('list', { name: 'Why no test was sent' }))
    .getAllByRole('listitem')
    .map(({ textContent }) => textContent);
const WAITING = ['Waiting', 'The test goes to owner@example.com. It arrives in about 10 minutes.'];

describe('EC-030: asking for a test in the preview', () => {
  it('AC-1: shows her own address and when it arrives, without a field for another one', async () => {
    const { services } = await setUp();
    expect(within(area()).getByText('A test goes only to owner@example.com.')).toBeTruthy();
    expect(status()).toEqual([]);
    await press();
    expect(status()).toEqual(WAITING);
    expect(within(area()).queryByRole('textbox')).toBeNull();
    expect(services.testEmails.saved.map(({ data }) => data['to'])).toEqual(['owner@example.com']);
  });

  it('AC-3: uses the name of the customer who is shown', async () => {
    const { services } = await setUp();
    await press();
    await addCustomer(services, { email: 'mia@example.com', firstName: 'Mia', lastName: '' });
    await userEvent.type(screen.getByRole('searchbox'), 'mia{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Mia mia@example.com' }));
    await screen.findByText('Shown for Mia mia@example.com');
    // The status belongs to the other customer.
    expect(status()).toEqual([]);
    await press();
    const names = services.testEmails.saved.map(({ data }) => data['firstName']);
    expect(names).toEqual(['Ana', 'Mia']);
  });

  it.each([
    [
      { isDelayed: true },
      [
        'Waiting',
        'The test goes to owner@example.com. The daily limit is reached, so it arrives when sending continues.',
      ],
    ],
    [{ status: 'sending' }, WAITING],
    [
      { status: 'sent' },
      [
        'Sent',
        'The test was sent to owner@example.com. If you do not see it, look in the spam folder too.',
      ],
    ],
    [
      { status: 'uncertain' },
      [
        'Uncertain',
        'The test to owner@example.com may have arrived, and it is not sent again. Look in your inbox before you send a new one.',
      ],
    ],
    [{ status: 'failed', reason: 'new' }, ['Failed', 'The test was not sent. ']],
    ...Object.entries({
      'cannot-be-built': 'The saved test is damaged. Please send a new one.',
      'refused-by-gmail': 'Gmail refused it. The email may be too long.',
      'tried-3-times': 'Gmail had a problem 3 times. Please try again later.',
      'not-approved':
        'The cloud job could not confirm that this account may use the Email Console.',
      'damaged-pictures': 'A picture of the test is missing or damaged. Please send a new one.',
    }).map(([reason, text]): [object, string[]] => [
      { status: 'failed', reason },
      ['Failed', `The test was not sent. ${text}`],
    ]),
  ])('AC-5: follows the test: %j', async (change, expected) => {
    const { services } = await setUp();
    await press();
    const { testEmails } = services;
    act(() => testEmails.change(testEmails.saved[0]!.id, { ...change }));
    expect(status()).toEqual(expected);
  });

  it('pressed twice: only one test waits, and the second press shows it', async () => {
    const { services } = await setUp();
    const { testEmails } = services;
    await userEvent.dblClick(button());
    await settle();
    expect(status()).toEqual(WAITING);
    act(() => testEmails.change(testEmails.saved[0]!.id, { isDelayed: true }));
    await press();
    expect(testEmails.saved).toHaveLength(1);
    expect(status()[1]).toContain('The daily limit is reached');
    // Only the last press is followed.
    expect(testEmails.watchers.size).toBe(1);
  });

  it('after a final status, a new press sends a new test', async () => {
    const { services } = await setUp();
    const { testEmails } = services;
    await press();
    act(() => testEmails.change(testEmails.saved[0]!.id, { status: 'sent' }));
    await press();
    expect(testEmails.saved).toHaveLength(2);
    expect(status()).toEqual(WAITING);
  });

  it('says that it is asking, and stops following when the preview closes', async () => {
    const { services, unmount } = await setUp();
    const { testEmails } = services;
    const gate = Promise.withResolvers<void>();
    const request = testEmails.request.bind(testEmails);
    testEmails.request = async (...values) => {
      await gate.promise;
      return request(...values);
    };
    await userEvent.click(button());
    expect(status()).toEqual(['Asking for the test…']);
    expect(button().getAttribute('aria-disabled')).toBe('true');
    gate.resolve();
    await settle();
    expect(status()).toEqual(WAITING);
    expect(testEmails.watchers.size).toBe(1);
    unmount();
    expect(testEmails.watchers.size).toBe(0);
  });

  it('explains a lost connection, and a test that cannot be followed', async () => {
    const { services } = await setUp();
    services.testEmails.offline = true;
    await press();
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    services.testEmails.offline = false;
    await press();
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => services.testEmails.stopWatching(fakeError('permission-denied', 'No access.')));
    expect(screen.getByRole('alert').textContent).toContain('not allowed');
  });

  it('says that the chosen account does not respond until the test has a final status', async () => {
    const { services } = await setUp();
    services.clock.advanceMinutes(61);
    await press();
    expect(status().slice(0, 2)).toEqual(WAITING);
    expect(status()[2]).toMatch(/^The chosen sending account is not responding.* help\.$/);
    const { testEmails } = services;
    act(() => testEmails.change(testEmails.saved[0]!.id, { status: 'sent' }));
    expect(status()).toHaveLength(2);
  });
});

describe('EC-030 AC-7: a refused test', () => {
  it('names incomplete business details, also when they changed after opening', async () => {
    const { services } = await setUp();
    await services.business.save({ ...DETAILS, address: '' });
    await press();
    expect(await reasons()).toEqual([
      expect.stringContaining('These business details are missing:Mailing address'),
      'Mailing address',
    ]);
    const link = within(area()).getByRole('link', { name: 'Business details in Settings' });
    expect(link.getAttribute('href')).toBe('#/settings');
    expect(services.testEmails.saved).toEqual([]);
    expect(status()).toEqual([]);
    // A correction makes the message go away.
    await services.business.save(DETAILS);
    await press();
    expect(status()).toEqual(WAITING);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names a missing sending account, with a link to Settings', async () => {
    const { services } = await setUp();
    services.senders.chosen = undefined;
    await press();
    expect(await reasons()).toEqual([
      'No sending account is chosen, so nothing can be sent. Choose the account that sends your emails under "Sending account" in Settings. Sending account in Settings',
    ]);
    const link = within(area()).getByRole('link', { name: 'Sending account in Settings' });
    expect(link.getAttribute('href')).toBe('#/settings');
    expect(services.testEmails.saved).toEqual([]);
  });

  it('names a mistake in the template, without the sending account that only does not respond', async () => {
    const { services } = await setUp({ subject: '' });
    services.clock.advanceMinutes(61);
    await press();
    expect(await reasons()).toEqual(['The subject is empty.']);
  });
});
