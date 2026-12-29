// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { controlCampaign } from '../modules/campaigns/control.ts';
import { newCounts, type CampaignCounts } from '../modules/campaigns/counts.ts';
import { createDraft, EMPTY_DRAFT } from '../modules/campaigns/drafts.ts';
import { addCustomer } from '../modules/contacts/customers.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { HomePage } from './HomePage.tsx';

const OWNER = 'owner@example.com';
const NOTHING_LEAVES = /nothing is (being )?sent|no (campaign|emails?) (is|are) being sent/i;
const DETAILS = { name: 'Example Shop', address: '1 Main Street', email: '', phone: '555 0100' };
let services: ReturnType<typeof fakeServices>;
beforeEach(() => {
  services = fakeServices();
});
afterEach(cleanup);

const chooseAccount = (minutesAgo = 0) => {
  const lastRunAt = new Date(services.clock.now().getTime() - minutesAgo * 60_000);
  services.senders.entries = [{ id: 'shop', email: 'shop@example.com', lastRunAt, emailsLeft: 50 }];
  services.senders.chosen = 'shop';
};
const confirm = async (id: string, counts: CampaignCounts, name = `Sale ${id}`) => {
  services.clock.advanceMinutes(1);
  const { campaigns, clock } = services;
  await createDraft(services, { id, createdBy: OWNER }, { ...EMPTY_DRAFT, name });
  await campaigns.startAttempt(id, 'a', () => true);
  await campaigns.finishAttempt(id, 'a', {
    template: { ...EMPTY_TEMPLATE, updatedAt: clock.now() },
    details: DETAILS,
    counts,
    pictureCount: 0,
    confirmedBy: OWNER,
  });
};
const items = async (name: string) =>
  within(await screen.findByRole('list', { name })).getAllByRole('listitem');
const texts = async (name: string) => (await items(name)).map(({ textContent }) => textContent);
const longDate = (days: number) => {
  const now = services.clock.now();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return date.toLocaleDateString('en-US', { dateStyle: 'full' });
};

describe('EC-037: the steps', () => {
  it('AC-1, AC-3: shows five steps with their screens, and marks the first as next', async () => {
    render(<HomePage services={services} />);
    expect(await texts('Next steps')).toEqual([
      'Enter business detailsNext',
      'Add customers',
      'Create a template',
      'Choose the sending account',
      'Send a campaign',
    ]);
    const all = await items('Next steps');
    const marked = all.map((item) => item.getAttribute('aria-current'));
    expect(marked).toEqual(['step', null, null, null, null]);
    const links = screen.getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Enter business details', '#/settings'],
      ['Add customers', '#/customers'],
      ['Create a template', '#/templates'],
      ['Choose the sending account', '#/settings'],
      ['Send a campaign', '#/campaigns'],
    ]);
  });

  it('AC-2: ticks what is done, and marks the first open step as next', async () => {
    await services.business.save(DETAILS);
    await addCustomer(services, { email: 'ana@example.com', firstName: 'Ana', lastName: '' });
    chooseAccount();
    render(<HomePage services={services} />);
    expect(await texts('Next steps')).toEqual([
      'Enter business details✓ Done',
      'Add customers✓ Done',
      'Create a templateNext',
      'Choose the sending account✓ Done',
      'Send a campaign',
    ]);
  });

  it('names the clock before choosing an account, because Settings does not', async () => {
    await services.business.save(DETAILS);
    await addCustomer(services, { email: 'ana@example.com', firstName: 'Ana', lastName: '' });
    await services.templates.add({ ...EMPTY_TEMPLATE, id: 'one', updatedAt: new Date(0) }, []);
    render(<HomePage services={services} />);
    expect((await texts('Next steps'))[3]).toBe(
      'Choose the sending accountNextIf every account in Settings says “Not responding”, check first that the date and time on this device are right.',
    );
  });

  it('keeps a silent account ticked, and advises to check the clock', async () => {
    chooseAccount(120);
    render(<HomePage services={services} />);
    expect((await texts('Next steps'))[3]).toMatch(
      /^Choose the sending account✓ DoneThe chosen sending account is not responding.*Check that the date and time on this device are right/,
    );
  });
});

