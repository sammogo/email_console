// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { createDraft, EMPTY_DRAFT } from '../modules/campaigns/drafts.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { CampaignsPage } from './CampaignsPage.tsx';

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

/** Creates one draft each minute, with its name as its ID. */
const setUp = async (...names: string[]) => {
  const services = fakeServices();
  for (const name of names) {
    const created = { id: name || 'none', createdBy: 'owner@example.com' };
    await createDraft(services, created, { ...EMPTY_DRAFT, name });
    services.clock.advanceMinutes(1);
  }
  return services;
};
const open = async (...names: string[]) => {
  const services = await setUp(...names);
  render(<CampaignsPage services={services} />);
  await screen.findByRole('link', { name: 'New campaign' });
  return services;
};
const rows = () =>
  within(screen.getByRole('list', { name: 'Campaigns' }))
    .getAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')]);
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const confirm = (name: string) =>
  userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));

it('EC-021: explains an empty list, and leads to a new campaign', async () => {
  await open();
  expect(screen.getByText(/^There are no campaigns yet/)).toBeTruthy();
  expect(screen.queryByRole('list')).toBeNull();
  const link = screen.getByRole('link', { name: 'New campaign' });
  expect(link.getAttribute('href')).toBe('#/campaigns/new');
  const history = screen.getByRole('link', { name: 'Campaign history' });
  expect(history.getAttribute('href')).toBe('#/campaigns/history');
});

it('EC-021 AC-1: lists the drafts, newest first, also one without a name', async () => {
  const services = await open('Spring', '', 'Autumn');
  expect(rows()).toEqual([
    ['AutumnDraft', '#/campaigns/Autumn'],
    ['Untitled campaignDraft', '#/campaigns/none'],
    ['SpringDraft', '#/campaigns/Spring'],
  ]);
  expect(services.campaigns.reads).toBe(3);
});

it('EC-024 AC-1, AC-3: shows the status and the waiting emails, and deletes only drafts', async () => {
  const services = await setUp('Spring', 'Summer', 'Autumn');
  const { campaigns, clock } = services;
  for (const name of ['Summer', 'Autumn']) await campaigns.startAttempt(name, 'a', () => true);
  await campaigns.finishAttempt('Autumn', 'a', {
    template: { ...EMPTY_TEMPLATE, updatedAt: clock.now() },
    details: { name: '', address: '', email: '', phone: '' },
    counts: { total: 1400, sent: 0, failed: 0, uncertain: 0, skipped: 0 },
    pictureCount: 0,
    confirmedBy: 'owner@example.com',
  });
  const { unmount } = render(<CampaignsPage services={services} />);
  await screen.findByRole('list', { name: 'Campaigns' });
  expect(rows()).toEqual([
    ['AutumnSending1,400 waiting', '#/campaigns/Autumn'],
    ['SummerBeing prepared', '#/campaigns/Summer'],
    ['SpringDraft', '#/campaigns/Spring'],
  ]);
  const buttons = () => screen.getAllByRole('button').map((one) => one.getAttribute('aria-label'));
  expect(buttons()).toEqual(['Delete Spring']);
  unmount();

  clock.advanceMinutes(5);
  render(<CampaignsPage services={services} />);
  await screen.findByRole('list', { name: 'Campaigns' });
  expect(rows()[1]).toEqual(['SummerDraft', '#/campaigns/Summer']);
  expect(buttons()).toEqual(['Delete Summer', 'Delete Spring']);
});

