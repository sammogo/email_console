import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../../adapters/fakes/fake-error.ts';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import { addCustomer } from '../contacts/customers.ts';
import type { LimitReached } from '../sending/sending-account.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { controlCampaign } from './control.ts';
import { newCounts, type CampaignCounts } from './counts.ts';
import { createDraft, EMPTY_DRAFT } from './drafts.ts';
import { loadHome, MOST_CURRENT, type Finish, type Home } from './home.ts';

const OWNER = 'owner@example.com';
const DETAILS = { name: 'Example Shop', address: '1 Main Street', email: '', phone: '555 0100' };
let services: ReturnType<typeof fakeServices>;
beforeEach(() => {
  services = fakeServices();
});

const connectAccount = (minutesAgo = 0, limitReached?: LimitReached) => {
  const lastRunAt = new Date(services.clock.now().getTime() - minutesAgo * 60_000);
  const shop = { id: 'shop', email: 'shop@example.com', lastRunAt, emailsLeft: 50 };
  services.senders.entries = [{ ...shop, ...(limitReached && { limitReached }) }];
};
const chooseAccount = (minutesAgo = 0, limitReached?: LimitReached) => {
  connectAccount(minutesAgo, limitReached);
  services.senders.chosen = 'shop';
};
const addTemplate = () =>
  services.templates.add({ ...EMPTY_TEMPLATE, id: 'spring', updatedAt: new Date(0) }, []);
const addAna = () =>
  addCustomer(services, { email: 'ana@example.com', firstName: 'Ana', lastName: '' });
/** Confirms a campaign, one minute after the one before. */
const confirm = async (id: string, counts: CampaignCounts) => {
  services.clock.advanceMinutes(1);
  const { campaigns, clock } = services;
  await createDraft(services, { id, createdBy: OWNER }, { ...EMPTY_DRAFT, name: `Sale ${id}` });
  await campaigns.startAttempt(id, 'a', () => true);
  await campaigns.finishAttempt(id, 'a', {
    template: { ...EMPTY_TEMPLATE, updatedAt: clock.now() },
    details: DETAILS,
    counts,
    pictureCount: 0,
    confirmedBy: OWNER,
  });
};
const inDays = (days: number, from = services.clock.now()) =>
  new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
const open = async <Kind extends Home['kind']>(kind: Kind) => {
  const home = await loadHome(services);
  expect(home.kind).toBe(kind);
  return home as Extract<Home, { kind: Kind }>;
};
/** The names of the steps that are done, and the next one. */
const steps = async () => {
  const { steps: all, next } = await open('steps');
  expect(all.map(({ name }) => name)).toEqual([
    'details',
    'customers',
    'template',
    'sender',
    'campaign',
  ]);
  return [all.filter(({ isDone }) => isDone).map(({ name }) => name), next];
};
const finishes = async () =>
  (await open('current')).campaigns.map(({ id, finish }): [string, Finish] => [id, finish]);

describe('EC-037 AC-1, AC-2: the steps to the first campaign', () => {
  it('starts with the business details', async () => {
    expect(await steps()).toEqual([[], 'details']);
  });

  it('ticks each step when its data is there', async () => {
    await services.business.save({ ...DETAILS, phone: '' });
    expect(await steps()).toEqual([[], 'details']);
    await services.business.save(DETAILS);
    expect(await steps()).toEqual([['details'], 'customers']);
    await addAna();
    expect(await steps()).toEqual([['details', 'customers'], 'template']);
    await addTemplate();
    expect(await steps()).toEqual([['details', 'customers', 'template'], 'sender']);
    connectAccount();
    expect(await steps()).toEqual([['details', 'customers', 'template'], 'sender']);
    chooseAccount();
    const done = ['details', 'customers', 'template', 'sender'];
    expect(await steps()).toEqual([done, 'campaign']);
    // A draft is not sent yet.
    await createDraft(services, { id: 'may', createdBy: OWNER }, EMPTY_DRAFT);
    expect(await steps()).toEqual([done, 'campaign']);
  });

  it('opens a step again when its data is gone, also before steps that are done', async () => {
    await services.business.save(DETAILS);
    await addAna();
    await addTemplate();
    chooseAccount();
    await services.templates.remove('spring');
    expect(await steps()).toEqual([['details', 'customers', 'sender'], 'template']);
    services.senders.entries = [];
    await addTemplate();
    expect(await steps()).toEqual([['details', 'customers', 'template'], 'sender']);
    expect((await open('steps')).sending.status).toBe('not-connected');
  });

  it.each([61, -61])(
    'keeps the chosen account ticked when it seems silent (%i minutes)',
    async (minutes) => {
      chooseAccount(minutes);
      expect(await steps()).toEqual([['sender'], 'details']);
      expect((await open('steps')).sending.status).toBe('not-responding');
    },
  );
});

