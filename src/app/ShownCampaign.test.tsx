// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import type { RecipientResult, ResultStatus } from '../modules/campaigns/campaigns.ts';
import { controlCampaign } from '../modules/campaigns/control.ts';
import { newCounts, type CampaignCounts } from '../modules/campaigns/counts.ts';
import { createDraft, EMPTY_DRAFT } from '../modules/campaigns/drafts.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { EditCampaignPage } from './CampaignPage.tsx';

const ID = 'one';
type Fakes = ReturnType<typeof fakeServices>;

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

/** A campaign that is being sent by an account that ran just now. */
const setUp = async (counts: CampaignCounts) => {
  const services = fakeServices();
  const { campaigns, senders, clock } = services;
  senders.entries = [
    { id: 'shop', email: 'shop@example.com', lastRunAt: clock.now(), emailsLeft: 90 },
  ];
  senders.chosen = 'shop';
  const created = { id: ID, createdBy: 'owner@example.com' };
  await createDraft(services, created, { ...EMPTY_DRAFT, name: 'May sale' });
  await campaigns.startAttempt(ID, 'a', () => true);
  await campaigns.finishAttempt(ID, 'a', {
    template: { ...EMPTY_TEMPLATE, subject: 'Hello', updatedAt: clock.now() },
    details: { name: 'Example Shop', address: '', email: '', phone: '' },
    counts,
    pictureCount: 0,
    confirmedBy: 'owner@example.com',
  });
  campaigns.reads = 0;
  return services;
};
/** Lets everything finish that only waits for an answer of a fake. */
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  });
const open = async (services: Fakes) => {
  const result = render(
    <EditCampaignPage services={services} account="owner@example.com" id={ID} />,
  );
  await settle();
  return result;
};
const openWith = async (counts: Partial<CampaignCounts> = {}) => {
  const services = await setUp({ ...newCounts(10), ...counts });
  await open(services);
  return services;
};
type Followed = 'campaigns' | 'senders' | 'dailyLimit';
/** Tells the open page about a change. */
const tell = async (services: Fakes, ...names: Followed[]) => {
  act(() => {
    for (const name of names) services[name].watching.tell();
  });
  await settle();
};
const setOffline = async (services: Fakes, offline: boolean) => {
  const names = ['campaigns', 'senders', 'dailyLimit'] as const;
  for (const name of names) services[name].offline = offline;
  await tell(services, ...names);
};
const readsOf = ({ campaigns, senders, dailyLimit, customers }: Fakes) =>
  campaigns.reads + senders.reads + dailyLimit.reads + customers.reads;
const watchers = ({ campaigns, senders, dailyLimit }: Fakes) =>
  [campaigns, senders, dailyLimit].map(({ watching }) => watching.count);

const numbers = () =>
  [...screen.getByRole('list', { name: 'Progress' }).children].map((item) => item.textContent);
const alerts = () => screen.queryAllByRole('alert').map(({ textContent }) => textContent);
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const toggle = (label: string) => userEvent.click(screen.getByText(label, { selector: 'summary' }));
const rows = (status: ResultStatus) =>
  within(screen.getByRole('list', { name: `Customers: ${status}` }))
    .queryAllByRole('listitem')
    .map((item) => [...item.children].map(({ textContent }) => textContent));
const person = (name: string, reason?: string): RecipientResult => ({
  id: name,
  email: `${name}@example.com`,
  firstName: name,
  lastName: 'Example',
  reason,
});
const people = (count: number) =>
  Array.from({ length: count }, (_, index) => person(`c${1000 + index}`, 'tried-3-times'));

const LOST = /^The Email Console cannot be reached right now, so this page may be out of date/;
const LIMIT = /^The daily limit is reached, so no emails are being sent right now\./;
const SILENT = /^Sending has stopped\. The chosen sending account is not responding/;

