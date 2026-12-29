// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import type { Sender } from '../modules/sending/sending-account.ts';
import { SendingAccount } from './SendingAccount.tsx';

const FIRST = 'ana@example.com';
const SECOND = 'shop@example.com';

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

/** Two accounts that ran just now, of which the first is chosen. */
const prepare = () => {
  const services = fakeServices();
  const sender = (id: string, email: string): Sender => ({
    id,
    email,
    lastRunAt: services.clock.now(),
    emailsLeft: 100,
  });
  services.senders.entries = [sender('first', FIRST), sender('second', SECOND)];
  services.senders.chosen = 'first';
  return services;
};
const open = async (services: ReturnType<typeof fakeServices>) => {
  render(<SendingAccount services={services} />);
  await screen.findByRole('list', { name: 'Connected Gmail accounts' });
};
/** The texts of each account, without its button. */
const list = () =>
  screen
    .getAllByRole('listitem')
    .map((item) => [...item.querySelectorAll('p')].map(({ textContent }) => textContent));
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => userEvent.click(button(name));
const CONFIRM = 'Send from this account';

it('EC-042 AC-1: marks only the account that was chosen and confirmed', async () => {
  const services = prepare();
  await open(services);
  expect(list()).toEqual([[FIRST, 'Sends your emails'], [SECOND]]);
  expect(screen.getAllByRole('button')).toEqual([button(`Choose ${SECOND}`)]);

  await press(`Choose ${SECOND}`);
  const dialog = screen.getByRole('dialog', { name: 'Send from this account?' });
  expect(within(dialog).getByText(`Your emails will come from ${SECOND}.`)).toBeTruthy();
  expect(dialog.textContent).not.toContain('daily limit');
  expect(services.senders.chosen).toBe('first');

  await press(CONFIRM);
  const expected = [[FIRST], [SECOND, 'Sends your emails']];
  expect(list()).toEqual(expected);
  expect(screen.queryByRole('dialog')).toBeNull();
  const message = screen.getByRole('status');
  expect(message.textContent).toBe(`Your emails now come from ${SECOND}.`);
  // The pressed button is gone, so the keyboard continues at the message.
  expect(document.activeElement).toBe(message);

  cleanup();
  await open(services);
  expect(list()).toEqual(expected);
  expect(services.senders.reads).toBe(9);
});

it('EC-042: changes nothing when she cancels', async () => {
  const services = prepare();
  await open(services);
  await press(`Choose ${SECOND}`);
  await press('Cancel');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
  expect(services.senders.chosen).toBe('first');
});

it('EC-042 AC-2: explains that no account is connected, without any field', async () => {
  render(<SendingAccount services={fakeServices()} />);
  expect(
    await screen.findByText('No Gmail account is connected, so nothing can be sent.'),
  ).toBeTruthy();
  expect(screen.getByText(/connects an account once, by hand/)).toBeTruthy();
  expect(screen.queryByText(/No sending account is chosen/)).toBeNull();
  expect(document.querySelectorAll('input, textarea, select, button')).toHaveLength(0);
});

it('EC-042 AC-5: marks a silent account and does not let her choose it', async () => {
  const services = prepare();
  services.clock.advanceMinutes(61);
  services.senders.entries[0]!.lastRunAt = services.clock.now();
  await open(services);
  expect(list()).toEqual([
    [FIRST, 'Sends your emails'],
    [SECOND, 'Not responding'],
  ]);
  expect(screen.queryByRole('button')).toBeNull();
});

it('EC-042: names an account whose entry is damaged', async () => {
  const services = prepare();
  services.senders.entries[1]!.email = '';
  await open(services);
  expect(list()).toEqual([
    ['Unknown address', 'Not responding'],
    [FIRST, 'Sends your emails'],
  ]);
});

it.each([
  [6, `6 emails are still waiting to be sent. These 6 will also come from ${SECOND}.`],
  [1, `1 email is still waiting to be sent. It will also come from ${SECOND}.`],
  [1400, `1,400 emails are still waiting to be sent. These 1,400 will also come from ${SECOND}.`],
])('EC-042 AC-6: says what happens to %d remaining emails', async (count, text) => {
  const services = prepare();
  services.campaigns.running = [{ total: count + 4, sent: 1, failed: 1, uncertain: 1, skipped: 1 }];
  await open(services);
  expect(services.campaigns.reads).toBe(0);
  await press(`Choose ${SECOND}`);
  expect(
    within(screen.getByRole('dialog')).getByText(
      `${text} The daily limit does not start again, because it counts the emails of all accounts together.`,
    ),
  ).toBeTruthy();
  expect(services.campaigns.reads).toBe(1);
});

