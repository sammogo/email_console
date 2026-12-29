// @vitest-environment jsdom
/** EC-032: the buttons on the page of a campaign, together with that page. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { controlCampaign, type Control } from '../modules/campaigns/control.ts';
import { newCounts, type CampaignCounts } from '../modules/campaigns/counts.ts';
import { createDraft, EMPTY_DRAFT } from '../modules/campaigns/drafts.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { EditCampaignPage } from './CampaignPage.tsx';

const ID = 'one';
type Fakes = ReturnType<typeof fakeServices>;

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

/** A campaign with 4 of 10 sent, of an account that ran just now. */
const setUp = async (counts: Partial<CampaignCounts> = {}) => {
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
    counts: { ...newCounts(10), sent: 4, ...counts },
    pictureCount: 0,
    confirmedBy: 'owner@example.com',
  });
  return services;
};
/** Lets everything finish that only waits for an answer of a fake. */
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  });
const open = async (services: Fakes) => {
  render(<EditCampaignPage services={services} account="owner@example.com" id={ID} />);
  await settle();
};
const openWith = async (counts?: Partial<CampaignCounts>) => {
  const services = await setUp(counts);
  await open(services);
  return services;
};
/** Another device changes the campaign. The page hears of it when `isTold`. */
const elsewhere = async ({ campaigns }: Fakes, control: Control, isTold = true) => {
  const tell = vi.spyOn(campaigns.watching, 'tell');
  if (!isTold) tell.mockImplementation(() => {});
  await act(async () => {
    await controlCampaign(campaigns, ID, control);
  });
  tell.mockRestore();
  await settle();
};
/** The cloud job sends the last email. */
const finish = async ({ campaigns }: Fakes, isTold = true) => {
  campaigns.endSending(ID, { ...newCounts(10), sent: 10 });
  if (isTold) act(() => campaigns.watching.tell());
  await settle();
};

const status = () => document.querySelector('dl[aria-label="Campaign"] dd')!.textContent;
const emails = () => document.querySelectorAll('dl[aria-label="Campaign"] dd')[1]!.textContent;
const left = () => screen.getByRole('list', { name: 'Progress' }).lastElementChild!.textContent;
const buttons = () => screen.queryAllByRole('button').map(({ textContent }) => textContent);
const alerts = () => screen.queryAllByRole('alert').map(({ textContent }) => textContent);
const section = () => screen.queryByRole('region', { name: 'Pause or cancel' });
const press = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const dialogTexts = () =>
  [...screen.getByRole('dialog').querySelectorAll('p')].map(({ textContent }) => textContent);
const isSaved = async ({ campaigns }: Fakes) => (await campaigns.getCampaign(ID))!.status;

const PAUSED =
  'This campaign is paused. No other email is started until you press “Resume”. If an email was just being sent when you paused, that one can still arrive.';