describe('EC-037 AC-4: running campaigns', () => {
  it('shows the progress and the expected finish date', async () => {
    chooseAccount();
    await confirm('may', { total: 1400, sent: 150, failed: 2, uncertain: 0, skipped: 48 });
    render(<HomePage services={services} />);
    expect(await texts('Current campaigns')).toEqual([
      `Sale may150 of 1,400 sent, 2 failed, 48 skipped, 1,200 waitingExpected finish: ${longDate(11)}. This is an estimate, with at most 100 emails per day.`,
    ]);
    expect(screen.getByRole('heading', { name: 'Current campaign' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sale may' }).getAttribute('href')).toBe(
      '#/campaigns/may',
    );
    expect(screen.getByText(/^These numbers are from January 5, 2026/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Next steps' })).toBeNull();
    expect(screen.queryByText(/There can be more campaigns/)).toBeNull();
  });

  it('shows two campaigns, also one that has a problem or no name', async () => {
    chooseAccount();
    services.dailyLimit.saved = 1;
    await confirm('may', newCounts(2), '');
    await confirm('june', newCounts(2));
    services.campaigns.stopSending('june', 'damaged-pictures');
    render(<HomePage services={services} />);
    expect(await texts('Current campaigns')).toEqual([
      `Untitled campaign0 of 2 sent, 2 waitingExpected finish: ${longDate(1)}. This is an estimate, with at most 1 email per day.`,
      'Sale june0 of 2 sent, 2 waitingThis campaign has a problem, so its remaining emails are not being sent. Open it to see what to do.',
    ]);
    expect(screen.getByRole('heading', { name: 'Current campaigns' })).toBeTruthy();
  });

  it('says why sending has stopped, and promises no date', async () => {
    await confirm('may', newCounts(2));
    render(<HomePage services={services} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Sending has stopped. No sending account is chosen, so nothing can be sent. Choose the account that sends your emails under "Sending account" in Settings. Sending account in Settings',
    );
    expect(within(alert).getByRole('link').getAttribute('href')).toBe('#/settings');
    expect(await texts('Current campaigns')).toEqual([
      'Sale may0 of 2 sent, 2 waitingThere is no expected finish date while sending is stopped.',
    ]);
  });

  it('says when the daily limit is reached', async () => {
    await confirm('may', newCounts(2));
    chooseAccount();
    const until = services.clock.now();
    until.setHours(until.getHours() + 1);
    services.senders.entries[0]!.limitReached = {
      until,
      queue: [{ campaignId: 'may', emails: 2 }],
    };
    render(<HomePage services={services} />);
    expect((await texts('Current campaigns'))[0]).toMatch(
      /The daily limit is reached, so no emails are being sent right now\. Sending continues by itself within 24 hours\.Expected finish: /,
    );
  });

  it('leads to all campaigns when there can be more', async () => {
    chooseAccount();
    for (let id = 1; id <= 8; id++) await confirm(`${id}`, newCounts(1));
    render(<HomePage services={services} />);
    expect(await items('Current campaigns')).toHaveLength(7);
    expect(screen.getByRole('link', { name: 'See all campaigns' }).getAttribute('href')).toBe(
      '#/campaigns',
    );
  });
});

describe('EC-037 AC-4: paused campaigns', () => {
  const PAUSED =
    'This campaign waits until you resume it. If an email was just being sent when you paused, that one can still arrive.';

  it('shows its numbers, no date, and nothing about the account', async () => {
    await confirm('may', { ...newCounts(10), sent: 4 });
    await controlCampaign(services.campaigns, 'may', 'pause');
    render(<HomePage services={services} />);
    expect(await texts('Current campaigns')).toEqual([
      `Sale mayPaused4 of 10 sent, 6 waiting${PAUSED}`,
    ]);
    expect(screen.getByRole('heading', { name: 'Current campaign' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent).not.toMatch(NOTHING_LEAVES);
  });

  it('comes after a running one, for which the account matters', async () => {
    await confirm('may', newCounts(10));
    await controlCampaign(services.campaigns, 'may', 'pause');
    await confirm('june', newCounts(2));
    render(<HomePage services={services} />);
    expect(await texts('Current campaigns')).toEqual([
      'Sale june0 of 2 sent, 2 waitingThere is no expected finish date while sending is stopped.',
      `Sale mayPaused0 of 10 sent, 10 waiting${PAUSED}`,
    ]);
    expect(screen.getByRole('alert').textContent).toMatch(/^Sending has stopped\./);
  });
});

describe('EC-037: after the last campaign', () => {
  it('shows how it ended, and leads to a new one', async () => {
    await confirm('may', newCounts(3));
    services.campaigns.endSending('may', { ...newCounts(3), sent: 2, uncertain: 1 });
    render(<HomePage services={services} />);
    expect(await texts('Last campaign')).toEqual(['Sale mayFinished2 of 3 sent, 1 uncertain']);
    expect(screen.getByText('You have no current campaign.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'New campaign' }).getAttribute('href')).toBe(
      '#/campaigns/new',
    );
  });

  it('shows a cancelled campaign, without a claim that nothing is sent', async () => {
    await confirm('may', { ...newCounts(10), sent: 4 });
    await controlCampaign(services.campaigns, 'may', 'cancel');
    render(<HomePage services={services} />);
    expect(await texts('Last campaign')).toEqual(['Sale mayCancelled4 of 10 sent']);
    expect(document.body.textContent).not.toMatch(NOTHING_LEAVES);
  });

  it.each(['a new status', 'constructor'])('works with the unknown status "%s"', async (status) => {
    const campaign = { id: 'may', name: 'Sale may', status, counts: newCounts(3) };
    vi.spyOn(services.campaigns, 'lastConfirmed').mockResolvedValue(campaign);
    render(<HomePage services={services} />);
    expect(await texts('Last campaign')).toEqual(['Sale may0 of 3 sent']);
  });
});

it('EC-037: explains a failed read instead of showing steps, and tries again', async () => {
  services.templates.offline = true;
  render(<HomePage services={services} />);
  expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
  expect(screen.queryByRole('list')).toBeNull();
  services.templates.offline = false;
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await items('Next steps')).toHaveLength(5);
});