it.each([
  ['', true],
  ['owner@example.com', false],
])('EC-035: a cancelled campaign that was confirmed by "%s"', async (confirmedBy, isUnknown) => {
  const services = await setUp(newCounts(isUnknown ? 0 : 1));
  services.campaigns.frozen(ID)!.confirmedBy = confirmedBy;
  await controlCampaign(services.campaigns, ID, 'cancel');
  await open(services);
  const count = (text: RegExp) => screen.queryAllByText(text).length;
  expect(count(/^This campaign comes from a backup .+ still being prepared\./)).toBe(+isUnknown);
  expect(count(/^The email and its recipients stay as you confirmed them\./)).toBe(+!isUnknown);
  expect(alerts()).toEqual([]);
});

describe('EC-031 AC-1, AC-2: the numbers', () => {
  it('AC-1: shows each number and what remains', async () => {
    await openWith({ sent: 4, failed: 1, uncertain: 1, skipped: 1 });
    expect(numbers()).toEqual(['4 sent', '1 failed', '1 uncertain', '1 skipped', '3 remaining']);
    expect(alerts()).toEqual([]);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('AC-2: follows each change until it is finished, and stops when the page closes', async () => {
    const services = await setUp({ ...newCounts(1400), sent: 1000 });
    const { unmount } = await open(services);
    expect(numbers()[0]).toBe('1,000 sent');
    services.campaigns.saveCounts(ID, { ...newCounts(1400), sent: 1001 });
    await tell(services, 'campaigns');
    expect(numbers()).toEqual([
      '1,001 sent',
      '0 failed',
      '0 uncertain',
      '0 skipped',
      '399 remaining',
    ]);
    expect(watchers(services)).toEqual([1, 2, 0]);
    services.campaigns.endSending(ID, { ...newCounts(1400), sent: 1400 });
    await tell(services, 'campaigns');
    expect(screen.getByText('All emails were sent.')).toBeTruthy();
    // How the account is no longer matters.
    expect(watchers(services)).toEqual([1, 0, 0]);
    unmount();
    expect(watchers(services)).toEqual([0, 0, 0]);
  });

  it('shows a problem of the pictures as soon as the job saves it', async () => {
    const services = await openWith();
    services.campaigns.stopSending(ID, 'damaged-pictures');
    await tell(services, 'campaigns');
    expect(alerts()).toEqual([
      expect.stringMatching(/^Sending has stopped, because a picture of this campaign is missing/),
    ]);
  });

  it.each<[Partial<CampaignCounts>, RegExp]>([
    [{ sent: 9, uncertain: 1 }, /^Finished, but not every email was certainly sent\./],
    [{ sent: 9, skipped: 1 }, /^All emails were sent, except to the customers who were skipped/],
    [{ skipped: 10 }, /^Finished, but no email was sent\. Open the numbers below to see why\./],
    [{ failed: 9, uncertain: 1 }, /^Finished, but it is not certain that any email was sent\./],
  ])('says honestly how a campaign with %j ended', async (counts, text) => {
    const services = await setUp(newCounts(10));
    services.campaigns.endSending(ID, { ...newCounts(10), ...counts });
    await open(services);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText('All emails were sent.')).toBeNull();
    expect(alerts()).toEqual([]);
  });

  it('EC-033: explains what "failed" and "uncertain" mean when not all emails were sent', async () => {
    const services = await setUp(newCounts(10));
    services.campaigns.endSending(ID, { ...newCounts(10), sent: 8, failed: 1, uncertain: 1 });
    await open(services);
    expect(
      screen.getByText(
        'Finished, but not every email was certainly sent. A failed email was not sent, and an uncertain one may have arrived. Open the numbers below to see which customers and why.',
      ),
    ).toBeTruthy();
  });

  it('does not say that nothing was sent when the saved numbers are damaged', async () => {
    const services = await setUp(newCounts(10));
    services.campaigns.endSending(ID, newCounts(0));
    await open(services);
    expect(alerts()).toEqual([expect.stringContaining('numbers of this campaign are damaged')]);
    expect(screen.queryByText(/no email was sent/)).toBeNull();
    cleanup();
    services.campaigns.saveCounts(ID, { ...newCounts(10), sent: 11 });
    await open(services);
    expect(alerts()).toEqual([expect.stringContaining('numbers of this campaign are damaged')]);
  });

  it('asks her to check again when the campaign is not confirmed any more', async () => {
    const services = await openWith({ sent: 1 });
    const read = vi.spyOn(services.campaigns, 'watchCampaign');
    read.mockImplementation((_id, { onValue }) => {
      onValue(undefined, true);
      return () => {};
    });
    cleanup();
    await open(services);
    expect(alerts()).toEqual([expect.stringContaining('The status of this campaign has changed')]);
    expect(screen.queryByRole('list')).toBeNull();
    read.mockRestore();
    await press('Check again');
    await settle();
    expect(numbers()[0]).toBe('1 sent');
    expect(alerts()).toEqual([]);
  });
});

describe('EC-031 AC-3, AC-4: the customers behind a number', () => {
  it('AC-3: shows them with a plain reason for each code, and closes again', async () => {
    const services = await setUp({ ...newCounts(20), failed: 3, uncertain: 2, skipped: 5 });
    services.campaigns.results = {
      failed: [
        person('ana', 'cannot-be-built'),
        person('bea', 'refused-by-gmail'),
        person('cleo', 'tried-3-times'),
      ],
      uncertain: [person('dora', 'run-stopped'), person('emma', 'unknown-answer')],
      skipped: [
        person('fay', 'unsubscribed'),
        person('gia', 'bounced'),
        person('hana', 'customer-gone'),
        person('ida'),
        { ...person('jo', 'constructor'), email: '' },
      ],
    };
    await open(services);
    expect(services.campaigns.resultReads).toEqual([]);
    await toggle('3 failed');
    await settle();
    expect(screen.getByText(/^These customers did not get the email\./)).toBeTruthy();
    expect(rows('failed')).toEqual([
      ['ana Example ana@example.com', expect.stringContaining('could not be made')],
      ['bea Example bea@example.com', expect.stringContaining('Gmail refused the email')],
      ['cleo Example cleo@example.com', expect.stringContaining('each of the 3 times')],
    ]);
    await toggle('5 skipped');
    await settle();
    const unknown = 'The reason was not saved, or this page does not know it.';
    expect(rows('skipped')).toEqual([
      ['fay Example fay@example.com', 'Unsubscribed before this email was sent.'],
      ['gia Example gia@example.com', expect.stringContaining('marked as bounced')],
      ['hana Example hana@example.com', expect.stringContaining('Deleted from your customers')],
      ['ida Example ida@example.com', unknown],
      ['Unknown address', unknown],
    ]);
    await toggle('2 uncertain');
    await settle();
    expect(rows('uncertain').map(([, reason]) => reason)).toEqual([
      'Sending was interrupted before the result could be saved.',
      'Gmail did not clearly say whether the email was sent.',
    ]);
    await toggle('3 failed');
    expect(screen.queryByRole('list', { name: 'Customers: failed' })).toBeNull();
    expect(services.campaigns.resultReads).toEqual([3, 5, 2]);
  });

  it('EC-045 AC-8: shows "Deleted customer" and unchanged numbers', async () => {
    const services = await setUp({ ...newCounts(20), sent: 17, failed: 1, skipped: 2 });
    const erased = { email: '', firstName: '', lastName: '', isErased: true as const };
    services.campaigns.results = {
      failed: [{ ...person('ana', 'refused-by-gmail'), ...erased }],
      skipped: [{ ...person('bea', 'customer-deleted'), ...erased }, person('cleo', 'bounced')],
    };
    await open(services);
    expect(numbers()).toEqual([
      ...['17 sent', '1 failed', '0 uncertain', '2 skipped', '0 remaining'],
    ]);
    await toggle('1 failed');
    await settle();
    expect(rows('failed')).toEqual([
      ['Deleted customer', expect.stringContaining('Gmail refused the email')],
    ]);
    await toggle('2 skipped');
    await settle();
    expect(rows('skipped')).toEqual([
      ['Deleted customer', 'Customer deleted before this email was sent.'],
      ['cleo Example cleo@example.com', expect.stringContaining('marked as bounced')],
    ]);
  });

  it('AC-4: says that an uncertain email may have arrived and is not sent again', async () => {
    const services = await setUp({ ...newCounts(10), uncertain: 1 });
    services.campaigns.results = { uncertain: [person('ana', 'run-stopped')] };
    await open(services);
    await toggle('1 uncertain');
    expect(
      screen.getByText(
        'It is not certain whether these customers got the email. It may have arrived, and it will not be sent again automatically. If it is important, contact them yourself.',
      ),
    ).toBeTruthy();
  });

  it('AC-7: reads 50 at a time, and nobody twice', async () => {
    const services = await setUp({ ...newCounts(1400), failed: 120 });
    services.campaigns.results = { failed: people(120) };
    await open(services);
    await toggle('120 failed');
    await settle();
    expect(rows('failed')).toHaveLength(50);
    await press('Show more');
    expect(rows('failed')).toHaveLength(100);
    await press('Show more');
    expect(new Set(rows('failed').map(([name]) => name)).size).toBe(120);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(services.campaigns.resultReads).toEqual([50, 50, 20]);
  });

  it('offers no other page after exactly 50, and says when some are missing', async () => {
    const services = await setUp({ ...newCounts(1400), failed: 50 });
    services.campaigns.results = { failed: people(50) };
    await open(services);
    await toggle('50 failed');
    await settle();
    expect(rows('failed')).toHaveLength(50);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(screen.queryByText(/could not be found/)).toBeNull();
    expect(services.campaigns.resultReads).toEqual([50]);
    cleanup();
    services.campaigns.saveCounts(ID, { ...newCounts(1400), failed: 52 });
    await open(services);
    await toggle('52 failed');
    await settle();
    await press('Show more');
    expect(screen.getByText('Customers who could not be found: 2')).toBeTruthy();
  });

  it('does not show an empty list without a word when nobody is found', async () => {
    await openWith({ uncertain: 1 });
    await toggle('1 uncertain');
    await settle();
    expect(rows('uncertain')).toEqual([]);
    expect(screen.getByText('Customers who could not be found: 1')).toBeTruthy();
  });

  it('offers to update the open list when the number changes, without reading by itself', async () => {
    const services = await setUp({ ...newCounts(10), failed: 1 });
    services.campaigns.results = { failed: people(1) };
    await open(services);
    await toggle('1 failed');
    await settle();
    services.campaigns.results = { failed: people(2) };
    services.campaigns.saveCounts(ID, { ...newCounts(10), failed: 2 });
    await tell(services, 'campaigns');
    expect(numbers()[1]).toMatch(/^2 failed/);
    expect(rows('failed')).toHaveLength(1);
    expect(services.campaigns.resultReads).toEqual([1]);
    await press('Update the list');
    await settle();
    expect(rows('failed')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Update the list' })).toBeNull();
  });

  it('does not look empty when the customers cannot be read', async () => {
    const services = await setUp({ ...newCounts(10), failed: 1 });
    services.campaigns.results = { failed: people(1) };
    await open(services);
    services.campaigns.offline = true;
    await toggle('1 failed');
    await settle();
    expect(alerts()).toEqual([expect.stringContaining('internet connection')]);
    expect(screen.queryByRole('list', { name: 'Customers: failed' })).toBeNull();
    services.campaigns.offline = false;
    await press('Try again');
    await settle();
    expect(rows('failed')).toHaveLength(1);
  });
});

/** Opens a page whose timers a test can move, together with the clock. */
const openWithTime = async (services: Fakes) => {
  vi.useFakeTimers();
  await open(services);
  return async (minutes: number) => {
    for (let half = 0; half < minutes * 2; half++) {
      services.clock.advanceMinutes(0.5);
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
    }
    await settle();
  };
};

describe('EC-031 AC-5: when sending has stopped', () => {
  it('says that no account is chosen, until she chooses one on another device', async () => {
    const services = await setUp(newCounts(10));
    services.senders.chosen = undefined;
    await open(services);
    expect(alerts()).toEqual([
      'Sending has stopped. No sending account is chosen, so nothing can be sent. Choose the account that sends your emails under "Sending account" in Settings. Sending account in Settings',
    ]);
    const link = screen.getByRole('link', { name: 'Sending account in Settings' });
    expect(link.getAttribute('href')).toBe('#/settings');
    services.senders.chosen = 'shop';
    await tell(services, 'senders');
    expect(alerts()).toEqual([]);
    services.senders.chosen = 'gone';
    await tell(services, 'senders');
    await settle();
    expect(alerts()).toEqual([
      expect.stringContaining('The chosen sending account is not connected'),
    ]);
  });

  it('warns after 60 minutes while the page stays open, without reading, until the next run', async () => {
    const services = await setUp(newCounts(10));
    const pass = await openWithTime(services);
    const before = readsOf(services);
    await pass(60);
    expect(alerts()).toEqual([]);
    await pass(0.5);
    expect(alerts()).toEqual([expect.stringMatching(SILENT)]);
    await pass(300);
    expect(readsOf(services)).toBe(before);
    services.senders.entries[0]!.lastRunAt = services.clock.now();
    await tell(services, 'senders');
    expect(alerts()).toEqual([]);
  });

  it('does not warn about a finished campaign', async () => {
    const services = await setUp(newCounts(10));
    services.senders.chosen = undefined;
    services.campaigns.endSending(ID, { ...newCounts(10), sent: 10 });
    await open(services);
    expect(alerts()).toEqual([]);
    expect(services.senders.reads).toBe(0);
  });

  it('waits a moment after the device slept, because the last run may only seem old', async () => {
    const services = await setUp(newCounts(10));
    const pass = await openWithTime(services);
    services.clock.advanceMinutes(600);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(alerts()).toEqual([]);
    await pass(0.5);
    expect(alerts()).toEqual([expect.stringMatching(SILENT)]);
  });
});

describe('EC-031 AC-6: when the daily limit is reached', () => {
  /** Reached now, and free again in 24 hours, on January 6. */
  const reachLimit = ({ senders, clock }: Fakes, others = 0) => {
    const until = new Date(clock.now().getTime() + 24 * 60 * 60_000);
    const queue = [
      { campaignId: 'other', emails: others },
      { campaignId: ID, emails: 150 },
    ];
    senders.entries[0]!.limitReached = { until, queue };
  };

  it('says when sending continues, and the new date, which follows the limit', async () => {
    const services = await setUp({ ...newCounts(250), sent: 100 });
    reachLimit(services);
    await open(services);
    expect(screen.getByRole('status').textContent).toBe(
      'The daily limit is reached, so no emails are being sent right now. Sending continues by itself within 24 hours.',
    );
    const reported = screen.getByText(/^Reported by the sending account on January 5, 2026/);
    const time = services.clock.now().toLocaleTimeString('en-US', { timeStyle: 'short' });
    expect(reported.textContent).toContain(time);
    expect(screen.getByText(/^Expected finish/).textContent).toBe(
      'Expected finish: Wednesday, January 7, 2026. This is an estimate, with at most 100 emails per day.',
    );
    services.dailyLimit.saved = 1;
    await tell(services, 'dailyLimit');
    expect(screen.getByText(/^Expected finish/).textContent).toContain('at most 1 email per day.');
    services.dailyLimit.saved = 150;
    await tell(services, 'dailyLimit');
    expect(screen.getByText(/^Expected finish/).textContent).toContain('Tuesday, January 6, 2026');
    expect(alerts()).toEqual([]);
  });

  it('claims nothing after she changed the limit, until the job reports again', async () => {
    const services = await setUp({ ...newCounts(250), sent: 100 });
    reachLimit(services);
    const { limitReached } = services.senders.entries[0]!;
    limitReached!.dailyLimit = 100;
    await open(services);
    expect(screen.getByText(LIMIT)).toBeTruthy();
    services.dailyLimit.saved = 200;
    await tell(services, 'dailyLimit');
    expect(screen.queryByText(LIMIT)).toBeNull();
    expect(screen.queryByText(/^Expected finish/)).toBeNull();
    expect(alerts()).toEqual([]);
    services.senders.entries[0]!.limitReached = { ...limitReached!, dailyLimit: 200 };
    await tell(services, 'senders');
    expect(screen.getByText(LIMIT)).toBeTruthy();
    expect(screen.getByText(/^Expected finish/).textContent).toContain('at most 200 emails');
  });

  it('claims nothing when emails were sent after the report', async () => {
    const services = await setUp({ ...newCounts(250), sent: 100 });
    reachLimit(services);
    await open(services);
    expect(screen.getByText(LIMIT)).toBeTruthy();
    services.campaigns.saveCounts(ID, { ...newCounts(250), sent: 101 });
    await tell(services, 'campaigns');
    expect(numbers()[0]).toBe('101 sent');
    expect(screen.queryByText(LIMIT)).toBeNull();
  });

  it.each([
    [51, 'January 8, 2026', ' It includes 51 emails of other campaigns that are sent first.'],
    [1, 'January 7, 2026', ' It includes 1 email of other campaigns that is sent first.'],
  ])('includes %i emails of campaigns that come first', async (others, date, text) => {
    const services = await setUp({ ...newCounts(250), sent: 100 });
    reachLimit(services, others);
    await open(services);
    const shown = screen.getByText(/^Expected finish/).textContent;
    expect(shown).toContain(date);
    expect(shown.endsWith(text)).toBe(true);
  });

  it('goes away after that time while the page stays open, without reading', async () => {
    const services = await setUp({ ...newCounts(250), sent: 100 });
    reachLimit(services);
    services.senders.entries[0]!.limitReached!.until = new Date('2026-01-05T09:30:00.000Z');
    const pass = await openWithTime(services);
    const before = readsOf(services);
    await pass(29);
    expect(screen.getByText(LIMIT)).toBeTruthy();
    await pass(1);
    expect(screen.queryByText(LIMIT)).toBeNull();
    expect(readsOf(services)).toBe(before);
  });

  it('keeps the message when only the date cannot be worked out', async () => {
    const services = await setUp({ ...newCounts(250), sent: 100 });
    reachLimit(services);
    services.dailyLimit.offline = true;
    await open(services);
    expect(screen.getByText(LIMIT)).toBeTruthy();
    expect(alerts()).toEqual([expect.stringContaining('internet connection')]);
    expect(screen.queryByText(/^Expected finish/)).toBeNull();
    services.dailyLimit.offline = false;
    await press('Try again');
    await settle();
    expect(screen.getByText(/^Expected finish/)).toBeTruthy();
  });
});

describe('EC-031 AC-7: how much is read', () => {
  it('reads at most 5 documents to open 1,400 recipients, and nothing without changes', async () => {
    const services = await setUp({ ...newCounts(1400), sent: 100, failed: 80 });
    services.campaigns.results = { failed: people(80) };
    services.senders.entries[0]!.limitReached = {
      until: new Date('2026-01-06T09:00:00.000Z'),
      queue: [{ campaignId: ID, emails: 1220 }],
    };
    const pass = await openWithTime(services);
    expect(screen.getByText(/^Expected finish/)).toBeTruthy();
    // The campaign twice, the choice, the account and the daily limit.
    expect(readsOf(services)).toBe(5);
    expect(services.campaigns.resultReads).toEqual([]);
    await pass(180);
    expect(readsOf(services)).toBe(5);
  });
});

describe('EC-031: without a connection', () => {
  it('keeps the numbers, says that they may be old, and claims nothing about the account', async () => {
    const services = await setUp({ ...newCounts(10), sent: 4 });
    const pass = await openWithTime(services);
    await setOffline(services, true);
    expect(screen.getByRole('status').textContent).toMatch(LOST);
    expect(numbers()[0]).toBe('4 sent');
    await pass(90);
    expect(alerts()).toEqual([]);
    services.senders.entries[0]!.lastRunAt = services.clock.now();
    services.campaigns.saveCounts(ID, { ...newCounts(10), sent: 5 });
    await setOffline(services, false);
    expect(screen.queryByText(LOST)).toBeNull();
    expect(numbers()[0]).toBe('5 sent');
    expect(alerts()).toEqual([]);
  });

  it('says nothing about the choice when only that is out of date', async () => {
    const services = await setUp(newCounts(10));
    services.senders.chosen = undefined;
    await open(services);
    expect(alerts()).toHaveLength(1);
    services.senders.offline = true;
    await tell(services, 'senders');
    expect(alerts()).toEqual([]);
  });

  it('says nothing about an account whose last known run is out of date', async () => {
    const services = await setUp(newCounts(10));
    vi.spyOn(services.senders, 'watchSender').mockImplementation((_id, { onValue }) => {
      onValue({ ...services.senders.entries[0]!, lastRunAt: new Date(0) }, false);
      return () => {};
    });
    await open(services);
    expect(numbers()[4]).toBe('10 remaining');
    expect(alerts()).toEqual([]);
  });

  it('shows no numbers when the page cannot be opened, and can try again', async () => {
    const services = await setUp({ ...newCounts(10), sent: 4 });
    services.campaigns.offline = true;
    await open(services);
    expect(alerts()).toEqual([expect.stringContaining('internet connection')]);
    expect(document.body.textContent).not.toMatch(/does not exist|sent/);
    services.campaigns.offline = false;
    await press('Try again');
    await settle();
    expect(numbers()[0]).toBe('4 sent');
  });

  it('names the free limit when that is why the page cannot be opened', async () => {
    const services = await setUp(newCounts(10));
    services.campaigns.offline = true;
    vi.spyOn(services.customers, 'count').mockRejectedValue(fakeError('resource-exhausted'));
    await open(services);
    expect(alerts()).toEqual([expect.stringContaining('free limit is used up')]);
  });

  it('shows no old numbers when following the campaign fails, and reads it again', async () => {
    const services = await setUp({ ...newCounts(10), sent: 4 });
    const watch = vi.spyOn(services.campaigns, 'watchCampaign');
    watch.mockImplementationOnce((_id, { onError }) => {
      onError(fakeError('permission-denied'));
      return () => {};
    });
    await open(services);
    expect(alerts()).toEqual([expect.stringContaining('not allowed to do this')]);
    expect(screen.queryByRole('list')).toBeNull();
    await press('Try again');
    await settle();
    expect(numbers()[0]).toBe('4 sent');
  });

  it.each(['watchChosenId', 'watchSender'] as const)(
    'shows the numbers when only %s fails, and can try that again',
    async (name) => {
      const services = await setUp({ ...newCounts(10), sent: 4 });
      const watch = vi.spyOn(services.senders, name);
      watch.mockImplementationOnce((...values: unknown[]) => {
        (values.at(-1) as { onError: (error: unknown) => void }).onError(fakeError('unavailable'));
        return () => {};
      });
      await open(services);
      expect(alerts()).toEqual([expect.stringContaining('internet connection')]);
      expect(numbers()[0]).toBe('4 sent');
      await press('Try again');
      await settle();
      expect(alerts()).toEqual([]);
      expect(watch).toHaveBeenCalledTimes(2);
    },
  );
});