describe('EC-032: pausing and resuming', () => {
  it('AC-5: shows "Paused" and then "Sending", and keeps the focus nearby', async () => {
    const services = await openWith();
    expect([status(), buttons()]).toEqual(['Sending', ['Pause', 'Cancel']]);
    expect(section()!.textContent).toBe('PauseCancel');
    await press('Pause');
    expect([status(), buttons()]).toEqual(['Paused', ['Resume', 'Cancel']]);
    expect(screen.getByText(PAUSED)).toBeTruthy();
    expect([emails(), left()]).toEqual(['6 waiting of 10', '6 remaining']);
    expect(await isSaved(services)).toBe('paused');
    expect(document.activeElement).toBe(section());
    await press('Resume');
    expect([status(), buttons()]).toEqual(['Sending', ['Pause', 'Cancel']]);
    expect(screen.queryByText(PAUSED)).toBeNull();
    expect(await isSaved(services)).toBe('running');
    expect(document.activeElement).toBe(section());
    expect(alerts()).toEqual([]);
  });

  it('does not resume with the second click of a double click', async () => {
    const services = await openWith();
    await press('Pause');
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }), { detail: 2 });
    await settle();
    expect(await isSaved(services)).toBe('paused');
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }), { detail: 1 });
    await settle();
    expect(await isSaved(services)).toBe('running');
  });

  it('says nothing about the account or the daily limit while it is paused', async () => {
    const services = await setUp();
    services.senders.chosen = undefined;
    await open(services);
    expect(alerts()).toHaveLength(1);
    await press('Pause');
    expect(alerts()).toEqual([]);
    expect(screen.queryByText(/^Expected finish/)).toBeNull();
    await press('Resume');
    expect(alerts()).toEqual([expect.stringMatching(/^Sending has stopped\. No sending account/)]);
  });

  it('says in other words that a picture is missing, because nothing is being sent anyway', async () => {
    const services = await setUp();
    services.campaigns.stopSending(ID, 'damaged-pictures');
    await open(services);
    expect(alerts()).toEqual([expect.stringMatching(/^Sending has stopped, because a picture/)]);
    await press('Pause');
    expect(alerts()).toEqual([
      expect.stringMatching(/^A picture of this campaign was missing or damaged when/),
    ]);
    await elsewhere(services, 'cancel');
    expect(alerts()).toEqual([]);
  });

  it('explains a lost connection, and can try again', async () => {
    const services = await openWith();
    services.campaigns.offline = true;
    await press('Pause');
    expect(alerts()).toEqual([expect.stringContaining('internet connection')]);
    expect(status()).toBe('Sending');
    services.campaigns.offline = false;
    await press('Pause');
    expect([status(), alerts()]).toEqual(['Paused', []]);
  });

  it('follows a change on another device, without taking the focus', async () => {
    const services = await openWith();
    await elsewhere(services, 'pause');
    expect([status(), buttons()]).toEqual(['Paused', ['Resume', 'Cancel']]);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('EC-032: cancelling', () => {
  it('AC-6: asks first, with the number of customers and that it cannot be undone', async () => {
    const services = await openWith();
    await press('Cancel');
    expect(screen.getByRole('dialog', { name: 'Cancel this campaign?' })).toBeTruthy();
    expect(dialogTexts()).toEqual([
      '6 customers will not get this email. This cannot be undone.',
      'If an email is being sent right now, that one can still arrive.',
    ]);
    await press('Keep campaign');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await isSaved(services)).toBe('running');

    await press('Cancel');
    await press('Cancel campaign');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect([status(), buttons()]).toEqual(['Cancelled', []]);
    expect(section()!.textContent).toBe(
      'This campaign was cancelled, which cannot be undone. 6 customers will not get this email. If an email was just being sent at that moment, that one can still arrive, and the numbers then change.',
    );
    expect([emails(), left()]).toEqual(['4 sent of 10', '6 cancelled']);
    expect(await isSaved(services)).toBe('cancelled');
    expect(document.activeElement).toBe(section());
  });

  it('AC-6: follows the number while it asks', async () => {
    const services = await setUp({ sent: 1398, total: 1400 });
    services.campaigns.saveCounts(ID, newCounts(1400));
    await open(services);
    await press('Cancel');
    expect(dialogTexts()[0]).toMatch(/^1,400 customers will not get this email\./);
    services.campaigns.saveCounts(ID, { ...newCounts(1400), sent: 1399 });
    act(() => services.campaigns.watching.tell());
    expect(dialogTexts()[0]).toMatch(/^1 customer will not get this email\./);
  });

  it('works for a paused campaign, and when nobody is left', async () => {
    const services = await openWith();
    await press('Pause');
    await press('Cancel');
    await press('Cancel campaign');
    expect(status()).toBe('Cancelled');
    services.campaigns.saveCounts(ID, { ...newCounts(10), sent: 10 });
    act(() => services.campaigns.watching.tell());
    expect(section()!.textContent).toContain('Nobody was waiting for this email any more.');
    expect(alerts()).toEqual([]);
  });

  it('names no number when the saved numbers are damaged, but still cancels', async () => {
    const services = await openWith({ sent: 11 });
    await press('Cancel');
    expect(dialogTexts()[0]).toBe(
      'Everybody who is still waiting will not get this email. This cannot be undone.',
    );
    await press('Cancel campaign');
    expect(await isSaved(services)).toBe('cancelled');
    expect(section()!.textContent).not.toMatch(/customer|Nobody/);
  });

  it('keeps the question open when the connection is lost', async () => {
    const services = await openWith();
    await press('Cancel');
    services.campaigns.offline = true;
    await press('Cancel campaign');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('alert').textContent).toContain('internet connection');
    services.campaigns.offline = false;
    expect(await isSaved(services)).toBe('running');
  });
});

describe('EC-032: two devices, or the last email, at the same moment', () => {
  it.each<[string, string[], Control, string]>([
    ['Pause', [], 'cancel', 'The campaign was not paused, because it was cancelled'],
    ['Resume', ['Pause'], 'cancel', 'The campaign was not resumed, because it was cancelled'],
  ])('says that "%s" came too late (after %j)', async (name, first, other, text) => {
    const services = await openWith();
    for (const one of first) await press(one);
    await elsewhere(services, other, false);
    await press(name);
    expect(alerts()).toEqual([`${text}, perhaps on another device.`]);
    expect(await isSaved(services)).toBe('cancelled');
    act(() => services.campaigns.watching.tell());
    expect([status(), buttons()]).toEqual(['Cancelled', []]);
    expect(alerts()).toHaveLength(1);
  });

  it('is no problem when both want the same', async () => {
    const services = await openWith();
    await elsewhere(services, 'pause', false);
    await press('Pause');
    act(() => services.campaigns.watching.tell());
    expect([status(), alerts()]).toEqual(['Paused', []]);
  });

  it('shows "Finished" when the last email was sent before "Pause" was saved', async () => {
    const services = await openWith();
    await finish(services, false);
    await press('Pause');
    act(() => services.campaigns.watching.tell());
    expect([status(), buttons()]).toEqual(['Finished', []]);
    expect(alerts()).toEqual(['The campaign was not paused, because it is already finished.']);
    expect(screen.getByText('All emails were sent.')).toBeTruthy();
    expect(document.activeElement).toBe(section());
  });

  it('shows "Finished" when the last email was sent right after "Pause"', async () => {
    const services = await openWith();
    await press('Pause');
    await finish(services);
    expect([status(), section()]).toEqual(['Finished', null]);
    expect(screen.getByText('All emails were sent.')).toBeTruthy();
  });

  it('says that "Cancel" came too late, and closes the question when it is finished', async () => {
    const services = await openWith();
    await press('Cancel');
    await finish(services, false);
    await press('Cancel campaign');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(alerts()).toEqual(['The campaign was not cancelled, because it is already finished.']);
    // The message goes away with the next press.
    await press('Cancel');
    expect(alerts()).toEqual([]);
    act(() => services.campaigns.watching.tell());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect([status(), section()]).toEqual(['Finished', null]);
  });

  it('explains any other status without guessing', async () => {
    const services = await openWith();
    vi.spyOn(services.campaigns, 'changeStatus').mockResolvedValue(undefined);
    await press('Pause');
    expect(alerts()).toEqual(['The campaign was not paused, because its status has changed.']);
  });
});
