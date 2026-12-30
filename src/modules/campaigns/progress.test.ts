import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import type { LimitReached, Sender } from '../sending/sending-account.ts';
import type { ConfirmedCampaign } from './campaigns.ts';
import { newCounts, type CampaignCounts } from './counts.ts';
import {
  checkPause,
  endingOf,
  finishAfterPause,
  hasDamagedCounts,
  wasNeverConfirmed,
} from './progress.ts';

const MINUTE = 60_000;
const now = new FakeClock().now();
const inMinutes = (minutes: number) => new Date(now.getTime() + minutes * MINUTE);
const sender = (change: Partial<Sender> = {}): Sender => ({
  id: 'shop',
  email: 'shop@example.com',
  lastRunAt: now,
  emailsLeft: 5,
  ...change,
});
const QUEUE = [
  { campaignId: 'first', emails: 30 },
  { campaignId: 'second', emails: 20 },
  { campaignId: 'one', emails: 150 },
  { campaignId: 'last', emails: 7 },
];
const limited = (until: Date, queue: LimitReached['queue'] = QUEUE) =>
  sender({ limitReached: { until, queue } });
/** A campaign with as many emails left as the job reported. */
const pauseOf = (
  chosen: Sender | undefined,
  { id = 'one', ...change }: Partial<ConfirmedCampaign>,
) => {
  const counts = newCounts(QUEUE.find(({ campaignId }) => campaignId === id)?.emails ?? 9);
  return checkPause({ id, counts, ...change }, { chosenId: 'shop', sender: chosen }, now);
};

describe('EC-031 AC-5: when sending has stopped', () => {
  it('says so without a chosen account', () => {
    const campaign = { id: 'one', counts: newCounts(1) };
    expect(checkPause(campaign, { chosenId: undefined, sender: undefined }, now)).toEqual({
      kind: 'stopped',
      reason: 'No sending account is chosen, so nothing can be sent.',
      nextStep: 'Choose the account that sends your emails under "Sending account" in Settings.',
    });
  });

  it('says so when the chosen account is not connected', () => {
    expect(pauseOf(undefined, {})).toMatchObject({
      kind: 'stopped',
      reason: 'The chosen sending account is not connected, so nothing can be sent.',
    });
  });

  it('says so more than 60 minutes after the last run, also when the limit was reached', () => {
    expect(pauseOf(sender({ lastRunAt: inMinutes(-60) }), {})).toBeUndefined();
    const silent = { ...limited(inMinutes(600)), lastRunAt: new Date(+inMinutes(-60) - 1) };
    expect(pauseOf(silent, {})).toMatchObject({
      kind: 'stopped',
      reason: 'The chosen sending account is not responding, so nothing is being sent.',
    });
  });
});

describe('EC-031 AC-6: when the daily limit is reached', () => {
  const until = inMinutes(1);

  it.each([
    ['first', 0],
    ['one', 50],
    ['last', 200],
    // It was confirmed after the last run.
    ['newest', 207],
  ])('counts the emails before the campaign "%s"', (id, waitingFirst) => {
    expect(pauseOf(limited(until), { id })).toEqual({
      ...{ kind: 'limit-reached', until, reportedAt: now, waitingFirst },
      dailyLimit: undefined,
    });
  });

  it('passes on when it was reported, and with which limit', () => {
    const lastRunAt = inMinutes(-9);
    const limitReached = { until, dailyLimit: 20, queue: QUEUE };
    expect(pauseOf(sender({ lastRunAt, limitReached }), {})).toMatchObject({
      reportedAt: lastRunAt,
      dailyLimit: 20,
    });
  });

  it('is an old report as soon as the campaign has other numbers', () => {
    expect(pauseOf(limited(until), { counts: newCounts(150) })).toBeDefined();
    expect(pauseOf(limited(until), { counts: { ...newCounts(150), sent: 1 } })).toBeUndefined();
  });

  it('ends exactly at that time, and does not concern a campaign with a problem', () => {
    expect(pauseOf(limited(new Date(now.getTime() + 1)), {})).toBeDefined();
    expect(pauseOf(limited(now), {})).toBeUndefined();
    expect(pauseOf(limited(until), { problem: 'damaged-pictures' })).toBeUndefined();
  });

  it.each([
    // January 6 has room for 100 emails.
    [100, 0, 100, 6],
    [101, 0, 100, 7],
    [100, 1, 100, 7],
    [150, 50, 50, 9],
  ])('%i emails after %i others with %i a day finish on January %i', (left, first, limit, day) => {
    const tomorrow = new Date(2026, 0, 6, 9);
    const pause = { kind: 'limit-reached' as const, until: tomorrow, waitingFirst: first };
    const counts = { total: left + 4, sent: 1, failed: 1, uncertain: 1, skipped: 1 };
    expect(finishAfterPause(pause, counts, limit)).toEqual(new Date(2026, 0, day));
  });
});

describe('EC-031: a finished campaign', () => {
  it.each<[string, Partial<CampaignCounts>]>([
    ['all-sent', { sent: 4 }],
    ['some-skipped', { sent: 3, skipped: 1 }],
    ['with-problems', { sent: 3, failed: 1 }],
    ['with-problems', { sent: 3, uncertain: 1 }],
    ['with-problems', { sent: 1, uncertain: 1, failed: 1, skipped: 1 }],
    ['none-sent', { failed: 4 }],
    ['none-sent', { skipped: 4 }],
    ['none-certain', { uncertain: 1, failed: 3 }],
  ])('ends "%s" with %j', (ending, counts) => {
    expect(endingOf({ ...newCounts(4), ...counts })).toBe(ending);
  });
});

it.each<[ConfirmedCampaign['status'], Partial<CampaignCounts>, boolean]>([
  ['running', {}, false],
  ['running', { sent: 3 }, false],
  ['running', { sent: 4 }, true],
  ['running', { sent: 5 }, true],
  ['running', { total: 0 }, true],
  ['finished', { sent: 4 }, false],
  ['finished', { sent: 3 }, true],
  ['finished', { sent: 5 }, true],
  // Every number is missing.
  ['finished', { total: 0 }, true],
  // EC-032: the last result also finishes a paused campaign, but not a cancelled one.
  ['paused', { sent: 3 }, false],
  ['paused', { sent: 4 }, true],
  ['paused', { sent: 5 }, true],
  ['cancelled', { sent: 3 }, false],
  ['cancelled', { sent: 4 }, false],
  ['cancelled', { sent: 5 }, true],
  ['cancelled', { total: 0 }, true],
])('EC-031: notices damaged numbers (%s, %j)', (status, counts, expected) => {
  const campaign = { status, counts: { ...newCounts(4), ...counts } } as ConfirmedCampaign;
  expect(hasDamagedCounts(campaign)).toBe(expected);
});

it.each<[ConfirmedCampaign['status'], string, number, boolean, boolean]>([
  // A restore brought it back without any recipients.
  ['cancelled', '', 0, true, false],
  ['cancelled', '', 4, true, false],
  ['cancelled', '', -1, true, true],
  ['cancelled', 'owner@example.com', 0, false, true],
  ['running', '', 0, false, true],
])(
  'EC-035: %s, confirmed by "%s", with %d recipients',
  (status, confirmedBy, total, neverConfirmed, damaged) => {
    const campaign = { status, confirmedBy, counts: newCounts(total) } as ConfirmedCampaign;
    expect(wasNeverConfirmed(campaign)).toBe(neverConfirmed);
    expect(hasDamagedCounts(campaign)).toBe(damaged);
  },
);