describe('EC-037 AC-4: a running campaign', () => {
  it('shows its numbers and when it is expected to finish', async () => {
    chooseAccount();
    services.dailyLimit.saved = 50;
    const counts = { total: 200, sent: 40, failed: 5, uncertain: 3, skipped: 2 };
    await confirm('may', counts);
    const now = services.clock.now();
    // 150 emails are left, so today is the first of 3 days.
    const finish = {
      kind: 'expected',
      date: inDays(2),
      dailyLimit: 50,
      isLimitReached: false,
    };
    expect(await open('current')).toEqual({
      kind: 'current',
      campaigns: [{ id: 'may', name: 'Sale may', isPaused: false, counts, finish }],
      isMore: false,
      sending: { status: 'ready', sender: services.senders.entries[0] },
      checkedAt: now,
    });
  });

  it('counts the emails of the older campaign first when two are running', async () => {
    chooseAccount();
    await confirm('may', newCounts(150));
    await confirm('june', newCounts(100));
    const { campaigns } = services;
    const found = await campaigns.listCurrent(9);
    const inOtherOrder = { ...found, campaigns: found.campaigns.toReversed() };
    vi.spyOn(campaigns, 'listCurrent').mockResolvedValue(inOtherOrder);
    const expected = { kind: 'expected', dailyLimit: 100, isLimitReached: false };
    expect(await finishes()).toEqual([
      ['may', { ...expected, date: inDays(1) }],
      ['june', { ...expected, date: inDays(2) }],
    ]);
  });

  it('gives no date to a campaign that cannot be sent, and does not wait for it', async () => {
    chooseAccount();
    await confirm('may', newCounts(500));
    services.campaigns.stopSending('may', 'damaged-pictures');
    await confirm('june', { ...newCounts(500), sent: 500 });
    await confirm('july', newCounts(100));
    expect(await finishes()).toEqual([
      ['may', { kind: 'problem' }],
      ['june', { kind: 'damaged' }],
      ['july', { kind: 'expected', date: inDays(0), dailyLimit: 100, isLimitReached: false }],
    ]);
  });

  it.each([
    ['without a chosen account', () => connectAccount(), 'none-chosen'],
    ['when it does not respond', () => chooseAccount(90), 'not-responding'],
  ])('gives no date %s', async (_name, prepare, status) => {
    prepare();
    await confirm('may', newCounts(100));
    expect((await open('current')).sending.status).toBe(status);
    expect(await finishes()).toEqual([['may', { kind: 'stopped' }]]);
  });

  it('counts from the end of the pause when the daily limit is reached', async () => {
    const until = new Date(services.clock.now().getTime() + 20 * 60 * 60_000);
    const queue = [
      { campaignId: 'other', emails: 60 },
      { campaignId: 'may', emails: 150 },
    ];
    services.dailyLimit.saved = 70;
    await confirm('other', newCounts(60));
    await confirm('may', newCounts(150));
    chooseAccount(0, { until, queue, dailyLimit: 70 });
    // 60 and 150 emails need 3 days.
    const reached = { kind: 'expected', dailyLimit: 70, isLimitReached: true };
    const afterPause = [
      ['other', { ...reached, date: inDays(0, until) }],
      ['may', { ...reached, date: inDays(2, until) }],
    ];
    expect(await finishes()).toEqual(afterPause);
    chooseAccount(0, { until, queue });
    expect(await finishes()).toEqual(afterPause);
    // The owner changed the limit after the report, so emails can be sent again.
    chooseAccount(0, { until, queue, dailyLimit: 100 });
    const sending = { ...reached, isLimitReached: false };
    expect(await finishes()).toEqual([
      ['other', { ...sending, date: inDays(0) }],
      ['may', { ...sending, date: inDays(2) }],
    ]);
  });

  it('counts the whole report when there can be running campaigns that it did not read', async () => {
    const until = new Date(services.clock.now().getTime() + 20 * 60 * 60_000);
    for (let id = 1; id <= MOST_CURRENT; id++) await confirm(`${id}`, newCounts(1));
    const queue = [
      { campaignId: 'not read', emails: 100 },
      { campaignId: '1', emails: 1 },
    ];
    chooseAccount(0, { until, queue });
    const [first] = await finishes();
    expect(first).toEqual([
      '1',
      { kind: 'expected', date: inDays(1, until), dailyLimit: 100, isLimitReached: true },
    ]);
  });

  it('gives no date when there can be more campaigns than it reads', async () => {
    chooseAccount();
    for (let id = 1; id < MOST_CURRENT; id++) await confirm(`${id}`, newCounts(1));
    expect((await open('current')).isMore).toBe(false);
    expect((await finishes()).map(([, { kind }]) => kind)).toEqual(Array(6).fill('expected'));
    await confirm('7', newCounts(1));
    await confirm('8', newCounts(1));
    expect((await open('current')).isMore).toBe(true);
    expect((await finishes()).map(([, { kind }]) => kind)).toEqual(Array(7).fill('too-many'));
  });
});

