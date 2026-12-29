import { expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeSenders } from '../../adapters/fakes/fake-senders.ts';
import {
  checkSending,
  chooseSender,
  loadSendingAccounts,
  readSender,
  type Sender,
} from './sending-account.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const clock = new FakeClock();
const now = clock.now();

/** An account that ran this long ago. A negative age is in the future. */
const sender = (id: string, age = 0, change: Partial<Sender> = {}): Sender => ({
  id,
  email: `${id}@example.com`,
  lastRunAt: new Date(now.getTime() - age),
  emailsLeft: 100,
  ...change,
});
const connect = (entries: Sender[], chosen?: string) => {
  const senders = new FakeSenders();
  senders.entries = entries;
  senders.chosen = chosen;
  return { senders, clock };
};

const NONE_CHOSEN = {
  status: 'none-chosen',
  reason: 'No sending account is chosen, so nothing can be sent.',
  nextStep: 'Choose the account that sends your emails under "Sending account" in Settings.',
};
const NOT_CONNECTED = {
  status: 'not-connected',
  reason: 'The chosen sending account is not connected, so nothing can be sent.',
  nextStep:
    'Choose another account under "Sending account" in Settings, or ask the person who set up the Email Console to connect it again.',
};
const NOT_RESPONDING = {
  status: 'not-responding',
  reason: 'The chosen sending account is not responding, so nothing is being sent.',
  nextStep:
    'This can be a short problem. Check that the date and time on this device are right, and look again in an hour. If nothing changes, choose another account in Settings, or ask the person who set up the Email Console for help.',
};

it.each([
  ['now', 0, true],
  ['exactly 60 minutes ago', 60 * MINUTE, true],
  ['just over 60 minutes ago', 60 * MINUTE + 1, false],
  // A clock that is a little wrong is common, and must not stop the owner.
  ['exactly 60 minutes in the future', -60 * MINUTE, true],
  ['just over 60 minutes in the future', -60 * MINUTE - 1, false],
])('EC-042 AC-5: an account that ran %s', async (_name, age, responding) => {
  const ana = sender('ana', age);
  const { accounts } = await loadSendingAccounts(connect([ana]));
  expect(accounts).toEqual([{ sender: ana, chosen: false, responding }]);
});

it.each([
  ['the time of the last run', { lastRunAt: undefined }],
  ['the emails left', { emailsLeft: undefined }],
  ['the address', { email: '' }],
])('EC-042 AC-5: an account without %s is not responding', async (_name, change) => {
  const damaged = sender('ana', 0, change);
  const { accounts } = await loadSendingAccounts(connect([damaged]));
  expect(accounts).toEqual([{ sender: damaged, chosen: false, responding: false }]);
});

it('EC-042: hides accounts not seen for 30 days, unless they are chosen', async () => {
  const entries = [
    sender('young', 30 * DAY - 1),
    sender('old', 30 * DAY),
    sender('older', 31 * DAY),
    sender('future', -31 * DAY),
  ];
  const shown = async (chosen?: string) =>
    (await loadSendingAccounts(connect(entries, chosen))).accounts.map((account) => [
      account.sender.id,
      account.chosen,
    ]);
  expect(await shown()).toEqual([
    ['future', false],
    ['young', false],
  ]);
  expect(await shown('old')).toEqual([
    ['future', false],
    ['old', true],
    ['young', false],
  ]);
});

it('EC-042: sorts by address and never chooses an account by itself', async () => {
  const one = await loadSendingAccounts(connect([sender('ana')]));
  expect(one.accounts.map(({ chosen }) => chosen)).toEqual([false]);
  expect(one.check).toEqual(NONE_CHOSEN);

  const three = await loadSendingAccounts(connect([sender('cleo'), sender('ana'), sender('bea')]));
  expect(three.accounts.map(({ sender: { id } }) => id)).toEqual(['ana', 'bea', 'cleo']);
});

it('EC-042 AC-7: gives each case its own reason and next step', () => {
  const ana = sender('ana', 60 * MINUTE);
  const silent = sender('bea', 60 * MINUTE + 1);
  const all = [ana, silent];
  expect(checkSending(all, undefined, now)).toEqual(NONE_CHOSEN);
  expect(checkSending(all, 'cleo', now)).toEqual(NOT_CONNECTED);
  expect(checkSending(all, 'bea', now)).toEqual({ ...NOT_RESPONDING, sender: silent });
  expect(checkSending(all, 'ana', now)).toEqual({ status: 'ready', sender: ana });
});

it('EC-042: the chosen account stays chosen when it stops responding', async () => {
  const silent = sender('ana', 40 * DAY);
  expect(await loadSendingAccounts(connect([silent], 'ana'))).toEqual({
    accounts: [{ sender: silent, chosen: true, responding: false }],
    check: { ...NOT_RESPONDING, sender: silent },
  });
});

it('EC-042 AC-1: choosing another account leaves only that one chosen', async () => {
  const services = connect([sender('ana'), sender('bea')], 'ana');
  const expected = {
    accounts: [
      { sender: sender('ana'), chosen: false, responding: true },
      { sender: sender('bea'), chosen: true, responding: true },
    ],
    check: { status: 'ready', sender: sender('bea') },
  };
  expect(await chooseSender(services, 'bea')).toEqual({ status: 'chosen', sending: expected });
  expect(services.senders.chosen).toBe('bea');
  expect(await loadSendingAccounts(services)).toEqual(expected);
});

it.each([
  ['not-responding', 'silent'],
  ['not-connected', 'gone'],
])('EC-042 AC-5: refuses an account that is %s by now', async (status, id) => {
  const services = connect([sender('ana'), sender('silent', 61 * MINUTE)], 'ana');
  expect(await chooseSender(services, id)).toEqual({
    status,
    sending: await loadSendingAccounts(services),
  });
  expect(services.senders.chosen).toBe('ana');
});

it('EC-042: reads a complete entry, also with 0 emails left', () => {
  const data = { email: 'ana@example.com', lastRunAt: now, emailsLeft: 0 };
  expect(readSender('ana', data)).toEqual({ id: 'ana', ...data });
});

it('EC-031 AC-6: reads when a limit was reached, but not a damaged part of it', () => {
  const queue = [{ campaignId: 'one', emails: 3 }];
  const read = (limitReached: unknown) => readSender('ana', { limitReached }).limitReached;
  expect(read({ until: now, queue })).toEqual({ until: now, queue });
  expect(read({ until: now, queue: [] })).toEqual({ until: now, queue: [] });
  expect(read({ until: now, dailyLimit: 5, queue })).toEqual({ until: now, dailyLimit: 5, queue });
  expect(read({ until: now, dailyLimit: '5', queue })).toEqual({ until: now, queue });
  for (const damaged of [
    undefined,
    null,
    'yes',
    { queue },
    { until: 'tomorrow', queue },
    { until: now },
    { until: now, queue: 'one' },
    { until: now, queue: [null] },
    { until: now, queue: [...queue, { campaignId: 2, emails: 3 }] },
    { until: now, queue: [{ campaignId: 'one', emails: '3' }] },
  ]) {
    expect(read(damaged)).toBeUndefined();
  }
});

it.each([
  ['nothing', {}],
  ['strange values', { email: 1, lastRunAt: '2026-01-05', emailsLeft: '20' }],
  ['a negative number', { emailsLeft: -1 }],
  ['a part of an email', { emailsLeft: 1.5 }],
])('EC-042: reads an entry with %s without trusting it', (_name, data) => {
  expect(readSender('ana', data)).toEqual({
    id: 'ana',
    email: '',
    lastRunAt: undefined,
    emailsLeft: undefined,
  });
});