const LIMIT =
  'The daily limit does not start again, because it counts the emails of all accounts together.';
const paragraphs = () =>
  [...screen.getByRole('dialog').querySelectorAll('p')].map(({ textContent }) => textContent);

it.each([
  [
    1,
    `1 email belongs to a paused campaign. If you resume it, the email will also come from ${SECOND}. ${LIMIT}`,
  ],
  [
    1200,
    `1,200 emails belong to paused campaigns. If you resume them, these emails will also come from ${SECOND}. ${LIMIT}`,
  ],
])('EC-032: says what happens to %d emails of paused campaigns', async (total, text) => {
  const services = prepare();
  services.campaigns.paused = [{ total, sent: 0, failed: 0, uncertain: 0, skipped: 0 }];
  await open(services);
  await press(`Choose ${SECOND}`);
  expect(paragraphs()).toEqual([`Your emails will come from ${SECOND}.`, text]);
});

it('EC-032: names the emails of paused and running campaigns separately', async () => {
  const services = prepare();
  const counts = { total: 5, sent: 0, failed: 0, uncertain: 0, skipped: 0 };
  services.campaigns.paused = [counts];
  services.campaigns.running = [{ ...counts, sent: 3 }];
  await open(services);
  await press(`Choose ${SECOND}`);
  expect(paragraphs().slice(1)).toEqual([
    expect.stringMatching(/^5 emails belong to paused campaigns\. .*example\.com\. $/),
    expect.stringMatching(/^2 emails are still waiting to be sent\. .* accounts together\.$/),
  ]);
});

it.each([
  ['no account is chosen', undefined, /^No sending account is chosen/, /^Choose the account/],
  [
    'it is not connected',
    'gone',
    /^The chosen sending account is not connected/,
    /^Choose another/,
  ],
])('EC-042 AC-7: warns when %s', async (_name, chosen, reason, nextStep) => {
  const services = prepare();
  services.senders.chosen = chosen;
  await open(services);
  expect(screen.getByText(reason)).toBeTruthy();
  expect(screen.getByText(nextStep)).toBeTruthy();
  expect(list()).toEqual([[FIRST], [SECOND]]);
});

it('EC-042 AC-7: also warns about a missing choice when no account is connected', async () => {
  const services = fakeServices();
  services.senders.chosen = 'gone';
  render(<SendingAccount services={services} />);
  expect(await screen.findByText(/^The chosen sending account is not connected/)).toBeTruthy();
  expect(screen.getByText(/^No Gmail account is connected/)).toBeTruthy();
});

it('EC-042: the chosen account stays chosen with a warning when it stops responding', async () => {
  const services = prepare();
  services.clock.advanceMinutes(61);
  await open(services);
  expect(list()[0]).toEqual([FIRST, 'Sends your emails', 'Not responding']);
  expect(screen.getByText(/^The chosen sending account is not responding/)).toBeTruthy();
});

it.each([
  ['not responding', (services: ReturnType<typeof prepare>) => services.clock.advanceMinutes(61)],
  ['not connected', (services: ReturnType<typeof prepare>) => services.senders.entries.pop()],
])('EC-042: refuses an account that is %s by now', async (problem, change) => {
  const services = prepare();
  await open(services);
  await press(`Choose ${SECOND}`);
  change(services);
  await press(CONFIRM);
  expect(screen.getByRole('alert').textContent).toBe(
    `This account was not chosen, because it is ${problem} any more.`,
  );
  expect(services.senders.chosen).toBe('first');
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('EC-042: explains a lost connection while loading, asking and choosing', async () => {
  const services = prepare();
  services.senders.offline = true;
  render(<SendingAccount services={services} />);
  expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
  services.senders.offline = false;
  await press('Try again');
  await screen.findByRole('list');

  services.campaigns.offline = true;
  await press(`Choose ${SECOND}`);
  expect(screen.getByRole('alert').textContent).toContain('internet connection');
  expect(screen.queryByRole('dialog')).toBeNull();

  services.campaigns.offline = false;
  await press(`Choose ${SECOND}`);
  services.senders.offline = true;
  await press(CONFIRM);
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByRole('alert').textContent).toContain('internet connection');
  expect(services.senders.chosen).toBe('first');
});
