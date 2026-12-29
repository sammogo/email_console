// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import type { HistoryPage as Page } from '../modules/campaigns/campaigns.ts';
import { newCounts, type CampaignCounts } from '../modules/campaigns/counts.ts';
import { createDraft, EMPTY_DRAFT } from '../modules/campaigns/drafts.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { HistoryPage } from './HistoryPage.tsx';

type Fakes = ReturnType<typeof fakeServices>;
const OWNER = 'owner@example.com';

afterEach(cleanup);

/** Confirms a campaign one minute after the last one. */
const confirm = async (services: Fakes, id: string, name = id, confirmedBy = OWNER) => {
  const { campaigns, clock } = services;
  clock.advanceMinutes(1);
  await createDraft(services, { id, createdBy: OWNER }, { ...EMPTY_DRAFT, name });
  await campaigns.startAttempt(id, 'a', () => true);
  await campaigns.finishAttempt(id, 'a', {
    template: { ...EMPTY_TEMPLATE, subject: 'Hello', updatedAt: clock.now() },
    details: { name: 'Example Shop', address: '', email: '', phone: '' },
    counts: newCounts(10),
    pictureCount: 0,
    confirmedBy,
  });
};
const finish = (
  { campaigns }: Fakes,
  id: string,
  counts: Partial<CampaignCounts> = { sent: 10 },
) => {
  campaigns.endSending(id, { ...newCounts(10), ...counts });
};
const confirmMany = async (count: number) => {
  const services = fakeServices();
  for (let number = 1; number <= count; number++) await confirm(services, `c${number}`);
  return services;
};
const open = async (services: Fakes) => {
  services.campaigns.reads = 0;
  render(<HistoryPage services={services} />);
  await act(async () => {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  });
};
const list = () => screen.getByRole('list', { name: 'Campaign history' });
const links = () => within(list()).queryAllByRole('link');
/** The lines of each campaign. */
const rows = () =>
  links().map((link) => [...link.children].map(({ textContent }) => textContent ?? ''));
const names = () => rows().map(([name]) => name);
const more = () => screen.queryByRole('button', { name: 'Show more' });
const timeText = (time: string) =>
  new Date(time).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' });

describe('EC-033: what the history shows', () => {
  it('AC-1: shows the name, both dates, who confirmed it and how many were sent', async () => {
    const services = fakeServices();
    // She has no access any more, and is still shown.
    await confirm(services, 'may', 'May sale', 'former@example.com');
    services.clock.advanceMinutes(24 * 60);
    finish(services, 'may');
    await open(services);
    expect(rows()).toEqual([
      [
        'May sale',
        'Finished',
        '10 sent of 10',
        `Confirmed: ${timeText('2026-01-05T09:01:00.000Z')} by former@example.com`,
        `Finish date: ${timeText('2026-01-06T09:01:00.000Z')}`,
      ],
    ]);
    expect(links()[0]!.getAttribute('href')).toBe('#/campaigns/may');
    const back = screen.getByRole('link', { name: 'Back to Campaigns' });
    expect(back.getAttribute('href')).toBe('#/campaigns');
  });

  it('AC-1: says that a finish date was not saved, and does not make one up', async () => {
    const services = fakeServices();
    await confirm(services, 'may');
    finish(services, 'may');
    delete services.campaigns.frozen('may')!.finishedAt;
    await open(services);
    expect(rows()[0]![4]).toBe('Finish date: Unknown, because it was not saved');
  });

  it('AC-2: shows "Cancelled" and "4 sent" for a campaign that was cancelled', async () => {
    const services = fakeServices();
    await confirm(services, 'may');
    services.campaigns.saveCounts('may', { ...newCounts(10), sent: 4 });
    await services.campaigns.changeStatus('may', ['running'], 'cancelled');
    await open(services);
    expect(rows()[0]!.slice(1, 3)).toEqual(['Cancelled', '4 sent of 10, 6 cancelled']);
    expect(rows()[0]![4]).toBe('Finish date: None, because the campaign was cancelled');
  });

  it('AC-4: starts with the newest, also with equal names, and leaves out what was not confirmed', async () => {
    const services = fakeServices();
    const { campaigns } = services;
    for (const id of ['draft', 'preparing']) {
      await createDraft(services, { id, createdBy: OWNER }, { ...EMPTY_DRAFT, name: id });
    }
    await campaigns.startAttempt('preparing', 'a', () => true);
    await confirm(services, 'one', 'May sale');
    await confirm(services, 'two', '');
    await confirm(services, 'three', 'May sale');
    finish(services, 'one');
    await campaigns.changeStatus('two', ['running'], 'paused');
    await open(services);
    expect(links().map((link) => link.getAttribute('href'))).toEqual([
      '#/campaigns/three',
      '#/campaigns/two',
      '#/campaigns/one',
    ]);
    expect(rows().map(([name, status, , , finished]) => [name, status, finished])).toEqual([
      ['May sale', 'Sending', 'Finish date: Not finished yet'],
      ['Untitled campaign', 'Paused', 'Finish date: Not finished yet'],
      ['May sale', 'Finished', expect.stringContaining('2026')],
    ]);
    expect(rows()[0]![2]).toBe('0 sent of 10, 10 remaining');
  });

  it('does not let "Finished" look like a complete success', async () => {
    const services = fakeServices();
    await confirm(services, 'may');
    finish(services, 'may', { sent: 6, failed: 1, uncertain: 2, skipped: 1 });
    await open(services);
    expect(rows()[0]!.slice(1, 3)).toEqual([
      'Finished',
      '6 sent of 10, 1 failed, 2 uncertain, 1 skipped',
    ]);
  });

  it('AC-6: says that nothing was sent yet, and links to a new campaign', async () => {
    const services = fakeServices();
    await createDraft(services, { id: 'one', createdBy: OWNER }, EMPTY_DRAFT);
    await open(services);
    expect(screen.getByText(/^No campaigns have been sent yet\./)).toBeTruthy();
    const link = screen.getByRole('link', { name: 'New campaign' });
    expect(link.getAttribute('href')).toBe('#/campaigns/new');
    expect(screen.queryByRole('list')).toBeNull();
  });
});