it('EC-027: lists a finished campaign, which cannot be deleted', async () => {
  const services = await setUp('Spring');
  const { campaigns, clock } = services;
  const counts = { total: 1400, sent: 1398, failed: 1, uncertain: 1, skipped: 0 };
  await campaigns.startAttempt('Spring', 'a', () => true);
  await campaigns.finishAttempt('Spring', 'a', {
    template: { ...EMPTY_TEMPLATE, updatedAt: clock.now() },
    details: { name: '', address: '', email: '', phone: '' },
    counts,
    pictureCount: 0,
    confirmedBy: 'owner@example.com',
  });
  campaigns.endSending('Spring', counts);
  const { unmount } = render(<CampaignsPage services={services} />);
  await screen.findByRole('list', { name: 'Campaigns' });
  // EC-031: it does not look like a complete success.
  expect(rows()).toEqual([
    ['SpringFinished1,398 sent of 1,400, 1 uncertain', '#/campaigns/Spring'],
  ]);
  expect(screen.queryByRole('button')).toBeNull();
  unmount();
  campaigns.endSending('Spring', { ...counts, sent: 1399, uncertain: 0 });
  const second = render(<CampaignsPage services={services} />);
  await screen.findByRole('list', { name: 'Campaigns' });
  expect(rows()).toEqual([['SpringFinished1,399 sent of 1,400', '#/campaigns/Spring']]);
  second.unmount();
  campaigns.endSending('Spring', { ...counts, sent: 1400, failed: 0, uncertain: 0 });
  render(<CampaignsPage services={services} />);
  await screen.findByRole('list', { name: 'Campaigns' });
  expect(rows()).toEqual([['SpringFinished1,400 sent', '#/campaigns/Spring']]);
});

it('EC-032: lists paused and cancelled campaigns, which cannot be deleted', async () => {
  const services = await setUp('Spring', 'Summer');
  const { campaigns, clock } = services;
  for (const name of ['Spring', 'Summer']) {
    await campaigns.startAttempt(name, 'a', () => true);
    await campaigns.finishAttempt(name, 'a', {
      template: { ...EMPTY_TEMPLATE, updatedAt: clock.now() },
      details: { name: '', address: '', email: '', phone: '' },
      counts: { total: 10, sent: 3, failed: 0, uncertain: 1, skipped: 0 },
      pictureCount: 0,
      confirmedBy: 'owner@example.com',
    });
  }
  await campaigns.changeStatus('Spring', ['running'], 'paused');
  await campaigns.changeStatus('Summer', ['running'], 'cancelled');
  render(<CampaignsPage services={services} />);
  await screen.findByRole('list', { name: 'Campaigns' });
  expect(rows()).toEqual([
    ['SummerCancelled3 sent of 10, 1 uncertain', '#/campaigns/Summer'],
    ['SpringPaused6 waiting', '#/campaigns/Spring'],
  ]);
  expect(screen.queryByRole('button')).toBeNull();
});

it('EC-021 AC-6: deletes only the chosen draft, after confirming', async () => {
  const services = await open('Spring', '');
  await press('Delete Untitled campaign');
  expect(screen.getByRole('dialog', { name: 'Delete campaign?' }).textContent).toContain(
    'Untitled campaign will be deleted. This cannot be undone.',
  );
  await confirm('Cancel');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(rows()).toHaveLength(2);

  await press('Delete Untitled campaign');
  await confirm('Delete');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(rows()).toEqual([['SpringDraft', '#/campaigns/Spring']]);
  expect((await services.campaigns.listDrafts()).map(({ id }) => id)).toEqual(['Spring']);
});

it('EC-024 AC-6: says that a campaign is no longer a draft, and shows its status', async () => {
  const services = await open('Spring', 'Summer');
  await services.campaigns.startAttempt('Spring', 'a', () => true);
  await press('Delete Spring');
  await confirm('Delete');
  expect(screen.queryByRole('dialog')).toBeNull();
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe(
    'Spring was not deleted, because it is no longer a draft. Its status is now “Being prepared”.',
  );
  expect(document.activeElement).toBe(alert);
  expect(rows()).toEqual([
    ['SummerDraft', '#/campaigns/Summer'],
    ['SpringBeing prepared', '#/campaigns/Spring'],
  ]);
  expect(screen.queryByRole('button', { name: 'Delete Spring' })).toBeNull();
  // The message does not stay when she does something else.
  await press('Delete Summer');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('EC-021 AC-6: keeps the draft when deleting fails', async () => {
  const services = await open('Spring');
  services.campaigns.offline = true;
  await press('Delete Spring');
  await confirm('Delete');
  expect(screen.getByRole('alert').textContent).toContain('internet connection');
  expect(rows()).toHaveLength(1);
});

it('can try again when the campaigns could not be read', async () => {
  const services = await setUp('Spring');
  services.campaigns.offline = true;
  render(<CampaignsPage services={services} />);
  expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
  services.campaigns.offline = false;
  await press('Try again');
  expect(rows()).toHaveLength(1);
});