describe('EC-037 AC-4: a paused campaign', () => {
  const pause = async (id: string, counts: CampaignCounts) => {
    await confirm(id, counts);
    await controlCampaign(services.campaigns, id, 'pause');
  };

  it('comes after the running ones, without a date, and nobody waits for it', async () => {
    chooseAccount();
    await pause('april', newCounts(500));
    await pause('may', newCounts(500));
    await confirm('june', newCounts(100));
    await confirm('july', newCounts(100));
    const expected = { kind: 'expected', dailyLimit: 100, isLimitReached: false };
    expect(await finishes()).toEqual([
      ['june', { ...expected, date: inDays(0) }],
      ['july', { ...expected, date: inDays(1) }],
      ['april', { kind: 'paused' }],
      ['may', { kind: 'paused' }],
    ]);
    const { campaigns } = await open('current');
    expect(campaigns.map(({ isPaused }) => isPaused)).toEqual([false, false, true, true]);
  });

  it('is not counted from a report that was made before the pause', async () => {
    await pause('may', newCounts(500));
    await confirm('june', newCounts(100));
    const until = new Date(services.clock.now().getTime() + 20 * 60 * 60_000);
    const queue = [
      { campaignId: 'may', emails: 500 },
      { campaignId: 'june', emails: 100 },
    ];
    chooseAccount(0, { until, queue });
    expect(await finishes()).toEqual([
      ['june', { kind: 'expected', date: inDays(0, until), dailyLimit: 100, isLimitReached: true }],
      ['may', { kind: 'paused' }],
    ]);
  });

  it('is not counted from a report that was made before it was cancelled', async () => {
    await pause('may', newCounts(500));
    await controlCampaign(services.campaigns, 'may', 'cancel');
    await confirm('june', newCounts(100));
    const until = new Date(services.clock.now().getTime() + 20 * 60 * 60_000);
    const queue = [
      { campaignId: 'may', emails: 500 },
      { campaignId: 'june', emails: 100 },
    ];
    chooseAccount(0, { until, queue });
    expect(await finishes()).toEqual([
      ['june', { kind: 'expected', date: inDays(0, until), dailyLimit: 100, isLimitReached: true }],
    ]);
  });

  it('is paused also with a problem or without an account, but damaged numbers come first', async () => {
    await pause('may', newCounts(5));
    services.campaigns.stopSending('may', 'damaged-pictures');
    await pause('june', { ...newCounts(5), sent: 6 });
    expect(await finishes()).toEqual([
      ['may', { kind: 'paused' }],
      ['june', { kind: 'damaged' }],
    ]);
  });

  it('leaves the dates of the running ones when there can be more paused ones', async () => {
    chooseAccount();
    for (let id = 1; id <= MOST_CURRENT; id++) await pause(`${id}`, newCounts(1));
    // Finding no running one takes a place.
    const { isMore, campaigns } = await open('current');
    expect([isMore, campaigns.length]).toEqual([true, 6]);
    await confirm('june', newCounts(1));
    expect((await open('current')).isMore).toBe(true);
    const kinds = (await finishes()).map(([, { kind }]) => kind);
    expect(kinds).toEqual(['expected', ...Array<string>(6).fill('paused')]);
  });

  it('is the last campaign after it was cancelled', async () => {
    await pause('may', newCounts(3));
    await controlCampaign(services.campaigns, 'may', 'cancel');
    expect((await open('last')).campaign).toMatchObject({ id: 'may', status: 'cancelled' });
  });
});

describe('EC-037: after the first campaign', () => {
  it('shows the campaign that was confirmed last, and reads nothing for the steps', async () => {
    await confirm('may', newCounts(1));
    await confirm('june', newCounts(2));
    const counts = { ...newCounts(2), sent: 2 };
    services.campaigns.endSending('june', counts);
    services.campaigns.endSending('may', { ...newCounts(1), sent: 1 });
    expect(await loadHome(services)).toEqual({
      kind: 'last',
      campaign: { id: 'june', name: 'Sale june', status: 'finished', counts },
    });
    const { business, customers, templates, senders, dailyLimit } = services;
    const stores = [business, customers, templates, senders, dailyLimit];
    expect(stores.map(({ reads }) => reads)).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('EC-037: when something cannot be read', () => {
  it.each(['business', 'campaigns', 'customers', 'senders', 'templates'] as const)(
    'fails instead of showing a wrong step (%s)',
    async (name) => {
      services[name].offline = true;
      await expect(loadHome(services)).rejects.toThrow('No connection.');
    },
  );

  it('fails without the daily limit of a running campaign', async () => {
    await confirm('may', newCounts(1));
    services.dailyLimit.offline = true;
    await expect(loadHome(services)).rejects.toThrow('No connection.');
  });

  it('reports that the free limit is used up, which only counting does', async () => {
    services.campaigns.offline = true;
    const count = vi.spyOn(services.customers, 'count');
    count.mockRejectedValue(fakeError('resource-exhausted', 'The limit is reached.'));
    await expect(loadHome(services)).rejects.toThrow('The limit is reached.');
  });
});