describe('EC-033: damaged entries', () => {
  it('shows a damaged campaign without inventing numbers, dates or a person', async () => {
    const services = fakeServices();
    await confirm(services, 'may', 'May sale', '');
    await confirm(services, 'june');
    services.campaigns.frozen('may')!.confirmedAt = new Date(0);
    finish(services, 'may', { total: 0 });
    await open(services);
    expect(names()).toEqual(['june', 'May sale']);
    expect(rows()[1]!.slice(1, 4)).toEqual([
      'Finished',
      'The saved numbers of this campaign are damaged',
      'Confirmed: Unknown date by an unknown address',
    ]);
  });

  it('says how many entries of all pages cannot be shown', async () => {
    const services = await confirmMany(21);
    services.campaigns.unreadable = 1;
    await open(services);
    const text = () => screen.getByText(/^Campaigns that cannot be shown/).textContent;
    expect(text()).toMatch(/damaged: 1$/);
    await userEvent.click(more()!);
    expect(text()).toMatch(/damaged: 2$/);
    // The message is between the list and the button, and does not stop the focus.
    expect(more()).toBeNull();
    expect(document.activeElement).toBe(list().children[20]);
  });

  it('does not say that nothing was sent when no entry can be shown', async () => {
    const services = fakeServices();
    services.campaigns.unreadable = 1;
    await open(services);
    expect(screen.queryByText(/^No campaigns have been sent/)).toBeNull();
    expect(screen.getByText(/^Campaigns that cannot be shown/)).toBeTruthy();
  });
});

describe('EC-033 AC-5: how much is read', () => {
  it('reads 20 of 60 campaigns, and "Show more" the next 20', async () => {
    const services = await confirmMany(60);
    await open(services);
    expect(services.campaigns.reads).toBe(20);
    expect(names()).toHaveLength(20);
    const button = more()!;
    button.focus();
    await userEvent.keyboard('{Enter}');
    expect(services.campaigns.reads).toBe(40);
    expect(names()).toHaveLength(40);
    // She can press it again.
    expect(document.activeElement).toBe(button);
    await userEvent.keyboard('{Enter}');
    expect(services.campaigns.reads).toBe(60);
    expect(names()).toEqual(Array.from({ length: 60 }, (_, index) => `c${60 - index}`));
    expect(more()).toBeNull();
    // The button is gone, so the keyboard continues at the first new campaign.
    expect(document.activeElement).toBe(list().children[40]);
  });

  it('offers nothing more after exactly 20', async () => {
    const services = await confirmMany(20);
    await open(services);
    expect(names()).toHaveLength(20);
    expect(more()).toBeNull();
  });

  it('keeps the focus on the list when the last page shows no campaign', async () => {
    const services = await confirmMany(1);
    const { campaigns } = await services.campaigns.listHistory();
    const next = () => Promise.resolve<Page>({ campaigns: [], unreadable: 1 });
    vi.spyOn(services.campaigns, 'listHistory').mockResolvedValue({
      ...{ campaigns, unreadable: 0 },
      next,
    });
    await open(services);
    await userEvent.click(more()!);
    expect(more()).toBeNull();
    expect(document.activeElement).toBe(list());
  });

  it('keeps the list when the next page cannot be read, and can try again', async () => {
    const services = await confirmMany(21);
    await open(services);
    services.campaigns.offline = true;
    await userEvent.click(more()!);
    expect(screen.getByRole('alert').textContent).toContain('internet connection');
    expect(names()).toHaveLength(20);
    services.campaigns.offline = false;
    await userEvent.click(more()!);
    expect(names()).toHaveLength(21);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('can try again when the history cannot be read', async () => {
    const services = await confirmMany(1);
    services.campaigns.offline = true;
    await open(services);
    expect(screen.getByRole('alert').textContent).toContain('internet connection');
    expect(screen.queryByText(/^No campaigns have been sent/)).toBeNull();
    services.campaigns.offline = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(names()).toEqual(['c1']);
  });
});
